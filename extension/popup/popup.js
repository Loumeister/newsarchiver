import { listSnapshots, countTexts, clearTexts } from '../lib/storage.js';
import { EXPORT_KEY } from '../lib/legacy-export.js';

const archiveBtn      = document.getElementById('archive-btn');
const readerBtn       = document.getElementById('reader-btn');
const statusEl        = document.getElementById('status');
const textChangeEl    = document.getElementById('text-change');
const snapshotList    = document.getElementById('snapshot-list');

// Open options page
document.getElementById('options-link').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

// ── archive.is lookup: only on click; the address goes to a third party ──
document.getElementById('archive-is-link').addEventListener('click', async (e) => {
  e.preventDefault();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!/^https?:/.test(tab?.url || '')) return showStatus('Only web pages can be looked up on archive.is.', 'error');
  chrome.tabs.create({ url: 'https://archive.is/newest/' + tab.url.split('#')[0] });
});

// ── Reader Mode ───────────────────────────────────────────────────────────
readerBtn.addEventListener('click', async () => {
  readerBtn.disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('No active tab found');
    // reader.js starts itself when injected
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['vendor/readability/Readability-readerable.js', 'vendor/readability/Readability.js', 'article.js', 'reader.js'] });
    showStatus('Reader mode activated.', 'success');
  } catch (err) {
    showStatus(`Error: ${err.message}`, 'error');
  } finally {
    readerBtn.disabled = false;
  }
});

// ── Timestamp option: off unless the user turns it on ─────────────────────
const timestampOpt = document.getElementById('timestamp-opt');
chrome.storage.local.get({ timestampNewSnapshots: false }).then(r => { timestampOpt.checked = r.timestampNewSnapshots; });
timestampOpt.addEventListener('change', () => chrome.storage.local.set({ timestampNewSnapshots: timestampOpt.checked }));

// ── Save Snapshot ─────────────────────────────────────────────────────────
archiveBtn.addEventListener('click', async () => {
  archiveBtn.disabled = true;
  showStatus('Saving snapshot…', 'info');
  textChangeEl.className = 'status';

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('No active tab found');

    const response = await chrome.runtime.sendMessage({
      action: 'archive',
      tabId: tab.id,
    });

    if (response.success) {
      showStatus('Snapshot saved.', 'success');
    } else {
      showStatus(`Error: ${response.error}`, 'error');
    }
    showTextChange(response.textChange);
  } catch (err) {
    showStatus(`Error: ${err.message}`, 'error');
  } finally {
    archiveBtn.disabled = false;
    // Also after an error: "Snapshot saved, but its record could not be written" still saved a file.
    await loadSnapshots();
    // The save may have stored this article's text; an earlier "cleared" line no longer holds (an error line still does).
    if (textsResult.classList.contains('success')) textsResult.className = 'status';
    await loadTexts();
  }
});

// One line about the extracted article text only (see "Detecting silent edits" in the README).
function showTextChange(tc) {
  textChangeEl.className = 'status';
  textChangeEl.replaceChildren();
  if (!tc) return;
  const since = tc.since && new Date(tc.since).toLocaleString();
  let text, type = 'info';
  if (tc.status === 'first') text = 'No earlier text of this article is stored to compare with.';
  else if (tc.status === 'unchanged') text = `No change in the extracted article text since ${since}.`;
  else if (tc.status === 'not-tracked') text = 'Article text not found; edits are not tracked for this page.';
  else if (tc.status === 'unavailable') [text, type] = [`Comparison skipped: ${tc.reason}.`, 'error'];
  else {
    type = 'error';
    text = tc.differentView
      ? `The article text is under half or over twice as long as at the save of ${since}. This is probably a paywall, login or cookie view, not an edit.`
      : `Article text changed since ${since}: ${tc.paragraphs} paragraph${tc.paragraphs === 1 ? '' : 's'}, +${tc.added}/-${tc.removed} words` +
        (tc.numbers ? `, ${tc.numbers} with only numbers changed.` : '.');
    const button = document.createElement('button');
    button.className = 'btn btn-sm';
    button.textContent = 'Show changes';
    button.addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL(`viewer/diff.html?key=${encodeURIComponent(tc.key)}`) }));
    textChangeEl.append(button);
  }
  textChangeEl.prepend(text);
  textChangeEl.className = `status visible ${type}`;
}

function showStatus(message, type) {
  statusEl.textContent = message;
  statusEl.className = `status visible ${type}`;
}

// ── Saved snapshots: the newest 20 MHTML files this extension downloaded ──
async function loadSnapshots() {
  try {
    // Not filtered by folder: with "Ask where to save each file" on, a snapshot can land anywhere.
    const items = (await chrome.downloads.search({
      filenameRegex: '\\.mhtml$',
      exists: true,
      state: 'complete',
      orderBy: ['-startTime'],
    })).filter(d => d.byExtensionId === chrome.runtime.id).slice(0, 20);

    if (items.length === 0) {
      snapshotList.innerHTML = '<li class="empty">No snapshots yet. Save your first article above.</li>';
      return;
    }

    snapshotList.innerHTML = items.map(d => {
      const file = d.filename.split(/[\\/]/).pop();
      const title = file.replace(/\.mhtml$/, '').replace(/^\d{4}-\d{2}-\d{2} \d{4} /, '');
      return `
      <li class="snapshot-item" data-id="${d.id}">
        <div class="snapshot-title" title="${esc(d.url)}">${esc(title)}</div>
        <div class="snapshot-meta">${esc(new Date(d.startTime).toLocaleString())}</div>
        <div class="snapshot-actions">
          <button class="btn btn-sm action-open">Open</button>
          <button class="btn btn-sm action-show">Show in folder</button>
        </div>
      </li>`;
    }).join('');

    snapshotList.querySelectorAll('.snapshot-item').forEach(li => {
      const id = Number(li.dataset.id);
      li.querySelector('.action-open').addEventListener('click', () => chrome.downloads.open(id));
      li.querySelector('.action-show').addEventListener('click', () => chrome.downloads.show(id));
    });
  } catch (err) {
    snapshotList.innerHTML = `<li class="empty">Error loading snapshots: ${esc(err.message)}</li>`;
  }
}

