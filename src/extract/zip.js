// @ts-check
'use strict';

const zlib = require('zlib');

/**
 * Lecteur ZIP minimal (suffisant pour les fichiers Office Open XML), sans dépendance.
 * @param {Buffer} buf
 */
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) {
    if (buf.length > 8 && buf.readUInt32LE(0) === 0xe011cfd0) {
      throw new Error('Fichier Word au format binaire (.doc) ou document protégé / chiffré : convertissez-le en .docx ou configurez specNav.extraction.libreOfficePath.');
    }
    throw new Error('Archive ZIP invalide : le fichier n\'est pas un document Word (.docx) valide.');
  }
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  /** @type {Map<string, { method: number, csize: number, off: number }>} */
  const entries = new Map();
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Répertoire central ZIP corrompu.');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    entries.set(name, { method, csize, off });
    p += 46 + nlen + xlen + clen;
  }
  return {
    names: () => [...entries.keys()],
    /** @param {string} name @returns {Buffer | null} */
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      if (buf.readUInt32LE(e.off) !== 0x04034b50) throw new Error(`Entrée ZIP corrompue : ${name}`);
      const nl = buf.readUInt16LE(e.off + 26), xl = buf.readUInt16LE(e.off + 28);
      const start = e.off + 30 + nl + xl;
      const data = buf.subarray(start, start + e.csize);
      if (e.method === 0) return Buffer.from(data);
      if (e.method === 8) return zlib.inflateRawSync(data);
      throw new Error(`Méthode de compression ZIP non supportée (${e.method}) pour ${name}`);
    }
  };
}

module.exports = { readZip };
