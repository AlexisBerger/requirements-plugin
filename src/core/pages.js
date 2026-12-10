// @ts-check
'use strict';

/**
 * Sélection de pages à ignorer : « 1 », « 1-3 », « -1 » (dernière page), « -2 » (avant-dernière),
 * « -3--1 » ou « -3..-1 » (trois dernières), « 10- » ou « 10.. » (de la 10e à la fin), séparés par « , » ou « ; ».
 * Numéros à partir de 1 ; un nombre négatif compte depuis la fin.
 */

/**
 * @param {string} spec
 * @returns {(page: number, total: number) => boolean} page (1 = première) → à ignorer ?
 */
function parsePageSpec(spec) {
  const s = String(spec ?? '').trim();
  if (!s) return () => false;
  /** @type {{ a: number, b: number | null }[]} */ const ranges = [];
  for (const raw of s.split(/[,;]/)) {
    const part = raw.trim().replace(/\s+/g, '');
    if (!part) continue;
    let m = /^(-?\d+)$/.exec(part);
    if (m) { ranges.push({ a: Number(m[1]), b: Number(m[1]) }); continue; }
    m = /^(-?\d+)(?:-|\.\.|:)(-?\d+)$/.exec(part);
    if (m) { ranges.push({ a: Number(m[1]), b: Number(m[2]) }); continue; }
    m = /^(-?\d+)(?:-|\.\.|:)$/.exec(part);
    if (m) { ranges.push({ a: Number(m[1]), b: null }); continue; }
    throw new Error(`pages à ignorer : « ${raw.trim()} » n'est pas compris (exemples : 1, 1-3, -1, -2--1, 10-).`);
  }
  if (ranges.some(r => r.a === 0 || r.b === 0)) throw new Error('pages à ignorer : la numérotation commence à 1 (-1 = dernière page).');
  return (page, total) => ranges.some(r => {
    const abs = (/** @type {number} */ n) => (n < 0 ? total + 1 + n : n);
    const a = abs(r.a), b = r.b === null ? total : abs(r.b);
    return page >= Math.min(a, b) && page <= Math.max(a, b);
  });
}

/**
 * Pages conservées et numéros des pages retirées.
 * @template T @param {T[]} pages @param {string} spec
 * @returns {{ pages: T[], removed: number[] }}
 */
function filterPages(pages, spec) {
  const skip = parsePageSpec(spec);
  /** @type {number[]} */ const removed = [];
  const kept = pages.filter((_, i) => { const x = skip(i + 1, pages.length); if (x) removed.push(i + 1); return !x; });
  return { pages: kept, removed };
}

module.exports = { parsePageSpec, filterPages };
