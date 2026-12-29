#!/usr/bin/env node
// Before/after screenshots of Vignette: serves two checkouts (main and a branch's worktree) side by side, takes the same
// screenshot of each in one headless browser, and writes before.png, after.png, compare.png (side by side) and the share
// of pixels that differ. One browser, closed at the end; both servers are stopped on exit.
//
// usage (run from the repo or a worktree, so that playwright resolves):
//   node .claude/skills/verify-vignette/shot.mjs --before <main tree> --after <worktree> --out <dir>
//     [--browser chromium|firefox] [--size 1400x900] [--photo samples/beach.jpg] [--target view|page|<css selector>]
//     [--eval "<js run in the page before the shot, may await>"] [--port 8180]
//   CHROME=/path or FIREFOX=/path use an installed browser, as in the tests; HEADED=1 shows it.
//   Ports <port> and <port>+1 are used (default 8180, 8181), clear of the editor the maintainer may have open on 8080.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { exposeHooks } = await import('../../../tests/hooks.mjs').catch(() => ({ exposeHooks: async () => {} }));   // absent on an older checkout
const { CHROME_GL } = await import('../../../tests/chrome-gl.mjs').catch(() => ({ CHROME_GL: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }));   // the GPU where there is one

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const BEFORE = path.resolve(opt('before', '')), AFTER = path.resolve(opt('after', '')), OUT = path.resolve(opt('out', ''));
if (!opt('before') || !opt('after') || !opt('out')) { console.error('need --before <dir> --after <dir> --out <dir>; see the header of this file'); process.exit(2); }
for (const d of [BEFORE, AFTER]) if (!fs.existsSync(d + '/serve.mjs')) { console.error('no serve.mjs in ' + d); process.exit(2); }
const BROWSER = opt('browser', 'chromium'), [W, H] = opt('size', '1400x900').split('x').map(Number);
const PHOTO = opt('photo', ''), TARGET = opt('target', 'view'), EVAL = opt('eval', ''), PORT = +opt('port', 8180);

// playwright from the checkout under test (a worktree reaches the main tree's node_modules through its symlink)
const { chromium, firefox } = createRequire(AFTER + '/package.json')('playwright');
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vignette-shot-'));
fs.mkdirSync(TMP + '/photos'); fs.mkdirSync(TMP + '/exports-0'); fs.mkdirSync(TMP + '/exports-1');
const servers = [BEFORE, AFTER].map((dir, k) => spawn('node', [dir + '/serve.mjs', '--port', String(PORT + k), '--photos', TMP + '/photos', '--exports', TMP + '/exports-' + k], { stdio: 'ignore' }));
const stop = () => { for (const s of servers) try { s.kill(); } catch (e) {} try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {} };
process.on('exit', stop); process.on('SIGINT', () => process.exit(130)); process.on('SIGTERM', () => process.exit(143));

async function until(fn, ms = 20000) { const t = Date.now(); let v; while (Date.now() - t < ms) { try { v = await fn(); } catch (e) { v = null; } if (v) return v; await sleep(250); } return v; }

