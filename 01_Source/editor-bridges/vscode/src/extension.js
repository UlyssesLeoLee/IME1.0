'use strict';
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const {rt, cfg, globalSetting, L, errorText, enabled, aiEnabled, workspaceId, refreshSettings, grantProviderId, init} = require('./runtime');
const lang = require('./languageState');
const f1 = require('./f1');
const f2 = require('./f2');
const languages = require('./core/languages');
const taseCandidates = require('./core/candidates');
const aiMod = require('./core/ai');
const settingsMod = require('./core/settings');
const {fail, codeOf} = require('./core/errors');
const {sha256} = require('./core/context');
const {statusModel} = require('./core/uimodel');
const {annotateInsertion} = require('./annotate');
const fileGate = require('./filegate').get(); // the one secret-file gate: no document is read before it says yes (docs/SECRET_FILES.md)

const status = {lang: null, ai: null};
let lastScheduled = null;
let engineNotified = false;

// ------------------------------------------------------------------ status bar (SCR-01: language + AI state + usage entry)
function updateStatus() {
  if (!status.lang) return;
  const editor = vscode.window.activeTextEditor;
  const info = editor ? lang.infoFor(editor.document) : null; // a secret-class file that is not allowed is detected from its name only
  // the texts come from one pure function (core/uimodel.js); the redraw is synchronous, so it stays on the JS side for both engines
  const m = statusModel(rt.locale, {
    coreDown: cfg().get('enabled') === true && !rt.engine.available(), // Rust engine without a core: IME features are off
    reason: rt.engine.reason, enabled: enabled(), info, sessionLanguage: rt.session.language, paused: rt.session.paused,
    aiEnabled: aiEnabled(), scenario: safeScenario('realtime'), budget: rt.budget.snapshot()
  });
  const lock = editor ? fileGate.lockInfo(editor.document) : null; // the active file is secret-class and not allowed: say so, and click = allow / manage
  if (lock) {
    status.lang.text = `$(lock) PIME ${L('sec.status.text')}`; status.lang.tooltip = L('sec.status.tooltip', lock.label); status.lang.command = 'programmingIme.secretFiles';
  } else { status.lang.text = m.lang.text; status.lang.tooltip = m.lang.tooltip; status.lang.command = 'programmingIme.chooseLanguage'; }
  status.ai.text = m.ai.text; status.ai.tooltip = m.ai.tooltip;
  status.lang.show(); status.ai.show();
}
function safeScenario(name) { try { return settingsMod.resolveScenario(rt.settings, name); } catch { return null; } }
async function updateContextKeys() {
  const on = enabled();
  const editor = vscode.window.activeTextEditor;
  const excluded = editor ? (cfg().get('f1ExcludedLanguages') || []).includes(editor.document.languageId) : false;
  const binding = cfg().get('f1Binding');
  await vscode.commands.executeCommand('setContext', 'programmingIme.enabled', on);
  await vscode.commands.executeCommand('setContext', 'programmingIme.f1Key.ctrlF1', on && binding === 'ctrl+f1' && !excluded);
  await vscode.commands.executeCommand('setContext', 'programmingIme.f1Key.ctrlShiftF1', on && binding === 'ctrl+shift+f1' && !excluded);
  const f2Excluded = editor ? (cfg().get('f2ExcludedLanguages') || []).includes(editor.document.languageId) : false;
  const f2Keys = f2.contextKeys({enabled: on, binding: cfg().get('f2Binding'), excluded: f2Excluded});
  await vscode.commands.executeCommand('setContext', 'programmingIme.f2Key.ctrlF2', f2Keys.ctrlF2);
  await vscode.commands.executeCommand('setContext', 'programmingIme.f2Key.ctrlShiftF2', f2Keys.ctrlShiftF2);
}

// ------------------------------------------------------------------ local candidates (JS engine; optional Rust core)
const toRange = (position, prefix) => new vscode.Range(position.line, position.character - prefix.length, position.line, position.character);

