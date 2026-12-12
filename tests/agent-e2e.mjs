// End-to-end: serve.mjs + a headless browser (Playwright: Chromium and Firefox) + @mcp-b/webmcp-local-relay over stdio + an MCP client.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { chromium, firefox } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// usage: npm test [-- chromium|firefox] [--no-isolation]
//   Runs every check in each browser in turn (default: both). Browsers come from `npx playwright install chromium firefox`.
//   CHROME=/path/to/chrome or FIREFOX=/path/to/firefox use an installed browser instead (Firefox then runs over WebDriver BiDi).
//   Uses port 8080 and relay port 9333; PORT=… RELAY_PORT=… pick others (e.g. while your own editor and relay are running).
import os from 'node:os';
import path from 'node:path';
const APP = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vignette-e2e-')), PHOTOS = TMP + '/photos';
fs.mkdirSync(PHOTOS + '/trip', { recursive: true });
fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/trip/field.png');
// a synthetic 1200x900 photo with 10% salt-and-pepper noise, for remove_impulse_noise
import zlib from 'node:zlib';
function png(w, h, rgb) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = ~0; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (~c) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const hd = Buffer.alloc(13); hd.writeUInt32BE(w, 0); hd.writeUInt32BE(h, 4); hd[8] = 8; hd[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', hd), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
{ const w = 1200, h = 900, b = Buffer.alloc(w * h * 3); let sd = 3; const rnd = () => (sd = (sd * 1664525 + 1013904223) >>> 0) / 4294967296; let noisy = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 3, t = Math.sin(x * 0.05) * Math.cos(y * 0.04);
    b[i] = 120 + 60 * t; b[i + 1] = 100 + 40 * (x / w); b[i + 2] = 90 + 50 * (y / h);
    if (rnd() < 0.1) { b[i] = b[i + 1] = b[i + 2] = rnd() < 0.5 ? 0 : 255; noisy++; } }
  fs.writeFileSync(PHOTOS + '/specks.png', png(w, h, b)); globalThis.SPECKS = noisy / (w * h); }
