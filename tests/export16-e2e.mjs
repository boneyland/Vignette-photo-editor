// 16-bit export in the browser: a PNG with depth 16 and a TIFF come out at 16 bits from the float render (not an 8-bit render
// widened), agree with the 8-bit export of the same edit to within its rounding, and the dialog offers them.
// Then the source clean-ups in a full-size export of a photo wider than the working copy: the size of its JPEG blocks, a
// clean-up that fails, and the memory that stripe removal holds.
// usage: node tests/export16-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX= as in agent-e2e)
import zlib from 'node:zlib';
import fs from 'node:fs';
import { startServer, tmpDir } from './serve-helper.mjs';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';
import { iccFaults, profilesIn } from './icc-parse.mjs';

const PORT = +process.env.PORT || 8080,
  ORIGIN = `http://localhost:${PORT}`,
  HEADED = !!process.env.HEADED;
const APP = new URL('..', import.meta.url).pathname;
globalThis.self = globalThis;
for (const f of ['lib/utif/pako_inflate.min.js', 'lib/utif/UTIF.js']) (0, eval)(fs.readFileSync(APP + f, 'utf8'));
const UTIF = globalThis.UTIF;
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
async function until(fn, ms = 15000) {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) {
    v = await fn();
    if (v) return v;
    await sleep(250);
  }
  return v;
}
// a PNG written by js/app/png16.js (filter 1, RGB or RGBA, 16 bits)
function pngSamples(buf) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.length);
  let at = 8,
    w = 0,
    h = 0,
    color = 0;
  const idat = [];
  while (at < buf.length) {
    const n = v.getUint32(at),
      type = String.fromCharCode(...buf.subarray(at + 4, at + 8));
    if (type === 'IHDR') {
      w = v.getUint32(at + 8);
      h = v.getUint32(at + 12);
      color = buf[at + 8 + 9];
      if (buf[at + 8 + 8] !== 16) throw new Error('not 16-bit');
    }
    if (type === 'IDAT') idat.push(buf.subarray(at + 8, at + 8 + n));
    at += 12 + n;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)),
    ch = color === 6 ? 4 : 3,
    bpp = ch * 2,
    rl = w * bpp,
    out = new Uint16Array(w * h * ch);
  for (let y = 0; y < h; y++) {
    const row = raw.subarray(y * (rl + 1) + 1, (y + 1) * (rl + 1));
    for (let i = bpp; i < rl; i++) row[i] = (row[i] + row[i - bpp]) & 255;
    for (let i = 0; i < w * ch; i++) out[y * w * ch + i] = (row[i * 2] << 8) | row[i * 2 + 1];
  }
  return { w, h, ch, px: out };
}
async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-e16-'),
    EXPORTS = tmpDir('vignette-e16-exports-');
  let srv, browser;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    await exposeHooks(page);
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
      // a stand-in for the browser's own WebMCP, to call export_photo in the page
      window.__tools = {};
      Object.defineProperty(navigator, 'modelContext', { value: { registerTool: t => (window.__tools[t.name] = t) }, configurable: true });
    });
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await until(() =>
      page.evaluate(() => {
        const c = window.__vignetteAgent && window.__vignetteAgent.current();
        return !!(c && c.name);
      }),
    );
    const mode = await page.evaluate(() => window.__app.E.mode);
    const exp = opts =>
      page.evaluate(async o => {
        const r = await window.__app.renderExport(Object.assign({ size: { mode: 'long', long: 256 }, layout: 'edit', q: 90, exif: false }, o));
        const u = new Uint8Array(await r.blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < u.length; i += 32768) bin += String.fromCharCode(...u.subarray(i, i + 32768));
        return { b64: btoa(bin), type: r.blob.type, w: r.w, h: r.h, fmt: r.fmt, depth: r.depth || 8 };
      }, opts);
    const r8 = await exp({ fmt: 'png' });
    const p8 = await page.evaluate(async b64 => {
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0)),
        bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' })),
        c = new OffscreenCanvas(bmp.width, bmp.height),
        x = c.getContext('2d');
      x.drawImage(bmp, 0, 0);
      return Array.from(x.getImageData(0, 0, bmp.width, bmp.height).data);
    }, r8.b64);
    const rp = await exp({ fmt: 'png', depth: 16 }),
      rt = await exp({ fmt: 'tif' });
    check(
      'PNG at depth 16 comes out as a 16-bit PNG',
      rp.type === 'image/png' && rp.fmt === 'png' && rp.depth === 16 && rp.w === r8.w && rp.h === r8.h,
      JSON.stringify({ w: rp.w, h: rp.h, d: rp.depth }),
    );
    check('TIFF comes out as .tif', rt.fmt === 'tif' && rt.type === 'image/tiff' && rt.w === r8.w, rt.type);
    const png = pngSamples(new Uint8Array(Buffer.from(rp.b64, 'base64')));
    const tb = Buffer.from(rt.b64, 'base64'),
      ifds = UTIF.decode(tb.buffer.slice(tb.byteOffset, tb.byteOffset + tb.length));
    const tbuf = tb.buffer.slice(tb.byteOffset, tb.byteOffset + tb.length);
    UTIF.decodeImage(tbuf, ifds[0]);
    const tif = new Uint16Array(ifds[0].data.buffer, ifds[0].data.byteOffset, r8.w * r8.h * 3);
    check('the PNG reads back at the export size, RGB', png.w === r8.w && png.h === r8.h && png.ch === 3);
    check('the TIFF reads back at the export size, 16 bits', ifds[0].width === r8.w && ifds[0].height === r8.h && ifds[0].t258[0] === 16);
    for (const [tag, px, ch] of [
      ['PNG', png.px, 3],
      ['TIFF', tif, 3],
    ]) {
      let fine = 0,
        sum = 0,
        max = 0;
      const n = r8.w * r8.h;
      for (let i = 0; i < n; i++)
        for (let c = 0; c < 3; c++) {
          const v = px[i * ch + c];
          if (v % 257) fine++;
          const d = Math.abs(v / 257 - p8[i * 4 + c]);
          sum += d;
          if (d > max) max = d;
        }
      const real = mode === 'gl16' || mode === 'gl8';
      check(
        tag + ': more than 8 bits of tone (not an 8-bit render widened)' + (mode === 'gl8' ? ' [8-bit GL: skipped]' : ''),
        mode === 'gl8' || fine > n * 3 * 0.5,
        fine + ' of ' + n * 3 + ' samples between 8-bit levels',
      );
      check(
        tag + ': agrees with the 8-bit export (mean ≤ 0.6, max ≤ 3 levels of 255)',
        sum / (n * 3) <= 0.6 && max <= 3,
        'mean ' + (sum / (n * 3)).toFixed(3) + ', max ' + max.toFixed(2) + (real ? '' : ''),
      );
    }
    // the sRGB profile: one in each file, and our own reader opens the TIFF to the same pixels with it as without
    for (const [tag, r] of [
      ['PNG', rp],
      ['TIFF', rt],
    ]) {
      const { profiles, faults, order } = profilesIn(new Uint8Array(Buffer.from(r.b64, 'base64')));
      check(tag + ': one sRGB profile, in its place', profiles.length === 1 && !iccFaults(profiles[0]).length && !faults.length, [...order, ...faults].join());
    }
    const back = await page.evaluate(async b64 => {
      const { VignetteFormats } = await import('/js/formats.js'),
        a = Uint8Array.from(atob(b64), c => c.charCodeAt(0)),
        b = a.slice(),
        v = new DataView(b.buffer);
      // the copy's profile tag becomes one that nothing reads
      let hid = 0;
      for (let i = 0, p = v.getUint32(4, true) + 2; i < v.getUint16(v.getUint32(4, true), true); i++, p += 12)
        if (v.getUint16(p, true) === 34675) hid += +(v.setUint16(p, 65000, true) === undefined);
      await VignetteFormats.load('tiff', location.origin + '/');
      const [A, B] = [await VignetteFormats.tiff(a.buffer, { hdr: true }), await VignetteFormats.tiff(b.buffer, { hdr: true })],
        same = (p, q) => p.length === q.length && p.every((x, i) => x === q[i]);
      return { hid, rgba: same(A.rgba, B.rgba), lin: !!A.lin && same(A.lin, B.lin), profile: A.profile || '' };
    }, rt.b64);
    check('the TIFF opened again: the same 8-bit and float pixels as without the profile', back.hid === 1 && back.rgba && back.lin, JSON.stringify(back));
    // and through the editor: opened as a photo and exported again, with nothing edited
    const again = await page.evaluate(async b64 => {
      const a = window.__app;
      await a.openFiles([new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 'again.tif', { type: 'image/tiff' })]);
      for (let i = 0; i < 100 && !(a.S.cur && a.S.cur.name === 'again' && a.S.cur.src); i++) await new Promise(r => setTimeout(r, 200));
      await a.idle();
      return { name: a.S.cur.name, said: [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ') };
    }, rt.b64);
    const rr = await exp({ fmt: 'tif' }),
      rb = Buffer.from(rr.b64, 'base64'),
      rbuf = rb.buffer.slice(rb.byteOffset, rb.byteOffset + rb.length),
      rifd = UTIF.decode(rbuf);
    UTIF.decodeImage(rbuf, rifd[0]);
    const twice = new Uint16Array(rifd[0].data.buffer, rifd[0].data.byteOffset, rifd[0].data.length >> 1);
    let far = twice.length === tif.length ? 0 : Infinity,
      total = 0;
    for (let i = 0; i < tif.length; i++) {
      const d = Math.abs(twice[i] - tif[i]) / 257;
      total += d;
      if (d > far) far = d;
    }
    check(
      'the TIFF opened and exported again: no colour conversion, within 1 level of 255',
      again.name === 'again' && !/colour profile/.test(again.said) && far <= 1,
      'max ' + far.toFixed(3) + ', mean ' + (total / tif.length).toFixed(4),
    );
    // a transparent picture (alpha 0 to 1 across, one colour) as a 16-bit TIFF keeps its alpha, with straight colours; put on
    // white it matches the 8-bit JPEG: the pipeline's colours are matted on black, so they are divided back once, not twice
    const soft = await page.evaluate(async () => {
      const c = new OffscreenCanvas(256, 64),
        x = c.getContext('2d'),
        im = x.createImageData(256, 64);
      for (let i = 0; i < 256 * 64; i++) im.data.set([200, 100, 50, Math.round(((i % 256) / 255) * 255)], i * 4);
      x.putImageData(im, 0, 0);
      await window.__app.openFiles([new File([await c.convertToBlob({ type: 'image/png' })], 'soft.png', { type: 'image/png' })]);
      for (let i = 0; i < 100; i++) {
        const s = window.__app.S.cur;
        if (s && s.name === 'soft' && s.src) {
          await window.__app.idle();
          return true;
        }
        await new Promise(r => setTimeout(r, 200));
      }
      return false;
    });
    check('a transparent PNG opens', soft, '');
    if (soft) {
      const rj = await exp({ fmt: 'jpg', q: 100 }),
        rs = await exp({ fmt: 'tif' });
      const jp = await page.evaluate(async b64 => {
        const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], { type: 'image/jpeg' })),
          c = new OffscreenCanvas(bmp.width, bmp.height),
          x = c.getContext('2d');
        x.drawImage(bmp, 0, 0);
        return { w: bmp.width, d: Array.from(x.getImageData(0, bmp.height >> 1, bmp.width, 1).data) };
      }, rj.b64);
      const sb = Buffer.from(rs.b64, 'base64'),
        sbuf = sb.buffer.slice(sb.byteOffset, sb.byteOffset + sb.length),
        sifd = UTIF.decode(sbuf);
      UTIF.decodeImage(sbuf, sifd[0]);
      const sw = sifd[0].width,
        sch = sifd[0].data.length / (sw * sifd[0].height * 2),
        st = new Uint16Array(sifd[0].data.buffer, sifd[0].data.byteOffset, sw * sifd[0].height * sch),
        row = (sifd[0].height >> 1) * sw;
      let worst = 0,
        off = 0;
      const seen = [];
      for (const xx of [64, 128, 192]) {
        if (xx >= sw || jp.w !== sw || sch !== 4) continue;
        const v = st[(row + xx) * sch + 3] / 65535;
        off = Math.max(off, Math.abs(v * 255 - xx));
        for (let c = 0; c < 3; c++) {
          const u = st[(row + xx) * sch + c] / 257;
          off = Math.max(off, Math.abs(u - [200, 100, 50][c]));
          const d = Math.abs(u * v + 255 * (1 - v) - jp.d[xx * 4 + c]);
          if (d > worst) worst = d;
        }
        seen.push([st[(row + xx) * sch] >> 8, st[(row + xx) * sch + 3] >> 8, jp.d[xx * 4]]);
      }
      check(
        'a transparent picture: the 16-bit TIFF keeps straight colours and alpha',
        seen.length === 3 && sifd[0].t338 && sifd[0].t338[0] === 2 && off <= 4,
        'worst ' + off.toFixed(1) + ' (red, alpha, jpeg red) ' + JSON.stringify(seen),
      );
      check(
        'a transparent picture: the 16-bit TIFF put on white matches the 8-bit JPEG within 4 levels',
        seen.length === 3 && worst <= 4,
        'worst ' + worst.toFixed(1),
      );
    }
    // the dialog: TIFF in the format list, Bit depth row for PNG only
    const dlg = await page.evaluate(async () => {
      window.__app.openExport();
      await new Promise(r => setTimeout(r, 200));
      const more = document.getElementById('exp-more');
      more.open = true;
      const btn = t => [...more.querySelectorAll('.seg button')].find(b => b.textContent === t);
      const out = { tiff: !!btn('TIFF') };
      btn('PNG').click();
      out.depthPng = getComputedStyle(document.getElementById('exp-depth').parentElement).display !== 'none';
      btn('16-bit').click();
      out.dims = document.getElementById('exp-dims').textContent;
      btn('TIFF').click();
      out.depthTif = getComputedStyle(document.getElementById('exp-depth').parentElement).display !== 'none';
      btn('JPEG').click();
      document.querySelector('.dlg .btn')?.click();
      return out;
    });
    check('the dialog offers TIFF, and Bit depth for PNG only', dlg.tiff && dlg.depthPng && !dlg.depthTif, JSON.stringify(dlg));
    // the source clean-ups in a full-size export of a photo wider than the working copy: 8 px blocks 5 levels apart, 4800 x 64.
    // Its JPEG clean-up has to go by the original's own blocks, and a clean-up that fails is reported, but loses no export
    const wide = await page.evaluate(async () => {
      const a = window.__app,
        cv = new OffscreenCanvas(4800, 64),
        x = cv.getContext('2d');
      for (let i = 0; i < 600; i++) {
        x.fillStyle = i & 1 ? 'rgb(125,125,125)' : 'rgb(120,120,120)';
        x.fillRect(i * 8, 0, 8, 64);
      }
      await a.openFiles([new File([await cv.convertToBlob({ type: 'image/png' })], 'blocks.png', { type: 'image/png' })]);
      for (let i = 0; i < 100 && !(a.S.cur.name === 'blocks' && a.S.cur.src); i++) await new Promise(r => setTimeout(r, 200));
      await a.idle();
      const step = async () => {
        const r = await a.renderExport({ fmt: 'png', size: { mode: 'full' }, layout: 'edit' }),
          bmp = await createImageBitmap(r.blob),
          c = new OffscreenCanvas(bmp.width, 1),
          y = c.getContext('2d');
        y.drawImage(bmp, 0, -32);
        const d = y.getImageData(0, 0, bmp.width, 1).data;
        let s = 0,
          n = 0;
        for (let i = 8; i < bmp.width; i += 8, n++) s += Math.abs(d[i * 4] - d[i * 4 - 4]);
        return { w: r.w, step: +(s / n).toFixed(2) };
      };
      const off = await step();
      a.set('deblock', 100);
      await a.idle();
      const on = await step();
      a.set('deblock', 0);
      await a.idle();
      return { name: a.S.cur.name, work: a.S.cur.w, off, on };
    });
    check(
      'JPEG clean-up of a photo wider than the working copy evens out the blocks of the original in a full-size export',
      wide.name === 'blocks' && wide.work === 4096 && wide.off.w === 4800 && wide.off.step === 5 && wide.on.step < 1.5,
      JSON.stringify(wide),
    );
    const failed = await page.evaluate(async () => {
      const a = window.__app,
        { E } = a,
        { exportZip } = await import('/js/app/export.js'),
        { selectionToLayer } = await import('/js/ui/layers-panel.js'),
        read = E.readSource,
        bitmap = window.createImageBitmap,
        full = { size: { mode: 'full' }, layout: 'edit' },
        flags = r => [r.w, r.blob.size > 0, !!r.uncleaned, !!r.fromCopy].join(),
        tool = async () => JSON.parse((await window.__tools.export_photo.execute({ name: 'blocks' })).content[0].text),
        out = {};
      out.unasked = flags(await a.renderExport({ fmt: 'png', ...full }));
      a.set('impulse', 50);
      await a.idle();
      out.done = flags(await a.renderExport({ fmt: 'png', ...full }));
      // the clean-up of the original fails: reading it back does
      E.readSource = (src, w, h) => {
        if (w > 4096) throw new Error('test: out of memory');
        return read(src, w, h);
      };
      try {
        out.png = flags(await a.renderExport({ fmt: 'png', ...full }));
        // it could be made again once the tiles are being drawn: none may ask, or it would differ from those before it
        let asked = 0;
        E.readSource = (src, w, h) => {
          if (w > 4096 && ++asked <= 4) throw new Error('test: out of memory');
          return read(src, w, h);
        };
        out.late = [flags(await a.renderExport({ fmt: 'png', ...full })), asked];
        E.readSource = (src, w, h) => {
          if (w > 4096) throw new Error('test: out of memory');
          return read(src, w, h);
        };
        out.deep = flags(await a.renderExport({ fmt: 'png', depth: 16, ...full }));
        out.tool = (await tool()).note;
        out.zip = await exportZip([{ img: a.S.cur, render: (img, P) => a.renderExport({ img, P, fmt: 'png', ...full }) }], {
          zipName: () => 'x.zip',
          send: async () => ({}),
          made: () => 'Exported.',
        });
        // the dialog, which shows what the export said beside the picture when there is no downloads service
        const { downloads } = a.S;
        a.S.downloads = null;
        a.openExport();
        const msg = () => document.querySelector('.expbox').textContent;
        document.querySelector('.expbox .btn.pri.big').click();
        for (let i = 0; i < 100 && !/Rendered\.|failed/.test(msg()); i++) await new Promise(r => setTimeout(r, 100));
        out.dialog = /clean-up failed: exported without it/.test(msg());
        a.S.downloads = downloads;
        document.querySelector('.expbox [aria-label="Close"]').click();
        // Copy to layer, which cuts the piece from the original too
        a.addMask('radial');
        await a.idle();
        out.layer = !!(await selectionToLayer(0)).layer;
        out.toast = document.getElementById('toast').textContent;
        // and with an original that cannot be read either: both are said
        a.set('impulse', 60);
        await a.idle();
        E.readSource = () => {
          throw new Error('test: out of memory');
        };
        a.set('impulse', 70);
        window.createImageBitmap = () => Promise.reject(new Error('test: not a picture'));
        out.both = (await tool()).note;
      } finally {
        E.readSource = read;
        window.createImageBitmap = bitmap;
      }
      return out;
    });
    check(
      'a full-size export with its clean-up done, or none asked for, has nothing to report',
      failed.unasked === '4800,true,false,false' && failed.done === failed.unasked,
      JSON.stringify([failed.unasked, failed.done]),
    );
    check(
      'a clean-up that fails: the export succeeds and says so, at 8 and 16 bits',
      failed.png === '4800,true,true,false' && failed.deep === failed.png,
      JSON.stringify([failed.png, failed.deep]),
    );
    check(
      'and no tile asks for the clean-up again, which would leave tiles with it beside tiles without',
      failed.late[0] === failed.png && failed.late[1] === 4,
      JSON.stringify(failed.late),
    );
    check(
      'export_photo says so in its note, beside the one about an original that cannot be read',
      /clean-up failed/.test(failed.tool) && !/original/.test(failed.tool) && /original could not be read.*; .*clean-up failed/.test(failed.both),
      JSON.stringify([failed.tool, failed.both]),
    );
    check(
      'and so do a zip export and the Export dialog',
      /clean-up, which failed: blocks/.test(failed.zip.bad) && failed.dialog,
      JSON.stringify([failed.zip.bad, failed.dialog]),
    );
    check('Copy to layer makes the layer without it and says so', failed.layer && /clean-up failed/.test(failed.toast), failed.toast);
    // stripe removal: six passes over the source, with two targets of its size at most, and the source left alone
    const held = await page.evaluate(() => {
      const { E, S } = window.__app,
        { gl } = E,
        { src } = S.cur,
        make = gl.texImage2D,
        drop = gl.deleteTexture,
        live = new Set();
      if (!E.float) return null;
      let most = 0,
        freed = false;
      gl.texImage2D = function (...a) {
        make.apply(gl, a);
        if (a[2] === gl.RGBA16F && a[3] === src.w && a[4] === src.h) live.add(gl.getParameter(gl.TEXTURE_BINDING_2D));
        most = Math.max(most, live.size);
      };
      gl.deleteTexture = t => {
        if (t === src.tex) freed = true;
        live.delete(t);
        drop.call(gl, t);
      };
      let out;
      try {
        out = E.destripe(src, { T: 0.03, rows: true, cols: true });
      } finally {
        delete gl.texImage2D;
        delete gl.deleteTexture;
      }
      const left = live.size,
        own = live.has(out.tex);
      E.freeTex(out.tex);
      return { most, left, own, freed, error: gl.getError() };
    });
    check(
      'stripe removal holds two full-size targets at most, and leaves only its result' + (held ? '' : ' [no float targets: skipped]'),
      !held || (held.most === 2 && held.left === 1 && held.own && !held.freed && !held.error),
      JSON.stringify(held),
    );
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
console.log(bad ? bad + ' FAILED' : 'all passed');
process.exit(bad ? 1 : 0);
