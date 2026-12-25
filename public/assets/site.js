{
  const pause = document.querySelector('[data-marquee-pause]');
  const marquee = document.querySelector('.marquee');
  if (pause && marquee) {
    pause.addEventListener('click', () => {
      const paused = marquee.classList.toggle('paused');
      pause.textContent = paused ? 'Play' : 'Pause';
    });
  }

  const menu = document.querySelector('[data-menu]');
  if (menu) {
    const links = document.getElementById(menu.getAttribute('aria-controls'));
    const open = () => menu.getAttribute('aria-expanded') === 'true';
    const close = () => menu.setAttribute('aria-expanded', 'false');
    menu.addEventListener('click', () => menu.setAttribute('aria-expanded', String(!open())));
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !open()) return;
      close();
      menu.focus();
    });
    document.addEventListener('click', event => {
      if (open() && !menu.contains(event.target)) close();
    });
    document.addEventListener('focusin', event => {
      if (open() && !menu.contains(event.target) && !links.contains(event.target)) close();
    });
    matchMedia('(max-width: 900px)').addEventListener('change', close);
  }

  for (const button of document.querySelectorAll('[data-copy]')) {
    let version = 0;
    let timer;
    const reset = () => {
      version++;
      clearTimeout(timer);
      button.textContent = 'Copy';
    };
    button.setAttribute('aria-live', 'polite');
    button.addEventListener('click', async () => {
      reset();
      const request = version;
      let status;
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        status = 'Copied';
      } catch {
        status = 'Copy failed';
      }
      // Switching away and back must also invalidate an outstanding write.
      if (request !== version) return;
      button.textContent = status;
      timer = setTimeout(reset, 1800);
    });
    const box = button.closest('[data-client-tabs]');
    if (box) setupTabs(box, command => {
      reset();
      button.dataset.copy = command;
    });
  }

  function setupTabs(box, setCommand) {
    const list = box.querySelector('[role=tablist]');
    const tabs = [...list.querySelectorAll('[role=tab]')];
    function activate(tab) {
      for (const item of tabs) {
        const selected = item === tab;
        item.setAttribute('aria-selected', String(selected));
        item.tabIndex = selected ? 0 : -1;
        const panel = document.getElementById(item.getAttribute('aria-controls'));
        panel.hidden = !selected;
        if (selected) setCommand(panel.dataset.cmd);
      }
      tab.focus({ preventScroll: true });
      tab.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
    }
    for (const [index, tab] of tabs.entries()) {
      tab.addEventListener('click', () => activate(tab));
      tab.addEventListener('keydown', event => {
        const target = {
          ArrowLeft: tabs.at(index - 1),
          ArrowRight: tabs[(index + 1) % tabs.length],
          Home: tabs[0],
          End: tabs.at(-1),
        }[event.key];
        if (!target) return;
        event.preventDefault();
        activate(target);
      });
    }
    const previous = box.querySelector('[data-previous]');
    const next = box.querySelector('[data-next]');
    const update = () => {
      previous.disabled = list.scrollLeft <= 1;
      next.disabled = list.scrollLeft + list.clientWidth >= list.scrollWidth - 1;
    };
    previous.onclick = () => list.scrollBy(-list.clientWidth, 0);
    next.onclick = () => list.scrollBy(list.clientWidth, 0);
    list.addEventListener('scroll', update);
    new ResizeObserver(update).observe(list);
    document.fonts.ready.then(update);
  }

  // Keep every illustration at its final frame by default. Only the visible
  // evidence trail gets a single pass; never restart on hover or preference changes.
  const scene = document.querySelector('#reconciliation .scene');
  const motion = matchMedia('(prefers-reduced-motion: no-preference)');
  if (scene && motion.matches && 'IntersectionObserver' in window) {
    const threshold = 0.55;
    const observer = new IntersectionObserver(entries => {
      const entry = entries.at(-1);
      if (!entry.isIntersecting || entry.intersectionRatio < threshold) return;
      observer.disconnect();
      scene.classList.add('play');
      Promise.allSettled(scene.getAnimations({ subtree: true }).map(a => a.finished))
        .then(() => scene.classList.remove('play'));
    }, { threshold, rootMargin: '-70px 0px 0px' });
    observer.observe(scene);
    motion.addEventListener('change', () => {
      observer.disconnect();
      scene.classList.remove('play');
    }, { once: true });
  }
}
