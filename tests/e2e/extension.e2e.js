/**
 * End-to-end test: Chromium with the unpacked extension saves a fixture page as
 * MHTML, and the saved file replays completely offline. Run with `npm run test:e2e`.
 * Set CHROMIUM_EXECUTABLE to use a specific Chromium / Chrome for Testing binary.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { chromium } = require('playwright');

const EXTENSION = path.resolve(__dirname, '../../extension');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

// Uncompressed 24-bit BMP of random pixels: a valid image of ~8.4 MB that cannot shrink.
function bigBmp(w = 2000, h = 1400) {
  const header = Buffer.alloc(54);
  header.write('BM');
  header.writeUInt32LE(54 + w * h * 3, 2);
  header.writeUInt32LE(54, 10);
  header.writeUInt32LE(40, 14);
  header.writeInt32LE(w, 18);
  header.writeInt32LE(h, 22);
  header.writeUInt16LE(1, 26);
  header.writeUInt16LE(24, 28);
  return Buffer.concat([header, crypto.randomBytes(w * h * 3)]);
}

const BIG = bigBmp();
const TITLE = 'Fixture: "Article" / <test>?';

// An article that passes isProbablyReaderable; the text is HTML, so a test can put escaped markup in it.
const editsPage = (paragraphs, title = 'Harbour budget') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>
<nav>Site menu</nav><article><h1>${title}</h1>${paragraphs.map(p => `<p>${p}</p>`).join('')}</article></body></html>`;
const EDITS = [
  'The harbour board met on Tuesday to discuss the budget for the coming year, and members heard a long report from the finance office about rising costs for dredging, quay repairs and the maintenance of the old lighthouse on the western breakwater.',
  'The board said it expects to spend 14 million euros on the new pier, which will open to ferries in the spring if the permits arrive on time and the weather stays dry enough for the concrete crews to finish the foundations before the autumn storms.',
  'Residents who live near the water asked for quieter night work. The chair promised that noisy work would stop at ten in the evening. Several neighbours said that the cranes had kept their children awake for most of the summer.',
  'A spokesperson for the ferry company welcomed the plan and said that more crossings would be added once the pier is certified for the larger boats, which can carry twice as many cars and are much quieter than the old ones.',
  'Opposition members questioned the figures and asked for an independent review of the contracts, but the motion to hire outside auditors was defeated by seven votes to four after a short and rather tense debate in the hall.',
  'The next meeting is on the first Tuesday of next month, and the full budget papers will be posted on the board website a week before, together with the minutes of this meeting and the list of the people who spoke.',
];
const EDITS_V2 = EDITS.map((p, i) => (i === 1 ? p.replace('14 million', '16 million') : i === 2 ? p.replace('The chair promised that noisy work would stop at ten in the evening.', 'No limit on night hours was agreed.') : p));
const XSS = '&lt;img src=x onerror=window.__xss=1&gt;';
const XSS_V1 = [`The council printed the sign text ${XSS} on the wall of the hall during the long meeting about the harbour, and the clerk read it out twice because several residents in the back could not hear what was said.`, ...EDITS];
const XSS_V2 = XSS_V1.map((p, i) => (i === 0 ? p.replace('twice', 'three times') : p));

// Paragraphs the page hides with its stylesheet, one way each, and a visible one inside a `display: contents` wrapper.
const sentence = word => `The ${word} paragraph says that the harbour board met on Tuesday to discuss the budget for the coming year, and members heard a long report from the finance office about rising costs.`;
const hiddenPage = ghost => `<!doctype html><html><head><meta charset="utf-8"><title>Hidden text fixture</title>
<style>.gone { display: none } .ghost { visibility: hidden } .faded { opacity: 0 } .wrap { display: contents }</style></head><body>
<nav>Site menu</nav><article><h1>Hidden text fixture</h1>
<p>${sentence('VISIBLEONE')}</p>
<p class="gone">${sentence('DISPLAYNONE')}</p>
<p class="ghost">${sentence(ghost)}</p>
<p class="faded">${sentence('OPACITYZERO')}</p>
<div class="wrap"><p>${sentence('CONTENTSKEPT')}</p></div>
<p>${sentence('VISIBLETWO')}</p></article></body></html>`;

// 18/19 fixtures: an article page from a body and a head, so a test can add JSON-LD, og:title, styles.
const page18 = (head, body) => `<!doctype html><html><head><meta charset="utf-8">${head}</head><body><nav>Site menu</nav>${body}</body></html>`;
const paras = (...words) => words.map(w => `<p>${sentence(w)}</p>`).join('');
const h1Page = h1 => page18('<title>Harbour board approves the new pier budget</title><meta property="og:title" content="Harbour board approves the new pier budget">',
  `<article><h1>${h1}</h1>${EDITS.map(p => `<p>${p}</p>`).join('')}</article>`);

// A masthead h1 before the headline and an og:title that keeps the first headline; the headline is an h2 in a <header>
// outside the article, an h2 in the article, or a second h1 in the article. `hidden` adds, before the headline, a hidden
// h2 and h1 that equal the og:title, and inside it a part the page hides.
const MASTHEAD_TITLE = 'Harbour board approves the new pier budget';
const mastheadPage = (layout, headline) => page18(`<title>${headline}</title><meta property="og:title" content="${MASTHEAD_TITLE}"><style>.gone { display: none } .faded { opacity: 0 }</style>`,
  `<header><h1 class="logo">The Harbour Times</h1></header>${{
    header: `<main><header><h2>${headline}</h2></header><article>${EDITS.map(p => `<p>${p}</p>`).join('')}</article></main>`,
    h2: `<article><h2>${headline}</h2>${EDITS.map(p => `<p>${p}</p>`).join('')}</article>`,
    h1: `<article><h1>${headline}</h1>${EDITS.map(p => `<p>${p}</p>`).join('')}</article>`,
    hidden: `<h2 class="gone">${MASTHEAD_TITLE}</h2><article><h1 class="faded">${MASTHEAD_TITLE}</h1><h2>${headline}<span class="faded"> HIDDENWORD</span></h2>${EDITS.map(p => `<p>${p}</p>`).join('')}</article>`,
  }[layout]}`);

// An article page whose paragraphs `.gone` (external stylesheet), `.inl` (a <style> element) and a style attribute hide.
const cmpPage = paragraphs => page18('<title>Harbour board approves the new pier budget</title><link rel="stylesheet" href="/css/cmp.css"><style>.inl { display: none }</style>',
  `<article><h1>Harbour board approves the new pier budget</h1>${paragraphs.map(p => `<p class="imported">${p}</p>`).join('')}
<p class="gone">${sentence('EXTHIDDEN')}</p><p class="inl">${sentence('STYLEHIDDEN')}</p><p style="display: none">${sentence('ATTRHIDDEN')}</p>
<img src="/img.png" width="40" height="40"></article>`);

// An article page whose last paragraph `.t` a linked stylesheet shows and a <style> hides, in the order of `head`.
const orderPage = head => page18(`<title>Harbour board approves the new pier budget</title>${head}`,
  `<article><h1>Harbour board approves the new pier budget</h1>${EDITS.map(p => `<p>${p}</p>`).join('')}<p class="t">${sentence('ORDERED')}</p></article>`);

const routes = {
  '/article': ['text/html', `<!doctype html><html><head><meta charset="utf-8"><title>${TITLE.replace(/</g, '&lt;')}</title>
<link rel="stylesheet" href="/css/style.css"></head><body>
<h1>Fixture headline</h1><p class="imported">Article body text.</p>
<img id="img" src="/img.png" width="100" height="100">
<div id="bg"></div>
<div style="height:6000px"></div>
<img id="lazy" loading="lazy" src="/lazy.png" width="100" height="100">
<div id="lazybg" style="height:100px"></div>
<style>#lazybg.seen { background: url("/lazy-bg.png"); }</style>
<script>new IntersectionObserver(([e], o) => { if (e.isIntersecting) { e.target.className = 'seen'; o.disconnect(); } })
  .observe(document.getElementById('lazybg'));</script>
</body></html>`],
  // Relative url() and @import resolve against the stylesheet, not the page.
  '/css/style.css': ['text/css', '@import url("imported.css"); #bg { height: 50px; background: url("bg.png"); }'],
  '/css/imported.css': ['text/css', '.imported { color: rgb(1, 2, 3); }'],
  '/img.png': ['image/png', PNG],
  '/css/bg.png': ['image/png', PNG],
  '/lazy.png': ['image/png', PNG],
  '/lazy-bg.png': ['image/png', PNG],
  // The title holds a ZWJ emoji sequence and `~`, which chrome.downloads rejects in file names.
  '/emoji': ['text/html', '<!doctype html><html><head><meta charset="utf-8"><title>Family \u{1F468}\u200D\u{1F469}\u200D\u{1F467} ~ news\u00AD</title></head><body><p>Emoji page</p></body></html>'],
  '/long-title': ['text/html', `<!doctype html><html><head><meta charset="utf-8"><title>${'\u65b0\u95fb'.repeat(60)}</title></head><body><p>Long title</p></body></html>`],
  '/big': ['text/html', '<!doctype html><title>Big page</title><p>Big page text</p><img id="big" src="/big.bmp" width="200">'],
  '/big.bmp': ['image/bmp', BIG],
  // Changes its address and title once it is scrolled, as infinite-scroll news pages do.
  '/moving': ['text/html', '<!doctype html><title>Moving page</title><p>Part one</p><div style="height:4000px"></div><script>addEventListener("scroll", () => { history.replaceState(null, "", "/moving?part=2"); document.title = "Moving page, part 2"; }, { once: true });</script>'],
  '/reader': ['text/html', `<!doctype html><html><head><meta charset="utf-8"><title>Reader fixture</title></head><body>
<nav>Site navigation</nav><h1>Reader headline</h1>
<article><p>Reader article text.</p><p id="handler" onclick="window.ran = 1">Second paragraph.</p><script>window.ran = 0;</script></article>
<footer>Site footer</footer></body></html>`],
  // No <p>, <article> or <main>: neither isProbablyReaderable nor the heuristic finds the article.
  '/reader-divs': ['text/html', `<!doctype html><html><head><meta charset="utf-8"><title>Div fixture</title></head><body>
<nav>Site menu</nav>
<div><h1>Bridge reopens</h1>
<div>${'The bridge reopened on Monday after six months of repairs to its deck and railings. '.repeat(4)}</div>
<div>${'Traffic was light in the morning, and the city said buses return to the route next week. '.repeat(4)}</div>
</div></body></html>`],
  '/reader-noisy': ['text/html', `<!doctype html><html><head><meta charset="utf-8"><title>Noisy fixture</title></head><body>
<nav><ul><li><a href="/a">Home</a></li><li><a href="/b">Sport</a></li></ul>Navigation block</nav>
<div id="content"><h1>Harbour plan approved</h1>
<p id="noisy-handler" onclick="window.ran = 1">The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing.</p><p>The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing.</p>
<div class="ad-break">Advertisement</div><script>window.ran = 0;</script>
<p>The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing. The council voted on Tuesday to approve the new harbour plan after a long debate about costs and timing.</p></div>
<aside class="related"><h3>Related articles</h3><ul><li><a href="/x">Other story one</a></li><li><a href="/y">Other story two</a></li></ul></aside>
</body></html>`],
  // Tests replace the page text between saves.
  '/edits': ['text/html', editsPage(EDITS)],
  '/xss': ['text/html', editsPage(XSS_V1)],
  '/headline': ['text/html', editsPage(EDITS, 'Harbour board approves the new pier budget')],
  '/hidden': ['text/html', hiddenPage('VISIBILITYHIDDEN')],
  // A script in the body carries the byline as JSON-LD; the page shows no byline of its own.
  '/ldjson': ['text/html', page18('<title>JSON-LD fixture</title>', `<article><h1>JSON-LD fixture</h1>${paras('LDONE', 'LDTWO', 'LDTHREE')}
<script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"JSON-LD fixture","author":{"@type":"Person","name":"Jane JSONLDBYLINE"}}</script></article>`)],
  // A visibility: hidden wrapper with its own text and one child that sets visibility: visible.
  '/vis-child': ['text/html', page18('<title>Visible child fixture</title><style>.wrapper { visibility: hidden } .shown { visibility: visible }</style>',
    `<article><h1>Visible child fixture</h1>${paras('FIRSTVISIBLE')}<div class="wrapper">${sentence('WRAPPEROWN')}<p class="shown">${sentence('CHILDSHOWN')}</p></div>${paras('LASTVISIBLE')}</article>`)],
  // Fails the article check (short visible teaser); the rest is hidden by a rule that needs the container.
  '/locked': ['text/html', page18('<title>Locked fixture</title><style>.locked .rest { display: none }</style>',
    `<article class="locked"><h1>Locked fixture</h1><p>Teaser text only.</p><p class="rest">${sentence('LOCKEDREST')} ${sentence('LOCKEDREST')} ${sentence('LOCKEDREST')} ${sentence('LOCKEDREST')}</p></article>`)],
  // og:title and <title> stay the same; only the visible h1 is edited between saves.
  '/h1only': ['text/html', h1Page('Harbour board approves the new pier budget after review')],
  // The header of Reader Mode's best guess: a logo h1, a byline and a date in a menu, all hidden, before the visible ones,
  // which each hold a hidden part of their own.
  '/reader-hidden': ['text/html', page18('<title>Reader hidden fixture</title><style>.gone { display: none }</style>',
    `<h1 class="gone">Hidden logo</h1><h1>Visible headline<span class="gone"> HIDDENPART</span></h1><div class="gone"><span class="byline">Hidden byline</span><time>Hidden date</time></div>
<span class="byline">Visible byline<span class="gone"> HIDDENPART</span></span><time>Visible date<span class="gone"> HIDDENPART</span></time><article><p>Reader article text.</p></article>`)],
  // The same headline as the title once with the h1 shown in capitals by CSS, once in other letter case.
  '/caps': ['text/html', page18('<title>Harbour board approves the new pier budget</title><style>h1 { text-transform: uppercase }</style>',
    `<article><h1>Harbour board approves the new pier budget</h1>${EDITS.map(p => `<p>${p}</p>`).join('')}</article>`)],
  // A line break inside the h1 is a space; the h1 is the title once split over two lines.
  '/br': ['text/html', page18('<title>Harbour board approves the new pier budget</title>',
    `<article><h1>Harbour board approves<br>the new pier budget</h1>${EDITS.map(p => `<p>${p}</p>`).join('')}</article>`)],
  // Block spans with no space before or after them: the h1 is still the title.
  '/blockspans': ['text/html', page18('<title>Harbour board approves the new pier budget</title>',
    `<article><h1><span style="display:block">Harbour board</span>approves<span style="display:block">the new pier budget</span></h1>${EDITS.map(p => `<p>${p}</p>`).join('')}</article>`)],
  // The h1 first equals the title, then only the h1 is edited.
  '/h1match': ['text/html', h1Page('Harbour board approves the new pier budget')],
  // A masthead h1 and a stale og:title, one route per layout (mastheadPage).
  ...Object.fromEntries(['header', 'h2', 'h1', 'hidden', 'rewrite'].map(l => [`/masthead-${l}`, ['text/html', mastheadPage(l === 'rewrite' ? 'header' : l, MASTHEAD_TITLE)]])),
  '/case': ['text/html', page18('<title>Harbour Board Approves The New Pier Budget</title>',
    `<article><h1>Harbour board approves the new pier budget</h1>${EDITS.map(p => `<p>${p}</p>`).join('')}</article>`)],
  // As /case with a line break in the h1, which Readability then keeps in the article with its lines run together.
  '/brcase': ['text/html', page18('<title>Harbour Board Approves The New Pier Budget</title>',
    `<article><h1>Harbour board approves<br>the new pier budget</h1>${EDITS.map(p => `<p>${p}</p>`).join('')}</article>`)],
  // The JSON-LD byline sits in a hidden wrapper, before a second one for a related item (Readability takes the first).
  '/ldhidden': ['text/html', page18('<title>Hidden JSON-LD fixture</title>', `<article><h1>Hidden JSON-LD fixture</h1>${paras('LDONE', 'LDTWO', 'LDTHREE')}
<div style="display: none"><script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"Hidden JSON-LD fixture","author":{"@type":"Person","name":"Jane HIDDENLDBYLINE"}}</script></div>
<div style="display: none"><script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"Related item","author":{"@type":"Person","name":"Jane RELATEDBYLINE"}}</script></div></article>`)],
  // A teaser whose full text is only in JSON-LD inside a hidden wrapper: script source does not make it an article.
  '/ldteaser': ['text/html', page18('<title>Teaser fixture</title>', `<article><h1>Teaser fixture</h1><p>Teaser text only.</p>
<div style="display: none"><script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"Teaser fixture","articleBody":"${[1, 2, 3, 4].map(() => sentence('LDTEASER')).join(' ')}"}</script></div></article>`)],
  '/tsfail': ['text/html', editsPage(EDITS)],
  // Pages for the compare page: text hidden by an external stylesheet, a <style> element and a style attribute.
  '/cmp': ['text/html', cmpPage(EDITS)],
  '/cmp?utm_source=mail': ['text/html', cmpPage(EDITS)],
  '/cmp-other': ['text/html', cmpPage(EDITS)],
  '/css/cmp.css': ['text/css', '@import url("cmp-imported.css"); .gone { display: none }'],
  '/css/cmp-imported.css': ['text/css', '.imported { color: rgb(1, 2, 3) }'],
  '/cmp-latin': ['text/html; charset=windows-1252', Buffer.from(`<!doctype html><html><head><title>Caf\xe9 board approves the pier budget</title></head><body><article><h1>Caf\xe9 board approves the pier budget</h1>${EDITS.map(p => `<p>${p.replace(/harbour/g, 'caf\xe9')}</p>`).join('')}</article></body></html>`, 'latin1')],
  // Only a JSON-LD headline differs from the title (a saved file holds no scripts).
  '/cmp-ld': ['text/html', page18('<title>Harbour board approves the new pier budget</title><script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"JSON-LD headline of the pier story"}</script>',
    `<article><h1>Harbour board approves the new pier budget</h1>${EDITS.map(p => `<p>${p}</p>`).join('')}</article>`)],
  // A <style> after a linked stylesheet wins a tie between them, and before it loses; Chrome's file puts it first.
  '/order-link-style': ['text/html', orderPage('<link rel="stylesheet" href="/css/shown.css"><style>.t { display: none }</style>')],
  '/order-style-link': ['text/html', orderPage('<style>.t { display: none }</style><link rel="stylesheet" href="/css/shown.css">')],
  '/css/shown.css': ['text/css', '.t { display: block }'],
  // Cascade layers in the order each is first declared: z1, z2, w; w, declared by the second <style> and the last <link>,
  // hides `.t`. With the <style>s first or last, w comes before z2 or before z1, which show it, in both readings.
  '/order-layers': ['text/html', orderPage('<style>@layer z1 { .t { display: block } }</style><link rel="stylesheet" href="/css/layer-z2.css"><style>@layer w { .t { display: none } }</style><link rel="stylesheet" href="/css/layer-w.css">')],
  '/css/layer-z2.css': ['text/css', '@layer z2 { .t { display: block } }'],
  '/css/layer-w.css': ['text/css', '@layer w { .u { color: rgb(1, 2, 3) } }'],
  // As /order-layers, with the second <style> and the last <link> the same text, so the same data: address in the frame.
  '/order-layers-same': ['text/html', orderPage('<style>@layer z1 { .t { display: block } }</style><link rel="stylesheet" href="/css/layer-z2.css"><style>@layer w { .t { display: none } }</style><link rel="stylesheet" href="/css/layer-w-same.css">')],
  '/css/layer-w-same.css': ['text/css', '@layer w { .t { display: none } }'],
  // `.t` takes `display` from the last <link>, which uses --d, and --d from the <style>, which sets it after the first
  // <link>: none, so the page hides `.t`. With the <style>s first --d is block, and last they set display: block.
  '/order-var': ['text/html', orderPage('<link rel="stylesheet" href="/css/var-set.css"><style>.t { --d: none; display: block }</style><link rel="stylesheet" href="/css/var-use.css">')],
  '/css/var-set.css': ['text/css', '.t { --d: block }'],
  '/css/var-use.css': ['text/css', '.t { display: var(--d) }'],
  // `.t` takes its animation from the last <link>, which chooses it with --a, and --a from the <style>, which sets it
  // after the first <link>: hide, which keeps opacity 0. With the <style>s first --a is none, and the animation none.
  '/order-animation': ['text/html', orderPage('<link rel="stylesheet" href="/css/anim-none.css"><style>.t { --a: hide; animation: none }</style><link rel="stylesheet" href="/css/anim-use.css">')],
  '/css/anim-none.css': ['text/css', '.t { --a: none }'],
  '/css/anim-use.css': ['text/css', '@keyframes hide { from, to { opacity: 0 } } .t { animation: var(--a) 1s forwards }'],
  // A custom property that the <style> and the <link> both set but only a color uses, and one that display uses but
  // only the <link> sets.
  '/order-var-color': ['text/html', orderPage('<link rel="stylesheet" href="/css/var-color.css"><style>.t { --c: rgb(4, 5, 6) }</style>')],
  '/css/var-color.css': ['text/css', '.t { --c: rgb(1, 2, 3); color: var(--c); --shown: block; display: var(--shown) }'],
  // A custom property that display uses and that the <style> and the <link> both set to one value, as when a page
  // inlines its critical CSS: order cannot change it.
  '/order-var-same': ['text/html', orderPage('<link rel="stylesheet" href="/css/var-same.css"><style>.t { --d: block }</style>')],
  '/css/var-same.css': ['text/css', '.t { --d: block; display: var(--d) }'],
  // A <style> that imports a stylesheet by an address relative to the page.
  '/style-import': ['text/html', page18('<title>Harbour board approves the new pier budget</title><style>@import url("css/style-imported.css");</style>',
    `<article><h1>Harbour board approves the new pier budget</h1>${EDITS.map(p => `<p>${p}</p>`).join('')}<p class="si">${sentence('STYLEIMPORTHIDDEN')}</p></article>`)],
  '/css/style-imported.css': ['text/css', '.si { display: none }'],
};

let tsaReply = () => null;
let server, tsaServer, tsaHits, base, hits, context, worker, extensionId, downloadsDir, userDataDir;

beforeAll(async () => {
  hits = [];
  server = http.createServer((req, res) => {
    hits.push(req.url);
    const hit = routes[req.url];
    if (!hit) { res.writeHead(404).end(); return; }
    // A slow image CDN: the capture must wait for the lazy image and CSS background the scroll triggers.
    const delay = { '/lazy.png': 2000, '/lazy-bg.png': 4000 }[req.url] || 0;
    setTimeout(() => res.writeHead(200, { 'content-type': hit[0] }).end(hit[1]), delay);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  // The timestamp authorities' names resolve to this server and every other name fails to resolve, so the
  // extension's request is answered by the test and nothing can reach a real host. Playwright cannot route a
  // service worker's fetch by default, so this is done in the browser's resolver, not in the extension.
  tsaHits = [];
  tsaServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const hit = { host: req.headers.host, type: req.headers['content-type'], method: req.method, body: Buffer.concat(chunks) };
      hit.reply = tsaReply(hit);
      tsaHits.push(hit);
      if (hit.reply) res.writeHead(200, { 'content-type': 'application/timestamp-reply' }).end(hit.reply);
      else res.writeHead(500).end('error');
    });
  });
  await new Promise(resolve => tsaServer.listen(0, '127.0.0.1', resolve));
  const tsaPort = tsaServer.address().port;

  // Point Chrome's download directory at a temp dir through its profile.
  downloadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newsarchive-dl-'));
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newsarchive-profile-'));
  fs.mkdirSync(path.join(userDataDir, 'Default'));
  fs.writeFileSync(
    path.join(userDataDir, 'Default', 'Preferences'),
    JSON.stringify({ download: { default_directory: downloadsDir, prompt_for_download: false } })
  );

  context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    // The default headless shell cannot load extensions; the full Chromium build can.
    ...(process.env.CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.CHROMIUM_EXECUTABLE }
      : { channel: 'chromium' }),
    args: [
      `--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`,
      `--host-resolver-rules=MAP timestamp.digicert.com 127.0.0.1:${tsaPort}, MAP time.certum.pl 127.0.0.1:${tsaPort}, MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`,
    ],
  });
  // Playwright renames downloads to GUIDs; hand them back to Chrome so chrome.downloads
  // keeps the extension's file names and our profile's download directory.
  const page = context.pages()[0] || await context.newPage();
  await (await context.newCDPSession(page)).send('Browser.setDownloadBehavior', { behavior: 'default' });
  worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  extensionId = new URL(worker.url()).host;
});

afterAll(async () => {
  if (context) await context.close();
  if (server) await new Promise(resolve => server.close(resolve));
  if (tsaServer) await new Promise(resolve => tsaServer.close(resolve));
  fs.rmSync(downloadsDir, { recursive: true, force: true });
  fs.rmSync(userDataDir, { recursive: true, force: true });
  fs.rmSync(path.join(EXTENSION, '_metadata'), { recursive: true, force: true });
});

/** An extension page from which tests call chrome.* APIs like the popup does. */
async function openExtensionPage() {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup/popup.html`);
  return page;
}

/** Open `url`, then archive it through the same message the popup sends. */
async function archive(url) {
  const article = await context.newPage();
  await article.goto(url, { waitUntil: 'load' });
  const popup = await openExtensionPage();
  const response = await popup.evaluate(async (u) => {
    const [tab] = await chrome.tabs.query({ url: u });
    return chrome.runtime.sendMessage({ action: 'archive', tabId: tab.id });
  }, url);
  await popup.close();
  await article.close();
  return response;
}

/** Open a saved file via file:// with every non-file request aborted. */
async function replay(file, fn) {
  const page = await context.newPage();
  const blocked = [];
  await page.route(u => !/^(file|data|blob|about):/.test(u.toString()), route => {
    blocked.push(route.request().url());
    return route.abort();
  });
  const hitsBefore = hits.length;
  try {
    await page.goto('file://' + file);
    await fn(page);
  } finally {
    await page.close();
  }
  expect(blocked).toEqual([]);
  expect(hits.length).toBe(hitsBefore);
}

test('saves an article as MHTML that replays offline with styles and images', async () => {
  const response = await archive(`${base}/article`);
  expect(response.error).toBeUndefined();
  expect(response.success).toBe(true);
  expect(path.basename(response.filename)).toMatch(/^\d{4}-\d{2}-\d{2} \d{4} Fixture Article test\.mhtml$/);
  expect(path.basename(path.dirname(response.filename))).toBe('newsarchive');

  const [item] = await worker.evaluate(id => chrome.downloads.search({ id }), response.downloadId);
  expect(item.state).toBe('complete');
  expect(item.filename).toBe(response.filename);
  // Chrome keeps the download URL in its history and shows it to other extensions: it must not hold the page.
  expect(item.byExtensionId).toBe(extensionId);
  expect(await worker.evaluate(() => caches.keys())).toEqual([]); // the temporary copy is gone
  const popup = await openExtensionPage(); // the popup lists the snapshot by file type and extension id, not by folder
  await popup.waitForSelector('.snapshot-title');
  expect(await popup.locator('.snapshot-title').allTextContents()).toContain('Fixture Article test');
  await popup.close();
  for (const url of [item.url, item.finalUrl]) {
    expect(url).toMatch(/^blob:/);
    expect(url).not.toContain('Article body text');
    expect(url.length).toBeLessThan(200);
  }

  await replay(response.filename, async (page) => {
    expect(await page.innerText('body')).toContain('Article body text.');
    // The lazy image sits far below the fold and was loaded by the scroll pass.
    await page.evaluate(() => document.getElementById('lazy').scrollIntoView());
    const result = await page.evaluate(() => ({
      img: document.getElementById('img').naturalWidth,
      lazy: document.getElementById('lazy').naturalWidth,
      imported: getComputedStyle(document.querySelector('.imported')).color,
      bg: getComputedStyle(document.getElementById('bg')).backgroundImage,
    }));
    expect(result.img).toBe(1);
    expect(result.lazy).toBe(1);
    expect(result.imported).toBe('rgb(1, 2, 3)');
    expect(result.bg).toContain('/css/bg.png');
    const { frameTree } = await (await context.newCDPSession(page)).send('Page.getResourceTree');
    for (const file of ['/css/bg.png', '/lazy-bg.png']) {
      const bg = frameTree.resources.find(r => r.url.endsWith(file));
      expect(bg).toMatchObject({ type: 'Image' });
      expect(bg.failed).toBeFalsy();
    }
  });
});

test('writes a record with address, time and SHA-256 next to the snapshot', async () => {
  const response = await archive(`${base}/article`);
  expect(response.success).toBe(true);
  const recordPath = `${response.filename}.json`;
  const bytes = fs.readFileSync(response.filename);
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  expect(Object.keys(record).sort()).toEqual(['bytes', 'extensionVersion', 'file', 'savedAt', 'sha256', 'title', 'url']);
  expect(record).toMatchObject({
    url: `${base}/article`,
    title: TITLE,
    file: path.basename(response.filename),
    bytes: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    extensionVersion: JSON.parse(fs.readFileSync(path.join(EXTENSION, 'manifest.json'), 'utf8')).version,
  });
  expect(record.savedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  const popup = await openExtensionPage();
  await popup.waitForSelector('.snapshot-title');
  const titles = await popup.locator('.snapshot-title').allTextContents();
  expect(titles[0]).toBe(record.file.replace(/\.mhtml$/, '').replace(/^\d{4}-\d{2}-\d{2} \d{4} /, ''));
  expect(titles.filter(t => t.endsWith('.json'))).toEqual([]);
  await popup.close();
});

test('a 120-character Chinese title still saves the snapshot and its record', async () => {
  const response = await archive(`${base}/long-title`);
  expect(response.success).toBe(true);
  const name = path.basename(response.filename);
  expect(fs.existsSync(response.filename)).toBe(true);
  expect(Buffer.byteLength(`${name}.json`)).toBeLessThanOrEqual(255);
  const record = JSON.parse(fs.readFileSync(`${response.filename}.json`, 'utf8'));
  expect(record.file).toBe(name);
});

test('the record names the address and title the page had when it was captured', async () => {
  const response = await archive(`${base}/moving`);
  expect(response.success).toBe(true);
  const record = JSON.parse(fs.readFileSync(`${response.filename}.json`, 'utf8'));
  expect(record).toMatchObject({ url: `${base}/moving?part=2`, title: 'Moving page, part 2', file: path.basename(response.filename) });
});

test('saves a page whose title has ~ and invisible format characters', async () => {
  const response = await archive(`${base}/emoji`);
  expect(response.error).toBeUndefined();
  expect(response.success).toBe(true);
  expect(path.basename(response.filename)).toMatch(/^\d{4}-\d{2}-\d{2} \d{4} Family \u{1F468}\u{1F469}\u{1F467} news\.mhtml$/u);
});

test('saves a page with an image of at least 8 MB', async () => {
  const response = await archive(`${base}/big`);
  expect(response.error).toBeUndefined();
  expect(response.success).toBe(true);
  expect(fs.statSync(response.filename).size).toBeGreaterThan(8 * 1024 * 1024);

  await replay(response.filename, async (page) => {
    expect(await page.innerText('body')).toContain('Big page text');
    await page.waitForFunction(() => document.getElementById('big').naturalWidth === 2000);
  });
});

test('refuses pages that are not http(s)', async () => {
  const popup = await openExtensionPage();
  const response = await popup.evaluate(async () => {
    const tab = await chrome.tabs.getCurrent(); // needs no tabs permission, unlike a query by URL
    return chrome.runtime.sendMessage({ action: 'archive', tabId: tab.id });
  });
  await popup.close();
  expect(response.success).toBe(false);
  expect(response.error).toMatch(/http\(s\)/);
});

test('exports legacy snapshots losslessly', async () => {
  const id = crypto.randomBytes(3).toString('hex');
  const html = '<!doctype html><html><body><p>Legacy ünïcode ✓</p><img src="data:image/png;base64,AAAA"></body></html>';
  const screenshot = 'data:image/png;base64,' + PNG.toString('base64');

  const popup = await openExtensionPage();
  await popup.evaluate(async ({ id, html, screenshot, png }) => {
    const storage = await import(chrome.runtime.getURL('lib/storage.js'));
    await storage.saveSnapshot({
      id, originalUrl: 'https://example.test/a', timestamp: '2026-01-02T03:04:05.000Z',
      title: 'Legacy: title?', html, screenshot,
    });
    const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
    await storage.saveAsset(`${id}/abc123.png`, new Blob([bytes], { type: 'image/png' }), 'image/png');
  }, { id, html, screenshot, png: PNG.toString('base64') });

  const response = await popup.evaluate(() => chrome.runtime.sendMessage({ action: 'exportLegacy' }));
  expect(response.error).toBeUndefined();
  expect(response.success).toBe(true);
  expect(response.results.every(r => r.ok)).toBe(true);

  const legacy = path.join(downloadsDir, 'newsarchive', 'legacy');
  const index = JSON.parse(fs.readFileSync(path.join(legacy, 'index.json'), 'utf8'));
  const entry = index.find(e => e.id === id);
  expect(entry).toMatchObject({
    originalUrl: 'https://example.test/a',
    timestamp: '2026-01-02T03:04:05.000Z',
    title: 'Legacy: title?',
    html: { file: `${id} Legacy title.html`, path: path.join(legacy, `${id} Legacy title.html`) },
    screenshot: { file: `${id} Legacy title-screenshot.png`, path: path.join(legacy, `${id} Legacy title-screenshot.png`) },
  });
  expect(fs.readFileSync(path.join(legacy, entry.html.file))).toEqual(Buffer.from(html, 'utf8'));
  expect(fs.readFileSync(entry.screenshot.path)).toEqual(PNG);
  expect(entry.assets).toEqual([{
    key: `${id}/abc123.png`,
    file: `${id}-assets/abc123.png`,
    path: path.join(legacy, `${id}-assets`, 'abc123.png'),
  }]);
  expect(fs.readFileSync(entry.assets[0].path)).toEqual(PNG);

  // The popup offers the export while legacy snapshots exist, and shows the last export's result.
  await popup.reload();
  expect(await popup.textContent('#legacy-text')).toBe('1 older snapshot stored in the extension');
  expect(await popup.textContent('#legacy-result')).toBe(`Exported ${response.results.length} of ${response.results.length} files to Downloads/newsarchive/legacy.`);

  // A worker that stopped mid-export leaves a stale "running" record; a fresh one means still running.
  const record = updatedAt => popup.evaluate(async (r) => { await chrome.storage.session.set({ legacyExport: r }); }, { state: 'running', updatedAt, results: [] });
  await record(Date.now() - 10 * 60000);
  expect(await popup.textContent('#legacy-result')).toContain('Export incomplete');
  expect(await popup.isDisabled('#legacy-export')).toBe(false);
  await record(Date.now());
  expect(await popup.textContent('#legacy-result')).toContain('Exporting');
  expect(await popup.isDisabled('#legacy-export')).toBe(true);

  // Exporting again, e.g. after an incomplete attempt, rewrites the same files instead of adding copies,
  // and restores one the user deleted in between.
  fs.rmSync(entry.screenshot.path);
  const before = fs.readdirSync(legacy).sort();
  const again = await popup.evaluate(() => chrome.runtime.sendMessage({ action: 'exportLegacy' }));
  expect(again.results.every(r => r.ok)).toBe(true);
  expect(fs.readdirSync(legacy).sort()).toEqual([...before, `${id} Legacy title-screenshot.png`].sort());
  expect(fs.readdirSync(path.join(legacy, `${id}-assets`))).toEqual(['abc123.png']);
  expect(fs.readFileSync(entry.screenshot.path)).toEqual(PNG);
  expect(JSON.parse(fs.readFileSync(path.join(legacy, 'index.json'), 'utf8'))).toEqual(index);
  await popup.close();
});

// The same call the popup's Reader Mode button makes: its file list, read from popup.js.
async function injectReader(popup, url) {
  const files = JSON.parse(/files: (\[[^\]]*'reader\.js'\])/.exec(fs.readFileSync(path.join(EXTENSION, 'popup/popup.js'), 'utf8'))[1].replace(/'/g, '"'));
  await popup.evaluate(async ([u, files]) => {
    const [tab] = await chrome.tabs.query({ url: u });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files });
  }, [url, files]);
}

test('Reader Mode shows the article and changes no cookies or localStorage', async () => {
  const page = await context.newPage();
  await page.goto(`${base}/reader`, { waitUntil: 'load' });
  await page.evaluate(() => { document.cookie = 'seen=1; path=/'; localStorage.setItem('k', 'v'); });
  const state = async () => ({
    cookies: await context.cookies(base),
    storage: await page.evaluate(() => JSON.stringify(localStorage)),
  });
  const before = await state();

  const popup = await openExtensionPage();
  await injectReader(popup, `${base}/reader`);
  await popup.close();

  await page.waitForSelector('#reader-root');
  const text = await page.innerText('#reader-root');
  expect(text).toContain('Reader headline');
  expect(text).toContain('Reader article text.');
  expect(text).not.toContain('Site navigation');
  expect(text).toContain('No article was detected'); // Readability finds no article here, so the fallback says so
  expect(await page.isVisible('nav')).toBe(false); // the page behind the reader is hidden
  // The copy carries none of the page's scripts or inline handlers.
  expect(await page.evaluate(() => document.querySelectorAll('#reader-root script, #reader-root [onclick]').length)).toBe(0);
  expect(await state()).toEqual(before);
  await page.close();
});

test('Reader Mode uses Readability to drop navigation, related articles and ads', async () => {
  const page = await context.newPage();
  await page.goto(`${base}/reader-noisy`, { waitUntil: 'load' });
  await page.evaluate(() => { document.cookie = 'seen=1; path=/'; localStorage.setItem('k', 'v'); });
  const state = async () => ({
    cookies: await context.cookies(base),
    storage: await page.evaluate(() => JSON.stringify(localStorage)),
  });
  const before = await state();
  const popup = await openExtensionPage();
  await injectReader(popup, `${base}/reader-noisy`);
  await popup.close();

  await page.waitForSelector('#reader-root');
  const text = await page.innerText('#reader-root');
  expect(text).toContain('The council voted on Tuesday');
  for (const noise of ['Navigation block', 'Related articles', 'Other story one', 'Advertisement']) expect(text).not.toContain(noise);
  expect(text).not.toContain('No article was detected');
  expect(await page.evaluate(() => document.querySelectorAll('#reader-root script, #reader-root [onclick]').length)).toBe(0);
  expect(await state()).toEqual(before);
  expect(await page.isVisible('nav')).toBe(false);

  await page.click('#reader-exit'); // Exit restores the page
  await page.waitForSelector('#reader-root', { state: 'detached' });
  expect(await page.isVisible('nav')).toBe(true);
  expect(await page.innerText('nav')).toContain('Navigation block');
  await page.close();
});

test("Reader Mode shows Readability's guess, marked as a guess, when neither check finds an article", async () => {
  const page = await context.newPage();
  await page.goto(`${base}/reader-divs`, { waitUntil: 'load' });
  const popup = await openExtensionPage();
  await injectReader(popup, `${base}/reader-divs`);
  await popup.close();

  await page.waitForSelector('#reader-root');
  const text = await page.innerText('#reader-root');
  expect(text).toContain('The bridge reopened on Monday');
  expect(text).toContain('No article was detected');
  expect(text).not.toContain('Could not extract');
  await page.close();
});

/** Send the same archive message as the popup for an already open page. */
async function archiveOpen(url) {
  const popup = await openExtensionPage();
  const send = () => popup.evaluate(async (u) => {
    const [tab] = await chrome.tabs.query({ url: u });
    return chrome.runtime.sendMessage({ action: 'archive', tabId: tab.id });
  }, url);
  return { popup, send };
}

const files = () => fs.readdirSync(downloadsDir, { recursive: true }).filter(f => f.endsWith('.mhtml'));

test('saving is refused in Reader Mode and while the same tab is already being saved', async () => {
  const page = await context.newPage();
  await page.goto(`${base}/reader`, { waitUntil: 'load' });
  const { popup, send } = await archiveOpen(`${base}/reader`);
  const before = files().length;

  await popup.evaluate(async (u) => {
    const [tab] = await chrome.tabs.query({ url: u });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['reader.js'] });
  }, `${base}/reader`);
  await page.waitForSelector('#reader-root');
  expect(await send()).toMatchObject({ success: false, error: 'Exit Reader Mode before saving.' });
  expect(files().length).toBe(before);

  // Leave Reader Mode; the failed save must have freed the tab.
  await page.click('#reader-exit');
  await page.waitForSelector('#reader-root', { state: 'detached' });
  const results = await Promise.all([send(), send()]);
  expect(results.filter(r => r.success).length).toBe(1);
  expect(results.filter(r => !r.success)).toEqual([expect.objectContaining({ error: 'Already saving this tab.' })]);
  expect(files().length).toBe(before + 1);
  await popup.close();
  await page.close();
});

test('saving is refused when Reader Mode is turned on while the page is being scrolled', async () => {
  const url = `${base}/article`;
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'load' });
  const { popup, send } = await archiveOpen(url);
  const before = files().length;

  const saving = send();
  // Scrolling starts only after the first Reader Mode check, so only the check after the capture can refuse.
  await page.waitForFunction(() => window.scrollY > 0);
  await popup.evaluate(async (u) => {
    const [tab] = await chrome.tabs.query({ url: u });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['reader.js'] });
  }, url);
  expect(await saving).toMatchObject({ success: false, error: 'Exit Reader Mode before saving.' });
  expect(files().length).toBe(before);
  await popup.close();
  await page.close();
});

test('the extension has no archive.* access and no bypass action, and saving contacts only the page origin', async () => {
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  expect(manifest.host_permissions).toEqual(['<all_urls>']);
  expect(JSON.stringify(manifest)).not.toMatch(/archive\.(is|ph|today|fo|li|md|vn)/);

  const popup = await openExtensionPage();
  const reply = await popup.evaluate(() =>
    chrome.runtime.sendMessage({ action: 'bypass', tabId: 1 }).catch(() => undefined));
  await popup.close();
  expect(reply).toBeUndefined(); // no handler answers it; a live one would reply { success: false }

  const requested = [];
  const onRequest = r => requested.push(r.url());
  context.on('request', onRequest);
  try {
    expect((await archive(`${base}/article`)).success).toBe(true);
  } finally {
    context.off('request', onRequest);
  }
  expect(requested.filter(u => !u.startsWith(base) && !/^(chrome-extension|data|blob|about):/.test(u))).toEqual([]);
});

test('the extension has no ad blocker: no declarativeNetRequest, no content scripts, and saving works', async () => {
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  expect(manifest.permissions).not.toContain('declarativeNetRequest');
  expect(manifest).not.toHaveProperty('declarative_net_request');
  expect(manifest.content_scripts).toBeUndefined();
  expect(await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts())).toEqual([]);
  expect((await archive(`${base}/article`)).success).toBe(true);
});

// ── Timestamps ────────────────────────────────────────────────────────────

// A TimeStampResp as far as the extension checks it: status 0 (granted), then a token SEQUENCE holding the
// request's message imprint (bytes 5-55 of the request).
const grant = body => Buffer.concat([Buffer.from('303a' + '3003020100' + '3033', 'hex'), body.subarray(5, 56)]);
// What `openssl ts -query -sha256 -cert -no_nonce` writes for `digest`: the fixture with its digest replaced.
const expectedRequest = digest => {
  const probe = fs.readFileSync(path.join(__dirname, '../fixtures/timestamp/probe.tsq'));
  return Buffer.concat([probe.subarray(0, 24), Buffer.from(digest, 'hex'), probe.subarray(24 + 32)]);
};
const setTimestampOption = async on => {
  const popup = await openExtensionPage();
  await popup.evaluate(v => chrome.storage.local.set({ timestampNewSnapshots: v }), on);
  await popup.close();
};

test('the popup offers the timestamp option, off by default and remembered', async () => {
  let popup = await openExtensionPage();
  expect(await popup.isChecked('#timestamp-opt')).toBe(false);
  expect(await popup.textContent('label:has(#timestamp-opt)')).toMatch(/only the snapshot's SHA-256 fingerprint[^]*DigiCert[^]*Certum/);
  await popup.check('#timestamp-opt');
  await popup.close();
  popup = await openExtensionPage();
  expect(await popup.isChecked('#timestamp-opt')).toBe(true);
  await popup.uncheck('#timestamp-opt');
  await popup.close();
  popup = await openExtensionPage();
  expect(await popup.isChecked('#timestamp-opt')).toBe(false);
  await popup.close();
});

test('with the option off nothing is sent to an authority and no .tsr is written', async () => {
  tsaHits.length = 0;
  const response = await archive(`${base}/article`);
  expect(response.success).toBe(true);
  expect(tsaHits).toEqual([]);
  expect(fs.existsSync(`${response.filename}.tsr`)).toBe(false);
});

test('with the option on, sends the exact TimeStampReq to DigiCert, then Certum, and saves the response', async () => {
  await setTimestampOption(true);
  try {
    tsaHits.length = 0;
    tsaReply = hit => (hit.host.startsWith('timestamp.digicert.com') ? null : grant(hit.body)); // DigiCert is down
    const response = await archive(`${base}/article`);
    expect(response.error).toBeUndefined();
    expect(response.success).toBe(true);

    const digest = crypto.createHash('sha256').update(fs.readFileSync(response.filename)).digest('hex');
    expect(tsaHits.map(h => h.host)).toEqual([expect.stringMatching(/^timestamp\.digicert\.com/), expect.stringMatching(/^time\.certum\.pl/)]);
    for (const hit of tsaHits) {
      expect(hit).toMatchObject({ method: 'POST', type: 'application/timestamp-query' });
      expect(hit.body).toEqual(expectedRequest(digest));
    }
    expect(fs.readFileSync(`${response.filename}.tsr`)).toEqual(tsaHits[1].reply);
  } finally {
    await setTimestampOption(false);
  }
});

test('when no authority gives an acceptable response the snapshot and record stay, with no .tsr', async () => {
  await setTimestampOption(true);
  try {
    tsaHits.length = 0;
    // DigiCert answers with a granted response for some other hash; Certum is down.
    tsaReply = hit => (hit.host.startsWith('timestamp.digicert.com') ? grant(expectedRequest('00'.repeat(32))) : null);
    const before = fs.readdirSync(path.join(downloadsDir, 'newsarchive'));
    const response = await archive(`${base}/article`);
    expect(response.success).toBe(false);
    expect(response.error).toMatch(/^Snapshot saved, but it could not be timestamped: DigiCert: .*; Certum: HTTP 500$/);
    expect(tsaHits).toHaveLength(2);
    const added = fs.readdirSync(path.join(downloadsDir, 'newsarchive')).filter(f => !before.includes(f)).sort();
    expect(added).toHaveLength(2);
    expect(added[1]).toBe(`${added[0]}.json`);
    expect(added.some(f => f.endsWith('.tsr'))).toBe(false);
  } finally {
    await setTimestampOption(false);
  }
});

// ── Detecting silent edits ────────────────────────────────────────────────

/** Save `url` with the popup's own Save button; resolves with the response it got and the text-change line it shows. */
async function saveViaPopup(url) {
  const article = await context.newPage();
  await article.goto(url, { waitUntil: 'load' });
  const popup = await openExtensionPage();
  await article.bringToFront(); // the popup saves the active tab
  await popup.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async (m) => (window.__response = await send(m));
  });
  await popup.click('#archive-btn');
  await popup.waitForSelector('#text-change.visible');
  const response = await popup.evaluate(() => window.__response);
  const line = await popup.innerText('#text-change');
  await article.close();
  return { response, line, popup };
}

const diffUrl = key => `chrome-extension://${extensionId}/viewer/diff.html?key=${encodeURIComponent(key)}`;
let editIds = []; // download ids of the saves of /edits, oldest first

test('the same article saved twice is first, then unchanged, and the popup says so', async () => {
  const first = await archive(`${base}/edits`);
  expect(first.success).toBe(true);
  expect(first.textChange).toMatchObject({ status: 'first', key: `${base}/edits` });
  const { response, line, popup } = await saveViaPopup(`${base}/edits`);
  await popup.close();
  expect(response.success).toBe(true);
  expect(response.textChange).toMatchObject({ status: 'unchanged' });
  expect(line).toMatch(/^No change in the extracted article text since /);
  editIds = [first.downloadId, response.downloadId];
});

test('one changed number and one replaced sentence are the only changes shown', async () => {
  routes['/edits'][1] = editsPage(EDITS_V2);
  const response = await archive(`${base}/edits`);
  expect(response.success).toBe(true);
  // 14 -> 16; 13 words out and 7 in for the sentence
  expect(response.textChange).toMatchObject({ status: 'changed', paragraphs: 2, numbers: 1, added: 8, removed: 14, differentView: false });
  editIds.push(response.downloadId);

  const page = await context.newPage();
  const requests = [];
  page.on('request', r => requests.push(r.url()));
  await page.goto(diffUrl(response.textChange.key));
  await page.waitForSelector('#rows .para');
  expect(await page.locator('#rows del').allTextContents()).toEqual(['14', 'The chair promised that noisy work would stop at ten in the evening.']);
  expect(await page.locator('#rows ins').allTextContents()).toEqual(['16', 'No limit on night hours was agreed.']);
  expect(await page.locator('#rows .para').count()).toBe(2);
  expect(await page.locator('#rows .para.changed').count()).toBe(2);
  expect(await page.locator('#rows .same').count()).toBe(4);
  expect(await page.innerText('.note')).toContain('Compares extracted article text only');
  expect(requests.every(u => u.startsWith(`chrome-extension://${extensionId}/`))).toBe(true); // no network request

  // The Open buttons hand Chrome the stored download ids of the two compared saves (the earlier one is the second save).
  await page.evaluate(() => { window.opened = []; chrome.downloads.open = async id => { window.opened.push(id); }; });
  await page.locator('.version button').first().click();
  await page.locator('.version button').last().click();
  expect(await page.evaluate(() => window.opened)).toEqual([editIds[1], editIds[2]]);
  await page.close();
});

test('a changed article names the paragraphs and words in the popup and offers the diff', async () => {
  routes['/edits'][1] = editsPage(EDITS); // the number and the sentence as they were first
  const { response, line, popup } = await saveViaPopup(`${base}/edits`);
  expect(response.textChange).toMatchObject({ status: 'changed', differentView: false });
  expect(line).toMatch(/^Article text changed since .*: \d+ paragraphs?, \+\d+\/-\d+ words/);
  const [diff] = await Promise.all([context.waitForEvent('page'), popup.click('#text-change button')]);
  await diff.waitForURL(diffUrl(response.textChange.key)); // a new page reports an empty URL at first
  await diff.close();
  await popup.close();
});

test('under half the earlier text is a different view, not a plain change', async () => {
  routes['/edits'][1] = editsPage([EDITS[0], EDITS[3]]);
  const { response, line, popup } = await saveViaPopup(`${base}/edits`);
  expect(response.textChange).toMatchObject({ status: 'changed', differentView: true });
  expect(line).toMatch(/paywall, login or cookie view/);
  expect(line).not.toMatch(/^Article text changed since/);
  await popup.close();
});

test('a page that is not an article is saved with its record and is not tracked', async () => {
  const before = files().length;
  const response = await archive(`${base}/reader-divs`);
  expect(response.success).toBe(true);
  expect(response.textChange).toEqual({ status: 'not-tracked' });
  expect(files().length).toBe(before + 1);
  expect(JSON.parse(fs.readFileSync(`${response.filename}.json`, 'utf8')).url).toBe(`${base}/reader-divs`);
  const { line, popup } = await saveViaPopup(`${base}/reader-divs`);
  expect(line).toBe('Article text not found; edits are not tracked for this page.');
  await popup.close();
});

test('when the text store fails the snapshot and record are still saved and the popup says why', async () => {
  await worker.evaluate(() => { indexedDB.open = () => { throw new Error('storage is broken'); }; });
  try {
    const before = files().length;
    const { response, line, popup } = await saveViaPopup(`${base}/edits`);
    await popup.close();
    expect(response.success).toBe(true);
    expect(response.textChange).toEqual({ status: 'unavailable', reason: 'storage is broken' });
    expect(line).toBe('Comparison skipped: storage is broken.');
    expect(files().length).toBe(before + 1);
    expect(fs.existsSync(`${response.filename}.json`)).toBe(true);
  } finally {
    await worker.evaluate(() => { delete indexedDB.open; });
  }
});

test('the diff page shows markup in the article text as literal text and makes no network request', async () => {
  const first = await archive(`${base}/xss`);
  expect(first.textChange.status).toBe('first');
  routes['/xss'][1] = editsPage(XSS_V2);
  const response = await archive(`${base}/xss`);
  expect(response.textChange).toMatchObject({ status: 'changed', paragraphs: 1 });

  const page = await context.newPage();
  const requests = [];
  page.on('request', r => requests.push(r.url()));
  const hitsBefore = hits.length;
  await page.goto(diffUrl(response.textChange.key));
  await page.waitForSelector('#rows .para.changed');
  expect(await page.innerText('#rows')).toContain('<img src=x onerror=window.__xss=1>');
  expect(await page.locator('img').count()).toBe(0);
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  expect(requests.every(u => u.startsWith(`chrome-extension://${extensionId}/`))).toBe(true);
  expect(hits.length).toBe(hitsBefore);
  await page.close();
});

test('the text store keeps at most 500 addresses, dropping the ones saved longest ago', async () => {
  const popup = await openExtensionPage();
  const result = await popup.evaluate(async () => {
    const { getText, putText } = await import(chrome.runtime.getURL('lib/storage.js'));
    const at = i => new Date(Date.UTC(2000, 0, 1, 0, 0, i)).toISOString(); // older than every real save
    for (let i = 0; i < 502; i++) await putText({ key: `cap-${i}`, current: { savedAt: at(i) } });
    const db = await new Promise(r => { const q = indexedDB.open('newsarchive-texts'); q.onsuccess = () => r(q.result); });
    const count = await new Promise(r => { const q = db.transaction('texts').objectStore('texts').count(); q.onsuccess = () => r(q.result); });
    db.close();
    return { count, oldest: await getText('cap-0'), newest: !!(await getText('cap-501')) };
  });
  expect(result.count).toBe(500);
  expect(result.oldest).toBeUndefined();
  expect(result.newest).toBe(true);
  await popup.close();
});

test('a change to only the headline is changed and shown on the diff page', async () => {
  const first = await archive(`${base}/headline`);
  expect(first.textChange.status).toBe('first');
  routes['/headline'][1] = editsPage(EDITS, 'Harbour board approves the new pier budget after review');
  const response = await archive(`${base}/headline`);
  expect(response.textChange).toMatchObject({ status: 'changed', paragraphs: 1, added: 2, removed: 0 });

  const page = await context.newPage();
  await page.goto(diffUrl(response.textChange.key));
  await page.waitForSelector('#rows .para.changed');
  expect(await page.locator('#rows ins').allTextContents()).toEqual(['after review']);
  expect(await page.locator('#rows del').count()).toBe(0);
  expect(await page.locator('#rows .para').count()).toBe(1);
  expect(await page.locator('#rows .para.changed').innerText()).toContain('Harbour board approves the new pier budget after review');
  expect(await page.locator('#rows .same').count()).toBe(EDITS.length);
  await page.close();
});

test('text the page hides with its stylesheet is not shown in Reader Mode and not compared', async () => {
  const hiddenWords = ['DISPLAYNONE', 'VISIBILITYHIDDEN', 'OPACITYZERO'];
  const shown = ['VISIBLEONE', 'CONTENTSKEPT', 'VISIBLETWO'];

  const page = await context.newPage();
  await page.goto(`${base}/hidden`, { waitUntil: 'load' });
  const popup = await openExtensionPage();
  await injectReader(popup, `${base}/hidden`);
  await page.waitForSelector('#reader-root');
  const text = await page.innerText('#reader-root');
  for (const w of shown) expect(text).toContain(w);
  for (const w of hiddenWords) expect(text).not.toContain(w);
  await page.close();
  await popup.close();

  const first = await archive(`${base}/hidden`);
  expect(first.textChange.status).toBe('first');
  const stored = await (async () => {
    const p = await openExtensionPage();
    const row = await p.evaluate(async key => (await import(chrome.runtime.getURL('lib/storage.js'))).getText(key), first.textChange.key);
    await p.close();
    return row.current.paragraphs.join('\n');
  })();
  for (const w of shown) expect(stored).toContain(w);
  for (const w of hiddenWords) expect(stored).not.toContain(w);

  routes['/hidden'][1] = hiddenPage('VISIBILITYEDITED'); // only a hidden paragraph changes
  expect((await archive(`${base}/hidden`)).textChange.status).toBe('unchanged');
});

test('when the timestamp step fails after the comparison the popup still shows the comparison line', async () => {
  const first = await archive(`${base}/tsfail`);
  expect(first.textChange.status).toBe('first');
  await setTimestampOption(true);
  try {
    tsaHits.length = 0;
    tsaReply = () => null; // every authority fails
    const { response, line, popup } = await saveViaPopup(`${base}/tsfail`);
    expect(response.success).toBe(false);
    expect(response.error).toMatch(/^Snapshot saved, but it could not be timestamped: /);
    expect(response.textChange).toMatchObject({ status: 'unchanged' });
    expect(tsaHits.length).toBeGreaterThan(0);
    expect(line).toMatch(/^No change in the extracted article text since /);
    expect(await popup.innerText('#status')).toMatch(/could not be timestamped/);
    await popup.close();
  } finally {
    await setTimestampOption(false);
  }
});

test('Reader Mode keeps the JSON-LD script of the page, so Readability reads its byline', async () => {
  const page = await context.newPage();
  await page.goto(`${base}/ldjson`, { waitUntil: 'load' });
  const popup = await openExtensionPage();
  await injectReader(popup, `${base}/ldjson`);
  await popup.close();
  await page.waitForSelector('#reader-root');
  expect(await page.innerText('.reader-byline')).toBe('Jane JSONLDBYLINE');
  expect(await page.innerText('#reader-root')).not.toContain('No article was detected');
  await page.close();
});

test('a child that sets visibility: visible under a hidden wrapper is shown and compared, the wrapper own text is not', async () => {
  const page = await context.newPage();
  await page.goto(`${base}/vis-child`, { waitUntil: 'load' });
  const popup = await openExtensionPage();
  await injectReader(popup, `${base}/vis-child`);
  await page.waitForSelector('#reader-root');
  const text = await page.innerText('#reader-root');
  for (const w of ['FIRSTVISIBLE', 'CHILDSHOWN', 'LASTVISIBLE']) expect(text).toContain(w);
  expect(text).not.toContain('WRAPPEROWN');
  await page.close();

  const first = await archive(`${base}/vis-child`);
  expect(first.textChange.status).toBe('first');
  const row = await popup.evaluate(async key => (await import(chrome.runtime.getURL('lib/storage.js'))).getText(key), first.textChange.key);
  await popup.close();
  const stored = row.current.paragraphs.join('\n');
  expect(stored).toContain('CHILDSHOWN');
  expect(stored).not.toContain('WRAPPEROWN');
});

test("Reader Mode's best-guess copy leaves out text a rule hides through its container", async () => {
  const page = await context.newPage();
  await page.goto(`${base}/locked`, { waitUntil: 'load' });
  const popup = await openExtensionPage();
  await injectReader(popup, `${base}/locked`);
  await popup.close();
  await page.waitForSelector('#reader-root');
  const text = await page.innerText('#reader-root');
  expect(text).toContain('Teaser text only.');
  expect(text).toContain('No article was detected; showing a best guess.');
  expect(text).not.toContain('LOCKEDREST');
  await page.close();
});

test('an edit to only the visible h1 is changed when the metadata title stays the same', async () => {
  const first = await archive(`${base}/h1only`);
  expect(first.textChange.status).toBe('first');
  routes['/h1only'][1] = h1Page('Harbour board approves the new pier budget after a long review');
  const response = await archive(`${base}/h1only`);
  expect(response.textChange).toMatchObject({ status: 'changed', paragraphs: 1, added: 2, removed: 0 });

  const page = await context.newPage();
  await page.goto(diffUrl(response.textChange.key));
  await page.waitForSelector('#rows .para.changed');
  expect(await page.locator('#rows ins').allTextContents()).toEqual(['a long']);
  expect(await page.locator('#rows .para').count()).toBe(1);
  expect(await page.locator('#rows .headline').innerText()).toBe('Harbour board approves the new pier budget');
  await page.close();
});

test('a line break inside the h1 is read as a space, so the h1 still equals the title', async () => {
  const first = await archive(`${base}/br`);
  const { current } = await storedRow(first.textChange.key);
  expect(current.headline).toBe('Harbour board approves the new pier budget');
  expect(current.paragraphs.filter(p => p === current.headline).length).toBe(1);
});

test('block elements inside the h1 are read with a space between them, so the h1 still equals the title', async () => {
  const first = await archive(`${base}/blockspans`);
  const { current } = await storedRow(first.textChange.key);
  expect(current.headline).toBe('Harbour board approves the new pier budget');
  expect(current.paragraphs.filter(p => p === current.headline).length).toBe(1);
  expect(current.paragraphs.length).toBe(EDITS.length + 1); // no run-together copy of the h1 from Readability's article
});

test('an edit to only the h1, after it first equalled the title, is a word diff of the headline', async () => {
  const first = await archive(`${base}/h1match`);
  expect(first.textChange.status).toBe('first');
  routes['/h1match'][1] = h1Page('Harbour board approves the new pier budget after a long review');
  const response = await archive(`${base}/h1match`);
  expect(response.textChange).toMatchObject({ status: 'changed', paragraphs: 1, added: 4, removed: 0 });

  const page = await context.newPage();
  await page.goto(diffUrl(response.textChange.key));
  await page.waitForSelector('#rows .para.changed');
  expect(await page.locator('#rows ins').allTextContents()).toEqual(['after a long review']);
  expect(await page.locator('#rows del').count()).toBe(0);
  expect(await page.locator('#rows .para').count()).toBe(1);
  expect(await page.locator('#rows .headline').innerText()).toBe('Harbour board approves the new pier budget');
  await page.close();
});

for (const layout of ['header', 'h2', 'h1', 'hidden']) {
  test(`behind a masthead h1 and a stale og:title, a one-word edit of the headline (${layout}) is a word diff of the headline`, async () => {
    const first = await archive(`${base}/masthead-${layout}`);
    expect(first.textChange.status).toBe('first');
    routes[`/masthead-${layout}`][1] = mastheadPage(layout, 'Harbour board rejects the new pier budget');
    const response = await archive(`${base}/masthead-${layout}`);
    expect(response.textChange).toMatchObject({ status: 'changed', paragraphs: 1, added: 1, removed: 1 });

    const { current, previous } = await storedRow(response.textChange.key);
    expect([previous.headline, current.headline]).toEqual([MASTHEAD_TITLE, 'Harbour board rejects the new pier budget']); // no hidden heading, no hidden part
    const page = await context.newPage();
    await page.goto(diffUrl(response.textChange.key));
    await page.waitForSelector('#rows .para.changed');
    expect(await page.locator('#rows del').allTextContents()).toEqual(['approves']);
    expect(await page.locator('#rows ins').allTextContents()).toEqual(['rejects']);
    expect(await page.locator('#rows .para').count()).toBe(1);
    await page.close();
  });
}

test('behind a masthead h1 and a stale og:title, a headline outside the article rewritten in full is changed', async () => {
  const first = await archive(`${base}/masthead-rewrite`);
  expect(first.textChange.status).toBe('first');
  routes['/masthead-rewrite'][1] = mastheadPage('header', 'Ferry service resumes next spring'); // no word shared with the og:title
  expect((await archive(`${base}/masthead-rewrite`)).textChange.status).toBe('changed');
});

/** The stored text row of an address (from the extension's own storage). */
async function storedRow(key) {
  const p = await openExtensionPage();
  const row = await p.evaluate(async k => (await import(chrome.runtime.getURL('lib/storage.js'))).getText(k), key);
  await p.close();
  return row;
}

test("Reader Mode's header takes the headline, byline and date the page shows, not a hidden logo h1 or a date in a menu", async () => {
  const page = await context.newPage();
  await page.goto(`${base}/reader-hidden`, { waitUntil: 'load' });
  const popup = await openExtensionPage();
  await injectReader(popup, `${base}/reader-hidden`);
  await popup.close();
  await page.waitForSelector('#reader-root');
  expect(await page.innerText('.reader-headline')).toBe('Visible headline');
  expect(await page.innerText('.reader-byline')).toBe('Visible byline');
  expect(await page.innerText('.reader-date')).toBe('Visible date');
  await page.close();
});

test('a title and an h1 that differ only in letter case or by text-transform are one stored headline', async () => {
  for (const route of ['caps', 'case', 'brcase']) {
    const first = await archive(`${base}/${route}`);
    expect(first.textChange.status).toBe('first');
    const { current } = await storedRow(first.textChange.key);
    expect(current.paragraphs.length).toBe(EDITS.length + 1);
    expect(current.paragraphs[0]).toBe(route === 'caps' ? 'Harbour board approves the new pier budget' : 'Harbour Board Approves The New Pier Budget');
    expect(current.headline).toBe('Harbour board approves the new pier budget'); // raw text, as written in the page
  }
});

test('a JSON-LD script inside a hidden element is kept, so Readability reads its byline', async () => {
  const page = await context.newPage();
  await page.goto(`${base}/ldhidden`, { waitUntil: 'load' });
  const popup = await openExtensionPage();
  await injectReader(popup, `${base}/ldhidden`);
  await popup.close();
  await page.waitForSelector('#reader-root');
  expect(await page.innerText('.reader-byline')).toBe('Jane HIDDENLDBYLINE');
  await page.close();
});

test('script source in a hidden wrapper does not make a teaser count as an article', async () => {
  const response = await archive(`${base}/ldteaser`);
  expect(response.success).toBe(true);
  expect(response.textChange).toEqual({ status: 'not-tracked' });
});

test('a Readability failure or missing libraries during a save is unavailable with the reason, not not-tracked', async () => {
  // Injected after the libraries, in the same isolated world as the extension's scripts.
  const breakAfterInjection = mode => worker.evaluate(m => {
    globalThis.realExecuteScript ??= chrome.scripting.executeScript;
    chrome.scripting.executeScript = async injection => {
      const result = await globalThis.realExecuteScript.call(chrome.scripting, injection);
      if (injection.files) {
        await globalThis.realExecuteScript.call(chrome.scripting, { target: injection.target, args: [m], func: mode => {
          if (mode === 'throw') Readability = function () { throw new Error('parser broke'); }; else isProbablyReaderable = undefined;
        } });
      }
      return result;
    };
  }, mode);
  try {
    for (const [mode, reason] of [['throw', 'parser broke'], ['missing', 'Readability is not loaded']]) {
      await breakAfterInjection(mode);
      const { response, line, popup } = await saveViaPopup(`${base}/edits`);
      await popup.close();
      expect(response.success).toBe(true);
      expect(response.textChange).toEqual({ status: 'unavailable', reason });
      expect(line).toBe(`Comparison skipped: ${reason}.`);
    }
  } finally {
    await worker.evaluate(() => { chrome.scripting.executeScript = globalThis.realExecuteScript; });
  }
});

test('Reader Mode still shows the page article when Readability throws', async () => {
  const page = await context.newPage();
  await page.goto(`${base}/reader`, { waitUntil: 'load' });
  const popup = await openExtensionPage();
  await popup.evaluate(async u => {
    const [tab] = await chrome.tabs.query({ url: u });
    const target = { tabId: tab.id };
    await chrome.scripting.executeScript({ target, files: ['vendor/readability/Readability-readerable.js', 'vendor/readability/Readability.js', 'article.js'] });
    await chrome.scripting.executeScript({ target, func: () => { Readability = function () { throw new Error('parser broke'); }; } });
    await chrome.scripting.executeScript({ target, files: ['reader.js'] });
  }, `${base}/reader`);
  await popup.close();
  await page.waitForSelector('#reader-root');
  const text = await page.innerText('#reader-root');
  expect(text).toContain('Reader article text.');
  expect(text).toContain('No article was detected');
  await page.close();
});

// ── Comparing two snapshot files (viewer/compare.html) ────────────────────

const NOTE = 'Compares extracted article text only, not the saved files: the .mhtml and .tsr files are the evidence, this comparison is not.';
const CMP_V2 = EDITS.map((p, i) => (i === 2 ? p.replace('The chair promised that noisy work would stop at ten in the evening.', 'No limit on night hours was agreed.') : p));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let cmpDir; // crafted copies of saved files
afterAll(() => { if (cmpDir) fs.rmSync(cmpDir, { recursive: true, force: true }); });

let pair;
/**
 * Two saves of /cmp by the real extension, made on first use so that each test runs alone: `a` (earlier) and `b`
 * (later, one sentence replaced), each [mhtml, record], and the key of their stored texts.
 */
async function savedPair() {
  if (pair) return pair;
  const a = await saveViaPopup(`${base}/cmp`); // the compare page reads the files, so any save path will do
  await a.popup.close();
  expect(a.response.success).toBe(true);
  await sleep(1100); // the records tell the saves apart by the second
  routes['/cmp'][1] = cmpPage(CMP_V2);
  const b = await archive(`${base}/cmp`);
  routes['/cmp'][1] = cmpPage(EDITS);
  expect(b.success).toBe(true);
  expect(b.textChange).toMatchObject({ status: 'changed', paragraphs: 1 });
  pair = { a: [a.response.filename, `${a.response.filename}.json`], b: [b.filename, `${b.filename}.json`], key: b.textChange.key };
  return pair;
}

/** Copy of a saved file with `edit` applied to its text (bytes kept as they are), written under cmpDir. */
function craft(file, name, edit) {
  cmpDir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'newsarchive-cmp-'));
  const out = path.join(cmpDir, name);
  fs.writeFileSync(out, edit(fs.readFileSync(file, 'latin1')), 'latin1');
  return out;
}
const dropPart = (location) => text => {
  const marker = '--' + /boundary="([^"]+)"/.exec(text)[1];
  return text.split(marker).filter(part => !part.includes(`Content-Location: ${location}\r\n`)).join(marker);
};

