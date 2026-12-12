import { listSnapshots } from '../lib/storage.js';
import { EXPORT_KEY } from '../lib/legacy-export.js';

const archiveBtn      = document.getElementById('archive-btn');
const bypassBtn       = document.getElementById('bypass-btn');
const readerBtn       = document.getElementById('reader-btn');
const localBypassBtn  = document.getElementById('local-bypass-btn');
const archiveStatusRow  = document.getElementById('archive-status-row');
const archiveStatusText = document.getElementById('archive-status-text');
const statusEl        = document.getElementById('status');
const snapshotList    = document.getElementById('snapshot-list');

// Open options page
document.getElementById('options-link').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

// ── Primary: "Open via archive.is" ───────────────────────────────────────
// Sends the `bypass` action which now routes through archive.is first.
// The background will auto-fallback after 30 s; the user also gets a
// one-click "Local bypass" button right in the popup.
bypassBtn.addEventListener('click', async () => {
  bypassBtn.disabled = true;
  showStatus('Opening archive.is snapshot…', 'info');
  archiveStatusRow.style.display = 'none';

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('No active tab found');

    const response = await chrome.runtime.sendMessage({ action: 'bypass', tabId: tab.id });

    if (response && response.success) {
      showStatus('', '');  // clear status — snapshot tab is now open
      // Show the status row with mirror info + one-click local fallback
      archiveStatusText.textContent =
        `archive.is snapshot opened. Auto-fallback in 30 s if needed.`;
      archiveStatusRow.style.display = 'flex';
      // Store tab ID for the local-bypass button
      localBypassBtn.dataset.tabId = String(tab.id);
    } else {
      showStatus(`Error: ${response && response.error ? response.error : 'Unknown error'}`, 'error');
    }
  } catch (err) {
    showStatus(`Error: ${err.message}`, 'error');
  } finally {
    bypassBtn.disabled = false;
  }
});

// ── One-click local fallback (visible after archive.is opens) ────────────
localBypassBtn.addEventListener('click', async () => {
  localBypassBtn.disabled = true;
  archiveStatusText.textContent = 'Applying local DOM bypass…';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('No active tab found');
    const tabId = parseInt(localBypassBtn.dataset.tabId || tab.id, 10);
    await chrome.runtime.sendMessage({ action: 'bypassLocal', tabId });
    archiveStatusText.textContent = 'Local bypass applied.';
  } catch (err) {
    archiveStatusText.textContent = `Error: ${err.message}`;
  } finally {
    localBypassBtn.disabled = false;
  }
});

// ── Reader Mode ───────────────────────────────────────────────────────────
readerBtn.addEventListener('click', async () => {
  readerBtn.disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('No active tab found');
    // Apply local DOM bypass first, then activate reader mode on the same tab
    await chrome.runtime.sendMessage({ action: 'bypassLocal', tabId: tab.id });
    await chrome.tabs.sendMessage(tab.id, { action: 'activateReader' });
    showStatus('Reader mode activated.', 'success');
  } catch (err) {
    showStatus(`Error: ${err.message}`, 'error');
  } finally {
    readerBtn.disabled = false;
  }
});

// ── Save Snapshot ─────────────────────────────────────────────────────────
archiveBtn.addEventListener('click', async () => {
  archiveBtn.disabled = true;
  showStatus('Saving snapshot…', 'info');

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('No active tab found');

    const response = await chrome.runtime.sendMessage({
      action: 'archive',
      tabId: tab.id,
    });

    if (response.success) {
      showStatus('Snapshot saved.', 'success');
      await loadSnapshots();
    } else {
      showStatus(`Error: ${response.error}`, 'error');
    }
  } catch (err) {
    showStatus(`Error: ${err.message}`, 'error');
  } finally {
    archiveBtn.disabled = false;
  }
});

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

function esc(str) {
  if (!str) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

loadSnapshots();
loadLegacy().catch(err => { legacyEl.hidden = true; console.warn('Could not read legacy snapshots:', err); });
