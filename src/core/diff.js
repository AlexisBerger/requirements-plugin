// @ts-check
'use strict';

const { DEFAULT_OPTIONS } = require('./defaults');
const { compareVersionStrings, sameVersion } = require('./model');

/**
 * @typedef {import('./parser').Requirement} Requirement
 * @typedef {{ t: string, h?: boolean }} Seg
 * @typedef {{ type: 'ctx'|'add'|'del', a: number|null, b: number|null, text: string, segs?: Seg[] }} Row
 * @typedef {'added'|'removed'|'modified'|'renamed'|'unchanged'} Status
 * @typedef {{
 *   status: Status, id: string, oldId?: string, title: string, oldTitle?: string,
 *   moved?: boolean, parts: string[], rows: Row[],
 *   oldVersion?: string, version?: string,
 *   versionWarning?: 'not-bumped'|'downgraded'|'bumped-unchanged',
 *   a?: Requirement, b?: Requirement
 * }} DiffItem
 */

// ---------------------------------------------------------------------------
// Diff de séquences (LCS) avec élagage du préfixe / suffixe communs
// ---------------------------------------------------------------------------

/**
 * @template T
 * @param {T[]} a @param {T[]} b
 * @param {(x: T, y: T) => boolean} [eq]
 * @returns {{ op: 'eq'|'del'|'add', i: number, j: number }[]}
 */
function diffSeq(a, b, eq = (x, y) => x === y) {
  let s = 0;
  while (s < a.length && s < b.length && eq(a[s], b[s])) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && eq(a[ea - 1], b[eb - 1])) { ea--; eb--; }
  /** @type {{ op: 'eq'|'del'|'add', i: number, j: number }[]} */
  const ops = [];
  for (let k = 0; k < s; k++) ops.push({ op: 'eq', i: k, j: k });
  const n = ea - s, m = eb - s;
  if (n && m && n * m <= 2.5e7) {
    const w = m + 1;
    const L = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        L[i * w + j] = eq(a[s + i], b[s + j]) ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (eq(a[s + i], b[s + j])) { ops.push({ op: 'eq', i: s + i, j: s + j }); i++; j++; }
      else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) { ops.push({ op: 'del', i: s + i, j: s + j }); i++; }
      else { ops.push({ op: 'add', i: s + i, j: s + j }); j++; }
    }
    for (; i < n; i++) ops.push({ op: 'del', i: s + i, j: s + m });
    for (; j < m; j++) ops.push({ op: 'add', i: s + n, j: s + j });
  } else {
    for (let i = 0; i < n; i++) ops.push({ op: 'del', i: s + i, j: s });
    for (let j = 0; j < m; j++) ops.push({ op: 'add', i: s + n, j: s + j });
  }
  for (let k = 0; k < a.length - ea; k++) ops.push({ op: 'eq', i: ea + k, j: eb + k });
  return ops;
}

// ---------------------------------------------------------------------------
// Représentation textuelle d'une exigence (base du diff « git »)
// ---------------------------------------------------------------------------

const BULLET = /^\s*(?:[•●○▪■◦‣–—*-]|\(?\d+[.)]|\(?[a-z][.)])\s+/;

/** Découpe le texte d'une exigence en unités comparables. */
function textUnits(/** @type {Requirement} */ req, o) {
  const clean = (/** @type {string} */ s) => o.diffIgnoreWhitespace ? s.replace(/\s+/g, ' ').trim() : s.replace(/\s+$/, '');
  if (o.diffGranularity === 'line') return req.textLines.map(clean).filter(Boolean);
  // Reconstitue les paragraphes (les retours à la ligne PDF sont arbitraires) puis découpe en phrases.
  /** @type {string[]} */ const paras = [];
  for (const raw of req.textLines) {
    const l = raw.trim();
    if (!l) continue;
    const prev = paras[paras.length - 1];
    if (prev === undefined || BULLET.test(l) || /[:]$/.test(prev) || l.includes(' | ') || prev.includes(' | ')) paras.push(l);
    else if (/[A-Za-z0-9][-_.]$/.test(prev) && /^\d/.test(l)) paras[paras.length - 1] = prev + l; // identifiant coupé « SYS- » / « 002 »
    else paras[paras.length - 1] = /[a-zà-ÿ]-$/.test(prev) && /^[a-zà-ÿ]/.test(l) ? prev.slice(0, -1) + l : prev + ' ' + l;
  }
  const out = [];
  for (const p of paras) {
    for (const s of p.split(/(?<=[.!?;])\s+(?=[^\s])/)) {
      const c = clean(s);
      if (c) out.push(c);
    }
  }
  return out;
}

