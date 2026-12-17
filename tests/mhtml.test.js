const fs = require('fs');
const path = require('path');

// The extension's modules are ES modules and Jest here runs CommonJS: load the file with `export` removed.
function load() {
  const src = fs.readFileSync(path.join(__dirname, '../extension/lib/mhtml.js'), 'utf8');
  return new Function('TextDecoder', 'atob', `${src.replace(/^export /gm, '')}; return { parseMhtml, decodeText, decodeHtml, decodeCss, checkSize, MAX_BYTES };`)(TextDecoder, atob);
}
const { parseMhtml, decodeText, decodeHtml, decodeCss, checkSize, MAX_BYTES } = load();

// Small files saved by this extension from 127.0.0.1 pages (tests/fixtures/mhtml).
const fixture = name => new Uint8Array(fs.readFileSync(path.join(__dirname, 'fixtures/mhtml', name)));
const bytes = s => Uint8Array.from(Buffer.from(s, 'latin1'));

// A hand-made file: `parts` are [headers, body] pairs.
const file = (parts, { top = 'Content-Type: multipart/related; boundary="B"', close = true } = {}) =>
  bytes(`${top}\r\n\r\n` + parts.map(([h, b]) => `--B\r\n${h}\r\n\r\n${b}\r\n`).join('') + (close ? '--B--\r\n' : ''));

describe('parseMhtml of files saved by the extension', () => {
  const m = parseMhtml(fixture('article.mhtml'));
  const origin = m.main.location.replace(/\/cmp$/, '');

  test('the main HTML part comes first, with its Content-Location', () => {
    expect(m.main.location).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/cmp$/);
    expect(m.main.html).toMatch(/^<!DOCTYPE html>/);
    expect(m.main.html).toContain('<h1>Harbour board approves the new pier budget</h1>');
    expect(m.parts.has(m.main.location)).toBe(false);
  });

  test('the other parts are found by Content-Location, absolute and cid:', () => {
    expect(m.parts.get(`${origin}/css/cmp.css`).type).toBe('text/css');
    expect(m.parts.get(`${origin}/img.png`).type).toBe('image/png');
    const cid = [...m.parts.keys()].filter(k => /^cid:css-.*@mhtml\.blink$/.test(k));
    expect(cid.length).toBeGreaterThan(0);
    expect(m.parts.get(cid[0]).type).toBe('text/css');
  });

  test('quoted-printable (soft line breaks) and base64 are decoded', () => {
    // a soft line break splits "<p class=3D..." across lines in the file
    expect(m.main.html).toContain('<p class="imported">The harbour board met on Tuesday to discuss the budget for the coming year, and members heard a long report');
    expect(m.main.html).not.toContain('=\r\n');
    expect([...m.parts.get(`${origin}/img.png`).bytes.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]); // PNG signature
    expect(decodeCss(m.parts.get(`${origin}/css/cmp.css`).bytes)).toContain('.gone');
  });

  test('a windows-1252 page is decoded by its meta charset, without U+FFFD', () => {
    const latin = parseMhtml(fixture('latin.mhtml'));
    expect(latin.main.html).toContain('Café board approves the pier budget');
    expect(latin.main.html).not.toContain('�');
  });

  test('CSS is decoded by its @charset', () => {
    expect(decodeCss(bytes('@charset "windows-1252";\na::after { content: "caf\xe9" }'))).toContain('café');
    expect(decodeCss(bytes('a::after { content: "caf\xc3\xa9" }'))).toContain('café'); // UTF-8 by default
    const latin = parseMhtml(fixture('latin.mhtml'));
    for (const part of latin.parts.values()) if (part.type === 'text/css') expect(decodeCss(part.bytes)).not.toContain('�');
  });
});

