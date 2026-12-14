import { parseMhtml, decodeCss, MAX_BYTES } from '../lib/mhtml.js';

/** Where the text of a saved file is read: a fixed width, since the file does not say how wide the tab was. */
export const WIDTH = 1280;

/** The longest page rebuilt from a file, in characters: a file of the largest size that is all stylesheets (a third
 * longer as data: addresses) fits; one that imports a stylesheet many times over does not. */
const MAX_PAGE = 2 * MAX_BYTES;

/** The most @import rules a page's stylesheets may hold in all, each counted once per place it is used: far more than a
 * real page has, and few enough for Chrome to load them in a moment. */
const MAX_IMPORTS = 1000;

// The page cannot load anything but the stylesheets made data: addresses here: no request of any kind leaves it,
// whatever the saved HTML or CSS says. Images are not loaded: the frame is read for its text, and no image decides
// what shows.
const CSP = "default-src 'none'; style-src 'unsafe-inline' data:";

const dataUri = (type, bytes) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return `data:${type};base64,${btoa(bin)}`;
};
const resolve = (href, base) => { try { return new URL(href, base).href; } catch { return href; } };
// The rel of a stylesheet <link>: selfContainedHtml and readSnapshotText find the same stylesheet links with it.
const STYLESHEET = /(^|\s)stylesheet(\s|$)/i;
// A data: address can be long: its start names it well enough.
const unfaithful = (url, why) => new Error(`the stylesheet ${url.startsWith('data:') && url.length > 60 ? `${url.slice(0, 60)}…` : url} ${why}, so the page cannot be read faithfully (text it hides could show)`);
/** The address that the @import rules of the stylesheet at `at` are read against. A cid: part is a <style> element (or a
 * stylesheet an extension added) that Chrome saved as a part; it keeps its addresses as written, read against the page's. */
const importBase = (at, base) => (at.startsWith('cid:') ? base : at);
/** The text of the stylesheet at data: address `url`, decoded as Chrome decodes it, for counting its @import rules. */
const dataText = url => {
  const comma = url.indexOf(',');
  const meta = url.slice(5, comma < 0 ? url.length : comma);
  let bin = url.slice(comma + 1).replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  if (/;[ \t]*base64[ \t]*$/i.test(meta)) {
    try { bin = atob(bin.replace(/[ \t\n\r\f]/g, '')); } catch { throw new Error('the page has a data: stylesheet that is not valid base64, so it is not read'); }
  }
  return decodeCss(Uint8Array.from(bin, c => c.charCodeAt(0)), /;\s*charset=([^;]*)/i.exec(meta)?.[1]);
};
const tooManyImports = () => new Error(`the page's stylesheets import other stylesheets more than ${MAX_IMPORTS} times in all (each use of a stylesheet counts), so it is not read`);
/** How many @import rules Chrome could read in `text`, at most: each "@import" and each "@\" (an at-keyword written
 * with an escape), wherever they are. Chrome tries every one, also those the rewrite does not find, before the file is
 * refused (checkStylesheets), so this bound keeps a file of thousands from holding up the page. */
const importsIn = text => {
  let n = 0;
  for (const _ of text.matchAll(/@(?:import|\\)/gi)) if (++n > MAX_IMPORTS) throw tooManyImports();
  return n;
};

