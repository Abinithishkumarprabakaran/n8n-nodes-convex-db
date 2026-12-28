import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import type { ArgumentField, FunctionType } from './helpers';
import {
	argumentsFromFields,
	describeFunctionError,
	isConvexResponse,
	isFunctionType,
	isRecord,
	normalizeFunctionPath,
	parseJsonObject,
	toItems,
} from './helpers';

const PAGE_SIZE = 100;

function describeHttpError(statusCode: number): string {
	if (statusCode >= 300 && statusCode < 400) {
		return 'The deployment URL redirects to a different address. Enter the final URL in the credential.';
	}
	if (statusCode === 429 || statusCode >= 500) {
		return 'Convex is busy or not available. Try again later.';
	}
	return `Check the deployment URL and the authentication in the credential (HTTP status ${statusCode})`;
}

async function callFunction(
	this: IExecuteFunctions,
	type: FunctionType,
	path: string,
	args: IDataObject,
	itemIndex: number,
): Promise<{ value: unknown; logLines: string[] }> {
	const credentials = await this.getCredentials('convexApi', itemIndex);
	const baseURL = String(credentials.deploymentUrl ?? '')
		.trim()
		.replace(/\/+$/, '');
	if (!/^https?:\/\/[^\s/]/i.test(baseURL)) {
		throw new NodeOperationError(this.getNode(), 'The deployment URL is not valid', {
			itemIndex,
			description: 'Enter the full URL, for example https://acoustic-panther-728.convex.cloud',
		});
	}

	const options: IHttpRequestOptions = {
		method: 'POST',
		baseURL,
		url: `/api/${type}`,
		body: { path, args, format: 'json' },
		json: true,
		// Convex describes a failed function in the body, so read it before we fail.
		ignoreHttpStatusErrors: true,
		returnFullResponse: true,
		// A redirect can send the arguments to a different host.
		disableFollowRedirect: true,
	};
	const response = await this.helpers.httpRequestWithAuthentication.call(
		this,
		'convexApi',
		options,
		// Without this, n8n reads the credential again for the first item. If the
		// credential has expressions, that is the token of a different user.
		{
			credentialsDecrypted: {
				id: this.getNode().credentials?.convexApi?.id ?? '',
				name: this.getNode().credentials?.convexApi?.name ?? '',
				type: 'convexApi',
				data: credentials,
			},
		},
	);
	const body: unknown = response.body;

	if (isConvexResponse(body)) {
		if (body.status === 'success') return { value: body.value, logLines: body.logLines ?? [] };

		const { message, description } = describeFunctionError(body.errorMessage, body.errorData);
		throw new NodeOperationError(this.getNode(), message, { itemIndex, description });
	}

	// Only Convex errors are JSON. Other text can be a full HTML page.
	const message =
		isRecord(body) && typeof body.message === 'string' && body.message !== ''
			? body.message
			: 'Convex returned an unexpected response';
	throw new NodeApiError(
		this.getNode(),
		{ ...(isRecord(body) ? body : {}), message } as JsonObject,
		{
			itemIndex,
			httpCode: String(response.statusCode),
			message,
			description: describeHttpError(response.statusCode),
		},
	);
}

function getArguments(this: IExecuteFunctions, itemIndex: number): IDataObject {
	if (this.getNodeParameter('specifyArguments', itemIndex) === 'json') {
		const args = parseJsonObject(this.getNodeParameter('argumentsJson', itemIndex));
		if (args) return args;
		throw new NodeOperationError(this.getNode(), 'Arguments must be a valid JSON object', {
			itemIndex,
			description: 'For example: {"title": "Buy milk"}',
		});
	}

	const fields = this.getNodeParameter('argumentFields.argument', itemIndex, []) as ArgumentField[];
	try {
		return argumentsFromFields(fields);
	} catch (error) {
		throw new NodeOperationError(this.getNode(), (error as Error).message, {
			itemIndex,
			description: 'To leave out an argument or send null, set "Specify Arguments" to "Using JSON"',
		});
	}
}

