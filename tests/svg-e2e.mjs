// SVG: opened from the file picker at the size asked for (and not at all when that dialog is closed), at its default size
// otherwise (from width/height in any unit, or the viewBox), known by its bytes, listed by the Library's photos folder,
// and added as a layer that keeps its transparency and is drawn again at the export's size, so its edges stay sharp.
// usage: node tests/svg-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, firefox } from 'playwright';

const APP = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const PORT = +process.env.PORT || 8080, ORIGIN = `http://localhost:${PORT}`, HEADED = !!process.env.HEADED;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const which = process.argv.slice(2).filter(a => /^(chromium|firefox)$/.test(a));
const results = []; let current = '';
const check = (name, ok, info) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (info ? '  ' + info : '')); };
const launch = name => name === 'chromium'
  ? chromium.launch({ headless: !HEADED, executablePath: process.env.CHROME || undefined, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  : firefox.launch({ headless: !HEADED, firefoxUserPrefs: { 'webgl.force-enabled': true }, ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}) });
async function until(fn, ms = 20000) { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await fn(); if (v) return v; await sleep(200); } return v; }

// a red bar across the middle on a transparent ground, 200 x 100
const LOGO = '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect x="50" y="25" width="100" height="50" fill="#f00"/></svg>';
const SVGS = {
  'viewbox.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="10" height="10" fill="#00f"/></svg>',
  'mm.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="3000mm" height="1500mm" viewBox="0 0 2 1"><rect width="2" height="1" fill="#0f0"/></svg>',
  'grey.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10" fill="#808080"/></svg>',
  // black left of x = 10.37 of 20, transparent to the right of it
  'edge.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="10.37" height="10" fill="#000"/></svg>',
};
const pick = (name, text) => ({ name, mimeType: 'image/svg+xml', buffer: Buffer.from(text) });

