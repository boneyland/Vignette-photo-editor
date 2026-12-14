#!/usr/bin/env node
// Hosted WebMCP relay for Vignette: lets agents that are not on your machine (Claude on the web, remote MCP clients)
// drive the editor tab you have open, wherever the page is hosted.
//
//   editor tab ── wss://<relay>/page (pairing token) ──► relay ◄── https://<relay>/mcp (MCP, streamable HTTP) ── agent
//
// One secret, RELAY_TOKEN, pairs both sides: the page sends it in its hello; agents send it as
// "Authorization: Bearer <token>" or in the path, https://<relay>/mcp/<token>, for clients that cannot set headers.
// One editor tab at a time: a newer tab replaces the older one. The relay keeps no photos and no state on disk.
//
// node relay/server.mjs [--port 10000] [--host 127.0.0.1, or 0.0.0.0 on Render]    env: RELAY_TOKEN (required), ALLOWED_ORIGINS, PORT
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const VERSION = '1.0.0';
const MAX_MESSAGE = 64 * 1024 * 1024;   // a 2048 px preview or a full-size export comes back as base64
const MAX_BODY = 4 * 1024 * 1024;       // MCP requests from agents are small
const HELLO_MS = 5000, CALL_MS = 10 * 60 * 1000, PING_MS = 30000;
const MAX_PENDING = 16;                 // sockets that have not sent a valid hello yet
const MAX_FAILS = 10000;                // addresses remembered by the failed-token limit
const WAIT_TAB_MS = 15000;              // tools/list with no tab yet (cold start): how long to wait for one to pair

