// @ts-check
'use strict';

/**
 * Lecture de tableaux : Excel (.xlsx / .xlsm), CSV, et tableaux de PDF (colonnes reconstituées
 * d'après la position des cellules). Sans dépendance.
 *
 * @typedef {{ name: string, rows: string[][] }} Sheet   rows[i][j] : texte de la cellule (ligne i, colonne j)
 * @typedef {{ x: number, text: string }} PdfCell
 * @typedef {{ text: string, cells?: PdfCell[] }} PdfLine
 */

const fs = require('fs');
const { readXls } = require('./xls');
const path = require('path');
const { readZip } = require('../extract/zip');
const { decodeXml } = require('../extract/docx');

// ---------------------------------------------------------------------------
// Excel (.xlsx)
// ---------------------------------------------------------------------------

/** « AB12 » → index de colonne (0 pour A). */
function colIndex(/** @type {string} */ ref) {
  const letters = /^[A-Z]+/.exec(ref)?.[0] || 'A';
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}

/** Texte d'un élément <si> / <is> (texte simple ou « rich text » en plusieurs <r><t>). */
function richText(/** @type {string} */ xml) {
  let out = '';
  // Les annotations phonétiques (<rPh>) ne font pas partie du texte
  const clean = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t\s*\/>/g;
  let m;
  while ((m = re.exec(clean))) out += m[1] ? decodeXml(m[1]) : '';
  return out;
}

/**
 * @param {Buffer} buf
 * @returns {Sheet[]}
 */
function readXlsx(buf) {
  const zip = readZip(buf);
  const text = (/** @type {string} */ n) => { const b = zip.read(n); return b ? b.toString('utf8') : ''; };
  const workbook = text('xl/workbook.xml');
  if (!workbook) throw new Error('Classeur Excel invalide (xl/workbook.xml introuvable).');
  const rels = text('xl/_rels/workbook.xml.rels');
  /** @type {Map<string, string>} */ const target = new Map();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0])?.[1], t = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
    if (id && t) target.set(id, t.replace(/^\/?xl\//, '').replace(/^\//, ''));
  }
  /** @type {string[]} */ const shared = [];
  for (const m of text('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(richText(m[1]));

  /** @type {Sheet[]} */ const sheets = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = decodeXml(/\bname="([^"]*)"/.exec(m[0])?.[1] || '');
    const rid = /\br:id="([^"]+)"/.exec(m[0])?.[1] || /\bid="([^"]+)"/.exec(m[0])?.[1] || '';
    const file = target.get(rid);
    if (!file) continue;
    const xml = text('xl/' + file);
    /** @type {string[][]} */ const rows = [];
    for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const r = Number(/\br="(\d+)"/.exec(rm[1])?.[1] || rows.length + 1) - 1;
      const row = rows[r] || (rows[r] = []);
      for (const cm of (rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cm[1], body = cm[2] || '';
        const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
        const c = ref ? colIndex(ref) : row.length;
        const type = /\bt="(\w+)"/.exec(attrs)?.[1];
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let val = '';
        if (type === 's') val = shared[Number(v)] ?? '';
        else if (type === 'inlineStr') val = richText(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] || '');
        else if (type === 'b') val = v === '1' ? 'VRAI' : 'FAUX';
        else val = v !== undefined ? decodeXml(v) : '';
        row[c] = val;
      }
    }
    // Cellules fusionnées : la valeur est recopiée dans toute la zone (ex. id parent fusionné sur plusieurs lignes)
    for (const mm of xml.matchAll(/<mergeCell\b[^>]*ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
      const c0 = colIndex(mm[1]), r0 = Number(mm[2]) - 1, c1 = colIndex(mm[3]), r1 = Number(mm[4]) - 1;
      const val = rows[r0]?.[c0] ?? '';
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        if (r === r0 && c === c0) continue;
        (rows[r] || (rows[r] = []))[c] = val;
      }
    }
    sheets.push({ name, rows: normalizeRows(rows) });
  }
  return sheets;
}

/** Comble les trous (lignes / cellules absentes) et nettoie les textes. */
function normalizeRows(/** @type {string[][]} */ rows) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] || [];
    const row = [];
    for (let j = 0; j < r.length; j++) row.push(String(r[j] ?? '').replace(/\r\n?/g, '\n').replace(/[ ]/g, ' ').trim());
    out.push(row);
  }
  return out;
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

function readCsv(/** @type {string} */ text) {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0] || '';
  const delim = [';', '\t', ','].map(d => [d, first.split(d).length]).sort((a, b) => /** @type {number} */ (b[1]) - /** @type {number} */ (a[1]))[0][0];
  /** @type {string[][]} */ const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return [{ name: 'CSV', rows: normalizeRows(rows) }];
}

