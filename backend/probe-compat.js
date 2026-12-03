// Probe for compat/better-sqlite3 and compat/bcrypt under Bun.
// Run: bun backend/probe-compat.js
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const Database = require(resolve(root, 'compat/better-sqlite3/index.js'));

let passed = 0;
let failed = 0;
const check = (name, fn) => {
    try {
        fn();
        passed++;
        console.log(`ok   ${name}`);
    } catch (err) {
        failed++;
        console.log(`FAIL ${name}: ${err.message}`);
    }
};
const assert = (cond, msg) => {
    if (!cond) throw new Error(msg ?? 'assertion failed');
};

const db = new Database(':memory:');

check('exec multi-statement', () => {
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT UNIQUE, v INTEGER); INSERT INTO t (name, v) VALUES (\'a\', 1);');
    assert(db.prepare('SELECT COUNT(*) AS n FROM t').get().n === 1);
});

check('statement.get returns row / undefined', () => {
    const row = db.prepare('SELECT name, v FROM t WHERE name = ?').get('a');
    assert(row.name === 'a' && row.v === 1);
    assert(db.prepare('SELECT name FROM t WHERE name = ?').get('zz') === undefined);
});

check('statement.get refuses non-reader', () => {
    let threw = false;
    try { db.prepare('INSERT INTO t (name) VALUES (?)').get('x'); } catch { threw = true; }
    assert(threw);
});

check('run returns changes/lastInsertRowid', () => {
    const info = db.prepare('INSERT INTO t (name, v) VALUES (?, ?)').run('b', 2);
    assert(info.changes === 1 && Number(info.lastInsertRowid) === 2);
});

check('boolean params bind as integers', () => {
    db.exec('CREATE TABLE flags (f INTEGER)');
    db.prepare('INSERT INTO flags (f) VALUES (?)').run(true);
    db.prepare('INSERT INTO flags (f) VALUES (?)').run(false);
    const rows = db.prepare('SELECT f FROM flags ORDER BY rowid').all();
    assert(rows[0].f === 1 && rows[1].f === 0);
});

check('BLOB roundtrip is Buffer', () => {
    db.exec('CREATE TABLE blobs (b BLOB)');
    const buf = Buffer.from([1, 2, 3, 250]);
    db.prepare('INSERT INTO blobs (b) VALUES (?)').run(buf);
    const out = db.prepare('SELECT b FROM blobs').get().b;
    assert(Buffer.isBuffer(out) && Buffer.compare(out, buf) === 0);
});

check('bigint binding', () => {
    db.prepare('INSERT INTO t (name, v) VALUES (?, ?)').run('big', 9007199254740993n);
    // Without safeIntegers the read returns a lossy number, as better-sqlite3 does.
    const v = db.prepare('SELECT v FROM t WHERE name = ?').safeIntegers(true).get('big').v;
    assert(v === 9007199254740993n, `v=${v}`);
});

check('UNIQUE extended code string', () => {
    try {
        db.prepare('INSERT INTO t (name) VALUES (?)').run('a');
        throw new Error('did not throw');
    } catch (err) {
        assert(err.code === 'SQLITE_CONSTRAINT_UNIQUE', `code=${err.code}`);
        assert(err.name === 'SqliteError');
        assert(err.rawCode === 2067, `rawCode=${err.rawCode}`);
    }
});

check('PRIMARYKEY extended code string', () => {
    try {
        db.prepare('INSERT INTO t (id, name) VALUES (?, ?)').run(1, 'c');
        throw new Error('did not throw');
    } catch (err) {
        assert(err.code === 'SQLITE_CONSTRAINT_PRIMARYKEY', `code=${err.code}`);
    }
});

check('FOREIGNKEY extended code string', () => {
    db.exec('CREATE TABLE child (p INTEGER REFERENCES t(id))');
    try {
        db.prepare('INSERT INTO child (p) VALUES (?)').run(999);
        throw new Error('did not throw');
    } catch (err) {
        assert(err.code === 'SQLITE_CONSTRAINT_FOREIGNKEY', `code=${err.code}`);
    }
});

check('NOTNULL extended code string', () => {
    db.exec('CREATE TABLE nn (x INTEGER NOT NULL)');
    try {
        db.prepare('INSERT INTO nn (x) VALUES (?)').run(null);
        throw new Error('did not throw');
    } catch (err) {
        assert(err.code === 'SQLITE_CONSTRAINT_NOTNULL', `code=${err.code}`);
    }
});

check('transaction commits synchronously', () => {
    const tx = db.transaction((names) => {
        for (const n of names) db.prepare('INSERT INTO t (name) VALUES (?)').run(n);
        return names.length;
    });
    const out = tx(['t1', 't2']);
    assert(out === 2);
    assert(db.prepare('SELECT COUNT(*) AS n FROM t WHERE name IN (\'t1\',\'t2\')').get().n === 2);
});

