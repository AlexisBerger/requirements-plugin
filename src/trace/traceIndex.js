// @ts-check
'use strict';

const vscode = require('vscode');
const path = require('path');
const { isAbsoluteGlob, splitAbsolute, relativeGlob, walkGlob } = require('./globs');
const fs = require('fs');
const { loadSources, FileCache } = require('./loader');
const { buildTraceability } = require('./engine');
const { fetchSquash, DEFAULT_TEST_ID } = require('./tests');
const { pdfToPages } = require('../extract/pdf');
const { extractText } = require('../extract');
const { compileOptions } = require('../core/parser');
const { parseFilter } = require('../core/attrFilter');
const { setting } = require('../config');

/** @typedef {import('./loader').TraceConfig} TraceConfig */
/** @typedef {ReturnType<typeof buildTraceability>} TraceResult */

const SECRET_TOKEN = 'specNav.squash.token';
const SECRET_PASSWORD = 'specNav.squash.password';

/**
 * Service de traçabilité : lit .specnav/traceability.json, charge les sources (matrices, tests…),
 * calcule la couverture à chaque changement des spécifications ou des sources.
 */
class TraceIndex {
  /** @param {vscode.ExtensionContext} context @param {import('../specIndex').SpecIndex} index @param {vscode.OutputChannel} log */
  constructor(context, index, log) {
    this.context = context;
    this.index = index;
    this.log = log;
    this.cache = new FileCache();
    /** @type {TraceConfig | null} */ this.config = null;
    /** @type {vscode.Uri | null} */ this.configUri = null;
    /** @type {string | null} */ this.configError = null;
    /** @type {TraceResult | null} */ this.result = null;
    /** @type {string[]} */ this.errors = [];
    /** @type {{ tests: any[], warnings: string[], error?: string, date?: string } | null} */ this.squash = null;
    /** @type {import('../core/attrFilter').Filter | null} filtre des vues de traçabilité */
    this.filter = null;
    this.loading = false;
    this._onDidChange = new vscode.EventEmitter();
    this.onDidChange = this._onDidChange.event;
    /** @type {vscode.Disposable[]} */ this.disposables = [this._onDidChange];
    /** @type {vscode.FileSystemWatcher[]} */ this.watchers = [];
    let t = /** @type {NodeJS.Timeout | undefined} */ (undefined);
    this.schedule = (/** @type {boolean} */ reloadConfig = false) => {
      clearTimeout(t);
      t = setTimeout(() => this.reload(reloadConfig).catch(e => this.log.appendLine(`[traçabilité] ${e.stack || e}`)), 400);
    };
    this.disposables.push(index.onDidChange(() => { if (!index.indexing) this.schedule(false); }));
    this.disposables.push(vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('specNav.traceability')) this.schedule(true); }));
    this.disposables.push(vscode.workspace.onDidChangeWorkspaceFolders(() => this.schedule(true)));
  }

  /** Emplacement du fichier de configuration (relatif au premier dossier de l'espace de travail). */
  configLocation() {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) return null;
    const rel = /** @type {string} */ (setting('traceability.configFile')) || '.specnav/traceability.json';
    return path.isAbsolute(rel) ? vscode.Uri.file(rel) : vscode.Uri.joinPath(folder.uri, rel);
  }

  /** Racine des chemins de la configuration : le dossier de l'espace de travail. */
  root() {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
  }

  async readConfig() {
    this.configUri = this.configLocation();
    this.config = null; this.configError = null;
    if (!this.configUri) return;
    let text;
    try { text = await fs.promises.readFile(this.configUri.fsPath, 'utf8'); } catch { return; }
    try {
      const cfg = JSON.parse(text.replace(/^﻿/, ''));
      if (!Array.isArray(cfg.levels) || !cfg.levels.length) throw new Error('« levels » doit lister au moins un niveau de spécification.');
      this.config = cfg;
    } catch (e) {
      const hint = /"[A-Za-z]:\\[^\\]/.test(text) || /[^\\]\\[*.]/.test(text)
        ? ' — dans un fichier JSON, doublez les « \\ » des chemins Windows (C:\\\\tests\\\\**\\\\*.robot) ou utilisez « / » (C:/tests/**/*.robot).' : '';
      this.configError = `${path.basename(this.configUri.fsPath)} : ${/** @type {Error} */ (e).message}${hint}`;
    }
  }

  /** Motifs des fichiers sources (pour la surveillance et l'exclusion de l'index des spécifications). */
  sourceGlobs() {
    const c = this.config;
    if (!c) return { all: [], nonSpec: [] };
    const t = c.tests || {};
    const nonSpec = [...(c.matrices || []).map(m => m.file), ...(t.reports || []).map(r => r.files), ...(t.tables || []).flatMap(r => [r.files, ...[].concat(/** @type {any} */ (r.requirements || []))]), ...(t.campaigns || []).map(r => r.files)];
    return { all: [...nonSpec, ...(t.robot || []), ...(t.robotResults || [])], nonSpec };
  }

  async findFiles(/** @type {string[]} */ globs) {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!globs.length) return [];
    const out = new Set();
    for (const g of globs) {
      if (!g || !g.trim()) continue;
      if (isAbsoluteGlob(g)) {
        // Chemin absolu, éventuellement hors de l'espace de travail (ex. C:\tests\**\*.robot)
        const { base, pattern } = splitAbsolute(g);
        if (!pattern) { if (fs.existsSync(base)) out.add(base); continue; }
        for (const f of await walkGlob(base, pattern)) out.add(path.normalize(f));
        continue;
      }
      if (!folder) continue;
      for (const u of await vscode.workspace.findFiles(new vscode.RelativePattern(folder, relativeGlob(g)), '**/node_modules/**')) out.add(path.normalize(u.fsPath));
    }
    return [...out].sort();
  }

  watch() {
    for (const w of this.watchers) w.dispose();
    this.watchers = [];
    const folder = vscode.workspace.workspaceFolders?.[0];
    const add = (/** @type {vscode.WorkspaceFolder | vscode.Uri} */ base, /** @type {string} */ g, /** @type {boolean} */ cfg) => {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(base, g));
      const f = () => this.schedule(cfg);
      w.onDidChange(f); w.onDidCreate(f); w.onDidDelete(f);
      this.watchers.push(w);
    };
    const loc = this.configLocation();
    if (loc) add(vscode.Uri.file(path.dirname(loc.fsPath)), path.basename(loc.fsPath), true);
    for (const g of this.sourceGlobs().all) {
      if (!g || !g.trim()) continue;
      if (isAbsoluteGlob(g)) {
        const { base, pattern } = splitAbsolute(g);
        if (pattern) add(vscode.Uri.file(base), pattern, false);
        else add(vscode.Uri.file(path.dirname(base)), path.basename(base), false);
      } else if (folder) add(folder, relativeGlob(g), false);
    }
  }

  /** Relit (au besoin) la configuration et les sources, puis recalcule la couverture. */
  async reload(reloadConfig = true) {
    if (reloadConfig || !this.config) {
      const before = JSON.stringify(this.config);
      await this.readConfig();
      this.watch();
      if (JSON.stringify(this.config) !== before) this.squash = null;
      // Les matrices et rapports ne sont pas des spécifications
      this.index.setExcluded(await this.findFiles(this.sourceGlobs().nonSpec));
    }
    if (!this.config) { this.result = null; this._onDidChange.fire(); return; }
    this.loading = true;
    this._onDidChange.fire();
    try {
      await this.index.ready;
      const cfg = this.config;
      if (cfg.tests?.squash?.url && cfg.tests.squash.enabled !== false && !this.squash) await this.loadSquash(false);
      const rx = compileOptions(this.index.model.options);
      const known = this.index.model.byId.size ? this.index.model.knownIdRegex() : null;
      const vendorDir = this.index.vendorDir;
      const src = await loadSources(cfg, {
        root: this.root(),
        findFiles: g => this.findFiles(g),
        idRe: /** @type {RegExp} */ (rx.ref),
        knownIds: known ? (text => [...text.matchAll(known)].map(m => (m.groups?.version ? { id: m.groups.id, version: m.groups.version } : { id: /** @type {any} */ (m.groups).id }))) : undefined,
        pdfLines: async f => (await pdfToPages(f, await fs.promises.readFile(f), { vendorDir, pdfEngine: 'pdfjs' })).flatMap(p => p.lines),
        pdfText: f => extractText(f, { vendorDir }),
        cache: this.cache,
        squash: this.squash
      });
      this.errors = src.errors;
      for (const e of src.errors) this.log.appendLine(`[traçabilité] ${e}`);
      this.result = buildTraceability({
        model: this.index.model, levels: cfg.levels, applicability: cfg.applicability, applicabilityAttribute: cfg.applicabilityAttribute, complianceWithoutMatrix: cfg.complianceWithoutMatrix, filter: cfg.filter,
        matrices: src.matrices, tests: src.tests, testsName: cfg.tests?.name || 'Tests', checkVersions: cfg.checkVersions
      });
      for (const e of src.errors) this.result.issues.push({ type: 'config', severity: 'warning', message: e });
    } finally {
      this.loading = false;
      this._onDidChange.fire();
    }
  }

  /** Interroge l'API REST de Squash TM (jeton dans le trousseau sécurisé de VS Code). */
  async loadSquash(notify = true) {
    const sq = this.config?.tests?.squash;
    if (!sq?.url) return;
    const token = await this.context.secrets.get(SECRET_TOKEN);
    const password = sq.username ? await this.context.secrets.get(SECRET_PASSWORD) : undefined;
    if (!token && !sq.username) {
      this.squash = { tests: [], warnings: [], error: 'Squash TM : jeton d\'API non défini (commande « Traçabilité : définir le jeton Squash TM »).' };
      return;
    }
    const rx = compileOptions(this.index.model.options);
    try {
      const r = await vscode.window.withProgress({ location: notify ? vscode.ProgressLocation.Notification : vscode.ProgressLocation.Window, title: 'Squash TM : lecture des cas de test' },
        () => fetchSquash(sq, { token, username: sq.username, password }, /** @type {RegExp} */ (rx.ref), new RegExp(this.config?.tests?.testIdPattern || DEFAULT_TEST_ID)));
      this.squash = { ...r, date: new Date().toISOString() };
      this.log.appendLine(`[traçabilité] Squash TM : ${r.tests.length} cas de test lus`);
      if (notify) vscode.window.showInformationMessage(`Squash TM : ${r.tests.length} cas de test lus.`);
    } catch (e) {
      this.squash = { tests: [], warnings: [], error: /** @type {Error} */ (e).message };
      if (notify) vscode.window.showErrorMessage(/** @type {Error} */ (e).message);
    }
  }

  async setSquashToken() {
    const sq = this.config?.tests?.squash;
    if (sq?.username) {
      const pw = await vscode.window.showInputBox({ title: `Squash TM : mot de passe de ${sq.username}`, password: true, ignoreFocusOut: true });
      if (pw === undefined) return;
      await this.context.secrets.store(SECRET_PASSWORD, pw);
    } else {
      const tok = await vscode.window.showInputBox({ title: 'Squash TM : jeton d\'API (Mon compte › Jetons personnels)', password: true, ignoreFocusOut: true, placeHolder: 'Laisser vide pour effacer le jeton' });
      if (tok === undefined) return;
      if (tok) await this.context.secrets.store(SECRET_TOKEN, tok); else await this.context.secrets.delete(SECRET_TOKEN);
    }
    this.squash = null;
    await this.reload(false);
  }

  /** Filtre des vues de traçabilité (même syntaxe que le filtre par attributs, colonnes de matrice incluses). */
  setFilter(/** @type {string} */ expr) {
    const f = parseFilter(expr);
    this.filter = f.conditions.length ? f : null;
    this._onDidChange.fire();
  }

  dispose() {
    for (const w of this.watchers) w.dispose();
    vscode.Disposable.from(...this.disposables).dispose();
  }
}

