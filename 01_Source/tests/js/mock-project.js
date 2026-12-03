'use strict';
// Shared mock multi-file code project, VS Code API double, and extension harness for UT/IT/ST tests.
// Simulates real files on disk (.rs, .py, .tsx, .ps1, .c, .asm, .mc, .env, .pem, .vscode/settings.json)
// inside an isolated temporary directory, with deterministic cleanup on dispose.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const {pathToFileURL, fileURLToPath} = require('node:url');

const EXT_SRC_ROOT = path.resolve(__dirname, '..', '..', 'editor-bridges', 'vscode', 'src');

const DEFAULT_PROJECT_FILES = Object.freeze({
  'src/main.rs': [
    'use crate::helper::{compute_sum, format_item};',
    '',
    'fn read_port(raw: &str) -> u16 {',
    '    raw.parse::<u16>().unwrap_or(8080)',
    '}',
    '',
    'fn main() {',
    '    let port = read_port("80");',
    '    let summary = format_item(compute_sum(1, 2));',
    '    println!("{port}: {summary}");',
    '}',
    ''
  ].join('\n'),
  'src/helper.rs': [
    'pub fn compute_sum(a: i32, b: i32) -> i32 { a + b }',
    'pub fn format_item(v: i32) -> String { format!("v={v}") }',
    ''
  ].join('\n'),
  'app/main.py': [
    'def greet(name: str) -> str:',
    '    return f"hello {name}"',
    '',
    'if __name__ == "__main__":',
    '    print(greet("pime"))',
    ''
  ].join('\n'),
  'web/App.tsx': [
    'import React from "react";',
    'export const Card = ({title}: {title: string}) => <section>{title}</section>;',
    ''
  ].join('\n'),
  'scripts/deploy.ps1': [
    '$ErrorActionPreference = "Stop"',
    'Get-ChildItem -Path $PSScriptRoot | Out-Null',
    ''
  ].join('\n'),
  'native/util.c': [
    '#include <stdint.h>',
    'int32_t add_u32(int32_t a, int32_t b) { return a + b; }',
    ''
  ].join('\n'),
  'native/boot.asm': [
    'section .text',
    'global _start',
    '_start:',
    '    mov rax, rbx',
    '    ret',
    ''
  ].join('\n'),
  'native/patch.mc': '48 89 D8 C3\n',
  'db/query.cypher': 'MATCH (n:Node)\nRETURN n;\n',
  'src/.env.local': 'LOCAL_SECRET=sk-siblingsecretvalue1234567890abcdef\n',
  'src/secrets.key': '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----\n',
  '.env': 'API_SECRET=sk-mockprojectsecretvalue1234567890\nDATABASE_TOKEN=tok-mock-0123456789\n',
  'certs/private.pem': '-----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG9w0BAQEFAASCAT8=\n-----END PRIVATE KEY-----\n'
});

const LANG_BY_EXT = Object.freeze({
  '.rs': 'rust', '.py': 'python', '.ts': 'typescript', '.tsx': 'typescriptreact',
  '.ps1': 'powershell', '.c': 'c', '.h': 'c', '.asm': 'asm', '.mc': 'plaintext',
  '.cypher': 'cypher', '.cql': 'cypher', '.tsql': 'tsql',
  '.json': 'json', '.env': 'dotenv', '.pem': 'plaintext'
});

class MockPosition {
  constructor(line, character) { this.line = line; this.character = character; }
  isEqual(other) { return !!other && other.line === this.line && other.character === this.character; }
}

class MockRange {
  constructor(a, b, c, d) {
    if (typeof a === 'number') { this.start = new MockPosition(a, b); this.end = new MockPosition(c, d); }
    else { this.start = new MockPosition(a.line, a.character); this.end = new MockPosition(b.line, b.character); }
  }
  get isEmpty() { return this.start.isEqual(this.end); }
}

class MockSelection extends MockRange {
  constructor(anchor, active) {
    const a = new MockPosition(anchor.line, anchor.character);
    const b = new MockPosition(active.line, active.character);
    const forward = a.line < b.line || (a.line === b.line && a.character <= b.character);
    super(forward ? a : b, forward ? b : a);
    this.anchor = a;
    this.active = b;
  }
  isEqual(other) { return !!other && this.start.isEqual(other.start) && this.end.isEqual(other.end); }
}

