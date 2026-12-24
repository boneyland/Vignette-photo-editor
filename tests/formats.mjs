// TIFF and HEIF/HEIC: every way in (file picker, drag and drop, the Library's photos folder) decodes the files in
// tests/fixtures to the same pixels as their PNG references, and a 16-bit TIFF keeps more than 8 bits of precision.
// A camera RAW goes through js/app/raw.js and lib/flashraw (tests/fixtures/mini.dng, made by tests/fixtures/make-dng.mjs), and the
// decoders' limits hold: a header that declares more than the byte cap is refused before anything is allocated, a HEIF is binned in
// the worker, a colour curve or a JPEG hunt cannot be turned on the page by a lying file.
// usage: node tests/formats.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
import { startServer, tmpDir } from './serve-helper.mjs';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { makeTiff } from './fixtures/make-tiff.mjs';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';

const APP = new URL('..', import.meta.url).pathname.replace(/\/$/, ''),
  FIX = APP + '/tests/fixtures';
const PORT = +process.env.PORT || 8080,
  ORIGIN = `http://localhost:${PORT}`,
  HEADED = !!process.env.HEADED;
globalThis.self = globalThis;
for (const f of ['lib/utif/pako_inflate.min.js', 'lib/utif/UTIF.js']) (0, eval)(fs.readFileSync(APP + '/' + f, 'utf8'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const which = process.argv.slice(2).filter(a => /^(chromium|firefox)$/.test(a));
const results = [];
let current = '';
const check = (name, ok, info) => {
  results.push(ok);
  console.log((ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (info ? '  ' + info : ''));
};
const launch = name =>
  name === 'chromium'
    ? chromium.launch({ headless: !HEADED, executablePath: process.env.CHROME || undefined, args: [...CHROME_GL] })
    : firefox.launch({
        headless: !HEADED,
        firefoxUserPrefs: { 'webgl.force-enabled': true },
        ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}),
      });
// handed over as bytes: a sandboxed browser (a Flatpak, say) may not be able to read the repository's files itself
const pick = f => ({ name: f, mimeType: /\.heic$/.test(f) ? 'image/heic' : 'image/tiff', buffer: fs.readFileSync(FIX + '/' + f) });
async function until(fn, ms = 20000) {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) {
    v = await fn();
    if (v) return v;
    await sleep(200);
  }
  return v;
}

// file -> [reference PNG, how to map the reference onto it, the largest per-channel difference allowed]
const CASES = {
  'rgb8-lzw.tif': ['ref.png', null, 0],
  'rgb8-planar.tif': ['ref.png', null, 0],
  'rgb8-tiled.tif': ['ref.png', null, 0],
  'rgb16-le.tif': ['ref.png', null, 1],
  'rgb16-zip-be.tif': ['ref.png', null, 1],
  'gray8-packbits.tif': ['gray8-ref.png', null, 0],
  'palette.tif': ['palette-ref.png', null, 0],
  'orient6.tif': ['ref.png', 'cw', 0],
  'rgb-lossless.heic': ['ref.png', null, 3],
  // colour profiles (tests/fixtures/icc): converted to sRGB on load; the references are lcms's conversions of the same files
  'srgb-tagged.tif': ['ref.png', null, 0],
  'p3-8.tif': ['p3-8-ref.png', null, 2, true],
  'adobergb-16.tif': ['adobergb-16-ref.png', null, 1, true],
  'prophoto-16.tif': ['prophoto-16-ref.png', null, 2, true],
  'gray22.tif': ['gray22-ref.png', null, 1, true],
  'p3-icc.heic': ['p3-8-ref.png', null, 2, true],
  'p3-nclx.heic': ['p3-8-ref.png', null, 2, true],
};

// in the page: open a File the given way, wait for it, and compare the unedited source with a reference
const PAGE_HELPERS = () => {
  window.__t = {
    async file(url, name) {
      const b = await (await fetch(url)).blob();
      return new File([b], name || url.split('/').pop(), { type: b.type === 'application/octet-stream' ? '' : b.type });
    },
    async ref(url, rot) {
      const bm = await createImageBitmap(await (await fetch(url)).blob()),
        c = new OffscreenCanvas(bm.width, bm.height),
        g = c.getContext('2d');
      g.drawImage(bm, 0, 0);
      const d = g.getImageData(0, 0, bm.width, bm.height).data,
        W = bm.width,
        H = bm.height;
      if (!rot) return { w: W, h: H, d };
      const o = new Uint8ClampedArray(d.length); // orientation 6: the stored picture turned a quarter clockwise
      for (let y = 0; y < W; y++)
        for (let x = 0; x < H; x++) {
          const s = ((H - 1 - x) * W + y) * 4,
            t = (y * H + x) * 4;
          for (let c = 0; c < 4; c++) o[t + c] = d[s + c];
        }
      return { w: H, h: W, d: o };
    },
    async opened(name) {
      const a = window.__app,
        stem = name.replace(/\.[a-z0-9]+$/i, '');
      for (let i = 0; i < 150; i++) {
        const c = a.S.cur;
        if (c && c.name === stem && c.src) {
          await a.idle();
          return true;
        }
        await new Promise(r => setTimeout(r, 100));
      }
      return false;
    },
    compare(r) {
      const a = window.__app,
        I = a.S.cur;
      if (I.src.w !== r.w || I.src.h !== r.h) return { size: I.src.w + 'x' + I.src.h + ' (reference ' + r.w + 'x' + r.h + ')' };
      const s = a.readSource(I, r.w, r.h);
      let max = 0,
        sum = 0;
      for (let i = 0; i < r.w * r.h; i++)
        for (let c = 0; c < 3; c++) {
          const e = Math.abs(s[i * 4 + c] - r.d[i * 4 + c]);
          max = Math.max(max, e);
          sum += e;
        }
      return { max, mean: +(sum / (r.w * r.h * 3)).toFixed(3), float: !!I.src.hdr };
    },
  };
};

// ---- transparent TIFFs ----------------------------------------------------------------------------------------------
// The sources are known exactly, so the exports are checked against them: straight colour and alpha in PNG and TIFF, the
// colour over white (c·a + 1 − a) in JPEG.
const RGB = [200 / 255, 100 / 255, 50 / 255],
  HIDDEN = [0, 1, 0]; // what lies under the fully transparent pixels of the binned file: it must not bleed into edges
// alpha 0 to 1 across 256 px
const ramp = (bits, extraSamples, assoc) =>
  makeTiff({
    w: 256,
    h: 64,
    bits,
    extraSamples,
    pixel: x => {
      const a = x / 255;
      return [...RGB.map(c => (assoc ? c * a : c)), a];
    },
  });
// each stored quadrant its own alpha and colour, to tell the eight orientations apart
const QUAD = [
  [[200, 100, 50], 0.3],
  [[40, 180, 90], 0.5],
  [[60, 70, 220], 0.7],
  [[180, 180, 40], 0.9],
];
const quadrants = (bits, orient) =>
  makeTiff({
    w: 64,
    h: 48,
    bits,
    orient,
    pixel: (x, y) => {
      const [c, a] = QUAD[(x < 32 ? 0 : 1) + (y < 24 ? 0 : 2)];
      return [...c.map(v => v / 255), a];
    },
  });