check('transaction rolls back on throw', () => {
    const tx = db.transaction(() => {
        db.prepare('INSERT INTO t (name) VALUES (?)').run('rb1');
        throw new Error('boom');
    });
    let threw = false;
    try { tx(); } catch (err) { threw = err.message === 'boom'; }
    assert(threw);
    assert(db.prepare('SELECT COUNT(*) AS n FROM t WHERE name = ?').get('rb1').n === 0);
    assert(!db.inTransaction);
});

check('nested savepoint: inner failure caught by outer, outer commits', () => {
    const inner = db.transaction(() => {
        db.prepare('INSERT INTO t (name) VALUES (?)').run('inner-bad');
        throw new Error('inner');
    });
    const outer = db.transaction(() => {
        db.prepare('INSERT INTO t (name) VALUES (?)').run('outer-good');
        try { inner(); } catch { /* swallow */ }
    });
    outer();
    assert(db.prepare('SELECT COUNT(*) AS n FROM t WHERE name = ?').get('outer-good').n === 1);
    assert(db.prepare('SELECT COUNT(*) AS n FROM t WHERE name = ?').get('inner-bad').n === 0);
});

check('nested savepoint: outer rollback discards inner commit', () => {
    const inner = db.transaction(() => {
        db.prepare('INSERT INTO t (name) VALUES (?)').run('inner-ok');
    });
    const outer = db.transaction(() => {
        inner();
        throw new Error('outer');
    });
    try { outer(); } catch { /* expected */ }
    assert(db.prepare('SELECT COUNT(*) AS n FROM t WHERE name = ?').get('inner-ok').n === 0);
});

check('transaction rejects promise-returning fn and rolls back', () => {
    const tx = db.transaction(async () => {
        db.prepare('INSERT INTO t (name) VALUES (?)').run('async-bad');
    });
    let threw = false;
    try { tx(); } catch (err) { threw = /promise/.test(err.message); }
    assert(threw);
    assert(db.prepare('SELECT COUNT(*) AS n FROM t WHERE name = ?').get('async-bad').n === 0);
});

check('transaction variants exist and work', () => {
    const tx = db.transaction(() => db.prepare('INSERT INTO t (name) VALUES (?)').run('imm'));
    assert(typeof tx.immediate === 'function' && typeof tx.exclusive === 'function' && typeof tx.deferred === 'function');
    tx.immediate();
    assert(db.prepare('SELECT COUNT(*) AS n FROM t WHERE name = ?').get('imm').n === 1);
});

check('PRAGMA user_version get/exec', () => {
    db.exec('PRAGMA user_version = 42;');
    assert(db.prepare('PRAGMA user_version').get().user_version === 42);
});

check('cached statement survives ALTER TABLE', () => {
    const stmt = db.prepare('SELECT name FROM t WHERE name = ?');
    stmt.get('a');
    db.exec('ALTER TABLE t ADD COLUMN extra TEXT');
    assert(stmt.get('a').name === 'a');
});

check('closed db refuses operations', () => {
    const d2 = new Database(':memory:');
    d2.close();
    let threw = false;
    try { d2.prepare('SELECT 1'); } catch { threw = true; }
    assert(threw);
});

db.close();

// bcrypt shim: default + named, async hash(8)/compare, legacy $2a$ verify.
const bcryptDefault = require(resolve(root, 'compat/bcrypt/index.cjs'));
const { compare: bcryptCompare } = require(resolve(root, 'compat/bcrypt/index.cjs'));
const esm = await import(resolve(root, 'compat/bcrypt/index.mjs'));

const pw = 'synthetic-probe-password-63';
const hash = await bcryptDefault.hash(pw, 8);
check('bcrypt hash format $2b$ with 8 rounds', () => {
    assert(/^\$2b\$08\$/.test(hash), hash.slice(0, 7));
});
assert(await bcryptDefault.compare(pw, hash) === true, 'compare true');
assert(await bcryptDefault.compare(pw + 'x', hash) === false, 'compare false');
assert(await bcryptCompare(pw, hash) === true, 'named compare');
assert(await esm.default.compare(pw, hash) === true, 'esm default compare');
assert(await esm.compare(pw, hash) === true, 'esm named compare');
const esmHash = await esm.hash(pw, 8);
assert(await bcryptDefault.compare(pw, esmHash) === true, 'cjs verifies esm hash');
// $2a$ and $2b$ are algorithm-identical for ASCII passwords; relabeling the
// prefix exercises the legacy-hash verification path without a real secret.
const legacy = hash.replace(/^\$2b\$/, '$2a$');
assert(await bcryptDefault.compare(pw, legacy) === true, 'legacy $2a$ verify');
console.log(`bcrypt default/named/esm hash+compare ok (hash prefix ${hash.slice(0, 7)})`);

console.log(`\nprobe: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);