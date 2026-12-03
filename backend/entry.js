// DopameOS migration entry for the self-hosted Puter backend.
// Runs under Bun with the official acde preload (acde-listen.js), which turns
// every listen() into a private unix socket. Upstream source in vendor/puter
// is imported unmodified; all adaptation lives in this directory.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { ensureConfig } from './config.js';
import { installTransportAdapter } from './host-adapter.js';

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, '..');
const dataDir = process.env.ACDE_APP_DATA ?? join(packageRoot, '.dev-data');
const domain = 'acde.local';
const origin = `http://${domain}`;
const port = Number(process.env.PORT ?? 4100);
const fauxqsPort = 4566;

const configPath = ensureConfig({
    dataDir,
    packageRoot,
    port,
    domain,
    origin,
    editorDir: join(packageRoot, 'integration/editor'),
});
process.env.PUTER_CONFIG_PATH = configPath;

installTransportAdapter({ packageRoot, domain, origin, fauxqsPort });

const backendRoot = join(packageRoot, 'vendor/puter/src/backend');
const { loadConfig } = await import(join(backendRoot, 'config.ts'));
const { PuterServer } = await import(join(backendRoot, 'server.ts'));
const { puterClients } = await import(join(backendRoot, 'clients/index.ts'));
const { puterStores } = await import(join(backendRoot, 'stores/index.ts'));
const { puterServices } = await import(join(backendRoot, 'services/index.ts'));
const { puterControllers } = await import(join(backendRoot, 'controllers/index.ts'));
const { puterDrivers } = await import(join(backendRoot, 'drivers/index.ts'));
const { createGracefulShutdown } = await import(join(backendRoot, 'util/gracefulShutdown.ts'));

const config = loadConfig();
const server = new PuterServer(
    config,
    puterClients,
    puterStores,
    puterServices,
    puterControllers,
    puterDrivers,
);

// Seed the migration-owned builtin editor app row after upstream migrations.
async function seedEditor() {
    const editorDir = join(packageRoot, 'integration/editor');
    const seedPath = join(editorDir, 'seed.sql');
    if (!existsSync(seedPath)) {
        console.log('[seed] integration/editor not present; skipping editor seed');
        return;
    }
    const require = createRequire(join(packageRoot, 'vendor/puter/package.json'));
    const Database = require('better-sqlite3');
    const db = new Database(config.database.path);
    try {
        const clash = db
            .prepare("SELECT uid FROM apps WHERE name = 'editor' AND uid != ?")
            .get('app-bdfc3bd7-2216-4881-b9e1-3b982a200063');
        if (clash) {
            console.warn('[seed] editor name owned by another app; seed skipped (explicit resolution required)');
            return;
        }
        db.exec(readFileSync(seedPath, 'utf8'));
        console.log('[seed] builtin editor app row ensured');
    } finally {
        db.close();
    }
}

try {
    await server.start();
    await seedEditor();
} catch (err) {
    console.error('[boot] server failed to start', err);
    process.exit(1);
}

const shutDownProcess = createGracefulShutdown(server, { drainMs: () => 0 });
process.on('SIGINT', () => void shutDownProcess('SIGINT'));
process.on('SIGTERM', () => void shutDownProcess('SIGTERM'));