// Starts a throwaway Distral server with an invented company and takes the hero picture.
// Run inside a built distral-app checkout: npx tsx <this file> <outDir>
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const load = (p: string) => import(pathToFileURL(path.join(root, p)).href);
const { openOffice, closeOffice } = await load('e2e/simulation/lib/office.ts');
const { Assistant } = await load('e2e/simulation/lib/assistant.ts');
const out = path.resolve(process.argv[2] ?? 'out');
fs.mkdirSync(out, { recursive: true });

const office = await openOffice('Northwind', 'northwind.example', { handle: 'lena', name: 'Lena Fischer' });
const { server, owner: lena, addPerson, mintToken } = office;
const sam = await addPerson('sam', 'Sam Lindqvist');
const claude = await Assistant.withSignIn(server.url, 'Claude', lena.email, 'https://claude.ai/api/mcp/auth_callback');
const claudeCode = await Assistant.withToken(server.url, 'Claude Code', (await mintToken('Claude Code', { subject: sam.email })).token);

const write = (who: any, page_path: string, title: string, page_type: string, content_markdown: string, extra = {}) =>
  who.must('create_page', { page_path, title, page_type, content_markdown, ...who.because(`Save ${title}`), ...extra });

await write(claude, 'wiki/product/launch-plan.md', 'Launch plan', 'note', '# Launch plan\n\nPrivate beta first, then everyone.\n');
await write(claude, 'wiki/product/pricing.md', 'Pricing', 'decision', '# Pricing\n\nOne plan, billed per seat.\n');
await write(claudeCode, 'wiki/engineering/api-errors.md', 'API errors', 'note', '# API errors\n\nEvery error has a code and a plain sentence.\n');
await write(claudeCode, 'wiki/engineering/deploys.md', 'Deploys', 'runbook', '# Deploys\n\nMerging to main ships to staging.\n');
await write(claudeCode, 'wiki/engineering/mobile-app.md', 'Mobile app', 'note', '# Mobile app\n\nFollows [[engineering/auth-and-sessions|Auth and sessions]].\n');

const PAGE = 'wiki/engineering/auth-and-sessions.md';
await write(claude, PAGE, 'Auth and sessions', 'decision', `# Auth and sessions

Sessions live on our server. The browser only holds a random ID, so we can sign anyone out right away.

\`\`\`mermaid
flowchart LR
  A[Browser] -->|session ID| B[API]
  B --> C[(Session store)]
\`\`\`

## What we decided

- Sign-ins last **30 days** and renew while you're active.
- Changing a password ends every other session.
- Coding agents get their own tokens, never a person's session.

## What we ruled out

- **JWTs in the browser:** we couldn't revoke one before it expired.
- **Sessions in Redis:** one more thing to run and back up.
`);

const { comment } = await lena.must('POST', '/api/comments', {
  page_path: PAGE, section_heading: 'What we decided', quote_text: 'Sign-ins last 30 days',
  body: 'Does the mobile app follow this too, @claude-code?',
});
await claudeCode.must('add_comment', { reply_to: comment.id, body: 'It does since this morning. I set it to the same 30 days and updated its page.' });
await sam.must('POST', '/api/comments', { parent_id: comment.id, body: 'Tested on my phone, works.' });
const page = await lena.page(PAGE);
await lena.must('POST', '/api/page/verify', { page_path: PAGE, expected_revision: page.revision }).catch((e: Error) => console.log('verify:', e.message));
console.log(JSON.stringify((await lena.page(PAGE)).frontmatter, null, 1));

if (process.argv[3] !== '--no-browser') {
  const { chromium } = await import(pathToFileURL(path.join(root, 'node_modules/playwright-core/index.mjs')).href);
  const browser = await chromium.launch();
  for (const [w, h] of [[1280, 800]]) {
    for (const theme of ['light', 'dark']) {
      for (const mode of ['simple']) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, colorScheme: theme as any, reducedMotion: 'reduce', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36' });
        await ctx.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' })); // shows ⌘K, as on a Mac
        const raw = (lena as any).cookie as string;
        const eq = raw.indexOf('=');
        await ctx.addCookies([{ name: raw.slice(0, eq), value: raw.slice(eq + 1), url: server.url }]);
        const p = await ctx.newPage();
        await p.goto(`${server.url}/p/engineering/auth-and-sessions`);
        await p.locator('#doc-heading').waitFor();
        if (mode === 'simple') {
          await p.getByRole('button', { name: /^Account and workspace settings/ }).first().click();
          await p.getByRole('switch', { name: /Developer mode/ }).first().click();
          await p.keyboard.press('Escape');
        }
        await p.getByRole('tab', { name: /Comments/ }).first().click().catch(async () => p.getByRole('button', { name: /^Comments/ }).first().click());
        await p.getByText('Session store').first().waitFor({ timeout: 15000 });
        await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await p.mouse.move(w / 2, h - 5);
        await p.waitForTimeout(1200);
        await p.screenshot({ path: path.join(out, `app-${theme}.png`) });
        await ctx.close();
      }
    }
  }
  await browser.close();
}
await closeOffice(office, [claude, claudeCode], false);
process.exit(0);
