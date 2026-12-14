// The hosted relay (relay/server.mjs) without a browser: a stand-in editor tab over WebSocket and a real MCP client
// over streamable HTTP. Checks pairing, the token on both sides, forwarding calls and results, one tab at a time,
// origins, and what agents see when no tab is connected.  node tests/relay.mjs
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createRelay } from '../relay/server.mjs';

const TOKEN = 'test-token/with+base64=chars0123', ORIGIN = 'https://vignette.example';
let failures = 0;
const check = (name, ok, info) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok || info == null ? '' : '  ' + info)); if (!ok) failures++; };
const wait = ms => new Promise(r => setTimeout(r, ms));

const relay = createRelay({ token: TOKEN, allowedOrigins: [ORIGIN, 'http://localhost:8080'], callTimeoutMs: 1500, waitTabMs: 300 });
await new Promise(r => relay.server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + relay.server.address().port;

const TOOLS = [
  { name: 'get_photo_state', description: 'state', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'set_adjustments', description: 'adjust', inputSchema: { type: 'object', properties: { exposure: { type: 'number' } } } },
  { name: 'slow', description: 'never answers', inputSchema: { type: 'object', properties: {} } }
];
// a stand-in editor tab: answers invoke with an echo of the call
function tab({ token = TOKEN, origin = ORIGIN, tools = TOOLS, title = 'Vignette' } = {}) {
  return new Promise(resolve => {
    const ws = new WebSocket(base.replace('http', 'ws') + '/page', { headers: { origin } });
    const t = { ws, msgs: [], closed: null, calls: [] };
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', token, tabId: 'x', title, url: origin + '/', tools })));
    ws.on('message', d => {
      const m = JSON.parse(String(d)); t.msgs.push(m);
      if (m.type === 'hello/accepted' || m.type === 'hello/rejected') resolve(t);
      if (m.type === 'invoke') { t.calls.push(m); if (m.toolName !== 'slow') ws.send(JSON.stringify({ type: 'result', callId: m.callId, result: { content: [{ type: 'text', text: JSON.stringify({ tool: m.toolName, args: m.args, title }) }] } })); }
    });
    ws.on('close', code => { t.closed = code; resolve(t); });
    ws.on('unexpected-response', (req, res) => { t.closed = res.statusCode; resolve(t); });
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
  check('MCP without a token is refused', (await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 401);
  check('MCP with a wrong token is refused', (await fetch(base + '/mcp/nope', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 401);
  check('MCP with a wrong bearer is refused', (await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer nope' }, body: '{}' })).status === 401);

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
  check('a tab with a wrong token is rejected', bad.msgs.some(m => m.type === 'hello/rejected'));
  await wait(50); check('and its socket is closed', bad.closed === 4401, bad.closed);
  bad = await tab({ origin: 'https://evil.example' });
  check('a tab from another origin is refused', bad.closed === 403, bad.closed);

  // a paired tab: tools listed, calls forwarded both ways
  const t1 = await tab({ title: 'first' });
  check('a tab with the token is accepted', t1.msgs.some(m => m.type === 'hello/accepted'));
  const b = await agent(base + '/mcp', { authorization: 'Bearer ' + TOKEN });
  names = (await b.listTools()).tools.map(t => t.name);
  check('the bearer agent lists the tab tools', ['relay_status', 'get_photo_state', 'set_adjustments'].every(n => names.includes(n)), names.join());
  r = await b.callTool({ name: 'set_adjustments', arguments: { exposure: 0.5 } });
  let body = JSON.parse(textOf(r));
  check('a call reaches the tab with its arguments', body.tool === 'set_adjustments' && body.args.exposure === 0.5 && body.title === 'first', textOf(r));
  r = await a.callTool({ name: 'nope', arguments: {} });
  check('an unknown tool is an error', r.isError === true, textOf(r));
  r = await b.callTool({ name: 'slow', arguments: {} });
  check('a call the tab never answers times out', r.isError && /timed out/.test(textOf(r)), textOf(r));
  check('and the tab is told to cancel it', t1.msgs.some(m => m.type === 'cancel'));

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
  await wait(100); t2.ws.close();
  r = await pending;
  check('a tab closing mid-call ends the call with an error', r.isError && /disconnected/.test(textOf(r)), textOf(r));
  names = (await a.listTools()).tools.map(t => t.name);
  check('the last tab tools stay listed while it is away', names.includes('slow'), names.join());

  // a socket that never says hello is closed
  const silent = new WebSocket(base.replace('http', 'ws') + '/page', { headers: { origin: ORIGIN } });
  const code = await new Promise(res => { silent.on('close', c => res(c)); silent.on('error', () => {}); });
  check('a tab that never sends hello is closed', code === 4401, code);

  // repeated wrong tokens are rate limited
  let last = 0;
  for (let i = 0; i < 12; i++) last = (await fetch(base + '/mcp/wrong' + i, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status;
  check('repeated wrong tokens are rate limited', last === 429, last);
  r = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + TOKEN }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  check('the right token still works from a rate-limited address', r.status === 200, r.status);
  const ok3 = await tab({ title: 'after-limit' });
  check('and a tab with the right token still pairs', ok3.msgs.some(m => m.type === 'hello/accepted'), JSON.stringify(ok3.msgs));
  ok3.ws.close();
  // a spoofed X-Forwarded-For entry does not get round the limit: the address is the last entry (the proxy's)
  last = 0;
  for (let i = 0; i < 12; i++) last = (await fetch(base + '/mcp/wrong' + i, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.' + i + ', 203.0.113.9' }, body: '{}' })).status;
  check('a spoofed X-Forwarded-For does not get round the limit', last === 429, last);

  // sockets that never say hello are few at a time
  const idle = [];
  for (let i = 0; i < 16; i++) { const w = new WebSocket(base.replace('http', 'ws') + '/page', { headers: { origin: ORIGIN } }); w.on('error', () => {}); idle.push(new Promise(res => { w.on('open', () => res(w)); w.on('unexpected-response', () => res(null)); })); }
  const opened = (await Promise.all(idle)).filter(Boolean);
  const extra = await tab();
  check('pending sockets past the limit are refused', extra.closed === 503, extra.closed);
  for (const w of opened) w.terminate();
  await wait(100);
  const again = await tab({ title: 'after-pending' });
  check('and accepted again once they go', again.msgs.some(m => m.type === 'hello/accepted'));
  again.ws.close();

  await a.close(); await b.close();
} catch (e) { console.error(e); failures++; }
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
  const t0 = Date.now(), names = (await listing).tools.map(t => t.name);
  check('after a cold start tools/list waits for the tab and lists its tools', names.includes('set_adjustments') && Date.now() - t0 < 3000, names.join());
  ws.close(); await c.close(); await cold.close();
} catch (e) { console.error(e); failures++; }
console.log(failures ? failures + ' failed' : 'all passed');
process.exit(failures ? 1 : 0);