// where a stored position (0..1 each way) is shown, for TIFF orientation o
const SHOWN = [
  null,
  (u, v) => [u, v],
  (u, v) => [1 - u, v],
  (u, v) => [1 - u, 1 - v],
  (u, v) => [u, 1 - v],
  (u, v) => [v, u],
  (u, v) => [1 - v, u],
  (u, v) => [1 - v, 1 - u],
  (u, v) => [v, 1 - u],
];
// the samples of a 16-bit PNG as js/app/png16.js writes them, or of a 16-bit TIFF
function samples16(buf) {
  if (buf[0] === 0x89) {
    const w = buf.readUInt32BE(16),
      h = buf.readUInt32BE(20),
      ch = buf[25] === 6 ? 4 : 3,
      idat = [];
    for (let at = 8; at < buf.length; at += 12 + buf.readUInt32BE(at))
      if (buf.toString('latin1', at + 4, at + 8) === 'IDAT') idat.push(buf.subarray(at + 8, at + 8 + buf.readUInt32BE(at)));
    const raw = zlib.inflateSync(Buffer.concat(idat)),
      bpp = ch * 2,
      rl = w * bpp,
      px = new Uint16Array(w * h * ch);
    for (let y = 0; y < h; y++) {
      const row = raw.subarray(y * (rl + 1) + 1, (y + 1) * (rl + 1));
      for (let i = bpp; i < rl; i++) row[i] = (row[i] + row[i - bpp]) & 255;
      for (let i = 0; i < w * ch; i++) px[y * w * ch + i] = row.readUInt16BE(i * 2);
    }
    return { w, h, ch, px, extra: null };
  }
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
    d = globalThis.UTIF.decode(ab)[0];
  globalThis.UTIF.decodeImage(ab, d);
  const ch = d.t277[0];
  return { w: d.width, h: d.height, ch, px: new Uint16Array(d.data.buffer, d.data.byteOffset, d.width * d.height * ch), extra: d.t338 ? d.t338[0] : null };
}
// sizes a header may lie about, and images narrower or lower than the factor they are binned by
async function limitChecks(page) {
  // a tiny file whose header alone says what it is; its one strip or tile lies past the end
  const header = await page.evaluate(async () => {
    const V = (await import('/js/formats.js')).VignetteFormats;
    const tryTiff = tags => {
      const b = new Uint8Array(8 + 2 + tags.length * 12 + 4),
        v = new DataView(b.buffer);
      b.set([0x49, 0x49, 42, 0]);
      v.setUint32(4, 8, true);
      v.setUint16(8, tags.length, true);
      tags.forEach(([t, x], i) => {
        const e = 10 + i * 12;
        v.setUint16(e, t, true);
        v.setUint16(e + 2, 4, true);
        v.setUint32(e + 4, 1, true);
        v.setUint32(e + 8, x, true);
      });
      try {
        const r = V.tiff(b.buffer, {});
        return 'decoded ' + r.w + 'x' + r.h;
      } catch (e) {
        return String(e.message);
      }
    };
    const rgb = (w, h, cmpr) => [
        [256, w],
        [257, h],
        [258, 8],
        [259, cmpr],
        [262, 2],
        [277, 3],
      ],
      tiled = (tw, th) => tryTiff([...rgb(100, 100, 1), [322, tw], [323, th], [324, 1e6], [325, 100]]);
    return {
      huge: tiled(32768, 32768),
      none: tiled(0, 16),
      // one very long row; its JPEG compression would be refused next, so nothing is allocated either way
      wide: tryTiff([...rgb(2 ** 27, 1, 7), [273, 1e6]]),
    };
  });
  check('TIFF tiles far larger than the image are refused from the header', /tiles are too large/.test(header.huge), header.huge);
  check('a TIFF tile size of zero is refused', /invalid tile size/.test(header.none), header.none);
  check('a TIFF row too long to hold is refused, however few rows there are', /too large/.test(header.wide), header.wide);

  const files = [];
  for (const [w, h] of [
    [9000, 20],
    [20, 9000],
  ])
    for (const bits of [8, 16])
      files.push([w + 'x' + h + ' ' + bits, makeTiff({ w, h, bits, pixel: (x, y) => [...RGB, (w > h ? x : y) < 4500 ? 1 : 0.5] }).toString('base64')]);
  const thin = await page.evaluate(async files => {
    const V = (await import('/js/formats.js')).VignetteFormats;
    return files.map(([name, b64]) => {
      const u = Uint8Array.from(atob(b64), c => c.charCodeAt(0)),
        r = V.tiff(u.buffer, { long: 360, hdr: true }),
        ends = [0, r.w8 * r.h8 - 1].map(i => Array.from(r.rgba.subarray(i * 4, i * 4 + 4)));
      return { name, size: r.w8 + 'x' + r.h8, ends, lin: r.lin && [r.lin[0], r.lin[r.lin.length - 3]], alpha: r.alpha && [r.alpha[0], r.alpha.at(-1)] };
    });
  }, files);
  const near = (p, q) => p.every((v, i) => Math.abs(v - q[i]) <= 1);
  for (const t of thin)
    check(
      'a ' + t.name + '-bit TIFF binned past its short side keeps its colour and alpha',
      t.size === (t.name.startsWith('9000') ? '360x1' : '1x360') &&
        near(t.ends[0], [200, 100, 50, 255]) &&
        near(t.ends[1], [200, 100, 50, 128]) &&
        (!t.lin || (t.lin[0] > 0 && t.lin[1] > 0 && near(t.alpha, [255, 128]))),
      JSON.stringify(t),
    );
}

// alpha.heic (lossless, straight alpha): green hidden under alpha 0 on the left quarter, RGB at half alpha in the middle,
// solid on the right. alpha-premult.heic stores the middle's colours multiplied, and says so. Made with
// heif-enc -L [--premultiplied-alpha] from 64 x 64 PNGs
async function heifAlphaChecks(page, gl) {
  const r = await page.evaluate(async () => {
    const V = (await import('/js/formats.js')).VignetteFormats,
      base = location.origin + '/';
    await V.load('heif', base);
    const out = {};
    for (const name of ['alpha', 'alpha-premult', 'rgb-lossless']) {
      const b = await (await fetch('/tests/fixtures/' + name + '.heic')).arrayBuffer();
      for (const long of [0, 16]) {
        const h = await V.heif(b.slice(0), { long, base }),
          at = x => Array.from(h.rgba.subarray((Math.floor(h.h / 2) * h.w + Math.floor(x * h.w)) * 4).subarray(0, 4));
        out[name + ' ' + long] = { w: h.w, transparent: h.transparent, px: [at(0.06), at(0.5), at(0.9)] };
      }
    }
    // a 2 x 2 bin of one solid red pixel and three hidden green ones
    const q = V.binRGBA(new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0]), 2, 2, 2, false);
    out.mixed = Array.from(q.rgba);
    return out;
  });
  const near = (p, q) => p.every((v, i) => Math.abs(v - q[i]) <= 2);
  for (const name of ['alpha', 'alpha-premult'])
    for (const long of [0, 16]) {
      const t = r[name + ' ' + long];
      check(
        name + '.heic' + (long ? ', binned,' : '') + ' keeps its transparency, with straight colours',
        t.w === (long || 64) && t.transparent && t.px[0][3] === 0 && near(t.px[1], [200, 100, 50, 128]) && near(t.px[2], [200, 100, 50, 255]),
        JSON.stringify(t),
      );
    }
  check('an opaque HEIF is not reported as transparent', !r['rgb-lossless 0'].transparent && !r['rgb-lossless 16'].transparent);
  check('hidden colours do not bleed into a HEIF bin', String(r.mixed) === '255,0,0,64', String(r.mixed));
  if (!gl) return;
  // Safari decodes HEIC itself; the browsers tested here go through libheif
  await page.setInputFiles('#file', pick('alpha.heic'));
  const opened = await page.evaluate(async () => {
    if (!(await window.__t.opened('alpha.heic'))) return null;
    const a = window.__app.S.cur.alphaTex;
    return a && [a.w, a.h];
  });
  check('a transparent HEIC opens with its alpha', !!opened && opened[0] === 64 && opened[1] === 64, JSON.stringify(opened));
}