const compareUrl = () => `chrome-extension://${extensionId}/viewer/compare.html`;
/** Open the compare page and choose files: `{ earlier: [mhtml, record, tsr], later: [...] }` (a missing entry is skipped). */
async function compareFiles(sides) {
  const page = await context.newPage();
  await page.goto(compareUrl());
  for (const [slot, files] of Object.entries(sides)) {
    for (const [i, kind] of ['mhtml', 'record', 'tsr'].entries()) {
      if (files[i]) await page.setInputFiles(`#slot-${slot} .f-${kind}`, files[i]);
    }
  }
  return page;
}
// Both files are read: the message is set and is no longer the prompt the page shows before.
const settled = page => page.waitForFunction(() => !['', 'Choose a snapshot in each slot to compare them.'].includes(document.getElementById('message').textContent));
const info = (page, slot) => page.innerText(`#slot-${slot} .info`);

test('the popup opens the compare page, which has an Earlier and a Later slot', async () => {
  const popup = await openExtensionPage();
  const [page] = await Promise.all([context.waitForEvent('page'), popup.click('#compare-link')]);
  await popup.close();
  await page.waitForLoadState();
  expect(page.url()).toBe(compareUrl());
  expect(await page.locator('.slot h2').allTextContents()).toEqual(['Earlier snapshot', 'Later snapshot']);
  for (const slot of ['earlier', 'later']) {
    expect(await page.locator(`#slot-${slot} input[type=file]`).evaluateAll(l => l.map(i => i.accept))).toEqual(['.mhtml', '.json', '.tsr']);
  }
  await page.close();
});