// ------------------------------------------------------------------ the rules of the input method (tase-ime-core)
// The window and the AI path of the bridge follow the same privacy policy and the same order as the input method
// itself: the rules live in the Rust core (01_Source/crates/tase-ime-core) and the JavaScript mirror
// (core/candidates.js) is held against it by the shared fixture (tests/fixtures/tase-ranking-cases.json).
// The context of VS Code is always an editor context - a secret-class file is refused by the file gate before
// anything is read - so it is a code context when the host names a language and a plain text context otherwise.
// The generation is the version of the document: it changes with the document, so the candidates of an older focus
// are stale (DD-IME 20.2).
function taseContext(info, generation) {
  const language = info && info.language ? info.language : null;
  const kind = language && language !== 'unknown' ? 'code' : 'plain_text';
  return taseCandidates.makeContext({
    kind, language_hint: language,
    focus_context_generation: generation === undefined ? rt.session.documentEpoch : generation
  });
}
// The two permissions of the policy are the consent the bridge already has: the user turned the AI on and the
// realtime suggestions on. The other checks (the provider grant, the model, the trust of the workspace) stay where
// they are.
function tasePolicy() {
  const allowed = aiEnabled() && cfg().get('realtimeAI') === true;
  return taseCandidates.makePrivacyPolicy({allow_excerpt_in_code_context: allowed, allow_agent_orchestration: allowed});
}
function usageMap() { return new Map(Object.entries(rt.ctx.globalState.get('pime.usage') || {})); }
function bumpUsage(id) {
  const u = rt.ctx.globalState.get('pime.usage') || {};
  u[id] = (u[id] || 0) + 1;
  rt.ctx.globalState.update('pime.usage', u); // counts per candidate id only - never the inserted code
}
async function localCandidates(doc, position, info) {
  const linePrefix = doc.lineAt(position.line).text.slice(0, position.character);
  const prefix = languages.extractPrefix(info.language, linePrefix);
  if (!prefix) return {prefix, range: toRange(position, ''), candidates: []};
  const offset = doc.offsetAt(position);
  const before = doc.getText(new vscode.Range(doc.positionAt(Math.max(0, offset - 6000)), position));
  const beforePrefix = before.slice(0, before.length - prefix.length);
  const after = doc.getText(new vscode.Range(position, doc.positionAt(Math.min(doc.getText().length, offset + 2000))));
  const limit = cfg().get('maxVisibleCandidates') || 6;
  const request = {profile: info.language, prefix, before: beforePrefix, after, dialect: info.dialect, limit, pins: new Set(cfg().get('pinnedCandidates') || []), usage: usageMap()};
  const client = rt.engine.predictClient();
  if (client) {
    try {
      const out = await client.request({op: 'predict', language: info.language, prefix, before: beforePrefix, after, dialect: info.dialect, limit, pins: [...request.pins], usage: Object.fromEntries(request.usage)}, {timeoutMs: rt.engine.predictTimeoutMs});
      if (out.ok && Array.isArray(out.candidates)) return {prefix, range: toRange(position, prefix), candidates: out.candidates};
      throw new Error('CORE_BAD_REPLY');
    } catch { rt.supervisor.reportFailure(); /* Direct fallback: the JS engine below always works */ }
  }
  // the Rust engine never falls back to the JS implementation: no candidates for this keystroke (a dead core is reported by the engine)
  if (!rt.engine.fallbackAllowed) return {prefix, range: toRange(position, ''), candidates: []};
  return {prefix, range: toRange(position, prefix), candidates: languages.predict(request)};
}
const snippetFor = c => new vscode.SnippetString(languages.toSnippet(c.text));
const escapePlain = s => s.replace(/[\\$}]/g, '\\$&');