async function alphaChecks(page, gl) {
  const open = async (stem, buffer) => {
    await page.setInputFiles('#file', { name: stem + '.tif', mimeType: 'image/tiff', buffer });
    const ok = await page.evaluate(n => window.__t.opened(n), stem + '.tif');
    return (
      ok &&
      page.evaluate(() => {
        const I = window.__app.S.cur;
        return { alpha: I.alphaTex && [I.alphaTex.w, I.alphaTex.h], w: I.w, h: I.h, orig: [I.origW, I.origH], float: !!I.src.hdr };
      })
    );
  };
  // export at full size: 8-bit formats decoded in the page to straight RGBA, 16-bit ones here
  const exp = async (opts, at, pg = page) => {
    const r = await pg.evaluate(
      async ([o, at]) => {
        const e = await window.__app.renderExport(Object.assign({ layout: 'edit', q: 100, exif: false }, o));
        if (at) {
          const bmp = await createImageBitmap(e.blob),
            c = new OffscreenCanvas(bmp.width, bmp.height),
            x = c.getContext('2d');
          x.drawImage(bmp, 0, 0);
          return { w: bmp.width, h: bmp.height, at: at.map(([px, py]) => Array.from(x.getImageData(px, py, 1, 1).data)) };
        }
        const u = new Uint8Array(await e.blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < u.length; i += 32768) bin += String.fromCharCode(...u.subarray(i, i + 32768));
        return { b64: btoa(bin) };
      },
      [opts, at || null],
    );
    return r.b64 ? samples16(Buffer.from(r.b64, 'base64')) : r;
  };
  // the worst difference, in 8-bit levels, of straight colour and alpha from the ramp at columns XS
  const XS = [64, 128, 192, 240, 255];
  const offRamp = (get, over) => {
    let colour = 0,
      alpha = 0;
    for (const x of XS) {
      const p = get(x),
        a = x / 255;
      for (let c = 0; c < 3; c++) colour = Math.max(colour, Math.abs(p[c] - 255 * (over ? RGB[c] * a + 1 - a : RGB[c])));
      alpha = Math.max(alpha, Math.abs(p[3] - (over ? 255 : x)));
    }
    return { colour: +colour.toFixed(2), alpha: +alpha.toFixed(2) };
  };
  const rowOf = s => x => [...s.px.subarray((32 * s.w + x) * s.ch, (32 * s.w + x) * s.ch + s.ch)].map(v => v / 257);
  for (const [stem, bits, es] of [
    ['soft16', 16, 2],
    ['soft16assoc', 16, 1],
    ['soft8', 8, 2],
    ['soft8assoc', 8, 1],
  ]) {
    const o = await open(stem, ramp(bits, es, es === 1)),
      float = bits === 16 && gl.float;
    check(
      stem + ': a transparent TIFF opens with its alpha' + (float ? ', in float' : ''),
      o && o.alpha && o.alpha[0] === 256 && o.alpha[1] === 64 && o.float === float,
      JSON.stringify(o),
    );
    if (!o) continue;
    const jp = await exp(
        { fmt: 'jpg' },
        XS.map(x => [x, 32]),
      ),
      j = offRamp(x => jp.at[XS.indexOf(x)], true);
    check(stem + ': JPEG puts it on white, right at soft edges', jp.w === 256 && j.colour <= 4, JSON.stringify(j));
    const nw = await page.evaluate(async xs => {
      // a browser with no WebP encoder gives a PNG when asked for one
      const P = HTMLCanvasElement.prototype,
        real = P.toBlob;
      P.toBlob = function (cb, type, q) {
        return real.call(this, cb, type === 'image/webp' ? 'image/png' : type, q);
      };
      try {
        const e = await window.__app.renderExport({ layout: 'edit', fmt: 'webp', q: 100, exif: false, maxBytes: 2e6 }),
          bmp = await createImageBitmap(e.blob),
          x = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
        x.drawImage(bmp, 0, 0);
        return { fmt: e.fmt, type: e.blob.type, at: xs.map(px => Array.from(x.getImageData(px, 32, 1, 1).data)) };
      } finally {
        P.toBlob = real;
      }
    }, XS);
    const n = offRamp(x => nw.at[XS.indexOf(x)], true);
    check(
      stem + ': a size-limited WebP that falls back to JPEG is on white too',
      nw.fmt === 'jpg' && nw.type === 'image/jpeg' && n.colour <= 5,
      JSON.stringify({ fmt: nw.fmt, type: nw.type, ...n }),
    );
    const p8 = await exp(
        { fmt: 'png' },
        XS.map(x => [x, 32]),
      ),
      p = offRamp(x => p8.at[XS.indexOf(x)]);
    check(stem + ': an 8-bit PNG keeps straight colour and alpha', p.colour <= 4 && p.alpha <= 1, JSON.stringify(p));
    // sharpened, so developed and not copied: pixels under half alpha are not dropped
    const ps = await exp(
        { fmt: 'png', sharp: 1 },
        XS.map(x => [x, 32]),
      ),
      sp = offRamp(x => ps.at[XS.indexOf(x)]);
    check(stem + ': a sharpened PNG keeps the colour of faint pixels', sp.colour <= 6 && sp.alpha <= 1, JSON.stringify(sp));
    // the other JPEG paths: Story and Carousel renders, the hero prints and the agent's preview
    const other = await page.evaluate(async xs => {
      const a = window.__app,
        at = src => {
          const x = new OffscreenCanvas(256, 64).getContext('2d');
          x.drawImage(src, 0, 0);
          return xs.map(px => Array.from(x.getImageData(px, 32, 1, 1).data));
        };
      return {
        story: at(a.renderCanvas(a.P, 256, 64, 1, 0)),
        tiled: at(a.renderTiledSync(a.S.cur, a.P, 256, 64)),
        preview: at(await createImageBitmap(await window.__vignetteAgent.preview(256))),
      };
    }, XS);
    for (const [k, v] of Object.entries(other)) {
      const d = offRamp(x => v[XS.indexOf(x)], true);
      check(stem + ': the ' + k + ' render puts it on white too', d.colour <= 6 && d.alpha === 0, JSON.stringify(d));
    }
    for (const fmt of ['png', 'tif']) {
      const s = await exp({ fmt, depth: 16 }),
        d = s.ch === 4 ? offRamp(rowOf(s)) : null;
      check(
        stem + ': a 16-bit ' + (fmt === 'tif' ? 'TIFF (unassociated alpha)' : 'PNG') + ' keeps straight colour and alpha',
        !!d && s.w === 256 && s.h === 64 && d.colour <= 4 && d.alpha <= 1.5 && s.extra === (fmt === 'tif' ? 2 : null),
        JSON.stringify({ ch: s.ch, extra: s.extra, ...d }),
      );
    }
  }
  await alphaChecks2D(page.context().browser(), exp, offRamp, rowOf, XS);
  // an extra sample of no stated meaning is not alpha, and alpha that is 255 everywhere is no alpha
  for (const [stem, buffer, what] of [
    ['extra0', ramp(16, 0), 'an extra sample marked unspecified'],
    ['solid', makeTiff({ w: 256, h: 64, pixel: () => [...RGB, 1] }), 'alpha full everywhere'],
  ]) {
    const o = await open(stem, buffer),
      s = o && (await exp({ fmt: 'tif' })),
      p = s && rowOf(s)(64);
    check(
      stem + ': ' + what + ' leaves the picture opaque, and its TIFF RGB',
      !!s && !o.alpha && s.ch === 3 && s.extra === null && RGB.every((c, i) => Math.abs(p[i] - c * 255) <= 2),
      JSON.stringify({ o, ch: s && s.ch, p }),
    );
  }
  // every orientation, the float alpha plane turned with the picture
  for (const bits of [16, 8]) {
    const bad = [];
    for (let o = 1; o <= 8; o++) {
      const info = await open('turn' + bits + '-' + o, quadrants(bits, o)),
        [W, H] = o >= 5 ? [48, 64] : [64, 48];
      if (!info || !info.alpha || info.alpha[0] !== W || info.alpha[1] !== H) {
        bad.push(o + ': ' + JSON.stringify(info));
        continue;
      }
      const s = await exp({ fmt: 'tif' });
      QUAD.forEach(([c, a], q) => {
        const [u, v] = SHOWN[o](q % 2 ? 0.75 : 0.25, q > 1 ? 0.75 : 0.25),
          i = (Math.floor(v * H) * W + Math.floor(u * W)) * s.ch,
          got = [...s.px.subarray(i, i + 4)].map(n => n / 257),
          want = [...c, a * 255];
        if (s.w !== W || s.h !== H || want.some((n, k) => Math.abs(n - got[k]) > 3)) bad.push(o + '/' + q + ': ' + got.map(Math.round).join(','));
      });
    }
    check('a transparent ' + bits + '-bit TIFF is turned with its alpha for all eight orientations', !bad.length, bad.join(' | '));
  }
  // wider than twice the working size, so binned by the decoder: every other column transparent, over a hidden colour
  for (const bits of [16, 8]) {
    const stem = 'binned' + bits,
      o = await open(stem, makeTiff({ w: 8400, h: 40, bits, pixel: x => (x % 2 ? [...HIDDEN, 0] : [...RGB, 1]) })),
      s = o && (await exp({ fmt: 'png', depth: 16, size: { mode: 'long', long: 1024 } })),
      p = s && [...s.px.subarray((2 * s.w + 512) * 4, (2 * s.w + 512) * 4 + 4)].map(n => Math.round(n / 257));
    check(
      stem + ': averaging keeps the colour under transparent pixels out, and matting matches the alpha',
      !!s && !!o.alpha && s.ch === 4 && RGB.every((c, i) => Math.abs(p[i] - c * 255) <= 4) && Math.abs(p[3] - 128) <= 2,
      JSON.stringify({ o, p }),
    );
  }
  // twice the working size: the export reads the original again, with its own alpha at full size (the open photo's is binned)
  const stripes = x => ((x >> 2) % 2 ? 0.25 : 1);
  for (const bits of [16, 8]) {
    const stem = 'long' + bits,
      o = await open(stem, makeTiff({ w: 8192, h: 40, bits, pixel: x => [...RGB, stripes(x)] })),
      s = o && (await exp({ fmt: 'tif' }));
    let worst = 0;
    if (s && s.ch === 4) for (let x = 2000; x < 2064; x++) worst = Math.max(worst, Math.abs(s.px[(20 * s.w + x) * 4 + 3] / 257 - stripes(x) * 255));
    check(
      stem + ': a TIFF larger than the working size records its size and exports it with alpha at full size',
      !!s && !!o.alpha && o.w < 8192 && o.orig[0] === 8192 && s.w === 8192 && s.h === 40 && s.ch === 4 && worst <= 2,
      JSON.stringify({ o, out: s && [s.w, s.h, s.ch], worst }),
    );
  }
  // a tall one, scaled to the working size: the small copy's alpha must have exactly the colours' width (14 or 15 px here,
  // by rounding), or each row is off by one more than the last
  {
    const o = await open('tall16', makeTiff({ w: 201, h: 5000, pixel: x => [...RGB, x < 100 ? 1 : 0] })),
      t = await page.evaluate(async () => {
        const bmp = await createImageBitmap(window.__app.S.cur.lib.thumb0),
          c = new OffscreenCanvas(bmp.width, bmp.height),
          x = c.getContext('2d');
        x.drawImage(bmp, 0, 0);
        const d = x.getImageData(0, 0, bmp.width, bmp.height).data;
        let bad = 0;
        for (let y = 0; y < bmp.height; y++) if (d[(y * bmp.width + 2) * 4 + 3] < 200 || d[(y * bmp.width + bmp.width - 3) * 4 + 3] > 55) bad++;
        return { w: bmp.width, h: bmp.height, bad };
      });
    check('tall16: the small copy kept for the library has its alpha in place on every row', o && t.h === 360 && !t.bad, JSON.stringify(t));
  }
  // reopened from the library, the float path sets the alpha again
  const again = await page.evaluate(async () => {
    const a = window.__app,
      img = a.S.lib.find(i => i.name === 'soft16');
    a.libUnload(img);
    await a.libOpen(img);
    await window.__t.opened('soft16.tif');
    return img.alphaTex && [img.alphaTex.w, img.alphaTex.h];
  });
  check('a transparent 16-bit TIFF reopened from the library has its alpha', !!again && again[0] === 256, JSON.stringify(again));
  // as an image layer it keeps its transparency
  const layer = await page.evaluate(
    async b64 => {
      const a = window.__app,
        c = new OffscreenCanvas(256, 64),
        x = c.getContext('2d');
      x.fillStyle = '#808080';
      x.fillRect(0, 0, 256, 64);
      await a.openFiles([new File([await c.convertToBlob({ type: 'image/png' })], 'base.png', { type: 'image/png' })]);
      await window.__t.opened('base.png');
      const file = new File([Uint8Array.from(atob(b64), ch => ch.charCodeAt(0))], 'half.tif', { type: 'image/tiff' });
      const l = await window.__vignetteAgent.addLayer(file);
      await a.idle();
      const e = await a.renderExport({ fmt: 'png', layout: 'edit', keepCanvas: true }),
        d = e.canvas.getContext('2d'),
        px = u => [...d.getImageData(Math.round(u * (e.canvas.width - 1)), e.canvas.height >> 1, 1, 1).data];
      return { layer: !!l, solid: px(0.35), clear: px(0.65) };
    },
    makeTiff({ w: 64, h: 16, pixel: x => [1, 0, 0, x < 32 ? 1 : 0] }).toString('base64'),
  );
  check(
    'a transparent TIFF added as a layer keeps its transparency',
    layer.layer && layer.solid[0] > 200 && layer.solid[1] < 60 && Math.abs(layer.clear[0] - 128) < 8 && Math.abs(layer.clear[1] - 128) < 8,
    JSON.stringify(layer),
  );

  // library tiles of photos that were never opened: checks where transparent, not black
  await page.evaluate(
    async b64s => {
      const a = window.__app,
        c = new OffscreenCanvas(200, 100),
        x = c.getContext('2d');
      x.fillStyle = '#00f';
      x.fillRect(0, 0, 100, 100);
      const png = new File([await c.convertToBlob({ type: 'image/png' })], 'tile-png.png', { type: 'image/png' });
      x.fillRect(0, 0, 200, 100);
      const first = new File([await c.convertToBlob({ type: 'image/png' })], 'tile-first.png', { type: 'image/png' });
      const tif = new File([Uint8Array.from(atob(b64s), ch => ch.charCodeAt(0))], 'tile-tif.tif', { type: 'image/tiff' });
      document.querySelector('#b-lib').click();
      await a.openFiles([first, png, tif]);
    },
    makeTiff({ w: 200, h: 100, pixel: x => [0, 0, 1, x < 100 ? 1 : 0] }).toString('base64'),
  );
  const tile = name =>
    page.evaluate(async name => {
      const a = window.__app,
        img = a.S.lib.find(i => i.name === name);
      if (!img || img.lib.stale || !img.lib.thumb) return null;
      const bmp = await createImageBitmap(img.lib.thumb),
        c = new OffscreenCanvas(bmp.width, bmp.height),
        x = c.getContext('2d');
      x.drawImage(bmp, 0, 0);
      return {
        opened: !!img.src,
        type: img.lib.thumb0.type,
        solid: [...x.getImageData(bmp.width >> 2, bmp.height >> 1, 1, 1).data],
        clear: [...x.getImageData((bmp.width * 3) >> 2, bmp.height >> 1, 1, 1).data],
      };
    }, name);
  const grey = p => p[0] > 130 && p[0] < 225 && Math.abs(p[0] - p[2]) < 12;
  for (const [name, what] of [
    ['tile-png', 'PNG'],
    ['tile-tif', 'TIFF'],
    ['folder-alpha', 'TIFF in the photos folder'],
  ]) {
    const t = await until(() => tile(name));
    check(
      'the library tile of an unopened transparent ' + what + ' shows checks, not black',
      !!t && !t.opened && t.type !== 'image/jpeg' && t.solid[2] > 200 && t.solid[0] < 60 && grey(t.clear),
      JSON.stringify(t),
    );
  }
  const opaque = await page.evaluate(() => window.__app.S.lib.find(i => i.name === 'folder-8').lib.thumb0.type);
  check('an opaque photo keeps a JPEG thumbnail', opaque === 'image/jpeg', opaque);
}
// without WebGL2 (the 2-D fallback) a transparent picture keeps its alpha too, through the geometry, and a JPEG is on white
async function alphaChecks2D(browser, exp, offRamp, rowOf, XS) {
  const context = await browser.newContext(),
    page = await context.newPage(),
    errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  try {
    await exposeHooks(page);
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await page.evaluate(() => window.__app.force('2d'));
    await page.reload({ waitUntil: 'load' });
    await page.evaluate(() => window.__vignetteAgent.ready());
    await page.setInputFiles('#file', { name: 'flat2d.tif', mimeType: 'image/tiff', buffer: ramp(8, 2) });
    await page.waitForFunction(() => window.__app.S.cur && window.__app.S.cur.name === 'flat2d' && window.__app.S.cur.bitmap);
    check('2d: the page runs without WebGL2', (await page.evaluate(() => window.__app.gl())) === false);
    const jpg = async label => {
      const r = await exp(
          { fmt: 'jpg' },
          XS.map(x => [x, 32]),
          page,
        ),
        d = offRamp(x => r.at[XS.indexOf(x)], true);
      check('2d: ' + label + ' is on white, right at soft edges', r.w === 256 && d.colour <= 5, JSON.stringify(d));
    };
    await jpg('a JPEG');
    const other = await page.evaluate(async xs => {
      const a = window.__app,
        at = src => {
          const x = new OffscreenCanvas(256, 64).getContext('2d');
          x.drawImage(src, 0, 0);
          return xs.map(px => Array.from(x.getImageData(px, 32, 1, 1).data));
        };
      return { story: at(a.renderCanvas(a.P, 256, 64, 1, 0)), preview: at(await createImageBitmap(await window.__vignetteAgent.preview(256))) };
    }, XS);
    for (const [k, v] of Object.entries(other)) {
      const d = offRamp(x => v[XS.indexOf(x)], true);
      check('2d: the ' + k + ' render is on white too', d.colour <= 6 && d.alpha === 0, JSON.stringify(d));
    }
    for (const fmt of ['png', 'webp']) {
      const r = await exp(
          { fmt },
          XS.map(x => [x, 32]),
          page,
        ),
        d = offRamp(x => r.at[XS.indexOf(x)]);
      // WebP is lossy, so only its alpha is held to the ramp closely
      check('2d: a ' + fmt + ' export keeps its alpha', d.alpha <= 2 && d.colour <= (fmt === 'png' ? 5 : 12), JSON.stringify(d));
    }
    const s = await exp({ fmt: 'tif' }, null, page),
      d = s.ch === 4 ? offRamp(rowOf(s)) : null;
    check('2d: a 16-bit TIFF keeps its alpha', !!d && d.colour <= 5 && d.alpha <= 1.5, JSON.stringify({ ch: s.ch, ...d }));
    // the alpha follows the geometry: mirrored and cropped to the left half, then turned a quarter clockwise
    for (const [label, geo, pts, want] of [
      ['mirrored and cropped', { flipH: true, crop: [0, 0, 0.5, 1] }, [0, 64, 127].map(x => [x, 32]), [255, 191, 128]],
      ['turned', { flipH: false, rot: 1, crop: [0, 0, 1, 1] }, [64, 128, 240].map(y => [32, y]), [64, 128, 240]],
    ]) {
      await page.evaluate(geo => {
        Object.assign(window.__app.P.geo, geo);
        window.__app.P.exposure = 0.5; // the developed path, not only the unedited one
      }, geo);
      const r = await exp({ fmt: 'png' }, pts, page),
        got = r.at.map(p => p[3]);
      check(
        '2d: the alpha is ' + label + ' with the picture',
        got.every((v, i) => Math.abs(v - want[i]) <= 2),
        JSON.stringify({ size: [r.w, r.h], got }),
      );
    }
    // decoded again from the library, it is still known to be transparent
    await page.evaluate(() => {
      window.__app.P.geo.rot = 0;
      window.__app.P.exposure = 0;
    });
    await page.setInputFiles('#file', { name: 'other2d.tif', mimeType: 'image/tiff', buffer: ramp(8, 0) });
    await page.waitForFunction(() => window.__app.S.cur.name === 'other2d');
    await page.evaluate(async () => {
      const a = window.__app,
        img = a.S.lib.find(i => i.name === 'flat2d');
      a.libUnload(img);
      delete img.seeThrough;
      await a.libOpen(img);
    });
    await page.waitForFunction(() => window.__app.S.cur.name === 'flat2d' && window.__app.S.cur.bitmap);
    await jpg('a JPEG of the reopened photo');
    check('2d: no page errors', !errs.length, errs.join(' | '));
  } finally {
    await context.close();
  }
}

