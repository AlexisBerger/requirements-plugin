// @ts-check
'use strict';

/**
 * Sources de tests : Robot Framework (.robot + output.xml), rapports de test PDF (id + verdict),
 * export Excel / CSV de Squash TM (ou tout tableau de tests) et API REST de Squash TM.
 *
 * @typedef {'PASS'|'FAIL'|'BLOCKED'|'NOT_RUN'|'NA'} Verdict
 * @typedef {{ verdict: Verdict, raw: string, source: string, file?: string, line?: number, date?: string }} Result
 * @typedef {{
 *   key: string, id: string, name: string, source: string, file?: string, line?: number, url?: string,
 *   reqs: { id: string, version?: string }[], results: Result[], description?: string
 * }} TestCase
 */

const { fold } = require('../core/attrFilter');
const { extractIds, headerMatches } = require('./matrix');
const { decodeXml } = require('../extract/docx');

/** Verdict normalisé, ou null. */
function normalizeVerdict(/** @type {string} */ raw) {
  const s = fold(raw).replace(/[\s_-]+/g, ' ').trim();
  if (/^(pass(ed)?|ok|success(ful)?|reussi|succes|conforme|passe)$/.test(s)) return 'PASS';
  if (/^(fail(ed|ure)?|ko|nok|echec|echoue|error|erreur|non conforme)$/.test(s)) return 'FAIL';
  if (/^(blocked|bloque)$/.test(s)) return 'BLOCKED';
  if (/^(not run|not executed|skip(ped)?|non (execute|joue)|ready|running|a executer|untestable|non testable|todo|pending)$/.test(s)) return 'NOT_RUN';
  if (/^(n ?a|not applicable|non applicable|settled|sans objet)$/.test(s.replace(/\//g, ' '))) return 'NA';
  return null;
}

/** Gravité d'un verdict (pour retenir le plus défavorable). */
/** STALE : test réussi, mais sur une version obsolète de l'exigence (à revoir, entre réussi et non exécuté). */
const VERDICT_RANK = { FAIL: 5, BLOCKED: 4, NOT_RUN: 3, STALE: 2.5, PASS: 2, NA: 1 };

const DEFAULT_TEST_ID = '^(?<id>[A-Za-z][A-Za-z0-9]*(?:[-_.][A-Za-z0-9]+)*[-_.]\\d+)';

/** Identifiant d'un test à partir de son nom (préfixe « TC-012 »), sinon le nom entier. */
function testIdOf(/** @type {string} */ name, /** @type {RegExp} */ testIdRe) {
  const m = testIdRe.exec(name.trim());
  return m ? ((m.groups && m.groups.id) || m[1] || m[0]) : name.trim();
}

// ---------------------------------------------------------------------------
// Robot Framework
// ---------------------------------------------------------------------------

/**
 * Cas de test d'un fichier .robot. Les exigences couvertes sont les identifiants cités dans
 * [Documentation] (et [Tags], ainsi que Test Tags / Force Tags de la suite).
 * @param {string} text @param {string} file
 * @param {{ idRe: RegExp, testIdRe: RegExp, knownIds?: (text: string) => { id: string, version?: string }[] }} o
 * @returns {TestCase[]}
 */
function parseRobot(text, file, o) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  /** @type {TestCase[]} */ const tests = [];
  let section = '', suiteTags = '';
  /** @type {(TestCase & { doc: string[], tags: string[] }) | null} */ let cur = null;
  let lastSetting = '';
  const cellsOf = (/** @type {string} */ l) => l.includes('\t') || / {2,}/.test(l)
    ? l.split(/\t| {2,}| \| /).map(c => c.trim()).filter(c => c !== '' && c !== '|')
    : [l.trim()];
  const finish = () => {
    if (!cur) return;
    const doc = cur.doc.join('\n').trim();
    const src = doc + '\n' + cur.tags.join(' ') + '\n' + suiteTags;
    const ids = [...extractIds(src, o.idRe), ...(o.knownIds ? o.knownIds(src) : [])];
    const seen = new Set();
    cur.reqs = ids.filter(r => { const k = r.id + '/' + (r.version || ''); if (seen.has(k)) return false; seen.add(k); return true; });
    cur.description = doc;
    const { doc: _d, tags: _t, ...tc } = cur;
    tests.push(tc);
    cur = null;
  };
  lines.forEach((raw, i) => {
    const l = raw.replace(/\s+$/, '');
    const sec = /^\*+\s*([^*]+?)\s*\**$/.exec(l);
    if (sec) { finish(); section = fold(sec[1]); return; }
    if (!l.trim() || /^\s*#/.test(l)) return;
    if (/^settings?$|^parametres?$/.test(section)) {
      const c = cellsOf(l);
      if (/^(test tags|force tags|default tags)$/i.test(c[0] || '')) suiteTags += ' ' + c.slice(1).join(' ');
      return;
    }
    if (!/^(test cases?|tasks?|cas de tests?)$/.test(section)) return;
    if (!/^\s/.test(l)) {
      finish();
      const name = l.split(/\t| {2,}/)[0].trim();
      cur = { key: `robot:${file}#${name}`, id: testIdOf(name, o.testIdRe), name, source: 'Robot Framework', file, line: i, reqs: [], results: [], doc: [], tags: [] };
      lastSetting = '';
      return;
    }
    if (!cur) return;
    const c = cellsOf(l);
    if (c[0] === '...') {
      if (lastSetting === 'doc') cur.doc.push(c.slice(1).join(' '));
      else if (lastSetting === 'tags') cur.tags.push(...c.slice(1));
      return;
    }
    const s = (c[0] || '').toLowerCase();
    if (s === '[documentation]') { lastSetting = 'doc'; cur.doc.push(c.slice(1).join(' ')); }
    else if (s === '[tags]') { lastSetting = 'tags'; cur.tags.push(...c.slice(1)); }
    else lastSetting = '';
  });
  finish();
  return tests;
}

/**
 * Résultats d'exécution Robot (output.xml) : nom du test → verdict.
 * @param {string} xml @param {string} file
 * @returns {{ name: string, longname: string, verdict: Verdict, raw: string, date?: string }[]}
 */
function parseRobotOutput(xml, file) {
  void file;
  const p = new RobotOutputParser();
  p.push(xml);
  return p.end();
}

/**
 * Lecture incrémentale d'un output.xml : les fichiers de résultats font souvent des centaines de Mo
 * (mots-clés, messages) ; seules les balises <suite>, <test> et <status> sont examinées, sans charger
 * le fichier en mémoire. Le statut d'un test est sa DERNIÈRE balise <status> (après celles des mots-clés).
 */
class RobotOutputParser {
  constructor() {
    this.buf = '';
    /** @type {{ name: string, source?: string }[]} */ this.suites = [];
    /** @type {{ name: string, line?: number, status?: string } | null} */ this.test = null;
    /** @type {RobotResult[]} */ this.out = [];
  }
  /** @param {string} chunk */
  push(chunk) {
    const text = this.buf + chunk;
    const re = /<(\/?)(suite|test|status)\b([^>]*)>/g;
    let m, end = 0;
    while ((m = re.exec(text))) {
      end = re.lastIndex;
      const [, close, tag, attrs] = m;
      const attr = (/** @type {string} */ k) => { const x = new RegExp(`\\b${k}="([^"]*)"`).exec(attrs); return x ? decodeXml(x[1]) : undefined; };
      if (tag === 'suite') {
        if (close) this.suites.pop();
        else if (!attrs.endsWith('/')) this.suites.push({ name: attr('name') || '', source: attr('source') });
      } else if (tag === 'test') {
        if (!close) { const line = Number(attr('line')); this.test = { name: attr('name') || '', line: line > 0 ? line : undefined }; }
        else if (this.test) {
          const st = this.test.status || '';
          const raw = /\bstatus="([^"]*)"/.exec(st)?.[1] || '';
          const suite = this.suites[this.suites.length - 1];
          this.out.push({
            name: this.test.name, longname: [...this.suites.map(x => x.name), this.test.name].join('.'),
            verdict: /** @type {Verdict} */ (normalizeVerdict(raw) || 'NOT_RUN'), raw,
            date: /\b(?:endtime|start)="([^"]*)"/.exec(st)?.[1], source: suite?.source, line: this.test.line
          });
          this.test = null;
        }
      } else if (!close && this.test) this.test.status = attrs;
    }
    // Conserver une balise coupée en fin de morceau
    const lt = text.lastIndexOf('<');
    this.buf = lt >= end && text.indexOf('>', lt) < 0 ? text.slice(lt) : '';
  }
  end() { this.buf = ''; return this.out; }
}

