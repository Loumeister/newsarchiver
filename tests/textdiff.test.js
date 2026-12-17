const fs = require('fs');
const path = require('path');

// The extension's modules are ES modules and Jest here runs CommonJS: load the file with `export` removed.
function load() {
  const src = fs.readFileSync(path.join(__dirname, '../extension/lib/textdiff.js'), 'utf8');
  return new Function('crypto', `${src.replace(/^export /gm, '')}; return { urlKey, normalizeParagraphs, textHash, diffParagraphs, diffTexts, comparedText };`)(globalThis.crypto);
}
const { urlKey, normalizeParagraphs, textHash, diffParagraphs, diffTexts, comparedText } = load();

const A = 'The harbour board met on Tuesday to discuss the budget.';
const B = 'The board expects to spend 14 million euros on the new pier.';
const C = 'Residents asked for quieter night work near the water.';
const words = t => t.split(' ').length;
const D = 'A spokesperson for the ferry company welcomed the plan.';

describe('urlKey', () => {
  test('drops the fragment and tracking parameters, keeps everything else', () => {
    expect(urlKey('https://example.com/a/b?id=7&utm_source=x&UTM_medium=y&fbclid=1&gclid=2&page=2#comments'))
      .toBe('https://example.com/a/b?id=7&page=2');
    expect(urlKey('https://example.com/a?utm_campaign=z#top')).toBe('https://example.com/a');
    expect(urlKey('https://example.com/a?b=c%20d&utm_x=1')).toBe(urlKey('https://example.com/a?b=c%20d'));
  });

  test('different articles stay different', () => {
    expect(urlKey('https://example.com/a?id=1')).not.toBe(urlKey('https://example.com/a?id=2'));
    expect(urlKey('http://example.com/a')).not.toBe(urlKey('https://example.com/a'));
  });
});

describe('normalizeParagraphs', () => {
  test('NFC, collapsed whitespace, no empty paragraphs; digits, case and punctuation kept', () => {
    expect(normalizeParagraphs(['  Café \n\t au   lait 12, Ok! ', '   ', ''])).toEqual(['Café au lait 12, Ok!']);
  });

  test('texts that differ only in normalization compare equal', async () => {
    const a = normalizeParagraphs(['Café  au\nlait']);
    const b = normalizeParagraphs(['Café au lait']);
    expect(await textHash(a)).toBe(await textHash(b));
    expect(diffParagraphs(a, b).paragraphs).toBe(0);
  });
});

describe('textHash', () => {
  test('is the SHA-256 of the paragraphs joined by newlines', async () => {
    // SHA-256 of "abc" (FIPS 180-2 test vector)
    expect(await textHash(['abc'])).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(await textHash(['a', 'b'])).not.toBe(await textHash(['ab']));
  });
});

