// @ts-check
'use strict';

const vscode = require('vscode');
const path = require('path');
const { webviewHtml } = require('./webview');
const { compareSpecs, unifiedDiff, renderSpec, VERSION_WARNING_TEXT, versionChanged, onlyVersionChanges } = require('../core/diff');
const { coreOptions, setting } = require('../config');
const { parseFilter, matchesFilter } = require('../core/attrFilter');
const { revealRequirement } = require('../providers');

/**
 * @typedef {import('../specIndex').SpecIndex} SpecIndex
 * @typedef {import('../core/model').Spec} Spec
 */

/** Contenus des documents « normalisés » pour l'éditeur de diff natif de VS Code. */
const diffContents = new Map();
let diffSeq = 0;

function registerDiffContentProvider(/** @type {vscode.ExtensionContext} */ context) {
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider('specnav-diff', {
    provideTextDocumentContent: uri => diffContents.get(uri.query) ?? ''
  }));
}

/** Rapport de comparaison de deux versions d'une spécification (un panneau par comparaison). */
class DiffPanel {
  /**
   * @param {vscode.ExtensionContext} context @param {SpecIndex} index
   * @param {vscode.Uri} uriA ancienne version @param {vscode.Uri} uriB nouvelle version
   */
  static async open(context, index, uriA, uriB) {
    const p = new DiffPanel(context, index, uriA, uriB);
    await p.compute();
    return p;
  }

  constructor(/** @type {vscode.ExtensionContext} */ context, /** @type {SpecIndex} */ index, /** @type {vscode.Uri} */ uriA, /** @type {vscode.Uri} */ uriB) {
    this.index = index;
    this.uriA = uriA;
    this.uriB = uriB;
    this.ready = false;
    /** @type {any} */
    this.payload = null;
    // Filtre par attributs du rapport : initialisé avec le filtre actif de l'arbre / du graphe
    this.filterExpr = index.attrFilter ? index.attrFilter.expr : '';
    this.panel = vscode.window.createWebviewPanel('specNav.diff', this.title(), vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      enableFindWidget: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')]
    });
    this.panel.iconPath = new vscode.ThemeIcon('diff');
    this.panel.webview.html = webviewHtml(this.panel.webview, context.extensionUri, {
      title: 'Comparaison', css: ['common.css', 'diff.css'], js: ['diff.js'], body: '<div id="app"><p class="muted">Comparaison en cours…</p></div>'
    });
    /** @type {vscode.Disposable[]} */
    this.disposables = [];
    this.panel.onDidDispose(() => vscode.Disposable.from(...this.disposables).dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(m => this.onMessage(m).catch(e => vscode.window.showErrorMessage(String(e.message || e))), null, this.disposables);
    // Recalcul automatique si l'un des deux fichiers ou les regex changent
    let t = /** @type {NodeJS.Timeout | undefined} */ (undefined);
    index.onDidChange(() => { clearTimeout(t); t = setTimeout(() => this.compute().catch(() => undefined), 500); }, null, this.disposables);
  }

  title() {
    return `Diff : ${path.basename(this.uriA.fsPath)} ↔ ${path.basename(this.uriB.fsPath)}`;
  }

  async compute() {
    /** @type {Spec} */ let a, b;
    try {
      [a, b] = await Promise.all([this.index.getSpec(this.uriA), this.index.getSpec(this.uriB)]);
    } catch (e) {
      vscode.window.showErrorMessage(`Comparaison impossible : ${/** @type {Error} */ (e).message}`);
      this.panel.dispose();
      return;
    }
    this.a = a; this.b = b;
    const opts = coreOptions();
    this.result = compareSpecs(a.requirements, b.requirements, opts);
    this.panel.title = this.title();
    this.payload = {
      type: 'data',
      a: { name: a.name, path: a.path, count: a.requirements.length, issues: a.issues.length },
      b: { name: b.name, path: b.path, count: b.requirements.length, issues: b.issues.length },
      stats: this.result.stats,
      attrFilter: this.evalFilter(this.filterExpr),
      duplicates: [this.result.duplicatesA, this.result.duplicatesB],
      showUnchanged: !!setting('diff.showUnchanged'),
      items: this.result.items.map(it => ({
        status: it.status, id: it.id, oldId: it.oldId, title: it.title, oldTitle: it.oldTitle, moved: !!it.moved, parts: it.parts, rows: it.rows,
        version: it.version ?? it.b?.version, oldVersion: it.oldVersion ?? it.a?.version,
        versionChanged: versionChanged(it),
        versionWarning: it.versionWarning, versionWarningText: it.versionWarning ? VERSION_WARNING_TEXT[it.versionWarning] : undefined,
        hasA: !!it.a, hasB: !!it.b, idA: it.a?.id, idB: it.b?.id
      }))
    };
    this.post();
  }

  /**
   * Indices des éléments du rapport dont l'exigence (ancienne OU nouvelle version) satisfait le filtre.
   * @returns {{ expr: string, indices: number[] | null, error?: string }}
   */
  evalFilter(/** @type {string} */ expr) {
    if (!this.result || !String(expr || '').trim()) return { expr: expr || '', indices: null };
    try {
      const f = parseFilter(expr);
      if (!f.conditions.length) return { expr, indices: null };
      const a = /** @type {Spec} */ (this.a), b = /** @type {Spec} */ (this.b);
      const indices = [];
      this.result.items.forEach((it, i) => {
        if ((it.a && matchesFilter(it.a, f, a.name)) || (it.b && matchesFilter(it.b, f, b.name))) indices.push(i);
      });
      return { expr, indices };
    } catch (e) {
      return { expr, indices: null, error: /** @type {Error} */ (e).message };
    }
  }