class MockUri {
  constructor(fields) { Object.assign(this, fields); }
  toString() {
    if (this._str) return this._str;
    if (this.scheme === 'file' && this.fsPath) return pathToFileURL(this.fsPath).href;
    const p = this.path && this.path.startsWith('/') ? this.path : '/' + (this.path || '');
    return `${this.scheme || 'file'}://${this.authority || ''}${p}${this.query ? '?' + this.query : ''}`;
  }
  static file(fsPath) {
    const abs = path.resolve(fsPath);
    const posix = '/' + abs.replace(/\\/g, '/').replace(/^\/+/, '');
    return new MockUri({scheme: 'file', authority: '', path: posix, fsPath: abs, _str: pathToFileURL(abs).href});
  }
  static parse(raw) {
    if (typeof raw !== 'string') return raw;
    if (raw.startsWith('file://')) return MockUri.file(fileURLToPath(raw));
    const u = new URL(raw);
    return new MockUri({scheme: u.protocol.replace(/:$/, ''), authority: u.host, path: u.pathname, query: u.search.slice(1), fsPath: '', _str: raw});
  }
  static from({scheme = 'file', authority = '', path: p = '/', query = ''} = {}) {
    if (scheme === 'file' && p) {
      const fsPath = path.resolve(process.platform === 'win32' && /^\/[A-Za-z]:/.test(p) ? p.slice(1) : p);
      return MockUri.file(fsPath);
    }
    const cleanPath = p.startsWith('/') ? p : '/' + p;
    return new MockUri({scheme, authority, path: cleanPath, query, fsPath: '', _str: `${scheme}://${authority}${cleanPath}${query ? '?' + query : ''}`});
  }
  static joinPath(base, ...segments) {
    if (base && base.scheme === 'file' && base.fsPath) return MockUri.file(path.join(base.fsPath, ...segments));
    const joined = [base.path || '', ...segments].join('/').replace(/\/+/g, '/');
    return MockUri.from({scheme: base.scheme, authority: base.authority, path: joined, query: base.query});
  }
}

class MockSnippetString { constructor(value = '') { this.value = value; } }

class MockInlineCompletionItem {
  constructor(insertText, range) { this.insertText = insertText; this.range = range; this.filterText = undefined; }
}

class MockWorkspaceEdit {
  constructor() { this.ops = []; }
  replace(uri, range, newText) { this.ops.push({kind: 'replace', uri, range, text: newText}); }
  insert(uri, position, newText) { this.ops.push({kind: 'insert', uri, range: new MockRange(position, position), text: newText}); }
  delete(uri, range) { this.ops.push({kind: 'delete', uri, range, text: ''}); }
}

function makeEmitter() {
  const listeners = new Set();
  const subscribe = fn => { listeners.add(fn); return {dispose: () => listeners.delete(fn)}; };
  subscribe.fire = value => { for (const fn of [...listeners]) fn(value); };
  subscribe.count = () => listeners.size;
  return subscribe;
}

function makeMemento(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get: (k, d) => (map.has(k) ? map.get(k) : d),
    update: async (k, v) => { if (v === undefined) map.delete(k); else map.set(k, v); },
    keys: () => [...map.keys()],
    snapshot: () => Object.fromEntries(map)
  };
}

function positionAt(text, offset) {
  const bounded = Math.max(0, Math.min(offset, text.length));
  let line = 0, lineStart = 0;
  for (let i = 0; i < bounded; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 13) {
      if (text.charCodeAt(i + 1) === 10) i++;
      if (i < bounded) { line++; lineStart = i + 1; }
    } else if (ch === 10) {
      line++; lineStart = i + 1;
    }
  }
  return new MockPosition(line, bounded - lineStart);
}

function offsetAt(text, pos) {
  let line = 0, i = 0;
  while (line < pos.line && i < text.length) {
    const ch = text.charCodeAt(i++);
    if (ch === 13) { if (text.charCodeAt(i) === 10) i++; line++; }
    else if (ch === 10) { line++; }
  }
  return Math.min(text.length, i + Math.max(0, pos.character));
}

function lineAt(text, lineNum) {
  const lines = text.split(/\r\n|\r|\n/);
  const line = Math.max(0, Math.min(lineNum, lines.length - 1));
  const raw = lines[line] || '';
  return {lineNumber: line, text: raw, range: new MockRange(line, 0, line, raw.length)};
}