test('two saves with one edited sentence: that sentence is a word-level change, the rest is unchanged, as in diff.html', async () => {
  const cmpFiles = await savedPair();
  const page = await compareFiles({ earlier: cmpFiles.a, later: cmpFiles.b });
  await settled(page);
  expect(await page.locator('#rows del').allTextContents()).toEqual(['The chair promised that noisy work would stop at ten in the evening.']);
  expect(await page.locator('#rows ins').allTextContents()).toEqual(['No limit on night hours was agreed.']);
  expect(await page.locator('#rows .para').count()).toBe(1);
  expect(await page.locator('#rows .para.changed').count()).toBe(1);
  expect(await page.locator('#rows .same').count()).toBe(EDITS.length - 1);
  expect(await page.locator('#rows .headline').count()).toBe(1);
  const message = await page.innerText('#message');
  const rows = await page.innerHTML('#rows');

  const diff = await context.newPage();
  await diff.goto(diffUrl(cmpFiles.key));
  await diff.waitForSelector('#rows .para');
  expect(message).toBe(await diff.innerText('#message'));
  expect(rows).toBe(await diff.innerHTML('#rows'));
  expect(await diff.innerText('#note')).toBe(NOTE);
  await diff.close();

  // The wording the page always shows.
  expect(await page.innerText('#note')).toBe(NOTE);
  expect(await page.innerText('#version')).toBe(`Extension version ${await page.evaluate(() => chrome.runtime.getManifest().version)}.`);
  const differences = await page.innerText('#differences');
  for (const part of ['JSON-LD', 'byline', '1280 px', 'live tab', 'adoptedStyleSheets']) expect(differences).toContain(part);
  await page.close();

  // Without changes the result is only this line.
  const same = await compareFiles({ earlier: [cmpFiles.a[0]], later: [cmpFiles.a[0]] });
  await settled(same);
  expect(await same.innerText('#message')).toBe('No change in the extracted article text.');
  expect(await same.locator('#rows .para').count()).toBe(0);
  await same.close();
});

