/**
 * Filename and download helpers shared by the snapshot and legacy-export paths.
 * Runs in the service worker, so no FileReader / URL.createObjectURL here.
 */

/** Make a string safe as a file name on Windows, macOS and Linux (max `max` characters). */
export function sanitizeFilename(str, max = 80) {
  const clean = String(str || '')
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

/**
 * Download `url` to `filename` (relative to Downloads) and wait until it is on disk.
 * Rejects if the download is rejected or interrupted.
 * @returns {Promise<{ id: number, filename: string }>} filename is the final absolute path
 */
export async function saveFile(url, filename) {
  const id = await chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });

  await new Promise((resolve, reject) => {
    const settle = (state, error) => {
      if (state === 'complete') resolve();
      else if (state === 'interrupted') reject(new Error(`Download interrupted: ${error || 'unknown reason'}`));
      else return false;
      chrome.downloads.onChanged.removeListener(onChanged);
      return true;
    };
    const onChanged = delta => {
      if (delta.id === id && delta.state) settle(delta.state.current, delta.error && delta.error.current);
    };
    chrome.downloads.onChanged.addListener(onChanged);
    // The download may have finished before the listener was attached.
    chrome.downloads.search({ id }).then(([d]) => d && settle(d.state, d.error));
  });

  const [d] = await chrome.downloads.search({ id });
  return { id, filename: d.filename };
}
