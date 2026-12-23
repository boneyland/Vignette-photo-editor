// End-to-end for the hosted setup (render.yaml): the editor served as plain static files from a host that is not
// localhost (no photos or exports folder), paired through the Agent relay dialog with relay/server.mjs, and driven by
// an MCP client over streamable HTTP, as Claude on the web would.  node tests/relay-e2e.mjs [chromium|firefox] [connection]
//   The page is served as http://vignette.test:<port>/ (mapped to 127.0.0.1 inside the browser). PORT=… RELAY_PORT=… pick ports.
//   HEADED=1 runs headed (headless Firefox needs a GPU for WebGL2: HEADED=1 xvfb-run -a npm run test:relay-e2e).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { chromium, firefox } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createRelay } from '../relay/server.mjs';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';

const APP = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const PORT = +process.env.PORT || 8090,
  RELAY_PORT = +process.env.RELAY_PORT || 9390,
  HOST = 'vignette.test',
  ORIGIN = `http://${HOST}:${PORT}`;
const TOKEN = 'e2e-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
const HEADED = !!process.env.HEADED;
const which = process.argv.slice(2).filter(a => /^(chromium|firefox)$/.test(a));
const CONNECTION_ONLY = process.argv.includes('connection'); // just dropSuite(): the page against a stand-in relay
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0,
  current = '';
const check = (name, ok, info) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (ok || !info ? '' : '  ' + info));
  if (!ok) failures++;
};

