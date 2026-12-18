const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { buildDataDir, ID, IMG, GONE, ODD, PNG } = require('./helpers/server-fixture');

const SCRIPT = path.resolve(__dirname, '../scripts/export-server-snapshots.js');
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

function listing(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    out.push(e.isDirectory() ? listing(p) : `${p}:${fs.readFileSync(p).toString('base64')}`);
  }
  return out.flat().sort();
}

let tmp;
let data;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'export-test-'));
  data = path.join(tmp, 'data');
  buildDataDir(data);
  // Second snapshot: no meta.json, no screenshot, no assets.
  const bare = path.join(data, 'snapshots', 'ffffff');
  fs.mkdirSync(bare);
  fs.writeFileSync(path.join(bare, 'index.html'), '<html><head><base href="/snap/ffffff/"></head><body>bare</body></html>');
  // A directory without index.html is skipped.
  fs.mkdirSync(path.join(data, 'snapshots', '000000'));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('exports html, screenshot, raw copy and index.json; leaves dataDir untouched', () => {
  const before = listing(data);
  const out = path.join(tmp, 'out');
  const r = run(data, out);
  expect(r.status).toBe(0);
  expect(listing(data)).toEqual(before);

  const index = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'));
  const a = index.snapshots.find(s => s.id === ID);
  const meta = JSON.parse(fs.readFileSync(path.join(data, 'snapshots', ID, 'meta.json'), 'utf8'));
  expect(a.meta).toEqual(meta);
  expect(a.html).toMatch(/^a1b2c3 Über die Brücke – 日本語/);
  expect(a.html).not.toMatch(/[:"/?]/);
  expect(a.screenshot).toBe(a.html.replace(/\.html$/, '-screenshot.png'));
  expect(fs.readFileSync(path.join(out, a.screenshot))).toEqual(PNG);
  expect(a.missingAssets).toEqual([`/assets/${ID}/${GONE}`]);

  const html = fs.readFileSync(path.join(out, a.html), 'utf8');
  const uri = `data:image/png;base64,${PNG.toString('base64')}`;
  expect(html).toContain(`<img id="plain" src="${uri}">`);
  expect(html).toContain(`srcset="${uri} 1x, ${uri} 2x"`);
  expect(html).toContain(`style="width:20px;height:20px;background:url('${uri}')"`);
  expect(html).toContain(`#bg{width:20px;height:20px;background:url(${uri})}`);
  expect(html).toContain(`<img id="gone" src="/assets/${ID}/${GONE}">`);
  expect(html).not.toContain('<base');
  expect(html).toContain('onerror="window.__ran=1"');
  expect(html).toMatch(/<head><meta http-equiv="Content-Security-Policy" content="script-src 'none'">/);
  expect(html).not.toContain(`/assets/${ID}/${IMG}`);
  expect(html).toContain(`<img id="odd1" src="data:application/octet-stream;base64,${PNG.toString('base64')}">`);
  expect(html).toContain(`<img id="odd2" src="data:application/octet-stream;base64,${PNG.toString('base64')}">`);
  expect(html).toContain(`<a id="shot" href="${encodeURIComponent(a.screenshot)}">`);

  const bare = index.snapshots.find(s => s.id === 'ffffff');
  expect(bare).toMatchObject({ meta: null, html: 'ffffff.html', screenshot: null, missingAssets: [] });
  expect(index.snapshots.find(s => s.id === '000000')).toEqual({ id: '000000', rawOnly: true });
  expect(fs.existsSync(path.join(out, 'raw', 'snapshots', '000000'))).toBe(true);

  expect(listing(path.join(out, 'raw', 'snapshots', ID))).toEqual(
    listing(path.join(data, 'snapshots', ID)).map(l => l.replace(data, out + '/raw')));
  expect(listing(path.join(out, 'raw', 'assets', ID)).length).toBe(6);
});

test('shortens a long title by bytes, so the file name fits', () => {
  const meta = path.join(data, 'snapshots', ID, 'meta.json');
  fs.writeFileSync(meta, JSON.stringify({ id: ID, title: '日本語のニュース記事'.repeat(30) }));
  const out = path.join(tmp, 'out');
  expect(run(data, out).status).toBe(0);
  const { html, screenshot } = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8')).snapshots.find(s => s.id === ID);
  expect(Buffer.byteLength(screenshot)).toBeLessThanOrEqual(255);
  expect(fs.existsSync(path.join(out, html))).toBe(true);
});

test('refuses an outDir that is a file', () => {
  const file = path.join(tmp, 'afile');
  fs.writeFileSync(file, '');
  const r = run(data, file);
  expect(r.status).not.toBe(0);
  expect(r.stderr).toMatch(/is a file/);
});

test('refuses an outDir that already holds an export', () => {
  const out = path.join(tmp, 'out');
  expect(run(data, out).status).toBe(0);
  const r = run(data, out);
  expect(r.status).not.toBe(0);
  expect(r.stderr).toMatch(/not empty/);
});

test('default outDir is <dataDir>/export', () => {
  expect(run(data).status).toBe(0);
  expect(fs.existsSync(path.join(data, 'export', 'index.json'))).toBe(true);
});

test('exits non-zero and names a snapshot that cannot be exported, still exporting the others', () => {
  const broken = path.join(data, 'snapshots', 'bbbbbb');
  fs.mkdirSync(broken);
  fs.writeFileSync(path.join(broken, 'index.html'), 'no head here');
  const out = path.join(tmp, 'out');
  const r = run(data, out);
  expect(r.status).not.toBe(0);
  expect(r.stderr).toMatch(/bbbbbb.*no <head>/);
  expect(fs.readdirSync(out).some(f => f.startsWith(ID) && f.endsWith('.html'))).toBe(true);
  // The snapshot that failed is still kept whole in raw/.
  expect(fs.readFileSync(path.join(out, 'raw', 'snapshots', 'bbbbbb', 'index.html'), 'utf8')).toBe('no head here');
});

test('sanitizeTitle keeps names short without splitting a character', () => {
  const { sanitizeTitle } = require('../scripts/export-server-snapshots');
  expect(sanitizeTitle('a/b: "c"?...')).toBe('a b c');
  // 3 + 36 * 4 = 147 bytes; one more emoji would exceed the limit, while a lone surrogate (3 bytes) would still fit.
  const long = sanitizeTitle('abc' + '😀'.repeat(100));
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(150);
  expect(long).toBe('abc' + '😀'.repeat(36));
});

test('writes each html as UTF-8 with a byte order mark, overriding a declared charset', () => {
  const dir = path.join(data, 'snapshots', 'ffffff');
  fs.writeFileSync(path.join(dir, 'index.html'), '<html><head><meta charset="windows-1252"><base href="/snap/ffffff/"></head><body>Über 日本語</body></html>');
  const out = path.join(tmp, 'out');
  expect(run(data, out).status).toBe(0);
  const bytes = fs.readFileSync(path.join(out, 'ffffff.html'));
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(bytes.toString('utf8')).toContain('Über 日本語');
});
