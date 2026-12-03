// Exercise the real upstream SqliteDatabaseClient (all migrations, read/write,
// batchWrite transaction) through the compat shim under Bun.
// Run: bun backend/probe-sqlite-client.js
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { SqliteDatabaseClient } = await import(
    resolve(root, 'vendor/puter/src/backend/clients/database/SqliteDatabaseClient.ts')
);

const dir = mkdtempSync(join(tmpdir(), 'puter-sqlite-probe-'));
const dbPath = join(dir, 'probe.sqlite');
try {
    const client = new SqliteDatabaseClient({
        database: { engine: 'sqlite', path: dbPath },
    });
    await client.onServerStart();

    const ver = await client.read('PRAGMA user_version');
    console.log('user_version after migrations:', ver[0].user_version);
    if (ver[0].user_version < 100) throw new Error('migrations did not reach target version');

    const tables = await client.read(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('user','apps','fsentries','sessions','share') ORDER BY name",
    );
    console.log('core tables:', tables.map((t) => t.name).join(','));
    if (tables.length !== 5) throw new Error('missing core tables');

    // batchWrite goes through db.transaction(fn)() in the client.
    await client.batchWrite([
        { statement: 'CREATE TABLE probe_batch (id INTEGER PRIMARY KEY, v TEXT)', values: [] },
        { statement: 'INSERT INTO probe_batch (v) VALUES (?)', values: ['a'] },
        { statement: 'INSERT INTO probe_batch (v) VALUES (?)', values: ['b'] },
    ]);
    const rows = await client.read('SELECT v FROM probe_batch ORDER BY id');
    if (rows.map((r) => r.v).join('') !== 'ab') throw new Error('batchWrite rows wrong');
    console.log('batchWrite transaction ok');

    // A failing batch must roll back atomically.
    try {
        await client.batchWrite([
            { statement: 'INSERT INTO probe_batch (v) VALUES (?)', values: ['c'] },
            { statement: 'INSERT INTO no_such_table (v) VALUES (?)', values: ['x'] },
        ]);
        throw new Error('failing batch did not throw');
    } catch (err) {
        if (!/no such table/.test(String(err.cause ?? err.message))) throw err;
    }
    const after = await client.read('SELECT COUNT(*) AS n FROM probe_batch');
    if (after[0].n !== 2) throw new Error('failing batch was not rolled back');
    console.log('batchWrite rollback ok');

    // Boolean transform + write result shape.
    const w = await client.write('INSERT INTO probe_batch (v) VALUES (?)', [true]);
    if (w.affectedRows !== 1 || Number(w.insertId) !== 3) throw new Error('write result shape wrong');
    console.log('write/transformParams ok');

    // Unique violation surfaces the extended code string dbError.ts branches on.
    await client.write('CREATE TABLE probe_uniq (u TEXT UNIQUE)', []);
    await client.write('INSERT INTO probe_uniq (u) VALUES (?)', ['dup']);
    try {
        await client.write('INSERT INTO probe_uniq (u) VALUES (?)', ['dup']);
        throw new Error('unique violation did not throw');
    } catch (err) {
        if (err.code !== 'SQLITE_CONSTRAINT_UNIQUE') throw new Error(`code=${err.code}`);
    }
    const { isUniqueViolation } = await import(resolve(root, 'vendor/puter/src/backend/util/dbError.ts'));
    try {
        await client.write('INSERT INTO probe_uniq (u) VALUES (?)', ['dup']);
    } catch (err) {
        if (!isUniqueViolation(err)) throw new Error('isUniqueViolation false negative');
    }
    console.log('extended error codes + dbError ok');

    client.onServerShutdown();

    // Reopen: migrations must be a no-op and data must persist.
    const client2 = new SqliteDatabaseClient({ database: { engine: 'sqlite', path: dbPath } });
    await client2.onServerStart();
    const persisted = await client2.read('SELECT COUNT(*) AS n FROM probe_batch');
    if (persisted[0].n !== 3) throw new Error('data lost on reopen');
    client2.onServerShutdown();
    console.log('reopen persistence ok');
    console.log('SqliteDatabaseClient probe: ALL OK');
} finally {
    rmSync(dir, { recursive: true, force: true });
}