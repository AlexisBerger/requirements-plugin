// @ts-check
'use strict';

const { parseRequirements, compileOptions, escapeRegExp } = require('./parser');
const { resolveFileOptions, ruleLabel, OVERRIDABLE } = require('./fileOverrides');

/**
 * @typedef {import('./parser').Requirement} Requirement
 * @typedef {import('./parser').Issue} Issue
 * @typedef {{
 *   key: string, name: string, path: string, text: string,
 *   lines: string[], requirements: Requirement[], issues: Issue[],
 *   byId: Map<string, Requirement>, error?: string, external?: boolean, rules?: string[]
 * }} Spec
 * @typedef {{ id: string, targets: Requirement[], cited: string[], stale: boolean }} OutRef
 *   cited : versions citées (« SYS-001/2 ») ; stale : une version citée diffère de la version courante d'une cible
 */

/**
 * Ensemble de spécifications indexées + résolution des références croisées.
 * Indépendant de VS Code (testable en Node pur).
 */
class SpecModel {
  constructor() {
    /** @type {Map<string, Spec>} */
    this.specs = new Map();
    /** @type {Map<string, Requirement[]>} id → définitions (plusieurs si l'id existe dans plusieurs documents) */
    this.byId = new Map();
    /** @type {Map<string, Requirement>} uid → exigence */
    this.byUid = new Map();
    /** @type {Map<string, OutRef[]>} uid → références sortantes */
    this.outgoing = new Map();
    /** @type {Map<string, Requirement[]>} uid → exigences qui la référencent */
    this.incoming = new Map();
    /** @type {Map<string, Requirement[]>} id non résolu → exigences qui le citent */
    this.unresolved = new Map();
    /** @type {Map<string, ReturnType<typeof compileOptions>>} regex compilées par jeu d'options */
    this.compiled = new Map();
    /** @type {Record<string, any>} */
    this._options = {};
  }

  /** Options globales ; les modifier vide le cache des regex compilées. */
  get options() { return this._options; }
  set options(o) { this._options = o || {}; this.compiled.clear(); }

  /**
   * Options de parsing d'un fichier (options globales + règles `fileOverrides` qui le concernent).
   * @param {string} name chemin relatif à l'espace de travail (ou nom du fichier)
   * @param {string} [fullPath] chemin absolu (pour les fichiers hors de l'espace de travail)
   */
  parseOptionsFor(name, fullPath) {
    const { options, matched } = resolveFileOptions(this.options, fullPath ? [name, fullPath] : name);
    const cacheKey = JSON.stringify(matched);
    let rx = this.compiled.get(cacheKey);
    if (!rx) {
      try {
        rx = compileOptions(options);
      } catch (e) {
        const rules = matched.map(k => ruleLabel(this.options.fileOverrides[k], k)).join(', ');
        throw new Error(rules ? `${/** @type {Error} */ (e).message} (specNav.requirement.fileOverrides, ${rules})` : /** @type {Error} */ (e).message);
      }
      this.compiled.set(cacheKey, rx);
    }
    return { options, rx, matched, rules: matched.map(k => ruleLabel(this.options.fileOverrides[k], k)) };
  }

  /** Vérifie toutes les regex : globales et de chaque règle `fileOverrides` (lève une erreur explicite). */
  static validate(/** @type {Record<string, any>} */ options) {
    compileOptions(options);
    (options.fileOverrides || []).forEach((rule, k) => {
      if (!rule || typeof rule !== 'object' || !rule.files) throw new Error(`specNav.requirement.fileOverrides : la ${ruleLabel(rule, k)} doit définir « files » (motif de fichiers).`);
      try { compileOptions({ ...options, ...pick(rule) }); } catch (e) {
        throw new Error(`${/** @type {Error} */ (e).message} (specNav.requirement.fileOverrides, ${ruleLabel(rule, k)})`);
      }
    });
  }

  /** Analyse (ou ré-analyse) un document. */
  setSpec(key, { name, path, text, external = false }) {
    const { options, rx, rules } = this.parseOptionsFor(name, path);
    const parsed = parseRequirements(text, options, rx);
    /** @type {Spec} */
    const spec = { key, name, path, text, external, ...parsed, byId: new Map(), rules };
    const counts = new Map();
    for (const r of spec.requirements) {
      const n = (counts.get(r.id) || 0) + 1;
      counts.set(r.id, n);
      r.specKey = key;
      r.uid = n === 1 ? `${key}#${r.id}` : `${key}#${r.id}#${n}`;
      if (n === 1) spec.byId.set(r.id, r);
    }
    this.specs.set(key, spec);
    return spec;
  }

