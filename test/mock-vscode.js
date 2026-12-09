// Implémentation minimale de l'API `vscode` pour tester l'extension hors de VS Code.
'use strict';
const path = require('path');
const fs = require('fs');
const { URL, pathToFileURL, fileURLToPath } = require('url');

const pkg = require('../package.json');
const state = {
  commands: new Map(), providers: {}, contentProviders: new Map(), panels: [], messages: [], opened: [], config: {},
  files: [], treeViews: [], updates: [], diagnostics: new Map(), editors: []
};

class EventEmitter {
  constructor() { this.listeners = []; this.event = (fn, thisArg, disposables) => { const l = fn.bind(thisArg); this.listeners.push(l); const d = { dispose: () => { this.listeners = this.listeners.filter(x => x !== l); } }; if (disposables) disposables.push(d); return d; }; }
  fire(v) { for (const l of [...this.listeners]) l(v); }
  dispose() { this.listeners = []; }
}
class Disposable { constructor(fn) { this.fn = fn; } dispose() { this.fn && this.fn(); } static from(...ds) { return new Disposable(() => ds.forEach(d => d && d.dispose && d.dispose())); } }

class Uri {
  constructor(scheme, p, query = '', fragment = '') { this.scheme = scheme; this.path = p; this.query = query; this.fragment = fragment; }
  get fsPath() { return this.scheme === 'file' ? fileURLToPath('file://' + this.path) : this.path; }
  toString() { return this.scheme === 'file' ? pathToFileURL(this.fsPath).href : `${this.scheme}:${this.path}${this.query ? '?' + this.query : ''}`; }
  static file(p) { return new Uri('file', path.resolve(p).replace(/\\/g, '/')); }
  static parse(s) {
    if (s.startsWith('file:')) return Uri.file(fileURLToPath(s));
    const i = s.indexOf(':'); const rest = s.slice(i + 1); const q = rest.indexOf('?');
    return new Uri(s.slice(0, i), q >= 0 ? rest.slice(0, q) : rest, q >= 0 ? rest.slice(q + 1) : '');
  }
  static from(c) { return new Uri(c.scheme, c.path, c.query || '', c.fragment || ''); }
  static joinPath(u, ...p) { return new Uri(u.scheme, path.posix.join(u.path, ...p), u.query); }
  with(c) { return new Uri(c.scheme ?? this.scheme, c.path ?? this.path, c.query ?? this.query); }
}
class RelativePattern { constructor(base, pattern) { this.baseUri = base.uri || base; this.base = this.baseUri.fsPath || String(base); this.pattern = pattern; } }
/** Fichiers d'un dossier (récursif) correspondant à un motif glob relatif. */
function globFiles(base, pattern) {
  const { matchesGlob } = require('../src/core/fileOverrides');
  const out = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); } else out.push(p); } };
  if (fs.existsSync(base)) walk(base);
  return out.filter(f => matchesGlob(pattern, path.relative(base, f).split(path.sep).join('/')));
}
class Position { constructor(line, character) { this.line = line; this.character = character; } }
class Range {
  constructor(a, b, c, d) { if (a instanceof Position) { this.start = a; this.end = b; } else { this.start = new Position(a, b); this.end = new Position(c, d); } }
}
class Selection extends Range { constructor(a, b) { super(a, b); this.active = b; this.anchor = a; } }
class Location { constructor(uri, range) { this.uri = uri; this.range = range; } }
class Hover { constructor(contents, range) { this.contents = contents; this.range = range; } }
class MarkdownString { constructor(v = '', t) { this.value = v; this.supportThemeIcons = t; } appendMarkdown(s) { this.value += s; return this; } appendText(s) { this.value += s; return this; } }
class ThemeIcon { constructor(id, color) { this.id = id; this.color = color; } }
class ThemeColor { constructor(id) { this.id = id; } }
class TreeItem { constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; } }
class DocumentSymbol { constructor(name, detail, kind, range, selectionRange) { Object.assign(this, { name, detail, kind, range, selectionRange, children: [] }); } }
class SymbolInformation { constructor(name, kind, containerName, location) { Object.assign(this, { name, kind, containerName, location }); } }
class CodeLens { constructor(range, command) { this.range = range; this.command = command; } }
class Diagnostic { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } }

function makeDoc(uri, text) {
  const lines = text.split('\n');
  return {
    uri, lineCount: lines.length, getText: () => text,
    lineAt: n => ({ text: lines[n], range: new Range(n, 0, n, lines[n].length) })
  };
}

function config() {
  const props = pkg.contributes.configuration.properties;
  return {
    get: (key, def) => {
      const full = 'specNav.' + key;
      if (full in state.config) return state.config[full];
      return full in props ? props[full].default : def;
    },
    update: async (key, value, target) => { state.config['specNav.' + key] = value; state.updates.push([key, value, target]); }
  };
}