describe('diffParagraphs', () => {
  test('identical text has no changes', () => {
    const d = diffParagraphs([A, B, C], [A, B, C]);
    expect(d).toMatchObject({ paragraphs: 0, added: 0, removed: 0, numbers: 0, differentView: false });
    expect(d.rows.map(r => r.kind)).toEqual(['same', 'same', 'same']);
  });

  test('a one-word change marks that paragraph and one word on each side', () => {
    const d = diffParagraphs([A, B], [A.replace('Tuesday', 'Wednesday'), B]);
    expect(d).toMatchObject({ paragraphs: 1, added: 1, removed: 1, numbers: 0 });
    expect(d.rows.map(r => r.kind)).toEqual(['changed', 'same']);
    expect(d.rows[0].old.filter(r => r.changed)).toEqual([{ text: 'Tuesday', changed: true }]);
    expect(d.rows[0].new.filter(r => r.changed)).toEqual([{ text: 'Wednesday', changed: true }]);
  });

  test('a number-only change is counted separately and still counted as a change', () => {
    const numberOnly = diffParagraphs([A, B], [A, B.replace('14', '16')]);
    expect(numberOnly).toMatchObject({ paragraphs: 1, added: 1, removed: 1, numbers: 1 });
    const mixed = diffParagraphs([A, B], [A, B.replace('14 million', '16 billion')]);
    expect(mixed).toMatchObject({ paragraphs: 1, added: 2, removed: 2, numbers: 0 });
  });

  test('a replaced sentence is one run of removed and one run of added words', () => {
    const d = diffParagraphs([`${A} Old claim stands.`], [`${A} New claim.`]);
    expect(d.rows[0].old.filter(r => r.changed)).toEqual([{ text: 'Old claim stands.', changed: true }]);
    expect(d.rows[0].new.filter(r => r.changed)).toEqual([{ text: 'New claim.', changed: true }]);
  });

  test('an added paragraph', () => {
    const d = diffParagraphs([A, C], [A, B, C]);
    expect(d).toMatchObject({ paragraphs: 1, added: words(B), removed: 0 });
    expect(d.rows.map(r => r.kind)).toEqual(['same', 'added', 'same']);
  });

  test('a removed paragraph', () => {
    const d = diffParagraphs([A, B, C], [A, C]);
    expect(d).toMatchObject({ paragraphs: 1, added: 0, removed: words(B) });
    expect(d.rows.map(r => r.kind)).toEqual(['same', 'removed', 'same']);
  });

  test('a moved paragraph is marked as moved and its words are not counted', () => {
    const d = diffParagraphs([A, B, C, D], [A, C, D, B]);
    expect(d).toMatchObject({ paragraphs: 1, added: 0, removed: 0 });
    expect(d.rows.filter(r => r.moved).map(r => [r.kind, r.text])).toEqual([['removed', B], ['added', B]]);
  });

  test('two unlike paragraphs are one removed and one added, not an edited paragraph', () => {
    const d = diffParagraphs([A, B], [A, D]);
    expect(d.rows.map(r => r.kind)).toEqual(['same', 'removed', 'added']);
  });

  test('a paragraph inserted directly above an edited one is one added and one changed paragraph', () => {
    const B2 = B.replace('14', '16');
    const d = diffParagraphs([A, B, C], [A, D, B2, C]);
    expect(d.rows.map(r => r.kind)).toEqual(['same', 'added', 'changed', 'same']);
    expect(d).toMatchObject({ paragraphs: 2, added: words(D) + 1, removed: 1, numbers: 1 });
    expect(d.rows[2].old.filter(r => r.changed)).toEqual([{ text: '14', changed: true }]);
    expect(d.rows[2].new.filter(r => r.changed)).toEqual([{ text: '16', changed: true }]);
  });

  test('the length ratio flags a different view, not an edit', () => {
    const long = [A, B, C, D];
    expect(diffParagraphs(long, [A]).differentView).toBe(true); // under half
    expect(diffParagraphs([A], long).differentView).toBe(true); // over twice
    expect(diffParagraphs(long, [A, B, C]).differentView).toBe(false);
    expect(diffParagraphs(long, [A, B, C, D, A]).differentView).toBe(false);
  });

  test('a large text with an edit in the middle is compared quickly', () => {
    const many = Array.from({ length: 3000 }, (_, i) => `Paragraph number ${i} of a long live blog.`);
    const edited = many.slice();
    edited[1500] = many[1500].replace('long', 'short');
    const d = diffParagraphs(many, edited);
    expect(d).toMatchObject({ paragraphs: 1, added: 1, removed: 1 });
  });
});

