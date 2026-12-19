// Where the WebMCP tools are registered: on document.modelContext (current spec, and the polyfill) and on
// navigator.modelContext (earlier builds, such as Opera with its WebMCP flag), each object once.
// The browser's own API is stood in for by fakes that count registrations.  node tests/webmcp-native-e2e.mjs [chromium|firefox]
//   The page is served as plain static files from http://vignette.test:<port>/ (not localhost, no relay.json), and from
//   http://127.0.0.1:<port>/ for the localhost case. PORT=… picks the port. HEADED=1 runs headed.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';

const APP = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const PORT = +process.env.PORT || 8091,
  HOST = 'vignette.test',
  ORIGIN = `http://${HOST}:${PORT}`,
  LOCAL = `http://127.0.0.1:${PORT}`;
const HEADED = !!process.env.HEADED;
const which = process.argv.slice(2).filter(a => /^(chromium|firefox)$/.test(a));
let failures = 0,
  current = '';
const check = (name, ok, info) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (ok || !info ? '' : '  ' + info));
  if (!ok) failures++;
};

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
};
const PUBLISHED = /^\/(index\.html|thumb\.png|tests\/in-page\/test-hooks\.mjs|(css|js|agent|lib|samples)\/.+)$/;
const site = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname),
    rel = p === '/' ? '/index.html' : p;
  const f = path.join(APP, rel);
  const h = {
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp',
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-cache',
  };
  if (!PUBLISHED.test(rel) || rel.includes('..') || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
    res.writeHead(404, { ...h, 'content-type': 'text/html' });
    return res.end('<h1>Not found</h1>');
  }
  res.writeHead(200, { ...h, 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

async function launch(name) {
  // channel 'chromium' (new headless, the full browser): the headless shell ignores --unsafely-treat-insecure-origin-as-secure,
  // and the polyfill only installs itself in a secure context
  if (name === 'chromium')
    return chromium.launch({
      headless: !HEADED,
      ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chromium' }),
      args: [...CHROME_GL, `--host-resolver-rules=MAP ${HOST} 127.0.0.1`, `--unsafely-treat-insecure-origin-as-secure=${ORIGIN}`],
    });
  return firefox.launch({
    headless: !HEADED,
    firefoxUserPrefs: {
      'webgl.force-enabled': true,
      'network.dns.localDomains': HOST,
      'dom.securecontext.allowlist': HOST,
      'network.proxy.allow_hijacking_localhost': false,
    },
    ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}),
  });
}

// runs in the page before anything else: stand-ins for the browser's own WebMCP, as the case asks
function fakes(mode) {
  try {
    localStorage.setItem('lumens.inviteOff', 'true');
  } catch (e) {}
  const make = label => {
    const mc = new EventTarget();
    mc.calls = [];
    mc.label = label;
    mc.registerTool = async tool => {
      mc.calls.push(tool.name);
      return { unregister() {} };
    };
    mc.unregisterTool = () => {};
    mc.getTools = async () => [];
    return mc;
  };
  const put = (obj, mc) => Object.defineProperty(obj, 'modelContext', { value: mc, configurable: true, enumerable: true });
  window.__fake = {};
  if (mode === 'navigator') put(navigator, (window.__fake.nav = make('navigator')));
  if (mode === 'navigator-provide') {
    // the earliest drafts: provideContext({ tools }) only
    const mc = {
      calls: [],
      provideContext({ tools }) {
        mc.calls.push(...tools.map(t => t.name));
      },
    };
    put(navigator, (window.__fake.nav = mc));
  }
  if (mode === 'document') put(document, (window.__fake.doc = make('document')));
  if (mode === 'same') {
    const mc = make('both');
    window.__fake.doc = window.__fake.nav = mc;
    put(document, mc);
    put(navigator, mc);
  }
  if (mode === 'both') {
    put(document, (window.__fake.doc = make('document')));
    put(navigator, (window.__fake.nav = make('navigator')));
  }
}

