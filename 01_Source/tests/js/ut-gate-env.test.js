'use strict';
// The environment of the gate (scripts/gate-env.js): its own build directory, the room, an interrupted build.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {gateTargetDir, spaceProblems, wasInterrupted, cCompilerEnv} = require('../../scripts/gate-env.js');

const GB = 1024 ** 3;

test('GATE a shared build directory is not used: the gate has its own one next to it', () => {
  const shared = path.resolve('cache', 'target');
  const own = gateTargetDir({CARGO_TARGET_DIR: shared});
  assert.equal(path.dirname(own), path.dirname(shared));
  assert.notEqual(own, shared);
  assert.equal(gateTargetDir({CARGO_TARGET_DIR: own}), own, 'a second call does not nest another one');
});

test('GATE an explicit directory wins, and the default is in the temporary folder', () => {
  assert.equal(gateTargetDir({PIME_TARGET_DIR: path.resolve('x'), CARGO_TARGET_DIR: path.resolve('y')}), path.resolve('x'));
  assert.equal(gateTargetDir({}, path.resolve('tmp')), path.join(path.resolve('tmp'), 'pime-cargo-target'));
});

test('GATE a full disk is reported before the round, for the build directory and for the temporary folder', () => {
  const free = dir => (dir === 'full' ? 0.001 : 100) * GB;
  assert.deepEqual(spaceProblems('ok', {tmp: 'ok', free}), []);
  assert.match(spaceProblems('full', {tmp: 'ok', free}).join(), /build directory full .*PIME_TARGET_DIR/);
  assert.match(spaceProblems('ok', {tmp: 'full', free}).join(), /temporary folder full/);
});

test('GATE the crates with C code leave the GNU toolchain only when it has no C compiler', () => {
  const gnu = {RUSTUP_TOOLCHAIN: 'stable-x86_64-pc-windows-gnu'};
  assert.deepEqual(cCompilerEnv(gnu, () => false), {RUSTUP_TOOLCHAIN: 'stable-x86_64-pc-windows-msvc'});
  assert.deepEqual(cCompilerEnv(gnu, () => true), {});
  assert.deepEqual(cCompilerEnv({}, () => false), {}, 'the default toolchain is left alone');
});

test('GATE a build that was ended from outside is not a failed test', () => {
  assert.ok(wasInterrupted(101, "process didn't exit successfully: `rustc.exe` (exit code: 143)"));
  assert.ok(!wasInterrupted(101, 'test result: FAILED. 4 passed; 1 failed'));
});
