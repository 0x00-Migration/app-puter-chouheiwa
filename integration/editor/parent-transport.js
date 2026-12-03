// SPDX-License-Identifier: MIT
// Import in the trusted Puter GUI, never in the child editor.
import { CHANNEL, MAX_BYTES, requestId } from './transport.js';

class EditorError extends Error {}
const fail = message => { throw new EditorError(message); };
const equal = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/** Bind one trusted launch item to one editor iframe. No child-supplied paths. */
export function attachEditorTransport({ iframe, instanceId, itemUid, sdk, host = window }) {
    const origin = host.location.origin;
    const url = new URL(iframe.src, origin);
    if (origin === 'null' || url.origin !== origin || !/^\/builtin\/editor(?:\/index\.html|\/)?$/.test(url.pathname) ||
        url.searchParams.get('puter.app_instance_id') !== instanceId || !instanceId ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(itemUid))
        throw new Error('Invalid trusted editor launch binding');
    let active = true, busy = false, baseline, revision;
    const seen = new Set();
    const stat = async () => {
        const item = await sdk.fs.stat({ uid: itemUid });
        if (item.uid !== itemUid || item.is_dir || typeof item.path !== 'string' || !item.path.startsWith('/'))
            fail('文件不存在或不是可编辑的普通文件。');
        if (item.size > MAX_BYTES) fail('文件超过 2 MiB 限制。');
        return item;
    };
    const read = async () => {
        const blob = await sdk.fs.read(itemUid);
        if (blob.size > MAX_BYTES) fail('文件超过 2 MiB 限制。');
        return new Uint8Array(await blob.arrayBuffer());
    };
    const receive = async event => {
        const data = event.data;
        if (!active || event.origin !== origin || event.source !== iframe.contentWindow ||
            data?.channel !== CHANNEL || data.kind !== 'request' || data.instance !== instanceId ||
            typeof data.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(data.id) || seen.has(data.id)) return;
        // Bound replay memory. Reopen the editor after this many operations.
        if (seen.size >= 4096) return;
        seen.add(data.id);
        const respond = payload => {
            if (active) event.source.postMessage({ channel: CHANNEL, kind: 'response', instance: instanceId, id: data.id, ...payload }, origin);
        };
        if (busy) { respond({ ok: false, error: '另一项文件操作尚未完成。' }); return; }
        busy = true;
        try {
            if (!['read', 'save'].includes(data.method)) fail('不支持的操作。');
            const item = await stat();
            if (!active) return;
            if (data.method === 'read') {
                const bytes = await read();
                let text;
                try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
                catch { fail('文件不是有效的 UTF-8 文本，未进行修改。'); }
                if (text.includes('\0')) fail('文件可能是二进制内容，未进行修改。');
                baseline = bytes;
                revision = requestId(host.crypto);
                respond({ ok: true, result: { text, name: item.name, path: item.path, revision } });
            } else {
                const { text, revision: expected } = data.params ?? {};
                if (!baseline || expected !== revision) fail('请先重新读取文件，再保存。');
                if (typeof text !== 'string' || text.length > MAX_BYTES || text.includes('\0')) fail('文本无效或过大。');
                const bytes = new TextEncoder().encode(text);
                if (bytes.length > MAX_BYTES) fail('文件超过 2 MiB 限制。');
                if (!equal(await read(), baseline)) fail('文件已在其他窗口修改。请先复制当前修改，再重新读取合并。');
                // Recheck identity at the write path. This is not an atomic CAS.
                const atPath = await sdk.fs.stat({ path: item.path });
                if (atPath.uid !== itemUid) fail('文件已移动或被替换，请重新打开。');
                if (!active) return;
                await sdk.fs.write(item.path, new Blob([bytes], { type: 'text/plain;charset=utf-8' }), { overwrite: true, dedupeName: false });
                baseline = undefined; // Any uncertain result requires a fresh read.
                if (!equal(await read(), bytes)) fail('保存后读取的内容不一致，请重新读取确认。');
                baseline = bytes;
                revision = requestId(host.crypto);
                respond({ ok: true, result: { revision } });
            }
        } catch (error) {
            // Do not forward SDK errors: they can contain URLs or credentials.
            const safe = error instanceof EditorError;
            respond({ ok: false, error: safe ? error.message : 'Puter 文件操作失败。请检查权限或连接后重新读取。' });
        } finally { busy = false; }
    };
    host.addEventListener('message', receive);
    iframe.contentWindow.postMessage({ channel: CHANNEL, kind: 'ready', instance: instanceId }, origin);
    return () => { active = false; baseline = undefined; host.removeEventListener('message', receive); };
}