/**
 * @typedef {{ name: string, longname: string, verdict: Verdict, raw: string, date?: string, source?: string, line?: number }} RobotResult
 * @param {string} file chemin d'un output.xml
 * @returns {Promise<RobotResult[]>}
 */
function parseRobotOutputFile(file) {
  const fs = require('fs');
  return new Promise((resolve, reject) => {
    const p = new RobotOutputParser();
    fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 1 << 20 })
      .on('data', c => p.push(String(c)))
      .on('error', reject)
      .on('end', () => resolve(p.end()));
  });
}

// ---------------------------------------------------------------------------
// Rapports de test PDF (ou texte) : id du test + verdict sur une même ligne
// ---------------------------------------------------------------------------

const DEFAULT_VERDICT = '(?<![A-Za-zÀ-ÿ0-9])(?<verdict>PASS(?:ED)?|FAIL(?:ED|URE)?|OK|KO|NOK|SUCCESS|BLOCKED|BLOQU[ÉE]E?|NOT[ _]RUN|NON[ _]EX[ÉE]CUT[ÉE]|SKIP(?:PED)?|[ÉE]CHEC|R[ÉE]USSI|N/?A)(?![A-Za-zÀ-ÿ0-9])';

/**
 * @param {string} text texte extrait du rapport
 * @param {{ testPattern: RegExp, verdictPattern: RegExp, file: string }} o
 * @returns {{ id: string, verdict: Verdict, raw: string, line: number }[]}
 */
