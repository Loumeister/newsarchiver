import { getText } from '../lib/storage.js';
import { diffTexts } from '../lib/textdiff.js';
import { NOTE, el, summaryLine, renderRows } from './diff-view.js';

function version(label, v) {
  const row = el('div', 'version', `${label}: ${new Date(v.savedAt).toLocaleString()}, ${v.file}`);
  const open = el('button', '', 'Open');
  // The file is opened by its download id: Chrome does not allow it by name.
  open.addEventListener('click', async () => {
    try { await chrome.downloads.open(v.downloadId); } catch (err) { message.textContent = `Could not open ${v.file}: ${err.message}`; }
  });
  row.append(open);
  return row;
}

const message = document.getElementById('message');
document.getElementById('note').textContent = NOTE;

async function show() {
  const key = new URLSearchParams(location.search).get('key');
  const row = key && await getText(key);
  if (!row || !row.previous) { message.textContent = 'No earlier text is stored for this address.'; return; }
  document.getElementById('versions').append(version('Earlier save', row.previous), version('Later save', row.current));
  const diff = diffTexts(row.previous, row.current);
  message.textContent = summaryLine(diff);
  renderRows(document.getElementById('rows'), diff, row.current);
}

show().catch(err => { message.textContent = `Could not read the stored texts: ${err.message}`; });
