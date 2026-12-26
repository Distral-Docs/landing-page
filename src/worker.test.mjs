// node --test src/worker.test.mjs
// Runs the Worker against an in-memory SQLite database that stands in for D1.
import assert from "node:assert/strict";
import { timingSafeEqual, webcrypto } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "node:test";

// Cloudflare's addition to Web Crypto.
webcrypto.subtle.timingSafeEqual = (a, b) => timingSafeEqual(new Uint8Array(a), new Uint8Array(b));
globalThis.fetch = async (url) =>
  String(url).startsWith("https://api.github.com/")
    ? Response.json({ stargazers_count: 12, forks_count: 1 })
    : new Response("#!/usr/bin/env bash\n");

const { default: worker } = await import("./worker.js");

const ID = (n) => n.toString(16).padStart(32, "0");
const day = (ago) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
let db;
let env;

function d1(sqlite) {
  const prepare = (sql, args = []) => ({
    bind: (...values) => prepare(sql, values),
    run: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  });
  return { prepare, batch: (statements) => Promise.all(statements.map((s) => s.run())) };
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE installs (day TEXT, ip_hash TEXT, ua TEXT, country TEXT, UNIQUE (day, ip_hash))");
  env = { DB: d1(db), HASH_SALT: "salt", STATS_KEY: "key" };
});

async function call(path, { ip = "192.0.2.1", country = "US", ...init } = {}) {
  const request = new Request(`https://distral.app${path}`, init);
  request.headers.set("CF-Connecting-IP", ip);
  if (init.body) request.headers.set("Content-Length", String(init.body.length));
  Object.defineProperty(request, "cf", { value: { country } });
  const pending = [];
  const response = await worker.fetch(request, env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  return response;
}

const report = (fields, options) =>
  call("/install/done", {
    method: "POST",
    body: new URLSearchParams({ event: "install", version: "0.24.1", os: "Linux", arch: "x86_64", ...fields }).toString(),
    ...options,
  });
const stats = async () => (await call("/install-stats?key=key&format=json")).json();
const move = (id, to) => db.prepare("UPDATE install_events SET day = ? WHERE install_id = ?").run(to, id);

test("downloads are not installs, and browsers and bots are told apart", async () => {
  await call("/install", { headers: { "User-Agent": "curl/8.7.1" } });
  await call("/install", { headers: { "User-Agent": "Wget/1.21" }, ip: "192.0.2.2" });
  await call("/install", { headers: { "User-Agent": "Mozilla/5.0 (Macintosh)" }, ip: "192.0.2.3" });
  const result = await stats();
  assert.equal(result.finished_installs.total, 0);
  assert.equal(result.counting_since, null);
  assert.deepEqual(result.downloads_last_30_days, { command_line: 2, browsers_and_bots: 1 });
});

test("a server counts once, however often it reports", async () => {
  assert.equal((await report({ id: ID(1) })).status, 204);
  await report({ id: ID(1) });
  move(ID(1), day(3));
  await report({ id: ID(1) });
  await report({ id: ID(1), event: "update" });
  await report({ id: ID(2), event: "update" }); // installed before counting began
  const result = await stats();
  assert.equal(result.finished_installs.total, 1);
  assert.equal(result.servers_updated_last_30_days, 2);
  assert.deepEqual(result.finished_installs.countries, [{ country: "US", count: 1 }]);
});

test("30-day and weekly periods include their first day and leave out the day before", async () => {
  const ages = [0, 6, 7, 29, 30, 59, 60, 83, 84];
  for (const [i, age] of ages.entries()) {
    await report({ id: ID(i + 1) });
    move(ID(i + 1), day(age));
  }
  const { total, last_30_days, previous_30_days, weekly } = (await stats()).finished_installs;
  assert.deepEqual([total, last_30_days, previous_30_days], [9, 4, 2]);
  assert.equal(weekly.length, 12);
  assert.deepEqual([weekly.at(-1).count, weekly.at(-2).count, weekly[0].count], [2, 1, 1]);
  assert.equal(weekly.at(-1).to, day(0));
});

test("one address can add at most 20 reports a day", async () => {
  for (let i = 1; i <= 25; i += 1) await report({ id: ID(i) });
  await report({ id: ID(30) }, { ip: "192.0.2.9" });
  assert.equal((await stats()).finished_installs.total, 21);
});

test("malformed reports are refused and odd values dropped", async () => {
  assert.equal((await report({ id: "nope" })).status, 400);
  assert.equal((await report({ id: ID(1), event: "other" })).status, 400);
  assert.equal((await report({ id: ID(1), version: "x".repeat(2000) })).status, 400);
  assert.equal((await call("/install/done")).status, 405);
  await report({ id: ID(1), version: "<script>" });
  assert.equal(db.prepare("SELECT version FROM install_events").get().version, null);
});

test("nothing is recorded without the salt", async () => {
  delete env.HASH_SALT;
  assert.equal((await report({ id: ID(1) })).status, 204);
  assert.equal((await stats()).finished_installs.total, 0);
});

test("the page needs the key, and only claims growth once there is a full period to compare", async () => {
  assert.equal((await call("/install-stats?key=wrong")).status, 404);
  const page = async () => (await call("/install-stats?key=key")).text();
  assert.match(await page(), /No installs reported yet/);
  for (const [n, age] of [[1, 31], [2, 1], [3, 0]]) {
    await report({ id: ID(n) });
    move(ID(n), day(age));
  }
  assert.doesNotMatch(await page(), /on the 30 days before/);
  move(ID(1), day(59));
  assert.match(await page(), /\+100% on the 30 days before \(1\)/);
});
