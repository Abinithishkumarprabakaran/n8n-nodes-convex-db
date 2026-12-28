import { describe, expect, it } from 'vitest';

import { ConvexApi } from '../credentials/ConvexApi.credentials';

const credential = new ConvexApi();
const authenticate = async (data: Record<string, string | undefined>) =>
	await credential.authenticate(data as never, { url: '/', headers: { Accept: 'text/plain' } });

describe('ConvexApi', () => {
	it('adds the header for each type of authentication, and keeps other headers', async () => {
		const secrets = { userToken: ' jwt\n', deployKey: ' prod:a|b ' };
		const headersFor = async (authentication: string) =>
			(await authenticate({ ...secrets, authentication })).headers;
		expect(await headersFor('none')).toEqual({ Accept: 'text/plain' });
		expect(await headersFor('userToken')).toMatchObject({ Authorization: 'Bearer jwt' });
		expect(await headersFor('deployKey')).toEqual({
			Accept: 'text/plain',
			Authorization: 'Convex prod:a|b',
		});
	});

	it.each([
		['userToken', undefined],
		['userToken', ' '],
		['deployKey', undefined],
		['deployKey', ''],
	])('rejects an empty %s', async (authentication, value) => {
		await expect(authenticate({ authentication, [authentication]: value })).rejects.toThrow(
			'in the Convex credential is empty',
		);
	});

	it('hides each secret in the editor', () => {
		for (const name of ['userToken', 'deployKey']) {
			const property = credential.properties.find((candidate) => candidate.name === name);
			expect(property?.typeOptions?.password).toBe(true);
		}
	});
});
