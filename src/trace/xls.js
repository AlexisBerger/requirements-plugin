// @ts-check
'use strict';

/**
 * Lecture des classeurs Excel 97-2003 (.xls, BIFF8 dans un fichier composé OLE2), sans dépendance :
 * valeurs des cellules (texte, nombres, booléens, résultats de formules) de chaque feuille.
 * Format utilisé notamment par les exports de Squash TM.
 */

const ENDOFCHAIN = 0xfffffffe, FREESECT = 0xffffffff;

/**
 * Flux d'un fichier composé OLE2 (Compound File Binary).
 * @param {Buffer} buf @returns {Map<string, Buffer>} nom du flux → contenu
 */
function readCfb(buf) {
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xe011cfd0 || buf.readUInt32LE(4) !== 0xe11ab1a1) throw new Error('fichier .xls invalide (en-tête OLE2 absent).');
  const secSize = 1 << buf.readUInt16LE(30), miniSize = 1 << buf.readUInt16LE(32);
  const nFat = buf.readUInt32LE(44), dirStart = buf.readUInt32LE(48), cutoff = buf.readUInt32LE(56);
  const miniFatStart = buf.readUInt32LE(60), nMiniFat = buf.readUInt32LE(64);
  let difatStart = buf.readUInt32LE(68);
  const sector = (/** @type {number} */ n) => buf.subarray(512 + n * secSize, 512 + (n + 1) * secSize);
  // Secteurs de la FAT : 109 dans l'en-tête, puis chaîne DIFAT
  /** @type {number[]} */ const fatSecs = [];
  for (let i = 0; i < 109 && fatSecs.length < nFat; i++) { const v = buf.readUInt32LE(76 + i * 4); if (v !== FREESECT) fatSecs.push(v); }
  for (let guard = 0; difatStart !== ENDOFCHAIN && difatStart !== FREESECT && fatSecs.length < nFat && guard < 1e5; guard++) {
    const s = sector(difatStart);
    for (let i = 0; i < secSize / 4 - 1 && fatSecs.length < nFat; i++) { const v = s.readUInt32LE(i * 4); if (v !== FREESECT) fatSecs.push(v); }
    difatStart = s.readUInt32LE(secSize - 4);
  }
  const fat = new Uint32Array(fatSecs.length * secSize / 4);
  fatSecs.forEach((f, k) => { const s = sector(f); for (let i = 0; i < secSize / 4; i++) fat[k * secSize / 4 + i] = s.readUInt32LE(i * 4); });
  const chain = (/** @type {number} */ start, /** @type {Uint32Array} */ table) => {
    /** @type {number[]} */ const out = [];
    for (let n = start; n !== ENDOFCHAIN && n !== FREESECT && n < table.length && out.length <= table.length; n = table[n]) out.push(n);
    return out;
  };
  const stream = (/** @type {number} */ start) => Buffer.concat(chain(start, fat).map(sector));
  // Répertoire
  const dir = stream(dirStart);
  /** @type {{ name: string, type: number, start: number, size: number }[]} */ const entries = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const len = dir.readUInt16LE(o + 64);
    entries.push({ name: dir.toString('utf16le', o, o + Math.max(0, len - 2)), type: dir[o + 66], start: dir.readUInt32LE(o + 116), size: dir.readUInt32LE(o + 120) });
  }
  const root = entries.find(e => e.type === 5);
  // Mini-flux (petits flux < cutoff)
  const miniStream = root ? stream(root.start) : Buffer.alloc(0);
  const miniFatBuf = nMiniFat ? stream(miniFatStart) : Buffer.alloc(0);
  const miniFat = new Uint32Array(miniFatBuf.length / 4);
  for (let i = 0; i < miniFat.length; i++) miniFat[i] = miniFatBuf.readUInt32LE(i * 4);
  /** @type {Map<string, Buffer>} */ const out = new Map();
  for (const e of entries) {
    if (e.type !== 2) continue;
    const data = e.size < cutoff
      ? Buffer.concat(chain(e.start, miniFat).map(n => miniStream.subarray(n * miniSize, (n + 1) * miniSize)))
      : stream(e.start);
    out.set(e.name, data.subarray(0, e.size));
  }
  return out;
}

/**
 * Feuilles d'un classeur .xls.
 * @param {Buffer} buf @returns {{ name: string, rows: string[][] }[]}
 */
