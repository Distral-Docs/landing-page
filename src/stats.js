// Private /install-stats dashboard backed by D1 (env.DB).
// Authenticated via ?key=<STATS_KEY> using constant-time SHA-256 comparison.
// Missing or mismatched keys return a discreet 404 Not Found.

import { SQL_CREATE_EVENTS } from "./installs.js";

const BASE_SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

const HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// A server counts once, on the first day it reported a finished install.
const SQL_INSTALLS_BY_DAY = `SELECT day, COUNT(*) AS count
  FROM (SELECT install_id, MIN(day) AS day FROM install_events WHERE event = 'install' GROUP BY install_id)
  GROUP BY day ORDER BY day`;
const SQL_COUNTRIES = `SELECT COALESCE(NULLIF(country, ''), 'XX') AS country, COUNT(DISTINCT install_id) AS count
  FROM install_events WHERE event = 'install' GROUP BY 1 ORDER BY count DESC, country LIMIT 10`;
const SQL_UPDATED = "SELECT COUNT(DISTINCT install_id) AS count FROM install_events WHERE event = 'update' AND day >= ?";
const SQL_FIRST_DAY = "SELECT MIN(day) AS day FROM install_events";
const SQL_DOWNLOADS = `SELECT COUNT(*) AS total,
  COALESCE(SUM(ua LIKE 'curl/%' OR ua LIKE 'wget/%'), 0) AS command_line
  FROM installs WHERE day >= ?`;

const DAY_MS = 86_400_000;
const WEEKS = 12;

