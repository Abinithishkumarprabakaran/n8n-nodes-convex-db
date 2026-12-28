import type { IDataObject } from 'n8n-workflow';

export type FunctionType = 'query' | 'mutation' | 'action';

export interface ArgumentField {
	name: string;
	type: 'string' | 'number' | 'boolean' | 'json';
	// An expression can return a value of any type.
	stringValue?: unknown;
	numberValue?: unknown;
	booleanValue?: unknown;
	jsonValue?: unknown;
}

export type ConvexResponse =
	| { status: 'success'; value: unknown; logLines?: string[] }
	| { status: 'error'; errorMessage: string; errorData?: unknown; logLines?: string[] };

const FUNCTION_TYPES: readonly string[] = ['query', 'mutation', 'action'];

export function isFunctionType(value: unknown): value is FunctionType {
	return typeof value === 'string' && FUNCTION_TYPES.includes(value);
}

export function isRecord(value: unknown): value is IDataObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isConvexResponse(value: unknown): value is ConvexResponse {
	if (!isRecord(value)) return false;
	return (
		(value.status === 'success' && 'value' in value) ||
		(value.status === 'error' && typeof value.errorMessage === 'string')
	);
}

/**
 * The HTTP API needs `folder/file:function`. People often paste the client
 * form instead, for example `api.folder.file.function`.
 */
export function normalizeFunctionPath(input: string): string {
	const path = input.trim();
	const clientReference = /^(?:api|internal)\.(.+)$/.exec(path);
	if (!clientReference) return path;

	const parts = clientReference[1].split('.');
	const functionName = parts.pop() ?? '';
	return parts.length > 0 ? `${parts.join('/')}:${functionName}` : functionName;
}

/** Returns the parsed object, or `undefined` if the input is not a JSON object. */
export function parseJsonObject(input: unknown): IDataObject | undefined {
	if (isRecord(input)) return input;
	if (typeof input !== 'string') return undefined;
	if (input.trim() === '') return {};
	try {
		const parsed: unknown = JSON.parse(input);
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function toNumber(value: unknown): number | undefined {
	const result = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	return typeof result === 'number' && Number.isFinite(result) ? result : undefined;
}

function toBoolean(value: unknown): boolean | undefined {
	if (value === 'true') return true;
	if (value === 'false') return false;
	return typeof value === 'boolean' ? value : undefined;
}

function toText(value: unknown): string | undefined {
	// Dates are objects that become text in JSON.
	const plain: unknown = isRecord(value) ? JSON.parse(JSON.stringify(value)) : value;
	if (typeof plain === 'number' || typeof plain === 'boolean') return String(plain);
	return typeof plain === 'string' ? plain : undefined;
}

function toJsonValue(value: unknown): unknown {
	if (typeof value !== 'string') return value;
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

/**
 * Throws an `Error` if a value does not fit the selected type. A default in its
 * place would write wrong data when an expression has no result.
 */
export function argumentsFromFields(fields: ArgumentField[]): IDataObject {
	const args = new Map<string, unknown>();
	for (const { name, type, ...values } of fields) {
		if (typeof name !== 'string' || name === '') throw new Error('An argument has no name');
		if (args.has(name)) throw new Error(`Argument "${name}" is set more than once`);

		let value: unknown;
		let expected: string;
		switch (type) {
			case 'number':
				value = toNumber(values.numberValue);
				expected = 'a number';
				break;
			case 'boolean':
				value = toBoolean(values.booleanValue);
				expected = 'a boolean';
				break;
			case 'json':
				value = toJsonValue(values.jsonValue);
				expected = 'valid JSON';
				break;
			default:
				value = toText(values.stringValue);
				expected = 'a string';
		}
		if (value === undefined) throw new Error(`Argument "${name}" is not ${expected}`);
		args.set(name, value);
	}
	return Object.fromEntries(args) as IDataObject;
}

/** n8n items must be objects, so other values go in a `value` field. */
export function toItems(value: unknown, splitArrays: boolean): IDataObject[] {
	const values: unknown[] = splitArrays && Array.isArray(value) ? value : [value];
	return values.map((entry) => (isRecord(entry) ? entry : ({ value: entry } as IDataObject)));
}

/** Convex controls this text, so the pattern must not backtrack on long lines. */
function isStackFrame(line: string): boolean {
	return line.startsWith('at ') && /(?::\d+:\d+\)?|\((?:native|<anonymous>)\))$/.test(line);
}

/**
 * Convex starts errors with a request ID and "Server Error", and can end them
 * with a stack trace. Put the useful line first and keep the rest as details.
 */
export function describeFunctionError(
	errorMessage: string,
	errorData: unknown,
): { message: string; description: string } {
	const requestId = /^\[Request ID: ([^\]]+)\]/.exec(errorMessage)?.[1];
	const lines = errorMessage
		.replace(/^\[Request ID: [^\]]+\]\s*/, '')
		.replace(/^Server Error\s*/, '')
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line !== '' && !isStackFrame(line));

	const [firstLine = 'The Convex function failed', ...otherLines] = lines;
	const details = [...otherLines];
	if (errorData !== undefined) {
		details.push(
			`Error data: ${typeof errorData === 'string' ? errorData : JSON.stringify(errorData)}`,
		);
	}
	if (requestId) details.push(`Request ID: ${requestId}`);

	const dataMessage = isRecord(errorData) ? errorData.message : errorData;
	return {
		message:
			typeof dataMessage === 'string' && dataMessage !== ''
				? dataMessage
				: firstLine.replace(/^Uncaught (?:Error: )?/, ''),
		description: details.join('\n'),
	};
}
