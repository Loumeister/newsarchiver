/**
 * Filename and download helpers shared by the snapshot and legacy-export paths.
 * Runs in the service worker, so no URL.createObjectURL here (see saveFile).
 */

// File systems limit a name to 255 bytes; 150 leaves room for the date prefix, Chrome's " (n)" and the extension.
const MAX_BYTES = 150;

/** Make a string safe as a file name on Windows, macOS and Linux (max `max` characters and 150 UTF-8 bytes). */
export function sanitizeFilename(str, max = 80) {
  const clean = String(str || '')
    // chrome.downloads rejects `~` and format characters (ZWJ in emoji, LRM/RLM, soft hyphen).
    .replace(/[~\p{Cf}]/gu, '')
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const enc = new TextEncoder();
  let bytes = 0;
  const kept = [];
  for (const ch of clean) { // by code point, so no character or surrogate pair is split
    bytes += enc.encode(ch).length;
    if (kept.length >= max || bytes > MAX_BYTES) break;
    kept.push(ch);
  }
  return kept.join('').replace(/[. ]+$/, '');
}

// Chrome flags other downloads as dangerous and waits for the user, who is not there.
const SAFE_DANGER = new Set([
  'safe', 'accepted', 'allowlistedByPolicy', 'deepScannedSafe', 'asyncScanning', 'asyncLocalPasswordScanning',
  // Prompts to start a scan, not verdicts; if nobody answers, the stall timeout ends the wait.
  'promptForScanning', 'promptForLocalPasswordScanning',
]);

const STALL_MS = 60000;
const POLL_MS = 5000;

/**
 * Wait until download `id` is on disk. Rejects if it is interrupted, flagged as dangerous
 * or makes no progress for STALL_MS; the last two cancel it so the queue cannot block forever.
 */
function waitForDownload(id) {
  return new Promise((resolve, reject) => {
    let bytes = -1;
    let progressAt = Date.now();
    const finish = err => {
      clearInterval(poll);
      chrome.downloads.onChanged.removeListener(onChanged);
      if (err) reject(err); else resolve();
    };
    const abort = err => { chrome.downloads.cancel(id).catch(() => {}); finish(err); };
    const check = () => chrome.downloads.search({ id }).then(([d]) => {
      if (!d) return abort(new Error('Download disappeared from the download history'));
      if (d.danger && !SAFE_DANGER.has(d.danger)) abort(new Error(`Download blocked as dangerous: ${d.danger}`));
      else if (d.state === 'complete') finish();
      else if (d.state === 'interrupted') finish(new Error(`Download interrupted: ${d.error || 'unknown reason'}`));
      else if (d.bytesReceived !== bytes) { bytes = d.bytesReceived; progressAt = Date.now(); }
      else if (Date.now() - progressAt >= STALL_MS) abort(new Error('Download stalled'));
    });
    // Deltas carry only the changed fields (and never bytesReceived), so read the download itself.
    const onChanged = delta => { if (delta.id === id && (delta.state || delta.danger)) check(); };
    chrome.downloads.onChanged.addListener(onChanged);
    const poll = setInterval(check, POLL_MS);
    check(); // the download may have settled before the listener was attached
  });
}

const CACHE = 'save-file';
let queue = Promise.resolve();

/**
 * Download `blob` to `filename` (relative to Downloads) and wait until it is on disk.
 * Chrome keeps a download's URL in its history and shows it to other extensions, so the content is
 * never the URL: the blob goes through the Cache API (no message size limit) to an offscreen
 * document, which makes a blob: URL (the service worker cannot). Closing that document afterwards
 * revokes the URL. Saves run one at a time.
 * Rejects if the download is rejected, interrupted, flagged as dangerous or stalled.
 * @param {Blob} blob
 * @returns {Promise<{ id: number, filename: string }>} filename is the final absolute path
 */
export function saveFile(blob, filename, conflictAction = 'uniquify') {
  const run = queue.then(async () => {
    const key = `https://cache.invalid/${crypto.randomUUID()}`; // the Cache API wants an http(s) key
    await caches.delete(CACHE); // leftovers from a killed service worker
    await chrome.offscreen.closeDocument().catch(() => {});
    try {
      // Without a type Chrome sniffs the MHTML as text and renames the download to .txt.
      const headers = { 'content-type': blob.type || 'application/octet-stream' };
      await (await caches.open(CACHE)).put(key, new Response(blob, { headers }));
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['BLOBS'],
        justification: 'Create a blob: URL so the saved content does not end up in the download history.',
      });
      const res = await chrome.runtime.sendMessage({ target: 'offscreen', cache: CACHE, key });
      if (!res || res.error) throw new Error(`Could not prepare the download: ${res ? res.error : 'no response'}`);
      const id = await chrome.downloads.download({ url: res.url, filename, conflictAction, saveAs: false });
      await waitForDownload(id);
      const [d] = await chrome.downloads.search({ id });
      // A history cleaner erased the finished entry: the file is on disk, but Chrome may have renamed it.
      if (!d) throw new Error('Download finished but left the download history, so where it was saved is unknown');
      return { id, filename: d.filename };
    } finally {
      await chrome.offscreen.closeDocument().catch(() => {});
      await caches.delete(CACHE);
    }
  });
  queue = run.catch(() => {});
  return run;
}
