// End-to-end for the hosted setup (render.yaml): the editor served as plain static files from a host that is not
// localhost (no photos or exports folder), paired through the Agent relay dialog with relay/server.mjs, and driven by
// an MCP client over streamable HTTP, as Claude on the web would.  node tests/relay-e2e.mjs [chromium|firefox]
//   The page is served as http://vignette.test:<port>/ (mapped to 127.0.0.1 inside the browser). PORT=… RELAY_PORT=… pick ports.
//   HEADED=1 runs headed (headless Firefox needs a GPU for WebGL2: HEADED=1 xvfb-run -a npm run test:relay-e2e).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, firefox } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createRelay } from '../relay/server.mjs';

const APP = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const PORT = +process.env.PORT || 8090, RELAY_PORT = +process.env.RELAY_PORT || 9390, HOST = 'vignette.test', ORIGIN = `http://${HOST}:${PORT}`;
const TOKEN = 'e2e-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
const HEADED = !!process.env.HEADED;
const which = process.argv.slice(2).filter(a => /^(chromium|firefox)$/.test(a));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0, current = '';
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (ok || !info ? '' : '  ' + info)); if (!ok) failures++; };

// what Render's static site does: the published files with the headers from render.yaml, and nothing else
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.wasm': 'application/wasm', '.json': 'application/json' };
const PUBLISHED = /^\/(index\.html|thumb\.png|(css|js|agent|lib|samples)\/.+)$/;
const site = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname), rel = p === '/' ? '/index.html' : p;
  const f = path.join(APP, rel);
  const h = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' };
  if (!PUBLISHED.test(rel) || rel.includes('..') || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404, { ...h, 'content-type': 'text/html' }); return res.end('<h1>Not found</h1>'); }
  res.writeHead(200, { ...h, 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});

async function launch(name) {
  if (name === 'chromium') return chromium.launch({ headless: !HEADED, executablePath: process.env.CHROME || undefined, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', `--host-resolver-rules=MAP ${HOST} 127.0.0.1`, `--unsafely-treat-insecure-origin-as-secure=${ORIGIN}`] });
  return firefox.launch({ headless: !HEADED, firefoxUserPrefs: { 'webgl.force-enabled': true, 'network.dns.localDomains': HOST, 'dom.securecontext.allowlist': HOST, 'network.proxy.allow_hijacking_localhost': false }, ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}) });
}
const text = r => (r.content || []).filter(c => c.type === 'text').map(c => c.text).join(' ');

