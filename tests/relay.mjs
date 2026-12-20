// The hosted relay (relay/server.mjs) without a browser: a stand-in editor tab over WebSocket and a real MCP client
// over streamable HTTP. Checks pairing, the token on both sides, forwarding calls and results, one tab at a time,
// origins, and what agents see when no tab is connected.  node tests/relay.mjs
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import crypto from 'node:crypto';
import { createRelay } from '../relay/server.mjs';

const TOKEN = 'test-token/with+base64=chars0123',
  ORIGIN = 'https://vignette.example';
let failures = 0;
const check = (name, ok, info) => {
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok || info == null ? '' : '  ' + info));
  if (!ok) failures++;
};
const wait = ms => new Promise(r => setTimeout(r, ms));

const relay = createRelay({ token: TOKEN, allowedOrigins: [ORIGIN, 'http://localhost:8080'], trustProxyHops: 1, callTimeoutMs: 1500, waitTabMs: 300 });
await new Promise(r => relay.server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + relay.server.address().port;

const TOOLS = [
  { name: 'get_photo_state', description: 'state', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'set_adjustments', description: 'adjust', inputSchema: { type: 'object', properties: { exposure: { type: 'number' } } } },
  { name: 'slow', description: 'never answers', inputSchema: { type: 'object', properties: {} } },
];
// a stand-in editor tab: answers invoke with an echo of the call
function tab({ token = TOKEN, session, origin = ORIGIN, tools = TOOLS, title = 'Vignette', at = base, xff } = {}) {
  return new Promise(resolve => {
    const ws = new WebSocket(at.replace('http', 'ws') + '/page', { headers: { origin, ...(xff ? { 'x-forwarded-for': xff } : {}) } });
    const t = { ws, msgs: [], closed: null, calls: [] };
    ws.on('open', () =>
      ws.send(
        JSON.stringify(
          session
            ? { type: 'hello', session, tabId: 'x', title, url: origin + '/', tools }
            : { type: 'hello', token, tabId: 'x', title, url: origin + '/', tools },
        ),
      ),
    );
    ws.on('message', d => {
      const m = JSON.parse(String(d));
      t.msgs.push(m);
      if (m.type === 'hello/accepted' || m.type === 'hello/rejected') resolve(t);
      if (m.type === 'invoke') {
        t.calls.push(m);
        if (m.toolName !== 'slow')
          ws.send(
            JSON.stringify({
              type: 'result',
              callId: m.callId,
              result: { content: [{ type: 'text', text: JSON.stringify({ tool: m.toolName, args: m.args, title }) }] },
            }),
          );
      }
    });
    ws.on('close', code => {
      t.closed = code;
      resolve(t);
    });
    ws.on('unexpected-response', (req, res) => {
      t.closed = res.statusCode;
      resolve(t);
    });
    ws.on('error', () => {});
  });
}
async function agent(url, headers) {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(url), headers ? { requestInit: { headers } } : undefined));
  return c;
}
const textOf = r => (r.content || []).map(x => x.text).join('');

