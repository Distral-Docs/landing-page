#!/usr/bin/env node
// Syncs the documented Distral Docs release version in site/schema.mjs,
// public/llms.txt, and public/llms-full.txt to the latest stable release of
// Distral-Docs/distral-app (or an explicit X.Y.Z argument).
import fs from 'node:fs';

const SEMVER = /^\d+\.\d+\.\d+$/;

async function resolveTargetVersion() {
  const arg = (process.argv[2] ?? '').replace(/^v/, '').trim();
  if (arg) {
    if (!SEMVER.test(arg)) throw new Error(`Invalid stable semver version: "${arg}"`);
    return arg;
  }
  const res = await fetch('https://api.github.com/repos/Distral-Docs/distral-app/releases/latest', {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'distral-landing-page-sync',
      ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub releases API returned HTTP ${res.status}`);
  const data = await res.json();
  if (data.prerelease || data.draft) throw new Error(`Latest release is not stable: ${data.tag_name}`);
  const version = String(data.tag_name ?? '').replace(/^v/, '').trim();
  if (!SEMVER.test(version)) throw new Error(`Unexpected tag_name: "${data.tag_name}"`);
  return version;
}

function replaceFile(file, replacer) {
  const before = fs.readFileSync(file, 'utf8');
  const after = replacer(before);
  if (after === before) return false;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, after);
  fs.renameSync(tmp, file);
  console.log(`Updated ${file}`);
  return true;
}

const version = await resolveTargetVersion();
let changed = 0;

if (replaceFile('site/schema.mjs', (s) => s.replace(/softwareVersion:\s*'\d+\.\d+\.\d+'/, `softwareVersion: '${version}'`))) {
  changed += 1;
}
if (replaceFile('src/worker.js', (s) => s.replace(/export const INSTALLER_TAG = "v\d+\.\d+\.\d+";/, `export const INSTALLER_TAG = "v${version}";`))) {
  changed += 1;
}
if (
  replaceFile('public/llms.txt', (s) =>
    s.replace(/`v\d+\.\d+\.\d+` exposes \*\*(\d+) built-in MCP tools\*\*/, `\`v${version}\` exposes **$1 built-in MCP tools**`),
  )
) {
  changed += 1;
}
if (
  replaceFile('public/llms-full.txt', (s) =>
    s
      .replace(/Current released version documented here: v\d+\.\d+\.\d+/, `Current released version documented here: v${version}`)
      .replace(/## 5\. MCP Endpoint & (\d+)-Tool Catalog \(v\d+\.\d+\.\d+\)/, `## 5. MCP Endpoint & $1-Tool Catalog (v${version})`),
  )
) {
  changed += 1;
}

console.log(`Target release v${version}: ${changed} file(s) updated.`);
