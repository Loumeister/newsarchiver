// Compares two saved .mhtml files chosen by the user. Everything comes from those files (and their optional record and
// timestamp): the page reads no stored text and no setting, and sends nothing anywhere.
import { checkSize } from '../lib/mhtml.js';
import { sha256Hex, verifyRecord } from '../lib/record.js';
import { checkResponse } from '../lib/timestamp.js';
import { urlKey, comparedText, diffTexts } from '../lib/textdiff.js';
import { NOTE, el, summaryLine, renderRows } from './diff-view.js';
import { readSnapshotText } from './snapshot-text.js';

const DIFFERENCES = "This result can differ from the popup's comparison at save time in four ways: the title and byline come from the page's markup, not from JSON-LD (a saved file holds no scripts); the page is laid out at a fixed width of 1280 px with default preferences, whatever the tab it was saved from, so text the page hid only at another width or in dark mode (media queries, viewport units, prefers-color-scheme or prefers-reduced-motion) is read as shown; the text is read from the saved file, not from the live tab; and Chrome does not save the stylesheets a page builds from script (adoptedStyleSheets), so text hidden only by them is read as shown, nor the media condition of a <style> element, so its rules apply here whatever the media.";

const RECORD_STATUS = {
  match: 'Matches its record.',
  changed: 'Differs from its record: this is not the file the record describes. It is still compared.',
  'no-record': 'No record chosen.',
  unreadable: 'The record could not be read: it is not JSON or has no 64-digit sha256.',
};

const $ = id => document.getElementById(id);
$('note').textContent = NOTE;
$('version').textContent = `Extension version ${chrome.runtime.getManifest().version}.`;
$('differences').textContent = DIFFERENCES;

const slots = ['earlier', 'later'].map(name => {
  const root = $(`slot-${name}`);
  // file: name, bytes, sha256, address, text ({ title, headline, byline, paragraphs }), error; recordText, recordAt, tsr: from the optional files
  // gen, recordGen, tsrGen: the latest choice of each file, so that a slower earlier read never wins
  return { name, root, info: root.querySelector('.info'), host: $(`frame-${name}`), file: null, recordText: null, recordAt: NaN, tsr: null, gen: 0, recordGen: 0, tsrGen: 0, paint: 0 };
});

const readBytes = async file => new Uint8Array(await file.arrayBuffer());

async function chooseSnapshot(slot, input) {
  const gen = ++slot.gen;
  const file = input.files[0];
  slot.file = file ? { name: file.name } : null;
  slot.host.replaceChildren();
  $('rows').replaceChildren(); // the result of the previous file never stands next to this one's name
  $('message').textContent = '';
  $('warnings').replaceChildren();
  if (!file) return refresh();
  const f = slot.file;
  try {
    checkSize(file.name, file.size);
    const bytes = await readBytes(file);
    f.bytes = bytes;
    f.sha256 = await sha256Hex(bytes);
    await paint(slot);
    if (gen !== slot.gen) return; // the frame is a newer file's; past here the read waits only on frames a newer choice removes
    const { address, article } = await readSnapshotText(bytes, slot.host);
    try { urlKey(address); } catch { throw new Error(`the address it was saved from (${address}) is not a URL`); }
    const paragraphs = comparedText(article);
    if (!paragraphs) throw new Error('no article text was found in this page (it is not recognized as an article)');
    f.address = address;
    f.text = { title: article.title, headline: article.headline, byline: article.byline, paragraphs };
  } catch (err) {
    f.error = err.message;
  }
  if (gen === slot.gen) await refresh();
}

async function chooseRecord(slot, input) {
  const gen = ++slot.recordGen;
  const file = input.files[0];
  const text = file ? await file.text() : null;
  if (gen !== slot.recordGen) return;
  slot.recordText = text;
  let savedAt = NaN;
  try { savedAt = Date.parse(JSON.parse(text).savedAt); } catch { /* not a record: shown as unreadable */ }
  slot.recordAt = savedAt;
  await refresh();
}

async function chooseTimestamp(slot, input) {
  const gen = ++slot.tsrGen;
  const tsr = input.files[0] ? await readBytes(input.files[0]) : null;
  if (gen !== slot.tsrGen) return;
  slot.tsr = tsr;
  await refresh();
}

/** Show what is known of the slot's files: name, hash, text read, record and timestamp status. */
async function paint(slot) {
  const mine = ++slot.paint;
  const f = slot.file;
  const lines = [];
  if (f) {
    lines.push(el('div', '', `File: ${f.name}`));
    if (f.sha256) {
      lines.push(el('div', '', `SHA-256: ${f.sha256}`));
      lines.push(el('div', '', RECORD_STATUS[await verifyRecord(f.bytes, slot.recordText)]));
      let tsrLine = 'No timestamp chosen.';
      if (slot.tsr) {
        try {
          checkResponse(slot.tsr, f.sha256);
          tsrLine = "The timestamp response contains this file's hash. Its signature is not checked here: verify it with openssl ts -verify.";
        } catch (err) { tsrLine = `The timestamp response does not match this file: ${err.message}.`; }
      }
      lines.push(el('div', '', tsrLine));
    }
    if (f.error) {
      const error = el('div', 'error', `${f.name}: ${f.error}`);
      error.setAttribute('role', 'alert');
      lines.push(error);
    }
    else if (f.text) {
      const row = (label, cls, value) => { const d = el('div', '', `${label}: `); d.append(el('span', cls, value)); return d; };
      lines.push(row('Title', 'slot-title', f.text.title || ''), row('Headline', 'slot-headline', f.text.headline || ''));
    }
  }
  if (mine === slot.paint) slot.info.replaceChildren(...lines);
}

async function refresh() {
  await Promise.all(slots.map(paint));
  const [a, b] = slots;
  const warnings = $('warnings'), message = $('message'), rows = $('rows');
  warnings.replaceChildren();
  rows.replaceChildren();
  message.textContent = '';
  const warn = text => warnings.append(el('div', '', text));
  if (a.file?.address && b.file?.address && urlKey(a.file.address) !== urlKey(b.file.address)) {
    warn(`These files were saved from different addresses (${a.file.address} and ${b.file.address}). They are still compared.`);
  }
  if (b.recordAt < a.recordAt) warn('The record of the Later snapshot is older than the record of the Earlier snapshot: are the files in the right order?');
  if (!a.file || !b.file) { message.textContent = 'Choose a snapshot in each slot to compare them.'; return; }
  if (!a.file.text || !b.file.text) return; // the slot that failed says why; the other keeps its result
  const diff = diffTexts(a.file.text, b.file.text);
  message.textContent = summaryLine(diff);
  renderRows(rows, diff, b.file.text);
}

// What a handler did not expect is still shown on the page, never only in the console.
const report = err => { $('message').textContent = `Something went wrong: ${err.message}`; };
for (const slot of slots) {
  slot.root.querySelector('.f-mhtml').addEventListener('change', e => chooseSnapshot(slot, e.target).catch(report));
  slot.root.querySelector('.f-record').addEventListener('change', e => chooseRecord(slot, e.target).catch(report));
  slot.root.querySelector('.f-tsr').addEventListener('change', e => chooseTimestamp(slot, e.target).catch(report));
}
refresh().catch(report);
