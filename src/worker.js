// distral.app is static assets (public/). This script runs only for the paths
// listed in run_worker_first (wrangler.jsonc); everything else is served from
// public/ without invoking it.
//
// /install and /install.sh serve the self-host installer from the product repo,
// so people can run:  curl -fsSL https://distral.app/install | bash
// It is proxied (not redirected) so the URL people see stays on distral.app,
// and it always matches install.sh on main.
// /install-stats serves a private, STATS_KEY-protected D1 metrics dashboard.
import { handleInstallStats } from "./stats.js";

const INSTALLER_URL =
  "https://raw.githubusercontent.com/Distral-Docs/distral-app/main/install.sh";

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/install" || pathname === "/install.sh") {
      return installer(request, env, ctx);
    }
    if (pathname === "/install-stats") {
      return handleInstallStats(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};

async function installer(request, env, ctx) {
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
  if (request.method === "GET") {
    ctx.waitUntil(recordInstall(request, env));
  }
  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: 200,
    headers: textHeaders("public, max-age=300"),
  });
}

async function recordInstall(request, env) {
  try {
    if (!env.DB || !env.HASH_SALT) return;
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const day = new Date().toISOString().slice(0, 10);
    const encoded = new TextEncoder().encode(`${ip}:${day}:${env.HASH_SALT}`);
    const hashBuffer = await crypto.subtle.digest("SHA-256", encoded);
    const ipHash = Array.from(new Uint8Array(hashBuffer), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    const ua = (request.headers.get("User-Agent") || "").slice(0, 256);
    const country = request.cf?.country || null;
    await env.DB.prepare(
      "INSERT OR IGNORE INTO installs (day, ip_hash, ua, country) VALUES (?, ?, ?, ?)",
    )
      .bind(day, ipHash, ua, country)
      .run();
  } catch (err) {
    console.error(JSON.stringify({ event: "install_track_error", error: String(err) }));
  }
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
