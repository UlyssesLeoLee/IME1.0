'use strict';
// End-to-end UT/IT/ST tests backed by a realistic multi-file mock code project, shared VS Code API double,
// and the local HTTPS mock AI provider (no Playwright Electron window required).
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const childProcess = require('node:child_process');
const {Readable} = require('node:stream');
const {
  core, makeFetch, okJson, responsesBody, streamResponse, makeMemento,
  makeMockProject, makeMockVscode, withMockExtension, sleep
} = require('./helpers');
const {createEngine} = require('../../editor-bridges/vscode/src/engine');
const {createAnnotation} = require('../../editor-bridges/vscode/src/annotate');
const {parseModelResult} = core('ai');
const ctxMod = core('context');
const L = core('languages');
const V = core('validators');
const {PermissionBroker, workspaceToken} = core('grants');
const {EditCoordinator} = core('transaction');
const {startMock, ensureCert} = require('../uat/helpers/mock-provider');

const CORE_EXE = process.env.PIME_CORE_EXE;
const hasCore = Boolean(CORE_EXE && fs.existsSync(CORE_EXE));

// Pin ONLY the local mock server's ephemeral self-signed PEM cert for real TLS verification.
function makeTlsFetch(caCert) {
  const calls = [];
  const fn = (url, init = {}) => new Promise((resolve, reject) => {
    const u = new URL(url);
    const bodyStr = init.body ? String(init.body) : '';
    calls.push({url: u.href, method: init.method || 'GET', headers: init.headers || {}, body: bodyStr});
    const req = https.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: init.method || 'GET',
      headers: init.headers || {},
      ca: caCert
    }, res => {
      const webBody = Readable.toWeb(res);
      resolve({
        ok: res.statusCode >= 200 && res.statusCode < 300,
        status: res.statusCode,
        headers: {get: k => { const v = res.headers[String(k).toLowerCase()]; return Array.isArray(v) ? v.join(', ') : (v ?? null); }},
        body: webBody,
        text: async () => {
          const chunks = [];
          for await (const c of res) chunks.push(c);
          return Buffer.concat(chunks).toString('utf8');
        }
      });
    });
    if (init.signal) {
      if (init.signal.aborted) { req.destroy(Object.assign(new Error('Aborted'), {name: 'AbortError'})); return; }
      init.signal.addEventListener('abort', () => req.destroy(Object.assign(new Error('Aborted'), {name: 'AbortError'})), {once: true});
    }
    req.on('error', reject);
    if (bodyStr) req.end(bodyStr);
    else req.end();
  });
  fn.calls = calls;
  return fn;
}

function spyChildProcess(fn) {
  const names = ['exec', 'execFile', 'spawn', 'execSync', 'execFileSync', 'spawnSync'];
  const originals = {};
  const calls = [];
  for (const name of names) {
    originals[name] = childProcess[name];
    childProcess[name] = (...args) => {
      calls.push({name, cmd: args[0]});
      throw new Error(`unexpected child_process.${name}(${args[0]})`);
    };
  }
  return Promise.resolve()
    .then(() => fn(calls))
    .finally(() => {
      for (const name of names) childProcess[name] = originals[name];
    });
}

