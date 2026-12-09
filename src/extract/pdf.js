// @ts-check
'use strict';

const path = require('path');
const { pathToFileURL } = require('url');
const { execFile } = require('child_process');

/** @type {Promise<any> | null} */
let pdfjsPromise = null;

/**
 * PDF.js instancie DOMMatrix au chargement du module (pour le rendu canvas). L'hôte d'extensions
 * VS Code n'a pas de DOM : une implémentation minimale suffit pour l'extraction de texte.
 */
function ensureDomMatrix() {
  const g = /** @type {any} */ (globalThis);
  if (g.DOMMatrix) return;
  class DOMMatrix {
    constructor(init) {
      const m = Array.isArray(init) || ArrayBuffer.isView(init) ? Array.from(/** @type {any} */ (init)) : [1, 0, 0, 1, 0, 0];
      [this.a, this.b, this.c, this.d, this.e, this.f] = m.length >= 6 ? m : [1, 0, 0, 1, 0, 0];
    }
    get is2D() { return true; }
    get isIdentity() { return this.a === 1 && this.b === 0 && this.c === 0 && this.d === 1 && this.e === 0 && this.f === 0; }
    multiplySelf(o) {
      const { a, b, c, d, e, f } = this;
      this.a = a * o.a + c * o.b; this.b = b * o.a + d * o.b;
      this.c = a * o.c + c * o.d; this.d = b * o.c + d * o.d;
      this.e = a * o.e + c * o.f + e; this.f = b * o.e + d * o.f + f;
      return this;
    }
    preMultiplySelf(o) { const t = new DOMMatrix([o.a, o.b, o.c, o.d, o.e, o.f]).multiplySelf(this); Object.assign(this, t); return this; }
    multiply(o) { return new DOMMatrix([this.a, this.b, this.c, this.d, this.e, this.f]).multiplySelf(o); }
    translateSelf(x = 0, y = 0) { return this.multiplySelf({ a: 1, b: 0, c: 0, d: 1, e: x, f: y }); }
    translate(x, y) { return this.multiply({ a: 1, b: 0, c: 0, d: 1, e: x || 0, f: y || 0 }); }
    scaleSelf(sx = 1, sy = sx) { return this.multiplySelf({ a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 }); }
    scale(sx = 1, sy = sx) { return this.multiply({ a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 }); }
    invertSelf() {
      const { a, b, c, d, e, f } = this; const det = a * d - b * c || 1;
      this.a = d / det; this.b = -b / det; this.c = -c / det; this.d = a / det;
      this.e = (c * f - d * e) / det; this.f = (b * e - a * f) / det;
      return this;
    }
    inverse() { return new DOMMatrix([this.a, this.b, this.c, this.d, this.e, this.f]).invertSelf(); }
    transformPoint(p = {}) { const x = p.x || 0, y = p.y || 0; return { x: this.a * x + this.c * y + this.e, y: this.b * x + this.d * y + this.f, z: 0, w: 1 }; }
  }
  g.DOMMatrix = DOMMatrix;
}