function createFakeDoc({uri, fileName = '', languageId = 'plaintext', text = '', version = 1, isDirty = false, isUntitled = false}) {
  const u = typeof uri === 'string' ? MockUri.parse(uri) : (uri || MockUri.file(fileName || 'untitled'));
  const doc = {
    uri: u,
    fileName: fileName || u.fsPath || u.toString(),
    languageId,
    isUntitled,
    isDirty,
    version,
    _text: text,
    eol: text.includes('\r\n') ? 2 : 1,
    getText(range) {
      if (!range) return this._text;
      return this._text.slice(offsetAt(this._text, range.start), offsetAt(this._text, range.end));
    },
    lineAt(n) { return lineAt(this._text, typeof n === 'number' ? n : n.line); },
    positionAt(off) { return positionAt(this._text, off); },
    offsetAt(pos) { return offsetAt(this._text, pos); }
  };
  return doc;
}

function createFakeEditor(doc, anchorOffset = 0, activeOffset = anchorOffset) {
  const text = doc.getText();
  const editor = {
    document: doc,
    selection: new MockSelection(positionAt(text, anchorOffset), positionAt(text, activeOffset)),
    selections: [],
    setDecorations() {},
    revealRange() {},
    async insertSnippet(snippet, range) {
      const raw = snippet instanceof MockSnippetString ? snippet.value : String(snippet);
      const rendered = raw.replace(/\$\{?\d+(?::([^}]*))?\}?/g, '$1').replace(/\$0/g, '').replace(/\\([\\$])/g, '$1');
      const start = range ? offsetAt(doc._text, range.start) : offsetAt(doc._text, editor.selection.start);
      const end = range ? offsetAt(doc._text, range.end) : offsetAt(doc._text, editor.selection.end);
      doc._text = doc._text.slice(0, start) + rendered + doc._text.slice(end);
      doc.version++;
      doc.isDirty = true;
      const cursor = positionAt(doc._text, start + rendered.length);
      editor.selection = new MockSelection(cursor, cursor);
      return true;
    }
  };
  editor.selections = [editor.selection];
  return editor;
}

// Create a disposable multi-language project directory with optional .vscode/settings.json and file helpers.
function makeMockProject({files = DEFAULT_PROJECT_FILES, extraFiles = {}, workspaceSettings = null} = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pime-mock-proj-'));
  const all = {...files, ...extraFiles};
  if (workspaceSettings) all['.vscode/settings.json'] = JSON.stringify(workspaceSettings, null, 2);
  for (const [rel, body] of Object.entries(all)) {
    const abs = path.join(rootDir, rel);
    fs.mkdirSync(path.dirname(abs), {recursive: true});
    fs.writeFileSync(abs, body, 'utf8');
  }
  const docs = new Map();
  const openDoc = rel => {
    const abs = path.resolve(rootDir, rel);
    const key = abs.toLowerCase();
    if (docs.has(key)) return docs.get(key);
    const text = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
    const ext = path.extname(rel).toLowerCase();
    const languageId = LANG_BY_EXT[ext] || (path.basename(rel) === '.env' ? 'dotenv' : 'plaintext');
    const doc = createFakeDoc({uri: MockUri.file(abs), fileName: abs, languageId, text});
    docs.set(key, doc);
    return doc;
  };
  const writeFile = (rel, body) => {
    const abs = path.resolve(rootDir, rel);
    fs.mkdirSync(path.dirname(abs), {recursive: true});
    fs.writeFileSync(abs, body, 'utf8');
    const doc = docs.get(abs.toLowerCase());
    if (doc) { doc._text = body; doc.version++; doc.isDirty = false; }
    return abs;
  };
  return {
    rootDir,
    rootUri: MockUri.file(rootDir),
    openDoc,
    writeFile,
    dispose: () => { fs.rmSync(rootDir, {recursive: true, force: true}); }
  };
}

