// @ts-check
'use strict';

/**
 * Découpage du texte extrait d'une spécification en zones colorées selon leur rôle dans l'exigence.
 * Indépendant de VS Code : retourne des plages { role, line, start, end } (colonnes en caractères).
 *
 * Rôles : marker (crochets, parenthèses, « / », [ReqEnd]), id, version, title, attrKey, attrSep, attrValue,
 * noteLabel, note, ref (référence connue), refStale (version citée ≠ version courante), refUnresolved, outside.
 * Le texte de l'exigence garde la couleur par défaut de l'éditeur.
 */

/** @typedef {import('./parser').Requirement} Requirement */
/** @typedef {{ role: string, line: number, start: number, end: number }} Span */

/** Copie d'une regex avec les indices des groupes (drapeau « d »). */
function withIndices(/** @type {RegExp | null} */ re) {
  if (!re) return null;
  try { return new RegExp(re.source, re.flags.replace(/[gyd]/g, '') + 'd'); } catch { return null; }
}

/** Indices [début, fin] d'un groupe (nommé, sinon numéroté). */
function groupRange(/** @type {any} */ m, /** @type {string} */ name, /** @type {number} */ num) {
  const ind = m && m.indices;
  if (!ind) return null;
  const r = (ind.groups && ind.groups[name]) || (m.groups && name in m.groups ? null : ind[num]);
  return r && r[0] < r[1] ? r : null;
}

/**
 * @param {{ lines: string[], requirements: Requirement[] }} spec
 * @param {{ start: RegExp, end: RegExp, attr: RegExp, note: RegExp | null }} rx regex compilées du document
 * @param {(r: Requirement, occ: import('./parser').RefOccurrence) => 'ok'|'stale'|'unresolved'} [refState]
 * @returns {Span[]}
 */
function highlightSpans(spec, rx, refState) {
  const start = withIndices(rx.start), attr = withIndices(rx.attr), note = withIndices(rx.note);
  /** @type {Span[]} */ const spans = [];
  const add = (/** @type {string} */ role, /** @type {number} */ line, /** @type {number} */ s, /** @type {number} */ e) => {
    if (e > s) spans.push({ role, line, start: s, end: e });
  };
  /** Ligne entière (sans les espaces de début / fin). */
  const whole = (/** @type {string} */ role, /** @type {number} */ n) => {
    const t = spec.lines[n] ?? '';
    const s = t.length - t.trimStart().length;
    add(role, n, s, t.trimEnd().length);
  };
  const inside = new Set();

  for (const r of spec.requirements) {
    for (let n = r.headerLine; n <= r.endLine; n++) inside.add(n);

    // En-tête : identifiant, version, titre ; le reste de la ligne (crochets, « / », parenthèses) = marqueurs
    const h = spec.lines[r.headerLine] ?? '';
    const m = start ? start.exec(h) : null;
    const parts = /** @type {[string, number[] | null][]} */ ([['id', groupRange(m, 'id', 1)], ['version', groupRange(m, 'version', -1)], ['title', groupRange(m, 'title', 2)]]);
    let pos = h.length - h.trimStart().length;
    for (const [role, rg] of parts.filter(p => p[1]).sort((a, b) => /** @type {number[]} */ (a[1])[0] - /** @type {number[]} */ (b[1])[0])) {
      let [s, e] = /** @type {number[]} */ (rg);
      // Titre « (…) » : parenthèses en marqueurs, contenu en titre
      if (role === 'title' && h[s] === '(' && h[e - 1] === ')') { add('marker', r.headerLine, s, s + 1); add('marker', r.headerLine, e - 1, e); s++; e--; }
      add('marker', r.headerLine, pos, s);
      add(role, r.headerLine, s, e);
      pos = Math.max(pos, rg ? rg[1] : pos);
    }
    add('marker', r.headerLine, pos, h.trimEnd().length);

    // Fin d'exigence
    if (r.closed) whole('marker', r.endLine);

    // Attributs : clé, séparateur, valeur ; lignes suivantes = valeur
    for (const a of r.attributes) {
      const lines = a.lines || [a.line];
      const t = spec.lines[lines[0]] ?? '';
      const am = attr ? attr.exec(t) : null;
      const k = groupRange(am, 'key', 1), v = groupRange(am, 'value', 2);
      if (k) {
        add('attrKey', lines[0], k[0], k[1]);
        add('attrSep', lines[0], k[1], v ? v[0] : t.trimEnd().length);
        if (v) add('attrValue', lines[0], v[0], v[1]);
      } else whole('attrValue', lines[0]);
      for (const n of lines.slice(1)) whole('attrValue', n);
    }

    // Notes : « Note : » puis le texte
    for (const nt of r.notes || []) {
      const t = spec.lines[nt.line] ?? '';
      const nm = note ? note.exec(t) : null;
      const tx = groupRange(nm, 'text', 1);
      const s0 = t.length - t.trimStart().length;
      if (tx) { add('noteLabel', nt.line, s0, tx[0]); add('note', nt.line, tx[0], tx[1]); } else whole('noteLabel', nt.line);
      for (const n of nt.lines.slice(1)) whole('note', n);
    }

    // Références (par-dessus le reste)
    for (const o of r.occurrences) {
      const state = refState ? refState(r, o) : 'ok';
      const len = o.version && state !== 'unresolved' ? Math.max(o.len, o.len + 1 + o.version.length) : o.len;
      add(state === 'stale' ? 'refStale' : state === 'unresolved' ? 'refUnresolved' : 'ref', o.line, o.col, o.col + len);
    }
  }

  for (let n = 0; n < spec.lines.length; n++) if (!inside.has(n) && (spec.lines[n] || '').trim()) whole('outside', n);
  return spans;
}

module.exports = { highlightSpans };
