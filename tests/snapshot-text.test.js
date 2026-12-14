const fs = require('fs');
const path = require('path');

// The extension's modules are ES modules and Jest here runs CommonJS: load the file with its import and `export` removed.
function load() {
  const src = fs.readFileSync(path.join(__dirname, '../extension/viewer/snapshot-text.js'), 'utf8');
  return new Function('MAX_BYTES', `${src.replace(/^import .*$/gm, '').replace(/^export /gm, '')}; return { rewriteAddresses, importsIn };`)(64 * 1024 * 1024);
}
const { rewriteAddresses, importsIn } = load();
// Each @import address found becomes "import:<address>".
const rewrite = css => rewriteAddresses(css, address => `import:${address}`);

describe('rewriteAddresses rewrites only the addresses Chrome reads', () => {
  test.each([
    ['@import url(a.css);', '@import url("import:a.css");'],
    ['@import "a.css" layer(x);', '@import url("import:a.css") layer(x);'],
    ["@IMPORT URL( 'a.css' ) supports(display: grid) print;", '@IMPORT url("import:a.css") supports(display: grid) print;'],
    ['@import url(  a.css  );', '@import url("import:a.css");'],
    // a url token, also after . ! or an escape and whitespace, holds a quote that starts no string
    ['.a{b:url(a"b) .url(a"b) !url(a"b) \\75  url(a"b)} @import "a.css";', '.a{b:url(a"b) .url(a"b) !url(a"b) \\75  url(a"b)} @import url("import:a.css");'],
  ])('%j becomes %j', (css, out) => expect(rewrite(css)).toBe(out));

  test.each([
    // url() outside an @import: an image, a namespace, a custom property and a style() query keep what they matched
    '.a{background:url(img.png)} .b{background:URL("img.png")}',
    '@namespace h url(http://www.w3.org/1999/xhtml); @namespace url("http://www.w3.org/1999/xhtml");',
    'body{--x:url(img.png)} @container style(--x: url(img.png)) { .h{display:none} }',
    // Inside strings and comments: an attribute selector keeps matching what it matched at save time.
    '.h[data-x=\'@import "a.css"\']{display:none}',
    '.h[data-x="@import url(a.css)"]{display:none}',
    '/* @import "a.css" " */ .h[data-x="@import \'a.css\'"]{display:none}',
    '.h{display:none} /* @import "a.css" never closed',
    '.a\\"b{} .h[data-x="@import \'a.css\'"]{display:none}', // an escaped quote starts no string
    '.h[data-x="\\41\n@import \'a.css\'"]{}', // a hex escape takes the newline after it, so the string goes on
    '.h[data-x="a\\\r\n@import \'a.css\'"]{}', // an escaped newline continues the string
    '.h[data-x="@import \'a.css\'', // a string the end of the text closes
    // url( inside a longer name, after an escape, #, @ or a number is no url token: its quote starts a string
    ...['x', '-', '_', '5', 'é', '#', '@', '\\75 ', '\\\\'].map(before => `.a{b:${before}url(a"b)} @import "a.css";`),
    // a url() with more than a string, and a bad url
    '@import url(a b); @import url(a(b); @import url("a" b); @import url(a"b); @import url(a.css',
    // an address with an escape, an @import without whitespace or escaped, and one with a bad string
    '@import url(a\\.css); @import url("a\\.css"); @import "a\\.css";',
    '@import"a.css"; @\\69mport "a.css"; @import u\\72l(a.css); @import url(a.css',
  ])('%j stays as it is', css => expect(rewrite(css)).toBe(css));

  test.each(['\n', '\r\n', '\r', '\f'])('a string that a newline (%j) ends leaves the rule after it in code', nl => {
    expect(rewrite(`.a{content:"x${nl}}.h[data-x="@import url(a.css)"]{display:none}@import url(b.css);`))
      .toBe(`.a{content:"x${nl}}.h[data-x="@import url(a.css)"]{display:none}@import url("import:b.css");`);
    expect(rewrite(`@import "a.css${nl};@import url(b.css);`)).toBe(`@import "a.css${nl};@import url("import:b.css");`);
  });

  test('an address that replace leaves out keeps its text', () => {
    expect(rewriteAddresses('@import url(a.css); .a{b:url(img.png)}', () => null)).toBe('@import url(a.css); .a{b:url(img.png)}');
  });
});

describe('importsIn bounds the @import rules Chrome could read', () => {
  test('each @import and each at-keyword with an escape counts, also forms the rewrite leaves and ones in strings', () => {
    expect(importsIn('@import"a.css"; @\\69mport "a.css"; @IMPORT/**/"a.css"; @media print{} .a[x="@import"]{}')).toBe(4);
  });

  test('over 1000 is refused', () => {
    expect(importsIn('@\\69mport"b.css";'.repeat(1000))).toBe(1000);
    expect(() => importsIn('@\\69mport"b.css";'.repeat(1001))).toThrow("the page's stylesheets import other stylesheets more than 1000 times in all");
  });
});
