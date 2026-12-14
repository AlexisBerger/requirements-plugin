// @ts-check
'use strict';

/**
 * Filtre d'exigences par attributs.
 *
 * Syntaxe : conditions séparées par « ; » (toutes doivent être vraies) :
 *   Statut = Validé            égalité (casse et accents ignorés)
 *   Statut = Validé | En revue l'une des valeurs
 *   Priorité != Basse          différent (vrai aussi si l'attribut est absent)
 *   Description ~ capteur      contient
 *   Description !~ provisoire  ne contient pas
 *   Version >= 2               comparaison numérique / de version (>, >=, <, <=)
 *   Justification              l'attribut est présent (et non vide)
 *   !Justification             l'attribut est absent
 *   A; B || C; D               « || » : ou entre groupes de conditions ; « ; » (et) est prioritaire,
 *                              soit (A et B) ou (C et D)
 * Champs spéciaux (si aucun attribut ne porte ce nom) : id, version, titre, texte, note, document.
 */

/** @typedef {import('./parser').Requirement} Requirement */
/**
 * @typedef {{ key: string, op: 'exists'|'absent'|'='|'!='|'~'|'!~'|'>'|'>='|'<'|'<=', values: string[] }} Condition
 * @typedef {{ expr: string, conditions: Condition[], groups: Condition[][] }} Filter
 *   groups : groupes reliés par « ou » (chaque groupe : conditions reliées par « et ») ; conditions : toutes, à plat
 */

