/**
 * Article extraction shared by Reader Mode (reader.js) and the edit comparison (background.js).
 * A classic script, injected after vendor/readability/*.js; it only defines functions and touches nothing.
 */

/**
 * Remove from `clone` (a clone of `doc`) every element the live page does not show, so Readability never sees text
 * the page hides by its stylesheet. An element with `display: contents` has no box of its own but its children do.
 * Text that is only clipped (overflow, clip-path) or covered by another element is not detected.
 */
function dropHidden(doc, clone) {
  const live = doc.body.querySelectorAll('*'), copy = clone.body.querySelectorAll('*');
  if (live.length !== copy.length) { console.warn('newsarchive: hidden text was not filtered, the page copy differs.'); return; }
  for (let i = live.length - 1; i >= 0; i--) {
    if (!live[i].checkVisibility({ opacityProperty: true, visibilityProperty: true }) && getComputedStyle(live[i]).display !== 'contents') copy[i].remove();
  }
}

/**
 * Run Mozilla Readability on a clone of `doc`; null when the libraries fail or, if gated,
 * the page is not probably an article.
 */
function readabilityArticle(doc, { gated = true } = {}) {
  // Readability itself never says "no article" (it falls back to the whole body), so ask isProbablyReaderable first.
  if (typeof Readability !== 'function' || typeof isProbablyReaderable !== 'function') {
    console.warn('newsarchive: Readability is not loaded.');
    return null;
  }
  try {
    const clone = doc.cloneNode(true);
    dropHidden(doc, clone);
    // Asked of the copy, so text the page hides cannot make a page with little visible text count as an article.
    if (gated && !isProbablyReaderable(clone)) return null;
    const art = new Readability(clone).parse();
    return art && art.content ? art : null;
  } catch (e) {
    console.warn('newsarchive: Readability failed.', e);
    return null;
  }
}

/**
 * The text that is compared between saves: only from the gated result (a guess is never compared).
 * Paragraphs are the leaf blocks of Readability's content, as raw text (lib/textdiff.js normalizes them).
 * Captions, tables and embeds are not blocks of this kind, so they are not compared; neither is text directly inside
 * a block that also contains blocks (a list item with a nested list).
 * @returns {{ title: string, byline: string|null, paragraphs: string[] }|null}
 */
function articleText(doc) {
  const art = readabilityArticle(doc);
  if (!art) return null;
  // Parsed into an inert document: nothing in it runs.
  const body = new DOMParser().parseFromString(art.content, 'text/html').body;
  const blocks = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre';
  const paragraphs = [...body.querySelectorAll(blocks)]
    .filter(el => !el.querySelector(blocks))
    .map(el => el.textContent);
  return paragraphs.some(p => p.trim()) ? { title: art.title, byline: art.byline || null, paragraphs } : null;
}
