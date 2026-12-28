import type { IDataObject } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import { afterEach, describe, expect, it } from 'vitest';

import { runNode, success } from './context';
import { startServer, type MockReply, type RecordedRequest } from './server.mjs';

let server: Awaited<ReturnType<typeof startServer>>;
afterEach(() => server?.close());

type Options = Partial<Parameters<typeof runNode>[0]>;

async function run(
	reply: (request: RecordedRequest) => MockReply | 'reset',
	parameters: IDataObject | ((i: number) => IDataObject) = {},
	options: Options = {},
) {
	server = await startServer(reply);
	const withPath = (i: number) => ({
		functionPath: 'tasks:list',
		...(typeof parameters === 'function' ? parameters(i) : parameters),
	});
	return await runNode({
		credentials: { deploymentUrl: server.url, authentication: 'none' },
		parameters: withPath,
		...options,
	});
}
const echo = (request: RecordedRequest) => success(request.body.args);
const failure = async (promise: Promise<unknown>) =>
	await promise.then(
		() => {
			throw new Error('Expected an error');
		},
		(error: NodeApiError) => error,
	);

describe('functions', () => {
	it.each(['query', 'mutation', 'action'])('sends a %s', async (operation) => {
		const args = { text: 'héllo 😀 "q" \\ \u0000', nested: { list: [1, null, { a: true }] } };
		const output = await run(echo, { operation, argumentsJson: args, functionPath: 'api.a.b.c' });
		expect(output).toEqual([{ json: args, pairedItem: { item: 0 } }]);
		expect(server.requests).toHaveLength(1);
		expect(server.requests[0]).toMatchObject({
			method: 'POST',
			url: `/api/${operation}`,
			body: { path: 'a/b:c', args, format: 'json' },
		});
		expect(server.requests[0].headers.authorization).toBeUndefined();
	});

	it('sends nothing when there are no items', async () => {
		expect(await run(echo, {}, { items: [] })).toEqual([]);
		expect(server.requests).toHaveLength(0);
	});

	it('links each output item to its input item', async () => {
		const output = await run(() => success([1, 2]), {}, { items: [{}, {}] });
		expect(output.map((item) => item.pairedItem)).toEqual([
			{ item: 0 },
			{ item: 0 },
			{ item: 1 },
			{ item: 1 },
		]);
	});

	it.each([
		[{}, [{ value: 1 }, { a: 2 }]],
		[{ splitLists: false }, [{ value: [1, { a: 2 }] }]],
		[{ includeLogs: true }, [{ value: [1, { a: 2 }], logLines: ['[LOG] hi'] }]],
	])('applies the options %j', async (options, expected) => {
		const output = await run(() => success([1, { a: 2 }]), { options });
		expect(output.map((item) => item.json)).toEqual(expected);
	});

	it('accepts a response without logs', async () => {
		const reply = () => ({ body: { status: 'success', value: null } });
		const [item] = await run(reply, { options: { includeLogs: true } });
		expect(item.json).toEqual({ value: null, logLines: [] });
	});

	it('returns a very long list', async () => {
		const list = Array.from({ length: 200_000 }, (_, i) => i);
		expect(await run(() => success(list))).toHaveLength(200_000);
	});

	it('does not change object prototypes', async () => {
		const argumentsJson =
			'{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}';
		await run(() => ({ body: `{"status":"success","value":${argumentsJson}}` }), { argumentsJson });
		expect(({} as IDataObject).polluted).toBeUndefined();
	});

	it('only sends supported operations', async () => {
		const error = await failure(run(echo, { operation: '../admin' }));
		expect(error.message).toBe('The operation is not supported');
		expect(server.requests).toHaveLength(0);
	});

	it.each([undefined, null, '', '  ', 5])('rejects the function name %j', async (functionPath) => {
		const error = await failure(run(echo, { functionPath }));
		expect(error.message).toBe('Enter the name of a function');
	});
});

