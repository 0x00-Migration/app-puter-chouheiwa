// Bind only the migration-owned app to the resolved launch item recorded by
// trusted UIWindow. URL parameters are checked, never used as authorization.
(() => {
// The guest engine does not run window.preload in the page's main world, so
// the transport adapter also injects this module as a document script. Guard
// against running twice where the preload does execute (host dev session).
if (globalThis.__puterAttachStarted) return;
globalThis.__puterAttachStarted = true;
// The GUI already owns the authenticated same-origin Socket.IO connection.
// Opt out of the SDK's separate default-cloud connection before SDK startup.
globalThis.puter_socket_enabled = false;
// Sizzle 2 (upstream jQuery 3) rejects runtime DOM methods because they are
// implemented in JS rather than printing [native code]. The runtime supports
// the CSS attribute flags used by Puter's trash UI; keep native QSA enabled.
if (!/\[native code\]/.test(String(document.querySelectorAll))) {
    document.querySelectorAll('[data-path="" i]'); // fail visibly if unsupported
    Object.defineProperty(window, 'jQuery', {
        configurable: true,
        set(value) {
            if (value?.find?.support) value.find.support.qsa = true;
            Object.defineProperty(window, 'jQuery', { configurable: true, writable: true, value });
        },
    });
}
const APP = 'app-bdfc3bd7-2216-4881-b9e1-3b982a200063';
const bindings = new Map();
const pending = new WeakSet();
function context(frame) {
    const win = frame.closest('.window-app');
    if (!win || win.dataset.app_uuid !== APP || win.dataset.app !== 'editor') return;
    const instanceId = win.dataset.element_uuid;
    const itemUid = win.dataset.file_uid;
    const process = globalThis.services?.get('process')?.get_by_uuid(instanceId);
    if (!process || process.meta?.app_info?.uid !== APP && process.meta?.app_info?.uuid !== APP) return;
    const url = new URL(frame.src, location.origin);
    if (url.origin !== location.origin || !/^\/builtin\/editor(?:\/index\.html|\/)?$/.test(url.pathname) ||
        url.searchParams.get('puter.app_instance_id') !== instanceId) return;
    return { instanceId, itemUid, src: frame.src, user: window.user?.uuid ?? window.user?.username };
}
function cleanup(frame) {
    bindings.get(frame)?.detach();
    bindings.delete(frame);
}
async function attach(frame) {
    if (pending.has(frame) || bindings.has(frame)) return;
    const ctx = context(frame);
    if (!ctx?.itemUid || !window.puter) return;
    pending.add(frame);
    try {
        const sdk = window.puter;
        // The real authenticated backend checks read permission before binding.
        const item = await sdk.fs.stat({ uid: ctx.itemUid });
        if (item.uid !== ctx.itemUid || item.is_dir) return;
        const mod = await import(location.origin + '/builtin/editor/parent-transport.js');
        if (!frame.isConnected || JSON.stringify(context(frame)) !== JSON.stringify(ctx)) return;
        const detach = mod.attachEditorTransport({ iframe: frame, instanceId: ctx.instanceId, itemUid: ctx.itemUid, sdk });
        bindings.set(frame, { ...ctx, detach });
        frame.addEventListener('load', () => {
            cleanup(frame);
            void attach(frame);
        }, { once: true });
    } catch (error) { console.warn('Editor launch binding refused'); }
    finally { pending.delete(frame); }
}
function scan() {
    for (const [frame, binding] of bindings) {
        const ctx = frame.isConnected ? context(frame) : null;
        if (!ctx || ctx.src !== binding.src || ctx.user !== binding.user || ctx.itemUid !== binding.itemUid) cleanup(frame);
    }
    document.querySelectorAll('.window-app-iframe').forEach(frame => void attach(frame));
}
function start() {
    import(location.origin + '/builtin/editor/file-tools.js').then(mod => mod.mountFileTools()).catch(() => console.warn('File tools failed to load'));
    new MutationObserver(scan).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'data-file_uid'] });
    scan();
}
if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true });
window.addEventListener('pagehide', () => { for (const frame of bindings.keys()) cleanup(frame); });
// Register the declared acdev actions in this trusted GUI page. Handlers
// resolve window.puter at call time, so registration never waits for login.
(async () => {
    const names = ['get_current_user', 'create_folder', 'write_text_file', 'share_file'];
    try {
        const [{ actions }, mod] = await Promise.all([
            import('acde:actions'),
            import(location.origin + '/builtin/actions/puter-actions.js'),
        ]);
        // The guest engine imports this preload before the page's acde runtime
        // has populated the declared-action set, so handle() throws "not an
        // action this app declares" until the document is ready. Retry until
        // every handler is accepted; on the host the first attempt succeeds.
        const deadline = Date.now() + 60000;
        const remaining = new Set(names);
        while (remaining.size && Date.now() < deadline) {
            for (const name of [...remaining]) {
                try { actions.handle(name, mod.puterAction(name)); remaining.delete(name); }
                catch { /* declarations not ready yet; retry */ }
            }
            if (remaining.size) await new Promise(resolve => setTimeout(resolve, 250));
        }
        if (remaining.size) console.warn('Puter action registration timed out:', [...remaining].join(', '));
    } catch (error) { console.warn('Puter action registration failed:', error?.message ?? 'unknown error'); }
})();
})();