/**
 * Cohérence entre l'évolution du contenu et celle du numéro de version :
 * - not-bumped : contenu modifié, version identique ;
 * - downgraded : la version a diminué ;
 * - bumped-unchanged : version incrémentée sans changement de contenu (information).
 * Rien n'est signalé si aucune des deux exigences n'a de version.
 */
function versionWarning(/** @type {Requirement} */ a, /** @type {Requirement} */ b, /** @type {boolean} */ contentChanged) {
  if (!a.version && !b.version) return undefined;
  if (a.version && b.version && compareVersionStrings(b.version, a.version) < 0 && !sameVersion(a.version, b.version)) return 'downgraded';
  if (contentChanged && sameVersion(a.version || '', b.version || '')) return 'not-bumped';
  if (!contentChanged && !sameVersion(a.version || '', b.version || '')) return 'bumped-unchanged';
  return undefined;
}

const VERSION_WARNING_TEXT = {
  'not-bumped': 'contenu modifié sans changement de version',
  'downgraded': 'la version a diminué',
  'bumped-unchanged': 'version modifiée sans changement de contenu'
};

/** Lignes représentant une exigence : en-tête, texte, attributs, fin. */
function reqToLines(/** @type {Requirement} */ req, options = {}) {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const ws = (/** @type {string} */ s) => o.diffIgnoreWhitespace ? s.replace(/\s+/g, ' ').trim() : s;
  return [
    ws(`[${req.id}${req.version ? '/' + req.version : ''}] ${req.title}`),
    ...textUnits(req, o),
    // Notes, puis attributs. Texte sur plusieurs lignes : une seule ligne si les espaces sont ignorés
    ...(req.notes || []).flatMap(n => o.diffIgnoreWhitespace
      ? [ws(`Note: ${n.text}`)]
      : `Note: ${n.text}`.split('\n').map((l, i) => i ? '  ' + l : l)),
    // Valeur sur plusieurs lignes : une seule ligne si les espaces sont ignorés (retours à la ligne PDF), sinon une ligne par ligne
    ...req.attributes.flatMap(a => o.diffIgnoreWhitespace
      ? [ws(`${a.key}: ${a.value}`)]
      : `${a.key}: ${a.value}`.split('\n').map((l, i) => i ? '  ' + l : l)),
    '[ReqEnd]'
  ];
}

// ---------------------------------------------------------------------------
// Diff mot à mot pour surligner les changements dans une ligne modifiée
// ---------------------------------------------------------------------------

function tokenize(/** @type {string} */ s) {
  return s.match(/[\wÀ-ÿ]+|\s+|[^\w\sÀ-ÿ]/g) || [];
}

/** @returns {{ a: Seg[], b: Seg[], similarity: number }} */
function wordDiff(/** @type {string} */ x, /** @type {string} */ y, ignoreCase = false) {
  const ta = tokenize(x), tb = tokenize(y);
  const norm = (/** @type {string} */ t) => ignoreCase ? t.toLowerCase() : t;
  const ops = diffSeq(ta, tb, (p, q) => norm(p) === norm(q));
  /** @type {Seg[]} */ const a = [];
  /** @type {Seg[]} */ const b = [];
  let same = 0;
  const push = (/** @type {Seg[]} */ arr, /** @type {string} */ t, /** @type {boolean} */ h) => {
    const last = arr[arr.length - 1];
    if (last && !!last.h === h) last.t += t; else arr.push(h ? { t, h } : { t });
  };
  for (const op of ops) {
    if (op.op === 'eq') { push(a, ta[op.i], false); push(b, tb[op.j], false); if (/\S/.test(ta[op.i])) same += ta[op.i].length; }
    else if (op.op === 'del') push(a, ta[op.i], true);
    else push(b, tb[op.j], true);
  }
  // Un espace isolé entre deux zones modifiées est absorbé pour la lisibilité
  for (const arr of [a, b]) {
    for (let k = 1; k < arr.length - 1; k++) {
      if (!arr[k].h && /^\s+$/.test(arr[k].t) && arr[k - 1].h && arr[k + 1].h) {
        arr[k - 1].t += arr[k].t + arr[k + 1].t; arr.splice(k, 2); k--;
      }
    }
  }
  const total = Math.max(x.replace(/\s/g, '').length, y.replace(/\s/g, '').length) || 1;
  return { a, b, similarity: same / total };
}

