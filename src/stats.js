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

export async function handleInstallStats(request, env) {
  const url = new URL(request.url);
  const providedKey = url.searchParams.get("key");
  const isHead = request.method === "HEAD";

  if (!env.STATS_KEY || !providedKey || !(await keysMatch(providedKey, env.STATS_KEY))) {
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
  try {
    [totalRes, dailyRes, countriesRes] = await env.DB.batch([
      env.DB.prepare(SQL_TOTAL),
      env.DB.prepare(SQL_DAILY_30),
      env.DB.prepare(SQL_TOP_COUNTRIES),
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
  });

  return new Response(isHead ? null : html, {
    status: 200,
    headers: {
      ...BASE_SECURITY_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": HTML_CSP,
    },
  });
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
      const stroke = tick === 0 ? "#0E0E0E" : "#D6D5CE";
      return [
        `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="${stroke}" stroke-width="1"/>`,
        `<text x="${padLeft - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="10" fill="#5A5A5A">${escapeHtml(formatNumber(tick))}</text>`,
      ].join("");
    })
    .join("");

  const bars = series30
    .map((entry, idx) => {
      const slotX = padLeft + idx * slotW;
      const barX = slotX + (slotW - barW) / 2;
      const isToday = entry.day === todayUtc;
      const fill = isToday ? "#E6321E" : "#0E0E0E";
      const label = `${entry.day} — ${formatNumber(entry.count)} ${entry.count === 1 ? "install" : "installs"}`;
      let rect;
      if (entry.count > 0) {
        const barH = Math.max(2, (entry.count / maxCount) * plotH);
        const barY = baseY - barH;
        rect = `<rect class="bar-rect" x="${barX.toFixed(1)}" y="${barY.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" fill="${fill}"/>`;
      } else {
        const tickFill = isToday ? "#E6321E" : "#C7C6BE";
        rect = `<rect class="bar-rect" x="${barX.toFixed(1)}" y="${(baseY - 1).toFixed(1)}" width="${barW.toFixed(1)}" height="1" fill="${tickFill}"/>`;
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
    `<text x="${startX.toFixed(1)}" y="${height - 10}" text-anchor="start" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="10" fill="#5A5A5A">${escapeHtml(startDay)}</text>`,
    `<text x="${midX.toFixed(1)}" y="${height - 10}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="10" fill="#5A5A5A">${escapeHtml(midDay)}</text>`,
    `<text x="${endX.toFixed(1)}" y="${height - 10}" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="10" fill="#E6321E">${escapeHtml(endDay)}</text>`,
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
}) {
  const maxDailyRow = dailyRows.reduce((max, row) => (row.count > max ? row.count : max), 1);

  const dailyBody = dailyRows.length
    ? dailyRows
        .map((row) => {
          const pct = Math.max(0, Math.min(100, (row.count / maxDailyRow) * 100));
          const isToday = row.day === todayUtc;
          const barClass = isToday ? "meter-fill today" : "meter-fill";
          return `<tr>
            <td class="mono">${escapeHtml(row.day)}${isToday ? ' <span class="tag-today">TODAY</span>' : ""}</td>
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
            <td class="mono">${escapeHtml(row.country)}</td>
            <td class="mono num">${escapeHtml(formatNumber(row.count))}</td>
            <td class="mono num muted">${escapeHtml(share)}%</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="3" class="empty">No country data recorded yet.</td></tr>`;

  const timestampLabel = formatUtcTimestamp(updatedAt);
  const chartSvg = renderChartSvg(series30, todayUtc);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Distral Docs // Install Metrics</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    background: #F6F5F1;
    color: #0E0E0E;
    font-family: "Helvetica Neue", Helvetica, Arial, ui-sans-serif, system-ui, sans-serif;
    font-size: 14px;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
    padding: 24px 16px 48px;
  }
  .mono {
    font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
    font-variant-numeric: tabular-nums;
  }
  .shell {
    max-width: 1080px;
    margin: 0 auto;
    background: #FFFFFF;
    border: 1px solid #0E0E0E;
  }
  .header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 24px;
    padding: 20px 24px;
    border-bottom: 1px solid #0E0E0E;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0;
    font-size: 14px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .brand-mark {
    display: inline-block;
    width: 10px;
    height: 10px;
    background: #E6321E;
    flex-shrink: 0;
  }
  .timestamp {
    font-size: 12px;
    color: #5A5A5A;
    letter-spacing: 0.03em;
  }
  .kpis {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    border-bottom: 1px solid #0E0E0E;
  }
  .kpi {
    padding: 24px;
    border-right: 1px solid #0E0E0E;
  }
  .kpi:last-child { border-right: 0; }
  .kpi-label {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: #5A5A5A;
    margin-bottom: 10px;
  }
  .kpi-value {
    font-size: clamp(32px, 5vw, 48px);
    font-weight: 700;
    line-height: 1;
    letter-spacing: -0.02em;
    color: #0E0E0E;
  }
  .kpi-value.accent { color: #E6321E; }
  .kpi-sub {
    margin-top: 8px;
    font-size: 11px;
    color: #5A5A5A;
    letter-spacing: 0.03em;
  }
  .section-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 12px 24px;
    border-bottom: 1px solid #D6D5CE;
    background: #F6F5F1;
  }
  .section-title {
    margin: 0;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: #0E0E0E;
  }
  .readout {
    font-size: 11px;
    color: #5A5A5A;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .chart-panel {
    position: relative;
    border-bottom: 1px solid #0E0E0E;
  }
  .chart-wrap {
    position: relative;
    padding: 16px 24px 12px;
  }
  .chart-svg {
    display: block;
    width: 100%;
    height: auto;
    overflow: visible;
  }
  .bar-group { cursor: crosshair; outline: none; }
  .bar-group:hover .bar-rect,
  .bar-group:focus .bar-rect {
    fill: #E6321E;
  }
  .tooltip {
    position: fixed;
    top: 0;
    left: 0;
    z-index: 20;
    pointer-events: none;
    background: #0E0E0E;
    color: #FFFFFF;
    padding: 5px 8px;
    font-size: 11px;
    line-height: 1.25;
    letter-spacing: 0.02em;
    white-space: nowrap;
    border: 1px solid #0E0E0E;
    transform: translate(-9999px, -9999px);
  }
  .tooltip[data-visible="true"] {
    transform: translate(0, 0);
  }
  .grid-2 {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
  .col { min-width: 0; }
  .col:first-child { border-right: 1px solid #0E0E0E; }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  th, td {
    padding: 10px 24px;
    border-bottom: 1px solid #D6D5CE;
    text-align: left;
    vertical-align: middle;
  }
  th {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: #5A5A5A;
    border-bottom: 1px solid #0E0E0E;
    background: #FFFFFF;
  }
  tbody tr:last-child td { border-bottom: 0; }
  tbody tr:hover { background: #F6F5F1; }
  .num { text-align: right; white-space: nowrap; }
  .muted { color: #5A5A5A; }
  .meter-cell { width: 34%; }
  .meter-track {
    display: block;
    width: 100%;
    height: 8px;
    background: #F0EFEA;
    border: 1px solid #D6D5CE;
  }
  .meter-fill {
    display: block;
    height: 100%;
    background: #0E0E0E;
  }
  .meter-fill.today { background: #E6321E; }
  .tag-today {
    display: inline-block;
    margin-left: 6px;
    padding: 1px 4px;
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: #FFFFFF;
    background: #E6321E;
    vertical-align: middle;
  }
  .empty {
    color: #5A5A5A;
    font-style: normal;
    padding: 20px 24px;
  }
  .footer {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 12px 24px;
    border-top: 1px solid #0E0E0E;
    background: #F6F5F1;
    font-size: 11px;
    color: #5A5A5A;
    letter-spacing: 0.03em;
  }
  @media (max-width: 760px) {
    .grid-2 { grid-template-columns: 1fr; }
    .col:first-child { border-right: 0; border-bottom: 1px solid #0E0E0E; }
    th, td { padding: 10px 16px; }
    .section-head, .header, .footer { padding-left: 16px; padding-right: 16px; }
    .chart-wrap { padding: 12px 12px 10px; }
  }
  @media (max-width: 680px) {
    body { padding: 12px 8px 32px; }
    .kpis { grid-template-columns: 1fr; }
    .kpi { border-right: 0; border-bottom: 1px solid #0E0E0E; padding: 18px 16px; }
    .kpi:last-child { border-bottom: 0; }
    .meter-cell { width: 28%; }
  }
</style>
</head>
<body>
  <main class="shell">
    <header class="header">
      <h1 class="brand"><span class="brand-mark" aria-hidden="true"></span>DISTRAL DOCS // INSTALL METRICS</h1>
      <div class="timestamp mono">UPDATED ${escapeHtml(timestampLabel)}</div>
    </header>

    <section class="kpis" aria-label="Key metrics">
      <div class="kpi">
        <div class="kpi-label">All-Time Unique</div>
        <div class="kpi-value mono">${escapeHtml(formatNumber(total))}</div>
        <div class="kpi-sub mono">TOTAL DEDUPED ROWS</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Last 7 Days</div>
        <div class="kpi-value mono">${escapeHtml(formatNumber(last7Days))}</div>
        <div class="kpi-sub mono">TRAILING 7 UTC DAYS</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Today (UTC)</div>
        <div class="kpi-value mono accent">${escapeHtml(formatNumber(todayCount))}</div>
        <div class="kpi-sub mono">${escapeHtml(todayUtc)}</div>
      </div>
    </section>

    <section class="chart-panel" aria-label="30-day daily install trend">
      <div class="section-head">
        <h2 class="section-title">30-Day Daily Trend (UTC)</h2>
        <div id="chart-readout" class="readout mono">HOVER / TAP BAR</div>
      </div>
      <div class="chart-wrap">
        ${chartSvg}
      </div>
    </section>

    <section class="grid-2" aria-label="Install breakdowns">
      <div class="col">
        <div class="section-head">
          <h2 class="section-title">Recent Daily</h2>
          <span class="readout mono">${escapeHtml(dailyRows.length)} ${dailyRows.length === 1 ? "DAY" : "DAYS"}</span>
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

      <div class="col">
        <div class="section-head">
          <h2 class="section-title">Top 10 Countries</h2>
          <span class="readout mono">OF ${escapeHtml(formatNumber(total))}</span>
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

    <footer class="footer mono">
      <span>SOURCE: CLOUDFLARE D1 // INSTALLS</span>
      <span>DEDUP: SHA-256(IP:DAY:SALT)</span>
    </footer>
  </main>

  <div id="tooltip" class="tooltip mono" role="status" aria-live="polite" data-visible="false"></div>

  <script>
    (() => {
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