async function runPaginatedQuery(
	this: IExecuteFunctions,
	path: string,
	args: IDataObject,
	itemIndex: number,
): Promise<unknown[]> {
	const returnAll = this.getNodeParameter('returnAll', itemIndex) as boolean;
	const limit = returnAll ? Infinity : Number(this.getNodeParameter('limit', itemIndex));
	if (!returnAll && !(Number.isInteger(limit) && limit >= 1)) {
		throw new NodeOperationError(this.getNode(), 'Limit must be a whole number of 1 or more', {
			itemIndex,
		});
	}

	const results: unknown[] = [];
	const usedCursors = new Set<string>();
	let cursor: string | null = null;

	while (results.length < limit) {
		const paginationOpts: IDataObject = {
			numItems: Math.min(PAGE_SIZE, limit - results.length),
			cursor,
		};
		const { value } = await callFunction.call(
			this,
			'query',
			path,
			{ ...args, paginationOpts },
			itemIndex,
		);
		if (!isRecord(value) || !Array.isArray(value.page)) {
			throw new NodeOperationError(this.getNode(), 'This function does not return pages', {
				itemIndex,
				description: 'Use the "Run a Query" operation, or return the result of .paginate()',
			});
		}
		// A spread into push() overflows the stack when the list is very long.
		for (const entry of value.page as unknown[]) results.push(entry);

		const nextCursor = value.continueCursor;
		// A used cursor would repeat the same pages forever.
		if (value.isDone === true || typeof nextCursor !== 'string' || usedCursors.has(nextCursor)) {
			break;
		}
		usedCursors.add(nextCursor);
		cursor = nextCursor;
	}

	return results.slice(0, limit);
}

