// Run with Playwright and its Chromium browser installed; no deployed site or account needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';

const require = createRequire(import.meta.url);
let playwright = null;
try {
  playwright = require('playwright');
} catch (err) {
  if (err?.code !== 'MODULE_NOT_FOUND') throw err;
}

if (!playwright) {
  test('playwright browser suite', { skip: 'playwright is not installed in this environment' }, () => {});
} else {
const { chromium } = playwright;
const browser = await chromium.launch();
after(() => browser.close());
const read = file => readFileSync(new URL('../public/' + file, import.meta.url));
const csp = read('_headers').toString().match(/Content-Security-Policy: (.*)/)[1];

// Route even the official origin to local files, so the real cookie and CSP
// rules apply without making any network requests or touching the OS clipboard.
async function visit(t, path = '/', options = {}, origin = 'https://preview.test') {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ...options });
  t.after(() => page.close());
  page.setDefaultTimeout(3000);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const file = url.pathname.slice(1) || 'index.html';
    const type = { html: 'text/html', css: 'text/css', js: 'text/javascript', svg: 'image/svg+xml' };
    return route.fulfill({
      body: read(file),
      contentType: type[file.split('.').at(-1)] || 'application/octet-stream',
      headers: { 'Content-Security-Policy': csp },
    });
  });
  await page.goto(origin + path);
  return page;
}

test('compact nav reaches both hosting paths and returns keyboard focus', async t => {
  for (const path of ['/', '/guides/hosting.html', '/compare/distral-vs-notion.html', '/404.html']) {
    const page = await visit(t, path);
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    await menu.press('Enter');
    assert.equal(await menu.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Tab');
    assert.ok(await page.locator('nav a:focus').count());
    assert.ok(await page.locator('nav a[href$="#self-host"]').isVisible());
    assert.ok(await page.getByRole('link', { name: 'Cloud sign in' }).isVisible());
    await page.keyboard.press('Escape');
    assert.equal(await menu.getAttribute('aria-expanded'), 'false');
    assert.ok(await menu.evaluate(el => el === document.activeElement));
  }
});

test('all install commands are stable, linked, keyboard accessible and copy independently', async t => {
  const page = await visit(t, '/', { viewport: { width: 320, height: 720 } });
  const tabs = page.getByRole('tab');
  const copy = page.locator('[data-copy-active]');
  const panel = page.getByRole('tabpanel');
  const height = (await panel.boundingBox()).height;
  assert.equal(await tabs.count(), 7);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: text => new Promise(resolve => { window.finish = resolve; window.command = text; }) },
  }));
  await tabs.first().focus();
  for (let i = 0; i < 7; i++) {
    const tab = tabs.nth(i);
    assert.equal(await tab.getAttribute('aria-selected'), 'true');
    assert.equal(await tabs.evaluateAll(els => els.filter(el => el.tabIndex === 0).length), 1);
    assert.equal(await tab.getAttribute('aria-controls'), await panel.getAttribute('id'));
    assert.equal(await panel.getAttribute('aria-labelledby'), await tab.getAttribute('id'));
    assert.equal((await panel.boundingBox()).height, height);
    assert.equal(await copy.getAttribute('data-copy'), await panel.getAttribute('data-cmd'));
    assert.ok(await tab.evaluate(el => el.clientWidth >= el.scrollWidth));
    assert.ok(await tab.evaluate(el => {
      const bounds = el.parentElement.getBoundingClientRect();
      const current = el.getBoundingClientRect();
      return current.left >= bounds.left - 1 && current.right <= bounds.right + 1;
    }), 'selected tab should fit entirely inside the scroll area');
    await page.keyboard.press('ArrowRight');
  }
  await page.keyboard.press('End');
  assert.equal(await tabs.last().getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await tabs.last().getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Home');
  await copy.click();
  assert.equal(await page.evaluate(() => window.command), await panel.getAttribute('data-cmd'));
  await tabs.nth(1).click();
  await tabs.first().click();
  await page.evaluate(() => window.finish());
  assert.equal(await copy.innerText(), 'Copy');
  await copy.click();
  await page.evaluate(() => window.finish());
  assert.equal(await copy.innerText(), 'Copied');
  await tabs.nth(1).click();
  assert.equal(await copy.innerText(), 'Copy');
});

