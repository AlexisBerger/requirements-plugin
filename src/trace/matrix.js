// @ts-check
'use strict';

/**
 * Matrice de compliance : une ligne par exigence parent, avec son statut de couverture
 * (C, PC, NC, N/A, TR) et, éventuellement, les exigences enfants qui la couvrent.
 * Les autres colonnes sont conservées (affichage et filtres).
 *
 * @typedef {'C'|'PC'|'NC'|'NA'|'TR'} Status
 * @typedef {{
 *   parentId: string, parentVersion?: string, status: Status | null, rawStatus: string,
 *   childIds: { id: string, version?: string }[], extra: Record<string, string>,
 *   sheet: string, row: number
 * }} MatrixEntry
 * @typedef {{ parentId?: string, status?: string, childId?: string, parentVersion?: string }} ColumnNames
 *   noms (ou regex « /…/ ») des colonnes ; sinon détection automatique
 * @typedef {{ entries: MatrixEntry[], columns: { parentId: string, status: string, childId?: string, parentVersion?: string, extra: string[] },
 *   sheet: string, warnings: string[] }} Matrix
 */

const { fold } = require('../core/attrFilter');

/** Statut normalisé (C, PC, NC, NA, TR) ou null si non reconnu. */
function normalizeStatus(/** @type {string} */ raw) {
  const exact = statusOf(raw);
  if (exact) return exact;
  // Statut suivi d'un commentaire : « N/A (voir SRS) », « N/A - hors périmètre », « NA* », « C : voir note »
  const head = String(raw || '').split(/\s*[(\[*:;,]|\s+[-–—]\s+|\r?\n/)[0];
  return head && head.trim() !== String(raw || '').trim() ? statusOf(head) : null;
}

/** Statut d'une valeur complète. @param {string} raw */
function statusOf(raw) {
  const s = fold(raw).replace(/\s*\/\s*/g, '/').replace(/[\s._-]+/g, ' ').trim();
  if (!s) return null;
  if (/^(c|compliant|conforme|ok|couvert|covered|yes|oui)$/.test(s)) return 'C';
  if (/^(pc|partially compliant|partiellement (conforme|couvert)|(conforme|couvert) partiellement|partiel|partial|partly compliant)$/.test(s)) return 'PC';
  if (/^(nc|non compliant|not compliant|non conforme|non couvert|ko|no|non)$/.test(s)) return 'NC';
  if (/^(n ?a|not applicable|non applicable|sans objet|s ?o|nap)$/.test(s.replace(/\//g, ' '))) return 'NA';
  if (/^(tr|transfert|transfere|transferred|transfer|transferee)$/.test(s)) return 'TR';
  return null;
}

/** Libellé d'un statut normalisé. */
const STATUS_LABEL = { C: 'C', PC: 'PC', NC: 'NC', NA: 'N/A', TR: 'TR' };

const HEADER = {
  parentId: /parent|amont|source|haut niveau|upstream|exigence client|client req|sys(teme)? req|^(id|identifiant|ref(erence)?)( (de l'?)?exigence)?$|^exigences?$|^requirements?( id)?$|^req( id)?$/,
  status: /statut|status|compliance|conformite|couverture|coverage|^c ?\/ ?nc|^conf\.?$/,
  childId: /enfant|child|aval|fille|couvert(e)? par|covered by|tra[cç]abilite|trace|derive|derived|downstream|sous[- ]exigence|exigences? (srs|sdd|logiciel|software|de conception)/,
  parentVersion: /^(version|ver\.?|v|indice|ind\.?|revision|rev\.?)( (de l'?)?(exigence|req))?( parent)?$/
};

/** La cellule d'en-tête correspond-elle au nom configuré (texte, ou « /regex/ ») ? */
function headerMatches(/** @type {string} */ cell, /** @type {string} */ wanted) {
  if (!wanted) return false;
  const m = /^\/(.*)\/([a-z]*)$/.exec(wanted);
  if (m) { try { return new RegExp(m[1], m[2] || 'i').test(cell); } catch { return false; } }
  return fold(cell) === fold(wanted);
}

/**
 * Repère la ligne d'en-tête et les colonnes dans une feuille.
 * @param {string[][]} rows @param {ColumnNames} names @param {RegExp} idRe
 */
function detectColumns(rows, names, idRe) {
  for (let h = 0; h < Math.min(rows.length, 40); h++) {
    const hdr = (rows[h] || []).map(c => String(c || ''));
    if (hdr.filter(Boolean).length < 2) continue;
    const find = (/** @type {keyof typeof HEADER} */ k, /** @type {number[]} */ exclude = []) => {
      const wanted = names[k];
      if (wanted) return hdr.findIndex((c, j) => !exclude.includes(j) && headerMatches(c, wanted));
      return hdr.findIndex((c, j) => !exclude.includes(j) && HEADER[k].test(fold(c)));
    };
    let status = find('status');
    let parentId = find('parentId', [status]);
    const below = rows.slice(h + 1, h + 30);
    const share = (/** @type {number} */ j, /** @type {(v: string) => boolean} */ pred) => {
      const vals = below.map(r => r?.[j] || '').filter(Boolean);
      return vals.length ? vals.filter(pred).length / vals.length : 0;
    };
    const hasId = (/** @type {string} */ v) => { idRe.lastIndex = 0; return idRe.test(v); };
    // Repli sur le contenu : colonne de statuts, première colonne d'identifiants
    if (status < 0 && !names.status) status = hdr.findIndex((_, j) => share(j, v => normalizeStatus(v) !== null) >= 0.6);
    if (parentId < 0 && !names.parentId) parentId = hdr.findIndex((_, j) => j !== status && share(j, hasId) >= 0.6);
    if (status < 0 || parentId < 0) continue;
    let childId = names.childId ? hdr.findIndex(c => headerMatches(c, /** @type {string} */ (names.childId))) : find('childId', [parentId, status]);
    if (childId < 0 && !names.childId) {
      childId = hdr.findIndex((c, j) => j !== parentId && j !== status && /exig|req|id/.test(fold(c)) && share(j, hasId) >= 0.5);
    }
    const parentVersion = names.parentVersion ? hdr.findIndex(c => headerMatches(c, /** @type {string} */ (names.parentVersion))) : find('parentVersion', [parentId, status, childId]);
    return { header: h, hdr, parentId, status, childId, parentVersion };
  }
  return null;
}

/**
 * Analyse une matrice de compliance (toutes feuilles, ou celle nommée `sheet`).
 * @param {import('./tables').Sheet[]} sheets
 * @param {{ columns?: ColumnNames, sheet?: string }} cfg
 * @param {RegExp} idRe regex globale des identifiants (groupes id, version)
 * @returns {Matrix}
 */
function parseMatrix(sheets, cfg, idRe) {
  const names = cfg.columns || {};
  const warnings = [];
  const candidates = cfg.sheet ? sheets.filter(s => fold(s.name) === fold(cfg.sheet || '')) : sheets;
  if (cfg.sheet && !candidates.length) warnings.push(`Feuille « ${cfg.sheet} » introuvable (feuilles : ${sheets.map(s => s.name).join(', ')}).`);
  for (const sh of candidates) {
    const col = detectColumns(sh.rows, names, idRe);
    if (!col) continue;
    const extraIdx = col.hdr.map((_, j) => j).filter(j => ![col.parentId, col.status, col.childId, col.parentVersion].includes(j) && (col.hdr[j] || '').trim());
    /** @type {MatrixEntry[]} */ const entries = [];
    for (let r = col.header + 1; r < sh.rows.length; r++) {
      const row = sh.rows[r] || [];
      const cell = row[col.parentId] || '';
      const ids = extractIds(cell, idRe);
      if (!ids.length) continue;
      const rawStatus = row[col.status] || '';
      const extra = /** @type {Record<string, string>} */ ({});
      for (const j of extraIdx) extra[col.hdr[j]] = row[j] || '';
      const childIds = col.childId >= 0 ? extractIds(row[col.childId] || '', idRe) : [];
      const verCell = col.parentVersion >= 0 ? (row[col.parentVersion] || '').trim() : '';
      for (const p of ids) {
        entries.push({
          parentId: p.id, parentVersion: p.version || verCell.replace(/^v(?=\d)/i, '') || undefined,
          status: normalizeStatus(rawStatus), rawStatus: rawStatus.trim(),
          childIds, extra, sheet: sh.name, row: r + 1
        });
      }
    }
    return {
      entries, sheet: sh.name, warnings,
      columns: {
        parentId: col.hdr[col.parentId], status: col.hdr[col.status],
        childId: col.childId >= 0 ? col.hdr[col.childId] : undefined,
        parentVersion: col.parentVersion >= 0 ? col.hdr[col.parentVersion] : undefined,
        extra: extraIdx.map(j => col.hdr[j])
      }
    };
  }
  warnings.push('Colonnes « id exigence parent » et « statut » introuvables : précisez-les dans la configuration (columns.parentId / columns.status).');
  return { entries: [], sheet: '', warnings, columns: { parentId: '', status: '', extra: [] } };
}

/** Identifiants (avec version éventuelle) cités dans un texte. */
function extractIds(/** @type {string} */ text, /** @type {RegExp} */ idRe) {
  /** @type {{ id: string, version?: string }[]} */ const out = [];
  const seen = new Set();
  idRe.lastIndex = 0;
  let m;
  while ((m = idRe.exec(text))) {
    if (m[0] === '') { idRe.lastIndex++; continue; }
    const id = (m.groups && m.groups.id) || m[0];
    const version = (m.groups && m.groups.version) || undefined;
    const k = id + '/' + (version || '');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(version ? { id, version } : { id });
  }
  return out;
}

/** Prédicats pour reconstituer une matrice PDF (en-tête, début de ligne). */
function pdfMatrixPredicates(/** @type {ColumnNames} */ names, /** @type {RegExp} */ idRe) {
  const isHeader = (/** @type {string[]} */ cells) => {
    const f = cells.map(c => fold(c));
    const st = names.status ? cells.some(c => headerMatches(c, /** @type {string} */ (names.status))) : f.some(c => HEADER.status.test(c));
    const pa = names.parentId ? cells.some(c => headerMatches(c, /** @type {string} */ (names.parentId))) : f.some(c => HEADER.parentId.test(c));
    return st && pa;
  };
  // Nouvelle ligne de tableau : la 1re colonne contenant un identifiant commence par un identifiant
  const isRowStart = (/** @type {string[]} */ row) => row.some((c, j) => j < 2 && extractIds(c, idRe).length > 0 && extractIds(c, idRe)[0] && c.trim().startsWith(extractIds(c, idRe)[0].id));
  return { isHeader, isRowStart };
}

module.exports = { parseMatrix, normalizeStatus, extractIds, detectColumns, pdfMatrixPredicates, STATUS_LABEL, headerMatches };