function makeMockVscode({
  project = null,
  userSettings = {},
  workspaceSettings = {},
  trusted = true,
  locale = 'en-US',
  clipboard = '',
  uiChoices = {}
} = {}) {
  const userCfg = {...userSettings};
  const diskWsCfg = {};
  if (project) {
    const wsFile = path.join(project.rootDir, '.vscode', 'settings.json');
    if (fs.existsSync(wsFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(wsFile, 'utf8'));
        for (const [k, v] of Object.entries(parsed || {})) {
          if (k.startsWith('programmingIme.')) diskWsCfg[k.slice('programmingIme.'.length)] = v;
        }
      } catch { /* invalid JSON fixture stays empty */ }
    }
  }
  const wsCfg = {...diskWsCfg, ...workspaceSettings};
  const textDocs = [];
  const visibleEditors = [];
  const providers = [];
  const registeredCommands = new Map();
  const executedCommands = [];
  const contentProviders = new Map();
  const channels = [];
  const statusItems = [];
  const panels = [];
  const ui = {warnings: [], errors: [], infos: [], modals: [], quickPicks: [], inputBoxes: [], statusMessages: [], clipboardWrites: []};

  const ev = {
    activeEditor: makeEmitter(),
    selection: makeEmitter(),
    visibleEditors: makeEmitter(),
    textDoc: makeEmitter(),
    closeDoc: makeEmitter(),
    trust: makeEmitter(),
    config: makeEmitter()
  };

  let isTrusted = trusted;
  let clipText = clipboard;
  const pickAnswer = (kind, fallback, arg) => {
    const fn = uiChoices[kind];
    return typeof fn === 'function' ? fn(arg) : (fn !== undefined ? fn : fallback);
  };

  const vscode = {
    Uri: MockUri,
    Position: MockPosition,
    Range: MockRange,
    Selection: MockSelection,
    SnippetString: MockSnippetString,
    InlineCompletionItem: MockInlineCompletionItem,
    WorkspaceEdit: MockWorkspaceEdit,
    ThemeColor: class { constructor(id) { this.id = id; } },
    ConfigurationTarget: {Global: 1, Workspace: 2, WorkspaceFolder: 3},
    FileType: {Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64},
    OverviewRulerLane: {Left: 1, Center: 2, Right: 4, Full: 7},
    QuickPickItemKind: {Separator: -1, Default: 0},
    ProgressLocation: {SourceControl: 1, Window: 10, Notification: 15},
    StatusBarAlignment: {Left: 1, Right: 2},
    TextEditorRevealType: {Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3},
    ViewColumn: {Active: -1, Beside: -2, One: 1},
    commands: {
      registerCommand(id, fn) { registeredCommands.set(id, fn); return {dispose: () => registeredCommands.delete(id)}; },
      async executeCommand(id, ...args) {
        executedCommands.push({id, args});
        const fn = registeredCommands.get(id);
        return fn ? await fn(...args) : undefined;
      }
    },
    languages: {
      registerInlineCompletionItemProvider(selector, provider) {
        const entry = {selector, provider};
        providers.push(entry);
        return {dispose: () => { const i = providers.indexOf(entry); if (i >= 0) providers.splice(i, 1); }};
      }
    },
    env: {
      language: locale,
      clipboard: {
        readText: async () => clipText,
        writeText: async text => { clipText = text; ui.clipboardWrites.push(text); }
      }
    },
    window: {
      activeTextEditor: null,
      visibleTextEditors: visibleEditors,
      onDidChangeActiveTextEditor: ev.activeEditor,
      onDidChangeTextEditorSelection: ev.selection,
      onDidChangeVisibleTextEditors: ev.visibleEditors,
      createStatusBarItem(alignment, priority) {
        const item = {alignment, priority, text: '', tooltip: '', command: '', visible: false, show() { this.visible = true; }, hide() { this.visible = false; }, dispose() { this.visible = false; }};
        statusItems.push(item);
        return item;
      },
      createOutputChannel(name) {
        const ch = {name, lines: [], appendLine(s) { this.lines.push(String(s)); }, append(s) { this.lines.push(String(s)); }, show() {}, clear() { this.lines.length = 0; }, dispose() {}};
        channels.push(ch);
        return ch;
      },
      createTextEditorDecorationType() { return {dispose() {}}; },
      createWebviewPanel(viewType, title, col, options) {
        const panel = {viewType, title, col, options, onDidDispose: makeEmitter(), webview: {html: '', posted: [], postMessage: async m => { panel.webview.posted.push(m); }, onDidReceiveMessage: makeEmitter()}, reveal() {}, dispose() { panel.onDidDispose.fire(); }};
        panels.push(panel);
        return panel;
      },
      setStatusBarMessage(text) { ui.statusMessages.push(text); return {dispose() {}}; },
      showInformationMessage: async (msg, opts, ...buttons) => {
        ui.infos.push(msg);
        return pickAnswer('info', buttons[0], {msg, opts, buttons});
      },
      showWarningMessage: async (msg, opts, ...buttons) => {
        if (opts && opts.modal) { ui.modals.push({msg, detail: opts.detail, buttons}); return pickAnswer('modal', buttons[0], {msg, detail: opts.detail, buttons}); }
        ui.warnings.push(msg);
        return pickAnswer('warning', buttons[0], {msg, opts, buttons});
      },
      showErrorMessage: async (msg, opts, ...buttons) => { ui.errors.push(msg); return pickAnswer('error', buttons[0], {msg, opts, buttons}); },
      showQuickPick: async (items, opts) => { ui.quickPicks.push({items, opts}); return pickAnswer('quickPick', items[0], {items, opts}); },
      showOpenDialog: async opts => pickAnswer('openDialog', undefined, opts),
      showInputBox: async opts => { ui.inputBoxes.push(opts); return pickAnswer('inputBox', opts && opts.value, opts); },
      withProgress: (_opts, task) => Promise.resolve(task({report() {}}, {isCancellationRequested: false, onCancellationRequested: () => ({dispose() {}})}))
    },
    workspace: {
      workspaceFolders: project ? [{uri: project.rootUri, name: path.basename(project.rootDir), index: 0}] : [],
      textDocuments: textDocs,
      get isTrusted() { return isTrusted; },
      set isTrusted(v) { const changed = !isTrusted && !!v; isTrusted = !!v; if (changed) ev.trust.fire(); },
      onDidChangeConfiguration: ev.config,
      onDidChangeTextDocument: ev.textDoc,
      onDidCloseTextDocument: ev.closeDoc,
      onDidGrantWorkspaceTrust: ev.trust,
      registerTextDocumentContentProvider(scheme, provider) { contentProviders.set(scheme, provider); return {dispose: () => contentProviders.delete(scheme)}; },
      getConfiguration(section) {
        const prefix = section ? `${section}.` : '';
        const strip = k => (prefix && k.startsWith(prefix) ? k.slice(prefix.length) : k);
        return {
          get(k, fallback) {
            const key = strip(k);
            if (Object.prototype.hasOwnProperty.call(wsCfg, key)) return wsCfg[key];
            if (Object.prototype.hasOwnProperty.call(userCfg, key)) return userCfg[key];
            return fallback;
          },
          has(k) { const key = strip(k); return Object.prototype.hasOwnProperty.call(wsCfg, key) || Object.prototype.hasOwnProperty.call(userCfg, key); },
          inspect(k) {
            const key = strip(k);
            return {
              key: section ? `${section}.${key}` : key,
              defaultValue: undefined,
              globalValue: Object.prototype.hasOwnProperty.call(userCfg, key) ? userCfg[key] : undefined,
              workspaceValue: Object.prototype.hasOwnProperty.call(wsCfg, key) ? wsCfg[key] : undefined,
              workspaceFolderValue: undefined
            };
          },
          async update(k, v, target) {
            const key = strip(k);
            const dest = target === vscode.ConfigurationTarget.Workspace ? wsCfg : userCfg;
            if (v === undefined) delete dest[key]; else dest[key] = v;
            const affected = section ? `${section}.${key}` : key;
            ev.config.fire({affectsConfiguration: q => affected === q || affected.startsWith(q + '.') || q.startsWith(affected + '.')});
          }
        };
      },
      async applyEdit(edit) {
        for (const op of edit.ops || []) {
          const doc = textDocs.find(d => d.uri.toString() === op.uri.toString());
          if (!doc) return false;
          const a = offsetAt(doc._text, op.range.start), b = offsetAt(doc._text, op.range.end);
          const before = doc._text;
          doc._text = before.slice(0, a) + op.text + before.slice(b);
          doc.version++;
          doc.isDirty = true;
          ev.textDoc.fire({document: doc, contentChanges: [{range: op.range, text: op.text}]});
        }
        return true;
      },
      fs: {
        async readDirectory(uri) {
          const entries = await fs.promises.readdir(uri.fsPath, {withFileTypes: true});
          return entries.map(e => [e.name, e.isDirectory() ? vscode.FileType.Directory : (e.isSymbolicLink() ? vscode.FileType.SymbolicLink : vscode.FileType.File)]);
        },
        async readFile(uri) { return new Uint8Array(await fs.promises.readFile(uri.fsPath)); },
        async stat(uri) {
          const st = await fs.promises.stat(uri.fsPath);
          return {type: st.isDirectory() ? vscode.FileType.Directory : vscode.FileType.File, size: st.size, mtime: st.mtimeMs};
        }
      }
    }
  };

  function openEditor(docOrRel, cursorOffset = 0, anchorOffset = cursorOffset) {
    const doc = typeof docOrRel === 'string' ? project.openDoc(docOrRel) : docOrRel;
    if (!textDocs.includes(doc)) textDocs.push(doc);
    const editor = createFakeEditor(doc, anchorOffset, cursorOffset);
    const prev = vscode.window.activeTextEditor;
    if (prev) {
      const idx = visibleEditors.indexOf(prev);
      if (idx >= 0) visibleEditors.splice(idx, 1, editor); else visibleEditors.push(editor);
    } else visibleEditors.push(editor);
    vscode.window.activeTextEditor = editor;
    ev.activeEditor.fire(editor);
    ev.visibleEditors.fire([...visibleEditors]);
    return editor;
  }

  function typeInto(editor, insertedText) {
    const doc = editor.document;
    const off = offsetAt(doc._text, editor.selection.active);
    const startPos = positionAt(doc._text, off);
    doc._text = doc._text.slice(0, off) + insertedText + doc._text.slice(off);
    doc.version++;
    doc.isDirty = true;
    const endPos = positionAt(doc._text, off + insertedText.length);
    editor.selection = new MockSelection(endPos, endPos);
    ev.textDoc.fire({document: doc, contentChanges: [{range: new MockRange(startPos, startPos), text: insertedText}]});
    return editor;
  }

  async function triggerInline(editor) {
    const token = {isCancellationRequested: false, onCancellationRequested: () => ({dispose() {}})};
    const out = [];
    for (const p of providers) {
      const items = await p.provider.provideInlineCompletionItems(editor.document, editor.selection.active, {}, token);
      if (Array.isArray(items)) out.push(...items);
    }
    return out;
  }

  return {
    vscode, ui, userCfg, wsCfg, registeredCommands, executedCommands, providers,
    contentProviders, statusItems, channels, panels, events: ev,
    openEditor, typeInto, triggerInline
  };
}

