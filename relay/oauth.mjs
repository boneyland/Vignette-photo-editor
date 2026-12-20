// OAuth 2.1 for the hosted relay, so clients that cannot send a header (a custom connector in the Claude apps)
// can connect to https://<relay>/mcp. It follows the MCP authorization spec: protected resource metadata (RFC 9728),
// authorization server metadata (RFC 8414), dynamic client registration (RFC 7591) and PKCE with S256 (RFC 7636).
//
// The consent page asks for the pairing code that the user's own editor tab shows (More > Agent relay), and the
// tokens it issues reach that tab's session only. RELAY_TOKEN entered there instead names the owner session (the tab
// paired with the token by hand), as the bearer token does.
//
// Nothing is kept on disk and nothing needs to survive a restart (Render sleeps and redeploys): client ids,
// authorisation codes and tokens are signed with a key derived from OAUTH_SECRET, or from RELAY_TOKEN when that is
// not set. Changing that secret revokes every client and token at once. Codes and refresh tokens are single use,
// remembered in memory for as long as this process runs. So a restart (Render sleeps and redeploys) forgets which
// were used: an authorisation code from before the restart is therefore refused (it lives five minutes; the user
// just signs in again), but a refresh token used before the restart can be used once more until it expires after
// 30 days. Nothing signed can tell, and keeping a store would need a disk; AGENTS.md says so.
import crypto from 'node:crypto';

const CODE_S = 300,
  ACCESS_S = 3600,
  REFRESH_S = 30 * 86400,
  REQUEST_S = 600;
const MAX_FORM = 64 * 1024,
  MAX_USED = 20000;
const MAX_CLIENT_ID = 2000; // the signed client id travels inside every request, code and token, which open() limits to 8192
const MAX_STATE = 500,
  MAX_SCOPE = 100,
  MAX_REGISTER = 60; // MAX_REGISTER: registrations a minute from one address
const SCOPE = 'vignette';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const b64u = buf => Buffer.from(buf).toString('base64url');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const now = () => Math.floor(Date.now() / 1000);

