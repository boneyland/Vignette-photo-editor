#!/usr/bin/env node
// Mask quality gallery for the audit's masks-layers area: serves one checkout, opens each sample photo in one headless
// browser, runs the automatic masks (sky, subject) the way the add_mask tool does, and writes, per photo and mask, a
// sheet of three panels: the photo, the photo with the mask tinted red, and the mask alone (white = selected).
// A code review cannot say whether a mask is good; these sheets are for looking at.
//
// With --refs <dir>, a hand-made reference mask <dir>/<photo>-<mask>.png (white = selected, any size; it is stretched
// to the photo) is compared with the computed one: IoU, and the share of reference sky missed and of non-sky taken.
// It changes nothing in the repo. Results: <out>/<photo>-<mask>.png, <out>/report.json and a summary on stdout.
//
// usage (from the repo, so that playwright resolves):
//   node .claude/skills/audit-vignette/mask-gallery.mjs --out <dir> [--photos samples/beach.jpg,...] [--masks sky,subject]
//     [--refs <dir>] [--width 640] [--port 8181] [--browser chromium|firefox]
//   Default photos: every .jpg in samples/. CHROME=/path or FIREFOX=/path use an installed browser; HEADED=1 shows it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { exposeHooks } = await import('../../../tests/hooks.mjs');
const { CHROME_GL } = await import('../../../tests/chrome-gl.mjs').catch(() => ({ CHROME_GL: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }));   // the GPU where there is one

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
if (!opt('out')) { console.error('need --out <dir>; see the header of this file'); process.exit(2); }
const ROOT = process.cwd(), OUT = path.resolve(opt('out'));
if (!fs.existsSync(ROOT + '/serve.mjs')) { console.error('run from the repo (no serve.mjs in ' + ROOT + ')'); process.exit(2); }
const BROWSER = opt('browser', 'chromium'), PORT = +opt('port', 8181), WIDTH = Math.min(1200, +opt('width', 640));
const PHOTOS = opt('photos', '') ? opt('photos').split(',') : fs.readdirSync(ROOT + '/samples').filter(f => /\.jpe?g$/i.test(f)).sort().map(f => 'samples/' + f);
const MASKS = opt('masks', 'sky,subject').split(',');
const REFS = opt('refs', '') ? path.resolve(opt('refs')) : '';

const req = createRequire(ROOT + '/package.json');
const { chromium, firefox } = req('playwright');
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vignette-masks-'));
fs.mkdirSync(TMP + '/photos'); fs.mkdirSync(TMP + '/exports');
const server = spawn('node', [ROOT + '/serve.mjs', '--port', String(PORT), '--photos', TMP + '/photos', '--exports', TMP + '/exports'], { stdio: 'ignore' });
const stop = () => { try { server.kill(); } catch (e) {} try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {} };
process.on('exit', stop); process.on('SIGINT', () => process.exit(130)); process.on('SIGTERM', () => process.exit(143));
async function until(fn, ms = 20000) { const t = Date.now(); let v; while (Date.now() - t < ms) { try { v = await fn(); } catch (e) { v = null; } if (v) return v; await sleep(250); } return v; }

