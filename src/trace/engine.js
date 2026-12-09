// @ts-check
'use strict';

/**
 * Moteur de traçabilité : couverture niveau par niveau (spécifications de haut niveau → … → tests),
 * à partir des matrices de compliance, des références entre exigences et des tests.
 * Indépendant de VS Code.
 *
 * Statut de couverture d'une exigence par le niveau suivant :
 *   C, PC, NC, NA, TR : déclarés dans une matrice (le meilleur l'emporte si plusieurs documents enfants) ;
 *   LINK : pas de matrice, mais des exigences du niveau suivant la citent (lien sans statut déclaré) ;
 *   NONE : non couverte.
 * Statut de test (dernier niveau, et pour toute exigence citée par des tests) :
 *   PASS, FAIL, BLOCKED, NOT_RUN (couverte mais pas de résultat), UNTESTED.
 */

const { matchesGlob } = require('../core/fileOverrides');
const { specFamily, compareVersions, sameVersion } = require('../core/model');
const { parseFilter, matchesFilter } = require('../core/attrFilter');
const { STATUS_LABEL } = require('./matrix');
const { VERDICT_RANK } = require('./tests');

/**
 * @typedef {import('../core/parser').Requirement} Requirement
 * @typedef {import('../core/model').Spec} Spec
 * @typedef {import('./matrix').Matrix} Matrix
 * @typedef {import('./matrix').MatrixEntry} MatrixEntry
 * @typedef {import('./tests').TestCase} TestCase
 * @typedef {{ name: string, documents: string[], applicability?: string, allVersions?: boolean }} LevelConfig
 * @typedef {{ file: string, name: string, parent?: string | string[], child?: string | string[], matrix?: Matrix, error?: string }} MatrixInput
 * @typedef {{ type: string, severity: 'error'|'warning'|'info', message: string, uid?: string, file?: string, row?: number, test?: string, level?: number }} Issue
 */

const RANK = { C: 5, PC: 4, TR: 3, NC: 2, NA: 1 };

/** Libellés des statuts (couverture et tests). */
const LABELS = {
  C: 'Conforme (C)', PC: 'Partiellement conforme (PC)', NC: 'Non conforme (NC)', NA: 'Non applicable (N/A)', TR: 'Transférée (TR)',
  LINK: 'Liée (sans statut déclaré)', NONE: 'Non couverte',
  PASS: 'Test réussi', FAIL: 'Test en échec', BLOCKED: 'Test bloqué', NOT_RUN: 'Test non exécuté', UNTESTED: 'Non testée', NA_TEST: 'Test non applicable'
};

/** Libellés des types d'incohérence. */
const ISSUE_TYPES = {
  uncovered: 'Exigences non couvertes',
  'matrix-missing': 'Absentes de la matrice',
  'stale-coverage': 'Couvertes par une version obsolète',
  'status-contradiction': 'Statut contradictoire avec les liens',
  'declared-without-link': 'Déclarées couvertes sans lien',
  'non-compliant': 'Non conformes (NC)',
  partial: 'Partiellement conformes (PC)',
  transferred: 'Transférées (TR)',
  applicability: 'Applicabilité incohérente',
  'matrix-unknown-parent': 'Matrice : exigence parent inconnue',
  'matrix-unknown-child': 'Matrice : exigence enfant inconnue',
  'matrix-bad-status': 'Matrice : statut non reconnu',
  'matrix-duplicate': 'Matrice : lignes en double',
  'matrix-config': 'Matrice : configuration',
  untested: 'Exigences non testées',
  'test-failed': 'Tests en échec ou bloqués',
  'test-not-run': 'Tests non exécutés',
  'stale-test': 'Testées sur une version obsolète',
  'test-unknown-req': 'Tests : exigence inconnue',
  config: 'Configuration'
};

/**
 * @param {{
 *   model: import('../core/model').SpecModel,
 *   levels: LevelConfig[], applicability?: string,
 *   matrices: MatrixInput[], tests: TestCase[], testsName?: string,
 *   checkVersions?: boolean
 * }} input
 */