let browser, code = 0;
try {
  await sleep(800);
  browser = BROWSER === 'firefox'
    ? await firefox.launch({ headless: !process.env.HEADED, firefoxUserPrefs: { 'webgl.force-enabled': true }, ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}) })
    : await chromium.launch({ headless: !process.env.HEADED, executablePath: process.env.CHROME || undefined, args: [...CHROME_GL] });
  const shots = [], errors = [];
  for (const [k, label] of [[0, 'before'], [1, 'after']]) {
    const ctx = await browser.newContext({ viewport: { width: W, height: H } }), page = await ctx.newPage();
    await exposeHooks(page);   // the editor has no window globals any more; on an older checkout its own are used
    page.on('pageerror', e => errors.push(label + ': ' + String(e)));
    await page.addInitScript(() => { try { localStorage.setItem('lumens.inviteOff', 'true'); } catch (e) {} });
    await page.goto(`http://localhost:${PORT + k}/`, { waitUntil: 'load' });
    if (!await until(() => page.evaluate(() => { const c = window.__vignetteAgent && window.__vignetteAgent.current(); return !!(c && c.name); })))
      throw new Error(label + ': the editor did not open a photo within 20 s');
    if (PHOTO) {
      await page.evaluate(async p => { const b = await (await fetch('/' + p)).blob(); await window.__vignetteAgent.open([new File([b], p.split('/').pop(), { type: b.type })]); }, PHOTO);
      const name = path.basename(PHOTO).replace(/\.[^.]+$/, '');
      if (!await until(() => page.evaluate(n => { const c = window.__vignetteAgent.current(); return !!(c && c.name.startsWith(n)); }, name)))
        throw new Error(label + ': ' + PHOTO + ' did not open');
    }
    await page.evaluate(() => { window.__vignetteAgent.setInstant(true); document.activeElement && document.activeElement.blur(); });
    if (EVAL) await page.evaluate(`(async () => { ${EVAL} })()`);
    await sleep(800);
    // the Before / After labels, the agent's caption (its dot blinks) and the timed hint toast are not the photo
    await page.evaluate(() => { for (const l of document.querySelectorAll('#lab-a, #lab-b, #cap, #hint')) l.style.visibility = 'hidden'; });
    const png = TARGET === 'page' ? await page.screenshot() : await page.locator(TARGET === 'view' ? '#view' : TARGET).first().screenshot();
    fs.writeFileSync(path.join(OUT, label + '.png'), png); shots.push(png.toString('base64'));
    if (k === 0) { await ctx.close(); continue; }
    // compose the side-by-side and count differing pixels in the second page
    const r = await page.evaluate(async ([a, b]) => {
      const bm = async s => createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob());
      const A = await bm(a), B = await bm(b), gap = 16, w = A.width + gap + B.width, h = Math.max(A.height, B.height);
      const c = new OffscreenCanvas(w, h), g = c.getContext('2d'); g.fillStyle = '#808080'; g.fillRect(0, 0, w, h); g.drawImage(A, 0, 0); g.drawImage(B, A.width + gap, 0);
      const blob = await c.convertToBlob({ type: 'image/png' }), buf = new Uint8Array(await blob.arrayBuffer());
      let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      let diff = null;
      if (A.width === B.width && A.height === B.height) {
        const px = im => { const k = new OffscreenCanvas(im.width, im.height), q = k.getContext('2d'); q.drawImage(im, 0, 0); return q.getImageData(0, 0, im.width, im.height).data; };
        const p = px(A), q = px(B); let n = 0; for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) > 6 || Math.abs(p[i + 1] - q[i + 1]) > 6 || Math.abs(p[i + 2] - q[i + 2]) > 6) n++;
        diff = n / (p.length / 4) * 100;
      }
      return { png: btoa(s), diff, size: [A.width, A.height, B.width, B.height] };
    }, shots);
    fs.writeFileSync(path.join(OUT, 'compare.png'), Buffer.from(r.png, 'base64'));
    console.log(`browser: ${BROWSER}, viewport ${W}x${H}, target: ${TARGET}${PHOTO ? ', photo: ' + PHOTO : ''}`);
    console.log(r.diff === null ? `sizes differ: before ${r.size[0]}x${r.size[1]}, after ${r.size[2]}x${r.size[3]}` : `pixels that differ (any channel > 6 levels): ${r.diff.toFixed(3)}%`);
    console.log('wrote ' + ['before.png', 'after.png', 'compare.png'].map(f => path.join(OUT, f)).join(', '));
    await ctx.close();
  }
  if (errors.length) { console.log('page errors:\n  ' + errors.join('\n  ')); code = 1; }
} catch (e) { console.error(String(e && e.stack || e)); code = 1; }
finally { if (browser) await browser.close(); }
process.exit(code);
