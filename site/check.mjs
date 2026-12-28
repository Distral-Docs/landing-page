// SEO checks on the files in public/, exactly as they are served. Run after build.mjs.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { faqItems, textOf } from './html.mjs';
import { ORIGIN } from './schema.mjs';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.html'));
const servedAt = (file) => '/' + file.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '');
const html = new Map(files.map((f) => [servedAt(f), readFileSync(join(dir, f), 'utf8')]));
const WORKER_PATHS = new Set(['/install', '/install.sh']);

const problems = [];
const titles = new Map();
const indexable = [];

for (const [path, page] of html) {
  const fail = (message) => problems.push(`${path}: ${message}`);
  const meta = (key) => page.match(new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)"`))?.[1];
  const count = (pattern) => (page.match(pattern) ?? []).length;

  // Structure
  if (count(/<h1[\s>]/g) !== 1) fail(`has ${count(/<h1[\s>]/g)} <h1> elements, expected 1`);
  if (count(/<main[\s>]/g) !== 1) fail('needs exactly one <main>');
  if (!/<html lang="/.test(page)) fail('no lang on <html>');
  let last = 0;
  for (const [, level, text] of page.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/g)) {
    if (level - last > 1) fail(`heading jumps from h${last} to h${level}: "${textOf(text)}"`);
    if (!textOf(text)) fail(`empty h${level}`);
    last = Number(level);
  }
  for (const [img] of page.matchAll(/<img\b[^>]*>/g)) {
    if (!/\balt="/.test(img)) fail(`image without alt: ${img}`);
    if (!/\bwidth="/.test(img) || !/\bheight="/.test(img)) fail(`image without width and height: ${img}`);
  }
  const ids = [...page.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  for (const id of new Set(ids)) if (ids.filter((x) => x === id).length > 1) fail(`duplicate id "${id}"`);

  // Links that stay on this site must reach a page or file directly, without a redirect.
  for (const [, href] of page.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
    const url = new URL(href, ORIGIN + path);
    if (url.origin !== ORIGIN) continue;
    const target = html.get(url.pathname);
    const isFile = !url.pathname.endsWith('/') && !url.pathname.endsWith('.html') && existsSync(join(dir, url.pathname));
    if (!target && !WORKER_PATHS.has(url.pathname) && !(isFile && /\.\w+$/.test(url.pathname))) fail(`broken or redirecting link ${href}`);
    if (target && url.hash && !target.includes(` id="${url.hash.slice(1)}"`)) fail(`link to missing anchor ${href}`);
  }

  if (/<meta name="robots" content="[^"]*noindex/.test(page)) continue;
  indexable.push(path);

  // Metadata
  const title = page.match(/<title>([^<]*)<\/title>/)?.[1];
  if (!title) fail('no title');
  else if (textOf(title).length > 65) fail(`title is ${textOf(title).length} characters, over 65`);
  if (titles.has(title)) fail(`same title as ${titles.get(title)}`);
  titles.set(title, path);
  const length = textOf(meta('description') ?? '').length;
  if (length < 70 || length > 160) fail(`description is ${length} characters, expected 70 to 160`);
  const canonical = page.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
  if (canonical !== ORIGIN + path) fail(`canonical ${canonical} is not the served address`);
  if (meta('og:url') !== canonical) fail('og:url differs from canonical');
  for (const key of ['og:title', 'og:description', 'og:image', 'og:type', 'twitter:title', 'twitter:description', 'twitter:image']) {
    if (!meta(key)) fail(`no ${key}`);
  }
  if (meta('twitter:card') !== 'summary_large_image') fail('twitter:card is not summary_large_image');

  // Structured data
  const nodes = [];
  for (const [, json] of page.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      nodes.push(...JSON.parse(json)['@graph']);
    } catch (error) {
      fail(`JSON-LD does not parse: ${error.message}`);
    }
  }
  const node = (type) => nodes.find((n) => n['@type'] === type);
  const visible = faqItems(page);
  const marked = (node('FAQPage')?.mainEntity ?? []).map((q) => ({ question: q.name, answer: q.acceptedAnswer.text }));
  if (JSON.stringify(visible) !== JSON.stringify(marked)) fail('FAQPage does not match the visible FAQ');
  if (path === '/') {
    if (node('SoftwareApplication')?.offers?.price !== '0') fail('SoftwareApplication has no $0 offer');
  } else {
    const crumbs = node('BreadcrumbList')?.itemListElement;
    if (crumbs?.at(-1).item !== canonical) fail('BreadcrumbList does not end at this page');
  }
}

// Pages with a final slash need a 301 from the address without it, or Cloudflare answers with a temporary 307.
const redirects = readFileSync(join(dir, '_redirects'), 'utf8').split('\n').map((line) => line.trim().split(/\s+/).join(' '));
for (const path of indexable) {
  if (path === '/' || !path.endsWith('/')) continue;
  const rule = `${path.slice(0, -1)} ${path} 301`;
  if (!redirects.includes(rule)) problems.push(`_redirects is missing "${rule}"`);
}

const robots = readFileSync(join(dir, 'robots.txt'), 'utf8');
if (!robots.includes(`Sitemap: ${ORIGIN}/sitemap.xml`)) problems.push('robots.txt does not name the sitemap');
for (const file of ['llms.txt', 'llms-full.txt']) {
  const full = join(dir, file);
  if (!existsSync(full) || readFileSync(full, 'utf8').trim().length === 0) problems.push(`missing or empty public/${file}`);
}
const listed = [...readFileSync(join(dir, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const expected = indexable.map((path) => ORIGIN + path);
for (const url of expected) if (!listed.includes(url)) problems.push(`sitemap.xml is missing ${url}`);
for (const url of listed) if (!expected.includes(url)) problems.push(`sitemap.xml lists ${url}, which is not an indexable page`);

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`SEO checks passed: ${html.size} pages, ${indexable.length} in the sitemap.`);
