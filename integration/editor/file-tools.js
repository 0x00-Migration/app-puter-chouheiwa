// SPDX-License-Identifier: MIT
// Read-only tools. All file access stays in the authenticated parent SDK.
const LIMIT = 2 * 1024 * 1024;
export async function readFile(sdk, path) {
    if (!sdk?.authToken) throw new Error('请先登录 Puter。');
    if (typeof path !== 'string' || !path.startsWith('/') || path.length > 4096 ||
        /[\\\0]/.test(path) || path.split('/').slice(1).some(s => !s || s === '.' || s === '..'))
        throw new Error('请输入文件的完整 Puter 路径，例如 /用户名/Desktop/notes.txt。');
    let item, blob;
    try {
        item = await sdk.fs.stat({ path });
        if (item.is_dir) throw new Error('directory');
        if (item.size > LIMIT) throw new Error('size');
        blob = await sdk.fs.read(item.uid);
    } catch (e) {
        if (e.message === 'directory') throw new Error('请选择文件，不能读取文件夹。');
        if (e.message === 'size') throw new Error('文件超过 2 MiB 限制。');
        throw new Error('无法读取文件：请检查路径、登录状态和读取权限。');
    }
    if (blob.size > LIMIT) throw new Error('文件超过 2 MiB 限制。');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length > LIMIT) throw new Error('文件超过 2 MiB 限制。');
    return bytes;
}
export function decode(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { throw new Error('文件不是有效的 UTF-8 文本。'); }
}
export async function checksum(bytes, expected = '') {
    const wanted = expected.trim().toLowerCase();
    if (wanted && !/^[a-f0-9]{64}$/.test(wanted)) throw new Error('预期 SHA-256 必须是 64 位十六进制。');
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
        .map(b => b.toString(16).padStart(2, '0')).join('');
    return `${bytes.length} bytes\nSHA-256: ${digest}\n${wanted ? (wanted === digest ? '校验一致' : '校验不一致') : '可输入预期摘要进行校验'}`;
}
export function diffText(a, b) {
    const left = a === '' ? [] : a.split('\n'), right = b === '' ? [] : b.split('\n');
    if (left.length > 1000 || right.length > 1000) throw new Error('比较最多支持每个文件 1000 行。');
    const dp = Array.from({ length: left.length + 1 }, () => new Uint16Array(right.length + 1));
    for (let i = left.length - 1; i >= 0; i--) for (let j = right.length - 1; j >= 0; j--)
        dp[i][j] = left[i] === right[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0, j = 0, added = 0, removed = 0;
    const lines = [];
    while (i < left.length || j < right.length) {
        if (i < left.length && j < right.length && left[i] === right[j]) { i++; j++; }
        else if (j < right.length && (i === left.length || dp[i][j + 1] >= dp[i + 1][j])) {
            lines.push(`+ ${++j}: ${right[j - 1].replace(/\r/g, '␍')}`); added++;
        } else { lines.push(`- ${++i}: ${left[i - 1].replace(/\r/g, '␍')}`); removed++; }
    }
    return `新增 ${added} 行，删除 ${removed} 行（+ 右侧行号，- 左侧行号；保留换行差异）\n${lines.join('\n') || '内容完全一致'}`;
}
export function inspectJSON(text, pointer = '') {
    let value;
    try { value = JSON.parse(text); } catch { throw new Error('JSON 语法无效，请检查引号、逗号和括号。'); }
    if (pointer && !pointer.startsWith('/')) throw new Error('JSON Pointer 必须为空或以 / 开头。');
    if (pointer) for (const raw of pointer.slice(1).split('/')) {
        if (/~(?![01])/u.test(raw)) throw new Error('JSON Pointer 转义无效，使用 ~0 或 ~1。');
        const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
        if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key) ||
            (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key))) throw new Error('JSON Pointer 对应的值不存在。');
        value = value[key];
    }
    return `JSON 有效；所选类型：${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}\n${JSON.stringify(value, null, 2)}`;
}
export function inspectCSV(text) {
    const rows = []; let row = [], cell = '', quoted = false, closed = false;
    function field() { row.push(cell); cell = ''; closed = false; if (row.length > 100) throw new Error('CSV 最多支持 100 列。'); }
    function record() { field(); rows.push(row); row = []; if (rows.length > 10001) throw new Error('CSV 最多支持 10000 条数据记录。'); }
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else { quoted = false; closed = true; } } else cell += c; }
        else if (c === ',') field();
        else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; record(); }
        else if (c === '"' && !cell && !closed) quoted = true;
        else { if (closed || c === '"') throw new Error('CSV 引号格式无效。'); cell += c; }
    }
    if (quoted) throw new Error('CSV 存在未闭合的引号。');
    if (cell || row.length || closed) record();
    if (!rows.length) throw new Error('CSV 为空，至少需要表头。');
    const header = rows.shift();
    if (header.length > 100) throw new Error('CSV 最多支持 100 列。');
    if (rows.some(r => r.length !== header.length)) throw new Error('CSV 每行列数必须与表头相同。');
    return `${rows.length} 条数据记录，${header.length} 列（首行为表头）\n` + header.map((name, n) => {
        const values = rows.map(r => r[n]);
        const filled = values.filter(v => v.trim() !== '');
        const numbers = filled.map(Number);
        const numeric = filled.length > 0 && numbers.every(Number.isFinite);
        return `${n + 1}. ${name || '(空表头)'}：空值 ${values.length - filled.length}；不同值 ${new Set(values).size}` +
            (numeric ? `；最小 ${Math.min(...numbers)}；最大 ${Math.max(...numbers)}；合计 ${numbers.reduce((a, b) => a + b, 0)}` : '；文本列');
    }).join('\n');
}

