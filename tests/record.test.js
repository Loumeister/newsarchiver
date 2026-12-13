const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// The extension's modules are ES modules and Jest here runs CommonJS: load the file with `export` removed.
function load() {
  const src = fs.readFileSync(path.join(__dirname, '../extension/lib/record.js'), 'utf8');
  return new Function('crypto', `${src.replace(/^export /gm, '')}; return { buildRecord };`)(globalThis.crypto);
}

test('the record has exactly the documented fields, computed from the bytes', async () => {
  const { buildRecord } = load();
  const bytes = new TextEncoder().encode('abc');
  const text = await buildRecord({
    url: 'https://example.com/a?b=1', title: 'A title', savedAt: new Date('2026-01-02T03:04:05.678Z'),
    file: '2026-01-02 0304 A title (1).mhtml', bytes, extensionVersion: '1.2.3',
  });
  expect(JSON.parse(text)).toEqual({
    url: 'https://example.com/a?b=1',
    title: 'A title',
    savedAt: '2026-01-02T03:04:05Z',
    file: '2026-01-02 0304 A title (1).mhtml',
    bytes: 3,
    // SHA-256 of "abc" (FIPS 180-2 test vector)
    sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    extensionVersion: '1.2.3',
  });
  expect(Object.keys(JSON.parse(text))).toHaveLength(7);
  expect(JSON.parse(text).sha256).toBe(crypto.createHash('sha256').update('abc').digest('hex'));
});
