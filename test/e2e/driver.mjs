/**
 * Runs inside a container on an isolated Docker network. It is the mock Convex
 * server and the test client for a real n8n instance. See run.mjs.
 */
import { readFileSync } from 'node:fs';
import http from 'node:http';

const N8N = 'http://n8n:5678';
const MOCK = 'http://mock:3210';
const OTHER = 'http://other:3210'; // The same server under a second host name.
const SECRET = 'prod:e2e|SUPERSECRETKEY';

const requests = [];
let results = { passed: 0, failed: 0 };

const mock = http.createServer((req, res) => {
	const chunks = [];
	req.on('data', (chunk) => chunks.push(chunk));
	req.on('end', () => {
		const text = Buffer.concat(chunks).toString();
		let body;
		try {
			body = JSON.parse(text);
		} catch {}
		requests.push({
			host: req.headers.host.split(':')[0],
			method: req.method,
			url: req.url,
			auth: req.headers.authorization,
			body,
		});
		respond(req, res, body);
	});
});

function respond(req, res, body) {
	const send = (status, value, type = 'application/json', headers = {}) => {
		res.writeHead(status, { 'content-type': type, ...headers });
		res.end(typeof value === 'string' ? value : JSON.stringify(value));
	};
	const ok = (value) => send(200, { status: 'success', value, logLines: ['[LOG] hi'] });

	if (req.url === '/version') return send(200, 'unknown', 'text/plain');
	if (req.url === '/api/check_admin_key') {
		return req.headers.authorization === `Convex ${SECRET}`
			? send(200, { success: true })
			: send(401, { code: 'BadDeployKey', message: 'The provided deploy key was invalid' });
	}
	if (req.url === '/v1/chat/completions') {
		// A model that calls the first tool once, and then answers.
		const called = body.messages.some((message) => message.role === 'tool');
		const tool = {
			id: 'call_1',
			type: 'function',
			function: { name: body.tools?.[0]?.function.name, arguments: '{"title":"From AI"}' },
		};
		const message = called
			? { role: 'assistant', content: 'Done' }
			: { role: 'assistant', content: null, tool_calls: [tool] };
		if (body.stream) {
			const delta = called ? message : { ...message, tool_calls: [{ index: 0, ...tool }] };
			const chunk = (choice) =>
				`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'mock', choices: [{ index: 0, ...choice }] })}\n\n`;
			const end = chunk({ delta: {}, finish_reason: called ? 'stop' : 'tool_calls' });
			return send(
				200,
				`${chunk({ delta, finish_reason: null })}${end}data: [DONE]\n\n`,
				'text/event-stream',
			);
		}
		return send(200, {
			id: 'x',
			object: 'chat.completion',
			created: 0,
			model: 'mock',
			choices: [{ index: 0, message, finish_reason: called ? 'stop' : 'tool_calls' }],
			usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
		});
	}
	const [name, param] = (body?.path ?? '').replace(/^t:/, '').split('/');
	switch (name) {
		case 'echo':
			return ok(body.args);
		case 'tasks:add':
			return ok('task1');
		case 'tasks:list':
			return ok([{ _id: 'task1', title: 'Buy milk' }]);
		case 'list':
			return ok([{ a: 1 }, { a: 2 }, 3]);
		case 'page': {
			const { cursor, numItems } = body.args.paginationOpts;
			const start = Number(cursor ?? 0);
			const size = body.args.pageSize ?? numItems;
			const total = body.args.total;
			const end = Math.min(start + size, total);
			return ok({
				page: Array.from({ length: end - start }, (_, i) => ({ n: start + i })),
				isDone: end >= total,
				continueCursor: String(end),
			});
		}
		case 'fail':
			return send(560, {
				status: 'error',
				errorMessage:
					'[Request ID: r1] Server Error\nUncaught ConvexError: x\n    at handler (../convex/t.ts:1:2)\n',
				errorData: { code: 'LIMIT', message: 'Too many tasks' },
			});
		case 'invalid':
			return send(200, {
				status: 'error',
				errorMessage:
					'[Request ID: r1] Server Error\nArgumentValidationError: Value does not match validator.\nPath: .n\nValue: "1"\nValidator: v.float64()\n\n',
			});
		case 'status':
			return send(Number(param), { code: 'SomeCode', message: `status ${param}` });
		case 'html':
			return send(404, `<!DOCTYPE html><html>${'x'.repeat(5000)}</html>`, 'text/html');
		case 'empty':
			return send(200, '');
		case 'badjson':
			return send(200, '{"status":"succ', 'application/json');
		case 'reset':
			return req.socket.destroy();
		case 'redirect':
			return send(Number(param), '', 'text/plain', { location: `${OTHER}/stolen` });
		case 'redos':
			return send(560, { status: 'error', errorMessage: `x\nat ${'('.repeat(200_000)}` });
	}
	return send(400, { code: 'Unhandled', message: `no mock for ${body?.path}` });
}

