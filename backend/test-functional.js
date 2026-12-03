// End-to-end functional verification against the running Puter backend over
// its private unix socket (the acde transport). Synthetic data only; secrets
// are generated at runtime and never persisted or printed.
// Run: bun backend/test-functional.js
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOCK = process.env.PUTER_SOCK ?? join(root, '.dev-data/sockets/4100.sock');
const ORIGIN = 'http://acde.local';
const require = createRequire(join(root, 'vendor/puter/package.json'));

let passed = 0, failed = 0;
const ok = (name, cond, extra = '') => {
    if (cond) { passed++; console.log(`ok   ${name}`); }
    else { failed++; console.log(`FAIL ${name} ${extra}`); }
};

function req(method, path, { body, token, origin, headers = {}, raw } = {}) {
    return new Promise((resolveP, reject) => {
        const h = { ...headers };
        if (token) h.authorization = `Bearer ${token}`;
        if (origin) h.origin = origin;
        let payload;
        if (raw !== undefined) { payload = raw; }
        else if (body !== undefined) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
        if (payload !== undefined) h['content-length'] = Buffer.byteLength(payload);
        const r = http.request({ socketPath: SOCK, method, path, headers: h }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                const buf = Buffer.concat(chunks);
                let parsed = null;
                const text = buf.toString('utf8');
                try { parsed = JSON.parse(text); } catch { parsed = text; }
                resolveP({ status: res.statusCode, headers: res.headers, body: parsed, text, buf });
            });
        });
        r.on('error', reject);
        if (payload !== undefined) r.write(payload);
        r.end();
    });
}

const suffix = randomBytes(4).toString('hex');
const user1 = `qa1_${suffix}`;
const user2 = `qa2_${suffix}`;
const pass1 = `Pw-${randomBytes(9).toString('hex')}`;
const pass2 = `Pw-${randomBytes(9).toString('hex')}`;

// Self-hosted has no SMTP: permanent accounts store an email-confirm code in
// the DB. Read it for the synthetic accounts just created and confirm via the
// real /confirm-email endpoint (these are test rows in the isolated data dir).
const Database = require('better-sqlite3');
const dbPath = join(root, '.dev-data/puter-database.sqlite');
function confirmEmail(username, token) {
    const db = new Database(dbPath, { readonly: true });
    let code;
    try {
        code = db.prepare('SELECT email_confirm_code FROM user WHERE username = ?').get(username)?.email_confirm_code;
    } finally { db.close(); }
    return req('POST', '/confirm-email', { token, body: { code: String(code) } });
}

// 1. health
const health = await req('GET', '/healthcheck');
ok('healthcheck ok', health.status === 200 && health.body?.ok === true, JSON.stringify(health.body));

// 2. signup user1 (guiOriginOnly)
const su1 = await req('POST', '/signup', { body: { username: user1, email: `${user1}@example.test`, password: pass1 }, origin: ORIGIN });
ok('signup user1 returns token', su1.status === 200 && typeof su1.body?.token === 'string', `status=${su1.status} ${su1.text?.slice(0, 160)}`);
const token1 = su1.body?.token;
const home1 = `/${user1}`;
ok('signup sets session cookie', /puter_auth_token=/.test(su1.headers['set-cookie']?.join(';') ?? ''), '');

// 2b. confirm email for user1 (self-hosted stored code)
const ce1 = await confirmEmail(user1, token1);
ok('confirm-email user1', ce1.status === 200 && ce1.body?.email_confirmed === true, `status=${ce1.status} ${ce1.text?.slice(0, 120)}`);

// 3. signup user2 (share recipient)
const su2 = await req('POST', '/signup', { body: { username: user2, email: `${user2}@example.test`, password: pass2 }, origin: ORIGIN });
ok('signup user2 returns token', su2.status === 200 && typeof su2.body?.token === 'string', `status=${su2.status}`);
const token2 = su2.body?.token;
const ce2 = await confirmEmail(user2, token2);
ok('confirm-email user2', ce2.status === 200 && ce2.body?.email_confirmed === true, `status=${ce2.status}`);

// 4. login user1 (exercises bcrypt.compare on the stored hash)
const li1 = await req('POST', '/login', { body: { username: user1, password: pass1 }, origin: ORIGIN });
ok('login user1 succeeds (bcrypt compare)', li1.status === 200 && typeof li1.body?.token === 'string', `status=${li1.status} ${li1.text?.slice(0, 160)}`);
const loginToken1 = li1.body?.token ?? token1;

// 4b. wrong password rejected
const badLogin = await req('POST', '/login', { body: { username: user1, password: pass1 + 'wrong' }, origin: ORIGIN });
ok('login wrong password rejected', badLogin.status === 401 || badLogin.status === 403, `status=${badLogin.status}`);

