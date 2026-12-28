import { describe, expect, it } from 'vitest';

import {
	argumentsFromFields,
	describeFunctionError,
	normalizeFunctionPath,
	parseJsonObject,
	toItems,
} from '../nodes/Convex/helpers';

describe('normalizeFunctionPath', () => {
	it.each([
		['tasks:list', 'tasks:list'],
		['  tasks:list ', 'tasks:list'],
		['folder/tasks:list', 'folder/tasks:list'],
		['api.tasks.list', 'tasks:list'],
		['api.folder.tasks.list', 'folder/tasks:list'],
		['internal.tasks.secret', 'tasks:secret'],
	])('turns %j into %j', (input, expected) => {
		expect(normalizeFunctionPath(input)).toBe(expected);
	});
});

describe('parseJsonObject', () => {
	it('accepts objects, JSON text, and empty text', () => {
		expect(parseJsonObject({ a: 1 })).toEqual({ a: 1 });
		expect(parseJsonObject('{"a":1}')).toEqual({ a: 1 });
		expect(parseJsonObject(' ')).toEqual({});
	});

	it.each(['[1]', 'null', '1', '{bad', null, [1]])('rejects %j', (input) => {
		expect(parseJsonObject(input)).toBeUndefined();
	});
});

describe('argumentsFromFields', () => {
	it('keeps the type of each argument', () => {
		expect(
			argumentsFromFields([
				{ name: 's', type: 'string', stringValue: '1' },
				{ name: 'n', type: 'number', numberValue: 0 },
				{ name: 'b', type: 'boolean', booleanValue: false },
				{ name: 'j', type: 'json', jsonValue: '[1, null]' },
			]),
		).toEqual({ s: '1', n: 0, b: false, j: [1, null] });
	});

	it('converts the results of expressions to the selected type', () => {
		expect(
			argumentsFromFields([
				{ name: 'n', type: 'number', numberValue: ' 5 ' },
				{ name: 't', type: 'boolean', booleanValue: 'true' },
				{ name: 'f', type: 'boolean', booleanValue: 'false' },
				{ name: 's', type: 'string', stringValue: 5 },
				{ name: 'd', type: 'string', stringValue: new Date(0) },
				{ name: 'z', type: 'json', jsonValue: null },
				{ name: 'o', type: 'json', jsonValue: { a: 1 } },
			]),
		).toEqual({
			n: 5,
			t: true,
			f: false,
			s: '5',
			d: '1970-01-01T00:00:00.000Z',
			z: null,
			o: { a: 1 },
		});
	});

	it.each([
		['number', undefined],
		['number', null],
		['number', ''],
		['number', 'abc'],
		['number', NaN],
		['number', Infinity],
		['number', true],
		['boolean', undefined],
		['boolean', 0],
		['boolean', 'yes'],
		['string', undefined],
		['string', null],
		['string', { a: 1 }],
		['string', [1]],
		['json', undefined],
		['json', ''],
		['json', '{'],
	] as const)('rejects a %s with the value %j', (type, value) => {
		expect(() => argumentsFromFields([{ name: 'x', type, [`${type}Value`]: value }])).toThrow(
			/^Argument "x" is not /,
		);
	});

	it('rejects empty and repeated names', () => {
		const field = (name: string) => ({ name, type: 'string' as const, stringValue: '' });
		expect(() => argumentsFromFields([field('')])).toThrow('An argument has no name');
		expect(() => argumentsFromFields([field('a'), field('a')])).toThrow(
			'"a" is set more than once',
		);
	});
});

describe('toItems', () => {
	it('splits lists and wraps values that are not objects', () => {
		expect(toItems([{ a: 1 }, 2], true)).toEqual([{ a: 1 }, { value: 2 }]);
		expect(toItems([1, 2], false)).toEqual([{ value: [1, 2] }]);
		expect(toItems(null, true)).toEqual([{ value: null }]);
		expect(toItems([], true)).toEqual([]);
	});
});

describe('describeFunctionError', () => {
	it('puts the useful line first', () => {
		expect(
			describeFunctionError(
				"[Request ID: abc] Server Error\nCould not find public function for 'tasks:nope'.\n",
				undefined,
			),
		).toEqual({
			message: "Could not find public function for 'tasks:nope'.",
			description: 'Request ID: abc',
		});
	});

	it('uses the message of an application error and drops the stack trace', () => {
		const result = describeFunctionError(
			'[Request ID: abc] Server Error\nUncaught ConvexError: {}\n    at handler (../convex/tasks.ts:9:50)\n',
			{ code: 'LIMIT', message: 'Too many tasks' },
		);
		expect(result.message).toBe('Too many tasks');
		expect(result.description).toContain('"code":"LIMIT"');
		expect(result.description).not.toContain('at handler');
	});

	it('drops each form of stack frame, but keeps other lines that start with "at"', () => {
		const { description } = describeFunctionError(
			'Uncaught Error: boom\n at async f (../convex/x.ts:1:2)\n at ../convex/x.ts:3:4\n at map (native)\n at least one (1)',
			'text data',
		);
		expect(description).toBe('at least one (1)\nError data: text data');
	});

	it('has a message when Convex gives no text', () => {
		expect(describeFunctionError('', undefined).message).toBe('The Convex function failed');
	});

	it.each([
		'at ' + '('.repeat(200_000),
		'at ' + ':1'.repeat(100_000),
		'at :' + '1'.repeat(200_000),
	])('reads a long line quickly', (line) => {
		const start = performance.now();
		describeFunctionError(`x\n${line}!`, undefined);
		expect(performance.now() - start).toBeLessThan(500);
	});
});
