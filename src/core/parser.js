// @ts-check
'use strict';

const { DEFAULT_OPTIONS } = require('./defaults');

/**
 * @typedef {{ key: string, value: string, line: number, lines: number[] }} Attribute
 * @typedef {{ text: string, line: number, lines: number[] }} Note  note « Note : <texte> » (plusieurs lignes possibles)
 *   value : texte de l'attribut (lignes séparées par « \n » s'il s'étend sur plusieurs lignes) ; lines : toutes ses lignes
 * @typedef {{ id: string, version?: string, line: number, col: number, len: number, known?: boolean }} RefOccurrence
 * @typedef {{
 *   id: string, version: string, title: string,
 *   textLines: string[], text: string,
 *   attributes: Attribute[], notes: Note[],
 *   headerLine: number, endLine: number, closed: boolean,
 *   textLineNumbers: number[],
 *   occurrences: RefOccurrence[],
 *   specKey?: string, uid?: string
 * }} Requirement
 * @typedef {{ line: number, severity: 'error'|'warning'|'information'|'hint', code: string, message: string }} Issue
 * @typedef {{ lines: string[], requirements: Requirement[], issues: Issue[] }} ParseResult
 */

/** @param {string} pattern @param {string} flags @param {string} name */
function compile(pattern, flags, name) {
  try {
    return new RegExp(pattern, flags);
  } catch (e) {
    throw new Error(`Expression régulière « ${name} » invalide : ${/** @type {Error} */ (e).message}`);
  }
}

/** Compile toutes les regex d'un jeu d'options (lève une erreur explicite si l'une est invalide). */
function compileOptions(options = {}) {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const flags = (o.regexFlags || '').replace(/[gy]/g, '');
  const gflags = flags + 'g';
  return {
    o,
    start: compile(o.startPattern, flags, 'startPattern'),
    end: compile(o.endPattern, flags, 'endPattern'),
    note: o.notePattern ? compile(o.notePattern, flags, 'notePattern') : null,
    attrStart: o.attributesStartPattern ? compile(o.attributesStartPattern, flags, 'attributesStartPattern') : null,
    attr: compile(o.attributePattern, flags, 'attributePattern'),
    ref: o.referencePattern ? compile(o.referencePattern, gflags, 'referencePattern') : null,
    keys: Array.isArray(o.attributeKeys) && o.attributeKeys.length ? new Set(o.attributeKeys.map((/** @type {string} */ k) => String(k).trim().toLowerCase())) : null,
    ignore: (o.ignoreLinePatterns || []).filter(Boolean).map((p, i) => compile(p, flags, `ignoreLinePatterns[${i}]`))
  };
}

/** @param {RegExpExecArray} m @param {string} name @param {number} index */
function group(m, name, index) {
  const g = m.groups && m.groups[name];
  if (g !== undefined) return g;
  return m[index];
}

/**
 * Découpe un texte extrait en exigences.
 * @param {string} text
 * @param {Partial<typeof DEFAULT_OPTIONS>} [options]
 * @param {ReturnType<typeof compileOptions>} [compiled]
 * @returns {ParseResult}
 */
