#!/usr/bin/env node
// Hosted WebMCP relay for Vignette: lets agents that are not on your machine (Claude on the web, desktop and mobile,
// Claude Code, other remote MCP clients) drive an editor tab, wherever the page is hosted.
//
//   editor tab ── wss://<relay>/page (session or token) ──► relay ◄── https://<relay>/mcp (MCP, streamable HTTP) ── agent
//
// Every tab gets a private session from a secret it keeps (so reloads and relay restarts keep it), with a pairing code
// it shows the user. An agent signs in with OAuth (oauth.mjs): the user types that code on the relay's consent page,
// and the agent's tokens reach that session only. A tab paired with RELAY_TOKEN is the owner session, which agents
// also reach with "Authorization: Bearer <token>" or https://<relay>/mcp/<token>, for clients that cannot set headers.
// One tab per session: a newer tab replaces the older one. The relay keeps no photos and no state on disk.
//
// node relay/server.mjs [--port 10000] [--host 127.0.0.1, or 0.0.0.0 on Render]
//   env: RELAY_TOKEN (required), ALLOWED_ORIGINS, PORT, PUBLIC_URL (or Render's RENDER_EXTERNAL_URL), OAUTH_SECRET (optional),
//   TRUST_PROXY_HOPS (proxies in front of the relay whose X-Forwarded-For entries count; default 1 on Render, else 0)
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createOAuth } from './oauth.mjs';

const VERSION = '1.0.0';
const MAX_MESSAGE = 64 * 1024 * 1024; // a 2048 px preview or a full-size export comes back as base64, from an accepted tab only
const MAX_HELLO = 2 * 1024 * 1024; // any frame before the hello is accepted (the hello is mostly the tool list)
const MAX_TOOLS_BYTES = 1024 * 1024,
  MAX_TOOL_BYTES = 64 * 1024,
  MAX_DESC = 8000; // a tab's tool list, one tool, one description
const HELLOS_PER_MIN = 30; // private-session hellos per client address, so reconnect loops cannot churn sessions
const MAX_SESSIONS = 3000; // sessions kept, connected or not; past it the longest-idle one is forgotten
const MAX_BODY = 4 * 1024 * 1024; // MCP requests from agents are small
const HELLO_MS = 5000,
  CALL_MS = 10 * 60 * 1000,
  PING_MS = 30000;
const MAX_PENDING = 16,
  MAX_PENDING_PER_IP = 3; // sockets that have not sent a valid hello yet, in all and from one address
const MAX_FAILS = 10000; // addresses remembered by the failed-token limit
const WAIT_TAB_MS = 15000; // tools/list with no tab yet (cold start): how long to wait for one to pair
const MAX_PAGES = 2000,
  MAX_PER_IP = 20; // connected editor tabs, in all and from one address (private sessions)
const MCP_CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, accept, mcp-protocol-version, mcp-session-id',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-expose-headers': 'www-authenticate, mcp-session-id',
};
const SESSION_IDLE_MS = 6 * 3600 * 1000; // a session whose tab has been away this long is forgotten (until it returns)

