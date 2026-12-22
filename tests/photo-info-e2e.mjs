// Photo info: format and extension, original size with megapixels and bytes on disk, cropped, export (with its cap and an
// estimated file size), working size only when smaller, print size at 300 dpi, stored DPI, bit depth and size in memory.
// Also export metadata, the sRGB profile, size limits and the export dialogs' messages (story, carousel, format fallback).
// usage: node tests/photo-info-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX= as in agent-e2e)
import { spawnSync } from 'node:child_process';
import { startServer, tmpDir } from './serve-helper.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';
import { iccFaults, profilesIn } from './icc-parse.mjs';

globalThis.self = globalThis;
for (const f of ['lib/utif/pako_inflate.min.js', 'lib/utif/UTIF.js']) (0, eval)(fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8'));
const UTIF = /** @type {any} */ (globalThis).UTIF;

const PORT = +process.env.PORT || 8080,
  ORIGIN = `http://localhost:${PORT}`,
  HEADED = !!process.env.HEADED;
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

// tiny headers, enough for fileFacts: a JPEG with JFIF density 300 dpi and a 3-channel 8-bit SOF0, a 16-bit RGBA PNG at 2835 px/m
const JPEG = [
  0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, 1, 44, 1, 44, 0, 0, 0xff, 0xc0, 0, 17, 8, 0, 4, 0, 6, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11,
  1, 0xff, 0xd9,
];
const PNG = [
  0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 6, 0, 0, 0, 4, 16, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 9, 0x70, 0x48, 0x59,
  0x73, 0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1, 0, 0, 0, 0,
];

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-info-'),
    EXPORTS = tmpDir('vignette-info-exports-');
  let srv;
  let browser;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 8).join(' < ')));
    await exposeHooks(page);
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
    }); // also runs on about:blank, where Firefox refuses storage
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await until(() =>
      page.evaluate(() => {
        const c = window.__vignetteAgent && window.__vignetteAgent.current();
        return !!(c && c.name);
      }),
    );
    const info = () =>
      page.evaluate(async () => {
        await window.__app.openInfo();
        const d = [...document.querySelectorAll('.dlg .kv')].pop();
        const o = {};
        if (d) {
          const c = [...d.children];
          for (let i = 0; i + 1 < c.length; i += 2) o[c[i].textContent] = c[i + 1].textContent;
        }
        document.querySelector('.dlg button')?.click();
        return o;
      });

    // file headers
    const facts = await page.evaluate(
      async ([J, Pn]) => {
        const a = window.__app;
        return {
          jpg: await a.fileFacts(new Blob([new Uint8Array(J)]), 'x.JPG'),
          png: await a.fileFacts(new Blob([new Uint8Array(Pn)]), 'y.png'),
          tif: await a.fileFacts(await (await fetch('/tests/fixtures/rgb16-le.tif')).blob(), 'rgb16-le.tif'),
          raw: await a.fileFacts(new Blob([new Uint8Array([0x49, 0x49, 42, 0])]), 'IMG_1.CR2'),
          none: await a.fileFacts(new Blob([new Uint8Array(J)]), ''),
        };
      },
      [JPEG, PNG],
    );
    check(
      'a JPEG: format, extension, bits, channels and its JFIF DPI',
      facts.jpg.fmt === 'JPEG' && facts.jpg.ext === 'jpg' && facts.jpg.bits === 8 && facts.jpg.ch === 3 && facts.jpg.dpi === 300,
      JSON.stringify(facts.jpg),
    );
    check(
      'a PNG: 16-bit RGBA, pHYs read as 72 dpi',
      facts.png.fmt === 'PNG' && facts.png.bits === 16 && facts.png.ch === 4 && Math.abs(facts.png.dpi - 72) < 0.1,
      JSON.stringify(facts.png),
    );
    check('a TIFF: 16-bit, 3 channels', facts.tif.fmt === 'TIFF' && facts.tif.bits === 16 && facts.tif.ch === 3, JSON.stringify(facts.tif));
    check('a camera RAW is named by its extension', /^CR2 \(camera RAW\)$/.test(facts.raw.fmt), JSON.stringify(facts.raw));
    check('no file name: the format comes from the bytes', facts.none.fmt === 'JPEG' && facts.none.ext === '', JSON.stringify(facts.none));

    // the sample that opens with the page
    let o = await info();
    const cur = await page.evaluate(() => {
      const c = window.__app.S.cur;
      return { kind: c.kind, w: c.w, h: c.h, ow: c.origW, oh: c.origH };
    });
    console.log('  [' + name + '] ' + JSON.stringify(cur));
    console.log('  ' + JSON.stringify(o));
    if (cur.kind === 'sample') {
      check('Format shows the extension', /^JPEG \(\.jpg\)$/.test(o['Format'] || ''), o['Format']);
      check(
        'Original has megapixels and the size on disk',
        new RegExp('^' + cur.ow + ' × ' + cur.oh + ' px, [\\d.]+ MP, [\\d.]+ [KM]B on disk$').test(o['Original'] || ''),
        o['Original'],
      );
      check(
        'Working size only when smaller than the original',
        cur.w < cur.ow ? /^\d+ × \d+ px \(/.test(o['Working size'] || '') : !('Working size' in o),
        o['Working size'],
      );
    }
    check('Cropped with megapixels', /^\d+ × \d+ px, [\d.]+ MP$/.test(o['Cropped'] || ''), o['Cropped']);
    check('Export size with an estimated file size', /^\d+ × \d+ px (JPEG|PNG|WebP), about [\d.]+ [KM]B/.test(o['Export size'] || ''), o['Export size']);
    check('Print size at 300 dpi in inches and cm', /^[\d.]+ × [\d.]+ in \([\d.]+ × [\d.]+ cm\) at 300 dpi$/.test(o['Print size'] || ''), o['Print size']);
    check('Bit depth', /^8-bit/.test(o['Bit depth'] || ''), o['Bit depth']);
    if (cur.kind === 'sample')
      check('In memory is w × h × 3 × 1', (o['In memory'] || '').includes('(' + cur.ow + ' × ' + cur.oh + ' × 3 channels × 1 byte)'), o['In memory']);

    // the cropped and print sizes follow a crop
    await page.evaluate(() => {
      window.__app.P.geo.crop = [0.25, 0.25, 0.5, 0.5];
    });
    o = await info();
    const full = await page.evaluate(() => {
      const c = window.__app.S.cur;
      return [c.origW, c.origH];
    });
    const [cw, ch] = (o['Cropped'] || '').match(/\d+/g).map(Number);
    check('Cropped follows the crop, at full resolution', Math.abs(cw - full[0] / 2) <= 2 && Math.abs(ch - full[1] / 2) <= 2, o['Cropped']);
    check('Print size follows the crop', (o['Print size'] || '').startsWith((cw / 300).toFixed(1) + ' × ' + (ch / 300).toFixed(1) + ' in'), o['Print size']);

    // the export dialog: the own-size tile is Custom, its size line follows the size setting, and Photo info agrees
    await page.evaluate(() => window.__app.openExport());
    await page.click('#exp-t-file');
    await page.evaluate(() => {
      document.querySelector('#exp-more').open = true;
    });
    await page.click('#exp-more .seg button:has-text("Long edge")');
    await page.evaluate(() => {
      const i = document.querySelector('#exp-more input[aria-label="Long edge in pixels"]');
      i.value = '500';
      i.dispatchEvent(new Event('input'));
    }); // Firefox's fill appends to a number input
    const tile = await page.evaluate(() => [
      document.querySelector('#exp-t-file b').textContent,
      document.querySelector('#exp-t-file .num').textContent,
      document.querySelector('#exp-dims').textContent,
    ]);
    check(
      'the tile is called Custom and shows the size the settings give',
      tile[0] === 'Custom' && /^\d+ × 500$|^500 × \d+$/.test(tile[1]) && tile[2].startsWith(tile[1]),
      JSON.stringify(tile),
    );
    await page.evaluate(() => document.querySelector('.dlg button').click());
    o = await info();
    check('Photo info shows the capped export size', (o['Export size'] || '').startsWith(tile[1] + ' px'), o['Export size']);
    // export metadata in every format: Keep writes the camera fields and the copyright, Strip only the copyright
    // exiftool and webpinfo: CI installs them and fails without; locally a missing one skips its checks, loudly
    const exiftool = spawnSync('exiftool', ['-ver']).status === 0,
      webpinfo = spawnSync('webpinfo', ['-version']).status === 0;
    for (const [tool, have] of [
      ['exiftool', exiftool],
      ['webpinfo', webpinfo],
    ]) {
      if (process.env.CI) check(tool + ' is installed (CI must run the export-metadata checks)', have);
      else if (!have) console.log('SKIP ' + tool + ' not found: its export-metadata checks do not run');
    }
    for (const fmt of ['jpg', 'png', 'webp', 'tif'])
      for (const camera of [true, false]) {
        const r = await page.evaluate(
          async ([fmt, camera]) => {
            const a = window.__app;
            a.S.cur.exif = { make: 'TestCam', model: 'X1', iso: 400, lens: 'Lens 35' };
            const o = await a.renderExport({
              fmt,
              q: 90,
              size: { mode: 'long', long: 240 },
              layout: 'edit',
              exif: camera,
              copyright: '© Test Person',
              artist: 'Test Person',
            });
            const u = new Uint8Array(await o.blob.arrayBuffer());
            let ok = fmt === 'tif'; // no browser decodes a TIFF: read back in node below
            try {
              if (fmt !== 'tif') {
                const b = await createImageBitmap(o.blob);
                ok = b.width === o.w && b.height === o.h;
              }
            } catch (e) {}
            let bin = '';
            for (let i = 0; i < u.length; i += 32768) bin += String.fromCharCode(...u.subarray(i, i + 32768));
            return { b64: btoa(bin), type: o.blob.type, decodes: ok, w: o.w, h: o.h };
          },
          [fmt, camera],
        );
        const buf = Buffer.from(r.b64, 'base64'),
          str = buf.toString('latin1'),
          tag = fmt + (camera ? ' Keep' : ' Strip');
        if (fmt === 'tif') {
          const ifd = UTIF.decode(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length))[0];
          r.decodes = !!ifd && ifd.t256[0] === r.w && ifd.t257[0] === r.h && ifd.t258[0] === 16;
        }
        check(
          tag + ': still decodes at its size',
          r.decodes && r.type === 'image/' + ({ jpg: 'jpeg', tif: 'tiff' }[fmt] || fmt),
          JSON.stringify({ type: r.type, w: r.w, h: r.h }),
        );
        check(
          tag + ': ' + (camera ? 'camera fields and copyright' : 'copyright, no camera fields'),
          str.includes('Test Person') && str.includes('TestCam') === camera && str.includes('Lens 35') === camera,
        );
        const found = profilesIn(buf);
        check(
          tag + ': one sRGB profile, in its place',
          found.profiles.length === 1 && !iccFaults(found.profiles[0]).length && !found.faults.length,
          [found.order.join(), ...found.faults, ...found.profiles.flatMap(iccFaults)].join('; '),
        );
        if (exiftool) {
          const f = path.join(PHOTOS, 'meta.' + fmt);
          fs.writeFileSync(f, buf);
          const j = JSON.parse(
            spawnSync('exiftool', ['-j', '-warning', '-error', '-Copyright', '-Artist', '-Model', '-ISO', '-ProfileDescription', f]).stdout.toString(),
          )[0];
          if (fmt === 'webp' && webpinfo) {
            const w = spawnSync('webpinfo', [f]);
            check(
              tag + ': webpinfo finds a valid container',
              w.status === 0 && /EXIF/.test(w.stdout.toString()),
              w.stdout.toString().split('\n').slice(-3).join(' '),
            );
          }
          check(
            tag + ': exiftool reads it',
            j.Copyright === '© Test Person' &&
              (j.Model === 'X1') === camera &&
              (j.ISO === 400) === camera &&
              j.ProfileDescription === 'sRGB' &&
              !j.Error &&
              !j.Warning,
            JSON.stringify(j),
          );
        }
      }
    // the other layouts and destinations carry one too
    for (const o of [{ layout: 'pair' }, { layout: 'split', fmt: 'png' }, { target: 'post' }, { target: 'story', fmt: 'webp' }, { fmt: 'png', depth: 16 }]) {
      const bytes = await page.evaluate(
        async o => [
          ...new Uint8Array(
            await (
              await window.__app.renderExport({ fmt: 'jpg', q: 90, size: { mode: 'long', long: 240 }, layout: 'edit', exif: false, ...o })
            ).blob.arrayBuffer(),
          ),
        ],
        o,
      );
      const { profiles, faults, order } = profilesIn(Uint8Array.from(bytes));
      check('one sRGB profile: ' + JSON.stringify(o), profiles.length === 1 && !iccFaults(profiles[0]).length && !faults.length, [...order, ...faults].join());
    }
    // the tagged file shows the same pixels as the browser's own file of the same canvas, and as the canvas where nothing is lost
    for (const fmt of ['jpg', 'png', 'webp']) {
      const d = await page.evaluate(async fmt => {
        const type = 'image/' + (fmt === 'jpg' ? 'jpeg' : fmt),
          r = await window.__app.renderExport({ fmt, q: 90, size: { mode: 'long', long: 240 }, layout: 'edit', keepCanvas: true }),
          plain = await new Promise(res => r.canvas.toBlob(res, type, fmt === 'png' ? undefined : 0.9)),
          px = async src => {
            const b = src instanceof Blob ? await createImageBitmap(src) : src,
              c = new OffscreenCanvas(b.width, b.height),
              x = c.getContext('2d');
            x.drawImage(b, 0, 0);
            return x.getImageData(0, 0, b.width, b.height).data;
          },
          off = (a, b) => (a.length === b.length ? a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0) : 999),
          got = await px(r.blob);
        return { type: plain.type === type && r.blob.type === type, own: off(got, await px(plain)), canvas: off(got, await px(r.canvas)) };
      }, fmt);
      check(fmt + ': the profile leaves the pixels as they were', d.type && d.own === 0 && (fmt !== 'png' || d.canvas === 0), JSON.stringify(d));
    }
    // an export that passes no metadata options (the agent, the library zip, a batch) follows the saved Export settings, and the size limit holds
    const saved = await page.evaluate(async () => {
      const { store } = await import('/js/core/state.js'),
        X = await import('/js/app/export.js'),
        a = window.__app,
        text = async b => {
          const u = new Uint8Array(await b.arrayBuffer());
          let s = '';
          for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
          return s;
        },
        before = store.get('export2', null),
        out = {};
      a.S.cur.exif = { make: 'TestCam', model: 'X1', iso: 400, lens: 'Lens 35' };
      store.set('export2', { exif: false, copyright: 'Saved Owner', artist: '' });
      const base = { fmt: 'jpg', q: 90, size: { mode: 'long', long: 240 }, layout: 'edit' };
      const r1 = await a.renderExport(base);
      out.strip = await text(r1.blob);
      out.keep = await text((await a.renderExport(Object.assign({ exif: true }, base))).blob); // an explicit value wins
      // a size limit far below what the search reaches: the file, EXIF included, still fits
      const cap = 8000,
        r2 = await a.renderExport({ fmt: 'jpg', q: 95, size: { mode: 'long', long: 1000 }, layout: 'edit', maxBytes: cap });
      out.cap = { size: r2.blob.size, cap, w: r2.w, type: r2.blob.type };
      out.exif = (await text(r2.blob)).includes('Saved Owner');
      out.honoured = [
        X.capHonoured({ fmt: 'jpg' }),
        X.capHonoured({ fmt: 'webp' }),
        X.capHonoured({ fmt: 'png' }),
        X.capHonoured({ fmt: 'png', depth: 16 }),
        X.capHonoured({ fmt: 'tif' }),
      ];
      out.base = [X.safeBase('Café 東京.jpg'), X.safeBase('***'), X.safeBase(''), X.exportName('{name}', { w: 1, h: 1, fmt: 'jpg' }, { name: 'Café 東京' })];
      if (before) store.set('export2', before);
      else store.del('export2');
      return out;
    });
    check('no options: Strip from the saved settings leaves out the camera', !saved.strip.includes('TestCam') && !saved.strip.includes('Lens 35'));
    check('no options: the saved copyright is written', saved.strip.includes('Saved Owner'));
    check('an explicit exif:true overrides the saved Strip', saved.keep.includes('TestCam') && saved.keep.includes('Saved Owner'));
    check(
      'a File size limit below what bisection reaches still holds, EXIF and profile included',
      saved.cap.type === 'image/jpeg' && saved.cap.size <= saved.cap.cap && saved.exif,
      JSON.stringify(saved.cap),
    );
    check('the size limit applies to JPEG and WebP only', JSON.stringify(saved.honoured) === '[true,true,false,false,false]', JSON.stringify(saved.honoured));
    check(
      'file names keep letters of any script, and {name} uses the photo given',
      saved.base[0] === 'café-東京jpg' && saved.base[1] === 'photo' && saved.base[2] === 'photo' && saved.base[3] === 'café-東京.jpg',
      JSON.stringify(saved.base),
    );
    // a 16-bit TIFF, opened as a file
    await page.evaluate(async () => {
      const b = await (await fetch('/tests/fixtures/rgb16-le.tif')).blob();
      await window.__app.openFiles([new File([b], 'rgb16-le.tif', { type: 'image/tiff' })]);
    });
    const opened = await until(
      () =>
        page.evaluate(() => {
          const c = window.__app.S.cur;
          return !!(c && c.name === 'rgb16-le' && c.src && c.lib);
        }),
      30000,
    );
    check(
      'the TIFF opens',
      opened,
      await page.evaluate(() => {
        const c = window.__app.S.cur;
        return (c && c.name) + '; ' + [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ');
      }),
    );
    o = await info();
    console.log('  ' + JSON.stringify(o));
    const float = await page.evaluate(() => !!(window.__app.S.cur.src && window.__app.S.cur.src.hdr));
    check('the TIFF: format and extension', o['Format'] === 'TIFF (.tif)', o['Format']);
    check(
      'the TIFF: 16-bit' + (float ? ', edited in float' : ''),
      o['Bit depth'] === '16-bit, ' + (float ? 'edited in float' : 'edited as 8-bit'),
      o['Bit depth'],
    );
    check('the TIFF: two bytes a channel in memory', /× 3 channels × 2 bytes\)$/.test(o['In memory'] || ''), o['In memory']);
    check('the TIFF: bytes on disk', /[\d.]+ [KM]B on disk$/.test(o['Original'] || ''), o['Original']);
    // a size limit that shrinks the picture: the result, the {w}x{h} name and the EXIF carry the size in the file
    const shrunk = await page.evaluate(async () => {
      const X = await import('/js/app/export.js'),
        o = await window.__app.renderExport({ fmt: 'jpg', q: 90, size: { mode: 'long', long: 1000 }, layout: 'edit', maxBytes: 3000 }),
        bm = await createImageBitmap(o.blob),
        u = new Uint8Array(await o.blob.arrayBuffer()),
        v = new DataView(u.buffer),
        // a one-value LONG tag in our little-endian EXIF
        tag = id => {
          const want = [id & 255, id >> 8, 4, 0, 1, 0, 0, 0];
          const at = u.findIndex((_, i) => want.every((x, k) => u[i + k] === x));
          return at < 0 ? null : v.getUint32(at + 8, true);
        };
      return {
        size: o.blob.size,
        w: o.w,
        h: o.h,
        real: [bm.width, bm.height],
        exif: [tag(0xa002), tag(0xa003)],
        name: X.exportName('{w}x{h}', o, { name: 'a' }),
      };
    });
    check(
      'a shrunk export reports, names and tags its real size',
      shrunk.size <= 3000 &&
        Math.max(shrunk.w, shrunk.h) < 1000 &&
        shrunk.real.join() === shrunk.w + ',' + shrunk.h &&
        shrunk.exif.join() === shrunk.real.join() &&
        shrunk.name === shrunk.w + 'x' + shrunk.h + '.jpg',
      JSON.stringify(shrunk),
    );
    // a story from several photos carries the saved copyright, and no camera fields
    await page.evaluate(async () => {
      const { store } = await import('/js/core/state.js'),
        a = window.__app;
      a.S.cur.exif = { make: 'TestCam', model: 'X1' };
      store.set('export2', { exif: true, copyright: 'Story Owner', artist: 'Story Owner' });
      await a.openStory();
    });
    await until(() => page.evaluate(() => / photos$/.test(document.querySelector('#story-go').parentElement.querySelector('.msg').textContent)), 60000); // the preview is done
    await page.click('#story-go');
    const link = '.story a[download$="-story.jpg"]';
    await page.waitForSelector(link, { timeout: 60000 });
    const story = await page.evaluate(async sel => new TextDecoder('latin1').decode(await (await fetch(document.querySelector(sel).href)).arrayBuffer()), link);
    check('a story has the saved copyright and no camera fields', story.includes('Story Owner') && !story.includes('TestCam'));
    check('a story has one profile', story.split('ICC_PROFILE\0').length === 2);
    await page.evaluate(() => document.querySelector('.dlg button').click());

    // the carousel: a failed render is reported and the button works again
    await page.evaluate(() => window.__app.openCarousel());
    await until(() => page.evaluate(() => / slides, /.test(document.querySelector('#car-go').parentElement.querySelector('.msg').textContent)), 60000); // the preview is done
    await page.evaluate(() => {
      const p = HTMLCanvasElement.prototype,
        real = p.toBlob;
      p.toBlob = () => {
        p.toBlob = real;
        throw new Error('test: no blob');
      };
    });
    await page.click('#car-go');
    const car = await until(
      () =>
        page.evaluate(() => {
          const g = document.querySelector('#car-go'),
            m = g.parentElement.querySelector('.msg').textContent;
          return !g.disabled && /^Export failed/.test(m) && m;
        }),
      30000,
    );
    check('a failed carousel export says so and enables its button', !!car, String(car));
    await page.evaluate(() => document.querySelector('.dlg button').click());

    // the Export dialog's frame note follows the format and layout, not a bit depth left over from PNG
    const press = label => page.click(`#exp-more .seg button:text-is("${label}")`),
      dimsText = () => page.evaluate(() => document.querySelector('#exp-dims').textContent),
      openCustom = async () => {
        await page.evaluate(() => window.__app.openExport());
        await page.click('#exp-t-file');
        await page.evaluate(() => {
          document.querySelector('#exp-more').open = true;
        });
      };
    await page.evaluate(() => {
      window.__app.P.frame.style = 'color';
    });
    await openCustom();
    await press('Edited');
    await press('PNG');
    await press('16-bit');
    const d16 = await dimsText();
    await press('JPEG');
    const d8 = await dimsText();
    await press('Before + after');
    const dPair = await dimsText();
    check(
      'the frame note: left out of 16-bit, included in a JPEG, none for before + after',
      d16.endsWith(', frame left out of a 16-bit file') && d8.endsWith(', frame included') && !dPair.includes('frame'),
      JSON.stringify([d16, d8, dPair]),
    );
    // before + after and split are written as 8-bit PNGs, whatever was asked
    for (const [layout, fmt] of [
      ['Before + after', 'TIFF'],
      ['Split', 'PNG'],
    ]) {
      await press(layout);
      await press(fmt); // PNG: the depth is still 16
      await page.evaluate(() => document.querySelector('.dlg button').click());
      o = await info();
      check('Photo info: ' + layout + ' from ' + fmt + ' is an 8-bit PNG', /px PNG, about /.test(o['Export size'] || ''), o['Export size']);
      await openCustom();
    }
    // a browser without WebP falls back to JPEG under a size limit, and the message says which
    await press('Edited');
    await press('WebP');
    await press('File size');
    await page.evaluate(() => {
      const p = HTMLCanvasElement.prototype,
        real = p.toBlob;
      p.toBlob = function (cb, type, q) {
        return real.call(this, cb, type === 'image/webp' ? 'image/png' : type, q);
      };
    });
    await page.click('#exp-go');
    const said = await until(
      () => page.evaluate(() => [...document.querySelectorAll('.dlg .msg')].map(m => m.textContent).find(t => t.includes('cannot encode'))),
      30000,
    );
    check('the message names the format written', /\(JPEG: this browser cannot encode WEBP\)/.test(said || ''), String(said));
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
console.log(bad ? bad + ' of ' + results.length + ' checks failed' : 'all ' + results.length + ' checks passed');
process.exit(bad ? 1 : 0);
