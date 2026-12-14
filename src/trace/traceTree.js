// @ts-check
'use strict';

const vscode = require('vscode');
const path = require('path');
const { LABELS, ISSUE_TYPES } = require('./engine');
const { matchesFilter } = require('../core/attrFilter');
const { filterSubject } = require('./traceIndex');

/**
 * @typedef {import('./traceIndex').TraceIndex} TraceIndex
 * @typedef {{ k: 'level', i: number }
 *   | { k: 'testsLevel' } | { k: 'testSource', source: string } | { k: 'test', key: string, p: string, uid?: string }
 *   | { k: 'doc', key: string }
 *   | { k: 'req', uid: string, p: string }
 *   | { k: 'matrix', uid: string, i: number, p: string }
 *   | { k: 'target', uid: string, i: number, p: string }
 *   | { k: 'testsOf', uid: string, p: string }
 *   | { k: 'issuesOf', uid: string, p: string } | { k: 'issue', uid: string, i: number, p: string }
 *   | { k: 'message', text: string, icon: string }} Node
 */

/** Icône par statut de couverture / de test. */
const STATUS_ICON = {
  C: ['pass-filled', 'testing.iconPassed'], PC: ['pass', 'charts.yellow'], TR: ['arrow-swap', 'charts.blue'],
  LINK: ['link', 'charts.blue'], UNLINKED: ['warning', 'list.warningForeground'], NC: ['error', 'testing.iconFailed'], NA: ['circle-slash', 'disabledForeground'],
  NONE: ['circle-large-outline', 'list.warningForeground'],
  PASS: ['pass-filled', 'testing.iconPassed'], FAIL: ['error', 'testing.iconFailed'], BLOCKED: ['debug-pause', 'charts.orange'],
  NOT_RUN: ['circle-large-outline', 'testing.iconQueued'], STALE: ['warning', 'list.warningForeground'], UNTESTED: ['question', 'list.warningForeground'], NA_TEST: ['circle-slash', 'disabledForeground']
};
const SHORT = { C: 'C', PC: 'PC', NC: 'NC', NA: 'N/A', TR: 'TR', LINK: 'liée', UNLINKED: 'déclarée sans lien', NONE: 'non couverte', PASS: 'réussi', STALE: 'réussi sur version obsolète', FAIL: 'échec', BLOCKED: 'bloqué', NOT_RUN: 'non exécuté', UNTESTED: 'non testée', NA_TEST: 'N/A' };

function icon(/** @type {string | null | undefined} */ status) {
  const s = STATUS_ICON[status || ''] || ['circle-outline', undefined];
  return new vscode.ThemeIcon(s[0], s[1] ? new vscode.ThemeColor(s[1]) : undefined);
}

