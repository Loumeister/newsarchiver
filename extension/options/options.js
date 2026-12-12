const adBlockToggle = document.getElementById('adblock-enabled');
const adBlockAllowlistArea = document.getElementById('adblock-allowlist');
const saveAllowlistBtn = document.getElementById('save-allowlist');
const adBlockSaved = document.getElementById('adblock-saved');

function showSaved(el) {
  el.classList.add('visible');
  setTimeout(() => el.classList.remove('visible'), 2000);
}

// ── Ad / tracker blocking (stored in chrome.storage.local) ────────────────
chrome.storage.local.get(
  { adBlockEnabled: true, adBlockAllowlist: [] },
  (cfg) => {
    adBlockToggle.checked = cfg.adBlockEnabled;
    adBlockAllowlistArea.value = (cfg.adBlockAllowlist || []).join('\n');
  }
);

adBlockToggle.addEventListener('change', () => {
  chrome.storage.local.set({ adBlockEnabled: adBlockToggle.checked }, () => showSaved(adBlockSaved));
});

saveAllowlistBtn.addEventListener('click', () => {
  const domains = adBlockAllowlistArea.value
    .split('\n')
    .map(d => d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, ''))
    .filter(Boolean);
  // De-duplicate while preserving order
  const unique = [...new Set(domains)];
  adBlockAllowlistArea.value = unique.join('\n');
  chrome.storage.local.set({ adBlockAllowlist: unique }, () => showSaved(adBlockSaved));
});
