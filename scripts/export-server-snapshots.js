#!/usr/bin/env node
/**
 * Export snapshots stored by the old local server (data/snapshots, data/assets)
 * as stand-alone files. Node built-ins only; never modifies dataDir.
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
};

function sanitizeTitle(title) {
  return String(title || '')
    .replace(/[\\/:*?"<>|~\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 100).trim().replace(/[. ]+$/, '');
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
  const missingAssets = new Set();

  let html = fs.readFileSync(path.join(snapDir, 'index.html'), 'utf8');
  // The server wrote /assets/<id>/<sha1>.<ext>; stop at quotes, parens, whitespace, commas.
  const ref = new RegExp(`/assets/${id}/([^\\s"'()<>,\\\\]+)`, 'g');
  html = html.replace(ref, (match, rawName) => {
    let name = rawName;
    try { name = decodeURIComponent(rawName); } catch { /* use as written */ }
    const file = path.join(assetDir, name);
    if (path.dirname(file) !== assetDir || !fs.existsSync(file)) {
      missingAssets.add(match);
      return match;
    }
    const mime = MIME[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
    return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
  });
  html = html.split(`<base href="/snap/${id}/">`).join('');
  const csp = `<meta http-equiv="Content-Security-Policy" content="script-src 'none'">`;
  if (!/<head(\s[^>]*)?>/i.test(html)) throw new Error('index.html has no <head>');
  html = html.replace(/<head(\s[^>]*)?>/i, (m) => m + csp);

  fs.writeFileSync(path.join(outDir, `${base}.html`), html);
  const entry = { id, meta, html: `${base}.html`, screenshot: null, missingAssets: [...missingAssets] };
  if (fs.existsSync(path.join(snapDir, 'screenshot.png'))) {
    entry.screenshot = `${base}-screenshot.png`;
    fs.copyFileSync(path.join(snapDir, 'screenshot.png'), path.join(outDir, entry.screenshot));
  }
  fs.cpSync(snapDir, path.join(outDir, 'raw', 'snapshots', id), { recursive: true });
  if (fs.existsSync(assetDir)) fs.cpSync(assetDir, path.join(outDir, 'raw', 'assets', id), { recursive: true });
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
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) {
    console.error(`Refusing to export: ${outDir} is not empty (it may hold an earlier export). Choose another outDir.`);
    return 1;
  }
  fs.mkdirSync(outDir, { recursive: true });

  const ids = fs.readdirSync(snapRoot, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
  const entries = [];
  const failed = [];
  for (const id of ids) {
    if (!fs.existsSync(path.join(snapRoot, id, 'index.html'))) {
      console.log(`${id}: skipped (no index.html)`);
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
  console.log(`Exported ${entries.length - failed.length} of ${entries.length} snapshot(s) to ${outDir}`);
  if (failed.length) {
    console.error(`Failed: ${failed.map(f => `${f.id} (${f.error})`).join(', ')}`);
    return 1;
  }
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { main, sanitizeTitle };