// ---- after a float source --------------------------------------------------------------------------------------------
// A 16-bit TIFF is uploaded as a float source. The one-byte textures made after it (a brush dab, a dehaze map, an alpha) have
// rows of any length, so they need the pixel store left at an alignment of 1
async function uploadChecks(page, gl) {
  const png = (w, h, fill, stem) =>
    page.evaluate(
      async ([w, h, fill, stem]) => {
        const c = new OffscreenCanvas(w, h),
          x = c.getContext('2d');
        x.fillStyle = fill;
        x.fillRect(0, 0, w, h);
        await window.__app.openFiles([new File([await c.convertToBlob({ type: 'image/png' })], stem + '.png', { type: 'image/png' })]);
        return window.__t.opened(stem + '.png');
      },
      [w, h, fill, stem],
    );
  await page.setInputFiles('#file', { ...pick('rgb16-le.tif'), name: 'float-first.tif' });
  const float = await page.evaluate(async () => (await window.__t.opened('float-first.tif')) && !!window.__app.S.cur.src.hdr);
  check('a 16-bit TIFF opens as a float source, where the GPU has them', float === gl.float, JSON.stringify({ float, gl }));

  // dabs of several widths on another photo: the view must be what the whole mask, uploaded again, gives
  const base = await png(303, 480, '#606060', 'after-float'),
    r = await page.evaluate(async () => {
      const a = window.__app,
        g = a.E.gl,
        { stamp } = await import('/js/ui/masks.js'),
        { state } = await import('/js/core/state.js'),
        { mainPipe, invalidate } = await import('/js/app/render.js'),
        view = async () => {
          invalidate(0);
          await a.idle();
          return a.E.readFinal(mainPipe);
        },
        differ = (p, q) => p.reduce((n, v, i) => n + (Math.abs(v - q[i]) > 2 ? 1 : 0), 0);
      const m = a.addMask('brush', true);
      m.adj.exposure = 2;
      const blank = await view();
      while (g.getError());
      const errs = [];
      for (const [u, v] of [
        [0.2, 0.2],
        [0.351, 0.4],
        [0.502, 0.6],
        [0.653, 0.8],
      ]) {
        stamp(m, a.S.sel, [u, v]);
        errs.push(g.getError());
      }
      const dabbed = await view();
      state.uploaded = [];
      const whole = await view();
      // the dehaze map of a photo 303 px wide and 480 tall has its width
      while (g.getError());
      a.P.dehaze = 50;
      invalidate(0);
      await a.idle();
      return { errs, painted: differ(blank, whole), off: differ(dabbed, whole), map: a.S.cur.trans && a.S.cur.trans.w, mapErr: g.getError() };
    });
  check(
    'after a float source, a brush stroke on another photo reaches the view',
    base && r.errs.every(e => !e) && r.painted > 1000 && r.off === 0,
    JSON.stringify(r),
  );
  check('after a float source, a dehaze map of odd width uploads', r.map === 303 && r.mapErr === 0, JSON.stringify(r));

  // the alpha of a picture 401 px wide
  const half = await png(401, 40, 'rgba(200, 100, 50, 0.5)', 'half-401'),
    al = await page.evaluate(async () => {
      const e = await window.__app.renderExport({ fmt: 'png', layout: 'edit', exif: false }),
        bmp = await createImageBitmap(e.blob),
        c = new OffscreenCanvas(bmp.width, bmp.height),
        x = c.getContext('2d');
      x.drawImage(bmp, 0, 0);
      const d = x.getImageData(0, 0, bmp.width, bmp.height).data;
      let sum = 0;
      for (let i = 3; i < d.length; i += 4) sum += d[i];
      return { w: bmp.width, mean: +(sum / (d.length / 4)).toFixed(2) };
    });
  check(
    'after a float source, a half-transparent PNG 401 px wide exports at half alpha',
    half && al.w === 401 && Math.abs(al.mean - 127.5) <= 2,
    JSON.stringify(al),
  );
}

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-fmt-'),
    EXPORTS = tmpDir('vignette-fmt-exports-');
  fs.mkdirSync(PHOTOS + '/formats');
  for (const [f, to] of [
    ['rgb8-lzw.tif', 'folder-8.tif'],
    ['rgb16-zip-be.tif', 'folder-16.tiff'],
    ['rgb-lossless.heic', 'folder.heic'],
  ])
    fs.copyFileSync(FIX + '/' + f, PHOTOS + '/formats/' + to);
  fs.writeFileSync(PHOTOS + '/formats/folder-alpha.tif', makeTiff({ w: 200, h: 100, pixel: x => [0, 0, 1, x < 100 ? 1 : 0] }));
  let srv;
  let browser;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext()).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 8).join(' < ')));
    await exposeHooks(page);
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await page.evaluate(PAGE_HELPERS);
    const gl = await page.evaluate(() => ({ float: !!window.__app.E.float, mode: window.__app.E.mode }));
    console.log('  [' + name + '] renderer ' + gl.mode);

    // the file picker
    for (const [f, [ref, rot, tol, prof]] of Object.entries(CASES)) {
      await page.setInputFiles('#file', pick(f));
      const ok = await page.evaluate(n => window.__t.opened(n), f);
      if (!ok) {
        check(
          f + ' opens from the file picker',
          false,
          await page.evaluate(() => {
            const c = window.__app.S.cur;
            return 'current: ' + (c && c.name) + '; ' + [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ');
          }),
        );
        continue;
      }
      const r = await page.evaluate(async ([ref, rot]) => window.__t.compare(await window.__t.ref('/tests/fixtures/' + ref, rot)), [ref, rot]);
      const fl = /16/.test(f) && gl.float ? r.float : !r.float,
        pr = await page.evaluate(() => window.__app.formats().last.profile);
      check(
        f +
          " opens from the file picker with the reference's pixels" +
          (/16/.test(f) && gl.float ? ', in float' : '') +
          (prof ? ', converted from its profile' : ''),
        r.max <= tol && fl && !!pr === !!prof,
        JSON.stringify({ ...r, profile: pr }),
      );
    }
    let r = await page.evaluate(() => window.__app.formats().last);
    check('TIFF and HEIF decode in the worker', r && r.how === 'worker', JSON.stringify(r));

    // a lossy HEIC is close to its source
    await page.setInputFiles('#file', pick('lossy.heic'));
    r = await page.evaluate(async () => (await window.__t.opened('lossy.heic')) && window.__t.compare(await window.__t.ref('/tests/fixtures/ref.png')));
    check('a lossy HEIC opens close to its source', r && r.mean < 6, JSON.stringify(r));

    // 16 bits: four stops up, a dark ramp still has many steps where the 8-bit copy of it has only a few
    const steps = f =>
      page.evaluate(async f => {
        const a = window.__app;
        await a.openFiles([await window.__t.file('/tests/fixtures/' + f)]);
        await window.__t.opened(f);
        a.set('exposure', 4);
        await a.idle();
        const seen = new Set();
        for (let i = 0; i < 400; i++) {
          const p = a.pixel(0.02 + (0.96 * i) / 399, 0.5);
          seen.add(p[1]);
        }
        return seen.size;
      }, f);
    const s8 = await steps('ramp8.tif'),
      s16 = await steps('ramp16.tif');
    check(
      'a 16-bit TIFF keeps its precision through an edit' + (gl.float ? '' : ' (skipped: no float rendering here)'),
      !gl.float || s16 >= 3 * s8,
      '8-bit: ' + s8 + ' levels, 16-bit: ' + s16,
    );

    // drag and drop
    r = await page.evaluate(async () => {
      const dt = new DataTransfer();
      dt.items.add(await window.__t.file('/tests/fixtures/rgb-lossless.heic', 'dropped.heic'));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      return (await window.__t.opened('dropped.heic')) && window.__t.compare(await window.__t.ref('/tests/fixtures/ref.png'));
    });
    check('a HEIC opens by drag and drop', r && r.max <= 3, JSON.stringify(r));
    r = await page.evaluate(async () => {
      const dt = new DataTransfer();
      dt.items.add(await window.__t.file('/tests/fixtures/rgb8-tiled.tif', 'dropped-tiff.tiff'));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      return (await window.__t.opened('dropped-tiff.tiff')) && window.__t.compare(await window.__t.ref('/tests/fixtures/ref.png'));
    });
    check('a TIFF opens by drag and drop', r && r.max === 0, JSON.stringify(r));

    // a stored original without a name or type is still known by its bytes
    r = await page.evaluate(async () => {
      const a = window.__app,
        f = await window.__t.file('/tests/fixtures/rgb8-lzw.tif'),
        b = new Blob([await f.arrayBuffer()]),
        d = await a.decodeOriginal(b, 4096);
      return d.bmp.width + 'x' + d.bmp.height;
    });
    check('a TIFF without a name decodes by its bytes', r === '100x70', r);

    // the Library's photos folder: listed, with thumbnails, and opens
    await page.evaluate(() => document.querySelector('#b-lib').click());
    const tiles = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.ltile')]
          .filter(t => /^folder/.test(t.getAttribute('aria-label')))
          .map(t => t.getAttribute('aria-label') + (t.querySelector('img') && t.querySelector('img').naturalWidth ? '+thumb' : ''))
          .sort()
          .join(','),
      );
    const want = 'folder+thumb,folder-16+thumb,folder-8+thumb,folder-alpha+thumb';
    let t =
      (await until(async () => {
        const v = await tiles();
        return v === want && v;
      })) || (await tiles());
    check('the Library lists TIFF and HEIC files from the photos folder, with thumbnails', t === want, t);
    await page.evaluate(() => [...document.querySelectorAll('.ltile')].find(t => t.getAttribute('aria-label') === 'folder-16').click());
    r = await page.evaluate(async () => (await window.__t.opened('folder-16.tiff')) && window.__t.compare(await window.__t.ref('/tests/fixtures/ref.png')));
    check('a 16-bit TIFF from the photos folder opens in the editor', r && r.max <= 1, JSON.stringify(r));

    // a camera RAW: decoded by lib/flashraw through js/app/raw.js, not by its embedded preview
    await page.setInputFiles('#file', { name: 'mini.dng', mimeType: 'image/x-adobe-dng', buffer: fs.readFileSync(FIX + '/mini.dng') });
    const dng = await page.evaluate(async () => {
      if (!(await window.__t.opened('mini.dng'))) return null;
      const a = window.__app,
        I = a.S.cur,
        W = I.src.w,
        H = I.src.h,
        d = a.readSource(I, W, H),
        at = (fx, fy) => {
          const i = (Math.floor(fy * H) * W + Math.floor(fx * W)) * 4;
          return [d[i], d[i + 1], d[i + 2]];
        };
      return { last: a.raw().last, w: W, h: H, left: at(0.1, 0.25), right: at(0.6, 0.25), top: at(0.3, 0.2), bottom: at(0.3, 0.8) };
    });
    check(
      'a RAW file (a generated DNG) decodes through flashraw, not its preview',
      !!dng && dng.last && dng.last.source === 'sensor' && dng.last.camera && /Mini DNG/.test(dng.last.camera) && dng.w === 128 && dng.h === 96,
      JSON.stringify(dng && { ...dng, left: undefined, right: undefined, top: undefined, bottom: undefined }),
    );
    // the scene is a ramp left to right, and its lower half has less green and blue: demosaicing and the colour matrix ran
    check(
      'the decoded RAW has the scene in it: a ramp across (green), a colour split down (blue)',
      !!dng && dng.right[1] > dng.left[1] + 30 && dng.bottom[2] < dng.top[2] - 20,
      dng && JSON.stringify({ left: dng.left, right: dng.right, top: dng.top, bottom: dng.bottom }),
    );

    // a RAW that flashraw can give only the preview of is as large as that preview, not as the sensor
    r = await page.evaluate(async () => {
      const { RAW } = await import('/js/core/state.js'),
        { decodeRaw } = await import('/js/app/raw.js'),
        { originalSource } = await import('/js/app/export.js'),
        lib = RAW.lib,
        w = 300,
        h = 200;
      RAW.lib = Promise.resolve({
        open: async () => ({
          metadata: { width: 6000, height: 4000, orientation: 1, format: 'DNG' },
          decode: async () => ({ data: new Uint8Array(w * h * 4).fill(200), width: w, height: h, source: 'preview' }),
          preview: async () => null,
          close() {},
        }),
      });
      try {
        const file = new File([await (await fetch('/tests/fixtures/mini.dng')).arrayBuffer()], 'only-preview.dng', { type: 'image/x-adobe-dng' }),
          dec = await decodeRaw(file, 4096);
        await window.__app.openFiles([file]);
        await window.__t.opened('only-preview');
        const I = window.__app.S.cur,
          first = [I.name, I.origW, I.origH, I.w];
        // noted at the sensor's size by an earlier version, or by a folder's thumbnail: put right when it is opened
        const other = window.__app.S.imgs.find(i => i !== I);
        await window.__app.libOpen(other);
        window.__app.libUnload(I);
        I.origW = 6000;
        I.origH = 4000;
        await window.__app.libOpen(I);
        return { size: dec.size, first, again: [I.origW, I.origH], big: await originalSource(I) };
      } finally {
        RAW.lib = lib;
      }
    });
    check(
      'a RAW of which only the preview can be read has the size of the preview',
      r.size.join() === '300,200' && r.first.slice(1).join() === '300,200,300' && r.again.join() === '300,200' && r.big === null,
      JSON.stringify(r),
    );

    // limits: the page's own modules, handed crafted bytes
    r = await page.evaluate(async () => {
      const out = {},
        { VignetteFormats: V } = await import('/js/formats.js'),
        { embeddedJpegs } = await import('/js/app/raw.js');
      await V.load('tiff', location.origin + '/');
      // a one-strip TIFF whose header declares w x h of 8-bit RGB
      const tiff = (w, h) => {
        const tags = [
            [256, 4, w],
            [257, 4, h],
            [258, 3, 8],
            [259, 3, 1],
            [262, 3, 2],
            [273, 4, 8 + 2 + 9 * 12 + 4 + 6],
            [277, 3, 3],
            [278, 4, h],
            [279, 4, 16],
          ],
          b = new Uint8Array(8 + 2 + tags.length * 12 + 4 + 6 + 16),
          v = new DataView(b.buffer);
        b.set([0x49, 0x49, 42, 0]);
        v.setUint32(4, 8, true);
        v.setUint16(8, tags.length, true);
        tags.forEach(([t, ty, x], i) => {
          const e = 10 + i * 12;
          v.setUint16(e, t, true);
          v.setUint16(e + 2, ty, true);
          v.setUint32(e + 4, 1, true);
          if (ty === 3) v.setUint16(e + 8, x, true);
          else v.setUint32(e + 8, x, true);
        });
        return b.buffer;
      };
      const tryTiff = (w, h) => {
        try {
          const r = V.tiff(tiff(w, h), {});
          return 'decoded ' + r.w + 'x' + r.h;
        } catch (e) {
          return String(e.message);
        }
      };
      out.huge = tryTiff(40000, 40000); // 4.8 GB of RGB
      out.edge = tryTiff(40000, 9000); // 1.08 GB: over the 1 GiB cap
      // a 5 x 5 RGB TIFF in strips of 2 rows (the last strip is 1 row), stored last strip first so that the strips are not
      // read where they lie; fix(offs, cnts) may lie about them, cut drops bytes off the end of the file
      const stripTiff = (fix, cut) => {
        const w = 5,
          h = 5,
          rps = 2,
          ns = Math.ceil(h / rps),
          px = (x, y, c) => (x * 40 + y * 23 + c * 70 + 9) & 255,
          rowB = w * 3,
          tags = [
            [256, 4, 1, w],
            [257, 4, 1, h],
            [258, 3, 1, 8],
            [259, 3, 1, 1],
            [262, 3, 1, 2],
            [273, 4, ns, 0],
            [277, 3, 1, 3],
            [278, 4, 1, rps],
            [279, 4, ns, 0],
          ],
          ifdEnd = 8 + 2 + tags.length * 12 + 4,
          arrOff = ifdEnd,
          arrCnt = ifdEnd + ns * 4,
          dataAt = arrCnt + ns * 4,
          lens = [...Array(ns)].map((_, i) => Math.min(rps, h - i * rps) * rowB),
          offs = [],
          cnts = lens.slice();
        let at = dataAt;
        for (let i = ns - 1; i >= 0; i--) {
          offs[i] = at;
          at += lens[i];
        }
        const b = new Uint8Array(at),
          v = new DataView(b.buffer);
        for (let i = 0; i < ns; i++)
          for (let r = 0; r < lens[i] / rowB; r++)
            for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) b[offs[i] + r * rowB + x * 3 + c] = px(x, i * rps + r, c);
        if (fix) fix(offs, cnts);
        b.set([0x49, 0x49, 42, 0]);
        v.setUint32(4, 8, true);
        v.setUint16(8, tags.length, true);
        tags.forEach(([t, ty, n, x], i) => {
          const e = 10 + i * 12;
          v.setUint16(e, t, true);
          v.setUint16(e + 2, ty, true);
          v.setUint32(e + 4, n, true);
          if (t === 273 || t === 279) v.setUint32(e + 8, t === 273 ? arrOff : arrCnt, true);
          else if (ty === 3) v.setUint16(e + 8, x, true);
          else v.setUint32(e + 8, x, true);
        });
        for (let i = 0; i < ns; i++) {
          v.setUint32(arrOff + i * 4, offs[i], true);
          v.setUint32(arrCnt + i * 4, cnts[i], true);
        }
        let r;
        try {
          r = V.tiff((cut ? b.slice(0, b.length - cut) : b).buffer, {});
        } catch (e) {
          return { error: String(e.message) };
        }
        // per row: 'ok' when every sample matches, 'zero' when all are 0, else 'bad'
        const rows = [];
        for (let y = 0; y < h; y++) {
          let ok = true,
            zero = true;
          for (let x = 0; x < w; x++)
            for (let c = 0; c < 3; c++) {
              const got = r.rgba[(y * r.w8 + x) * 4 + c];
              if (got !== px(x, y, c)) ok = false;
              if (got !== 0) zero = false;
            }
          rows.push(ok ? 'ok' : zero ? 'zero' : 'bad');
        }
        return { w: r.w8, h: r.h8, rows: rows.join(' ') };
      };
      out.strips = stripTiff();
      out.longCount = stripTiff((o, c) => (c[2] = 1e6)); // a byte count past the end of the file
      out.farOffset = stripTiff(o => (o[1] = 1e6)); // the middle strip's offset past the end
      out.truncated = stripTiff(null, 10); // the file ends 10 bytes into the strip stored last (rows 0 and 1)
      // PackBits rows of 15 bytes that pack to exactly 15 bytes (12 literal, then a run of 3), a strip or a tile each:
      // UTIF copies data as long as its target as if it were uncompressed
      const sameLength = tiled => {
        const w = 5,
          h = 3,
          sample = (x, y, c) => (x === 4 ? 200 + y : (x * 40 + y * 23 + c * 70 + 9) & 255),
          tags = [
            [256, 4, 1, w],
            [257, 4, 1, h],
            [258, 3, 1, 8],
            [259, 3, 1, 32773],
            [262, 3, 1, 2],
            ...(tiled ? [] : [[273, 4, h, 0]]),
            [277, 3, 1, 3],
            ...(tiled
              ? []
              : [
                  [278, 4, 1, 1],
                  [279, 4, h, 0],
                ]),
            ...(tiled
              ? [
                  [322, 4, 1, w],
                  [323, 4, 1, 1],
                  [324, 4, h, 0],
                  [325, 4, h, 0],
                ]
              : []),
          ],
          arrOff = 8 + 2 + tags.length * 12 + 4,
          arrCnt = arrOff + h * 4,
          dataAt = arrCnt + h * 4,
          b = new Uint8Array(dataAt + h * 15),
          v = new DataView(b.buffer);
        b.set([0x49, 0x49, 42, 0]);
        v.setUint32(4, 8, true);
        v.setUint16(8, tags.length, true);
        tags.forEach(([t, ty, n, x], i) => {
          const e = 10 + i * 12;
          v.setUint16(e, t, true);
          v.setUint16(e + 2, ty, true);
          v.setUint32(e + 4, n, true);
          v.setUint32(e + 8, t === 273 || t === 324 ? arrOff : t === 279 || t === 325 ? arrCnt : x, true);
        });
        for (let y = 0; y < h; y++) {
          const at = dataAt + y * 15;
          v.setUint32(arrOff + y * 4, at, true);
          v.setUint32(arrCnt + y * 4, 15, true);
          b[at] = 11; // 12 literal bytes
          for (let i = 0; i < 12; i++) b[at + 1 + i] = sample(Math.floor(i / 3), y, i % 3);
          b[at + 13] = 254; // the next byte, 3 times
          b[at + 14] = sample(4, y, 0);
        }
        const r = V.tiff(b.buffer, {});
        let bad = 0;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) if (r.rgba[(y * w + x) * 4 + c] !== sample(x, y, c)) bad++;
        return bad;
      };
      out.sameStrip = sameLength(false);
      out.sameTile = sameLength(true);
      // a gray ICC profile whose 'curv' claims more entries than the profile has bytes
      const icc = n => {
        const b = new Uint8Array(132 + 12 + 12 + 4),
          v = new DataView(b.buffer);
        b.set(
          [...'GRAY'].map(c => c.charCodeAt(0)),
          16,
        );
        b.set(
          [...'XYZ '].map(c => c.charCodeAt(0)),
          20,
        );
        b.set(
          [...'acsp'].map(c => c.charCodeAt(0)),
          36,
        );
        v.setUint32(128, 1);
        b.set(
          [...'kTRC'].map(c => c.charCodeAt(0)),
          132,
        );
        v.setUint32(136, 144);
        v.setUint32(140, 16);
        b.set(
          [...'curv'].map(c => c.charCodeAt(0)),
          144,
        );
        v.setUint32(152, n);
        v.setUint16(156, 65535);
        return b;
      };
      let t0 = performance.now();
      out.lyingCurve = V.icc(icc(0x40000000)) === null;
      out.lyingMs = performance.now() - t0;
      out.goodCurve = V.icc(icc(1)) !== undefined;
      // 400 SOIs and no EOI: the hunt for an end must not start over each time
      const n = 8e6,
        u = new Uint8Array(n);
      for (let i = 0; i < 400; i++) {
        const at = 100 + i * 1000;
        u.set(
          [0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x04, 0, 0x06, 0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0],
          at,
        );
      }
      t0 = performance.now();
      out.none = embeddedJpegs(u).length;
      out.scanMs = performance.now() - t0;
      // and a real one is still found, after a dead start
      const ok = new Uint8Array(4000);
      ok.set(
        [0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x04, 0, 0x06, 0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0],
        0,
      );
      ok.set([0xff, 0xd9], 3000);
      const found = embeddedJpegs(ok);
      out.found = found.length === 1 && found[0].end === 3002 && found[0].w === 1536;
      // a binned HEIF: 100 x 70 asked at 20 px long comes out 5 times smaller, as a size and as a frame
      await V.load('heif', location.origin + '/');
      const hb = await (await fetch('/tests/fixtures/rgb-lossless.heic')).arrayBuffer(),
        h = await V.heif(hb, { long: 20, base: location.origin + '/' });
      out.heif = { w: h.w, h: h.h, bytes: h.rgba.length, size: h.size, binned: h.binned };
      return out;
    });
    // the person is told why, for the reasons written for them, and only those
    const said = await page.evaluate(async () => {
      const a = window.__app,
        say = async (bytes, name, type) => {
          await a.openFiles([new File([new Uint8Array(bytes)], name, { type })]);
          return document.querySelector('#toast, .toast')?.textContent || '';
        };
      return [await say([0x49, 0x49, 43, 0, 8, 0, 0, 0, 16, 0, 0, 0, 0, 0, 0, 0], 'big.tif', 'image/tiff'), await say([1, 2, 3], 'bad.png', 'image/png')];
    });
    check('a file that cannot be decoded says why', said[0].includes('Could not decode big.tif: BigTIFF files are not supported'), said[0]);
    check('a browser error is not shown as the reason', /Could not decode bad\.png$/.test(said[1].trim()), said[1]);
    check('a TIFF declaring 4.8 GB of pixels is refused from its header', /too large/.test(r.huge), r.huge);
    check('a TIFF just over the 1 GiB byte cap is refused, though under 4e8 pixels', /too large/.test(r.edge), r.edge);
    check('a TIFF in strips, the last one short, decodes strip by strip to the right rows', r.strips.rows === 'ok ok ok ok ok', JSON.stringify(r.strips));
    check('a TIFF strip whose byte count runs past the file still decodes', r.longCount.rows === 'ok ok ok ok ok', JSON.stringify(r.longCount));
    check('a TIFF strip that packs to exactly its own length is still unpacked', r.sameStrip === 0, r.sameStrip + ' samples wrong');
    check('a TIFF tile that packs to exactly its own length is still unpacked', r.sameTile === 0, r.sameTile + ' samples wrong');
    check(
      'a TIFF strip whose offset is past the file comes out empty, the rest intact',
      r.farOffset.rows === 'ok ok zero zero ok',
      JSON.stringify(r.farOffset),
    );
    check(
      'a truncated TIFF keeps the rows it has and decodes without an error',
      r.truncated.w === 5 && /^ok \w+ ok ok ok$/.test(r.truncated.rows || '') && r.truncated.rows !== 'ok ok ok ok ok',
      JSON.stringify(r.truncated),
    );
    check('an ICC curve claiming more entries than the profile holds is refused at once', r.lyingCurve && r.lyingMs < 500, r.lyingMs + ' ms');
    check('an ICC curve that fits is still read', r.goodCurve === true);
    check('a file of 400 JPEG starts and no end is scanned in a blink', r.none === 0 && r.scanMs < 500, r.none + ' found, ' + Math.round(r.scanMs) + ' ms');
    check('a JPEG with an end is still found', r.found === true);
    check(
      'a HEIF is binned to the size asked for in the decoder',
      r.heif.binned === 5 && r.heif.w === 20 && r.heif.h === 14 && r.heif.bytes === 20 * 14 * 4 && r.heif.size[0] === 100,
      JSON.stringify(r.heif),
    );
    await uploadChecks(page, gl);
    await limitChecks(page);
    await heifAlphaChecks(page, gl);
    await alphaChecks(page, gl);
    check('no page errors', !errs.length, errs.join(' | '));
  } finally {
    if (browser) await browser.close();
    if (srv) await srv.stop();
    fs.rmSync(PHOTOS, { recursive: true, force: true });
    fs.rmSync(EXPORTS, { recursive: true, force: true });
  }
}
for (const b of which.length ? which : ['chromium', 'firefox']) {
  try {
    await run(b);
  } catch (e) {
    check('suite ran', false, String((e && e.stack) || e));
  }
}
const bad = results.filter(r => !r).length;
console.log(bad ? bad + ' of ' + results.length + ' checks failed' : 'All ' + results.length + ' checks passed');
process.exit(bad ? 1 : 0);
