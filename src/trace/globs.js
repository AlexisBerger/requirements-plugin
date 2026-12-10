// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { matchesGlob } = require('../core/fileOverrides');

/**
 * Motifs de fichiers de la configuration de traçabilité : relatifs au dossier de l'espace de travail
 * (« tests/**\/*.robot », « *.robot » = n'importe où), ou absolus, y compris hors de l'espace de travail
 * (« C:\tests\**\*.robot », « /data/tests/**\/*.robot », « \\serveur\partage\tests\**\/*.robot »).
 * Les « \ » sont des séparateurs de chemin (Windows), pas des caractères d'échappement.
 */

/** @param {string} g */
const slashes = g => g.trim().replace(/\\/g, '/');

/** Motif absolu (lecteur Windows, racine Unix, chemin réseau). @param {string} g */
const isAbsoluteGlob = g => /^(?:[A-Za-z]:\/|\/)/.test(slashes(g));

const MAGIC = /[*?[\]{}]/;

/**
 * Sépare un motif absolu en dossier de base (sans caractère générique) et motif relatif à ce dossier.
 * @param {string} g
 * @returns {{ base: string, pattern: string }} pattern vide si le motif désigne un fichier précis
 */
function splitAbsolute(g) {
  const parts = slashes(g).split('/');
  const i = parts.findIndex(p => MAGIC.test(p));
  if (i < 0) return { base: path.normalize(parts.join('/')), pattern: '' };
  let base = parts.slice(0, i).join('/');
  if (/^[A-Za-z]:$/.test(base)) base += '/';
  if (!base) base = '/';
  return { base: path.normalize(base), pattern: parts.slice(i).join('/') };
}

/** Motif relatif normalisé (« *.robot » sans dossier = n'importe où). @param {string} g */
const relativeGlob = g => { const s = slashes(g).replace(/^\.\//, ''); return s.includes('/') ? s : `**/${s}`; };

const SKIP = new Set(['node_modules', '.git', '.svn', '.hg']);

/**
 * Fichiers d'un dossier (hors espace de travail) correspondant à un motif relatif.
 * @param {string} base @param {string} pattern @param {number} [limit]
 * @returns {Promise<string[]>}
 */
async function walkGlob(base, pattern, limit = 50000) {
  /** @type {string[]} */ const out = [];
  const nocase = process.platform === 'win32' || process.platform === 'darwin';
  const pat = nocase ? pattern.toLowerCase() : pattern;
  // Profondeur bornée si le motif n'a pas de « ** »
  const maxDepth = pattern.includes('**') ? Infinity : pattern.split('/').length;
  /** @param {string} dir @param {string} rel @param {number} depth */
  const walk = async (dir, rel, depth) => {
    if (out.length >= limit || depth > maxDepth) return;
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP.has(e.name)) await walk(path.join(dir, e.name), r, depth + 1); }
      else if (matchesGlob(pat, nocase ? r.toLowerCase() : r)) out.push(path.join(dir, e.name));
    }
  };
  await walk(base, '', 1);
  return out;
}

/**
 * Le motif correspond-il à ce chemin (absolu) ou à ce nom de fichier ? Utilisé pour les documents des niveaux
 * et les documents parent / enfant des matrices.
 * @param {string} g @param {string} name nom (ou chemin relatif) du document @param {string} file chemin absolu
 */
function globMatchesDoc(g, name, file) {
  const s = slashes(g), f = slashes(file), n = slashes(name);
  if (isAbsoluteGlob(s)) {
    const nocase = /^[A-Za-z]:\//.test(s) || process.platform === 'win32';
    return nocase ? matchesGlob(s.toLowerCase(), f.toLowerCase()) : matchesGlob(s, f);
  }
  return matchesGlob(s, n) || matchesGlob(s, path.basename(f)) || matchesGlob(relativeGlob(s), f.replace(/^[A-Za-z]:/, '').replace(/^\//, ''));
}

module.exports = { slashes, isAbsoluteGlob, splitAbsolute, relativeGlob, walkGlob, globMatchesDoc };