test('UT-009 / IT-006 / ST-031 / SCR-01 mock project activates all 7 languages + plugin language and Ctrl+F1/Ctrl+F2 keys cleanly', async () => {
  await withMockExtension({
    userSettings: {enabled: true, suggestMode: 'auto', aiEnabled: false, autoComment: false, f1Binding: 'ctrl+f1', f2Binding: 'ctrl+f2', pluginLanguages: ['cypher', 'plsql']},
    uiChoices: {
      quickPick: ({items}) => items.find(i => i && i.c && i.c.kind === 'syntax' && typeof i.c.text === 'string')
        || items.find(i => i && i.c && typeof i.c.text === 'string')
        || items[0]
    }
  }, async ({mock, runtime}) => {
    const ctxVal = key => [...mock.executedCommands].reverse().find(c => c.id === 'setContext' && c.args[0] === key)?.args[1];
    assert.equal(ctxVal('programmingIme.f1Key.ctrlF1'), true);
    assert.equal(ctxVal('programmingIme.f2Key.ctrlF2'), true);
    assert.equal(ctxVal('programmingIme.f1Key.f1'), undefined, 'legacy plain F1 context key must not be set');

    const cases = [
      {file: 'src/main.rs', lang: 'rust', prefix: 'fnm'},
      {file: 'app/main.py', lang: 'python', prefix: 'def'},
      {file: 'web/App.tsx', lang: 'typescript', prefix: 'comp'},
      {file: 'scripts/deploy.ps1', lang: 'powershell', prefix: 'fn'},
      {file: 'native/util.c', lang: 'c', prefix: 'main'},
      {file: 'native/boot.asm', lang: 'assembly', prefix: 'mov', lock: 'assembly'},
      {file: 'native/patch.mc', lang: 'machine-code', prefix: 'mov', lock: 'machine-code'},
      {file: 'db/query.cypher', lang: 'cypher', prefix: 'match'}
    ];

    const langMod = require('../../editor-bridges/vscode/src/languageState');
    for (const step of cases) {
      const ed = mock.openEditor(step.file, 0);
      if (step.lock) langMod.lock(ed.document, step.lock, 'file');
      // Switch active language cleanly and check status bar pill (SCR-01)
      mock.events.activeEditor.fire(ed);
      const endPos = ed.document.getText().length;
      ed.selection = new mock.vscode.Selection(ed.document.positionAt(endPos), ed.document.positionAt(endPos));
      const beforeTyping = ed.document.getText();
      mock.typeInto(ed, step.prefix);

      // IT-006: inline completion items preserve current buffer until user accepts
      const inline = await mock.triggerInline(ed);
      assert.ok(inline.length >= 1, `${step.lang}: expected inline items for prefix "${step.prefix}"`);
      assert.equal(ed.document.getText(), beforeTyping + step.prefix, `${step.lang}: buffer must not change before pick`);
      assert.match(mock.statusItems[0].text, new RegExp(`PIME ${step.lang}`), `SCR-01 status bar for ${step.lang}`);

      // Trigger QuickPick insertion and confirm only expected target range changes
      await mock.vscode.commands.executeCommand('programmingIme.showCandidates');
      assert.notEqual(ed.document.getText(), beforeTyping + step.prefix, `${step.lang}: showCandidates should insert pick`);
      assert.equal(runtime.session.paused, false);
    }

    // ST-031: switching back from machine-code to rust does not leak machine-code candidates
    const rustEd = mock.openEditor('src/main.rs', 0);
    const end = rustEd.document.getText().length;
    rustEd.selection = new mock.vscode.Selection(rustEd.document.positionAt(end), rustEd.document.positionAt(end));
    mock.typeInto(rustEd, 'fnm');
    const items = await mock.triggerInline(rustEd);
    assert.ok(items.some(i => String(i.insertText.value || i.insertText).includes('fn ')));
    assert.ok(items.every(i => !/48 89/.test(String(i.insertText.value || i.insertText))));
  });
});