/** Résumé « C 3 · PC 1 · non couvertes 2 » des statistiques d'un document. */
function countsText(/** @type {Record<string, number>} */ c) {
  return Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${SHORT[k] || k} ${n}`).join(' · ');
}

/** Part couverte (C, PC, TR, liée) ou testée avec succès, en %. */
function coverageRate(/** @type {any} */ st) {
  const ok = ['C', 'PC', 'TR', 'LINK', 'PASS'].reduce((a, k) => a + (st.counts[k] || 0), 0);
  const den = st.applicable - (st.counts.NA || 0) - (st.counts.NA_TEST || 0);
  return den > 0 ? Math.round(100 * ok / den) : null;
}

class CoverageTreeProvider {
  constructor(/** @type {TraceIndex} */ trace) {
    this.trace = trace;
    this._onDidChange = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChange.event;
    trace.onDidChange(() => this._onDidChange.fire(undefined));
  }

  get r() { return this.trace.result; }
  get model() { return this.trace.index.model; }

  passes(/** @type {string} */ uid) {
    if (!this.trace.filter) return true;
    const req = this.model.byUid.get(uid);
    if (!req) return false;
    return matchesFilter(filterSubject(req, this.r?.reqs.get(uid), LABELS), this.trace.filter, this.model.specs.get(/** @type {string} */ (req.specKey))?.name || '');
  }

  /** @param {Node} [n] @returns {Node[]} */
  getChildren(n) {
    const r = this.r;
    if (!n) {
      if (this.trace.configError) return [{ k: 'message', text: this.trace.configError, icon: 'error' }];
      if (!r) return [];
      return [...r.levels.map(l => /** @type {Node} */ ({ k: 'level', i: l.index })), { k: 'testsLevel' }];
    }
    if (!r) return [];
    switch (n.k) {
      case 'level': return r.levels[n.i].docs.map(d => ({ k: 'doc', key: d.key }));
      case 'doc': {
        const spec = this.model.specs.get(n.key);
        return (spec?.requirements || []).filter(q => r.reqs.has(/** @type {string} */ (q.uid)) && this.passes(/** @type {string} */ (q.uid)))
          .map(q => ({ k: 'req', uid: /** @type {string} */ (q.uid), p: n.key }));
      }
      case 'req': {
        const info = r.reqs.get(n.uid);
        if (!info) return [];
        const p = n.p + '>' + n.uid;
        /** @type {Node[]} */ const out = [];
        if (info.issues.length) out.push({ k: 'issuesOf', uid: n.uid, p });
        if (info.targets?.length > 1) {
          // Plusieurs documents enfants : une branche par document (applicabilité, statut, lignes de matrice, exigences)
          const inTargets = new Set(info.targets.flatMap((/** @type {any} */ t) => t.rows));
          info.matrix.forEach((/** @type {any} */ _m, /** @type {number} */ i) => { if (!inTargets.has(i)) out.push({ k: 'matrix', uid: n.uid, i, p }); });
          info.targets.forEach((/** @type {any} */ _t, /** @type {number} */ i) => out.push({ k: 'target', uid: n.uid, i, p }));
          for (const c of info.children) if (c.skip && !n.p.includes(c.uid)) out.push({ k: 'req', uid: c.uid, p });
        } else {
          info.matrix.forEach((/** @type {any} */ _m, /** @type {number} */ i) => out.push({ k: 'matrix', uid: n.uid, i, p }));
          for (const c of info.children) if (!n.p.includes(c.uid)) out.push({ k: 'req', uid: c.uid, p });
        }
        if (info.tests.length) out.push({ k: 'testsOf', uid: n.uid, p });
        return out;
      }
      case 'target': {
        const t = r.reqs.get(n.uid)?.targets[n.i];
        if (!t) return [];
        const p = n.p + '#' + t.doc;
        return [...t.rows.map((/** @type {number} */ i) => /** @type {Node} */ ({ k: 'matrix', uid: n.uid, i, p })),
          ...t.kids.filter((/** @type {string} */ u) => !n.p.includes(u)).map((/** @type {string} */ u) => /** @type {Node} */ ({ k: 'req', uid: u, p }))];
      }
      case 'testsOf': return r.reqs.get(n.uid)?.tests.map((/** @type {any} */ t) => ({ k: 'test', key: t.key, p: n.p, uid: n.uid })) || [];
      case 'issuesOf': return r.reqs.get(n.uid)?.issues.map((/** @type {any} */ _x, /** @type {number} */ i) => ({ k: 'issue', uid: n.uid, i, p: n.p })) || [];
      case 'testsLevel': return [...new Set(r.tests.map(t => t.source))].sort().map(source => ({ k: 'testSource', source }));
      case 'testSource': return r.tests.filter(t => t.source === n.source).map(t => ({ k: 'test', key: t.key, p: 'src' }));
      case 'test': {
        if (n.uid) return [];
        const t = r.tests.find(x => x.key === n.key);
        return (t?.reqs || []).flatMap(q => {
          const req = this.model.byId.get(q.id)?.find(x => r.reqs.has(/** @type {string} */ (x.uid))) || this.model.byId.get(q.id)?.[0];
          return req ? [/** @type {Node} */ ({ k: 'req', uid: /** @type {string} */ (req.uid), p: 'test:' + n.key })] : [];
        });
      }
    }
    return [];
  }

  /** @param {Node} n @returns {vscode.TreeItem} */
  getTreeItem(n) {
    const r = this.r;
    const C = vscode.TreeItemCollapsibleState;
    if (n.k === 'message') { const it = new vscode.TreeItem(n.text); it.iconPath = new vscode.ThemeIcon(n.icon); return it; }
    if (!r) return new vscode.TreeItem('…');
    switch (n.k) {
      case 'level': {
        const lv = r.levels[n.i];
        const st = r.stats.filter(s => s.level === n.i);
        const tot = st.reduce((a, s) => a + s.applicable - (s.counts.NA || 0) - (s.counts.NA_TEST || 0), 0);
        const ok = st.reduce((a, s) => a + ['C', 'PC', 'TR', 'LINK', 'PASS'].reduce((b, k) => b + (s.counts[k] || 0), 0), 0);
        const it = new vscode.TreeItem(`${n.i + 1}. ${lv.name}`, C.Expanded);
        it.id = 'lvl:' + n.i;
        const target = n.i + 1 < r.levels.length ? r.levels[n.i + 1].name : r.testsName;
        it.description = `${lv.docs.length} doc. · ${tot ? Math.round(100 * ok / tot) : 0} % ${n.i + 1 < r.levels.length ? 'couvertes' : 'testées OK'} par « ${target} »`;
        it.iconPath = new vscode.ThemeIcon('layers');
        it.tooltip = lv.applicability ? `Applicabilité : ${lv.applicability}` : undefined;
        return it;
      }
      case 'testsLevel': {
        const it = new vscode.TreeItem(`${r.levels.length + 1}. ${r.testsName}`, C.Collapsed);
        it.id = 'lvl:tests';
        const failing = r.tests.filter(t => t.verdict === 'FAIL' || t.verdict === 'BLOCKED').length;
        it.description = `${r.tests.length} test(s)${failing ? ` · ${failing} en échec / bloqué(s)` : ''}`;
        it.iconPath = new vscode.ThemeIcon('beaker');
        return it;
      }
      case 'testSource': {
        const it = new vscode.TreeItem(n.source, C.Collapsed);
        it.id = 'src:' + n.source;
        it.description = `${r.tests.filter(t => t.source === n.source).length} test(s)`;
        it.iconPath = new vscode.ThemeIcon('folder-library');
        return it;
      }
      case 'doc': {
        const st = r.stats.find(s => s.doc === n.key);
        const spec = this.model.specs.get(n.key);
        const it = new vscode.TreeItem(spec ? path.basename(spec.path) : n.key, C.Collapsed);
        it.id = 'tdoc:' + n.key;
        const rate = st ? coverageRate(st) : null;
        it.description = st ? `${rate !== null ? rate + ' % · ' : ''}${countsText(st.counts)}${st.notApplicable ? ` · ${st.notApplicable} non applicable(s)` : ''}` : '';
        it.iconPath = new vscode.ThemeIcon(/\.pdf$/i.test(spec?.path || '') ? 'file-pdf' : 'file-text');
        it.tooltip = st ? new vscode.MarkdownString(`**${spec?.name}** → ${st.target}\n\n${Object.entries(st.counts).map(([k, v]) => `- ${LABELS[k] || k} : ${v}`).join('\n')}${st.notApplicable ? `\n- Non applicables : ${st.notApplicable}` : ''}`) : undefined;
        it.contextValue = 'traceDoc';
        it.command = { command: 'specNav.trace.showDashboard', title: 'Tableau de couverture', arguments: [n.key] };
        return it;
      }
      case 'req': {
        const info = r.reqs.get(n.uid);
        const req = this.model.byUid.get(n.uid);
        const hasKids = info && (info.issues.length || info.matrix.length || info.children.length || info.tests.length);
        const it = new vscode.TreeItem(req ? (req.version ? `${req.id}/${req.version}` : req.id) : n.uid, hasKids ? C.Collapsed : C.None);
        it.id = 'treq:' + n.p + '>' + n.uid;
        if (!info) { it.description = req?.title; it.iconPath = new vscode.ThemeIcon('symbol-key'); return it; }
        const st = info.isLeaf ? info.testStatus : info.status;
        it.iconPath = info.applicable ? icon(st) : icon('NA');
        // Comment cette exigence est reliée à son parent (dans la chaîne)
        const parentUid = n.p.split('>').pop()?.split('#')[0];
        const link = parentUid && r.reqs.get(parentUid)?.children.find((/** @type {any} */ c) => c.uid === n.uid);
        const parts = [
          link ? `${link.via.includes('matrix') && link.via.includes('reference') ? 'matrice + réf.' : link.via.includes('matrix') ? 'matrice' : 'réf.'}${link.skip ? ` directe (${r.levels[link.level]?.name})` : ''}${link.stale ? ` ⚠ cite v${link.citedVersion}` : ''}` : '',
          info.applicable ? (SHORT[st] || st) : 'non applicable',
          !info.isLeaf && info.children.length ? `→ ${info.children.length}` : '',
          info.tests.length ? `${info.tests.length} test(s)` : '',
          info.issues.length ? `⚠ ${info.issues.length}` : '',
          req?.title || ''
        ].filter(Boolean);
        it.description = parts.join(' · ');
        const md = new vscode.MarkdownString(`**${info.id}**${info.version ? ` · version ${info.version}` : ''} — ${info.title}\n\n*${info.docName}*\n\n`);
        md.appendMarkdown(`${info.isLeaf ? 'Tests' : 'Couverture'} : **${LABELS[st] || st}**${info.applicable ? '' : ' — *non applicable*'}\n\n`);
        if (info.parents?.length) md.appendMarkdown(`Exigences parents : ${info.parents.map((/** @type {any} */ c) => c.id + (c.skip ? ` (${r.levels[c.level]?.name}, trace directe)` : '') + (c.stale ? ` (cite v${c.citedVersion})` : '')).join(', ')}\n\n`);
        if (info.applicability) md.appendMarkdown(`Applicabilité : ${info.applicability.replace(/[\\`*_{}[\]()#+!|<>]/g, '\\$&')}\n\n`);
        for (const t of info.targets || []) md.appendMarkdown(`- → ${path.basename(t.docName)} : **${t.applicable === false ? 'non applicable' : SHORT[t.status] || t.status}**${t.source === 'trace' && t.applicable !== false ? ' — par traçabilité (pas de matrice)' : ''}${t.by ? ` *(${t.by.replace(/[\\`*_{}[\]()#+!|<>]/g, '\\$&')})*` : ''}\n`);
        if (info.targets?.length) md.appendMarkdown('\n');
        for (const is of info.issues) md.appendMarkdown(`- $(warning) ${is.message.replace(/[\\`*_{}[\]()#+!|<>]/g, '\\$&')}\n`);
        md.supportThemeIcons = true;
        it.tooltip = md;
        it.contextValue = 'traceReq';
        it.command = { command: 'specNav.revealRequirement', title: 'Afficher', arguments: [n.uid] };
        return it;
      }
      case 'matrix': {
        const m = r.reqs.get(n.uid)?.matrix[n.i];
        const it = new vscode.TreeItem(`${m.status ? (SHORT[m.status] || m.status) : `« ${m.raw} »`} — ${path.basename(m.name)}`, C.None);
        it.id = 'tmx:' + n.p + ':' + n.i;
        it.description = [`ligne ${m.row}`, m.parentVersion ? `v${m.parentVersion}${m.stale ? ' ⚠ obsolète' : ''}` : '', ...Object.entries(m.extra).filter(([, v]) => v).slice(0, 2).map(([k, v]) => `${k} : ${String(v).replace(/\s+/g, ' ')}`)].filter(Boolean).join(' · ');
        it.iconPath = icon(m.status || 'NONE');
        it.tooltip = new vscode.MarkdownString(`**${m.name}** (ligne ${m.row})\n\nStatut : ${m.raw}${m.parentVersion ? `\n\nVersion couverte : ${m.parentVersion}` : ''}\n\n${Object.entries(m.extra).map(([k, v]) => `- **${k}** : ${String(v).replace(/\n/g, ' ')}`).join('\n')}`);
        it.command = { command: 'specNav.trace.openSource', title: 'Ouvrir la matrice', arguments: [m.file, m.row] };
        return it;
      }
      case 'target': {
        const t = r.reqs.get(n.uid).targets[n.i];
        const it = new vscode.TreeItem(`→ ${path.basename(t.docName)}`, t.rows.length || t.kids.length ? C.Collapsed : C.None);
        it.id = 'ttg:' + n.p + ':' + t.doc;
        it.iconPath = icon(t.status);
        it.description = [t.applicable === false ? 'non applicable' : SHORT[t.status] || t.status, t.source === 'trace' && t.applicable !== false ? 'par traçabilité (pas de matrice)' : '', t.applicable === true ? 'applicable' : '', t.by].filter(Boolean).join(' · ');
        it.tooltip = `${t.docName}\n${t.applicable === false ? 'Non applicable' : t.applicable ? 'Applicable' : 'Applicabilité non précisée'}${t.by ? ` (${t.by})` : ''}\nStatut : ${LABELS[t.status] || t.status}`;
        return it;
      }
      case 'testsOf': {
        const info = r.reqs.get(n.uid);
        const it = new vscode.TreeItem(`Tests (${info.tests.length})`, info.isLeaf ? C.Expanded : C.Collapsed);
        it.id = 'ttests:' + n.p;
        it.description = LABELS[info.testStatus] || info.testStatus;
        it.iconPath = icon(info.testStatus);
        return it;
      }
      case 'test': {
        const t = r.tests.find(x => x.key === n.key);
        const link = n.uid ? r.reqs.get(n.uid)?.tests.find((/** @type {any} */ x) => x.key === n.key) : null;
        const it = new vscode.TreeItem(t ? t.name : n.key, n.uid || !t?.reqs.length ? C.None : C.Collapsed);
        it.id = 'ttest:' + n.p + ':' + n.key;
        // Sous une exigence : réussi sur une version obsolète de l'exigence → avertissement
        const v = link?.status || t?.verdict || 'NOT_RUN';
        it.iconPath = icon(v);
        it.description = [t?.verdict ? SHORT[v] : 'pas de résultat', link?.stale ? `⚠ v${link.citedVersion}` : '', n.uid ? t?.source : `${t?.reqs.length} exig.`].filter(Boolean).join(' · ');
        if (t) {
          const md = new vscode.MarkdownString(`**${t.name}** — ${t.source}\n\n`);
          if (t.description) md.appendText(t.description + '\n\n');
          md.appendMarkdown(`Exigences : ${t.reqs.map(q => q.id + (q.version ? '/' + q.version : '')).join(', ') || '—'}\n\n`);
          for (const x of t.results) md.appendMarkdown(`- ${x.verdict} (${x.raw}) — ${x.source}${x.date ? ` — ${x.date}` : ''}\n`);
          it.tooltip = md;
          it.command = { command: 'specNav.trace.openTest', title: 'Ouvrir le test', arguments: [t.key] };
        }
        return it;
      }
      case 'issuesOf': {
        const info = r.reqs.get(n.uid);
        const it = new vscode.TreeItem(`Incohérences (${info.issues.length})`, C.Collapsed);
        it.id = 'tiss:' + n.p;
        it.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
        return it;
      }
      case 'issue': {
        const is = r.reqs.get(n.uid).issues[n.i];
        const it = new vscode.TreeItem(is.message, C.None);
        it.id = 'tis:' + n.p + ':' + n.i;
        it.iconPath = severityIcon(is.severity);
        it.tooltip = is.message;
        if (is.file) it.command = { command: 'specNav.trace.openSource', title: 'Ouvrir', arguments: [is.file, is.row] };
        return it;
      }
    }
    return new vscode.TreeItem('?');
  }
}

function severityIcon(/** @type {string} */ sev) {
  return sev === 'error' ? new vscode.ThemeIcon('error', new vscode.ThemeColor('list.errorForeground'))
    : sev === 'warning' ? new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'))
      : new vscode.ThemeIcon('info');
}

/** Vue « Incohérences » : par type, puis une ligne par incohérence. */
class IssuesTreeProvider {
  constructor(/** @type {TraceIndex} */ trace) {
    this.trace = trace;
    this._onDidChange = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChange.event;
    trace.onDidChange(() => this._onDidChange.fire(undefined));
  }

  /** Document (ou source) auquel se rapporte une incohérence : celui de l'exigence, sinon la matrice / le test. */
  groupOf(/** @type {any} */ is) {
    const r = /** @type {any} */ (this.trace.result);
    if (is.uid) {
      const info = r.reqs.get(is.uid);
      const q = this.trace.index.model.byUid.get(is.uid);
      const name = info?.docName || (q ? this.trace.index.model.specs.get(/** @type {string} */ (q.specKey))?.name : '');
      if (name) return path.basename(name);
    }
    if (is.test) { const t = r.tests.find((/** @type {any} */ x) => x.key === is.test); if (t) return t.source; }
    if (is.file) return path.basename(is.file);
    return 'Configuration';
  }

  /** @param {any} [n] */
  getChildren(n) {
    const r = this.trace.result;
    if (!r) return [];
    if (!n) {
      const types = [...new Set(r.issues.map(i => i.type))];
      const order = Object.keys(ISSUE_TYPES);
      return types.sort((a, b) => order.indexOf(a) - order.indexOf(b)).map(type => ({ type }));
    }
    const ofType = r.issues.map((is, i) => ({ is, i })).filter(x => x.is.type === n.type);
    // Type → documents → incohérences
    if (n.doc === undefined) {
      const docs = [...new Set(ofType.map(x => this.groupOf(x.is)))];
      return docs.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(doc => ({ type: n.type, doc }));
    }
    if (n.i === undefined) return ofType.filter(x => this.groupOf(x.is) === n.doc).map(x => ({ type: n.type, doc: n.doc, i: x.i }));
    return [];
  }

  /** @param {any} n */
  getTreeItem(n) {
    const r = /** @type {any} */ (this.trace.result);
    const sevOf = (/** @type {any[]} */ list) => list.some(i => i.severity === 'error') ? 'error' : list.some(i => i.severity === 'warning') ? 'warning' : 'info';
    if (n.doc === undefined) {
      const list = r.issues.filter((/** @type {any} */ i) => i.type === n.type);
      const it = new vscode.TreeItem(ISSUE_TYPES[n.type] || n.type, vscode.TreeItemCollapsibleState.Collapsed);
      it.id = 'itype:' + n.type;
      it.description = String(list.length);
      it.iconPath = severityIcon(sevOf(list));
      return it;
    }
    if (n.i === undefined) {
      const list = r.issues.filter((/** @type {any} */ i) => i.type === n.type && this.groupOf(i) === n.doc);
      const it = new vscode.TreeItem(n.doc, vscode.TreeItemCollapsibleState.Collapsed);
      it.id = `idoc:${n.type}:${n.doc}`;
      it.description = String(list.length);
      it.iconPath = new vscode.ThemeIcon(/\.(xlsx?|csv)$/i.test(n.doc) ? 'table' : /\.(robot|xml)$/i.test(n.doc) ? 'beaker' : 'file');
      it.tooltip = `${list.length} incohérence(s) « ${ISSUE_TYPES[n.type] || n.type} » — ${n.doc}`;
      return it;
    }
    const is = r.issues[n.i];
    const it = new vscode.TreeItem(is.message, vscode.TreeItemCollapsibleState.None);
    it.id = `iss:${n.i}`;
    it.iconPath = severityIcon(is.severity);
    it.tooltip = is.message;
    if (is.uid) it.command = { command: 'specNav.revealRequirement', title: 'Afficher', arguments: [is.uid] };
    else if (is.test) it.command = { command: 'specNav.trace.openTest', title: 'Ouvrir le test', arguments: [is.test] };
    else if (is.file) it.command = { command: 'specNav.trace.openSource', title: 'Ouvrir', arguments: [is.file, is.row] };
    return it;
  }
}

module.exports = { CoverageTreeProvider, IssuesTreeProvider, STATUS_ICON, SHORT, coverageRate, countsText };
