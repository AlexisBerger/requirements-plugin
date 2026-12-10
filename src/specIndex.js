// @ts-check
'use strict';

const vscode = require('vscode');
const path = require('path');
const { SpecModel } = require('./core/model');
const { suspiciousPatterns } = require('./core/fileOverrides');
const { parseFilter, matchesFilter } = require('./core/attrFilter');
const { parseRequirements } = require('./core/parser');
const { extractText, SUPPORTED_EXT } = require('./extract');
const { setting, coreOptions, PARSE_KEYS } = require('./config');

/** @typedef {import('./core/model').Spec} Spec */

/**
 * Index des spécifications de l'espace de travail (+ fichiers ajoutés manuellement).
 * Le texte extrait est mis en cache (clé : chemin + date de modification) : changer une regex
 * ré-analyse instantanément sans relire les Word / PDF.
 */
class SpecIndex {
  /** @param {vscode.ExtensionContext} context @param {vscode.OutputChannel} log */
  constructor(context, log) {
    this.context = context;
    this.log = log;
    this.model = new SpecModel();
    /** @type {Map<string, { mtime: number, size: number, text: string }>} */
    this.cache = new Map();
    /** @type {vscode.EventEmitter<void>} */
    this._onDidChange = new vscode.EventEmitter();
    this.onDidChange = this._onDidChange.event;
    /** @type {Promise<void>} */
    this.ready = Promise.resolve();
    this.indexing = false;
    /** @type {vscode.Disposable[]} */
    this.disposables = [this._onDidChange];
    /** @type {vscode.FileSystemWatcher | undefined} */
    this.watcher = undefined;
    /** @type {Map<string, NodeJS.Timeout>} */
    this.pending = new Map();
    /** @type {import('./core/attrFilter').Filter | null} Filtre par attributs actif (arbre, graphe, « Aller à… ») */
    this.attrFilter = null;
    try {
      const saved = /** @type {string} */ (context.workspaceState.get('specNav.attrFilter', ''));
      if (saved) this.attrFilter = parseFilter(saved);
    } catch { /* filtre enregistré invalide : ignoré */ }
    /** @type {Set<string>} Fichiers à ne pas indexer comme spécifications (matrices, rapports de test…) */
    this.excluded = new Set();
    /** @type {Map<string, Spec>} Documents analysés hors index (comparaisons) */
    this.standalone = new Map();
    this.vendorDir = path.join(context.extensionPath, 'vendor', 'pdfjs');
    this.applyOptions(false);

    this.disposables.push(vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('specNav.files') || e.affectsConfiguration('specNav.extraction.pdfEngine') || e.affectsConfiguration('specNav.extraction.ignoreHeadersFooters') ||
          e.affectsConfiguration('specNav.extraction.headerMarginMm') || e.affectsConfiguration('specNav.extraction.footerMarginMm') ||
          e.affectsConfiguration('specNav.extraction.ignoreLinePatterns') || e.affectsConfiguration('specNav.extraction.ignorePages') || e.affectsConfiguration('specNav.requirement.fileOverrides') ||
          e.affectsConfiguration('specNav.extraction.pdftotextPath') || e.affectsConfiguration('specNav.extraction.libreOfficePath')) {
        const force = !e.affectsConfiguration('specNav.files');
        // Options à jour (regex par fichier, marges…) avant la ré-extraction
        if (PARSE_KEYS.some(k => e.affectsConfiguration(k)) && !this.applyOptions(false)) return;
        this.watch();
        this.refresh({ force });
      } else if (PARSE_KEYS.some(k => e.affectsConfiguration(k))) {
        if (this.applyOptions(true)) this._onDidChange.fire();
      }
    }));
    this.disposables.push(vscode.workspace.onDidChangeWorkspaceFolders(() => { this.watch(); this.refresh(); }));
  }

  /** Applique les options utilisateur ; retourne false si une regex est invalide. */
  applyOptions(reparse) {
    const opts = coreOptions();
    try {
      // Vérifie la validité des regex (globales et par fichier) avant de les appliquer
      SpecModel.validate(opts);
      this.warnUnescaped(opts);
      if (reparse) this.model.reparseAll(opts); else this.model.options = opts;
      return true;
    } catch (e) {
      const msg = /** @type {Error} */ (e).message;
      this.log.appendLine(`[config] ${msg}`);
      vscode.window.showErrorMessage(`Spec Navigator : ${msg}`, 'Ouvrir les paramètres')
        .then(a => a && vscode.commands.executeCommand('specNav.openSettings'));
      return false;
    }
  }

  /** Avertit (une fois par jeu de regex) si une regex semble avoir perdu ses « \\ » dans settings.json. */
  warnUnescaped(/** @type {Record<string, any>} */ opts) {
    const bad = suspiciousPatterns(opts);
    const sig = JSON.stringify(bad);
    if (!bad.length || sig === this._lastUnescapedWarning) { if (!bad.length) this._lastUnescapedWarning = ''; return; }
    this._lastUnescapedWarning = sig;
    for (const b of bad) this.log.appendLine(`[config] regex suspecte (« \\ » manquants ?) : ${b.name} = ${b.pattern}`);
    const names = bad.map(b => b.name).join(', ');
    vscode.window.showWarningMessage(
      `Spec Navigator : ${names} semble avoir perdu ses « \\ » (« s* » au lieu de « \\s* »). Dans settings.json, chaque « \\ » doit être doublé : « \\\\s* », « \\\\[ ».`,
      'Écrire les regex par défaut', 'Ouvrir settings.json'
    ).then(a => {
      if (a === 'Écrire les regex par défaut') vscode.commands.executeCommand('specNav.writeDefaultRegexes');
      if (a === 'Ouvrir settings.json') vscode.commands.executeCommand(vscode.workspace.workspaceFolders?.length ? 'workbench.action.openWorkspaceSettingsFile' : 'workbench.action.openSettingsJson');
    });
  }

  /** Définit (ou efface, expr vide) le filtre par attributs ; lève une erreur si l'expression est invalide. */
  async setAttrFilter(/** @type {string} */ expr) {
    const f = parseFilter(expr);
    this.attrFilter = f.conditions.length ? f : null;
    await this.context.workspaceState.update('specNav.attrFilter', this.attrFilter ? this.attrFilter.expr : '');
    vscode.commands.executeCommand('setContext', 'specNav.attrFilterActive', !!this.attrFilter);
    this._onDidChange.fire();
  }

  /** L'exigence passe-t-elle le filtre par attributs actif ? */
  passes(/** @type {import('./core/parser').Requirement} */ r) {
    if (!this.attrFilter) return true;
    return matchesFilter(r, this.attrFilter, this.model.specs.get(/** @type {string} */ (r.specKey))?.name || '');
  }

  /** Fichiers exclus de l'indexation (déclarés par la traçabilité : matrices, rapports) ; réindexe si la liste change. */
  setExcluded(/** @type {string[]} */ files) {
    const next = new Set(files.map(f => path.normalize(f)));
    if (next.size === this.excluded.size && [...next].every(f => this.excluded.has(f))) return;
    this.excluded = next;
    for (const k of [...this.model.specs.keys()]) {
      const sp = this.model.specs.get(k);
      if (sp && next.has(path.normalize(sp.path)) && !sp.external) this.model.removeSpec(k);
    }
    this.model.rebuild();
    this._onDidChange.fire();
  }

  get externalFiles() {
    return /** @type {string[]} */ (this.context.workspaceState.get('specNav.externalFiles', []));
  }

  async setExternalFiles(/** @type {string[]} */ list) {
    await this.context.workspaceState.update('specNav.externalFiles', [...new Set(list)]);
  }

  /** Surveille les fichiers correspondant à specNav.files.include. */
  watch() {
    this.watcher?.dispose();
    const include = /** @type {string} */ (setting('files.include'));
    this.watcher = vscode.workspace.createFileSystemWatcher(include);
    const schedule = (/** @type {vscode.Uri} */ uri, /** @type {() => Promise<void>} */ fn) => {
      const k = uri.toString();
      clearTimeout(this.pending.get(k));
      this.pending.set(k, setTimeout(() => { this.pending.delete(k); fn().catch(e => this.log.appendLine(String(e))); }, 800));
    };
    this.watcher.onDidChange(uri => schedule(uri, async () => {
      if (!this.model.specs.has(uri.toString())) return;
      await this.loadOne(uri, false, true);
      this.model.rebuild();
      this._onDidChange.fire();
    }));
    this.watcher.onDidCreate(uri => schedule(vscode.Uri.parse('specnav-refresh:all'), () => this.refresh()));
    this.watcher.onDidDelete(uri => {
      if (this.model.specs.has(uri.toString()) && !this.externalFiles.includes(uri.toString())) {
        this.model.removeSpec(uri.toString());
        this.model.rebuild();
        this._onDidChange.fire();
      }
    });
  }

  /**
   * (Ré)indexe l'espace de travail et les fichiers externes.
   * @param {{ force?: boolean, notify?: boolean }} [opts]
   */
  refresh(opts = {}) {
    this.ready = this.ready.then(() => this._refresh(opts)).catch(e => {
      this.log.appendLine(`[index] ${/** @type {Error} */ (e).stack || e}`);
    });
    return this.ready;
  }

  async _refresh({ force = false, notify = false } = {}) {
    this.indexing = true;
    this._onDidChange.fire();
    const t0 = Date.now();
    try {
      await vscode.window.withProgress({
        location: notify ? vscode.ProgressLocation.Notification : vscode.ProgressLocation.Window,
        title: 'Indexation des spécifications'
      }, async progress => {
        const include = /** @type {string} */ (setting('files.include'));
        const exclude = /** @type {string} */ (setting('files.exclude'));
        const found = vscode.workspace.workspaceFolders?.length ? await vscode.workspace.findFiles(include, exclude || undefined) : [];
        const external = this.externalFiles.map(s => vscode.Uri.parse(s));
        /** @type {Map<string, { uri: vscode.Uri, external: boolean }>} */
        const all = new Map();
        for (const u of found) if (!this.excluded.has(path.normalize(u.fsPath))) all.set(u.toString(), { uri: u, external: false });
        for (const u of external) if (!all.has(u.toString())) all.set(u.toString(), { uri: u, external: true });

        for (const k of [...this.model.specs.keys()]) if (!all.has(k)) this.model.removeSpec(k);
        let done = 0;
        const items = [...all.values()];
        await pool(items, 4, async it => {
          await this.loadOne(it.uri, it.external, force);
          done++;
          progress.report({ message: `${done}/${items.length}`, increment: 100 / Math.max(1, items.length) });
        });
        this.model.rebuild();
      });
    } finally {
      this.indexing = false;
    }
    const n = this.model.allRequirements().length;
    this.log.appendLine(`[index] ${this.model.specs.size} document(s), ${n} exigence(s) en ${Date.now() - t0} ms`);
    this._onDidChange.fire();
    if (notify) vscode.window.setStatusBarMessage(`Spec Navigator : ${n} exigence(s) dans ${this.model.specs.size} document(s)`, 5000);
  }

  /** Nom affiché d'un document. */
  displayName(/** @type {vscode.Uri} */ uri, external = false) {
    return external || !vscode.workspace.getWorkspaceFolder(uri) ? path.basename(uri.fsPath) : vscode.workspace.asRelativePath(uri, false);
  }

  /** Extrait le texte d'un fichier (avec cache). */
  async getText(/** @type {vscode.Uri} */ uri, force = false) {
    const stat = await vscode.workspace.fs.stat(uri);
    const k = uri.toString();
    const c = this.cache.get(k);
    if (!force && c && c.mtime === stat.mtime && c.size === stat.size) return c.text;
    const text = await extractText(uri.fsPath, {
      vendorDir: this.vendorDir,
      pdfEngine: /** @type {string} */ (setting('extraction.pdfEngine')),
      // Réglages d'extraction propres au fichier (fileOverrides) ou globaux
      ...this.extractionOptions(uri),
      protectPatterns: this.protectPatterns(uri),
      log: (/** @type {string} */ m) => this.log.appendLine(m),
      pdftotextPath: /** @type {string} */ (setting('extraction.pdftotextPath')),
      libreOfficePath: /** @type {string} */ (setting('extraction.libreOfficePath'))
    });
    this.cache.set(k, { mtime: stat.mtime, size: stat.size, text });
    return text;
  }

  async loadOne(/** @type {vscode.Uri} */ uri, external, force = false) {
    const key = uri.toString();
    const name = this.displayName(uri, external);
    try {
      const text = await this.getText(uri, force);
      this.model.setSpec(key, { name, path: uri.fsPath, text, external });
    } catch (e) {
      const msg = /** @type {Error} */ (e).message;
      this.log.appendLine(`[extraction] ${uri.fsPath} : ${msg}`);
      this.model.setError(key, { name, path: uri.fsPath, external }, msg);
    }
  }

  /** Options d'en-têtes / pieds de page applicables à un fichier (paramètres globaux + règles fileOverrides). */
  extractionOptions(/** @type {vscode.Uri} */ uri) {
    let o = this.model.options;
    try { o = this.model.parseOptionsFor(this.displayName(uri, !vscode.workspace.getWorkspaceFolder(uri)), uri.fsPath).options; } catch { /* regex invalide : signalée ailleurs */ }
    return {
      ignorePages: String(o.ignorePages || ''),
      ignoreHeadersFooters: o.ignoreHeadersFooters !== false,
      headerMarginMm: Number(o.headerMarginMm) || 0,
      footerMarginMm: Number(o.footerMarginMm) || 0
    };
  }

  /** Marqueurs d'exigence (début / fin) à ne jamais prendre pour un en-tête ou un pied de page. */
  protectPatterns(/** @type {vscode.Uri} */ uri) {
    try {
      const external = !vscode.workspace.getWorkspaceFolder(uri);
      const { rx } = this.model.parseOptionsFor(this.displayName(uri, external), uri.fsPath);
      return [rx.start, rx.end];
    } catch { return []; }
  }

  /** Ajoute des fichiers à l'index (hors espace de travail possible). */
  async addFiles(/** @type {vscode.Uri[]} */ uris) {
    const ext = this.externalFiles;
    for (const u of uris) {
      if (!SUPPORTED_EXT.has(path.extname(u.fsPath).toLowerCase())) {
        vscode.window.showWarningMessage(`Format non pris en charge : ${path.basename(u.fsPath)}`);
        continue;
      }
      if (!this.model.specs.has(u.toString())) ext.push(u.toString());
    }
    await this.setExternalFiles(ext);
    await this.refresh();
  }

  async removeFile(/** @type {string} */ key) {
    await this.setExternalFiles(this.externalFiles.filter(k => k !== key));
    this.model.removeSpec(key);
    this.model.rebuild();
    this._onDidChange.fire();
  }

  /**
   * Retourne la spécification d'un fichier : depuis l'index, sinon analysée à la volée
   * (utile pour comparer une version qui n'est pas dans l'espace de travail).
   * @returns {Promise<Spec>}
   */
  async getSpec(/** @type {vscode.Uri} */ uri) {
    await this.ready;
    const indexed = this.model.specs.get(uri.toString());
    if (indexed) {
      if (indexed.error) throw new Error(indexed.error);
      return indexed;
    }
    const text = await this.getText(uri);
    const external = !vscode.workspace.getWorkspaceFolder(uri);
    const name = this.displayName(uri, external);
    const { options, rx, rules } = this.model.parseOptionsFor(name, uri.fsPath);
    const parsed = parseRequirements(text, options, rx);
    /** @type {Spec} */
    const spec = { key: uri.toString(), name, path: uri.fsPath, text, ...parsed, byId: new Map(), rules };
    for (const r of spec.requirements) {
      r.specKey = spec.key; r.uid = `${spec.key}#${r.id}`;
      if (!spec.byId.has(r.id)) spec.byId.set(r.id, r);
    }
    this.standalone.set(spec.key, spec);
    return spec;
  }

  /** Spécification indexée ou analysée à la volée, par clé. */
  specByKey(/** @type {string} */ key) {
    return this.model.specs.get(key) || this.standalone.get(key);
  }

  dispose() {
    this.watcher?.dispose();
    for (const t of this.pending.values()) clearTimeout(t);
    vscode.Disposable.from(...this.disposables).dispose();
  }
}

/** Exécute fn sur items avec une concurrence limitée. */
async function pool(/** @type {any[]} */ items, /** @type {number} */ n, /** @type {(x: any) => Promise<void>} */ fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  });
  await Promise.all(workers);
}

module.exports = { SpecIndex };