test('the text read from a file equals the text stored at save time, for hidden and styled text', async () => {
  const cases = [
    ['/cmp-other', ['EXTHIDDEN', 'STYLEHIDDEN', 'ATTRHIDDEN'], []], // external stylesheet, <style> element, style attribute
    ['/vis-child', ['WRAPPEROWN'], ['CHILDSHOWN']],
    ['/caps', [], ['Harbour board approves the new pier budget']], // h1 with text-transform: raw case
    ['/hidden', ['DISPLAYNONE', 'VISIBILITYHIDDEN', 'OPACITYZERO'], ['CONTENTSKEPT']],
  ];
  for (const [route, absent, present] of cases) {
    const saved = await archive(`${base}${route}`);
    expect(saved.success).toBe(true);
    const stored = (await storedRow(saved.textChange.key)).current;
    const page = await compareFiles({ earlier: [saved.filename], later: [saved.filename] });
    await settled(page);
    expect(await page.locator('#slot-earlier .slot-title').innerText()).toBe(stored.title);
    expect(await page.locator('#slot-earlier .slot-headline').innerText()).toBe(stored.headline);
    expect(await page.locator('#rows p').allTextContents()).toEqual(stored.paragraphs);
    const text = await page.innerText('body');
    for (const word of absent) expect(text).not.toContain(word);
    for (const word of present) expect(text).toContain(word);
    await page.close();
  }
});