function loadPdfjs(/** @type {string} */ vendorDir) {
  if (!pdfjsPromise) {
    ensureDomMatrix();
    // PDF.js avertit (console.log) de l'absence de @napi-rs/canvas, inutile pour extraire du texte
    const log = console.log, warn = console.warn;
    const filter = (/** @type {Function} */ fn) => (/** @type {any[]} */ ...args) => { if (!/^Warning: Cannot (load|polyfill)/.test(String(args[0]))) fn(...args); };
    console.log = filter(log); console.warn = filter(warn);
    // Import dynamique d'un module ESM depuis CommonJS (Node ≥ 18 / Electron)
    const workerUrl = pathToFileURL(path.join(vendorDir, 'pdf.worker.min.mjs')).href;
    pdfjsPromise = (async () => {
      const lib = await import(pathToFileURL(path.join(vendorDir, 'pdf.min.mjs')).href);
      lib.GlobalWorkerOptions.workerSrc = workerUrl;
      // Dans l'hôte d'extensions, PDF.js utilise en priorité globalThis.pdfjsWorker, qu'une AUTRE
      // extension (visionneuse PDF…) peut avoir défini avec une autre version de PDF.js
      // (« The API version … does not match the Worker version … »). On impose donc notre worker
      // le temps que PDF.js le mémorise, puis on restaure la valeur de l'autre extension.
      // (l'import du worker écrase lui-même globalThis.pdfjsWorker : sauvegarde AVANT l'import)
      const g = /** @type {any} */ (globalThis);
      const had = Object.prototype.hasOwnProperty.call(g, 'pdfjsWorker');
      const previous = g.pdfjsWorker;
      const worker = await import(workerUrl);
      g.pdfjsWorker = { WorkerMessageHandler: worker.WorkerMessageHandler };
      try {
        await lib.PDFWorker._setupFakeWorkerGlobal; // lu une seule fois puis mis en cache par PDF.js
      } finally {
        if (had) g.pdfjsWorker = previous; else delete g.pdfjsWorker;
      }
      return lib;
    })().finally(() => { console.log = log; console.warn = warn; });
    pdfjsPromise.catch(() => { pdfjsPromise = null; });
  }
  return pdfjsPromise;
}

/**
 * @typedef {{ text: string, top?: number, fromTop?: number, fromBottom?: number, cells?: { x: number, text: string }[] }} PageLine
 *   top : position verticale relative (0 = haut de page, 1 = bas) ; fromTop / fromBottom : distance au bord en points ;
 *   cells : segments de la ligne séparés par un grand blanc (colonnes de tableau), avec leur abscisse
 * @typedef {{ lines: PageLine[], height?: number }} Page
 */

/**
 * Extraction via PDF.js (embarqué) : lignes reconstituées à partir des coordonnées, avec leur position
 * sur la page (utilisée pour repérer les en-têtes / pieds de page quel que soit l'ordre du flux PDF).
 * @param {Buffer} buf @param {string} vendorDir
 * @returns {Promise<Page[]>}
 */
async function pdfjsPages(buf, vendorDir) {
  const lib = await loadPdfjs(vendorDir);
  const task = lib.getDocument({
    data: new Uint8Array(buf),
    // PDF.js exige un « / » final, y compris sous Windows (les API fs de Node acceptent les « / »)
    cMapUrl: path.join(vendorDir, 'cmaps').replace(/\\/g, '/') + '/',
    cMapPacked: true,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0
  });
  const doc = await task.promise;
  /** @type {Page[]} */ const pages = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      // Le viewport applique la rotation de la page : vy = distance au bord haut tel qu'affiché
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      /** @type {PageLine[]} */ const lines = [];
      let line = '', lastY = /** @type {number|null} */ (null), lastEnd = /** @type {number|null} */ (null), vy = 0;
      /** @type {number[]} */ let cellX = [];
      const flush = () => {
        const text = line.replace(/\s+$/, '');
        const cells = text.split('\t').map((t, i) => ({ x: cellX[i] ?? cellX[cellX.length - 1] ?? 0, text: t.trim() }));
        lines.push({ text, top: vp.height ? vy / vp.height : undefined, fromTop: vy, fromBottom: vp.height - vy, cells });
        line = ''; lastY = null; lastEnd = null; cellX = [];
      };
      for (const it of tc.items) {
        if (!('str' in it)) continue;
        const [, , c, d, x, y] = it.transform;
        const h = Math.hypot(c, d) || it.height || 10;
        if (it.str === '') { if (it.hasEOL && line) flush(); continue; }
        if (lastY !== null && Math.abs(y - lastY) > h * 0.5) flush();
        // Blanc très large (certains PDF matérialisent l'écart entre deux cellules de tableau par un espace
        // étiré) : séparateur de colonnes, rendu par une tabulation
        if (/^\s+$/.test(it.str) && (it.width || 0) > h * 2) {
          if (line.trim()) line = line.replace(/\s+$/, '') + '\t';
          lastY = y; lastEnd = x + (it.width || 0);
          if (it.hasEOL) flush();
          continue;
        }
        // Grand écart horizontal (colonnes d'un tableau) : tabulation ; petit écart : espace
        else if (lastEnd !== null && x - lastEnd > h * 2 && line.trim() && !/\t$/.test(line)) line = line.replace(/\s+$/, '') + '\t';
        else if (lastEnd !== null && x - lastEnd > h * 0.2 && !/\s$/.test(line) && !/^\s/.test(it.str)) line += ' ';
        if (!line) vy = vp.convertToViewportPoint(x, y)[1];
        if (!line || /\t$/.test(line)) cellX.push(x);
        line += it.str;
        lastY = y; lastEnd = x + (it.width || 0);
        if (it.hasEOL) flush();
      }
      if (line) flush();
      pages.push({ lines, height: vp.height });
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return pages;
}

