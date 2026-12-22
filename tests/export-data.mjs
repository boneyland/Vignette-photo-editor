// Export's pixel conversion and metadata writers (js/app/export-data.js) without a browser: the 8-bit and 16-bit rules
// agree on a transparent picture, the EXIF reads back through readExif, and withExif places it in small JPEG, PNG and WebP
// files built here, with one sRGB profile, without touching the picture.
// usage: node tests/export-data.mjs
import zlib from 'node:zlib';
import { coverPixels, samples16, widen16, exifTags, exifSegment, pngMeta, withExif } from '../js/app/export-data.js';
import { readExif } from '../js/core/analysis.js';
import { pngChunk } from '../js/app/png16.js';
import { crc32 } from '../js/app/zip.js';
import { SRGB_ICC } from '../js/srgb-icc.js';
import { VignetteFormats } from '../js/formats.js';
import { iccFaults, profilesIn } from './icc-parse.mjs';

let fails = 0;
const check = (name, ok, extra) => {
  if (!ok) fails++;
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? '  (' + extra + ')' : ''));
};
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const bytes = s => [...s].map(c => c.charCodeAt(0));
const str = (a, at, n) => String.fromCharCode(...a.subarray(at, at + n));

// ---- pixels --------------------------------------------------------------------------------------------
// the same premultiplied colours (each at most its coverage) and coverage through both rules
for (const v of [0, 1, 127, 254, 255, null]) {
  const top = v === null ? 255 : v,
    cols = [...new Set([0, 1, top >> 2, top >> 1, top - 1, top].filter(c => c >= 0 && c <= top))],
    n = cols.length,
    px = new Uint8Array(n * 4),
    f = new Float32Array(n * 4),
    cov = v === null ? null : new Uint8Array(n).fill(v);
  cols.forEach((c, i) => {
    const rgb = [c, cols[n - 1 - i], c >> 1];
    px.set([...rgb, 255], i * 4);
    f.set([...rgb.map(k => k / 255), 1], i * 4);
  });
  for (const alpha of [false, true]) {
    const b8 = coverPixels(px.slice(), cov, n, 1, alpha ? true : undefined),
      s = samples16(f, cov, alpha, n),
      ch = alpha ? 4 : 3;
    let worst = 0;
    for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) worst = Math.max(worst, Math.abs(s[i * ch + c] / 257 - b8[i * 4 + c]));
    check('8 and 16 bits agree, coverage ' + v + (alpha ? ', alpha kept' : ', on white'), s.length === n * ch && worst <= (alpha ? 1 : 0.01), 'worst ' + worst);
    if (!alpha)
      check(
        '  on white is opaque, coverage ' + v,
        b8.filter((_, i) => i % 4 === 3).every(a => a === 255),
      );
    else
      check(
        '  alpha is the coverage, ' + v,
        cols.every((_, i) => b8[i * 4 + 3] === top && s[i * 4 + 3] === top * 257),
      );
  }
}
{
  const f = new Float32Array([-0.5, 1.5, 0.5, 1]);
  check('floats out of range are clamped', same(samples16(f, null, false, 1), [0, 65535, 32768]));
  check('clamped with alpha kept', same(samples16(f, new Uint8Array([127]), true, 1), [0, 65535, 65535, 127 * 257]));
  check('clamped on white', same(samples16(new Float32Array([-0.6, 1.5, 0.5, 1]), new Uint8Array([127]), false, 1), [0, 65535, 65535]));
}
{
  // checks: squares of max(4, long edge / 24) px, 204 and 153, under the premultiplied colour
  const w = 12,
    h = 8,
    px = () => new Uint8Array(w * h * 4),
    out = coverPixels(px(), new Uint8Array(w * h), w, h, 'checks'),
    at = (x, y) => out[(y * w + x) * 4];
  check('checks: 4 px squares', at(0, 0) === 204 && at(3, 3) === 204 && at(4, 0) === 153 && at(0, 4) === 153 && at(4, 4) === 204 && at(8, 0) === 204);
  check('checks: opaque', out[3] === 255);
  const big = coverPixels(new Uint8Array(240 * 4), new Uint8Array(240), 240, 1, 'checks');
  check('checks: squares grow with the picture', big[9 * 4] === 204 && big[10 * 4] === 153);
  const half = coverPixels(new Uint8Array([100, 0, 0, 255]), new Uint8Array([127]), 1, 1, 'checks');
  check('checks: half covered', same(half, [202, 102, 102, 255]), half.join());
  const opaque = coverPixels(new Uint8Array([1, 2, 3, 0, 4, 5, 6, 7]), null, 2, 1, 'checks');
  check('no coverage: only alpha is set', same(opaque, [1, 2, 3, 255, 4, 5, 6, 255]));
}
{
  const b = new Uint8Array([0, 1, 128, 64, 255, 254, 2, 255]);
  check('widen16 RGB', same(widen16(b, false, 2), [0, 257, 32896, 65535, 65278, 514]));
  check('widen16 RGBA', same(widen16(b, true, 2), [0, 257, 32896, 16448, 65535, 65278, 514, 65535]));
}