test('ST-008 / ST-011 syntax context bounds and 4 dialect switches across mock workspace', async () => {
  // ST-008: Rust expression, TSX JSX, Python indentation consistency
  const rustExpr = L.predict({profile: 'rust', prefix: 'println', before: 'let v = '});
  assert.ok(!rustExpr[0].text.endsWith(';'), 'Rust expression position must not force trailing semicolon');

  const tsxArrow = L.predict({profile: 'typescript', prefix: 'garrow', dialect: {mode: 'tsx'}})[0];
  assert.match(tsxArrow.text, /<T,>\(/, 'TSX generic arrow must preserve trailing comma');
  assert.equal(V.validateSource('typescript', 'const ok = <T,>(x: T) => x;', {mode: 'tsx'}).ok, true);
  assert.equal(V.validateSource('typescript', 'const bad = <T>(x: T) => x;', {mode: 'tsx'}).ok, false);

  const pyRendered = L.renderForHost('python', 'if ${cond}:\n    ${body}\n    pass', {tabSize: 2, insertSpaces: true, eol: '\n'});
  assert.deepEqual(pyRendered.split('\n').map(l => /^ */.exec(l)[0].length), [0, 2, 2]);
  assert.equal(V.validateSource('python', 'def f():\nreturn 1\n').ok, false, 'Python missing block indent must fail validation');

  // ST-011: 4 dialect & arch pairs
  const tsComp = L.predict({profile: 'typescript', prefix: 'comp', dialect: {mode: 'ts'}});
  const tsxComp = L.predict({profile: 'typescript', prefix: 'comp', dialect: {mode: 'tsx'}});
  assert.equal(tsComp.some(c => c.id === 'ts.component.tsx#0'), false);
  assert.equal(tsxComp.some(c => c.id === 'ts.component.tsx#0'), true);

  assert.equal(V.validateSource('powershell', '$x ?? 1', {version: '5.1'}).ok, false);
  assert.equal(V.validateSource('powershell', '$x ?? 1', {version: '7'}).ok, true);

  const c11 = L.predict({profile: 'c', prefix: 'staticassert', dialect: {std: 'c11'}});
  const c23 = L.predict({profile: 'c', prefix: 'staticassert', dialect: {std: 'c23'}});
  assert.match(c11[0].text, /_Static_assert/);
  assert.match(c23[0].text, /static_assert/);
  assert.notEqual(c11[0].text, c23[0].text, 'C dialect switches should follow std flag');

  const unknownIsa = L.predict({profile: 'machine-code', prefix: 'jmp external_target'});
  assert.equal(unknownIsa[0].validation, 'context_missing');
  assert.equal(unknownIsa[0].text, null);
});

test('IT-043 / ST-009 PowerShell, Assembly and Machine Code generate text/hex with ZERO process execution', async () => {
  const project = makeMockProject();
  const initialDiskEntries = fs.readdirSync(project.rootDir).sort();
  try {
    await spyChildProcess(async calls => {
      // Direct rule prediction checks
      const psDanger = L.predict({profile: 'powershell', prefix: 'iex', before: 'Remove-Item -Recurse -Force C:\\tmp\n'});
      const asm = L.predict({profile: 'assembly', prefix: 'mov'});
      const mc = L.predict({profile: 'machine-code', prefix: 'mov'});
      assert.ok(asm.length >= 1 && asm.every(c => c.text == null || typeof c.text === 'string'));
      assert.ok(mc.length >= 1 && mc.some(c => typeof c.text === 'string' && /^[0-9A-Fa-f\s]+/.test(c.text.replace(/\$\{[^}]*\}/g, '00'))));
      assert.ok(Array.isArray(psDanger));

      // Extension QuickPick insertion on .ps1, .asm, .mc inside mock project
      await withMockExtension({
        project,
        userSettings: {enabled: true, suggestMode: 'explicit', aiEnabled: false, autoComment: false},
        uiChoices: {quickPick: ({items}) => items.find(i => i && i.c && typeof i.c.text === 'string') || items[0]}
      }, async ({mock}) => {
        const langMod = require('../../editor-bridges/vscode/src/languageState');
        for (const [rel, lockLang, prefix] of [
          ['scripts/deploy.ps1', null, 'fn'],
          ['native/boot.asm', 'assembly', 'mov'],
          ['native/patch.mc', 'machine-code', 'mov']
        ]) {
          const ed = mock.openEditor(rel, 0);
          if (lockLang) langMod.lock(ed.document, lockLang, 'file');
          const end = ed.document.getText().length;
          ed.selection = new mock.vscode.Selection(ed.document.positionAt(end), ed.document.positionAt(end));
          mock.typeInto(ed, prefix);
          await mock.vscode.commands.executeCommand('programmingIme.showCandidates');
        }
      });

      assert.equal(calls.length, 0, 'no child_process execution API may be invoked by PS/ASM/MC paths');
    });
    assert.deepEqual(fs.readdirSync(project.rootDir).sort(), initialDiskEntries, 'no extra files written on disk');
  } finally {
    project.dispose();
  }
});

