// Reads the colour profiles back out of an exported picture (JPEG, PNG, WebP, TIFF) and checks one, for the export tests.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { crc32 } from '../js/app/zip.js';

const str = (a, at, n) => String.fromCharCode(...a.subarray(at, at + n));
const view = a => new DataView(a.buffer, a.byteOffset, a.length);

// { profiles, order, faults }: every profile found, the order of the segments, chunks or tags, and what is wrong with the
// container (a bad CRC, a size that does not add up, a profile out of place)
export function profilesIn(a) {
  const v = view(a),
    profiles = /** @type {Uint8Array[]} */ ([]),
    order = /** @type {string[]} */ ([]),
    faults = /** @type {string[]} */ ([]);
  if (a[0] === 0xff && a[1] === 0xd8) {
    let at = 2;
    for (; at + 4 <= a.length && a[at + 1] !== 0xda; at += 2 + v.getUint16(at + 2)) {
      if (a[at] !== 0xff) {
        faults.push('no marker at ' + at);
        break;
      }
      const icc = a[at + 1] === 0xe2 && str(a, at + 4, 12) === 'ICC_PROFILE\0';
      order.push(icc ? 'ICC' : a[at + 1].toString(16));
      if (icc) {
        if (a[at + 16] !== 1 || a[at + 17] !== 1) faults.push('not part 1 of 1');
        profiles.push(a.subarray(at + 18, at + 2 + v.getUint16(at + 2)));
      }
    }
    if (a[at + 1] !== 0xda) faults.push('no scan');
  } else if (str(a, 1, 3) === 'PNG') {
    let at = 8;
    while (at < a.length) {
      const n = v.getUint32(at),
        type = str(a, at + 4, 4),
        d = a.subarray(at + 8, at + 8 + n);
      if (crc32(a.subarray(at + 4, at + 8 + n)) !== v.getUint32(at + 8 + n)) faults.push('CRC of ' + type);
      if (type === 'iCCP') {
        const z = d.indexOf(0);
        if (z < 1 || z > 79 || d[z + 1] !== 0) faults.push('iCCP name or method');
        if (order.includes('PLTE') || order.includes('IDAT')) faults.push('iCCP after ' + order.at(-1));
        profiles.push(new Uint8Array(zlib.inflateSync(d.subarray(z + 2))));
      }
      order.push(type);
      at += 12 + n;
    }
    if (at !== a.length || order.at(-1) !== 'IEND') faults.push('does not end with IEND');
    if (order.includes('iCCP') && order.includes('sRGB')) faults.push('both iCCP and sRGB');
  } else if (str(a, 0, 4) === 'RIFF' && str(a, 8, 4) === 'WEBP') {
    if (v.getUint32(4, true) !== a.length - 8) faults.push('RIFF size');
    let at = 12;
    while (at + 8 <= a.length) {
      const n = v.getUint32(at + 4, true),
        type = str(a, at, 4);
      if (type === 'ICCP') profiles.push(a.subarray(at + 8, at + 8 + n));
      order.push(type);
      at += 8 + n + (n & 1);
    }
    if (at !== a.length) faults.push('the chunks do not fill the file');
    const flagged = order[0] === 'VP8X' && !!(a[20] & 0x20);
    if (flagged !== order.includes('ICCP')) faults.push('the ICC flag');
    if (order.includes('ICCP') && order[1] !== 'ICCP') faults.push('ICCP not straight after VP8X');
  } else if (str(a, 0, 2) === 'II' && v.getUint16(2, true) === 42) {
    const at = v.getUint32(4, true);
    let last = 0;
    for (let i = 0; i < v.getUint16(at, true); i++) {
      const p = at + 2 + i * 12,
        tag = v.getUint16(p, true),
        n = v.getUint32(p + 4, true),
        off = v.getUint32(p + 8, true);
      if (tag <= last) faults.push('tag ' + tag + ' out of order');
      last = tag;
      order.push(String(tag));
      if (tag === 34675) {
        if (v.getUint16(p + 2, true) !== 7 || off & 1 || off + n > a.length) faults.push("the profile's tag");
        profiles.push(a.subarray(off, off + n));
      }
    }
  } else faults.push('not a picture this reads');
  return { profiles, order, faults };
}

