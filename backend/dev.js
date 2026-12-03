// Dev launcher: same transport path as the packaged app (official preload +
// unix sockets), with project-local isolated data/socket directories.
// Run: bun backend/dev.js
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, '.dev-data');
const socketsDir = join(dataDir, 'sockets');
mkdirSync(socketsDir, { recursive: true, mode: 0o700 });

const preload = join(root, "vendor/acdev-1.2.3/acde-listen.js");

const child = spawn(process.execPath, ['--preload', preload, join(root, 'backend/entry.js')], {
    stdio: 'inherit',
    env: {
        ...process.env,
        ACDE_APP_ID: 'puter',
        ACDE_APP_DATA: dataDir,
        ACDE_APP_SOCKETS: socketsDir,
        PORT: '4100',
    },
});
child.on('exit', (code, signal) => {
    console.log(`[dev] backend exited (${code ?? signal})`);
    process.exit(code ?? 1);
});
for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => child.kill(sig));
}