describe('arguments', () => {
	it.each(['{bad', '[1]', 'null', '"text"'])('rejects the JSON %j', async (argumentsJson) => {
		const error = await failure(run(echo, { argumentsJson }));
		expect(error).toBeInstanceOf(NodeOperationError);
		expect(error.message).toBe('Arguments must be a valid JSON object');
	});

	it('sends fields, and no arguments when there are no fields', async () => {
		const argument = [{ name: 'n', type: 'number', numberValue: '1.5' }];
		const fields = { specifyArguments: 'fields', argumentFields: { argument } };
		expect((await run(echo, fields))[0].json).toEqual({ n: 1.5 });
		server.close();
		await run(echo, { specifyArguments: 'fields', argumentFields: {} });
		expect(server.requests[0].body.args).toEqual({});
	});

	it('sends nothing when a field has no value', async () => {
		const argument = [{ name: 'price', type: 'number', numberValue: undefined }];
		const error = await failure(
			run(echo, {
				operation: 'mutation',
				specifyArguments: 'fields',
				argumentFields: { argument },
			}),
		);
		expect(error.message).toBe('Argument "price" is not a number');
		expect(error.context.itemIndex).toBe(0);
		expect(server.requests).toHaveLength(0);
	});
});

describe('paginated query', () => {
	const pages =
		(total: number) =>
		({ body }: RecordedRequest) => {
			const { cursor, numItems } = body.args.paginationOpts as { cursor: string; numItems: number };
			const start = Number(cursor ?? 0);
			const end = Math.min(start + numItems, total);
			const page = Array.from({ length: end - start }, (_, i) => ({ n: start + i }));
			return success({ page, isDone: end >= total, continueCursor: String(end) });
		};
	const operation = 'paginatedQuery';

	it('gets all pages', async () => {
		const output = await run(pages(250), { operation, returnAll: true });
		expect(output.map((item) => item.json.n)).toEqual(Array.from({ length: 250 }, (_, i) => i));
		expect(server.requests).toHaveLength(3);
	});

	it.each([
		[1, [1]],
		[100, [100]],
		['130', [100, 30]],
	])('stops at the limit %j', async (limit, sizes) => {
		const argumentsJson = { paginationOpts: 'replaced' };
		const output = await run(pages(1000), { operation, returnAll: false, limit, argumentsJson });
		expect(output).toHaveLength(Number(limit));
		expect(
			server.requests.map(({ body }) => (body.args.paginationOpts as IDataObject).numItems),
		).toEqual(sizes);
	});

	it.each([0, -1, 1.5, 'abc', undefined, NaN])('rejects the limit %j', async (limit) => {
		const error = await failure(run(pages(10), { operation, returnAll: false, limit }));
		expect(error.message).toBe('Limit must be a whole number of 1 or more');
		expect(server.requests).toHaveLength(0);
	});

	it('continues after an empty page', async () => {
		const output = await run(
			({ body }) =>
				(body.args.paginationOpts as IDataObject).cursor === null
					? success({ page: [], isDone: false, continueCursor: 'a' })
					: success({ page: [1], isDone: true, continueCursor: 'b' }),
			{ operation, returnAll: true },
		);
		expect(output).toHaveLength(1);
	});

	it('stops when cursors repeat', async () => {
		let count = 0;
		await run(
			() => success({ page: [1], isDone: false, continueCursor: count++ % 2 ? 'a' : 'b' }),
			{ operation, returnAll: true },
		);
		expect(server.requests).toHaveLength(3);
	});

	it.each([null, [], { page: 'x' }, 5])('rejects the result %j', async (value) => {
		const error = await failure(run(() => success(value), { operation, returnAll: true }));
		expect(error.message).toBe('This function does not return pages');
	});
});

