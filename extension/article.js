/**
 * Article extraction shared by Reader Mode (reader.js) and the edit comparison (background.js).
 * A classic script, injected after vendor/readability/*.js; it only defines functions and touches nothing.
 */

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
    if (gated && !isProbablyReaderable(doc)) return null;
    const art = new Readability(doc.cloneNode(true)).parse();
    return art && art.content ? art : null;
  } catch (e) {
    console.warn('newsarchive: Readability failed.', e);
    return null;
  }
}

/**
 * The text that is compared between saves: only from the gated result (a guess is never compared).
 * Paragraphs are the leaf blocks of Readability's content, as raw text (lib/textdiff.js normalizes them).
 * Captions, tables and embeds are not blocks of this kind, so they are not compared.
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
