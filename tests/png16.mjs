// The 16-bit PNG writer (js/app/png16.js) without a browser: encodes noise as RGB and RGBA, with the compressed and the
// stored (no CompressionStream) paths, decodes it again here with node's zlib and checks every sample, the IHDR and the
// chunk CRCs, and that the Sub filter and the sRGB profile are there. Then the streaming: metadata chunks in place, rows made
// only as they are written, several IDATs, and a CompressionStream that fails midway, from either end.
// usage: node tests/png16.mjs
import zlib from 'node:zlib';
import { encodePng16, pngChunk } from '../js/app/png16.js';
import { crc32 } from '../js/app/zip.js';
import { SRGB_ICC } from '../js/srgb-icc.js';
import { profilesIn } from './icc-parse.mjs';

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
  const sizes = [];
  while (at < buf.length) {
    const n = v.getUint32(at),
      type = String.fromCharCode(...buf.subarray(at + 4, at + 8)),
      data = buf.subarray(at + 8, at + 8 + n);
    if (crc32(buf.subarray(at + 4, at + 8 + n)) !== v.getUint32(at + 8 + n)) crcOk = false;
    types.push(type);
    if (type === 'IHDR') ihdr = { w: v.getUint32(at + 8), h: v.getUint32(at + 12), depth: data[8], color: data[9] };
    if (type === 'IDAT') {
      idat.push(data);
      sizes.push(n);
    }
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
  return { ihdr, out, types, crcOk, filt, rawLen: raw.length, sizes };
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
      file = new Uint8Array(await blob.arrayBuffer()),
      d = decode(file),
      tag = ch + ' channels, ' + (raw ? 'stored' : 'deflate');
    check(tag + ': a PNG blob', blob.type === 'image/png');
    check(
      tag + ': 16-bit, ' + (ch === 4 ? 'RGBA' : 'RGB') + ', right size',
      d.ihdr.depth === 16 && d.ihdr.color === (ch === 4 ? 6 : 2) && d.ihdr.w === w && d.ihdr.h === h,
    );
    check(tag + ': IHDR, iCCP, IDAT, IEND in order, CRCs right', d.types[0] === 'IHDR' && d.types[1] === 'iCCP' && d.types.at(-1) === 'IEND' && d.crcOk);
    const { profiles, faults } = profilesIn(file);
    check(tag + ': one sRGB profile', profiles.length === 1 && Buffer.compare(profiles[0], SRGB_ICC) === 0 && !faults.length, faults.join());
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
// ---- streaming: noise that does not compress, so about 2 MB of IDAT from 3 bands -------------------------------------
const noise = (w, h) => {
  let s = 1;
  return new Uint16Array(w * h * 3).map(() => (s = (s * 48271) % 2147483647) & 0xffff);
};
const samples = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const read = async blob => decode(new Uint8Array(await blob.arrayBuffer()));
const manyIdats = d => d.sizes.length >= 3 && d.sizes.every(n => n <= 1 << 20) && d.types.join() === 'IHDR,iCCP,' + 'IDAT,'.repeat(d.sizes.length) + 'IEND';
const W = 600,
  H = 600;
for (const raw of [false, true]) {
  const px = noise(W, H),
    d = await read(await encodePng16(px, W, H, 3, { raw })),
    tag = 'several bands, ' + (raw ? 'stored' : 'deflate');
  check(tag + ': IDATs of at most 1 MB, CRCs right', manyIdats(d) && d.crcOk, d.sizes.join());
  check(tag + ': every sample reads back exactly', samples(d.out, px));
}
{
  const meta = [pngChunk('eXIf', new Uint8Array([1, 2, 3])), pngChunk('tEXt', new Uint8Array([65, 0, 66]))],
    d = await read(await encodePng16(noise(8, 8), 8, 8, 3, { meta }));
  check('metadata chunks go straight after IHDR, in order, CRCs right', d.types.join() === 'IHDR,eXIf,tEXt,iCCP,IDAT,IEND' && d.crcOk, d.types.join());
}
// CompressionStream stand-ins around the real one
const Real = globalThis.CompressionStream;
const withStream = async (Fake, run) => {
  globalThis.CompressionStream = Fake;
  const warn = console.warn;
  console.warn = () => {};
  let timer;
  try {
    return await Promise.race([run(), new Promise((_, rej) => (timer = setTimeout(rej, 20000, new Error('hung'))))]);
  } finally {
    clearTimeout(timer);
    globalThis.CompressionStream = Real;
    console.warn = warn;
  }
};
// passes each write on, after before(chunk) has seen it
const wrap = before =>
  class {
    constructor(format) {
      const real = new Real(format),
        w = real.writable.getWriter();
      this.readable = real.readable;
      this.writable = new WritableStream({
        async write(c) {
          before(c);
          await w.write(c);
        },
        close: () => w.close(),
        abort: e => w.abort(e),
      });
    }
  };
{
  const px = noise(W, H),
    sizes = [];
  const blob = await withStream(
    wrap(c => {
      // the last sample changed during the first write reaches the file only if its row had not been filtered yet
      if (!sizes.length) px[px.length - 1] ^= 0x5555;
      sizes.push(c.length);
    }),
    () => encodePng16(px, W, H, 3),
  );
  check('no more than a band (1 MB) is written at a time', sizes.length === 3 && sizes.every(n => n <= 1 << 20), sizes.join());
  check('rows are filtered as they are written, not all beforehand', samples((await read(blob)).out, px));
}
const unhandled = [];
process.on('unhandledRejection', e => unhandled.push(e));
{
  let n = 0;
  const px = noise(W, H),
    d = await withStream(
      wrap(() => {
        if (++n === 3) throw new Error('write failed');
      }),
      async () => read(await encodePng16(px, W, H, 3)),
    ).catch(e => e);
  check('a write that fails midway: a valid file from stored blocks', !(d instanceof Error) && manyIdats(d) && d.crcOk && samples(d.out, px), d.message);
}
{
  // the read side fails after it has given out over 1 MB, so an IDAT of the failed attempt already exists
  let got = 0;
  class Fails {
    constructor(format) {
      const real = new Real(format);
      this.writable = real.writable;
      const r = real.readable.getReader();
      this.readable = new ReadableStream({
        async pull(c) {
          if (got > 1.2e6) throw new Error('read failed');
          const { done, value } = await r.read();
          if (done) return c.close();
          got += value.length;
          c.enqueue(value);
        },
        cancel: e => r.cancel(e),
      });
    }
  }
  const px = noise(W, H),
    d = await withStream(Fails, async () => read(await encodePng16(px, W, H, 3))).catch(e => e);
  check(
    'a read that fails midway: no hang, its partial IDATs dropped, a valid file',
    got > 1.2e6 && !(d instanceof Error) && manyIdats(d) && d.crcOk && d.rawLen === H * (W * 6 + 1) && samples(d.out, px),
    d.message,
  );
}
await new Promise(r => setTimeout(r, 50));
check('no unhandled rejection from the failed streams', !unhandled.length, String(unhandled[0]));
console.log(fails ? fails + ' FAILED' : 'all passed');
process.exit(fails ? 1 : 0);
