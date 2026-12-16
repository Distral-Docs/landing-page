# distral.app

The marketing site for [Distral Docs](https://github.com/Distral-Docs/distral-app): one memory for every assistant you think with.

It is a plain static site. There is no build step and no dependencies.

```
index.html          the landing page
404.html            not-found page
assets/             logo images and the page script
og.png              social preview (1200×630)
favicon.ico, *.png  icons
site.webmanifest    web app manifest
robots.txt, sitemap.xml
_headers            security and cache headers (Cloudflare Pages)
```

## Preview locally

Paths are absolute (`/assets/...`), so open the site through a server rather than as a file:

```sh
python3 -m http.server 8080
# then open http://localhost:8080
```

## Deploy (Cloudflare Pages)

1. In the Cloudflare dashboard, go to **Workers & Pages → Create → Pages → Connect to Git**, and pick `Distral-Docs/landing-page`.
2. Build settings: framework preset **None**, build command **empty**, build output directory **`/`**. Production branch **`main`**.
3. Save and deploy. Every push to `main` redeploys; other branches get preview URLs.
4. In the project, open **Custom domains** and add `distral.app`, then `www.distral.app`. Because the domain's DNS is on Cloudflare, the records are created for you.
5. Redirect `www` to the apex: **Rules → Redirect Rules** on the `distral.app` zone, from `www.distral.app/*` to `https://distral.app/${1}` (301).

Cloudflare Pages reads `_headers` and serves `404.html` automatically.

## Logo

The mark is the original raster artwork from `brand/source/mark.png` in the product repo, exported as a 960px WebP for sharp rendering on retina screens. Regenerate from that source rather than redrawing it.

## Contact

support@distral.app · security@distral.app

© 2026 Distral Docs.
