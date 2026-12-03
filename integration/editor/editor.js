// SPDX-License-Identifier: MIT
import { createTransport } from './transport.js';
import { normalize, applyEdit } from './text-model.js';

const file = document.querySelector('#file');
const text = document.querySelector('#text');
const save = document.querySelector('#save');
const reload = document.querySelector('#reload');
const status = document.querySelector('#status');
const error = document.querySelector('#error');
const transport = createTransport();
let raw = '', saved = '', revision, busy = false, uncertain = false;
const dirty = () => raw !== saved;
// Native confirm() is unavailable in some embedded runtimes. Keep the choice
// visible and keyboard-accessible inside the editor instead.
async function discardConfirmed(message) {
    const panel = document.createElement('div');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '确认放弃修改');
    const description = document.createElement('p');
    description.textContent = message;
    const cancel = document.createElement('button');
    cancel.textContent = '继续编辑';
    const discard = document.createElement('button');
    discard.textContent = '放弃修改';
    panel.append(description, cancel, discard);
    document.querySelector('main').prepend(panel);
    cancel.focus();
    return new Promise(resolve => {
        const finish = value => { panel.remove(); resolve(value); };
        cancel.addEventListener('click', () => finish(false), { once: true });
        discard.addEventListener('click', () => finish(true), { once: true });
    });
}
function controls() {
    text.disabled = busy || !revision;
    save.disabled = busy || !revision || !dirty() || uncertain;
    reload.disabled = busy;
}
async function perform(operation) {
    busy = true; error.hidden = true; controls();
    try { await operation(); }
    catch (reason) { error.textContent = reason.message; error.hidden = false; status.textContent = '操作未完成；当前文本保留在编辑区。'; }
    finally { busy = false; controls(); }
}
async function load() {
    if (dirty() && !await discardConfirmed('重新读取会丢弃未保存的修改。继续吗？')) return;
    await perform(async () => {
        status.textContent = '正在读取文件…';
        const result = await transport.request('read');
        raw = saved = result.text; revision = result.revision; uncertain = false;
        file.value = result.path; text.value = normalize(raw);
        document.title = `${result.name} — Puter 文本编辑器`;
        status.textContent = '文件已读取。';
    });
}
async function persist() {
    if (save.disabled) return;
    await perform(async () => {
        status.textContent = '正在保存并重新读取确认…';
        uncertain = true;
        const result = await transport.request('save', { text: raw, revision });
        revision = result.revision; saved = raw; uncertain = false;
        status.textContent = '已保存，并已重新读取确认。';
    });
}
text.addEventListener('input', () => {
    raw = applyEdit(raw, text.value);
    status.textContent = dirty() ? '有未保存的修改。' : '没有未保存的修改。'; controls();
});
save.addEventListener('click', persist);
reload.addEventListener('click', load);
document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); persist(); }
});
window.addEventListener('beforeunload', event => { if (dirty() || busy) { event.preventDefault(); event.returnValue = ''; } });
// Existing Puter window lifecycle IPC; the file transport remains separate.
const instanceId = new URLSearchParams(location.search).get('puter.app_instance_id');
window.addEventListener('message', async event => {
    if (event.source !== parent || event.origin !== location.origin || event.data?.msg !== 'windowWillClose') return;
    const close = !busy && (!dirty() || await discardConfirmed('有未保存的修改，仍要关闭吗？'));
    parent.postMessage({ msg: close, appInstanceID: instanceId, original_msg_id: event.data.msg_id }, location.origin);
});
if (parent !== window && instanceId) parent.postMessage({ msg: 'READY', appInstanceID: instanceId }, location.origin);
window.addEventListener('pagehide', () => transport.dispose(), { once: true });
load();