function buildTraceability(input) {
  const { model } = input;
  const checkVersions = input.checkVersions !== false;
  /** @type {Issue[]} */ const issues = [];
  const specs = [...model.specs.values()].filter(s => !s.error);

  // 1. Documents de chaque niveau (dernière version de chaque document, sauf allVersions)
  /** @type {Map<string, number>} */ const docLevel = new Map();
  const levels = input.levels.map((lv, i) => {
    let docs = specs.filter(s => (lv.documents || []).some(g => matchesGlob(g, s.name) || matchesGlob(g, s.path)));
    if (!lv.allVersions) {
      /** @type {Map<string, Spec>} */ const latest = new Map();
      for (const d of docs) {
        const fam = specFamily(d.path), cur = latest.get(fam);
        if (!cur || compareVersions(d.path, cur.path) > 0) latest.set(fam, d);
      }
      docs = [...latest.values()];
    }
    docs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const d of docs) {
      if (docLevel.has(d.key) && docLevel.get(d.key) !== i) {
        issues.push({ type: 'config', severity: 'warning', message: `${d.name} appartient à deux niveaux (« ${input.levels[/** @type {number} */ (docLevel.get(d.key))].name} » et « ${lv.name} »).`, level: i });
      } else docLevel.set(d.key, i);
    }
    if (!docs.length) issues.push({ type: 'config', severity: 'warning', message: `Niveau « ${lv.name} » : aucun document indexé ne correspond à ${JSON.stringify(lv.documents)}.`, level: i });
    let filter = null;
    const expr = lv.applicability ?? input.applicability ?? '';
    try { filter = expr ? parseFilter(expr) : null; } catch (e) {
      issues.push({ type: 'config', severity: 'error', message: `Niveau « ${lv.name} » : filtre d'applicabilité invalide (${/** @type {Error} */ (e).message}).`, level: i });
    }
    return { name: lv.name, index: i, docs, filter, applicabilityExpr: expr };
  });
  const L = levels.length;
  const docByKey = new Map(specs.map(s => [s.key, s]));
  const levelReqs = (/** @type {number} */ i) => i >= 0 && i < L ? levels[i].docs.flatMap(d => d.requirements) : [];
  /** Exigence d'un identifiant dans un ensemble de documents (première trouvée). */
  const findIn = (/** @type {Spec[]} */ docs, /** @type {string} */ id) => {
    for (const d of docs) { const r = d.byId.get(id); if (r) return r; }
    return undefined;
  };

  // 2. Matrices : documents parents / enfants
  const matrices = input.matrices.map(mi => {
    const out = { file: mi.file, name: mi.name, error: mi.error, parentDocs: /** @type {Spec[]} */ ([]), childDocs: /** @type {Spec[]} */ ([]), entries: /** @type {MatrixEntry[]} */ ([]), columns: mi.matrix?.columns, warnings: [...(mi.matrix?.warnings || [])] };
    if (mi.error || !mi.matrix) { issues.push({ type: 'matrix-config', severity: 'error', message: `${mi.name} : ${mi.error || 'illisible'}`, file: mi.file }); return out; }
    out.entries = mi.matrix.entries;
    const allDocs = levels.flatMap(l => l.docs);
    const globs = (/** @type {any} */ g) => (Array.isArray(g) ? g : g ? [g] : []);
    if (globs(mi.parent).length) out.parentDocs = allDocs.filter(d => globs(mi.parent).some(g => matchesGlob(g, d.name) || matchesGlob(g, d.path)));
    else {
      // Déduit : document(s) contenant le plus d'identifiants parents
      const score = new Map();
      for (const e of out.entries) for (const d of allDocs) if (d.byId.has(e.parentId)) score.set(d, (score.get(d) || 0) + 1);
      const best = Math.max(0, ...score.values());
      out.parentDocs = [...score].filter(([, n]) => n === best && n > 0).map(([d]) => d);
    }
    if (globs(mi.child).length) out.childDocs = allDocs.filter(d => globs(mi.child).some(g => matchesGlob(g, d.name) || matchesGlob(g, d.path)));
    else {
      const ids = new Set(out.entries.flatMap(e => e.childIds.map(c => c.id)));
      out.childDocs = allDocs.filter(d => [...ids].some(id => d.byId.has(id)));
    }
    if (!out.parentDocs.length) issues.push({ type: 'matrix-config', severity: 'error', message: `${mi.name} : document parent introuvable${globs(mi.parent).length ? ` pour ${JSON.stringify(mi.parent)}` : ' (aucun identifiant de la matrice dans les niveaux) — précisez « parent »'}.`, file: mi.file });
    if (!out.childDocs.length) issues.push({ type: 'matrix-config', severity: 'warning', message: `${mi.name} : document enfant non défini — ajoutez une colonne « exigence enfant » ou précisez « child » dans la configuration.`, file: mi.file });
    for (const w of out.warnings) issues.push({ type: 'matrix-config', severity: 'warning', message: `${mi.name} : ${w}`, file: mi.file });
    // Contrôles ligne à ligne
    /** @type {Map<string, MatrixEntry>} */ const seen = new Map();
    for (const e of out.entries) {
      if (out.parentDocs.length && !findIn(out.parentDocs, e.parentId)) {
        issues.push({ type: 'matrix-unknown-parent', severity: 'warning', message: `${mi.name} (ligne ${e.row}) : ${e.parentId} n'existe pas dans ${out.parentDocs.map(d => d.name).join(', ')}.`, file: mi.file, row: e.row });
      }
      for (const c of e.childIds) {
        if (!findIn(out.childDocs.length ? out.childDocs : allDocs, c.id)) issues.push({ type: 'matrix-unknown-child', severity: 'warning', message: `${mi.name} (ligne ${e.row}) : exigence enfant ${c.id} introuvable.`, file: mi.file, row: e.row });
      }
      if (!e.status) issues.push({ type: 'matrix-bad-status', severity: 'warning', message: `${mi.name} (ligne ${e.row}) : statut « ${e.rawStatus || '(vide)'} » non reconnu pour ${e.parentId} (attendu : C, PC, NC, N/A, TR).`, file: mi.file, row: e.row });
      const prev = seen.get(e.parentId);
      if (prev && prev.status !== e.status) issues.push({ type: 'matrix-duplicate', severity: 'warning', message: `${mi.name} : ${e.parentId} apparaît plusieurs fois avec des statuts différents (lignes ${prev.row} : ${prev.rawStatus}, ${e.row} : ${e.rawStatus}).`, file: mi.file, row: e.row });
      if (!prev) seen.set(e.parentId, e);
    }
    return out;
  });

  // 3. Tests : verdict retenu (dernier résultat de chaque source, puis le plus défavorable), index par exigence
  /** @type {Map<string, { test: TestCase, version?: string, squashVersion?: boolean }[]>} */ const testsByReq = new Map();
  const tests = input.tests.map(t => {
    /** @type {Map<string, import('./tests').Result>} */ const lastBySource = new Map();
    for (const r of t.results) {
      const p = lastBySource.get(r.source);
      if (!p || (r.date && p.date && r.date >= p.date) || (!r.date || !p.date)) lastBySource.set(r.source, r);
    }
    const kept = [...lastBySource.values()];
    const verdict = kept.length ? kept.reduce((a, b) => (VERDICT_RANK[b.verdict] > VERDICT_RANK[a.verdict] ? b : a)).verdict : null;
    for (const q of t.reqs) {
      if (!testsByReq.has(q.id)) testsByReq.set(q.id, []);
      /** @type {any[]} */ (testsByReq.get(q.id)).push({ test: t, version: q.version, squashVersion: /** @type {any} */ (q).squashVersion });
    }
    return { ...t, verdict };
  });
  const verdictOf = new Map(tests.map(t => [t.key, t.verdict]));
  const knownIds = new Set(levels.flatMap(l => l.docs.flatMap(d => d.requirements.map(r => r.id))));
  for (const t of tests) for (const q of t.reqs) {
    if (!knownIds.has(q.id)) issues.push({ type: 'test-unknown-req', severity: 'warning', message: `Test ${t.id} (${t.source}) : exigence ${q.id} introuvable dans les niveaux de spécification.`, test: t.key, file: t.file });
  }

  // 4. Couverture de chaque exigence
  /** @type {Map<string, any>} */ const reqs = new Map();
  for (let i = 0; i < L; i++) {
    const lv = levels[i];
    const next = i + 1 < L ? levels[i + 1] : null;
    const nextDocs = next ? next.docs : [];
    const nextKeys = new Set(nextDocs.map(d => d.key));
    for (const doc of lv.docs) {
      const docMatrices = matrices.filter(m => m.parentDocs.includes(doc));
      for (const r of doc.requirements) {
        const uid = /** @type {string} */ (r.uid);
        const applicable = !lv.filter || matchesFilter(r, lv.filter, doc.name);
        // Liens par référence : exigences du niveau suivant qui citent r
        /** @type {Map<string, { uid: string, via: Set<string>, citedVersion?: string, stale?: boolean }>} */ const children = new Map();
        for (const c of model.incoming.get(uid) || []) {
          if (!nextKeys.has(/** @type {string} */ (c.specKey))) continue;
          const occ = c.occurrences.filter(o => o.id === r.id && o.version);
          const cited = occ[0]?.version;
          const stale = checkVersions && !!cited && !!r.version && !sameVersion(cited, r.version);
          const ch = children.get(/** @type {string} */ (c.uid)) || { uid: /** @type {string} */ (c.uid), via: new Set(), citedVersion: cited, stale };
          ch.via.add('reference');
          children.set(/** @type {string} */ (c.uid), ch);
        }
        // Lignes de matrices
        const matrixLinks = [];
        for (const m of docMatrices) {
          for (const e of m.entries.filter(x => x.parentId === r.id)) {
            const stale = checkVersions && !!e.parentVersion && !!r.version && !sameVersion(e.parentVersion, r.version);
            matrixLinks.push({ file: m.file, name: m.name, status: e.status, raw: e.rawStatus, row: e.row, extra: e.extra, parentVersion: e.parentVersion, childDocs: m.childDocs.map(d => d.key), stale });
            for (const cid of e.childIds) {
              const c = findIn(m.childDocs.length ? m.childDocs : nextDocs, cid.id);
              if (!c) continue;
              const ch = children.get(/** @type {string} */ (c.uid)) || { uid: /** @type {string} */ (c.uid), via: new Set() };
              ch.via.add('matrix');
              children.set(/** @type {string} */ (c.uid), ch);
            }
          }
        }
        const declared = matrixLinks.map(x => x.status).filter(Boolean);
        let status = declared.length ? declared.reduce((a, b) => (RANK[b] > RANK[a] ? b : a)) : children.size ? 'LINK' : 'NONE';
        // Tests qui citent r
        const tlinks = (testsByReq.get(r.id) || []).map(x => ({
          key: x.test.key, id: x.test.id, name: x.test.name, source: x.test.source, citedVersion: x.version,
          stale: checkVersions && !x.squashVersion && !!x.version && !!r.version && !sameVersion(x.version, r.version),
          verdict: verdictOf.get(x.test.key) || null
        }));
        let testStatus = 'UNTESTED';
        if (tlinks.length) {
          const vs = tlinks.map(t => t.verdict || 'NOT_RUN');
          testStatus = vs.reduce((a, b) => (VERDICT_RANK[b] > VERDICT_RANK[a] ? b : a));
          if (testStatus === 'NA') testStatus = 'NA_TEST';
        }
        const isLeaf = !next;
        const info = {
          uid, id: r.id, version: r.version, title: r.title, doc: doc.key, docName: doc.name, level: i, applicable,
          status: isLeaf ? null : status, matrix: matrixLinks,
          children: [...children.values()].map(c => ({ ...c, via: [...c.via] })),
          tests: tlinks, testStatus, isLeaf, issues: /** @type {Issue[]} */ ([])
        };
        reqs.set(uid, info);
        const add = (/** @type {Issue} */ is) => { is.uid = uid; is.level = i; info.issues.push(is); issues.push(is); };
        const who = `${r.id}${r.version ? '/' + r.version : ''}`;
        const target = next ? `« ${next.name} »` : input.testsName || 'les tests';

        if (!isLeaf) {
          if (applicable && status === 'NONE') add({ type: 'uncovered', severity: 'warning', message: `${who} n'est couverte par aucune exigence du niveau ${target}.` });
          for (const m of docMatrices) {
            const relevant = !m.childDocs.length || m.childDocs.some(d => nextKeys.has(d.key));
            if (applicable && relevant && !m.entries.some(e => e.parentId === r.id)) add({ type: 'matrix-missing', severity: 'warning', message: `${who} est absente de la matrice ${m.name}.`, file: m.file });
          }
          for (const x of matrixLinks) {
            if (x.stale) add({ type: 'stale-coverage', severity: 'warning', message: `${who} : la matrice ${x.name} couvre la version ${x.parentVersion} (version courante ${r.version}).`, file: x.file, row: x.row });
            if (x.status === 'NC') add({ type: 'non-compliant', severity: 'warning', message: `${who} déclarée non conforme (NC) dans ${x.name}.`, file: x.file, row: x.row });
            if (x.status === 'PC') add({ type: 'partial', severity: 'info', message: `${who} partiellement conforme (PC) dans ${x.name}.`, file: x.file, row: x.row });
            if (x.status === 'TR') add({ type: 'transferred', severity: 'info', message: `${who} transférée (TR) dans ${x.name}.`, file: x.file, row: x.row });
            if (!applicable && (x.status === 'C' || x.status === 'PC')) add({ type: 'applicability', severity: 'info', message: `${who} n'est pas applicable (${lv.applicabilityExpr}) mais est déclarée ${STATUS_LABEL[x.status]} dans ${x.name}.`, file: x.file, row: x.row });
            if (applicable && x.status === 'NA') add({ type: 'applicability', severity: 'warning', message: `${who} est applicable mais déclarée N/A dans ${x.name}.`, file: x.file, row: x.row });
          }
          for (const c of children.values()) if (c.stale) {
            const cr = model.byUid.get(c.uid);
            add({ type: 'stale-coverage', severity: 'warning', message: `${who} : ${cr?.id} cite la version ${c.citedVersion} (version courante ${r.version}).` });
          }
          const refChildren = [...children.values()].filter(c => c.via.has('reference'));
          if (declared.length && declared.every(s => s === 'NC' || s === 'NA') && refChildren.length) {
            add({ type: 'status-contradiction', severity: 'warning', message: `${who} est déclarée ${declared.map(s => STATUS_LABEL[s]).join('/')} mais est citée par ${refChildren.map(c => model.byUid.get(c.uid)?.id).join(', ')}.` });
          }
          if (declared.some(s => s === 'C' || s === 'PC') && !children.size) {
            add({ type: 'declared-without-link', severity: 'info', message: `${who} est déclarée ${declared.filter(s => s === 'C' || s === 'PC').map(s => STATUS_LABEL[s]).join('/')} mais aucune exigence du niveau ${target} ne la cite.` });
          }
          if (!applicable && !declared.length && children.size) add({ type: 'applicability', severity: 'info', message: `${who} n'est pas applicable (${lv.applicabilityExpr}) mais est couverte par ${[...children.values()].map(c => model.byUid.get(c.uid)?.id).join(', ')}.` });
        } else if (applicable && !tlinks.length) {
          add({ type: 'untested', severity: 'warning', message: `${who} n'est couverte par aucun test.` });
        }
        for (const t of tlinks) {
          if (t.stale) add({ type: 'stale-test', severity: 'warning', message: `${who} : le test ${t.id} (${t.source}) porte sur la version ${t.citedVersion} (version courante ${r.version}).`, test: t.key });
          if (t.verdict === 'FAIL' || t.verdict === 'BLOCKED') add({ type: 'test-failed', severity: 'warning', message: `${who} : test ${t.id} ${t.verdict === 'FAIL' ? 'en échec' : 'bloqué'} (${t.source}).`, test: t.key });
          if (isLeaf && applicable && (!t.verdict || t.verdict === 'NOT_RUN')) add({ type: 'test-not-run', severity: 'info', message: `${who} : test ${t.id} non exécuté (${t.source}).`, test: t.key });
        }
      }
    }
  }

  // 5. Statistiques par document (vers le niveau suivant, ou vers les tests)
  const stats = levels.flatMap(lv => lv.docs.map(d => {
    const list = d.requirements.map(r => reqs.get(r.uid)).filter(Boolean);
    const counts = /** @type {Record<string, number>} */ ({});
    let notApplicable = 0;
    for (const x of list) {
      if (!x.applicable) { notApplicable++; continue; }
      const k = x.isLeaf ? x.testStatus : x.status;
      counts[k] = (counts[k] || 0) + 1;
    }
    return { level: lv.index, doc: d.key, docName: d.name, total: list.length, applicable: list.length - notApplicable, notApplicable, counts, target: lv.index + 1 < L ? levels[lv.index + 1].name : (input.testsName || 'Tests') };
  }));

  return {
    levels: levels.map(l => ({ name: l.name, index: l.index, docs: l.docs.map(d => ({ key: d.key, name: d.name })), applicability: l.applicabilityExpr })),
    testsName: input.testsName || 'Tests',
    reqs, issues, tests, matrices: matrices.map(m => ({ file: m.file, name: m.name, error: m.error, parentDocs: m.parentDocs.map(d => d.name), childDocs: m.childDocs.map(d => d.name), columns: m.columns, count: m.entries.length })),
    stats, docLevel, docByKey
  };
}

module.exports = { buildTraceability, LABELS, ISSUE_TYPES, RANK };