function parseReport(text, o) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    o.testPattern.lastIndex = 0; o.verdictPattern.lastIndex = 0;
    const t = o.testPattern.exec(line);
    if (!t) return;
    const id = (t.groups && t.groups.id) || t[1] || t[0];
    const rest = line.slice(t.index + t[0].length);
    const v = o.verdictPattern.exec(rest) || o.verdictPattern.exec(line);
    if (!v) return;
    const raw = (v.groups && v.groups.verdict) || v[1] || v[0];
    const verdict = normalizeVerdict(raw);
    if (verdict) out.push({ id, verdict, raw, line: i });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Tableau de tests (export Excel / CSV de Squash TM, ou autre)
// ---------------------------------------------------------------------------

const TEST_HEADERS = {
  // Référence fonctionnelle (« TC-012 ») de préférence à l'identifiant technique (« 101 »)
  ref: /^(tc[ _]?)?(reference|ref)$|^reference du cas de test$/,
  id: /^(test )?(case )?id$|^tc[ _]id$|^identifiant( du test)?$/,
  name: /^(tc[ _]?)?(name|nom|intitule|libelle)$|^(test case|cas de test)( name)?$|^nom du (cas de )?test$/,
  reqs: /exigence|requirement|req[ _]?(ref|id|path)?s?$|^(tc[ _])?verified|couvert|coverage|couverture/,
  verdict: /statut d'execution|execution[ _]?status|^(tc[ _])?(last[ _])?(execution[ _])?status$|^statut$|resultat|verdict|result/
};

/**
 * @param {import('./tables').Sheet[]} sheets
 * @param {{ columns?: { id?: string, name?: string, reqs?: string, verdict?: string }, sheet?: string, file: string, source?: string }} cfg
 * @param {RegExp} idRe @param {RegExp} testIdRe
 * @returns {TestCase[]}
 */
