/**
 * Reader for the .mhtml files this extension saves (Chrome's MHTML: a multipart/related document whose first part is
 * the page). Pure: no imports, no storage, no network. Only what Chrome writes is understood; anything else fails
 * with an Error that names the cause, never with a guess.
 */

/** The largest file the compare page reads. */
export const MAX_BYTES = 64 * 1024 * 1024;

/** Throws when a file of `size` bytes is over the limit, naming the file. */
export function checkSize(name, size) {
  if (size > MAX_BYTES) throw new Error(`${name} is ${(size / 1048576).toFixed(1)} MB, over the ${MAX_BYTES / 1048576} MB limit`);
}

// The bytes as a string of one character per byte, so headers and boundaries can be searched with string methods.
function binaryString(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return s;
}

const toBytes = s => Uint8Array.from(s, c => c.charCodeAt(0));

/** Header block `text` (up to the blank line) as a Map of lower-case names to unfolded values. */
function parseHeaders(text) {
  const headers = new Map();
  for (const line of text.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at > 0 && !headers.has(line.slice(0, at).toLowerCase())) headers.set(line.slice(0, at).toLowerCase(), line.slice(at + 1).trim());
  }
  return headers;
}

/** The value of parameter `name` in a header such as `text/html; charset="utf-8"`, or undefined. */
function param(value, name) {
  const m = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]*))`, 'i').exec(value || '');
  return m ? (m[1] ?? m[2]) : undefined;
}

// Split `text` at the first blank line: [headers, body].
function splitHead(text) {
  const m = /\r?\n\r?\n/.exec(text);
  return m ? [text.slice(0, m.index), text.slice(m.index + m[0].length)] : [text, ''];
}

function decodeQuotedPrintable(s) {
  const joined = s.replace(/=\r?\n/g, '');
  const out = [];
  for (let i = 0; i < joined.length; i++) {
    const c = joined[i];
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(joined.slice(i + 1, i + 3))) { out.push(parseInt(joined.slice(i + 1, i + 3), 16)); i += 2; }
    else out.push(c.charCodeAt(0));
  }
  return Uint8Array.from(out);
}

function decodeBody(body, encoding) {
  switch ((encoding || '7bit').toLowerCase()) {
    case 'quoted-printable': return decodeQuotedPrintable(body);
    case 'base64': {
      try { return toBytes(atob(body.replace(/\s+/g, ''))); } catch { throw new Error('a part has invalid base64 data'); }
    }
    case '7bit': return toBytes(body);
    default: throw new Error(`a part uses Content-Transfer-Encoding ${encoding}, which is not supported (Chrome writes quoted-printable and base64)`);
  }
}

/**
 * Parse an .mhtml file.
 * @param {Uint8Array} bytes
 * @returns {{ main: { location: string, bytes: Uint8Array, charset?: string, html: string },
 *            parts: Map<string, { type: string, charset?: string, bytes: Uint8Array }> }}
 *   `main` is the first part, which must be text/html (`html` is decoded, see decodeHtml); `parts` holds the other parts
 *   by Content-Location, so both `http://...` and `cid:css-...@mhtml.blink` addresses are keys (a part with only a
 *   Content-ID is kept under `cid:` and that id). Two parts at one address are refused, unless both are pages (frames).
 * @throws {Error} naming the cause when the file is not a complete MHTML file from Chrome
 */
export function parseMhtml(bytes) {
  if (!bytes.length) throw new Error('the file is empty');
  const text = binaryString(bytes);
  const [head, rest] = splitHead(text);
  const top = parseHeaders(head);
  const type = top.get('content-type') || '';
  if (!/^multipart\//i.test(type)) throw new Error('it is not an MHTML file (the first header block has no multipart Content-Type)');
  const boundary = param(type, 'boundary');
  if (!boundary) throw new Error('it is not a complete MHTML file: the Content-Type has no boundary');

  const delimiter = `--${boundary}`;
  const sections = [];
  let closed = false;
  let at = -1;
  // Delimiters are at the start of a line; the text before the first one is a preamble.
  for (let from = 0; ;) {
    const found = rest.indexOf(delimiter, from);
    if (found < 0) break;
    from = found + delimiter.length;
    if (found > 0 && rest[found - 1] !== '\n') continue;
    if (at >= 0) sections.push(rest.slice(at, found).replace(/\r?\n$/, ''));
    if (rest.startsWith('--', from)) { closed = true; break; }
    at = rest.indexOf('\n', from) + 1;
    if (!at) break;
  }
  if (!closed) throw new Error('the file is cut short: its closing boundary is missing (is the download complete?)');

  const parts = new Map();
  let main;
  for (const section of sections) {
    const [h, body] = splitHead(section);
    const headers = parseHeaders(h);
    const partType = (headers.get('content-type') || 'text/plain').split(';')[0].trim().toLowerCase();
    const part = { type: partType, charset: param(headers.get('content-type'), 'charset'), bytes: decodeBody(body, headers.get('content-transfer-encoding')) };
    const id = headers.get('content-id')?.replace(/^<|>$/g, '');
    const location = headers.get('content-location') || (id && `cid:${id}`) || '';
    if (!main) {
      if (partType !== 'text/html') throw new Error(`the first part is ${partType}, not text/html: the file has no main page`);
      main = { location: location || top.get('snapshot-content-location') || '', ...part };
    } else if (location) {
      const other = parts.get(location);
      if (!other) parts.set(location, part);
      // Chrome writes each resource once, so which of two the page used would be a guess. Two frames of one address are
      // two pages at that address; a page is never read as a stylesheet or image.
      else if (other.type !== 'text/html' || partType !== 'text/html') throw new Error(`the file has two parts at ${location}, so which one the page used is not known`);
    }
  }
  if (!main) throw new Error('the file has no parts: there is no main page');
  main.html = decodeHtml(main.bytes, main.charset);
  return { main, parts };
}

/** TextDecoder for `label`, or an Error naming the unknown label. */
function decoder(label) {
  try { return new TextDecoder(label); } catch { throw new Error(`unknown character set "${label}"`); }
}

/** Decode `bytes` as `charset` (UTF-8 when none is given). */
export function decodeText(bytes, charset = 'utf-8') {
  return decoder(charset).decode(bytes);
}

/**
 * Decode an HTML part: Chrome keeps the page's own encoding, which only its <meta> names (the part has no charset
 * parameter), so the first 4 KB are searched for it; a byte order mark wins; the default is UTF-8.
 */
export function decodeHtml(bytes, headerCharset) {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return decodeText(bytes, 'utf-8');
  const start = binaryString(bytes.subarray(0, 4096));
  const meta = /<meta\s[^>]*charset\s*=\s*["']?\s*([^\s"';>\/]+)/i.exec(start);
  return decodeText(bytes, meta ? meta[1] : headerCharset);
}

/**
 * Decode a CSS part as CSS Syntax does: a byte order mark wins; then `@charset "label";` at its very start, where a
 * UTF-16 label means UTF-8 (bytes that spell the rule in ASCII are not UTF-16); then the part's charset parameter;
 * else UTF-8.
 */
export function decodeCss(bytes, headerCharset) {
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 'utf-8'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : null;
  const m = !bom && /^@charset "([^"]*)";/.exec(binaryString(bytes.subarray(0, 1024)));
  const declared = m && decoder(m[1]).encoding;
  return decodeText(bytes, bom || (/^utf-16/.test(declared) ? 'utf-8' : declared) || headerCharset);
}
