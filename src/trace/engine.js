// @ts-check
'use strict';

/**
 * Moteur de traçabilité : couverture niveau par niveau (spécifications de haut niveau → … → tests),
 * à partir des matrices de compliance, des références entre exigences et des tests.
 * Indépendant de VS Code.
 *
 * La couverture est évaluée pour chaque document du niveau suivant (« cible »). Pour chaque cible,
 * l'exigence est applicable ou non :
 *   - filtre d'applicabilité du niveau (`applicability`, syntaxe du filtre par attributs) : non applicable partout ;
 *   - attribut d'applicabilité de l'exigence parent (`applicabilityAttribute`) : Oui / Non, ou liste des documents
 *     enfants concernés (nom, famille ou alias du document) ;
 *   - matrice de compliance : statut N/A pour ce document, ou colonne « exigence enfant » qui cite des exigences
 *     d'autres documents de la même matrice → non applicable à ce document. Un autre statut → applicable.
 *   La matrice l'emporte sur l'attribut ; un désaccord est signalé.
 * Statut d'une cible : NA (non applicable), C, PC, NC, TR (matrice ; le meilleur si plusieurs lignes),
 * LINK (citée sans statut déclaré), NONE (non couverte). Sans matrice déclarée entre le document et ce document
 * enfant (option complianceWithoutMatrix, active par défaut), la compliance découle de la traçabilité de l'enfant :
 * C si une exigence enfant cite la version courante (source « trace »).
 * Statut de l'exigence : le plus défavorable des cibles où elle est applicable ; si l'applicabilité n'est connue
 * pour aucune cible, le meilleur des cibles (un seul document enfant suffit). NA si non applicable à toutes.
 * Statut de test (dernier niveau, et pour toute exigence citée par des tests) :
 *   PASS, STALE (réussi, mais sur une version obsolète de l'exigence), FAIL, BLOCKED, NOT_RUN (couverte mais pas de résultat), UNTESTED.
 */

const { matchesGlob } = require('../core/fileOverrides');
const { specFamily, compareVersions, sameVersion } = require('../core/model');
const { parseFilter, matchesFilter, fold } = require('../core/attrFilter');
const { globMatchesDoc } = require('./globs');
const { STATUS_LABEL } = require('./matrix');
const { VERDICT_RANK } = require('./tests');

/**
 * @typedef {import('../core/parser').Requirement} Requirement
 * @typedef {import('../core/model').Spec} Spec
 * @typedef {import('./matrix').Matrix} Matrix
 * @typedef {import('./matrix').MatrixEntry} MatrixEntry
 * @typedef {import('./tests').TestCase} TestCase
 * @typedef {string | { files: string, alias?: string | string[], applicability?: string, filter?: string }} DocPattern
 * @typedef {{ name: string, documents: DocPattern[], applicability?: string, applicabilityAttribute?: string, filter?: string, allVersions?: boolean }} LevelConfig
 * @typedef {{ file: string, name: string, parent?: string | string[], child?: string | string[], matrix?: Matrix, error?: string }} MatrixInput
 * @typedef {{ type: string, severity: 'error'|'warning'|'info', message: string, uid?: string, file?: string, row?: number, test?: string, level?: number }} Issue
 */

const RANK = { C: 5, PC: 4, TR: 3, NC: 2, NA: 1 };
/** Ordre du plus défavorable au plus favorable (statut d'une exigence applicable à plusieurs documents). */
const WORST = { NONE: 0, UNLINKED: 0.5, NC: 1, PC: 2, LINK: 3, TR: 4, C: 5 };

const ALL_VALUES = /^(oui|yes|y|o|x|tous|toutes|tout|all|applicable|true|vrai)$/;
const NONE_VALUES = /^(non|no|n|n ?\/ ?a|na|aucun|aucune|none|sans objet|non applicable|false|faux|-|—)$/;
const norm = (/** @type {string} */ s) => fold(s).replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Applicabilité déclarée par un attribut de l'exigence parent.
 * @param {Requirement} r @param {string} key nom de l'attribut
 * @param {{ doc: Spec, alias: string[] }[]} targets documents du niveau suivant
 * @returns {null | { all?: boolean, none?: boolean, ignored?: boolean, docs?: Set<string>, unknown?: string[], raw: string, key: string }}
 */
function attributeApplicability(r, key, targets) {
  const a = r.attributes.find(x => fold(x.key) === fold(key));
  if (!a) return null;
  const v = fold(a.value);
  if (!v) return null;
  if (ALL_VALUES.test(v)) return { all: true, raw: a.value, key: a.key };
  if (NONE_VALUES.test(v)) return { none: true, raw: a.value, key: a.key };
  const tokens = a.value.split(/[,;\n|+]|\s+(?:et|and)\s+/i).map(t => t.trim()).filter(Boolean);
  const docs = new Set(), unknown = [];
  for (const raw of tokens) {
    const t = norm(raw);
    if (!t) continue;
    const hit = targets.filter(({ doc, alias }) => alias.some(x => norm(x) === t)
      || ` ${norm(doc.name)} `.includes(` ${t} `) || ` ${norm(specFamily(doc.path))} `.includes(` ${t} `) || matchesGlob(raw, doc.name));
    for (const h of hit) docs.add(h.doc.key);
    if (!hit.length) unknown.push(raw);
  }
  // Aucune valeur ne désigne un document enfant (ex. « 1.0 ») : l'attribut ne dit rien de l'applicabilité par document
  if (!docs.size) return { ignored: true, unknown, raw: a.value, key: a.key };
  return { docs, unknown, raw: a.value, key: a.key };
}

