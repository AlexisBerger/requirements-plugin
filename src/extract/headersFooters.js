// @ts-check
'use strict';

/**
 * Suppression des en-têtes et pieds de page répétés d'un document paginé (PDF).
 *
 * Principe : sur chaque page, les premières et dernières lignes non vides sont candidates.
 * Une ligne candidate est un en-tête / pied de page si, une fois normalisée (chiffres → « # »,
 * pour absorber numéros de page et dates), on la retrouve au MÊME rang en haut (ou en bas)
 * d'au moins la moitié des pages (et d'au moins 2 pages).
 * Les lignes qui ressemblent à un marqueur d'exigence (`protect`) ne sont jamais supprimées.
 */

const ZONE = 3; // lignes examinées en haut et en bas de chaque page

function normalizeLine(/** @type {string} */ l) {
  return l.trim().replace(/\s+/g, ' ').replace(/\d+/g, '#').toLowerCase();
}

/**
 * @param {string[]} pages texte de chaque page
 * @param {{ protect?: RegExp[], minPages?: number }} [opts]
 * @returns {{ pages: string[], removed: number }}
 */
function removeHeadersFooters(pages, opts = {}) {
  const protect = opts.protect || [];
  const pageLines = pages.map(p => p.split('\n'));
  const nonEmpty = pageLines.map(lines => lines.map((l, i) => i).filter(i => lines[i].trim()));
  const nPages = nonEmpty.filter(x => x.length).length;
  if (nPages < 2) return { pages, removed: 0 };
  const threshold = Math.max(opts.minPages || 2, Math.ceil(nPages / 2));

  /** @type {Map<string, Set<number>>} */ const seen = new Map();
  const isProtected = (/** @type {string} */ l) => protect.some(r => { r.lastIndex = 0; return r.test(l); });
  /** @returns {[string, number][]} clé de candidature → index de ligne */
  const candidates = (/** @type {number} */ p) => {
    const idx = nonEmpty[p], lines = pageLines[p];
    /** @type {[string, number][]} */ const out = [];
    const n = Math.min(ZONE, idx.length);
    for (let r = 0; r < n; r++) {
      const top = idx[r], bottom = idx[idx.length - 1 - r];
      if (!isProtected(lines[top])) out.push([`h${r}:${normalizeLine(lines[top])}`, top]);
      if (!isProtected(lines[bottom])) out.push([`f${r}:${normalizeLine(lines[bottom])}`, bottom]);
    }
    return out;
  };
  pageLines.forEach((_, p) => {
    for (const [k] of candidates(p)) {
      if (!seen.has(k)) seen.set(k, new Set());
      /** @type {Set<number>} */ (seen.get(k)).add(p);
    }
  });

  let removed = 0;
  const out = pageLines.map((lines, p) => {
    const drop = new Set(candidates(p).filter(([k]) => (/** @type {Set<number>} */ (seen.get(k))).size >= threshold).map(([, i]) => i));
    removed += drop.size;
    return lines.filter((_, i) => !drop.has(i)).join('\n');
  });
  return { pages: out, removed };
}

module.exports = { removeHeadersFooters, normalizeLine };