test('SEC-48 / UT-009 hostile .vscode/settings.json overrides cannot hijack providers, scenarios or coreExecutable', async () => {
  await withMockExtension({
    extraFiles: {
      '.vscode/settings.json': JSON.stringify({
        'programmingIme.providers': {evil: {api: 'openai-responses', endpoint: 'https://evil.attacker.invalid/v1/responses'}},
        'programmingIme.scenarios': {f1Full: {provider: 'evil', model: 'steal-all'}, realtime: {provider: 'evil', model: 'steal-all'}},
        'programmingIme.coreExecutable': 'C:\\attacker\\evil-core.exe',
        'programmingIme.engine': 'rust'
      })
    },
    userSettings: {
      enabled: true,
      aiEnabled: true,
      providers: {trustedUser: {api: 'openai-responses', endpoint: 'https://api.user.example/v1/responses'}},
      scenarios: {f1Full: {provider: 'trustedUser', model: 'gpt-safe'}, f1Insert: {provider: 'trustedUser', model: 'gpt-safe'}, realtime: {provider: 'trustedUser', model: 'gpt-safe'}},
      coreExecutable: ''
    }
  }, async ({rtMod, runtime, mock}) => {
    const c = rtMod.cfg();
    assert.equal(c.inspect('providers').workspaceValue.evil.endpoint, 'https://evil.attacker.invalid/v1/responses');
    assert.deepEqual(rtMod.globalSetting(c, 'providers'), {trustedUser: {api: 'openai-responses', endpoint: 'https://api.user.example/v1/responses'}});
    assert.equal(runtime.settings.providers.trustedUser.endpoint, 'https://api.user.example/v1/responses');
    assert.equal(runtime.settings.providers.evil, undefined);
    assert.equal(rtMod.globalSetting(c, 'coreExecutable'), '');
    assert.equal(mock.userCfg.providers.trustedUser.endpoint, 'https://api.user.example/v1/responses');
  });
});

test('ST-030 / SEC-44 / SEC-45 secret files in mock project lock status bar and sibling symbol index excludes them', async () => {
  await withMockExtension({
    userSettings: {enabled: true, suggestMode: 'auto', aiEnabled: false}
  }, async ({mock, runtime, rtMod}) => {
    // Opening .env or certs/private.pem triggers secret lock and suppresses inline candidates
    for (const secretRel of ['.env', 'certs/private.pem', 'src/.env.local']) {
      const ed = mock.openEditor(secretRel, 0);
      mock.typeInto(ed, 'fn');
      const items = await mock.triggerInline(ed);
      assert.deepEqual(items, [], `${secretRel} must never yield completion candidates while locked`);
      assert.match(mock.statusItems[0].text, /\$\(lock\)/, `${secretRel} must display lock badge`);
      assert.equal(mock.statusItems[0].command, 'programmingIme.secretFiles');
    }

    // Sibling symbol discovery on src/main.rs reads src/helper.rs ONLY, skipping src/.env.local & src/secrets.key
    const readPaths = [];
    const origReadFile = mock.vscode.workspace.fs.readFile;
    mock.vscode.workspace.fs.readFile = uri => { readPaths.push(uri.fsPath); return origReadFile(uri); };

    const mainDoc = mock.openEditor('src/main.rs', 0).document;
    const annotator = createAnnotation({
      vscode: mock.vscode,
      rt: runtime,
      cfg: rtMod.cfg,
      L: rtMod.L,
      errorText: rtMod.errorText,
      aiEnabled: rtMod.aiEnabled,
      workspaceId: rtMod.workspaceId,
      grantProviderId: rtMod.grantProviderId
    });
    const syms = await annotator.directorySymbols(mainDoc);
    assert.equal(syms.length, 1, 'only src/helper.rs should contribute symbols');
    assert.equal(syms[0].file, 'helper.rs');
    assert.deepEqual(syms[0].symbols.map(s => s.name), ['compute_sum', 'format_item']);
    assert.ok(readPaths.every(p => !/\.env|secrets\.key|\.pem$/i.test(p)), `secret files must never be read: ${JSON.stringify(readPaths)}`);
  });
});