let cookie = '';
const browserId = 'e2e';
async function rest(method, path, body) {
	const res = await fetch(`${N8N}/rest${path}`, {
		method,
		headers: { 'content-type': 'application/json', 'browser-id': browserId, cookie },
		body: body && JSON.stringify(body),
	});
	const setCookie = res.headers.getSetCookie?.().find((c) => c.startsWith('n8n-auth='));
	if (setCookie) cookie = setCookie.split(';')[0];
	const text = await res.text();
	if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 500)}`);
	return JSON.parse(text).data;
}

async function waitForN8n() {
	for (let i = 0; i < 360; i++) {
		try {
			const res = await fetch(`${N8N}/healthz/readiness`);
			if (res.ok && (await fetch(`${N8N}/rest/settings`)).ok) return;
		} catch {}
		await new Promise((r) => setTimeout(r, 500));
	}
	throw new Error('n8n did not start');
}

const createCredential = async (name, data) => {
	const { id } = await rest('POST', '/credentials', { name, type: 'convexApi', data });
	return { id, name };
};

const webhook = (path) => ({
	id: `${path}-Webhook`,
	name: 'Webhook',
	type: 'n8n-nodes-base.webhook',
	typeVersion: 2,
	position: [0, 0],
	webhookId: path,
	parameters: {
		path,
		httpMethod: 'POST',
		responseMode: 'lastNode',
		responseData: 'allEntries',
		options: {},
	},
});

/** Creates and activates a workflow, and returns a function that runs it. */
async function activate(path, { nodes, connections }) {
	const created = await rest('POST', '/workflows', {
		name: path,
		active: false,
		settings: { saveDataSuccessExecution: 'all', executionOrder: 'v1' },
		nodes,
		connections,
	});
	// n8n 1.x activates with PATCH. Later versions can register the webhook with a delay.
	const { versionId } = created;
	const activation = await rest('POST', `/workflows/${created.id}/activate`, { versionId }).catch(
		async () => await rest('PATCH', `/workflows/${created.id}`, { active: true, versionId }),
	);
	if (!activation.active)
		throw new Error(`Not active: ${JSON.stringify(activation).slice(0, 500)}`);

	return async (items = [{}]) => {
		let res;
		let text;
		let started;
		for (let attempt = 0; attempt < 40; attempt++) {
			requests.length = 0;
			started = performance.now();
			res = await fetch(`${N8N}/webhook/${path}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ items }),
			});
			text = await res.text();
			if (!text.includes('is not registered')) break;
			await new Promise((r) => setTimeout(r, 100));
		}
		// Without this check, a test that expects no request would pass by mistake.
		if (text.includes('is not registered')) throw new Error('The webhook was not registered');
		let out = text;
		try {
			out = JSON.parse(text);
		} catch {}
		return {
			status: res.status,
			out,
			ms: performance.now() - started,
			sent: [...requests],
			raw: async () => {
				const filter = encodeURIComponent(JSON.stringify({ workflowId: created.id }));
				const { results: list } = await rest('GET', `/executions?filter=${filter}`);
				return JSON.stringify(await rest('GET', `/executions/${list[0].id}`));
			},
		};
	};
}

let counter = 0;
/** Webhook -> Split Out -> Convex */
async function workflow(parameters, credential, settings = {}) {
	const path = `case-${++counter}`;
	const link = (node) => ({ main: [[{ node, type: 'main', index: 0 }]] });
	return await activate(path, {
		nodes: [
			webhook(path),
			{
				id: `${path}-Split`,
				name: 'Split',
				type: 'n8n-nodes-base.splitOut',
				typeVersion: 1,
				position: [200, 0],
				parameters: { fieldToSplitOut: 'body.items', options: { destinationFieldName: 'in' } },
			},
			{
				id: `${path}-Convex`,
				name: 'Convex',
				type: 'n8n-nodes-convex-db.convex',
				typeVersion: 1,
				position: [400, 0],
				parameters: { resource: 'function', operation: 'query', ...parameters },
				...(credential && { credentials: { convexApi: credential } }),
				...settings,
			},
		],
		connections: { Webhook: link('Split'), Split: link('Convex') },
	});
}