function parseTestTable(sheets, cfg, idRe, testIdRe, reqRefs) {
  // Export « Exporter les cas de test » de Squash TM : onglets TEST_CASES et LINK_REQ_TC
  if (!cfg.sheet && findSheet(sheets, 'TEST_CASES') && findSheet(sheets, 'LINK_REQ_TC')) return parseSquashTestCaseExport(sheets, cfg, idRe, testIdRe, reqRefs).tests;
  const names = cfg.columns || {};
  const cand = cfg.sheet ? sheets.filter(s => fold(s.name) === fold(cfg.sheet || '')) : sheets;
  for (const sh of cand) {
    for (let h = 0; h < Math.min(sh.rows.length, 30); h++) {
      const hdr = (sh.rows[h] || []).map(String);
      const find = (/** @type {keyof typeof TEST_HEADERS} */ k, /** @type {number[]} */ ex = []) => names[k]
        ? hdr.findIndex(c => headerMatches(c, /** @type {string} */ (names[k])))
        : hdr.findIndex((c, j) => !ex.includes(j) && TEST_HEADERS[k].test(fold(c)));
      const ref = names.id ? -1 : find('ref');
      const id = ref >= 0 ? ref : find('id'), name = find('name', [id]), reqs = find('reqs', [id, name]), verdict = find('verdict', [id, name, reqs]);
      if ((id < 0 && name < 0) || reqs < 0) continue;
      /** @type {Map<string, TestCase>} */ const byKey = new Map();
      for (let r = h + 1; r < sh.rows.length; r++) {
        const row = sh.rows[r] || [];
        const nm = (name >= 0 ? row[name] : '') || '';
        const tid = (id >= 0 ? row[id] : '') || testIdOf(nm, testIdRe);
        if (!tid && !nm) continue;
        const key = `${cfg.source || 'table'}:${cfg.file}#${tid || nm}`;
        // Une ligne par couple test / exigence possible : on regroupe
        const tc = byKey.get(key) || { key, id: tid || nm, name: nm || tid, source: cfg.source || 'Tableau de tests', file: cfg.file, line: r, reqs: [], results: [] };
        byKey.set(key, tc);
        for (const q of extractIds(row[reqs] || '', idRe)) if (!tc.reqs.some(x => x.id === q.id && x.version === q.version)) tc.reqs.push(q);
        const raw = verdict >= 0 ? (row[verdict] || '').trim() : '';
        const v = raw ? normalizeVerdict(raw) : null;
        if (v && !tc.results.some(x => x.raw === raw)) tc.results.push({ verdict: v, raw, source: cfg.source || 'Tableau de tests', file: cfg.file, line: r });
      }
      return [...byKey.values()];
    }
  }
  return [];
}

// ---------------------------------------------------------------------------
// Export des cas de test Squash TM (classeur d'import / export)
// ---------------------------------------------------------------------------

/** Onglet par nom (casse ignorée). @param {{ name: string, rows: string[][] }[]} sheets @param {string} name */
function findSheet(sheets, name) { return sheets.find(s => s.name.trim().toUpperCase() === name); }

/** Lignes d'un onglet en objets { EN-TÊTE: valeur } (en-tête sur la première ligne non vide). */
function sheetRecords(/** @type {{ name: string, rows: string[][] }} */ sh) {
  const h = sh.rows.findIndex(r => r.some(c => String(c || '').trim()));
  if (h < 0) return [];
  const hdr = sh.rows[h].map(c => String(c || '').trim().toUpperCase());
  return sh.rows.slice(h + 1).map((r, k) => {
    /** @type {Record<string, string>} */ const o = { __line: String(h + k + 2) };
    hdr.forEach((c, i) => { if (c) o[c] = String(r[i] ?? '').trim(); });
    return o;
  }).filter(o => Object.entries(o).some(([k, v]) => k !== '__line' && v));
}

/** Segments d'un chemin Squash (« / » échappé par « \ » dans un nom). @param {string} p */
const squashPathParts = p => (String(p).match(/(?:\\.|[^/])+/g) || []).map(x => x.replace(/\\(.)/g, '$1').trim()).filter(Boolean);

/**
 * Références des exigences Squash d'après un export d'exigences (onglet REQUIREMENT : REQ_PATH, REQ_VERSION_NUM,
 * REQ_VERSION_REFERENCE, REQ_VERSION_NAME) : chemin (et chemin|version) → référence.
 * @param {{ name: string, rows: string[][] }[]} sheets
 * @returns {Map<string, string>}
 */
function squashRequirementRefs(sheets) {
  /** @type {Map<string, string>} */ const map = new Map();
  const sh = findSheet(sheets, 'REQUIREMENT') || findSheet(sheets, 'REQUIREMENTS');
  if (!sh) return map;
  for (const r of sheetRecords(sh)) {
    const ref = r.REQ_VERSION_REFERENCE || r.REQ_REFERENCE || '';
    const p = r.REQ_PATH || '';
    if (!ref || !p) continue;
    const parts = squashPathParts(p);
    const keys = [parts.join('/')];
    // Le chemin finit par le nom de la version courante ; le nom de la version peut en différer
    if (r.REQ_VERSION_NAME) keys.push([...parts.slice(0, -1), r.REQ_VERSION_NAME].join('/'));
    for (const k of keys) {
      map.set(k.toLowerCase(), ref);
      if (r.REQ_VERSION_NUM) map.set(`${k.toLowerCase()}|${r.REQ_VERSION_NUM}`, ref);
    }
  }
  return map;
}