async function open(context, url, mode, noRelayJson) {
  const page = await context.newPage();
  if (noRelayJson) await page.route('**/relay.json', r => r.abort()); // as when the tab loaded offline
  await exposeHooks(page);
  await page.addInitScript(fakes, mode);
  page.on('pageerror', e => console.log('[pageerror]', String(e)));
  if (process.env.DEBUG)
    page.on('console', m => {
      if (/vignette-agent|WebModelContext|BrowserMcp/.test(m.text())) console.log('[console]', m.text().slice(0, 300));
    });
  await page.goto(url + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__vignetteAgent && window.__vignetteAgent.current(), null, { timeout: 60000 });
  return page;
}
const settle = page => page.waitForFunction(() => window.__vignetteWebMCPInfo, null, { timeout: 30000 }).then(() => page.waitForTimeout(500));
const counts = page =>
  page.evaluate(() => {
    const tally = a => {
      const m = {};
      for (const n of a || []) m[n] = (m[n] || 0) + 1;
      return m;
    };
    const f = window.__fake;
    return {
      tools: window.__vignetteAgentTools || null,
      info: window.__vignetteWebMCPInfo || null,
      doc: f.doc ? tally(f.doc.calls) : null,
      nav: f.nav ? tally(f.nav.calls) : null,
      same: !!navigator.modelContext && navigator.modelContext === document.modelContext,
      hasDoc: !!document.modelContext,
      hasNav: !!navigator.modelContext,
      secure: isSecureContext,
    };
  });
const once = (m, tools) => !!m && !!tools && tools.length > 0 && tools.every(n => m[n] === 1) && Object.keys(m).length === tools.length;

async function runSuite(name) {
  current = name;
  const browser = await launch(name);
  try {
    const context = await browser.newContext();
    const real = await (async () => {
      const p = await context.newPage();
      await p.goto(ORIGIN + '/thumb.png').catch(() => {});
      const r = await p.evaluate(() => ({ doc: 'modelContext' in document, nav: 'modelContext' in navigator }));
      await p.close();
      return r;
    })();
    console.log(`[${name}] built-in WebMCP: document ${real.doc}, navigator ${real.nav}`);

    let page = await open(context, ORIGIN, 'none');
    await page.waitForTimeout(1500);
    let c = await counts(page);
    if (!real.doc && !real.nav)
      check('off localhost with no WebMCP and no relay, nothing loads', !c.tools && !c.info && !c.hasDoc && !c.hasNav, JSON.stringify(c));
    await page.close();

    page = await open(context, ORIGIN, 'navigator');
    await settle(page);
    c = await counts(page);
    check('navigator.modelContext only (older Opera): the tools go there, once each', once(c.nav, c.tools), JSON.stringify(c.nav));
    if (c.secure)
      check(
        'navigator.modelContext only: document.modelContext (the polyfill) has them too',
        c.hasDoc && c.info.document === c.tools.length,
        JSON.stringify(c.info),
      );
    else check('the page is a secure context (needed to check the polyfill)', false, 'the browser ignored --unsafely-treat-insecure-origin-as-secure');
    await page.close();

    page = await open(context, ORIGIN, 'navigator-provide');
    await settle(page);
    c = await counts(page);
    check('navigator.modelContext with provideContext only: given the tools once', once(c.nav, c.tools), JSON.stringify(c.nav));
    await page.close();

    page = await open(context, ORIGIN, 'document');
    await settle(page);
    c = await counts(page);
    check('document.modelContext only (current spec): the browser gets the tools once each, through the polyfill', once(c.doc, c.tools), JSON.stringify(c.doc));
    check('document.modelContext only: navigator.modelContext shows the same object', c.same, JSON.stringify(c.info));
    await page.close();

    page = await open(context, ORIGIN, 'same');
    await settle(page);
    c = await counts(page);
    check('both names on one object: no double registration', once(c.doc, c.tools), JSON.stringify(c.doc));
    await page.close();

    page = await open(context, ORIGIN, 'both');
    await settle(page);
    c = await counts(page);
    check('two separate objects: each gets the tools once', once(c.doc, c.tools) && once(c.nav, c.tools), JSON.stringify({ doc: c.doc, nav: c.nav }));
    await page.close();

    // loaded offline (relay.json out of reach): the 'online' event runs start() again, which must not register the tools a second time
    page = await open(context, ORIGIN, 'both', true);
    await settle(page);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(1500);
    c = await counts(page);
    check('coming back online does not register the tools again', once(c.doc, c.tools) && once(c.nav, c.tools), JSON.stringify({ doc: c.doc, nav: c.nav }));
    await page.close();

    if (!real.doc && !real.nav) {
      page = await open(context, LOCAL, 'none');
      await settle(page);
      c = await counts(page);
      check(
        'localhost without WebMCP: the polyfill serves the tools on both names',
        c.hasDoc && c.same && c.info.document === c.tools.length,
        JSON.stringify(c.info),
      );
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

await new Promise(r => site.listen(PORT, '127.0.0.1', r));
try {
  for (const name of which.length ? which : ['chromium', 'firefox']) {
    try {
      await runSuite(name);
    } catch (e) {
      check('suite ran', false, (e && e.stack) || String(e));
    }
  }
} finally {
  site.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
