import type { IDataObject, IExecuteFunctions, IHttpRequestOptions, INode } from 'n8n-workflow';

import { ConvexApi } from '../credentials/ConvexApi.credentials';
import { Convex } from '../nodes/Convex/Convex.node';
import type { MockReply } from './server.mjs';

export const success = (value: unknown): MockReply => ({
	body: { status: 'success', value, logLines: ['[LOG] hi'] },
});

/** n8n keeps the text when a response is not JSON. */
function parse(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

interface RunOptions {
	items?: IDataObject[];
	continueOnFail?: boolean;
	/** The credential for each item. n8n resolves expressions in credentials for each item. */
	credentials: IDataObject | ((itemIndex: number) => IDataObject);
	/** Parameters, or a function that gives the parameters of one item. */
	parameters: IDataObject | ((itemIndex: number) => IDataObject);
}

/** Runs `execute()` with the behavior of n8n that this node uses, and real HTTP requests. */
export async function runNode(options: RunOptions) {
	const { items = [{}], continueOnFail = false } = options;
	const node: INode = {
		id: '1',
		name: 'Convex',
		type: 'n8n-nodes-convex-db.convex',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		credentials: { convexApi: { id: 'c1', name: 'Convex account' } },
	};
	const forItem = (source: RunOptions['parameters'], i: number) =>
		typeof source === 'function' ? source(i) : source;
	const getCredentials = async (_type: string, itemIndex = 0) =>
		forItem(options.credentials, itemIndex);

	const context = {
		getInputData: () => items.map((json) => ({ json })),
		getNode: () => node,
		continueOnFail: () => continueOnFail,
		getCredentials,
		getNodeParameter: (name: string, itemIndex: number, fallback?: unknown) => {
			const defaults = { operation: 'query', specifyArguments: 'json', argumentsJson: '{}' };
			let value: unknown = { ...defaults, ...forItem(options.parameters, itemIndex) };
			for (const key of name.split('.')) value = (value as IDataObject | undefined)?.[key];
			return value === undefined ? fallback : value;
		},
		helpers: {
			async httpRequestWithAuthentication(
				type: string,
				request: IHttpRequestOptions,
				additional?: { credentialsDecrypted?: { data?: IDataObject } },
			) {
				// n8n does not know the item here, so its default is the first item.
				const data = additional?.credentialsDecrypted?.data ?? (await getCredentials(type));
				const signed = await new ConvexApi().authenticate(data as never, request);
				const response = await fetch(`${signed.baseURL}${signed.url}`, {
					method: signed.method,
					headers: { 'content-type': 'application/json', ...(signed.headers as object) },
					body: JSON.stringify(signed.body),
					redirect: signed.disableFollowRedirect ? 'manual' : 'follow',
				});
				const text = await response.text();
				return { statusCode: response.status, body: parse(text), headers: {} };
			},
		},
	};
	const [output] = await new Convex().execute.call(context as unknown as IExecuteFunctions);
	return output;
}
