'use strict';
// The build directory of the gate, the room it needs, and the reading of an interrupted build (QUALITY_WBS Q1.4).
//
// The build directory: a CARGO_TARGET_DIR that is set for the whole machine is shared with other projects; a
// `cargo clean` over there removed our binaries in the middle of a run, and two builds wait for the same lock. The
// gate therefore uses a directory of its own NEXT TO the shared one (inside it, the same `cargo clean` would still
// reach it). A directory that already carries the name of the product is used as it is (the CI, a lane of its own).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

function gateTargetDir(env = process.env, tmp = os.tmpdir()) {
  if (env.PIME_TARGET_DIR) return path.resolve(env.PIME_TARGET_DIR);
  if (!env.CARGO_TARGET_DIR) return path.join(tmp, 'pime-cargo-target');
  const shared = path.resolve(env.CARGO_TARGET_DIR);
  return /pime/i.test(path.basename(shared)) ? shared : `${shared}-pime-gate`;
}

const GB = 1024 ** 3;
// The debug builds of one round take about 2 GB for the TSF crate and the core alone, and every TASE crate has a
// directory of its own; the temporary folder holds the copies of the test binaries.
const NEED_TARGET_GB = 8;
const NEED_TEMP_GB = 1;

function freeBytes(dir) {
  // the directory may not exist yet: the closest parent that does is on the same volume
  let at = path.resolve(dir);
  while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  const s = fs.statfsSync(at);
  return s.bavail * s.bsize;
}

// The problems of the machine that would turn the round red without a defect in the code: [] when there is room.
function spaceProblems(targetDir, {tmp = os.tmpdir(), free = freeBytes} = {}) {
  const problems = [];
  for (const [what, dir, need, variable] of [
    ['build directory', targetDir, NEED_TARGET_GB, 'PIME_TARGET_DIR'],
    ['temporary folder', tmp, NEED_TEMP_GB, 'TEMP and TMP'],
  ]) {
    const have = free(dir) / GB;
    if (have < need) problems.push(`the ${what} ${dir} has ${have.toFixed(1)} GB free, the gate needs ${need} GB: free some space or set ${variable} to another drive`);
  }
  return problems;
}

// The crates with the bundled SQLite compile C code. The GNU toolchain (the DLL of the text service needs it) brings
// no C compiler, so on a machine without gcc those crates are built with the MSVC toolchain.
function cCompilerEnv(env = process.env, hasGcc = findGcc) {
  if (!/-pc-windows-gnu$/.test(env.RUSTUP_TOOLCHAIN || '') || hasGcc(env)) return {};
  return {RUSTUP_TOOLCHAIN: env.RUSTUP_TOOLCHAIN.replace(/-gnu$/, '-msvc')};
}

function findGcc(env) {
  const folders = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  return folders.some(d => ['gcc.exe', 'x86_64-w64-mingw32-gcc.exe'].some(f => fs.existsSync(path.join(d, f))));
}

// 143 is what a Windows program returns when a POSIX shell ends it (`kill`, a timeout of the caller): 128 + SIGTERM.
// The compiler never returns it by itself, so the round was interrupted - it did not find a defect.
const INTERRUPTED = /\(exit code: 143\)/;
const wasInterrupted = (status, out) => status === 143 || INTERRUPTED.test(out || '');

// Which code a piece of evidence belongs to: the commit, and the source files that differed from it. Every evidence
// file carries this line, so that delivery-numbers-check.js can prove that they all come from one commit (Q1.5).
// Documents are left out: editing one does not change what was tested.
function sourceStamp(root = path.resolve(__dirname, '..', '..')) {
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], {cwd: root, encoding: 'utf8'});
    return r.status === 0 ? r.stdout : null;
  };
  const commit = git('rev-parse', 'HEAD');
  if (!commit) return 'commit unknown (not a git checkout)';
  const changed = (git('status', '--porcelain', '--untracked-files=no', '--', '01_Source') || '').split('\n')
    .map(line => line.slice(3)).filter(file => file && !/\.md$/.test(file));
  return `commit ${commit.trim()}${changed.length ? ` + uncommitted: ${changed.join(', ')}` : ''}`;
}

module.exports = {sourceStamp, gateTargetDir, spaceProblems, wasInterrupted, cCompilerEnv, NEED_TARGET_GB, NEED_TEMP_GB};