/**
 * Export des cas de test de Squash TM (Exporter → classeur .xls/.xlsx) : onglet TEST_CASES (TC_PATH, TC_REFERENCE,
 * TC_NAME, TC_ID) et onglet LINK_REQ_TC (REQ_PATH, REQ_VERSION_NUM, TC_PATH) qui relie chaque cas de test à ses exigences.
 * Une exigence est identifiée par l'identifiant présent dans son nom (dernier élément de REQ_PATH), sinon par sa
 * référence lue dans un export d'exigences Squash (`requirements` dans la configuration).
 * @param {{ name: string, rows: string[][] }[]} sheets
 * @param {{ file: string, source?: string }} cfg
 * @param {RegExp} idRe @param {RegExp} testIdRe
 * @param {Map<string, string>} [reqRefs] chemin d'exigence → référence
 * @returns {{ tests: TestCase[], unresolved: string[] }}
 */
function parseSquashTestCaseExport(sheets, cfg, idRe, testIdRe, reqRefs = new Map()) {
  const source = cfg.source || 'Squash TM (export)';
  const tcs = sheetRecords(/** @type {any} */ (findSheet(sheets, 'TEST_CASES')));
  const links = sheetRecords(/** @type {any} */ (findSheet(sheets, 'LINK_REQ_TC')));
  // Un export de cas de test peut aussi contenir l'onglet des exigences (classeur fusionné)
  const refs = new Map([...squashRequirementRefs(sheets), ...reqRefs]);
  /** @type {Map<string, TestCase>} */ const byPath = new Map();
  for (const r of tcs) {
    const p = squashPathParts(r.TC_PATH || '').join('/');
    if (!p) continue;
    const name = r.TC_NAME || squashPathParts(r.TC_PATH).pop() || '';
    const id = r.TC_REFERENCE || r.TC_REF || testIdOf(name, testIdRe);
    byPath.set(p.toLowerCase(), { key: `${source}:${cfg.file}#${r.TC_ID || p}`, id, name, source, file: cfg.file, line: Number(r.__line) - 1, reqs: [], results: [] });
  }
  /** @type {string[]} */ const unresolved = [];
  for (const l of links) {
    const tp = squashPathParts(l.TC_PATH || '').join('/').toLowerCase();
    let tc = byPath.get(tp);
    if (!tc && tp) {
      // Cas de test absent de l'onglet TEST_CASES (export partiel) : créé d'après son chemin
      const name = tp.split('/').pop() || tp;
      const orig = squashPathParts(l.TC_PATH).pop() || name;
      tc = { key: `${source}:${cfg.file}#${tp}`, id: testIdOf(orig, testIdRe), name: orig, source, file: cfg.file, line: Number(l.__line) - 1, reqs: [], results: [] };
      byPath.set(tp, tc);
    }
    if (!tc) continue;
    const parts = squashPathParts(l.REQ_PATH || '');
    const rp = parts.join('/').toLowerCase();
    const num = l.REQ_VERSION_NUM || '';
    let ids = extractIds(parts[parts.length - 1] || '', idRe);
    const mapped = refs.get(`${rp}|${num}`) || refs.get(rp);
    if (mapped) ids = extractIds(mapped, idRe).length ? extractIds(mapped, idRe) : [{ id: mapped }];
    if (!ids.length) { unresolved.push(l.REQ_PATH); continue; }
    for (const q of ids) {
      // Numéro de version Squash : propre à Squash, pas comparé à la version du document
      const req = { id: q.id, version: q.version || num || undefined, squashVersion: !q.version };
      if (!tc.reqs.some(x => x.id === req.id)) tc.reqs.push(/** @type {any} */ (req));
    }
  }
  return { tests: [...byPath.values()], unresolved: [...new Set(unresolved)] };
}

// ---------------------------------------------------------------------------
// API REST de Squash TM
// ---------------------------------------------------------------------------