// ---- EXIF ----------------------------------------------------------------------------------------------
const CAMERA = {
  make: 'Canon',
  model: 'EOS R6',
  lens: 'RF 35mm F1.8',
  exposureTime: 0.004,
  fNumber: 2.8,
  iso: 400,
  bias: -0.7,
  focalLength: 35,
  focal35: 52,
  taken: '2026:01:02 03:04:05',
};
const jpegOf = seg => new Uint8Array([0xff, 0xd8, ...seg, 0xff, 0xd9]);
const read = (x, o) => readExif(jpegOf(exifSegment(x, o)).buffer);
{
  const o = { artist: 'Ann', copyright: '© 2026 Åsa', w: 4000, h: 3000 },
    got = read(CAMERA, o);
  for (const [k, v] of Object.entries(CAMERA)) check('round trip: ' + k, got[k] === v, String(got[k]));
  check('orientation reset, software named', got.orientation === 1 && got.software === 'Vignette');
  const t = exifTags(CAMERA, o),
    val = (l, tag) => l.find(e => e.tag === tag)?.val,
    utf8 = [...new TextEncoder().encode(o.copyright), 0];
  check('copyright kept as UTF-8', same(val(t.ifd0, 0x8298), utf8));
  check('author and size', same(val(t.ifd0, 0x013b), bytes('Ann\0')) && val(t.exif, 0xa002)[0] === 4000 && val(t.exif, 0xa003)[0] === 3000);
  check('copyright bytes are in the segment', Buffer.from(exifSegment(CAMERA, o)).includes(Buffer.from(utf8)));
}
{
  const got = read(null, { copyright: 'me', w: 10, h: 10 });
  check('camera left out: no make, model, lens, exposure or date', !Object.keys(CAMERA).some(k => k in got), Object.keys(got).join());
}
{
  // a record saved in the library before readExif checked the types
  const old = { make: 'Canon', exposureTime: '1/250', fNumber: '2.8', iso: '400', bias: '-1', focalLength: '35', focal35: '52' };
  let got = null,
    tags = null;
  try {
    got = read(old, {});
    tags = exifTags(old, {});
  } catch (e) {
    console.log(e);
  }
  check('string values do not throw', !!got && got.make === 'Canon');
  check('string values write no tags, so no NaN', !!tags && tags.exif.length === 0);
}

// ---- the sRGB profile ----------------------------------------------------------------------------------
{
  check('the profile is a valid sRGB one', !iccFaults(SRGB_ICC).length, SRGB_ICC.length + ' bytes ' + iccFaults(SRGB_ICC).join('; '));
  // null means sRGB, or a profile it cannot read; the same bytes with a changed curve or colorant give a conversion, so they are read
  const changed = at => {
    const p = SRGB_ICC.slice();
    p[at] ^= 0x40;
    return VignetteFormats.icc(p);
  };
  const v = new DataView(SRGB_ICC.buffer),
    off = i => v.getUint32(132 + i * 12 + 4);
  const xyz = i => [8, 12, 16].map(k => v.getInt32(off(i) + k)); // wtpt, rXYZ, gXYZ and bXYZ are the 3rd to 6th tags
  check(
    'its colorants add up to its white exactly, so neutral stays neutral',
    xyz(2).every((w, k) => w === xyz(3)[k] + xyz(4)[k] + xyz(5)[k]),
  );
  check('our reader takes it as sRGB: no conversion', VignetteFormats.icc(SRGB_ICC) === null);
  check('our reader does read it', !!changed(off(6) + 12 + 2 * 97) && !!changed(off(3) + 10));
}
const hasOne = (a, icc = SRGB_ICC) => {
  const { profiles, faults } = profilesIn(a);
  return profiles.length === 1 && same(profiles[0], icc) && !faults.length;
};
const other = SRGB_ICC.slice(0, 700); // stands for a profile the browser wrote itself

// ---- withExif ------------------------------------------------------------------------------------------
const img = { exif: CAMERA },
  meta = { artist: 'Ann', copyright: '(c) Ann', w: 2, h: 2 };
