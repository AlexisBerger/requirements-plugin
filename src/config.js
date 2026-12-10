// @ts-check
'use strict';

const vscode = require('vscode');
const { SETTINGS } = require('./configSchema');
const { LEGACY_DEFAULTS } = require('./core/defaults');

/** Lit un paramètre `specNav.<key>` avec sa valeur par défaut du schéma. */
function setting(/** @type {string} */ key) {
  const def = SETTINGS.find(s => s.key === key);
  return vscode.workspace.getConfiguration('specNav').get(key, def ? def.default : undefined);
}

/** Options du parseur et du diff (src/core) construites à partir des paramètres utilisateur. */
function coreOptions() {
  const cfg = vscode.workspace.getConfiguration('specNav');
  /** @type {Record<string, any>} */
  const o = {};
  for (const s of SETTINGS) if (s.option) {
    const v = cfg.get(s.key, s.default);
    o[s.option] = LEGACY_DEFAULTS[s.option]?.includes(/** @type {any} */ (v)) ? s.default : v;
  }
  return o;
}

/** Paramètres qui imposent de ré-analyser (sans ré-extraire) les documents. */
const PARSE_KEYS = SETTINGS.filter(s => s.option && !s.option.startsWith('diff')).map(s => 'specNav.' + s.key);

module.exports = { setting, coreOptions, PARSE_KEYS };
