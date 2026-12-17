# Capture approach: measured baseline and decision

Issue #25. Status: **accepted** by the owner on 2026-12-11 (decision recorded in Loumeister/gumpserve-capabilities#56): option A below (browser MHTML in the extension; remove the server and the bypass paths, after a lossless export of existing snapshots; merge when CI and an independent review are enforced). Measured 2026-12-11 on `main` 15e83a6.

This record is history. It describes the code as it was on 15e83a6. The server (`src/`), its tests, the custom capture pipeline and the automatic Googlebot, Google Cache and archive.is paths it describes have since been removed. For current behaviour, read `README.md` and `extension/README.md`.

## How it was measured

Corpus: four local fixtures (external CSS with `@font-face`, `@import` and a CSS background; `srcset` and `<picture>`; native, `data-src` and IntersectionObserver lazy loading; content fetched by JavaScript after load; a 302 redirect; an inline `onerror` handler and a `<script>` that only mark the page when they run at replay time) and three public pages (Wikipedia "Web archiving", MDN `<picture>`, a NOS article).

Each approach captured each page, then the result was opened with **all network blocked** and measured in sandboxed Chrome 159: marker text present, images decoded, web fonts loaded, stylesheets, whether page JavaScript ran, and every request that tried to leave the snapshot. Viewport screenshots of live and replay were compared side by side. The server ran with a normal Chrome user agent and with `ENABLE_FALLBACK=false` and `CLEAR_METER_STATE=false`; the extension ran on local fixtures only, with Googlebot mode off, so no page URL went to a third party. The meter reset and the fallback chain were off; the server's overlay dismissal and unlock CSS, which run on every capture, did run.

## Baseline: what works today

| | Server, served at `/snap/:id` | Server, downloaded file | Extension (fixtures, Googlebot mode off) |
|---|---|---|---|
| Article text | all 7 pages | all 7 | all 4 |
| Images | match live | **0 on every page** | all but the IntersectionObserver-only image (fixtures) |
| External stylesheets | **never inlined**; MDN keeps 18 of 20 as links to the live site, NOS makes 9 CSS requests to its CDN at replay | same | inlined, but `@import` and `url()` stay relative and break |
| Web fonts | **0** on every page | 0 | 0 |
| Page JavaScript at replay | `<script>` removed, **inline handlers run** | handlers run | handlers run in the downloaded file; blocked in the viewer |
| Capture time | 4.0–8.9 s | | ~2 s |
| Storage | ~19 MB of assets for the 7 pages | | data URIs plus a second copy as blobs in IndexedDB |

Root causes, not symptoms:

1. **Assets are fetched a second time, outside the browser.** Both pipelines serialize the DOM and then download every URL again with `node-fetch` or `fetch()`. Resources that only the CSS references (fonts, `@import`, backgrounds) are never collected (`src/assets.js` `collectAssetUrls` reads HTML only), relative URLs inside stylesheets are resolved against the page instead of the stylesheet, the second fetch has no browser session, and on the server it becomes a request to any host the page names (SSRF).
2. **The server's CSS inlining reads the wrong path.** `src/rewriter/css.js` joins `dataDir, '..', '/assets/…'`, which resolves to `<repo>/assets/…` instead of `<repo>/data/assets/…`; the read throws, the error is swallowed, and the `<link>` stays. The 151 unit tests pass because the CSS inlining test supplies no matching asset, so it never reaches the file read.
3. **Snapshots depend on the server.** Asset paths are root-relative (`/assets/<id>/…`) behind a `<base href="/snap/<id>/">`, so the downloaded file has no images and resolves styles against whatever origin opens it.
4. **Untrusted HTML runs on the archive's origin.** Event handler attributes are kept, so an archived page runs JavaScript on `localhost:3000`, the origin that also serves `POST /archive` and `/snapshots`. Archived SVGs are served from the same origin. Playwright launches Chromium without its sandbox by default.
5. **The content is altered on purpose.** Unlock and readability CSS is injected into every page (`color: #1a1a1a !important`; `display: none` on any class containing `fade`, `gradient` or `backdrop`), so even a perfect capture would not look like the page.
6. **The extension's default does not capture what the user sees.** With `googlebotMode: true` (the default), Archive re-fetches the URL with a Googlebot user agent, then tries Google Cache (shut down in 2024), then fetches `archive.is/newest/<url>`, and only then reads the open tab (`extension/background.js` `handleArchive`). Whenever the first fetch falls short, that sends the archived URL, including private ones, to a third party without asking, which #25 rules out. It was not run, for that reason; this is from the code.
7. **Other server risks:** 6-hex-digit snapshot IDs collide (about 40 % chance after ~4,000 snapshots) and overwrite silently; every `POST /archive` starts a browser with no limit.

## Alternatives, measured the same way

| | Capture | Images | CSS incl. `@import` | Web fonts | Scripts at replay | Requests at replay | Size, 7 pages |
|---|---|---|---|---|---|---|---|
| **Browser MHTML** (`chrome.pageCapture` / CDP `Page.captureSnapshot`) | 1.6–3.2 s (0.7–1.1 s from the extension, fixtures) | all | all | **none** (Chrome leaves fonts out of MHTML) | none run | 0 | 2.7 MB |
| **SingleFile CLI 2.34** | 4.5–8.6 s (starts a browser each time) | all but 2 of 9 on Wikipedia, 1 lazy fixture | all | loaded | none run | 0 | 2.8 MB |
| Current server | 4.0–8.9 s | see above | broken | none | handlers run | to live origins | ~19 MB |