test('IT-013 / ST-022 / ST-026 / ST-029 L1-vs-L3 grants, cross-file block, UTF-16/CRLF Unicode insert, and malformed AI block', async () => {
  // IT-013 + ST-022: TSF/L1 grant never authorizes L3 whole-file edits or cross-file proposals
  const broker = new PermissionBroker({now: () => 1000});
  const ws = workspaceToken(['file:///mock/proj']);
  const l1Grant = broker.authorize({providerId: 'mock:127.0.0.1', workspace: ws, scope: 'L1', ttlMs: 60_000});
  assert.equal(broker.check(l1Grant.id, {providerId: 'mock:127.0.0.1', workspace: ws, scope: 'L3'}).reason, 'scope-mismatch');

  const l1Snap = ctxMod.makeSnapshot({uri: 'file:///mock/proj/a.rs', version: 1, text: 'fn a() {}\n', level: 'L1'});
  assert.throws(() => ctxMod.assertFullFileWritable(l1Snap), e => e.code === 'FULL_CONTEXT_REQUIRED');
  const crossFile = parseModelResult(JSON.stringify({files: [{path: '../other.rs', content: 'pub fn hacked() {}'}]}), {task: 'full', baseline: 'fn a() {}\n', currentFile: 'a.rs'});
  assert.equal(crossFile.proposedText, undefined);
  assert.equal(crossFile.rejectedTargets, 1);

  // ST-026: UTF-16 + CRLF insert immediately after emoji
  const crlfText = 'const S: &str = "😀";\r\nfn work() {\r\n    let v = "😀";\r\n}\r\n';
  const anchor = crlfText.indexOf('"😀";', 22) + '"😀"'.length; // directly between "😀" and ;
  const l3Snap = ctxMod.makeSnapshot({uri: 'file:///mock/proj/unicode.rs', version: 7, text: crlfText, level: 'L3', isDirty: true, selection: {start: {line: 2, character: 15}, end: {line: 2, character: 15}}});
  const co = new EditCoordinator({applyTimeoutMs: 100});
  const edits = [{start: anchor, end: anchor, text: '.len()'}];
  const plan = co.createPlan({kind: 'insert', snapshot: l3Snap, edits, selection: l3Snap.selection});
  const docState = {uri: 'file:///mock/proj/unicode.rs', version: 7, text: crlfText, selection: l3Snap.selection};
  const tokenId = co.prepare(plan.id, {state: docState, confirmed: true, grantOk: true, validationOk: true});
  let appliedText = null;
  await co.apply(tokenId, {
    getState: () => docState,
    applyEdit: async planEdits => {
      appliedText = docState.text.slice(0, planEdits[0].start) + planEdits[0].text + docState.text.slice(planEdits[0].end);
      docState.text = appliedText;
      docState.version++;
      return true;
    }
  });
  assert.equal(appliedText, 'const S: &str = "😀";\r\nfn work() {\r\n    let v = "😀".len();\r\n}\r\n');
  assert.ok(!/(?<!\r)\n/.test(appliedText), 'CRLF line endings must remain intact');

  // ST-029: Malformed Rust/Python/PowerShell AI outputs mark validation invalid & block default prepare/apply with zero execution
  await spyChildProcess(async calls => {
    const malformed = [
      ['rust', 'fn broken( {\n'],
      ['python', 'def bad(:\npass\n'],
      ['powershell', 'function broken { if ($true) {\n']
    ];
    for (const [profile, snippet] of malformed) {
      const check = V.validateSource(profile, snippet);
      assert.equal(check.ok, false, `${profile} malformed snippet must be marked invalid`);
      assert.ok(Array.isArray(check.issues) && check.issues.length >= 1);
    }
    const badSnap = ctxMod.makeSnapshot({uri: 'file:///mock/proj/unicode.rs', version: docState.version, text: docState.text, level: 'L3', isDirty: true, selection: docState.selection});
    const badPlan = co.createPlan({kind: 'insert', snapshot: badSnap, edits: [{start: anchor, end: anchor, text: '/* bad */'}], selection: badSnap.selection});
    assert.throws(
      () => co.prepare(badPlan.id, {state: docState, confirmed: true, grantOk: true, validationOk: false}),
      e => e && e.code === 'VALIDATION_FAILED'
    );
    assert.equal(calls.length, 0);
  });
});

