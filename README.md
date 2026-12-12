# newsarchive

A Chrome extension that saves news articles as single `.mhtml` files, plus a script to export snapshots made by the old local server.

## Chrome Extension

newsarchive is a Chrome extension that runs entirely in your browser. It also includes a built-in **ad & tracker blocker** (a static `declarativeNetRequest` ruleset plus `document_start` MAIN/ISOLATED content scripts, adapted from [medoxisto/ad-blocker-chrome-extension](https://github.com/medoxisto/ad-blocker-chrome-extension)) for cleaner browsing and cleaner snapshots. **Save snapshot** stores the page as a single `.mhtml` file via Chrome's own page capture, in `Downloads/newsarchive/` (open it from the popup or any Chromium browser; the extension itself contacts no other host; scrolling lets the page load what it would load if you scrolled). Snapshots from earlier versions can be exported from the popup (**Export all**) to `Downloads/newsarchive/legacy/`. See [extension/README.md](extension/README.md) for installation and usage instructions.

For a step-by-step installation guide see [CHROME_EXTENSION_SETUP_GUIDE.md](CHROME_EXTENSION_SETUP_GUIDE.md).

## Snapshots from the old local server

Earlier versions ran a local web service that stored snapshots under `data/snapshots/<id>/` (rewritten HTML, screenshot, `meta.json`) and `data/assets/<id>/`. The service is gone, and its HTML no longer displays without it, so export those snapshots (needs Node.js 18 or newer, no `npm install`):

```bash
node scripts/export-server-snapshots.js [dataDir] [outDir]
# or: npm run export-server-snapshots
```

On Windows PowerShell:

```powershell
node scripts\export-server-snapshots.js
```

`dataDir` defaults to `./data` and `outDir` to `<dataDir>/export`. The script refuses an `outDir` that is not empty. It writes:

- `<id> <title>.html` (`<id>.html` without a title): the stored page as one file, with images and other assets embedded and scripts blocked. The server never embedded the site's stylesheets, so the page shows without the site's styling; the fetched `.css` files are kept in `raw/assets/`, but which page referred to which file was never stored.
- `<id> <title>-screenshot.png`: the screenshot, when there is one
- `raw/`: an untouched copy of each snapshot's and asset's files, so nothing is lost even where the conversion cannot be exact
- `index.json`: each snapshot's `meta.json`, the output file names, and `missingAssets` (assets the page referred to that were not stored; these references are left unchanged)

It prints one line per snapshot and exits with an error if any snapshot could not be exported. No existing file under `data/` is changed (the default `outDir`, `data/export`, is new). A snapshot folder without `index.html` is only copied to `raw/` and listed in `index.json` as `rawOnly`.


## Legal disclaimer

**This tool is intended for personal archival and research purposes only.** Bypassing paywalls may violate the terms of service of the archived website and/or applicable laws in your jurisdiction. The user assumes all responsibility for how this tool is used. The authors of this software do not encourage or condone any unlawful use.
