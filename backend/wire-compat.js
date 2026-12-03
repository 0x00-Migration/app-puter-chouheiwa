// Replace the unbuilt native better-sqlite3/bcrypt packages in the upstream
// node_modules with relative symlinks to the pure-JS compat shims. Idempotent;
// run after every upstream npm install and before staging the runtime package.
import { existsSync, lstatSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const modules = resolve(root, 'vendor/puter/node_modules');
if (!existsSync(modules)) {
    throw new Error('vendor/puter/node_modules missing: run npm ci --ignore-scripts in vendor/puter first');
}

for (const name of ['better-sqlite3', 'bcrypt']) {
    const target = resolve(modules, name);
    const compat = resolve(root, 'compat', name);
    const link = relative(modules, compat);
    if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
        if (readlinkSync(target) === link) continue;
        rmSync(target);
    } else if (existsSync(target)) {
        rmSync(target, { recursive: true });
    }
    symlinkSync(link, target, 'dir');
    console.log(`wired node_modules/${name} -> ${link}`);
}

// No native addon may remain reachable under these two package names.
for (const name of ['better-sqlite3', 'bcrypt']) {
    const entry = resolve(modules, name);
    const st = lstatSync(entry);
    if (!st.isSymbolicLink()) throw new Error(`${name} is not a symlink`);
}

// Curated extensions: thin wrappers outside vendor that re-import the upstream
// extension by relative path. The upstream file's own `@heyputer/backend/*`
// imports then resolve from its real location inside the workspace (Bun only
// resolves those workspace subpaths from within vendor/puter). The wrapper is
// a real .js file so the upstream loader (which skips symlinked files) imports
// it; importing it runs the upstream extension's registration. Optional
// AI/thumbnail/worker/telemetry/devwatch/email extensions are not wrapped.
import { mkdirSync, writeFileSync } from 'node:fs';
const extDir = resolve(root, 'backend/extensions');
mkdirSync(extDir, { recursive: true });
const curated = ['whoami', 'installedApps', 'metering', 'serverInfo'];
for (const name of curated) {
    const wrapper = `// Migration wrapper: loads the upstream ${name} extension unmodified.\nimport '../../vendor/puter/extensions/${name}.ts';\n`;
    writeFileSync(resolve(extDir, `${name}.js`), wrapper);
}
console.log(`curated extension wrappers staged: ${curated.join(', ')}`);
console.log('compat wiring ok');