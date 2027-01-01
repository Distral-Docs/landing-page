import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import worker, { INSTALLER_TAG } from '../src/worker.js';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function createMockD1() {
  const rows = [];
  let shouldFail = false;

  const prepare = (sql) => {
    let bound = [];
    const stmt = {
      sql,
      bind(...args) {
        bound = args;
        return stmt;
      },
      async run() {
        if (shouldFail) throw new Error('d1 write error');
        if (sql.includes('INSERT OR IGNORE INTO installs')) {
          const [day, ip_hash, ua, country] = bound;
          const dup = rows.some((r) => r.day === day && r.ip_hash === ip_hash);
          if (!dup) rows.push({ day, ip_hash, ua, country });
        }
        return { success: true };
      },
    };
    return stmt;
  };

  return {
    rows,
    setFail(next) {
      shouldFail = next;
    },
    prepare,
    async batch(statements) {
      if (shouldFail) throw new Error('d1 batch error');
      return statements.map((stmt) => {
        if (stmt.sql.includes('SELECT COUNT(*) AS total')) {
          return { results: [{ total: rows.length }] };
        }
        if (stmt.sql.includes('GROUP BY day')) {
          const byDay = new Map();
          for (const r of rows) byDay.set(r.day, (byDay.get(r.day) ?? 0) + 1);
          return {
            results: [...byDay.entries()]
              .sort((a, b) => b[0].localeCompare(a[0]))
              .map(([day, count]) => ({ day, count })),
          };
        }
        if (stmt.sql.includes('AS country')) {
          const byCountry = new Map();
          for (const r of rows) {
            const c = r.country || 'XX';
            byCountry.set(c, (byCountry.get(c) ?? 0) + 1);
          }
          return {
            results: [...byCountry.entries()].map(([country, count]) => ({ country, count })),
          };
        }
        return { results: [] };
      });
    },
  };
}

function createRateLimiter(limit = 3) {
  const counts = new Map();
  return {
    counts,
    async limit({ key }) {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return { success: next <= limit };
    },
  };
}

test('GET /install proxies pinned release tag and writes nothing to D1', async () => {
  const db = createMockD1();
  const seenUrls = [];
  globalThis.fetch = async (url) => {
    seenUrls.push(String(url));
    return new Response('#!/usr/bin/env bash\necho ok\n', { status: 200 });
  };

  const res = await worker.fetch(
    new Request('https://distral.app/install', {
      method: 'GET',
      headers: { 'CF-Connecting-IP': '203.0.113.10', 'User-Agent': 'curl/8.7.1' },
    }),
    { DB: db, HASH_SALT: 'unit-test-salt' },
  );

  assert.equal(res.status, 200);
  assert.match(await res.text(), /#!/);
  assert.equal(
    seenUrls[0],
    `https://raw.githubusercontent.com/Distral-Docs/distral-app/${INSTALLER_TAG}/install.sh`,
  );
  assert.equal(db.rows.length, 0, 'raw GET /install must not record D1 install rows');
});

test('HEAD, invalid method, and upstream failure on /install behave safely', async () => {
  globalThis.fetch = async () => new Response('#!/usr/bin/env bash\n', { status: 200 });
  const headRes = await worker.fetch(
    new Request('https://distral.app/install.sh', { method: 'HEAD' }),
    {},
  );
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), '');

  const postRes = await worker.fetch(
    new Request('https://distral.app/install', { method: 'POST' }),
    {},
  );
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get('Allow'), 'GET, HEAD');

  globalThis.fetch = async () => new Response('missing', { status: 404 });
  const badUpstream = await worker.fetch(
    new Request('https://distral.app/install', { method: 'GET' }),
    {},
  );
  assert.equal(badUpstream.status, 502);
  assert.match(await badUpstream.text(), /exit 1/);
});