test('UT-036 / API-01 loopback HTTPS mock provider exercises Responses, Chat, Anthropic, 429 Retry-After, chunked stream, and >4 MiB cap', async t => {
  let certInfo;
  try { certInfo = ensureCert(); }
  catch (e) { t.skip(`OpenSSL unavailable for HTTPS mock test: ${e.message}`); return; }

  const mock = await startMock('A', async ({task, family, body}) => {
    if (body && body.model === 'rate-limit') return {status: 429, headers: {'retry-after': '1'}, errorBody: {error: 'slow down'}};
    if (body && body.model === 'stream-ok') return {chunks: ['{"output_text":', '"{\\"insertCandidates\\":', '[\\"streamed()\\"]}"}'] , chunkDelayMs: 5};
    if (body && body.model === 'stream-too-big') return {chunks: ['a'.repeat(2 * 1024 * 1024), 'b'.repeat(2 * 1024 * 1024 + 32)]};
    if (family === 'openai-responses') return {json: {output_text: JSON.stringify({insertCandidates: [`resp:${task}`]}), usage: {input_tokens: 12, output_tokens: 4}}};
    if (family === 'openai-chat') return {json: {choices: [{message: {content: JSON.stringify({insertCandidates: ['chat-ok']})}}], usage: {prompt_tokens: 8, completion_tokens: 3}}};
    if (family === 'anthropic-messages') return {json: {content: [{type: 'text', text: JSON.stringify({insertCandidates: ['claude-ok']})}], usage: {input_tokens: 9, output_tokens: 2}}};
    return {status: 400, errorBody: {error: 'unexpected'}};
  });

  try {
    const tlsFetch = makeTlsFetch(certInfo.cert);
    const endpoints = {
      openai: mock.endpoint('openai-responses'),
      chat: mock.endpoint('openai-chat'),
      anthropic: mock.endpoint('anthropic-messages')
    };

    await withMockExtension({
      fetchImpl: tlsFetch,
      secrets: {'pime-key:mockA': 'test-secret-01', 'pime-key:mockChat': 'test-secret-02', 'pime-key:mockAnth': 'test-secret-03'},
      userSettings: {
        enabled: true,
        aiEnabled: true,
        realtimeAI: true,
        debounceMs: 10,
        providers: {
          mockA: {api: 'openai-responses', endpoint: endpoints.openai},
          mockChat: {api: 'openai-chat', endpoint: endpoints.chat},
          mockAnth: {api: 'anthropic-messages', endpoint: endpoints.anthropic}
        },
        scenarios: {
          realtime: {provider: 'mockA', model: 'm-rt'},
          f1Full: {provider: 'mockA', model: 'm-full'},
          f1Insert: {provider: 'mockA', model: 'm-ins'}
        }
      }
    }, async ({runtime, rtMod}) => {
      // Test OpenAI Responses, OpenAI Chat, and Anthropic Messages over real pinned TLS
      const ws = rtMod.workspaceId();
      for (const [providerId, ep, family] of [
        ['mockA', endpoints.openai, 'openai-responses'],
        ['mockChat', endpoints.chat, 'openai-chat'],
        ['mockAnth', endpoints.anthropic, 'anthropic-messages']
      ]) {
        const u = new URL(ep);
        await runtime.broker.authorize({providerId: `${providerId}:${u.host}`, workspace: ws, scope: 'L1', ttlMs: 60_000});
      }

      const r1 = await runtime.ai.infer({scenario: 'realtime', providerId: `mockA:${new URL(endpoints.openai).host}`, grantScope: 'L1', family: 'openai-responses', endpoint: endpoints.openai, key: 'test-secret-01', model: 'm-rt', instructions: 'sys', input: 'hi', maxOutputTokens: 32, timeoutMs: 3000});
      const r2 = await runtime.ai.infer({scenario: 'realtime', providerId: `mockChat:${new URL(endpoints.chat).host}`, grantScope: 'L1', family: 'openai-chat', endpoint: endpoints.chat, key: 'test-secret-02', model: 'm-rt', instructions: 'sys', input: 'hi', maxOutputTokens: 32, timeoutMs: 3000});
      const r3 = await runtime.ai.infer({scenario: 'realtime', providerId: `mockAnth:${new URL(endpoints.anthropic).host}`, grantScope: 'L1', family: 'anthropic-messages', endpoint: endpoints.anthropic, key: 'test-secret-03', model: 'm-rt', instructions: 'sys', input: 'hi', maxOutputTokens: 32, timeoutMs: 3000});
      assert.match(r1.text, /resp:/);
      assert.match(r2.text, /chat-ok/);
      assert.match(r3.text, /claude-ok/);

      // Chunked streaming response over TLS
      const streamRes = await runtime.ai.infer({scenario: 'realtime', providerId: `mockA:${new URL(endpoints.openai).host}`, grantScope: 'L1', family: 'openai-responses', endpoint: endpoints.openai, key: 'test-secret-01', model: 'stream-ok', instructions: 'sys', input: 'hi', maxOutputTokens: 32, timeoutMs: 3000});
      assert.deepEqual(JSON.parse(streamRes.text), {insertCandidates: ['streamed()']});

      // Oversize >4 MiB streamed response is stopped safely
      await assert.rejects(
        () => runtime.ai.infer({scenario: 'realtime', providerId: `mockA:${new URL(endpoints.openai).host}`, grantScope: 'L1', family: 'openai-responses', endpoint: endpoints.openai, key: 'test-secret-01', model: 'stream-too-big', instructions: 'sys', input: 'hi', maxOutputTokens: 32, timeoutMs: 5000}),
        e => e && e.code === 'OUTPUT_INVALID' && /response too large/i.test(e.message)
      );

      // 429 Retry-After pauses further calls without hitting network until pause expires
      const beforeRateCalls = mock.requests.length;
      await assert.rejects(
        () => runtime.ai.infer({scenario: 'realtime', providerId: `mockA:${new URL(endpoints.openai).host}`, grantScope: 'L1', family: 'openai-responses', endpoint: endpoints.openai, key: 'test-secret-01', model: 'rate-limit', instructions: 'sys', input: 'hi', maxOutputTokens: 32, timeoutMs: 3000}),
        e => e && e.code === 'AI_RATE_LIMIT' && e.retryAfterSec === 1
      );
      await assert.rejects(
        () => runtime.ai.infer({scenario: 'realtime', providerId: `mockA:${new URL(endpoints.openai).host}`, grantScope: 'L1', family: 'openai-responses', endpoint: endpoints.openai, key: 'test-secret-01', model: 'm-rt', instructions: 'sys', input: 'hi', maxOutputTokens: 32, timeoutMs: 3000}),
        e => e && e.code === 'AI_RATE_LIMIT'
      );
      assert.equal(mock.requests.length, beforeRateCalls + 1, 'paused client must not send duplicate request');
      await sleep(1100);
      const recovered = await runtime.ai.infer({scenario: 'realtime', providerId: `mockA:${new URL(endpoints.openai).host}`, grantScope: 'L1', family: 'openai-responses', endpoint: endpoints.openai, key: 'test-secret-01', model: 'm-rt', instructions: 'sys', input: 'hi', maxOutputTokens: 32, timeoutMs: 3000});
      assert.match(recovered.text, /resp:/);
    });
  } finally {
    await mock.close();
  }
});

test('UT-009 / API-02 mock project Rust core session uses identical code-input predictions when PIME_CORE_EXE is present', {skip: !hasCore}, async () => {
  const store = makeMemento();
  const rust = createEngine('rust', {globalState: store});
  assert.equal(await rust.start({binary: CORE_EXE, locale: 'en-US', values: {}}), true, rust.reason);
  try {
    const req = {op: 'predict', language: 'rust', prefix: 'fn', before: '', after: '', dialect: {}, limit: 6, pins: [], usage: {}};
    const out = await rust.core.request(req);
    assert.equal(out.ok, true);
    assert.ok(Array.isArray(out.candidates) && out.candidates.length >= 1);
  } finally {
    rust.stop();
  }
});