// ------------------------------------------------------------------ realtime AI (FR-027, async, never blocks typing)
function realtimeAllowed() {
  if (!enabled() || rt.session.paused || !aiEnabled() || cfg().get('realtimeAI') !== true || !vscode.workspace.isTrusted) return false;
  const sc = safeScenario('realtime');
  return !!sc && !!sc.model && !!rt.broker.findNow({providerId: grantProviderId(sc), workspace: workspaceId(), scope: 'L1'});
}
async function runRealtime(payload, signal) {
  const sc = settingsMod.resolveScenario(rt.settings, 'realtime');
  const key = await rt.ctx.secrets.get('pime-key:' + sc.providerId);
  // the context leaves the machine only when the policy of the input method allows it (DD-IME 20.2): the same
  // question the IME asks before it hands a context to an agent, with the same answer
  if (!tasePolicy().may_share_with_agent(taseContext({language: payload.language})))
    throw fail('CONSENT_REQUIRED', 'the context may not be shared with an agent');
  const verdict = await rt.engine.privacy.assess(payload.before + payload.after, {fileName: payload.fileName, scope: 'realtime'});
  if (verdict.action === 'block') throw fail('SENSITIVE_BLOCKED', 'nearby code contains high-risk secrets');
  let {before, after} = payload;
  const set = rt.engine.privacy.redactionSet();
  try {
    if (verdict.action === 'redact') { before = await rt.engine.privacy.redact(before, set); after = await rt.engine.privacy.redact(after, set); }
    const prompt = await rt.engine.buildPrompt('realtime', {language: payload.language, dialect: payload.dialect, before, after, typedPrefix: payload.prefix});
    const res = await rt.ai.infer({...sc, providerId: grantProviderId(sc), key, ...prompt, signal, grantScope: 'L1'});
    const parsed = await rt.engine.parseModelResult(res.text, {task: 'realtime'});
    const usable = [];
    for (const raw of parsed.insertCandidates.slice(0, 2)) { const r = await rt.engine.privacy.restore(raw, set); if (!r.unresolved && r.text.trim()) usable.push(r); }
    return usable.map((r, i) => ({
      id: `ai.${sha256(r.text).slice(0, 10)}`, kind: 'ai_inline', source: 'ai', profile_id: payload.language, label: r.text.split('\n')[0].slice(0, 80), text: r.text, plain: true,
      explain: 'AI suggestion - not verified by the local syntax rules', validation: 'unchecked', assumptions: ['Model output; review before accepting'], match: 'context', weight: 10 - i
    }));
  } finally { await rt.engine.privacy.release(set); }
}
function setupScheduler() {
  rt.scheduler = rt.engine.createScheduler({
    debounceMs: cfg().get('debounceMs'), run: runRealtime, isAllowed: realtimeAllowed,
    onResult: (items, key) => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !rt.session.isCurrent(key)) return;
      rt.aiCache.set(key.seq + ':' + editor.document.uri.toString(), {key, version: editor.document.version, items});
      if (rt.aiCache.size > 20) rt.aiCache.delete(rt.aiCache.keys().next().value);
      vscode.commands.executeCommand('editor.action.inlineSuggest.trigger'); // re-ask the provider: the cache now holds AI items
    },
    onDiscard: () => {}
  });
}
function cachedAi(doc) {
  const hit = rt.aiCache.get(rt.session.inputSeq + ':' + doc.uri.toString());
  return hit && hit.version === doc.version && rt.session.isCurrent(hit.key) ? hit.items : [];
}

// ------------------------------------------------------------------ inline suggestions
const inlineProvider = {
  async provideInlineCompletionItems(doc, position, _ictx, token) {
    if (!enabled() || rt.session.paused || cfg().get('suggestMode') !== 'auto') return [];
    // typing path: never a modal (it would steal keystrokes). A secret-class file the user has not allowed yields nothing and nothing of it is read
    // (one non-modal notification per file and session offers "allow this file for this session" / "keep off")
    if (!await fileGate.ensure(doc, {interactive: false, purpose: 'candidates'})) return [];
    const info = lang.infoFor(doc);
    if (info.language === 'unknown') return [];
    // the privacy policy of the input method: a protected context offers nothing (the typing path never says anything)
    if (!taseCandidates.isAllowed(tasePolicy().decide(taseContext(info, doc.version)))) return [];
    const {prefix, range, candidates} = await localCandidates(doc, position, info);
    if (!prefix || token.isCancellationRequested) return [];
    const items = [];
    for (const c of candidates.filter(x => x.text != null).slice(0, 3)) {
      const item = new vscode.InlineCompletionItem(snippetFor(c), range);
      item.filterText = prefix; // ghost text is shown although the typed prefix is only an abbreviation
      items.push(item);
    }
    // local suggestions are returned at once; AI results arrive later through the cache + re-trigger
    if (realtimeAllowed()) {
      const key = rt.session.key();
      for (const c of cachedAi(doc).slice(0, 2)) {
        const item = new vscode.InlineCompletionItem(c.text, range); item.filterText = prefix; items.push(item);
      }
      const marker = `${key.seq}:${key.profileEpoch}:${key.documentEpoch}`;
      if (lastScheduled !== marker) {
        lastScheduled = marker;
        const offset = doc.offsetAt(position);
        rt.scheduler.schedule(key, {
          language: info.language, dialect: info.dialect, prefix, fileName: doc.fileName,
          before: doc.getText(new vscode.Range(doc.positionAt(Math.max(0, offset - 1800)), position)),
          after: doc.getText(new vscode.Range(position, doc.positionAt(Math.min(doc.getText().length, offset + 900))))
        });
      }
    }
    return items;
  }
};