  /** Enregistre un document illisible (pour l'afficher en erreur dans l'arbre). */
  setError(key, { name, path, external = false }, error) {
    this.specs.set(key, { key, name, path, text: '', external, lines: [], requirements: [], issues: [], byId: new Map(), error });
  }

  removeSpec(key) { this.specs.delete(key); }

  /** Change les options puis ré-analyse tous les documents à partir du texte déjà extrait. */
  reparseAll(options) {
    this.options = options || {};
    for (const s of [...this.specs.values()]) {
      if (!s.error) this.setSpec(s.key, s);
    }
    this.rebuild();
  }

  /** Recalcule les index globaux et résout les références. */
  rebuild() {
    this.byId.clear(); this.byUid.clear(); this.outgoing.clear(); this.incoming.clear(); this.unresolved.clear();
    for (const s of this.specs.values()) {
      for (const r of s.requirements) {
        this.byUid.set(/** @type {string} */ (r.uid), r);
        if (!this.byId.has(r.id)) this.byId.set(r.id, []);
        /** @type {Requirement[]} */ (this.byId.get(r.id)).push(r);
      }
    }

    // Références vers des identifiants connus mais ne respectant pas referencePattern
    if (this.options.matchKnownIds !== false && this.byId.size) {
      const known = this.knownIdRegex();
      for (const s of this.specs.values()) {
        for (const r of s.requirements) {
          const have = new Set(r.occurrences.map(o => `${o.line}:${o.col}`));
          r.occurrences = r.occurrences.filter(o => !o.known);
          for (const n of [r.headerLine, ...r.textLineNumbers, ...r.attributes.flatMap(a => a.lines || [a.line]), ...(r.notes || []).flatMap(x => x.lines)]) {
            const line = s.lines[n];
            if (line === undefined) continue;
            known.lastIndex = 0;
            let m;
            while ((m = known.exec(line))) {
              const kid = /** @type {any} */ (m.groups).id, kver = /** @type {any} */ (m.groups).version;
              if (kid === r.id) continue;
              if (n === r.headerLine && m.index < line.indexOf(r.id) + r.id.length) continue;
              if (have.has(`${n}:${m.index}`)) continue;
              // Évite de doubler une occurrence plus longue déjà trouvée par referencePattern
              if (r.occurrences.some(o => o.line === n && m && o.col <= m.index && o.col + o.len >= m.index + m[0].length)) continue;
              r.occurrences.push(kver ? { id: kid, version: kver, line: n, col: m.index, len: kid.length, known: true } : { id: kid, line: n, col: m.index, len: kid.length, known: true });
            }
          }
          r.occurrences.sort((a, b) => a.line - b.line || a.col - b.col);
        }
      }
    }

    // Une référence inconnue n'est retenue que si son préfixe correspond à une famille d'identifiants
    // connue (ex. « SRS-NAV-099 » oui, « AES-256 » ou « ISO-9001 » non).
    const prefixes = new Set([...this.byId.keys()].map(idPrefix));
    const keepUnknown = (/** @type {string} */ id) => this.options.unresolvedRequireKnownPrefix === false || prefixes.has(idPrefix(id));

    for (const s of this.specs.values()) {
      for (const r of s.requirements) {
        r.occurrences = r.occurrences.filter(o => this.byId.has(o.id) || keepUnknown(o.id));
        const uid = /** @type {string} */ (r.uid);
        /** @type {OutRef[]} */
        const outs = [];
        const ids = [...new Set(r.occurrences.map(o => o.id))];
        for (const id of ids) {
          let targets = this.byId.get(id) || [];
          const local = targets.filter(t => t.specKey === r.specKey);
          if (local.length) targets = local.slice(0, 1);
          else if (targets.length > 1 && this.options.preferLatestVersion !== false) targets = this.latestVersions(targets);
          const cited = [...new Set(r.occurrences.filter(o => o.id === id && o.version).map(o => /** @type {string} */ (o.version)))];
          const stale = this.options.checkReferenceVersions !== false && cited.length > 0 &&
            targets.some(t => !!t.version && cited.some(v => !sameVersion(v, t.version)));
          outs.push({ id, targets, cited, stale });
          if (!targets.length) {
            if (!this.unresolved.has(id)) this.unresolved.set(id, []);
            /** @type {Requirement[]} */ (this.unresolved.get(id)).push(r);
          }
          for (const t of targets) {
            const tu = /** @type {string} */ (t.uid);
            if (!this.incoming.has(tu)) this.incoming.set(tu, []);
            /** @type {Requirement[]} */ (this.incoming.get(tu)).push(r);
          }
        }
        this.outgoing.set(uid, outs);
      }
    }
  }