const GITHUB_REPO = "Distral-Docs/distral-app";
const GITHUB_REPO_API = `https://api.github.com/repos/${GITHUB_REPO}`;
const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO}`;

export async function handleInstallStats(request, env) {
  const url = new URL(request.url);
  const providedKey = url.searchParams.get("key");
  const isHead = request.method === "HEAD";

  if (!env.STATS_KEY || !providedKey) {
    return plainResponse("Not Found\n", 404, isHead);
  }

  // Before the key is checked, so that wrong keys count towards the limit too.
  if (env.STATS_RATE_LIMITER) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.STATS_RATE_LIMITER.limit({ key: `install-stats:${ip}` });
    if (!success) {
      return new Response(isHead ? null : "Too Many Requests\n", {
        status: 429,
        headers: {
          ...BASE_SECURITY_HEADERS,
          "Content-Type": "text/plain; charset=utf-8",
          "Retry-After": "60",
        },
      });
    }
  }

  if (!(await keysMatch(providedKey, env.STATS_KEY))) {
    return plainResponse("Not Found\n", 404, isHead);
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed\n", {
      status: 405,
      headers: {
        ...BASE_SECURITY_HEADERS,
        "Content-Type": "text/plain; charset=utf-8",
        Allow: "GET, HEAD",
      },
    });
  }

  if (!env.DB) {
    return plainResponse("Database unavailable\n", 503, isHead);
  }

  const now = new Date();
  const updatedAt = now.toISOString();
  const last30From = dayBefore(now, 29);

  let results;
  let github;
  try {
    [results, github] = await Promise.all([
      env.DB.batch([
        env.DB.prepare(SQL_CREATE_EVENTS),
        env.DB.prepare(SQL_INSTALLS_BY_DAY),
        env.DB.prepare(SQL_COUNTRIES),
        env.DB.prepare(SQL_UPDATED).bind(last30From),
        env.DB.prepare(SQL_FIRST_DAY),
        env.DB.prepare(SQL_DOWNLOADS).bind(last30From),
      ]),
      fetchGitHubStats(env),
    ]);
  } catch (err) {
    console.error(JSON.stringify({ event: "install_stats_error", error: String(err) }));
    return plainResponse("Failed to load install metrics\n", 500, isHead);
  }

  const [, byDay, countries, updated, firstDay, downloads] = results.map((result) => result.results ?? []);
  const metrics = {
    updated_at: updatedAt,
    counting_since: firstDay[0]?.day ?? null,
    finished_installs: {
      total: sumDays(byDay),
      last_30_days: sumDays(byDay, last30From),
      previous_30_days: sumDays(byDay, dayBefore(now, 59), dayBefore(now, 30)),
      weekly: weeklySeries(now, byDay),
      countries,
    },
    servers_updated_last_30_days: updated[0]?.count ?? 0,
    downloads_last_30_days: {
      command_line: downloads[0]?.command_line ?? 0,
      browsers_and_bots: (downloads[0]?.total ?? 0) - (downloads[0]?.command_line ?? 0),
    },
    github,
  };

  if (url.searchParams.get("format") === "json") {
    return new Response(isHead ? null : JSON.stringify(metrics, null, 2) + "\n", {
      status: 200,
      headers: {
        ...BASE_SECURITY_HEADERS,
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  }

  return new Response(isHead ? null : renderDashboard(metrics), {
    status: 200,
    headers: {
      ...BASE_SECURITY_HEADERS,
      "Cache-Control": "private, max-age=15",
      "Content-Type": "text/html; charset=utf-8",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": HTML_CSP,
    },
  });
}

async function fetchGitHubStats(env) {
  const fallback = { repo: GITHUB_REPO, stars: null, forks: null };
  try {
    const headers = {
      "User-Agent": "distral-landing-worker",
      Accept: "application/vnd.github+json",
    };
    if (env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
    }
    const res = await fetch(GITHUB_REPO_API, {
      headers,
      cf: { cacheTtl: 300, cacheEverything: true },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      console.error(JSON.stringify({ event: "github_stars_error", status: res.status }));
      return fallback;
    }
    const data = await res.json();
    return {
      repo: GITHUB_REPO,
      stars: typeof data?.stargazers_count === "number" ? data.stargazers_count : null,
      forks: typeof data?.forks_count === "number" ? data.forks_count : null,
    };
  } catch (err) {
    console.error(JSON.stringify({ event: "github_stars_error", error: String(err) }));
    return fallback;
  }
}

async function keysMatch(provided, expected) {
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(providedHash, expectedHash);
}

function dayBefore(now, days) {
  return new Date(now.getTime() - days * DAY_MS).toISOString().slice(0, 10);
}

function sumDays(rows, from = "", to = "9999") {
  return rows.reduce((sum, row) => (row.day >= from && row.day <= to ? sum + row.count : sum), 0);
}

// Seven-day periods ending today, so the newest bar covers as many days as the others.
function weeklySeries(now, rows) {
  return Array.from({ length: WEEKS }, (_, i) => {
    const age = (WEEKS - 1 - i) * 7;
    const from = dayBefore(now, age + 6);
    const to = dayBefore(now, age);
    return { from, to, count: sumDays(rows, from, to) };
  });
}

function plainResponse(body, status, isHead) {
  return new Response(isHead ? null : body, {
    status,
    headers: {
      ...BASE_SECURITY_HEADERS,
      "Content-Type": "text/plain; charset=utf-8",
    },
  });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatNumber(n) {
  return Number(n).toLocaleString("en-US");
}

function formatUtcTimestamp(iso) {
  return iso.slice(0, 19).replace("T", " ") + " UTC";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function shortDate(day) {
  return `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8))}`;
}

function weekLabel(week) {
  return `${shortDate(week.from)} to ${shortDate(week.to)}`;
}

function plural(count, one, many) {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}

function renderChartSvg(weeks) {
  const width = 720;
  const height = 220;
  const padLeft = 44;
  const padRight = 14;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const baseY = padTop + plotH;

  const highest = Math.max(1, ...weeks.map((week) => week.count));
  // An even top keeps the middle gridline on a whole number.
  const top = highest === 1 ? 1 : highest + (highest % 2);
  const ticks = top === 1 ? [0, 1] : [0, top / 2, top];
  const slotW = plotW / weeks.length;
  const barW = 24;

  const gridLines = ticks
    .map((tick) => {
      const y = baseY - (tick / top) * plotH;
      return [
        `<line class="${tick === 0 ? "chart-grid-base" : "chart-grid-line"}" x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke-width="1"/>`,
        `<text class="chart-axis-label" x="${padLeft - 10}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${formatNumber(tick)}</text>`,
      ].join("");
    })
    .join("");

  const bars = weeks
    .map((week, i) => {
      const slotX = padLeft + i * slotW;
      const x = slotX + (slotW - barW) / 2;
      const label = `${weekLabel(week)}: ${plural(week.count, "install", "installs")}`;
      const h = week.count > 0 ? Math.max(4, (week.count / top) * plotH) : 0;
      const bar = h
        ? `<path class="bar-rect" d="M${x} ${baseY}v${-(h - 4)}q0 -4 4 -4h${barW - 8}q4 0 4 4v${h - 4}z"/>`
        : "";
      // Every other label, counted back from the newest, so they fit on a phone.
      const text = (weeks.length - 1 - i) % 2 === 0
        ? `<text class="chart-axis-label" x="${(slotX + slotW / 2).toFixed(1)}" y="${height - 10}" text-anchor="middle">${shortDate(week.to)}</text>`
        : "";
      return `<g class="bar-group" tabindex="0" role="img" aria-label="${escapeHtml(label)}" data-label="${escapeHtml(label)}">${bar}<rect x="${slotX.toFixed(1)}" y="${padTop}" width="${slotW.toFixed(1)}" height="${plotH}" fill="transparent"/>${text}</g>`;
    })
    .join("");

  return `<svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="group" aria-label="Finished installs per week" preserveAspectRatio="xMidYMid meet">${gridLines}${bars}</svg>`;
}

