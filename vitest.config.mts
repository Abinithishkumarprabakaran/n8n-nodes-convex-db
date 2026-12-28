import { defineConfig } from 'vitest/config';

export default defineConfig({
	// n8n-workflow has source maps without sources, and each one gives a warning.
	logLevel: 'error',
	test: {
		include: ['test/**/*.test.{ts,mjs}'],
		coverage: {
			include: ['nodes/**/*.ts', 'credentials/**/*.ts'],
			reporter: ['text'],
			thresholds: { statements: 90, branches: 90, functions: 90, lines: 90 },
		},
	},
});
