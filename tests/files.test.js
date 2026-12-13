const fs = require('fs');
const path = require('path');

// The extension's modules are ES modules and Jest here runs CommonJS: load the file with `export` removed.
function load() {
  const src = fs.readFileSync(path.join(__dirname, '../extension/lib/files.js'), 'utf8');
  return new Function(`${src.replace(/^export /gm, '')}; return { sanitizeFilename };`)();
}

const { sanitizeFilename } = load();
const bytes = s => new TextEncoder().encode(s).length;
// Date prefix, Chrome's " (99)" suffix and the record's extension around the title.
const fullName = title => `2026-01-02 0304 ${title} (99).mhtml.json`;

test('a long three-byte title is cut by bytes without splitting a character', () => {
  const out = sanitizeFilename('新'.repeat(120));
  expect(out).toBe('新'.repeat(50));
  expect(bytes(fullName(out))).toBeLessThanOrEqual(255);
});

test('four-byte characters are not split', () => {
  const out = sanitizeFilename('\u{1F600}'.repeat(70)); // 70 characters, under the 80 cap
  expect(out).toBe('\u{1F600}'.repeat(37));
  expect(bytes(out)).toBeLessThanOrEqual(150);
  expect(bytes(fullName(out))).toBeLessThanOrEqual(255);
});

test('short and ASCII titles keep the 80-character cap', () => {
  expect(sanitizeFilename('a'.repeat(200))).toBe('a'.repeat(80));
  expect(sanitizeFilename('Hello. ')).toBe('Hello');
});
