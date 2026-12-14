# newsarchive — Chrome Extension

A Chrome extension that saves the page you are looking at as a single `.mhtml` file with one click, using Chrome's own page capture. It runs entirely in your browser — no server needed.

## Installation

1. Clone or download this repository
2. Open Chrome and navigate to `chrome://extensions`
3. Enable **Developer mode** (toggle in the top-right corner)
4. Click **Load unpacked**
5. Select the `extension/` directory from this repository
6. The newsarchive icon will appear in your browser toolbar

## Usage

### Saving an article

1. Navigate to the news article you want to save
2. Click the **newsarchive** icon in the toolbar
3. Click **Save snapshot**
4. The extension scrolls through the page once and waits (at most 10 s) for the images and CSS backgrounds that loads, asks Chrome to capture it, and saves it as `Downloads/newsarchive/YYYY-MM-DD HHmm <title>.mhtml`

Next to each snapshot the extension writes a record, `<snapshot file name>.json`, with the page address (`url`), its `title`, the save time in UTC (`savedAt`), the snapshot's file name as Chrome saved it (`file`), its size (`bytes`), the SHA-256 of its bytes in lowercase hex (`sha256`) and the `extensionVersion`. If the record cannot be written, the snapshot stays and the save reports `Snapshot saved, but its record could not be written: <reason>`.

The record shows that the file is unchanged since the record was written: hash the snapshot and compare. It does not prove what the publisher served, and anyone who holds both files can rewrite the record. Snapshots saved by earlier versions of the extension have no record.