test('POST /install/done records salted install ID hash once and ignores upgrades', async () => {
  const db = createMockD1();
  const env = { DB: db, HASH_SALT: 'test-pepper-123' };
  const installId = '0123456789abcdef0123456789abcdef';

  const mkReq = (params, ip = '198.51.100.7') => {
    const req = new Request('https://distral.app/install/done', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'CF-Connecting-IP': ip,
      },
      body: new URLSearchParams(params).toString(),
    });
    Object.defineProperty(req, 'cf', { value: { country: 'US' } });
    return req;
  };

  const first = await worker.fetch(
    mkReq({ id: installId, event: 'install', version: '0.28.0', os: 'Linux', arch: 'x86_64' }),
    env,
  );
  assert.equal(first.status, 204);
  assert.equal(db.rows.length, 1);
  assert.equal(db.rows[0].country, 'US');
  assert.equal(db.rows[0].ua, 'distral-installer/0.28.0 (Linux; x86_64)');
  assert.notEqual(db.rows[0].ip_hash, installId);

  // Duplicate submission from a different IP with the same install ID deduplicates cleanly.
  const dup = await worker.fetch(
    mkReq({ id: installId, event: 'install', version: '0.28.0', os: 'Linux', arch: 'x86_64' }, '203.0.113.99'),
    env,
  );
  assert.equal(dup.status, 204);
  assert.equal(db.rows.length, 1);

  // Subsequent upgrades (event=update) return 204 without adding new install rows.
  const upgrade = await worker.fetch(
    mkReq({
      id: 'fedcba9876543210fedcba9876543210',
      event: 'update',
      version: '0.28.0',
      os: 'Darwin',
      arch: 'arm64',
    }),
    env,
  );
  assert.equal(upgrade.status, 204);
  assert.equal(db.rows.length, 1);
});

test('/install/done rejects bad methods, invalid IDs, oversized bodies, and surfaces D1 failure', async () => {
  const db = createMockD1();
  const env = { DB: db, HASH_SALT: 'test-pepper-123' };

  const getRes = await worker.fetch(
    new Request('https://distral.app/install/done', { method: 'GET' }),
    env,
  );
  assert.equal(getRes.status, 405);

  const badId = await worker.fetch(
    new Request('https://distral.app/install/done', {
      method: 'POST',
      body: 'id=not-hex&event=install',
    }),
    env,
  );
  assert.equal(badId.status, 400);

  const huge = await worker.fetch(
    new Request('https://distral.app/install/done', {
      method: 'POST',
      body: 'id=' + 'a'.repeat(5000),
    }),
    env,
  );
  assert.equal(huge.status, 413);

  db.setFail(true);
  const d1Err = await worker.fetch(
    new Request('https://distral.app/install/done', {
      method: 'POST',
      body: 'id=0123456789abcdef0123456789abcdef&event=install',
    }),
    env,
  );
  assert.equal(d1Err.status, 503);
});

test('/install-stats enforces rate limit BEFORE key check and serves metrics on valid key', async () => {
  const db = createMockD1();
  const limiter = createRateLimiter(2);
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ stargazers_count: 128, forks_count: 14 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

  const env = {
    DB: db,
    HASH_SALT: 'pepper',
    STATS_KEY: 'correct-horse-battery-staple',
    STATS_RATE_LIMITER: limiter,
  };

  // Seed 1 finished install
  await worker.fetch(
    new Request('https://distral.app/install/done', {
      method: 'POST',
      body: 'id=abcdef0123456789abcdef0123456789&event=install&version=0.28.0&os=Linux&arch=arm64',
    }),
    env,
  );

  // Two wrong guesses from 192.0.2.55 consume the 2-request budget and return discreet 404s.
  for (let i = 0; i < 2; i += 1) {
    const wrong = await worker.fetch(
      new Request(`https://distral.app/install-stats?key=wrong-${i}`, {
        headers: { 'CF-Connecting-IP': '192.0.2.55' },
      }),
      env,
    );
    assert.equal(wrong.status, 404);
  }

  // Third guess from 192.0.2.55 is blocked with 429 BEFORE key comparison.
  const throttled = await worker.fetch(
    new Request('https://distral.app/install-stats?key=wrong-3', {
      headers: { 'CF-Connecting-IP': '192.0.2.55' },
    }),
    env,
  );
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get('Retry-After'), '60');

  // Authorized caller from a clean IP receives JSON and HTML metrics.
  const jsonRes = await worker.fetch(
    new Request(
      'https://distral.app/install-stats?key=correct-horse-battery-staple&format=json',
      { headers: { 'CF-Connecting-IP': '198.51.100.20' } },
    ),
    env,
  );
  assert.equal(jsonRes.status, 200);
  const payload = await jsonRes.json();
  assert.equal(payload.total, 1);
  assert.equal(payload.github.stars, 128);

  const htmlRes = await worker.fetch(
    new Request('https://distral.app/install-stats?key=correct-horse-battery-staple', {
      headers: { 'CF-Connecting-IP': '198.51.100.20' },
    }),
    env,
  );
  assert.equal(htmlRes.status, 200);
  assert.ok(htmlRes.headers.get('Content-Security-Policy')?.includes("default-src 'none'"));
});