/** Minuscules sans accents ni espaces superflus. */
function fold(/** @type {string} */ s) {
  return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const OPS = ['!=', '!~', '>=', '<=', '=', '~', '>', '<'];
const SPECIAL = { id: 'id', identifiant: 'id', version: 'version', titre: 'title', title: 'title', texte: 'text', text: 'text', note: 'note', notes: 'note', document: 'document', doc: 'document' };

/**
 * Analyse une expression de filtre.
 * @param {string} expr
 * @returns {Filter} lève une erreur explicite si l'expression est invalide
 */
function parseFilter(expr) {
  /** @type {Condition[][]} */ const groups = [];
  const alts = String(expr || '').split('||');
  for (const alt of alts) {
    const g = parseGroup(alt);
    if (g.length) groups.push(g);
    else if (alts.length > 1) throw new Error(`Groupe vide autour de « || » : « ${String(expr).trim()} »`);
  }
  return { expr: String(expr || '').trim(), conditions: groups.flat(), groups };
}

/** Conditions d'un groupe (séparées par « ; » ou « && »). @param {string} text @returns {Condition[]} */
function parseGroup(text) {
  /** @type {Condition[]} */ const conditions = [];
  for (const raw of text.split(/;|&&/)) {
    const part = raw.trim();
    if (!part) continue;
    let found = null;
    for (const op of OPS) {
      const i = part.indexOf(op);
      if (i > 0 && (found === null || i < found.i)) found = { op, i };
    }
    if (!found) {
      const neg = part.startsWith('!');
      const key = part.replace(/^!\s*/, '').trim();
      if (!key) throw new Error(`Condition vide : « ${part} »`);
      conditions.push({ key, op: neg ? 'absent' : 'exists', values: [] });
      continue;
    }
    const key = part.slice(0, found.i).trim();
    const values = part.slice(found.i + found.op.length).split('|').map(v => v.trim()).filter(Boolean);
    if (!key) throw new Error(`Attribut manquant avant « ${found.op} » : « ${part} »`);
    if (!values.length) throw new Error(`Valeur manquante après « ${found.op} » : « ${part} »`);
    conditions.push({ key, op: /** @type {Condition['op']} */ (found.op), values });
  }
  return conditions;
}

/** Valeurs d'un champ pour une exigence (attribut du même nom, sinon champ spécial). */
function fieldValues(/** @type {Requirement} */ r, /** @type {string} */ key, /** @type {string} */ docName = '') {
  const k = fold(key);
  const attrs = r.attributes.filter(a => fold(a.key) === k).map(a => a.value);
  if (attrs.length) return attrs;
  switch (SPECIAL[k]) {
    case 'id': return [r.id];
    case 'version': return r.version ? [r.version] : [];
    case 'title': return r.title ? [r.title] : [];
    case 'text': return r.text ? [r.text] : [];
    case 'note': return (r.notes || []).map(n => n.text);
    case 'document': return docName ? [docName] : [];
  }
  return [];
}

function compare(/** @type {string} */ a, /** @type {string} */ b) {
  const na = Number(String(a).replace(',', '.')), nb = Number(String(b).replace(',', '.'));
  if (!Number.isNaN(na) && !Number.isNaN(nb) && String(a).trim() && String(b).trim()) return na - nb;
  // Numéros de version : « V2 », « v3.1 », « 2.0.1 », « Version 2.5 » (segments comparés numériquement, 3 = 3.0)
  const va = versionParts(a), vb = versionParts(b);
  if (va && vb) {
    for (let i = 0; i < Math.max(va.length, vb.length); i++) { const d = (va[i] || 0) - (vb[i] || 0); if (d) return d; }
    return 0;
  }
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

/** Segments numériques d'une valeur de version (« V2.1 » → [2, 1]), ou null. @param {string} v */
function versionParts(v) {
  const m = /^\s*(?:version|ver\.?|v)?\s*(\d+(?:[.,]\d+)*)\s*$/i.exec(String(v));
  return m ? m[1].split(/[.,]/).map(Number) : null;
}

/**
 * L'exigence satisfait-elle le filtre ?
 * @param {Requirement} r @param {Filter | null | undefined} filter @param {string} [docName] nom du document (champ « document »)
 */
function matchesFilter(r, filter, docName = '') {
  if (!filter || !filter.conditions.length) return true;
  const groups = filter.groups || [filter.conditions];
  return groups.some(g => g.every(c => matchesCondition(r, c, docName)));
}

/** @param {Requirement} r @param {Condition} c @param {string} docName */
function matchesCondition(r, c, docName) {
  {
    const vals = fieldValues(r, c.key, docName).filter(v => String(v).trim() !== '');
    const fv = vals.map(fold), want = c.values.map(fold);
    switch (c.op) {
      case 'exists': return vals.length > 0;
      case 'absent': return vals.length === 0;
      case '=': return fv.some(v => want.includes(v));
      case '!=': return !fv.some(v => want.includes(v));
      case '~': return fv.some(v => want.some(w => v.includes(w)));
      case '!~': return !fv.some(v => want.some(w => v.includes(w)));
      default: return vals.some(v => c.values.some(w => {
        const d = compare(v, w);
        return c.op === '>' ? d > 0 : c.op === '>=' ? d >= 0 : c.op === '<' ? d < 0 : d <= 0;
      }));
    }
  }
}

/**
 * Inventaire des attributs : clé → valeurs distinctes avec leur nombre d'exigences (pour l'assistant).
 * @param {Requirement[]} reqs
 * @returns {{ key: string, count: number, values: { value: string, count: number }[] }[]}
 */
function attributeInventory(reqs) {
  /** @type {Map<string, { key: string, reqs: Set<Requirement>, values: Map<string, { value: string, reqs: Set<Requirement> }> }>} */
  const keys = new Map();
  for (const r of reqs) {
    for (const a of r.attributes) {
      const k = fold(a.key);
      if (!keys.has(k)) keys.set(k, { key: a.key, reqs: new Set(), values: new Map() });
      const e = /** @type {any} */ (keys.get(k));
      e.reqs.add(r);
      const v = a.value.replace(/\s+/g, ' ').trim();
      const fv = fold(v);
      if (!e.values.has(fv)) e.values.set(fv, { value: v, reqs: new Set() });
      e.values.get(fv).reqs.add(r);
    }
  }
  return [...keys.values()]
    .map(e => ({
      key: e.key, count: e.reqs.size,
      values: [...e.values.values()].map(v => ({ value: v.value, count: v.reqs.size })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

/**
 * Ajoute une condition à une expression : avec « et », elle s'ajoute à chaque groupe « || » ;
 * avec « ou », elle forme un nouveau groupe.
 * @param {string} expr @param {string} cond @param {'and' | 'or'} [how]
 */
function combineFilter(expr, cond, how = 'and') {
  const e = String(expr || '').trim();
  if (!e) return cond;
  if (how === 'or') return `${e} || ${cond}`;
  return e.split('||').map(g => g.trim() ? `${g.trim()}; ${cond}` : cond).join(' || ');
}

/** Échappe une valeur pour l'insérer dans une expression (« ; » et « | » sont des séparateurs). */
function quoteValue(/** @type {string} */ v) {
  return v.replace(/[;|]/g, ' ').replace(/\s+/g, ' ').trim();
}

module.exports = { combineFilter, parseFilter, matchesFilter, attributeInventory, fieldValues, fold, quoteValue };
