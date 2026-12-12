/**
 * Background service worker for newsarchive Chrome extension.
 * "Save snapshot" stores Chrome's own MHTML capture of the tab as a download;
 * the rest is the paywall/reader/ad-block machinery.
 */

import { sanitizeFilename, saveFile } from './lib/files.js';
import { exportLegacy } from './lib/legacy-export.js';

/**
 * Get user settings from chrome.storage.sync.
 */
async function getSettings() {
  return new Promise(resolve => {
    chrome.storage.sync.get({ openInNewTab: true }, resolve);
  });
}

// Listen for messages from content scripts and popup
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'archive') {
    // Triggered by popup — save an MHTML snapshot of the tab
    handleArchive(message.tabId)
      .then(result => sendResponse({ success: true, ...result }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true; // Keep message channel open for async response
  }

  if (message.action === 'exportLegacy') {
    exportLegacy()
      .then(results => sendResponse({ success: results.every(r => r.ok), results }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'bypass') {
    // Primary path: open archive.is snapshot; local DOM is fallback only
    handleBypassViaArchive(message.tabId)
      .then(result => sendResponse({ success: true, ...result }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'bypassLocal') {
    // Explicit local DOM bypass (user-initiated fallback or programmatic fallback)
    handleBypass(message.tabId)
      .then(() => sendResponse({ success: true }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'archiveResult' && sender.tab) {
    // archive-detector.js reports whether the snapshot was good
    const entry = _archiveTabs.get(sender.tab.id);
    if (entry && !entry.resolved) {
      entry.resolved = true;
      _archiveTabs.delete(sender.tab.id);
      clearTimeout(entry.fallbackTimer);
      if (!message.success) {
        console.log('[bypass] archive.is failed (', message.reason, '), triggering local DOM bypass');
        handleBypass(entry.originalTabId).catch(() => {});
      }
    }
    sendResponse({ received: true });
    return true;
  }

  if (message.action === 'requestFallback' && sender.tab) {
    // User clicked the "Try local bypass" button injected by archive-detector.js
    const entry = _archiveTabs.get(sender.tab.id);
    if (entry && !entry.resolved) {
      entry.resolved = true;
      _archiveTabs.delete(sender.tab.id);
      clearTimeout(entry.fallbackTimer);
      handleBypass(entry.originalTabId).catch(() => {});
      // Switch focus back to the original tab so the user sees the bypass happen
      chrome.tabs.update(entry.originalTabId, { active: true }).catch(() => {});
    }
    sendResponse({ received: true });
    return true;
  }

  if (message.action === 'getRulesForDomain') {
    // Content script requesting site-specific rules
    getRulesForDomain(message.domain)
      .then(rule => sendResponse({ rule }))
      .catch(() => sendResponse({ rule: null }));
    return true;
  }

  if (message.action === 'refreshRulesCache') {
    // Bust the in-memory rules cache so it reloads from rules.json on next request
    _rulesCache = null;
    _paywallDomains = null;
    loadRules().then(() => sendResponse({ success: true })).catch(() => sendResponse({ success: false }));
    return true;
  }

});

// ── Paywall bypass helpers ───────────────────────────────────────────────

/** Cached rules from rules.json, loaded once per service worker lifetime. */
let _rulesCache = null;

/**
 * Load and cache rules.json from the extension package.
 * @returns {Promise<Array>}
 */
async function loadRules() {
  if (_rulesCache) return _rulesCache;
  try {
    const url = chrome.runtime.getURL('rules.json');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`rules.json fetch failed: ${res.status}`);
    const data = await res.json();
    _rulesCache = data.rules || [];
  } catch (err) {
    console.warn('[bypass] Could not load rules.json:', err.message);
    _rulesCache = [];
  }
  return _rulesCache;
}

/**
 * Find the most specific rule matching a hostname.
 * Falls back to the generic rule (domains: []) if no exact match.
 * @param {string} domain - e.g. "www.nytimes.com"
 * @returns {Promise<object|null>}
 */
async function getRulesForDomain(domain) {
  const rules = await loadRules();
  const hostname = domain.replace(/^www\./, '');
  // Exact or subdomain match
  const specific = rules.find(r =>
    Array.isArray(r.domains) &&
    r.domains.some(d => hostname === d || hostname.endsWith('.' + d))
  );
  if (specific) return specific;
  // Fall back to generic rule
  return rules.find(r => Array.isArray(r.domains) && r.domains.length === 0) || null;
}

/**
 * Inject bypass content script into tab without archiving (local DOM engine).
 * This is the fallback — called when archive.is fails or times out.
 * @param {number} tabId
 */
async function handleBypass(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content.js'],
  });
}

// ── archive.is primary engine ─────────────────────────────────────────────

/**
 * Ordered list of archive.is mirrors to try (March 2026).
 * Cycled in order; first reachable mirror wins.
 */
const ARCHIVE_MIRRORS = [
  'https://archive.today',
  'https://archive.ph',
  'https://archive.is',
  'https://archive.fo',
  'https://archive.li',
  'https://archive.md',
  'https://archive.vn',
];

/**
 * Map of archive tab IDs → { originalUrl, originalTabId, resolved, fallbackTimer }
 * Used to track which archive.is tabs we opened so we can react to their outcome.
 */
const _archiveTabs = new Map();

/**
 * Try each mirror with a HEAD request and return the first reachable one.
 * Falls back to the first mirror if all fail (network may allow the tab to
 * load even if our service-worker fetch is blocked).
 * @returns {Promise<string>}
 */
async function pickWorkingMirror() {
  for (const mirror of ARCHIVE_MIRRORS) {
    try {
      const res = await fetch(`${mirror}/`, {
        method: 'HEAD',
        signal: AbortSignal.timeout(4000),
      });
      // Any HTTP response (including redirects) means the host is reachable
      if (res.status < 500) return mirror;
    } catch { /* unreachable — try next */ }
  }
  return ARCHIVE_MIRRORS[0]; // best-effort default
}

/**
 * Primary bypass handler.
 * Opens the archive.is snapshot for the given tab's URL.
 * Injects archive-detector.js once the archive tab loads.
 * Automatically triggers handleBypass() after 30 s if the detector
 * hasn't reported success.
 *
 * @param {number} tabId - The tab containing the paywalled article
 * @returns {Promise<{ archiveUrl: string, archiveTabId: number }>}
 */
async function handleBypassViaArchive(tabId) {
  const settings = await getSettings();
  const tab = await chrome.tabs.get(tabId);
  const originalUrl = tab.url;

  const mirror = await pickWorkingMirror();
  // ?run=1 asks archive.is to create a fresh snapshot if none exists
  const archiveUrl = `${mirror}/newest/${originalUrl}`;

  let archiveTab;
  if (settings.openInNewTab !== false) {
    archiveTab = await chrome.tabs.create({ url: archiveUrl, index: tab.index + 1 });
  } else {
    archiveTab = await chrome.tabs.update(tabId, { url: archiveUrl });
  }

  // 30-second hard fallback: if archive-detector.js never reports back
  const fallbackTimer = setTimeout(async () => {
    const entry = _archiveTabs.get(archiveTab.id);
    if (entry && !entry.resolved) {
      entry.resolved = true;
      _archiveTabs.delete(archiveTab.id);
      console.log('[bypass] archive.is 30 s timeout — triggering local DOM bypass');
      await handleBypass(entry.originalTabId).catch(() => {});
    }
  }, 30000);

  _archiveTabs.set(archiveTab.id, {
    originalUrl,
    originalTabId: tabId,
    mirror,
    resolved: false,
    fallbackTimer,
  });

  return { archiveUrl, archiveTabId: archiveTab.id };
}

// ── Context menu ─────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(() => {
  // Remove any pre-existing item to avoid duplicate errors on reload
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'bypass-paywall',
      title: 'Bypass Paywall',
      contexts: ['page'],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'bypass-paywall' && tab) {
    // Primary: archive.is. Falls back to local DOM automatically if it fails.
    handleBypassViaArchive(tab.id).catch(err => {
      console.warn('[bypass] Context menu archive.is failed, trying local DOM:', err.message);
      handleBypass(tab.id).catch(() => {});
    });
  }
});