async function run(name) {
  current = name;
  const PHOTOS = fs.mkdtempSync(path.join(os.tmpdir(), 'vignette-svg-')), EXPORTS = PHOTOS + '-exports';
  fs.writeFileSync(PHOTOS + '/folder-logo.svg', LOGO);
  const srv = spawn('node', [APP + '/serve.mjs', '--port', String(PORT), '--photos', PHOTOS, '--exports', EXPORTS], { stdio: 'ignore' });
  await sleep(800);
  const browser = await launch(name);
  try {
    const page = await (await browser.newContext()).newPage(); const errs = []; page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 8).join(' < ')));
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await page.evaluate(SVGS => {
      window.__t = {
        file: (n, type) => new File([SVGS[n]], n, { type: type == null ? 'image/svg+xml' : type }),
        async opened(stem) { const a = window.__app; for (let i = 0; i < 150; i++) { const c = a.S.cur; if (c && c.name === stem && c.src) { await a.idle(); return true; } await new Promise(r => setTimeout(r, 200)); } return false; },
        cur() { const c = window.__app.S.cur; return c && { name: c.name, origW: c.origW, origH: c.origH, w: c.w, h: c.h }; },
        rgb(x, y) { const a = window.__app, I = a.S.cur, w = 120, h = Math.round(120 * I.h / I.w), s = a.readSource(I, w, h), i = (Math.round(y * (h - 1)) * w + Math.round(x * (w - 1))) * 4; return [s[i], s[i + 1], s[i + 2]]; },
        svgMax() { const E = window.__app.E; return Math.min(E.maxTex || 4096, 8192); },
      };
    }, SVGS);
    const max = await page.evaluate(() => window.__t.svgMax());

    // the file picker asks the size
    await page.setInputFiles('#file', pick('logo.svg', LOGO));
    let ok = await until(() => page.evaluate(() => !!document.querySelector('#svg-long')));
    const def = ok && await page.evaluate(() => +document.querySelector('#svg-long').value);
    check('the file picker asks the size to open an SVG at, 4000 px by default', ok && def === 4000, 'default ' + def);
    await page.fill('#svg-long', '1200'); await page.click('#svg-go');
    let r = await page.evaluate(async () => (await window.__t.opened('logo')) && window.__t.cur());
    check('it opens at the size chosen', r && r.origW === 1200 && r.origH === 600 && r.w === 1200, JSON.stringify(r));
    r = await page.evaluate(() => ({ mid: window.__t.rgb(0.5, 0.5), corner: window.__t.rgb(0.05, 0.05) }));
    check('it is drawn on white, with its shapes where they belong', r.mid[0] > 230 && r.mid[1] < 25 && r.mid[2] < 25 && r.corner.every(v => v > 240), JSON.stringify(r));

    // closing the dialog opens nothing
    await page.setInputFiles('#file', pick('other.svg', LOGO));
    await until(() => page.evaluate(() => !!document.querySelector('#svg-long')));
    await page.keyboard.press('Escape');
    if (await page.evaluate(() => !!document.querySelector('#svg-long'))) await page.evaluate(() => document.querySelector('.dlg h2 button').click());
    await sleep(800);
    r = await page.evaluate(() => ({ cur: window.__t.cur().name, n: window.__app.S.imgs.filter(i => i.name === 'other').length }));
    check('closing the size dialog opens nothing', r.cur === 'logo' && r.n === 0, JSON.stringify(r));

    // default sizes, without the dialog
    for (const [f, want] of [['viewbox.svg', [4000, 2000]], ['mm.svg', [max, max / 2]]]) {
      r = await page.evaluate(async f => { await window.__app.openFiles([window.__t.file(f)]); return (await window.__t.opened(f.replace('.svg', ''))) && window.__t.cur(); }, f);
      check(f + ' opens at its default size ' + want.join(' × '), r && r.origW === want[0] && r.origH === want[1], JSON.stringify(r));
    }
    r = await page.evaluate(() => window.__t.rgb(0.25, 0.5).concat(window.__t.rgb(0.75, 0.5)));
    check('an SVG sized by its units is scaled into its viewBox', r[1] > 230 && r[0] < 25 && r[4] > 230, JSON.stringify(r));

    // known by its bytes
    r = await page.evaluate(async () => { const d = await window.__app.decodeOriginal(new Blob([await window.__t.file('viewbox.svg').text()]), 500); return d.bmp.width + 'x' + d.bmp.height; });
    check('an SVG without a name or type decodes by its bytes', r === '500x250', r);

    // the Library's photos folder
    await page.evaluate(() => document.querySelector('#b-lib').click());
    const tile = () => page.evaluate(() => { const t = [...document.querySelectorAll('.ltile')].find(t => t.getAttribute('aria-label') === 'folder-logo'); const im = t && t.querySelector('img'); return !!(im && im.naturalWidth); });
    check('the Library lists an SVG in the photos folder, with a thumbnail', await until(tile), '');
    await page.keyboard.press('Escape'); await page.evaluate(() => { const b = document.querySelector('#b-lib'); if (document.querySelector('.ltile')) b.click(); });

    // a layer: transparent, and drawn again at the export's size
    const L = Math.min(max, 8000);
    r = await page.evaluate(async L => { await window.__app.openFiles([window.__t.file('grey.svg')]); if (!(await window.__t.opened('grey'))) return null;
      // reopen at the larger size: the grey photo exports L px wide
      const a = window.__app; a.S.cur.origW = L; a.S.cur.origH = L / 2;
      const lay = await window.__vignetteAgent.addLayer(window.__t.file('edge.svg')); await a.idle();
      const e = await a.renderExport({ fmt: 'png', keepCanvas: true }), c = e.canvas, d = c.getContext('2d').getImageData(0, c.height >> 1, c.width, 1).data;
      let mid = 0, first = -1; for (let x = 0; x < c.width; x++) { const v = d[x * 4]; if (v > 12 && v < 115) mid++; if (first < 0 && v >= 64) first = x; }
      return { layer: !!lay, w: c.width, h: c.height, left: d[40], right: d[(c.width - 40) * 4], mid, first, edge: Math.round(c.width * 10.37 / 20) };
    }, L);
    check('an SVG layer keeps its transparency', r && r.layer && r.left < 12 && r.right > 100, JSON.stringify(r));
    check('an SVG layer is drawn again at the export size (' + L + ' px), so its edge stays sharp', r && r.w === L && r.mid <= 1 && Math.abs(r.first - r.edge) <= 2, JSON.stringify(r));
    check('no page errors', !errs.length, errs.join(' | '));
  } finally { await browser.close(); srv.kill(); fs.rmSync(PHOTOS, { recursive: true, force: true }); fs.rmSync(EXPORTS, { recursive: true, force: true }); }
}
for (const b of which.length ? which : ['chromium', 'firefox']) { try { await run(b); } catch (e) { check('suite ran', false, String(e && e.stack || e)); } }
const bad = results.filter(r => !r).length; console.log(bad ? bad + ' of ' + results.length + ' checks failed' : 'All ' + results.length + ' checks passed'); process.exit(bad ? 1 : 0);
