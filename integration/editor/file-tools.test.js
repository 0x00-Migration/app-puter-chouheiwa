import { test, expect } from 'bun:test';
import { checksum, diffText, inspectJSON, inspectCSV, decode, readFile } from './file-tools.js';
test('SHA-256 known vector and mismatches', async () => {
    expect(await checksum(new TextEncoder().encode('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')).toContain('校验一致');
    expect(await checksum(new Uint8Array(), '0'.repeat(64))).toContain('校验不一致');
    await expect(checksum(new Uint8Array(), 'bad')).rejects.toThrow('64');
});
test('diff preserves CRLF, changes and limits', () => {
    expect(diffText('one\ntwo\n', 'one\nthree\n')).toContain('新增 1 行，删除 1 行');
    expect(diffText('a\r\n', 'a\n')).toContain('␍');
    expect(diffText('', '')).toContain('内容完全一致');
    expect(diffText('', 'a')).toContain('新增 1 行，删除 0 行');
    expect(() => diffText('\n'.repeat(1000), '')).toThrow('1000');
});
test('JSON pointer handles escaped keys, null and inherited property rejection', () => {
    expect(inspectJSON('{"a/b":{"~":null}}', '/a~1b/~0')).toContain('null');
    for (const [text, pointer] of [['{}', '/toString'], ['[]', '/length'], ['{}', '/a~2'], ['{', '']])
        expect(() => inspectJSON(text, pointer)).toThrow();
});
test('CSV parses quoted comma/newline/quote and detects invalid tables', () => {
    expect(inspectCSV('name,amount\r\n"a,b",3\r\n"a\n""b",5\r\n')).toContain('合计 8');
    expect(inspectCSV('name,amount\na,\nb,2\n')).toContain('空值 1');
    for (const value of ['a,b\n1', 'a\n"unclosed', 'a\n"x"z', ','.repeat(100)]) expect(() => inspectCSV(value)).toThrow();
});
test('unauthenticated, traversal, directory and invalid UTF-8 fail', async () => {
    await expect(readFile({}, '/a')).rejects.toThrow('登录');
    await expect(readFile({ authToken: 'synthetic' }, '/a/../b')).rejects.toThrow('路径');
    await expect(readFile({ authToken: 'synthetic', fs: { stat: async () => ({ is_dir: true }) } }, '/a')).rejects.toThrow('文件夹');
    expect(() => decode(new Uint8Array([255]))).toThrow('UTF-8');
});
