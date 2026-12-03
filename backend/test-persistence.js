// Restart-persistence verification. Run "seed", stop+restart the backend,
// then run "verify": the account, folder, and uploaded bytes must survive.
// Synthetic fixed test account in the isolated data dir (not a real secret).
// Run: bun backend/test-persistence.js seed|verify
import http from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOCK = join(root, '.dev-data/sockets/4100.sock');
const ORIGIN = 'http://acde.local';
const require = createRequire(join(root, 'vendor/puter/package.json'));
const Database = require('better-sqlite3');
const mode = process.argv[2];
const USER = 'persist_qa';
const PASS = 'Synthetic-Persist-Test-63';
const MARKER = `persist-marker-63-${'a'.repeat(40)}`;
const dirPath = `/${USER}/Desktop/persist_dir`;
const filePath = `${dirPath}/marker.txt`;

function req(method, path, { body, token, origin, raw, headers = {} } = {}) {
    return new Promise((res, rej) => {
        const h = { ...headers };
        if (token) h.authorization = `Bearer ${token}`;
        if (origin) h.origin = origin;
        let payload;
        if (raw !== undefined) payload = raw;
        else if (body !== undefined) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
        if (payload !== undefined) h['content-length'] = Buffer.byteLength(payload);
        const r = http.request({ socketPath: SOCK, method, path, headers: h }, (rs) => {
            const c = []; rs.on('data', (x) => c.push(x));
            rs.on('end', () => { const buf = Buffer.concat(c); let b; try { b = JSON.parse(buf.toString()); } catch { b = buf.toString(); } res({ status: rs.statusCode, body: b, buf }); });
        });
        r.on('error', rej); if (payload !== undefined) r.write(payload); r.end();
    });
}

async function login() {
    const li = await req('POST', '/login', { body: { username: USER, password: PASS }, origin: ORIGIN });
    if (li.status !== 200) throw new Error(`login failed ${li.status} ${JSON.stringify(li.body)}`);
    return li.body.token;
}

if (mode === 'seed') {
    let token;
    const su = await req('POST', '/signup', { body: { username: USER, email: `${USER}@example.test`, password: PASS }, origin: ORIGIN });
    if (su.status === 200) {
        token = su.body.token;
        const db = new Database(join(root, '.dev-data/puter-database.sqlite'), { readonly: true });
        const code = db.prepare('SELECT email_confirm_code FROM user WHERE username=?').get(USER)?.email_confirm_code;
        db.close();
        await req('POST', '/confirm-email', { token, body: { code: String(code) } });
    } else {
        token = await login();
    }
    await req('POST', '/mkdir', { token, body: { parent: `/${USER}/Desktop`, path: 'persist_dir', dedupe_name: false } });
    const buf = Buffer.from(MARKER, 'utf8');
    const start = await req('POST', '/fs/startBatchWrite', { token, body: [{ fileMetadata: { path: filePath, size: buf.length, contentType: 'text/plain', overwrite: true, dedupeName: false, createMissingParents: true }, guiMetadata: { operationId: 'persist-op' } }] });
    const item = start.body[0];
    const u = new URL(item.url);
    await req('PUT', u.pathname + u.search, { raw: buf, headers: { 'content-type': 'text/plain' } });
    const complete = await req('POST', '/fs/completeBatchWrite', { token, body: [{ uploadId: item.sessionId, guiMetadata: { operationId: 'persist-op' } }] });
    console.log('seed complete:', complete.status, 'file:', filePath);
    process.exit(complete.status === 200 ? 0 : 1);
} else if (mode === 'verify') {
    const token = await login();
    const rd = await req('POST', '/readdir', { token, body: { path: `/${USER}/Desktop` } });
    const items = Array.isArray(rd.body) ? rd.body : rd.body?.items ?? [];
    const hasDir = items.some((i) => i.name === 'persist_dir');
    const read = await req('GET', `/read?file=${encodeURIComponent(filePath)}`, { token });
    const contentOk = read.status === 200 && read.buf.toString('utf8') === MARKER;
    console.log('verify: login ok, folder persists =', hasDir, ', file bytes persist =', contentOk);
    process.exit(hasDir && contentOk ? 0 : 1);
} else {
    console.log('usage: seed|verify'); process.exit(2);
}