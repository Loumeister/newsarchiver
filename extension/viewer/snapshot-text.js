import { parseMhtml, decodeCss } from '../lib/mhtml.js';

/** Where the text of a saved file is read: a fixed width, since the file does not say how wide the tab was. */
export const WIDTH = 1280;

// The page cannot load anything: no request of any kind leaves it, whatever the saved HTML or CSS says.
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

const dataUri = part => {
  let bin = '';
  for (let i = 0; i < part.bytes.length; i += 8192) bin += String.fromCharCode.apply(null, part.bytes.subarray(i, i + 8192));
  return `data:${part.type};base64,${btoa(bin)}`;
};

/**
 * The saved page as one self-contained HTML text: each stylesheet it links or imports is put in place from the file
 * (and images that CSS and the page use become data: addresses), so the page looks as it did when saved.
 * A stylesheet that is not in the file stops everything: the page without it could show text that it hides.
 * shortcut: a media/supports/layer condition after @import is applied as @media only for a plain media list; url()
 * and @import inside CSS comments or strings are rewritten too (harmless: only the CSS that is read changes).
 * @throws {Error} naming the missing stylesheet
 */
export function selfContainedHtml({ main, parts }) {
  const missing = url => new Error(`the stylesheet ${url} is not in the file, so the page cannot be read faithfully (text it hides could show)`);
  const resolve = (href, base) => { try { return new URL(href, base).href; } catch { return href; } };

  // CSS text found at `base` with its imports put in place and its url()s pointing at the file's images.
  const rewrite = (text, base, depth) => {
    if (depth > 5) throw new Error(`the stylesheet ${base} imports other stylesheets more than 5 levels deep`);
    return text.replace(/@import\s+(?:url\(\s*(["']?)(.*?)\1\s*\)|(["'])(.*?)\3)\s*([^;]*);|url\(\s*(["']?)(.*?)\6\s*\)/gi, (all, _q, u1, _q3, u2, media, _q6, u3) => {
      if (u3 !== undefined) {
        const image = parts.get(resolve(u3, base));
        return image && image.type.startsWith('image/') ? `url("${dataUri(image)}")` : all; // anything else is blocked by the CSP
      }
      const inner = sheet(u1 ?? u2, base, depth + 1);
      return media.trim() && !/layer|supports/i.test(media) ? `@media ${media.trim()} {\n${inner}\n}` : inner;
    });
  };
  const sheet = (href, base, depth) => {
    const target = resolve(href, base), part = parts.get(target);
    if (!part) throw missing(target);
    return rewrite(decodeCss(part.bytes, part.charset).replace(/^\uFEFF?@charset\s+"[^"]*"\s*;/, ''), target, depth);
  };

  const doc = new DOMParser().parseFromString(main.html, 'text/html'); // inert: nothing in it loads or runs
  for (const link of doc.querySelectorAll('link[rel]')) {
    if (/(^|\s)stylesheet(\s|$)/i.test(link.getAttribute('rel'))) {
      const style = doc.createElement('style');
      style.textContent = sheet(link.getAttribute('href') || '', main.location, 0);
      if (link.media) style.media = link.media;
      link.replaceWith(style);
    } else link.remove();
  }
  for (const style of doc.querySelectorAll('style')) style.textContent = rewrite(style.textContent, main.location, 0);
  for (const img of doc.querySelectorAll('img[src]')) {
    const image = parts.get(resolve(img.getAttribute('src'), main.location));
    if (image && image.type.startsWith('image/')) img.setAttribute('src', dataUri(image)); else img.removeAttribute('src');
    img.removeAttribute('srcset');
  }
  doc.querySelectorAll('meta[http-equiv]').forEach(m => m.remove()); // the file's own refresh or policy; ours follows
  const meta = doc.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = CSP;
  doc.head.prepend(meta);
  return (doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '') + doc.documentElement.outerHTML;
}

/**
 * The article text of a saved file, read with article.js as at save time. The page is laid out (off screen, not hidden,
 * so visibility can be asked) in a sandboxed frame with no script and no network.
 * @param {Uint8Array} bytes
 * @param {HTMLElement} host where the frame stays (replacing the one a previous call left), so it can be inspected
 * @returns {Promise<{ address: string, article: object|null }>} `article` is null when the page is not an article
 */
export async function readSnapshotText(bytes, host) {
  const mhtml = parseMhtml(bytes);
  const srcdoc = selfContainedHtml(mhtml);
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin'); // no allow-scripts
  frame.style.cssText = `display: block; width: ${WIDTH}px; height: 720px; border: 0`; // the host keeps it off screen, laid out
  const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }));
  frame.srcdoc = srcdoc;
  host.replaceChildren(frame);
  await loaded;
  return { address: mhtml.main.location, article: globalThis.articleText(frame.contentDocument) };
}