export class Convex implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Convex',
		name: 'convex',
		icon: { light: 'file:convex.svg', dark: 'file:convex.dark.svg' },
		group: ['input'],
		version: [1],
		subtitle: '={{ $parameter["functionPath"] }}',
		description: 'Run queries, mutations, and actions in a Convex database',
		defaults: { name: 'Convex' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'convexApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [{ name: 'Function', value: 'function' }],
				default: 'function',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['function'] } },
				options: [
					{
						name: 'Run Action',
						value: 'action',
						description: 'Run a function that can call external services',
						action: 'Run an action',
					},
					{
						name: 'Run Mutation',
						value: 'mutation',
						description: 'Run a function that writes data',
						action: 'Run a mutation',
					},
					{
						name: 'Run Paginated Query',
						value: 'paginatedQuery',
						description: 'Run a query that uses .paginate() and get many documents',
						action: 'Run a paginated query',
					},
					{
						name: 'Run Query',
						value: 'query',
						description: 'Run a function that reads data',
						action: 'Run a query',
					},
				],
				default: 'query',
			},
			{
				displayName: 'Function',
				name: 'functionPath',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. messages:list',
				description:
					'The file and function name. For a function in a subfolder, use folder/file:function.',
				displayOptions: { show: { resource: ['function'] } },
			},
			{
				displayName: 'Specify Arguments',
				name: 'specifyArguments',
				type: 'options',
				required: true,
				options: [
					{ name: 'Using Fields Below', value: 'fields' },
					{ name: 'Using JSON', value: 'json' },
				],
				default: 'fields',
				displayOptions: { show: { resource: ['function'] } },
			},
			{
				displayName: 'Arguments',
				name: 'argumentFields',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				placeholder: 'Add Argument',
				default: {},
				displayOptions: { show: { resource: ['function'], specifyArguments: ['fields'] } },
				options: [
					{
						displayName: 'Argument',
						name: 'argument',
						values: [
							{
								displayName: 'Name',
								name: 'name',
								type: 'string',
								required: true,
								default: '',
								placeholder: 'e.g. title',
							},
							{
								displayName: 'Type',
								name: 'type',
								type: 'options',
								options: [
									{ name: 'Boolean', value: 'boolean' },
									{ name: 'JSON', value: 'json' },
									{ name: 'Number', value: 'number' },
									{ name: 'String', value: 'string' },
								],
								default: 'string',
							},
							{
								displayName: 'Value',
								name: 'stringValue',
								type: 'string',
								default: '',
								displayOptions: { show: { type: ['string'] } },
							},
							{
								displayName: 'Value',
								name: 'numberValue',
								type: 'number',
								default: 0,
								displayOptions: { show: { type: ['number'] } },
							},
							{
								displayName: 'Value',
								name: 'booleanValue',
								type: 'boolean',
								default: false,
								description: 'Whether the argument is true or false',
								displayOptions: { show: { type: ['boolean'] } },
							},
							{
								displayName: 'Value',
								name: 'jsonValue',
								type: 'json',
								default: '{}',
								description: 'An object, array, or null',
								displayOptions: { show: { type: ['json'] } },
							},
						],
					},
				],
			},
			{
				displayName: 'Arguments',
				name: 'argumentsJson',
				type: 'json',
				required: true,
				default: '{}',
				description: 'The arguments as a JSON object',
				displayOptions: { show: { resource: ['function'], specifyArguments: ['json'] } },
			},
			{
				displayName: 'Return All',
				name: 'returnAll',
				type: 'boolean',
				default: false,
				description: 'Whether to return all results or only up to a given limit',
				displayOptions: { show: { resource: ['function'], operation: ['paginatedQuery'] } },
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: { minValue: 1 },
				default: 50,
				description: 'Max number of results to return',
				displayOptions: {
					show: { resource: ['function'], operation: ['paginatedQuery'], returnAll: [false] },
				},
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: { resource: ['function'], operation: ['query', 'mutation', 'action'] },
				},
				options: [
					{
						displayName: 'Include Logs',
						name: 'includeLogs',
						type: 'boolean',
						default: false,
						description:
							'Whether to return one item with the result in "value" and the function logs in "logLines"',
					},
					{
						displayName: 'Split Lists Into Items',
						name: 'splitLists',
						type: 'boolean',
						default: true,
						description:
							'Whether to output one item for each entry when the function returns a list',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const operation = this.getNodeParameter('operation', i);
				const functionPath = this.getNodeParameter('functionPath', i);
				if (typeof functionPath !== 'string' || functionPath.trim() === '') {
					throw new NodeOperationError(this.getNode(), 'Enter the name of a function', {
						itemIndex: i,
						description: 'For example: messages:list',
					});
				}
				const path = normalizeFunctionPath(functionPath);
				const args = getArguments.call(this, i);

				let results: IDataObject[];
				if (operation === 'paginatedQuery') {
					results = toItems(await runPaginatedQuery.call(this, path, args, i), true);
				} else if (!isFunctionType(operation)) {
					// The operation is part of the request URL.
					throw new NodeOperationError(this.getNode(), 'The operation is not supported', {
						itemIndex: i,
					});
				} else {
					const options = this.getNodeParameter('options', i, {});
					const { value, logLines } = await callFunction.call(this, operation, path, args, i);
					results = options.includeLogs
						? [{ value, logLines } as IDataObject]
						: toItems(value, options.splitLists !== false);
				}

				for (const json of results) returnData.push({ json, pairedItem: { item: i } });
			} catch (error) {
				if (this.continueOnFail()) {
					const { message, description } = error as NodeApiError;
					returnData.push({
						// n8n 1.x sends an item with other fields to the success output.
						json: { error: message, ...(description ? { message: description } : {}) },
						pairedItem: { item: i },
					});
					continue;
				}
				// Both classes return the original error if it already has the same type.
				if (error instanceof NodeOperationError) {
					throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
				}
				throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