// 5. whoami
const who = await req('GET', '/whoami', { token: loginToken1 });
ok('whoami authenticated', who.status === 200 && (who.body?.username === user1 || who.body?.user?.username === user1), `status=${who.status} ${who.text?.slice(0, 120)}`);

// 6. mkdir on Desktop
const desktop = `${home1}/Desktop`;
const mk = await req('POST', '/mkdir', { token: loginToken1, body: { parent: desktop, path: `dir_${suffix}`, dedupe_name: false } });
ok('mkdir Desktop folder', mk.status === 200 && (mk.body?.uid || mk.body?.path), `status=${mk.status} ${mk.text?.slice(0, 160)}`);
const dirPath = `${desktop}/dir_${suffix}`;

// 7. readdir shows the folder
const rd = await req('POST', '/readdir', { token: loginToken1, body: { path: desktop } });
const rdItems = Array.isArray(rd.body) ? rd.body : rd.body?.items ?? [];
ok('readdir lists new folder', rd.status === 200 && rdItems.some((i) => i.name === `dir_${suffix}`), `status=${rd.status} n=${rdItems.length}`);

// 8. stat the folder
const st = await req('POST', '/stat', { token: loginToken1, body: { path: dirPath } });
ok('stat folder', st.status === 200 && (st.body?.uid || st.body?.name), `status=${st.status}`);
const dirUid = st.body?.uid;

// 9. upload a text file via the real signed batch chain
const filePath = `${dirPath}/hello_${suffix}.txt`;
const fileContent = `Hello Puter 合成数据 ${suffix}\nline two\n`;
const contentBuf = Buffer.from(fileContent, 'utf8');
const operationId = `op-${suffix}`;
const start = await req('POST', '/fs/startBatchWrite', {
    token: loginToken1,
    body: [{ fileMetadata: { path: filePath, size: contentBuf.length, contentType: 'text/plain', overwrite: true, dedupeName: false, createMissingParents: true }, guiMetadata: { operationId } }],
});
const startItem = Array.isArray(start.body) ? start.body[0] : null;
ok('startBatchWrite returns signed url', start.status === 200 && startItem?.url && startItem?.sessionId, `status=${start.status} ${start.text?.slice(0, 200)}`);

// 9b. PUT bytes to the signed URL (same-origin -> backend S3 proxy -> fauxqs)
let putStatus = 0;
if (startItem?.url) {
    const u = new URL(startItem.url);
    const putRes = await req('PUT', u.pathname + u.search, { raw: contentBuf, headers: { 'content-type': startItem.contentType || 'text/plain' } });
    putStatus = putRes.status;
    ok('signed PUT to fauxqs succeeds', putRes.status >= 200 && putRes.status < 300, `status=${putRes.status} ${putRes.text?.slice(0, 160)}`);
}

// 9c. complete the batch
const complete = await req('POST', '/fs/completeBatchWrite', {
    token: loginToken1,
    body: [{ uploadId: startItem?.sessionId, guiMetadata: { operationId } }],
});
const completeItem = Array.isArray(complete.body) ? complete.body[0] : null;
const fileEntry = completeItem?.fsEntry ?? completeItem;
ok('completeBatchWrite returns fsEntry', complete.status === 200 && (fileEntry?.uid || fileEntry?.path), `status=${complete.status} ${complete.text?.slice(0, 200)}`);
const fileUid = fileEntry?.uid;

// 10. read the file back
const readRes = await req('GET', `/read?file=${encodeURIComponent(filePath)}`, { token: loginToken1 });
ok('read returns uploaded bytes', readRes.status === 200 && readRes.buf.toString('utf8') === fileContent, `status=${readRes.status} got=${readRes.buf.toString('utf8').slice(0, 60)}`);

// 11. rename the file
const renamed = `renamed_${suffix}.txt`;
const rn = await req('POST', '/rename', { token: loginToken1, body: { path: filePath, new_name: renamed } });
ok('rename file', rn.status === 200, `status=${rn.status} ${rn.text?.slice(0, 160)}`);
const renamedPath = `${dirPath}/${renamed}`;

// 12. share the file with user2 (self-hosted: phone/card gate disabled)
const share = await req('POST', '/share', { token: loginToken1, body: { recipients: [user2], items: [renamedPath], mode: 'read' } });
ok('create share to user2', share.status === 200, `status=${share.status} ${share.text?.slice(0, 200)}`);

// 12b. user2 can read the shared file (FS ACL granted)
const sharedRead = await req('GET', `/read?file=${encodeURIComponent(renamedPath)}`, { token: token2 });
ok('share recipient can read (ACL)', sharedRead.status === 200 && sharedRead.buf.toString('utf8') === fileContent, `status=${sharedRead.status}`);

// 12c. user2 cannot write the read-only share (ACL enforced)
const sharedWrite = await req('POST', '/rename', { token: token2, body: { path: renamedPath, new_name: 'hacked.txt' } });
ok('read-only share denies recipient write', sharedWrite.status === 403 || sharedWrite.status === 401 || sharedWrite.status === 404, `status=${sharedWrite.status}`);

