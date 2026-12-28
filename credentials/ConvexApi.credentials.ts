import type {
	ICredentialDataDecryptedObject,
	ICredentialTestRequest,
	ICredentialType,
	IHttpRequestOptions,
	INodeProperties,
	Icon,
} from 'n8n-workflow';

/** Without a value, the request would send "Bearer undefined". */
function requireSecret(value: unknown, label: string): string {
	const secret = typeof value === 'string' ? value.trim() : '';
	if (secret === '') throw new Error(`The ${label} in the Convex credential is empty`);
	return secret;
}

export class ConvexApi implements ICredentialType {
	name = 'convexApi';

	displayName = 'Convex API';

	icon: Icon = {
		light: 'file:../nodes/Convex/convex.svg',
		dark: 'file:../nodes/Convex/convex.dark.svg',
	};

	documentationUrl = 'https://docs.convex.dev/http-api/';

	properties: INodeProperties[] = [
		{
			displayName: 'Deployment URL',
			name: 'deploymentUrl',
			type: 'string',
			required: true,
			default: '',
			placeholder: 'e.g. https://acoustic-panther-728.convex.cloud',
			description:
				'The URL of your Convex deployment. Find it in the Convex dashboard under Settings. Use the .convex.cloud URL, not the .convex.site URL.',
		},
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'options',
			options: [
				{
					name: 'None',
					value: 'none',
					description: 'Call public functions without a user identity',
				},
				{
					name: 'User Token',
					value: 'userToken',
					description: 'Call public functions as a signed-in user',
				},
				{
					name: 'Deploy Key',
					value: 'deployKey',
					description: 'Call public and internal functions with admin access',
				},
			],
			default: 'none',
		},
		{
			displayName: 'User Token',
			name: 'userToken',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			displayOptions: { show: { authentication: ['userToken'] } },
			description: 'The JWT from your authentication provider, such as Clerk or Auth0',
		},
		{
			displayName:
				'A deploy key gives full read and write access to your Convex data. Share this credential only with people you trust.',
			name: 'deployKeyNotice',
			type: 'notice',
			default: '',
			displayOptions: { show: { authentication: ['deployKey'] } },
		},
		{
			displayName: 'Deploy Key',
			name: 'deployKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			displayOptions: { show: { authentication: ['deployKey'] } },
			description: 'The deploy key from the Convex dashboard, or the admin key if you self-host',
		},
	];

	authenticate = async (
		credentials: ICredentialDataDecryptedObject,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> => {
		const headers = { ...requestOptions.headers };
		if (credentials.authentication === 'userToken') {
			headers.Authorization = `Bearer ${requireSecret(credentials.userToken, 'user token')}`;
		} else if (credentials.authentication === 'deployKey') {
			headers.Authorization = `Convex ${requireSecret(credentials.deployKey, 'deploy key')}`;
		}
		return { ...requestOptions, headers };
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.deploymentUrl.trim().replace(/\\/+$/, "")}}',
			url: '={{$credentials.authentication === "deployKey" ? "/api/check_admin_key" : "/version"}}',
		},
	};
}