test('a JSON-LD title is the one documented difference from the stored text', async () => {
  const saved = await archive(`${base}/cmp-ld`);
  const stored = (await storedRow(saved.textChange.key)).current;
  expect(stored.title).toBe('JSON-LD headline of the pier story'); // read from the live page
  const page = await compareFiles({ earlier: [saved.filename], later: [saved.filename] });
  await settled(page);
  expect(await page.locator('#slot-earlier .slot-title').innerText()).toBe('Harbour board approves the new pier budget'); // the file holds no scripts
  expect(await page.locator('#rows p').allTextContents()).toEqual(stored.paragraphs.slice(1)); // only the title line differs
  expect(await page.locator('#slot-earlier .slot-headline').innerText()).toBe(stored.headline);
  await page.close();
});

test('a stylesheet that is not in the file stops the reading, and hidden text never shows', async () => {
  const cmpFiles = await savedPair();
  const broken = craft(cmpFiles.a[0], 'no-css.mhtml', dropPart(`${base}/css/cmp.css`));
  // both sides are cut, so that no frame of an intact file holds the hidden text
  const page = await compareFiles({ earlier: [broken], later: [craft(cmpFiles.b[0], 'no-css-later.mhtml', dropPart(`${base}/css/cmp.css`))] });
  await page.waitForSelector('#slot-later .error');
  await page.waitForSelector('#slot-earlier .error');
  const error = await page.innerText('#slot-earlier .error');
  expect(error).toContain('no-css.mhtml');
  expect(error).toContain(`${base}/css/cmp.css`);
  expect(error).toContain('is not in the file');
  expect(await page.locator('#rows *').count()).toBe(0);
  expect(await page.locator('#frame-earlier iframe').count()).toBe(0);
  for (const word of ['EXTHIDDEN', 'STYLEHIDDEN', 'ATTRHIDDEN']) expect(await page.content()).not.toContain(word);
  expect(await page.innerText('#slot-later .error')).toContain('no-css-later.mhtml');
  await page.close();
});

