// @ts-check
'use strict';

const vscode = require('vscode');
const path = require('path');
const { webviewHtml } = require('../ui/webview');
const { LABELS, ISSUE_TYPES } = require('./engine');
const { parseFilter, matchesFilter } = require('../core/attrFilter');
const { filterSubject } = require('./traceIndex');

/** @typedef {import('./traceIndex').TraceIndex} TraceIndex */

/** Tableau de couverture (une seule instance). */
class TraceDashboard {
  /** @type {TraceDashboard | undefined} */
  static current;

  /** @param {vscode.ExtensionContext} context @param {TraceIndex} trace @param {string} [docKey] */
  static show(context, trace, docKey) {
    if (TraceDashboard.current) TraceDashboard.current.panel.reveal(undefined, false);
    else TraceDashboard.current = new TraceDashboard(context, trace);
    if (docKey) TraceDashboard.current.selected = docKey;
    TraceDashboard.current.send();
    return TraceDashboard.current;
  }

  constructor(/** @type {vscode.ExtensionContext} */ context, /** @type {TraceIndex} */ trace) {
    this.trace = trace;
    this.ready = false;
    /** @type {string | null} */ this.selected = null;
    this.expr = trace.filter ? trace.filter.expr : '';
    this.panel = vscode.window.createWebviewPanel('specNav.traceDashboard', 'Couverture des exigences', vscode.ViewColumn.Active, {
      enableScripts: true, retainContextWhenHidden: true, enableFindWidget: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')]
    });
    this.panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'trace.svg');
    this.panel.webview.html = webviewHtml(this.panel.webview, context.extensionUri, {
      title: 'Couverture', css: ['common.css', 'trace.css'], js: ['trace.js'], body: '<div id="app"><p class="muted">Calcul de la couverture…</p></div>'
    });
    /** @type {vscode.Disposable[]} */ this.disposables = [];
    this.panel.onDidDispose(() => { TraceDashboard.current = undefined; vscode.Disposable.from(...this.disposables).dispose(); }, null, this.disposables);
    this.panel.webview.onDidReceiveMessage(m => this.onMessage(m).catch(e => vscode.window.showErrorMessage(String(e.message || e))), null, this.disposables);
    trace.onDidChange(() => this.send(), null, this.disposables);
  }

  /** Lignes du tableau pour le document sélectionné. */
  rows() {
    const r = this.trace.result;
    const model = this.trace.index.model;
    if (!r || !this.selected) return { rows: [], columns: [] };
    const spec = model.specs.get(this.selected);
    if (!spec) return { rows: [], columns: [] };
    /** @type {string[]} */ const columns = [];
    const rows = spec.requirements.map(q => {
      const info = r.reqs.get(/** @type {string} */ (q.uid));
      if (!info) return null;
      /** @type {Record<string, string>} */ const extra = {};
      for (const m of info.matrix) for (const [k, v] of Object.entries(m.extra)) {
        if (!columns.includes(k)) columns.push(k);
        if (v && !(extra[k] || '').split(' | ').includes(String(v))) extra[k] = extra[k] ? `${extra[k]} | ${v}` : String(v);
      }
      return {
        uid: info.uid, id: info.id, version: info.version, title: info.title, applicable: info.applicable, isLeaf: info.isLeaf,
        status: info.isLeaf ? info.testStatus : info.status, testStatus: info.testStatus,
        matrix: info.matrix.map((/** @type {any} */ m) => ({ name: path.basename(m.name), file: m.file, raw: m.raw, status: m.status, row: m.row, parentVersion: m.parentVersion, stale: m.stale })),
        extra,
        parents: (info.parents || []).map((/** @type {any} */ c) => { const x = model.byUid.get(c.uid); return { uid: c.uid, id: x?.id, version: x?.version, doc: path.basename(model.specs.get(/** @type {string} */ (x?.specKey))?.name || ''), level: r.levels[c.level]?.name, skip: c.skip, via: c.via, stale: c.stale, citedVersion: c.citedVersion, status: c.status, applicable: c.applicable }; }),
        children: info.children.map((/** @type {any} */ c) => { const x = model.byUid.get(c.uid); return { uid: c.uid, id: x?.id, version: x?.version, level: r.levels[c.level]?.name, skip: c.skip, via: c.via, stale: c.stale, citedVersion: c.citedVersion }; }),
        tests: info.tests.map((/** @type {any} */ t) => ({ key: t.key, id: t.id, name: t.name, verdict: t.verdict, status: t.status, stale: t.stale, citedVersion: t.citedVersion, source: t.source })),
        targets: (info.targets || []).map((/** @type {any} */ t) => ({ doc: t.doc, name: path.basename(t.docName), applicable: t.applicable, by: t.by, status: t.status, source: t.source })),
        applicability: info.applicability,
        issues: info.issues.map((/** @type {any} */ i) => ({ message: i.message, severity: i.severity, type: i.type })),
        attributes: q.attributes.map(a => [a.key, a.value])
      };
    }).filter(Boolean);
    return { rows, columns };
  }

  /** Exigences du document sélectionné retenues par l'expression de filtre. */
  evalFilter() {
    const r = this.trace.result, model = this.trace.index.model;
    if (!r || !this.selected || !this.expr.trim()) return { uids: null, error: '' };
    try {
      const f = parseFilter(this.expr);
      const spec = model.specs.get(this.selected);
      const uids = (spec?.requirements || []).filter(q => matchesFilter(filterSubject(q, r.reqs.get(/** @type {string} */ (q.uid)), LABELS), f, spec?.name || '')).map(q => q.uid);
      return { uids, error: '' };
    } catch (e) { return { uids: null, error: /** @type {Error} */ (e).message }; }
  }

  send() {
    if (!this.ready) return;
    const r = this.trace.result;
    if (!r) {
      this.panel.webview.postMessage({ type: 'empty', message: this.trace.configError || (this.trace.config ? 'Calcul en cours…' : 'Aucune configuration de traçabilité : commande « Traçabilité : créer la configuration ».') });
      return;
    }
    const allDocs = r.levels.flatMap(l => l.docs.map(d => d.key));
    if (!this.selected || !allDocs.includes(this.selected)) this.selected = allDocs[0] || null;
    const { rows, columns } = this.rows();
    const verdicts = /** @type {Record<string, number>} */ ({});
    for (const t of r.tests) { const v = t.verdict || 'NOT_RUN'; verdicts[v] = (verdicts[v] || 0) + 1; }
    this.panel.webview.postMessage({
      type: 'data',
      levels: r.levels, testsName: r.testsName, stats: r.stats, testsCount: r.tests.length, verdicts,
      issuesCount: r.issues.length, selected: this.selected, rows, columns, labels: LABELS, issueTypes: ISSUE_TYPES,
      filter: { expr: this.expr, ...this.evalFilter() }, loading: this.trace.loading
    });
  }

  async onMessage(/** @type {any} */ msg) {
    switch (msg.type) {
      case 'ready': this.ready = true; this.send(); break;
      case 'select': this.selected = msg.doc; this.send(); break;
      case 'filter':
        this.expr = String(msg.expr || '');
        this.panel.webview.postMessage({ type: 'filterResult', expr: this.expr, ...this.evalFilter() });
        break;
      case 'reveal': await vscode.commands.executeCommand('specNav.revealRequirement', msg.uid); break;
      case 'openSource': await vscode.commands.executeCommand('specNav.trace.openSource', msg.file, msg.row); break;
      case 'openTest': await vscode.commands.executeCommand('specNav.trace.openTest', msg.key); break;
      case 'applyToTree':
        this.trace.setFilter(this.expr);
        break;
      case 'exportCsv': {
        const spec = this.trace.index.model.specs.get(this.selected || '');
        const target = await vscode.window.showSaveDialog({ filters: { CSV: ['csv'] }, defaultUri: vscode.Uri.file(path.join(path.dirname(spec?.path || ''), `couverture_${path.parse(spec?.path || 'doc').name}.csv`)) });
        if (!target) return;
        const { rows, columns } = this.rows();
        const keep = msg.uids ? new Set(msg.uids) : null;
        const q = (/** @type {any} */ s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
        const head = ['Exigence', 'Version', 'Titre', 'Exigences parents', 'Applicable', 'Couverture', 'Par document', 'Statut(s) matrice', ...columns, 'Exigences enfants', 'Tests', 'Verdict', 'Incohérences'];
        const lines = [head.map(q).join(';')];
        for (const x of /** @type {any[]} */ (rows)) {
          if (keep && !keep.has(x.uid)) continue;
          lines.push([x.id, x.version, x.title, x.parents.map((/** @type {any} */ c) => c.id + (c.stale ? ` (cite v${c.citedVersion})` : '')).join(', '), x.applicable ? 'Oui' : 'Non', LABELS[x.status] || x.status, x.targets.map((/** @type {any} */ t) => `${t.name} : ${t.applicable === false ? 'non applicable' : LABELS[t.status] || t.status}`).join(' | '), x.matrix.map((/** @type {any} */ m) => `${m.raw} (${m.name})`).join(' | '),
            ...columns.map(c => x.extra[c] || ''), x.children.map((/** @type {any} */ c) => c.id + (c.stale ? ` (cite v${c.citedVersion})` : '')).join(', '),
            x.tests.map((/** @type {any} */ t) => `${t.id}${t.verdict ? ' : ' + t.verdict : ''}`).join(', '), LABELS[x.testStatus] || x.testStatus,
            x.issues.map((/** @type {any} */ i) => i.message).join('\n')].map(q).join(';'));
        }
        await vscode.workspace.fs.writeFile(target, Buffer.from('﻿' + lines.join('\r\n'), 'utf8'));
        const open = await vscode.window.showInformationMessage(`Couverture exportée : ${target.fsPath}`, 'Ouvrir');
        if (open) await vscode.env.openExternal(target);
        break;
      }
    }
  }
}

module.exports = { TraceDashboard };
