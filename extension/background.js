/**
 * Background service worker for newsarchive Chrome extension.
 * "Save snapshot" stores Chrome's own MHTML capture of the tab as a download;
 * the rest is the legacy export.
 */

import { sanitizeFilename, saveFile } from './lib/files.js';
import { buildRecord } from './lib/record.js';
import { requestTimestamp } from './lib/timestamp.js';
import { exportLegacy } from './lib/legacy-export.js';
import { urlKey, normalizeParagraphs, textHash, diffParagraphs } from './lib/textdiff.js';
import { getText, putText } from './lib/storage.js';

// Listen for messages from the popup
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === 'archive') {
    // Triggered by popup — save an MHTML snapshot of the tab
    handleArchive(message.tabId)
      .then(result => sendResponse({ success: true, ...result }))
      .catch(err => sendResponse({ success: false, error: err.message, textChange: err.textChange }));
    return true; // Keep message channel open for async response
  }

  if (message.action === 'exportLegacy') {
    exportLegacy()
      .then(results => sendResponse({ success: results.every(r => r.ok), results }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }
});

// ── Leftovers of older versions ───────────────────────────────────────────
//
// Removed ad blocker and bypass settings. Registered content scripts and stored
// settings outlive an update, so drop them once; each removal is independent and
// tolerates absence. A leftover dynamic allow rule (9001) cannot be removed without
// the declarativeNetRequest permission, and needs no removal: an allow rule only
// overrides rules of its own extension, and this one has none left.
chrome.runtime.onInstalled.addListener(() => Promise.allSettled([
  chrome.scripting.unregisterContentScripts({ ids: ['newsarchive-adblock-scriptlets'] }),
  chrome.storage.local.remove(['adBlockEnabled', 'adBlockAllowlist']),
  chrome.storage.sync.remove(['autoBypass', 'customRules', 'openInNewTab']),
]));

// ── Save snapshot (MHTML) ─────────────────────────────────────────────────

/** Runs inside the page: scroll through it so lazy content loads, then restore the position. */
async function scrollThroughPage() {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const { scrollX, scrollY } = window;
  // URLs the page has finished loading. The observer sees new ones even when the timing buffer is full.
  // shortcut: a background that finished after the buffer filled (250 entries) and before this runs
  // counts as pending, so the save waits out the 10 s cap; raise the buffer at document_start if that bites.
  const loaded = new Set(performance.getEntriesByType('resource').map(e => e.name));
  let lastResource = Date.now();
  const observer = new PerformanceObserver(list => {
    for (const e of list.getEntries()) loaded.add(e.name);
    lastResource = Date.now();
  });
  observer.observe({ type: 'resource' });
  // shortcut: stops after 100 viewports so infinite feeds end; raise if long articles get cut off.
  for (let i = 0, y = 0; i < 100 && y < document.documentElement.scrollHeight; i++, y += innerHeight) {
    scrollTo(0, y);
    await sleep(150);
  }
  await sleep(500);
  // The capture keeps only images that have arrived, CSS backgrounds included, so wait (at most 10 s)
  // for the ones the scroll triggered, and until no resource has finished for 1 s.
  // A CSS background has no load state of its own: it has arrived once its URL has a timing entry.
  // (Fetching it again to find out would not join the page's request; it sends a second one.)
  const backgroundsPending = () => [...document.querySelectorAll('*')].some(el =>
    el.getClientRects().length && // not rendered, so Chrome fetches nothing for it
    [...getComputedStyle(el).backgroundImage.matchAll(/url\("(.*?)"\)/g)].some(([, url]) => /^https?:/.test(url) && !loaded.has(url)));
  for (const end = Date.now() + 10000; Date.now() < end;) {
    if (![...document.images].some(i => !i.complete) && !backgroundsPending() && Date.now() - lastResource >= 1000) break;
    await sleep(200);
  }
  observer.disconnect();
  scrollTo(scrollX, scrollY);
}

/** Capture the tab as an MHTML Blob. */
async function captureMhtml(tabId) {
  // Observed in Chrome 159: the first capture of a session sometimes returns a blob whose
  // temp file is already gone (reading it throws NotFoundError). Capturing again works.
  for (let attempt = 1; ; attempt++) {
    const blob = await chrome.pageCapture.saveAsMHTML({ tabId });
    try {
      // Copy it now, while the capture's temp file can still fail to read.
      return new Blob([await blob.arrayBuffer()], { type: blob.type });
    } catch (err) {
      if (attempt === 3) throw err;
    }
  }
}

// The libraries and article.js that read the article text; Reader Mode injects the same files (popup.js).
const ARTICLE_FILES = ['vendor/readability/Readability-readerable.js', 'vendor/readability/Readability.js', 'article.js'];

/**
 * The article text of the tab (see article.js): what Readability finds in a copy of the page that leaves out the
 * elements the page hides; text that is only clipped or covered may be included. An error here never fails a save.
 */
async function extractText(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ARTICLE_FILES });
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: () => articleText(document) });
    if (result === undefined) throw new Error('the page text could not be read');
    return { article: result };
  } catch (err) {
    return { error: err.message };
  }
}

