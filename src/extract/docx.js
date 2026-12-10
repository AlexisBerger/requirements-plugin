// @ts-check
'use strict';

const { readZip } = require('./zip');

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function decodeXml(/** @type {string} */ s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? m;
  });
}

/**
 * Convertit word/document.xml en texte : un paragraphe Word = une ligne.
 * Les lignes de tableau sont rendues « cellule | cellule » (une cellule seule → ses paragraphes tels quels).
 * Le texte supprimé en mode révision (w:delText), les codes de champ et les contenus de repli (mc:Fallback) sont ignorés.
 * Avec `pages`, un saut de page est marqué par une ligne PAGE_MARK : sauts de page tels que Word les a calculés
 * au dernier enregistrement (w:lastRenderedPageBreak) s'il y en a, sinon sauts explicites (saut de page, « saut de
 * page avant », section sur une nouvelle page). Un paragraphe appartient à la page où il commence.
 * @param {string} xml @param {{ pages?: boolean }} [opts]
 */
function documentXmlToText(xml, opts = {}) {
  const rendered = !!opts.pages && xml.includes('w:lastRenderedPageBreak');
  const explicit = !!opts.pages && !rendered;
  /** Saut de page à placer avant le paragraphe courant (au niveau du corps du document). */
  let breakBefore = false, breakAfter = false, pendingBreak = false;
  let inPPr = 0;
  /** @type {string[]} */ const out = [];
  /** @type {string[]} */ const paraStack = [];
  /** @type {{ row: string[][] | null, cell: string[] | null }[]} */ const tables = [];
  let inText = false, skip = 0, inTabs = 0;

  const sink = () => {
    for (let k = tables.length - 1; k >= 0; k--) if (tables[k].cell) return /** @type {string[]} */ (tables[k].cell);
    return out;
  };

  const re = /<(\/?)([\w:]+)((?:\s[^>]*?)?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(xml))) {
    if (m[5] !== undefined) {
      if (inText && !skip && paraStack.length) paraStack[paraStack.length - 1] += decodeXml(m[5]);
      continue;
    }
    const closing = m[1] === '/', name = m[2], self = m[4] === '/';
    if (name === 'mc:Fallback') { if (!self) skip += closing ? -1 : 1; continue; }
    if (skip) continue;
    switch (name) {
      case 'w:p':
        if (!closing) { paraStack.push(''); if (paraStack.length === 1) { breakBefore = false; breakAfter = false; } }
        if (closing || self) {
          const text = paraStack.pop() ?? '';
          const target = sink();
          if (opts.pages && target === out && paraStack.length === 0) {
            if (breakBefore || pendingBreak) { out.push(PAGE_MARK); pendingBreak = false; }
            out.push(...text.split('\n'));
            if (breakAfter) pendingBreak = true;
          } else {
            // Un paragraphe imbriqué (zone de texte) est émis comme une ligne à part entière
            if (opts.pages && (breakBefore || breakAfter) && target !== out) pendingBreak = true;
            target.push(...text.split('\n'));
          }
        }
        break;
      case 'w:pPr':
        if (!self) inPPr += closing ? -1 : 1;
        break;
      case 'w:pageBreakBefore':
        if (explicit && inPPr && !/w:val="(?:0|false)"/.test(m[3])) breakBefore = true;
        break;
      case 'w:type':
        // Section qui commence sur une nouvelle page (sectPr dans le paragraphe : la page suivante commence après)
        if (explicit && inPPr && /w:val="(?:nextPage|oddPage|evenPage)"/.test(m[3])) breakAfter = true;
        break;
      case 'w:lastRenderedPageBreak':
        if (rendered && paraStack.length) {
          // Avant tout texte du paragraphe : la page commence avec lui ; sinon il est à cheval → page suivante
          if (paraStack[0].trim() === '') breakBefore = true; else breakAfter = true;
        }
        break;
      case 'w:t':
        inText = !closing && !self;
        break;
      case 'w:tabs':
        if (!self) inTabs += closing ? -1 : 1;
        break;
      case 'w:tab':
        if (!closing && !inTabs && paraStack.length) paraStack[paraStack.length - 1] += '\t';
        break;
      case 'w:br': case 'w:cr':
        if (!closing && paraStack.length) {
          if (explicit && /w:type="page"/.test(m[3])) { if (paraStack[0].trim() === '') breakBefore = true; else breakAfter = true; }
          else paraStack[paraStack.length - 1] += '\n';
        }
        break;
      case 'w:noBreakHyphen':
        if (!closing && paraStack.length) paraStack[paraStack.length - 1] += '-';
        break;
      case 'w:sym': {
        const ch = /w:char="([0-9A-Fa-f]+)"/.exec(m[3]);
        if (ch && paraStack.length) {
          const code = parseInt(ch[1], 16);
          paraStack[paraStack.length - 1] += code >= 0xf000 ? '•' : String.fromCodePoint(code);
        }
        break;
      }
      case 'w:tbl':
        if (!closing && !self) tables.push({ row: null, cell: null });
        else if (closing) tables.pop();
        break;
      case 'w:tr': {
        const t = tables[tables.length - 1];
        if (!t) break;
        if (!closing) t.row = [];
        else if (t.row) {
          const row = t.row; t.row = null;
          const target = sink();
          if (opts.pages && target === out && pendingBreak) { out.push(PAGE_MARK); pendingBreak = false; }
          if (row.length === 1) target.push(...row[0]);
          else if (row.length === 2) {
            // Tableau clé / valeur : « clé | 1re ligne de la valeur », puis une ligne par paragraphe de la valeur
            const key = row[0].map(x => x.trim()).filter(Boolean).join(' ');
            const val = row[1].map(x => x.trim()).filter(Boolean);
            target.push(`${key} | ${val[0] ?? ''}`.trimEnd(), ...val.slice(1));
          }
          else target.push(row.map(c => c.map(x => x.trim()).filter(Boolean).join(' ')).join(' | '));
        }
        break;
      }
      case 'w:tc': {
        const t = tables[tables.length - 1];
        if (!t) break;
        if (!closing) t.cell = [];
        else if (t.cell) { if (t.row) t.row.push(t.cell); t.cell = null; }
        break;
      }
    }
  }
  return out.join('\n');
}

/** Ligne qui sépare deux pages dans le texte produit avec `pages`. */
const PAGE_MARK = '\f';

/**
 * Pages d'un document Word (texte de chaque page). Un document sans information de pagination
 * (ni rendu enregistré par Word, ni saut explicite) forme une seule page.
 * @param {Buffer} buf @returns {{ pages: string[], rendered: boolean }}
 */
function docxToPages(buf) {
  const zip = readZip(buf);
  const xml = zip.read('word/document.xml');
  if (!xml) throw new Error('word/document.xml introuvable : ce fichier n\'est pas un document Word.');
  const x = xml.toString('utf8');
  const text = documentXmlToText(x, { pages: true });
  /** @type {string[]} */ const pages = [];
  let cur = [];
  for (const line of text.split('\n')) {
    if (line === PAGE_MARK) { pages.push(cur.join('\n')); cur = []; } else cur.push(line);
  }
  pages.push(cur.join('\n'));
  return { pages, rendered: x.includes('w:lastRenderedPageBreak') };
}

/** @param {Buffer} buf */
function docxToText(buf) {
  const zip = readZip(buf);
  const xml = zip.read('word/document.xml');
  if (!xml) throw new Error('word/document.xml introuvable : ce fichier n\'est pas un document Word.');
  return documentXmlToText(xml.toString('utf8'));
}

module.exports = { docxToText, docxToPages, documentXmlToText, decodeXml, PAGE_MARK };