const sub = () => ({ dispose() {} });
const vscode = {
  EventEmitter, Disposable, Uri, RelativePattern, Position, Range, Selection, Location, Hover, MarkdownString, ThemeIcon, ThemeColor, TreeItem,
  DocumentSymbol, SymbolInformation, CodeLens, Diagnostic,
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  SymbolKind: { Key: 19, Property: 6 },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  OverviewRulerLane: { Left: 1 }, TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
  ProgressLocation: { Window: 10, Notification: 15 }, QuickPickItemKind: { Separator: -1, Default: 0 }, ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 }, StatusBarAlignment: { Left: 1 }, ViewColumn: { Active: -1, Beside: -2 },
  workspace: {
    workspaceFolders: [{ uri: Uri.file(path.join(__dirname, '..', 'examples')), name: 'examples', index: 0 }],
    getConfiguration: () => config(),
    findFiles: async inc => (inc instanceof RelativePattern ? globFiles(inc.base, inc.pattern) : state.files).map(f => Uri.file(f)),
    fs: {
      stat: async u => { const s = fs.statSync(u.fsPath); return { mtime: s.mtimeMs, size: s.size }; },
      writeFile: async (u, b) => fs.writeFileSync(u.fsPath, b)
    },
    createFileSystemWatcher: () => ({ onDidChange: sub, onDidCreate: sub, onDidDelete: sub, dispose() {} }),
    onDidChangeConfiguration: sub, onDidChangeWorkspaceFolders: sub, onDidChangeTextDocument: sub,
    getWorkspaceFolder: u => vscode.workspace.workspaceFolders.find(f => u.fsPath.startsWith(f.uri.fsPath)),
    asRelativePath: u => path.relative(vscode.workspace.workspaceFolders[0].uri.fsPath, u.fsPath),
    registerTextDocumentContentProvider: (scheme, p) => { state.contentProviders.set(scheme, p); return sub(); },
    textDocuments: [],
    openTextDocument: async arg => {
      if (arg instanceof Uri) {
        const p = state.contentProviders.get(arg.scheme);
        const text = p ? await p.provideTextDocumentContent(arg) : fs.readFileSync(arg.fsPath, 'utf8');
        const d = makeDoc(arg, text); vscode.workspace.textDocuments.push(d); return d;
      }
      const d = makeDoc(Uri.parse('untitled:Untitled'), arg.content); d.languageId = arg.language; state.opened.push(d); return d;
    }
  },
  window: {
    createOutputChannel: () => ({ appendLine: l => state.messages.push(['log', l]), show() {}, dispose() {} }),
    showErrorMessage: async m => { state.messages.push(['error', m]); },
    showWarningMessage: async m => { state.messages.push(['warn', m]); },
    showInformationMessage: async m => { state.messages.push(['info', m]); },
    withProgress: async (o, fn) => fn({ report() {} }),
    setStatusBarMessage: () => sub(),
    createTextEditorDecorationType: o => ({ o, dispose() {} }),
    showTextDocument: async doc => {
      const ed = { document: doc, selection: new Selection(new Position(0, 0), new Position(0, 0)), decorations: new Map(), setDecorations(t, r) { this.decorations.set(t, r); }, revealRange(r) { this.revealed = r; } };
      vscode.window.activeTextEditor = ed; state.editors.push(ed); return ed;
    },
    visibleTextEditors: [], activeTextEditor: undefined,
    onDidChangeVisibleTextEditors: sub, onDidChangeTextEditorSelection: sub,
    createTreeView: (id, o) => { const tv = { id, ...o, visible: false, reveal: async () => {}, dispose() {} }; state.treeViews.push(tv); return tv; },
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    showQuickPick: async (items, o) => (state.quickPick ? state.quickPick(items, o) : items[0]),
    showOpenDialog: async () => undefined,
    showInputBox: async o => (state.inputBox ? state.inputBox(o) : undefined),
    showSaveDialog: async () => undefined,
    createWebviewPanel: (viewType, title) => {
      const recv = new EventEmitter();
      const panel = {
        viewType, title, posted: [], reveal() {}, dispose() { this.disposed = true; },
        onDidDispose: () => sub(),
        webview: {
          html: '', cspSource: 'vscode-resource:', asWebviewUri: u => u,
          postMessage: async m => { panel.posted.push(m); return true; },
          onDidReceiveMessage: recv.event
        },
        receive: m => recv.fire(m)
      };
      state.panels.push(panel); return panel;
    }
  },
  languages: {
    registerHoverProvider: (s, p) => { state.providers.hover = p; return sub(); },
    registerDefinitionProvider: (s, p) => { state.providers.definition = p; return sub(); },
    registerReferenceProvider: (s, p) => { state.providers.references = p; return sub(); },
    registerDocumentSymbolProvider: (s, p) => { state.providers.symbols = p; return sub(); },
    registerWorkspaceSymbolProvider: p => { state.providers.workspaceSymbols = p; return sub(); },
    registerCodeLensProvider: (s, p) => { state.providers.codeLens = p; return sub(); },
    createDiagnosticCollection: () => ({ clear() { state.diagnostics.clear(); }, set(u, d) { state.diagnostics.set(u.toString(), d); }, dispose() {} })
  },
  commands: {
    registerCommand: (id, fn) => { state.commands.set(id, fn); return sub(); },
    executeCommand: async (id, ...args) => { state.messages.push(['exec', id]); const f = state.commands.get(id); return f ? f(...args) : undefined; }
  },
  env: { openExternal: async u => { state.messages.push(['openExternal', u.toString()]); return true; } },
  __state: state,
  __secrets: () => { const m = new Map(); return { get: async k => m.get(k), store: async (k, v) => { m.set(k, v); }, delete: async k => { m.delete(k); }, onDidChange: sub, _map: m }; }
};

module.exports = vscode;