export function createOAuth({ relayToken, secret, confirm, publicUrl, limiter, log = () => {} }) {
  const key = crypto
    .createHmac('sha256', secret || relayToken)
    .update('vignette-relay oauth v1')
    .digest();
  const startedMs = Date.now(); // codes issued before this process started, or in its first millisecond, could have been used already
  const sign = payload => {
    const p = b64u(JSON.stringify(payload));
    return (
      'v1.' +
      p +
      '.' +
      b64u(
        crypto
          .createHmac('sha256', key)
          .update('v1.' + p)
          .digest(),
      )
    );
  };
  // a signed value of the given type that has not expired, or null
  function open(s, type, allowExpired) {
    if (typeof s !== 'string' || s.length > 8192) return null;
    const m = /^v1\.([\w-]+)\.([\w-]+)$/.exec(s);
    if (!m) return null;
    const want = crypto
        .createHmac('sha256', key)
        .update('v1.' + m[1])
        .digest(),
      got = Buffer.from(m[2], 'base64url');
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    let p;
    try {
      p = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (!p || p.t !== type || (p.exp && p.exp < now() && !allowExpired)) return null;
    return p;
  }
  // single-use codes and refresh tokens: id -> expiry
  const used = new Map();
  const useOnce = (id, exp) => {
    if (used.has(id)) return false;
    if (used.size >= MAX_USED) {
      // full: forget what has expired first, and only then the oldest
      const t = now();
      for (const [k, e] of used) if (e < t) used.delete(k);
      if (used.size >= MAX_USED) used.delete(used.keys().next().value);
    }
    used.set(id, exp);
    return true;
  };
  const sweep = setInterval(() => {
    const t = now();
    for (const [k, e] of used) if (e < t) used.delete(k);
  }, 600000);
  sweep.unref();

  const regs = new Map(); // address -> { n, t }: registrations in the last minute
  const registerOk = ip => {
    const t = Date.now();
    let r = regs.get(ip);
    if (!r || t - r.t > 60000) {
      if (!r && regs.size >= 10000) regs.delete(regs.keys().next().value);
      r = { n: 0, t };
      regs.set(ip, r);
    }
    return ++r.n <= MAX_REGISTER;
  };

  const fixed = publicUrl ? String(publicUrl).replace(/\/+$/, '') : '';
  const baseFor = req =>
    fixed ||
    (String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim() || 'http') +
      '://' +
      (req.headers.host || 'localhost');
  const resourceFor = req => baseFor(req) + '/mcp';
  const metadataUrl = req => baseFor(req) + '/.well-known/oauth-protected-resource/mcp';

  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  };
  const send = (res, code, type, body, extra) => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
    res.end(body);
  };
  const json = (res, code, body, extra) => send(res, code, 'application/json', JSON.stringify(body), { ...cors, ...extra });
  const oauthError = (res, code, error, description) => json(res, code, { error, ...(description ? { error_description: description } : {}) });

  async function readParams(req) {
    const chunks = [];
    let n = 0;
    for await (const c of req) {
      n += c.length;
      if (n > MAX_FORM) throw Object.assign(new Error('too large'), { code: 413 });
      chunks.push(c);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    if (/^application\/json/i.test(req.headers['content-type'] || '')) {
      try {
        const o = JSON.parse(text || '{}');
        return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
      } catch {
        throw Object.assign(new Error('bad json'), { code: 400 });
      }
    }
    return Object.fromEntries(new URLSearchParams(text));
  }

  // redirect URIs: https anywhere, or http on a loopback address (Claude Code, other native clients)
  function redirectOk(u) {
    let x;
    try {
      x = new URL(u);
    } catch {
      return false;
    }
    if (x.hash || x.username || x.password) return false;
    return x.protocol === 'https:' || (x.protocol === 'http:' && LOOPBACK.has(x.hostname));
  }
  // exact match, except that a loopback URI matches on any port (RFC 8252 7.3)
  function redirectMatches(registered, given) {
    if (registered.includes(given)) return true;
    let g;
    try {
      g = new URL(given);
    } catch {
      return false;
    }
    if (g.protocol !== 'http:' || !LOOPBACK.has(g.hostname)) return false;
    return registered.some(r => {
      try {
        const x = new URL(r);
        return x.protocol === 'http:' && x.hostname === g.hostname && x.pathname === g.pathname && x.search === g.search;
      } catch {
        return false;
      }
    });
  }
  const withParams = (u, params) => {
    const x = new URL(u);
    for (const [k, v] of Object.entries(params)) if (v != null && v !== '') x.searchParams.set(k, v);
    return x.toString();
  };

  function consentPage(res, { code = 200, client, redirectUri, request, error }) {
    const host = new URL(redirectUri).host,
      loop = LOOPBACK.has(new URL(redirectUri).hostname);
    const body = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">
<title>Connect to your Vignette relay</title><style>
body{font:15px/1.5 system-ui,sans-serif;background:#16171a;color:#e8e8ea;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:26rem;padding:2rem;background:#212227;border-radius:12px;margin:1rem}h1{font-size:1.25rem;margin:0 0 1rem}
p{margin:.6rem 0}b{color:#fff}.warn{color:#f0c060}.err{color:#ff7a7a}label{display:block;margin:1.2rem 0 .3rem}
input{width:100%;box-sizing:border-box;padding:.6rem;border-radius:6px;border:1px solid #444;background:#111;color:#fff;font:inherit}
.row{display:flex;flex-direction:row-reverse;gap:.6rem;margin-top:1.2rem}button{flex:1;padding:.6rem;border-radius:6px;border:0;font:inherit;cursor:pointer}
.ok{background:#e8e8ea;color:#111}.no{background:#33343a;color:#e8e8ea}</style></head><body><main>
<h1>Connect to your Vignette relay</h1>
<p><b>${esc(client.n || 'An MCP client')}</b> is asking to use your Vignette editor: it will be able to see and edit the photo open there, and export it.</p>
<p>In Vignette, open <b>More &gt; Agent relay</b> and type the code it shows. Keep that tab open while the agent works.</p>
<p>After you approve, you go back to <b>${esc(host)}</b>.</p>
${loop ? '<p class="warn">That address is on this computer. Approve only if you just started this connection yourself, for example from Claude Code.</p>' : ''}
<!-- Approve comes first so Enter approves; row-reverse shows it on the right -->
<form method="post" action="/oauth/authorize"><input type="hidden" name="request" value="${esc(request)}">
<label for="code">Code from your Vignette tab</label><input id="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD-EFGH" autofocus>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<div class="row"><button class="ok" name="action" value="approve">Approve</button><button class="no" name="action" value="deny">Deny</button></div></form>
</main></body></html>`;
    send(res, code, 'text/html; charset=utf-8', body, {
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
    });
  }
  const errorPage = (res, code, msg) =>
    send(res, code, 'text/html; charset=utf-8', `<!DOCTYPE html><meta charset="utf-8"><title>Vignette relay</title><p>${esc(msg)}</p>`, {
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    });

  function issueTokens(c, sid, aud, scope) {
    const t = now();
    return {
      access_token: sign({ t: 'access', c, sid, aud, sc: scope, exp: t + ACCESS_S, j: b64u(crypto.randomBytes(9)) }),
      token_type: 'Bearer',
      expires_in: ACCESS_S,
      refresh_token: sign({ t: 'refresh', c, sid, aud, sc: scope, exp: t + REFRESH_S, j: b64u(crypto.randomBytes(12)) }),
      scope,
    };
  }

  // returns true when it answered the request
  async function handle(req, res, url) {
    const p = url.pathname,
      base = baseFor(req);
    if (req.method === 'OPTIONS' && (p.startsWith('/.well-known/') || p.startsWith('/oauth/'))) {
      res.writeHead(204, { ...cors, 'access-control-max-age': '86400' });
      res.end();
      return true;
    }

    if (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp') {
      json(res, 200, {
        resource: base + '/mcp',
        authorization_servers: [base],
        scopes_supported: [SCOPE],
        bearer_methods_supported: ['header'],
        resource_name: 'Vignette relay',
      });
      return true;
    }
    if (p === '/.well-known/oauth-authorization-server' || p === '/.well-known/openid-configuration') {
      json(res, 200, {
        issuer: base,
        authorization_endpoint: base + '/oauth/authorize',
        token_endpoint: base + '/oauth/token',
        registration_endpoint: base + '/oauth/register',
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: [SCOPE, 'offline_access'],
        authorization_response_iss_parameter_supported: true,
      });
      return true;
    }

    if (p === '/oauth/register') {
      if (req.method !== 'POST') {
        json(res, 405, { error: 'method not allowed' }, { allow: 'POST' });
        return true;
      }
      if (!registerOk(limiter.clientIp(req))) {
        oauthError(res, 429, 'slow_down', 'too many registrations from this address; wait a minute');
        return true;
      }
      const b = await readParams(req);
      const uris = b.redirect_uris;
      if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(u => typeof u === 'string' && u.length <= 2000 && redirectOk(u))) {
        oauthError(res, 400, 'invalid_redirect_uri', 'redirect_uris must be https URLs, or http on localhost/127.0.0.1');
        return true;
      }
      const grants = Array.isArray(b.grant_types) ? b.grant_types : ['authorization_code', 'refresh_token'];
      if (!grants.includes('authorization_code')) {
        oauthError(res, 400, 'invalid_client_metadata', 'only the authorization_code grant is supported');
        return true;
      }
      const name = typeof b.client_name === 'string' ? b.client_name.slice(0, 100) : '';
      const iat = now();
      const client_id = sign({ t: 'client', r: uris, n: name, iat });
      if (client_id.length > MAX_CLIENT_ID) {
        oauthError(res, 400, 'invalid_redirect_uri', 'the redirect_uris are too long in all');
        return true;
      }
      log('oauth: registered client ' + JSON.stringify(name) + ' for ' + uris.map(u => new URL(u).host).join(', '));
      json(res, 201, {
        client_id,
        client_id_issued_at: iat,
        client_name: name || undefined,
        redirect_uris: uris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        scope: SCOPE,
      });
      return true;
    }

    if (p === '/oauth/authorize' && req.method === 'GET') {
      const q = url.searchParams,
        client = open(q.get('client_id'), 'client');
      if (!client) {
        errorPage(res, 400, 'Unknown client. Remove the connector and add it again.');
        return true;
      }
      const redirectUri = q.get('redirect_uri') || (client.r.length === 1 ? client.r[0] : '');
      if (!redirectUri || !redirectMatches(client.r, redirectUri)) {
        errorPage(res, 400, 'This redirect address was not registered by the client.');
        return true;
      }
      const back = (error, description) => {
        res.writeHead(302, {
          location: withParams(redirectUri, { error, error_description: description, state: q.get('state'), iss: base }),
          'cache-control': 'no-store',
        });
        res.end();
        return true;
      };
      if (redirectUri.length > 2000) {
        errorPage(res, 400, 'This redirect address is too long.');
        return true;
      }
      if ((q.get('state') || '').length > MAX_STATE) return back('invalid_request', 'state is longer than ' + MAX_STATE + ' characters');
      if ((q.get('scope') || '').length > MAX_SCOPE) return back('invalid_request', 'scope is longer than ' + MAX_SCOPE + ' characters');
      if (q.get('response_type') !== 'code') return back('unsupported_response_type', 'only response_type=code is supported');
      const challenge = q.get('code_challenge') || '';
      if (q.get('code_challenge_method') !== 'S256' || !/^[\w-]{43,128}$/.test(challenge))
        return back('invalid_request', 'PKCE with code_challenge_method=S256 is required');
      const resource = q.get('resource');
      if (resource && resource.replace(/\/+$/, '') !== base + '/mcp') return back('invalid_target', 'this server only issues tokens for ' + base + '/mcp');
      const request = sign({
        t: 'request',
        c: q.get('client_id'),
        ru: redirectUri,
        ex: q.get('redirect_uri') ? 1 : 0,
        cc: challenge,
        st: q.get('state') || '',
        sc: q.get('scope') || SCOPE,
        exp: now() + REQUEST_S,
      });
      consentPage(res, { client, redirectUri, request });
      return true;
    }

    if (p === '/oauth/authorize' && req.method === 'POST') {
      const b = await readParams(req),
        r = open(b.request, 'request'),
        client = r && open(r.c, 'client');
      if (!r || !client) {
        errorPage(res, 400, 'This sign-in request has expired. Start connecting again from the app.');
        return true;
      }
      const go = params => {
        res.writeHead(303, { location: withParams(r.ru, { ...params, state: r.st, iss: base }), 'cache-control': 'no-store' });
        res.end();
        return true;
      };
      if (b.action !== 'approve') return go({ error: 'access_denied', error_description: 'the request was denied' });
      const ip = limiter.clientIp(req);
      // a wrong code counts towards the per-address limit before it is even looked up, so codes cannot be guessed fast
      if (limiter.blocked(ip)) {
        consentPage(res, {
          code: 429,
          client,
          redirectUri: r.ru,
          request: b.request,
          error: 'Too many wrong codes from this address. Wait a minute and try again.',
        });
        return true;
      }
      const ok = confirm(b.code);
      if (!ok) {
        limiter.failed(ip);
        consentPage(res, {
          code: 401,
          client,
          redirectUri: r.ru,
          request: b.request,
          error: 'That code does not match a Vignette tab that is open now. Check the code in More > Agent relay.',
        });
        return true;
      }
      ok.notify(client.n || 'An agent');
      log(
        'oauth: approved ' +
          JSON.stringify(client.n || '') +
          ' for a ' +
          (ok.sid === 'owner' ? 'owner' : 'private') +
          ' session, returning to ' +
          new URL(r.ru).host,
      );
      return go({
        code: sign({
          t: 'code',
          c: r.c,
          ru: r.ru,
          ex: r.ex,
          cc: r.cc,
          sc: r.sc,
          sid: ok.sid,
          aud: base + '/mcp',
          exp: now() + CODE_S,
          im: Date.now(),
          j: b64u(crypto.randomBytes(12)),
        }),
      });
    }

    if (p === '/oauth/token') {
      if (req.method !== 'POST') {
        json(res, 405, { error: 'method not allowed' }, { allow: 'POST' });
        return true;
      }
      const b = await readParams(req);
      const clientId = typeof b.client_id === 'string' ? b.client_id : '';
      if (!open(clientId, 'client')) {
        oauthError(res, 401, 'invalid_client', 'unknown client; register again');
        return true;
      }
      if (b.grant_type === 'authorization_code') {
        const c = open(b.code, 'code');
        if (!c || c.c !== clientId) {
          oauthError(res, 400, 'invalid_grant', 'the code is invalid or has expired');
          return true;
        }
        if (!(c.im > startedMs)) {
          oauthError(res, 400, 'invalid_grant', 'the relay restarted since this code was issued; sign in again');
          return true;
        }
        // required (and equal) only if the authorisation request had one (RFC 6749 4.1.3); a given one must always match
        if (c.ex ? b.redirect_uri !== c.ru : b.redirect_uri && b.redirect_uri !== c.ru) {
          oauthError(res, 400, 'invalid_grant', 'redirect_uri does not match');
          return true;
        }
        const v = typeof b.code_verifier === 'string' ? b.code_verifier : '';
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(v) || b64u(crypto.createHash('sha256').update(v).digest()) !== c.cc) {
          oauthError(res, 400, 'invalid_grant', 'code_verifier does not match');
          return true;
        }
        if (b.resource && String(b.resource).replace(/\/+$/, '') !== c.aud) {
          oauthError(res, 400, 'invalid_target');
          return true;
        }
        if (!useOnce('c.' + c.j, c.exp)) {
          oauthError(res, 400, 'invalid_grant', 'the code was already used');
          return true;
        }
        json(res, 200, issueTokens(clientId, c.sid, c.aud, c.sc));
        return true;
      }
      if (b.grant_type === 'refresh_token') {
        const t = open(b.refresh_token, 'refresh');
        if (!t || t.c !== clientId || t.aud !== base + '/mcp') {
          oauthError(res, 400, 'invalid_grant', 'the refresh token is invalid or has expired');
          return true;
        }
        if (!useOnce('r.' + t.j, t.exp)) {
          oauthError(res, 400, 'invalid_grant', 'the refresh token was already used');
          return true;
        }
        json(res, 200, issueTokens(clientId, t.sid, t.aud, t.sc));
        return true;
      }
      oauthError(res, 400, 'unsupported_grant_type');
      return true;
    }
    return false;
  }

  // the session an access token this relay issued for its /mcp on this host was granted, or null
  const accessSession = (s, req) => {
    const t = open(s, 'access');
    return t && t.aud === resourceFor(req) && typeof t.sid === 'string' ? t.sid : null;
  };
  // true for an access token this relay signed that has expired (a client should refresh it, not be counted as an attacker)
  const accessExpired = s => {
    const t = open(s, 'access', true);
    return !!t && t.exp < now();
  };
  const challenge = (req, error) =>
    'Bearer realm="vignette-relay", resource_metadata="' + metadataUrl(req) + '", scope="' + SCOPE + '"' + (error ? ', error="' + error + '"' : '');

  return { handle, accessSession, accessExpired, challenge, close: () => clearInterval(sweep) };
}