// ---------------------------------------------------------------------------
// Tableaux de PDF
// ---------------------------------------------------------------------------

/**
 * Reconstitue un tableau à partir des lignes d'un PDF (avec positions des cellules).
 * La ligne d'en-tête est repérée par `isHeader` ; les colonnes sont placées aux abscisses de ses cellules.
 * Une nouvelle ligne de tableau commence quand `isRowStart(cellules)` est vrai ; sinon les cellules
 * prolongent la ligne en cours (texte coupé sur plusieurs lignes dans une cellule). L'en-tête répété en
 * haut de chaque page est ignoré.
 * @param {PdfLine[]} lines
 * @param {(cells: string[]) => boolean} isHeader
 * @param {(row: string[]) => boolean} isRowStart
 * @returns {Sheet[]}
 */
function pdfTable(lines, isHeader, isRowStart) {
  const hi = lines.findIndex(l => (l.cells?.length || 0) >= 2 && isHeader((l.cells || []).map(c => c.text)));
  if (hi < 0) return [];
  const header = /** @type {PdfCell[]} */ (lines[hi].cells);
  const xs = header.map(c => c.x);
  const headerKey = header.map(c => c.text).join('\t');
  const colOf = (/** @type {number} */ x) => {
    let k = 0;
    for (let j = 0; j < xs.length; j++) if (x >= xs[j] - 6) k = j;
    return k;
  };
  /** @type {string[][]} */ const rows = [header.map(c => c.text)];
  /** @type {string[] | null} */ let cur = null;
  for (const l of lines.slice(hi + 1)) {
    const cells = l.cells && l.cells.length ? l.cells : [{ x: 0, text: l.text }];
    if (!l.text.trim()) continue;
    if (cells.map(c => c.text).join('\t') === headerKey) continue; // en-tête répété
    const row = new Array(xs.length).fill('');
    for (const c of cells) { const k = colOf(c.x); row[k] = row[k] ? row[k] + ' ' + c.text : c.text; }
    if (!cur || isRowStart(row)) { cur = row; rows.push(cur); }
    else for (let j = 0; j < row.length; j++) if (row[j]) cur[j] = cur[j] ? cur[j] + '\n' + row[j] : row[j];
  }
  return [{ name: 'PDF', rows: normalizeRows(rows) }];
}

// ---------------------------------------------------------------------------
// Point d'entrée
// ---------------------------------------------------------------------------

/**
 * Lit un fichier tabulaire. Pour un PDF, `pdf` doit fournir les lignes et les critères d'en-tête / de début de ligne.
 * @param {string} file
 * @param {{ pdfLines?: (file: string) => Promise<PdfLine[]>, isHeader?: (cells: string[]) => boolean, isRowStart?: (row: string[]) => boolean }} [opts]
 * @returns {Promise<Sheet[]>}
 */
/**
 * Texte d'un fichier CSV : UTF-8 (avec ou sans BOM), UTF-16 (BOM), sinon Windows-1252 / ISO-8859-1
 * (exports Excel ou Squash TM sous Windows).
 * @param {Buffer} buf
 */
function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\ufeff/, ''); } catch {
    try { return new TextDecoder('windows-1252').decode(buf); } catch { return buf.toString('latin1'); }
  }
}

async function readTable(file, opts = {}) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.xlsx' || ext === '.xlsm' || ext === '.xls') {
    // D'après le contenu : certains outils (dont Squash TM) nomment .xls un classeur .xlsx, et inversement
    const buf = await fs.promises.readFile(file);
    if (buf[0] === 0x50 && buf[1] === 0x4b) return readXlsx(buf);
    if (buf.readUInt32LE(0) === 0xe011cfd0) return readXls(buf);
    if (ext === '.xls' && /^\s*</.test(buf.subarray(0, 200).toString('latin1'))) throw new Error('fichier .xls au format HTML / XML : enregistrez-le au format .xlsx.');
    throw new Error('classeur Excel illisible (ni .xlsx ni .xls).');
  }
  if (ext === '.csv' || ext === '.tsv' || ext === '.txt') return readCsv(decodeText(await fs.promises.readFile(file)));
  if (ext === '.pdf') {
    if (!opts.pdfLines || !opts.isHeader || !opts.isRowStart) throw new Error('Lecture d\'un tableau PDF : paramètres manquants.');
    return pdfTable(await opts.pdfLines(file), opts.isHeader, opts.isRowStart);
  }
  throw new Error(`Format de tableau non pris en charge : ${ext}`);
}

module.exports = { decodeText, readTable, readXlsx, readCsv, pdfTable, colIndex };