/** Texte brut via PDF.js (pages séparées par « \f »). */
async function pdfjsToText(/** @type {Buffer} */ buf, /** @type {string} */ vendorDir) {
  const pages = await pdfjsPages(buf, vendorDir);
  return pages.map(pg => pg.lines.map(l => l.text).join('\n')).join('\n\f\n');
}

/** Extraction via l'outil pdftotext (poppler) s'il est installé. */
function pdftotextToText(/** @type {string} */ file, exe = 'pdftotext') {
  return new Promise((resolve, reject) => {
    execFile(exe || 'pdftotext', ['-enc', 'UTF-8', '-layout', file, '-'], { maxBuffer: 256 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(new Error(`pdftotext : ${err.message}`)); else resolve(stdout);
    });
  });
}

/**
 * Texte pdftotext (mode -layout, qui conserve les colonnes des tableaux) → pages sans positions.
 * Les grands blancs (3 espaces ou plus) entre deux textes deviennent une tabulation (séparateur de colonnes),
 * l'indentation de début de ligne est retirée.
 */
function textToPages(/** @type {string} */ text) {
  return text.replace(/\r\n?/g, '\n').split('\f').map(p => ({
    lines: p.split('\n').map(t => ({ text: t.replace(/^\s+/, '').replace(/(\S) {3,}(?=\S)/g, '$1\t').replace(/\s+$/, '') }))
  }));
}

/**
 * Pages d'un PDF (PDF.js avec positions, ou pdftotext sans positions).
 * @param {string} file @param {Buffer} buf
 * @param {{ pdfEngine?: string, pdftotextPath?: string, vendorDir: string }} opts
 * @returns {Promise<Page[]>}
 */
async function pdfToPages(file, buf, opts) {
  const engine = opts.pdfEngine || 'auto';
  if (engine === 'pdftotext') return textToPages(await pdftotextToText(file, opts.pdftotextPath));
  try {
    return await pdfjsPages(buf, opts.vendorDir);
  } catch (e) {
    if (engine === 'pdfjs') throw e;
    try {
      return textToPages(await pdftotextToText(file, opts.pdftotextPath));
    } catch (e2) {
      throw new Error(`Lecture PDF impossible. PDF.js : ${/** @type {Error} */ (e).message} — ${/** @type {Error} */ (e2).message}`);
    }
  }
}

/** Texte d'un PDF (pages séparées par « \f »). */
async function pdfToText(/** @type {string} */ file, /** @type {Buffer} */ buf, /** @type {any} */ opts) {
  const pages = await pdfToPages(file, buf, opts);
  return pages.map(pg => pg.lines.map(l => l.text).join('\n')).join('\n\f\n');
}

module.exports = { pdfToText, pdfToPages, pdfjsPages, pdfjsToText, pdftotextToText };
