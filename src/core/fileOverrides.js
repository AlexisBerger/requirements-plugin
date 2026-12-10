// @ts-check
'use strict';

const { DEFAULT_OPTIONS, LEGACY_DEFAULTS } = require('./defaults');

/**
 * Regex différentes selon le fichier : `fileOverrides` est une liste de règles
 * `{ files: "<glob>", startPattern?: …, endPattern?: …, … }`. Toutes les règles dont le motif
 * correspond au fichier s'appliquent, dans l'ordre (la dernière l'emporte), par-dessus les options globales.
 */

/** Options du parseur qu'une règle peut redéfinir. */
const OVERRIDABLE = [
  'startPattern', 'endPattern', 'attributePattern', 'attributesStartPattern', 'referencePattern',
  'notePattern', 'ignorePages', 'ignoreHeadersFooters', 'headerMarginMm', 'footerMarginMm', 'regexFlags', 'attributeKeys', 'trailingAttributes', 'allowImplicitEnd', 'titleOnNextLine', 'ignoreLinePatterns'
];

/** @type {Map<string, RegExp>} */
const globCache = new Map();

/**
 * Glob → RegExp : `**` (tout, y compris « / »), `*` et `?` (hors « / »), `{a,b}`, `[abc]`.
 * Insensible à la casse (les noms de fichiers Word / PDF le sont souvent sous Windows).
 */
function globToRegExp(/** @type {string} */ glob) {
  let re = globCache.get(glob);
  if (re) return re;
  let out = '', i = 0, brace = 0;
  while (i < glob.length) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i += 2;
        if (glob[i] === '/') { i++; out += '(?:.*/)?'; } else out += '.*';
        continue;
      }
      out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '{') { brace++; out += '(?:'; }
    else if (c === '}' && brace) { brace--; out += ')'; }
    else if (c === ',' && brace) out += '|';
    else if (c === '[') {
      const j = glob.indexOf(']', i + 1);
      if (j > i) { out += '[' + glob.slice(i + 1, j).replace(/^!/, '^').replace(/\\/g, '\\\\') + ']'; i = j; }
      else out += '\\[';
    } else out += c.replace(/[.+^$()|\\\]]/g, '\\$&');
    i++;
  }
  re = new RegExp('^' + out + '$', 'i');
  globCache.set(glob, re);
  return re;
}

/**
 * Le fichier correspond-il au motif ? Le moteur essaie le chemin relatif à l'espace de travail puis le
 * chemin absolu (utile pour les fichiers ajoutés hors de l'espace de travail).
 * Un motif sans « / » est comparé au seul nom du fichier (« SRS_*.docx » vaut dans tous les dossiers).
 */
function matchesGlob(/** @type {string} */ glob, /** @type {string} */ file) {
  const p = file.replace(/\\/g, '/').replace(/^\.\//, '');
  const g = String(glob || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!g) return false;
  if (!g.includes('/')) return globToRegExp(g).test(p.split('/').pop() || p);
  return globToRegExp(g).test(p);
}

/**
 * Options effectives pour un fichier.
 * @param {Record<string, any>} options options globales (contenant éventuellement `fileOverrides`)
 * @param {string | string[]} file chemin relatif ou nom du fichier (plusieurs formes possibles, ex. chemin relatif et chemin absolu)
 * @returns {{ options: Record<string, any>, matched: number[] }} matched : index des règles appliquées
 */
function resolveFileOptions(options, file) {
  const rules = Array.isArray(options.fileOverrides) ? options.fileOverrides : [];
  /** @type {number[]} */ const matched = [];
  const files = (Array.isArray(file) ? file : [file]).filter(Boolean);
  if (!rules.length || !files.length) return { options, matched };
  const merged = { ...options };
  rules.forEach((rule, k) => {
    if (!rule || typeof rule !== 'object') return;
    const globs = Array.isArray(rule.files) ? rule.files : [rule.files];
    if (!globs.some(g => typeof g === 'string' && files.some(f => matchesGlob(g, f)))) return;
    matched.push(k);
    for (const key of OVERRIDABLE) if (rule[key] !== undefined && rule[key] !== null) {
      // Ancienne valeur par défaut recopiée dans la règle → valeur par défaut actuelle
      merged[key] = LEGACY_DEFAULTS[key]?.includes(rule[key]) ? /** @type {any} */ (DEFAULT_OPTIONS)[key] : rule[key];
    }
  });
  return { options: matched.length ? merged : options, matched };
}

/** Libellé d'une règle pour l'affichage. */
function ruleLabel(/** @type {any} */ rule, /** @type {number} */ k) {
  const name = rule && rule.name ? `« ${rule.name} »` : `n° ${k + 1}`;
  const files = rule && rule.files ? (Array.isArray(rule.files) ? rule.files.join(', ') : rule.files) : '';
  return `règle ${name}${files ? ` (${files})` : ''}`;
}

module.exports = { OVERRIDABLE, globToRegExp, matchesGlob, resolveFileOptions, ruleLabel };

// ---------------------------------------------------------------------------
// Regex ayant perdu leurs « \ » (copiées sans doubler les « \ » dans settings.json)
// ---------------------------------------------------------------------------

const PATTERN_KEYS = ['startPattern', 'endPattern', 'attributePattern', 'attributesStartPattern', 'notePattern', 'referencePattern'];

/**
 * Une regex semble avoir perdu ses « \ » si elle contient une classe abrégée sans « \ » (« s* », « d+ », « w+ »…)
 * juste après un début de regex, de groupe ou de classe : « ^s*[(?<id>… » au lieu de « ^\s*\[(?<id>… ».
 */
function looksUnescaped(/** @type {string} */ pattern) {
  return typeof pattern === 'string' && /(?:^|[\^()|\]])[sdwSDW][*+?]/.test(pattern);
}

/**
 * Regex suspectes dans les options (globales et règles fileOverrides).
 * @param {Record<string, any>} options
 * @returns {{ name: string, pattern: string }[]}
 */
function suspiciousPatterns(options) {
  /** @type {{ name: string, pattern: string }[]} */ const out = [];
  const check = (/** @type {Record<string, any>} */ o, /** @type {string} */ prefix) => {
    for (const k of PATTERN_KEYS) if (looksUnescaped(o[k])) out.push({ name: prefix + k, pattern: o[k] });
    (Array.isArray(o.ignoreLinePatterns) ? o.ignoreLinePatterns : []).forEach((p, i) => {
      if (looksUnescaped(p)) out.push({ name: `${prefix}ignoreLinePatterns[${i}]`, pattern: p });
    });
  };
  check(options, '');
  (Array.isArray(options.fileOverrides) ? options.fileOverrides : []).forEach((r, k) => {
    if (r && typeof r === 'object') check(r, `fileOverrides (${ruleLabel(r, k)}) › `);
  });
  return out;
}

module.exports.looksUnescaped = looksUnescaped;
module.exports.suspiciousPatterns = suspiciousPatterns;
module.exports.PATTERN_KEYS = PATTERN_KEYS;
