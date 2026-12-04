// SPDX-License-Identifier: MIT
// Import in the trusted Puter GUI preload only. Handlers reuse the GUI's
// authenticated same-origin Puter SDK, so every call rides the existing
// session, FS ACLs and path authorization. Arguments never grant access.
const MAX_BYTES = 2 * 1024 * 1024; // same limit as the builtin editor
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;

class ActionFailure extends Error {
    constructor(code, message) { super(message); this.code = code; }
}
const ok = output => ({ ok: true, output });
const err = (code, message) => ({ error: { code, message } });
const fail = (code, message) => { throw new ActionFailure(code, message); };

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function checkArgs(args, allowed) {
    if (!isPlainObject(args)) fail('invalid_input', 'Arguments must be a JSON object.');
    for (const key of Object.keys(args)) {
        if (!allowed.includes(key)) fail('invalid_input', `Unknown argument: ${key}.`);
    }
}

// Canonical absolute paths only: no relative resolution, no traversal, no
// double or trailing slashes, no backslashes or NUL.
function checkPath(value, label) {
    if (typeof value !== 'string' || value.length > 4096 || !value.startsWith('/') ||
        value.includes('\0') || value.includes('\\') ||
        (value !== '/' && value.split('/').slice(1).some(s => s === '' || s === '.' || s === '..')))
        fail('invalid_input', `${label} must be a canonical absolute path like /user/Desktop/name.`);
    return value;
}

function checkName(value) {
    if (typeof value !== 'string' || value.length < 1 || value.length > 255 ||
        /[/\\\0]/.test(value) || value === '.' || value === '..')
        fail('invalid_input', 'name must be 1-255 characters without /, \\ or NUL, and not "." or "..".');
    return value;
}

function requireSdk(host) {
    const sdk = host.puter;
    if (!sdk?.authToken || !sdk.fs)
        fail('unauthenticated', 'Sign in to Puter in the app window before calling this action.');
    return sdk;
}

// Backend/SDK errors may carry URLs or credentials in their messages; map
// them to stable codes instead of forwarding raw text.
function mapError(e) {
    const status = Number(e?.status ?? e?.response?.status ?? e?.statusCode ?? 0);
    const code = typeof e?.code === 'string' ? e.code : '';
    if (status === 401 || code === 'unauthorized' || code === 'token_expired')
        return err('unauthenticated', 'The Puter session is not signed in or has expired.');
    if (status === 403 || code === 'forbidden' || code === 'permission_denied')
        return err('permission_denied', 'The signed-in user is not allowed to perform this operation.');
    if (status === 404 || /not_found|does_not_exist|no_such/.test(code))
        return err('not_found', 'The referenced file or directory does not exist.');
    if (status === 409 || /same_name|already_exists/.test(code))
        return err('already_exists', 'An item with the same name already exists.');
    return err('operation_failed', 'The Puter operation failed. Check paths, permissions and connection, then retry.');
}

async function statOrNull(sdk, path) {
    try { return await sdk.fs.stat({ path }); }
    catch (e) {
        const mapped = mapError(e);
        if (mapped.error.code === 'not_found') return null;
        fail(mapped.error.code, mapped.error.message);
    }
}

const entryOf = item => ({
    uid: item.uid,
    name: item.name,
    path: item.path,
    is_dir: Boolean(item.is_dir),
    size: item.size ?? null,
    created: item.created ?? null,
    modified: item.modified ?? null,
});

const equalBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

async function getCurrentUser(args, call, host) {
    checkArgs(args, []);
    const sdk = requireSdk(host);
    if (call?.signal?.aborted) return err('cancelled', 'The action was cancelled.');
    const user = await sdk.auth.getUser();
    const username = user?.username;
    if (typeof username !== 'string' || !username)
        fail('unauthenticated', 'The Puter session is not signed in or has expired.');
    return ok({ username, home: `/${username}`, desktop: `/${username}/Desktop` });
}

