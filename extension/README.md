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

Click **Reader Mode** in the popup to show the article text of the current page in a clean reading layout, with font size and theme controls. It finds the article with Mozilla Readability (the library behind Firefox's Reader View); when no article is detected, it shows a best guess with a note saying so. It shows a copy of the article, without scripts, over the page; **Exit** restores it. It changes no cookies or stored data.

### Opening a snapshot

The popup lists the 20 newest snapshots this extension saved, wherever Chrome put them. **Open** opens the file in your default `.mhtml` viewer (Chrome and Edge open it offline, with scripts disabled); **Show in folder** reveals it on disk. The files survive uninstalling the extension and can be backed up like any other file.

Known limits of Chrome's MHTML: web fonts fall back to system fonts, some web-component styling and external SVG sprites are lost, and Firefox and Safari cannot open the files.

### Older snapshots stored in the extension

Snapshots saved by earlier versions live in the extension's browser storage. If there are any, the popup shows "N older snapshots stored in the extension" with an **Export all** button. Export writes to `Downloads/newsarchive/legacy/`, per snapshot, `<id> <title>.html` (the stored HTML, unchanged), `<id> <title>-screenshot.png` and the fetched asset files in `<id>-assets/`, plus one `index.json` with every snapshot's metadata and file names. The popup reports every file that failed to download; exporting again rewrites the same files, so a retry completes an incomplete export without copies. Nothing is deleted, and the old viewer keeps working (**View** in the popup's list).

## Ad-free snapshots

The extension has no ad blocker. For snapshots without ads, install [uBlock Origin Lite](https://chromewebstore.google.com/detail/ublock-origin-lite/ddkjiahejlhfcafbddmgiahcphecmpfh). It filters the page you see, and the snapshot is a capture of that page, so a snapshot reflects that extension's filtering. The snapshot record does not note whether a blocker was active.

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

## Permissions explained

| Permission | Why it's needed |
|------------|----------------|
| `activeTab` | Access to the current tab when you click the toolbar icon, also if you limited the extension's site access |
| `scripting` | Scroll the page before capture and start Reader Mode |
| `pageCapture` | Capture the page as MHTML |
| `downloads` | Save snapshots and exported files into Downloads/newsarchive |
| `downloads.open` | The popup's **Open** button |
| `offscreen` | A hidden helper page that hands the saved file to Chrome as a `blob:` URL, so its content is not kept in the download history |
| `storage` | Remove settings of older versions; keep the progress of the legacy export |
| `<all_urls>` | Page access for saving, and Reader Mode |
