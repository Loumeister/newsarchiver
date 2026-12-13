# Mozilla Readability

`Readability.js`, `Readability-readerable.js` (`isProbablyReaderable`, which decides whether a page has an article) and `LICENSE.md` (Apache-2.0) are copied unchanged from the npm package
`@mozilla/readability@0.6.0`.

Integrity: `sha512-juG5VWh4qAivzTAeMzvY9xs9HY5rAcr2E4I7tiSSCokRFi7XIZCAu92ZkSTsIj1OPceCifL3cpfteP3pDT9/QQ==`

Both are injected, before `article.js`, for Reader Mode (before `reader.js`) and on every save (the article text for the edit comparison).