async function createFolder(args, call, host) {
    checkArgs(args, ['parent', 'name']);
    const parent = checkPath(args.parent, 'parent');
    const name = checkName(args.name);
    const sdk = requireSdk(host);
    if (call?.signal?.aborted) return err('cancelled', 'The action was cancelled.');
    let parentItem;
    try { parentItem = await sdk.fs.stat({ path: parent }); }
    catch (e) {
        const mapped = mapError(e);
        if (mapped.error.code === 'not_found')
            fail('not_found', 'The parent directory does not exist in Puter. Call get_current_user to get the signed-in user\'s real home and Desktop paths.');
        fail(mapped.error.code, mapped.error.message);
    }
    if (!parentItem.is_dir) fail('invalid_input', 'parent is not a directory.');
    const fullPath = parent === '/' ? `/${name}` : `${parent}/${name}`;
    // The backend mkdir is idempotent for an existing directory; refuse
    // duplicates explicitly instead of silently returning the old entry.
    const target = await statOrNull(sdk, fullPath);
    if (target) fail('already_exists', 'An item with this name already exists in the parent directory.');
    const created = await sdk.fs.mkdir(fullPath, { overwrite: false, dedupeName: false, createMissingParents: false });
    const item = await sdk.fs.stat({ path: fullPath });
    if (!item.is_dir || item.uid !== created.uid)
        fail('operation_failed', 'The created folder could not be verified after mkdir.');
    return ok({ entry: entryOf(item) });
}

async function writeTextFile(args, call, host) {
    checkArgs(args, ['path', 'content', 'overwrite']);
    const path = checkPath(args.path, 'path');
    if (path === '/') fail('invalid_input', 'path must name a file, not the root.');
    const { content } = args;
    if (typeof content !== 'string') fail('invalid_input', 'content must be a string.');
    if (content.includes('\0')) fail('invalid_input', 'content must not contain NUL characters.');
    if (LONE_SURROGATE.test(content)) fail('invalid_input', 'content is not valid UTF-8 (unpaired surrogate).');
    const overwrite = args.overwrite ?? false;
    if (typeof overwrite !== 'boolean') fail('invalid_input', 'overwrite must be a boolean.');
    const bytes = new TextEncoder().encode(content);
    if (bytes.length > MAX_BYTES) fail('invalid_input', 'content exceeds the 2 MiB text limit.');
    const sdk = requireSdk(host);
    if (call?.signal?.aborted) return err('cancelled', 'The action was cancelled.');
    const existing = await statOrNull(sdk, path);
    if (existing?.is_dir) fail('invalid_input', 'path is an existing directory, not a file.');
    if (existing && !overwrite)
        fail('already_exists', 'The file already exists. Pass overwrite:true explicitly to replace its content.');
    await sdk.fs.write(path, new Blob([bytes], { type: 'text/plain;charset=utf-8' }),
        { overwrite, dedupeName: false, createMissingParents: false });
    const item = await sdk.fs.stat({ path });
    if (item.is_dir || item.size !== bytes.length)
        fail('operation_failed', 'The stored size does not match the written bytes.');
    const blob = await sdk.fs.read(item.uid);
    const stored = new Uint8Array(await blob.arrayBuffer());
    if (!equalBytes(stored, bytes))
        fail('operation_failed', 'Reading the file back returned different bytes than were written.');
    return ok({ entry: entryOf(item), overwritten: Boolean(existing), read_back_verified: true });
}

async function shareFile(args, call, host) {
    checkArgs(args, ['path', 'username', 'mode']);
    const path = checkPath(args.path, 'path');
    const { username } = args;
    if (typeof username !== 'string' || !/^[A-Za-z0-9_]{1,64}$/.test(username))
        fail('invalid_input', 'username must be an existing Puter username (letters, digits, underscore).');
    const mode = args.mode ?? 'read';
    if (mode !== 'read' && mode !== 'write') fail('invalid_input', 'mode must be "read" or "write".');
    const sdk = requireSdk(host);
    if (host.user?.username && username.toLowerCase() === String(host.user.username).toLowerCase())
        fail('invalid_input', 'Cannot share an item with yourself.');
    if (call?.signal?.aborted) return err('cancelled', 'The action was cancelled.');
    const item = await sdk.fs.stat({ path });
    if (item.is_dir) fail('invalid_input', 'This action shares files only, not directories.');
    const shares = await sdk.fs.share(path, { username }, mode);
    const share = Array.isArray(shares) ? shares[0] : null;
    if (!share?.uid || share.mode !== mode)
        fail('operation_failed', 'The backend did not return a matching share.');
    return ok({
        share: {
            uid: share.uid,
            mode: share.mode,
            path: share.path ?? item.path,
            entryUid: share.entryUid ?? item.uid,
            recipient: share.holder ?? username,
        },
    });
}

/** Wrap one declared action for registration on this trusted GUI page. */
export function puterAction(name, host = window) {
    const handlers = {
        get_current_user: getCurrentUser,
        create_folder: createFolder,
        write_text_file: writeTextFile,
        share_file: shareFile,
    };
    const handler = handlers[name];
    if (!handler) throw new Error(`Unknown Puter action: ${name}`);
    return async (args, call) => {
        try { return await handler(args, call, host); }
        catch (e) {
            if (e instanceof ActionFailure) return err(e.code, e.message);
            return mapError(e);
        }
    };
}