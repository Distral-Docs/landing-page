{
  const THEME_KEY = 'distral-landing-theme';
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') {
      document.documentElement.dataset.theme = saved;
    }
  } catch (e) {}

  for (const btn of document.querySelectorAll('[data-theme-toggle]')) {
    btn.addEventListener('click', () => {
      const root = document.documentElement;
      const current = root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      const next = current === 'dark' ? 'light' : 'dark';
      root.dataset.theme = next;
      btn.setAttribute('aria-label', next === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
      try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
    });
  }

  for (const c of document.querySelectorAll('.stack td')) {
    let i = 0, p = c; while ((p = p.previousElementSibling)) i += p.colSpan;
    c.dataset.l = c.closest('table').rows[0].cells[i]?.textContent || '';
  }
  for (const box of document.querySelectorAll('[data-client-tabs]')) {
    const tabs = box.querySelectorAll('[data-tab]');
    const panels = box.querySelectorAll('[data-panel]');
    const copyBtn = box.querySelector('[data-copy-active]');
    for (const tab of tabs) {
      tab.addEventListener('click', () => {
        const target = tab.dataset.tab;
        for (const t of tabs) t.setAttribute('aria-selected', t === tab ? 'true' : 'false');
        for (const p of panels) {
          const active = p.dataset.panel === target;
          p.hidden = !active;
          if (active && copyBtn) copyBtn.dataset.copy = p.dataset.cmd || '';
        }
      });
    }
  }
  for (const b of document.querySelectorAll('[data-copy]')) {
    b.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; }
      catch (e) { b.textContent = 'Select to copy'; }
      setTimeout(() => { b.textContent = 'Copy'; }, 1800);
    });
  }

  // Feature scenes: play once when a card comes into view, replay on hover or tap.
  if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const cards = document.querySelectorAll('.bento .b');
    const replay = (card) => {
      const anims = card.getAnimations({ subtree: true });
      if (anims.some((a) => a.playState === 'running')) return;
      for (const a of anims) { a.cancel(); a.play(); }
    };
    // A blur filter is redrawn on every frame of an animation, which made the scenes
    // stutter on phones. Swap both filters for look-alikes that cost almost nothing:
    // two soft strokes for the ribbon glow, and each card's drop shadow drawn once to
    // an image. Without motion (or without this script) the filters stay as they are.
    const bento = document.querySelector('.bento');
    if (bento && CanvasRenderingContext2D.prototype.roundRect) {
      for (const p of bento.querySelectorAll('.rb path.gl')) {
        for (const n of [2, 1]) {
          const c = p.cloneNode(false);
          c.classList.add('bl', 'b' + n);
          p.before(c);
        }
      }
      const shadows = new Map();
      for (const el of bento.querySelectorAll('.pl, .bd, .kn')) {
        // Same values as the CSS drop-shadow on .pl/.bd and .kn.
        const kn = el.classList.contains('kn'), dy = kn ? 3 : 6, blur = kn ? 8 : 14;
        const b = el.getBBox(), pad = blur * 1.5, k = 2;
        const key = [el.localName, el.getAttribute('d'), b.width, b.height, el.getAttribute('rx'), kn].join();
        let url = shadows.get(key);
        if (!url) {
          const cv = document.createElement('canvas');
          cv.width = Math.ceil((b.width + 2 * pad) * k);
          cv.height = Math.ceil((b.height + 2 * pad + dy) * k);
          const ctx = cv.getContext('2d'), off = 10000;
          // Draw the shape far off the canvas so only its shadow lands on it.
          ctx.scale(k, k);
          ctx.translate(pad - b.x - off, pad - b.y);
          ctx.shadowColor = kn ? 'rgba(14,15,19,.3)' : 'rgba(14,15,19,.13)';
          ctx.shadowBlur = blur * k;
          ctx.shadowOffsetX = off * k;
          ctx.shadowOffsetY = dy * k;
          if (el.localName === 'path') ctx.fill(new Path2D(el.getAttribute('d')));
          else {
            ctx.beginPath();
            if (el.localName === 'circle') ctx.arc(+el.getAttribute('cx') || 0, +el.getAttribute('cy') || 0, +el.getAttribute('r'), 0, 2 * Math.PI);
            else ctx.roundRect(b.x, b.y, b.width, b.height, +el.getAttribute('rx') || 0);
            ctx.fill();
          }
          url = cv.toDataURL();
          shadows.set(key, url);
        }
        const img = document.createElementNS('http://www.w3.org/2000/svg', 'image');
        img.setAttribute('href', url);
        img.setAttribute('preserveAspectRatio', 'none');
        img.setAttribute('x', b.x - pad);
        img.setAttribute('y', b.y - pad);
        img.setAttribute('width', b.width + 2 * pad);
        img.setAttribute('height', b.height + 2 * pad + dy);
        img.setAttribute('class', kn ? 'sd kn' : 'sd'); // .kn keeps the knob's slide
        if (el.hasAttribute('style')) img.setAttribute('style', el.getAttribute('style'));
        el.before(img);
      }
      bento.classList.add('fx');
    }
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.remove('wait');
        io.unobserve(e.target);
      }
    }, { threshold: 0.35 });
    for (const c of cards) {
      c.classList.add('play', 'wait');
      io.observe(c);
      c.addEventListener('pointerenter', () => { if (!c.classList.contains('wait')) replay(c); });
    }
  }
}