// ------------------------------------------------------------------ commands
async function showCandidates() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  if (!enabled()) { vscode.window.showWarningMessage(L('f1.disabledHere')); return; }
  if (rt.session.paused) { vscode.window.showInformationMessage(L('cand.paused')); return; }
  const doc = editor.document;
  if (!await fileGate.ensure(doc, {interactive: false, purpose: 'candidates'})) { vscode.window.showInformationMessage(L('sec.refused.candidates')); return; }
  const info = lang.infoFor(doc);
  const version0 = doc.version, selection0 = editor.selection;
  // the context of the editor in the words of the input method: its privacy policy decides whether anything may
  // be shown here at all (a protected context shows nothing and inserts nothing)
  const taseCtx = taseContext(info, version0);
  const verdict = tasePolicy().decide(taseCtx);
  if (!taseCandidates.isAllowed(verdict)) { vscode.window.showInformationMessage(verdict.reason || L('cand.none')); return; }
  const {prefix, range, candidates} = await localCandidates(doc, editor.selection.active, info);
  // the asset cards keep the order of the input method; the rule pack candidates keep the order of DD §4.2
  const all = taseCandidates.rankAssetCandidates([...candidates, ...cachedAi(doc)],
    taseCandidates.makeRankRequest({query: prefix, language: info.language, context: taseCtx}));
  if (!all.length) { vscode.window.showInformationMessage(L('cand.none')); return; }
  const rows = await rt.engine.candidateRows(rt.locale, all);
  const items = all.map((c, i) => ({label: rows[i].label, description: rows[i].description, detail: rows[i].detail, accessibilityInformation: {label: rows[i].ariaLabel}, c}));
  const pick = await vscode.window.showQuickPick(items, {title: L('cand.pick', info.language, prefix), matchOnDescription: true, matchOnDetail: true});
  if (!pick) return; // Esc / dismiss: zero writes
  const c = pick.c;
  if (c.text == null) { vscode.window.showInformationMessage(`${c.label}: ${c.explain || ''}`); return; }
  // autoComment / graphComment: the user's AI adds comments to the chosen snippet; null = insert it unchanged
  const annotated = (c.kind === 'syntax' || c.kind === 'ai_inline') ? await annotateInsertion({doc, info, template: c.text, position: editor.selection.active}) : null;
  const text = annotated ? annotated.text : c.text;
  if (vscode.window.activeTextEditor !== editor || taseCandidates.contextIsStale(taseCtx, doc.version) || !editor.selection.isEqual(selection0)) {
    vscode.window.showWarningMessage(L('cand.stale')); return; // never insert at an old position (also after waiting for the AI)
  }
  const ok = await editor.insertSnippet(c.plain ? new vscode.SnippetString(escapePlain(text)) : new vscode.SnippetString(languages.toSnippet(text)), range);
  if (ok) {
    bumpUsage(c.id);
    vscode.window.setStatusBarMessage(annotated ? L('annotate.done', annotated.kinds.join(' + ')) : L('cand.inserted'), 4000);
  }
}
async function chooseLanguage() {
  const editor = vscode.window.activeTextEditor;
  const reg = languages.registry();
  const items = [{label: L('lang.auto'), value: 'auto'}, {label: L('lang.fileLock'), kind: vscode.QuickPickItemKind.Separator}];
  for (const id of languages.LANGUAGES) items.push({label: id, description: L('lang.fileLock'), value: id, scope: 'file'});
  // the plugin languages that are on are offered next to the built-in ones
  for (const id of reg.enabledPluginProfiles()) items.push({label: id, description: pluginTag(id), value: id, scope: 'file'});
  items.push({label: L('lang.globalLock'), kind: vscode.QuickPickItemKind.Separator});
  for (const id of languages.LANGUAGES) items.push({label: `${id} (all files)`, description: L('lang.globalLock'), value: id, scope: 'global'});
  for (const id of reg.enabledPluginProfiles()) items.push({label: `${id} (all files)`, description: pluginTag(id), value: id, scope: 'global'});
  const pick = await vscode.window.showQuickPick(items, {title: L('lang.pick'), matchOnDescription: true});
  if (!pick || !editor) return;
  if (pick.value === 'auto') lang.unlock(editor.document); else lang.lock(editor.document, pick.value, pick.scope);
  updateStatus();
}
async function menu() {
  const model = await rt.engine.menuModel(rt.locale, {paused: rt.session.paused, aiEnabled: aiEnabled()});
  const actions = {language: chooseLanguage, pause: async () => togglePause(), ai: toggleAI, usage: showUsage, permissions: managePermissions, diagnostics: showDiagnostics, f1: () => f1.open(), secretFiles: () => fileGate.manage()};
  // the secret-file entry is added here, on the JS side: the engine's menu model (core/uimodel.js, Rust mirror) is shared and stays as it is
  const pick = await vscode.window.showQuickPick([...model.items.map(i => ({label: i.label, id: i.id})), {label: L('sec.menu'), id: 'secretFiles'}], {title: model.title});
  if (pick) await actions[pick.id]();
}
function togglePause() {
  rt.session.paused = !rt.session.paused;
  if (rt.session.paused && rt.scheduler) rt.scheduler.cancel();
  updateStatus();
}
async function toggleAI() {
  const next = !aiEnabled();
  await cfg().update('aiEnabled', next, vscode.ConfigurationTarget.Global);
  if (!next && rt.scheduler) rt.scheduler.cancel();
  updateStatus();
}
function showUsage() {
  const b = rt.budget.snapshot();
  vscode.window.showInformationMessage(L('f1.usage', b.requests, b.tokens, b.estimated ? ' (estimated)' : '') + (b.cost !== null ? ` ≈ ${b.cost}` : ''));
}
async function showDiagnostics() {
  rt.output.appendLine(L('diag.title'));
  rt.output.appendLine(JSON.stringify(rt.diagnostics.summary()));
  const build = Number((require('node:os').release().split('.')[2]) || 0);
  const environment = await rt.engine.checkEnvironment({platform: process.platform, arch: process.arch, build});
  rt.output.appendLine(JSON.stringify({environment, core: rt.engine.describe(), engine: rt.engine.kind, direct: rt.supervisor.isDirect}));
  rt.output.show(true);
}
async function managePermissions() {
  const grants = await rt.broker.list();
  if (!grants.length) { vscode.window.showInformationMessage(L('perm.none')); return; }
  const items = [{label: L('perm.revokeAll'), all: true}, ...grants.map(g => ({label: g.providerId, description: `${g.scope} · ${g.once ? 'this request' : 'workspace'} · until ${new Date(g.expiresAt).toLocaleString()}`, id: g.id}))];
  const pick = await vscode.window.showQuickPick(items, {title: L('perm.title')});
  if (!pick) return;
  if (pick.all) { await rt.broker.revokeAll(); vscode.window.showInformationMessage(L('perm.revokedAll')); } else await rt.broker.revoke(pick.id);
  if (rt.scheduler) rt.scheduler.cancel();
  updateStatus();
}
async function setObject(key, mutate) {
  const current = JSON.parse(JSON.stringify(globalSetting(cfg(), key) || {}));
  mutate(current);
  await cfg().update(key, current, vscode.ConfigurationTarget.Global);
  refreshSettings();
}
async function configureAI() {
  const providers = rt.settings.providers;
  const pick = await vscode.window.showQuickPick([...Object.keys(providers).map(id => ({label: id, description: `${providers[id].api} · ${providers[id].endpoint}`, id})), {label: '$(add) new provider…', id: null}], {title: 'Provider'});
  if (!pick) return;
  let id = pick.id, api;
  if (id === null) {
    id = await vscode.window.showInputBox({prompt: 'Provider id (letters, digits, - _ .)', validateInput: v => /^[\w.-]{1,40}$/.test(v || '') ? undefined : 'invalid id'});
    if (!id) return;
    const fam = await vscode.window.showQuickPick(Object.keys(aiMod.FAMILIES), {title: 'API family'});
    if (!fam) return; api = fam;
  } else api = providers[id].api;
  const endpoint = await vscode.window.showInputBox({prompt: 'HTTPS endpoint', value: providers[id] ? providers[id].endpoint : '', ignoreFocusOut: true,
    validateInput: v => { try { aiMod.checkEndpoint(v); return undefined; } catch { return 'HTTPS endpoint without credentials required'; } }});
  if (!endpoint) return;
  const model = await vscode.window.showInputBox({prompt: 'Exact model id', value: safeScenario('f1Full')?.model || '', ignoreFocusOut: true});
  if (!model) return;
  const key = await vscode.window.showInputBox({prompt: `API key for "${id}" - stored in VS Code SecretStorage`, password: true, ignoreFocusOut: true});
  if (!key) return;
  await rt.ctx.secrets.store('pime-key:' + id, key);
  await setObject('providers', o => { o[id] = {api, endpoint}; });
  await setObject('scenarios', o => { for (const n of settingsMod.SCENARIOS) o[n] = {...(o[n] || {}), provider: id, model}; });
  await cfg().update('aiEnabled', true, vscode.ConfigurationTarget.Global);
  await rt.broker.revokeProvider(`${id}:${new URL(endpoint).host}`);
  vscode.window.showInformationMessage(L('ai.configured'));
  updateStatus();
}
async function deleteKey() {
  const id = await vscode.window.showQuickPick(Object.keys(rt.settings.providers), {title: 'Delete API key of provider'});
  if (!id) return;
  await rt.ctx.secrets.delete('pime-key:' + id);
  await rt.broker.revokeProviderPrefix(id + ':'); // key gone -> no authorisation survives
  if (rt.scheduler) rt.scheduler.cancel();
  vscode.window.showInformationMessage(L('ai.keyDeleted'));
}
async function chooseModel() {
  const scope = await vscode.window.showQuickPick([{label: 'Realtime completion', v: ['realtime']}, {label: 'F1 whole file', v: ['f1Full']}, {label: 'F1 insert', v: ['f1Insert']}, {label: 'All scenarios', v: settingsMod.SCENARIOS}], {title: 'Scenario'});
  if (!scope) return;
  const first = safeScenario(scope.v[0]);
  const model = await vscode.window.showInputBox({prompt: 'Exact model id', value: first?.model || ''});
  if (!model) return;
  const effort = await vscode.window.showQuickPick(aiMod.EFFORT_LEVELS, {title: 'Effort (never sent unless the capability below says it is supported)'});
  if (!effort) return;
  const cap = await vscode.window.showQuickPick([
    {label: 'Unknown - do not send effort', v: {state: 'unknown'}},
    {label: 'Supported: low, medium, high (verified against provider docs)', v: {state: 'supported', supported: ['low', 'medium', 'high'], checkedAt: new Date().toISOString()}},
    {label: 'Supported: none, minimal, low, medium, high, xhigh, max (OpenAI list; real support varies by model - verify yours)', v: {state: 'supported', supported: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], checkedAt: new Date().toISOString()}},
    {label: 'Not supported', v: {state: 'unsupported'}}], {title: 'Model capability - do not guess'});
  if (!cap) return;
  await setObject('scenarios', o => { for (const n of scope.v) o[n] = {...(o[n] || {}), model, effort, effortCapability: cap.v}; });
  updateStatus();
}
async function toggleRealtimeAI() {
  const next = cfg().get('realtimeAI') !== true;
  if (next) {
    if (!vscode.workspace.isTrusted) { vscode.window.showWarningMessage(L('consent.untrusted')); return; }
    const sc = safeScenario('realtime');
    if (!aiEnabled() || !sc || !sc.model || !await rt.ctx.secrets.get('pime-key:' + sc.providerId)) { vscode.window.showWarningMessage(L('consent.noKey')); return; }
    const gk = grantProviderId(sc);
    if (!await rt.broker.find({providerId: gk, workspace: workspaceId(), scope: 'L1'})) {
      const choice = await vscode.window.showWarningMessage(L('consent.nearby', gk.slice(gk.indexOf(':') + 1)), {modal: true, detail: L('consent.risk')}, L('consent.workspace'));
      if (!choice) return;
      await rt.broker.authorize({providerId: gk, workspace: workspaceId(), scope: 'L1', ttlMs: 24 * 3600 * 1000});
    }
  } else if (rt.scheduler) rt.scheduler.cancel();
  await cfg().update('realtimeAI', next, vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(next ? L('ai.realtimeOn') : L('ai.realtimeOff'));
}
// ------------------------------------------------------------------ plugin languages (a plugin pack adds a whole new language)
// The built-in seven are always on. A plugin profile is on or off; the set lives in programmingIme.pluginLanguages.
const RULE_DIR = () => path.join(rt.ctx.globalStorageUri.fsPath, 'rules');
const PLUGIN_DIR = () => path.join(rt.ctx.globalStorageUri.fsPath, 'language-plugins');
// The name of a plugin language in the lists (the display name of its pack).
const pluginTag = id => `${(languages.registry().plugin(id) || {}).display_name || id} (plugin language)`;
function enabledPluginLanguages() {
  const raw = cfg().get('pluginLanguages');
  const list = Array.isArray(raw) ? raw.filter(x => typeof x === 'string' && x) : [];
  return [...new Set(list)];
}
const readPacks = dir => {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(n => n.endsWith('.json')).sort().map(name => ({name, text: fs.readFileSync(path.join(dir, name), 'utf8')}));
};
// The core (the optional accelerator) needs the same set of plugin languages. A core that does not know the op
// yet answers with an error: that is not a failure of the bridge.
async function tellCorePluginLanguages(list) {
  const client = rt.engine && rt.engine.predictClient ? rt.engine.predictClient() : null;
  if (!client) return;
  const body = {op: 'setPluginLanguages', languages: list};
  if (rt.engine.session) body.session = rt.engine.session; // the Rust core needs its session
  try { await client.request(body, {timeoutMs: rt.engine.predictTimeoutMs || 2000}); } catch { /* unknown op or no core: nothing to do */ }
}
// The registry is rebuilt from the built-in packs, the shipped plugin packs, the imported plugin packs and the user
// rules. Only a complete build replaces the active registry, so a broken pack never degrades what already works.
async function reloadRules() {
  const ruleDir = RULE_DIR(), pluginDir = PLUGIN_DIR();
  fs.mkdirSync(ruleDir, {recursive: true});
  fs.mkdirSync(pluginDir, {recursive: true});
  const enabled = enabledPluginLanguages();
  const built = settingsMod.buildRegistryWithPlugins(readPacks(pluginDir), {enabled, ruleFiles: readPacks(ruleDir)});
  languages.setRegistry(built.registry);
  await tellCorePluginLanguages(enabled);
  const rejected = [...built.rejected, ...built.rules.rejected];
  if (rejected.length) vscode.window.showWarningMessage(`Programming IME: ${rejected.length} pack(s) rejected - ${rejected.map(r => `${r.name}: ${r.message}`).join('; ')}`);
  else {
    const parts = [];
    if (built.accepted.length) parts.push(`plugin packs: ${built.accepted.join(', ')}`);
    if (built.rules.accepted.length) parts.push(`rules: ${built.rules.accepted.join(', ')}`);
    if (parts.length) vscode.window.showInformationMessage(`Programming IME loaded - ${parts.join('; ')}`);
  }
  return built;
}
// The plugin languages that are on: every DISCOVERED plugin language with a checkbox.
async function choosePluginLanguages() {
  const reg = languages.registry();
  const ids = reg.pluginProfiles();
  if (!ids.length) { vscode.window.showInformationMessage('Programming IME: no plugin language is installed - import a plugin pack first'); return; }
  const on = new Set(reg.enabledPluginProfiles());
  const items = ids.map(id => ({label: id, description: pluginTag(id), picked: on.has(id)}));
  const picks = await vscode.window.showQuickPick(items, {canPickMany: true, title: 'Programming IME: plugin languages (on / off)'});
  if (!picks) return; // Esc / dismiss: nothing is written
  const next = picks.map(p => p.label);
  await cfg().update('pluginLanguages', next, vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(`Programming IME plugin languages: ${next.length ? next.join(', ') : 'none'}`);
}
// Import plugin packs from a folder: every *.json is validated, the accepted ones are copied into the plugin folder.
async function importPluginPacks() {
  const picked = await vscode.window.showOpenDialog({canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Select the folder with the plugin packs (*.json)'});
  if (!picked || !picked.length) return;
  const src = picked[0].fsPath;
  const files = fs.readdirSync(src).filter(n => n.toLowerCase().endsWith('.json')).sort().map(name => ({name, text: fs.readFileSync(path.join(src, name), 'utf8')}));
  const result = settingsMod.importPluginPacks(files, PLUGIN_DIR(), (pack, bytes) => languages.checkPluginPack(pack, bytes));
  await reloadRules();
  if (result.accepted.length) vscode.window.showInformationMessage(`Programming IME: ${result.accepted.length} plugin pack(s) imported - ${result.accepted.join(', ')}`);
  if (result.rejected.length) vscode.window.showWarningMessage(`Programming IME: ${result.rejected.length} plugin pack(s) rejected - ${result.rejected.map(r => `${r.name}: ${r.message}`).join('; ')}`);
}
async function migrateOldSettings() {
  if (rt.ctx.globalState.get('pime.settingsSchema') === settingsMod.SCHEMA_VERSION) return;
  const c = cfg();
  const old = {provider: globalSetting(c, 'provider'), endpoint: globalSetting(c, 'endpoint'), model: globalSetting(c, 'model'), effort: globalSetting(c, 'effort'), effortCapability: globalSetting(c, 'effortCapability')};
  const hasOld = old.model || (old.provider && old.provider !== 'openai') || (old.effort && old.effort !== 'auto');
  try {
    if (hasOld && !Object.keys(globalSetting(c, 'scenarios') || {}).length) {
      const m = settingsMod.migrateV0(old);
      await c.update('providers', m.providers, vscode.ConfigurationTarget.Global);
      await c.update('scenarios', m.scenarios, vscode.ConfigurationTarget.Global);
      rt.ctx.globalState.update('pime.settingsBackup', old); // previous values stay recoverable
      if (m.conflicts.length) vscode.window.showWarningMessage(`Programming IME settings migrated with ${m.conflicts.length} conflict(s): ${m.conflicts.map(x => x.key).join(', ')}`);
    }
    await rt.ctx.globalState.update('pime.settingsSchema', settingsMod.SCHEMA_VERSION);
  } catch { /* the old keys are untouched: migration is retried at the next start */ }
}
// js engine: the configured core is an optional accelerator; rust engine: it is required (see engine.js)
function startCore() {
  const c = cfg();
  return rt.engine.start({
    binary: globalSetting(c, 'coreExecutable'),
    locale: rt.locale,
    values: {providers: globalSetting(c, 'providers'), scenarios: globalSetting(c, 'scenarios'), budget: globalSetting(c, 'budget')}
  });
}
// the Rust engine lost (or never had) its core: say so once, switch the IME features off, leave typing alone
function onEngineChange() {
  updateStatus(); updateContextKeys();
  if (rt.engine.available() || engineNotified) return;
  engineNotified = true;
  vscode.window.showErrorMessage(L('engine.unavailable', rt.engine.reason));
}

// ------------------------------------------------------------------ activation
async function activate(ctx) {
  init(ctx);
  lang.initLocks();
  await migrateOldSettings();
  refreshSettings();
  rt.session.paused = false;
  setupScheduler();
  status.lang = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.lang.command = 'programmingIme.chooseLanguage'; status.lang.name = 'Programming IME language';
  status.ai = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
  status.ai.command = 'programmingIme.menu'; status.ai.name = 'Programming IME AI';
  ctx.subscriptions.push(status.lang, status.ai);
  f1.registerPreviewProvider(ctx);
  f2.init(ctx);
  rt.onEngineChange = onEngineChange;
  // an allow / keep-off / forget decision changes what may be read: the language of the active file and the status bar follow, the suggestions are asked again
  fileGate.onChange(() => { lang.invalidate(); updateStatus(); Promise.resolve(vscode.commands.executeCommand('editor.action.inlineSuggest.trigger')).then(undefined, () => {}); });
  await startCore();
  await reloadRules().catch(() => {});
  await updateContextKeys();
  updateStatus();
  const reg = (id, fn) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));
  reg('programmingIme.enable', async () => { await cfg().update('enabled', !enabled(), vscode.ConfigurationTarget.Global); await updateContextKeys(); updateStatus(); });
  reg('programmingIme.chooseLanguage', chooseLanguage);
  reg('programmingIme.showCandidates', showCandidates);
  reg('programmingIme.menu', menu);
  reg('programmingIme.togglePause', () => togglePause());
  reg('programmingIme.toggleAI', toggleAI);
  reg('programmingIme.configureAI', configureAI);
  reg('programmingIme.deleteKey', deleteKey);
  reg('programmingIme.chooseModel', chooseModel);
  reg('programmingIme.toggleRealtimeAI', toggleRealtimeAI);
  reg('programmingIme.managePermissions', managePermissions);
  reg('programmingIme.showUsage', showUsage);
  reg('programmingIme.resetUsage', () => { rt.budget.reset(); updateStatus(); });
  reg('programmingIme.showDiagnostics', showDiagnostics);
  reg('programmingIme.reloadRules', reloadRules);
  reg('programmingIme.openRulesFolder', async () => { const dir = RULE_DIR(); fs.mkdirSync(dir, {recursive: true}); await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(dir)); });
  reg('programmingIme.pluginLanguages', choosePluginLanguages);
  reg('programmingIme.importPluginPacks', importPluginPacks);
  reg('programmingIme.openPluginFolder', async () => { const dir = PLUGIN_DIR(); fs.mkdirSync(dir, {recursive: true}); await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(dir)); });
  reg('programmingIme.f1Edit', () => f1.open());
  reg('programmingIme.f2Prompt', () => f2.run());
  reg('programmingIme.secretFiles', () => fileGate.manage());
  ctx.subscriptions.push(vscode.languages.registerInlineCompletionItemProvider([{scheme: 'file'}, {scheme: 'untitled'}], inlineProvider));
  ctx.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => { rt.session.noteDocumentChange(); lastScheduled = null; updateStatus(); updateContextKeys(); }),
    vscode.workspace.onDidChangeTextDocument(e => {
      if (e.contentChanges.length && vscode.window.activeTextEditor && e.document === vscode.window.activeTextEditor.document) { rt.session.noteInput(); lang.invalidate(); }
      f1.onDocumentChanged(e);
    }),
    vscode.window.onDidChangeTextEditorSelection(e => { f1.onSelectionChanged(e); }),
    vscode.window.onDidChangeVisibleTextEditors(() => f1.onVisibleEditorsChanged()), // the F1 scope highlight follows the editor it belongs to
    vscode.workspace.onDidCloseTextDocument(d => f1.onDocumentClosed(d)),
    vscode.workspace.onDidGrantWorkspaceTrust(() => updateStatus()),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (!e.affectsConfiguration('programmingIme')) return;
      refreshSettings(); lang.invalidate();
      // the plugin languages decide which plugin profiles are active: the registry is rebuilt and the core is told
      if (e.affectsConfiguration('programmingIme.pluginLanguages')) reloadRules().catch(() => {});
      if (e.affectsConfiguration('programmingIme.engine')) vscode.window.showInformationMessage(L('engine.reload'));
      else if (e.affectsConfiguration('programmingIme.coreExecutable')) { engineNotified = false; startCore(); }
      if (!aiEnabled() || cfg().get('realtimeAI') !== true) rt.scheduler.cancel();
      updateContextKeys(); updateStatus();
    })
  );
}
function deactivate() {
  if (rt.scheduler) rt.scheduler.cancel();
  f1.closeSession();
  rt.engine.stop();
}
module.exports = {activate, deactivate};