const SQUASH_STATUS = { SUCCESS: 'PASS', WARNING: 'PASS', FAILURE: 'FAIL', ERROR: 'FAIL', BLOCKED: 'BLOCKED', READY: 'NOT_RUN', RUNNING: 'NOT_RUN', UNTESTABLE: 'NA', SETTLED: 'NA', CANCELLED: 'NOT_RUN', SKIPPED: 'NOT_RUN' };

/**
 * Lit les cas de test d'un projet Squash TM, leurs exigences vérifiées et leurs derniers statuts d'exécution.
 * @param {{ url: string, projectId?: number, projectName?: string, iterations?: number[], pageSize?: number }} cfg
 * @param {{ token?: string, username?: string, password?: string }} auth
 * @param {RegExp} idRe @param {RegExp} testIdRe
 * @param {(url: string, init: any) => Promise<any>} [fetchFn] fetch (injectable pour les tests)
 * @returns {Promise<{ tests: TestCase[], warnings: string[] }>}
 */
async function fetchSquash(cfg, auth, idRe, testIdRe, fetchFn = /** @type {any} */ (globalThis.fetch)) {
  if (!fetchFn) throw new Error('fetch indisponible dans cette version de VS Code.');
  const base = cfg.url.replace(/\/+$/, '').replace(/\/api\/rest\/latest$/, '') + '/api/rest/latest';
  const headers = { Accept: 'application/json' };
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  else if (auth.username) headers.Authorization = 'Basic ' + Buffer.from(`${auth.username}:${auth.password || ''}`).toString('base64');
  const warnings = [];
  const get = async (/** @type {string} */ p) => {
    const res = await fetchFn(base + p, { headers });
    if (res.status === 401 || res.status === 403) throw new Error(`Squash TM : accès refusé (${res.status}). Vérifiez le jeton (commande « Traçabilité : jeton Squash TM »).`);
    if (!res.ok) throw new Error(`Squash TM : ${res.status} sur ${p}`);
    return res.json();
  };
  const all = async (/** @type {string} */ p, /** @type {string} */ key) => {
    const items = [];
    const size = cfg.pageSize || 200;
    for (let page = 0; page < 500; page++) {
      const j = await get(`${p}${p.includes('?') ? '&' : '?'}page=${page}&size=${size}`);
      items.push(...((j._embedded && j._embedded[key]) || []));
      const pg = j.page;
      if (!pg || page + 1 >= pg.totalPages) break;
    }
    return items;
  };
  let projectId = cfg.projectId;
  if (!projectId && cfg.projectName) {
    const j = await get(`/projects?projectName=${encodeURIComponent(cfg.projectName)}`);
    projectId = j.id || (j._embedded?.projects || []).find((/** @type {any} */ p) => p.name === cfg.projectName)?.id;
    if (!projectId) throw new Error(`Squash TM : projet « ${cfg.projectName} » introuvable.`);
  }
  if (!projectId) throw new Error('Squash TM : précisez projectId ou projectName.');

  const cases = await all(`/projects/${projectId}/test-cases?fields=name,reference,verified_requirements`, 'test-cases');
  /** @type {Map<number, { reference?: string, name?: string, version_number?: number }>} */ const reqCache = new Map();
  const reqVersion = async (/** @type {number} */ id) => {
    if (!reqCache.has(id)) {
      try { reqCache.set(id, await get(`/requirement-versions/${id}`)); } catch (e) { warnings.push(String(/** @type {Error} */ (e).message)); reqCache.set(id, {}); }
    }
    return /** @type {any} */ (reqCache.get(id));
  };
  /** @type {Map<number, TestCase>} */ const byId = new Map();
  for (const c of cases) {
    const name = c.name || '';
    const id = (c.reference || '').trim() || testIdOf(name, testIdRe);
    /** @type {TestCase} */
    const tc = { key: `squash:${c.id}`, id, name, source: 'Squash TM', url: `${cfg.url.replace(/\/+$/, '')}/test-case-workspace/test-case/detail/${c.id}/content`, reqs: [], results: [] };
    for (const rv of c.verified_requirements || []) {
      const d = await reqVersion(rv.id);
      const text = `${d.reference || ''} ${d.name || rv.name || ''}`;
      const ids = extractIds(text, idRe);
      // Version de l'exigence couverte : version Squash si l'identifiant n'en cite pas
      for (const q of ids.slice(0, 1)) tc.reqs.push(q.version ? q : (d.version_number ? { id: q.id, version: String(d.version_number), squashVersion: true } : q));
      if (!ids.length) warnings.push(`Squash TM : exigence « ${d.reference || d.name || rv.id} » (cas de test ${id}) sans identifiant reconnu.`);
    }
    byId.set(c.id, tc);
  }
  // Derniers statuts d'exécution : itérations indiquées, sinon toutes celles des campagnes du projet
  let iterations = cfg.iterations || [];
  if (!iterations.length) {
    try {
      const campaigns = await all(`/projects/${projectId}/campaigns`, 'campaigns');
      for (const camp of campaigns) {
        const its = await all(`/campaigns/${camp.id}/iterations`, 'iterations');
        iterations.push(...its.map((/** @type {any} */ i) => i.id));
      }
    } catch (e) { warnings.push(`Squash TM : campagnes non lues (${/** @type {Error} */ (e).message}).`); }
  }
  for (const it of iterations) {
    const items = await all(`/iterations/${it}/test-plan`, 'test-plan');
    for (const item of items) {
      const tcRef = item.referenced_test_case || item.test_case;
      const tc = tcRef && byId.get(tcRef.id);
      if (!tc) continue;
      const raw = item.execution_status || '';
      tc.results.push({ verdict: /** @type {Verdict} */ (SQUASH_STATUS[raw] || normalizeVerdict(raw) || 'NOT_RUN'), raw, source: `Squash TM (itération ${it})`, date: item.last_executed_on || undefined });
    }
  }
  return { tests: [...byId.values()], warnings };
}