function changeText({ last_30_days: current, previous_30_days: previous }, since, now) {
  // Half a comparison period would make any start look like growth.
  if (!since || since > dayBefore(now, 59)) return since ? `Counting since ${since}` : "No installs reported yet";
  if (previous === 0) return "None in the 30 days before";
  const change = Math.round(((current - previous) / previous) * 100);
  return `${change > 0 ? "+" : ""}${change}% on the 30 days before (${formatNumber(previous)})`;
}

function renderDashboard(metrics) {
  const { finished_installs: installs, downloads_last_30_days: downloads, github } = metrics;
  const since = metrics.counting_since;
  const highestWeek = Math.max(1, ...installs.weekly.map((week) => week.count));

  const weeksBody = installs.weekly
    .toReversed()
    .map(
      (week) => `<tr>
            <td class="mono">${weekLabel(week)}</td>
            <td class="mono num">${formatNumber(week.count)}</td>
            <td class="meter-cell"><span class="meter-track" aria-hidden="true"><span class="meter-fill" style="width:${((week.count / highestWeek) * 100).toFixed(1)}%"></span></span></td>
          </tr>`,
    )
    .join("");

  const countriesBody = installs.countries.length
    ? installs.countries
        .map(
          (row) => `<tr>
            <td><span class="country-chip mono">${row.country === "XX" ? "Unknown" : escapeHtml(row.country)}</span></td>
            <td class="mono num">${formatNumber(row.count)}</td>
            <td class="mono num muted">${((row.count / installs.total) * 100).toFixed(1)}%</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="3" class="empty">No finished installs reported yet.</td></tr>`;

  const timestampLabel = formatUtcTimestamp(metrics.updated_at);
  const chartSvg = renderChartSvg(installs.weekly);
  const starsValue = github.stars === null ? "—" : formatNumber(github.stars);
  const starsSub =
    github.stars === null ? "GitHub didn't answer" : plural(github.forks ?? 0, "fork", "forks");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#F7F7F8" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0A0B0E" media="(prefers-color-scheme: dark)">
<link rel="icon" href="/favicon.ico?v=2" sizes="any">
<link rel="icon" href="/favicon.svg?v=2" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png?v=2" type="image/png" sizes="32x32">
<title>Install Metrics — Distral Docs</title>
<script>
(() => {
  const root = document.documentElement;
  let saved;
  try { saved = document.cookie.match(/(?:^|;\\s*)distral_theme=(light|dark)(?:;|$)/)?.[1]; } catch {}
  try { saved ??= localStorage.getItem("distral-landing-theme"); } catch {}
  if (saved === "light" || saved === "dark") root.dataset.theme = saved;
})();
</script>
<style>
  :root {
    color-scheme: light;
    --bg: #F7F7F8;
    --bg2: #FFFFFF;
    --bg3: #F1F1F5;
    --glass: rgba(255, 255, 255, 0.76);
    --ink: #0F1014;
    --body: #25262D;
    --mute: #646776;
    --faint: #858897;
    --line: rgba(14, 15, 19, 0.08);
    --line2: rgba(14, 15, 19, 0.13);
    --hi: rgba(255, 255, 255, 0.95);
    --accent: #5B33D1;
    --accent-soft: rgba(91, 51, 209, 0.08);
    --signal-red: #D6312A;
    --green: #047857;
    --glow: linear-gradient(90deg, #E8432F 0%, #C73A6E 48%, #6A3FE0 100%);
    --sh: 0 1px 2px rgba(14, 15, 19, 0.04), 0 6px 20px -8px rgba(14, 15, 19, 0.08);
    --sans: "Plus Jakarta Sans", "Geist", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    --mono: "JetBrains Mono", "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --hover-bg: rgba(20, 18, 32, 0.03);
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      color-scheme: dark;
      --bg: #0A0B0E;
      --bg2: #111217;
      --bg3: #18181F;
      --glass: rgba(20, 21, 28, 0.76);
      --ink: #F3F3F6;
      --body: #D5D5DC;
      --mute: #8A8C99;
      --faint: #6C6E7C;
      --line: rgba(255, 255, 255, 0.075);
      --line2: rgba(255, 255, 255, 0.135);
      --hi: rgba(255, 255, 255, 0.06);
      --accent: #A68DFF;
      --accent-soft: rgba(166, 141, 255, 0.14);
      --signal-red: #F5544A;
      --green: #34D399;
      --glow: linear-gradient(90deg, #F5544A 0%, #D9457F 48%, #8C6BFF 100%);
      --sh: 0 1px 2px rgba(0, 0, 0, 0.35), 0 12px 32px -12px rgba(0, 0, 0, 0.6);
      --hover-bg: rgba(255, 255, 255, 0.035);
    }
  }
  :root[data-theme="dark"] {
    color-scheme: dark;
    --bg: #0A0B0E;
    --bg2: #111217;
    --bg3: #18181F;
    --glass: rgba(20, 21, 28, 0.76);
    --ink: #F3F3F6;
    --body: #D5D5DC;
    --mute: #8A8C99;
    --faint: #6C6E7C;
    --line: rgba(255, 255, 255, 0.075);
    --line2: rgba(255, 255, 255, 0.135);
    --hi: rgba(255, 255, 255, 0.06);
    --accent: #A68DFF;
    --accent-soft: rgba(166, 141, 255, 0.14);
    --signal-red: #F5544A;
    --green: #34D399;
    --glow: linear-gradient(90deg, #F5544A 0%, #D9457F 48%, #8C6BFF 100%);
    --sh: 0 1px 2px rgba(0, 0, 0, 0.35), 0 12px 32px -12px rgba(0, 0, 0, 0.6);
    --hover-bg: rgba(255, 255, 255, 0.035);
  }
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    position: relative;
    min-height: 100dvh;
    background: radial-gradient(100% 50% at 50% 0%, var(--bg2) 0%, var(--bg) 70%) no-repeat, var(--bg);
    color: var(--body);
    font-family: var(--sans);
    font-size: 14px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
    padding: 16px clamp(14px, 3vw, 28px) 48px;
  }
  body::before {
    content: "";
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 0;
    background-image:
      linear-gradient(var(--line) 1px, transparent 1px),
      linear-gradient(90deg, var(--line) 1px, transparent 1px);
    background-size: 56px 56px;
    mask-image: radial-gradient(75% 48% at 50% 10%, #000, transparent);
    -webkit-mask-image: radial-gradient(75% 48% at 50% 10%, #000, transparent);
    opacity: 0.65;
  }
  .mono {
    font-family: var(--mono);
    font-variant-numeric: tabular-nums;
  }
  .shell {
    position: relative;
    z-index: 1;
    max-width: 1080px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .topbar {
    position: sticky;
    top: 12px;
    z-index: 10;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px 16px;
    min-height: 56px;
    padding: 8px 10px 8px 16px;
    background: var(--glass);
    backdrop-filter: blur(20px) saturate(1.6);
    -webkit-backdrop-filter: blur(20px) saturate(1.6);
    border: 1px solid var(--line);
    border-radius: 999px;
    box-shadow: inset 0 1px 0 var(--hi), var(--sh);
  }
  .topbar-left {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .brand-link {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--ink);
    text-decoration: none;
    white-space: nowrap;
  }
  .brand-link img { width: 28px; height: 28px; }
  .brand-link img.mk-l { display: block; }
  .brand-link img.mk-d { display: none; }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) .brand-link img.mk-l { display: none; }
    :root:not([data-theme="light"]) .brand-link img.mk-d { display: block; }
  }
  :root[data-theme="dark"] .brand-link img.mk-l { display: none; }
  :root[data-theme="dark"] .brand-link img.mk-d { display: block; }
  .nav-pill {
    display: inline-flex;
    align-items: center;
    padding: 3px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 500;
    color: var(--accent);
    background: var(--accent-soft);
    white-space: nowrap;
  }
  .topbar-right {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .status-pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 5px 11px;
    border-radius: 999px;
    font-size: 11.5px;
    color: var(--mute);
    background: var(--bg3);
    border: 1px solid var(--line);
    white-space: nowrap;
  }
  .status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--green);
    flex-shrink: 0;
  }
  .theme-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 999px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--mute);
    cursor: pointer;
    padding: 0;
    transition: color 0.15s, background 0.15s, border-color 0.15s;
  }
  .theme-btn:hover {
    color: var(--ink);
    background: var(--bg3);
    border-color: var(--line);
  }
  .theme-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theme-btn svg { width: 16px; height: 16px; }
  .ic-sun { display: none; }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) .ic-moon { display: none; }
    :root:not([data-theme="light"]) .ic-sun { display: block; }
  }
  :root[data-theme="dark"] .ic-moon { display: none; }
  :root[data-theme="dark"] .ic-sun { display: block; }
  .page-intro {
    padding: 8px 4px 2px;
  }
  .kick {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 500;
    color: var(--accent);
    margin-bottom: 8px;
  }
  .kick::before {
    content: "";
    width: 16px;
    height: 2px;
    border-radius: 2px;
    background: var(--glow);
  }
  .page-title {
    margin: 0;
    font-size: clamp(26px, 3.6vw, 34px);
    font-weight: 600;
    line-height: 1.15;
    letter-spacing: -0.022em;
    color: var(--ink);
  }
  .page-sub {
    margin: 6px 0 0;
    font-size: 14.5px;
    color: var(--mute);
  }
  .card {
    background: var(--bg2);
    border: 1px solid var(--line);
    border-radius: 16px;
    box-shadow: inset 0 1px 0 var(--hi), var(--sh);
    overflow: hidden;
  }
  .kpis {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 16px;
  }
  .kpi {
    position: relative;
    padding: 20px 22px 22px;
  }
  .kpi-lead::before {
    content: "";
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 2px;
    background: var(--glow);
  }
  .kpi-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 12px;
  }
  .kpi-label {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--mute);
  }
  .kpi-value {
    font-size: clamp(32px, 4.4vw, 44px);
    font-weight: 600;
    line-height: 1.05;
    letter-spacing: -0.025em;
    color: var(--ink);
  }
  .kpi-value.accent { color: var(--accent); }
  .badge-link {
    text-decoration: none;
    transition: color 0.15s, border-color 0.15s;
  }
  .badge-link:hover {
    color: var(--ink);
    border-color: var(--line2);
  }
  .kpi-sub {
    margin-top: 8px;
    font-size: 12px;
    color: var(--faint);
  }
  .badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 500;
    color: var(--mute);
    background: var(--bg3);
    border: 1px solid var(--line);
    white-space: nowrap;
  }
  .section-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 16px 22px;
    border-bottom: 1px solid var(--line);
  }
  .section-title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--ink);
  }
  .readout {
    display: inline-flex;
    align-items: center;
    padding: 3px 10px;
    border-radius: 999px;
    font-size: 11.5px;
    color: var(--mute);
    background: var(--bg3);
    border: 1px solid var(--line);
    white-space: nowrap;
  }
  .chart-wrap {
    position: relative;
    padding: 18px 20px 14px;
  }
  .chart-svg {
    display: block;
    width: 100%;
    height: auto;
    overflow: visible;
  }
  .chart-grid-line { stroke: var(--line); }
  .chart-grid-base { stroke: var(--line2); }
  .chart-axis-label {
    font-family: var(--mono);
    font-variant-numeric: tabular-nums;
    font-size: 10px;
    fill: var(--mute);
  }
  .bar-group { cursor: pointer; outline: none; }
  .bar-rect {
    fill: var(--accent);
    transition: opacity 0.14s ease;
  }
  .bar-group:hover .bar-rect,
  .bar-group:focus .bar-rect { opacity: 0.7; }
  .bar-group:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .tooltip {
    position: fixed;
    top: 0;
    left: 0;
    z-index: 30;
    pointer-events: none;
    background: #131418;
    color: #E6E6EB;
    padding: 6px 10px;
    border-radius: 8px;
    font-size: 11.5px;
    line-height: 1.3;
    white-space: nowrap;
    border: 1px solid rgba(255, 255, 255, 0.12);
    box-shadow: 0 8px 24px -6px rgba(0, 0, 0, 0.35);
    transform: translate(-9999px, -9999px);
  }
  .tooltip[data-visible="true"] { transform: translate(0, 0); }
  .grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
    align-items: start;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  th, td {
    padding: 11px 22px;
    border-bottom: 1px solid var(--line);
    text-align: left;
    vertical-align: middle;
  }
  th {
    font-size: 11.5px;
    font-weight: 500;
    color: var(--mute);
    background: var(--bg3);
    border-bottom: 1px solid var(--line);
  }
  tbody tr:last-child td { border-bottom: 0; }
  tbody tr:hover { background: var(--hover-bg); }
  .num { text-align: right; white-space: nowrap; }
  .muted { color: var(--mute); }
  .country-chip {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 500;
    color: var(--ink);
    background: var(--bg3);
    border: 1px solid var(--line);
  }
  .meter-cell { width: 34%; }
  .meter-track {
    display: block;
    width: 100%;
    height: 7px;
    border-radius: 6px;
    background: var(--bg3);
    overflow: hidden;
  }
  .meter-fill {
    display: block;
    height: 100%;
    border-radius: 6px;
    background: var(--accent);
  }
  .empty {
    color: var(--mute);
    padding: 22px;
  }
  .stack { display: grid; gap: 16px; }
  .method { margin: 0; padding: 16px 22px 20px; font-size: 13px; }
  .method dt { font-weight: 600; color: var(--ink); }
  .method dd { margin: 2px 0 12px; color: var(--mute); }
  .method dd:last-child { margin-bottom: 0; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  @media (max-width: 900px) {
    .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @media (max-width: 760px) {
    .grid-2 { grid-template-columns: 1fr; }
    .topbar { border-radius: 20px; padding: 10px 12px 10px 14px; }
    .section-head, th, td { padding-left: 16px; padding-right: 16px; }
    .chart-wrap { padding: 14px 12px 10px; }
  }
  @media (max-width: 680px) {
    body { padding: 12px 10px 36px; }
    .kpi { padding: 18px; }
    .topbar-right { width: 100%; justify-content: space-between; }
    .meter-cell { width: 28%; }
  }
  @media (max-width: 560px) {
    .kpis { grid-template-columns: 1fr; gap: 12px; }
    .chart-axis-label { font-size: 20px; }
  }
</style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div class="topbar-left">
        <a class="brand-link" href="https://distral.app/" aria-label="Distral Docs home">
          <img class="mk-l" src="/assets/mark-64.webp" width="28" height="28" alt="">
          <img class="mk-d" src="/assets/mark-dark-64.webp" width="28" height="28" alt="">
          <span>Distral Docs</span>
        </a>
        <span class="nav-pill">Install Metrics</span>
      </div>
      <div class="topbar-right">
        <span class="status-pill mono"><span class="status-dot" aria-hidden="true"></span>Updated ${escapeHtml(timestampLabel)}</span>
        <button class="theme-btn" type="button" data-theme-toggle aria-label="Toggle color theme">
          <svg class="ic-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
          <svg class="ic-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>
        </button>
      </div>
    </header>

    <main class="shell" style="gap:20px;margin:0;max-width:none;">
      <div class="page-intro">
        <div class="kick">Self-hosted Distral Docs</div>
        <h1 class="page-title">Install Metrics</h1>
        <p class="page-sub">Servers that were installed and started successfully</p>
      </div>

      <section class="kpis" aria-label="Key metrics">
        <div class="card kpi kpi-lead">
          <div class="kpi-head"><span class="kpi-label">Finished installs</span></div>
          <div class="kpi-value mono accent">${formatNumber(installs.total)}</div>
          <div class="kpi-sub">${since ? `All time, counting since ${escapeHtml(since)}` : "No installs reported yet"}</div>
        </div>
        <div class="card kpi">
          <div class="kpi-head"><span class="kpi-label">Last 30 days</span></div>
          <div class="kpi-value mono">${formatNumber(installs.last_30_days)}</div>
          <div class="kpi-sub">${escapeHtml(changeText(installs, since, new Date(metrics.updated_at)))}</div>
        </div>
        <div class="card kpi">
          <div class="kpi-head"><span class="kpi-label">Servers updated</span></div>
          <div class="kpi-value mono">${formatNumber(metrics.servers_updated_last_30_days)}</div>
          <div class="kpi-sub">Ran the installer again, last 30 days</div>
        </div>
        <div class="card kpi">
          <div class="kpi-head">
            <span class="kpi-label">GitHub stars</span>
            <a class="badge badge-link mono" href="${escapeHtml(GITHUB_REPO_URL)}" target="_blank" rel="noopener noreferrer">distral-app &#8599;</a>
          </div>
          <div class="kpi-value mono">${escapeHtml(starsValue)}</div>
          <div class="kpi-sub">${escapeHtml(starsSub)}</div>
        </div>
      </section>

      <section class="card" aria-label="Finished installs per week">
        <div class="section-head">
          <h2 class="section-title">Finished installs per week</h2>
          <span id="chart-readout" class="readout mono">Last ${WEEKS} weeks</span>
        </div>
        <div class="chart-wrap">
          ${chartSvg}
        </div>
      </section>

      <section class="grid-2" aria-label="Install breakdowns">
        <div class="card">
          <div class="section-head"><h2 class="section-title">By week</h2></div>
          <table>
            <thead>
              <tr>
                <th>Seven days (UTC)</th>
                <th class="num">Installs</th>
                <th class="meter-cell"><span class="sr-only">Compared with the highest week</span></th>
              </tr>
            </thead>
            <tbody>
              ${weeksBody}
            </tbody>
          </table>
        </div>

        <div class="stack">
          <div class="card">
            <div class="section-head"><h2 class="section-title">Top countries</h2></div>
            <table>
              <thead>
                <tr>
                  <th>Country</th>
                  <th class="num">Installs</th>
                  <th class="num">Share</th>
                </tr>
              </thead>
              <tbody>
                ${countriesBody}
              </tbody>
            </table>
          </div>

          <div class="card">
            <div class="section-head"><h2 class="section-title">How this is counted</h2></div>
            <dl class="method">
              <dt>Finished install</dt>
              <dd>The installer reports once the new server answers. Each server has a random ID and counts once, however often the installer runs.</dd>
              <dt>Not included</dt>
              <dd>Installs before counting began, people who opted out, automated test runs, builds from source and installs straight from GitHub.</dd>
              <dt>Limits</dt>
              <dd>Reports aren't signed, so they can be faked. One internet address can add at most 20 a day.</dd>
              <dt>Script downloads, last 30 days</dt>
              <dd>${formatNumber(downloads.command_line)} from the command line and ${formatNumber(downloads.browsers_and_bots)} from browsers and bots, one per address per day. A download doesn't mean an install, so none are in the numbers above.</dd>
            </dl>
          </div>
        </div>
      </section>
    </main>
  </div>

  <div id="tooltip" class="tooltip mono" role="status" aria-live="polite" data-visible="false"></div>

  <script>
    (() => {
      const root = document.documentElement;
      const btn = document.querySelector("[data-theme-toggle]");
      const system = matchMedia("(prefers-color-scheme: dark)");
      if (btn) {
        const nextTheme = () => (root.dataset.theme ?? (system.matches ? "dark" : "light")) === "dark" ? "light" : "dark";
        const syncLabel = () => btn.setAttribute("aria-label", "Switch to " + nextTheme() + " theme");
        syncLabel();
        system.addEventListener("change", syncLabel);
        btn.addEventListener("click", () => {
          const theme = nextTheme();
          root.dataset.theme = theme;
          syncLabel();
          try { localStorage.setItem("distral-landing-theme", theme); } catch {}
          if (location.origin === "https://distral.app") {
            try {
              document.cookie = "distral_theme=" + theme + "; Domain=distral.app; Path=/; Secure; SameSite=Lax; Max-Age=31536000";
            } catch {}
          }
        });
      }

      const tip = document.getElementById("tooltip");
      const readout = document.getElementById("chart-readout");
      const defaultReadout = readout ? readout.textContent : "";
      const groups = document.querySelectorAll(".bar-group");

      function placeTip(x, y, text) {
        tip.textContent = text;
        tip.setAttribute("data-visible", "true");
        const w = tip.offsetWidth || 160;
        const h = tip.offsetHeight || 28;
        const left = Math.min(window.innerWidth - w - 8, Math.max(8, x + 12));
        const top = Math.max(8, y - h - 12);
        tip.style.left = left + "px";
        tip.style.top = top + "px";
      }

      function showForGroup(el, ev) {
        const text = el.dataset.label;
        if (readout) readout.textContent = text;
        if (ev && typeof ev.clientX === "number" && (ev.clientX || ev.clientY)) {
          placeTip(ev.clientX, ev.clientY, text);
        } else {
          const rect = el.getBoundingClientRect();
          placeTip(rect.left + rect.width / 2, rect.top, text);
        }
      }

      function hide() {
        tip.setAttribute("data-visible", "false");
        if (readout) readout.textContent = defaultReadout;
      }

      groups.forEach((el) => {
        el.addEventListener("pointerenter", (ev) => showForGroup(el, ev));
        el.addEventListener("pointermove", (ev) => showForGroup(el, ev));
        el.addEventListener("pointerleave", hide);
        el.addEventListener("focus", () => showForGroup(el));
        el.addEventListener("blur", hide);
        el.addEventListener("click", (ev) => {
          ev.stopPropagation();
          showForGroup(el, ev);
        });
      });

      document.addEventListener("click", hide);
    })();
  </script>
</body>
</html>
`;
}
