import { normalizeParagraphs } from '../lib/textdiff.js';

/** What a comparison is, shown on every page that compares texts. */
export const NOTE = 'Compares extracted article text only, not the saved files: the .mhtml and .tsr files are the evidence, this comparison is not.';

// Everything from the texts is put on the page with textContent, never as HTML.
export const el = (tag, className, text) => {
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

/** The summary line of a diffTexts result. */
export function summaryLine(diff) {
  return diff.paragraphs ? `${diff.paragraphs} paragraph${diff.paragraphs === 1 ? '' : 's'} changed, +${diff.added}/-${diff.removed} words.` : 'No change in the extracted article text.';
}

/**
 * Fill `container` with the rows of a diffTexts result. `later` is `{ title, headline }` of the later text: the title
 * and the page's h1 are the first compared paragraphs; unchanged, they are shown as headings, not as body text.
 */
export function renderRows(container, diff, later) {
  const headings = normalizeParagraphs([later.title || '', later.headline || '']);
  for (const r of diff.rows) {
    if (r.kind === 'same') container.append(el('p', diff.rows.indexOf(r) < headings.length && headings.includes(r.text) ? 'headline' : 'same', r.text));
    else if (r.kind === 'changed') {
      const box = el('div', 'para changed');
      box.append(runs(r.old, 'del'), runs(r.new, 'ins'));
      container.append(box);
    } else {
      const box = el('div', `para ${r.moved ? 'moved' : r.kind}`);
      const p = el('p');
      if (r.moved) box.append(el('span', 'moved-label', r.kind === 'removed' ? 'Moved from here' : 'Moved to here'));
      p.append(r.moved ? r.text : el(r.kind === 'removed' ? 'del' : 'ins', '', r.text));
      box.append(p);
      container.append(box);
    }
  }
}