// ---------------------------------------------------------------------------
// Exports CSV d'exécution de campagne Squash TM (rapports de test)
// ---------------------------------------------------------------------------

/** Colonnes des exports de campagne (simple, standard, complet) et des exports personnalisés. */
const CAMPAIGN_HEADERS = {
  ref: /^tc[ _]ref(erence)?$|^tc - reference$|^reference( du cas de test)?$/,
  tcId: /^tc[ _]id$|^tc - id$/,
  name: /^tc[ _]name$|^test[ _]case$|^tc - (name|nom)$|^(nom du )?cas de test$/,
  verdict: /^exec[ _]status$|^exec - (status|statut)$|^statut d'execution$|^execution status$/,
  date: /^exec[ _]date$|^exec - (execution date|date d'execution)$|^date d'execution$/,
  iteration: /^it[ _]name$|^iteration$|^it - (name|nom)$/,
  itNum: /^it[ _]num$/,
  dataset: /^dataset$|^tc - dataset$|^jeu de donnees$/
};

/** Statuts Squash en français (interface et exports traduits). */
const SQUASH_STATUS_FR = { 'succes': 'PASS', 'echec': 'FAIL', 'bloque': 'BLOCKED', 'a executer': 'NOT_RUN', 'en cours': 'NOT_RUN',
  'non testable': 'NA', 'arbitre': 'NA', 'annule': 'NOT_RUN', 'ignore': 'NOT_RUN', 'erreur': 'FAIL', 'avertissement': 'PASS', 'pret': 'NOT_RUN' };

/** Verdict d'un statut d'exécution Squash (code anglais, libellé français ou verdict usuel). @param {string} raw */
function squashVerdict(raw) {
  const code = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (code in SQUASH_STATUS) return /** @type {Verdict} */ (SQUASH_STATUS[/** @type {keyof typeof SQUASH_STATUS} */ (code)]);
  const f = fold(raw).replace(/[\s_-]+/g, ' ').trim();
  return /** @type {Verdict | null} */ (SQUASH_STATUS_FR[/** @type {keyof typeof SQUASH_STATUS_FR} */ (f)] || normalizeVerdict(raw));
}

/** Date d'exécution en ISO (« 05/12/2026 14:30 », « 2026-12-05 14:30:00 ») pour comparer. @param {string} raw */
function isoDate(raw) {
  const s = String(raw || '').trim();
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}T${(m[4] || '0').padStart(2, '0')}:${m[5] || '00'}:${m[6] || '00'}`;
  m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}`;
  return undefined;
}

