'use strict';
// Smoke test of the real pime-core executable over JSON Lines: protocol 0.3 health, a prediction that must equal the JS engine's,
// the verified x86 encoder, the secret scanner (findings never echo values), and protocol error replies.
//   PIME_CORE_EXE=<path to pime-core.exe> node tests/smoke/core-binary-smoke.js
const {spawnSync} = require('node:child_process');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const exe = process.env.PIME_CORE_EXE || path.join(process.env.CARGO_TARGET_DIR || path.join(os.tmpdir(), 'pime-cargo-target'), 'debug', 'pime-core.exe');
if (!fs.existsSync(exe)) { console.error(`pime-core executable not found: ${exe} (build it with cargo build, or set PIME_CORE_EXE)`); process.exit(2); }
const jsLanguages = require(path.join(__dirname, '..', '..', 'editor-bridges', 'vscode', 'src', 'core', 'languages.js'));
const {CoreProcess} = require(path.join(__dirname, '..', '..', 'editor-bridges', 'vscode', 'src', 'coreprocess.js'));

const requests = [
  {op: 'health', id: 1},
  {op: 'predict', id: 2, language: 'rust', prefix: 'fnm', before: '', after: '', dialect: {edition: '2024'}, limit: 3},
  {op: 'encode', id: 3, instruction: 'mov rax, rbx'},
  {op: 'encode', id: 4, instruction: 'jmp external_symbol'},
  {op: 'scan', id: 5, text: 'api_key = "mock-key-test-123"', fileName: ''},
  {op: 'nope', id: 6}
];
const input = requests.map(r => JSON.stringify(r)).join('\n') + '\nnot json\n';
const run = spawnSync(exe, [], {input, encoding: 'utf8'});
assert.equal(run.status, 0, 'the core must exit cleanly at end of input');
const out = run.stdout.trim().split('\n').map(l => JSON.parse(l));

assert.equal(out[0].ok, true); assert.equal(out[0].protocol, '0.3'); assert.equal(out[0].languages.length, 7);
assert.equal(out[1].ok, true); assert.equal(out[1].id, 2, 'ids are echoed');
const js = jsLanguages.predict({profile: 'rust', prefix: 'fnm', before: '', limit: 3, dialect: {edition: '2024'}});
assert.equal(out[1].candidates[0].id, js[0].id, 'same first candidate as the JavaScript engine');
assert.equal(out[1].candidates[0].text, js[0].text);
assert.deepEqual([out[2].ok, out[2].hex], [true, '48 89 D8']);
assert.deepEqual([out[3].ok, out[3].code], [false, 'BYTE_ENCODING_UNRESOLVED']);
assert.equal(out[4].ok, true); assert.equal(out[4].result.findings[0].kind, 'credential-assignment');
assert.ok(!run.stdout.includes('mock-key-test-123'), 'the scanner must never echo a secret value');
assert.deepEqual([out[5].ok, out[5].error], [false, 'UNKNOWN_OPERATION']);
assert.deepEqual([out[6].ok, out[6].error], [false, 'INVALID_JSON']);

(async () => {
  const core = new CoreProcess(exe, {timeoutMs: 5000});
  try {
    const weak = await core.request({op: 'session.open', locale: 'en-US', entropy: '00'.repeat(32), settings: {}});
    assert.deepEqual([weak.ok, weak.error, weak.field], [false, 'INVALID_REQUEST', 'entropy'], 'trivial entropy must be rejected');

    const opened = await core.request({op: 'session.open', locale: 'en-US', entropy: crypto.randomBytes(32).toString('hex'), settings: {}});
    assert.equal(opened.ok, true, 'session.open succeeds');
    assert.match(opened.session, /^[0-9a-f]{32}$/);
    const session = opened.session;

    // Shared monotonic redaction + restore + release
    const s1 = 'sk-smoke0123456789abcdef0123456789';
    const s2 = 'sk-smoke9876543210fedcba9876543210';
    const r1 = await core.request({op: 'privacy.redact', session, text: `let a = "${s1}";`});
    const r2 = await core.request({op: 'privacy.redact', session, text: `let b = "${s2}";`, redaction: r1.redaction});
    assert.equal(r1.ok, true); assert.equal(r2.ok, true);
    const m1 = /PIME_REDACTED_(\d+)/.exec(r1.text);
    const m2 = /PIME_REDACTED_(\d+)/.exec(r2.text);
    assert.ok(m1 && m2, 'both secrets must be replaced with PIME_REDACTED_n markers');
    assert.ok(Number(m2[1]) > Number(m1[1]), `redaction indices must increase monotonically (${m1[0]} -> ${m2[0]})`);
    const restored = await core.request({op: 'privacy.restore', session, redaction: r1.redaction, text: `${r1.text}\n${r2.text}`});
    assert.equal(restored.ok, true);
    assert.equal(restored.unresolved, 0);
    assert.ok(restored.text.includes(s1) && restored.text.includes(s2));
    assert.equal((await core.request({op: 'privacy.release', session, redaction: r1.redaction})).ok, true);

    // Snapshot + edit proposal lifecycle
    const baseline = 'fn a() {}\nfn b() {}\n';
    const snap = await core.request({
      op: 'ctx.snapshot', session, uri: 'file:///smoke/a.rs', version: 1, text: baseline,
      languageId: 'rust', selection: {start: {line: 0, character: 0}, end: {line: 0, character: 0}},
      isDirty: true, fileName: 'a.rs'
    });
    assert.equal(snap.ok, true);
    const prop = await core.request({
      op: 'edit.propose', session, snapshot_id: snap.snapshot.snapshot_id,
      proposed_text: 'fn a() { 1 }\nfn b() {}\n', language: 'rust', dialect: {}
    });
    assert.equal(prop.ok, true);
    assert.equal(prop.hunks.length, 1);
    assert.equal((await core.request({op: 'ctx.release', session, snapshot_id: snap.snapshot.snapshot_id})).ok, true);

    // 7-language code-input smoke parity check
    for (const [language, prefix, dialect] of [
      ['rust', 'fnm', {}], ['python', 'def', {}], ['typescript', 'fn', {mode: 'ts'}],
      ['powershell', 'fn', {version: '7'}], ['c', 'main', {std: 'c11'}], ['assembly', 'mov', {}], ['machine-code', 'mov', {}]
    ]) {
      const rustOut = await core.request({op: 'predict', language, prefix, before: '', after: '', dialect, limit: 3});
      const jsOut = jsLanguages.predict({profile: language, prefix, before: '', dialect, limit: 3});
      assert.equal(rustOut.ok, true, `${language} predict ok`);
      assert.equal(rustOut.candidates[0]?.id, jsOut[0]?.id, `${language} parity`);
    }
    console.log(`core-binary-smoke: all checks passed (${exe})`);
  } finally {
    core.stop();
  }
})().catch(err => {
  console.error(err && err.stack || err);
  process.exit(1);
});
