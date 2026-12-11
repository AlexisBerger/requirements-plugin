// @ts-check
'use strict';

/**
 * Suppression des en-têtes et pieds de page d'un document paginé (PDF).
 *
 * 1. Marges fixes (optionnel) : toute ligne située à moins de `topMarginMm` du haut ou de
 *    `bottomMarginMm` du bas de la page est retirée.
 * 2. Détection automatique :
 *    - avec positions (PDF.js) : une ligne de la bande haute ou basse de la page (BAND) est un en-tête /
 *      pied de page si le même texte (chiffres normalisés : numéros de page, dates) revient à la même
 *      hauteur (± quelques points) sur au moins un quart des pages (et au moins 2). L'ordre des lignes dans
 *      le flux PDF n'a pas d'importance (en-tête dessiné après le corps, pages paires / impaires différentes,
 *      en-têtes de plusieurs lignes) ;
 *    - sans positions (pdftotext) : on examine les ZONE premières et dernières lignes de chaque page,
 *      même critère de répétition, au même rang ;
 *    - un texte qui apparaît aussi souvent dans le corps des pages (hors bandes) : sur au moins la moitié
 *      autant de pages que dans la bande, c'est un contenu, pas un en-tête (un en-tête « Monprojet » reste un
 *      en-tête même si le nom du projet figure seul sur une ligne de quelques pages) ;
 *    - un numéro de page seul (« 3 », « Page 3 / 12 », « - 3 - ») dans la bande est toujours retiré.
 * Les lignes qui correspondent à un marqueur d'exigence (`protect`) ne sont jamais retirées.
 */

const BAND = 0.15;      // fraction de la hauteur de page examinée en haut et en bas
const ZONE = 5;         // lignes examinées en haut et en bas (sans positions)
const SHARE = 0.25;     // part minimale des pages où la ligne doit se répéter
const BUCKET = 4;       // tolérance verticale (points)
const MM = 72 / 25.4;   // points par millimètre

/**
 * @typedef {{ text: string, top?: number, fromTop?: number, fromBottom?: number }} PageLine
 * @typedef {{ lines: PageLine[] }} Page
 */

function normalizeLine(/** @type {string} */ l) {
  return l.trim().replace(/\s+/g, ' ').replace(/\d+/g, '#').toLowerCase();
}

const PAGE_NUMBER = /^(?:[-–—]\s*)?(?:(?:page|p\.|pg\.?)\s*(?:[:.]|n°|no)?\s*)?(?:#|[ivxlc]+)(?:\s*(?:\/|sur|of|de)\s*#)?(?:\s*[-–—])?$/;

/**
 * @param {(Page | string)[]} input pages (objets avec positions, ou texte brut d'une page)
 * @param {{ protect?: RegExp[], topMarginMm?: number, bottomMarginMm?: number, auto?: boolean }} [opts]
 * @returns {{ pages: string[], removed: number, removedLines: string[] }}
 */
function removeHeadersFooters(input, opts = {}) {
  /** @type {Page[]} */
  const pages = input.map(p => typeof p === 'string' ? { lines: p.split('\n').map(text => ({ text })) } : p);
  const protect = opts.protect || [];
  const isProtected = (/** @type {string} */ l) => protect.some(r => { r.lastIndex = 0; return r.test(l); });
  /** @type {Set<PageLine>} */ const drop = new Set();

  // 1. Marges fixes
  const topPt = (opts.topMarginMm || 0) * MM, bottomPt = (opts.bottomMarginMm || 0) * MM;
  if (topPt > 0 || bottomPt > 0) {
    for (const pg of pages) for (const l of pg.lines) {
      if (!l.text.trim() || isProtected(l.text)) continue;
      if ((topPt > 0 && l.fromTop !== undefined && l.fromTop <= topPt) || (bottomPt > 0 && l.fromBottom !== undefined && l.fromBottom <= bottomPt)) drop.add(l);
    }
  }

  // 2. Détection automatique
  if (opts.auto !== false) {
    const nPages = pages.filter(pg => pg.lines.some(l => l.text.trim())).length;
    const threshold = Math.max(2, Math.ceil(nPages * SHARE));
    /** @type {Map<string, Set<number>>} */ const seen = new Map();
    // Textes présents dans le corps des pages (hors bandes / zones examinées) : ce sont des contenus, pas des en-têtes
    /** @type {Map<string, Set<number>>} */ const inBody = new Map();
    const body = (/** @type {string} */ t, /** @type {number} */ p) => { const n = normalizeLine(t); if (!inBody.has(n)) inBody.set(n, new Set()); /** @type {Set<number>} */ (inBody.get(n)).add(p); };
    /** @type {{ line: PageLine, keys: string[], pageNumber: boolean }[][]} */
    const cands = pages.map((pg, p) => {
      const lines = pg.lines.filter(l => l.text.trim() && !isProtected(l.text));
      const positioned = lines.length > 0 && lines.every(l => l.top !== undefined);
      /** @type {{ line: PageLine, keys: string[], pageNumber: boolean }[]} */ const out = [];
      if (positioned) {
        for (const l of lines) {
          const top = /** @type {number} */ (l.top);
          const zone = top <= BAND ? 'h' : top >= 1 - BAND ? 'f' : '';
          if (!zone) { body(l.text, p); continue; }
          const dist = zone === 'h' ? /** @type {number} */ (l.fromTop) : /** @type {number} */ (l.fromBottom);
          const b = Math.round(dist / BUCKET), n = normalizeLine(l.text);
          out.push({ line: l, keys: [b - 1, b, b + 1].map(x => `${zone}|${x}|${n}`), pageNumber: PAGE_NUMBER.test(n) });
        }
      } else {
        const k = Math.min(ZONE, lines.length);
        for (let r = k; r < lines.length - k; r++) body(lines[r].text, p);
        for (let r = 0; r < k; r++) {
          const top = lines[r], bottom = lines[lines.length - 1 - r];
          out.push({ line: top, keys: [`h${r}|${normalizeLine(top.text)}`], pageNumber: r === 0 && PAGE_NUMBER.test(normalizeLine(top.text)) });
          out.push({ line: bottom, keys: [`f${r}|${normalizeLine(bottom.text)}`], pageNumber: r === 0 && PAGE_NUMBER.test(normalizeLine(bottom.text)) });
        }
      }
      // Clé principale enregistrée une fois par page (la clé centrale pour les positions)
      for (const c of out) {
        const main = c.keys.length === 3 ? c.keys[1] : c.keys[0];
        if (!seen.has(main)) seen.set(main, new Set());
        /** @type {Set<number>} */ (seen.get(main)).add(p);
      }
      return out;
    });
    for (const list of cands) {
      for (const c of list) {
        /** @type {Set<number>} */ const pagesSeen = new Set();
        for (const k of c.keys) for (const p of seen.get(k) || []) pagesSeen.add(p);
        const bodyPages = inBody.get(normalizeLine(c.line.text))?.size || 0;
        if (c.pageNumber || (nPages >= 2 && pagesSeen.size >= threshold && bodyPages * 2 < pagesSeen.size)) drop.add(c.line);
      }
    }
  }

  return {
    pages: pages.map(pg => pg.lines.filter(l => !drop.has(l)).map(l => l.text).join('\n')),
    removed: drop.size,
    removedLines: [...drop].map(l => l.text)
  };
}

module.exports = { removeHeadersFooters, normalizeLine };