// CSS as Chrome tokenizes it (CSS Syntax 3), as far as addresses need it. An escape is a backslash with up to six hex
// digits and one whitespace, or with any other character (in a string, a newline after it continues the string).
const WS = String.raw`[ \t\n\r\f]`;
const ESCAPE = String.raw`\\(?:[0-9a-f]{1,6}(?:\r\n|${WS})?|\r\n|[^]|$)`;
// A string in group `${q}Quote`: it ends at that quote (`${q}Close`), before a newline (a bad string) or at the end.
const string = q => String.raw`(?<${q}Quote>["'])(?<${q}Text>(?:(?!\k<${q}Quote>)[^\\\n\r\f]|${ESCAPE})*)(?<${q}Close>\k<${q}Quote>)?`;
const CSS_SCAN = new RegExp([
  String.raw`/\*[^]*?(?:\*/|$)`, // a comment, also one never closed
  ESCAPE, // in code, so that an escaped quote does not start a string
  String.raw`(?<at>@import${WS}+)?(?:${string('str')}` // a string, after @import or not
    // url( that starts a name (not after a name character, an escape, # or @): with a string, or a url token, bad or not
    + String.raw`|(?<![\w\x00\x80-\uffff\\#@-]|\\[0-9a-f]{1,6}(?:\r\n|${WS}))url\((?:${WS}*${string('fn')}(?<fnParen>${WS}*\))?`
    + String.raw`|(?!${WS}*["'])(?<bare>(?:[^)\\]|\\[^]|\\$)*)(?<bareParen>\)?)))`,
].join('|'), 'gi');
// A url token that is not a bad url: its address, between optional whitespace.
const BARE_URL = /^[ \t\n\r\f]*([^"'()\\ \t\n\r\f\x00-\x08\x0b\x0e-\x1f\x7f]*)[ \t\n\r\f]*$/;

/**
 * `css` with the address of each @import in it replaced by `replace(address)`, or kept when that returns null; every
 * other url() (an image, an @namespace, a custom property or a style() query) stays as it is. The text is scanned left
 * to right as Chrome tokenizes it: comments (also one never closed), strings (also one that a newline ends), url tokens
 * and escapes are passed over unchanged, so nothing that Chrome reads inside a string or a comment, such as an attribute
 * selector, is ever rewritten. An @import the scan does not recognise keeps its address, which the CSP blocks, so
 * checkStylesheets refuses the file. That is the case for an @import with no whitespace before its address, a url( after
 * an escape or inside a longer name, a url() with more than its address or a bad url, and an address written with an
 * escape.
 */
export function rewriteAddresses(css, replace) {
  let out = '', done = 0;
  for (const { 0: all, index, groups: g } of css.matchAll(CSS_SCAN)) {
    if (!g.at) continue;
    let address = null;
    if (g.fnQuote) { if (g.fnClose && g.fnParen) address = g.fnText; }
    else if (g.bare !== undefined) { if (g.bareParen) address = BARE_URL.exec(g.bare)?.[1] ?? null; }
    else if (g.strClose) address = g.strText;
    const uri = address === null || address.includes('\\') ? null : replace(address);
    if (uri) {
      out += css.slice(done, index) + `${g.at}url("${uri}")`;
      done = index + all.length;
    }
  }
  return out + css.slice(done);
}

/**
 * The saved page as one self-contained HTML text. Each <link> and @import of a stylesheet stays where it is in the file,
 * with its attributes and conditions, and only its address becomes a data: address of its part in the file, so Chrome
 * itself decides which stylesheets apply, as it did at save time; one that already has a data: address keeps it, as
 * Chrome read it from the page then. Chrome's file does not keep every stylesheet in its place, though: it writes each
 * <style> element (and each stylesheet an extension added) as a <link> to a cid: part at the top of <head>, before the
 * page's own <link>s. So `moved` is the same page with those cid: links moved, in their order, to just after the last
 * other stylesheet <link>, for readSnapshotText to read the page in both orders. Images keep their saved addresses,
 * which the CSP blocks. Addresses in the page are read against its first <base href>, as Chrome reads them; in a
 * stylesheet, against its own (in a cid: part, against the page's). A stylesheet that is not in the file stops
 * everything, also one Chrome would ignore: the page without it could show text that it hides. Addresses in CSS are
 * found as Chrome reads them (rewriteAddresses); a form of @import that is not rewritten keeps its address, which the
 * CSP blocks, and the frame is checked for that after it loads (checkStylesheets).
 * @returns {{ html: string, moved: string|null, base: string, locations: Map<string, string>, cidAt: number[], linkCount: number }}
 *   `moved` is null when the page has no cid: stylesheet link or no other one; `base` is the page's base URL,
 *   `locations` gives the address in the file of each stylesheet data: address, `cidAt` the place of each cid: link
 *   among the stylesheet links of `html` (two stylesheets can have one data: address, so that does not tell them apart)
 *   and `linkCount` the number of those links
 * @throws {Error} naming the missing stylesheet, or when the page would be over MAX_PAGE characters, its HTML or its
 *   stylesheets hold over MAX_IMPORTS @import rules, or it has text inside an element with a shadow root
 */
export function selfContainedHtml({ main, parts }) {
  // shortcut: what is still changed can change what selectors match in a hand-edited page (a stylesheet link's href
  // and integrity, another link's href and imagesrcset, the text of a <noscript>, the inserted CSP meta, a removed
  // meta http-equiv, the template attributes, and an @import address that rewriteAddresses finds where Chrome reads a
  // string, after a url( written with an escape), revisit if a page saved by the extension is ever read differently
  // because of it.
  const sheets = new Map(), locations = new Map();
  // Each length is checked as it grows, so that nothing much over the limit is ever built.
  const within = length => {
    if (length > MAX_PAGE) throw new Error(`the page rebuilt from the file would be over ${MAX_PAGE / 1048576} MB (it uses a stylesheet many times, and each use is a copy), so it is not read`);
    return length;
  };

  // CSS text whose @import addresses are read against `at`, with each @import pointing at its part, and the most @import
  // rules Chrome could read in it and in the stylesheets it imports (importsIn).
  const rewrite = (text, at, depth) => {
    if (depth > 5) throw new Error(`the stylesheet ${at} imports other stylesheets more than 5 levels deep`);
    let length = text.length, imports = importsIn(text);
    const css = rewriteAddresses(text, href => {
      const child = sheet(href, at, depth + 1);
      imports += child.imports;
      length = within(length + (child.uri?.length ?? 0));
      return child.uri;
    });
    return { css, imports };
  };
  // The data: address of the stylesheet at `href`, in UTF-8, and the most @import rules Chrome could read in it (see
  // rewrite), made once for each address and depth (a page can import one stylesheet many times). A stylesheet at a
  // data: address has no part: its address is kept (uri null), and Chrome reads it, as at save time.
  const sheet = (href, at, depth) => {
    const target = resolve(href, at), key = `${depth} ${target}`, part = parts.get(target);
    if (sheets.has(key)) return sheets.get(key);
    if (target.startsWith('data:')) return { uri: null, imports: importsIn(dataText(target)) };
    if (!part) throw unfaithful(target, 'is not in the file');
    if (part.type !== 'text/css') throw new Error(`the stylesheet ${target} is ${part.type} in the file, not text/css`);
    const { css, imports } = rewrite(decodeCss(part.bytes, part.charset).replace(/^\uFEFF?@charset\s+"[^"]*"\s*;/, ''), importBase(target, base), depth);
    const uri = dataUri('text/css;charset=utf-8', new TextEncoder().encode(css));
    sheets.set(key, { uri, imports });
    locations.set(uri, target);
    return sheets.get(key);
  };
  let pageImports = 0;
  const countImports = n => {
    pageImports += n;
    if (pageImports > MAX_IMPORTS) throw tooManyImports();
  };
  // Chrome parses a <style> with very many @import rules slowly, also in the inert parse below, so they are counted
  // in the text first.
  importsIn(main.html);

  // At save time scripting was on, so a <noscript> held only text, never shown. DOMParser parses with scripting off,
  // where that text is markup that can even end up outside the element; <noframes> holds raw text either way, so it
  // stands in for <noscript> and then becomes an empty <noscript> in its place. A page with its own <noframes> could
  // end one early, so it is refused.
  const html = main.html.replace(/<(\/?)noscript(?=[\t\n\f\r />])/gi, '<$1noframes');
  if (html !== main.html && /<\/?noframes[\t\n\f\r />]/i.test(main.html)) throw new Error('the page has both <noscript> and <noframes>, so what it hides cannot be told apart safely');
  const doc = new DOMParser().parseFromString(html, 'text/html'); // inert: nothing in it loads or runs
  doc.querySelectorAll('noframes').forEach(n => n.replaceWith(doc.createElement('noscript')));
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
  const cidLinks = [], otherLinks = [], cidAt = [];
  for (const link of doc.querySelectorAll('link[rel]')) {
    if (STYLESHEET.test(link.getAttribute('rel'))) {
      const cid = resolve(link.getAttribute('href') || '', base).startsWith('cid:');
      if (cid) cidAt.push(cidLinks.length + otherLinks.length);
      (cid ? cidLinks : otherLinks).push(link);
      const { uri: href, imports: n } = sheet(link.getAttribute('href') || '', base, 0);
      countImports(n);
      if (!href) continue;
      length = within(length + href.length);
      link.setAttribute('href', href);
      link.removeAttribute('integrity'); // checked at save time against the bytes served, which the file does not hold
    } else {
      // kept in its place, for the selectors that match next to it, without what it loads
      link.removeAttribute('href');
      link.removeAttribute('imagesrcset');
    }
  }
  for (const style of doc.querySelectorAll('style')) {
    const { css, imports: n } = rewrite(style.textContent, base, 0);
    countImports(n);
    length = within(length + css.length - style.textContent.length);
    style.textContent = css;
  }
  doc.querySelectorAll('meta[http-equiv]').forEach(m => m.remove()); // the file's own refresh or policy; ours follows
  const meta = doc.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = CSP;
  doc.head.prepend(meta);
  const serialize = () => (doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '') + doc.documentElement.outerHTML;
  const saved = serialize();
  const linkCount = cidLinks.length + otherLinks.length;
  if (!cidLinks.length || !otherLinks.length) return { html: saved, moved: null, base, locations, cidAt, linkCount };
  otherLinks.at(-1).after(...cidLinks);
  return { html: saved, moved: serialize(), base, locations, cidAt, linkCount };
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
      const url = name(rule.href, importBase(at, base));
      if (rule.styleSheet) walk(rule.styleSheet, url);
      else if (rule.supportsText === null || win.CSS.supports(rule.supportsText)) throw unfaithful(url, 'did not load from the file');
    }
  };
  for (const sheet of doc.styleSheets) walk(sheet, sheet.href === null ? base : name(sheet.href, base));
}

/**
 * A cascade layer that both a cid: stylesheet (a <style> element, see selfContainedHtml) and another stylesheet of the
 * page laid out in `doc` declare, by its outermost name, or undefined. Layers are ordered by where each is first
 * declared, so the place of such a layer can differ from both readings of readSnapshotText; a layer declared on one side
 * only keeps its place among that side's, and anonymous layers are each their own.
 * @param {Set<Element>} cid the elements of the cid: stylesheets in `doc`; a stylesheet one imports is on its side
 */
function sharedLayer(doc, cid) {
  const win = doc.defaultView, sides = [new Set(), new Set()];
  const walk = (rules, names) => {
    for (const rule of rules) {
      if (rule instanceof win.CSSImportRule) {
        if (rule.layerName) names.add(rule.layerName.split('.')[0]);
        else if (rule.layerName === null && rule.styleSheet) walk(rule.styleSheet.cssRules, names);
      } else if (rule instanceof win.CSSLayerStatementRule) rule.nameList.forEach(name => names.add(name.split('.')[0]));
      else if (rule instanceof win.CSSLayerBlockRule) { if (rule.name) names.add(rule.name.split('.')[0]); }
      else if (rule.cssRules) walk(rule.cssRules, names); // @media, @supports, a nested style rule and the like
    }
  };
  for (const sheet of doc.styleSheets) walk(sheet.cssRules, sides[cid.has(sheet.ownerNode) ? 0 : 1]);
  return [...sides[0]].find(name => sides[1].has(name));
}

// What article.js asks of an element and its ancestors (checkVisibility, getComputedStyle), `all`, the one shorthand
// that sets them (not every Chrome gives the var() of `all: var(--x)` back as their value), and the animation, whose
// keyframes can set opacity or visibility for good: its shorthand here, and each of its longhands (animation-name,
// animation-fill-mode, animation-duration and the rest) as the declaration lists them.
const HIDING = ['display', 'visibility', 'opacity', 'content-visibility', 'all', 'animation'];
// A --name in CSS text, escapes after the two hyphens included (two hyphens written as escapes are not found, which
// only a hand-made stylesheet does): a custom property that a value, a fallback or a style() query uses.
const CUSTOM_NAME = /--(?:[\w-]|[^\x00-\x7f]|\\[0-9a-f]{1,6}[ \t\n\r\f]?|\\[^\n\r\f0-9a-f])*/gi;

/**
 * Why a value that decides whether text shows can come from more than one tie, in the page laid out in `doc`, or
 * undefined: a custom property that both a cid: stylesheet and another stylesheet set, in rules at any depth, to more
 * than one value between them (a registration with @property counts as a value), and that a property in HIDING uses,
 * in a stylesheet or a style attribute: in its value, through custom properties that it uses in turn, or in a
 * @container query around it. One tie decides the custom property and another the property that uses it, and each
 * reading of readSnapshotText can get one of them wrong; with one value, order cannot change it. A custom function
 * (@function) is not analysed.
 * @param {Set<Element>} cid as for sharedLayer
 */
function sharedProperty(doc, cid) {
  const win = doc.defaultView, sides = [new Set(), new Set()], values = new Map(), uses = new Map(), used = new Set();
  let fn;
  const probe = doc.createElement('i').style;
  // Chrome gives a declared name without escapes and a used one as written, so Chrome takes the escapes out of the latter.
  const names = text => [...text.matchAll(CUSTOM_NAME)].map(([name]) => {
    if (!name.includes('\\')) return name;
    probe.cssText = `${name}: 0`;
    return probe[0] ?? name;
  });
  // `context` holds the names that the @container queries around the declarations use.
  const scan = (style, side, context) => {
    for (const name of style) {
      if (typeof name !== 'string' || !name.startsWith('--')) continue; // the descriptors of @position-try give none
      const value = style.getPropertyValue(name); // as the CSSOM serializes it, without !important
      if (side) {
        side.add(name);
        values.set(name, (values.get(name) ?? new Set()).add(value));
      }
      if (!uses.has(name)) uses.set(name, []);
      uses.get(name).push(...names(value), ...context);
    }
    const longhands = [...style].filter(name => typeof name === 'string' && name.startsWith('animation-'));
    for (const property of [...HIDING, ...longhands]) {
      const value = style.getPropertyValue(property);
      if (value) [...names(value), ...context].forEach(name => used.add(name));
    }
  };
  const walk = (rules, side, context) => {
    for (const rule of rules) {
      if (win.CSSFunctionRule && rule instanceof win.CSSFunctionRule) { fn ??= rule.name; continue; }
      if (win.CSSPropertyRule && rule instanceof win.CSSPropertyRule) { // a registration is a value no declaration equals
        side.add(rule.name);
        values.set(rule.name, (values.get(rule.name) ?? new Set()).add('@property ' + rule.cssText));
        continue;
      }
      if (rule.style) scan(rule.style, side, context); // a style rule, nested or not, and nested declarations
      if (rule.cssRules) walk(rule.cssRules, side, rule instanceof win.CSSContainerRule ? [...context, ...names(rule.conditionText)] : context);
      if (rule.styleSheet) walk(rule.styleSheet.cssRules, side, context); // an @import
    }
  };
  for (const sheet of doc.styleSheets) walk(sheet.cssRules, sides[cid.has(sheet.ownerNode) ? 0 : 1], []);
  for (const element of doc.querySelectorAll('[style]')) scan(element.style, null, []);
  if (fn) return `its stylesheets define the custom function ${fn}, whose result can depend on it and is not checked`;
  for (const name of used) uses.get(name)?.forEach(n => used.add(n)); // a Set's loop also visits what it adds
  const property = [...used].find(name => sides[0].has(name) && sides[1].has(name) && values.get(name).size > 1);
  if (property) return `the value of the custom property ${property}, which both they and its linked stylesheets set and which decides whether text shows, depends on it`;
}

/**
 * The article text of a saved file, read with article.js as at save time. The page is laid out (off screen, not hidden,
 * so visibility can be asked) in a sandboxed frame with no script and no network. A page whose file lost where its
 * <style> elements were (see selfContainedHtml) is read twice, with them before and after its linked stylesheets, and
 * its text is accepted only when both readings agree.
 * @param {Uint8Array} bytes
 * @param {HTMLElement} host where the frame stays (replacing the one a previous call left), so it can be inspected; it
 *   is the frame of the page as saved
 * @returns {Promise<{ address: string, article: object|null }>} `article` is null when the page is not an article
 * @throws {Error} naming the cause when the file cannot be read faithfully; no frame is then left in `host`
 */
export async function readSnapshotText(bytes, host) {
  host.replaceChildren(); // so no frame is left in `host` when an error comes before the first one is made
  const mhtml = parseMhtml(bytes);
  const { html, moved, base, locations, cidAt, linkCount } = selfContainedHtml(mhtml);
  // The document of `page`, laid out in a new frame in `host`, once every stylesheet it uses loaded.
  const read = async page => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-same-origin'); // no allow-scripts
    frame.style.cssText = `display: block; width: ${WIDTH}px; height: 720px; border: 0`; // the host keeps it off screen, laid out
    const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }));
    frame.srcdoc = page;
    host.replaceChildren(frame);
    await loaded;
    checkStylesheets(frame.contentDocument, base, locations);
    return frame.contentDocument;
  };
  // Order decides only between declarations of equal precedence, the last one winning, and the file keeps the <style>s
  // and the <link>s each in their own order. So in the page's real order each such tie went to the last <link> or the
  // last <style> that took part, which is what one of these two readings gives. Each value article.js asks (display,
  // opacity or content-visibility on the element or an ancestor, and the nearest visibility) therefore hides the text
  // in at least one reading when it comes from one declaration and hides it on its own. Two values that hide it only
  // together are not covered, such as opacity: 0 with a display that is not contents (article.js does not check the
  // visibility of display: contents). Refused because a value can then come from more than one declaration: a cascade
  // layer that both declare, which is ordered by where it is first declared (sharedLayer), a custom property that both
  // set to different values (registrations with @property count as values) and one of those values, or an animation
  // (any animation property), uses, and a custom function (sharedProperty). Not checked: a visibility that inherit or
  // another keyword takes from the parent, a value that revert-layer takes from a lower layer, a rule in a @container
  // query on the size of an element (which other declarations decide), and @keyframes, @font-face and other rules whose
  // last definition wins.
  const refuse = cause => {
    throw new Error(`Chrome's file does not keep where the page's <style> elements were, and ${cause}, so it is not read (text it hides could show)`);
  };
  try {
    const other = moved && JSON.stringify(globalThis.articleText(await read(moved)));
    const doc = await read(html); // the frame of the page as saved stays
    if (moved) {
      // the cid: links, by their places among the stylesheet links of the page as saved
      const links = [...doc.querySelectorAll('link[rel]')].filter(link => STYLESHEET.test(link.getAttribute('rel')));
      // those places hold only if the frame parsed the page into the links that the file's own parse found
      if (links.length !== linkCount) refuse(`which of its ${linkCount} stylesheet links were <style> elements cannot be told in the page laid out, which has ${links.length}`);
      const cid = new Set(cidAt.map(i => links[i]));
      const layer = sharedLayer(doc, cid);
      if (layer) refuse(`the order of the cascade layer ${layer}, which both they and its linked stylesheets declare, depends on it`);
      const cause = sharedProperty(doc, cid);
      if (cause) refuse(cause);
    }
    const article = globalThis.articleText(doc);
    if (moved && JSON.stringify(article) !== other) refuse('what the page shows depends on it');
    return { address: mhtml.main.location, article };
  } catch (err) {
    host.replaceChildren(); // whatever stopped the reading, the frame's text is not what the page showed
    throw err;
  }
}
