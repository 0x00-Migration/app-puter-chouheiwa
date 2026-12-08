// Official 1.2.3 build, with the manifest-only window.preload field.
import { readFileSync, writeFileSync, cpSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const run = args => {
    const result = spawnSync('acdev', args, { stdio: 'inherit' });
    if (result.status !== 0) process.exit(result.status ?? 1);
};
const version = spawnSync('acdev', ['--version'], { encoding: 'utf8' });
if (!/^1\.2\.3(-ces\.\d+(-[0-9A-Za-z.]+)?)?\n/.test(version.stdout)) throw new Error('acdev 1.2.3 or a 1.2.3-ces build is required');
run(['build']);
const path = '.acde/package.json';
const manifest = JSON.parse(readFileSync(path, 'utf8'));
mkdirSync('.acde/web', { recursive: true });
cpSync('backend/editor-attach.js', '.acde/web/editor-attach.js');
cpSync('vendor/acdev-1.2.3/LICENSE', '.acde/backend/backend/acdev-LICENSE');
manifest.acde.apps[0].window = { preload: '/app/puter/editor-attach.js' };
// Share one process/socket/database across all native windows.
manifest.acde.apps[0].backend.lifetime = 'app';
manifest.acde.assets['/builtin/editor/'] = ['backend/integration/editor'];
manifest.acde.assets['/builtin/actions/'] = ['backend/integration/actions'];
writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
run(['check', '.acde', '--platform', 'linux']);
