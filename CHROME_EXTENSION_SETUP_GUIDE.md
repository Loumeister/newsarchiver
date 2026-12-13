# How to Install the newsarchive Chrome Extension

This guide walks you through every step needed to get the newsarchive Chrome extension up and running on your computer. No programming knowledge is required.

---

## What Does This Extension Do?

newsarchive lets you save a copy of any web page (especially news articles) with a single click. The copy is one `.mhtml` file in your Downloads folder, with the images and styling included, and you can open it later without an internet connection.

It also:
- Offers a **Reader Mode** that shows the article text in a clean reading layout
- Blocks known ad and tracker requests while you browse, so pages and saved copies are cleaner
- Keeps working copies as ordinary files you can back up, move or delete yourself

---

## What You'll Need

- **Google Chrome** browser (version 111 or newer)
- An internet connection (just for the initial download)
- **Chrome or Edge** to open saved copies (Firefox and Safari cannot open `.mhtml` files)

That's it. No other software, accounts, or technical setup is needed.

---

## Step 1: Download the Files from GitHub

The extension files are hosted on GitHub, a website where developers share code. You need to download these files to your computer.

### Option A: Download as a ZIP file (Recommended)

1. Go to the GitHub repository page: `https://github.com/Loumeister/newsarchiver`
2. Look for the green button that says **"<> Code"** near the top-right of the file list
3. Click that green button
4. In the dropdown menu that appears, click **"Download ZIP"**
5. Your browser will download a file called something like `newsarchiver-main.zip`
6. Wait for the download to finish

### Option B: If someone sent you the files directly

If someone shared the files with you (for example, on a USB drive or via email), simply make sure you have the complete folder and skip to Step 2.

---

## Step 2: Extract (Unzip) the Downloaded File

The downloaded file is compressed (like a digital envelope). You need to extract it before Chrome can use it.

### On Windows:
1. Open your **Downloads** folder (or wherever the ZIP file was saved)
2. Find the file called `newsarchiver-main.zip`
3. Right-click on it
4. Click **"Extract All..."**
5. Choose where you want to save the extracted folder (your Desktop works fine)
6. Click **"Extract"**
7. A new folder called `newsarchiver-main` will appear

### On Mac:
1. Open **Finder** and go to your **Downloads** folder
2. Find the file called `newsarchiver-main.zip`
3. Double-click on it
4. A new folder called `newsarchiver-main` will appear right next to the ZIP file

### On Linux:
1. Open your file manager and navigate to your Downloads folder
2. Right-click the ZIP file and select **"Extract Here"**
3. A new folder called `newsarchiver-main` will appear

**Important:** Remember where this extracted folder is located — you'll need to find it again in Step 5.

---

## Step 3: Open Chrome's Extensions Page

1. Open **Google Chrome**
2. In the address bar at the top of the window (where you normally type website addresses), type exactly:
   ```
   chrome://extensions
   ```
3. Press **Enter**
4. You should see the **Extensions** management page

If that doesn't work, you can also get there by:
1. Clicking the **three-dot menu** (⋮) in the top-right corner of Chrome
2. Hovering over **"Extensions"** in the menu
3. Clicking **"Manage Extensions"**

---

## Step 4: Enable Developer Mode

Chrome requires "Developer mode" to be turned on before you can install extensions that aren't from the Chrome Web Store.

1. On the Extensions page, look at the **top-right corner**
2. You'll see a toggle switch labeled **"Developer mode"**
3. Click the toggle to turn it **ON** (it should turn blue)
4. Three new buttons will appear at the top of the page: "Load unpacked", "Pack extension", and "Update"

---

## Step 5: Load the Extension

1. Click the **"Load unpacked"** button (top-left of the Extensions page)
2. A file browser window will open
3. Navigate to the `newsarchiver-main` folder you extracted in Step 2
4. **Open the `extension` folder inside it** — this is important! Don't select the outer folder. You need to go inside it and select the folder called `extension`
5. Click **"Select Folder"** (Windows/Linux) or **"Open"** (Mac)
6. The extension should now appear on the Extensions page with the name **"newsarchive"** and its icon

If you see an error, double-check that you selected the `extension` folder (not the parent `newsarchiver-main` folder).

---

## Step 6: Pin the Extension to Your Toolbar

By default, the extension might be hidden behind Chrome's puzzle-piece icon. To make it easy to access:

1. Click the **puzzle piece icon** (🧩) in the top-right corner of Chrome, next to the address bar
2. Find **"newsarchive"** in the list of extensions
3. Click the **pin icon** (📌) next to it
4. The newsarchive icon will now be permanently visible in your toolbar

