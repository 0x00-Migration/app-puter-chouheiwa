// SPDX-License-Identifier: MIT
export const normalize = text => text.replace(/^\uFEFF/, '').replace(/\r\n|\r/g, '\n');

// Textareas normalize newlines. Apply only the changed span to the raw text,
// retaining untouched CRLF / CR / LF separators, including mixed files.
export function applyEdit(raw, value) {
    // The BOM is encoding metadata, never editable textarea content.
    const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
    if (bom) raw = raw.slice(1);
    const before = normalize(raw);
    let start = 0;
    while (start < before.length && start < value.length && before[start] === value[start]) start++;
    let end = before.length, nextEnd = value.length;
    while (end > start && nextEnd > start && before[end - 1] === value[nextEnd - 1]) { end--; nextEnd--; }
    const positions = [0];
    for (let i = 0; i < raw.length; i++) {
        if (raw[i] === '\r' && raw[i + 1] === '\n') i++;
        positions.push(i + 1);
    }
    const eol = raw.match(/\r\n|\r|\n/)?.[0] ?? '\n';
    return bom + raw.slice(0, positions[start]) + value.slice(start, nextEnd).replace(/\n/g, eol) + raw.slice(positions[end]);
}