  /** Parmi plusieurs définitions d'un même identifiant, garde la dernière version de chaque document (« SRS_v2 » plutôt que « SRS_v1 »). */
  latestVersions(/** @type {Requirement[]} */ targets) {
    /** @type {Map<string, Requirement>} */ const best = new Map();
    for (const t of targets) {
      const s = /** @type {Spec} */ (this.specs.get(/** @type {string} */ (t.specKey)));
      const fam = specFamily(s.path);
      const cur = best.get(fam);
      if (!cur || compareVersions(s.path, /** @type {Spec} */ (this.specs.get(/** @type {string} */ (cur.specKey))).path) > 0) best.set(fam, t);
    }
    return [...best.values()];
  }

  /**
   * Versions de `target` citées par l'exigence `citingUid` qui diffèrent de sa version courante (vide = à jour).
   * @param {string} citingUid @param {Requirement} target @returns {string[]}
   */
  staleCitations(citingUid, target) {
    if (this.options.checkReferenceVersions === false || !target.version) return [];
    const o = (this.outgoing.get(citingUid) || []).find(x => x.id === target.id);
    return o ? o.cited.filter(v => !sameVersion(v, /** @type {string} */ (target.version))) : [];
  }

  /** Nombre de références de l'exigence vers une version qui n'est plus la version courante. */
  staleCount(/** @type {string} */ uid) {
    return (this.outgoing.get(uid) || []).filter(o => o.stale).length;
  }

  knownIdRegex() {
    const ids = [...this.byId.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp);
    return new RegExp(`(?<![\\w.\\-])(?<id>${ids.join('|')})(?:/(?<version>[0-9A-Za-z]+(?:\\.[0-9A-Za-z]+)*))?(?![\\w\\-]|\\.\\w)`, 'g');
  }

  /** @returns {Requirement[]} */
  allRequirements() {
    return [...this.specs.values()].flatMap(s => s.requirements);
  }

  /** Avertissements globaux par document (doublons inter-documents, références non résolues). */
  globalIssues(specKey) {
    const s = this.specs.get(specKey);
    if (!s) return [];
    /** @type {(Issue & {col?: number, len?: number})[]} */
    const out = [];
    for (const r of s.requirements) {
      const defs = this.byId.get(r.id) || [];
      const fam = specFamily(s.path);
      // Une autre version du même document qui redéfinit l'identifiant est normale : pas de message
      const others = defs.filter(d => d.specKey !== specKey && specFamily(/** @type {Spec} */ (this.specs.get(/** @type {string} */ (d.specKey))).path) !== fam);
      if (others.length) {
        const names = [...new Set(others.map(d => this.specs.get(/** @type {string} */ (d.specKey))?.name))].join(', ');
        out.push({ line: r.headerLine, severity: 'information', code: 'duplicate-global', message: `${r.id} est aussi défini dans : ${names}.` });
      }
      const outs = this.outgoing.get(/** @type {string} */ (r.uid)) || [];
      const unresolved = new Set(outs.filter(o => !o.targets.length).map(o => o.id));
      for (const occ of r.occurrences) {
        if (unresolved.has(occ.id)) {
          out.push({ line: occ.line, col: occ.col, len: occ.len, severity: 'warning', code: 'unresolved', message: `Référence ${occ.id} introuvable dans les spécifications indexées.` });
          continue;
        }
        if (!occ.version || this.options.checkReferenceVersions === false) continue;
        const o = outs.find(x => x.id === occ.id);
        for (const t of o ? o.targets : []) {
          if (!t.version || sameVersion(occ.version, t.version)) continue;
          const where = t.specKey !== specKey ? ` (${this.specs.get(/** @type {string} */ (t.specKey))?.name})` : '';
          const future = compareVersionStrings(occ.version, t.version) > 0;
          out.push({
            line: occ.line, col: occ.col, len: occ.len + 1 + occ.version.length, severity: 'warning', code: 'stale-reference',
            message: future
              ? `Référence ${occ.id}/${occ.version} : cette version n'existe pas encore, la version courante est ${t.version}${where}.`
              : `Référence ${occ.id}/${occ.version} obsolète : l'exigence est passée en version ${t.version}${where}. Vérifier l'impact puis mettre à jour la référence.`
          });
        }
      }
    }
    return out;
  }