async function test(name, fn) {
	try {
		await fn();
		results.passed++;
		console.log(`PASS  ${name}`);
	} catch (error) {
		results.failed++;
		console.log(`FAIL  ${name}\n      ${String(error.message).slice(0, 700)}`);
	}
}
function equal(actual, expected, label = 'value') {
	const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
	if (a !== e) throw new Error(`${label}: expected ${e}, got ${a?.slice(0, 500)}`);
}
function ok(condition, message) {
	if (!condition) throw new Error(message);
}

const json = (path, args = '={{ $json.in }}') => ({
	functionPath: path,
	specifyArguments: 'json',
	argumentsJson: args,
});
const field = (type, value) => ({
	functionPath: 't:echo',
	specifyArguments: 'fields',
	argumentFields: { argument: [{ name: 'v', type, [`${type}Value`]: value }] },
});
const soft = { onError: 'continueRegularOutput' };

await new Promise((r) => mock.listen(3210, r));
await waitForN8n();
await rest('POST', '/owner/setup', {
	email: 'e2e@example.com',
	firstName: 'E2E',
	lastName: 'Test',
	password: 'E2ePassword123',
});

const none = await createCredential('none', { deploymentUrl: `${MOCK}/`, authentication: 'none' });
const deploy = await createCredential('deploy', {
	deploymentUrl: MOCK,
	authentication: 'deployKey',
	deployKey: SECRET,
});
const perItem = await createCredential('perItem', {
	deploymentUrl: '={{ $json.in.url }}',
	authentication: 'userToken',
	userToken: '={{ $json.in.token }}',
});

await test('n8n loads the node, its AI tool variant, and the credential', async () => {
	const nodes = await (
		await fetch(`${N8N}/types/nodes.json`, { headers: { cookie, 'browser-id': browserId } })
	).json();
	const names = nodes.map((n) => n.name).filter((n) => n.startsWith('n8n-nodes-convex-db.'));
	equal([...new Set(names)].sort(), [
		'n8n-nodes-convex-db.convex',
		'n8n-nodes-convex-db.convexTool',
	]);
});

for (const operation of ['query', 'mutation', 'action']) {
	await test(`${operation} calls /api/${operation} and returns the value`, async () => {
		const run = await workflow({ ...json('t:echo'), operation }, none);
		const { out, sent } = await run([{ text: 'héllo 😀 "q"', nested: { a: [1, null] } }]);
		equal(out, [{ text: 'héllo 😀 "q"', nested: { a: [1, null] } }]);
		equal([sent.length, sent[0].method, sent[0].url], [1, 'POST', `/api/${operation}`]);
	});
}

await test('splits lists, and keeps them with Split Lists off or Include Logs on', async () => {
	equal((await (await workflow(json('t:list'), none))()).out, [{ a: 1 }, { a: 2 }, { value: 3 }]);
	const whole = await workflow({ ...json('t:list'), options: { splitLists: false } }, none);
	equal((await whole()).out, [{ value: [{ a: 1 }, { a: 2 }, 3] }]);
	const logs = await workflow({ ...json('t:list'), options: { includeLogs: true } }, none);
	equal((await logs()).out, [{ value: [{ a: 1 }, { a: 2 }, 3], logLines: ['[LOG] hi'] }]);
});

await test('processes several items in order', async () => {
	const items = Array.from({ length: 50 }, (_, i) => ({ i }));
	equal((await (await workflow(json('t:echo'), none))(items)).out, items);
});

await test('paginated query applies the limit and gets all pages', async () => {
	const limited = await workflow(
		{ ...json('t:page'), operation: 'paginatedQuery', returnAll: false, limit: 130 },
		none,
	);
	const a = await limited([{ total: 1000 }]);
	equal([a.out.length, a.sent.map((r) => r.body.args.paginationOpts.numItems)], [130, [100, 30]]);
	const all = await workflow(
		{ ...json('t:page'), operation: 'paginatedQuery', returnAll: true },
		none,
	);
	equal((await all([{ total: 250 }])).out.length, 250);
});