  /** Résultat restreint aux éléments retenus par le filtre par attributs du rapport (les autres comptent comme inchangés). */
  filtered(/** @type {any} */ result) {
    const { indices } = this.evalFilter(this.filterExpr);
    if (!indices) return result;
    const keep = new Set(indices);
    const items = result.items.map((/** @type {any} */ it, /** @type {number} */ i) => keep.has(i) ? it : { ...it, status: 'unchanged', ignoredSameVersion: true });
    const stats = { ...result.stats };
    for (const k of ['added', 'removed', 'modified', 'renamed', 'unchanged', 'moved', 'versionWarnings']) stats[k] = 0;
    for (const it of items) { stats[it.status]++; if (it.moved && !it.ignoredSameVersion) stats.moved++; }
    return { ...result, items, stats };
  }

  post() {
    if (this.ready && this.payload) this.panel.webview.postMessage(this.payload);
  }

  async onMessage(/** @type {any} */ msg) {
    const opts = coreOptions();
    const a = /** @type {Spec} */ (this.a), b = /** @type {Spec} */ (this.b);
    switch (msg.type) {
      case 'ready':
        this.ready = true;
        this.post();
        break;
      case 'open': {
        const spec = msg.side === 'a' ? a : b;
        const r = spec?.requirements.find(x => x.id === msg.id);
        if (r) await revealRequirement(this.index, r, { viewColumn: vscode.ViewColumn.Beside });
        break;
      }
      case 'attrFilter':
        this.filterExpr = String(msg.expr || '');
        this.panel.webview.postMessage({ type: 'attrFilterResult', ...this.evalFilter(this.filterExpr) });
        break;
      case 'swap':
        [this.uriA, this.uriB] = [this.uriB, this.uriA];
        await this.compute();
        break;
      case 'exportDiff': {
        // Case « seulement les exigences ayant changé de version » : appliquée aussi à l'export
        const result = this.filtered(msg.onlyVersionChanged ? onlyVersionChanges(this.result) : this.result);
        let text = unifiedDiff(result, a.name, b.name, a.requirements, b.requirements, opts);
        if (this.filterExpr.trim() && !this.evalFilter(this.filterExpr).error) text = `# Filtre par attributs : ${this.filterExpr}\n` + text;
        if (msg.onlyVersionChanged) text = `# Seulement les exigences ayant changé de version (${/** @type {any} */ (result).ignored} modification(s) sans changement de version ignorée(s))\n` + text;
        const doc = await vscode.workspace.openTextDocument({ content: text, language: 'diff' });
        await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside });
        break;
      }
      case 'nativeDiff': {
        const ka = String(++diffSeq), kb = String(++diffSeq);
        diffContents.set(ka, renderSpec(a.requirements, opts));
        diffContents.set(kb, renderSpec(b.requirements, opts));
        const ua = vscode.Uri.from({ scheme: 'specnav-diff', path: '/' + path.basename(a.path) + '.txt', query: ka });
        const ub = vscode.Uri.from({ scheme: 'specnav-diff', path: '/' + path.basename(b.path) + '.txt', query: kb });
        await vscode.commands.executeCommand('vscode.diff', ua, ub, `${path.basename(a.path)} ↔ ${path.basename(b.path)} (exigences)`);
        break;
      }
      case 'exportCsv': {
        const target = await vscode.window.showSaveDialog({
          filters: { CSV: ['csv'] },
          defaultUri: vscode.Uri.file(path.join(path.dirname(b.path), `diff_${path.parse(a.path).name}_${path.parse(b.path).name}.csv`))
        });
        if (!target) return;
        const q = (/** @type {any} */ s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
        const label = { added: 'Ajoutée', removed: 'Supprimée', modified: 'Modifiée', renamed: 'Renommée', unchanged: 'Inchangée' };
        const lines = [['Identifiant', 'Ancien identifiant', 'Statut', 'Ancienne version', 'Nouvelle version', 'Alerte version', 'Déplacée', 'Éléments modifiés', 'Titre', 'Ancien titre', 'Notes (nouvelle version)', 'Lignes supprimées', 'Lignes ajoutées'].map(q).join(';')];
        const result = this.filtered(msg.onlyVersionChanged ? onlyVersionChanges(this.result) : this.result);
        for (const it of result.items) {
          if (/** @type {any} */ (it).ignoredSameVersion) continue;
          const del = it.rows.filter(r => r.type === 'del').map(r => r.text).join('\n');
          const add = it.rows.filter(r => r.type === 'add').map(r => r.text).join('\n');
          lines.push([it.id, it.oldId, label[it.status], it.a?.version ?? '', it.b?.version ?? '', it.versionWarning ? VERSION_WARNING_TEXT[it.versionWarning] : '', it.moved ? 'oui' : '', it.parts.join(', '), it.title, it.oldTitle ?? '', ((it.b || it.a)?.notes || []).map(x => x.text).join('\n---\n'), del, add].map(q).join(';'));
        }
        await vscode.workspace.fs.writeFile(target, Buffer.from('﻿' + lines.join('\r\n'), 'utf8'));
        const open = await vscode.window.showInformationMessage(`Rapport exporté : ${target.fsPath}`, 'Ouvrir');
        if (open) await vscode.env.openExternal(target);
        break;
      }
    }
  }
}

module.exports = { DiffPanel, registerDiffContentProvider };
