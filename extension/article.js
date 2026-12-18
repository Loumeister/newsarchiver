/**
 * Article extraction shared by Reader Mode (reader.js) and the edit comparison (background.js).
 * A classic script, injected after vendor/readability/*.js; it only defines functions and touches nothing.
 */

/**
 * Remove from `copyRoot` (a copy of `liveRoot`'s subtree, same elements in the same order) what the live page does not
 * show, so Readability never sees text the page hides by its stylesheet. Also used on the copy of the h1 for the headline.
 * Scripts stay (Readability reads JSON-LD metadata from them, also from inside a hidden element, so those take the
 * hidden element's place, in page order: Readability uses the first). An element with `display: contents` has no box of
 * its own but its children do. Visibility is inherited and can be set back, so an element that is only
 * `visibility: hidden` loses its own text and its children are judged on their own. Text that is only clipped (overflow, clip-path) or covered by another element is not detected.
 */
function dropHidden(liveRoot, copyRoot) {
  const live = liveRoot.querySelectorAll('*'), copy = copyRoot.querySelectorAll('*');
  if (live.length !== copy.length) { console.warn('newsarchive: hidden text was not filtered, the page copy differs.'); return; }
  for (let i = live.length - 1; i >= 0; i--) {
    if (live[i].localName === 'script') continue;
    const style = getComputedStyle(live[i]);
    if (style.display !== 'contents' && !live[i].checkVisibility({ opacityProperty: true })) copy[i].replaceWith(...copy[i].querySelectorAll('script'));
    else if (style.visibility !== 'visible') for (const n of [...copy[i].childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove();
  }
}

/** The first element of `root` matching `selector` that the page shows (Reader Mode's header and the headline use it). */
function firstShown(root, selector) {
  return [...root.querySelectorAll(selector)].find(e => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
}

/**
 * The text of a shown element as the page writes it (innerText would apply text-transform), minus what the page hides,
 * with a space around each <br> and block child so words on two lines do not run together.
 */
function shownText(el) {
  const copy = el.cloneNode(true);
  const mirror = copy.querySelectorAll('*');
  el.querySelectorAll('*').forEach((child, i) => {
    if (child.localName === 'br' || !/^(inline|contents|none)/.test(getComputedStyle(child).display)) { mirror[i].before(' '); mirror[i].after(' '); }
  });
  dropHidden(el, copy);
  copy.querySelectorAll('script').forEach(s => s.remove());
  return copy.textContent.replace(/\s+/g, ' ').trim();
}

/**
 * The page's headline as shownText: of the h1 and h2 elements the page shows, the one most similar to `title`
 * (Readability's, which can be a stale og:title), so a masthead or logo h1 is passed over; with no similarity floor,
 * the first on a tie. The first shown h1 when there is no title.
 */
function pickHeadline(doc, title) {
  if (!title) { const h1 = firstShown(doc.body, 'h1'); return h1 ? shownText(h1) : ''; }
  // Readability's own measure, both ways, so a heading whose few words all occur in the title (a section label) does not score 1.
  const sim = (a, b) => Math.min(Readability.prototype._textSimilarity(a, b), Readability.prototype._textSimilarity(b, a));
  let best = '', score = -1;
  for (const el of doc.body.querySelectorAll('h1, h2')) {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const text = shownText(el), s = sim(title, text);
    if (s > score) { best = text; score = s; }
  }
  return best;
}

/**
 * Run Mozilla Readability on a clone of `doc`; null when, if gated, the page is not probably an article.
 * Throws when the libraries are missing or Readability fails, so a caller can tell that from "no article".
 */
function readabilityArticle(doc, { gated = true } = {}) {
  // Readability itself never says "no article" (it falls back to the whole body), so ask isProbablyReaderable first.
  if (typeof Readability !== 'function' || typeof isProbablyReaderable !== 'function') throw new Error('Readability is not loaded');
  const clone = doc.cloneNode(true);
  dropHidden(doc.body, clone.body);
  // Asked of the copy without scripts and styles (Readability drops those before it scores), so neither text the page
  // hides nor source code can make a page with little visible text count as an article.
  if (gated) {
    const probe = clone.cloneNode(true);
    probe.querySelectorAll('script, style').forEach(el => el.remove());
    if (!isProbablyReaderable(probe)) return null;
  }
  const art = new Readability(clone).parse();
  return art && art.content ? art : null;
}

/**
 * The text that is compared between saves: only from the gated result (a guess is never compared).
 * Paragraphs are the leaf blocks of Readability's content, as raw text (lib/textdiff.js normalizes them).
 * Captions, tables and embeds are not blocks of this kind, so they are not compared; neither is text directly inside
 * a block that also contains blocks (a list item with a nested list).
 * `headline` is the page's own headline as raw text (without text-transform; see pickHeadline), which Readability leaves
 * out of the content when it resembles the title. Throws when Readability cannot run (see readabilityArticle).
 * @returns {{ title: string, headline: string, byline: string|null, paragraphs: string[] }|null}
 */
function articleText(doc) {
  const art = readabilityArticle(doc);
  if (!art) return null;
  // Parsed into an inert document: nothing in it runs.
  const body = new DOMParser().parseFromString(art.content, 'text/html').body;
  const blocks = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre';
  const paragraphs = [...body.querySelectorAll(blocks)]
    .filter(el => !el.querySelector(blocks))
    .map(el => { el.querySelectorAll('br').forEach(br => br.replaceWith(' ')); return el.textContent; }); // a line break is a space
  const headline = pickHeadline(doc, art.title);
  return paragraphs.some(p => p.trim()) ? { title: art.title, headline, byline: art.byline || null, paragraphs } : null;
}