// ── Auto-bypass on page load ──────────────────────────────────────────────

/**
 * Get user settings including the autoBypass flag.
 */
async function getAutoBypassSetting() {
  return new Promise(resolve => {
    chrome.storage.sync.get({ autoBypass: false }, resolve);
  });
}

/** Known paywall domain set — loaded lazily from rules.json. */
let _paywallDomains = null;

async function getPaywallDomains() {
  if (_paywallDomains) return _paywallDomains;
  const rules = await loadRules();
  _paywallDomains = new Set(
    rules.flatMap(r => (r.domains && r.domains.length > 0 ? r.domains : []))
  );
  return _paywallDomains;
}

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !tab.url) return;
  if (!tab.url.startsWith('http')) return;

  // ── Inject archive-detector.js on tabs we opened via handleBypassViaArchive ──
  if (_archiveTabs.has(tabId)) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['archive-detector.js'],
      });
    } catch (err) {
      // The tab may have navigated away or be on a restricted URL
      console.warn('[bypass] Could not inject archive-detector.js:', err.message);
      // Treat as failure — trigger local fallback
      const entry = _archiveTabs.get(tabId);
      if (entry && !entry.resolved) {
        entry.resolved = true;
        _archiveTabs.delete(tabId);
        clearTimeout(entry.fallbackTimer);
        handleBypass(entry.originalTabId).catch(() => {});
      }
    }
    return; // Don't run auto-bypass logic on archive.* tabs
  }

  // ── Auto-bypass on known paywall domains ─────────────────────────────────
  const { autoBypass } = await getAutoBypassSetting();
  if (!autoBypass) return;

  let hostname;
  try {
    hostname = new URL(tab.url).hostname.replace(/^www\./, '');
  } catch {
    return;
  }

  const domains = await getPaywallDomains();
  if (!domains.has(hostname)) return;

  // Small delay to let the page finish rendering before bypass
  setTimeout(() => {
    // Auto-bypass goes through archive.is too, so the user always gets the
    // cleanest possible version of the article.
    handleBypassViaArchive(tabId).catch(err =>
      console.warn('[bypass] Auto-bypass failed on', hostname, err.message)
    );
  }, 1500);
});