function readXls(buf) {
  const streams = readCfb(buf);
  const wb = streams.get('Workbook') || streams.get('Book');
  if (!wb) throw new Error('fichier .xls sans classeur (flux « Workbook » absent).');
  if (!streams.get('Workbook')) throw new Error('classeur Excel 5/95 non pris en charge : enregistrez-le au format .xlsx.');

  // Enregistrements BIFF ; les CONTINUE sont rattachés à l'enregistrement précédent (utile pour la SST)
  /** @type {{ type: number, data: Buffer, parts: Buffer[], pos: number }[]} */ const recs = [];
  for (let o = 0; o + 4 <= wb.length;) {
    const type = wb.readUInt16LE(o), len = wb.readUInt16LE(o + 2);
    const data = wb.subarray(o + 4, o + 4 + len);
    if (type === 0x003c && recs.length) recs[recs.length - 1].parts.push(data);
    else recs.push({ type, data, parts: [data], pos: o });
    o += 4 + len;
  }

  /** Chaîne XLUnicodeString à la position p de data (longueur sur 1 ou 2 octets). */
  const xlString = (/** @type {Buffer} */ d, /** @type {number} */ p, /** @type {1|2} */ lenBytes) => {
    const cch = lenBytes === 1 ? d[p] : d.readUInt16LE(p);
    const flags = d[p + lenBytes];
    let q = p + lenBytes + 1;
    const rich = flags & 0x08 ? d.readUInt16LE(q) : 0; if (flags & 0x08) q += 2;
    const ext = flags & 0x04 ? d.readUInt32LE(q) : 0; if (flags & 0x04) q += 4;
    const n = flags & 0x01 ? cch * 2 : cch;
    const text = flags & 0x01 ? d.toString('utf16le', q, q + n) : d.toString('latin1', q, q + n);
    return { text, end: q + n + rich * 4 + ext };
  };

  // Table des chaînes partagées (SST), chaînes pouvant être coupées entre enregistrements CONTINUE
  /** @type {string[]} */ const sst = [];
  const sstRec = recs.find(r => r.type === 0x00fc);
  if (sstRec) {
    const parts = sstRec.parts;
    let pi = 0, p = 8;
    const unique = parts[0].readUInt32LE(4);
    const next = () => { pi++; p = 0; };
    for (let k = 0; k < unique && pi < parts.length; k++) {
      if (p >= parts[pi].length) next();
      if (pi >= parts.length) break;
      let d = parts[pi];
      const cch = d.readUInt16LE(p);
      let flags = d[p + 2];
      p += 3;
      const rich = flags & 0x08 ? d.readUInt16LE(p) : 0; if (flags & 0x08) p += 2;
      const ext = flags & 0x04 ? d.readUInt32LE(p) : 0; if (flags & 0x04) p += 4;
      let s = '', left = cch;
      while (left > 0) {
        if (p >= d.length) { next(); if (pi >= parts.length) break; d = parts[pi]; flags = d[0]; p = 1; }
        const wide = flags & 0x01;
        const avail = Math.min(left, Math.floor((d.length - p) / (wide ? 2 : 1)));
        s += wide ? d.toString('utf16le', p, p + avail * 2) : d.toString('latin1', p, p + avail);
        p += avail * (wide ? 2 : 1);
        left -= avail;
      }
      // Mises en forme et données étendues, éventuellement sur l'enregistrement suivant
      let skip = rich * 4 + ext;
      while (skip > 0 && pi < parts.length) {
        const take = Math.min(skip, parts[pi].length - p);
        skip -= take; p += take;
        if (skip > 0) { next(); if (pi >= parts.length) break; }
      }
      sst.push(s);
    }
  }

  // Feuilles (BOUNDSHEET : position du BOF de la feuille dans le flux)
  const sheets = recs.filter(r => r.type === 0x0085).map(r => ({
    pos: r.data.readUInt32LE(0), type: r.data[5], name: xlString(r.data, 6, 1).text
  })).filter(s => s.type === 0);

  /** Valeur d'un nombre RK. */
  const rk = (/** @type {number} */ v) => {
    let n;
    if (v & 0x02) n = v >> 2;
    else { const b = Buffer.alloc(8); b.writeUInt32LE(v & 0xfffffffc, 4); n = b.readDoubleLE(0); }
    return v & 0x01 ? n / 100 : n;
  };
  const num = (/** @type {number} */ n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1e10) / 1e10));

  return sheets.map(sh => {
    /** @type {string[][]} */ const rows = [];
    const set = (/** @type {number} */ r, /** @type {number} */ c, /** @type {string} */ v) => { (rows[r] = rows[r] || [])[c] = v; };
    let i = recs.findIndex(r => r.pos === sh.pos);
    if (i < 0) return { name: sh.name, rows: [] };
    let pendingFormula = /** @type {[number, number] | null} */ (null);
    for (i++; i < recs.length && recs[i].type !== 0x000a; i++) {
      const { type, data: d } = recs[i];
      switch (type) {
        case 0x00fd: set(d.readUInt16LE(0), d.readUInt16LE(2), sst[d.readUInt32LE(6)] ?? ''); break; // LABELSST
        case 0x0204: set(d.readUInt16LE(0), d.readUInt16LE(2), xlString(d, 6, 2).text); break; // LABEL
        case 0x00d6: set(d.readUInt16LE(0), d.readUInt16LE(2), xlString(d, 6, 2).text); break; // RSTRING
        case 0x0203: set(d.readUInt16LE(0), d.readUInt16LE(2), num(d.readDoubleLE(6))); break; // NUMBER
        case 0x027e: set(d.readUInt16LE(0), d.readUInt16LE(2), num(rk(d.readUInt32LE(6)))); break; // RK
        case 0x00bd: { // MULRK
          const r = d.readUInt16LE(0), c0 = d.readUInt16LE(2), n = (d.length - 6) / 6;
          for (let k = 0; k < n; k++) set(r, c0 + k, num(rk(d.readUInt32LE(4 + k * 6 + 2))));
          break;
        }
        case 0x0205: set(d.readUInt16LE(0), d.readUInt16LE(2), d[7] ? '' : d[6] ? 'VRAI' : 'FAUX'); break; // BOOLERR
        case 0x0006: { // FORMULA : résultat numérique, ou chaîne dans l'enregistrement STRING suivant
          const r = d.readUInt16LE(0), c = d.readUInt16LE(2);
          if (d.readUInt16LE(12) !== 0xffff) set(r, c, num(d.readDoubleLE(6)));
          else if (d[6] === 0) pendingFormula = [r, c];
          else if (d[6] === 1) set(r, c, d[8] ? 'VRAI' : 'FAUX');
          break;
        }
        case 0x0207: if (pendingFormula) { set(pendingFormula[0], pendingFormula[1], xlString(Buffer.concat(recs[i].parts), 0, 2).text); pendingFormula = null; } break;
      }
    }
    for (let r = 0; r < rows.length; r++) rows[r] = Array.from(rows[r] || [], v => v ?? '');
    return { name: sh.name, rows: Array.from(rows, r => r || []) };
  });
}

module.exports = { readXls, readCfb };