function parseRequirements(text, options, compiled) {
  const rx = compiled || compileOptions(options);
  const lines = text.split('\n');
  /** @type {Requirement[]} */
  const requirements = [];
  /** @type {Issue[]} */
  const issues = [];
  /** @type {{ id: string, version: string, title: string, headerLine: number, body: number[] } | null} */
  let cur = null;

  const close = (/** @type {number} */ endLine, /** @type {boolean} */ explicit) => {
    if (!cur) return;
    requirements.push(finalize(cur, endLine, explicit, lines, rx));
    cur = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) { if (cur) cur.body.push(i); continue; }
    if (rx.ignore.some(r => r.test(line))) continue;

    if (rx.end.test(line)) {
      if (cur) close(i, true);
      else issues.push({ line: i, severity: 'warning', code: 'orphan-end', message: 'Marqueur de fin sans exigence ouverte.' });
      continue;
    }

    const m = rx.start.exec(line);
    if (m) {
      const id = (group(m, 'id', 1) || '').trim();
      if (id) {
        if (cur) {
          if (rx.o.allowImplicitEnd) {
            issues.push({ line: cur.headerLine, severity: 'warning', code: 'missing-end', message: `Exigence ${cur.id} : marqueur de fin manquant (fermée implicitement par ${id}).` });
            let e = i - 1;
            while (e > cur.headerLine && !lines[e].trim()) e--;
            close(e, false);
          } else {
            cur.body.push(i);
            continue;
          }
        }
        const version = ((m.groups && m.groups.version) || '').trim();
        const title = (m.groups && 'title' in m.groups ? m.groups.title || '' : (m.groups ? '' : m[2] || '')).trim();
        cur = { id, version, title: stripParens(title), headerLine: i, body: [] };
        continue;
      }
    }
    if (cur) cur.body.push(i);
  }
  if (cur) {
    issues.push({ line: cur.headerLine, severity: 'warning', code: 'missing-end', message: `Exigence ${cur.id} : marqueur de fin manquant (fin du document).` });
    let e = lines.length - 1;
    while (e > cur.headerLine && !lines[e].trim()) e--;
    close(e, false);
  }

  // Doublons dans un même document
  /** @type {Map<string, number>} */
  const seen = new Map();
  for (const r of requirements) {
    if (seen.has(r.id)) {
      issues.push({ line: r.headerLine, severity: 'error', code: 'duplicate', message: `Identifiant ${r.id} déjà défini ligne ${/** @type {number} */ (seen.get(r.id)) + 1}.` });
    } else seen.set(r.id, r.headerLine);
  }
  return { lines, requirements, issues };
}

/**
 * @param {{ id: string, version: string, title: string, headerLine: number, body: number[] }} cur
 * @param {number} endLine @param {boolean} closed @param {string[]} lines
 * @param {ReturnType<typeof compileOptions>} rx
 * @returns {Requirement}
 */
