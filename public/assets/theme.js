// Parser-blocking in <head> so that the first render uses the saved scheme.
{
  const root = document.documentElement;
  const key = 'distral-landing-theme';
  const official = location.origin === 'https://distral.app';
  const system = matchMedia('(prefers-color-scheme: dark)');

  function restore() {
    let saved;
    if (official) {
      try {
        saved = document.cookie.match(/(?:^|;\s*)distral_theme=(light|dark)(?:;|$)/)?.[1];
      } catch {}
    }
    try { saved ??= localStorage.getItem(key); } catch {}
    if (saved === 'light' || saved === 'dark') root.dataset.theme = saved;
  }

  restore();
  document.addEventListener('DOMContentLoaded', () => {
    const button = document.querySelector('[data-theme-toggle]');
    if (!button) return;
    const next = () => (root.dataset.theme ?? (system.matches ? 'dark' : 'light')) === 'dark' ? 'light' : 'dark';
    const label = () => button.setAttribute('aria-label', `Switch to ${next()} theme`);
    label();
    system.addEventListener('change', label);
    window.addEventListener('pageshow', event => {
      if (event.persisted) { restore(); label(); }
    });
    button.addEventListener('click', () => {
      const theme = next();
      root.dataset.theme = theme;
      label();
      try { localStorage.setItem(key, theme); } catch {}
      if (official) {
        try {
          document.cookie = `distral_theme=${theme}; Domain=distral.app; Path=/; Secure; SameSite=Lax; Max-Age=31536000`;
        } catch {}
      }
    });
  });
}