  /**
   * Données du graphe : un nœud par exigence (+ nœuds « fantômes » pour les références non résolues).
   */
  graphData() {
    const specs = [...this.specs.values()].filter(s => !s.error);
    const specIndex = new Map(specs.map((s, i) => [s.key, i]));
    /** @type {any[]} */ const nodes = [];
    const nodeIndex = new Map();
    for (const s of specs) {
      for (const r of s.requirements) {
        nodeIndex.set(r.uid, nodes.length);
        nodes.push({
          u: r.uid, id: r.id, v: r.version, t: r.title, s: specIndex.get(s.key),
          x: r.text.length > 700 ? r.text.slice(0, 700) + '…' : r.text,
          a: r.attributes.map(a => [a.key, a.value]),
          n: (r.notes || []).map(x => x.text)
        });
      }
    }
    /** @type {number[][]} */ const edges = [];
    for (const s of specs) {
      for (const r of s.requirements) {
        const from = nodeIndex.get(r.uid);
        for (const o of this.outgoing.get(/** @type {string} */ (r.uid)) || []) {
          if (o.targets.length) {
            for (const t of o.targets) {
              const stale = o.stale && !!t.version && o.cited.some(v => !sameVersion(v, t.version));
              edges.push(stale ? [from, nodeIndex.get(t.uid), 1] : [from, nodeIndex.get(t.uid)]);
            }
          } else {
            const k = 'unresolved#' + o.id;
            if (!nodeIndex.has(k)) {
              nodeIndex.set(k, nodes.length);
              nodes.push({ u: k, id: o.id, t: 'Référence non résolue', s: -1, d: 1, x: '', a: [] });
            }
            edges.push([from, nodeIndex.get(k)]);
          }
        }
      }
    }
    return {
      specs: specs.map(s => ({ key: s.key, name: s.name, n: s.requirements.length })),
      nodes, edges
    };
  }
}

/** Famille d'un identifiant : « SRS-NAV-012 » → « SRS-NAV ». */
function idPrefix(/** @type {string} */ id) {
  return id.replace(/[-_.]?\d+$/, '');
}

/** Nom de fichier sans extension ni numéro de version : « SRS_Navigation_v2.0.docx » → « srs_navigation ». */
function specFamily(/** @type {string} */ p) {
  const base = p.split(/[\\/]/).pop().replace(/\.[^.]+$/, '').toLowerCase();
  return base.replace(/[\s_\-.]*(?:v|ver|version|rev|r|ed|issue|ind|indice)?[\s_\-.]*\d+(?:[._-]\d+)*[a-z]?$/i, '').replace(/[\s_\-.]+$/, '') || base;
}

/** Compare deux noms de versions (tri « naturel » : v2 < v10). */
function compareVersions(/** @type {string} */ a, /** @type {string} */ b) {
  const n = (/** @type {string} */ p) => p.split(/[\\/]/).pop() || p;
  return n(a).localeCompare(n(b), undefined, { numeric: true, sensitivity: 'base' });
}

/** Compare deux numéros de version d'exigence (« 2 » < « 10 », « 1.2 » < « 1.10 », « A » < « B »). */
function compareVersionStrings(/** @type {string} */ a, /** @type {string} */ b) {
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

/** Versions égales, en ignorant un éventuel préfixe « v » et la casse (« V2 » = « 2 »). */
function sameVersion(/** @type {string} */ a, /** @type {string} */ b) {
  const n = (/** @type {string} */ v) => String(v).trim().replace(/^v(?=\d)/i, '').toLowerCase();
  return n(a) === n(b);
}

/** Champs d'une règle `fileOverrides` qui redéfinissent une option. */
function pick(/** @type {any} */ rule) {
  /** @type {Record<string, any>} */ const o = {};
  for (const k of OVERRIDABLE) if (rule[k] !== undefined && rule[k] !== null) o[k] = rule[k];
  return o;
}

module.exports = { SpecModel, idPrefix, specFamily, compareVersions, compareVersionStrings, sameVersion };
