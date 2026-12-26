// Private /install-stats dashboard backed by D1 (env.DB).
// Authenticated via ?key=<STATS_KEY> using constant-time SHA-256 comparison.
// Missing or mismatched keys return a discreet 404 Not Found.

const BASE_SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

const HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const SQL_TOTAL = "SELECT COUNT(*) AS total FROM installs;";
const SQL_DAILY_30 =
  "SELECT day, COUNT(*) AS count FROM installs GROUP BY day ORDER BY day DESC LIMIT 30;";
const SQL_TOP_COUNTRIES =
  "SELECT COALESCE(NULLIF(country, ''), 'XX') AS country, COUNT(*) AS count FROM installs GROUP BY COALESCE(NULLIF(country, ''), 'XX') ORDER BY count DESC LIMIT 10;";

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

  let totalRes;
  let dailyRes;
  let countriesRes;
  let github;
  try {
    [[totalRes, dailyRes, countriesRes], github] = await Promise.all([
      env.DB.batch([
        env.DB.prepare(SQL_TOTAL),
        env.DB.prepare(SQL_DAILY_30),
        env.DB.prepare(SQL_TOP_COUNTRIES),
      ]),
      fetchGitHubStats(env),
    ]);
  } catch (err) {
    console.error(JSON.stringify({ event: "install_stats_error", error: String(err) }));
    return plainResponse("Failed to load install metrics\n", 500, isHead);
  }

  const now = new Date();
  const updatedAt = now.toISOString();
  const todayUtc = updatedAt.slice(0, 10);

  const dailyRows = (dailyRes?.results ?? []).map((row) => ({
    day: String(row.day),
    count: Number(row.count),
  }));
  const countryRows = (countriesRes?.results ?? []).map((row) => ({
    country: String(row.country),
    count: Number(row.count),
  }));

  const dayMap = new Map(dailyRows.map((row) => [row.day, row.count]));
  const series30 = buildSeries30(now, dayMap);
  const total = Number(totalRes?.results?.[0]?.total ?? 0);
  const todayCount = dayMap.get(todayUtc) ?? 0;
  const last7Days = series30.slice(-7).reduce((sum, entry) => sum + entry.count, 0);

  if (url.searchParams.get("format") === "json") {
    const payload = {
      updated_at: updatedAt,
      total,
      last_7_days: last7Days,
      today: todayCount,
      today_date: todayUtc,
      daily: dailyRows,
      countries: countryRows,
      github,
    };
    return new Response(isHead ? null : JSON.stringify(payload, null, 2) + "\n", {
      status: 200,
      headers: {
        ...BASE_SECURITY_HEADERS,
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  }

  const html = renderDashboard({
    updatedAt,
    todayUtc,
    total,
    last7Days,
    todayCount,
    series30,
    dailyRows,
    countryRows,
    github,
  });

  return new Response(isHead ? null : html, {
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

function buildSeries30(now, dayMap) {
  const series = [];
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();
  for (let offset = 29; offset >= 0; offset -= 1) {
    const day = new Date(Date.UTC(y, m, d - offset)).toISOString().slice(0, 10);
    series.push({ day, count: dayMap.get(day) ?? 0 });
  }
  return series;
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

function renderChartSvg(series30, todayUtc) {
  const width = 720;
  const height = 220;
  const padLeft = 44;
  const padRight = 14;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const baseY = padTop + plotH;

  const rawMax = series30.reduce((max, item) => (item.count > max ? item.count : max), 0);
  const maxCount = Math.max(1, rawMax);
  const slotW = plotW / series30.length;
  const barW = Math.max(4, slotW - 5);

  const ticks = maxCount >= 2 ? [0, Math.round(maxCount / 2), maxCount] : [0, maxCount];
  const uniqueTicks = [...new Set(ticks)];

  const gridLines = uniqueTicks
    .map((tick) => {
      const y = baseY - (tick / maxCount) * plotH;
      const lineClass = tick === 0 ? "chart-grid-base" : "chart-grid-line";
      return [
        `<line class="${lineClass}" x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke-width="1"/>`,
        `<text class="chart-axis-label" x="${padLeft - 10}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${escapeHtml(formatNumber(tick))}</text>`,
      ].join("");
    })
    .join("");

  const bars = series30
    .map((entry, idx) => {
      const slotX = padLeft + idx * slotW;
      const barX = slotX + (slotW - barW) / 2;
      const isToday = entry.day === todayUtc;
      const label = `${entry.day} — ${formatNumber(entry.count)} ${entry.count === 1 ? "install" : "installs"}`;
      let rect;
      if (entry.count > 0) {
        const barH = Math.max(4, (entry.count / maxCount) * plotH);
        const barY = baseY - barH;
        const rectClass = isToday ? "bar-rect bar-today" : "bar-rect";
        rect = `<rect class="${rectClass}" x="${barX.toFixed(1)}" y="${barY.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="2.5"/>`;
      } else {
        const rectClass = isToday ? "bar-rect bar-zero bar-today" : "bar-rect bar-zero";
        rect = `<rect class="${rectClass}" x="${barX.toFixed(1)}" y="${(baseY - 2).toFixed(1)}" width="${barW.toFixed(1)}" height="2" rx="1"/>`;
      }
      const hit = `<rect x="${slotX.toFixed(1)}" y="${padTop}" width="${slotW.toFixed(1)}" height="${plotH}" fill="transparent"/>`;
      return `<g class="bar-group" tabindex="0" role="img" aria-label="${escapeHtml(label)}" data-day="${escapeHtml(entry.day)}" data-count="${escapeHtml(entry.count)}"><title>${escapeHtml(label)}</title>${rect}${hit}</g>`;
    })
    .join("");

  const startDay = series30[0]?.day ?? "";
  const midDay = series30[Math.floor((series30.length - 1) / 2)]?.day ?? "";
  const endDay = series30[series30.length - 1]?.day ?? "";

  const startX = padLeft + slotW / 2;
  const midX = padLeft + (Math.floor((series30.length - 1) / 2) + 0.5) * slotW;
  const endX = padLeft + (series30.length - 0.5) * slotW;

  const xLabels = [
    `<text class="chart-axis-label" x="${startX.toFixed(1)}" y="${height - 10}" text-anchor="start">${escapeHtml(startDay)}</text>`,
    `<text class="chart-axis-label" x="${midX.toFixed(1)}" y="${height - 10}" text-anchor="middle">${escapeHtml(midDay)}</text>`,
    `<text class="chart-axis-label chart-axis-today" x="${endX.toFixed(1)}" y="${height - 10}" text-anchor="end">${escapeHtml(endDay)}</text>`,
  ].join("");

  return `<svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="30-day unique installs bar chart" preserveAspectRatio="xMidYMid meet">${gridLines}${bars}${xLabels}</svg>`;
}

function renderDashboard({
  updatedAt,
  todayUtc,
  total,
  last7Days,
  todayCount,
  series30,
  dailyRows,
  countryRows,
  github,
}) {
  const maxDailyRow = dailyRows.reduce((max, row) => (row.count > max ? row.count : max), 1);

  const dailyBody = dailyRows.length
    ? dailyRows
        .map((row) => {
          const pct = Math.max(0, Math.min(100, (row.count / maxDailyRow) * 100));
          const isToday = row.day === todayUtc;
          const barClass = isToday ? "meter-fill today" : "meter-fill";
          return `<tr>
            <td class="mono">${escapeHtml(row.day)}${isToday ? ' <span class="badge badge-accent">Today</span>' : ""}</td>
            <td class="mono num">${escapeHtml(formatNumber(row.count))}</td>
            <td class="meter-cell"><span class="meter-track" aria-hidden="true"><span class="${barClass}" style="width:${pct.toFixed(1)}%"></span></span></td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="3" class="empty">No installs recorded yet.</td></tr>`;

  const countriesBody = countryRows.length
    ? countryRows
        .map((row) => {
          const share = total > 0 ? ((row.count / total) * 100).toFixed(1) : "0.0";
          return `<tr>
            <td><span class="country-chip mono">${escapeHtml(row.country)}</span></td>
            <td class="mono num">${escapeHtml(formatNumber(row.count))}</td>
            <td class="mono num muted">${escapeHtml(share)}%</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="3" class="empty">No country data recorded yet.</td></tr>`;

  const timestampLabel = formatUtcTimestamp(updatedAt);
  const chartSvg = renderChartSvg(series30, todayUtc);
  const starsValue = github?.stars !== null && github?.stars !== undefined ? formatNumber(github.stars) : "—";
  const forksCount = typeof github?.forks === "number" ? github.forks : 0;
  const starsSub =
    github?.stars !== null && github?.stars !== undefined
      ? `${formatNumber(forksCount)} ${forksCount === 1 ? "fork" : "forks"} · cached 5m`
      : "GitHub API unavailable";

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
  .kpi-today::before {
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
  .kpi-value-star {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .star-icon {
    width: 22px;
    height: 22px;
    color: var(--accent);
    flex-shrink: 0;
  }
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
  .badge-accent {
    color: var(--accent);
    background: var(--accent-soft);
    border-color: transparent;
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
  .chart-axis-today {
    fill: var(--accent);
    font-weight: 600;
  }
  .bar-group { cursor: pointer; outline: none; }
  .bar-rect {
    fill: var(--ink);
    opacity: 0.78;
    transition: fill 0.14s ease, opacity 0.14s ease;
  }
  .bar-rect.bar-zero {
    fill: var(--line2);
    opacity: 1;
  }
  .bar-rect.bar-today {
    fill: var(--accent);
    opacity: 1;
  }
  .bar-group:hover .bar-rect,
  .bar-group:focus .bar-rect {
    fill: var(--accent);
    opacity: 1;
  }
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
    background: var(--ink);
    opacity: 0.78;
  }
  .meter-fill.today {
    background: var(--accent);
    opacity: 1;
  }
  td .badge { margin-left: 8px; }
  .empty {
    color: var(--mute);
    padding: 22px;
  }
  .footer {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 6px 4px 0;
    font-size: 12px;
    color: var(--faint);
  }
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
        <div class="kick">Self-hosted installer telemetry</div>
        <h1 class="page-title">Install Metrics</h1>
        <p class="page-sub">Daily IP-deduplicated counts from <span class="mono">distral.app/install</span></p>
      </div>

      <section class="kpis" aria-label="Key metrics">
        <div class="card kpi">
          <div class="kpi-head">
            <span class="kpi-label">All-time unique</span>
          </div>
          <div class="kpi-value mono">${escapeHtml(formatNumber(total))}</div>
          <div class="kpi-sub">Total deduplicated rows</div>
        </div>
        <div class="card kpi">
          <div class="kpi-head">
            <span class="kpi-label">Last 7 days</span>
          </div>
          <div class="kpi-value mono">${escapeHtml(formatNumber(last7Days))}</div>
          <div class="kpi-sub">Trailing 7 UTC days</div>
        </div>
        <div class="card kpi kpi-today">
          <div class="kpi-head">
            <span class="kpi-label">Today (UTC)</span>
            <span class="badge badge-accent mono">${escapeHtml(todayUtc)}</span>
          </div>
          <div class="kpi-value mono accent">${escapeHtml(formatNumber(todayCount))}</div>
          <div class="kpi-sub">Current UTC day</div>
        </div>
        <div class="card kpi">
          <div class="kpi-head">
            <span class="kpi-label">GitHub stars</span>
            <a class="badge badge-link mono" href="${escapeHtml(GITHUB_REPO_URL)}" target="_blank" rel="noopener noreferrer">distral-app &#8599;</a>
          </div>
          <div class="kpi-value mono kpi-value-star"><svg class="star-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.25l2.92 5.92 6.53.95-4.72 4.6 1.11 6.5L12 17.15l-5.84 3.07 1.11-6.5-4.72-4.6 6.53-.95L12 2.25z"/></svg>${escapeHtml(starsValue)}</div>
          <div class="kpi-sub">${escapeHtml(starsSub)}</div>
        </div>
      </section>

      <section class="card" aria-label="30-day daily install trend">
        <div class="section-head">
          <h2 class="section-title">30-day daily trend (UTC)</h2>
          <span id="chart-readout" class="readout mono">Hover or tap a bar</span>
        </div>
        <div class="chart-wrap">
          ${chartSvg}
        </div>
      </section>

      <section class="grid-2" aria-label="Install breakdowns">
        <div class="card">
          <div class="section-head">
            <h2 class="section-title">Recent daily</h2>
            <span class="badge mono">${escapeHtml(dailyRows.length)} ${dailyRows.length === 1 ? "day" : "days"}</span>
          </div>
          <table>
            <thead>
              <tr>
                <th>Date (UTC)</th>
                <th class="num">Installs</th>
                <th class="meter-cell">Share</th>
              </tr>
            </thead>
            <tbody>
              ${dailyBody}
            </tbody>
          </table>
        </div>

        <div class="card">
          <div class="section-head">
            <h2 class="section-title">Top 10 countries</h2>
            <span class="badge mono">of ${escapeHtml(formatNumber(total))}</span>
          </div>
          <table>
            <thead>
              <tr>
                <th>Country</th>
                <th class="num">Installs</th>
                <th class="num">%</th>
              </tr>
            </thead>
            <tbody>
              ${countriesBody}
            </tbody>
          </table>
        </div>
      </section>
    </main>

    <footer class="footer mono">
      <span>distral.app/install &middot; Cloudflare D1</span>
      <span>SHA-256(ip:day:salt) &middot; Privacy-preserving</span>
    </footer>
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

      function formatText(el) {
        const day = el.getAttribute("data-day") || "";
        const count = Number(el.getAttribute("data-count") || "0");
        return day + " — " + count.toLocaleString("en-US") + (count === 1 ? " install" : " installs");
      }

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
        const text = formatText(el);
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
