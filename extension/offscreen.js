// Turns a blob stored in the Cache API into a blob: URL. Only a document can do that; the
// service worker cannot. The URL lives until this document is closed.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'offscreen' || sender.id !== chrome.runtime.id) return;
  caches.open(msg.cache)
    .then(cache => cache.match(msg.key))
    .then(response => response.blob())
    .then(blob => sendResponse({ url: URL.createObjectURL(blob) }), err => sendResponse({ error: err.message }));
  return true;
});
