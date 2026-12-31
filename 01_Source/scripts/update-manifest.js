'use strict';
// Recompute MANIFEST_SHA256.txt: the SHA-256 of every file git tracks (except the ones of EXCLUDED).
//
// The rule (measured, not guessed):
//   * a text file is hashed as its LF-normalised content, which is exactly the bytes of its git blob. A checkout
//     with CRLF line endings therefore produces the same hash on every platform.
//   * a binary file (.xlsx, .png, .ico) is hashed as it is: normalising it would change its bytes.
// The date logs (02_Verification/*.log) and the manifest itself are deliberately not listed: they are rewritten on
// every run.
//
//   node scripts/update-manifest.js          # rewrite the manifest
//   node scripts/update-manifest.js --check  # only report what is stale (exit 1 when something is)
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const manifestPath = path.join(root, 'MANIFEST_SHA256.txt');
const check = process.argv.includes('--check');

// The files that are never listed: the manifest itself and the logs that every run rewrites.
const EXCLUDED = new Set([
  'MANIFEST_SHA256.txt',
  '02_Verification/run-all-2026-11-02.log',
  '02_Verification/setup-tests-2026-11-02.log',
  '02_Verification/run-all-2026-11-03.log',
  '02_Verification/setup-tests-2026-11-03.log',
  '02_Verification/run-all-2026-11-04.log',
  '02_Verification/setup-tests-2026-11-04.log',
  '02_Verification/installer-build.log',
  // The benchmark is rewritten on every run (the numbers are a measurement of this machine).
  '02_Verification/cost-benchmark.json',
]);

// The files of the repository are the ones git tracks: a list kept by hand here missed 53 of them. A new file has to be
// `git add`ed before it is listed.
const listing = spawnSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-z'], {cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
if (listing.status !== 0) {
  console.error(`update-manifest: git ls-files failed: ${(listing.stderr || '').trim()}`);
  process.exit(1);
}
const TRACKED = listing.stdout.split('\0').filter(file => file && !EXCLUDED.has(file));

const isBinary = bytes => bytes.includes(0);
const hashOf = file => {
  const bytes = fs.readFileSync(file);
  if (isBinary(bytes)) return crypto.createHash('sha256').update(bytes).digest('hex');
  const text = bytes.toString('utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
};

const listed = new Map();
for (const line of fs.readFileSync(manifestPath, 'utf8').split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed) continue;
  const match = /^([0-9a-f]{64})\s+(.+)$/.exec(trimmed);
  if (!match) continue;
  listed.set(match[2].replace(/\\/g, '/'), match[1]);
}

let stale = 0;
let gone = 0;
for (const [relative, expected] of [...listed]) {
  if (EXCLUDED.has(relative)) {
    listed.delete(relative);
    continue;
  }
  const file = path.join(root, relative);
  if (!fs.existsSync(file)) {
    console.log(`gone   ${relative}`);
    gone++;
    if (!check) listed.delete(relative);
    continue;
  }
  const actual = hashOf(file);
  if (actual !== expected) {
    stale++;
    console.log(`stale  ${relative}`);
    console.log(`       expected ${expected}`);
    console.log(`       actual   ${actual}`);
    listed.set(relative, actual);
  }
}

const tracked = new Set(TRACKED);
for (const relative of [...listed.keys()]) {
  if (tracked.has(relative)) continue;
  console.log(`gone   ${relative} (git does not track it)`);
  gone++;
  listed.delete(relative);
}
let missing = 0;
for (const relative of TRACKED) {
  if (listed.has(relative) || !fs.existsSync(path.join(root, relative))) continue;
  listed.set(relative, hashOf(path.join(root, relative)));
  missing++;
  console.log(`new    ${relative}`);
}

if (check) {
  console.log(stale || gone || missing ? `${stale} stale, ${gone} gone, ${missing} not listed` : `the manifest matches all ${listed.size} files`);
  process.exit(stale || gone || missing ? 1 : 0);
}

const sorted = [...listed.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
const text = sorted.map(([relative, digest]) => `${digest}  ${relative}`).join('\n') + '\n';
fs.writeFileSync(manifestPath, text, 'utf8');
console.log(`MANIFEST_SHA256.txt: ${sorted.length} entries (${stale} refreshed, ${missing} new, ${gone} removed)`);

// The number of the entries is quoted in three places. It is written here, where the number is known: a hand-written
// number there is a number that drifts (the same rule as the claims of the installer: no number is typed in by hand).
const count = sorted.length;
function writeTheCount(file, re, build) {
  const p = path.join(root, file);
  if (!fs.existsSync(p)) {
    console.log(`note: ${file} is not on the disk: the number of the manifest entries is not written there`);
    return;
  }
  const t = fs.readFileSync(p, 'utf8');
  const m = t.match(re);
  if (!m) {
    console.log(`note: the number of the manifest entries is not in ${file} (the pattern changed)`);
    return;
  }
  const next = build(m);
  if (m[0] === next) return;
  fs.writeFileSync(p, t.replace(m[0], next), 'utf8');
  console.log(`  ${file}: the number of the manifest entries -> ${count}`);
}
writeTheCount('README_交付说明.md', /全量刷新，(\d+) 条全部对得上/, m => `全量刷新，${count} 条全部对得上`);
writeTheCount('README_交付说明.md', /清单 \*\*(\d+) 条/, m => `清单 **${count} 条`);
writeTheCount('02_Verification/IME_FRAMEWORK_MATRIX.md', /\*\*(\d+) \/ \d+ 对得上\*\*/, () => `**${count} / ${count} 对得上**`);
writeTheCount('02_Verification/DEFECT_SUBMISSION_2026-11-07.md', /`MANIFEST_SHA256\.txt`（\*\*(\d+) 条\*\*/, m => `\`MANIFEST_SHA256.txt\`（**${count} 条**`);