// what Render's static site does: the published files with the headers from render.yaml, and nothing else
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
const PUBLISHED = /^\/(index\.html|thumb\.png|tests\/in-page\/test-hooks\.mjs|manifest\.webmanifest|sw\.js|(css|js|agent|lib|samples|icons)\/.+)$/;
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
  if (name === 'chromium')
    return chromium.launch({
      headless: !HEADED,
      executablePath: process.env.CHROME || undefined,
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
const text = r =>
  (r.content || [])
    .filter(c => c.type === 'text')
    .map(c => c.text)
    .join(' ');

async function runSuite(name, relay) {
  current = name;
  const browser = await launch(name);
  if (CONNECTION_ONLY) {
    await dropSuite(browser).catch(e => check('connection suite ran', false, String((e && e.stack) || e)));
    return browser.close();
  }
  let client;
  try {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await exposeHooks(page);
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
    }); // no first-run invite over the page
    page.on('pageerror', e => console.log('[pageerror]', String(e)));
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await page.waitForFunction(() => window.__vignetteAgent && window.__vignetteAgent.current(), null, { timeout: 60000 });
    check('page loads from a host that is not localhost', (await page.evaluate(() => location.hostname)) === HOST);
    check('the render.yaml headers make the page cross-origin isolated', await page.evaluate(() => crossOriginIsolated));
    check(
      'the agent script stays idle until a relay is set',
      await page.evaluate(() => !window.__vignetteAgentTools && window.__vignetteRelay.status().state === 'off'),
    );

    // pairing through the dialog: a wrong token first
    const pair = async token => {
      if (!(await page.$('#relay-url'))) {
        await page.click('#b-more');
        await page.click('#m-relay');
      }
      await page.fill('#relay-url', `http://127.0.0.1:${RELAY_PORT}`);
      await page.fill('#relay-token', token);
      await page.click('#relay-connect');
    };
    await pair('not-the-token-at-all');
    await page.waitForFunction(() => ['error', 'connected'].includes(document.querySelector('#relay-status').dataset.state), null, { timeout: 15000 });
    check(
      'a wrong token is refused and the dialog says so',
      await page.$eval('#relay-status', e => e.dataset.state === 'error' && /token/i.test(e.textContent)),
      await page.$eval('#relay-status', e => e.textContent),
    );
    await pair(TOKEN);
    await page.waitForFunction(() => document.querySelector('#relay-status').dataset.state === 'connected', null, { timeout: 15000 });
    check('the right token connects', relay.status().connected);

    client = new Client({ name: 'e2e', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${RELAY_PORT}/mcp/${encodeURIComponent(TOKEN)}`)));
    const names = (await client.listTools()).tools.map(t => t.name);
    check(
      'the agent lists the editor tools',
      ['set_adjustments', 'add_mask', 'get_photo_state', 'get_preview', 'export_photo', 'remove_halftone', 'relay_status'].every(n => names.includes(n)),
      names.join(','),
    );
    check(
      'folder tools are left out on a static host',
      !['list_photos', 'open_photo', 'add_layer', 'stack_photos'].some(n => names.includes(n)),
      names.join(','),
    );

    const call = async (n, args) => {
      const r = await client.callTool({ name: n, arguments: args || {} });
      return { r, t: text(r) };
    };
    let x = await call('set_adjustments', { values: { exposure: 0.4, temp: 15 }, why: 'Brighter and warmer.' });
    check('set_adjustments through the hosted relay', !x.r.isError && /applied/.test(x.t), x.t.slice(0, 200));
    x = await call('get_photo_state');
    check('get_photo_state reflects the edit', /"exposure":0\.4/.test(x.t), x.t.slice(0, 200));
    const hist = await page.evaluate(() => (document.querySelector('#hist-list') ? document.querySelector('#hist-list').textContent : ''));
    check('the edit lands in History labelled Claude', /Claude/.test(hist), hist.slice(0, 200));
    x = await call('get_preview', { long_edge: 512 });
    const img = (x.r.content || []).find(c => c.type === 'image');
    check(
      'get_preview returns a JPEG through the relay',
      img && img.mimeType === 'image/jpeg' && Buffer.from(img.data, 'base64').subarray(0, 2).toString('hex') === 'ffd8',
      x.t.slice(0, 200),
    );
    const dl = page.waitForEvent('download', { timeout: 60000 });
    x = await call('export_photo', { name: 'hosted', format: 'png', long_edge: 400 });
    const d = await dl.catch(() => null);
    check(
      'export_photo downloads in the browser',
      !x.r.isError && /"downloaded":"hosted\.png"/.test(x.t) && d && d.suggestedFilename() === 'hosted.png',
      x.t.slice(0, 200),
    );

    // the setting is kept: a reload reconnects by itself
    await page.reload({ waitUntil: 'load' });
    let ok = false;
    for (let i = 0; i < 60 && !ok; i++) {
      ok = relay.status().connected;
      if (!ok) await sleep(500);
    }
    check('after a reload the tab reconnects by itself', ok);
    x = await call('get_photo_state');
    check('and the agent can use it again', !x.r.isError && /exposure/.test(x.t), x.t.slice(0, 200));

    // forget: the relay is told the tab has gone
    await page.click('#b-more');
    await page.click('#m-relay');
    await page.click('#relay-forget');
    ok = false;
    for (let i = 0; i < 20 && !ok; i++) {
      ok = !relay.status().connected;
      if (!ok) await sleep(250);
    }
    check('Disconnect and forget leaves the relay', ok);
    x = await call('relay_status');
    check('relay_status then says no tab', JSON.parse(x.t).connected === false, x.t);
    check('and the setting is gone', await page.evaluate(() => localStorage.getItem('lumens.agentRelay') === null));
  } catch (e) {
    check('suite ran', false, String((e && e.stack) || e));
  }
  if (client) await client.close().catch(() => {});
  await autoSuite(browser).catch(e => check('auto suite ran', false, String((e && e.stack) || e)));
  await dropSuite(browser).catch(e => check('connection suite ran', false, String((e && e.stack) || e)));
  await browser.close();
}

// the page's side when the relay refuses it for now, goes silent, drops it mid-call or gives the session to another tab:
// a stand-in relay inside the browser (routeWebSocket) and Playwright's clock, so that no minute is waited for
async function dropSuite(browser) {
  const open = async blocked => {
    const context = await browser.newContext();
    await context.route('**/relay.json', r =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'cross-origin-resource-policy': 'same-origin' },
        body: JSON.stringify({ url: 'https://relay.test' }),
      }),
    );
    const page = await context.newPage();
    const relay = { mode: 'ok', pong: true, hellos: [], results: [], ws: null };
    await page.routeWebSocket('wss://relay.test/page', ws => {
      ws.onMessage(d => {
        const m = JSON.parse(String(d)),
          say = o => ws.send(JSON.stringify(o));
        if (m.type === 'hello') {
          relay.hellos.push(m.session);
          relay.ws = ws;
          if (relay.mode === 'ok') return say({ type: 'hello/accepted', code: 'ABCD-2345' });
          say({ type: 'hello/rejected', reason: relay.mode, message: 'Refused: ' + relay.mode + '.' });
          ws.close({ code: relay.mode === 'token' ? 4401 : 4429, reason: 'refused' });
        }
        if (m.type === 'ping' && relay.pong) say({ type: 'pong' });
        if (m.type === 'result') relay.results.push(m.callId);
      });
    });
    await page.clock.install();
    await exposeHooks(page);
    await page.addInitScript(blocked => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
      if (blocked)
        for (const k of ['getItem', 'setItem', 'removeItem'])
          Storage.prototype[k] = () => {
            throw new DOMException('blocked', 'SecurityError');
          };
      // how many listeners wait for the relay's events
      window.__relayListeners = 0;
      const add = window.addEventListener,
        del = window.removeEventListener;
      window.addEventListener = function (t, ...a) {
        if (t === 'vignette-relay') window.__relayListeners++;
        return add.call(this, t, ...a);
      };
      window.removeEventListener = function (t, ...a) {
        if (t === 'vignette-relay') window.__relayListeners--;
        return del.call(this, t, ...a);
      };
    }, !!blocked);
    page.on('pageerror', e => console.log('[pageerror]', String(e)));
    const status = () => page.evaluate(() => window.__vignetteRelay.status());
    const until = (state, ms = 15000) =>
      page
        .waitForFunction(s => window.__vignetteRelay && window.__vignetteRelay.status().state === s, state, { timeout: ms, polling: 100 })
        .then(
          () => true,
          () => false,
        );
    const skip = async ms => {
      await page.clock.fastForward(ms);
      await sleep(400);
    };
    return { context, page, relay, status, until, skip };
  };
  const dialog = async page => {
    await page.click('#b-more');
    await page.click('#m-relay');
  };

  let t = await open();
  try {
    const { page, relay, status, until, skip } = t;
    for (const mode of ['rate', 'busy']) {
      relay.mode = mode;
      const n = relay.hellos.length;
      if (!n) await page.goto(ORIGIN + '/', { waitUntil: 'load' });
      else await page.evaluate(() => window.__vignetteRelay.apply());
      const waiting = await until('waiting', 60000);
      check(
        `a refusal for now (${mode}) waits, and says why`,
        waiting && /Refused: .*Trying again/.test((await status()).message),
        JSON.stringify(await status()),
      );
      await skip(30000);
      await page.evaluate(() => {
        window.dispatchEvent(new Event('online'));
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await sleep(400);
      check(
        `(${mode}) nothing is sent within the minute, also when the tab is shown or back online`,
        relay.hellos.length === n + 1,
        relay.hellos.length + ' hellos',
      );
      relay.mode = 'ok';
      await skip(61000);
      check(`(${mode}) the tab connects by itself afterwards`, await until('connected'), JSON.stringify(await status()));
    }
    relay.mode = 'token';
    await page.evaluate(() => window.__vignetteRelay.apply());
    await until('error');
    let n = relay.hellos.length;
    await skip(120000);
    check('a refused token is final', (await status()).state === 'error' && relay.hellos.length === n);
    relay.mode = 'ok';
    await page.evaluate(() => window.__vignetteRelay.apply());
    await until('connected');

    // a socket that died without a close event
    n = relay.hellos.length;
    for (let i = 0; i < 5; i++) await skip(30000);
    check('a relay that answers its pings keeps the connection', relay.hellos.length === n);
    relay.pong = false;
    for (let i = 0; i < 4; i++) await skip(30000);
    relay.pong = true;
    await skip(2000);
    check(
      'one that has gone silent is left, and the tab connects again',
      (await until('connected')) && relay.hellos.length > n,
      relay.hellos.length - n + ' new hellos',
    );

    // two calls, the second still queued behind the first one's animation when the connection ends
    const ends = {
      'the socket closes': () => relay.ws.close({ code: 1012, reason: 'restart' }),
      'agents are signed out': () => page.evaluate(() => window.__vignetteRelay.newSession()),
      'the relay is turned off': () => page.evaluate(() => window.__vignetteRelay.setAuto(false)),
      'another tab takes over': () => relay.ws.send(JSON.stringify({ type: 'replaced' })),
    };
    let i = 0;
    for (const [what, end] of Object.entries(ends)) {
      i++;
      const adj = (id, values) => relay.ws.send(JSON.stringify({ type: 'invoke', callId: id, toolName: 'set_adjustments', args: { values, why: 'Test.' } }));
      const vals = () =>
        page.evaluate(() => {
          const a = window.__vignetteAgent.state().settings_changed_from_neutral;
          return [a.exposure || 0, a.contrast || 0];
        });
      const before = await vals();
      adj('a' + i, { exposure: i / 10 });
      adj('b' + i, { contrast: i * 10 });
      await sleep(300);
      await end();
      await sleep(3500);
      const after = await vals();
      check(`when ${what}, a call under way lands and a queued one does not`, after[0] === i / 10 && after[1] === before[1], JSON.stringify([before, after]));
      if (what === 'another tab takes over') break;
      await page.evaluate(() => window.__vignetteRelay.setAuto(true));
      await until('connected');
    }

    // taken over: off until the person asks for it back
    relay.ws.close({ code: 4000, reason: 'replaced' });
    n = relay.hellos.length;
    await skip(120000);
    check('a tab that was taken over does not take the session back by itself', (await status()).state === 'off' && relay.hellos.length === n);
    const idle = await page.evaluate(() => window.__relayListeners);
    await dialog(page);
    check('its dialog offers Reconnect', await page.isVisible('#relay-reconnect'));
    await page.click('#relay-reconnect');
    check('Reconnect connects it', (await until('connected')) && relay.hellos.length === n + 1);
    check(
      'and then goes, with the focus kept in the dialog',
      await page.evaluate(() => document.querySelector('#relay-reconnect').hidden && !!document.activeElement.closest('.dlg')),
    );
    await page.keyboard.press('Escape');
    for (let k = 0; k < 3; k++) {
      await dialog(page);
      await page.keyboard.press('Escape');
    }
    const left = await page.evaluate(() => window.__relayListeners);
    check('a closed dialog leaves no listener behind', left === idle, idle + ' then ' + left);
  } finally {
    await t.context.close();
  }

  // localStorage blocked: the session lasts as long as the page
  t = await open(true);
  try {
    const { page, relay, until, skip } = t;
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    check('storage blocked: the tab connects', await until('connected', 60000));
    relay.ws.close({ code: 1012, reason: 'restart' });
    await until('waiting');
    await skip(2000);
    await until('connected');
    check('storage blocked: a reconnect keeps the session', relay.hellos.length === 2 && relay.hellos[0] === relay.hellos[1], relay.hellos.length + ' hellos');
    await page.evaluate(() => window.__vignetteRelay.newSession());
    await until('connected');
    check('storage blocked: Sign agents out still starts a new one', relay.hellos.length === 3 && relay.hellos[2] !== relay.hellos[1]);
    await page.evaluate(() => window.__vignetteRelay.setAuto(false));
    await sleep(500);
    check(
      'storage blocked: Turn off turns it off',
      await page.evaluate(() => window.__vignetteRelay.status().state === 'off' && window.__vignetteRelay.status().autoOff),
    );
  } finally {
    await t.context.close();
  }
}

// a deployment that names its relay (relay.json): each visitor's tab gets a private session with no setup, and an
// agent signed in with OAuth and that tab's code drives that tab only
async function autoSuite(browser) {
  const R = `http://127.0.0.1:${RELAY_PORT}`,
    CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
  const open = async () => {
    const context = await browser.newContext({ acceptDownloads: true });
    await context.route('**/relay.json', r =>
      r.fulfill({ status: 200, contentType: 'application/json', headers: { 'cross-origin-resource-policy': 'same-origin' }, body: JSON.stringify({ url: R }) }),
    );
    const page = await context.newPage();
    await exposeHooks(page);
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
    });
    page.on('pageerror', e => console.log('[pageerror]', String(e)));
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await page.waitForFunction(
      () => window.__vignetteRelay && window.__vignetteRelay.status().state === 'connected' && window.__vignetteRelay.status().code,
      null,
      { timeout: 60000 },
    );
    return { context, page };
  };
  const codeOf = async page => {
    await page.bringToFront(); // two tabs are open; a background tab in headed Firefox never settles for click()
    if (!(await page.$('#relay-code'))) {
      await page.click('#b-more');
      await page.click('#m-relay');
    }
    await page.waitForFunction(() => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(document.querySelector('#relay-code').textContent), null, { timeout: 10000 });
    return page.$eval('#relay-code', e => e.textContent);
  };
  // what Claude does: register, send the user to the consent page (where they type the code), exchange the code
  async function signIn(code) {
    const reg = await (
      await fetch(R + '/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ redirect_uris: [CALLBACK], client_name: 'Claude' }),
      })
    ).json();
    const v = crypto.randomBytes(32).toString('base64url'),
      c = crypto.createHash('sha256').update(v).digest('base64url');
    const html = await (
      await fetch(
        R +
          '/oauth/authorize?' +
          new URLSearchParams({
            response_type: 'code',
            client_id: reg.client_id,
            redirect_uri: CALLBACK,
            code_challenge: c,
            code_challenge_method: 'S256',
            state: 's',
          }),
      )
    ).text();
    const request = /name="request" value="([^"]+)"/.exec(html)[1];
    const res = await fetch(R + '/oauth/authorize', {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ request, code, action: 'approve' }),
    });
    const back = res.headers.get('location');
    if (!back) return null;
    const t = await (
      await fetch(R + '/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: new URL(back).searchParams.get('code'),
          redirect_uri: CALLBACK,
          client_id: reg.client_id,
          code_verifier: v,
        }),
      })
    ).json();
    return t.access_token;
  }
  const A = await open(),
    B = await open();
  let ca;
  try {
    check("auto: a tab connects to the deployment's relay by itself", true);
    const codeA = await codeOf(A.page),
      codeB = await codeOf(B.page);
    check('auto: the dialog shows a pairing code, different for each visitor', codeA !== codeB, codeA + ' ' + codeB);
    check('auto: the dialog shows the address to add in Claude', (await A.page.$eval('#relay-mcp-url', e => e.value)) === R + '/mcp');
    const tok = await signIn(codeA);
    check("auto: OAuth with the tab's code gives a token", !!tok);
    await A.page.waitForFunction(() => /can now use this editor/.test(document.querySelector('#toast').textContent), null, { timeout: 5000 }).catch(() => {});
    check('auto: the tab says an agent connected', /can now use this editor/.test(await A.page.$eval('#toast', e => e.textContent)));
    const newCode = await A.page.$eval('#relay-code', e => e.textContent);
    check('auto: the dialog shows a fresh code after one is used', newCode !== codeA && /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(newCode), newCode);
    ca = new Client({ name: 'e2e-auto', version: '1' });
    await ca.connect(new StreamableHTTPClientTransport(new URL(R + '/mcp'), { requestInit: { headers: { authorization: 'Bearer ' + tok } } }));
    const r = await ca.callTool({ name: 'set_adjustments', arguments: { values: { exposure: 0.3 }, why: 'Brighter.' } });
    check('auto: the signed-in agent edits its own tab', !r.isError && /applied/.test(text(r)), text(r).slice(0, 200));
    const hist = p => p.evaluate(() => (document.querySelector('#hist-list') ? document.querySelector('#hist-list').textContent : ''));
    check('auto: the edit lands in that tab only', /Claude/.test(await hist(A.page)) && !/Claude/.test(await hist(B.page)));
    await A.page.click('#relay-new-session');
    await A.page.waitForFunction(() => window.__vignetteRelay.status().state === 'connected', null, { timeout: 15000 });
    const r2 = await ca.callTool({ name: 'get_photo_state', arguments: {} });
    check('auto: Sign agents out cuts the agent off', r2.isError && /No Vignette tab/.test(text(r2)), text(r2).slice(0, 200));
    await A.page.click('#relay-toggle');
    await A.page.waitForFunction(() => window.__vignetteRelay.status().state === 'off', null, { timeout: 5000 }).catch(() => {});
    check(
      'auto: Turn off disconnects and is remembered',
      await A.page.evaluate(() => window.__vignetteRelay.status().state === 'off' && localStorage.getItem('lumens.agentRelayOff') === 'true'),
    );
  } finally {
    if (ca) await ca.close().catch(() => {});
    await A.context.close();
    await B.context.close();
  }
}

const relay = createRelay({ token: TOKEN });
await new Promise(r => relay.server.listen(RELAY_PORT, '127.0.0.1', r));
await new Promise(r => site.listen(PORT, '127.0.0.1', r));
for (const name of which.length ? which : ['chromium', 'firefox']) await runSuite(name, relay);
await relay.close();
site.close();
console.log(failures ? failures + ' failed' : 'all passed');
process.exit(failures ? 1 : 0);