/**
 * @typedef {{ id: string, ref: string, name: string, squashId: string, verdict: Verdict, raw: string, date?: string,
 *   iteration: string, line: number, executions: number }} CampaignResult
 */

/**
 * Export CSV d'exécution de campagne Squash TM : un résultat par cas de test, celui de la DERNIÈRE exécution
 * (date d'exécution ; un cas planifié mais pas encore exécuté dans une itération plus récente ne masque pas
 * un résultat antérieur). L'export complet (une ligne par pas de test) est regroupé par cas de test.
 * @param {{ name: string, rows: string[][] }[]} sheets
 * @param {{ columns?: Record<string, string>, sheet?: string }} cfg
 * @param {RegExp} testIdRe
 * @returns {{ results: CampaignResult[], columns: Record<string, string> }}
 */
function parseCampaignExport(sheets, cfg, testIdRe) {
  const names = cfg.columns || {};
  const cand = cfg.sheet ? sheets.filter(s => fold(s.name) === fold(cfg.sheet || '')) : sheets;
  for (const sh of cand) {
    for (let h = 0; h < Math.min(sh.rows.length, 20); h++) {
      const hdr = (sh.rows[h] || []).map(String);
      const col = (/** @type {keyof typeof CAMPAIGN_HEADERS} */ k) => {
        const given = names[k === 'ref' ? 'id' : k];
        return given ? hdr.findIndex(c => headerMatches(c, given)) : hdr.findIndex(c => CAMPAIGN_HEADERS[k].test(fold(c).replace(/\s+/g, ' ')));
      };
      const c = { ref: col('ref'), tcId: col('tcId'), name: col('name'), verdict: col('verdict'), date: col('date'), iteration: col('iteration'), itNum: col('itNum'), dataset: col('dataset') };
      if (c.verdict < 0 || (c.ref < 0 && c.name < 0 && c.tcId < 0)) continue;
      /** @type {Map<string, CampaignResult & { executed: boolean }>} */ const best = new Map();
      /** @type {Set<string>} */ const seen = new Set();
      for (let r = h + 1; r < sh.rows.length; r++) {
        const row = sh.rows[r] || [];
        const cell = (/** @type {number} */ i) => (i >= 0 ? String(row[i] ?? '').trim() : '');
        const ref = cell(c.ref), name = cell(c.name), squashId = cell(c.tcId), raw = cell(c.verdict);
        if (!ref && !name && !squashId) continue;
        const iteration = [cell(c.itNum), cell(c.iteration)].filter(Boolean).join(' ');
        // Export complet : une ligne par pas, même statut de l'élément du plan de test
        const itpi = [iteration, squashId || ref || name, cell(c.dataset)].join('|');
        if (seen.has(itpi)) continue;
        seen.add(itpi);
        const verdict = squashVerdict(raw) || 'NOT_RUN';
        const date = isoDate(cell(c.date));
        const executed = !!date || !['NOT_RUN'].includes(verdict);
        const id = ref || testIdOf(name || squashId, testIdRe);
        const key = squashId || id;
        const prev = best.get(key);
        const res = { id, ref, name, squashId, verdict, raw, date, iteration, line: r + 1, executed, executions: (prev?.executions || 0) + 1 };
        // Garder la dernière exécution réelle
        const better = !prev || (executed && !prev.executed) || (executed === prev.executed && (!prev.date || (!!date && date >= prev.date)));
        best.set(key, better ? res : { ...prev, executions: res.executions });
      }
      const columns = Object.fromEntries(Object.entries(c).filter(([, i]) => i >= 0).map(([k, i]) => [k, hdr[i]]));
      return { results: [...best.values()].map(({ executed, ...x }) => (void executed, x)), columns };
    }
  }
  throw new Error('export de campagne Squash non reconnu : colonnes EXEC_STATUS et TC_REF / TC_NAME / TC_ID attendues (ou « columns » dans la configuration).');
}

module.exports = {
  parseSquashTestCaseExport, squashRequirementRefs, squashPathParts,
  parseCampaignExport, squashVerdict, isoDate,
  parseRobotOutputFile, RobotOutputParser,
  parseRobot, parseRobotOutput, parseReport, parseTestTable, fetchSquash,
  normalizeVerdict, testIdOf, VERDICT_RANK, DEFAULT_TEST_ID, DEFAULT_VERDICT, SQUASH_STATUS
};