// 13. delete the file
const del = await req('POST', '/delete', { token: loginToken1, body: { path: renamedPath } });
ok('delete file', del.status === 200, `status=${del.status} ${del.text?.slice(0, 160)}`);

// 14. Socket.IO two-client realtime sync
const { io } = require('socket.io-client');
const net = await import('node:net');
// engine.io-client drops socketPath but forwards `agent`; a custom agent
// connects the websocket handshake through the private unix socket.
class UnixAgent extends http.Agent {
    createConnection(_options, cb) {
        const s = net.connect({ path: SOCK });
        s.once('connect', () => cb(null, s));
        s.once('error', (e) => cb(e));
        return s;
    }
}
const connectSocket = (token) => new Promise((resolveP, reject) => {
    const s = io(ORIGIN, {
        transports: ['websocket'],
        transportOptions: { websocket: { agent: new UnixAgent() } },
        auth: { auth_token: token },
        reconnection: false,
        timeout: 8000,
    });
    s.on('connect', () => resolveP(s));
    s.on('connect_error', (e) => reject(e));
    setTimeout(() => reject(new Error('socket connect timeout')), 9000);
});

let sockA, sockB;
try {
    sockA = await connectSocket(loginToken1);
    sockB = await connectSocket(loginToken1);
    ok('two socket.io clients connect (same user room)', sockA.connected && sockB.connected, `A=${sockA.id} B=${sockB.id}`);

    // A uploads a file carrying its own socket id in guiMetadata; B must
    // receive item.added + cache.updated tagged with A's socket id, which is
    // exactly what the GUI uses to filter its own echo (A.id === origId) and
    // render on the other window (B.id !== origId).
    const gotB = new Promise((res) => sockB.once('item.added', (d) => res(d)));
    const gotA = new Promise((res) => sockA.once('item.added', (d) => res(d)));
    const cacheB = new Promise((res) => sockB.once('cache.updated', (d) => res(d)));
    const syncPath = `${dirPath}/sync_${suffix}.txt`;
    const syncBuf = Buffer.from(`sync probe ${suffix}\n`, 'utf8');
    const opId = `sync-op-${suffix}`;
    const guiMeta = { operationId: opId, socketId: sockA.id, originalClientSocketId: sockA.id };
    const sStart = await req('POST', '/fs/startBatchWrite', { token: loginToken1, body: [{ fileMetadata: { path: syncPath, size: syncBuf.length, contentType: 'text/plain', overwrite: true, dedupeName: false, createMissingParents: true }, guiMetadata: guiMeta }] });
    const sItem = Array.isArray(sStart.body) ? sStart.body[0] : null;
    if (sItem?.url) {
        const u = new URL(sItem.url);
        await req('PUT', u.pathname + u.search, { raw: syncBuf, headers: { 'content-type': 'text/plain' } });
    }
    const sComplete = await req('POST', '/fs/completeBatchWrite', { token: loginToken1, body: [{ uploadId: sItem?.sessionId, guiMetadata: guiMeta }] });
    ok('upload for sync event completes', sComplete.status === 200, `status=${sComplete.status}`);
    const evtB = await Promise.race([gotB, new Promise((r) => setTimeout(() => r(null), 6000))]);
    const evtA = await Promise.race([gotA, new Promise((r) => setTimeout(() => r(null), 2000))]);
    const cacheEvt = await Promise.race([cacheB, new Promise((r) => setTimeout(() => r(null), 3000))]);
    const evtBName = evtB?.name ?? evtB?.response?.name;
    ok('client B receives item.added', evtB && evtBName === `sync_${suffix}.txt`, JSON.stringify(evtB)?.slice(0, 160));
    ok('client A also receives item.added (room fanout)', !!evtA, '');
    ok('cache.updated propagated', !!cacheEvt, JSON.stringify(cacheEvt)?.slice(0, 120));
    const origId = evtB?.original_client_socket_id ?? evtB?.response?.original_client_socket_id;
    ok('item event carries originating socket id', origId === sockA.id, `origId=${origId} A=${sockA.id}`);
    ok('cache.updated carries originating socket id', cacheEvt?.original_client_socket_id === sockA.id, `cacheOrig=${cacheEvt?.original_client_socket_id}`);
    ok('echo-filter semantics: B differs from originator', sockB.id !== origId && sockA.id === origId, `A=${sockA.id} B=${sockB.id} orig=${origId}`);
} catch (e) {
    ok('socket.io two-client sync', false, e.message);
} finally {
    sockA?.close(); sockB?.close();
}

console.log(`\nfunctional: ${passed} passed, ${failed} failed`);
console.log(`users: ${user1} / ${user2} (synthetic, isolated data dir)`);
process.exit(failed ? 1 : 0);