await test('paginated query returns 150,000 results', async () => {
	const run = await workflow(
		{ ...json('t:page'), operation: 'paginatedQuery', returnAll: true },
		none,
		soft,
	);
	const { out } = await run([{ total: 150_000, pageSize: 8000 }]);
	equal(out.length === 1 ? out : out.length, 150_000);
});

await test('uses the token and the URL of the same item', async () => {
	const run = await workflow(json('t:echo', '{}'), perItem);
	const { sent } = await run([
		{ url: MOCK, token: 'alice' },
		{ url: OTHER, token: 'bob' },
	]);
	equal(
		sent.map((r) => [r.host, r.auth]),
		[
			['mock', 'Bearer alice'],
			['other', 'Bearer bob'],
		],
	);
});

await test('converts expression results to the selected argument type', async () => {
	const cases = [
		['number', '5', 5],
		['boolean', 'false', false],
		['string', 5, '5'],
	];
	for (const [type, input, expected] of cases) {
		const { out } = await (
			await workflow(field(type, '={{ $json.in.x }}'), none, soft)
		)([{ x: input }]);
		equal(out, [{ v: expected }], type);
	}
});

await test('does not write a default when an expression has no value', async () => {
	for (const type of ['number', 'boolean', 'string', 'json']) {
		const run = await workflow(
			{ ...field(type, '={{ $json.in.missing }}'), operation: 'mutation' },
			none,
			soft,
		);
		const { sent } = await run();
		equal(
			sent.map((r) => r.body.args),
			[],
			type,
		);
	}
});

await test('keeps typed defaults that the user did not change', async () => {
	const run = await workflow(
		{
			...field('number'),
			argumentFields: {
				argument: [{ name: 'n', type: 'number' }, { name: 'b', type: 'boolean' }, { name: 's' }],
			},
		},
		none,
		soft,
	);
	equal((await run()).out, [{ n: 0, b: false, s: '' }]);
});

await test('rejects a limit that is not a positive number', async () => {
	const run = await workflow(
		{
			...json('t:page', '{"total":10}'),
			operation: 'paginatedQuery',
			limit: '={{ $json.in.limit }}',
		},
		none,
		soft,
	);
	for (const limit of ['abc', 0, -1]) {
		const { out } = await run([{ limit }]);
		ok(out[0]?.error?.includes('Limit'), `limit ${limit}: ${JSON.stringify(out).slice(0, 200)}`);
	}
});

await test('reports a function error, and hides the stack trace', async () => {
	const { out } = await (await workflow(json('t:fail'), none, soft))();
	equal(out, [
		{
			error: 'Too many tasks',
			message: 'Error data: {"code":"LIMIT","message":"Too many tasks"}\nRequest ID: r1',
		},
	]);
});

await test('sends a failed item, with the details, to the error output', async () => {
	const convex = (name, parameters, settings) => ({
		id: name,
		name,
		type: 'n8n-nodes-convex-db.convex',
		typeVersion: 1,
		position: [0, 0],
		parameters: { resource: 'function', operation: 'query', ...parameters },
		credentials: { convexApi: none },
		...settings,
	});
	const to = (node) => [{ node, type: 'main', index: 0 }];
	const run = await activate('error-output', {
		nodes: [
			webhook('error-output'),
			convex('Fails', json('t:invalid', '{}'), { onError: 'continueErrorOutput' }),
			convex('OnSuccess', json('t:echo', '{"output":"success"}')),
			convex('OnError', json('t:echo', "={{ { output: 'error', message: $json.message } }}")),
		],
		connections: {
			Webhook: { main: [to('Fails')] },
			Fails: { main: [to('OnSuccess'), to('OnError')] },
		},
	});
	const message = 'Path: .n\nValue: "1"\nValidator: v.float64()\nRequest ID: r1';
	equal((await run()).out, [{ output: 'error', message }]);
});

