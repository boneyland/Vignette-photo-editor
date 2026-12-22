// The zip writer and the CRC-32 it (and the PNG chunks in export.js) use (docs/es-modules-migration.md, step 4.4). No imports.
const CRC_T = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
// crc: the CRC-32 of what came before, when the data comes in pieces
export function crc32(u8, crc = 0) {
  let c = ~crc >>> 0;
  for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}
// ---- a small zip writer (stored, no compression: JPEG and PNG are already compressed) ----------------------
// Sizes and offsets are 32-bit and the file count 16-bit, and ZIP64 is not written: past either a set goes into several zips.
const MAX_ZIP = 0xffffffff,
  MAX_FILES = 0xffff;
// files: [{ name, data: Blob }] -> the zips (Blobs) that hold them, in order, each at most `bytes` long with `count` files
export async function makeZips(files, { bytes = MAX_ZIP, count = MAX_FILES } = {}) {
  const enc = new TextEncoder(),
    groups = [[]];
  let len = 22; // the end record
  for (const f of files) {
    const nm = enc.encode(f.name),
      n = 30 + 46 + 2 * nm.length + f.data.size; // local header, central entry, the name in both, the data
    if (22 + n > bytes) throw new Error(f.name + ' is too large to go in a zip');
    let g = groups[groups.length - 1];
    if (g.length && (len + n > bytes || g.length >= count)) {
      groups.push((g = []));
      len = 22;
    }
    g.push({ nm, data: f.data });
    len += n;
  }
  const zips = [];
  for (const g of groups) zips.push(await zipOf(g));
  return zips;
}
// Zips `files` and hands each zip to send(blob, name), one at a time: "-part-1" and so on only when there is more than one.
// made({ parts, size }) is called before the first. Resolves what send said.
export async function sendZips(files, name, send, made, limit) {
  const zips = await makeZips(files, limit),
    parts = zips.map((z, i) => (zips.length > 1 ? name.replace(/\.zip$/, '-part-' + (i + 1) + '.zip') : name)),
    said = [];
  made({ parts, size: zips.reduce((s, z) => s + z.size, 0) });
  for (let i = 0; i < zips.length; i++) {
    const m = await send(zips[i], parts[i]);
    said.push(zips.length > 1 && !m.includes(parts[i]) ? parts[i] + ': ' + m : m); // "Not saved." alone would not say which
  }
  return said.join(' · ');
}
// the CRC of a Blob, read a piece at a time
async function crcOf(blob) {
  const r = blob.stream().getReader();
  for (let c = 0; ;) {
    const { done, value } = await r.read();
    if (done) return c;
    c = crc32(value, c);
  }
}
async function zipOf(files) {
  const parts = [],
    cen = [];
  let off = 0;
  const d = new Date(),
    dt = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff,
    dd = ((Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;
  for (const { nm, data } of files) {
    const crc = await crcOf(data),
      h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(6, 0x0800, true);
    h.setUint16(8, 0, true);
    h.setUint16(10, dt, true);
    h.setUint16(12, dd, true);
    h.setUint32(14, crc, true);
    h.setUint32(18, data.size, true);
    h.setUint32(22, data.size, true);
    h.setUint16(26, nm.length, true);
    h.setUint16(28, 0, true);
    parts.push(h.buffer, nm, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, dt, true);
    c.setUint16(14, dd, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.size, true);
    c.setUint32(24, data.size, true);
    c.setUint16(28, nm.length, true);
    c.setUint32(42, off, true);
    cen.push(c.buffer, nm);
    off += 30 + nm.length + data.size;
  }
  const csize = cen.reduce((s, b) => s + (b.byteLength || b.length), 0),
    e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, csize, true);
  e.setUint32(16, off, true);
  return new Blob([...parts, ...cen, e.buffer], { type: 'application/zip' });
}
