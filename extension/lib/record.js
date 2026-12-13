/** The record written next to each snapshot: where it came from, when, and a hash of the saved bytes. */

/**
 * @param {{ url: string, title: string, savedAt: Date, file: string, bytes: Uint8Array, extensionVersion: string }} p
 * @returns {Promise<string>} the JSON text of the record
 */
export async function buildRecord({ url, title, savedAt, file, bytes, extensionVersion }) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return JSON.stringify({
    url,
    title,
    savedAt: savedAt.toISOString().replace(/\.\d+Z$/, 'Z'),
    file,
    bytes: bytes.length,
    sha256: Array.from(digest, b => b.toString(16).padStart(2, '0')).join(''),
    extensionVersion,
  }, null, 2) + '\n';
}