test('motion is finite; only visible reconciliation plays, once', async t => {
  const page = await visit(t, '/', { viewport: { width: 1440, height: 900 } });
  assert.equal(await page.locator('.marquee-group:not([aria-hidden]) a').count(), 18);
  assert.equal(await page.locator('.bento image.sd').count(), 0);
  assert.ok(await page.evaluate(() => document.getAnimations().every(a => {
    const end = a.effect.getComputedTiming().endTime;
    return end <= 5000 || a.animationName === 'marquee';
  })));
  const track = page.locator('.marquee-track');
  assert.equal(await track.evaluate(el => getComputedStyle(el).animationPlayState), 'running');
  await page.getByRole('button', { name: 'Pause' }).click();
  assert.equal(await track.evaluate(el => getComputedStyle(el).animationPlayState), 'paused');
  await page.getByRole('button', { name: 'Play' }).click();
  await page.locator('h1').click();
  assert.equal(await track.evaluate(el => getComputedStyle(el).animationPlayState), 'running');
  const scene = page.locator('#reconciliation .scene');
  const running = () => page.locator('.bento').evaluate(el => el.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length);
  await scene.evaluate(el => window.scrollBy({ top: el.getBoundingClientRect().top - innerHeight + 30, behavior: 'instant' }));
  await page.waitForTimeout(120);
  assert.equal(await running(), 0);
  await scene.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.waitForFunction(() => document.querySelector('#reconciliation').getAnimations({ subtree: true }).length);
  assert.equal(await running(), await scene.evaluate(el => el.getAnimations({ subtree: true }).length));
  await scene.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)));
  await scene.hover();
  assert.equal(await running(), 0);
});

test('reduced motion and no JS leave the illustrated outcome visible', async t => {
  for (const options of [{ reducedMotion: 'reduce' }, { javaScriptEnabled: false }]) {
    const page = await visit(t, '/', options);
    const scene = page.locator('#reconciliation .scene');
    await scene.scrollIntoViewIfNeeded();
    assert.equal(await scene.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
    assert.ok(await scene.getByText('Production runs on').isVisible());
    assert.equal(await scene.locator('.pop').last().evaluate(el => getComputedStyle(el).opacity), '1');
    if (options.reducedMotion === 'reduce') {
      assert.equal(await page.locator('.marquee-track').evaluate(el => getComputedStyle(el).animationName), 'none');
    }
    assert.equal(await page.locator('.marquee-group:not([aria-hidden]) a').count(), 18);
  }
});

test('theme is local on previews, shared only after an explicit official toggle', async t => {
  const preview = await visit(t);
  await preview.locator('[data-theme-toggle]').click();
  await preview.reload();
  assert.equal(await preview.locator('html').getAttribute('data-theme'), 'dark');
  assert.deepEqual(await preview.context().cookies(), []);
  const official = await visit(t, '/', {}, 'https://distral.app');
  assert.deepEqual(await official.context().cookies(), []);
  await official.locator('[data-theme-toggle]').click();
  const [cookie] = await official.context().cookies('https://cloud.distral.app/');
  assert.equal(cookie.name, 'distral_theme');
  assert.equal(cookie.value, 'dark');
  assert.equal(cookie.domain, '.distral.app');
  assert.equal(cookie.path, '/');
  assert.ok(cookie.secure);
  assert.equal(cookie.sameSite, 'Lax');
  assert.ok(Math.abs(cookie.expires - Date.now() / 1000 - 31536000) < 10);
  await official.evaluate(() => localStorage.setItem('distral-landing-theme', 'light'));
  await official.addInitScript(() => new MutationObserver((_, observer) => {
    if (!document.body) return;
    window.initialTheme = document.documentElement.dataset.theme;
    observer.disconnect();
  }).observe(document, { childList: true, subtree: true }));
  await official.goto('https://distral.app/guides/hosting.html');
  assert.equal(await official.evaluate(() => window.initialTheme), 'dark');
});
}