const PORT = +process.env.PORT || 8080, RELAY = +process.env.RELAY_PORT || 9333, ORIGIN = `http://localhost:${PORT}`;
const ISO = !process.argv.includes('--no-isolation');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
let current = '';
const check = (name, ok, info) => { results.push({ name: current + ': ' + name, ok }); console.log((ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (info ? '  ' + info : '')); };

// WebGL2 without a GPU: Chromium uses SwiftShader. Headless Firefox needs a GPU (or Mesa render node) for WebGL;
// on a machine without one, run headed under a virtual display: HEADED=1 xvfb-run -a npm test
const HEADED = !!process.env.HEADED;
const FF_PREFS = { 'webgl.force-enabled': true };
async function launch(name) {
  if (name === 'chromium') return chromium.launch({ headless: !HEADED, executablePath: process.env.CHROME || undefined, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  return firefox.launch({ headless: !HEADED, firefoxUserPrefs: FF_PREFS, ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}) });
}

async function runSuite(name) {
  current = name;
  const cleanup = [];
  try {
    const EXPORTS = TMP + '/exports-' + name; fs.mkdirSync(EXPORTS);
    const srv = spawn('node', [APP + '/serve.mjs', '--port', String(PORT), '--photos', PHOTOS, '--exports', EXPORTS, ...(ISO ? [] : ['--no-isolation'])], { stdio: ['ignore', 'pipe', 'inherit'] });
    cleanup.push(() => { srv.kill(); return new Promise(r => srv.exitCode !== null ? r() : srv.once('exit', r)); });
    await sleep(800);

    const transport = new StdioClientTransport({ command: new URL('../node_modules/.bin/webmcp-local-relay', import.meta.url).pathname, args: ['--port', String(RELAY), '--widget-origin', `${ORIGIN},http://127.0.0.1:${PORT}`], stderr: 'pipe' });
    const client = new Client({ name: 'e2e', version: '1.0.0' });
    await client.connect(transport);
    cleanup.push(() => client.close());
    transport.stderr?.on('data', d => process.env.DEBUG && process.stderr.write('[relay] ' + d));

    const browser = await launch(name);
    cleanup.push(() => browser.close());
    const context = await browser.newContext();
    const page = await context.newPage();
    const errs = []; page.on('pageerror', e => errs.push(String(e))); page.on('console', m => { if (/vignette-agent|webmcp/i.test(m.text())) console.log('[page]', m.text()); });
    await page.goto(ORIGIN + (RELAY !== 9333 ? '/?relay=' + RELAY : '/'), { waitUntil: 'load' });
    const env = await page.evaluate(() => ({ iso: crossOriginIsolated, sab: typeof SharedArrayBuffer === 'function', gl2: !!document.createElement('canvas').getContext('webgl2') }));
    console.log(name + ' ' + browser.version() + '  crossOriginIsolated:', env.iso, ' webgl2:', env.gl2);
    check('page is cross-origin isolated (RAW decoder threads)', !ISO || (env.iso && env.sab), JSON.stringify(env));
    check('WebGL2 is available', env.gl2, env.gl2 ? '' : 'no WebGL2: masks and impulse removal need it' + (name === 'firefox' && !HEADED ? ' (headless Firefox without a GPU: try HEADED=1 xvfb-run -a npm test)' : ''));

    let names = [];
    for (let i = 0; i < 60; i++) { const t = await client.listTools(); names = t.tools.map(x => x.name); if (names.includes('open_photo')) break; await sleep(500); }
    check('relay lists the page tools', ['open_photo', 'set_adjustments', 'get_preview', 'export_photo', 'add_mask', 'remove_impulse_noise'].every(n => names.includes(n)), names.join(','));

    const call = async (name, args) => { const r = await client.callTool({ name, arguments: args || {} }); const t = (r.content || []).filter(c => c.type === 'text').map(c => c.text).join(' '); return { r, t }; };

    let x;

    x = await call('list_photos');
    check('list_photos', /trip\/field\.png/.test(x.t), x.t.slice(0, 160));

    x = await call('open_photo', { path: '../serve.mjs' });
    check('open_photo refuses paths outside the photos folder', x.r.isError, x.t.slice(0, 120));

    x = await call('open_photo', { path: 'trip/field.png' });
    check('open_photo', !x.r.isError && /"name":"field"/.test(x.t), x.t.slice(0, 200));

    x = await call('set_adjustments', { values: { exposure: 0.6, temp: 20, shadows: 25 }, why: 'Brighter and warmer.' });
    check('set_adjustments', !x.r.isError && /applied/.test(x.t), x.t.slice(0, 160));

    x = await call('add_mask', { type: 'linear', name: 'Top', from: [0.5, 0], to: [0.5, 0.5], adjustments: { exposure: -0.4, saturation: 15 } });
    check('add_mask', !x.r.isError, x.t.slice(0, 160));

    x = await call('get_photo_state');
    check('get_photo_state reflects the edit', /"exposure":0\.6/.test(x.t) && /Top/.test(x.t), x.t.slice(0, 200));

    const hist = await page.evaluate(() => window.__vignetteAgent.current().history_step);
    check('edits land in the editor History', hist >= 2, 'history step ' + hist);

    x = await call('get_preview', { long_edge: 640 });
    const img = (x.r.content || []).find(c => c.type === 'image');
    let ok = false, info = '';
    if (img) { const b = Buffer.from(img.data, 'base64'); ok = b[0] === 0xff && b[1] === 0xd8 && img.mimeType === 'image/jpeg'; info = img.mimeType + ' ' + b.length + ' bytes'; }
    check('get_preview returns an image through the relay', ok, info || x.t.slice(0, 160));

    x = await call('export_photo', { name: 'field-edit', format: 'jpg', quality: 90 });
    const saved = /"saved":"([^"]+)"/.exec(x.t);
    check('export_photo writes a file', !!saved && fs.existsSync(EXPORTS + '/' + saved[1]) && fs.statSync(EXPORTS + '/' + saved[1]).size > 1000, x.t.slice(0, 200));
    x = await call('export_photo', { name: 'field-edit', format: 'jpg' });
    check('export_photo never overwrites', /field-edit \(1\)\.jpg/.test(x.t), x.t.slice(0, 120));

    // impulse noise: a clean photo is barely touched, a speckled one is restored, and the preview waits for it
    x = await call('remove_impulse_noise', { strength: 50 });
    let jr = {}; try { jr = JSON.parse(x.t); } catch (e) {}
    check('remove_impulse_noise leaves a clean photo almost untouched', !x.r.isError && jr.percent_of_pixels < 1, x.t.slice(0, 200));
    x = await call('remove_impulse_noise', { strength: 0 });
    x = await call('open_photo', { path: 'specks.png' });
    check('open_photo (speckled)', !x.r.isError, x.t.slice(0, 120));
    // an unedited full-size render keeps every pixel: no driver blur on the way (anisotropic filtering at 1:1 on Mesa did)
    const blur = await page.evaluate(async () => {
      const px = async b => { const bm = await createImageBitmap(b), c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d'); g.drawImage(bm, 0, 0); return g.getImageData(0, 0, bm.width, bm.height).data; };
      const a = await px(await (await fetch('photos/specks.png')).blob()), r = await window.__vignetteAgent.render({ fmt: 'png', sharp: 0, frame: false, exif: false }), b = await px(r.blob);
      if (a.length !== b.length) return 100; let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 6 || Math.abs(a[i + 1] - b[i + 1]) > 6 || Math.abs(a[i + 2] - b[i + 2]) > 6) n++; return n / (a.length / 4) * 100;
    });
    check('unedited full-size render matches the photo', blur < 0.5, blur.toFixed(3) + '% of pixels differ');
    x = await call('remove_impulse_noise', { strength: 50, window: 3 });
    jr = {}; try { jr = JSON.parse(x.t); } catch (e) {}
    const want = globalThis.SPECKS * 100;
    check('remove_impulse_noise restores the specks', !x.r.isError && Math.abs(jr.percent_of_pixels - want) < 2, `${jr.percent_of_pixels}% restored (noise ${want.toFixed(1)}%), ${jr.ms} ms at ${jr.size}`);
    x = await call('get_photo_state');
    check('impulse setting shows in the photo state', /"impulse":50/.test(x.t), x.t.slice(0, 160));
    x = await call('remove_impulse_noise', { strength: 70, window: 5 });
    jr = {}; try { jr = JSON.parse(x.t); } catch (e) {}
    check('remove_impulse_noise 5x5', !x.r.isError && jr.pixels_restored > 0, `${jr.percent_of_pixels}% restored, ${jr.ms} ms`);
    // the rendered preview has no black or white specks left (a speckled render would have ~5% of each)
    const specks = await page.evaluate(async () => {
      const b = await window.__vignetteAgent.preview(1200), bm = await createImageBitmap(b), c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d'); g.drawImage(bm, 0, 0);
      const d = g.getImageData(0, 0, bm.width, bm.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) { const s = d[i] + d[i + 1] + d[i + 2]; if (s < 30 || s > 735) n++; } return n / (d.length / 4) * 100;
    });
    check('preview shows the cleaned photo', specks < 0.2, specks.toFixed(3) + '% near-black or near-white pixels');

    // 100% must stay selectable when it is within a hair of Fit (it used to snap back to Fit and stick there)
    { const vp = page.viewportSize(); await page.setViewportSize({ width: 2200, height: 1400 }); await sleep(300);
      const v0 = await page.evaluate(() => { const v = document.querySelector('#view'); return [v.clientWidth, v.clientHeight]; });
      await page.setViewportSize({ width: 2200 - v0[0] + Math.round(1200 * 1.01 + 52), height: 1400 }); await sleep(300);  // Fit = 1.01 for the 1200x900 photo
      const zoomv = () => page.evaluate(() => document.querySelector('#zoomv').textContent);
      const one = async () => { await page.evaluate(() => document.querySelector('#b-one').click()); await sleep(250); return zoomv(); };
      await page.evaluate(() => document.querySelector('#b-fit').click()); await sleep(250);
      const a = await zoomv(), b = await one(), c = await one(), d = await one();
      check('100% and Fit toggle when they are nearly equal', a === 'Fit' && b === '100%' && c === 'Fit' && d === '100%', [a, b, c, d].join(' > '));
      await page.evaluate(() => document.querySelector('#b-fit').click()); await page.setViewportSize(vp); await sleep(300); }
    x = await call('open_photo', { path: 'trip/field.png' });

    // a hidden tab gets no animation frames: the tools must still finish
    const hidden = await context.newPage(); await hidden.goto('about:blank'); await hidden.bringToFront();
    const vis = await page.evaluate(() => document.visibilityState);
    const t0 = Date.now(); x = await Promise.race([call('set_adjustments', { values: { contrast: 15 } }), sleep(20000).then(() => ({ r: { isError: true }, t: 'timeout' }))]);
    check('works while the tab is in the background (' + vis + ')', !x.r.isError, (Date.now() - t0) + ' ms ' + x.t.slice(0, 80));

    // another site may not save files through the server
    const r = await fetch(ORIGIN + '/api/exports?name=x.jpg', { method: 'POST', headers: { origin: 'https://evil.example' }, body: 'x' });
    check('exports refuse other origins', r.status === 403, 'HTTP ' + r.status);
    const http = await import('node:http');
    const code = await new Promise(res => http.get({ host: '127.0.0.1', port: PORT, path: '/', headers: { host: 'evil.example:' + PORT } }, r => { r.resume(); res(r.statusCode); }).on('error', () => res(0)));
    check('server refuses foreign Host headers (DNS rebinding)', code === 421, 'HTTP ' + code);

    check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  } finally {
    for (const f of cleanup.reverse()) await f().catch(() => {});
  }
}

const ALL = ['chromium', 'firefox'];
const pick = process.argv.slice(2).filter(a => ALL.includes(a));
for (const name of pick.length ? pick : ALL) {
  try { await runSuite(name); } catch (e) { check('suite ran to the end', false, String(e && e.stack || e).split('\n').slice(0, 3).join(' | ')); }
}
const failed = results.filter(r => !r.ok);
if (failed.length) console.log('\nFailed:\n  ' + failed.map(r => r.name).join('\n  '));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
