/**
 * End-to-end test: Chromium with the unpacked extension saves a fixture page as
 * MHTML, and the saved file replays completely offline. Run with `npm run test:e2e`.
 * Set CHROMIUM_EXECUTABLE to use a specific Chromium / Chrome for Testing binary.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { chromium } = require('playwright');

const EXTENSION = path.resolve(__dirname, '../../extension');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

// Uncompressed 24-bit BMP of random pixels: a valid image of ~8.4 MB that cannot shrink.
function bigBmp(w = 2000, h = 1400) {
  const header = Buffer.alloc(54);
  header.write('BM');
  header.writeUInt32LE(54 + w * h * 3, 2);
  header.writeUInt32LE(54, 10);
  header.writeUInt32LE(40, 14);
  header.writeInt32LE(w, 18);
  header.writeInt32LE(h, 22);
  header.writeUInt16LE(1, 26);
  header.writeUInt16LE(24, 28);
  return Buffer.concat([header, crypto.randomBytes(w * h * 3)]);
}

const BIG = bigBmp();
const TITLE = 'Fixture: "Article" / <test>?';

const routes = {
  '/article': ['text/html', `<!doctype html><html><head><meta charset="utf-8"><title>${TITLE.replace(/</g, '&lt;')}</title>
<link rel="stylesheet" href="/css/style.css"></head><body>
<h1>Fixture headline</h1><p class="imported">Article body text.</p>
<img id="img" src="/img.png" width="100" height="100">
<div id="bg"></div>
<div style="height:6000px"></div>
<img id="lazy" loading="lazy" src="/lazy.png" width="100" height="100">
<div id="lazybg" style="height:100px"></div>
<style>#lazybg.seen { background: url("/lazy-bg.png"); }</style>
<script>new IntersectionObserver(([e], o) => { if (e.isIntersecting) { e.target.className = 'seen'; o.disconnect(); } })
  .observe(document.getElementById('lazybg'));</script>
</body></html>`],
  // Relative url() and @import resolve against the stylesheet, not the page.
  '/css/style.css': ['text/css', '@import url("imported.css"); #bg { height: 50px; background: url("bg.png"); }'],
  '/css/imported.css': ['text/css', '.imported { color: rgb(1, 2, 3); }'],
  '/img.png': ['image/png', PNG],
  '/css/bg.png': ['image/png', PNG],
  '/lazy.png': ['image/png', PNG],
  '/lazy-bg.png': ['image/png', PNG],
  // The title holds a ZWJ emoji sequence and `~`, which chrome.downloads rejects in file names.
  '/emoji': ['text/html', '<!doctype html><html><head><meta charset="utf-8"><title>Family \u{1F468}\u200D\u{1F469}\u200D\u{1F467} ~ news\u00AD</title></head><body><p>Emoji page</p></body></html>'],
  '/long-title': ['text/html', `<!doctype html><html><head><meta charset="utf-8"><title>${'\u65b0\u95fb'.repeat(60)}</title></head><body><p>Long title</p></body></html>`],
  '/big': ['text/html', '<!doctype html><title>Big page</title><p>Big page text</p><img id="big" src="/big.bmp" width="200">'],
  '/big.bmp': ['image/bmp', BIG],
  // Changes its address and title once it is scrolled, as infinite-scroll news pages do.
  '/moving': ['text/html', '<!doctype html><title>Moving page</title><p>Part one</p><div style="height:4000px"></div><script>addEventListener("scroll", () => { history.replaceState(null, "", "/moving?part=2"); document.title = "Moving page, part 2"; }, { once: true });</script>'],
  '/reader': ['text/html', `<!doctype html><html><head><meta charset="utf-8"><title>Reader fixture</title></head><body>
<nav>Site navigation</nav><h1>Reader headline</h1>
<article><p>Reader article text.</p><p id="handler" onclick="window.ran = 1">Second paragraph.</p><script>window.ran = 0;</script></article>
<footer>Site footer</footer></body></html>`],
  // No <p>, <article> or <main>: neither isProbablyReaderable nor the heuristic finds the article.
  '/reader-divs': ['text/html', `<!doctype html><html><head><meta charset="utf-8"><title>Div fixture</title></head><body>
<nav>Site menu</nav>
<div><h1>Bridge reopens</h1>
<div>${'The bridge reopened on Monday after six months of repairs to its deck and railings. '.repeat(4)}</div>
<div>${'Traffic was light in the morning, and the city said buses return to the route next week. '.repeat(4)}</div>
</div></body></html>`],
  '/reader-noisy': ['text/html', `<!doctype html><html><head><meta charset="utf-8"><title>Noisy fixture</title></head><body>
<nav><ul><li><a href="/a">Home</a></li><li><a href="/b">Sport</a></li></ul>Navigation block</nav>
<div id="content"><h1>Harbour plan approved</h1>
<p id="noisy-handler" onclick="window.ran = 1">The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing.</p><p>The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing.</p>
<div class="ad-break">Advertisement</div><script>window.ran = 0;</script>
<p>The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing.</p></div>
<aside class="related"><h3>Related articles</h3><ul><li><a href="/x">Other story one</a></li><li><a href="/y">Other story two</a></li></ul></aside>
</body></html>`],
};

let tsaReply = () => null;
let server, tsaServer, tsaHits, base, hits, context, worker, extensionId, downloadsDir, userDataDir;

beforeAll(async () => {
  hits = [];
  server = http.createServer((req, res) => {
    hits.push(req.url);
    const hit = routes[req.url];
    if (!hit) { res.writeHead(404).end(); return; }
    // A slow image CDN: the capture must wait for the lazy image and CSS background the scroll triggers.
    const delay = { '/lazy.png': 2000, '/lazy-bg.png': 4000 }[req.url] || 0;
    setTimeout(() => res.writeHead(200, { 'content-type': hit[0] }).end(hit[1]), delay);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  // The timestamp authorities' names resolve to this server and every other name fails to resolve, so the
  // extension's request is answered by the test and nothing can reach a real host. Playwright cannot route a
  // service worker's fetch by default, so this is done in the browser's resolver, not in the extension.
  tsaHits = [];
  tsaServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const hit = { host: req.headers.host, type: req.headers['content-type'], method: req.method, body: Buffer.concat(chunks) };
      hit.reply = tsaReply(hit);
      tsaHits.push(hit);
      if (hit.reply) res.writeHead(200, { 'content-type': 'application/timestamp-reply' }).end(hit.reply);
      else res.writeHead(500).end('error');
    });
  });
  await new Promise(resolve => tsaServer.listen(0, '127.0.0.1', resolve));
  const tsaPort = tsaServer.address().port;

  // Point Chrome's download directory at a temp dir through its profile.
  downloadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newsarchive-dl-'));
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newsarchive-profile-'));
  fs.mkdirSync(path.join(userDataDir, 'Default'));
  fs.writeFileSync(
    path.join(userDataDir, 'Default', 'Preferences'),
    JSON.stringify({ download: { default_directory: downloadsDir, prompt_for_download: false } })
  );

  context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    // The default headless shell cannot load extensions; the full Chromium build can.
    ...(process.env.CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.CHROMIUM_EXECUTABLE }
      : { channel: 'chromium' }),
    args: [
      `--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`,
      `--host-resolver-rules=MAP timestamp.digicert.com 127.0.0.1:${tsaPort}, MAP time.certum.pl 127.0.0.1:${tsaPort}, MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`,
    ],
  });
  // Playwright renames downloads to GUIDs; hand them back to Chrome so chrome.downloads
  // keeps the extension's file names and our profile's download directory.
  const page = context.pages()[0] || await context.newPage();
  await (await context.newCDPSession(page)).send('Browser.setDownloadBehavior', { behavior: 'default' });
  worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  extensionId = new URL(worker.url()).host;
});

afterAll(async () => {
  if (context) await context.close();
  if (server) await new Promise(resolve => server.close(resolve));
  if (tsaServer) await new Promise(resolve => tsaServer.close(resolve));
  fs.rmSync(downloadsDir, { recursive: true, force: true });
  fs.rmSync(userDataDir, { recursive: true, force: true });
  fs.rmSync(path.join(EXTENSION, '_metadata'), { recursive: true, force: true });
});

/** An extension page from which tests call chrome.* APIs like the popup does. */
async function openExtensionPage() {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup/popup.html`);
  return page;
}

/** Open `url`, then archive it through the same message the popup sends. */
async function archive(url) {
  const article = await context.newPage();
  await article.goto(url, { waitUntil: 'load' });
  const popup = await openExtensionPage();
  const response = await popup.evaluate(async (u) => {
    const [tab] = await chrome.tabs.query({ url: u });
    return chrome.runtime.sendMessage({ action: 'archive', tabId: tab.id });
  }, url);
  await popup.close();
  await article.close();
  return response;
}

/** Open a saved file via file:// with every non-file request aborted. */
async function replay(file, fn) {
  const page = await context.newPage();
  const blocked = [];
  await page.route(u => !/^(file|data|blob|about):/.test(u.toString()), route => {
    blocked.push(route.request().url());
    return route.abort();
  });
  const hitsBefore = hits.length;
  try {
    await page.goto('file://' + file);
    await fn(page);
  } finally {
    await page.close();
  }
  expect(blocked).toEqual([]);
  expect(hits.length).toBe(hitsBefore);
}

test('saves an article as MHTML that replays offline with styles and images', async () => {
  const response = await archive(`${base}/article`);
  expect(response.error).toBeUndefined();
  expect(response.success).toBe(true);
  expect(path.basename(response.filename)).toMatch(/^\d{4}-\d{2}-\d{2} \d{4} Fixture Article test\.mhtml$/);
  expect(path.basename(path.dirname(response.filename))).toBe('newsarchive');

  const [item] = await worker.evaluate(id => chrome.downloads.search({ id }), response.downloadId);
  expect(item.state).toBe('complete');
  expect(item.filename).toBe(response.filename);
  // Chrome keeps the download URL in its history and shows it to other extensions: it must not hold the page.
  expect(item.byExtensionId).toBe(extensionId);
  expect(await worker.evaluate(() => caches.keys())).toEqual([]); // the temporary copy is gone
  const popup = await openExtensionPage(); // the popup lists the snapshot by file type and extension id, not by folder
  await popup.waitForSelector('.snapshot-title');
  expect(await popup.locator('.snapshot-title').allTextContents()).toContain('Fixture Article test');
  await popup.close();
  for (const url of [item.url, item.finalUrl]) {
    expect(url).toMatch(/^blob:/);
    expect(url).not.toContain('Article body text');
    expect(url.length).toBeLessThan(200);
  }

  await replay(response.filename, async (page) => {
    expect(await page.innerText('body')).toContain('Article body text.');
    // The lazy image sits far below the fold and was loaded by the scroll pass.
    await page.evaluate(() => document.getElementById('lazy').scrollIntoView());
    const result = await page.evaluate(() => ({
      img: document.getElementById('img').naturalWidth,
      lazy: document.getElementById('lazy').naturalWidth,
      imported: getComputedStyle(document.querySelector('.imported')).color,
      bg: getComputedStyle(document.getElementById('bg')).backgroundImage,
    }));
    expect(result.img).toBe(1);
    expect(result.lazy).toBe(1);
    expect(result.imported).toBe('rgb(1, 2, 3)');
    expect(result.bg).toContain('/css/bg.png');
    const { frameTree } = await (await context.newCDPSession(page)).send('Page.getResourceTree');
    for (const file of ['/css/bg.png', '/lazy-bg.png']) {
      const bg = frameTree.resources.find(r => r.url.endsWith(file));
      expect(bg).toMatchObject({ type: 'Image' });
      expect(bg.failed).toBeFalsy();
    }
  });
});

test('writes a record with address, time and SHA-256 next to the snapshot', async () => {
  const response = await archive(`${base}/article`);
  expect(response.success).toBe(true);
  const recordPath = `${response.filename}.json`;
  const bytes = fs.readFileSync(response.filename);
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  expect(Object.keys(record).sort()).toEqual(['bytes', 'extensionVersion', 'file', 'savedAt', 'sha256', 'title', 'url']);
  expect(record).toMatchObject({
    url: `${base}/article`,
    title: TITLE,
    file: path.basename(response.filename),
    bytes: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    extensionVersion: JSON.parse(fs.readFileSync(path.join(EXTENSION, 'manifest.json'), 'utf8')).version,
  });
  expect(record.savedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  const popup = await openExtensionPage();
  await popup.waitForSelector('.snapshot-title');
  const titles = await popup.locator('.snapshot-title').allTextContents();
  expect(titles[0]).toBe(record.file.replace(/\.mhtml$/, '').replace(/^\d{4}-\d{2}-\d{2} \d{4} /, ''));
  expect(titles.filter(t => t.endsWith('.json'))).toEqual([]);
  await popup.close();
});

test('a 120-character Chinese title still saves the snapshot and its record', async () => {
  const response = await archive(`${base}/long-title`);
  expect(response.success).toBe(true);
  const name = path.basename(response.filename);
  expect(fs.existsSync(response.filename)).toBe(true);
  expect(Buffer.byteLength(`${name}.json`)).toBeLessThanOrEqual(255);
  const record = JSON.parse(fs.readFileSync(`${response.filename}.json`, 'utf8'));
  expect(record.file).toBe(name);
});

test('the record names the address and title the page had when it was captured', async () => {
  const response = await archive(`${base}/moving`);
  expect(response.success).toBe(true);
  const record = JSON.parse(fs.readFileSync(`${response.filename}.json`, 'utf8'));
  expect(record).toMatchObject({ url: `${base}/moving?part=2`, title: 'Moving page, part 2', file: path.basename(response.filename) });
});

test('saves a page whose title has ~ and invisible format characters', async () => {
  const response = await archive(`${base}/emoji`);
  expect(response.error).toBeUndefined();
  expect(response.success).toBe(true);
  expect(path.basename(response.filename)).toMatch(/^\d{4}-\d{2}-\d{2} \d{4} Family \u{1F468}\u{1F469}\u{1F467} news\.mhtml$/u);
});

test('saves a page with an image of at least 8 MB', async () => {
  const response = await archive(`${base}/big`);
  expect(response.error).toBeUndefined();
  expect(response.success).toBe(true);
  expect(fs.statSync(response.filename).size).toBeGreaterThan(8 * 1024 * 1024);

  await replay(response.filename, async (page) => {
    expect(await page.innerText('body')).toContain('Big page text');
    await page.waitForFunction(() => document.getElementById('big').naturalWidth === 2000);
  });
});

test('refuses pages that are not http(s)', async () => {
  const popup = await openExtensionPage();
  const response = await popup.evaluate(async () => {
    const tab = await chrome.tabs.getCurrent(); // needs no tabs permission, unlike a query by URL
    return chrome.runtime.sendMessage({ action: 'archive', tabId: tab.id });
  });
  await popup.close();
  expect(response.success).toBe(false);
  expect(response.error).toMatch(/http\(s\)/);
});

test('exports legacy snapshots losslessly', async () => {
  const id = crypto.randomBytes(3).toString('hex');
  const html = '<!doctype html><html><body><p>Legacy ünïcode ✓</p><img src="data:image/png;base64,AAAA"></body></html>';
  const screenshot = 'data:image/png;base64,' + PNG.toString('base64');

  const popup = await openExtensionPage();
  await popup.evaluate(async ({ id, html, screenshot, png }) => {
    const storage = await import(chrome.runtime.getURL('lib/storage.js'));
    await storage.saveSnapshot({
      id, originalUrl: 'https://example.test/a', timestamp: '2026-01-02T03:04:05.000Z',
      title: 'Legacy: title?', html, screenshot,
    });
    const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
    await storage.saveAsset(`${id}/abc123.png`, new Blob([bytes], { type: 'image/png' }), 'image/png');
  }, { id, html, screenshot, png: PNG.toString('base64') });

  const response = await popup.evaluate(() => chrome.runtime.sendMessage({ action: 'exportLegacy' }));
  expect(response.error).toBeUndefined();
  expect(response.success).toBe(true);
  expect(response.results.every(r => r.ok)).toBe(true);

  const legacy = path.join(downloadsDir, 'newsarchive', 'legacy');
  const index = JSON.parse(fs.readFileSync(path.join(legacy, 'index.json'), 'utf8'));
  const entry = index.find(e => e.id === id);
  expect(entry).toMatchObject({
    originalUrl: 'https://example.test/a',
    timestamp: '2026-01-02T03:04:05.000Z',
    title: 'Legacy: title?',
    html: { file: `${id} Legacy title.html`, path: path.join(legacy, `${id} Legacy title.html`) },
    screenshot: { file: `${id} Legacy title-screenshot.png`, path: path.join(legacy, `${id} Legacy title-screenshot.png`) },
  });
  expect(fs.readFileSync(path.join(legacy, entry.html.file))).toEqual(Buffer.from(html, 'utf8'));
  expect(fs.readFileSync(entry.screenshot.path)).toEqual(PNG);
  expect(entry.assets).toEqual([{
    key: `${id}/abc123.png`,
    file: `${id}-assets/abc123.png`,
    path: path.join(legacy, `${id}-assets`, 'abc123.png'),
  }]);
  expect(fs.readFileSync(entry.assets[0].path)).toEqual(PNG);

  // The popup offers the export while legacy snapshots exist, and shows the last export's result.
  await popup.reload();
  expect(await popup.textContent('#legacy-text')).toBe('1 older snapshot stored in the extension');
  expect(await popup.textContent('#legacy-result')).toBe(`Exported ${response.results.length} of ${response.results.length} files to Downloads/newsarchive/legacy.`);

  // A worker that stopped mid-export leaves a stale "running" record; a fresh one means still running.
  const record = updatedAt => popup.evaluate(async (r) => { await chrome.storage.session.set({ legacyExport: r }); }, { state: 'running', updatedAt, results: [] });
  await record(Date.now() - 10 * 60000);
  expect(await popup.textContent('#legacy-result')).toContain('Export incomplete');
  expect(await popup.isDisabled('#legacy-export')).toBe(false);
  await record(Date.now());
  expect(await popup.textContent('#legacy-result')).toContain('Exporting');
  expect(await popup.isDisabled('#legacy-export')).toBe(true);

  // Exporting again, e.g. after an incomplete attempt, rewrites the same files instead of adding copies,
  // and restores one the user deleted in between.
  fs.rmSync(entry.screenshot.path);
  const before = fs.readdirSync(legacy).sort();
  const again = await popup.evaluate(() => chrome.runtime.sendMessage({ action: 'exportLegacy' }));
  expect(again.results.every(r => r.ok)).toBe(true);
  expect(fs.readdirSync(legacy).sort()).toEqual([...before, `${id} Legacy title-screenshot.png`].sort());
  expect(fs.readdirSync(path.join(legacy, `${id}-assets`))).toEqual(['abc123.png']);
  expect(fs.readFileSync(entry.screenshot.path)).toEqual(PNG);
  expect(JSON.parse(fs.readFileSync(path.join(legacy, 'index.json'), 'utf8'))).toEqual(index);
  await popup.close();
});

// The same call the popup's Reader Mode button makes: its file list, read from popup.js.
async function injectReader(popup, url) {
  const files = JSON.parse(/files: (\[[^\]]*'reader\.js'\])/.exec(fs.readFileSync(path.join(EXTENSION, 'popup/popup.js'), 'utf8'))[1].replace(/'/g, '"'));
  await popup.evaluate(async ([u, files]) => {
    const [tab] = await chrome.tabs.query({ url: u });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files });
  }, [url, files]);
}

test('Reader Mode shows the article and changes no cookies or localStorage', async () => {
  const page = await context.newPage();
  await page.goto(`${base}/reader`, { waitUntil: 'load' });
  await page.evaluate(() => { document.cookie = 'seen=1; path=/'; localStorage.setItem('k', 'v'); });
  const state = async () => ({
    cookies: await context.cookies(base),
    storage: await page.evaluate(() => JSON.stringify(localStorage)),
  });
  const before = await state();

  const popup = await openExtensionPage();
  await injectReader(popup, `${base}/reader`);
  await popup.close();

  await page.waitForSelector('#reader-root');
  const text = await page.innerText('#reader-root');
  expect(text).toContain('Reader headline');
  expect(text).toContain('Reader article text.');
  expect(text).not.toContain('Site navigation');
  expect(text).toContain('No article was detected'); // Readability finds no article here, so the fallback says so
  expect(await page.isVisible('nav')).toBe(false); // the page behind the reader is hidden
  // The copy carries none of the page's scripts or inline handlers.
  expect(await page.evaluate(() => document.querySelectorAll('#reader-root script, #reader-root [onclick]').length)).toBe(0);
  expect(await state()).toEqual(before);
  await page.close();
});

test('Reader Mode uses Readability to drop navigation, related articles and ads', async () => {
  const page = await context.newPage();
  await page.goto(`${base}/reader-noisy`, { waitUntil: 'load' });
  await page.evaluate(() => { document.cookie = 'seen=1; path=/'; localStorage.setItem('k', 'v'); });
  const state = async () => ({
    cookies: await context.cookies(base),
    storage: await page.evaluate(() => JSON.stringify(localStorage)),
  });
  const before = await state();
  const popup = await openExtensionPage();
  await injectReader(popup, `${base}/reader-noisy`);
  await popup.close();

  await page.waitForSelector('#reader-root');
  const text = await page.innerText('#reader-root');
  expect(text).toContain('The council voted on Tuesday');
  for (const noise of ['Navigation block', 'Related articles', 'Other story one', 'Advertisement']) expect(text).not.toContain(noise);
  expect(text).not.toContain('No article was detected');
  expect(await page.evaluate(() => document.querySelectorAll('#reader-root script, #reader-root [onclick]').length)).toBe(0);
  expect(await state()).toEqual(before);
  expect(await page.isVisible('nav')).toBe(false);

  await page.click('#reader-exit'); // Exit restores the page
  await page.waitForSelector('#reader-root', { state: 'detached' });
  expect(await page.isVisible('nav')).toBe(true);
  expect(await page.innerText('nav')).toContain('Navigation block');
  await page.close();
});

test("Reader Mode shows Readability's guess, marked as a guess, when neither check finds an article", async () => {
  const page = await context.newPage();
  await page.goto(`${base}/reader-divs`, { waitUntil: 'load' });
  const popup = await openExtensionPage();
  await injectReader(popup, `${base}/reader-divs`);
  await popup.close();

  await page.waitForSelector('#reader-root');
  const text = await page.innerText('#reader-root');
  expect(text).toContain('The bridge reopened on Monday');
  expect(text).toContain('No article was detected');
  expect(text).not.toContain('Could not extract');
  await page.close();
});

/** Send the same archive message as the popup for an already open page. */
async function archiveOpen(url) {
  const popup = await openExtensionPage();
  const send = () => popup.evaluate(async (u) => {
    const [tab] = await chrome.tabs.query({ url: u });
    return chrome.runtime.sendMessage({ action: 'archive', tabId: tab.id });
  }, url);
  return { popup, send };
}

const files = () => fs.readdirSync(downloadsDir, { recursive: true }).filter(f => f.endsWith('.mhtml'));

test('saving is refused in Reader Mode and while the same tab is already being saved', async () => {
  const page = await context.newPage();
  await page.goto(`${base}/reader`, { waitUntil: 'load' });
  const { popup, send } = await archiveOpen(`${base}/reader`);
  const before = files().length;

  await popup.evaluate(async (u) => {
    const [tab] = await chrome.tabs.query({ url: u });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['reader.js'] });
  }, `${base}/reader`);
  await page.waitForSelector('#reader-root');
  expect(await send()).toMatchObject({ success: false, error: 'Exit Reader Mode before saving.' });
  expect(files().length).toBe(before);

  // Leave Reader Mode; the failed save must have freed the tab.
  await page.click('#reader-exit');
  await page.waitForSelector('#reader-root', { state: 'detached' });
  const results = await Promise.all([send(), send()]);
  expect(results.filter(r => r.success).length).toBe(1);
  expect(results.filter(r => !r.success)).toEqual([expect.objectContaining({ error: 'Already saving this tab.' })]);
  expect(files().length).toBe(before + 1);
  await popup.close();
  await page.close();
});

test('saving is refused when Reader Mode is turned on while the page is being scrolled', async () => {
  const url = `${base}/article`;
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'load' });
  const { popup, send } = await archiveOpen(url);
  const before = files().length;

  const saving = send();
  // Scrolling starts only after the first Reader Mode check, so only the check after the capture can refuse.
  await page.waitForFunction(() => window.scrollY > 0);
  await popup.evaluate(async (u) => {
    const [tab] = await chrome.tabs.query({ url: u });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['reader.js'] });
  }, url);
  expect(await saving).toMatchObject({ success: false, error: 'Exit Reader Mode before saving.' });
  expect(files().length).toBe(before);
  await popup.close();
  await page.close();
});

test('the extension has no archive.* access and no bypass action, and saving contacts only the page origin', async () => {
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  expect(manifest.host_permissions).toEqual(['<all_urls>']);
  expect(JSON.stringify(manifest)).not.toMatch(/archive\.(is|ph|today|fo|li|md|vn)/);

  const popup = await openExtensionPage();
  const reply = await popup.evaluate(() =>
    chrome.runtime.sendMessage({ action: 'bypass', tabId: 1 }).catch(() => undefined));
  await popup.close();
  expect(reply).toBeUndefined(); // no handler answers it; a live one would reply { success: false }

  const requested = [];
  const onRequest = r => requested.push(r.url());
  context.on('request', onRequest);
  try {
    expect((await archive(`${base}/article`)).success).toBe(true);
  } finally {
    context.off('request', onRequest);
  }
  expect(requested.filter(u => !u.startsWith(base) && !/^(chrome-extension|data|blob|about):/.test(u))).toEqual([]);
});

test('the extension has no ad blocker: no declarativeNetRequest, no content scripts, and saving works', async () => {
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  expect(manifest.permissions).not.toContain('declarativeNetRequest');
  expect(manifest).not.toHaveProperty('declarative_net_request');
  expect(manifest.content_scripts).toBeUndefined();
  expect(await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts())).toEqual([]);
  expect((await archive(`${base}/article`)).success).toBe(true);
});

// ── Timestamps ────────────────────────────────────────────────────────────

// A TimeStampResp as far as the extension checks it: status 0 (granted), then a token SEQUENCE holding the
// request's message imprint (bytes 5-55 of the request).
const grant = body => Buffer.concat([Buffer.from('303a' + '3003020100' + '3033', 'hex'), body.subarray(5, 56)]);
// What `openssl ts -query -sha256 -cert -no_nonce` writes for `digest`: the fixture with its digest replaced.
const expectedRequest = digest => {
  const probe = fs.readFileSync(path.join(__dirname, '../fixtures/timestamp/probe.tsq'));
  return Buffer.concat([probe.subarray(0, 24), Buffer.from(digest, 'hex'), probe.subarray(24 + 32)]);
};
const setTimestampOption = async on => {
  const popup = await openExtensionPage();
  await popup.evaluate(v => chrome.storage.local.set({ timestampNewSnapshots: v }), on);
  await popup.close();
};

test('the popup offers the timestamp option, off by default and remembered', async () => {
  let popup = await openExtensionPage();
  expect(await popup.isChecked('#timestamp-opt')).toBe(false);
  expect(await popup.textContent('label:has(#timestamp-opt)')).toMatch(/only the snapshot's SHA-256 fingerprint[^]*DigiCert[^]*Certum/);
  await popup.check('#timestamp-opt');
  await popup.close();
  popup = await openExtensionPage();
  expect(await popup.isChecked('#timestamp-opt')).toBe(true);
  await popup.uncheck('#timestamp-opt');
  await popup.close();
  popup = await openExtensionPage();
  expect(await popup.isChecked('#timestamp-opt')).toBe(false);
  await popup.close();
});

test('with the option off nothing is sent to an authority and no .tsr is written', async () => {
  tsaHits.length = 0;
  const response = await archive(`${base}/article`);
  expect(response.success).toBe(true);
  expect(tsaHits).toEqual([]);
  expect(fs.existsSync(`${response.filename}.tsr`)).toBe(false);
});

test('with the option on, sends the exact TimeStampReq to DigiCert, then Certum, and saves the response', async () => {
  await setTimestampOption(true);
  try {
    tsaHits.length = 0;
    tsaReply = hit => (hit.host.startsWith('timestamp.digicert.com') ? null : grant(hit.body)); // DigiCert is down
    const response = await archive(`${base}/article`);
    expect(response.error).toBeUndefined();
    expect(response.success).toBe(true);

    const digest = crypto.createHash('sha256').update(fs.readFileSync(response.filename)).digest('hex');
    expect(tsaHits.map(h => h.host)).toEqual([expect.stringMatching(/^timestamp\.digicert\.com/), expect.stringMatching(/^time\.certum\.pl/)]);
    for (const hit of tsaHits) {
      expect(hit).toMatchObject({ method: 'POST', type: 'application/timestamp-query' });
      expect(hit.body).toEqual(expectedRequest(digest));
    }
    expect(fs.readFileSync(`${response.filename}.tsr`)).toEqual(tsaHits[1].reply);
  } finally {
    await setTimestampOption(false);
  }
});

test('when no authority gives an acceptable response the snapshot and record stay, with no .tsr', async () => {
  await setTimestampOption(true);
  try {
    tsaHits.length = 0;
    // DigiCert answers with a granted response for some other hash; Certum is down.
    tsaReply = hit => (hit.host.startsWith('timestamp.digicert.com') ? grant(expectedRequest('00'.repeat(32))) : null);
    const before = fs.readdirSync(path.join(downloadsDir, 'newsarchive'));
    const response = await archive(`${base}/article`);
    expect(response.success).toBe(false);
    expect(response.error).toMatch(/^Snapshot saved, but it could not be timestamped: DigiCert: .*; Certum: HTTP 500$/);
    expect(tsaHits).toHaveLength(2);
    const added = fs.readdirSync(path.join(downloadsDir, 'newsarchive')).filter(f => !before.includes(f)).sort();
    expect(added).toHaveLength(2);
    expect(added[1]).toBe(`${added[0]}.json`);
    expect(added.some(f => f.endsWith('.tsr'))).toBe(false);
  } finally {
    await setTimestampOption(false);
  }
});