/** Libellés des statuts (couverture et tests). */
const LABELS = {
  C: 'Conforme (C)', PC: 'Partiellement conforme (PC)', NC: 'Non conforme (NC)', NA: 'Non applicable (N/A)', TR: 'Transférée (TR)',
  LINK: 'Liée (sans statut déclaré)', UNLINKED: 'Déclarée couverte sans lien (aucune exigence enfant ni test)', NONE: 'Non couverte',
  PASS: 'Test réussi', FAIL: 'Test en échec', BLOCKED: 'Test bloqué', NOT_RUN: 'Test non exécuté', STALE: 'Test réussi sur une version obsolète', UNTESTED: 'Non testée', NA_TEST: 'Test non applicable'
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
  'duplicate-id': 'Identifiant défini dans plusieurs niveaux',
  'skip-level': 'Tracées en sautant un niveau',
  config: 'Configuration'
};

/**
 * @param {{
 *   model: import('../core/model').SpecModel,
 *   levels: LevelConfig[], applicability?: string, applicabilityAttribute?: string, filter?: string, complianceWithoutMatrix?: boolean,
 *   matrices: MatrixInput[], tests: TestCase[], testsName?: string,
 *   checkVersions?: boolean
 * }} input
 */
function buildTraceability(input) {
  const { model } = input;
  const checkVersions = input.checkVersions !== false;
  // Sans matrice entre un document et un document enfant, la compliance découle de la traçabilité de l'enfant
  const traceCompliance = input.complianceWithoutMatrix !== false;
  /** @type {Issue[]} */ const issues = [];
  const specs = [...model.specs.values()].filter(s => !s.error);
  /** Identifiants exclus du périmètre par un filtre (« filter ») : ni couverts, ni signalés comme inconnus. */
  /** @type {Set<string>} */ const outOfScope = new Set();
  /** @type {Map<string, any>} */ const scopeFilters = new Map();

  // 1. Documents de chaque niveau (dernière version de chaque document, sauf allVersions)
  /** @type {Map<string, number>} */ const docLevel = new Map();
  const levels = input.levels.map((lv, i) => {
    const patterns = (lv.documents || []).map(d => typeof d === 'string' ? { files: d, alias: [], applicability: undefined, filter: undefined } : { files: d.files, alias: d.alias ? [].concat(/** @type {any} */ (d.alias)) : [], applicability: d.applicability, filter: d.filter });
    const matching = (/** @type {Spec} */ s) => patterns.filter(g => globMatchesDoc(g.files, s.name, s.path));
    let docs = specs.filter(s => matching(s).length);
    if (!lv.allVersions) {
      /** @type {Map<string, Spec>} */ const latest = new Map();
      for (const d of docs) {
        const fam = specFamily(d.path), cur = latest.get(fam);
        if (!cur || compareVersions(d.path, cur.path) > 0) latest.set(fam, d);
      }
      docs = [...latest.values()];
    }
    const base = (/** @type {Spec} */ d) => d.name.split(/[\\/]/).pop() || d.name;
    docs.sort((a, b) => base(a).localeCompare(base(b), undefined, { numeric: true }));
    // Périmètre (« filter », document > niveau > défaut) : seules les exigences qui y répondent sont prises en compte ;
    // les autres sont ignorées comme si elles n'existaient pas (pas de couverture, pas d'incohérence).
    docs = docs.map(d => {
      const own = matching(d).find(g => g.filter !== undefined && g.filter !== null);
      const expr = String(own ? own.filter : lv.filter ?? input.filter ?? '').trim();
      if (!expr) return d;
      let f = scopeFilters.get(expr);
      if (f === undefined) {
        try { f = parseFilter(expr); } catch (e) {
          f = null;
          issues.push({ type: 'config', severity: 'error', message: `${own ? d.name : `Niveau « ${lv.name} »`} : filtre « filter » invalide (${/** @type {Error} */ (e).message}).`, level: i });
        }
        scopeFilters.set(expr, f);
      }
      if (!f) return d;
      const kept = d.requirements.filter(q => matchesFilter(q, f, d.name));
      if (kept.length === d.requirements.length) return d;
      const keptIds = new Set(kept.map(q => q.id));
      for (const q of d.requirements) if (!keptIds.has(q.id)) outOfScope.add(q.id);
      return /** @type {Spec} */ ({ ...d, requirements: kept, byId: new Map([...d.byId].filter(([id]) => keptIds.has(id))), scopeFilter: expr, excludedCount: d.requirements.length - kept.length, orig: d });
    });
    for (const d of docs) {
      if (docLevel.has(d.key) && docLevel.get(d.key) !== i) {
        issues.push({ type: 'config', severity: 'warning', message: `${d.name} appartient à deux niveaux (« ${input.levels[/** @type {number} */ (docLevel.get(d.key))].name} » et « ${lv.name} »).`, level: i });
      } else docLevel.set(d.key, i);
    }
    if (!docs.length) issues.push({ type: 'config', severity: 'warning', message: `Niveau « ${lv.name} » : aucun document indexé ne correspond à ${JSON.stringify(lv.documents)}.`, level: i });
    // Filtre d'applicabilité de chaque document : celui du document (motif) > celui du niveau > celui par défaut.
    // Il SÉLECTIONNE les exigences applicables : une exigence qui n'y répond pas n'est pas applicable.
    // Le filtre par défaut (racine) ne vaut que pour les documents enfants sans matrice ; un filtre de niveau ou de
    // document s'applique partout.
    /** @type {Map<string, { expr: string, filter: any, source: 'document' | 'level' | 'default' }>} */ const docFilters = new Map();
    /** @type {Map<string, any>} */ const parsed = new Map();
    const compile = (/** @type {string} */ expr, /** @type {string} */ where) => {
      if (!expr) return null;
      if (parsed.has(expr)) return parsed.get(expr);
      let f = null;
      try { f = parseFilter(expr); } catch (e) {
        issues.push({ type: 'config', severity: 'error', message: `${where} : filtre d'applicabilité invalide (${/** @type {Error} */ (e).message}).`, level: i });
      }
      parsed.set(expr, f);
      return f;
    };
    for (const d of docs) {
      const own = matching(d).find(g => g.applicability !== undefined && g.applicability !== null);
      const expr = own ? String(own.applicability) : lv.applicability ?? input.applicability ?? '';
      const source = own ? 'document' : lv.applicability !== undefined && lv.applicability !== null ? 'level' : 'default';
      docFilters.set(d.key, { expr, filter: compile(expr, own ? `${d.name}` : `Niveau « ${lv.name} »`), source });
    }
    const expr = lv.applicability ?? input.applicability ?? '';
    const alias = new Map(docs.map(d => [d.key, matching(d).flatMap(g => g.alias)]));
    return { name: lv.name, index: i, docs, docFilters, applicabilityExpr: expr, alias, attribute: lv.applicabilityAttribute ?? input.applicabilityAttribute ?? '' };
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
    const out = { file: mi.file, name: mi.name, error: mi.error, childConfigured: false, parentDocs: /** @type {Spec[]} */ ([]), childDocs: /** @type {Spec[]} */ ([]), entries: /** @type {MatrixEntry[]} */ ([]), columns: mi.matrix?.columns, warnings: [...(mi.matrix?.warnings || [])] };
    if (mi.error || !mi.matrix) { issues.push({ type: 'matrix-config', severity: 'error', message: `${mi.name} : ${mi.error || 'illisible'}`, file: mi.file }); return out; }
    out.entries = mi.matrix.entries;
    const allDocs = levels.flatMap(l => l.docs);
    const globs = (/** @type {any} */ g) => (Array.isArray(g) ? g : g ? [g] : []);
    if (globs(mi.parent).length) out.parentDocs = allDocs.filter(d => globs(mi.parent).some(g => globMatchesDoc(g, d.name, d.path)));
    else {
      // Déduit : document(s) contenant le plus d'identifiants parents
      const score = new Map();
      for (const e of out.entries) for (const d of allDocs) if ((/** @type {any} */ (d).orig || d).byId.has(e.parentId)) score.set(d, (score.get(d) || 0) + 1);
      const best = Math.max(0, ...score.values());
      out.parentDocs = [...score].filter(([, n]) => n === best && n > 0).map(([d]) => d);
    }
    out.childConfigured = globs(mi.child).length > 0;
    if (out.childConfigured) out.childDocs = allDocs.filter(d => globs(mi.child).some(g => globMatchesDoc(g, d.name, d.path)));
    else {
      const ids = new Set(out.entries.flatMap(e => e.childIds.map(c => c.id)));
      out.childDocs = allDocs.filter(d => [...ids].some(id => d.byId.has(id)));
    }
    if (!out.parentDocs.length) issues.push({ type: 'matrix-config', severity: 'error', message: `${mi.name} : document parent introuvable${globs(mi.parent).length ? ` pour ${JSON.stringify(mi.parent)}` : ' (aucun identifiant de la matrice dans les niveaux) — précisez « parent »'}.`, file: mi.file });
    if (!out.childDocs.length) issues.push({ type: 'matrix-config', severity: 'warning', message: out.childConfigured
      ? `${mi.name} : aucun document indexé ne correspond à « child » ${JSON.stringify(mi.child)}.`
      : `${mi.name} : document enfant non défini — ajoutez une colonne « exigence enfant » ou précisez « child » dans la configuration.`, file: mi.file });
    for (const w of out.warnings) issues.push({ type: 'matrix-config', severity: 'warning', message: `${mi.name} : ${w}`, file: mi.file });
    // Contrôles ligne à ligne
    /** @type {Map<string, MatrixEntry>} */ const seen = new Map();
    for (const e of out.entries) {
      // Exigence hors périmètre (« filter ») : ligne ignorée
      if (outOfScope.has(e.parentId) && !findIn(out.parentDocs.length ? out.parentDocs : allDocs, e.parentId)) continue;
      if (out.parentDocs.length && !findIn(out.parentDocs, e.parentId)) {
        issues.push({ type: 'matrix-unknown-parent', severity: 'warning', message: `${mi.name} (ligne ${e.row}) : ${e.parentId} n'existe pas dans ${out.parentDocs.map(d => d.name).join(', ')}.`, file: mi.file, row: e.row });
      }
      for (const c of e.childIds) {
        if (!outOfScope.has(c.id) && !findIn(out.childDocs.length ? out.childDocs : allDocs, c.id)) issues.push({ type: 'matrix-unknown-child', severity: 'warning', message: `${mi.name} (ligne ${e.row}) : exigence enfant ${c.id} introuvable.`, file: mi.file, row: e.row });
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
      // Le plus récent (date) ; un résultat daté l'emporte sur un résultat sans date ; sinon le dernier lu
      if (!p || (r.date && p.date ? r.date >= p.date : !!r.date || !p.date)) lastBySource.set(r.source, r);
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
    if (!knownIds.has(q.id) && !outOfScope.has(q.id)) issues.push({ type: 'test-unknown-req', severity: 'warning', message: `Test ${t.id} (${t.source}) : exigence ${q.id} introuvable dans les niveaux de spécification.`, test: t.key, file: t.file });
  }

  // 4. Couverture de chaque exigence
  /** Exigences de chaque niveau, par identifiant cité. @type {Map<number, Map<string, Requirement[]>>} */
  const citers = new Map();
  const citersOf = (/** @type {number} */ lvl, /** @type {string} */ id) => {
    if (lvl >= L) return [];
    let m = citers.get(lvl);
    if (!m) {
      m = new Map();
      for (const d of levels[lvl].docs) for (const q of d.requirements) for (const id2 of new Set(q.occurrences.map(o => o.id))) {
        if (!m.has(id2)) m.set(id2, []);
        /** @type {Requirement[]} */ (m.get(id2)).push(q);
      }
      citers.set(lvl, m);
    }
    return m.get(id) || [];
  };
  // Identifiants d'un niveau redéfinis dans un autre niveau (en-tête d'exigence parent recopié dans un document enfant…)
  for (let i = 0; i < L; i++) for (let j = i + 1; j < L; j++) {
    const ids = new Map(levels[i].docs.flatMap(d => d.requirements.map(q => [q.id, d])));
    for (const d of levels[j].docs) for (const q of d.requirements) if (ids.has(q.id)) {
      issues.push({ type: 'duplicate-id', severity: 'warning', uid: q.uid, level: j,
        message: `${q.id} est défini à la fois dans ${ids.get(q.id)?.name} (${levels[i].name}) et dans ${d.name} (${levels[j].name}) : en-tête de l'exigence parent recopié ? Ces exigences sont traitées séparément.` });
    }
  }

  /** @type {Map<string, any>} */ const reqs = new Map();
  for (let i = 0; i < L; i++) {
    const lv = levels[i];
    const next = i + 1 < L ? levels[i + 1] : null;
    const nextDocs = next ? next.docs : [];
    const nextKeys = new Set(nextDocs.map(d => d.key));
    const targetDefs = nextDocs.map(d => ({ doc: d, alias: /** @type {string[]} */ (next?.alias.get(d.key) || []) }));
    const docName = (/** @type {string} */ k) => docByKey.get(k)?.name || k;
    for (const doc of lv.docs) {
      const docMatrices = matrices.filter(m => m.parentDocs.includes(doc));
      for (const r of doc.requirements) {
        const uid = /** @type {string} */ (r.uid);
        const who = `${r.id}${r.version ? '/' + r.version : ''}`;
        const df = /** @type {{ expr: string, filter: any, source: string }} */ (lv.docFilters.get(doc.key));
        const filterNA = !!df?.filter && !matchesFilter(r, df.filter, doc.name);
        const filterLabel = `filtre ${df?.expr || ''}${df?.source === 'document' ? ` (${doc.name.split(/[\\/]/).pop()})` : ''}`;
        const attr = lv.attribute && next ? attributeApplicability(r, lv.attribute, targetDefs) : null;
        const attrLeaf = lv.attribute && !next ? attributeApplicability(r, lv.attribute, []) : null;
        // Liens par référence : exigences du niveau suivant qui citent r
        /** @type {Map<string, { uid: string, doc: string, via: Set<string>, citedVersion?: string, stale?: boolean }>} */ const children = new Map();
        // Recherche directe dans les exigences du niveau suivant (indépendante de la résolution des références
        // du modèle, qui préfère une définition locale : un document enfant qui recopie l'en-tête de l'exigence
        // parent la « masquerait » sinon).
        for (const c of citersOf(i + 1, r.id)) {
          const occ = c.occurrences.filter(o => o.id === r.id && o.version);
          const cited = occ[0]?.version;
          const stale = checkVersions && !!cited && !!r.version && !sameVersion(cited, r.version);
          const ch = children.get(/** @type {string} */ (c.uid)) || { uid: /** @type {string} */ (c.uid), doc: /** @type {string} */ (c.specKey), via: new Set(), citedVersion: cited, stale };
          ch.via.add('reference');
          children.set(/** @type {string} */ (c.uid), ch);
        }
        // Traces directes depuis un niveau plus bas (niveau intermédiaire sauté : SDD → SYS)
        /** @type {{ uid: string, doc: string, level: number, via: string[], citedVersion?: string, stale: boolean, skip: true }[]} */ const deep = [];
        for (let j = i + 2; j < L; j++) for (const c of citersOf(j, r.id)) {
          const cited = c.occurrences.find(o => o.id === r.id && o.version)?.version;
          deep.push({ uid: /** @type {string} */ (c.uid), doc: /** @type {string} */ (c.specKey), level: j, via: ['reference'], citedVersion: cited,
            stale: checkVersions && !!cited && !!r.version && !sameVersion(cited, r.version), skip: true });
        }
        const hasTests = (testsByReq.get(r.id) || []).length > 0;
        // Lignes de matrices, avec les documents enfants auxquels chacune s'applique
        const matrixLinks = [];
        for (const m of docMatrices) {
          const scope = (m.childDocs.length || m.childConfigured ? m.childDocs : nextDocs).map(d => d.key).filter(k => nextKeys.has(k) || !nextKeys.size);
          for (const e of m.entries.filter(x => x.parentId === r.id)) {
            const stale = checkVersions && !!e.parentVersion && !!r.version && !sameVersion(e.parentVersion, r.version);
            const childDocsOfRow = new Set();
            for (const cid of e.childIds) {
              const c = findIn(m.childDocs.length || m.childConfigured ? m.childDocs : nextDocs, cid.id);
              if (!c) continue;
              childDocsOfRow.add(c.specKey);
              const ch = children.get(/** @type {string} */ (c.uid)) || { uid: /** @type {string} */ (c.uid), doc: /** @type {string} */ (c.specKey), via: new Set() };
              ch.via.add('matrix');
              children.set(/** @type {string} */ (c.uid), ch);
            }
            matrixLinks.push({
              file: m.file, name: m.name, status: e.status, raw: e.rawStatus, row: e.row, extra: e.extra, parentVersion: e.parentVersion, stale,
              childDocs: m.childDocs.map(d => d.key), scope,
              // Une colonne « exigence enfant » renseignée limite la ligne aux documents de ces exigences
              docs: childDocsOfRow.size ? [...childDocsOfRow] : scope
            });
          }
        }
        const isLeaf = !next;

        // Cibles : un document du niveau suivant
        /** @type {Issue[]} */ const pending = [];
        const targets = isLeaf ? [] : nextDocs.map(d => {
          const rows = matrixLinks.filter(x => x.docs.includes(d.key));
          const kids = [...children.values()].filter(c => c.doc === d.key);
          // TR (transférée) : l'exigence est couverte ailleurs → non applicable à ce document, comme N/A
          const declared = rows.filter(x => x.status && x.status !== 'NA' && x.status !== 'TR');
          const naRows = rows.filter(x => x.status === 'NA' || x.status === 'TR');
          const excluded = matrixLinks.filter(x => x.scope.includes(d.key) && !x.docs.includes(d.key));
          /** @type {boolean | null} */ let fromMatrix = null; let matrixBy = '';
          if (declared.length) { fromMatrix = true; matrixBy = `${declared[0].raw} dans ${declared[0].name}`; }
          else if (naRows.length) { fromMatrix = false; matrixBy = `${naRows[0].status === 'TR' ? 'TR (transférée)' : 'N/A'} dans ${naRows[0].name}`; }
          else if (excluded.length) { fromMatrix = false; matrixBy = `${excluded[0].name} (ligne ${excluded[0].row}) cite des exigences d'un autre document`; }
          /** @type {boolean | null} */ let fromAttr = null;
          if (attr?.none) fromAttr = false;
          else if (attr?.docs) fromAttr = attr.docs.has(d.key);
          // Une matrice déclarée couvre-t-elle ce couple document parent → document enfant ? Si oui, c'est elle qui
          // décide de l'applicabilité : le filtre d'applicabilité ne s'applique qu'aux couples sans matrice.
          const hasMatrix = docMatrices.some(m => (m.childDocs.length || m.childConfigured ? m.childDocs : nextDocs).some(x => x.key === d.key));
          const filtered = filterNA && (!hasMatrix || df?.source !== 'default');
          /** @type {boolean | null} */ let applicable = null; let by = '';
          if (filtered) { applicable = false; by = filterLabel; }
          else if (fromMatrix !== null) { applicable = fromMatrix; by = `matrice : ${matrixBy}`; }
          else if (fromAttr !== null) { applicable = fromAttr; by = `attribut ${attr?.key} = ${attr?.raw}`; }
          // Filtre d'applicabilité déclaré et satisfait, mais N/A dans la matrice : non applicable (la matrice fait foi), signalé
          const na = naRows.find(x => x.status === 'NA');
          if (df?.filter && !filterNA && !declared.length && na) {
            pending.push({ type: 'applicability', severity: 'warning', file: na.file, row: na.row,
              message: `${who} est applicable selon le filtre ${df.expr} mais est déclarée N/A pour ${d.name} dans ${na.name} (ligne ${na.row}) : considérée non applicable.` });
          }
          if (!filtered && fromMatrix !== null && fromAttr !== null && fromMatrix !== fromAttr) {
            const src = fromMatrix ? declared[0] : (naRows[0] || excluded[0]);
            pending.push({ type: 'applicability', severity: 'warning', file: src?.file, row: src?.row,
              message: fromAttr
                ? `${who} est applicable à ${d.name} (${attr?.key} = ${attr?.raw}) mais la matrice la déclare non applicable (${matrixBy}).`
                : `${who} n'est pas applicable à ${d.name} (${attr?.key} = ${attr?.raw}) mais la matrice la déclare ${matrixBy}.` });
          }
          let status, source = 'matrix';
          if (applicable === false) status = 'NA';
          else if (declared.length) {
            status = declared.map(x => /** @type {string} */ (x.status)).reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
            // Déclarée C / PC dans la matrice mais rien ne la couvre réellement : ni exigence enfant de ce document,
            // ni trace directe d'un niveau plus bas, ni test → « sans lien » (avertissement), pas « conforme »
            if ((status === 'C' || status === 'PC') && !kids.length && !deep.length && !hasTests) status = 'UNLINKED';
          }
          else if (kids.length && !hasMatrix && traceCompliance) {
            // Pas de matrice : conforme si une exigence enfant cite la version courante (sinon simple lien, signalé obsolète)
            source = 'trace';
            status = kids.some(k => !children.get(k.uid)?.stale) ? 'C' : 'LINK';
          }
          else status = kids.length ? 'LINK' : 'NONE';
          return { doc: d.key, docName: d.name, applicable, by, status, source, hasMatrix, filtered, kids: kids.map(k => k.uid), rows: rows.map(x => matrixLinks.indexOf(x)) };
        });
        // N/A ou transférée (TR) sans autre statut déclaré (C, PC, NC) : aucune exigence enfant n'est attendue →
        // non applicable aussi aux documents enfants dont l'applicabilité n'est pas précisée (autre document sans matrice)
        const naRow = matrixLinks.find(x => x.status === 'NA') || matrixLinks.find(x => x.status === 'TR');
        if (naRow && !matrixLinks.some(x => x.status && x.status !== 'TR' && x.status !== 'NA')) {
          for (const t of targets) if (t.applicable === null) {
            t.applicable = false; t.status = 'NA';
            t.by = `matrice : ${naRow.status === 'TR' ? 'TR (transférée)' : 'N/A'} dans ${naRow.name}`;
          }
        }
        const required = targets.filter(t => t.applicable === true);
        const unknown = targets.filter(t => t.applicable === null);
        // Avec des documents enfants, le filtre n'agit que sur les couples sans matrice (déjà pris en compte par cible)
        const filterApplies = isLeaf || !targets.length ? filterNA : targets.some(t => t.filtered);
        let applicable = !(isLeaf || !targets.length ? filterNA : false) && !(isLeaf ? attrLeaf?.none : attr?.none) && !(targets.length && targets.every(t => t.applicable === false));
        /** @type {string | null} */ let status = null;
        if (!isLeaf) {
          if (!targets.length) {
            const declared = matrixLinks.map(x => x.status).filter(Boolean);
            status = declared.length ? declared.reduce((a, b) => (RANK[/** @type {string} */ (b)] > RANK[/** @type {string} */ (a)] ? b : a)) : children.size ? 'LINK' : 'NONE';
          } else if ((filterNA && targets.every(t => t.filtered)) || attr?.none) {
            // Non applicable par le filtre ou l'attribut : statut constaté, pour information
            const st = targets.map(t => t.rows.map(k => matrixLinks[k].status).filter(x => x && x !== 'NA')).flat();
            status = st.length ? st.reduce((a, b) => (RANK[/** @type {string} */ (b)] > RANK[/** @type {string} */ (a)] ? b : a)) : children.size ? 'LINK' : 'NA';
          } else if (!applicable) status = 'NA';
          else if (required.length) status = required.map(t => t.status).reduce((a, b) => (WORST[b] < WORST[a] ? b : a));
          else status = unknown.map(t => t.status).reduce((a, b) => ((RANK[b] || (b === 'LINK' ? 2.5 : 0)) > (RANK[a] || (a === 'LINK' ? 2.5 : 0)) ? b : a), 'NONE');
          // Tracée directement par un niveau plus bas : liée, même sans exigence du niveau intermédiaire
          if (status === 'NONE' && deep.length && !required.length) status = 'LINK';
        }
        // Tests qui citent r
        const tlinks = (testsByReq.get(r.id) || []).map(x => ({
          key: x.test.key, id: x.test.id, name: x.test.name, source: x.test.source, citedVersion: x.version,
          stale: checkVersions && !x.squashVersion && !!x.version && !!r.version && !sameVersion(x.version, r.version),
          verdict: verdictOf.get(x.test.key) || null
        })).map(t => ({ ...t, status: t.stale && t.verdict === 'PASS' ? 'STALE' : t.verdict || 'NOT_RUN' }));
        let testStatus = 'UNTESTED';
        if (tlinks.length) {
          const vs = tlinks.map(t => t.status);
          testStatus = vs.reduce((a, b) => (VERDICT_RANK[b] > VERDICT_RANK[a] ? b : a));
          if (testStatus === 'NA') testStatus = 'NA_TEST';
        }
        const info = {
          uid, id: r.id, version: r.version, title: r.title, doc: doc.key, docName: doc.name, level: i, applicable,
          applicability: filterApplies ? filterLabel : (isLeaf ? attrLeaf : attr) && !(isLeaf ? attrLeaf : attr)?.ignored ? `${(isLeaf ? attrLeaf : attr)?.key} = ${(isLeaf ? attrLeaf : attr)?.raw}` : '',
          status, matrix: matrixLinks, targets,
          children: [...[...children.values()].map(c => ({ ...c, via: [...c.via], level: i + 1 })), ...deep.filter(d => !children.has(d.uid))],
          tests: tlinks, testStatus, isLeaf, issues: /** @type {Issue[]} */ ([])
        };
        reqs.set(uid, info);
        const add = (/** @type {Issue} */ is) => { is.uid = uid; is.level = i; info.issues.push(is); issues.push(is); };
        const target = next ? `« ${next.name} »` : input.testsName || 'les tests';
        const ids = (/** @type {string[]} */ uids) => uids.map(u => model.byUid.get(u)?.id).join(', ');
        for (const is of pending) add(is);
        if (attr?.ignored) add({ type: 'applicability', severity: 'warning', message: `${who} : ${attr.key} = « ${attr.raw} » ne désigne aucun document du niveau ${target} (ni Oui / Non) : attribut ignoré pour l'applicabilité — vérifiez « applicabilityAttribute » dans la configuration.` });
        else if (attr?.unknown?.length) add({ type: 'applicability', severity: 'warning', message: `${who} : ${attr.key} = « ${attr.raw} » — ${attr.unknown.map(x => `« ${x} »`).join(', ')} ne correspond à aucun document du niveau ${target}.` });

        if (!isLeaf) {
          const multi = targets.length > 1;
          if (applicable && !targets.length && status === 'NONE') add({ type: 'uncovered', severity: 'warning', message: `${who} n'est couverte par aucune exigence du niveau ${target}.` });
          if (applicable && targets.length) {
            if (required.length) {
              for (const t of required) if (t.status === 'NONE') add({ type: 'uncovered', severity: 'warning', message: `${who} n'est couverte par aucune exigence de ${t.docName}${t.by ? ` (applicable : ${t.by})` : ''}.` });
            } else if (status === 'NONE') add({ type: 'uncovered', severity: 'warning', message: `${who} n'est couverte par aucune exigence du niveau ${target}.` });
          }
          for (const m of docMatrices) {
            const scope = (m.childDocs.length || m.childConfigured ? m.childDocs : nextDocs).map(d => d.key);
            const concerned = targets.length ? targets.some(t => scope.includes(t.doc) && t.applicable !== false) : true;
            if (applicable && concerned && !m.entries.some(e => e.parentId === r.id)) add({ type: 'matrix-missing', severity: 'warning', message: `${who} est absente de la matrice ${m.name}.`, file: m.file });
          }
          for (const x of matrixLinks) {
            const forDocs = multi ? ` pour ${x.docs.map(docName).join(', ')}` : '';
            if (x.stale) add({ type: 'stale-coverage', severity: 'warning', message: `${who} : la matrice ${x.name} couvre la version ${x.parentVersion} (version courante ${r.version}).`, file: x.file, row: x.row });
            if (x.status === 'NC') add({ type: 'non-compliant', severity: 'warning', message: `${who} déclarée non conforme (NC)${forDocs} dans ${x.name}.`, file: x.file, row: x.row });
            if (x.status === 'PC') add({ type: 'partial', severity: 'info', message: `${who} partiellement conforme (PC)${forDocs} dans ${x.name}.`, file: x.file, row: x.row });
            if (x.status === 'TR') add({ type: 'transferred', severity: 'info', message: `${who} transférée (TR)${forDocs} dans ${x.name}.`, file: x.file, row: x.row });
            if (attr?.none && (x.status === 'C' || x.status === 'PC')) add({ type: 'applicability', severity: 'info', message: `${who} n'est pas applicable (${info.applicability}) mais est déclarée ${STATUS_LABEL[x.status]} dans ${x.name}.`, file: x.file, row: x.row });
          }
          if (deep.length) add({ type: 'skip-level', severity: 'info',
            message: `${who} est tracée directement par ${[...new Set(deep.map(d => `${model.byUid.get(d.uid)?.id} (${levels[d.level].name})`))].join(', ')}, sans passer par le niveau ${target}.` });
          for (const c of deep) if (c.stale) add({ type: 'stale-coverage', severity: 'warning', message: `${who} : ${model.byUid.get(c.uid)?.id} cite la version ${c.citedVersion} (version courante ${r.version}).` });
          for (const c of children.values()) if (c.stale) {
            const cr = model.byUid.get(c.uid);
            add({ type: 'stale-coverage', severity: 'warning', message: `${who} : ${cr?.id} cite la version ${c.citedVersion} (version courante ${r.version}).` });
          }
          // Statut N/A, TR ou NC dans une matrice alors qu'une exigence enfant est liée (citation ou colonne enfant)
          for (const x of matrixLinks) {
            if (x.status !== 'NA' && x.status !== 'TR' && x.status !== 'NC') continue;
            const linked = [...children.values()].filter(c => !x.docs.length || x.docs.includes(c.doc));
            if (!linked.length) continue;
            const how = (/** @type {any} */ c) => c.via.includes ? c.via : [...c.via];
            const list = linked.map(c => `${model.byUid.get(c.uid)?.id}${how(c).includes('reference') ? '' : ' (colonne enfant de la matrice)'}`).join(', ');
            add({ type: 'status-contradiction', severity: 'warning', file: x.file, row: x.row,
              message: `${who} est déclarée ${STATUS_LABEL[/** @type {string} */ (x.status)]} dans ${x.name} (ligne ${x.row}) mais est liée à ${list}.` });
          }
          if (targets.length) {
            for (const t of targets) {
              const refKids = t.kids.filter(u => children.get(u)?.via.has('reference'));
              const rows = t.rows.map(k => matrixLinks[k]);
              const inDoc = multi ? ` pour ${t.docName}` : '';
              const dc = rows.filter(x => x.status === 'C' || x.status === 'PC');
              if (t.filtered && dc.length) add({ type: 'applicability', severity: 'info', file: dc[0].file, row: dc[0].row, message: `${who} n'est pas applicable (${t.by}) mais est déclarée ${STATUS_LABEL[/** @type {string} */ (dc[0].status)]} dans ${dc[0].name}.` });
              // (N/A, TR, NC de matrice : signalés ci-dessus, ligne par ligne)
              if (t.applicable === false && refKids.length && !rows.some(x => x.status === 'NA')) {
                add({ type: 'applicability', severity: 'info', message: `${who} n'est pas applicable à ${t.docName} (${t.by}) mais est citée par ${ids(refKids)}.` });
              }
              const dl = rows.filter(x => x.status === 'C' || x.status === 'PC');
              if (dl.length && !t.kids.length) add({ type: 'declared-without-link', severity: t.status === 'UNLINKED' ? 'warning' : 'info', file: dl[0].file, row: dl[0].row,
                message: `${who} est déclarée ${[...new Set(dl.map(x => STATUS_LABEL[/** @type {string} */ (x.status)]))].join('/')}${inDoc} dans ${dl[0].name} mais aucune exigence de ${t.docName} ne la cite${t.status === 'UNLINKED' ? ' et aucun test ne la vérifie' : ''}.` });
            }
          }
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

  // Exigences parents (sens inverse des liens enfants)
  for (const info of reqs.values()) info.parents = [];
  for (const info of reqs.values()) for (const c of info.children) {
    const ch = reqs.get(c.uid);
    if (ch) ch.parents.push({ uid: info.uid, id: info.id, level: info.level, skip: !!c.skip, via: c.via, citedVersion: c.citedVersion, stale: !!c.stale,
      status: (info.targets.find((/** @type {any} */ t) => t.doc === ch.doc) || {}).status || info.status,
      applicable: (info.targets.find((/** @type {any} */ t) => t.doc === ch.doc) || {}).applicable ?? null });
  }

  // Parent direct (niveau juste au-dessus) d'abord, puis les traces directes des niveaux plus hauts
  for (const info of reqs.values()) info.parents.sort((/** @type {any} */ a, /** @type {any} */ b) => b.level - a.level);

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
    return { level: lv.index, doc: d.key, docName: d.name, total: list.length, applicable: list.length - notApplicable, notApplicable, outOfScope: /** @type {any} */ (d).excludedCount || 0, scopeFilter: /** @type {any} */ (d).scopeFilter || '', counts, target: lv.index + 1 < L ? levels[lv.index + 1].name : (input.testsName || 'Tests') };
  }));

  return {
    levels: levels.map(l => ({ name: l.name, index: l.index, docs: l.docs.map(d => ({ key: d.key, name: d.name })), applicability: l.applicabilityExpr, applicabilityAttribute: l.attribute })),
    testsName: input.testsName || 'Tests',
    reqs, issues, tests, matrices: matrices.map(m => ({ file: m.file, name: m.name, error: m.error, parentDocs: m.parentDocs.map(d => d.name), childDocs: m.childDocs.map(d => d.name), columns: m.columns, count: m.entries.length })),
    stats, docLevel, docByKey
  };
}

module.exports = { buildTraceability, attributeApplicability, LABELS, ISSUE_TYPES, RANK, WORST };
