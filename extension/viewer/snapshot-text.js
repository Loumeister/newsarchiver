import { parseMhtml, decodeCss, MAX_BYTES } from '../lib/mhtml.js';

/** Where the text of a saved file is read: a fixed width, since the file does not say how wide the tab was. */
export const WIDTH = 1280;

/** The longest page rebuilt from a file, in characters: a file of the largest size that is all images (a third longer
 * as data: addresses) fits; one that repeats a stylesheet or image many times over does not. */
const MAX_PAGE = 2 * MAX_BYTES;

/** The most @import rules a page's stylesheets may hold in all, each counted once per place it is used: far more than a
 * real page has, and few enough for Chrome to load them in a moment. */
const MAX_IMPORTS = 1000;

// The page cannot load anything but the data: addresses made here: no request of any kind leaves it, whatever the
// saved HTML or CSS says.
const CSP = "default-src 'none'; style-src 'unsafe-inline' data:; img-src data:; font-src data:";

const dataUri = (type, bytes) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return `data:${type};base64,${btoa(bin)}`;
};
const resolve = (href, base) => { try { return new URL(href, base).href; } catch { return href; } };
const unfaithful = (url, why) => new Error(`the stylesheet ${url} ${why}, so the page cannot be read faithfully (text it hides could show)`);

/**
 * The saved page as one self-contained HTML text. Each <link> and @import of a stylesheet stays where it is, with its
 * attributes and conditions, and only its address becomes a data: address of its part in the file, so Chrome itself
 * decides which stylesheets apply, as it did at save time; images that CSS and the page use become data: addresses.
 * Addresses in the page are read against its first <base href>, as Chrome reads them; in a stylesheet, against its own.
 * A stylesheet that is not in the file stops everything, also one Chrome would ignore: the page without it could show
 * text that it hides. A form of @import that is not rewritten here keeps its address, which the CSP blocks; the frame
 * is checked for that after it loads (checkStylesheets).
 * shortcut: url() and @import inside CSS comments or strings are rewritten too (harmless: only the CSS that is read
 * changes; one that is not in the file stops the reading like any other).
 * @returns {{ html: string, base: string, locations: Map<string, string> }} `base` is the page's base URL and
 *   `locations` gives the address in the file of each stylesheet data: address
 * @throws {Error} naming the missing stylesheet, or when the page would be over MAX_PAGE characters, its stylesheets
 *   would hold over MAX_IMPORTS @import rules, or it has text inside an element with a shadow root
 */
