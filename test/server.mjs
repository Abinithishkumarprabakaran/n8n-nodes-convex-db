import { createServer } from 'node:http';

/**
 * @typedef {object} RecordedRequest
 * @property {string} [method]
 * @property {string} [url]
 * @property {import('node:http').IncomingHttpHeaders} headers
 * @property {{ path: string, args: import('n8n-workflow').IDataObject, format: string }} body
 *
 * @typedef {object} MockReply
 * @property {number} [status]
 * @property {unknown} body
 * @property {Record<string, string>} [headers]
 */

/**
 * A local HTTP server in place of Convex.
 *
 * @param {(request: RecordedRequest) => MockReply | 'reset'} reply
 */
export async function startServer(reply) {
	/** @type {RecordedRequest[]} */
	const requests = [];
	const server = createServer((req, res) => {
		/** @type {Buffer[]} */
		const chunks = [];
		req.on('data', (chunk) => chunks.push(chunk));
		req.on('end', () => {
			const request = {
				method: req.method,
				url: req.url,
				headers: req.headers,
				body: JSON.parse(Buffer.concat(chunks).toString() || '{}'),
			};
			requests.push(request);
			const result = reply(request);
			if (result === 'reset') return req.socket.destroy();
			res.writeHead(result.status ?? 200, result.headers);
			return res.end(typeof result.body === 'string' ? result.body : JSON.stringify(result.body));
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
	const address = /** @type {import('node:net').AddressInfo} */ (server.address());
	return {
		url: `http://127.0.0.1:${address.port}`,
		requests,
		close: () => {
			server.closeAllConnections();
			server.close();
		},
	};
}