export function createRelay({
  token,
  allowedOrigins = [],
  trustProxyHops = 0,
  callTimeoutMs = CALL_MS,
  waitTabMs = WAIT_TAB_MS,
  publicUrl,
  oauthSecret,
  log = () => {},
} = {}) {
  if (typeof token !== 'string' || token.length < 16) throw new Error('RELAY_TOKEN must be set to a secret of at least 16 characters');
  const digest = s => crypto.createHash('sha256').update(String(s)).digest();
  const want = digest(token);
  const tokenOk = s => typeof s === 'string' && s.length > 0 && crypto.timingSafeEqual(digest(s), want);
  const origins = new Set(allowedOrigins.map(o => o.trim().replace(/\/+$/, '')).filter(Boolean));

  // failed pairing attempts, per client address: 10 a minute, then wrong tokens are refused with 429 until the minute
  // is up. The right token is always accepted, so a spoofed address can never lock out the real agent or tab.
  // The address is the connection's own, unless trustProxyHops proxies sit in front of the relay: then it is the
  // X-Forwarded-For entry that many places from the end (1 = the last, the one the host's proxy added; the entries
  // before are client-supplied). With no trusted proxy the header is ignored, so it cannot be used to dodge the limit.
  const fails = new Map();
  const clientIp = req => {
    const fwd = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    return (trustProxyHops > 0 && fwd.length >= trustProxyHops ? fwd[fwd.length - trustProxyHops] : '') || req.socket.remoteAddress || '?';
  };
  const blocked = ip => {
    const f = fails.get(ip);
    if (!f) return false;
    if (Date.now() - f.t > 60000) {
      fails.delete(ip);
      return false;
    }
    return f.n >= 10;
  };
  const failed = ip => {
    const f = fails.get(ip);
    if (f && Date.now() - f.t <= 60000) {
      f.n++;
      return;
    }
    fails.delete(ip);
    if (fails.size >= MAX_FAILS) fails.delete(fails.keys().next().value); // oldest first: the Map keeps insertion order
    fails.set(ip, { n: 1, t: Date.now() });
  };
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, f] of fails) if (now - f.t > 60000) fails.delete(k);
  }, 60000);
  sweep.unref();

  // sessions: 'owner' is the tab paired with RELAY_TOKEN (and agents holding it); every other tab gets a private
  // session of its own from a secret it keeps (localStorage), so it is the same session after a reload or a relay
  // restart. An agent reaches a private session only with an OAuth token issued against that tab's pairing code.
  const sessions = new Map(); // sid -> { page, lastTools, waiters, code, seen }
  const codes = new Map(); // pairing code -> sid, while that session's tab is connected
  const calls = new Map(); // callId -> { resolve, timer, ws }
  const perIp = new Map(); // connected private tabs per client address
  const pendingIp = new Map(); // sockets waiting for their hello, per client address
  const hellos = new Map(); // private-session hellos in the last minute, per client address: { n, t }
  const helloOk = ip => {
    const t = Date.now();
    let h = hellos.get(ip);
    if (!h || t - h.t > 60000) {
      if (!h && hellos.size >= MAX_FAILS) hellos.delete(hellos.keys().next().value);
      h = { n: 0, t };
      hellos.set(ip, h);
    }
    return ++h.n <= HELLOS_PER_MIN;
  };
  let pending = 0; // page sockets still waiting for their hello
  let pages = 0; // connected tabs

  const sessionOf = sid => {
    let x = sessions.get(sid);
    if (!x) {
      x = { page: null, lastTools: [], waiters: new Set(), code: '', seen: Date.now() };
      sessions.set(sid, x);
    }
    return x;
  };
  // room for one more session: forget the longest-idle one (no tab) when full; false when every session has a tab
  const makeRoom = sid => {
    if (sessions.has(sid) || sessions.size < MAX_SESSIONS) return true;
    let oldest = null;
    for (const [k, x] of sessions) if (!x.page && (!oldest || x.seen < oldest[1].seen)) oldest = [k, x];
    if (!oldest) return false;
    sessions.delete(oldest[0]);
    return true;
  };
  // forget sessions whose tab has been away for a while (the agent then waits for it as after a cold start)
  const sessionSweep = setInterval(() => {
    const t = Date.now();
    for (const [k, x] of sessions) if (!x.page && t - x.seen > SESSION_IDLE_MS) sessions.delete(k);
  }, 600000);
  sessionSweep.unref();
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1
  const newCode = (x, sid) => {
    if (x.code) codes.delete(x.code);
    let c;
    do {
      c = Array.from(crypto.randomBytes(8), b => CODE_CHARS[b & 31]).join('');
    } while (codes.has(c));
    x.code = c;
    codes.set(c, sid);
    return c;
  };
  const showCode = c => c.slice(0, 4) + '-' + c.slice(4);
  const sidFor = secret =>
    's.' +
    crypto
      .createHash('sha256')
      .update('vignette-session ' + secret)
      .digest('base64url')
      .slice(0, 32);

  const send = (ws, m) => {
    try {
      if (ws.readyState === 1) ws.send(JSON.stringify(m));
    } catch (e) {}
  };
  // the tools a tab offers, bounded: at most 200, names checked, descriptions cut, and the whole list a megabyte, so a
  // hello cannot make the relay hold much (a session keeps its list for hours after its tab leaves)
  const cleanTools = list => {
    const out = [];
    let bytes = 0;
    for (const t of Array.isArray(list) ? list : []) {
      if (out.length >= 200 || !t || typeof t.name !== 'string' || !/^[\w.-]{1,64}$/.test(t.name)) continue;
      const tool = {
        name: t.name,
        description: typeof t.description === 'string' ? t.description.slice(0, MAX_DESC) : '',
        inputSchema: t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema) ? t.inputSchema : { type: 'object', properties: {} },
        ...(t.annotations && typeof t.annotations === 'object' ? { annotations: t.annotations } : {}),
      };
      const n = JSON.stringify(tool).length;
      if (n > MAX_TOOL_BYTES || bytes + n > MAX_TOOLS_BYTES) continue;
      bytes += n;
      out.push(tool);
    }
    return out;
  };
  const errResult = msg => ({ content: [{ type: 'text', text: msg }], isError: true });
  const dropPage = (x, ws, why) => {
    if (!x.page || x.page.ws !== ws) return;
    x.page = null;
    x.seen = Date.now();
    pages--;
    if (x.code) {
      codes.delete(x.code);
      x.code = '';
    }
    for (const c of [...calls.values()])
      if (c.ws === ws) {
        c.resolve(errResult('The Vignette tab disconnected (' + why + ') before the tool finished.'));
      }
    log('page gone: ' + why);
  };
  const NO_TAB =
    "No Vignette tab is connected. Ask the user to open Vignette in their browser and keep the tab open (with their own relay: More > Agent relay, then the relay's address and token).";

  function invoke(x, name, args, signal) {
    if (!x.page) return Promise.resolve(errResult(NO_TAB));
    const ws = x.page.ws,
      callId = crypto.randomUUID();
    return new Promise(resolve => {
      if (signal && signal.aborted) return resolve(errResult('Cancelled.'));
      const onAbort = () => {
        send(ws, { type: 'cancel', callId });
        done(errResult('Cancelled.'));
      };
      const done = r => {
        if (!calls.has(callId)) return;
        calls.delete(callId);
        clearTimeout(c.timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(r);
      };
      const c = {
        ws,
        resolve: done,
        timer: setTimeout(() => {
          send(ws, { type: 'cancel', callId });
          done(errResult('The tool timed out in the Vignette tab.'));
        }, callTimeoutMs),
      };
      calls.set(callId, c);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      send(ws, { type: 'invoke', callId, toolName: name, args: args && typeof args === 'object' ? args : {} });
    });
  }

  const status = (sid = 'owner') => {
    const x = sessions.get(sid) || { page: null, lastTools: [] };
    return {
      connected: !!x.page,
      title: x.page ? x.page.title : undefined,
      since: x.page ? x.page.since : undefined,
      tools: (x.page ? x.page.tools : x.lastTools).length,
    };
  };
  const STATUS_TOOL = {
    name: 'relay_status',
    description:
      'Says whether the Vignette editor tab this connection belongs to is connected, which page it is and how many tools it offers. Call it first if other tools report that no tab is connected.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  };

  function mcpServer(sid) {
    const x = sessionOf(sid);
    const s = new Server(
      { name: 'vignette-relay', version: VERSION },
      {
        capabilities: { tools: {} },
        instructions:
          'Tools of the user\'s own Vignette photo editor tab. Edits land in its History labelled "Claude: ...". If no tab is connected, ask the user to open Vignette and keep the tab open.',
      },
    );
    s.setRequestHandler(ListToolsRequestSchema, async (req, extra) => {
      // just started (a redeploy, or woken from sleep) and no tab yet: the tab is reconnecting, so give it a moment;
      // this relay is stateless and cannot tell the agent later that the list changed
      if (!x.page && !x.lastTools.length && waitTabMs > 0)
        await new Promise(r => {
          const done = () => {
            clearTimeout(t);
            x.waiters.delete(done);
            r();
          };
          const t = setTimeout(done, waitTabMs);
          x.waiters.add(done);
          if (extra && extra.signal) extra.signal.addEventListener('abort', done, { once: true });
        });
      return { tools: [STATUS_TOOL, ...(x.page ? x.page.tools : x.lastTools)] };
    });
    s.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
      const { name, arguments: args } = req.params;
      x.seen = Date.now();
      if (name === STATUS_TOOL.name) return { content: [{ type: 'text', text: JSON.stringify(status(sid)) }] };
      if (x.page && !x.page.tools.some(t => t.name === name)) return errResult('The connected Vignette tab has no tool named ' + name + '.');
      return invoke(x, name, args, extra && extra.signal);
    });
    return s;
  }

  // the consent page's code: a live pairing code names that tab's session (and is then replaced with a new one);
  // RELAY_TOKEN names the owner session
  function confirm(value) {
    const c = String(value || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    const sid = c.length === 8 ? codes.get(c) : undefined;
    if (sid) {
      const x = sessions.get(sid);
      if (x && x.page) {
        const ws = x.page.ws;
        send(ws, { type: 'code', code: showCode(newCode(x, sid)) });
        return { sid, notify: client => send(ws, { type: 'authorized', client }) };
      }
    }
    if (tokenOk(String(value || '').trim())) {
      const x = sessions.get('owner');
      return {
        sid: 'owner',
        notify: client => {
          if (x && x.page) send(x.page.ws, { type: 'authorized', client });
        },
      };
    }
    return null;
  }
  const oauth = createOAuth({ relayToken: token, secret: oauthSecret, confirm, publicUrl, limiter: { clientIp, blocked, failed }, log });

  const head = (res, code, type, extra) =>
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
  const json = (res, code, body, extra) => {
    head(res, code, 'application/json', extra);
    res.end(JSON.stringify(body));
  };
  async function readBody(req) {
    const chunks = [];
    let n = 0;
    for await (const c of req) {
      n += c.length;
      if (n > MAX_BODY) throw Object.assign(new Error('too large'), { code: 413 });
      chunks.push(c);
    }
    if (!n) return undefined;
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw Object.assign(new Error('bad json'), { code: 400 });
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://relay');
      const p = url.pathname;
      if (p === '/healthz') return json(res, 200, { ok: true });
      if (p === '/' && req.method === 'GET') {
        head(res, 200, 'text/plain; charset=utf-8');
        return res.end(
          'Vignette relay ' + VERSION + '. Editor tab: wss://<this host>/page. Agents: https://<this host>/mcp (Bearer token or OAuth) or /mcp/<token>.\n',
        );
      }
      if (await oauth.handle(req, res, url)) return;
      const m = /^\/mcp(?:\/(.+))?$/.exec(p); // the token may hold '/' (Render's generated values are base64)
      if (!m) return json(res, 404, { error: 'not found' });
      // browser-based MCP clients: the credentials are bearer tokens, not cookies, so any origin may call
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...MCP_CORS, 'access-control-max-age': '86400' });
        return res.end();
      }
      for (const [k, v] of Object.entries(MCP_CORS)) res.setHeader(k, v);
      const ip = clientIp(req);
      const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
      let given = m[1]
        ? (() => {
            try {
              return decodeURIComponent(m[1]);
            } catch {
              return '';
            }
          })()
        : bearer
          ? bearer[1].trim()
          : '';
      if (m[1] && !tokenOk(given) && given.endsWith('/')) given = given.slice(0, -1);
      const oauthSid = !m[1] && given.startsWith('v1.') ? oauth.accessSession(given, req) : null;
      const sid = oauthSid || (tokenOk(given) ? 'owner' : null);
      if (!sid) {
        // no credentials at all is how an OAuth client starts (it reads the challenge), so only wrong ones count
        if (!given) return json(res, 401, { error: 'sign in with OAuth, or send the relay token' }, { 'www-authenticate': oauth.challenge(req) });
        // a properly signed access token that has only expired is not an attack: tell the client to refresh, uncounted
        if (!m[1] && given.startsWith('v1.') && oauth.accessExpired(given))
          return json(res, 401, { error: 'the access token has expired; refresh it' }, { 'www-authenticate': oauth.challenge(req, 'invalid_token') });
        if (blocked(ip)) return json(res, 429, { error: 'too many attempts; wait a minute' });
        failed(ip);
        return json(
          res,
          401,
          { error: 'missing or wrong relay token, or an expired access token' },
          { 'www-authenticate': m[1] ? 'Bearer realm="vignette-relay"' : oauth.challenge(req, 'invalid_token') },
        );
      }
      if (req.method !== 'POST')
        return json(
          res,
          405,
          { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: this relay is stateless, use POST' }, id: null },
          { allow: 'POST' },
        );
      const body = await readBody(req);
      // stateless: a fresh server and transport per request, so a restart (Render sleep, redeploy) never strands a session
      const s = mcpServer(sid),
        t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => {
        t.close().catch(() => {});
        s.close().catch(() => {});
      });
      await s.connect(t);
      await t.handleRequest(req, res, body);
    } catch (e) {
      if (!e.code || typeof e.code !== 'number') log('error: ' + ((e && e.stack) || e));
      if (!res.headersSent) json(res, typeof e.code === 'number' ? e.code : 500, { error: typeof e.code === 'number' ? e.message : 'server error' });
      else res.destroy();
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_HELLO });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://relay');
    const origin = String(req.headers.origin || '').replace(/\/+$/, '');
    const reject = (code, msg) => {
      socket.write('HTTP/1.1 ' + code + ' ' + msg + '\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
      socket.destroy();
    };
    if (url.pathname !== '/page') return reject(404, 'Not Found');
    if (origins.size && !origins.has(origin)) return reject(403, 'Forbidden');
    // the token comes in the hello, after the upgrade; until then a socket counts as pending, and few may be
    if (pending >= MAX_PENDING || pages >= MAX_PAGES) return reject(503, 'Service Unavailable');
    if ((pendingIp.get(clientIp(req)) || 0) >= MAX_PENDING_PER_IP) return reject(429, 'Too Many Requests');
    wss.handleUpgrade(req, socket, head, ws => onPage(ws, req));
  });

  function onPage(ws, req) {
    const ip = clientIp(req);
    let accepted = false,
      alive = true,
      isPending = true,
      counted = false,
      x = null;
    pending++;
    pendingIp.set(ip, (pendingIp.get(ip) || 0) + 1);
    // until the hello is accepted a frame may be only MAX_HELLO; the ws receiver reads its limit from this field
    if (ws._receiver) ws._receiver._maxPayload = MAX_HELLO;
    const unpend = () => {
      if (isPending) {
        isPending = false;
        pending--;
        const n = (pendingIp.get(ip) || 1) - 1;
        if (n > 0) pendingIp.set(ip, n);
        else pendingIp.delete(ip);
      }
    };
    const helloTimer = setTimeout(() => {
      if (!accepted) {
        unpend();
        ws.close(4401, 'no hello');
      }
    }, HELLO_MS);
    const pinger = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      try {
        ws.ping();
      } catch (e) {}
    }, PING_MS);
    ws.on('pong', () => {
      alive = true;
    });
    ws.on('message', (data, isBinary) => {
      alive = true;
      if (isBinary) return;
      let m;
      try {
        m = JSON.parse(String(data));
      } catch {
        return;
      }
      if (!m || typeof m !== 'object' || typeof m.type !== 'string') return;
      if (!accepted) {
        if (m.type !== 'hello') return;
        clearTimeout(helloTimer);
        unpend();
        let sid;
        if (m.token != null && m.token !== '') {
          // paired with RELAY_TOKEN: the owner session
          if (!tokenOk(m.token)) {
            if (blocked(ip)) {
              send(ws, { type: 'hello/rejected', reason: 'rate', message: 'Too many wrong tokens from this address; wait a minute.' });
              return ws.close(4429, 'too many attempts');
            }
            failed(ip);
            send(ws, { type: 'hello/rejected', reason: 'token', message: 'Wrong relay token.' });
            return ws.close(4401, 'wrong token');
          }
          sid = 'owner';
        } else if (typeof m.session === 'string' && /^[\w-]{32,128}$/.test(m.session)) {
          if ((perIp.get(ip) || 0) >= MAX_PER_IP) {
            send(ws, { type: 'hello/rejected', reason: 'busy', message: 'Too many editor tabs from this address are connected.' });
            return ws.close(4429, 'too many tabs');
          }
          if (!helloOk(ip)) {
            send(ws, { type: 'hello/rejected', reason: 'rate', message: 'Too many connections from this address; wait a minute.' });
            return ws.close(4429, 'too many hellos');
          }
          sid = sidFor(m.session);
          if (!makeRoom(sid)) {
            send(ws, { type: 'hello/rejected', reason: 'busy', message: 'The relay is full; try again later.' });
            return ws.close(4429, 'full');
          }
          perIp.set(ip, (perIp.get(ip) || 0) + 1);
          counted = true;
        } else {
          send(ws, { type: 'hello/rejected', reason: 'token', message: 'The hello has no session or token.' });
          return ws.close(4401, 'no session');
        }
        accepted = true;
        x = sessionOf(sid);
        if (ws._receiver) ws._receiver._maxPayload = MAX_MESSAGE; // an accepted tab sends previews and exports
        if (x.page) {
          const old = x.page.ws;
          dropPage(x, old, 'replaced by a newer tab');
          send(old, { type: 'replaced', message: 'Another Vignette tab took over the connection for agents.' });
          old.close(4000, 'replaced');
        }
        x.page = {
          ws,
          tools: cleanTools(m.tools),
          title: String(m.title || '').slice(0, 200),
          url: String(m.url || '').slice(0, 500),
          since: new Date().toISOString(),
        };
        x.lastTools = x.page.tools;
        x.seen = Date.now();
        pages++;
        for (const w of [...x.waiters]) w();
        send(ws, {
          type: 'hello/accepted',
          version: VERSION,
          tools: x.page.tools.length,
          session: sid === 'owner' ? 'owner' : 'private',
          code: showCode(newCode(x, sid)),
        });
        log('page connected: ' + (sid === 'owner' ? 'owner' : 'private') + ' session, ' + x.page.tools.length + ' tools (' + pages + ' tabs)');
        return;
      }
      if (!x || !x.page || x.page.ws !== ws) return;
      if (m.type === 'ping') return send(ws, { type: 'pong' });
      if (m.type === 'tools/changed') {
        x.page.tools = cleanTools(m.tools);
        x.lastTools = x.page.tools;
        return;
      }
      if (m.type === 'result' && typeof m.callId === 'string') {
        const c = calls.get(m.callId);
        if (!c || c.ws !== ws) return;
        const r = m.result;
        c.resolve(r && typeof r === 'object' && Array.isArray(r.content) ? r : errResult('The Vignette tab sent a malformed result.'));
      }
    });
    ws.on('close', () => {
      unpend();
      clearTimeout(helloTimer);
      clearInterval(pinger);
      if (counted) {
        const n = (perIp.get(ip) || 1) - 1;
        if (n > 0) perIp.set(ip, n);
        else perIp.delete(ip);
      }
      if (x) dropPage(x, ws, 'closed');
    });
    ws.on('error', () => {});
  }

  return {
    server,
    status,
    close: () =>
      new Promise(r => {
        clearInterval(sweep);
        clearInterval(sessionSweep);
        oauth.close();
        for (const x of sessions.values()) for (const w of [...x.waiters]) w();
        for (const c of wss.clients) c.terminate();
        wss.close();
        server.close(() => r());
      }),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const opt = (n, d) => {
    const i = argv.indexOf('--' + n);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
  };
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(
      'RELAY_TOKEN=<secret> node relay/server.mjs [--port 10000] [--host 127.0.0.1 (0.0.0.0 on Render)]\n  TRUST_PROXY_HOPS=<n> counts the proxies in front of the relay (default 1 on Render, else 0: X-Forwarded-For is ignored).\n  ALLOWED_ORIGINS=https://your-vignette.onrender.com limits which pages may connect (comma separated).\n  PUBLIC_URL=https://your-relay.example is the address OAuth clients see (Render: RENDER_EXTERNAL_URL is used).\n  OAUTH_SECRET=<secret> signs OAuth clients and tokens (default: derived from RELAY_TOKEN); change it to sign every client out. See AGENTS.md.',
    );
    process.exit(0);
  }
  let relay;
  try {
    relay = createRelay({
      token: process.env.RELAY_TOKEN,
      allowedOrigins: String(process.env.ALLOWED_ORIGINS || '').split(','),
      trustProxyHops: Number(process.env.TRUST_PROXY_HOPS ?? (process.env.RENDER ? 1 : 0)) || 0,
      publicUrl: process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL,
      oauthSecret: process.env.OAUTH_SECRET || undefined,
      log: s => console.log(new Date().toISOString() + ' ' + s),
    });
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  // on Render (which sets RENDER) listen on every interface; elsewhere only on this machine unless --host says otherwise
  const port = Number(opt('port', process.env.PORT || 10000)),
    host = opt('host', process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1'));
  relay.server.listen(port, host, () => console.log(`Vignette relay ${VERSION} on ${host}:${port}: page wss://…/page, agents https://…/mcp`));
  const stop = () => relay.close().then(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