The snapshot is exactly what your browser shows, logged in or not. Only `http(s)` pages can be saved. Unless you turn on [timestamps](#timestamping-new-snapshots), the extension itself contacts no other host when saving; the page only loads what it would load if you scrolled it (see [Privacy](#privacy)).

### Timestamping new snapshots

The popup has a **Timestamp new snapshots** checkbox, off by default; the choice is remembered. When it is on, after the record is written the extension sends an [RFC 3161](https://www.rfc-editor.org/rfc/rfc3161) timestamp request to DigiCert (`http://timestamp.digicert.com`) and, only if that gives no acceptable response, to Certum (`http://time.certum.pl`). The request holds the snapshot's SHA-256 hash and nothing else: not the page address, the title or the page. The authority's IP-level view of you (your address, the time) is what any web request shows.

The response is saved next to the snapshot as `<snapshot file name>.tsr`. The extension accepts a response only if its status is "granted" and it contains the snapshot's hash; it does not check the authority's signature. If no authority gives an acceptable response, the snapshot and its record stay, no `.tsr` is written, and the save reports `Snapshot saved, but it could not be timestamped: <reason>`. Snapshots saved while the option was off are not timestamped later.

To verify a snapshot offline (needs OpenSSL), get the authority's root certificate from its own site (DigiCert Trusted Root G4 for DigiCert, Certum Trusted Network CA 2 for Certum), convert it to PEM (`openssl x509 -inform DER -in root.crt -out root.pem`), and run:

```
openssl ts -verify -data 'SNAPSHOT.mhtml' -in 'SNAPSHOT.mhtml.tsr' -CAfile root.pem
```

`Verification: OK` means the authority signed that this hash existed at the time in the timestamp (`openssl ts -reply -in 'SNAPSHOT.mhtml.tsr' -text` shows it). This works without this extension and without network access. Both authorities include their intermediate certificates in the response, so `-untrusted` is not needed.

The command checks the authority's certificates as of today, so once they expire (years from now) it reports `certificate has expired` even for a genuine timestamp. Then add `-attime` with the time in the timestamp as seconds since 1 January 1970 UTC, for example `-attime 1797184276` for 13 Dec 2026 17:51:16 UTC, to check the certificates as they were when the timestamp was made.

A timestamp proves that the file existed, byte for byte, at that time. It does not prove what the publisher served: the page you saved is what your browser showed you, and the timestamp says nothing about whether the publisher's page was authentic or complete.

### Reader Mode

Click **Reader Mode** in the popup to show the article text of the current page in a clean reading layout, with font size and theme controls. It finds the article with Mozilla Readability (the library behind Firefox's Reader View); when no article is detected, it shows a best guess with a note saying so. It leaves out text the page hides with its stylesheet (`display: none`, `visibility: hidden`, `opacity: 0`; an element that sets `visibility: visible` inside a hidden one is kept), also in the best guess; the headline and byline above the text come from Readability when it finds the article; otherwise they, and always the date, come from the first matching element the page shows, so a hidden logo `h1` or a date in a closed menu is skipped. It shows a copy of the article, without scripts, over the page; **Exit** restores it. It changes no cookies or stored data.

### Detecting silent edits

When you save an article you saved before, the popup says in one line whether its article text changed since that earlier save: "No earlier text of this article is stored to compare with.", "No change in the extracted article text since <time>.", "Article text changed since <time>: N paragraphs, +a/-b words" with a **Show changes** button, "Article text not found; edits are not tracked for this page.", or "Comparison skipped: <reason>." (the snapshot is saved in every case). If the new text is under half or over twice as long as before, the popup warns that this is probably a paywall, login or cookie view, not an edit. A change that only touches numbers is counted separately but never hidden.

**What is compared.** The article text that Reader Mode also shows, found with Mozilla Readability, only when the page passes its "probably an article" check (a best guess is never compared). The headline is compared as the first paragraph: Readability's title, plus the page's first visible `h1` when it differs from it (letter case and spacing alone do not count as different, and the `h1` is read as written, without the page's `text-transform`; a copy of the headline that Readability keeps in the article is left out), so an edit to only the visible headline is seen even if the metadata title stays; when the `h1` first equalled the title and is then edited, the headline is shown as a word diff, not as an added line. Text the page hides with its stylesheet is left out, as in Reader Mode; `<script>` elements are kept, also inside a hidden element, since Readability reads JSON-LD metadata (title, byline) from them; they do not count toward the "probably an article" check. If Readability fails or its libraries are missing, the popup says "Comparison skipped: <reason>" instead of reporting a page without an article. The text is split into paragraphs (paragraphs, headings, list items, quotes), normalized (Unicode NFC, whitespace collapsed; digits, case and punctuation are kept), and compared with the previous save of the same address: paragraphs first, then words inside the changed ones. The address is compared without its `#fragment` and without `utm_*`, `fbclid` and `gclid` parameters; any other query counts. **Show changes** opens a page that recomputes the difference from the stored texts, marks removed and added words, and opens the two snapshots (**Open**) for you to look at.

**What is stored, and where.** For each address the extension keeps the texts of the two newest saves (their paragraphs, title, visible headline, byline, hash, time and the snapshot's file name and download id), for at most 500 addresses; the one saved longest ago is dropped first. They are kept in the extension's own browser storage (IndexedDB `newsarchive-texts`), never sent anywhere and removed when you uninstall the extension. This includes text from pages you were logged in to; the extension cannot read your snapshot files back, so it keeps the text itself. The popup shows for how many pages texts are stored; **Clear**, after a second confirmation in the popup, deletes all of them at once. Clearing does not touch the snapshot files, their `.json` records, timestamps, older snapshots stored in the extension or the settings.

**What it misses or gets wrong.**
- Captions, tables, embeds and anything Readability does not count as article text are not compared.
- Text directly inside a block that also contains blocks (for example a list item with a nested list) is not compared; the nested blocks are.
- Text that is only clipped (by `overflow` or `clip-path`) or covered by another element, rather than hidden, may be included, so a change in it can show as an edit.
- A page whose first visible `h1` is not the headline (for example a site logo) has that text compared as a second headline, so a change in it shows as an edit.
- Texts stored by an earlier version of the extension for a page with a capitalised (`text-transform`), partly hidden or line-broken `h1`, an `h1` that differs from the title only in letter case, an `h1` that Readability kept lower in the article (it now comes right after the title), a JSON-LD headline inside a hidden element that differs from the page's other title (Readability now reads it), or paragraphs with line breaks were stored differently, so the first save with this version reports one change for the unchanged page.
- Readability's copy of the article carries no styles, so words in separate block elements inside one paragraph are read without a space between them.
- Live blogs, pages with personalised or rotating text (recommendations, "most read" lists inside the article, ads that are not blocked) report changes that are not edits.
- An edit made and undone between two saves is not seen; only the two newest saves are compared.
- A page that fails the article check is not tracked at all, and a different view (paywall, cookie wall, another language or region) can look like an edit or hide one.
- If the page changes while it is saved, the text is read right after the capture and may differ from the snapshot by a moment.

**Evidence.** The `.mhtml` file and its `.tsr` timestamp are the evidence of what your browser showed. The comparison is a pointer to where to look, not proof of anything, and neither the stored texts nor the diff page are timestamped. After you reinstall the extension, or clear its data, the comparison starts again with "No earlier text of this article is stored to compare with." To compare two snapshot files instead, see [Comparing two snapshot files](#comparing-two-snapshot-files).

### Comparing two snapshot files

Open the popup and choose **Compare two snapshot files**. Choose the `.mhtml` of an earlier and of a later snapshot. Each can come with its `.mhtml.json` record and its `.mhtml.tsr` timestamp. The page shows what changed in the article text, as **Show changes** does.

- **What is read.** Only the files you choose, in the page itself: nothing is uploaded and no address is requested. The saved page is laid out with the stylesheets in the file, in a frame that can run no script and load nothing (also none of its images: only its text is read), at a fixed width of 1280 px, and its article text is read with the same code and the same visibility rules as at save time (text the page hides is left out). Each linked or imported stylesheet keeps its conditions, so Chrome decides which apply as it did at save time, and what a `<noscript>` holds is left out, since the page ran with scripts then. Linked stylesheets also keep their place, but Chrome's file does not keep where the page's `<style>` elements were: it writes each one (and each stylesheet an extension added, such as this extension's ad hiding) as a link at the top of the page. So a page with both is read twice, once as saved and once with those moved after its last linked stylesheet, and its text is used only when both readings agree; otherwise the file is refused, since what the page showed depended on where they were. Text the page hid with `display`, `opacity` or `content-visibility` on it or on an element it is in, or with the `visibility` nearest to it, is hidden in at least one of the two readings when that value comes from one declaration and hides the text on its own. Three cases where one can come from more are refused: a `<style>` element and a linked stylesheet that declare the same cascade layer (`@layer`), since the order of layers depends on where they were too; a custom property (`--name`) that both set, to different values (a registration with `@property` counts as a value), and that one of those properties or an animation (`animation` or any of its longhands, such as `animation-name` or `animation-fill-mode`) uses (also through other custom properties or a `@container style()` query); and a custom function (`@function`) in any of the page's stylesheets, whose result is not checked. Not checked, so text they hid could show: two values that hide the text only together (such as `opacity: 0` with a `display` that two declarations decide, since `display: contents` is not checked for visibility), a `visibility` that `inherit` or another keyword takes from the parent, a value that `revert-layer` takes from a lower layer, a rule in a `@container` query on the size of an element (which other declarations decide), and `@keyframes`, `@font-face` and other rules whose last definition wins. A stylesheet linked or imported at a `data:` address is read as it is. Addresses are read against the page's `<base href>`, as Chrome reads them. If a stylesheet the page links or imports is not in the file, or does not load in the frame (for example an `@import` written in a form that is not rewritten to the file's copy), the page reads no text from that file and names the stylesheet. Files over 64 MB, files that are not MHTML written by Chrome, files cut short, files with two parts at one address, files whose rebuilt page would be over 128 MB (each use of a stylesheet is a copy, so one imported many times over multiplies) or whose stylesheets hold `@import` more than 1000 times in all (each use of a stylesheet counts, and so does an `@import` written with an escape), and pages with text inside an element that has a shadow root (Chrome saves a shadow root as an inert template, without what decided which of that text showed) are refused with a message naming the cause.
- **No dependence on the extension's storage.** The result is recomputed from the files each time. It works after a reinstall or after the stored texts are cleared, and the page reads and writes nothing in the extension's storage.
- **Each side shows** the file name and its SHA-256, whether the file matches its record (a changed file is still compared), and whether a `.tsr` contains the file's hash. That check does not verify the signature or the certificates (see the command below). It warns when the two files come from different addresses (not counting `#fragment` and tracking parameters) or when the Later record is older than the Earlier one.
- **Where the result can differ from the popup's** (the one at save time): the title and byline of a page that gives them as JSON-LD (a saved file holds no scripts, so they come from the page's markup); the width and preferences, a fixed 1280 px and the default preferences here instead of those of the tab, so rules that depend on them (media queries such as `max-width`, `prefers-color-scheme` or `prefers-reduced-motion`, and viewport units) are evaluated for those, and text a page hid only at another width or in dark mode is read as shown; the source, the file here and the live tab there; and the stylesheets a page builds from script (`adoptedStyleSheets`), which Chrome does not save, so text hidden only by them is read as shown (rules a page adds to its own stylesheets are saved); and the `media` of a `<style>` element, which Chrome's file drops, so its rules apply here whatever the media (a `<style media="print">` applies on screen too). Likewise, Chrome's file leaves out what a `<noscript>` held and rewrites `<meta charset>`, and this page points stylesheet links at the file's copies and removes the address of every other link, so text a page hid only through selectors on those elements (such as `link[href$="dark.css"] ~ p`) is read as shown.
- **Stronger evidence.** A comparison says most when both snapshots were timestamped, which is an option you turn on before saving (see Timestamping new snapshots). The comparison itself is not evidence: the `.mhtml` and `.tsr` files are. To verify a timestamp:

```
openssl ts -verify -data 'SNAPSHOT.mhtml' -in 'SNAPSHOT.mhtml.tsr' -CAfile root.pem
```

### Opening a snapshot

The popup lists the 20 newest snapshots this extension saved, wherever Chrome put them. **Open** opens the file in your default `.mhtml` viewer (Chrome and Edge open it offline, with scripts disabled); **Show in folder** reveals it on disk. The files survive uninstalling the extension and can be backed up like any other file.

Known limits of Chrome's MHTML: web fonts fall back to system fonts, some web-component styling and external SVG sprites are lost, and Firefox and Safari cannot open the files.

### Older snapshots stored in the extension

Snapshots saved by earlier versions live in the extension's browser storage. If there are any, the popup shows "N older snapshots stored in the extension" with an **Export all** button. Export writes to `Downloads/newsarchive/legacy/`, per snapshot, `<id> <title>.html` (the stored HTML, unchanged), `<id> <title>-screenshot.png` and the fetched asset files in `<id>-assets/`, plus one `index.json` with every snapshot's metadata and file names. The popup reports every file that failed to download; exporting again rewrites the same files, so a retry completes an incomplete export without copies. Nothing is deleted, and the old viewer keeps working (**View** in the popup's list).

## Settings

Click **Settings** at the bottom of the popup (or right-click the extension icon → Options) to access:

| Setting | Default | Description |
|---------|---------|-------------|
| Block ads & trackers | On | Drop known ad/tracker requests at the network level and hide ad slots on the page. Cleaner browsing and cleaner snapshots. |
| Ad-block allowlist | _empty_ | Domains (one per line) where ad blocking is turned off, including their subdomains. |

## Ad & tracker blocking

The extension ships a built-in ad/tracker blocker, adapted from the
[medoxisto/ad-blocker-chrome-extension](https://github.com/medoxisto/ad-blocker-chrome-extension)
design. It runs in two layers, both kicking in at `document_start` so blocking
happens *before* the page's own scripts execute:

1. **Network layer** — a static [`declarativeNetRequest`](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest)
   ruleset (`adblock/network_rules.json`) drops requests to known ad, analytics,
   and tracker domains (Google Ads, Taboola/Outbrain, Criteo, Scorecard, Hotjar,
   social pixels, and more).

2. **Content layer** — two content scripts, mirroring the upstream MAIN/ISOLATED
   split:
   - `adblock/scriptlets.js` (**MAIN world**) installs quiet no-op stubs for ad
     SDKs (`googletag`, `adsbygoogle`) and common anti-adblock detectors
     (`FuckAdBlock`, `BlockAdBlock`, `canRunAds`, …) so pages render their
     article instead of an "ad blocker detected" wall. It never removes page
     content. It is registered dynamically (`chrome.scripting`) at
     `document_start` so the toggle and allowlist can govern it — it is
     unregistered when blocking is off and excluded (`excludeMatches`) on
     allowlisted hosts.
   - `adblock/cosmetic.js` (**ISOLATED world**) hides ad/widget containers with
     an injected stylesheet ("hide first") and strips late-injected ad nodes via
     a short-lived `MutationObserver`. Selectors are conservative (named ad
     slots, not bare `ad` substrings) so article content is never hidden.

Because trackers and ad iframes never load, **archive snapshots come out
cleaner and capture faster**.

Blocking is on by default. Toggle it off globally, or add specific domains to
the **allowlist**, in Settings. Allowlisting a host fully re-enables ads on that
site (and its subdomains): a high-priority dynamic `allow` rule undoes the
network blocks, the cosmetic layer pulls its stylesheet back out, and the
MAIN-world scriptlet is excluded from the page entirely.

## How it works

**Save snapshot** runs a short script in the tab that scrolls through the page and back to where you were, then calls [`chrome.pageCapture.saveAsMHTML`](https://developer.chrome.com/docs/extensions/reference/api/pageCapture) and stores the result with `chrome.downloads`. The MHTML header holds the final URL, the title and the capture date.

## Articles behind a login

If you are **already logged in**, the snapshot contains what your browser shows. The extension does not touch authentication or credentials.

## Limitations

- **No Incognito** — saving from an Incognito window is refused, because the download would stay in the regular profile's history
- **Chromium only** — Chrome and Edge open `.mhtml` files; Firefox and Safari do not
- **Static replay** — scripts do not run in a saved snapshot, so overlays that were on screen (cookie or subscription dialogs) stay as saved
- **Fonts and sprites** — see "Opening a snapshot" above

## Privacy

This extension:
- Does **not** send any data to third-party services when you save a snapshot, except the snapshot's SHA-256 hash to DigiCert or Certum if you turned on **Timestamp new snapshots**. Only **Look up on archive.is** in the popup sends the page's address to archive.is, and only when you click it. Scrolling only lets the page load what it would load if you scrolled it yourself (which can include third-party embeds)
- Does **not** collect analytics or telemetry
- Writes snapshots to your Downloads folder; older snapshots stay in the browser's IndexedDB until you export them
- Keeps the article text of your two newest saves of each of up to 500 addresses in the extension's IndexedDB, to detect edits (see [Detecting silent edits](#detecting-silent-edits)); it is removed when you uninstall the extension

## Permissions explained

| Permission | Why it's needed |
|------------|----------------|
| `activeTab` | Access to the current tab when you click the toolbar icon, also if you limited the extension's site access |
| `scripting` | Scroll the page before capture, read its article text, start Reader Mode, register the ad-block script |
| `pageCapture` | Capture the page as MHTML |
| `downloads` | Save snapshots and exported files into Downloads/newsarchive |
| `downloads.open` | The popup's **Open** button and the **Open** buttons of the diff page |
| `offscreen` | A hidden helper page that hands the saved file to Chrome as a `blob:` URL, so its content is not kept in the download history |
| `storage` | Store your settings |
| `declarativeNetRequest` | Block ad/tracker requests |
| `<all_urls>` | Page access for saving, Reader Mode and the ad blocker |
