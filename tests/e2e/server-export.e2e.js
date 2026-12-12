/**
 * Offline replay check: an HTML file written by scripts/export-server-snapshots.js opens via
 * file:// with every network request blocked and still shows its images and CSS background,
 * and the archived inline script does not run. Run with `npm run test:e2e`.
 * Set CHROMIUM_EXECUTABLE to use a specific Chromium / Chrome for Testing binary.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const { chromium } = require('playwright');
const { buildDataDir } = require('../helpers/server-fixture');

let tmp;
let browser;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'server-export-e2e-'));
  buildDataDir(path.join(tmp, 'data'), { withMissing: false });
  const r = spawnSync(process.execPath, [
    path.resolve(__dirname, '../../scripts/export-server-snapshots.js'),
    path.join(tmp, 'data'), path.join(tmp, 'out'),
  ], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`export failed: ${r.stderr}`);
});

afterAll(async () => {
  if (browser) await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('exported snapshot replays offline from file://', async () => {
  const out = path.join(tmp, 'out');
  const file = fs.readdirSync(out).find(f => f.endsWith('.html'));
  browser = await chromium.launch({
    ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}),
  });
  const page = await browser.newPage();
  const blocked = [];
  await page.route('**/*', route => {
    const scheme = new URL(route.request().url()).protocol;
    if (['file:', 'data:', 'blob:', 'about:'].includes(scheme)) return route.continue();
    blocked.push(route.request().url());
    return route.abort();
  });
  await page.goto(pathToFileURL(path.join(out, file)).href);
  await page.waitForLoadState('load');

  expect(await page.$eval('#plain', img => img.decode().then(() => img.naturalWidth, () => 0))).toBeGreaterThan(0);
  // Identical srcset candidates make naturalWidth 1/density (0), so check the chosen source and decoding.
  expect(await page.$eval('#set', img => img.decode().then(() => img.currentSrc.slice(0, 15), () => 'decode failed')))
    .toBe('data:image/png;');
  expect(await page.$eval('#bg', el => getComputedStyle(el).backgroundImage)).toMatch(/^url\("data:image\/png/);
  expect(await page.$eval('#inline', el => getComputedStyle(el).backgroundImage)).toMatch(/^url\("data:image\/png/);
  expect(blocked).toEqual([]);
  expect(await page.evaluate(() => window.__ran)).toBeUndefined();
});
