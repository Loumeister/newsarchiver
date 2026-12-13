/**
 * Reader Mode: shows the article text of the current page in a clean reading layout.
 * Injected by the popup's "Reader Mode" button. It copies the article, without scripts, into an overlay.
 */
(() => {
  if (document.getElementById('reader-root')) return; // already active

  /** Find the article body element with the most text content. */
  function findArticleBody() {
    const candidates = [
      '[data-testid="article-body"]',
      '[role="article"]',
      'article',
      '[class*="article-body"]',
      '[class*="story-body"]',
      '[class*="post-content"]',
      '[class*="entry-content"]',
      '[class*="content-body"]',
      'main',
    ];
    let best = null;
    let bestLen = 0;
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el) {
        const len = el.innerText ? el.innerText.length : 0;
        if (len > bestLen) { bestLen = len; best = el; }
      }
    }
    return best;
  }

  /** Remove scripts and inline handlers from a node so none of the page's code runs again. */
  function stripActive(node) {
    node.querySelectorAll('script').forEach(s => s.remove());
    for (const el of [node, ...node.querySelectorAll('*')]) {
      for (const { name } of [...el.attributes]) if (name.toLowerCase().startsWith('on')) el.removeAttribute(name);
    }
    return node;
  }

  /**
   * Run Mozilla Readability on a clone of the page; null when the libraries fail or, if gated,
   * the page is not probably an article.
   */
  function readabilityArticle({ gated = true } = {}) {
    // Readability itself never says "no article" (it falls back to the whole body), so ask isProbablyReaderable first.
    if (typeof Readability !== 'function' || typeof isProbablyReaderable !== 'function') {
      console.warn('Reader Mode: Readability is not loaded; using the built-in heuristic.');
      return null;
    }
    try {
      if (gated && !isProbablyReaderable(document)) return null;
      const art = new Readability(document.cloneNode(true)).parse();
      return art && art.content ? art : null;
    } catch (e) {
      console.warn('Reader Mode: Readability failed; using the built-in heuristic.', e);
      return null;
    }
  }

  /** Inject reader.css and render a clean reading layout over the page. */
  function activateReaderMode() {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = chrome.runtime.getURL('reader.css');
    document.head.appendChild(link);

    const detected = readabilityArticle();
    const articleEl = detected ? null : findArticleBody();
    // Last resort when neither finds anything: Readability's own guess, shown as a guess.
    const art = detected || (articleEl ? null : readabilityArticle({ gated: false }));
    const guessed = !detected && (art || articleEl);
    const headline = document.querySelector('h1') ||
                     document.querySelector('[class*="headline"]') ||
                     document.querySelector('[class*="title"]');
    const byline = document.querySelector('[class*="byline"]') ||
                   document.querySelector('[class*="author"]') ||
                   document.querySelector('[rel="author"]');
    const dateEl = document.querySelector('time') ||
                   document.querySelector('[class*="date"]') ||
                   document.querySelector('[class*="timestamp"]');

    const root = document.createElement('div');
    root.id = 'reader-root';

    const header = document.createElement('div');
    header.className = 'reader-header';
    const headlineText = art ? art.title : headline && headline.textContent.trim();
    const bylineText = art ? art.byline : byline && byline.textContent.trim();
    if (headlineText) {
      const h = document.createElement('h1');
      h.className = 'reader-headline';
      h.textContent = headlineText;
      header.appendChild(h);
    }
    if (bylineText) {
      const b = document.createElement('div');
      b.className = 'reader-byline';
      b.textContent = bylineText;
      header.appendChild(b);
    }
    if (guessed) {
      const n = document.createElement('div');
      n.className = 'reader-note';
      n.textContent = 'No article was detected; showing a best guess.';
      header.appendChild(n);
    }
    if (dateEl) {
      const d = document.createElement('div');
      d.className = 'reader-date';
      d.textContent = dateEl.textContent.trim();
      header.appendChild(d);
    }
    const sourceLink = document.createElement('a');
    sourceLink.className = 'reader-source-link';
    sourceLink.href = window.location.href;
    sourceLink.target = '_blank';
    sourceLink.rel = 'noopener';
    sourceLink.textContent = window.location.hostname;
    header.appendChild(sourceLink);
    root.appendChild(header);

    const bodyDiv = document.createElement('div');
    bodyDiv.className = 'reader-body';
    if (art) {
      // Parsed into an inert document, so nothing in it runs before it is stripped and adopted.
      const doc = new DOMParser().parseFromString(art.content, 'text/html');
      bodyDiv.append(...stripActive(doc.body).childNodes);
    } else if (articleEl) {
      bodyDiv.append(...stripActive(articleEl.cloneNode(true)).childNodes);
    } else {
      bodyDiv.innerHTML = '<p><em>Could not extract article body.</em></p>';
    }
    root.appendChild(bodyDiv);

    // Toolbar with font size + theme + exit
    const toolbar = document.createElement('div');
    toolbar.id = 'reader-toolbar';
    toolbar.innerHTML = `
      <span class="reader-title-bar">${document.title.replace(/</g, '&lt;')}</span>
      <div class="reader-font-controls">
        <button class="reader-btn" id="reader-font-dec" title="Smaller">A−</button>
        <span class="reader-font-size-label" id="reader-font-label">18px</span>
        <button class="reader-btn" id="reader-font-inc" title="Larger">A+</button>
      </div>
      <button class="reader-btn" id="reader-theme-sepia">Sepia</button>
      <button class="reader-btn" id="reader-theme-dark">Dark</button>
      <button class="reader-btn" id="reader-theme-light">Light</button>
      <button class="reader-btn" id="reader-exit">✕ Exit</button>
    `;

    const progress = document.createElement('div');
    progress.id = 'reader-progress';

    document.body.appendChild(root);
    document.body.appendChild(toolbar);
    document.body.appendChild(progress);
    document.body.classList.add('reader-active');

    // Font size controls
    let fontSize = 18;
    const fontLabel = document.getElementById('reader-font-label');
    const updateFontSize = () => {
      document.documentElement.style.setProperty('--reader-font-size', fontSize + 'px');
      fontLabel.textContent = fontSize + 'px';
    };
    document.getElementById('reader-font-inc').addEventListener('click', () => { fontSize = Math.min(fontSize + 2, 32); updateFontSize(); });
    document.getElementById('reader-font-dec').addEventListener('click', () => { fontSize = Math.max(fontSize - 2, 12); updateFontSize(); });

    // Theme switching
    document.getElementById('reader-theme-dark').addEventListener('click', () => { document.body.classList.remove('reader-sepia'); document.body.classList.add('reader-dark'); });
    document.getElementById('reader-theme-sepia').addEventListener('click', () => { document.body.classList.remove('reader-dark'); document.body.classList.add('reader-sepia'); });
    document.getElementById('reader-theme-light').addEventListener('click', () => { document.body.classList.remove('reader-dark', 'reader-sepia'); });

    // Exit reader
    document.getElementById('reader-exit').addEventListener('click', () => {
      document.body.classList.remove('reader-active', 'reader-dark', 'reader-sepia');
      root.remove(); toolbar.remove(); progress.remove(); link.remove();
      window.removeEventListener('scroll', onScroll);
    });

    // Reading progress bar
    function onScroll() {
      const scrolled = window.scrollY;
      const total = document.documentElement.scrollHeight - window.innerHeight;
      progress.style.width = (total > 0 ? Math.round((scrolled / total) * 100) : 0) + '%';
    }
    window.addEventListener('scroll', onScroll, { passive: true });
  }


  activateReaderMode();
})();