// ── Ad / tracker blocking layer ───────────────────────────────────────────
//
// The static "adblock" ruleset (adblock/network_rules.json) drops ad and
// tracker requests at the network level. The MAIN/ISOLATED content scripts
// (adblock/scriptlets.js, adblock/cosmetic.js) defuse ad SDKs and hide ad
// containers. This block keeps the network ruleset in sync with the user's
// settings stored in chrome.storage.local:
//   - adBlockEnabled  (bool, default true)  → enable/disable the whole layer
//   - adBlockAllowlist (string[] of hosts)  → don't block on these sites

const ADBLOCK_RULESET_ID = 'adblock';
// Dynamic rule that allowlists requests initiated from user-chosen hosts.
// Uses a high, reserved id to avoid collisions in the dynamic-rule namespace.
const ADBLOCK_ALLOWLIST_RULE_ID = 9001;
// Id for the dynamically-registered MAIN-world scriptlet content script.
const ADBLOCK_SCRIPTLET_ID = 'newsarchive-adblock-scriptlets';

const ADBLOCK_RESOURCE_TYPES = [
  'sub_frame', 'script', 'image', 'xmlhttprequest', 'ping',
  'media', 'websocket', 'font', 'object', 'other',
];

/** Normalise a list of host entries to lowercase, www-stripped domains. */
function normalizeDomains(list) {
  return (Array.isArray(list) ? list : [])
    .map(d => String(d).trim().toLowerCase().replace(/^www\./, ''))
    .filter(Boolean);
}

/** Read ad-block settings with defaults (blocking on by default). */
async function getAdBlockSettings() {
  return new Promise(resolve => {
    chrome.storage.local.get({ adBlockEnabled: true, adBlockAllowlist: [] }, resolve);
  });
}

/** Enable or disable the static network ruleset to match adBlockEnabled. */
async function syncAdBlockRuleset(enabled) {
  try {
    await chrome.declarativeNetRequest.updateEnabledRulesets(
      enabled
        ? { enableRulesetIds: [ADBLOCK_RULESET_ID], disableRulesetIds: [] }
        : { enableRulesetIds: [], disableRulesetIds: [ADBLOCK_RULESET_ID] }
    );
  } catch (err) {
    console.warn('[adblock] Could not toggle ruleset:', err.message);
  }
}