describe('parseMhtml on hand-made files', () => {
  const html = ['Content-Type: text/html\r\nContent-Location: http://127.0.0.1:1/a', '<p>x</p>'];

  test('quoted-printable: =E9 is one byte, a soft line break joins the lines', () => {
    const m = parseMhtml(file([['Content-Type: text/html\r\nContent-Transfer-Encoding: quoted-printable\r\nContent-Location: http://127.0.0.1:1/a', '<meta charset=3Dwindows-1252><p>Caf=E9 and a long=\r\n line</p>']]));
    expect(m.main.html).toBe('<meta charset=windows-1252><p>Café and a long line</p>');
  });

  test('a Content-ID without a Content-Location is found as cid:', () => {
    const m = parseMhtml(file([html, ['Content-Type: text/css\r\nContent-ID: <css-1@mhtml.blink>', 'p {}']]));
    expect(m.parts.get('cid:css-1@mhtml.blink').type).toBe('text/css');
  });

  test('an unquoted boundary and LF line ends work', () => {
    expect(parseMhtml(bytes('Content-Type: multipart/related; boundary=B\n\n--B\nContent-Type: text/html\n\n<p>x</p>\n--B--\n')).main.html).toBe('<p>x</p>');
  });

  test('errors name the cause', () => {
    expect(() => parseMhtml(bytes('<!doctype html><html><body>hello</body></html>'))).toThrow(/not an MHTML file/);
    expect(() => parseMhtml(new Uint8Array(0))).toThrow(/empty/);
    expect(() => parseMhtml(bytes('Content-Type: multipart/related\r\n\r\n--B\r\n'))).toThrow(/no boundary/);
    expect(() => parseMhtml(file([]))).toThrow(/no parts: there is no main page/);
    expect(() => parseMhtml(file([['Content-Type: image/png', 'x']]))).toThrow(/first part is image\/png, not text\/html/);
    expect(() => parseMhtml(file([html], { close: false }))).toThrow(/cut short: its closing boundary is missing/);
    const whole = fixture('article.mhtml');
    expect(() => parseMhtml(whole.subarray(0, whole.length - 400))).toThrow(/cut short/);
    expect(() => parseMhtml(file([['Content-Type: text/html\r\nContent-Transfer-Encoding: binary', 'x']]))).toThrow(/Content-Transfer-Encoding binary.*not supported/);
  });

  test('two parts at one address are refused by name; frames, which can share one, are not', () => {
    const css = body => ['Content-Type: text/css\r\nContent-Location: http://127.0.0.1:1/a.css', body];
    expect(() => parseMhtml(file([html, css('.x{color:red}'), css('.h{display:none}')]))).toThrow('the file has two parts at http://127.0.0.1:1/a.css');
    expect(() => parseMhtml(fixture('crafted/two-parts-one-address.mhtml'))).toThrow('two parts at http://127.0.0.1:1/a.css');
    const frame = body => ['Content-Type: text/html\r\nContent-Location: http://127.0.0.1:1/frame', body]; // as Chrome writes two iframes of one page
    expect(parseMhtml(file([html, frame('<p>one</p>'), frame('<p>two</p>')])).parts.get('http://127.0.0.1:1/frame').type).toBe('text/html');
  });

  test('CSS is decoded as CSS Syntax says: a byte order mark wins, and @charset "utf-16" means UTF-8', () => {
    for (const label of ['utf-16', 'utf-16le', 'UTF-16BE']) expect(decodeCss(bytes(`@charset "${label}"; .h{display:none}`))).toBe(`@charset "${label}"; .h{display:none}`);
    const css = parseMhtml(fixture('crafted/charset-utf16.mhtml')).parts.get('http://127.0.0.1:1/a.css');
    expect(decodeCss(css.bytes, css.charset)).toContain('.h{display:none}');
    const utf16le = Uint8Array.from([0xff, 0xfe, ...Buffer.from('@charset "windows-1252"; a::after { content: "café" }', 'utf16le')]);
    expect(decodeCss(utf16le)).toBe('@charset "windows-1252"; a::after { content: "café" }');
    expect(decodeCss(bytes('\xef\xbb\xbf@charset "windows-1252"; a::after { content: "caf\xc3\xa9" }'))).toContain('café');
    expect(decodeCss(bytes('a::after { content: "caf\xe9" }'), 'windows-1252')).toContain('café'); // the part's charset
  });

  test('an unknown charset label is named', () => {
    expect(() => decodeText(bytes('x'), 'klingon')).toThrow('unknown character set "klingon"');
    expect(() => parseMhtml(file([['Content-Type: text/html', '<meta charset="klingon"><p>x</p>']]))).toThrow('unknown character set "klingon"');
    expect(() => decodeCss(bytes('@charset "klingon";'))).toThrow(/klingon/);
    expect(decodeHtml(bytes('<meta http-equiv="Content-Type" content="text/html; charset=latin1">caf\xe9'))).toContain('café');
  });
});

test('a file over the size limit is refused by name', () => {
  expect(MAX_BYTES).toBe(64 * 1024 * 1024);
  expect(() => checkSize('big.mhtml', MAX_BYTES)).not.toThrow();
  expect(() => checkSize('big.mhtml', MAX_BYTES + 1)).toThrow('big.mhtml is 64.0 MB, over the 64 MB limit');
});

test('the code that reads the files does not touch the extension storage', () => {
  const ext = path.join(__dirname, '../extension');
  for (const f of ['lib/mhtml.js', 'viewer/compare.js', 'viewer/compare.html', 'viewer/snapshot-text.js', 'viewer/diff-view.js']) {
    expect(fs.readFileSync(path.join(ext, f), 'utf8')).not.toMatch(/chrome\.storage|indexedDB|lib\/storage\.js/);
  }
});
