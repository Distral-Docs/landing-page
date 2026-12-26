// Records installer downloads and finished installs in D1 (env.DB).
//
// installs        one row per IP address per UTC day that downloaded the script
// install_events  one row per server, per day, per event that install.sh reported
//                 after the server answered: "install" the first time, "update"
//                 when the installer is run again on a server that has one.
//
// Nothing is recorded without the HASH_SALT secret.

// The report comes from anyone who can reach the URL, so one address can add only
// this many a day. Enough for an office or a class behind one address.
const MAX_REPORTS_PER_ADDRESS = 20;
const MAX_BODY_BYTES = 1024;

export const SQL_CREATE_EVENTS = `CREATE TABLE IF NOT EXISTS install_events (
  install_id TEXT NOT NULL,
  day TEXT NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('install', 'update')),
  version TEXT,
  os TEXT,
  arch TEXT,
  country TEXT,
  ip_hash TEXT NOT NULL,
  PRIMARY KEY (install_id, day, event)
)`;

const SQL_ADD_EVENT = `INSERT OR IGNORE INTO install_events
  (install_id, day, event, version, os, arch, country, ip_hash)
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
WHERE (SELECT COUNT(*) FROM install_events WHERE day = ?2 AND ip_hash = ?8) < ${MAX_REPORTS_PER_ADDRESS}`;

export async function recordDownload(request, env) {
  try {
    if (!env.DB || !env.HASH_SALT) return;
    const day = utcDay();
    const ua = (request.headers.get("User-Agent") || "").slice(0, 256);
    await env.DB.prepare("INSERT OR IGNORE INTO installs (day, ip_hash, ua, country) VALUES (?, ?, ?, ?)")
      .bind(day, await hashAddress(request, env, day), ua, request.cf?.country || null)
      .run();
  } catch (err) {
    console.error(JSON.stringify({ event: "install_track_error", error: String(err) }));
  }
}

// POST /install/done, sent by install.sh once the server answers.
export async function handleInstallDone(request, env) {
  if (request.method !== "POST") return reply("Method not allowed\n", 405, { Allow: "POST" });
  const body = await readForm(request);
  const id = body?.get("id") ?? "";
  const event = body?.get("event") ?? "";
  if (!/^[0-9a-f]{32}$/.test(id) || (event !== "install" && event !== "update")) {
    return reply("Bad request\n", 400);
  }
  if (!env.DB || !env.HASH_SALT) return reply(null, 204);
  try {
    const day = utcDay();
    await env.DB.batch([
      env.DB.prepare(SQL_CREATE_EVENTS),
      env.DB.prepare(SQL_ADD_EVENT).bind(
        id,
        day,
        event,
        shortValue(body.get("version")),
        shortValue(body.get("os")),
        shortValue(body.get("arch")),
        request.cf?.country || null,
        await hashAddress(request, env, day),
      ),
    ]);
  } catch (err) {
    console.error(JSON.stringify({ event: "install_done_error", error: String(err) }));
    return reply("Not recorded\n", 500);
  }
  return reply(null, 204);
}

async function readForm(request) {
  // Checked before reading, so an oversized body is never buffered.
  const length = Number(request.headers.get("Content-Length"));
  if (!(length > 0 && length <= MAX_BODY_BYTES)) return null;
  return new URLSearchParams(await request.text());
}

// Versions, "Linux" or "arm64". Anything else is dropped rather than stored.
function shortValue(value) {
  return value && /^[\w.+-]{1,40}$/.test(value) ? value : null;
}

function utcDay() {
  return new Date().toISOString().slice(0, 10);
}

// Changes every day, so an address can't be followed from one day to the next.
async function hashAddress(request, env, day) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${ip}:${day}:${env.HASH_SALT}`));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function reply(body, status, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
      ...headers,
    },
  });
}
