// distral.app is static assets (public/). This script runs only for the paths
// listed in run_worker_first (wrangler.jsonc); everything else is served from
// public/ without invoking it.
//
// /install and /install.sh serve the self-host installer from the product repo,
// so people can run:  curl -fsSL https://distral.app/install | bash
// It is proxied (not redirected) so the URL people see stays on distral.app,
// and it always matches install.sh on main.
const INSTALLER_URL =
  "https://raw.githubusercontent.com/Distral-Docs/distral-app/main/install.sh";

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/install" || pathname === "/install.sh") {
      return installer(request);
    }
    return env.ASSETS.fetch(request);
  },
};

async function installer(request) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed\n", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  let upstream;
  try {
    upstream = await fetch(INSTALLER_URL, { cf: { cacheTtl: 300, cacheEverything: true } });
  } catch {
    upstream = null;
  }
  if (!upstream || !upstream.ok) {
    // curl -f fails on the 502, so `| bash` runs nothing.
    return new Response(
      "echo 'Could not fetch the Distral installer. Try: curl -fsSL " + INSTALLER_URL + " | bash' >&2; exit 1\n",
      { status: 502, headers: textHeaders("no-store") },
    );
  }
  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: 200,
    headers: textHeaders("public, max-age=300"),
  });
}

function textHeaders(cacheControl) {
  return {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    // Keep the raw script out of search results; the self-hosting guide is the page to find.
    "X-Robots-Tag": "noindex",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  };
}
