// Pictures of distral.app (from its files) and of the README on GitHub. Usage: node site.mjs <playwrightDir> <out> <label> <publicDir|-> <readmeUrl|->
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const [pw, out, label, pub, readme] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(path.resolve(pw, 'node_modules/playwright-core/index.mjs')).href);
fs.mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
const browser = await chromium.launch();
if (pub !== '-') {
  const base = path.resolve(pub);
  const srv = http.createServer((q, r) => {
    let f = path.join(base, decodeURIComponent(new URL(q.url, 'http://x').pathname));
    if (!f.startsWith(base)) { r.writeHead(403); return r.end(); }
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': types[path.extname(f)] ?? 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${srv.address().port}/`;
  for (const theme of ['light', 'dark']) for (const [name, w, h, dpr] of [['desktop', 1440, 1420, 1], ['phone', 390, 844, 2]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr, colorScheme: theme, reducedMotion: 'reduce' });
    const p = await ctx.newPage();
    await p.goto(url, { waitUntil: 'networkidle' });
    await p.waitForTimeout(500);
    if (name === 'phone') await p.locator('.app-shot').evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().bottom + scrollY - 700));
    await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(out, `site-${label}-${name}-${theme}.png`) });
    const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    const img = await p.locator('.app-shot img:visible').first().evaluate((i) => [i.currentSrc, i.naturalWidth, i.naturalHeight, i.width, i.height]);
    console.log(label, name, theme, 'overflow', wide, img);
    await ctx.close();
  }
  srv.close();
}
if (readme !== '-') for (const theme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1100 }, colorScheme: theme });
  const p = await ctx.newPage();
  await p.goto(readme, { waitUntil: 'networkidle' }).catch(() => {});
  const box = p.locator('article.markdown-body').first();
  await box.waitFor();
  await p.waitForTimeout(1500);
  console.log(label, 'readme height', await box.evaluate((e) => Math.round(e.getBoundingClientRect().height)));
  await box.screenshot({ path: path.join(out, `readme-${label}-${theme}.png`) });
  await ctx.close();
}
await browser.close();
process.exit(0);