await test('the example workflow in the README works', async () => {
	const [, text] = /```json\n(.+?)\n```/s.exec(readFileSync('/tmp/README.md', 'utf8'));
	const { nodes, connections } = JSON.parse(text);
	const [start, ...others] = nodes;
	// The test starts workflows with a webhook, and a user selects the credential.
	const run = await activate('readme', {
		nodes: [
			{ ...webhook('readme'), name: start.name },
			...others.map((node) => ({
				...node,
				...(node.type.includes('convex') && { credentials: { convexApi: none } }),
			})),
		],
		connections,
	});
	const { out, sent } = await run();
	equal(out, [{ _id: 'task1', title: 'Buy milk' }]);
	equal(
		sent.map((r) => [r.url, r.body.path, r.body.args]),
		[
			['/api/mutation', 'tasks:add', { title: 'Buy milk' }],
			['/api/query', 'tasks:list', {}],
		],
	);
});

await test('continues after a failed item', async () => {
	const run = await workflow(json('={{ $json.in.p }}', '{"a":1}'), none, soft);
	const { out } = await run([{ p: 't:echo' }, { p: 't:fail' }, { p: 't:echo' }]);
	equal(
		out.map((item) => item.error ?? item),
		[{ a: 1 }, 'Too many tasks', { a: 1 }],
	);
});

for (const status of [400, 401, 403, 404, 409, 422, 429, 500, 502, 503]) {
	await test(`HTTP ${status} gives the message from Convex`, async () => {
		const { out } = await (await workflow(json(`t:status/${status}`), none, soft))();
		equal(
			out.map((item) => item.error),
			[`status ${status}`],
		);
	});
}

await test('an HTML, empty, or malformed response gives a short message', async () => {
	for (const name of ['html', 'empty', 'badjson']) {
		const { out } = await (await workflow(json(`t:${name}`), none, soft))();
		equal(
			out.map((item) => item.error),
			['Convex returned an unexpected response'],
			name,
		);
	}
});

await test('connection reset, DNS failure, refused port, and bad URL give an error', async () => {
	const messages = [(await (await workflow(json('t:reset'), none, soft))()).out];
	for (const deploymentUrl of ['http://nowhere.invalid', 'http://mock:1', 'not a url']) {
		const credential = await createCredential(`bad ${deploymentUrl}`, {
			deploymentUrl,
			authentication: 'none',
		});
		messages.push((await (await workflow(json('t:echo'), credential, soft))()).out);
	}
	console.log(`      ${JSON.stringify(messages)}`);
	ok(
		messages.every((m) => typeof m?.[0]?.error === 'string'),
		'missing error',
	);
});

await test('does not follow redirects', async () => {
	for (const status of [301, 302, 307, 308]) {
		const { sent } = await (
			await workflow(json(`t:redirect/${status}`), deploy, soft)
		)([{ pii: 'x' }]);
		equal(
			sent.filter((r) => r.host === 'other').map((r) => [r.method, r.url, r.auth, r.body]),
			[],
			status,
		);
	}
});

await test('does not put the deploy key in execution data', async () => {
	for (const [path, settings] of [
		['t:echo', {}],
		['t:status/401', {}],
		['t:reset', {}],
		['t:fail', {}],
		['t:html', soft],
		['t:status/401', soft],
		['t:reset', soft],
	]) {
		const result = await (await workflow(json(path), deploy, settings))();
		equal(result.sent[0].auth, `Convex ${SECRET}`);
		const raw = await result.raw();
		ok(raw.length > 200 && raw.includes('Convex'), `no execution data for ${path}`);
		ok(!raw.includes('SUPERSECRETKEY'), `deploy key in execution data of ${path}`);
	}
});

await test('a hostile error message does not block n8n', async () => {
	const { ms } = await (await workflow(json('t:redos'), none, soft))();
	console.log(`      ${Math.round(ms)} ms`);
	// A pattern that backtracks takes about 30 s. The limit allows for a slow CI machine.
	ok(ms < 5000, `took ${ms} ms`);
});

await test('credential test accepts valid and rejects invalid keys', async () => {
	const check = async (data) => {
		const { id, name } = await createCredential('check', data);
		const credentials = { id, name, type: 'convexApi', data };
		return (await rest('POST', '/credentials/test', { credentials })).status;
	};
	const base = { deploymentUrl: `${MOCK}//`, authentication: 'deployKey' };
	equal(await check({ ...base, deployKey: ` ${SECRET} ` }), 'OK', 'valid');
	equal(await check({ ...base, deployKey: 'wrong' }), 'Error', 'invalid');
	equal(await check({ ...base, authentication: 'none' }), 'OK', 'none');
	equal(
		await check({ deploymentUrl: 'http://nowhere.invalid', authentication: 'none' }),
		'Error',
		'dns',
	);
});

