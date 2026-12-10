// @ts-check
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { docxToText, docxToPages } = require('./docx');
const { filterPages } = require('../core/pages');
const { pdfToPages } = require('./pdf');
const { removeHeadersFooters } = require('./headersFooters');

const WORD_EXT = new Set(['.docx', '.docm', '.dotx', '.dotm']);
const OFFICE_EXT = new Set(['.doc', '.odt', '.rtf']);
const TEXT_EXT = new Set(['.txt', '.md', '.text', '.spec']);
const SUPPORTED_EXT = new Set([...WORD_EXT, ...OFFICE_EXT, ...TEXT_EXT, '.pdf']);

/** Nettoie le texte extrait : fins de ligne, espaces insécables, caractères invisibles. */
function normalizeText(/** @type {string} */ text) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\f/g, '\n')
    .replace(/[   ]/g, ' ')
    .replace(/[​-‍﻿­]/g, '')
    .replace(/[‐‑]/g, '-')
    .split('\n').map(l => l.replace(/[ \t]+$/, '')).join('\n');
}

/** Conversion .doc/.odt/.rtf → texte via LibreOffice (optionnel). */
function libreOfficeToText(/** @type {string} */ file, /** @type {string} */ exe) {
  return new Promise((resolve, reject) => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'specnav-'));
    execFile(exe, ['--headless', '--convert-to', 'txt:Text (encoded):UTF8', '--outdir', out, file], { timeout: 120000 }, err => {
      try {
        if (err) throw new Error(`LibreOffice : ${err.message}`);
        const txt = path.join(out, path.basename(file, path.extname(file)) + '.txt');
        resolve(fs.readFileSync(txt, 'utf8'));
      } catch (e) { reject(e); } finally { fs.rmSync(out, { recursive: true, force: true }); }
    });
  });
}

/**
 * Extrait le texte d'un document de spécification.
 * @param {string} file chemin absolu
 * @param {{ vendorDir: string, pdfEngine?: string, pdftotextPath?: string, libreOfficePath?: string,
 *   ignorePages?: string, ignoreHeadersFooters?: boolean, headerMarginMm?: number, footerMarginMm?: number, protectPatterns?: RegExp[], log?: (m: string) => void }} opts
 * @returns {Promise<string>}
 */
async function extractText(file, opts) {
  const ext = path.extname(file).toLowerCase();
  let text;
  const skipPages = String(opts.ignorePages || '').trim();
  const logRemoved = (/** @type {number[]} */ removed, /** @type {number} */ total, extra = '') => {
    if (opts.log && skipPages) opts.log(`[extraction] ${path.basename(file)} : ${removed.length ? `page(s) ${removed.join(', ')} ignorée(s)` : 'aucune page ignorée'} sur ${total}${extra}`);
  };
  if (WORD_EXT.has(ext)) {
    const buf = await fs.promises.readFile(file);
    if (skipPages) {
      // Pages d'après la pagination enregistrée par Word, sinon d'après les sauts de page explicites
      const d = docxToPages(buf);
      const f = filterPages(d.pages, skipPages);
      logRemoved(f.removed, d.pages.length, d.rendered ? '' : ' (pagination Word non enregistrée : seuls les sauts de page explicites sont connus)');
      text = f.pages.join('\n');
    } else text = docxToText(buf);
  } else if (ext === '.pdf') {
    // Pages avec positions (PDF.js) : retrait des en-têtes / pieds de page selon leur place sur la page
    let pdfPages = await pdfToPages(file, await fs.promises.readFile(file), opts);
    if (skipPages) {
      const f = filterPages(pdfPages, skipPages);
      logRemoved(f.removed, pdfPages.length);
      pdfPages = f.pages;
    }
    const r = removeHeadersFooters(pdfPages, {
      protect: opts.protectPatterns,
      auto: opts.ignoreHeadersFooters !== false,
      topMarginMm: opts.headerMarginMm,
      bottomMarginMm: opts.footerMarginMm
    });
    if (r.removed && opts.log) opts.log(`[extraction] ${path.basename(file)} : ${r.removed} ligne(s) d'en-tête / pied de page ignorée(s)`);
    text = r.pages.join('\n');
  } else if (TEXT_EXT.has(ext) || OFFICE_EXT.has(ext)) {
    if (OFFICE_EXT.has(ext) && !opts.libreOfficePath) throw new Error(`Format ${ext} : configurez specNav.extraction.libreOfficePath (ex. « soffice ») ou convertissez en .docx.`);
    text = OFFICE_EXT.has(ext) ? await libreOfficeToText(file, /** @type {string} */ (opts.libreOfficePath)) : await fs.promises.readFile(file, 'utf8');
    // Texte : pages séparées par un saut de page (caractère « form feed »)
    if (skipPages) {
      const all = text.split('\f');
      const f = filterPages(all, skipPages);
      logRemoved(f.removed, all.length);
      text = f.pages.join('\n');
    }
  } else {
    throw new Error(`Format non pris en charge : ${ext}`);
  }
  return normalizeText(text);
}

module.exports = { extractText, normalizeText, SUPPORTED_EXT };
