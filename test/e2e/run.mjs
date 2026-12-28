/**
 * Installs the packed tarball in a real n8n container and tests it against a
 * mock Convex server. The Docker network has no internet access.
 *
 * Usage: npm run test:e2e [n8n image]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const image = process.argv[2] ?? 'n8nio/n8n:latest';
const id = `convex-e2e-${process.pid}`;
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const temp = mkdtempSync(join(tmpdir(), 'convex-e2e-'));

let status = 1;
try {
	const [{ filename }] = JSON.parse(
		execFileSync(`npm pack --json --ignore-scripts --pack-destination "${temp}"`, {
			encoding: 'utf8',
			shell: true,
		}),
	);
	docker('network', 'create', '--internal', id);
	docker(
		...['create', '--name', id, '--network', id, '--network-alias', 'n8n'],
		...['-e', 'N8N_DIAGNOSTICS_ENABLED=false', '-e', 'N8N_SECURE_COOKIE=false'],
		...['-e', 'N8N_VERSION_NOTIFICATIONS_ENABLED=false', '-e', 'N8N_TEMPLATES_ENABLED=false'],
		...['--entrypoint', 'sh', image, '-c'],
		'mkdir -p ~/.n8n/nodes && cd ~/.n8n/nodes && npm install --offline --legacy-peer-deps --no-audit --no-fund /tmp/node.tgz && cd ~ && exec n8n start',
	);
	docker('cp', join(temp, filename), `${id}:/tmp/node.tgz`);
	docker('start', id);

	docker(
		...['create', '--name', `${id}-driver`, '--network', id],
		...['--network-alias', 'mock', '--network-alias', 'other'],
		...['--entrypoint', 'node', image, '/tmp/driver.mjs'],
	);
	docker('cp', join(import.meta.dirname, 'driver.mjs'), `${id}-driver:/tmp/driver.mjs`);
	docker('cp', join(import.meta.dirname, '../../README.md'), `${id}-driver:/tmp/README.md`);
	({ status } = spawnSync('docker', ['start', '-a', `${id}-driver`], { stdio: 'inherit' }));
	if (status !== 0) console.log(docker('logs', '--tail', '30', id));
} finally {
	spawnSync('docker', ['rm', '-f', '-v', id, `${id}-driver`]);
	spawnSync('docker', ['network', 'rm', id]);
	rmSync(temp, { recursive: true, force: true });
}
process.exit(status ?? 1);
