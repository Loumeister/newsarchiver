const fs = require('fs');
const path = require('path');

// The extension's modules are ES modules and Jest here runs CommonJS: load the file with its import and `export` removed.
function load() {
  const src = fs.readFileSync(path.join(__dirname, '../extension/viewer/snapshot-text.js'), 'utf8');
  return new Function('MAX_BYTES', `${src.replace(/^import .*$/gm, '').replace(/^export /gm, '')}; return { rewriteAddresses };`)(64 * 1024 * 1024);
}
const { rewriteAddresses } = load();
// Each address found becomes "import:<address>" or "image:<address>".
const rewrite = css => rewriteAddresses(css, (address, isImport) => `${isImport ? 'import' : 'image'}:${address}`);

describe('rewriteAddresses rewrites only the addresses Chrome reads', () => {
  test.each([
    ['@import url(a.css);', '@import url("import:a.css");'],
    ['@import "a.css" layer(x);', '@import url("import:a.css") layer(x);'],
    ["@IMPORT URL( 'a.css' ) supports(display: grid) print;", '@IMPORT url("import:a.css") supports(display: grid) print;'],
    ['.a{background:url(img.png)}', '.a{background:url("image:img.png")}'],
    [".a{background:url( 'img.png' )} .b{background:URL(\"img.png\")}", '.a{background:url("image:img.png")} .b{background:url("image:img.png")}'],
    ['.a{background:url(  img.png  )}', '.a{background:url("image:img.png")}'],
    ['.a{b:.url(i) !url(i) \\75  url(i)}', '.a{b:.url("image:i") !url("image:i") \\75  url("image:i")}'], // a new name starts at url(
  ])('%j becomes %j', (css, out) => expect(rewrite(css)).toBe(out));

  test.each([
    // Inside strings and comments: an attribute selector keeps matching what it matched at save time.
    '.h[data-x="url(img.png)"]{display:none}',
    ".h[data-x='url(img.png)']{display:none}",
    '.h[data-x=\'@import "a.css"\']{display:none}',
    '/* url(img.png) " */ .h[data-x="url(img.png)"]{display:none}',
    '.h{display:none} /* url(img.png) never closed',
    '.a\\"b{} .h[data-x="url(img.png)"]{display:none}', // an escaped quote starts no string
    '.h[data-x="\\41\nurl(img.png)"]{}', // a hex escape takes the newline after it, so the string goes on
    '.h[data-x="a\\\r\nurl(img.png)"]{}', // an escaped newline continues the string
    '.h[data-x="url(img.png)', // a string the end of the text closes
    // url( inside a longer name, after an escape, #, @ or a number
    '.a{b:xurl(i) -url(i) _url(i) 5url(i) éurl(i) #url(i) @url(i) \\75 url(i) \\\\url(i) u\\72l(i)}',
    // a bad url, whose quote starts no string, and a url() with more than a string
    '.a{b:url(a"b)} .h[data-x="url(img.png)"]{display:none}',
    '.a{b:url(a b)} .c{b:url(a(b)} .d{b:url("a" b)} .e{b:url(img.png',
    // an address with an escape, an @import without whitespace or escaped, and one with a bad string
    '.a{b:url(a\\.png)} .c{b:url("a\\.png")} @import "a\\.css";',
    '@import"a.css"; @\\69mport "a.css"; @import u\\72l(a.css); @import url(a.css',
  ])('%j stays as it is', css => expect(rewrite(css)).toBe(css));

  test.each(['\n', '\r\n', '\r', '\f'])('a string that a newline (%j) ends leaves the rule after it in code', nl => {
    expect(rewrite(`.a{content:"x${nl}}.h[data-x="url(img.png)"]{display:none;background:url(img.png)}`))
      .toBe(`.a{content:"x${nl}}.h[data-x="url(img.png)"]{display:none;background:url("image:img.png")}`);
    expect(rewrite(`@import "a.css${nl};@import url(b.css);`)).toBe(`@import "a.css${nl};@import url("import:b.css");`);
  });

  test('an address that replace leaves out keeps its text', () => {
    expect(rewriteAddresses('@import url(a.css); .a{b:url(img.png)}', () => null)).toBe('@import url(a.css); .a{b:url(img.png)}');
  });
});
