// The 16-bit PNG writer (js/app/png16.js) without a browser: encodes noise as RGB and RGBA, with the compressed and the
// stored (no CompressionStream) paths, decodes it again here with node's zlib and checks every sample, the IHDR and the
// chunk CRCs, and that the Sub filter and the sRGB chunk are there.
// usage: node tests/png16.mjs
import zlib from 'node:zlib';
import { encodePng16 } from '../js/app/png16.js';
import { crc32 } from '../js/app/zip.js';

let fails = 0;
const check = (name, ok, extra) => {
  if (!ok) fails++;
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? '  (' + extra + ')' : ''));
};
function decode(buf) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.length);
  if (buf.subarray(0, 8).join() !== '137,80,78,71,13,10,26,10') throw new Error('signature');
  let at = 8,
    ihdr = null,
    idat = [],
    types = [],
    crcOk = true;
  while (at < buf.length) {
    const n = v.getUint32(at),
      type = String.fromCharCode(...buf.subarray(at + 4, at + 8)),
      data = buf.subarray(at + 8, at + 8 + n);
    if (crc32(buf.subarray(at + 4, at + 8 + n)) !== v.getUint32(at + 8 + n)) crcOk = false;
    types.push(type);
    if (type === 'IHDR') ihdr = { w: v.getUint32(at + 8), h: v.getUint32(at + 12), depth: data[8], color: data[9] };
    if (type === 'IDAT') idat.push(data);
    at += 12 + n;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)),
    ch = ihdr.color === 6 ? 4 : 3,
    bpp = ch * 2,
    rowLen = ihdr.w * bpp,
    out = new Uint16Array(ihdr.w * ihdr.h * ch);
  let filt = true;
  for (let y = 0; y < ihdr.h; y++) {
    const row = raw.subarray(y * (rowLen + 1) + 1, (y + 1) * (rowLen + 1));
    if (raw[y * (rowLen + 1)] !== 1) filt = false;
    for (let i = bpp; i < rowLen; i++) row[i] = (row[i] + row[i - bpp]) & 255;
    for (let i = 0; i < ihdr.w * ch; i++) out[y * ihdr.w * ch + i] = (row[i * 2] << 8) | row[i * 2 + 1];
  }
  return { ihdr, out, types, crcOk, filt, rawLen: raw.length };
}
for (const ch of [3, 4])
  for (const raw of [false, true]) {
    const w = 301,
      h = 177,
      px = new Uint16Array(w * h * ch);
    for (let i = 0; i < px.length; i++) px[i] = ((i * 2654435761) >>> 9) & 0xffff;
    px[0] = 0;
    px[1] = 65535;
    const blob = await encodePng16(px, w, h, ch, { raw }),
      d = decode(new Uint8Array(await blob.arrayBuffer())),
      tag = ch + ' channels, ' + (raw ? 'stored' : 'deflate');
    check(tag + ': a PNG blob', blob.type === 'image/png');
    check(
      tag + ': 16-bit, ' + (ch === 4 ? 'RGBA' : 'RGB') + ', right size',
      d.ihdr.depth === 16 && d.ihdr.color === (ch === 4 ? 6 : 2) && d.ihdr.w === w && d.ihdr.h === h,
    );
    check(tag + ': IHDR, sRGB, IDAT, IEND in order, CRCs right', d.types[0] === 'IHDR' && d.types[1] === 'sRGB' && d.types.at(-1) === 'IEND' && d.crcOk);
    let same = d.out.length === px.length;
    for (let i = 0; same && i < px.length; i++) if (d.out[i] !== px[i]) same = false;
    check(tag + ': every sample reads back exactly', same);
  }
// a smooth ramp compresses well and spreads over several IDAT chunks when large
{
  const w = 1200,
    h = 600,
    px = new Uint16Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) px[(y * w + x) * 3 + c] = Math.round((x / (w - 1)) * 65535);
  const blob = await encodePng16(px, w, h, 3),
    d = decode(new Uint8Array(await blob.arrayBuffer()));
  check('a ramp: Sub filter on every row, smaller than the raw samples', d.filt && blob.size < px.length * 2 * 0.2, blob.size + ' bytes');
}
console.log(fails ? fails + ' FAILED' : 'all passed');
process.exit(fails ? 1 : 0);