export function createRelay({ token, allowedOrigins = [], callTimeoutMs = CALL_MS, waitTabMs = WAIT_TAB_MS, log = () => {} } = {}) {
  if (typeof token !== 'string' || token.length < 16) throw new Error('RELAY_TOKEN must be set to a secret of at least 16 characters');
  const digest = s => crypto.createHash('sha256').update(String(s)).digest();
  const want = digest(token);
  const tokenOk = s => typeof s === 'string' && s.length > 0 && crypto.timingSafeEqual(digest(s), want);
  const origins = new Set(allowedOrigins.map(o => o.trim().replace(/\/+$/, '')).filter(Boolean));

  // failed pairing attempts, per client address: 10 a minute, then wrong tokens are refused with 429 until the minute
  // is up. The right token is always accepted, so a spoofed address can never lock out the real agent or tab.
  // The address is the last X-Forwarded-For entry, the one the host's proxy added (earlier ones are client-supplied).
  const fails = new Map();
  const clientIp = req => String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean).pop() || req.socket.remoteAddress || '?';
  const blocked = ip => { const f = fails.get(ip); if (!f) return false; if (Date.now() - f.t > 60000) { fails.delete(ip); return false; } return f.n >= 10; };
  const failed = ip => {
    const f = fails.get(ip);
    if (f && Date.now() - f.t <= 60000) { f.n++; return; }
    fails.delete(ip);
    if (fails.size >= MAX_FAILS) fails.delete(fails.keys().next().value);   // oldest first: the Map keeps insertion order
    fails.set(ip, { n: 1, t: Date.now() });
  };
  const sweep = setInterval(() => { const now = Date.now(); for (const [k, f] of fails) if (now - f.t > 60000) fails.delete(k); }, 60000);
  sweep.unref();

  let page = null;            // { ws, tools, title, url, since }
  let lastTools = [];         // the tools of the last tab, offered while it is away so agents keep their list
  const calls = new Map();    // callId -> { resolve, timer, ws }
  const tabWaiters = new Set();   // resolved when a tab pairs
  let pending = 0;            // page sockets still waiting for their hello

  const send = (ws, m) => { try { if (ws.readyState === 1) ws.send(JSON.stringify(m)); } catch (e) {} };
  const cleanTools = list => (Array.isArray(list) ? list : []).filter(t => t && typeof t.name === 'string' && /^[\w.-]{1,64}$/.test(t.name)).slice(0, 200)
    .map(t => ({ name: t.name, description: typeof t.description === 'string' ? t.description : '', inputSchema: t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema) ? t.inputSchema : { type: 'object', properties: {} }, ...(t.annotations && typeof t.annotations === 'object' ? { annotations: t.annotations } : {}) }));
  const errResult = msg => ({ content: [{ type: 'text', text: msg }], isError: true });
  const dropPage = (ws, why) => {
    if (!page || page.ws !== ws) return;
    page = null;
    for (const c of [...calls.values()]) if (c.ws === ws) { c.resolve(errResult('The Vignette tab disconnected (' + why + ') before the tool finished.')); }
    log('page gone: ' + why);
  };

  function invoke(name, args, signal) {
    if (!page) return Promise.resolve(errResult('No Vignette tab is connected to this relay. Open Vignette, choose More > Agent relay, enter this relay\'s address and token, and keep the tab open.'));
    const ws = page.ws, callId = crypto.randomUUID();
    return new Promise(resolve => {
      if (signal && signal.aborted) return resolve(errResult('Cancelled.'));
      const onAbort = () => { send(ws, { type: 'cancel', callId }); done(errResult('Cancelled.')); };
      const done = r => { if (!calls.has(callId)) return; calls.delete(callId); clearTimeout(c.timer); if (signal) signal.removeEventListener('abort', onAbort); resolve(r); };
      const c = { ws, resolve: done, timer: setTimeout(() => { send(ws, { type: 'cancel', callId }); done(errResult('The tool timed out in the Vignette tab.')); }, callTimeoutMs) };
      calls.set(callId, c);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      send(ws, { type: 'invoke', callId, toolName: name, args: args && typeof args === 'object' ? args : {} });
    });
  }

  const status = () => ({ connected: !!page, title: page ? page.title : undefined, since: page ? page.since : undefined, tools: (page ? page.tools : lastTools).length });
  const STATUS_TOOL = { name: 'relay_status', description: 'Says whether a Vignette editor tab is connected to this relay, which page it is and how many tools it offers. Call it first if other tools report that no tab is connected.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } };

  function mcpServer() {
    const s = new Server({ name: 'vignette-relay', version: VERSION }, { capabilities: { tools: {} }, instructions: 'Tools of the Vignette photo editor tab that is paired with this relay. Edits land in its History labelled "Claude: ...". If no tab is connected, ask the user to open Vignette and connect it under More > Agent relay.' });
    s.setRequestHandler(ListToolsRequestSchema, async (req, extra) => {
      // just started (a redeploy, or woken from sleep) and no tab yet: the tab is reconnecting, so give it a moment;
      // this relay is stateless and cannot tell the agent later that the list changed
      if (!page && !lastTools.length && waitTabMs > 0) await new Promise(r => {
        const done = () => { clearTimeout(t); tabWaiters.delete(done); r(); };
        const t = setTimeout(done, waitTabMs); tabWaiters.add(done);
        if (extra && extra.signal) extra.signal.addEventListener('abort', done, { once: true });
      });
      return { tools: [STATUS_TOOL, ...(page ? page.tools : lastTools)] };
    });
    s.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
      const { name, arguments: args } = req.params;
      if (name === STATUS_TOOL.name) return { content: [{ type: 'text', text: JSON.stringify(status()) }] };
      if (page && !page.tools.some(t => t.name === name)) return errResult('The connected Vignette tab has no tool named ' + name + '.');
      return invoke(name, args, extra && extra.signal);
    });
    return s;
  }

  const head = (res, code, type, extra) => res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
  const json = (res, code, body, extra) => { head(res, code, 'application/json', extra); res.end(JSON.stringify(body)); };
  async function readBody(req) {
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > MAX_BODY) throw Object.assign(new Error('too large'), { code: 413 }); chunks.push(c); }
    if (!n) return undefined;
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('bad json'), { code: 400 }); }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://relay');
      const p = url.pathname;
      if (p === '/healthz') return json(res, 200, { ok: true });
      if (p === '/' && req.method === 'GET') { head(res, 200, 'text/plain; charset=utf-8'); return res.end('Vignette relay ' + VERSION + '. Editor tab: wss://<this host>/page. Agents: https://<this host>/mcp (Bearer token) or /mcp/<token>.\n'); }
      const m = /^\/mcp(?:\/(.+))?$/.exec(p);   // the token may hold '/' (Render's generated values are base64)
      if (!m) return json(res, 404, { error: 'not found' });
      const ip = clientIp(req);
      const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
      let given = m[1] ? (() => { try { return decodeURIComponent(m[1]); } catch { return ''; } })() : bearer ? bearer[1].trim() : '';
      if (m[1] && !tokenOk(given) && given.endsWith('/')) given = given.slice(0, -1);
      if (!tokenOk(given)) {
        if (blocked(ip)) return json(res, 429, { error: 'too many attempts; wait a minute' });
        failed(ip); return json(res, 401, { error: 'missing or wrong relay token' }, { 'www-authenticate': 'Bearer realm="vignette-relay"' }); }
      if (req.method !== 'POST') return json(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: this relay is stateless, use POST' }, id: null }, { allow: 'POST' });
      const body = await readBody(req);
      // stateless: a fresh server and transport per request, so a restart (Render sleep, redeploy) never strands a session
      const s = mcpServer(), t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { t.close().catch(() => {}); s.close().catch(() => {}); });
      await s.connect(t);
      await t.handleRequest(req, res, body);
    } catch (e) {
      if (!e.code || typeof e.code !== 'number') log('error: ' + (e && e.stack || e));
      if (!res.headersSent) json(res, typeof e.code === 'number' ? e.code : 500, { error: typeof e.code === 'number' ? e.message : 'server error' }); else res.destroy();
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://relay');
    const origin = String(req.headers.origin || '').replace(/\/+$/, '');
    const reject = (code, msg) => { socket.write('HTTP/1.1 ' + code + ' ' + msg + '\r\nconnection: close\r\ncontent-length: 0\r\n\r\n'); socket.destroy(); };
    if (url.pathname !== '/page') return reject(404, 'Not Found');
    if (origins.size && !origins.has(origin)) return reject(403, 'Forbidden');
    // the token comes in the hello, after the upgrade; until then a socket counts as pending, and few may be
    if (pending >= MAX_PENDING) return reject(503, 'Service Unavailable');
    wss.handleUpgrade(req, socket, head, ws => onPage(ws, req));
  });

  function onPage(ws, req) {
    const ip = clientIp(req);
    let accepted = false, alive = true, isPending = true;
    pending++;
    const unpend = () => { if (isPending) { isPending = false; pending--; } };
    const helloTimer = setTimeout(() => { if (!accepted) { unpend(); ws.close(4401, 'no hello'); } }, HELLO_MS);
    const pinger = setInterval(() => { if (!alive) return ws.terminate(); alive = false; try { ws.ping(); } catch (e) {} }, PING_MS);
    ws.on('pong', () => { alive = true; });
    ws.on('message', (data, isBinary) => {
      alive = true;
      if (isBinary) return;
      let m; try { m = JSON.parse(String(data)); } catch { return; }
      if (!m || typeof m !== 'object' || typeof m.type !== 'string') return;
      if (!accepted) {
        if (m.type !== 'hello') return;
        clearTimeout(helloTimer); unpend();
        if (!tokenOk(m.token)) {
          if (blocked(ip)) { send(ws, { type: 'hello/rejected', reason: 'rate', message: 'Too many wrong tokens from this address; wait a minute.' }); return ws.close(4429, 'too many attempts'); }
          failed(ip); send(ws, { type: 'hello/rejected', reason: 'token', message: 'Wrong relay token.' }); return ws.close(4401, 'wrong token');
        }
        accepted = true;
        if (page) { const old = page.ws; dropPage(old, 'replaced by a newer tab'); send(old, { type: 'replaced', message: 'Another Vignette tab connected to this relay.' }); old.close(4000, 'replaced'); }
        page = { ws, tools: cleanTools(m.tools), title: String(m.title || '').slice(0, 200), url: String(m.url || '').slice(0, 500), since: new Date().toISOString() };
        lastTools = page.tools;
        for (const w of [...tabWaiters]) w();
        send(ws, { type: 'hello/accepted', version: VERSION, tools: page.tools.length });
        log('page connected: ' + page.title + ' (' + page.tools.length + ' tools)');
        return;
      }
      if (!page || page.ws !== ws) return;
      if (m.type === 'ping') return send(ws, { type: 'pong' });
      if (m.type === 'tools/changed') { page.tools = cleanTools(m.tools); lastTools = page.tools; return; }
      if (m.type === 'result' && typeof m.callId === 'string') {
        const c = calls.get(m.callId); if (!c || c.ws !== ws) return;
        const r = m.result;
        c.resolve(r && typeof r === 'object' && Array.isArray(r.content) ? r : errResult('The Vignette tab sent a malformed result.'));
      }
    });
    ws.on('close', () => { unpend(); clearTimeout(helloTimer); clearInterval(pinger); dropPage(ws, 'closed'); });
    ws.on('error', () => {});
  }

  return { server, status, close: () => new Promise(r => { clearInterval(sweep); for (const w of [...tabWaiters]) w(); for (const c of wss.clients) c.terminate(); wss.close(); server.close(() => r()); }) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('RELAY_TOKEN=<secret> node relay/server.mjs [--port 10000] [--host 127.0.0.1 (0.0.0.0 on Render)]\n  ALLOWED_ORIGINS=https://your-vignette.onrender.com limits which pages may connect (comma separated). See AGENTS.md.');
    process.exit(0);
  }
  let relay;
  try { relay = createRelay({ token: process.env.RELAY_TOKEN, allowedOrigins: String(process.env.ALLOWED_ORIGINS || '').split(','), log: s => console.log(new Date().toISOString() + ' ' + s) }); }
  catch (e) { console.error(e.message); process.exit(1); }
  // on Render (which sets RENDER) listen on every interface; elsewhere only on this machine unless --host says otherwise
  const port = Number(opt('port', process.env.PORT || 10000)), host = opt('host', process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1'));
  relay.server.listen(port, host, () => console.log(`Vignette relay ${VERSION} on ${host}:${port}: page wss://…/page, agents https://…/mcp`));
  const stop = () => relay.close().then(() => process.exit(0));
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
