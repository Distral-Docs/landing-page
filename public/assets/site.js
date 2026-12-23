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
