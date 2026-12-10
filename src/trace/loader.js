// @ts-check
'use strict';

/**
 * Chargement des sources de traçabilité décrites par la configuration (.specnav/traceability.json) :
 * matrices, tests Robot Framework, résultats Robot (output.xml), rapports PDF, tableaux de tests
 * (export Squash TM…) et API REST Squash TM. Indépendant de VS Code : la recherche de fichiers, la
 * lecture des lignes de PDF et l'accès réseau sont injectés.
 *
 * @typedef {{
 *   levels: import('./engine').LevelConfig[], applicability?: string,
 *   matrices?: { file: string, parent?: string|string[], child?: string|string[], sheet?: string, columns?: import('./matrix').ColumnNames }[],
 *   tests?: {
 *     name?: string, testIdPattern?: string,
 *     robot?: string[], robotResults?: string[],
 *     reports?: { files: string, testPattern?: string, verdictPattern?: string }[],
 *     tables?: { files: string, sheet?: string, columns?: Record<string, string>, source?: string, requirements?: string | string[] }[],
 *     campaigns?: { files: string, sheet?: string, columns?: Record<string, string>, source?: string }[],
 *     squash?: { url: string, projectId?: number, projectName?: string, iterations?: number[], username?: string, enabled?: boolean }
 *   },
 *   checkVersions?: boolean
 * }} TraceConfig
 */

const fs = require('fs');
const path = require('path');
const { readTable } = require('./tables');
const { fold } = require('../core/attrFilter');
const { parseMatrix, pdfMatrixPredicates } = require('./matrix');
const T = require('./tests');

/** Sources de fichiers lues avec leur date, pour le cache. */
class FileCache {
  constructor() { /** @type {Map<string, { mtime: number, value: any }>} */ this.map = new Map(); }
  async get(/** @type {string} */ file, /** @type {string} */ kind, /** @type {() => Promise<any>} */ load) {
    const st = await fs.promises.stat(file);
    const k = kind + '|' + file;
    const c = this.map.get(k);
    if (c && c.mtime === st.mtimeMs) return c.value;
    const value = await load();
    this.map.set(k, { mtime: st.mtimeMs, value });
    return value;
  }
}

/**
 * @param {TraceConfig} cfg
 * @param {{
 *   root: string,
 *   findFiles: (globs: string[]) => Promise<string[]>,
 *   idRe: RegExp, knownIds?: (text: string) => { id: string, version?: string }[],
 *   pdfLines: (file: string) => Promise<import('./tables').PdfLine[]>,
 *   pdfText: (file: string) => Promise<string>,
 *   cache?: FileCache,
 *   squash?: { tests: import('./tests').TestCase[], warnings: string[], error?: string } | null
 * }} env
 */
