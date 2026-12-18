#!/usr/bin/env node
/**
 * Export snapshots stored by the old local server (data/snapshots, data/assets)
 * as stand-alone files. Node built-ins only; changes no existing file under dataDir.
 *
 * Usage: node scripts/export-server-snapshots.js [dataDir=./data] [outDir=<dataDir>/export]
 */
const fs = require('fs');
const path = require('path');

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp',
  css: 'text/css', js: 'text/javascript', json: 'application/json',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', ogg: 'audio/ogg',
  apng: 'image/apng', jxl: 'image/jxl', heic: 'image/heic', tif: 'image/tiff', tiff: 'image/tiff',
  eot: 'application/vnd.ms-fontobject', m4a: 'audio/mp4', mov: 'video/quicktime', qt: 'video/quicktime',
};

// File names stay under 255 bytes (Linux, macOS) with the id and '-screenshot.png' around the title.
const TITLE_BYTES = 150;
const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function sanitizeTitle(title) {
  const clean = String(title || '')
    .replace(/[\\/:*?"<>|~\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  let out = '';
  for (const ch of clean) { // by code point, so a surrogate pair is never split
    if (Buffer.byteLength(out + ch) > TITLE_BYTES) break;
    out += ch;
  }
  return out.trim().replace(/[. ]+$/, '');
}

function readMeta(snapDir) {
  const file = path.join(snapDir, 'meta.json');
  if (!fs.existsSync(file)) return { meta: null, warning: 'no meta.json' };
  try {
    return { meta: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (e) {
    return { meta: null, warning: `unreadable meta.json (${e.message})` };
  }
}

function exportSnapshot(id, dataDir, outDir) {
  const snapDir = path.join(dataDir, 'snapshots', id);
  const assetDir = path.join(dataDir, 'assets', id);
  const { meta, warning } = readMeta(snapDir);
  const title = sanitizeTitle(meta && meta.title);
  const base = title ? `${id} ${title}` : id;

  let html = fs.readFileSync(path.join(snapDir, 'index.html'), 'utf8');
  // The server wrote /assets/<id>/<name> with <name> exactly as on disk, which can hold '(' or '%'
  // (an extension taken from the URL), so replace the names that exist rather than parse references.
  const names = fs.existsSync(assetDir)
    ? fs.readdirSync(assetDir, { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name)
    : [];
  for (const name of names.sort((a, b) => b.length - a.length)) {
    const local = `/assets/${id}/${name}`;
    if (!html.includes(local)) continue;
    const mime = MIME[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
    html = html.split(local).join(`data:${mime};base64,${fs.readFileSync(path.join(assetDir, name)).toString('base64')}`);
  }
  // What is left points at files the server never stored.
  const missingAssets = [...new Set(html.match(new RegExp(`/assets/${escapeRegExp(id)}/[^\\s"'()<>,\\\\]+`, 'g')) || [])];
  html = html.split(`<base href="/snap/${id}/">`).join('');
  const csp = `<meta http-equiv="Content-Security-Policy" content="script-src 'none'">`;
  if (!/<head(\s[^>]*)?>/i.test(html)) throw new Error('index.html has no <head>');
  html = html.replace(/<head(\s[^>]*)?>/i, (m) => m + csp);

  const entry = { id, meta, html: `${base}.html`, screenshot: null, missingAssets };
  if (fs.existsSync(path.join(snapDir, 'screenshot.png'))) {
    entry.screenshot = `${base}-screenshot.png`;
    fs.copyFileSync(path.join(snapDir, 'screenshot.png'), path.join(outDir, entry.screenshot));
    // The server's toolbar linked to its screenshot route; point it at the exported file.
    html = html.split(`href="/snap/${id}/screenshot"`).join(`href="${encodeURIComponent(entry.screenshot)}"`);
  }
  // The BOM makes a browser read the file as UTF-8 even where the page still declares another charset.
  fs.writeFileSync(path.join(outDir, `${base}.html`), '\ufeff' + html);
  return { entry, warning };
}

function main(argv) {
  const dataDir = path.resolve(argv[0] || './data');
  const outDir = path.resolve(argv[1] || path.join(dataDir, 'export'));
  const snapRoot = path.join(dataDir, 'snapshots');
  if (!fs.existsSync(snapRoot)) {
    console.error(`No snapshots directory at ${snapRoot}`);
    return 1;
  }
  if (fs.existsSync(outDir) && !fs.statSync(outDir).isDirectory()) {
    console.error(`Refusing to export: ${outDir} is a file, not a directory.`);
    return 1;
  }
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) {
    console.error(`Refusing to export: ${outDir} is not empty (it may hold an earlier export). Choose another outDir.`);
    return 1;
  }
  fs.mkdirSync(outDir, { recursive: true });

  const ids = fs.readdirSync(snapRoot, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
  const entries = [];
  const failed = [];
  for (const id of ids) {
    // The verbatim copy comes first, so a snapshot the conversion fails on is still kept whole.
    try {
      fs.cpSync(path.join(snapRoot, id), path.join(outDir, 'raw', 'snapshots', id), { recursive: true });
      const assetDir = path.join(dataDir, 'assets', id);
      if (fs.existsSync(assetDir)) fs.cpSync(assetDir, path.join(outDir, 'raw', 'assets', id), { recursive: true });
    } catch (e) {
      failed.push({ id, error: `raw copy: ${e.message}` });
      entries.push({ id, error: `raw copy: ${e.message}` });
      console.error(`${id}: FAILED: raw copy: ${e.message}`);
      continue;
    }
    if (!fs.existsSync(path.join(snapRoot, id, 'index.html'))) {
      entries.push({ id, rawOnly: true });
      console.log(`${id}: no index.html; copied to raw/ only`);
      continue;
    }
    try {
      const { entry, warning } = exportSnapshot(id, dataDir, outDir);
      entries.push(entry);
      const notes = [warning, entry.screenshot ? null : 'no screenshot',
        entry.missingAssets.length ? `${entry.missingAssets.length} missing asset(s)` : null].filter(Boolean);
      console.log(`${id}: ok -> ${entry.html}${notes.length ? ` (warning: ${notes.join('; ')})` : ''}`);
    } catch (e) {
      failed.push({ id, error: e.message });
      entries.push({ id, error: e.message });
      console.error(`${id}: FAILED: ${e.message}`);
    }
  }
  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify({ snapshots: entries }, null, 2));
  const converted = entries.filter(e => !e.rawOnly);
  console.log(`Exported ${converted.length - failed.length} of ${converted.length} snapshot(s) to ${outDir}`);
  if (failed.length) {
    console.error(`Failed: ${failed.map(f => `${f.id} (${f.error})`).join(', ')}`);
    return 1;
  }
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { main, sanitizeTitle };
