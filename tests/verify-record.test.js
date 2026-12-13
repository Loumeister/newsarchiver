const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function load() {
  const src = fs.readFileSync(path.join(__dirname, '../extension/lib/record.js'), 'utf8');
  return new Function('crypto', `${src.replace(/^export /gm, '')}; return { sha256Hex, buildRecord, verifyRecord };`)(globalThis.crypto);
}
const { sha256Hex, buildRecord, verifyRecord } = load();
const bytes = new TextEncoder().encode('abc');
const ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

test('sha256Hex gives the known digest, in lowercase hex', async () => {
  expect(await sha256Hex(bytes)).toBe(ABC);
  expect(await sha256Hex(new Uint8Array(0))).toBe(crypto.createHash('sha256').digest('hex'));
});

test('buildRecord output is unchanged: the same fields in the same order, with sha256Hex of the bytes', async () => {
  const text = await buildRecord({ url: 'https://example.com/a', title: 'T', savedAt: new Date('2026-01-02T03:04:05.678Z'), file: 'f.mhtml', bytes, extensionVersion: '1.0.0' });
  expect(text).toBe(`{\n  "url": "https://example.com/a",\n  "title": "T",\n  "savedAt": "2026-01-02T03:04:05Z",\n  "file": "f.mhtml",\n  "bytes": 3,\n  "sha256": "${ABC}",\n  "extensionVersion": "1.0.0"\n}\n`);
});

describe('verifyRecord', () => {
  const record = extra => JSON.stringify({ bytes: 3, sha256: ABC, ...extra });
  test('match', async () => { expect(await verifyRecord(bytes, record())).toBe('match'); });
  test('changed: the hash or the byte count differs', async () => {
    expect(await verifyRecord(new TextEncoder().encode('abd'), record())).toBe('changed');
    expect(await verifyRecord(bytes, record({ bytes: 4 }))).toBe('changed');
    expect(await verifyRecord(bytes, record({ sha256: '0'.repeat(64) }))).toBe('changed');
  });
  test('no-record', async () => {
    expect(await verifyRecord(bytes, null)).toBe('no-record');
    expect(await verifyRecord(bytes, undefined)).toBe('no-record');
  });
  test('unreadable: not JSON, or no 64-digit sha256', async () => {
    for (const text of ['', 'not json', 'null', '[]', '{}', record({ sha256: 'abc' }), record({ sha256: 7 }), record({ sha256: 'z'.repeat(64) })]) {
      expect(await verifyRecord(bytes, text)).toBe('unreadable');
    }
  });
});
