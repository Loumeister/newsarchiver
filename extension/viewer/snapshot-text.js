import { parseMhtml, decodeCss } from '../lib/mhtml.js';

/** Where the text of a saved file is read: a fixed width, since the file does not say how wide the tab was. */
export const WIDTH = 1280;

// The page cannot load anything but the data: addresses made here: no request of any kind leaves it, whatever the
// saved HTML or CSS says.
const CSP = "default-src 'none'; style-src 'unsafe-inline' data:; img-src data:; font-src data:";

const dataUri = (type, bytes) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return `data:${type};base64,${btoa(bin)}`;
};

/**
 * The saved page as one self-contained HTML text. Each <link> and @import of a stylesheet stays where it is, with its
 * attributes and conditions, and only its address becomes a data: address of its part in the file, so Chrome itself
 * decides which stylesheets apply, as it did at save time; images that CSS and the page use become data: addresses.
 * A stylesheet that is not in the file stops everything, also one Chrome would ignore: the page without it could show
 * text that it hides.
 * shortcut: url() and @import inside CSS comments or strings are rewritten too (harmless: only the CSS that is read
 * changes; one that is not in the file stops the reading like any other).
 * @throws {Error} naming the missing stylesheet
 */
export function selfContainedHtml({ main, parts }) {
  const missing = url => new Error(`the stylesheet ${url} is not in the file, so the page cannot be read faithfully (text it hides could show)`);
  const resolve = (href, base) => { try { return new URL(href, base).href; } catch { return href; } };

  // CSS text found at `base` with each @import pointing at its part and its url()s at the file's images.
  const rewrite = (text, base, depth) => {
    if (depth > 5) throw new Error(`the stylesheet ${base} imports other stylesheets more than 5 levels deep`);
    return text.replace(/(@import\s+)(?:url\(\s*(["']?)(.*?)\2\s*\)|(["'])(.*?)\4)|url\(\s*(["']?)(.*?)\6\s*\)/gi, (all, at, _q2, u1, _q4, u2, _q6, u3) => {
      if (u3 !== undefined) {
        const image = parts.get(resolve(u3, base));
        return image && image.type.startsWith('image/') ? `url("${dataUri(image.type, image.bytes)}")` : all; // anything else is blocked by the CSP
      }
      return `${at}url("${sheet(u1 ?? u2, base, depth + 1)}")`;
    });
  };
  // The data: address of the stylesheet at `href`, in UTF-8.
  const sheet = (href, base, depth) => {
    const target = resolve(href, base), part = parts.get(target);
    if (!part) throw missing(target);
    if (part.type !== 'text/css') throw new Error(`the stylesheet ${target} is ${part.type} in the file, not text/css`);
    const css = rewrite(decodeCss(part.bytes, part.charset).replace(/^\uFEFF?@charset\s+"[^"]*"\s*;/, ''), target, depth);
    return dataUri('text/css;charset=utf-8', new TextEncoder().encode(css));
  };

  // At save time scripting was on, so a <noscript> held only text, never shown. DOMParser parses with scripting off,
  // where that text is markup that can even end up outside the element; <noframes> holds raw text either way, so it
  // stands in for <noscript> and is then removed. A page with its own <noframes> could end one early, so it is refused.
  const html = main.html.replace(/<(\/?)noscript(?=[\t\n\f\r />])/gi, '<$1noframes');
  if (html !== main.html && /<\/?noframes[\t\n\f\r />]/i.test(main.html)) throw new Error('the page has both <noscript> and <noframes>, so what it hides cannot be told apart safely');
  const doc = new DOMParser().parseFromString(html, 'text/html'); // inert: nothing in it loads or runs
  doc.querySelectorAll('noframes').forEach(n => n.remove());
  for (const link of doc.querySelectorAll('link[rel]')) {
    if (/(^|\s)stylesheet(\s|$)/i.test(link.getAttribute('rel'))) {
      link.setAttribute('href', sheet(link.getAttribute('href') || '', main.location, 0));
      link.removeAttribute('integrity'); // checked at save time against the bytes served, which the file does not hold
    } else link.remove();
  }
  for (const style of doc.querySelectorAll('style')) style.textContent = rewrite(style.textContent, main.location, 0);
  for (const img of doc.querySelectorAll('img[src]')) {
    const image = parts.get(resolve(img.getAttribute('src'), main.location));
    if (image && image.type.startsWith('image/')) img.setAttribute('src', dataUri(image.type, image.bytes)); else img.removeAttribute('src');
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