/**
 * Exigence « synthétique » pour le filtre : attributs de l'exigence + colonnes des matrices + champs de couverture.
 * @param {import('../core/parser').Requirement} r @param {any} info entrée de TraceResult.reqs
 * @param {Record<string, string>} labels
 */
function filterSubject(r, info, labels) {
  const attrs = [...r.attributes.map(a => ({ key: a.key, value: a.value }))];
  for (const m of info?.matrix || []) {
    for (const [k, v] of Object.entries(m.extra || {})) attrs.push({ key: k, value: String(v) });
    attrs.push({ key: 'Statut matrice', value: m.raw || '' });
  }
  if (info) {
    attrs.push({ key: 'Couverture', value: info.status ? `${info.status} ${labels[info.status] || ''}` : '' });
    attrs.push({ key: 'Test', value: `${info.testStatus} ${labels[info.testStatus] || ''}` });
    attrs.push({ key: 'Applicable', value: info.applicable ? 'Oui' : 'Non' });
    attrs.push({ key: 'Parent', value: (info.parents || []).map((/** @type {any} */ c) => c.id).join(' | ') });
    const t = info.targets || [];
    attrs.push({ key: 'Applicable à', value: t.filter((/** @type {any} */ x) => x.applicable !== false).map((/** @type {any} */ x) => x.docName).join(' | ') });
    attrs.push({ key: 'Non applicable à', value: t.filter((/** @type {any} */ x) => x.applicable === false).map((/** @type {any} */ x) => x.docName).join(' | ') });
    attrs.push({ key: 'Niveau', value: String(info.level + 1) });
    attrs.push({ key: 'Incohérences', value: String(info.issues.length) });
  }
  return /** @type {import('../core/parser').Requirement} */ ({ ...r, attributes: attrs.map(a => ({ ...a, line: 0, lines: [] })) });
}

module.exports = { TraceIndex, filterSubject, SECRET_TOKEN };