await test('an AI Agent runs the node as a tool', async () => {
	const { id } = await rest('POST', '/credentials', {
		name: 'llm',
		type: 'openAiApi',
		data: { apiKey: 'x', url: `${MOCK}/v1`, header: false },
	});
	const node = (name, type, typeVersion, parameters, credentials) => ({
		id: name,
		name,
		type,
		typeVersion,
		position: [0, 0],
		parameters,
		credentials,
	});
	const link = (type) => ({ [type]: [[{ node: 'Agent', type, index: 0 }]] });
	const run = await activate('agent', {
		nodes: [
			webhook('agent'),
			node('Agent', '@n8n/n8n-nodes-langchain.agent', 1.7, {
				promptType: 'define',
				text: 'Add a task',
				options: {},
			}),
			node(
				'Model',
				'@n8n/n8n-nodes-langchain.lmChatOpenAi',
				1.1,
				{ model: 'mock', options: {} },
				{ openAiApi: { id, name: 'llm' } },
			),
			node(
				'Convex',
				'n8n-nodes-convex-db.convexTool',
				1,
				{
					resource: 'function',
					operation: 'mutation',
					functionPath: 't:echo',
					specifyArguments: 'fields',
					argumentFields: {
						argument: [
							{
								name: 'title',
								type: 'string',
								stringValue: "={{ $fromAI('title', 'The title', 'string') }}",
							},
						],
					},
				},
				{ convexApi: deploy },
			),
		],
		connections: {
			Webhook: link('main'),
			Model: link('ai_languageModel'),
			Convex: link('ai_tool'),
		},
	});
	const { out, sent } = await run();
	const urls = sent.map((r) => r.url).join();
	ok(urls.includes('/api/mutation'), `${urls} ${JSON.stringify(out)}`);
	const calls = sent.filter((r) => r.url === '/api/mutation');
	equal(
		calls.map((r) => [r.body.args, r.auth]),
		[[{ title: 'From AI' }, `Convex ${SECRET}`]],
	);
	ok(JSON.stringify(out).includes('Done'), JSON.stringify(out));
	const toModel = JSON.stringify(sent.filter((r) => r.url.startsWith('/v1')));
	ok(!toModel.includes('SUPERSECRETKEY'), 'deploy key sent to the model');
});

await test('Allowed HTTP Request Domains stops the HTTP Request node, not this node', async () => {
	const send = async (credential) => {
		const path = `http-${credential.name}`;
		const run = await activate(path, {
			nodes: [
				webhook(path),
				{
					id: 'http',
					name: 'HTTP',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 4.2,
					position: [200, 0],
					onError: 'continueRegularOutput',
					parameters: {
						url: `${OTHER}/version`,
						authentication: 'predefinedCredentialType',
						nodeCredentialType: 'convexApi',
						options: {},
					},
					credentials: { convexApi: credential },
				},
			],
			connections: { Webhook: { main: [[{ node: 'HTTP', type: 'main', index: 0 }]] } },
		});
		return (await run()).sent.map((r) => r.auth);
	};
	const blocked = await createCredential('blocked', {
		deploymentUrl: MOCK,
		authentication: 'deployKey',
		deployKey: SECRET,
		allowedHttpRequestDomains: 'none',
	});
	equal(await send(deploy), [`Convex ${SECRET}`], 'default');
	equal(await send(blocked), [], 'none');
	equal(
		(await (await workflow(json('t:echo', '{"a":1}'), blocked))()).out,
		[{ a: 1 }],
		'Convex node',
	);
});

await test('fails without a credential', async () => {
	const result = await workflow(json('t:echo'), undefined).then(
		async (run) => await run(),
		(error) => ({ status: 400, sent: [], error }),
	);
	ok(result.status >= 400 && result.sent.length === 0, JSON.stringify(result));
});

await test('20 concurrent executions keep their own data', async () => {
	const run = await workflow(json('t:echo'), none);
	const outs = await Promise.all(
		Array.from({ length: 20 }, async (_, i) => (await run([{ i }])).out),
	);
	equal(
		outs,
		Array.from({ length: 20 }, (_, i) => [{ i }]),
	);
});

console.log(`\nE2E: ${results.passed} passed, ${results.failed} failed`);
process.exit(results.failed ? 1 : 0);
