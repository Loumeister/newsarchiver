/**
 * Lossless export of snapshots stored in IndexedDB (the pre-MHTML format) to
 * Downloads/newsarchive/legacy. Nothing is deleted. Every file is reported.
 */

import { listSnapshots, listAssetKeys, getAsset } from './storage.js';
import { sanitizeFilename, blobToDataUrl, saveFile } from './files.js';

const DIR = 'newsarchive/legacy/';

/**
 * Where an export file is recorded in index.json: relative to the legacy folder when it landed where
 * we asked (Chrome may have uniquified the name), else the absolute path Chrome reports, because
 * with "Ask where to save each file" on the user can have saved it elsewhere.
 */
function indexPath(name, filename) {
  const path = filename.replace(/\\/g, '/');
  const dir = name.slice(0, name.lastIndexOf('/') + 1); // '' or '<id>-assets/'
  const base = path.slice(path.lastIndexOf('/') + 1);
  return path.endsWith(`/${DIR}${dir}${base}`) ? dir + base : filename;
}

/** @returns {Promise<{ file: string, ok: boolean, filename?: string, error?: string }[]>} */
export async function exportLegacy() {
  const results = [];

  // Saves one file; records the outcome and returns where to find it from index.json (or null).
  async function put(name, getUrl) {
    try {
      const { filename } = await saveFile(await getUrl(), DIR + name);
      results.push({ file: name, ok: true, filename });
      return indexPath(name, filename);
    } catch (err) {
      results.push({ file: name, ok: false, error: err.message });
      return null;
    }
  }

  const index = [];
  for (const s of await listSnapshots()) {
    const base = `${s.id} ${sanitizeFilename(s.title) || 'untitled'}`;
    const entry = { id: s.id, originalUrl: s.originalUrl, timestamp: s.timestamp, title: s.title, assets: [] };

    entry.html = await put(`${base}.html`, () => blobToDataUrl(new Blob([s.html], { type: 'text/html;charset=utf-8' })));
    if (s.screenshot) entry.screenshot = await put(`${base}-screenshot.png`, () => s.screenshot);

    // Assets are exported too: the rewriter leaves some fetched assets (e.g. data-hi-res-src, source[data-src]) as links.
    for (const key of await listAssetKeys(s.id)) {
      const name = `${s.id}-assets/${sanitizeFilename(key.slice(s.id.length + 1))}`;
      entry.assets.push({ key, file: await put(name, async () => blobToDataUrl((await getAsset(key)).blob)) });
    }
    index.push(entry);
  }

  await put('index.json', () => blobToDataUrl(new Blob([JSON.stringify(index, null, 2)], { type: 'application/json' })));
  return results;
}
