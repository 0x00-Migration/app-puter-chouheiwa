// SPDX-License-Identifier: MIT
export const CHANNEL = 'puter-builtin-editor-v1';
export const MAX_BYTES = 2 * 1024 * 1024;

// getRandomValues also works on the runtime's non-HTTPS local origin, where
// crypto.randomUUID may be unavailable.
export function requestId(crypto) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createTransport(host = window) {
    const origin = host.location.origin;
    const instance = new URLSearchParams(host.location.search).get('puter.app_instance_id');
    const pending = new Map();
    let closed = false;
    const receive = event => {
        const data = event.data;
        if (event.source === host.parent && event.origin === origin && data?.channel === CHANNEL &&
            data.instance === instance && data.kind === 'ready') {
            for (const { message } of pending.values()) host.parent.postMessage(message, origin);
            return;
        }
        if (event.source !== host.parent || event.origin !== origin || data?.channel !== CHANNEL ||
            data.instance !== instance || data.kind !== 'response' || !pending.has(data.id)) return;
        const { resolve, reject, timer } = pending.get(data.id);
        clearTimeout(timer);
        pending.delete(data.id);
        if (data.ok === true) resolve(data.result);
        else reject(new Error(data.error || 'Puter 操作失败。'));
    };
    host.addEventListener('message', receive);
    return {
        request(method, params = {}) {
            if (closed || !instance || host.parent === host || origin === 'null')
                return Promise.reject(new Error('请从 Puter 桌面打开文件；当前页面没有有效的启动上下文。'));
            if (!['read', 'save'].includes(method)) return Promise.reject(new Error('不支持的操作。'));
            const id = requestId(host.crypto);
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(new Error('Puter 响应超时。若刚才正在保存，请重新读取确认结果；不要直接重复保存。'));
                }, 30000);
                const message = { channel: CHANNEL, kind: 'request', instance, id, method, params };
                pending.set(id, { resolve, reject, timer, message });
                host.parent.postMessage(message, origin);
            });
        },
        dispose() {
            closed = true;
            host.removeEventListener('message', receive);
            for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error('编辑器已关闭。')); }
            pending.clear();
        },
    };
}
