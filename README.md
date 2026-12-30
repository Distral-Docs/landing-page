# distral.app

The marketing site for [Distral Docs](https://github.com/Distral-Docs/distral-app): one memory for every assistant you think with.

It is a static site. A small Node script with no dependencies writes the search metadata and the compare and guide pages, and its output is committed, so deploys need no build step. It deploys to Cloudflare as a static-assets Worker.

```
src/                    serves /install (the self-host installer, proxied from the product repo) and its counts
public/                 everything that gets served
  index.html            hand-written home page
  404.html              generated from site/build.mjs
  compare/, guides/     generated from site/content/, don't edit by hand
  assets/               logo images and the page script
  og.png                social preview (1200×630)
  favicon.ico, *.png    icons
  site.webmanifest, robots.txt, sitemap.xml, llms.txt
  _headers              security and cache headers
  _redirects            /docs → the docs folder in the product repo; /privacy, /support, /terms → with a final slash
site/                   page list, JSON-LD builders, page text, build and check scripts
wrangler.jsonc          Worker config: assets folder, 404 handling, custom domain
redirect/               www.distral.app → distral.app redirect Worker
.github/workflows/      deploy on push to main, SEO checks on pull requests
```

## Pages and search metadata

```sh
npm run build    # write metadata, JSON-LD, compare and guide pages, page.css and sitemap.xml
npm run check    # fail if generated files are out of date or an SEO rule is broken
```

Run the build after changing any page, then commit what it wrote. There is nothing to install.

For optional interaction checks, run `node --test site/browser.test.mjs` with Playwright and Chromium installed. Set `NODE_PATH` to an existing `node_modules` directory containing `playwright` if needed. The tests route all requests to local files, apply the site's CSP and simulate clipboard writes. No Cloud credentials or live services are used.

- `site/pages.mjs` lists every indexable page with its address, title and description. The build turns that into the `seo:start` block in each page and into `sitemap.xml`.
- `site/schema.mjs` builds the JSON-LD. `FAQPage` is read from the FAQ in `index.html`, so the two always match.
- `site/content/` holds the text of the compare and guide pages. They take their navigation, footer and shared CSS (`/* shared:start */` blocks) from `index.html`.
- `site/lastmod.json` records when each page's text last changed, for `<lastmod>`.
- To add a page, write its text in `site/content/` and add it to `site/pages.mjs`. A comparison needs the date you checked the other product's own docs, links to them, and the trademark note.
- Link to the address a page is served at: `/support/` for `support/index.html`, `/compare/distral-vs-notion` for `compare/distral-vs-notion.html`. The other form redirects.

## Hosting and plans

The [plans](https://distral.app/#plans) and [hosting guide](https://distral.app/guides/hosting) describe the product, not this static site's deployment. Keep `public/index.html`, `site/content/guides/hosting.html`, `public/llms.txt` and `public/llms-full.txt` in sync. The build regenerates the guide and FAQ schema, but not the two text files.

- **[Live demo](https://demo.distral.app):** Always free, no sign-in, read-only in the browser and over MCP. The image bundles a sample Git repo and prebuilt read-only SQLite database. No external database; scales to zero (`min-instances=0`).
- **[Community](https://distral.app/guides/self-hosted-ai-memory-git):** Free, Apache-2.0 self-hosting. You provide the infrastructure and manage the server, upgrades and backups.
- **Three tiers:** Community, Cloud and Enterprise. Enterprise is in development. Within Cloud, Individual is for one person and Teams is for up to 20 editors and any number of viewers.
- **[Managed Cloud](https://cloud.distral.app) Standard (invite-only beta):** Workspace creation queues a job for a worker to provision the workspace automatically. Successful login pre-warms it. After 30 minutes without HTTP, MCP or SSE activity (configurable), the tenant container scales to zero. Git, SQLite and Yjs data remain on disk. The next request can take a moment while it wakes.
- **Managed Cloud Dedicated / Warm (optional, invite-only beta):** Keeps one workspace container running (equivalent to `min-instances=1`), avoiding idle cold starts. This does not guarantee a separate VM.

Both Cloud options target subsecond responses when warm, not a latency guarantee. Scaling a container to zero does not remove shared VM, NAT or database costs.

## /install

`curl -fsSL https://distral.app/install | bash` installs a self-hosted server. `src/worker.js` answers `/install` and `/install.sh` by fetching `install.sh` from the release named in `INSTALLER_TAG` in the product repo (cached for 5 minutes) and serving it as plain text. Only those two paths, `/install/done` and `/install-stats` run the script (`run_worker_first` in `wrangler.jsonc`); every other path is served straight from `public/`.

Each `GET` of the installer adds a row to the `installs` table in the `install_metrics` D1 database: the day, a salted hash of the IP address that changes daily, the user agent and the country. That table was made by hand: the code needs the columns `day`, `ip_hash`, `ua` and `country`, and relies on a unique key over `day` and `ip_hash` to count each address once a day.

`install.sh` posts to `/install/done` once the new server answers. That adds a row to `install_events` (the Worker makes the table itself): a random ID per server, the day, `install` or `update`, the version, OS, CPU type, country and the same daily hash. One address can add at most 20 rows a day. What is recorded is described in `public/privacy/index.html`; change both together.

`/install-stats?key=…` shows finished installs to whoever has `STATS_KEY` (add `&format=json` for the numbers alone); without the right key it answers 404. Downloads appear there only as a side note, because bots and failed installs download the script too. Nothing is recorded unless the `HASH_SALT` secret is set.

`node --test src/worker.test.mjs` tests all of this against an in-memory SQLite database (Node 22.13 or newer).

## Preview locally

```sh
npx wrangler dev        # serves public/ with the same 404 and header rules
# or: cd public && python3 -m http.server 8080
```

## Deploy

Every push to `main` runs `.github/workflows/deploy.yml`, which runs `wrangler deploy`. Wrangler uploads `public/`, and attaches `distral.app` as a Custom Domain. A second tiny Worker in `redirect/` owns `www.distral.app` and sends it to `https://distral.app` with a 301. You can also run the workflow by hand from the Actions tab.

The workflow needs two repository secrets:

- `CLOUDFLARE_API_TOKEN`: a token with **Workers Scripts: Edit** on the account and **Workers Routes: Edit** plus **DNS: Edit** on the `distral.app` zone.
- `CLOUDFLARE_ACCOUNT_ID`: the account that owns the zone.

To deploy from your machine instead: `npx wrangler login`, then `npx wrangler deploy`.

## Logo

The mark is the original raster artwork from `brand/source/mark.png` in the product repo, exported as a 960px WebP (`mark.webp`) for sharp rendering on retina screens, with smaller copies (`mark-600.webp`, `mark-320.webp`, `mark-64.webp`, and `mark-dark-*.webp` for dark mode) so each slot downloads only the size it shows. The page uses `<picture>` so a visitor downloads the light or the dark logo, not both. Regenerate all of them from that source rather than redrawing it.

## Contact

support@distral.app · security@distral.app

© 2026 Distral Docs.
