/**
 * Lossless export of snapshots stored in IndexedDB (the pre-MHTML format) to
 * Downloads/newsarchive/legacy. Nothing is deleted. Every file is reported.
 */

import { listSnapshots, listAssetKeys, getAsset } from './storage.js';
import { sanitizeFilename, blobToDataUrl, saveFile } from './files.js';

const DIR = 'newsarchive/legacy/';
const basename = path => path.split(/[\\/]/).pop();

/** @returns {Promise<{ file: string, ok: boolean, filename?: string, error?: string }[]>} */
export async function exportLegacy() {
  const results = [];

  // Saves one file; records the outcome and returns the name actually written (or null).
  async function put(name, getUrl) {
    try {
      const { filename } = await saveFile(await getUrl(), DIR + name);
      results.push({ file: name, ok: true, filename });
      return basename(filename);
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
