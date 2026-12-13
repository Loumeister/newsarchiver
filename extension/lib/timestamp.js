/**
 * RFC 3161 timestamps: build the request for a SHA-256 digest, check a response, ask the authorities.
 * No imports, so tests can load it as a plain script. Only the digest ever leaves the browser.
 */

// Tried in this order; the first acceptable response wins.
export const AUTHORITIES = [
  { name: 'DigiCert', url: 'http://timestamp.digicert.com' },
  { name: 'Certum', url: 'http://time.certum.pl' },
];

const SHA256_ALGORITHM = '300d06096086480165030402010500'; // AlgorithmIdentifier: sha256, NULL parameters

/**
 * The DER TimeStampReq: version 1, SHA-256 imprint, certReq TRUE, no nonce.
 * Byte-identical to `openssl ts -query -sha256 -cert -no_nonce`; for a 32-byte digest the
 * lengths are fixed (0x39 in all, 0x30 for the imprint), so no general DER encoder is needed.
 * @param {string} digestHex 64 lowercase hex digits
 * @returns {Uint8Array}
 */
export function buildRequest(digestHex) {
  if (!/^[0-9a-f]{64}$/.test(digestHex)) throw new Error('digest must be 64 lowercase hex digits (SHA-256)');
  return hexToBytes(`3039020101${imprintHex(digestHex)}0101ff`);
}

function imprintHex(digestHex) {
  return `3031${SHA256_ALGORITHM}0420${digestHex}`;
}

function hexToBytes(hex) {
  return Uint8Array.from(hex.match(/../g), h => parseInt(h, 16));
}

/**
 * Accept a TimeStampResp only if its PKIStatus is granted (0) or grantedWithMods (1) and it
 * contains the request's SHA-256 imprint. Throws an Error naming the reason otherwise.
 * shortcut: finds the imprint bytes instead of walking to TSTInfo and does not check the
 * signature or certificates; `openssl ts -verify` does that, so upgrade only if the extension must.
 */
export function checkResponse(response, digestHex) {
  // SEQUENCE { SEQUENCE { INTEGER status, ... }, timeStampToken OPTIONAL }
  const r = response;
  let pos = 0;
  const header = () => { // returns the content start of the element at pos, and its end
    if (pos + 2 > r.length) throw new Error('the response is not a timestamp response');
    let size = r[pos + 1], start = pos + 2;
    if (size & 0x80) {
      const n = size & 0x7f;
      if (n < 1 || n > 4 || start + n > r.length) throw new Error('the response is not a timestamp response');
      size = 0;
      for (let i = 0; i < n; i++) size = size * 256 + r[start + i];
      start += n;
    }
    if (start + size > r.length) throw new Error('the response is truncated');
    return [start, start + size];
  };
  if (r[0] !== 0x30) throw new Error('the response is not a timestamp response');
  [pos] = header();
  if (r[pos] !== 0x30) throw new Error('the response is not a timestamp response');
  [pos] = header();
  if (r[pos] !== 0x02) throw new Error('the response is not a timestamp response');
  const [start, end] = header();
  if (end - start !== 1) throw new Error('the response is not a timestamp response');
  const status = r[start];
  if (status > 1) throw new Error(`the authority refused (PKIStatus ${status})`);
  const imprint = hexToBytes(imprintHex(digestHex));
  const found = r.some((_, i) => i + imprint.length <= r.length && imprint.every((b, j) => r[i + j] === b));
  if (!found) throw new Error("the response does not contain the snapshot's hash");
}

/**
 * Ask each authority in turn; return the first acceptable response (DER bytes).
 * @param {string} digestHex
 * @param {typeof fetch} [post] replaceable so tests need no network
 * @returns {Promise<Uint8Array>}
 */
export async function requestTimestamp(digestHex, post = fetch) {
  const body = buildRequest(digestHex);
  const failures = [];
  for (const { name, url } of AUTHORITIES) {
    try {
      const res = await post(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/timestamp-query' },
        body,
        signal: AbortSignal.timeout(30000),
        credentials: 'omit',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const response = new Uint8Array(await res.arrayBuffer());
      checkResponse(response, digestHex);
      return response;
    } catch (err) {
      failures.push(`${name}: ${err.message}`);
    }
  }
  throw new Error(failures.join('; '));
}