async function runSuite(name, relay) {
  current = name;
  const browser = await launch(name);
  let client;
  try {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await page.addInitScript(() => { try { localStorage.setItem('lumens.inviteOff', 'true'); } catch (e) {} });   // no first-run invite over the page
    page.on('pageerror', e => console.log('[pageerror]', String(e)));
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await page.waitForFunction(() => window.__vignetteAgent && window.__vignetteAgent.current(), null, { timeout: 60000 });
    check('page loads from a host that is not localhost', await page.evaluate(() => location.hostname) === HOST);
    check('the render.yaml headers make the page cross-origin isolated', await page.evaluate(() => crossOriginIsolated));
    check('the agent script stays idle until a relay is set', await page.evaluate(() => !window.__vignetteAgentTools && window.__vignetteRelay.status().state === 'off'));

    // pairing through the dialog: a wrong token first
    const pair = async token => {
      if (!(await page.$('#relay-url'))) { await page.click('#b-more'); await page.click('#m-relay'); }
      await page.fill('#relay-url', `http://127.0.0.1:${RELAY_PORT}`); await page.fill('#relay-token', token); await page.click('#relay-connect');
    };
    await pair('not-the-token-at-all');
    await page.waitForFunction(() => ['error', 'connected'].includes(document.querySelector('#relay-status').dataset.state), null, { timeout: 15000 });
    check('a wrong token is refused and the dialog says so', await page.$eval('#relay-status', e => e.dataset.state === 'error' && /token/i.test(e.textContent)), await page.$eval('#relay-status', e => e.textContent));
    await pair(TOKEN);
    await page.waitForFunction(() => document.querySelector('#relay-status').dataset.state === 'connected', null, { timeout: 15000 });
    check('the right token connects', relay.status().connected);

    client = new Client({ name: 'e2e', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${RELAY_PORT}/mcp/${encodeURIComponent(TOKEN)}`)));
    const names = (await client.listTools()).tools.map(t => t.name);
    check('the agent lists the editor tools', ['set_adjustments', 'add_mask', 'get_photo_state', 'get_preview', 'export_photo', 'remove_halftone', 'relay_status'].every(n => names.includes(n)), names.join(','));
    check('folder tools are left out on a static host', !['list_photos', 'open_photo', 'add_layer', 'stack_photos'].some(n => names.includes(n)), names.join(','));

    const call = async (n, args) => { const r = await client.callTool({ name: n, arguments: args || {} }); return { r, t: text(r) }; };
    let x = await call('set_adjustments', { values: { exposure: 0.4, temp: 15 }, why: 'Brighter and warmer.' });
    check('set_adjustments through the hosted relay', !x.r.isError && /applied/.test(x.t), x.t.slice(0, 200));
    x = await call('get_photo_state');
    check('get_photo_state reflects the edit', /"exposure":0\.4/.test(x.t), x.t.slice(0, 200));
    const hist = await page.evaluate(() => document.querySelector('#hist-list') ? document.querySelector('#hist-list').textContent : '');
    check('the edit lands in History labelled Claude', /Claude/.test(hist), hist.slice(0, 200));
    x = await call('get_preview', { long_edge: 512 });
    const img = (x.r.content || []).find(c => c.type === 'image');
    check('get_preview returns a JPEG through the relay', img && img.mimeType === 'image/jpeg' && Buffer.from(img.data, 'base64').subarray(0, 2).toString('hex') === 'ffd8', x.t.slice(0, 200));
    const dl = page.waitForEvent('download', { timeout: 60000 });
    x = await call('export_photo', { name: 'hosted', format: 'png', long_edge: 400 });
    const d = await dl.catch(() => null);
    check('export_photo downloads in the browser', !x.r.isError && /"downloaded":"hosted\.png"/.test(x.t) && d && d.suggestedFilename() === 'hosted.png', x.t.slice(0, 200));

    // the setting is kept: a reload reconnects by itself
    await page.reload({ waitUntil: 'load' });
    let ok = false; for (let i = 0; i < 60 && !ok; i++) { ok = relay.status().connected; if (!ok) await sleep(500); }
    check('after a reload the tab reconnects by itself', ok);
    x = await call('get_photo_state');
    check('and the agent can use it again', !x.r.isError && /exposure/.test(x.t), x.t.slice(0, 200));

    // forget: the relay is told the tab has gone
    await page.click('#b-more'); await page.click('#m-relay'); await page.click('#relay-forget');
    ok = false; for (let i = 0; i < 20 && !ok; i++) { ok = !relay.status().connected; if (!ok) await sleep(250); }
    check('Disconnect and forget leaves the relay', ok);
    x = await call('relay_status');
    check('relay_status then says no tab', JSON.parse(x.t).connected === false, x.t);
    check('and the setting is gone', await page.evaluate(() => localStorage.getItem('lumens.agentRelay') === null));
  } catch (e) { check('suite ran', false, String(e && e.stack || e)); }
  if (client) await client.close().catch(() => {});
  await browser.close();
}

const relay = createRelay({ token: TOKEN });
await new Promise(r => relay.server.listen(RELAY_PORT, '127.0.0.1', r));
await new Promise(r => site.listen(PORT, '127.0.0.1', r));
for (const name of which.length ? which : ['chromium', 'firefox']) await runSuite(name, relay);
await relay.close(); site.close();
console.log(failures ? failures + ' failed' : 'all passed');
process.exit(failures ? 1 : 0);