async function loadSources(cfg, env) {
  const cache = env.cache || new FileCache();
  const rel = (/** @type {string} */ f) => path.relative(env.root, f).split(path.sep).join('/');
  const errors = [];
  const testIdRe = new RegExp(cfg.tests?.testIdPattern || T.DEFAULT_TEST_ID);

  // Matrices (un motif peut désigner plusieurs fichiers)
  /** @type {import('./engine').MatrixInput[]} */ const matrices = [];
  for (const m of cfg.matrices || []) {
    const files = await env.findFiles([m.file]);
    if (!files.length) { matrices.push({ file: m.file, name: m.file, error: 'fichier introuvable' }); continue; }
    for (const file of files) {
      try {
        const matrix = await cache.get(file, 'matrix:' + JSON.stringify([m.sheet, m.columns]), async () => {
          const pred = pdfMatrixPredicates(m.columns || {}, env.idRe);
          const sheets = await readTable(file, { pdfLines: env.pdfLines, ...pred });
          return parseMatrix(sheets, { columns: m.columns, sheet: m.sheet }, env.idRe);
        });
        matrices.push({ file, name: rel(file), parent: m.parent, child: m.child, matrix });
      } catch (e) {
        matrices.push({ file, name: rel(file), error: /** @type {Error} */ (e).message });
      }
    }
  }

  // Tests
  const t = cfg.tests || {};
  /** @type {import('./tests').TestCase[]} */ const tests = [];
  for (const file of await env.findFiles(t.robot || [])) {
    try {
      tests.push(...await cache.get(file, 'robot', async () =>
        T.parseRobot(await fs.promises.readFile(file, 'utf8'), file, { idRe: env.idRe, testIdRe, knownIds: env.knownIds })));
    } catch (e) { errors.push(`${rel(file)} : ${/** @type {Error} */ (e).message}`); }
  }
  // Résultats Robot : rattachés par nom de test
  for (const file of await env.findFiles(t.robotResults || [])) {
    try {
      // Lecture en flux : un output.xml peut dépasser plusieurs centaines de Mo
      const results = await cache.get(file, 'robot-output', () => T.parseRobotOutputFile(file));
      // Robot compare les noms de tests sans tenir compte de la casse ni des espaces
      const norm = (/** @type {string} */ n) => n.toLowerCase().replace(/[\s_]+/g, ' ').trim();
      const same = (/** @type {string} */ a, /** @type {string | undefined} */ b) => !!b && path.resolve(a).toLowerCase() === path.resolve(path.isAbsolute(b) ? b : path.join(path.dirname(file), b)).toLowerCase();
      for (const r of results) {
        const named = tests.filter(x => x.source === 'Robot Framework' && norm(x.name) === norm(r.name));
        const tc = named.find(x => x.file && same(x.file, r.source)) || named[0];
        const res = { verdict: r.verdict, raw: r.raw, source: `Robot (${rel(file)})`, file, date: r.date };
        if (tc) tc.results.push(res);
        else {
          // Test absent des .robot configurés : ouvrir sa source (chemin enregistré dans output.xml) plutôt que le fichier de résultats
          const src = r.source && /\.robot$/i.test(r.source) && fs.existsSync(r.source) ? r.source : undefined;
          tests.push({ key: `robot-result:${file}#${r.longname}`, id: T.testIdOf(r.name, testIdRe), name: r.name, source: 'Robot Framework (résultat seul)',
            file: src || file, line: src && r.line ? r.line - 1 : undefined, reqs: [], results: [res] });
        }
      }
    } catch (e) { errors.push(`${rel(file)} : ${/** @type {Error} */ (e).message}`); }
  }
  // Tableaux de tests (export Squash TM…)
  for (const tb of t.tables || []) {
    for (const file of await env.findFiles([tb.files])) {
      try {
        const reqFiles = tb.requirements ? await env.findFiles([].concat(/** @type {any} */ (tb.requirements))) : [];
        const reqRefs = new Map();
        for (const rf of reqFiles) for (const [k, v] of await cache.get(rf, 'squash-req-refs', async () => [...T.squashRequirementRefs(await readTable(rf))])) reqRefs.set(k, v);
        const parsed = await cache.get(file, 'tests-table:' + JSON.stringify([tb.sheet, tb.columns, tb.source, reqFiles, reqRefs.size]), async () => {
          const sheets = await readTable(file);
          const cfgT = { columns: tb.columns, sheet: tb.sheet, file, source: tb.source || 'Tableau de tests' };
          if (!tb.sheet && sheets.some(s => s.name.trim().toUpperCase() === 'LINK_REQ_TC')) {
            return T.parseSquashTestCaseExport(sheets, { file, source: tb.source || 'Squash TM (export)' }, env.idRe, testIdRe, reqRefs);
          }
          return { tests: T.parseTestTable(sheets, cfgT, env.idRe, testIdRe), unresolved: [] };
        });
        const rows = parsed.tests;
        if (parsed.unresolved.length) errors.push(`${rel(file)} : ${parsed.unresolved.length} exigence(s) Squash sans identifiant reconnu dans leur nom (ex. ${parsed.unresolved.slice(0, 3).join(', ')}) — ajoutez la référence dans le nom, ou indiquez un export des exigences Squash dans « requirements ».`);
        tests.push(...rows.map((/** @type {any} */ x) => ({ ...x, reqs: [...x.reqs], results: [...x.results] })));
      } catch (e) { errors.push(`${rel(file)} : ${/** @type {Error} */ (e).message}`); }
    }
  }
  // Squash TM (API) : résultats déjà récupérés par l'appelant
  if (env.squash) {
    tests.push(...env.squash.tests.map(x => ({ ...x, reqs: [...x.reqs], results: [...x.results] })));
    errors.push(...env.squash.warnings);
    if (env.squash.error) errors.push(env.squash.error);
  }
  // Exports d'exécution de campagne Squash TM : verdicts rattachés aux tests (référence, sinon nom)
  const nameKey = (/** @type {string} */ n) => fold(n).replace(/[\s_]+/g, ' ').trim();
  for (const cp of t.campaigns || []) {
    for (const file of await env.findFiles([cp.files])) {
      try {
        const { results } = await cache.get(file, 'campaign:' + JSON.stringify([cp.sheet, cp.columns]), async () =>
          T.parseCampaignExport(await readTable(file), { columns: cp.columns, sheet: cp.sheet }, testIdRe));
        const label = cp.source || 'Campagne Squash';
        for (const f of results) {
          // Une seule source pour tous les exports de campagne : la dernière exécution (date) l'emporte
          const res = { verdict: f.verdict, raw: `${f.raw}${f.iteration ? ` — itération ${f.iteration}` : ''}${f.date ? ` — ${f.date.replace('T', ' ')}` : ''} — ${rel(file)}`, source: label, file, line: f.line, date: f.date };
          let targets = tests.filter(x => x.id === f.id || (!!f.ref && x.id === f.ref));
          if (!targets.length && f.name) targets = tests.filter(x => nameKey(x.name) === nameKey(f.name) || x.id === T.testIdOf(f.name, testIdRe));
          if (targets.length) for (const tc of targets) tc.results.push(res);
          else tests.push({ key: `campaign:${file}#${f.squashId || f.id}`, id: f.id, name: f.name || f.id, source: `${label} (sans définition)`, file, line: f.line - 1, reqs: [], results: [res] });
        }
      } catch (e) { errors.push(`${rel(file)} : ${/** @type {Error} */ (e).message}`); }
    }
  }
  // Rapports PDF : verdicts rattachés aux tests par identifiant
  for (const rp of t.reports || []) {
    const testPattern = new RegExp(rp.testPattern || '\\b(?<id>[A-Za-z][A-Za-z0-9]*(?:[-_.][A-Za-z0-9]+)*[-_.]\\d+)\\b');
    const verdictPattern = new RegExp(rp.verdictPattern || T.DEFAULT_VERDICT, 'i');
    for (const file of await env.findFiles([rp.files])) {
      try {
        const found = await cache.get(file, 'report:' + JSON.stringify([rp.testPattern, rp.verdictPattern]), async () =>
          T.parseReport(path.extname(file).toLowerCase() === '.pdf' ? await env.pdfText(file) : await fs.promises.readFile(file, 'utf8'), { testPattern, verdictPattern, file }));
        for (const f of found) {
          const res = { verdict: f.verdict, raw: f.raw, source: `Rapport (${rel(file)})`, file, line: f.line };
          const targets = tests.filter(x => x.id === f.id);
          if (targets.length) for (const tc of targets) tc.results.push(res);
          else tests.push({ key: `report:${file}#${f.id}`, id: f.id, name: f.id, source: 'Rapport de test (sans définition)', file, reqs: [], results: [res] });
        }
      } catch (e) { errors.push(`${rel(file)} : ${/** @type {Error} */ (e).message}`); }
    }
  }
  return { matrices, tests, errors, cache };
}

module.exports = { loadSources, FileCache };