Screenshots: on the NOS article MHTML and SingleFile look the same as live; the current server shows unstyled HTML. On MDN, SingleFile matches live; MHTML loses the styling of web components (shadow DOM) and the "Try it" frame, but text, images and layout remain.

MHTML was also checked from an MV3 extension: `chrome.pageCapture.saveAsMHTML` after a scroll pass gave the same bytes as CDP, including all three lazy images, and `chrome.downloads` saved it from the service worker. The file header carries the final URL after redirects, the title and the capture time. Chrome and Edge open `.mhtml` files offline with scripts disabled; Firefox and Safari do not open them.

### MHTML on news sites

Nine news articles, picked automatically as the first article link on a section page on 2026-12-11, captured as MHTML after a scroll pass and replayed with all network blocked: NOS, BBC, The Guardian, Ars Technica, NU.nl, RTL Nieuws, Tweakers, de Volkskrant, AP News. For NU.nl, RTL, Tweakers and de Volkskrant the DPG cookie consent page was accepted first, as a reader does once in their own browser; no paywall was touched.

| Site | Article text, replay vs live | Images | Capture | File |
|---|---|---|---|---|
| NOS | identical | 9/9 | 12.4 s | 0.96 MB |
| BBC | identical | 7/7 | 3.8 s | 0.38 MB |
| The Guardian | identical | 6/6 | 3.1 s | 0.65 MB |
| Ars Technica | identical | 15/15 | 4.5 s | 2.8 MB |
| NU.nl | identical | 11/12, as live | 17.1 s | 3.8 MB |
| RTL Nieuws | identical | 17/17 | 18.9 s | 4.3 MB |
| Tweakers | identical | 5/5 | 4.1 s | 1.7 MB |
| de Volkskrant | identical (the paywalled teaser, as live) | 5/6, as live | 12.3 s | 1.8 MB |
| AP News | the bot check page "Even geduld...", as live (HTTP 403) | – | – | – |

Capture time here includes loading the page and waiting for the network to settle; the capture itself is under a second. Side-by-side screenshots match live on all nine, with three differences: web fonts fall back to system fonts; icons drawn from an external SVG sprite (`<use href="sprite.svg#id">`, e.g. the Tweakers logo) are missing, because Chrome leaves the sprite file out; and overlays that were on screen (cookie or subscription dialogs) are saved as shown and cannot be closed in the snapshot, since nothing runs there. AP News and the Volkskrant paywall are unavailable content, not capture defects: the snapshot faithfully records what the browser received. The SVG gap can be closed in the extension by copying sprite symbols into the page before capture.

Not run, judged on their documentation:

- **archive.is shortcut.** Trivial to build. But archive.is fetches the page itself, so logged-in content is lost; the URL and snapshot become public; the service is sometimes unreachable or asks for a CAPTCHA; and nothing is stored locally. Fine as an explicit, user-initiated extra, not as the product.
- **ArchiveBox.** A full self-hosted archive (Python, Chrome, many extractors, Docker recommended) that re-fetches pages server-side without the user's session. It uses SingleFile underneath. Too heavy for a personal news archive on a small host.
- **WARC/WACZ with ArchiveWeb.page.** The standard archival format and the highest fidelity (it replays JavaScript), but it needs the ReplayWeb.page viewer and is AGPL. The right upgrade if evidence-grade archives ever matter.

## Recommendation

Replace the custom pipeline with the browser's own capture:

- The extension's **Archive** scrolls the tab to load lazy content, calls `chrome.pageCapture.saveAsMHTML`, and saves `Downloads/newsarchive/<date> <title>.mhtml` with `chrome.downloads`. It saves exactly what the user sees, logged in or not, and nothing leaves the browser.
- The popup lists and opens saved snapshots through `chrome.downloads.search`. Files survive uninstalling the extension and can be backed up, searched and opened without it.
- Before the old storage goes, the popup offers a one-time export of snapshots already in IndexedDB, so nothing is lost.
- Optional: a separate **Open on archive.today** action, clearly labelled as sending the URL to a third party, never automatic.

Delete what this makes unnecessary: the server (`src/`, its tests, and the `playwright`, `express`, `cheerio`, `node-fetch`, `mime-types` and `dotenv` dependencies), the extension's custom asset/rewrite/storage/viewer/offscreen code, and the Googlebot, Google Cache and automatic archive.is paths. The ad blocker from #22 is independent and stays (it was removed later; see Update). The site handlers and paywall-unlock code (`src/sites`, `extension/rules.json`, the bypass actions in `content.js` and `background.js`) do stand in the way, because they spoof Googlebot and send URLs to third parties by default; the accepted option A removes them.

Why this and not SingleFile: it is a few dozen lines on a browser API instead of a dependency, keeps the repository's ISC licence, and is two to three times faster. Its costs are system fonts instead of web fonts, partial loss of web-component styling, and Chromium-only replay. If those matter in practice, the capture call can be swapped for SingleFile behind the same button (AGPL-3.0 then applies to the extension).

Limits that remain: the snapshot is only as complete as the page at the moment of saving (content behind "load more" is not fetched); very large pages make large files; a snapshot contains whatever personal data the page showed, so it is as private as the Downloads folder.

## Proposed small PRs

1. MHTML capture, saving and listing in the extension, the legacy export, and a fixture-based end-to-end test that runs without network.
2. Remove the server and the custom pipeline; update README and setup guide. Server snapshots already under `data/` stay on disk; the PR documents how to keep or export them.
3. Remove the bypass paths and site handlers; optionally add the explicit archive.today action.

Update: the ad blocker from #22 was removed in #42; use uBlock Origin Lite instead.
