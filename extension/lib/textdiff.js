/**
 * Comparison of the article text of two saves of the same address. Pure: no imports, no storage, no DOM
 * (the Jest tests load this file with `export` removed).
 */

const TRACKING = /^(utm_|fbclid$|gclid$)/i;

/** The key under which texts of one address are kept: the address without #fragment and tracking parameters. */
export function urlKey(url) {
  const u = new URL(url);
  u.hash = '';
  u.search = new URLSearchParams([...u.searchParams].filter(([k]) => !TRACKING.test(k))).toString();
  return u.href;
}

/** The paragraphs as compared: NFC, whitespace collapsed, empty ones dropped; digits, case and punctuation kept. */
export function normalizeParagraphs(paragraphs) {
  return paragraphs.map(p => p.normalize('NFC').replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** SHA-256 (lowercase hex) of the paragraphs. */
export async function textHash(paragraphs) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(paragraphs.join('\n'))));
  return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
}

/** Index pairs [i, j] with a[i] === b[j], in order, as many as possible (longest common subsequence). */
function align(a, b) {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const pairs = Array.from({ length: s }, (_, i) => [i, i]);
  const n = ea - s, m = eb - s, w = m + 1;
  // shortcut: past 4M cells the middle is not aligned (shown as removed and added); use Myers' diff if that bites.
  if (n && m && n * m <= 4e6) {
    const t = new Uint32Array((n + 1) * w); // t[i * w + j]: longest common subsequence of a[s + i ..] and b[s + j ..]
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        t[i * w + j] = a[s + i] === b[s + j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
      }
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[s + i] === b[s + j]) { pairs.push([s + i, s + j]); i++; j++; }
      else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++;
      else j++;
    }
  }
  for (let k = 0; k < a.length - ea; k++) pairs.push([ea + k, eb + k]);
  return pairs;
}

const wordCount = text => text.split(' ').length;

/** Word diff of two paragraphs: each side as runs `{ text, changed }`, the counts, and whether they are alike. */
function diffWords(a, b) {
  const x = a.split(' '), y = b.split(' ');
  const same = align(x, y);
  const keepX = new Set(same.map(p => p[0])), keepY = new Set(same.map(p => p[1]));
  const runs = (words, keep) => words.reduce((out, text, i) => {
    const changed = !keep.has(i), last = out[out.length - 1];
    if (last && last.changed === changed) last.text += ' ' + text;
    else out.push({ text, changed });
    return out;
  }, []);
  const changedWords = [...x.filter((_, i) => !keepX.has(i)), ...y.filter((_, j) => !keepY.has(j))];
  return {
    old: runs(x, keepX), new: runs(y, keepY),
    removed: x.length - same.length, added: y.length - same.length,
    numbersOnly: changedWords.every(t => /\d/.test(t)),
    alike: same.length >= Math.max(x.length, y.length) / 2, // else two different paragraphs, not an edited one
  };
}

/**
 * Compare two lists of paragraphs.
 * rows: `{ kind: 'same'|'removed'|'added', text, moved? }` or `{ kind: 'changed', old, new, removed, added, numbersOnly }`
 * (old and new are the word runs of the two versions). A paragraph that only moved is a removed and an added row
 * with `moved: true`; its words are not counted. Changes of numbers are counted in `numbers` and also in the rest.
 * differentView: the new text is under half or over twice the old length, so probably a paywall, login or cookie
 * view, not an edit.
 */