/**
 * Rebuild the dynamic allow rule so requests initiated from allowlisted hosts
 * bypass the block rules. Higher priority than the static block rules (1).
 */
async function syncAdBlockAllowlist(allowlist) {
  const domains = normalizeDomains(allowlist);

  const addRules = domains.length
    ? [{
        id: ADBLOCK_ALLOWLIST_RULE_ID,
        priority: 2,
        action: { type: 'allow' },
        condition: {
          initiatorDomains: domains,
          resourceTypes: ADBLOCK_RESOURCE_TYPES,
        },
      }]
    : [];

  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [ADBLOCK_ALLOWLIST_RULE_ID],
      addRules,
    });
  } catch (err) {
    console.warn('[adblock] Could not sync allowlist rule:', err.message);
  }
}

/**
 * Register (or unregister) the MAIN-world scriptlet so the global toggle and
 * the per-site allowlist actually govern it. Registering dynamically — instead
 * of declaring it statically in the manifest — lets us drop it entirely when
 * blocking is off and exclude allowlisted hosts via `excludeMatches`, while
 * still injecting at document_start (before the page's own scripts run).
 */
async function syncAdBlockScriptlet(enabled, allowlist) {
  // Always clear any prior registration first so this is idempotent regardless
  // of which trigger (install / startup / settings change) called us.
  try {
    await chrome.scripting.unregisterContentScripts({ ids: [ADBLOCK_SCRIPTLET_ID] });
  } catch { /* nothing registered yet */ }

  if (!enabled) return;

  const excludeMatches = normalizeDomains(allowlist)
    .flatMap(d => [`*://${d}/*`, `*://*.${d}/*`]);

  try {
    await chrome.scripting.registerContentScripts([{
      id: ADBLOCK_SCRIPTLET_ID,
      js: ['adblock/scriptlets.js'],
      matches: ['http://*/*', 'https://*/*'],
      excludeMatches,
      runAt: 'document_start',
      allFrames: true,
      world: 'MAIN',
      persistAcrossSessions: false,
    }]);
  } catch (err) {
    console.warn('[adblock] Could not register MAIN scriptlet:', err.message);
  }
}

/** Reconcile the whole ad-block layer (network + scriptlet) with settings. */
async function reconcileAdBlock() {
  const { adBlockEnabled, adBlockAllowlist } = await getAdBlockSettings();
  const allowlist = normalizeDomains(adBlockAllowlist);
  await syncAdBlockRuleset(adBlockEnabled);
  await syncAdBlockAllowlist(adBlockEnabled ? allowlist : []);
  await syncAdBlockScriptlet(adBlockEnabled, allowlist);
}

// Reconcile on install/update and on browser startup.
chrome.runtime.onInstalled.addListener(() => {
  reconcileAdBlock();
  // Dynamic rule 1 was the removed Googlebot header override; drop one a crash may have left behind.
  chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [1] }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => { reconcileAdBlock(); });

// React to settings changes written by the options page.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if ('adBlockEnabled' in changes || 'adBlockAllowlist' in changes) {
    reconcileAdBlock();
  }
});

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

/**
 * Save the tab as MHTML in Downloads/newsarchive. The extension contacts no other host;
 * scrolling lets the page load what it would load if the user scrolled.
 * @param {number} tabId
 * @returns {Promise<{ downloadId: number, filename: string }>}
 */
async function handleArchive(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!/^https?:\/\//i.test(tab.url || '')) {
    throw new Error('Only http(s) pages can be saved.');
  }
  // The download would land in the regular profile's history and outlive the Incognito session.
  if (tab.incognito) throw new Error('Saving from an Incognito window is not supported.');

  await chrome.scripting.executeScript({ target: { tabId }, func: scrollThroughPage });
  const mhtml = await captureMhtml(tabId);

  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`;
  const title = sanitizeFilename(tab.title) || sanitizeFilename(new URL(tab.url).hostname);

  const { id, filename } = await saveFile(mhtml, `newsarchive/${stamp} ${title}.mhtml`);
  return { downloadId: id, filename };
}