// A file is read with its <style> elements where Chrome put them, and again after its linked stylesheets: a <style> that
// hid text by coming after a <link>, or showed it by coming before one, makes the two readings differ. A cascade layer
// that both declare is refused before, since its order can differ from both readings.
test("a page whose text depends on where its <style> elements were is refused, and its hidden text never shows", async () => {
  const lost = "Chrome's file does not keep where the page's <style> elements were, and";
  const causes = {
    '/order-link-style': `${lost} what the page shows depends on it, so it is not read (text it hides could show)`,
    '/order-style-link': `${lost} what the page shows depends on it, so it is not read (text it hides could show)`,
    '/order-layers': `${lost} the order of the cascade layer w, which both they and its linked stylesheets declare, depends on it, so it is not read (text it hides could show)`,
    // told apart from the linked side by its element, not by its data: address, which is the same
    '/order-layers-same': `${lost} the order of the cascade layer w, which both they and its linked stylesheets declare, depends on it, so it is not read (text it hides could show)`,
  };
  for (const [route, cause] of Object.entries(causes)) {
    const saved = await archive(`${base}${route}`);
    expect(saved.success).toBe(true);
    // the live tab showed `.t` only with the <link> after the <style>
    expect((await storedRow(saved.textChange.key)).current.paragraphs.some(p => p.includes('ORDERED'))).toBe(route === '/order-style-link');
    const page = await compareFiles({ earlier: [saved.filename], later: [saved.filename] });
    await page.waitForFunction(() => document.querySelectorAll('.info .error').length === 2 || document.getElementById('message').textContent.startsWith('No change'));
    expect(await page.content()).not.toContain('ORDERED');
    expect(await page.innerText('#slot-earlier .error')).toBe(`${path.basename(saved.filename)}: ${cause}`);
    expect(await page.locator('#frame-earlier iframe, #frame-later iframe').count()).toBe(0);
    await page.close();
  }
  // A page whose <style> and linked stylesheet set nothing in common reads the same both ways.
  const cmpFiles = await savedPair();
  const page = await compareFiles({ earlier: [cmpFiles.a[0]], later: [cmpFiles.a[0]] });
  await settled(page);
  expect(await page.innerText('#message')).toBe('No change in the extracted article text.');
  expect(await page.locator('#frame-earlier iframe').count()).toBe(1);
  await page.close();
});

// A value that uses a custom property comes from two declarations, and each reading can order one of them wrongly.
test('a page whose hidden text depends on a custom property that its <style>s and its linked stylesheets set to different values is refused', async () => {
  const settledOrError = page => page.waitForFunction(() => document.querySelectorAll('.info .error').length === 2 || document.getElementById('message').textContent.startsWith('No change'));
  const saved = await archive(`${base}/order-var`);
  expect(saved.success).toBe(true);
  expect((await storedRow(saved.textChange.key)).current.paragraphs.join(' ')).not.toContain('ORDERED'); // hidden in the live tab
  let page = await compareFiles({ earlier: [saved.filename], later: [saved.filename] });
  await settledOrError(page);
  expect(await page.content()).not.toContain('ORDERED');
  expect(await page.innerText('#slot-earlier .error')).toBe(`${path.basename(saved.filename)}: Chrome's file does not keep where the page's <style> elements were, and the value of the custom property --d, which both they and its linked stylesheets set and which decides whether text shows, depends on it, so it is not read (text it hides could show)`);
  expect(await page.locator('#frame-earlier iframe, #frame-later iframe').count()).toBe(0);
  await page.close();

  // The same when the custom property chooses an animation that hides the text.
  const animated = await archive(`${base}/order-animation`);
  expect(animated.success).toBe(true);
  expect((await storedRow(animated.textChange.key)).current.paragraphs.join(' ')).not.toContain('ORDERED'); // hidden in the live tab
  page = await compareFiles({ earlier: [animated.filename], later: [animated.filename] });
  await settledOrError(page);
  expect(await page.content()).not.toContain('ORDERED');
  expect(await page.locator('#frame-earlier iframe, #frame-later iframe').count()).toBe(0);
  expect(await page.innerText('#slot-earlier .error')).toBe(`${path.basename(animated.filename)}: Chrome's file does not keep where the page's <style> elements were, and the value of the custom property --a, which both they and its linked stylesheets set and which decides whether text shows, depends on it, so it is not read (text it hides could show)`);
  await page.close();

  // Set on both sides but used only by a color, or used by display but set on one side, or set to one value on both
  // sides: read.
  for (const route of ['/order-var-color', '/order-var-same']) {
    const control = await archive(`${base}${route}`);
    const stored = (await storedRow(control.textChange.key)).current;
    expect(stored.paragraphs.join(' ')).toContain('ORDERED');
    page = await compareFiles({ earlier: [control.filename], later: [control.filename] });
    await settledOrError(page);
    expect(await page.locator('.info .error').allInnerTexts()).toEqual([]);
    expect(await page.locator('#rows p').allTextContents()).toEqual(stored.paragraphs);
    await page.close();
  }
});