describe('diffTexts', () => {
  const T = 'Harbour board approves the new pier budget';
  const T2 = `${T} after a long review`;
  // A save whose h1 equalled the title has one headline line; the h1 that differs is a line of its own (here as body text, as Readability may keep it).
  const one = { title: T, headline: T, paragraphs: [T, A, B] };
  const two = { title: T, headline: T2, paragraphs: [T, T2, A, B] };

  test('an h1 edited away from the title it first equalled is a word diff, not an added line', () => {
    const d = diffTexts(one, two);
    expect(d.rows.map(r => r.kind)).toEqual(['same', 'changed', 'same', 'same']);
    expect(d.rows[1].new.filter(r => r.changed)).toEqual([{ text: 'after a long review', changed: true }]);
    expect(d).toMatchObject({ paragraphs: 1, added: 4, removed: 0 });
    // the same pairing when it is the earlier save that has the edited h1
    expect(diffTexts(two, one)).toMatchObject({ paragraphs: 1, added: 0, removed: 4 });
  });

  test('an h1 that first equalled the title apart from letter case is paired as written', () => {
    const title = 'Harbour Board Approves The New Pier Budget';
    const before = { title, headline: T, paragraphs: [title, A, B] };
    const edited = diffTexts(before, { title, headline: T2, paragraphs: [title, T2, A, B] });
    expect(edited.rows.map(r => r.kind)).toEqual(['same', 'changed', 'same', 'same']);
    expect(edited).toMatchObject({ paragraphs: 1, added: 4, removed: 0 });
    // A title-only edit leaves the unchanged h1 alone.
    const retitled = diffTexts(before, { title: `${title} Plan`, headline: T, paragraphs: [`${title} Plan`, T, A, B] });
    expect(retitled.rows.map(r => r.kind)).toEqual(['changed', 'same', 'same', 'same']);
    expect(retitled).toMatchObject({ paragraphs: 1, added: 1, removed: 0 });
    // A text stored with that h1 as a line of its own (by an earlier version) is not given it twice.
    const stored = { title, headline: T, paragraphs: [title, T, A, B] };
    expect(diffTexts(stored, { title, headline: T2, paragraphs: [title, T2, A, B] })).toMatchObject({ paragraphs: 1, added: 4, removed: 0 });
  });

  test('the h1 further down the text is paired where it stands', () => {
    const d = diffTexts(one, { title: T, headline: T2, paragraphs: [T, A, T2, B] });
    expect(d.rows.map(r => r.kind)).toEqual(['same', 'same', 'changed', 'same']);
  });

  test('without an earlier h1 equal to the title there is no pairing: a new h1 is an added line', () => {
    const noH1 = { title: T, headline: '', paragraphs: [T, A, B] };
    expect(diffTexts(noH1, two).rows.map(r => r.kind)).toEqual(['same', 'added', 'same', 'same']);
    expect(diffTexts(one, one)).toMatchObject({ paragraphs: 0 });
  });
});

describe('comparedText', () => {
  const art = (title, headline, paragraphs) => ({ title, headline, paragraphs });
  test('an h1 equal to the title gives one line', () => {
    expect(comparedText(art('Pier approved', 'Pier approved', ['Pier approved', A]))).toEqual(['Pier approved', A]);
  });
  test('an h1 that differs only in case or spacing counts as the title', () => {
    expect(comparedText(art('Pier approved', 'PIER  APPROVED', [A]))).toEqual(['Pier approved', A]);
    expect(comparedText(art('Pier approved', 'Pierapproved', ['Pier  Approved', A]))).toEqual(['Pier approved', A]);
  });
  test('an h1 that differs in words comes second, and body copies of both are dropped', () => {
    expect(comparedText(art('Pier approved', 'Board backs new pier', [' board backs  new pier', A, 'PIER APPROVED']))).toEqual(['Pier approved', 'Board backs new pier', A]);
  });
  test('a body copy of the headline is dropped when there is no title line', () => {
    expect(comparedText(art('', 'Board backs new pier', ['Board backs new pier', A]))).toEqual(['Board backs new pier', A]);
  });
  test('null when nothing is left', () => {
    expect(comparedText(null)).toBeNull();
    expect(comparedText(art('', '', ['  ', '']))).toBeNull();
  });
});
