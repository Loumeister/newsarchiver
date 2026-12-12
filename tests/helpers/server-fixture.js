// Builds a data dir shaped like what the old local server wrote.
const fs = require('fs');
const path = require('path');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);
const ID = 'a1b2c3';
const TITLE = 'Über die Brücke – 日本語: "x"/y?';
const IMG = '1111111111111111111111111111111111111111.png';
const IMG2 = '2222222222222222222222222222222222222222.png';
const BG = '3333333333333333333333333333333333333333.png';
const CSS_BG = '4444444444444444444444444444444444444444.png';
const GONE = '9999999999999999999999999999999999999999.png';
// With no extension for the MIME type the server took the URL's, characters and all.
const ODD = ['5555555555555555555555555555555555555555.png(1)', '6666666666666666666666666666666666666666.p%20ng'];

function html({ withMissing }) {
  const a = `/assets/${ID}/`;
  return `<!DOCTYPE html><html><head><base href="/snap/${ID}/"><meta charset="utf-8"><title>t</title>
<style>#bg{width:20px;height:20px;background:url(${a}${BG})}</style></head><body>
<div id="__archive-toolbar__">toolbar <a id="shot" href="/snap/${ID}/screenshot">Screenshot</a></div>
<img id="odd1" src="${a}${ODD[0]}"><img id="odd2" src="${a}${ODD[1]}">
<img id="plain" src="${a}${IMG}">
<img id="set" src="${a}${IMG}" srcset="${a}${IMG} 1x, ${a}${IMG2} 2x">
<div id="inline" style="width:20px;height:20px;background:url('${a}${CSS_BG}')"></div>
<div id="bg"></div>
<img id="broken" src="data:image/png;base64,AAAA" onerror="window.__ran=1">
${withMissing ? `<img id="gone" src="${a}${GONE}">` : ''}
</body></html>`;
}

function buildDataDir(root, { withMissing = true } = {}) {
  const snap = path.join(root, 'snapshots', ID);
  const assets = path.join(root, 'assets', ID);
  fs.mkdirSync(snap, { recursive: true });
  fs.mkdirSync(assets, { recursive: true });
  fs.writeFileSync(path.join(snap, 'index.html'), html({ withMissing }));
  fs.writeFileSync(path.join(snap, 'screenshot.png'), PNG);
  fs.writeFileSync(path.join(snap, 'meta.json'), JSON.stringify({
    id: ID, originalUrl: 'https://example.com/a', timestamp: '2026-01-02T03:04:05.000Z', title: TITLE, fallbackSource: 'playwright',
  }, null, 2));
  for (const f of [IMG, IMG2, BG, CSS_BG, ...ODD]) fs.writeFileSync(path.join(assets, f), PNG);
  return { id: ID, title: TITLE, png: PNG };
}

module.exports = { buildDataDir, ID, IMG, GONE, ODD, PNG };
