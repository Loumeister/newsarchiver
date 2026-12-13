const fs = require('fs');
const path = require('path');

// The extension's modules are ES modules and Jest here runs CommonJS: load the file with `export` removed.
function load(fetchStub) {
  const src = fs.readFileSync(path.join(__dirname, '../extension/lib/timestamp.js'), 'utf8');
  return new Function('fetch', `${src.replace(/^export /gm, '')}; return { buildRequest, checkResponse, requestTimestamp, AUTHORITIES };`)(fetchStub);
}

const FIXTURES = path.join(__dirname, 'fixtures/timestamp');
const read = name => fs.readFileSync(path.join(FIXTURES, name));
// Hash of "index-or-better tsa probe"; see fixtures/timestamp/README.md for where the fixtures come from.
const PROBE = 'c10fbd77a1a28f486e413939d9346e83abc3bb62bdcbce9e71fa06a77fe80aeb';
const OTHER = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const REAL = new Uint8Array(read('digicert-probe.tsr'));

describe('buildRequest', () => {
  const { buildRequest } = load();

  test('is byte-identical to `openssl ts -query -sha256 -cert -no_nonce`', () => {
    expect(Buffer.from(buildRequest(PROBE))).toEqual(read('probe.tsq'));
    expect(Buffer.from(buildRequest(OTHER))).toEqual(read('other.tsq'));
  });

  test('refuses anything but 64 lowercase hex digits', () => {
    for (const bad of ['', 'ab', PROBE.toUpperCase(), PROBE + '00']) expect(() => buildRequest(bad)).toThrow(/64 lowercase hex/);
  });
});

describe('checkResponse', () => {
  const { checkResponse } = load();

  test('accepts a captured DigiCert response for its digest', () => {
    expect(() => checkResponse(REAL, PROBE)).not.toThrow();
  });

  test('accepts a real Certum response for its digest', () => {
    expect(() => checkResponse(new Uint8Array(read('certum-probe.tsr')), PROBE)).not.toThrow();
  });

  test('rejects the same response for another digest', () => {
    expect(() => checkResponse(REAL, OTHER)).toThrow(/does not contain/);
  });

  test('rejects a corrupted response', () => {
    const flipped = REAL.slice();
    flipped[REAL.indexOf(0xc1, 20)] ^= 1; // inside the imprint
    expect(() => checkResponse(flipped, PROBE)).toThrow(/does not contain/);
    expect(() => checkResponse(REAL.slice(0, 100), PROBE)).toThrow(/truncated/);
    expect(() => checkResponse(new TextEncoder().encode('<!DOCTYPE html><html></html>'), PROBE)).toThrow(/not a timestamp response/);
    expect(() => checkResponse(new Uint8Array(), PROBE)).toThrow(/not a timestamp response/);
  });

  test('rejects bytes outside the response, a granted status without a token, and grantedWithMods', () => {
    const hex = h => Uint8Array.from(h.match(/../g), x => parseInt(x, 16));
    const imprint = `3031300d0609608648016503040201050004 20${PROBE}`.replace(/ /g, '');
    // A granted status followed by the imprint outside any SEQUENCE.
    expect(() => checkResponse(hex(`30053003020100${imprint}`), PROBE)).toThrow(/not a timestamp response/);
    // A real response with bytes appended.
    expect(() => checkResponse(Uint8Array.from([...REAL, 0x00]), PROBE)).toThrow(/not a timestamp response/);
    // Granted, but no timeStampToken.
    expect(() => checkResponse(hex('30053003020100'), PROBE)).toThrow(/no timestamp token/);
    // grantedWithMods (1) is not "granted".
    const mods = REAL.slice();
    mods[REAL.indexOf(0x02) + 2] = 1;
    expect(() => checkResponse(mods, PROBE)).toThrow(/PKIStatus 1/);
  });

  test('rejects a refusal even if it carries the hash', () => {
    const refused = REAL.slice();
    refused[REAL.indexOf(0x02) + 2] = 2; // PKIStatus rejection
    expect(() => checkResponse(refused, PROBE)).toThrow(/PKIStatus 2/);
  });
});

describe('requestTimestamp', () => {
  const ok = body => ({ ok: true, status: 200, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) });

  test('asks DigiCert first and posts the request as application/timestamp-query', async () => {
    const calls = [];
    const { requestTimestamp } = load(async (url, init) => { calls.push([url, init]); return ok(REAL); });
    expect(await requestTimestamp(PROBE)).toEqual(REAL);
    expect(calls.map(c => c[0])).toEqual(['http://timestamp.digicert.com']);
    expect(calls[0][1].method).toBe('POST');
    expect(calls[0][1].headers['Content-Type']).toBe('application/timestamp-query');
    expect(Buffer.from(calls[0][1].body)).toEqual(read('probe.tsq'));
    expect(calls[0][1].signal).toBeInstanceOf(AbortSignal); // a hanging authority must not outlive the service worker
    expect(calls[0][1].credentials).toBe('omit');
  });

  test('falls back to Certum when DigiCert fails', async () => {
    for (const first of [() => { throw new Error('offline'); }, () => ({ ok: false, status: 500 }), () => ok(new Uint8Array([1, 2, 3]))]) {
      const urls = [];
      const { requestTimestamp } = load(async url => (urls.push(url) === 1 ? first() : ok(REAL)));
      expect(await requestTimestamp(PROBE)).toEqual(REAL);
      expect(urls).toEqual(['http://timestamp.digicert.com', 'http://time.certum.pl']);
    }
  });

  test('names every authority in the error when none gives an acceptable response', async () => {
    const { requestTimestamp } = load(async () => ({ ok: false, status: 503 }));
    await expect(requestTimestamp(PROBE)).rejects.toThrow('DigiCert: HTTP 503; Certum: HTTP 503');
  });
});