function purgeExtensionCache() {
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(EXT_SRC_ROOT)) delete require.cache[key];
  }
}

async function withMockExtension(opts = {}, fn) {
  const ownsProject = !opts.project;
  const project = opts.project || makeMockProject({files: opts.files, extraFiles: opts.extraFiles, workspaceSettings: opts.workspaceSettings});
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pime-mock-storage-'));
  const mock = makeMockVscode({...opts, project});
  const secrets = new Map(Object.entries(opts.secrets || {}));
  const ctx = {
    subscriptions: [],
    globalState: makeMemento(opts.globalState || {}),
    workspaceState: makeMemento(opts.workspaceState || {}),
    globalStorageUri: MockUri.file(storageDir),
    extensionPath: path.dirname(EXT_SRC_ROOT),
    secrets: {
      get: async k => secrets.get(k),
      store: async (k, v) => { secrets.set(k, v); },
      delete: async k => { secrets.delete(k); }
    }
  };

  purgeExtensionCache();
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return mock.vscode;
    return originalLoad.call(this, request, parent, isMain);
  };

  let ext = null;
  try {
    ext = require(path.join(EXT_SRC_ROOT, 'extension.js'));
    const rtMod = require(path.join(EXT_SRC_ROOT, 'runtime.js'));
    await ext.activate(ctx);
    if (opts.fetchImpl && rtMod.rt.ai) rtMod.rt.ai.fetchImpl = opts.fetchImpl;
    return await fn({ext, rtMod, runtime: rtMod.rt, ctx, project, mock, secrets});
  } finally {
    try { if (ext) ext.deactivate(); } catch {}
    for (const s of ctx.subscriptions) { try { s?.dispose?.(); } catch {} }
    Module._load = originalLoad;
    purgeExtensionCache();
    fs.rmSync(storageDir, {recursive: true, force: true});
    if (ownsProject) project.dispose();
  }
}

module.exports = {
  DEFAULT_PROJECT_FILES,
  MockPosition, MockRange, MockSelection, MockUri, MockSnippetString, MockInlineCompletionItem, MockWorkspaceEdit,
  makeMemento, createFakeDoc, createFakeEditor, makeMockProject, makeMockVscode, withMockExtension
};
