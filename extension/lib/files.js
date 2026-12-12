/**
 * Filename and download helpers shared by the snapshot and legacy-export paths.
 * Runs in the service worker, so no FileReader / URL.createObjectURL here (see saveFile).
 */

/** Make a string safe as a file name on Windows, macOS and Linux (max `max` characters). */
export function sanitizeFilename(str, max = 80) {
  const clean = String(str || '')
    // chrome.downloads rejects `~` and format characters (ZWJ in emoji, LRM/RLM, soft hyphen).
    .replace(/[~\p{Cf}]/gu, '')
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...clean].slice(0, max).join('').replace(/[. ]+$/, '');
}

/** Encode a Blob as a base64 data URL. */
export async function blobToDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return `data:${blob.type || 'application/octet-stream'};base64,${btoa(binary)}`;
}

// Chrome flags other downloads as dangerous and waits for the user, who is not there.
const SAFE_DANGER = new Set([
  'safe', 'accepted', 'allowlistedByPolicy', 'deepScannedSafe', 'asyncScanning', 'asyncLocalPasswordScanning',
]);

/** Wait until download `id` is on disk. Rejects if it is interrupted or Chrome flags it as dangerous. */
function waitForDownload(id) {
  return new Promise((resolve, reject) => {
    const settle = (state, error, danger) => {
      if (danger && !SAFE_DANGER.has(danger)) {
        chrome.downloads.cancel(id).catch(() => {});
        reject(new Error(`Download blocked as dangerous: ${danger}`));
      } else if (state === 'complete') resolve();
      else if (state === 'interrupted') reject(new Error(`Download interrupted: ${error || 'unknown reason'}`));
      else return;
      chrome.downloads.onChanged.removeListener(onChanged);
    };
    const check = () => chrome.downloads.search({ id }).then(([d]) => d && settle(d.state, d.error, d.danger));
    // A delta carries only the changed fields, so read the rest from the download itself.
    const onChanged = delta => { if (delta.id === id && (delta.state || delta.danger)) check(); };
    chrome.downloads.onChanged.addListener(onChanged);
    check(); // the download may have settled before the listener was attached
  });
}

let queue = Promise.resolve();

/**
 * Download a data URL to `filename` (relative to Downloads) and wait until it is on disk.
 * Chrome keeps a download's URL in its history and shows it to other extensions, so the content is
 * never the URL: an offscreen document turns it into a blob: URL (the service worker cannot) and
 * closing that document afterwards revokes the URL. Saves run one at a time, one document at a time.
 * shortcut: the data URL travels in a runtime message (64 MB limit), upgrade if pages grow past ~45 MB.
 * Rejects if the download is rejected, interrupted or flagged as dangerous.
 * @returns {Promise<{ id: number, filename: string }>} filename is the final absolute path
 */
export function saveFile(dataUrl, filename) {
  const run = queue.then(async () => {
    await chrome.offscreen.closeDocument().catch(() => {}); // a leftover from a killed service worker
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['BLOBS'],
      justification: 'Create a blob: URL so the saved content does not end up in the download history.',
    });
    try {
      const res = await chrome.runtime.sendMessage({ target: 'offscreen', dataUrl });
      if (!res || res.error) throw new Error(`Could not prepare the download: ${res ? res.error : 'no response'}`);
      const id = await chrome.downloads.download({ url: res.url, filename, conflictAction: 'uniquify', saveAs: false });
      await waitForDownload(id);
      const [d] = await chrome.downloads.search({ id });
      return { id, filename: d.filename };
    } finally {
      await chrome.offscreen.closeDocument().catch(() => {});
    }
  });
  queue = run.catch(() => {});
  return run;
}
