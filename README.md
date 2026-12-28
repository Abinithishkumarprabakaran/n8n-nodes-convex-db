# n8n-nodes-convex-db

This is an n8n community node for [Convex](https://www.convex.dev/). It runs the queries, mutations, and actions of your Convex app from an n8n workflow.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/sustainable-use-license/) workflow automation platform.

This is an independent project. Convex does not maintain or endorse it.

[Installation](#installation) | [Operations](#operations) | [Credentials](#credentials) | [Usage](#usage) | [Limitations](#limitations) | [Development](#development)

## Installation

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) for community nodes and enter `n8n-nodes-convex-db`.

## Operations

| Operation           | What it does                                                              |
| ------------------- | ------------------------------------------------------------------------- |
| Run Query           | Runs a function that reads data                                           |
| Run Paginated Query | Runs a query that uses `.paginate()`, and gets all pages or up to a limit |
| Run Mutation        | Runs a function that writes data                                          |
| Run Action          | Runs a function that can call external services                           |

You can also connect the node to an AI Agent as a tool.

## Credentials

Create a **Convex API** credential and enter your deployment URL, for example `https://acoustic-panther-728.convex.cloud`. Then choose how to authenticate:

| Authentication | Use it to                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------- |
| None           | Call public functions                                                                       |
| User Token     | Call public functions as a signed-in user. Enter the JWT from your authentication provider. |
| Deploy Key     | Call public and internal functions. For a self-hosted deployment, enter the admin key.      |

A deploy key gives full read and write access to your data. Use it only when you need internal functions.

With **None** and **User Token**, the credential test only checks that the deployment URL works. It does not check the token.

Use an `https://` URL. With `http://`, your token or key and your data go over the network without encryption.

You can also select this credential in the n8n HTTP Request node, which can send it to any address. If you share the credential, set **Allowed HTTP Request Domains** to **None** or to your deployment. This does not affect the Convex node.

## Compatibility

Tested with n8n 1.123, 2.50, 3.5, and 3.7.

## Usage

Convex runs functions that you write in your app, so the node needs the name of a function that you have deployed. For this file:

```ts
// convex/tasks.ts
import { mutation, query } from './_generated/server';
import { v } from 'convex/values';

export const add = mutation({
	args: { title: v.string() },
	handler: async (ctx, args) => await ctx.db.insert('tasks', { title: args.title }),
});

export const list = query({
	args: {},
	handler: async (ctx) => await ctx.db.query('tasks').collect(),
});
```

1. Select the **Run Mutation** operation.
2. Set **Function** to `tasks:add`. For a file in a subfolder, use `folder/tasks:add`. The client form, `api.tasks.add`, also works.
3. Add an argument with the name `title`, or switch **Specify Arguments** to JSON.

### Example workflow

This workflow adds a task with the functions above, and then gets all tasks as n8n items. To use it, copy the JSON, paste it on the n8n canvas, and select your Convex credential in the two Convex nodes.

<details>
<summary>Workflow JSON</summary>

```json
{
	"nodes": [
		{
			"id": "1",
			"name": "Start",
			"type": "n8n-nodes-base.manualTrigger",
			"typeVersion": 1,
			"position": [0, 0],
			"parameters": {}
		},
		{
			"id": "2",
			"name": "Task",
			"type": "n8n-nodes-base.set",
			"typeVersion": 3.4,
			"position": [220, 0],
			"parameters": {
				"assignments": {
					"assignments": [
						{
							"id": "1",
							"name": "title",
							"type": "string",
							"value": "Buy milk"
						}
					]
				},
				"options": {}
			}
		},
		{
			"id": "3",
			"name": "Add Task",
			"type": "n8n-nodes-convex-db.convex",
			"typeVersion": 1,
			"position": [440, 0],
			"parameters": {
				"resource": "function",
				"operation": "mutation",
				"functionPath": "tasks:add",
				"specifyArguments": "fields",
				"argumentFields": {
					"argument": [
						{
							"name": "title",
							"type": "string",
							"stringValue": "={{ $json.title }}"
						}
					]
				},
				"options": {}
			}
		},
		{
			"id": "4",
			"name": "List Tasks",
			"type": "n8n-nodes-convex-db.convex",
			"typeVersion": 1,
			"position": [660, 0],
			"parameters": {
				"resource": "function",
				"operation": "query",
				"functionPath": "tasks:list",
				"specifyArguments": "fields",
				"argumentFields": {},
				"options": {}
			}
		}
	],
	"connections": {
		"Start": {
			"main": [
				[
					{
						"node": "Task",
						"type": "main",
						"index": 0
					}
				]
			]
		},
		"Task": {
			"main": [
				[
					{
						"node": "Add Task",
						"type": "main",
						"index": 0
					}
				]
			]
		},
		"Add Task": {
			"main": [
				[
					{
						"node": "List Tasks",
						"type": "main",
						"index": 0
					}
				]
			]
		}
	}
}
```

</details>

### Output

- A list becomes one n8n item for each entry. To keep it as one item, turn off **Split Lists Into Items**.
- A value that is not an object, such as a number or an ID, is in the `value` field.

### Errors in the output

If you set **On Error** to continue, a failed item has the reason in `error`. If there are more details, such as the argument that Convex rejected, they are in `message`.

### Arguments from expressions

- The node converts the result of an expression to the type that you select, for example `"5"` to `5`.
- If the result is empty or does not fit the type, the item fails and the node sends nothing to Convex. To send `null` or to leave out an argument, switch **Specify Arguments** to JSON.

### Paginated queries

The function must accept `paginationOpts` and return the result of `.paginate()`. The node sets `paginationOpts` for you. See the [Convex pagination guide](https://docs.convex.dev/database/pagination).

## Limitations

- The node uses the JSON format of the [Convex HTTP API](https://docs.convex.dev/http-api/), which does not support all Convex data types as input.
- n8n stops a request that takes longer than 5 minutes, but the Convex action continues to run. If you retry it, it runs two times. For long work, start it with the Convex scheduler and return immediately.
- **Retry On Fail** runs a mutation or action again, also when the first run changed data but its response was lost.
- The node processes input items one at a time. To write many documents, send them in one argument to one mutation.
- There is no trigger node. To start a workflow from Convex, call an n8n Webhook node from a Convex action.

## Development

```bash
npm install
npm test
npm run lint
npm run typecheck
npm run build
npm run test:e2e # Needs Docker. Runs the node in a real n8n with a mock Convex server.
```

## License

[MIT](LICENSE.md)
