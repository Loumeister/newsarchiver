/**
 * Lossless export of snapshots stored in IndexedDB (the pre-MHTML format) to
 * Downloads/newsarchive/legacy. Nothing is deleted. Every file is reported.
 */

import { listSnapshots, listAssetKeys, getAsset } from './storage.js';
import { sanitizeFilename, saveFile } from './files.js';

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

const dataUrlToBlob = url => {
  const [, type, base64] = /^data:([^,]*);base64,(.*)$/s.exec(url);
  return new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type });
};

/** Last export, for the popup: { state: 'running' | 'done' | 'failed', updatedAt, results, error? }. */
export const EXPORT_KEY = 'legacyExport';

/** @returns {Promise<{ file: string, ok: boolean, filename?: string, error?: string }[]>} */
export async function exportLegacy() {
  const results = [];
  // Resuming an export that did not finish: files it already wrote are reused, not written again.
  const prev = (await chrome.storage.session.get(EXPORT_KEY))[EXPORT_KEY];
  const written = new Map(prev && prev.state !== 'done' ? prev.results.filter(r => r.ok && r.file !== 'index.json').map(r => [r.file, r.filename]) : []);
  // Overwritten after every file, so the popup can show progress and spot a stopped worker by `updatedAt`.
  const report = (state, error) =>
    chrome.storage.session.set({ [EXPORT_KEY]: { state, updatedAt: Date.now(), results, error } });
  await report('running');
  try {
    await exportAll(results, report, written);
  } catch (err) {
    await report('failed', err.message);
    throw err;
  }
  await report('done');
  return results;
}

async function exportAll(results, report, written) {
  // Saves one file; records the outcome and returns where to find it from index.json:
  // `file` relative to the legacy folder and `path` as Chrome reports it, so one of them resolves
  // even if the user moves index.json or saved a file elsewhere.
  async function put(name, getBlob) {
    let found = { file: null, path: null };
    try {
      const filename = written.get(name) || (await saveFile(await getBlob(), DIR + name)).filename;
      results.push({ file: name, ok: true, filename });
      found = { file: indexPath(name, filename), path: filename };
    } catch (err) {
      results.push({ file: name, ok: false, error: err.message });
    }
    await report('running');
    return found;
  }

  const index = [];
  for (const s of await listSnapshots()) {
    const base = `${s.id} ${sanitizeFilename(s.title) || 'untitled'}`;
    const entry = { id: s.id, originalUrl: s.originalUrl, timestamp: s.timestamp, title: s.title, assets: [] };

    entry.html = await put(`${base}.html`, () => new Blob([s.html], { type: 'text/html;charset=utf-8' }));
    if (s.screenshot) entry.screenshot = await put(`${base}-screenshot.png`, () => dataUrlToBlob(s.screenshot));

    // Assets are exported too: the rewriter leaves some fetched assets (e.g. data-hi-res-src, source[data-src]) as links.
    for (const key of await listAssetKeys(s.id)) {
      const name = `${s.id}-assets/${sanitizeFilename(key.slice(s.id.length + 1))}`;
      entry.assets.push({ key, ...await put(name, async () => (await getAsset(key)).blob) });
    }
    index.push(entry);
  }

  await put('index.json', () => new Blob([JSON.stringify(index, null, 2)], { type: 'application/json' }));

}
