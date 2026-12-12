// Turns a base64 data URL into a blob: URL. Only a document can do that; the service worker cannot.
// The blob URL lives until this document is closed. (fetch() of a data URL fails on 8 MB+.)
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'offscreen' || sender.id !== chrome.runtime.id) return;
  try {
    const [, type, base64] = /^data:([^,]*);base64,(.*)$/s.exec(msg.dataUrl);
    const blob = new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type });
    sendResponse({ url: URL.createObjectURL(blob) });
  } catch (err) {
    sendResponse({ error: err.message });
  }
});