try {
  // health and the token on the agent side
  check('health check answers', (await fetch(base + '/healthz')).status === 200);
  check(
    'MCP without a token is refused',
    (await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 401,
  );
  check(
    'MCP with a wrong token is refused',
    (await fetch(base + '/mcp/nope', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 401,
  );
  check(
    'MCP with a wrong bearer is refused',
    (await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer nope' }, body: '{}' })).status === 401,
  );

  // no tab yet: agents see the status tool and a clear error
  const a = await agent(base + '/mcp/' + encodeURIComponent(TOKEN));
  let names = (await a.listTools()).tools.map(t => t.name);
  check('without a tab only relay_status is listed', names.join() === 'relay_status', names.join());
  let r = await a.callTool({ name: 'relay_status', arguments: {} });
  check('relay_status says no tab', JSON.parse(textOf(r)).connected === false, textOf(r));
  r = await a.callTool({ name: 'get_photo_state', arguments: {} });
  check('a call without a tab explains how to connect one', r.isError && /Agent relay/.test(textOf(r)), textOf(r));

  // the token on the page side, and origins
  let bad = await tab({ token: 'wrong-token-wrong-token' });
  check(
    'a tab with a wrong token is rejected',
    bad.msgs.some(m => m.type === 'hello/rejected'),
  );
  await wait(50);
  check('and its socket is closed', bad.closed === 4401, bad.closed);
  bad = await tab({ origin: 'https://evil.example' });
  check('a tab from another origin is refused', bad.closed === 403, bad.closed);

  // a paired tab: tools listed, calls forwarded both ways
  const t1 = await tab({ title: 'first' });
  check(
    'a tab with the token is accepted',
    t1.msgs.some(m => m.type === 'hello/accepted'),
  );
  const b = await agent(base + '/mcp', { authorization: 'Bearer ' + TOKEN });
  names = (await b.listTools()).tools.map(t => t.name);
  check(
    'the bearer agent lists the tab tools',
    ['relay_status', 'get_photo_state', 'set_adjustments'].every(n => names.includes(n)),
    names.join(),
  );
  r = await b.callTool({ name: 'set_adjustments', arguments: { exposure: 0.5 } });
  let body = JSON.parse(textOf(r));
  check('a call reaches the tab with its arguments', body.tool === 'set_adjustments' && body.args.exposure === 0.5 && body.title === 'first', textOf(r));
  r = await a.callTool({ name: 'nope', arguments: {} });
  check('an unknown tool is an error', r.isError === true, textOf(r));
  r = await b.callTool({ name: 'slow', arguments: {} });
  check('a call the tab never answers times out', r.isError && /timed out/.test(textOf(r)), textOf(r));
  check(
    'and the tab is told to cancel it',
    t1.msgs.some(m => m.type === 'cancel'),
  );

  // tools/changed
  t1.ws.send(JSON.stringify({ type: 'tools/changed', tools: [...TOOLS, { name: 'get_preview', description: 'p', inputSchema: { type: 'object' } }] }));
  await wait(50);
  names = (await b.listTools()).tools.map(t => t.name);
  check('tools/changed updates the list', names.includes('get_preview'), names.join());

  // one tab at a time: a newer one takes over
  const t2 = await tab({ title: 'second' });
  await wait(100);
  check('the older tab is told it was replaced', t1.msgs.some(m => m.type === 'replaced') && t1.closed === 4000, t1.closed);
  r = await b.callTool({ name: 'get_photo_state', arguments: {} });
  check('calls go to the newer tab', JSON.parse(textOf(r)).title === 'second', textOf(r));

  // a tab that leaves mid-call
  const pending = b.callTool({ name: 'slow', arguments: {} });
  await wait(100);
  t2.ws.close();
  r = await pending;
  check('a tab closing mid-call ends the call with an error', r.isError && /disconnected/.test(textOf(r)), textOf(r));
  names = (await a.listTools()).tools.map(t => t.name);
  check('the last tab tools stay listed while it is away', names.includes('slow'), names.join());

  // a socket that never says hello is closed
  const silent = new WebSocket(base.replace('http', 'ws') + '/page', { headers: { origin: ORIGIN } });
  const code = await new Promise(res => {
    silent.on('close', c => res(c));
    silent.on('error', () => {});
  });
  check('a tab that never sends hello is closed', code === 4401, code);

  // repeated wrong tokens are rate limited
  let last = 0;
  for (let i = 0; i < 12; i++)
    last = (await fetch(base + '/mcp/wrong' + i, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status;
  check('repeated wrong tokens are rate limited', last === 429, last);
  r = await fetch(base + '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + TOKEN },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  check('the right token still works from a rate-limited address', r.status === 200, r.status);
  const ok3 = await tab({ title: 'after-limit' });
  check(
    'and a tab with the right token still pairs',
    ok3.msgs.some(m => m.type === 'hello/accepted'),
    JSON.stringify(ok3.msgs),
  );
  ok3.ws.close();
  // a spoofed X-Forwarded-For entry does not get round the limit: the address is the last entry (the proxy's)
  last = 0;
  for (let i = 0; i < 12; i++)
    last = (
      await fetch(base + '/mcp/wrong' + i, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.' + i + ', 203.0.113.9' },
        body: '{}',
      })
    ).status;
  check('a spoofed X-Forwarded-For does not get round the limit', last === 429, last);

  // the address: the connection's own unless proxies are trusted, then the entry that many places from the end
  const wrongTo = async (url, xff) => {
    let st = 0;
    for (let i = 0; i < 12; i++)
      st = (await fetch(url + '/mcp/wrong' + i, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': xff(i) }, body: '{}' }))
        .status;
    return st;
  };
  const direct = createRelay({ token: TOKEN, waitTabMs: 0 });
  await new Promise(r => direct.server.listen(0, '127.0.0.1', r));
  check(
    'address: with no trusted proxy X-Forwarded-For is ignored',
    (await wrongTo('http://127.0.0.1:' + direct.server.address().port, i => '10.0.0.' + i)) === 429,
  );
  await direct.close();
  const two = createRelay({ token: TOKEN, waitTabMs: 0, trustProxyHops: 2 });
  await new Promise(r => two.server.listen(0, '127.0.0.1', r));
  const b2 = 'http://127.0.0.1:' + two.server.address().port;
  check(
    'address: with two trusted proxies the second from last is the client (same one: limited)',
    (await wrongTo(b2, i => '10.0.0.' + i + ', 203.0.113.9, 198.51.100.1')) === 429,
  );
  check(
    'address: with two trusted proxies a different second from last is a different client',
    (await wrongTo(b2, i => '1.1.1.1, 10.0.0.' + (i + 100) + ', 198.51.100.1')) === 401,
  );
  await two.close();

  // an expired but properly signed access token is told to refresh, and does not count as a wrong token
  const PU = 'https://relay.example',
    ex = createRelay({ token: TOKEN, waitTabMs: 0, publicUrl: PU });
  await new Promise(r => ex.server.listen(0, '127.0.0.1', r));
  const bx = 'http://127.0.0.1:' + ex.server.address().port;
  const okey = crypto.createHmac('sha256', TOKEN).update('vignette-relay oauth v1').digest();
  const b64 = b => Buffer.from(b).toString('base64url');
  const pl = b64(JSON.stringify({ t: 'access', c: 'x', sid: 'owner', aud: PU + '/mcp', exp: Math.floor(Date.now() / 1000) - 10, j: 'j' }));
  const old =
    'v1.' +
    pl +
    '.' +
    b64(
      crypto
        .createHmac('sha256', okey)
        .update('v1.' + pl)
        .digest(),
    );
  const post = auth => fetch(bx + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + auth }, body: '{}' });
  let er;
  for (let i = 0; i < 15; i++) er = await post(old);
  check(
    'expired access token: 401 with invalid_token however often, never 429',
    er.status === 401 && /invalid_token/.test(er.headers.get('www-authenticate') || ''),
    er.status,
  );
  check('expired access token: and a wrong token from the same address is still 401, not blocked', (await post('nope')).status === 401);
  await ex.close();

  // sockets that never say hello are few at a time
  const idle = [];
  for (let i = 0; i < 16; i++) {
    const w = new WebSocket(base.replace('http', 'ws') + '/page', { headers: { origin: ORIGIN, 'x-forwarded-for': '198.51.100.' + i } });
    w.on('error', () => {});
    idle.push(
      new Promise(res => {
        w.on('open', () => res(w));
        w.on('unexpected-response', () => res(null));
      }),
    );
  }
  const opened = (await Promise.all(idle)).filter(Boolean);
  const extra = await tab();
  check('pending sockets past the limit are refused', extra.closed === 503, extra.closed);
  for (const w of opened) w.terminate();
  await wait(100);
  const again = await tab({ title: 'after-pending' });
  check(
    'and accepted again once they go',
    again.msgs.some(m => m.type === 'hello/accepted'),
  );
  again.ws.close();

  // one address may not hold the pending slots of everyone else: three at a time
  const mine = [];
  const openIdle = xff =>
    new Promise(res => {
      const w = new WebSocket(base.replace('http', 'ws') + '/page', { headers: { origin: ORIGIN, 'x-forwarded-for': xff } });
      w.on('error', () => {});
      w.on('open', () => res(w));
      w.on('unexpected-response', (rq, rs) => res(rs.statusCode));
    });
  for (let i = 0; i < 3; i++) mine.push(await openIdle('203.0.113.50'));
  check(
    'pending sockets: one address gets three',
    mine.every(w => typeof w !== 'number'),
  );
  check('pending sockets: a fourth from it is refused with 429', (await openIdle('203.0.113.50')) === 429);
  const other = await openIdle('203.0.113.51');
  check('pending sockets: another address is not affected', typeof other !== 'number');
  for (const w of [...mine, other]) if (typeof w !== 'number') w.terminate();
  await wait(100);

  // before its hello is accepted a socket may send only a small frame; after, previews and exports of any size
  const big = await new Promise(res => {
    const w = new WebSocket(base.replace('http', 'ws') + '/page', { headers: { origin: ORIGIN } });
    w.on('error', () => {});
    w.on('open', () => w.send(JSON.stringify({ type: 'hello', session: crypto.randomBytes(24).toString('hex'), tools: [], pad: 'x'.repeat(3 * 1024 * 1024) })));
    w.on('close', code => res(code));
  });
  check('a hello frame over 2 MB closes the socket (1009)', big === 1009, big);
  const fat = await tab({ session: crypto.randomBytes(24).toString('hex') });
  const pongs = () => fat.msgs.filter(m => m.type === 'pong').length;
  fat.ws.send(JSON.stringify({ type: 'ping', pad: 'x'.repeat(5 * 1024 * 1024) }));
  await wait(500);
  check('an accepted tab may send a 5 MB frame', pongs() === 1 && fat.closed === null, pongs() + ' ' + fat.closed);
  fat.ws.close();

  // the tool list is bounded: descriptions are cut, a tool with a huge schema is dropped
  const bigTools = [
    { name: 'ok', description: 'd'.repeat(30000), inputSchema: { type: 'object', properties: {} } },
    { name: 'huge', description: 'x', inputSchema: { type: 'object', properties: { a: { description: 'y'.repeat(100000) } } } },
    { name: 'small', description: 'small', inputSchema: { type: 'object', properties: {} } },
  ];
  const bt = await tab({ tools: bigTools });
  const bc = await agent(base + '/mcp/' + encodeURIComponent(TOKEN)),
    bl = (await bc.listTools()).tools;
  check(
    'tool list: a long description is cut to 8000 characters',
    bl.find(t => t.name === 'ok')?.description.length === 8000,
    bl.find(t => t.name === 'ok')?.description.length,
  );
  check(
    'tool list: a tool whose schema is over 64 KB is dropped, the rest stay',
    !bl.some(t => t.name === 'huge') && bl.some(t => t.name === 'small'),
    bl.map(t => t.name).join(),
  );
  await bc.close();
  bt.ws.close();
  await wait(100);

  // private-session hellos are limited per address, so a reconnect loop cannot churn sessions
  let rate = null;
  for (let i = 0; i < 32 && !rate; i++) {
    const t = await tab({ session: crypto.randomBytes(24).toString('hex'), xff: '203.0.113.77' });
    const rj = t.msgs.find(m => m.type === 'hello/rejected');
    if (rj) rate = rj.reason;
    t.ws.close();
    await wait(10);
  }
  check('hellos: more than 30 a minute from one address are refused', rate === 'rate', rate);

  await a.close();
  await b.close();
} catch (e) {
  console.error(e);
  failures++;
}
await relay.close();

// a relay that has just started (redeploy, woken from sleep): tools/list waits for the tab to pair
try {
  const cold = createRelay({ token: TOKEN, waitTabMs: 5000 });
  await new Promise(r => cold.server.listen(0, '127.0.0.1', r));
  const cbase = 'http://127.0.0.1:' + cold.server.address().port;
  const c = await agent(cbase + '/mcp/' + encodeURIComponent(TOKEN));
  const listing = c.listTools();
  await wait(300);
  const ws = new WebSocket(cbase.replace('http', 'ws') + '/page', { headers: { origin: ORIGIN } });
  ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', token: TOKEN, tabId: 'x', title: 'late', url: ORIGIN, tools: TOOLS })));
  const t0 = Date.now(),
    names = (await listing).tools.map(t => t.name);
  check('after a cold start tools/list waits for the tab and lists its tools', names.includes('set_adjustments') && Date.now() - t0 < 3000, names.join());
  ws.close();
  await c.close();
  await cold.close();
} catch (e) {
  console.error(e);
  failures++;
}

// OAuth (relay/oauth.mjs): what a custom connector in the Claude apps does, signed in with RELAY_TOKEN on the consent page
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const form = o => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(o).toString(),
  redirect: 'manual',
});
const jpost = o => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) });
const requestField = html => (/name="request" value="([^"]+)"/.exec(html) || [])[1];
const pkce = () => {
  const v = crypto.randomBytes(32).toString('base64url');
  return { v, c: crypto.createHash('sha256').update(v).digest('base64url') };
};
const listRaw = (url, bearer) =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + bearer },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
// register, open the consent page and approve it; returns what the client holds after the redirect
async function signIn(obase, { redirect = CALLBACK, token = TOKEN } = {}) {
  const reg = await (
    await fetch(obase + '/oauth/register', jpost({ redirect_uris: [redirect], client_name: 'Claude', token_endpoint_auth_method: 'none' }))
  ).json();
  const { v, c } = pkce();
  const page = await fetch(
    obase +
      '/oauth/authorize?' +
      new URLSearchParams({
        response_type: 'code',
        client_id: reg.client_id,
        redirect_uri: redirect,
        code_challenge: c,
        code_challenge_method: 'S256',
        state: 'st8',
      }),
  );
  const res = await fetch(obase + '/oauth/authorize', form({ request: requestField(await page.text()), code: token, action: 'approve' }));
  const loc = res.headers.get('location') ? new URL(res.headers.get('location')) : null;
  return { clientId: reg.client_id, verifier: v, redirect, status: res.status, loc, code: loc && loc.searchParams.get('code') };
}
const exchange = (obase, s, extra) =>
  fetch(
    obase + '/oauth/token',
    form({ grant_type: 'authorization_code', code: s.code, redirect_uri: s.redirect, client_id: s.clientId, code_verifier: s.verifier, ...extra }),
  );