const cat = (...parts) => new Uint8Array(parts.flatMap(p => [...p]));
const wrap = async (file, type, o = meta) => {
  const out = await withExif(new Blob([file], { type }), img, o);
  return { type: out.type, a: new Uint8Array(await out.arrayBuffer()) };
};
{
  const seg = exifSegment(CAMERA, meta),
    soi = [0xff, 0xd8],
    app0 = cat([0xff, 0xe0, 0, 16], bytes('JFIF\0'), [1, 1, 0, 0, 1, 0, 1, 0, 0]),
    rest = [0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9],
    app2 = p => cat([0xff, 0xe2, (p.length + 16) >> 8, (p.length + 16) & 255], bytes('ICC_PROFILE\0'), [1, 1], p),
    icc = app2(SRGB_ICC);
  const a = await wrap(cat(soi, app0, rest), 'image/jpeg');
  check('JPEG: APP1 after the JFIF APP0, then the profile', a.type === 'image/jpeg' && same(a.a, cat(soi, app0, seg, icc, rest)) && hasOne(a.a));
  check('JPEG: reads back', readExif(a.a.buffer).model === 'EOS R6');
  const b = await wrap(cat(soi, rest), 'image/jpeg');
  check('JPEG without APP0: APP1 after SOI, then the profile', same(b.a, cat(soi, seg, icc, rest)));
  const own = await wrap(cat(soi, app0, [0xff, 0xdb, 0, 3, 9], app2(other), rest), 'image/jpeg');
  check(
    'JPEG with a profile of its own: kept, no second one',
    same(own.a, cat(soi, app0, seg, [0xff, 0xdb, 0, 3, 9], app2(other), rest)) && hasOne(own.a, other),
  );
  const c = await wrap(cat(soi, rest), 'image/jpeg', { ...meta, camera: false });
  check('JPEG, camera off: the profile is still there', hasOne(c.a));
  check('JPEG, camera off: nothing from the camera', !('make' in readExif(c.a.buffer)) && readExif(c.a.buffer).software === 'Vignette');
}
{
  const ihdr = new Uint8Array(13),
    v = new DataView(ihdr.buffer);
  v.setUint32(0, 2);
  v.setUint32(4, 2);
  ihdr.set([8, 2], 8);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10],
    idat = pngChunk('IDAT', zlib.deflateSync(Buffer.from([0, 1, 2, 3, 4, 5, 6, 0, 7, 8, 9, 10, 11, 12]))),
    head = cat(sig, pngChunk('IHDR', ihdr)),
    tail = cat(idat, pngChunk('IEND', new Uint8Array(0)));
  const { a } = await wrap(cat(head, tail), 'image/png'),
    view = new DataView(a.buffer),
    chunks = [];
  let crcOk = true;
  for (let at = 8; at < a.length;) {
    const n = view.getUint32(at);
    if (crc32(a.subarray(at + 4, at + 8 + n)) !== view.getUint32(at + 8 + n)) crcOk = false;
    chunks.push({ type: str(a, at + 4, 4), data: a.subarray(at + 8, at + 8 + n) });
    at += 12 + n;
  }
  check('PNG: metadata after IHDR', chunks.map(c => c.type).join() === 'IHDR,eXIf,tEXt,tEXt,tEXt,iCCP,IDAT,IEND', chunks.map(c => c.type).join());
  check('PNG: CRCs', crcOk);
  check('PNG: one profile', hasOne(a));
  {
    // what a browser's encoder may write itself
    const iccp = pngChunk('iCCP', cat(bytes('own'), [0, 0], zlib.deflateSync(other))),
      srgb = pngChunk('sRGB', new Uint8Array([0])),
      gama = pngChunk('gAMA', new Uint8Array([0, 0, 0xb1, 0x8f])),
      types = b => profilesIn(b.a).order.join(),
      b = await wrap(cat(head, srgb, gama, tail), 'image/png'),
      c = await wrap(cat(head, iccp, gama, tail), 'image/png');
    check(
      'PNG with an sRGB chunk: the profile takes its place, the rest stays',
      hasOne(b.a) && types(b) === 'IHDR,eXIf,tEXt,tEXt,tEXt,iCCP,gAMA,IDAT,IEND',
      types(b),
    );
    check('PNG with a profile of its own: kept, no second one', hasOne(c.a, other) && types(c) === 'IHDR,eXIf,tEXt,tEXt,tEXt,iCCP,gAMA,IDAT,IEND', types(c));
  }
  check('PNG: header and pixels untouched', same(a.subarray(0, 33), head) && same(a.subarray(a.length - tail.length), tail));
  check('PNG: eXIf is the TIFF block', same(chunks[1].data, exifSegment(CAMERA, meta).subarray(10)));
  check(
    'PNG: text',
    chunks
      .slice(2, 5)
      .map(c => str(c.data, 0, c.data.length))
      .join('|') === 'Copyright\0(c) Ann|Author\0Ann|Software\0Vignette',
  );
  {
    // Latin-1 text stays in tEXt; anything else goes in iTXt, as UTF-8 and whole characters
    const [, c, a] = pngMeta(new Uint8Array(0), { copyright: '© 東京 📷', artist: 'Zoë' }),
      body = p => p.subarray(8, p.length - 4),
      z = body(c);
    check('PNG: other scripts in iTXt as UTF-8', str(c, 4, 4) === 'iTXt' && new TextDecoder().decode(z) === 'Copyright\0\0\0\0\0© 東京 📷');
    check('PNG: Latin-1 letters in tEXt', str(a, 4, 4) === 'tEXt' && str(body(a), 0, body(a).length) === 'Author\0Zoë');
  }
  check('PNG: pngMeta leaves out what is not given', pngMeta(new Uint8Array(0), {}).length === 2);
}
const u32 = n => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
const chunk = (id, data) => cat(bytes(id), u32(data.length), data, data.length & 1 ? [0] : []);
const webp = (...chunks) => {
  const body = cat(bytes('WEBP'), ...chunks);
  return cat(bytes('RIFF'), u32(body.length), body);
};
{
  const tiff = exifSegment(CAMERA, meta).subarray(10),
    exifChunk = chunk('EXIF', tiff),
    iccChunk = chunk('ICCP', SRGB_ICC);
  // a VP8 frame header: frame tag, start code, width, height; odd length, so it has a pad byte
  const vp8 = chunk('VP8 ', cat([0, 0, 0, 0x9d, 1, 0x2a], [0x2c, 1], [0xc8, 0], [7]));
  // VP8L: signature, then 14 bits of width - 1, 14 of height - 1 and the alpha flag
  const vp8l = alpha => chunk('VP8L', cat([0x2f], u32((70000 % 16384) - 1 + (199 << 14) + (alpha << 28))));
  const vp8x = (flags, w, h) => chunk('VP8X', cat([flags, 0, 0, 0], u32(w - 1).slice(0, 3), u32(h - 1).slice(0, 3)));
  for (const [name, inner, flags, w, h] of [
    ['VP8', vp8, 0x28, 300, 200],
    ['VP8L', vp8l(0), 0x28, 70000 % 16384, 200],
    ['VP8L with alpha', vp8l(1), 0x38, 70000 % 16384, 200],
  ]) {
    const got = await wrap(webp(inner), 'image/webp');
    check(
      'WebP ' + name + ': wrapped in VP8X, flags, canvas, profile, picture, EXIF',
      same(got.a, webp(vp8x(flags, w, h), iccChunk, inner, exifChunk)) && hasOne(got.a),
    );
    check('WebP ' + name + ': RIFF size and even length', new DataView(got.a.buffer).getUint32(4, true) === got.a.length - 8 && !(got.a.length & 1));
  }
  const got = await wrap(webp(vp8x(0x10, 300, 200), vp8), 'image/webp');
  check('WebP with VP8X: both flagged, EXIF appended', got.type === 'image/webp' && same(got.a, webp(vp8x(0x38, 300, 200), iccChunk, vp8, exifChunk)));
  const own = await wrap(webp(vp8x(0x30, 300, 200), chunk('ICCP', other), vp8), 'image/webp');
  check(
    'WebP with a profile of its own: kept, no second one',
    same(own.a, webp(vp8x(0x38, 300, 200), chunk('ICCP', other), vp8, exifChunk)) && hasOne(own.a, other),
  );
}
{
  const warn = console.warn;
  let warned = 0;
  console.warn = () => warned++;
  for (const [name, file, type] of [
    ['another type', bytes('GIF89a......'), 'image/gif'],
    ['not a JPEG', bytes('nothing here'), 'image/jpeg'],
    ['not a PNG', bytes('nothing here at all'), 'image/png'],
    ['not a WebP', bytes('RIFF....WAVEfmt '), 'image/webp'],
    ['unknown first chunk', webp(chunk('ANIM', [0, 0])), 'image/webp'],
    ['truncated WebP', bytes('RIFF\x04\0\0\0WEBPVP8 '), 'image/webp'],
  ]) {
    const blob = new Blob([new Uint8Array(file)], { type });
    check('left as it is: ' + name, (await withExif(blob, img, meta)) === blob);
  }
  console.warn = warn;
  check('a damaged file is warned about', warned === 1, String(warned));
  check('no blob, no file', (await withExif(null, img, meta)) === null);
}
console.log(fails ? fails + ' failed' : 'all export data checks passed');
process.exit(fails ? 1 : 0);