// Hand-made files with cid: stylesheets (the <style>s) and linked ones, read by readSnapshotText in the compare page.
test('a custom property both sides set to different values is refused when what hides text uses it, in any way, and only then, as is a custom function, and no frame is left', async () => {
  const file = ({ cid, links, attr = '', parts = {}, body = '' }) => {
    const at = 'http://127.0.0.1:1/article';
    const all = [
      ['text/html', at, `<!DOCTYPE html><html><head><title>Harbour board approves the new pier budget</title>${cid.map((_, i) => `<link rel="stylesheet" href="cid:s${i}">`).join('')}${links.map((_, i) => `<link rel="stylesheet" href="l${i}.css">`).join('')}</head>`
        + `<body><article><h1>Harbour board approves the new pier budget</h1>${EDITS.map(p => `<p>${p}</p>`).join('')}<p class="t" style="${attr}">${sentence('VARHIDDEN')}</p></article>${body}</body></html>`],
      ...cid.map((css, i) => ['text/css', `cid:s${i}`, css]),
      ...links.map((css, i) => ['text/css', `http://127.0.0.1:1/l${i}.css`, css]),
      ...Object.entries(parts).map(([address, css]) => ['text/css', address, css]),
    ];
    return `From: <Saved by Blink>\r\nSnapshot-Content-Location: ${at}\r\nMIME-Version: 1.0\r\nContent-Type: multipart/related;\r\n\ttype="text/html";\r\n\tboundary="----b----"\r\n\r\n`
      + all.map(([type, address, body]) => `------b----\r\nContent-Type: ${type}\r\nContent-Location: ${address}\r\n\r\n${body}\r\n`).join('') + '------b------\r\n';
  };
  const refused = {
    direct: { cid: ['.t { --d: none }'], links: ['.t { --d: block; display: var(--d) }'] },
    fallback: { cid: ['.t { --d: none }'], links: ['.t { --d: block }', '.t { display: var(--x, var(--d)) }'] },
    'through another': { cid: ['.t { --d: none }'], links: ['.t { --d: block; --x: var(--d) } .t { opacity: var(--x) }'] },
    'style attribute': { cid: ['.t { --d: none }'], links: ['.t { --d: block }'], attr: 'display: var(--d)' },
    'through a style attribute': { cid: ['.t { --d: none }'], links: ['.t { --d: block; display: var(--x) }'], attr: '--x: var(--d)' },
    'style query': { cid: ['article { --d: none }'], links: ['article { --d: block } @container style(--d: none) { .t { display: none } }'] },
    nested: { cid: ['@media screen { .t { --d: hidden } }'], links: ['@layer x { .t { --d: visible } } @supports (display: block) { .t { & { visibility: var(--d) } } }'] },
    imported: { cid: ['@import url(i.css);'], links: ['.t { content-visibility: var(--d) }', '.t { --d: visible }'], parts: { 'http://127.0.0.1:1/i.css': '.t { --d: hidden }' } },
    escaped: { cid: ['.t { --d: 1 }'], links: ['.t { --d: 0; opacity: var(--\\64) }'] },
    'animation-name': { cid: ['.t { --d: none }'], links: ['.t { --d: hide; animation-name: var(--d) } @keyframes hide { to { opacity: 0 } }'] },
    'animation-fill-mode': { cid: ['.t { --d: forwards; animation: none }'], links: ['.t { --d: none }', '.t { animation-name: hide; animation-duration: 0s; animation-fill-mode: var(--d) } @keyframes hide { to { opacity: 0 } }'] },
    all: { cid: ['.t { --d: initial }'], links: ['.t { --d: unset; all: var(--d) }'] },
    'if()': { cid: ['.t { --d: a }'], links: ['.t { --d: b; display: if(style(--d: a): none; else: block) }'] },
    // a registration is a value too: the <style>s register block and the link none, with the link between them
    '@property': { cid: ['@property --d { syntax: "*"; inherits: true; initial-value: block }', '.t { display: var(--d) }'], links: ['@property --d { syntax: "*"; inherits: true; initial-value: none } .t { display: block }'] },
    // the sides are told apart by element: the <style> has the text, so the data: address, of the first link
    'the text of a linked one': { cid: ['.t { --d: none }'], links: ['.t { --d: none }', '.t { --d: block; display: var(--d) }'] },
  };
  const read = {
    'a color': { cid: ['.t { --d: red }'], links: ['.t { --d: blue; --x: var(--d); color: var(--x) }'] },
    'one side': { cid: ['.t { --e: red }'], links: ['.t { --d: block; display: var(--d) }'] },
    'a style attribute and one side': { cid: ['.t { --e: red }'], links: ['.t { --d: block; display: var(--d) }'], attr: '--d: none' },
    'a style query around a color': { cid: ['article { --d: a }'], links: ['article { --d: b } @container style(--d: a) { .t { color: red } }'] },
    // one value on both sides, which order cannot change
    'the same text': { cid: ['.t { --d: block; display: var(--d) }'], links: ['.t { --d: block; display: var(--d) }'] },
    'the same value, written otherwise': { cid: ['.t{--d:block}'], links: ['.t { --d:  block !important; display: var(--d) }'] },
    '@property, the same on both sides': { cid: ['@property --d { syntax: "*"; inherits: true; initial-value: block } .t { display: var(--d) }'], links: ['@property --d { syntax: "*"; inherits: true; initial-value: block }'] },
    // its descriptors set nothing that hides text
    '@position-try': { cid: ['.t { --d: block; position-try-fallbacks: --p }'], links: ['@position-try --p { top: anchor(bottom); margin: var(--d) } .t { --d: 1px }'] },
  };
  // a custom function is not analysed
  const fn = { '@function': { cid: ['@function --f() { result: none }'], links: ['.t { display: --f() }'] } };
  // The file's parse puts the last <link> in a <style>, as text; its serialization nests the second <form>, which the
  // frame's parse drops, so there the <style> is MathML and the <link> a stylesheet link.
  const reparsed = { reparsed: { cid: ['.u { color: red }'], links: ['.t { display: block }'], body: '<form><math><mtext></form><form><mglyph><style></math><link rel="stylesheet" href="data:text/css,.u{color:blue}">' } };
  const page = await context.newPage();
  await page.goto(compareUrl());
  const files = Object.fromEntries(Object.entries({ ...refused, ...read, ...fn, ...reparsed }).map(([name, c]) => [name, file(c)]));
  // each result is the error or null, and the number of frames then left in the host
  const results = await page.evaluate(async files => {
    const { readSnapshotText } = await import(chrome.runtime.getURL('viewer/snapshot-text.js'));
    const host = document.getElementById('frame-earlier'), out = {};
    for (const [name, text] of Object.entries(files)) {
      let error = null;
      try { await readSnapshotText(new TextEncoder().encode(text), host); } catch (err) { error = err.message; }
      out[name] = [error, host.children.length];
    }
    return out;
  }, files);
  const lost = "Chrome's file does not keep where the page's <style> elements were, and";
  const cause = `${lost} the value of the custom property --d, which both they and its linked stylesheets set and which decides whether text shows, depends on it, so it is not read (text it hides could show)`;
  expect(results).toEqual({
    ...Object.fromEntries(Object.keys(refused).map(name => [name, [cause, 0]])),
    ...Object.fromEntries(Object.keys(read).map(name => [name, [null, 1]])),
    '@function': [`${lost} its stylesheets define the custom function --f, whose result can depend on it and is not checked, so it is not read (text it hides could show)`, 0],
    reparsed: [`${lost} which of its 2 stylesheet links were <style> elements cannot be told in the page laid out, which has 3, so it is not read (text it hides could show)`, 0],
  });
  await page.close();
});

test("a <style> that imports a stylesheet by a relative address reads it against the page's address", async () => {
  const saved = await archive(`${base}/style-import`);
  expect(saved.success).toBe(true);
  const stored = (await storedRow(saved.textChange.key)).current;
  const page = await compareFiles({ earlier: [saved.filename], later: [saved.filename] });
  await page.waitForFunction(() => document.querySelector('.info .error') || document.getElementById('message').textContent.startsWith('No change'));
  expect(await page.locator('.info .error').allInnerTexts()).toEqual([]);
  expect(await page.locator('#rows p').allTextContents()).toEqual(stored.paragraphs);
  expect(await page.innerText('body')).not.toContain('STYLEIMPORTHIDDEN');
  await page.close();
});

// Hand-made files (tests/fixtures/mhtml/crafted) whose page hides the sentence with HIDDEN<NAME> in it. Each one that is
// read hides it in a way that a stylesheet Chrome ignores, an @import condition, a <noscript>, an @charset, a decoy
// part at the address without the page's <base href> or a rewrite of an address that Chrome reads inside a CSS string
// (after a comment, an escaped quote or a string that a newline ends) could undo, or keeps it in a shadow root, whose
// text is not article text; or with a selector that a rewrite of an image address could undo (an @namespace, a style()
// query, an img src) or that matches next to a <noscript> or a <link> (sibling-selectors, twice); data-link hides it
// with a stylesheet linked at a data: address, which Chrome reads from the page. The import-* ones that are refused
// hide it with a stylesheet imported in a form that Chrome reads but the rewrite of addresses does not, or import it 25
// or 10 times a level, or 3000 times in one <style> in that form (import-many, refused by its count before the page is
// parsed) or 1001 times written with an escape in a linked stylesheet (import-escaped-many, refused by its count before
// the page is laid out); data-link-imports imports 1001 times from a base64 data: stylesheet (refused by its count, too);
// shadow-hosts hides it with shadow roots.
const CRAFTED = path.join(__dirname, '../fixtures/mhtml/crafted');
const marker = name => `HIDDEN${name.replace(/\W/g, '').toUpperCase()}`;

test('text a hand-made file hides never shows, and a file that cannot be read faithfully is refused by name', async () => {
  const fixture = name => ({ name, file: path.join(CRAFTED, `${name}.mhtml`), hidden: marker(name) });
  const read = ['alternate-stylesheet', 'disabled-link', 'link-type', 'late-import', 'import-supports', 'import-layer',
    'noscript-link', 'noscript-escape', 'charset-utf16', 'integrity', 'base-link', 'base-import', 'shadow-no-light-text',
    'string-url', 'string-url-single', 'string-import', 'comment-quote', 'escaped-quote', 'bad-string', 'namespace-url',
    'namespace-default', 'namespace-linked', 'style-query-url', 'style-query-two-urls', 'img-src', 'sibling-selectors', 'data-link'].map(fixture);
  // A stylesheet of 3 MB, over the 2 MB that Chrome allows some URLs, still applies from its data: address.
  const big = { ...fixture('charset-utf16'), name: 'big-stylesheet' };
  big.file = craft(big.file, 'big-stylesheet.mhtml', t => t.replace('@charset "utf-16";', '.pad { color: red }\n'.repeat(160000)));
  read.push(big);
  const refused = {
    'two-parts-one-address': 'the file has two parts at http://127.0.0.1:1/a.css, so which one the page used is not known',
    'stylesheet-not-css': 'the stylesheet http://127.0.0.1:1/a.css is text/html in the file, not text/css',
    'address-not-url': 'the address it was saved from (not a url) is not a URL',
    ...Object.fromEntries(['import-escaped', 'import-escaped-url', 'import-no-space', 'import-comment', 'import-in-linked-sheet'].map(name =>
      [name, 'the stylesheet http://127.0.0.1:1/a.css did not load from the file, so the page cannot be read faithfully (text it hides could show)'])),
    'import-fan-out': 'the page rebuilt from the file would be over 128 MB (it uses a stylesheet many times, and each use is a copy), so it is not read',
    ...Object.fromEntries(['import-wide', 'import-many', 'import-escaped-many', 'data-link-imports'].map(name =>
      [name, "the page's stylesheets import other stylesheets more than 1000 times in all (each use of a stylesheet counts), so it is not read"])),
    'shadow-hosts': 'the page has text inside an element with a shadow root (<news-open>), which decided what of that text showed and is not kept in the file, so text it hides could show',
  };
  const problems = [];
  for (const { name, file, hidden } of [...read, ...Object.keys(refused).map(fixture)]) {
    const page = await compareFiles({ earlier: [file], later: [file] });
    try {
      await page.waitForFunction(() => document.querySelector('.info .error') || document.getElementById('message').textContent.startsWith('No change'), null, { timeout: 15000 });
    } catch { problems.push(`${name}: neither a result nor an error was shown`); }
    if (name === read[0].name && [await page.getAttribute('#message', 'role'), await page.getAttribute('#warnings', 'role')].join() !== 'status,status') problems.push('#message and #warnings are not status regions');
    const seen = {
      rows: await page.innerText('#rows'),
      message: await page.innerText('#message'),
      info: await page.innerText('#slots'),
      frame: await page.locator('#frame-earlier iframe').evaluateAll(f => f.map(x => x.contentDocument.body.innerText).join('')),
    };
    for (const [where, text] of Object.entries(seen)) if (text.includes(hidden)) problems.push(`${name}: the hidden text shows in ${where}`);
    if (await page.locator('#frame-earlier iframe').evaluateAll(f => f.some(x => [...x.contentDocument.querySelectorAll('*')].some(e => e.shadowRoot)))) problems.push(`${name}: a shadow root was attached`);
    const error = await page.locator('#slot-earlier .error').allInnerTexts();
    if (refused[name]) {
      if (error[0] !== `${name}.mhtml: ${refused[name]}`) problems.push(`${name}: error ${JSON.stringify(error)}`);
      else if (await page.getAttribute('#slot-earlier .error', 'role') !== 'alert') problems.push(`${name}: the error is not an alert`);
    } else {
      if (error.length) problems.push(`${name}: error ${error[0]}`);
      if (seen.message !== 'No change in the extracted article text.' || !seen.rows.includes('A spokesperson for the ferry company')) problems.push(`${name}: not read (${seen.message})`);
    }
    await page.close();
  }
  expect(problems).toEqual([]);
});

test('a hand-edited file with scripts, images, frames and forms makes no request and runs nothing', async () => {
  const cmpFiles = await savedPair();
  const leak = `${base}/leak`;
  const inject = `<script>parent.__ran=1;fetch("${leak}/inline")</script><script src=3D"${leak}/script.js"></script>`
    + `<img src=3D"${leak}/img.png" onerror=3D"parent.__ran=1"><style>body { background: url(${leak}/bg.png) }</style>`
    + `<iframe src=3D"${leak}/frame"></iframe><object data=3D"${leak}/object"></object><form action=3D"${leak}/form"><input name=3Dq></form>`;
  const crafted = craft(cmpFiles.b[0], 'crafted.mhtml', t => t.replace('<!DOCTYPE html><html><head>', m => m + inject));
  expect(fs.readFileSync(crafted, 'latin1')).toContain('/leak/frame');
  const before = hits.length;
  const page = await compareFiles({ earlier: [cmpFiles.a[0]], later: [crafted] });
  await settled(page);
  await sleep(500);
  expect(hits.slice(before)).toEqual([]);
  expect(await page.evaluate(() => window.__ran)).toBeUndefined();
  const frame = page.locator('#frame-later iframe');
  expect(await frame.getAttribute('sandbox')).toBe('allow-same-origin');
  const first = await frame.evaluate(f => { const m = f.contentDocument.head.firstElementChild; return [m.localName, m.httpEquiv, m.content, f.contentWindow.__ran]; });
  expect(first.slice(0, 2)).toEqual(['meta', 'Content-Security-Policy']);
  expect(first[2]).toBe("default-src 'none'; style-src 'unsafe-inline' data:");
  expect(first[3]).toBeUndefined();
  expect(await page.locator('#rows .para.changed').count()).toBe(1); // still compared
  await page.close();
});

test('each side shows its hash and whether the file matches its record, differs from it, or has none', async () => {
  const cmpFiles = await savedPair();
  const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  // the same size, another subject and another address: it differs from its record, and the page warns of the address
  const altered = craft(cmpFiles.b[0], 'altered.mhtml', t => t.replace('Subject: Harbour', 'Subject: Harbouz').replace(new RegExp(`(Content-Location: ${base}/cm)p\r\n`, 'g'), '$1q\r\n'));
  const unreadable = craft(cmpFiles.a[0], 'record.json', () => 'not json');
  expect(fs.readFileSync(altered).length).toBe(fs.readFileSync(cmpFiles.b[0]).length);

  const page = await compareFiles({ earlier: [cmpFiles.a[0], cmpFiles.a[1]], later: [altered, cmpFiles.b[1]] });
  await settled(page);
  expect(await info(page, 'earlier')).toContain(`File: ${path.basename(cmpFiles.a[0])}\nSHA-256: ${sha(cmpFiles.a[0])}`);
  expect(await info(page, 'earlier')).toContain('Matches its record.');
  expect(await info(page, 'later')).toContain(`SHA-256: ${sha(altered)}`);
  expect(await info(page, 'later')).toContain('Differs from its record');
  expect(await page.locator('#rows .para.changed').count()).toBe(1); // still compared
  expect(await page.innerText('#warnings')).toContain('different addresses');
  // Choosing a file again clears the result and its warnings at once, before the file is read.
  expect(await page.evaluate(() => {
    document.querySelector('#slot-later .f-mhtml').dispatchEvent(new Event('change'));
    return [document.getElementById('rows').childElementCount, document.getElementById('message').textContent, document.getElementById('warnings').childElementCount];
  })).toEqual([0, '', 0]);
  await settled(page);
  expect(await page.locator('#rows .para.changed').count()).toBe(1);

  await page.setInputFiles('#slot-later .f-record', []);
  await page.setInputFiles('#slot-earlier .f-record', unreadable);
  await page.waitForFunction(() => document.querySelector('#slot-later .info').innerText.includes('No record chosen.'));
  expect(await info(page, 'earlier')).toContain('The record could not be read');
  await page.close();
});