export function diffParagraphs(oldParagraphs, newParagraphs) {
  const rows = [];
  // Between two matches: each old paragraph is paired with the first later new one that is alike (an edit); the rest
  // are removed or added, so a paragraph inserted above an edited one does not turn the edit into a removal and an addition.
  // shortcut: only the next 20 new paragraphs are tried, so a long unlike block stays linear; raise it if inserts above an edit exceed that.
  const gap = (olds, news) => {
    const added = text => ({ kind: 'added', text });
    let j = 0;
    for (const old of olds) {
      let k = j, w;
      for (; k < news.length && k < j + 20; k++) if ((w = diffWords(old, news[k])).alike) break;
      if (k === news.length || k === j + 20) { rows.push({ kind: 'removed', text: old }); continue; }
      rows.push(...news.slice(j, k).map(added), { kind: 'changed', old: w.old, new: w.new, removed: w.removed, added: w.added, numbersOnly: w.numbersOnly });
      j = k + 1;
    }
    rows.push(...news.slice(j).map(added));
  };
  let io = 0, jn = 0;
  for (const [i, j] of [...align(oldParagraphs, newParagraphs), [oldParagraphs.length, newParagraphs.length]]) {
    gap(oldParagraphs.slice(io, i), newParagraphs.slice(jn, j));
    if (i < oldParagraphs.length) rows.push({ kind: 'same', text: oldParagraphs[i] });
    io = i + 1; jn = j + 1;
  }
  const removedRows = rows.filter(r => r.kind === 'removed');
  for (const a of rows.filter(r => r.kind === 'added')) {
    const r = removedRows.find(x => !x.moved && x.text === a.text);
    if (r) r.moved = a.moved = true;
  }

  const sum = { paragraphs: 0, added: 0, removed: 0, numbers: 0 };
  for (const r of rows) {
    if (r.kind === 'same' || (r.kind === 'removed' && r.moved)) continue;
    sum.paragraphs++;
    if (r.kind === 'changed') { sum.added += r.added; sum.removed += r.removed; sum.numbers += r.numbersOnly ? 1 : 0; }
    else if (!r.moved) sum[r.kind] += wordCount(r.text);
  }
  const length = p => p.join(' ').length;
  const ratio = length(newParagraphs) / length(oldParagraphs);
  return { rows, ...sum, differentView: ratio < 0.5 || ratio > 2 };
}

/**
 * When two headline lines (title, h1, or a copy of them in the body) are the same: letter case and spacing do not count,
 * since Readability's styleless copy of an h1 can run its lines together.
 */
export function headlineKey(s) {
  return (s || '').toLowerCase().replace(/\s+/g, '');
}

/**
 * The paragraphs that are compared for an article `{ title, headline, paragraphs }` (see article.js): the title and the
 * page's own h1 first, once each by headlineKey, a copy of them in the body dropped, everything normalized.
 * null when nothing is left.
 */
export function comparedText(article) {
  if (!article) return null;
  const heads = normalizeParagraphs([article.title || '', article.headline || '']).filter((h, i, all) => all.findIndex(x => headlineKey(x) === headlineKey(h)) === i);
  const paragraphs = heads.concat(normalizeParagraphs(article.paragraphs).filter(p => !heads.some(h => headlineKey(h) === headlineKey(p))));
  return paragraphs.length ? paragraphs : null;
}

/**
 * diffParagraphs of two stored texts (`{ title, headline, paragraphs }`). A save whose h1 equalled its title has one
 * line for both. Against a save whose h1 now differs, that line is used twice (placed where the other save has its h1),
 * so the edited h1 is paired with it and shown as a word diff, not as an added line.
 */
export function diffTexts(a, b) {
  const norm = s => normalizeParagraphs([s || ''])[0];
  const widen = (x, y) => {
    const at = y.paragraphs.indexOf(norm(y.headline)); // where y has its h1 (-1: none, or not as the page wrote it)
    if (at < 1 || !headlineKey(x.title)) return x.paragraphs;
    if (headlineKey(x.headline) !== headlineKey(x.title) || headlineKey(y.headline) === headlineKey(y.title)) return x.paragraphs; // x's h1 was its title, y's is not
    if (headlineKey(x.paragraphs[0]) !== headlineKey(x.title)) return x.paragraphs; // x's first line is that title
    if (x.paragraphs.indexOf(norm(x.headline)) > 0) return x.paragraphs; // and x does not already hold its h1 as a line of its own
    return [...x.paragraphs.slice(0, at), norm(x.headline), ...x.paragraphs.slice(at)]; // the h1 as written, which may differ from the title in case
  };
  return diffParagraphs(widen(a, b), widen(b, a));
}