export function selfContainedHtml({ main, parts }) {
  const sheets = new Map(), images = new Map(), locations = new Map();
  // Each length is checked as it grows, so that nothing much over the limit is ever built.
  const within = length => {
    if (length > MAX_PAGE) throw new Error(`the page rebuilt from the file would be over ${MAX_PAGE / 1048576} MB (it uses a stylesheet or image many times, and each use is a copy), so it is not read`);
    return length;
  };

  // The data: address of the image at `href`, or null when the file has no image there.
  const image = (href, base) => {
    const target = resolve(href, base), part = parts.get(target);
    if (!part?.type.startsWith('image/')) return null;
    if (!images.has(target)) images.set(target, dataUri(part.type, part.bytes));
    return images.get(target);
  };
  // CSS text found at `base` with each @import pointing at its part and its url()s at the file's images, and the number
  // of @import rules in it and in the stylesheets it imports.
  const rewrite = (text, base, depth) => {
    if (depth > 5) throw new Error(`the stylesheet ${base} imports other stylesheets more than 5 levels deep`);
    let length = text.length, imports = 0;
    const css = text.replace(/(@import\s+)(?:url\(\s*(["']?)(.*?)\2\s*\)|(["'])(.*?)\4)|url\(\s*(["']?)(.*?)\6\s*\)/gi, (all, at, _q2, u1, _q4, u2, _q6, u3) => {
      let out = all; // anything else is blocked by the CSP
      if (u3 === undefined) {
        const child = sheet(u1 ?? u2, base, depth + 1);
        imports += 1 + child.imports;
        out = `${at}url("${child.uri}")`;
      } else {
        const uri = image(u3, base);
        if (uri) out = `url("${uri}")`;
      }
      length = within(length + out.length - all.length);
      return out;
    });
    return { css, imports };
  };
  // The data: address of the stylesheet at `href`, in UTF-8, and its number of @import rules (see rewrite), made once
  // for each address and depth (a page can import one stylesheet many times).
  const sheet = (href, base, depth) => {
    const target = resolve(href, base), key = `${depth} ${target}`, part = parts.get(target);
    if (sheets.has(key)) return sheets.get(key);
    if (!part) throw unfaithful(target, 'is not in the file');
    if (part.type !== 'text/css') throw new Error(`the stylesheet ${target} is ${part.type} in the file, not text/css`);
    const { css, imports } = rewrite(decodeCss(part.bytes, part.charset).replace(/^\uFEFF?@charset\s+"[^"]*"\s*;/, ''), target, depth);
    const uri = dataUri('text/css;charset=utf-8', new TextEncoder().encode(css));
    sheets.set(key, { uri, imports });
    locations.set(uri, target);
    return sheets.get(key);
  };
  let pageImports = 0;
  const countImports = n => {
    pageImports += n;
    if (pageImports > MAX_IMPORTS) throw new Error(`the page's stylesheets import other stylesheets more than ${MAX_IMPORTS} times in all (each use of a stylesheet counts), so it is not read`);
  };

  // At save time scripting was on, so a <noscript> held only text, never shown. DOMParser parses with scripting off,
  // where that text is markup that can even end up outside the element; <noframes> holds raw text either way, so it
  // stands in for <noscript> and is then removed. A page with its own <noframes> could end one early, so it is refused.
  const html = main.html.replace(/<(\/?)noscript(?=[\t\n\f\r />])/gi, '<$1noframes');
  if (html !== main.html && /<\/?noframes[\t\n\f\r />]/i.test(main.html)) throw new Error('the page has both <noscript> and <noframes>, so what it hides cannot be told apart safely');
  const doc = new DOMParser().parseFromString(html, 'text/html'); // inert: nothing in it loads or runs
  doc.querySelectorAll('noframes').forEach(n => n.remove());
  // Chrome saves each shadow root as an inert <template shadowmode> in its host. The shadow root decided which of the
  // host's own text showed, with styles the file may not hold (adoptedStyleSheets), so a host with text is refused, and
  // no template becomes a shadow root here; a template's own content is never read.
  for (const t of doc.querySelectorAll('template[shadowmode], template[shadowrootmode]')) {
    if (/\S/.test(t.parentElement.textContent)) throw new Error(`the page has text inside an element with a shadow root (<${t.parentElement.localName}>), which decided what of that text showed and is not kept in the file, so text it hides could show`);
  }
  const templates = [...doc.querySelectorAll('template')];
  for (const t of templates) {
    templates.push(...t.content.querySelectorAll('template'));
    t.removeAttribute('shadowmode');
    t.removeAttribute('shadowrootmode');
  }
  const baseElement = [...doc.querySelectorAll('base[href]')].find(b => b instanceof HTMLBaseElement);
  let base = main.location;
  try { if (baseElement) base = new URL(baseElement.getAttribute('href'), main.location).href; } catch { /* Chrome keeps the page's address */ }
  let length = main.html.length;
  for (const link of doc.querySelectorAll('link[rel]')) {
    if (/(^|\s)stylesheet(\s|$)/i.test(link.getAttribute('rel'))) {
      const { uri: href, imports: n } = sheet(link.getAttribute('href') || '', base, 0);
      countImports(n);
      length = within(length + href.length);
      link.setAttribute('href', href);
      link.removeAttribute('integrity'); // checked at save time against the bytes served, which the file does not hold
    } else link.remove();
  }
  for (const style of doc.querySelectorAll('style')) {
    const { css, imports: n } = rewrite(style.textContent, base, 0);
    countImports(n);
    length = within(length + css.length - style.textContent.length);
    style.textContent = css;
  }
  for (const img of doc.querySelectorAll('img[src]')) {
    const uri = image(img.getAttribute('src'), base);
    if (uri) {
      length = within(length + uri.length);
      img.setAttribute('src', uri);
    } else img.removeAttribute('src');
    img.removeAttribute('srcset');
  }
  doc.querySelectorAll('meta[http-equiv]').forEach(m => m.remove()); // the file's own refresh or policy; ours follows
  const meta = doc.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = CSP;
  doc.head.prepend(meta);
  return { html: (doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '') + doc.documentElement.outerHTML, base, locations };
}

/**
 * Throws, naming the stylesheet, unless every stylesheet that the page laid out in `doc` uses loaded from the file. Chrome
 * parsed the page, so it tells which ones those are, also for a form of <link> or @import that selfContainedHtml did not
 * rewrite: that one kept its address, the CSP blocked it, and Chrome laid the page out without it.
 * @param {Document} doc the frame's document, loaded
 * @param {string} base the page's base URL, against which its <style> elements import
 * @param {Map<string, string>} locations the address in the file of each stylesheet data: address
 */
function checkStylesheets(doc, base, locations) {
  const win = doc.defaultView;
  const name = (href, at) => locations.get(href) ?? resolve(href, at);
  for (const link of doc.querySelectorAll('link')) {
    const rel = (link.getAttribute('rel') || '').toLowerCase().split(/\s+/);
    const css = /^\s*(text\/css\s*(;.*)?)?$/i.test(link.getAttribute('type') || ''); // Chrome also loads "TEXT/CSS; charset=utf-8"
    if (link instanceof win.HTMLLinkElement && rel.includes('stylesheet') && !rel.includes('alternate') && !link.hasAttribute('disabled') && css && !link.sheet) {
      throw unfaithful(name(link.href, base), 'did not load from the file');
    }
  }
  // A stylesheet that did not load has rules that cannot be read; an @import without a stylesheet was not loaded,
  // which Chrome does only when its supports() condition is false.
  const walk = (sheet, at) => {
    let rules;
    try { rules = sheet.cssRules; } catch { throw unfaithful(at, 'did not load from the file'); }
    for (const rule of rules) {
      if (!(rule instanceof win.CSSImportRule)) continue;
      const url = name(rule.href, at);
      if (rule.styleSheet) walk(rule.styleSheet, url);
      else if (rule.supportsText === null || win.CSS.supports(rule.supportsText)) throw unfaithful(url, 'did not load from the file');
    }
  };
  for (const sheet of doc.styleSheets) walk(sheet, sheet.href === null ? base : name(sheet.href, base));
}

/**
 * The article text of a saved file, read with article.js as at save time. The page is laid out (off screen, not hidden,
 * so visibility can be asked) in a sandboxed frame with no script and no network.
 * @param {Uint8Array} bytes
 * @param {HTMLElement} host where the frame stays (replacing the one a previous call left), so it can be inspected
 * @returns {Promise<{ address: string, article: object|null }>} `article` is null when the page is not an article
 * @throws {Error} naming the cause when the file cannot be read faithfully; no frame is then left in `host`
 */
export async function readSnapshotText(bytes, host) {
  const mhtml = parseMhtml(bytes);
  const { html, base, locations } = selfContainedHtml(mhtml);
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin'); // no allow-scripts
  frame.style.cssText = `display: block; width: ${WIDTH}px; height: 720px; border: 0`; // the host keeps it off screen, laid out
  const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }));
  frame.srcdoc = html;
  host.replaceChildren(frame);
  await loaded;
  try {
    checkStylesheets(frame.contentDocument, base, locations);
  } catch (err) {
    frame.remove(); // its text is not what the page showed
    throw err;
  }
  return { address: mhtml.main.location, article: globalThis.articleText(frame.contentDocument) };
}