describe('errors', () => {
	it('shows an application error', async () => {
		const error = await failure(
			run(() => ({
				status: 560,
				body: { status: 'error', errorMessage: 'Server Error', errorData: { message: 'Too many' } },
			})),
		);
		expect(error).toBeInstanceOf(NodeOperationError);
		expect(error.message).toBe('Too many');
	});

	it.each([
		[308, 'redirects'],
		[400, 'Check the deployment URL'],
		[401, 'Check the deployment URL'],
		[403, 'Check the deployment URL'],
		[404, 'Check the deployment URL'],
		[409, 'Check the deployment URL'],
		[422, 'Check the deployment URL'],
		[429, 'Try again later'],
		[500, 'Try again later'],
		[503, 'Try again later'],
	])('explains HTTP %i', async (status, hint) => {
		const error = await failure(run(() => ({ status, body: { code: 'X', message: 'Because' } })));
		expect(error).toBeInstanceOf(NodeApiError);
		expect(error).toMatchObject({ message: 'Because', httpCode: String(status) });
		expect(error.description).toContain(hint);
	});

	it.each([
		'<html>secret page</html>',
		'',
		'{"status":"succ',
		'[]',
		'null',
		'{}',
		'{"status":"success"}',
		'{"status":"error"}',
		'{"message":5}',
	])('does not repeat the unexpected response %j', async (body) => {
		const error = await failure(run(() => ({ body })));
		expect(error.message).toBe('Convex returned an unexpected response');
		expect(JSON.stringify(error)).not.toContain('secret page');
	});

	it('does not send the arguments to a redirect target', async () => {
		const target = await startServer(() => success(1));
		const headers = { location: `${target.url}/x` };
		await failure(run(() => ({ status: 307, body: '', headers }), { argumentsJson: { pii: 1 } }));
		target.close();
		expect(target.requests).toHaveLength(0);
	});

	it('wraps a network error', async () => {
		expect(await failure(run(() => 'reset'))).toBeInstanceOf(NodeApiError);
	});

	it('continues with the other items when the setting is on', async () => {
		const output = await run(echo, (i) => ({ argumentsJson: i === 1 ? '{bad' : { i } }), {
			items: [{}, {}, {}],
			continueOnFail: true,
		});
		expect(output).toEqual([
			{ json: { i: 0 }, pairedItem: { item: 0 } },
			{
				json: {
					error: 'Arguments must be a valid JSON object',
					message: 'For example: {"title": "Buy milk"}',
				},
				pairedItem: { item: 1 },
			},
			{ json: { i: 2 }, pairedItem: { item: 2 } },
		]);
	});
});

describe('errors in the output', () => {
	const outputOf = async (errorMessage: string) =>
		(
			await run(() => ({ body: { status: 'error', errorMessage } }), {}, { continueOnFail: true })
		)[0].json;

	it('includes the details from Convex', async () => {
		expect(
			await outputOf(
				'[Request ID: r1] Server Error\nArgumentValidationError: Value does not match validator.\nPath: .n\nValue: "1"\nValidator: v.float64()\n\n',
			),
		).toEqual({
			error: 'ArgumentValidationError: Value does not match validator.',
			message: 'Path: .n\nValue: "1"\nValidator: v.float64()\nRequest ID: r1',
		});
	});

	it('has no message when there are no details', async () => {
		expect(await outputOf('Failed')).toEqual({ error: 'Failed' });
	});
});

describe('credentials', () => {
	it('uses the credential of each item', async () => {
		await run(
			echo,
			{},
			{
				items: [{}, {}],
				credentials: (i) => ({
					deploymentUrl: server.url,
					authentication: 'userToken',
					userToken: ['alice', 'bob'][i],
				}),
			},
		);
		expect(server.requests.map((request) => request.headers.authorization)).toEqual([
			'Bearer alice',
			'Bearer bob',
		]);
	});

	it.each([undefined, '', 'acoustic-panther-728.convex.cloud', 'file:///etc/passwd', 'https://'])(
		'rejects the deployment URL %j',
		async (deploymentUrl) => {
			const credentials = { deploymentUrl, authentication: 'none' };
			const error = await failure(run(echo, {}, { credentials }));
			expect(error.message).toBe('The deployment URL is not valid');
		},
	);
});