/** Diff ligne à ligne, avec appariement des lignes supprimées / ajoutées pour le surlignage mot à mot. */
function diffLines(/** @type {string[]} */ la, /** @type {string[]} */ lb, o) {
  const norm = (/** @type {string} */ s) => o.diffIgnoreCase ? s.toLowerCase() : s;
  const ops = diffSeq(la, lb, (x, y) => norm(x) === norm(y));
  /** @type {Row[]} */ const rows = [];
  let k = 0;
  while (k < ops.length) {
    const op = ops[k];
    if (op.op === 'eq') { rows.push({ type: 'ctx', a: op.i + 1, b: op.j + 1, text: lb[op.j] }); k++; continue; }
    const dels = [], adds = [];
    while (k < ops.length && ops[k].op !== 'eq') { (ops[k].op === 'del' ? dels : adds).push(ops[k]); k++; }
    /** @type {Row[]} */ const dr = dels.map(d => ({ type: 'del', a: d.i + 1, b: null, text: la[d.i] }));
    /** @type {Row[]} */ const ar = adds.map(d => ({ type: 'add', a: null, b: d.j + 1, text: lb[d.j] }));
    for (let p = 0; p < Math.min(dr.length, ar.length); p++) {
      const w = wordDiff(dr[p].text, ar[p].text, o.diffIgnoreCase);
      if (w.similarity >= 0.3) { dr[p].segs = w.a; ar[p].segs = w.b; }
    }
    rows.push(...dr, ...ar);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Comparaison de deux versions d'une spécification
// ---------------------------------------------------------------------------

/**
 * @param {Requirement[]} reqsA ancienne version
 * @param {Requirement[]} reqsB nouvelle version
 * @param {Partial<typeof DEFAULT_OPTIONS>} [options]
 */
function compareSpecs(reqsA, reqsB, options = {}) {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const firstById = (/** @type {Requirement[]} */ list) => {
    /** @type {Map<string, Requirement>} */ const m = new Map();
    for (const r of list) if (!m.has(r.id)) m.set(r.id, r);
    return m;
  };
  const A = [...firstById(reqsA).values()], B = [...firstById(reqsB).values()];
  const mapA = new Map(A.map(r => [r.id, r])), mapB = new Map(B.map(r => [r.id, r]));
  const idOps = diffSeq(A.map(r => r.id), B.map(r => r.id));
  const ws = (/** @type {string} */ s) => {
    let t = o.diffIgnoreWhitespace ? s.replace(/\s+/g, ' ').trim() : s;
    return o.diffIgnoreCase ? t.toLowerCase() : t;
  };

  const notes = (/** @type {Requirement} */ r) => (r.notes || []).map(x => ws(x.text)).join('\n');
  const attrs = (/** @type {Requirement} */ r) => r.attributes.map(x => ws(x.key) + '=' + ws(x.value)).join('\n');
  /** @type {DiffItem[]} */ const items = [];
  const pair = (/** @type {Requirement} */ a, /** @type {Requirement} */ b, moved = false) => {
    const la = reqToLines(a, o), lb = reqToLines(b, o);
    const rows = diffLines(la, lb, o);
    const parts = [];
    if (ws(a.title) !== ws(b.title)) parts.push('titre');
    if (textUnits(a, o).map(ws).join('\n') !== textUnits(b, o).map(ws).join('\n')) parts.push('texte');
    if (notes(a) !== notes(b)) parts.push('notes');
    if (attrs(a) !== attrs(b)) parts.push('attributs');
    const contentChanged = parts.length > 0;
    const versionChanged = !sameVersion(a.version || '', b.version || '');
    if (versionChanged) parts.unshift('version');
    /** @type {DiffItem} */
    const item = { status: parts.length ? 'modified' : 'unchanged', id: b.id, title: b.title, oldTitle: a.title !== b.title ? a.title : undefined, parts, rows, a, b };
    if (a.version || b.version) { item.oldVersion = a.version; item.version = b.version; }
    const w = versionWarning(a, b, contentChanged);
    if (w) item.versionWarning = w;
    if (moved) item.moved = true;
    items.push(item);
  };
  const single = (/** @type {Requirement} */ r, /** @type {'added'|'removed'} */ status) => {
    const lines = reqToLines(r, o);
    items.push({
      status, id: r.id, title: r.title, parts: [],
      rows: lines.map((text, k) => status === 'added' ? { type: 'add', a: null, b: k + 1, text } : { type: 'del', a: k + 1, b: null, text }),
      ...(status === 'added' ? { b: r } : { a: r })
    });
  };

  for (const op of idOps) {
    if (op.op === 'eq') pair(A[op.i], B[op.j]);
    else if (op.op === 'del') { if (!mapB.has(A[op.i].id)) single(A[op.i], 'removed'); }
    else {
      const b = B[op.j];
      const a = mapA.get(b.id);
      if (a) pair(a, b, true); else single(b, 'added');
    }
  }

  // Détection des renommages : même contenu, identifiant différent
  const sig = (/** @type {Requirement} */ r) => ws(r.title) + '\n' + textUnits(r, o).map(ws).join('\n');
  const added = items.filter(i => i.status === 'added');
  const removed = items.filter(i => i.status === 'removed');
  const addedBySig = new Map();
  for (const it of added) {
    const k = sig(/** @type {Requirement} */ (it.b));
    addedBySig.set(k, addedBySig.has(k) ? null : it);
  }
  for (const rem of removed) {
    const k = sig(/** @type {Requirement} */ (rem.a));
    const add = addedBySig.get(k);
    if (!add || k.trim() === '') continue;
    addedBySig.set(k, null);
    const a = /** @type {Requirement} */ (rem.a), b = /** @type {Requirement} */ (add.b);
    const rows = diffLines(reqToLines(a, o), reqToLines(b, o), o);
    if (a.version || b.version) Object.assign(add, { oldVersion: a.version, version: b.version });
    Object.assign(add, { status: 'renamed', oldId: a.id, a, rows, parts: ['identifiant', ...(attrs(a) !== attrs(b) ? ['attributs'] : [])] });
    items.splice(items.indexOf(rem), 1);
  }

  const stats = { added: 0, removed: 0, modified: 0, renamed: 0, unchanged: 0, moved: 0, versionWarnings: 0 };
  for (const it of items) { stats[it.status]++; if (it.moved) stats.moved++; if (it.versionWarning && it.versionWarning !== 'bumped-unchanged') stats.versionWarnings++; }
  return { items, stats, duplicatesA: reqsA.length - A.length, duplicatesB: reqsB.length - B.length };
}

// ---------------------------------------------------------------------------
// Exports : document « normalisé » d'une spec et diff unifié (format git)
// ---------------------------------------------------------------------------

/** Texte normalisé d'une spécification (utilisé pour l'éditeur de diff natif de VS Code). */
function renderSpec(/** @type {Requirement[]} */ reqs, options = {}) {
  return reqs.map(r => reqToLines(r, options).join('\n')).join('\n\n') + '\n';
}

/** Diff unifié de toute la comparaison, au format `git diff`, aligné sur renderSpec(). */
function unifiedDiff(result, nameA, nameB, reqsA, reqsB, options = {}) {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const ctx = Math.max(0, o.diffContextLines | 0);
  // Ligne de départ (1-based) de chaque exigence dans les documents normalisés
  const offsets = (/** @type {Requirement[]} */ reqs) => {
    const m = new Map(); let line = 1;
    for (const r of reqs) { if (!m.has(r.id)) m.set(r.id, line); line += reqToLines(r, o).length + 1; }
    return m;
  };
  const offA = offsets(reqsA), offB = offsets(reqsB);
  const s = result.stats;
  const out = [
    `# Comparaison de spécifications`,
    `# ${s.added} ajoutée(s), ${s.modified} modifiée(s), ${s.removed} supprimée(s), ${s.renamed} renommée(s), ${s.unchanged} inchangée(s)` +
      (s.versionWarnings ? `, ${s.versionWarnings} incohérence(s) de version` : ''),
    `diff --spec a/${nameA} b/${nameB}`,
    `--- a/${nameA}`,
    `+++ b/${nameB}`
  ];
  let lastA = 1, lastB = 1;
  const label = { added: 'AJOUTÉE', removed: 'SUPPRIMÉE', modified: 'MODIFIÉE', renamed: 'RENOMMÉE', unchanged: '' };
  for (const it of result.items) {
    const baseA = it.a ? offA.get(it.a.id) : lastA;
    const baseB = it.b ? offB.get(it.b.id) : lastB;
    if (it.a) lastA = baseA + reqToLines(it.a, o).length + 1;
    if (it.b) lastB = baseB + reqToLines(it.b, o).length + 1;
    if (it.status === 'unchanged') continue;
    const rows = it.rows;
    // Regroupement en hunks avec contexte
    /** @type {[number, number][]} */ const ranges = [];
    rows.forEach((r, k) => {
      if (r.type === 'ctx') return;
      const lo = Math.max(0, k - ctx), hi = Math.min(rows.length - 1, k + ctx);
      const last = ranges[ranges.length - 1];
      if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi); else ranges.push([lo, hi]);
    });
    const vs = it.oldVersion !== undefined || it.version !== undefined
      ? (sameVersion(it.oldVersion || '', it.version || '') ? ` v${it.version || '?'}` : ` v${it.oldVersion || '?'} → v${it.version || '?'}`) : '';
    const name = (it.status === 'renamed' ? `${it.oldId} → ${it.id}` : it.id) + (it.status === 'added' || it.status === 'removed' ? '' : vs) +
      (it.versionWarning ? ` ⚠ ${VERSION_WARNING_TEXT[it.versionWarning]}` : '');
    for (const [lo, hi] of ranges) {
      const slice = rows.slice(lo, hi + 1);
      const firstA = rows.slice(lo).find(r => r.a !== null)?.a ?? 1;
      const firstB = rows.slice(lo).find(r => r.b !== null)?.b ?? 1;
      const ca = slice.filter(r => r.type !== 'add').length;
      const cb = slice.filter(r => r.type !== 'del').length;
      const sa = ca ? baseA + firstA - 1 : baseA - 1;
      const sb = cb ? baseB + firstB - 1 : baseB - 1;
      out.push(`@@ -${sa},${ca} +${sb},${cb} @@ ${label[it.status]} ${name}${it.moved ? ' (déplacée)' : ''}`);
      for (const r of slice) out.push((r.type === 'add' ? '+' : r.type === 'del' ? '-' : ' ') + r.text);
    }
  }
  return out.join('\n') + '\n';
}

/** L'exigence existe dans les deux versions et son numéro de version a changé. */
function versionChanged(/** @type {DiffItem} */ it) {
  return !!(it.a && it.b) && !sameVersion(it.a.version || '', it.b.version || '');
}

/**
 * Ne garde comme changements que ceux des exigences dont la version a changé (et les ajouts / suppressions) :
 * une exigence modifiée ou renommée sans changement de version est comptée comme inchangée.
 * @param {{ items: DiffItem[], stats: Record<string, number> }} result
 * @returns {{ items: DiffItem[], stats: Record<string, number>, ignored: number }}
 */
function onlyVersionChanges(result) {
  let ignored = 0;
  const items = result.items.map(it => {
    if ((it.status === 'modified' || it.status === 'renamed') && !versionChanged(it)) {
      ignored++;
      return { ...it, status: /** @type {Status} */ ('unchanged'), ignoredSameVersion: true };
    }
    return it;
  });
  const stats = { added: 0, removed: 0, modified: 0, renamed: 0, unchanged: 0, moved: 0, versionWarnings: 0 };
  for (const it of items) {
    stats[it.status]++;
    if (it.moved && !/** @type {any} */ (it).ignoredSameVersion) stats.moved++;
    if (it.status !== 'unchanged' && it.versionWarning && it.versionWarning !== 'bumped-unchanged') stats.versionWarnings++;
  }
  return { ...result, items, stats, ignored };
}

module.exports = { versionChanged, onlyVersionChanges, versionWarning, VERSION_WARNING_TEXT, diffSeq, reqToLines, textUnits, wordDiff, diffLines, compareSpecs, renderSpec, unifiedDiff };