// what is wrong with an RGB matrix/TRC display profile that should be sRGB, ours or the one Chromium's JPEG and WebP encoders
// write: [] when nothing is
export function iccFaults(p) {
  const v = view(p),
    bad = /** @type {string[]} */ ([]),
    tags = new Map(),
    s15 = o => v.getInt32(o) / 65536;
  if (v.getUint32(0) !== p.length || p.length % 4) bad.push('size field ' + v.getUint32(0) + ' for ' + p.length + ' bytes');
  if (str(p, 36, 4) !== 'acsp' || str(p, 12, 12) !== 'mntrRGB XYZ ') bad.push('header');
  for (let i = 0; i < v.getUint32(128); i++) {
    const e = 132 + i * 12,
      off = v.getUint32(e + 4),
      n = v.getUint32(e + 8);
    if (off % 4 || off < 132 || off + n > p.length) bad.push('tag ' + str(p, e, 4) + ' out of bounds');
    tags.set(str(p, e, 4), { off, n, type: str(p, off, 4) });
  }
  for (const [t, ...types] of [
    ['desc', 'desc', 'mluc'], // version 2, version 4
    ['cprt', 'text', 'mluc'],
    ...['wtpt', 'rXYZ', 'gXYZ', 'bXYZ'].map(t => [t, 'XYZ ']),
    ...['rTRC', 'gTRC', 'bTRC'].map(t => [t, 'curv', 'para']),
  ])
    if (!types.includes(tags.get(t)?.type)) bad.push('tag ' + t);
  if (bad.length) return bad;
  const xyz = t => [0, 1, 2].map(i => s15(tags.get(t).off + 8 + i * 4)),
    [w, r, g, b] = ['wtpt', 'rXYZ', 'gXYZ', 'bXYZ'].map(xyz),
    // worked out from the primaries by tests/fixtures/icc/make-profiles.py: its colorants are the 4th to 6th tags, 20 bytes each
    ref = fs.readFileSync(new URL('fixtures/icc/srgb.icc', import.meta.url)),
    want = [3, 4, 5].flatMap(i => [0, 1, 2].map(k => ref.readInt32BE(ref.readUInt32BE(132 + i * 12 + 4) + 8 + k * 4) / 65536));
  if (![...r, ...g, ...b].every((c, i) => Math.abs(c - want[i]) < 3e-4)) bad.push('colorants ' + [r, g, b].join());
  if (!w.every((c, i) => Math.abs(c - r[i] - g[i] - b[i]) < 3e-4 && c === s15(68 + i * 4))) bad.push('the colorants do not add up to the white');
  for (const t of ['rTRC', 'gTRC', 'bTRC']) {
    const { off, n, type } = tags.get(t);
    let curve;
    if (type === 'curv') {
      const count = v.getUint32(off + 8);
      if (n !== 12 + count * 2) bad.push(t + ' size');
      curve = x => {
        const f = x * (count - 1),
          k = Math.min(count - 2, Math.floor(f)),
          a = v.getUint16(off + 12 + k * 2);
        return (a + (v.getUint16(off + 14 + k * 2) - a) * (f - k)) / 65535;
      };
    } else {
      // sRGB's shape: a line, then a power (function 3 has no offsets, function 4 has them last)
      const fn = v.getUint16(off + 8);
      if (fn !== 3 && fn !== 4) bad.push(t + ' function ' + fn);
      const [g, a, b, c, d, e, f] = Array.from({ length: 7 }, (_, i) => (i < 5 || fn === 4 ? s15(off + 12 + i * 4) : 0));
      curve = x => (x >= d ? (a * x + b) ** g + e : c * x + f);
    }
    let worst = 0;
    for (let i = 0; i <= 65535; i += 13) {
      const x = i / 65535;
      worst = Math.max(worst, Math.abs(curve(x) - (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)));
    }
    if (!(worst < 5e-5)) bad.push(t + ' off by ' + worst);
  }
  return bad;
}
