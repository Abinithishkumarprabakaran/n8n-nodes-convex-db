import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { Convex } from '../nodes/Convex/Convex.node';

const root = join(import.meta.dirname, '..');
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

describe('package', () => {
	it('has a source file for each registered node and credential', () => {
		for (const file of [...packageJson.n8n.nodes, ...packageJson.n8n.credentials]) {
			const source = file.replace(/^dist\//, '').replace(/\.js$/, '.ts');
			expect(existsSync(join(root, source)), source).toBe(true);
		}
	});

	it('has no runtime dependencies, which n8n requires for verification', () => {
		expect(packageJson.dependencies).toBeUndefined();
		expect(packageJson.keywords).toContain('n8n-community-node-package');
	});
});

describe('node description', () => {
	const { properties } = new Convex().description;

	it('has a default that is one of the options', () => {
		for (const property of properties.filter(({ type }) => type === 'options')) {
			const values = property.options?.map((option) => 'value' in option && option.value);
			expect(values, property.name).toContain(property.default);
		}
	});

	it('only shows properties for parameter values that exist', () => {
		for (const property of properties) {
			for (const [name, values] of Object.entries(property.displayOptions?.show ?? {})) {
				const parent = properties.find((candidate) => candidate.name === name);
				expect(parent, `${property.name} -> ${name}`).toBeDefined();
				if (parent?.type !== 'options') continue;
				const allowed = parent.options?.map((option) => 'value' in option && option.value);
				for (const value of values ?? []) expect(allowed).toContain(value);
			}
		}
	});
});