test("a file whose slot was given a newer file meanwhile never replaces the newer file's frame", async () => {
  const cmpFiles = await savedPair();
  // The records first, in the wrong order so that a warning tells when both are read: then showing a slot with a file
  // hashes the file again, against its record.
  const page = await compareFiles({ earlier: [null, cmpFiles.b[1]], later: [null, cmpFiles.a[1]] });
  await page.waitForFunction(() => document.getElementById('warnings').textContent.includes('older'));
  // From here the second hash, the one showing the slot of the first file makes, waits for __release.
  await page.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let n = 0;
    crypto.subtle.digest = (...args) => (++n === 2 ? digest(...args).then(hash => new Promise(resolve => { window.__release = () => resolve(hash); })) : digest(...args));
  });
  await page.setInputFiles('#slot-later .f-mhtml', cmpFiles.a[0]);
  await page.waitForFunction(() => window.__release);
  await page.setInputFiles('#slot-later .f-mhtml', cmpFiles.b[0]);
  await page.setInputFiles('#slot-earlier .f-mhtml', cmpFiles.b[0]);
  await settled(page);
  // Released, the first file's read waits for nothing more until it lays its page out, so that is done before a timer.
  const frames = await page.evaluate(async () => {
    window.__release();
    await new Promise(resolve => setTimeout(resolve, 0));
    return [...document.querySelectorAll('#frame-later iframe')].map(f => f.srcdoc);
  });
  expect(frames).toHaveLength(1);
  expect(frames[0]).toContain('No limit on night hours was agreed.');
  expect(await page.innerText('#message')).toBe('No change in the extracted article text.');
  await page.close();
});

test('a timestamp response is reported as containing the file hash, never as valid', async () => {
  const cmpFiles = await savedPair();
  await setTimestampOption(true);
  let saved;
  try {
    tsaReply = hit => grant(hit.body);
    saved = await archive(`${base}/cmp-other`);
  } finally {
    await setTimestampOption(false);
  }
  expect(fs.existsSync(`${saved.filename}.tsr`)).toBe(true);
  const other = path.join(__dirname, '../fixtures/timestamp/digicert-probe.tsr'); // a response for another hash
  const page = await compareFiles({ earlier: [saved.filename, null, `${saved.filename}.tsr`], later: [cmpFiles.b[0], null, other] });
  await settled(page);
  const own = await info(page, 'earlier'), foreign = await info(page, 'later');
  expect(own).toContain("The timestamp response contains this file's hash. Its signature is not checked here: verify it with openssl ts -verify.");
  expect(foreign).toContain('The timestamp response does not match this file:');
  expect(own + foreign).not.toMatch(/\bvalid/i);
  expect(await info(page, 'earlier')).not.toContain('No timestamp chosen.');
  await page.close();
});

test('warnings: different addresses and an older Later record show; fragments and tracking parameters do not', async () => {
  const cmpFiles = await savedPair();
  // /cmp-other is another address, the same text
  const other = await archive(`${base}/cmp-other`);
  let page = await compareFiles({ earlier: [cmpFiles.a[0]], later: [other.filename] });
  await settled(page);
  expect(await page.innerText('#warnings')).toContain('different addresses');
  expect(await page.innerText('#message')).toBe('No change in the extracted article text.'); // still compared
  await page.close();

  // /cmp?utm_source=mail and /cmp#top are the address of /cmp
  const utm = await archive(`${base}/cmp?utm_source=mail`);
  const fragment = craft(cmpFiles.b[0], 'fragment.mhtml', t => t.replace(new RegExp(`(Content-Location: ${base}/cmp)\r\n`, 'g'), '$1#top\r\n').replace(`Snapshot-Content-Location: ${base}/cmp\r\n`, `Snapshot-Content-Location: ${base}/cmp#top\r\n`));
  expect(fs.readFileSync(fragment, 'latin1')).toContain('/cmp#top');
  for (const later of [utm.filename, fragment]) {
    page = await compareFiles({ earlier: [cmpFiles.a[0]], later: [later] });
    await settled(page);
    expect(await page.innerText('#warnings')).toBe('');
    await page.close();
  }

  // the records are in the wrong order
  page = await compareFiles({ earlier: cmpFiles.b, later: cmpFiles.a });
  await settled(page);
  expect(await page.innerText('#warnings')).toContain('record of the Later snapshot is older');
  await page.close();
  page = await compareFiles({ earlier: cmpFiles.a, later: cmpFiles.b });
  await settled(page);
  expect(await page.innerText('#warnings')).toBe('');
  await page.close();
});

test('a file that is not MHTML, or is cut short, is named with its cause and the other slot keeps its result', async () => {
  const cmpFiles = await savedPair();
  const html = craft(cmpFiles.a[0], 'page.mhtml', () => '<!doctype html><html><body><p>Just a page.</p></body></html>');
  const cut = craft(cmpFiles.a[0], 'cut.mhtml', t => t.slice(0, t.length - 400));
  let page = await compareFiles({ earlier: [cmpFiles.a[0]], later: [html] });
  await page.waitForSelector('#slot-later .error');
  expect(await page.innerText('#slot-later .error')).toBe('page.mhtml: it is not an MHTML file (the first header block has no multipart Content-Type)');
  expect(await info(page, 'earlier')).toContain('Title: Harbour board approves the new pier budget');
  expect(await page.locator('#rows *').count()).toBe(0);
  await page.setInputFiles('#slot-later .f-mhtml', cut);
  await page.waitForFunction(() => document.querySelector('#slot-later .error')?.innerText.startsWith('cut.mhtml'));
  expect(await page.innerText('#slot-later .error')).toContain('cut short');
  await page.close();
});

test('the comparison does not depend on the extension storage and writes nothing to it', async () => {
  const cmpFiles = await savedPair();
  // Observed from the service worker: the popup opens newsarchive-texts itself, and the compare page is under test.
  const state = () => worker.evaluate(async () => ({ dbs: (await indexedDB.databases()).map(d => d.name).sort(), keys: Object.keys(await chrome.storage.local.get(null)).sort() }));
  const withTexts = await context.newPage();
  await withTexts.goto(compareUrl());
  await withTexts.setInputFiles('#slot-earlier .f-mhtml', cmpFiles.a[0]);
  await withTexts.setInputFiles('#slot-later .f-mhtml', cmpFiles.b[0]);
  await settled(withTexts);
  const rows = await withTexts.innerHTML('#rows');
  await withTexts.close();

  await worker.evaluate(() => new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase('newsarchive-texts');
    r.onsuccess = () => resolve(); r.onerror = () => reject(r.error);
  }));
  const before = await state();
  expect(before.dbs).not.toContain('newsarchive-texts');

  const page = await compareFiles({ earlier: [cmpFiles.a[0]], later: [cmpFiles.b[0]] });
  await settled(page);
  expect(await page.innerHTML('#rows')).toBe(rows);
  expect(await page.locator('#rows .para.changed').count()).toBe(1);
  await page.close();
  expect(await state()).toEqual(before);
});

// ── Clearing the stored article texts ─────────────────────────────────────

test('Clear needs a second confirmation, then empties only the texts, and the next save is first', async () => {
  const url = `${base}/clear-me`;
  routes['/clear-me'] = routes['/edits'];
  const saved = await archive(url);
  expect(saved.textChange.status).toBe('first');
  expect((await archive(url)).textChange.status).toBe('unchanged');

  // The stored row now has an earlier and a later text: its diff page works before clearing.
  const diff = await context.newPage();
  const errors = [];
  diff.on('pageerror', e => errors.push(e.message));
  await diff.goto(diffUrl(url));
  await diff.waitForFunction(() => document.getElementById('message').textContent);
  expect(await diff.innerText('#message')).toBe('No change in the extracted article text.');

  const popup = await openExtensionPage();
  await popup.evaluate(async () => {
    const storage = await import(chrome.runtime.getURL('lib/storage.js'));
    await storage.saveSnapshot({ id: 'clear-legacy', originalUrl: 'https://example.test/c', timestamp: '2026-01-02T03:04:05.000Z', title: 'Legacy', html: '<p>x</p>', screenshot: '' });
    await chrome.storage.local.set({ timestampNewSnapshots: true });
  });
  await popup.reload();
  await popup.waitForSelector('#texts-clear:not([hidden])');
  expect(await popup.innerText('#texts-text')).toMatch(/^Article texts are stored for \d+ pages?\.$/);

  const filesBefore = fs.readdirSync(downloadsDir, { recursive: true }).sort();
  await popup.click('#texts-clear');
  expect(await storedRow(url)).toBeDefined(); // one click deletes nothing
  expect(await popup.isVisible('#texts-yes')).toBe(true);
  expect(await popup.evaluate(() => document.activeElement.id)).toBe('texts-no');
  expect(await popup.getAttribute('#texts-confirm', 'role')).toBe('group');
  expect(await popup.getAttribute('#texts-result', 'role')).toBe('status');
  await popup.click('#texts-no');
  expect(await popup.evaluate(() => document.activeElement.id)).toBe('texts-clear');
  expect(await storedRow(url)).toBeDefined();

  await popup.click('#texts-clear');
  await popup.keyboard.press('Escape');
  expect(await popup.isVisible('#texts-yes')).toBe(false);
  expect(await popup.evaluate(() => document.activeElement.id)).toBe('texts-clear');
  expect(await storedRow(url)).toBeDefined();

  await popup.click('#texts-clear');
  await popup.click('#texts-yes');
  await popup.waitForFunction(() => document.getElementById('texts-text').textContent === 'No article texts are stored.');
  expect(await popup.isVisible('#texts-clear')).toBe(false);
  expect(await popup.innerText('#texts-result')).toBe('Stored article texts cleared.');
  expect(await popup.evaluate(() => document.activeElement.id)).toBe('texts-text');

  await diff.reload();
  await diff.waitForFunction(() => document.getElementById('message').textContent);
  expect(await diff.innerText('#message')).toBe('No earlier text is stored for this address.');
  expect(errors).toEqual([]);
  await diff.close();

  const rest = await popup.evaluate(async () => {
    const storage = await import(chrome.runtime.getURL('lib/storage.js'));
    return { texts: await storage.countTexts(), legacy: (await storage.listSnapshots()).some(s => s.id === 'clear-legacy'), ts: (await chrome.storage.local.get('timestampNewSnapshots')).timestampNewSnapshots };
  });
  expect(rest).toEqual({ texts: 0, legacy: true, ts: true });
  expect(fs.readdirSync(downloadsDir, { recursive: true }).sort()).toEqual(filesBefore);
  expect(fs.existsSync(`${saved.filename}.json`)).toBe(true);
  await popup.evaluate(() => chrome.storage.local.set({ timestampNewSnapshots: false }));
  await popup.reload();
  await popup.waitForFunction(() => document.getElementById('texts-text').textContent === 'No article texts are stored.');
  await popup.close();

  const again = await saveViaPopup(url);
  expect(again.line).toBe('No earlier text of this article is stored to compare with.');
  // The open popup counts the text this save stored and offers Clear again.
  await again.popup.waitForFunction(() => document.getElementById('texts-text').textContent === 'Article texts are stored for 1 page.');
  expect(await again.popup.isVisible('#texts-clear')).toBe(true);
  await again.popup.close();
});

test('a save that ends while the Clear question is open leaves the question open', async () => {
  const url = `${base}/edits`;
  const article = await context.newPage();
  await article.goto(url, { waitUntil: 'load' });
  const popup = await openExtensionPage();
  await popup.waitForSelector('#texts-clear:not([hidden])');
  const before = await popup.innerText('#texts-text');
  await popup.click('#texts-clear');
  await article.bringToFront(); // the popup saves the active tab
  await popup.click('#archive-btn');
  // The texts were cleared above and /edits is not stored since, so the recount after this save differs.
  await popup.waitForFunction(b => document.getElementById('texts-text').textContent !== b, before);
  expect(await popup.isVisible('#texts-yes')).toBe(true);
  expect(await popup.isVisible('#texts-clear')).toBe(false);
  await popup.close();
  await article.close();
});

test('when clearing fails the popup says why and not that the texts were cleared', async () => {
  const popup = await openExtensionPage();
  await popup.evaluate(async () => {
    const storage = await import(chrome.runtime.getURL('lib/storage.js'));
    await storage.putText({ key: 'fail-clear', current: { savedAt: new Date().toISOString() } });
  });
  await popup.reload();
  await popup.waitForSelector('#texts-clear:not([hidden])');
  await popup.evaluate(() => { indexedDB.open = () => { throw new Error('storage is broken'); }; });
  await popup.click('#texts-clear');
  await popup.click('#texts-yes');
  await popup.waitForFunction(() => document.getElementById('texts-result').textContent);
  expect(await popup.innerText('#texts-result')).toBe('Could not clear stored texts: storage is broken');
  expect(await popup.innerText('#texts-text')).toMatch(/^Article texts are stored/);
  await popup.close();
  expect(await storedRow('fail-clear')).toBeDefined();
});

test('when only reading the count fails after a clear, the popup still says the texts were cleared', async () => {
  const popup = await openExtensionPage();
  await popup.evaluate(async () => {
    const storage = await import(chrome.runtime.getURL('lib/storage.js'));
    await storage.putText({ key: 'count-fails', current: { savedAt: new Date().toISOString() } });
  });
  await popup.reload();
  await popup.waitForSelector('#texts-clear:not([hidden])');
  await popup.evaluate(() => {
    const open = indexedDB.open.bind(indexedDB);
    let calls = 0;
    indexedDB.open = (...a) => { if (++calls > 1) throw new Error('count is broken'); return open(...a); };
  });
  await popup.click('#texts-clear');
  await popup.click('#texts-yes');
  await popup.waitForFunction(() => document.getElementById('texts-text').textContent.startsWith('Could not read'));
  expect(await popup.innerText('#texts-text')).toBe('Could not read stored texts: count is broken');
  expect(await popup.innerText('#texts-result')).toBe('Stored article texts cleared.');
  await popup.close();
  expect(await storedRow('count-fails')).toBeUndefined();
});
