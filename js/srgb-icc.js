// The sRGB colour profile every exported picture carries: a small ICC v2 matrix/TRC display profile, built here from sRGB's
// published primaries and curve (no other profile's bytes; public domain). Version 2 with a sampled curve rather than
// version 4 with a parametric one, since some older viewers and print tools read only version 2. The curve has a point for
// each 8-bit level, so 8-bit pixels meet it exactly, and between points it is within 1e-5 of the formula in linear light.
// Standalone, so js/stack.js can import it in its worker; js/app/ reaches it too. The reader is F.icc() in js/formats.js.

const fourCC = s => [...s].map(c => c.charCodeAt(0));
const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const ZERO4 = [0, 0, 0, 0];
// XYZ values as s15Fixed16 numbers. The colorants are sRGB's, adapted to D50 by Bradford, rounded so that they add up to
// the white exactly: equal red, green and blue stay neutral
const D50 = [0xf6d6, 0x10000, 0xd32d],
  RED = [28576, 14581, 912],
  GREEN = [25239, 46983, 6362],
  BLUE = [9375, 3972, 46787];
const xyz = v => [...fourCC('XYZ '), ...ZERO4, ...v.flatMap(u32)];

function build() {
  const name = fourCC('sRGB\0'),
    curve = [];
  for (let i = 0; i < 256; i++) {
    const v = i / 255,
      n = Math.round((v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)) * 65535);
    curve.push(n >> 8, n & 255);
  }
  const trc = [...fourCC('curv'), ...ZERO4, ...u32(256), ...curve];
  const tags = /** @type {[string, number[]][]} */ ([
    // the name, then no Unicode one (8 bytes) and no Mac one (3, and a field of 67)
    ['desc', [...fourCC('desc'), ...ZERO4, ...u32(name.length), ...name, ...Array(78).fill(0)]],
    ['cprt', [...fourCC('text'), ...ZERO4, ...fourCC('Public domain (CC0)\0')]],
    ['wtpt', xyz(D50)],
    ['rXYZ', xyz(RED)],
    ['gXYZ', xyz(GREEN)],
    ['bXYZ', xyz(BLUE)],
    ['rTRC', trc],
    ['gTRC', trc],
    ['bTRC', trc], // the three share one copy of the data
  ]);
  const table = u32(tags.length),
    data = /** @type {number[]} */ ([]),
    at = new Map(),
    start = 128 + 4 + 12 * tags.length;
  for (const [sig, body] of tags) {
    if (!at.has(body)) {
      at.set(body, start + data.length);
      data.push(...body);
      while (data.length % 4) data.push(0);
    }
    table.push(...fourCC(sig), ...u32(at.get(body)), ...u32(body.length));
  }
  const head = [
    ...u32(start + data.length),
    ...ZERO4, // no preferred colour engine
    ...u32(0x02100000), // version 2.1
    ...fourCC('mntrRGB XYZ '),
    ...[2026, 1, 1, 0, 0, 0].flatMap(n => [n >> 8, n & 255]), // made on
    ...fourCC('acsp'),
    ...Array(28).fill(0), // platform, flags, maker, model, attributes, and the perceptual intent
    ...D50.flatMap(u32),
    ...Array(48).fill(0), // creator, and reserved
  ];
  return new Uint8Array([...head, ...table, ...data]);
}
export const SRGB_ICC = build();