function finalize(cur, endLine, closed, lines, rx) {
  let body = cur.body.filter(n => lines[n].trim() !== '');
  let title = cur.title;
  if (!title && rx.o.titleOnNextLine && body.length) {
    title = stripParens(lines[body[0]].trim());
    body = body.slice(1);
  }

  // Découpage : texte, puis bloc de notes / attributs. Dans ce bloc, une ligne « Note : » ouvre une note,
  // une ligne « clé: texte » ouvre un attribut, toute autre ligne prolonge l'élément en cours (plusieurs lignes).
  const isNote = (/** @type {number} */ n) => noteMatch(lines[n], rx) !== null;
  /** @type {number[]} */ let textPart = body;
  /** @type {{ n: number, attrOk: boolean }[]} */ let block = [];
  const markerIdx = rx.attrStart ? body.findIndex(n => /** @type {RegExp} */ (rx.attrStart).test(lines[n])) : -1;
  if (markerIdx >= 0) {
    const before = body.slice(0, markerIdx);
    const ni = before.findIndex(isNote);
    textPart = ni >= 0 ? before.slice(0, ni) : before;
    block = [...(ni >= 0 ? before.slice(ni) : []).map(n => ({ n, attrOk: false })), ...body.slice(markerIdx + 1).map(n => ({ n, attrOk: true }))];
  } else {
    // Le bloc commence à la première note, ou (si trailingAttributes) au premier attribut. La première ligne
    // du corps reste du texte, sauf si c'est une note ou si toutes les lignes sont des attributs.
    const note = body.map(isNote);
    const attr = rx.o.trailingAttributes ? body.map((n, i) => !note[i] && !!attrMatch(lines[n], rx)) : body.map(() => false);
    // Bloc d'attributs en tête du corps (« Allocation : BACK; » juste après l'en-tête, avant le texte)
    const lead = rx.o.trailingAttributes && !attr.every(Boolean) ? leadingAttributes(body, lines, rx, attr, note) : 0;
    const rest = body.slice(lead), restNote = note.slice(lead), restAttr = attr.slice(lead);
    let k = rest.length && restAttr.every(Boolean) && lead === 0 ? 0 : rest.findIndex((_, i) => restNote[i] || (restAttr[i] && i >= 1));
    if (k < 0) k = rest.length;
    textPart = rest.slice(0, k);
    block = [...body.slice(0, lead), ...rest.slice(k)].map(n => ({ n, attrOk: !!rx.o.trailingAttributes }));
  }

  /** @type {Attribute[]} */
  const attributes = [];
  /** @type {Note[]} */
  const notes = [];
  const textLineNumbers = [...textPart];
  /** @type {{ value?: string, text?: string, lines: number[] } | null} */ let current = null;
  for (const { n, attrOk } of block) {
    const nt = noteMatch(lines[n], rx);
    let a = nt === null && attrOk ? attrMatch(lines[n], rx) : null;
    // Dans la valeur d'un attribut, une ligne « clé : … » dont la clé commence par une minuscule est la suite
    // du texte (« selon la règle suivante : 3 essais »), pas un nouvel attribut
    if (a && current && !rx.keys && /^[a-zà-ÿ]/.test(a.key)) a = null;
    if (nt !== null) {
      const note = { text: nt, line: n, lines: [n] };
      notes.push(note); current = note;
    } else if (a) {
      const attribute = { key: a.key, value: a.value, line: n, lines: [n] };
      attributes.push(attribute); current = attribute;
    } else if (current) {
      const field = 'value' in current ? 'value' : 'text';
      const prev = /** @type {string} */ (current[field]);
      current[field] = prev ? prev + '\n' + lines[n].trim() : lines[n].trim();
      current.lines.push(n);
    } else {
      textLineNumbers.push(n);
    }
  }

  const textLines = textLineNumbers.map(n => lines[n].replace(/\s+$/, ''));

  /** @type {RefOccurrence[]} */
  const occurrences = [];
  if (rx.ref) {
    const scan = [cur.headerLine, ...body];
    scan.forEach((n, k) => {
      const line = lines[n];
      rx.ref.lastIndex = 0;
      let m;
      while ((m = rx.ref.exec(line))) {
        if (m[0] === '') { rx.ref.lastIndex++; continue; }
        const id = group(m, 'id', 1) || m[0];
        if (id === cur.id) continue;
        const col = m.index + Math.max(0, m[0].indexOf(id));
        const version = m.groups && m.groups.version ? m.groups.version : undefined;
        occurrences.push(version ? { id, version, line: n, col, len: id.length } : { id, line: n, col, len: id.length });
      }
      // Identifiant coupé par un retour à la ligne (fréquent dans les PDF) : « SYS- » + « 002 »
      const next = scan[k + 1];
      if (next !== undefined && /[A-Za-z0-9][-_.]$/.test(line) && /^\s*\d/.test(lines[next])) {
        const tail = /\S+$/.exec(line);
        if (tail) {
          const joined = tail[0] + lines[next].trimStart().split(/\s/)[0];
          rx.ref.lastIndex = 0;
          let j;
          while ((j = rx.ref.exec(joined))) {
            if (j[0] === '') { rx.ref.lastIndex++; continue; }
            const id = group(j, 'id', 1) || j[0];
            if (id === cur.id || j.index + j[0].length <= tail[0].length) continue;
            const col = tail.index + j.index + Math.max(0, j[0].indexOf(id));
            occurrences.push({ id, line: n, col, len: line.length - col });
          }
        }
      }
    });
  }

  return {
    id: cur.id,
    version: cur.version,
    title,
    textLines,
    text: textLines.map(l => l.trim()).join('\n'),
    attributes,
    notes,
    headerLine: cur.headerLine,
    endLine,
    closed,
    textLineNumbers,
    occurrences
  };
}

/**
 * Longueur du bloc d'attributs placé en tête du corps d'une exigence : attributs consécutifs dès la première ligne,
 * avec leurs valeurs sur plusieurs lignes (« Allocation : » puis « BACK; », « FRONT; »). Une ligne de suite doit
 * être courte, ne pas ressembler à une phrase d'exigence (« doit », « shall »…) et suivre une valeur vide ou une
 * ligne terminée par « ; » ou « , » (liste) ; sinon le texte de l'exigence commence. La première ligne reste du
 * texte si sa valeur ressemble à une phrase (« Objectif : le système doit… »).
 * @param {number[]} body @param {string[]} lines @param {ReturnType<typeof compileOptions>} rx
 * @param {boolean[]} attr @param {boolean[]} note
 */