try {
  const o = createRelay({ token: TOKEN, waitTabMs: 0 });
  await new Promise(r => o.server.listen(0, '127.0.0.1', r));
  const obase = 'http://127.0.0.1:' + o.server.address().port;
  let r = await fetch(obase + '/mcp', jpost({}));
  const wa = r.headers.get('www-authenticate') || '';
  check(
    'oauth: /mcp without credentials answers 401 with resource_metadata',
    r.status === 401 && wa.includes('resource_metadata="' + obase + '/.well-known/oauth-protected-resource/mcp"'),
    wa,
  );
  const prm = await (await fetch(obase + '/.well-known/oauth-protected-resource/mcp')).json();
  check(
    'oauth: protected resource metadata names /mcp and this server',
    prm.resource === obase + '/mcp' && prm.authorization_servers[0] === obase,
    JSON.stringify(prm),
  );
  const asm = await (await fetch(obase + '/.well-known/oauth-authorization-server')).json();
  check(
    'oauth: server metadata offers DCR and S256 PKCE for public clients',
    asm.issuer === obase &&
      asm.registration_endpoint &&
      asm.code_challenge_methods_supported.join() === 'S256' &&
      asm.token_endpoint_auth_methods_supported.join() === 'none',
    JSON.stringify(asm),
  );

  // the full flow with the MCP SDK's own OAuth client
  const store = {};
  const provider = {
    get redirectUrl() {
      return CALLBACK;
    },
    get clientMetadata() {
      return {
        client_name: 'Claude',
        redirect_uris: [CALLBACK],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      };
    },
    state: () => 'sdk-state',
    clientInformation: () => store.client,
    saveClientInformation: c => {
      store.client = c;
    },
    tokens: () => store.tokens,
    saveTokens: t => {
      store.tokens = t;
    },
    redirectToAuthorization: u => {
      store.authUrl = u;
    },
    saveCodeVerifier: v => {
      store.verifier = v;
    },
    codeVerifier: () => store.verifier,
  };
  const c1 = new Client({ name: 'test', version: '1' });
  const tr1 = new StreamableHTTPClientTransport(new URL(obase + '/mcp'), { authProvider: provider });
  let threw = null;
  try {
    await c1.connect(tr1);
  } catch (e) {
    threw = e;
  }
  check(
    'oauth: the SDK client registers and is sent to the consent page',
    threw && store.client && store.authUrl && store.authUrl.href.startsWith(obase + '/oauth/authorize'),
    threw && threw.message,
  );
  const page = await fetch(store.authUrl);
  const html = await page.text();
  check(
    'oauth: the consent page shows where it returns to and asks for the token',
    page.status === 200 &&
      html.includes('claude.ai') &&
      html.includes('name="code"') &&
      /frame-ancestors 'none'/.test(page.headers.get('content-security-policy')),
    page.status,
  );
  r = await fetch(obase + '/oauth/authorize', form({ request: requestField(html), code: 'not-the-token-at-all', action: 'approve' }));
  check(
    'oauth: a wrong relay token on the consent page is refused',
    r.status === 401 && !r.headers.get('location') && (await r.text()).includes('does not match'),
    r.status,
  );
  r = await fetch(obase + '/oauth/authorize', form({ request: requestField(html), code: TOKEN, action: 'approve' }));
  const back = new URL(r.headers.get('location') || 'http://x/');
  check(
    'oauth: the right token redirects back with a code and the state',
    r.status === 303 &&
      back.origin + back.pathname === CALLBACK &&
      back.searchParams.get('code') &&
      back.searchParams.get('state') === 'sdk-state' &&
      back.searchParams.get('iss') === obase,
    r.headers.get('location'),
  );
  await tr1.finishAuth(back.searchParams.get('code'));
  check(
    'oauth: the SDK exchanges the code for tokens',
    store.tokens && store.tokens.access_token && store.tokens.refresh_token && store.tokens.token_type === 'Bearer',
    JSON.stringify(store.tokens),
  );
  const c2 = new Client({ name: 'test', version: '1' });
  await c2.connect(new StreamableHTTPClientTransport(new URL(obase + '/mcp'), { authProvider: provider }));
  r = await c2.callTool({ name: 'relay_status', arguments: {} });
  check('oauth: the signed-in client calls tools', JSON.parse(textOf(r)).connected === false, textOf(r));
  await c2.close();
  r = await fetch(
    obase + '/oauth/token',
    form({
      grant_type: 'authorization_code',
      code: back.searchParams.get('code'),
      redirect_uri: CALLBACK,
      client_id: store.client.client_id,
      code_verifier: store.verifier,
    }),
  );
  check('oauth: a code works only once', r.status === 400 && (await r.json()).error === 'invalid_grant', r.status);

  // refresh tokens rotate
  r = await fetch(obase + '/oauth/token', form({ grant_type: 'refresh_token', refresh_token: store.tokens.refresh_token, client_id: store.client.client_id }));
  const fresh = await r.json();
  check(
    'oauth: a refresh token gives new tokens',
    r.status === 200 && fresh.access_token && fresh.refresh_token !== store.tokens.refresh_token,
    JSON.stringify(fresh),
  );
  check('oauth: the refreshed access token works', (await listRaw(obase + '/mcp', fresh.access_token)).status === 200);
  r = await fetch(obase + '/oauth/token', form({ grant_type: 'refresh_token', refresh_token: store.tokens.refresh_token, client_id: store.client.client_id }));
  check('oauth: a used refresh token is refused with invalid_grant', r.status === 400 && (await r.json()).error === 'invalid_grant', r.status);
  r = await fetch(obase + '/oauth/token', form({ grant_type: 'refresh_token', refresh_token: fresh.refresh_token, client_id: 'v1.bogus.bogus' }));
  check('oauth: an unknown client is invalid_client (so the app registers again)', r.status === 401 && (await r.json()).error === 'invalid_client', r.status);

  // tokens that must not work
  const forged = fresh.access_token.slice(0, -4) + (fresh.access_token.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  r = await listRaw(obase + '/mcp', forged);
  check(
    'oauth: a tampered access token is refused with invalid_token',
    r.status === 401 && /error="invalid_token"/.test(r.headers.get('www-authenticate')),
    r.status,
  );
  check('oauth: a refresh token is not an access token', (await listRaw(obase + '/mcp', fresh.refresh_token)).status === 401);
  check(
    'oauth: an access token is not accepted in the /mcp/<token> path',
    (await fetch(obase + '/mcp/' + encodeURIComponent(fresh.access_token), jpost({}))).status === 401,
  );
  check('oauth: the relay token still works as a bearer', (await listRaw(obase + '/mcp', TOKEN)).status === 200);

  // PKCE, deny, redirect checks
  let s = await signIn(obase);
  r = await exchange(obase, s, { code_verifier: pkce().v });
  check('oauth: a wrong PKCE verifier is refused', r.status === 400 && (await r.json()).error === 'invalid_grant', r.status);
  s = await signIn(obase);
  r = await exchange(obase, s, { redirect_uri: 'https://claude.ai/other' });
  check('oauth: a different redirect_uri at the token endpoint is refused', r.status === 400, r.status);
  const reg = await (await fetch(obase + '/oauth/register', jpost({ redirect_uris: [CALLBACK] }))).json();
  r = await fetch(
    obase +
      '/oauth/authorize?' +
      new URLSearchParams({
        response_type: 'code',
        client_id: reg.client_id,
        redirect_uri: 'https://evil.example/cb',
        code_challenge: pkce().c,
        code_challenge_method: 'S256',
      }),
  );
  check('oauth: an unregistered redirect_uri gets an error page, not a redirect', r.status === 400 && !r.headers.get('location'), r.status);
  r = await fetch(obase + '/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: CALLBACK }), {
    redirect: 'manual',
  });
  check(
    'oauth: an authorisation request without PKCE is sent back with invalid_request',
    r.status === 302 && new URL(r.headers.get('location')).searchParams.get('error') === 'invalid_request',
    r.headers.get('location'),
  );
  r = await fetch(
    obase +
      '/oauth/authorize?' +
      new URLSearchParams({
        response_type: 'code',
        client_id: reg.client_id,
        redirect_uri: CALLBACK,
        code_challenge: pkce().c,
        code_challenge_method: 'S256',
        state: 'd',
      }),
  );
  r = await fetch(obase + '/oauth/authorize', form({ request: requestField(await r.text()), action: 'deny' }));
  check(
    'oauth: deny goes back with access_denied',
    r.status === 303 && new URL(r.headers.get('location')).searchParams.get('error') === 'access_denied',
    r.headers.get('location'),
  );
  r = await fetch(obase + '/oauth/register', jpost({ redirect_uris: ['http://evil.example/cb'] }));
  check('oauth: plain http redirects off this machine cannot be registered', r.status === 400 && (await r.json()).error === 'invalid_redirect_uri', r.status);
  s = await signIn(obase, { redirect: 'http://127.0.0.1/callback' });
  check('oauth: a loopback redirect is registered', !!s.code, s.status);
  const reg2 = await (await fetch(obase + '/oauth/register', jpost({ redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'] }))).json();
  r = await fetch(
    obase +
      '/oauth/authorize?' +
      new URLSearchParams({
        response_type: 'code',
        client_id: reg2.client_id,
        redirect_uri: 'http://localhost:53682/callback',
        code_challenge: pkce().c,
        code_challenge_method: 'S256',
      }),
  );
  check('oauth: a loopback redirect matches on any port, with a warning', r.status === 200 && (await r.text()).includes('on this computer'), r.status);

  // private sessions: every tab gets its own, and an agent signed in with a tab's code reaches only that tab
  const sess = () => crypto.randomBytes(32).toString('base64url');
  const SA = sess(),
    SB = sess();
  const ta = await tab({ session: SA, title: 'alice', at: obase }),
    tb = await tab({ session: SB, title: 'bob', at: obase });
  const acc = t => t.msgs.find(m => m.type === 'hello/accepted') || {};
  check(
    'sessions: a tab with no token gets a private session and a pairing code',
    acc(ta).session === 'private' && /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(acc(ta).code),
    JSON.stringify(ta.msgs) + ta.closed,
  );
  check('sessions: two tabs both stay connected, with different codes', ta.closed === null && tb.closed === null && acc(ta).code !== acc(tb).code);
  s = await signIn(obase, { token: acc(ta).code.toLowerCase().replace('-', ' ') });
  check("sessions: the tab's code on the consent page signs in (any case, spaces)", !!s.code, s.status);
  await wait(50);
  const newCodeMsg = ta.msgs.find(m => m.type === 'code');
  check(
    'sessions: the tab is told an agent connected, and gets a new code',
    ta.msgs.some(m => m.type === 'authorized' && m.client === 'Claude') && newCodeMsg && newCodeMsg.code !== acc(ta).code,
    JSON.stringify(ta.msgs.slice(-2)),
  );
  const ra = await signIn(obase, { token: acc(ta).code });
  check('sessions: a used code no longer works', !ra.code && ra.status === 401, ra.status);
  const alice = await (await exchange(obase, s)).json();
  const ca = await agent(obase + '/mcp', { authorization: 'Bearer ' + alice.access_token });
  r = await ca.callTool({ name: 'get_photo_state', arguments: {} });
  check('sessions: the agent drives its own tab', JSON.parse(textOf(r)).title === 'alice' && ta.calls.length === 1 && tb.calls.length === 0, textOf(r));
  r = await ca.callTool({ name: 'relay_status', arguments: {} });
  check('sessions: relay_status describes its own tab', JSON.parse(textOf(r)).connected === true && JSON.parse(textOf(r)).title === 'alice', textOf(r));
  const owner = await agent(obase + '/mcp', { authorization: 'Bearer ' + TOKEN });
  r = await owner.callTool({ name: 'relay_status', arguments: {} });
  check('sessions: the relay token does not reach private tabs', JSON.parse(textOf(r)).connected === false, textOf(r));
  // the tab reloads (same secret): the agent's token still reaches it
  ta.ws.close();
  await wait(50);
  r = await ca.callTool({ name: 'get_photo_state', arguments: {} });
  check('sessions: with its tab gone the agent is told so', r.isError && /No Vignette tab/.test(textOf(r)), textOf(r));
  const ta2 = await tab({ session: SA, title: 'alice-again', at: obase });
  r = await ca.callTool({ name: 'get_photo_state', arguments: {} });
  check('sessions: after a reload the same agent reaches the tab again', JSON.parse(textOf(r)).title === 'alice-again', textOf(r));
  const ta3 = await tab({ session: SA, title: 'alice-new-tab', at: obase });
  await wait(50);
  check('sessions: a second tab of the same session takes over', ta2.msgs.some(m => m.type === 'replaced') && tb.closed === null);
  r = await fetch(obase + '/oauth/authorize', form({ request: 'x', code: acc(tb).code, action: 'approve' }));
  check('sessions: a code needs a valid sign-in request', r.status === 400, r.status);
  const noSess = await tab({ token: '', at: obase });
  check(
    'sessions: a hello with neither session nor token is rejected',
    noSess.msgs.some(m => m.type === 'hello/rejected'),
    JSON.stringify(noSess.msgs),
  );
  tb.ws.close();
  await wait(50);
  const rb = await signIn(obase, { token: acc(tb).code });
  check("sessions: a closed tab's code no longer works", !rb.code, rb.status);
  // guessing codes: 10 wrong ones a minute per address, then even a right one waits, so guessing gets no answer
  const tc = await tab({ session: sess(), title: 'carol', at: obase });
  let st = 0;
  for (let i = 0; i < 12; i++) st = (await signIn(obase, { token: 'ZZZZ-ZZZ' + 'ABCDEFGHJKLM'[i] })).status;
  check('sessions: guessing codes is rate limited', st === 429, st);
  const rc = await signIn(obase, { token: acc(tc).code });
  check('sessions: and while limited a right code gets no answer either', !rc.code && rc.status === 429, rc.status);
  tc.ws.close();
  ta3.ws.close();
  await ca.close();
  await owner.close();

  // edges of the OAuth flow (on a relay of their own: the one above has its address rate limited by now)
  const ed = createRelay({ token: TOKEN, waitTabMs: 0 });
  await new Promise(rs => ed.server.listen(0, '127.0.0.1', rs));
  const ebase = 'http://127.0.0.1:' + ed.server.address().port;
  const longUris = Array.from({ length: 10 }, (_, i) => 'https://client.example/' + String(i).repeat(1) + 'a'.repeat(1900));
  r = await fetch(ebase + '/oauth/register', jpost({ redirect_uris: longUris, client_name: 'long' }));
  check('oauth edges: redirect URIs too long in all are refused at registration, not with an unusable client id', r.status === 400, r.status);
  const reg1 = await (await fetch(ebase + '/oauth/register', jpost({ redirect_uris: [CALLBACK], client_name: 'Claude' }))).json();
  const pk = pkce(),
    authQ = extra => new URLSearchParams({ response_type: 'code', client_id: reg1.client_id, code_challenge: pk.c, code_challenge_method: 'S256', ...extra });
  r = await fetch(ebase + '/oauth/authorize?' + authQ({ redirect_uri: CALLBACK, state: 's'.repeat(600) }), { redirect: 'manual' });
  check(
    'oauth edges: a state over 500 characters is sent back as invalid_request',
    r.status === 302 && new URL(r.headers.get('location')).searchParams.get('error') === 'invalid_request',
    r.status,
  );
  const omit = await fetch(ebase + '/oauth/authorize?' + authQ({ state: 'x' }));
  const omitRes = await fetch(ebase + '/oauth/authorize', form({ request: requestField(await omit.text()), code: TOKEN, action: 'approve' }));
  const omitCode = new URL(omitRes.headers.get('location')).searchParams.get('code');
  r = await fetch(ebase + '/oauth/token', form({ grant_type: 'authorization_code', code: omitCode, client_id: reg1.client_id, code_verifier: pk.v }));
  check(
    'oauth edges: with no redirect_uri at authorize, none is needed at the token endpoint',
    r.status === 200,
    r.status + ' ' + (r.status === 200 ? '' : await r.text()),
  );
  const omit2 = await fetch(ebase + '/oauth/authorize?' + authQ({ state: 'x' }));
  const omitRes2 = await fetch(ebase + '/oauth/authorize', form({ request: requestField(await omit2.text()), code: TOKEN, action: 'approve' }));
  r = await fetch(
    ebase + '/oauth/token',
    form({
      grant_type: 'authorization_code',
      code: new URL(omitRes2.headers.get('location')).searchParams.get('code'),
      redirect_uri: 'https://other.example/cb',
      client_id: reg1.client_id,
      code_verifier: pk.v,
    }),
  );
  check('oauth edges: but one that is given must match', r.status === 400, r.status);
  const lim = createRelay({ token: TOKEN, waitTabMs: 0 });
  await new Promise(rs => lim.server.listen(0, '127.0.0.1', rs));
  let lr = 0;
  for (let i = 0; i < 65; i++)
    lr = (await fetch('http://127.0.0.1:' + lim.server.address().port + '/oauth/register', jpost({ redirect_uris: [CALLBACK] }))).status;
  check('oauth edges: registrations are limited per address (429)', lr === 429, lr);
  await lim.close();
  r = await fetch(obase + '/mcp', {
    method: 'OPTIONS',
    headers: { origin: 'https://inspector.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' },
  });
  check(
    'cors: a preflight to /mcp is answered',
    r.status === 204 && r.headers.get('access-control-allow-origin') === '*' && /authorization/.test(r.headers.get('access-control-allow-headers')),
    r.status,
  );
  r = await fetch(obase + '/mcp', jpost({}));
  check(
    'cors: the 401 from /mcp can be read by a page, www-authenticate included',
    r.status === 401 && r.headers.get('access-control-allow-origin') === '*' && /www-authenticate/.test(r.headers.get('access-control-expose-headers')),
  );
  await o.close();
  await ed.close();

  // nothing is kept between restarts: a token from one process works in the next, unless the secret changes
  const P = 'https://relay.example';
  const o1 = createRelay({ token: TOKEN, waitTabMs: 0, publicUrl: P });
  await new Promise(r => o1.server.listen(0, '127.0.0.1', r));
  const b1 = 'http://127.0.0.1:' + o1.server.address().port;
  s = await signIn(b1);
  const toks = await (await exchange(b1, s)).json();
  check('oauth: tokens name the public address as their resource', !!toks.access_token && (await listRaw(b1 + '/mcp', toks.access_token)).status === 200);
  const early = await signIn(b1);
  // the clock stands still from the code's issue to the next process's start: on a fast machine the two can fall in
  // the same millisecond, and a code from then must still count as issued before the restart
  const realNow = Date.now,
    frozen = realNow();
  Date.now = () => frozen;
  let o2, usedBefore;
  try {
    usedBefore = await signIn(b1);
    check('restart: a code is accepted by the process that issued it', (await exchange(b1, usedBefore)).status === 200);
    await o1.close();
    o2 = createRelay({ token: TOKEN, waitTabMs: 0, publicUrl: P });
  } finally {
    Date.now = realNow;
  }
  await new Promise(r => o2.server.listen(0, '127.0.0.1', r));
  const re = await exchange('http://127.0.0.1:' + o2.server.address().port, usedBefore);
  check('restart: a code used before the restart cannot be replayed after it', re.status === 400 && (await re.json()).error === 'invalid_grant');
  check(
    'restart: nor can one issued but unused before it (sign in again)',
    (await exchange('http://127.0.0.1:' + o2.server.address().port, early)).status === 400,
  );
  check(
    'oauth: an access token still works after a restart',
    (await listRaw('http://127.0.0.1:' + o2.server.address().port + '/mcp', toks.access_token)).status === 200,
  );
  await o2.close();
  const o3 = createRelay({ token: TOKEN, waitTabMs: 0, publicUrl: P, oauthSecret: 'a-new-oauth-secret-0123456789' });
  await new Promise(r => o3.server.listen(0, '127.0.0.1', r));
  check(
    'oauth: changing OAUTH_SECRET signs every client out',
    (await listRaw('http://127.0.0.1:' + o3.server.address().port + '/mcp', toks.access_token)).status === 401,
  );
  await o3.close();
} catch (e) {
  console.error(e);
  failures++;
}
console.log(failures ? failures + ' failed' : 'all passed');
process.exit(failures ? 1 : 0);