// ── Older snapshots stored in the extension (IndexedDB) ───────────────────
const legacyEl = document.getElementById('legacy');
const legacyText = document.getElementById('legacy-text');
const legacyList = document.getElementById('legacy-list');
const legacyExportBtn = document.getElementById('legacy-export');
const legacyResult = document.getElementById('legacy-result');

async function loadLegacy() {
  const snapshots = await listSnapshots();
  legacyEl.hidden = snapshots.length === 0;
  legacyText.textContent = `${snapshots.length} older snapshot${snapshots.length === 1 ? '' : 's'} stored in the extension`;
  legacyList.innerHTML = snapshots.map(s => `
    <li><a href="#" data-id="${esc(s.id)}" title="${esc(s.originalUrl)}">${esc(s.title || s.originalUrl)}</a></li>`).join('');
  legacyList.querySelectorAll('a').forEach(a => a.addEventListener('click', (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: chrome.runtime.getURL(`viewer/viewer.html?id=${a.dataset.id}`) });
  }));
}

// A running export outlives the popup, so show the last stored state (also when the worker stopped mid-export).
const STALE_MS = 120000; // longer than a download may stall (see saveFile)
let exportTimer;
function renderExport(rec) {
  clearTimeout(exportTimer);
  if (!rec) return;
  const failed = rec.results.filter(r => !r.ok);
  const running = rec.state === 'running' && Date.now() - rec.updatedAt < STALE_MS;
  legacyExportBtn.disabled = running;
  if (running) exportTimer = setTimeout(() => renderExport(rec), STALE_MS - (Date.now() - rec.updatedAt));
  let text, type;
  if (running) [text, type] = [`Exporting… ${rec.results.length} files so far.`, 'info'];
  else if (rec.state === 'running') [text, type] = [`Export incomplete: it stopped after ${rec.results.length} files.`, 'error'];
  else if (rec.state === 'failed') [text, type] = [`Export failed: ${rec.error}`, 'error'];
  else [text, type] = [`Exported ${rec.results.length - failed.length} of ${rec.results.length} files to Downloads/newsarchive/legacy.`, failed.length ? 'error' : 'success'];
  legacyResult.className = `status visible ${type}`;
  legacyResult.innerHTML = esc(text) + failed.map(r => `<br>Failed: ${esc(r.file)} (${esc(r.error)})`).join('');
}

legacyExportBtn.addEventListener('click', async () => {
  legacyExportBtn.disabled = true;
  try {
    // Progress and result arrive through chrome.storage.session (see renderExport).
    await chrome.runtime.sendMessage({ action: 'exportLegacy' });
  } catch (err) {
    legacyResult.className = 'status visible error';
    legacyResult.textContent = `Export failed: ${err.message}`;
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[EXPORT_KEY]) renderExport(changes[EXPORT_KEY].newValue);
});
chrome.storage.session.get(EXPORT_KEY).then(r => renderExport(r[EXPORT_KEY]));

// ── Stored article texts (see "Detecting silent edits" in the README) ─────
const textsText = document.getElementById('texts-text');
const textsClear = document.getElementById('texts-clear');
const textsConfirm = document.getElementById('texts-confirm');
const textsNo = document.getElementById('texts-no');
const textsResult = document.getElementById('texts-result');

let textCount = 0;
/** Show how many pages have stored texts; never throws, a failure is shown in the count line. */
async function loadTexts() {
  try {
    textCount = await countTexts();
    textsText.textContent = textCount ? `Article texts are stored for ${textCount} page${textCount === 1 ? '' : 's'}.` : 'No article texts are stored.';
  } catch (err) {
    textsText.textContent = `Could not read stored texts: ${err.message}`;
  }
  askClear(!textsConfirm.hidden && textCount > 0); // a save that ends while the question is open leaves it open
}

// Clearing needs a second click on "Yes, delete" in the popup itself.
// Focus starts on the safe choice (Cancel) and goes back to Clear when the question closes.
function askClear(ask, focus = false) {
  textsClear.hidden = ask || textCount === 0;
  textsConfirm.hidden = !ask;
  if (focus) (ask ? textsNo : textsClear).focus();
}

textsClear.addEventListener('click', () => askClear(true, true));
textsNo.addEventListener('click', () => askClear(false, true));
// preventDefault: an unhandled Escape closes the whole popup.
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !textsConfirm.hidden) { e.preventDefault(); askClear(false, true); } });
document.getElementById('texts-yes').addEventListener('click', async () => {
  try {
    await clearTexts();
  } catch (err) {
    askClear(false, true);
    textsResult.textContent = `Could not clear stored texts: ${err.message}`;
    textsResult.className = 'status visible error';
    return;
  }
  // The clear is done; a failure to read the count afterwards must not say otherwise.
  textCount = 0;
  textsResult.textContent = 'Stored article texts cleared.';
  textsResult.className = 'status visible success';
  askClear(false); // answered: the recount must not reopen it
  await loadTexts();
  textsText.focus(); // Clear is hidden now; keep focus on a visible element
});

function esc(str) {
  if (!str) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

loadSnapshots();
loadLegacy().catch(err => { legacyEl.hidden = true; console.warn('Could not read legacy snapshots:', err); });
loadTexts();