function leadingAttributes(body, lines, rx, attr, note) {
  if (body.length < 2 || !attr[0]) return 0;
  const first = attrMatch(lines[body[0]], rx);
  if (!first || MODAL.test(first.value)) return 0;
  let i = 0, last = first.value;
  for (; i < body.length; i++) {
    const line = lines[body[i]].trim();
    if (i > 0 && note[i]) break;
    if (attr[i]) {
      const a = attrMatch(lines[body[i]], rx);
      if (!a || (i > 0 && MODAL.test(a.value) && !/[;,]$/.test(last))) break;
      last = a.value;
      continue;
    }
    const listy = !last.trim() || /[;,]$/.test(last.trim()) || /^[-–•*]\s/.test(line);
    if (!listy || line.length > 60 || MODAL.test(line)) break;
    last = line;
  }
  return i;
}

/**
 * Ligne de note « Note : texte » → texte (éventuellement vide), ou null.
 * @param {string} line @param {ReturnType<typeof compileOptions>} rx
 */
function noteMatch(line, rx) {
  if (!rx.note) return null;
  const m = rx.note.exec(line);
  if (!m) return null;
  return ((m.groups && m.groups.text !== undefined ? m.groups.text : m[1]) || '').trim();
}

/**
 * Ligne d'attribut « clé: texte » → { key, value }, ou null.
 * Une clé seule (« Description: », texte sur les lignes suivantes) n'est admise que si elle fait au plus 2 mots,
 * pour ne pas prendre une phrase d'introduction (« Le système doit : ») pour un attribut.
 * @param {string} line @param {ReturnType<typeof compileOptions>} rx
 */
function attrMatch(line, rx) {
  const m = rx.attr.exec(line);
  if (!m) return null;
  const key = (group(m, 'key', 1) || '').trim();
  if (!key) return null;
  const value = (group(m, 'value', 2) || '').trim();
  if (rx.keys) return rx.keys.has(key.toLowerCase()) ? { key, value } : null;
  // Séparateur « | » ou tabulation : seulement pour une ligne de tableau à 2 colonnes (pas 3 ou plus)
  const sep = line.slice(line.indexOf(key) + key.length).replace(/^ +/, '')[0];
  if ((sep === '|' && line.split(' | ').length > 2) || (sep === '\t' && line.split('\t').length > 2)) return null;
  // Clé seule (« Critère de validation: », texte sur les lignes suivantes) : pas une phrase d'introduction
  // (« Le système doit : », « Il faut : »)
  if (!value && (key.split(/\s+/).length > 4 || SENTENCE_START.test(key) || MODAL.test(key))) return null;
  return { key, value };
}

/** Débuts de phrase et verbes qui signalent une phrase plutôt qu'une clé d'attribut. */
const SENTENCE_START = /^(?:l[ea]s?|l['’]|une?|des|du|ce|cet|cette|ces|il|elle|ils|elles|on|nous|vous|si|lorsque|quand|the|a|an|it|this|these|if|when)\b/i;
const MODAL = /\b(?:doit|doivent|devra|devront|peut|peuvent|pourra|faut|est|sont|shall|must|should|will|may|can|is|are)\b/i;

/** « (Titre) » → « Titre » (seulement si les parenthèses entourent tout le titre). */
function stripParens(/** @type {string} */ t) {
  const m = /^\((.*)\)$/.exec(t.trim());
  if (!m) return t;
  // « (a) et (b) » : les parenthèses ne forment pas une seule paire englobante
  let depth = 0;
  for (const c of m[1]) { if (c === '(') depth++; else if (c === ')' && --depth < 0) return t; }
  return depth === 0 ? m[1].trim() : t;
}

/** Échappe une chaîne pour l'insérer dans une regex. */
function escapeRegExp(/** @type {string} */ s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = { parseRequirements, compileOptions, escapeRegExp, stripParens };
