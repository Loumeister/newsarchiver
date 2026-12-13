import { getText } from '../lib/storage.js';
import { diffParagraphs, normalizeParagraphs } from '../lib/textdiff.js';

// Everything from the stored texts is put on the page with textContent, never as HTML.
const el = (tag, className, text) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** Word runs of one version: changed runs in `mark` (del or ins), the rest as plain text. */
function runs(list, mark) {
  const p = el('p', mark === 'del' ? 'old' : 'new');
  list.forEach((r, i) => {
    if (i) p.append(' ');
    p.append(r.changed ? el(mark, '', r.text) : r.text);
  });
  return p;
}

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

async function show() {
  const key = new URLSearchParams(location.search).get('key');
  const row = key && await getText(key);
  if (!row || !row.previous) { message.textContent = 'No earlier text is stored for this address.'; return; }
  document.getElementById('versions').append(version('Earlier save', row.previous), version('Later save', row.current));
  const diff = diffParagraphs(row.previous.paragraphs, row.current.paragraphs);
  message.textContent = diff.paragraphs ? `${diff.paragraphs} paragraph${diff.paragraphs === 1 ? '' : 's'} changed, +${diff.added}/-${diff.removed} words.` : 'No change in the extracted article text.';
  // The title and the page's h1 are the first compared paragraphs (background.js); unchanged, they are shown as headings, not as body text.
  const headings = normalizeParagraphs([row.current.title || '', row.current.headline || '']);
  const rows = document.getElementById('rows');
  for (const r of diff.rows) {
    if (r.kind === 'same') rows.append(el('p', diff.rows.indexOf(r) < headings.length && headings.includes(r.text) ? 'headline' : 'same', r.text));
    else if (r.kind === 'changed') {
      const box = el('div', 'para changed');
      box.append(runs(r.old, 'del'), runs(r.new, 'ins'));
      rows.append(box);
    } else {
      const box = el('div', `para ${r.moved ? 'moved' : r.kind}`);
      const p = el('p');
      if (r.moved) box.append(el('span', 'moved-label', r.kind === 'removed' ? 'Moved from here' : 'Moved to here'));
      p.append(r.moved ? r.text : el(r.kind === 'removed' ? 'del' : 'ins', '', r.text));
      box.append(p);
      rows.append(box);
    }
  }
}

show().catch(err => { message.textContent = `Could not read the stored texts: ${err.message}`; });