const report = { browser: BROWSER, photos: {} };
let browser, code = 0;
try {
  await sleep(800);
  browser = BROWSER === 'firefox'
    ? await firefox.launch({ headless: !process.env.HEADED, firefoxUserPrefs: { 'webgl.force-enabled': true }, ...(process.env.FIREFOX ? { executablePath: process.env.FIREFOX } : {}) })
    : await chromium.launch({ headless: !process.env.HEADED, executablePath: process.env.CHROME || undefined, args: [...CHROME_GL] });
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const page = await ctx.newPage();
  await exposeHooks(page);
  await page.addInitScript(() => { try { localStorage.setItem('lumens.inviteOff', 'true'); } catch (e) {} });
  await page.goto(`http://localhost:${PORT}/?instant=1`, { waitUntil: 'load' });
  if (!await until(() => page.evaluate(() => { const c = window.__vignetteAgent && window.__vignetteAgent.current(); return !!(c && c.name); })))
    throw new Error('the editor did not open a photo within 20 s');
  for (const p of PHOTOS) {   // one photo at a time
    const base = path.basename(p).replace(/\.[^.]+$/, '');
    await page.evaluate(async p => { const b = await (await fetch('/' + p)).blob(); await window.__vignetteAgent.open([new File([b], p.split('/').pop(), { type: b.type })]); }, p);
    if (!await until(() => page.evaluate(n => { const c = window.__vignetteAgent.current(); return c.name.startsWith(n) && !!window.__app.S.cur.proxy; }, base))) {
      console.error(base + ': did not open'); code = 1; continue;
    }
    report.photos[base] = {};
    for (const m of MASKS) {
      const ref = REFS && fs.existsSync(`${REFS}/${base}-${m}.png`) ? 'data:image/png;base64,' + fs.readFileSync(`${REFS}/${base}-${m}.png`).toString('base64') : null;
      const r = await page.evaluate(async ({ p, m, W, ref }) => {
        const A = window.__app, t0 = performance.now();
        const res = m === 'sky' ? A.skyMaskRaw() : m === 'subject' ? A.subjectMask(A.S.cur) : null;
        if (!res) return { error: 'unknown mask ' + m };
        const ms = Math.round(performance.now() - t0), N = Math.round(Math.sqrt(res.raster.length));
        const bmp = await createImageBitmap(await (await fetch('/' + p)).blob());
        const w = W, h = Math.round(W * bmp.height / bmp.width), c = document.createElement('canvas');
        c.width = w * 3 + 16; c.height = h; const x = c.getContext('2d');
        x.fillStyle = '#222'; x.fillRect(0, 0, c.width, h);
        x.drawImage(bmp, 0, 0, w, h); x.drawImage(bmp, w + 8, 0, w, h);
        // the raster covers the photo's uv square: stretch it to the photo
        const mc = document.createElement('canvas'); mc.width = N; mc.height = N;
        const mx = mc.getContext('2d'), id = mx.createImageData(N, N);
        for (let i = 0; i < N * N; i++) { const v = res.raster[i]; id.data.set([v, v, v, 255], i * 4); }
        mx.putImageData(id, 0, 0);
        const tint = document.createElement('canvas'); tint.width = N; tint.height = N;
        const tx = tint.getContext('2d'), td = tx.createImageData(N, N);
        for (let i = 0; i < N * N; i++) td.data.set([255, 40, 40, Math.round(res.raster[i] * 0.55)], i * 4);
        tx.putImageData(td, 0, 0);
        x.drawImage(tint, w + 8, 0, w, h);
        x.drawImage(mc, 2 * w + 16, 0, w, h);
        const out = { cover: Math.round(res.cover * 1000) / 10, ms, png: c.toDataURL('image/png') };
        if (ref) {   // compare at the raster's size, thresholded at half
          const rb = await createImageBitmap(await (await fetch(ref)).blob());
          const rc = document.createElement('canvas'); rc.width = N; rc.height = N;
          const rx = rc.getContext('2d'); rx.drawImage(rb, 0, 0, N, N);
          const rd = rx.getImageData(0, 0, N, N).data;
          let both = 0, either = 0, refN = 0, missed = 0, extra = 0, notRef = 0;
          for (let i = 0; i < N * N; i++) {
            const a = res.raster[i] >= 128, b = rd[i * 4] >= 128;
            if (a && b) both++; if (a || b) either++;
            if (b) { refN++; if (!a) missed++; } else { notRef++; if (a) extra++; }
          }
          out.iou = either ? Math.round(1000 * both / either) / 10 : 100;
          out.missedPct = refN ? Math.round(1000 * missed / refN) / 10 : 0;
          out.extraPct = notRef ? Math.round(1000 * extra / notRef) / 10 : 0;
        }
        return out;
      }, { p, m, W: WIDTH, ref });
      if (r.error) { console.error(`${base} ${m}: ${r.error}`); code = 1; continue; }
      fs.writeFileSync(`${OUT}/${base}-${m}.png`, Buffer.from(r.png.split(',')[1], 'base64'));
      delete r.png;
      report.photos[base][m] = r;
      console.log(`${base} ${m}: covers ${r.cover}% in ${r.ms} ms` + (r.iou !== undefined ? `; IoU ${r.iou}%, missed ${r.missedPct}% of the reference, took ${r.extraPct}% of the rest` : '') + ` -> ${base}-${m}.png`);
    }
  }
  await ctx.close();
} catch (e) { console.error(String(e && e.stack || e)); code = 1; }
finally {
  fs.writeFileSync(OUT + '/report.json', JSON.stringify(report, null, 1));
  console.log('wrote ' + OUT + '/report.json and one sheet per photo and mask');
  if (browser) await browser.close();
  process.exit(code);
}