/**
 * Compare the text of this save with the previous save of the same address and keep it for the next one.
 * Never throws: a failure becomes `unavailable`, with the reason for the popup.
 * @param {{ article?: object|null, error?: string }} extracted
 * @param {string} url
 * @param {{ savedAt: string, file: string, downloadId: number }} saved
 */
async function compareText({ article, error }, url, saved) {
  try {
    if (error) throw new Error(error);
    // The title and the page's own h1 (when it differs) come first: Readability leaves out the h1 that resembles the title.
    const body = article && normalizeParagraphs(article.paragraphs);
    const paragraphs = article && [...new Set(normalizeParagraphs([article.title || '', article.headline || '']))].filter(h => !body.includes(h)).concat(body);
    if (!paragraphs || !paragraphs.length) return { status: 'not-tracked' };
    const key = urlKey(url);
    const previous = (await getText(key))?.current;
    const current = { ...saved, title: article.title, headline: article.headline, byline: article.byline, paragraphs, sha256: await textHash(paragraphs) };
    await putText({ key, current, previous });
    if (!previous) return { status: 'first', key };
    if (previous.sha256 === current.sha256) return { status: 'unchanged', key, since: previous.savedAt };
    const { paragraphs: n, added, removed, numbers, differentView } = diffParagraphs(previous.paragraphs, paragraphs);
    return { status: 'changed', key, since: previous.savedAt, paragraphs: n, added, removed, numbers, differentView };
  } catch (err) {
    return { status: 'unavailable', reason: err.message };
  }
}

// shortcut: in memory, so a save that dies with the service worker frees its tab; persist it if saves ever outlive the worker.
const saving = new Set(); // tabs with a save in progress

/**
 * Save the tab as MHTML in Downloads/newsarchive. Unless timestamps are on, the extension contacts no other host;
 * scrolling lets the page load what it would load if the user scrolled.
 * @param {number} tabId
 * @returns {Promise<{ downloadId: number, filename: string, textChange: object }>}
 */
async function handleArchive(tabId) {
  if (saving.has(tabId)) throw new Error('Already saving this tab.');
  saving.add(tabId);
  try {
    return await archiveTab(tabId);
  } finally {
    saving.delete(tabId);
  }
}

async function archiveTab(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!/^https?:\/\//i.test(tab.url || '')) {
    throw new Error('Only http(s) pages can be saved.');
  }
  // The download would land in the regular profile's history and outlive the Incognito session.
  if (tab.incognito) throw new Error('Saving from an Incognito window is not supported.');

  // Checked again after the capture: the popup can turn Reader Mode on while the page is scrolled.
  const refuseReader = async () => {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId }, func: () => !!document.getElementById('reader-root'),
    });
    if (result) throw new Error('Exit Reader Mode before saving.');
  };
  await refuseReader();
  await chrome.scripting.executeScript({ target: { tabId }, func: scrollThroughPage });
  const mhtml = await captureMhtml(tabId);
  await refuseReader();
  // A page can change its address and title while it is scrolled (history.pushState), so describe what was captured.
  const shown = await chrome.tabs.get(tabId);
  const extracted = await extractText(tabId);

  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`;
  const title = sanitizeFilename(shown.title) || sanitizeFilename(new URL(shown.url).hostname);

  const { id, filename } = await saveFile(mhtml, `newsarchive/${stamp} ${title}.mhtml`);
  const file = filename.split(/[\\/]/).pop();
  const textChange = await compareText(extracted, shown.url, { savedAt: d.toISOString(), file, downloadId: id });
  // A later failure still tells the popup how the text compared.
  const fail = message => Object.assign(new Error(message), { textChange });
  let record;
  try {
    record = await buildRecord({
      url: shown.url, title: shown.title, savedAt: d, file,
      bytes: new Uint8Array(await mhtml.arrayBuffer()),
      extensionVersion: chrome.runtime.getManifest().version,
    });
    // The record belongs to this file name, so replace a stale one left by a deleted snapshot.
    const saved = await saveFile(new Blob([record], { type: 'application/json' }), `newsarchive/${file}.json`, 'overwrite');
    // With "Ask where to save each file" on, the two files can end up in different folders.
    if (saved.filename !== `${filename}.json`) throw new Error(`it was saved as ${saved.filename}, not next to the snapshot`);
  } catch (err) {
    throw fail(`Snapshot saved, but its record could not be written: ${err.message}`);
  }

  // Opt-in (popup checkbox): only the snapshot's SHA-256 is sent, to the authorities in lib/timestamp.js.
  if ((await chrome.storage.local.get({ timestampNewSnapshots: false })).timestampNewSnapshots) {
    try {
      const tsr = await requestTimestamp(JSON.parse(record).sha256);
      const saved = await saveFile(new Blob([tsr], { type: 'application/timestamp-reply' }), `newsarchive/${file}.tsr`, 'overwrite');
      if (saved.filename !== `${filename}.tsr`) throw new Error(`it was saved as ${saved.filename}, not next to the snapshot`);
    } catch (err) {
      throw fail(`Snapshot saved, but it could not be timestamped: ${err.message}`);
    }
  }
  return { downloadId: id, filename, textChange };
}