export function mountFileTools(host = window) {
    const button = document.createElement('button');
    button.textContent = '文件工具'; button.className = 'button';
    button.style.cssText = 'position:fixed;right:16px;top:12px;z-index:99999';
    document.body.append(button);
    let panel;
    button.onclick = () => {
        if (panel?.isConnected) { panel.querySelector('input').focus(); return; }
        panel = document.createElement('section');
        panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Puter 文件工具');
        panel.style.cssText = 'position:fixed;inset:65px 7% 65px;z-index:99999;background:white;color:#222;padding:24px;overflow:auto;border:1px solid #888;border-radius:8px;box-shadow:0 8px 30px #0005';
        panel.innerHTML = '<h2>文件工具</h2><p>只读分析；每个文件最多 2 MiB。使用当前账户的 Puter 读取权限。</p>' +
            '<label>文件路径 <input aria-label="文件路径" style="width:75%"></label><br><br>' +
            '<label>第二个文件路径（文本比较） <input aria-label="第二个文件路径" style="width:60%"></label><br><br>' +
            '<label>预期 SHA-256（可留空） <input aria-label="预期 SHA-256" style="width:60%"></label><br><br>' +
            '<label>JSON Pointer（空值表示全文） <input aria-label="JSON Pointer" placeholder="/items/0"></label><br><br>' +
            '<div></div><pre role="status" aria-label="文件工具结果" style="white-space:pre-wrap;overflow-wrap:anywhere;user-select:text"></pre>';
        const inputs = panel.querySelectorAll('input');
        inputs[0].placeholder = `/${host.user?.username || '用户名'}/Desktop/file.txt`;
        const output = panel.querySelector('pre'), actions = panel.querySelector('div');
        let generation = 0;
        const buttons = [];
        for (const [name, operation] of [
            ['SHA-256 校验', async (sdk, bytes) => checksum(bytes, inputs[2].value)],
            ['文本差异比较', async (sdk, bytes) => diffText(decode(bytes), decode(await readFile(sdk, inputs[1].value)))],
            ['JSON 检查与查询', async (sdk, bytes) => inspectJSON(decode(bytes), inputs[3].value)],
            ['CSV 数据概览', async (sdk, bytes) => inspectCSV(decode(bytes))],
        ]) {
            const action = document.createElement('button'); action.className = 'button'; action.textContent = name;
            action.style.marginRight = '8px'; actions.append(action); buttons.push(action);
            action.onclick = async () => {
                const version = ++generation, sdk = host.puter, token = sdk?.authToken;
                buttons.forEach(b => b.disabled = true); inputs.forEach(i => i.disabled = true); output.textContent = '正在读取和分析…';
                try {
                    const result = await operation(sdk, await readFile(sdk, inputs[0].value));
                    if (version === generation && panel.isConnected && host.puter?.authToken === token) output.textContent = result;
                } catch (e) { if (version === generation && panel.isConnected) output.textContent = `操作失败：${e.message}`; }
                finally { buttons.forEach(b => b.disabled = false); inputs.forEach(i => i.disabled = false); }
            };
        }
        const close = document.createElement('button'); close.className = 'button'; close.textContent = '关闭文件工具';
        close.onclick = () => { generation++; panel.remove(); button.focus(); };
        panel.append(close); document.body.append(panel); inputs[0].focus();
    };
    // Never leave one account's analysis visible after logout/account switching.
    let token = host.puter?.authToken;
    const timer = setInterval(() => { if (token !== host.puter?.authToken) { token = host.puter?.authToken; panel?.remove(); } }, 500);
    host.addEventListener('pagehide', () => clearInterval(timer), { once: true });
}
