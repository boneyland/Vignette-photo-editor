// End-to-end: serve.mjs + headless Chrome page + @mcp-b/webmcp-local-relay over stdio + an MCP client.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// usage: npm test   (needs Chrome or Chromium; CHROME=/path/to/chrome to choose one). Uses port 8080 and relay port 9333.
import os from 'node:os';
import path from 'node:path';
const APP = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vignette-e2e-')), PHOTOS = TMP + '/photos', EXPORTS = TMP + '/exports';
fs.mkdirSync(PHOTOS + '/trip', { recursive: true }); fs.mkdirSync(EXPORTS);
fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/trip/field.png');
const ISO = !process.argv.includes('--no-isolation');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, info) => { results.push({ name, ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : '')); };

const srv = spawn('node', [APP + '/serve.mjs', '--port', '8080', '--photos', PHOTOS, '--exports', EXPORTS, ...(ISO ? [] : ['--no-isolation'])], { stdio: ['ignore', 'pipe', 'inherit'] });
await sleep(800);

const transport = new StdioClientTransport({ command: new URL('../node_modules/.bin/webmcp-local-relay', import.meta.url).pathname, args: ['--widget-origin', 'http://localhost:8080,http://127.0.0.1:8080'], stderr: 'pipe' });
const client = new Client({ name: 'e2e', version: '1.0.0' });
await client.connect(transport);
transport.stderr?.on('data', d => process.env.DEBUG && process.stderr.write('[relay] ' + d));

const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage();
const errs = []; page.on('pageerror', e => errs.push(String(e))); page.on('console', m => { if (/vignette-agent|webmcp/i.test(m.text())) console.log('[page]', m.text()); });
await page.goto('http://localhost:8080/', { waitUntil: 'load' });
const iso = await page.evaluate(() => crossOriginIsolated);
console.log('crossOriginIsolated:', iso, ' webgl2:', await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2')));

let names = [];
for (let i = 0; i < 60; i++) { const t = await client.listTools(); names = t.tools.map(x => x.name); if (names.includes('open_photo')) break; await sleep(500); }
check('relay lists the page tools', ['open_photo', 'set_adjustments', 'get_preview', 'export_photo', 'add_mask'].every(n => names.includes(n)), names.join(','));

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

// a hidden tab gets no animation frames: the tools must still finish
const hidden = await browser.newPage(); await hidden.goto('about:blank'); await hidden.bringToFront();
const vis = await page.evaluate(() => document.visibilityState);
const t0 = Date.now(); x = await Promise.race([call('set_adjustments', { values: { contrast: 15 } }), sleep(20000).then(() => ({ r: { isError: true }, t: 'timeout' }))]);
check('works while the tab is in the background (' + vis + ')', !x.r.isError, (Date.now() - t0) + ' ms ' + x.t.slice(0, 80));

// another site may not save files through the server
const r = await fetch('http://localhost:8080/api/exports?name=x.jpg', { method: 'POST', headers: { origin: 'https://evil.example' }, body: 'x' });
check('exports refuse other origins', r.status === 403, 'HTTP ' + r.status);
const http = await import('node:http');
const code = await new Promise(res => http.get({ host: '127.0.0.1', port: 8080, path: '/', headers: { host: 'evil.example:8080' } }, r => { r.resume(); res(r.statusCode); }).on('error', () => res(0)));
check('server refuses foreign Host headers (DNS rebinding)', code === 421, 'HTTP ' + code);

check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
await browser.close(); await client.close(); srv.kill();
const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