---

## How to Use the Extension

### Saving a Page

1. Go to the web page you want to save
2. Click the **newsarchive icon** in your toolbar
3. Click the **"Save snapshot"** button
4. Wait a few seconds. The extension scrolls through the page once so that images load, then saves it
5. The file appears in your Downloads folder as `Downloads/newsarchive/YYYY-MM-DD HHmm <title>.mhtml`, and in the **"Saved Snapshots"** list in the popup

Only normal web pages (`http` and `https`) can be saved, and not from an Incognito window.

### Using Reader Mode

Click the newsarchive icon and then **"Reader Mode"**. The article is shown in a clean reading layout; click **"Exit"** in its toolbar to go back.

### Opening a Saved Page

1. Open the popup and find the page in the **"Saved Snapshots"** list (it shows the 20 newest)
2. Click **"Open"** to open it in Chrome or Edge, or **"Show in folder"** to find the file on your computer

You can also open the `.mhtml` file by dragging it into a Chrome or Edge window. The files stay on your computer if you remove the extension.

### Exporting Older Snapshots

Earlier versions of the extension stored snapshots inside the browser. If you have any, the popup shows "N older snapshots stored in the extension" with an **"Export all"** button.

1. Click **"Export all"**
2. The files are written to `Downloads/newsarchive/legacy/`: one `.html` file and one screenshot per snapshot, the downloaded images and other files, and an `index.json` listing everything
3. If some files fail, the popup lists them. Click **"Export all"** again to finish; it does not create copies. Nothing is deleted from the extension

### Accessing Settings

1. Open the popup and click the **"Settings"** link at the bottom
2. **"Block ads & trackers"** is on by default. Add websites to the **allowlist** (one per line) to turn blocking off there.

---

## Troubleshooting

### "Load unpacked" button is missing
Make sure **Developer mode** is turned on (Step 4). The toggle should be blue.

### Error when loading the extension
Make sure you selected the `extension` folder inside the downloaded files — not the outer `newsarchiver-main` folder. The `extension` folder is the one that contains a file called `manifest.json`.

### The extension icon doesn't appear in the toolbar
Click the **puzzle piece icon** (🧩) in the top-right area of Chrome and pin the extension (Step 6).

### Saving fails or the page is missing images
- Pages with many images can take a few seconds longer. Wait about 10 seconds before assuming it failed.
- Only `http` and `https` pages can be saved, and not from an Incognito window.
- Scroll the page yourself first if it loads content only when you reach it.

### Saved pages are taking up a lot of space
Pages with many images can be large (10 MB or more each). To free up space, delete the files in `Downloads/newsarchive` you no longer need.

### The saved article looks different from the original
Some websites use advanced techniques that may not be fully captured. The extension does its best to preserve the appearance, but some elements (like interactive features, videos, or dynamically loaded content, and web fonts, which fall back to system fonts) may not be included.

### Chrome says "This extension may have been corrupted"
This can happen if files were modified after loading. Re-download the ZIP file and repeat the process from Step 1.

---

## How to Update the Extension

When a new version of the extension is released:

1. Download the latest files from GitHub (repeat Step 1)
2. Extract the new ZIP file (repeat Step 2)
3. Copy the contents of the new `extension` folder over the `extension` folder you loaded in Step 5, replacing the old files
4. Go to `chrome://extensions`
5. Find the **newsarchive** extension and click the **reload icon** (circular arrow ↻) on its card

**Do not remove the extension to update it.** Removing it deletes any older snapshots stored in the extension that you have not exported. If the popup shows "N older snapshots stored in the extension", click **"Export all"** first (see "Exporting Older Snapshots").

---

## How to Remove the Extension

If you ever want to uninstall the extension:

1. Go to `chrome://extensions`
2. Find **newsarchive**
3. Click the **"Remove"** button
4. Confirm by clicking **"Remove"** in the popup dialog

This removes the extension and its settings. Your saved `.mhtml` files in `Downloads/newsarchive` stay where they are. Snapshots from earlier versions that you have not exported yet are removed with the extension, so click **"Export all"** first if you want to keep them.

---

## Privacy and Safety

- Unless you turn on timestamps (see [extension/README.md](extension/README.md#timestamping-new-snapshots)), when you save a page the extension sends nothing to other services. Scrolling only lets the page load what it would load anyway
- It does **not** track you or collect any analytics
- It only saves a page when you click **"Save snapshot"**
- Saved pages are files in your Downloads folder
