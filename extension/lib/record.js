/** The record written next to each snapshot: where it came from, when, and a hash of the saved bytes. */

/** SHA-256 of `bytes` as 64 lowercase hex digits. */
export async function sha256Hex(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {{ url: string, title: string, savedAt: Date, file: string, bytes: Uint8Array, extensionVersion: string }} p
 * @returns {Promise<string>} the JSON text of the record
 */
export async function buildRecord({ url, title, savedAt, file, bytes, extensionVersion }) {
  return JSON.stringify({
    url,
    title,
    savedAt: savedAt.toISOString().replace(/\.\d+Z$/, 'Z'),
    file,
    bytes: bytes.length,
    sha256: await sha256Hex(bytes),
    extensionVersion,
  }, null, 2) + '\n';
}

/**
 * How a file stands against its record's text (null or undefined: there is none).
 * 'match': same SHA-256 and byte count; 'changed': either differs; 'no-record'; 'unreadable': not JSON or no 64-digit sha256.
 */
export async function verifyRecord(bytes, recordText) {
  if (recordText == null) return 'no-record';
  let record;
  try { record = JSON.parse(recordText); } catch { return 'unreadable'; }
  if (!record || typeof record.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(record.sha256)) return 'unreadable';
  const sameSize = record.bytes === undefined || record.bytes === bytes.length;
  return sameSize && record.sha256.toLowerCase() === await sha256Hex(bytes) ? 'match' : 'changed';
}
