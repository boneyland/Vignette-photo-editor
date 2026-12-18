# Audit 2026-12-16: relay-deploy (bugs, security, performance, test gaps)
Commit: 3447ed9 · Agents: 1 · Time: ~5 min (agent 2.2 min) · Findings: 0/4/10 · Dropped on checking: 0 (0 moved; 0 duplicates merged)

## Summary
No way was found for one session's agent to reach another session's tab: session ids are SHA-256 of a tab-held secret, signed tokens carry a checked type and audience, PKCE S256 and the redirect URI are enforced, and secrets are compared in constant time. The weak spots are availability and abuse limits on the free 512 MB instance: an unauthenticated hello can hold up to 64 MB per socket and per session, the pending-hello cap is global, and the in-memory single-use store resets on every restart. Nothing here is high, but M1 and M2 are reachable by anyone without credentials and the relay is live in production. Live static-site headers matched `render.yaml` on 2026-12-15 23:48 UTC (its `last-modified` predated #15, so the PWA files may not have been deployed yet).
Hot spots (last 300 commits): AGENTS.md 27, agent/vignette-webmcp.js 12, render.yaml 5, serve.mjs 4, tests/relay-e2e.mjs 3, relay/server.mjs 2, tests/relay.mjs 2, relay/oauth.mjs 1.

## Fix plan
Items 1-5 opened as PRs #16-#20 on 2026-12-16 (open, not merged). Each item is one branch and one pull request against main, reviewed and squash-merged by the maintainer once CI
passes, in this order. Line numbers are at commit 3447ed9; if they have moved, find the code by the quoted evidence.
Merging any of these deploys the hosted relay for every user (sessions drop; agents reconnect).

- [x] 1. **Bound what an unauthenticated socket can cost**: small `maxPayload` until hello is accepted, cap total tools JSON and description length, count pending sockets per address, rate-limit hellos per address, tests for each (covers M1, M2) · branch `fix/relay-hello-limits` · PR: #16 (open)
- [x] 2. **Client address behind Render's proxy**: a trusted-hop setting (or Render's client-address header), socket address when no proxy; stop counting properly signed expired access tokens as failures (covers M3, L5) · branch `fix/relay-client-ip` · PR: #17 (open)
- [x] 3. **Replay after restart**: decide between a rotation counter in refresh tokens, a shorter `REFRESH_S`, or documenting the limit in AGENTS.md (covers M4) · branch `fix/relay-replay-after-restart` · PR: #18 (open)
- [x] 4. **OAuth edge cases**: cap total redirect URI length at registration, accept an omitted `redirect_uri` at token time when omitted at authorize, rate-limit and quieten `/oauth/register`, OPTIONS on `/mcp` (covers L6, L7, L8, L9) · branch `fix/relay-oauth-edges` · PR: #19 (open)
- [x] 5. **render.yaml**: a test that runs the `buildCommand` into a temp dir and checks every `PRECACHE` file and `relay.json`; JSON-safe `relay.json`; previews and `ALLOWED_ORIGINS`; document the CSP and `PUBLIC_URL` (covers L10, L11, L12, L13) · branch `fix/render-build-test` · PR: #20 (open)

L14 and the rest can ride along or wait for the next audit.

## Since the last audit
None: first audit. No open PRs touch this area.

## Findings
### High
None.

### Medium
**M1. Memory exhaustion before authentication** · [relay/server.mjs:190](../relay/server.mjs#L190), [:198](../relay/server.mjs#L198), [:231-234](../relay/server.mjs#L231), [:69](../relay/server.mjs#L69) · checked: `MAX_MESSAGE` (64 MB) and `maxPayload` read at lines 25 and 190; `cleanTools` caps count and name only (line 81).
`new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE })`. A private-session hello needs no secret, so up to 16 pending sockets can each send a 64 MB frame inside the 5 s window, and an accepted hello keeps up to ~64 MB of `lastTools` per session for 6 h after the tab leaves. `MAX_PER_IP` limits concurrent tabs, not reconnect rate, so one address can create many large sessions on a 512 MB instance. Trigger: open `/page`, send a hello with 200 tools of 300 KB descriptions, disconnect, repeat with fresh secrets. uncertain: the exact peak RSS (a bounded 16-socket test would settle it). Fix: see Fix plan 1.

**M2. Pending-hello cap is global** · [relay/server.mjs:198](../relay/server.mjs#L198), [:204-207](../relay/server.mjs#L204) · checked: line 198 read.
`if (pending >= MAX_PENDING || pages >= MAX_PAGES) return reject(503, ...)`. One address opening 16 sockets every 5 s without a hello keeps every real tab out. Fix: per-address pending count (about 3), 429 past it.

**M3. Client address may be a shared proxy** · [relay/server.mjs:45](../relay/server.mjs#L45), [relay/oauth.mjs:175](../relay/oauth.mjs#L175) · checked: code matches the comment; Render's real header layout not looked at.
`clientIp` takes the last `X-Forwarded-For` entry. If that is a shared edge address, all users share one failure bucket and one 20-tab cap; if the relay is reached directly (`relay:hosted --host`), the entry is attacker-supplied and the limiter can be spoofed. uncertain: what Render's header holds (a request log would settle it). Fix: Fix plan 2.

**M4. Single-use codes and refresh tokens reset on restart** · [relay/oauth.mjs:38-46](../relay/oauth.mjs#L38) · checked: `MAX_USED` and the eviction line read.
`if (used.size >= MAX_USED) used.delete(used.keys().next().value);`. The free plan sleeps and redeploys, so a rotated refresh token (30 days) or an unexpired code (5 min) can be replayed after a restart; the eldest unexpired entry is evicted at 20,000; replaying a used refresh token does not revoke the newer chain. The header comment says "for as long as this process runs" but the consequence is not in AGENTS.md. Fix: Fix plan 3.

### Low
Read from the agent's report, not re-checked unless marked.

- **L5** [relay/server.mjs:171-176](../relay/server.mjs#L171): a signed but expired access token counts as a failure; after 10 a minute the client gets 429, not 401 `invalid_token`, so it may not refresh.
- **L6** [relay/oauth.mjs:29](../relay/oauth.mjs#L29), `:148` (checked: the 8192 limit in `open()`): registration allows 10 redirect URIs of 2000 characters, the signed `client_id` embeds them (~27 KB), so a 201 registration yields a client id every later `open()` rejects. Same for a long `scope`.
- **L7** [relay/oauth.mjs:157](../relay/oauth.mjs#L157), `:196`: `redirect_uri` omitted at authorize (one registered URI) must still be sent identically at the token request; RFC 6749 does not require it.
- **L8** [relay/oauth.mjs:137-152](../relay/oauth.mjs#L137): `/oauth/register` has no rate limit and logs a line per call; any client can name itself "Claude" (the consent page shows the redirect host).
- **L9** [relay/server.mjs:163-177](../relay/server.mjs#L163): no CORS or OPTIONS for `/mcp` (preflight gets 401), so browser-based MCP clients fail; server-side connectors are unaffected.
- **L10** [relay/oauth.mjs:49](../relay/oauth.mjs#L49): without `PUBLIC_URL` or `RENDER_EXTERNAL_URL` the base URL trusts Host and `X-Forwarded-Proto`; a custom domain on Render still names the onrender.com address. `render.yaml` has only a comment for `PUBLIC_URL`.
- **L11** [render.yaml:9](../render.yaml#L9): `printf '{"url":"%s"}\n'` breaks the JSON if `RELAY_URL` contains `"` or `%`; no test runs the build command (`relay-e2e` fakes `relay.json`; `test:pwa` regex-checks the `cp` line); a new top-level file must be added in `render.yaml`, `sw.js` `PRECACHE` and `PUBLISHED` in `tests/relay-e2e.mjs`.
- **L12** [render.yaml:38-39,54](../render.yaml#L38): previews use the production `RELAY_URL` and `ALLOWED_ORIGINS` names only the main site, so a preview's origin is refused (403) by the production relay and cannot pair. uncertain: how Render treats `sync: false` for previews.
- **L13** [render.yaml](../render.yaml): the CSP and Referrer-Policy are in the Blueprint but not sent by `serve.mjs`; harmless, unrecorded, so likely to drift. The isolation headers match.
- **L14** [relay/server.mjs:137](../relay/server.mjs#L137): the pairing code is looked up in a Map (not constant time); impractical to time given 2^40 codes and 10 guesses a minute. Note only.

Test gaps (no test reaches): a hello with huge tools, reconnect flooding, per-address pending sockets, expired token to 429, long redirect URIs, omitted `redirect_uri`, replay of a used code or refresh token after a restart, OPTIONS on `/mcp`, the real `render.yaml` build command, preview and `ALLOWED_ORIGINS` behaviour, `MAX_PER_IP` and `MAX_PAGES`, the idle sweep and `lastTools` retention, the 4 MB body limit (413), a trailing slash on `/mcp/<token>`, an `X-Forwarded-For` chain of more than two entries.

## Coverage

| Area | Files and sections | Lines | Read in full | Not covered|
|---|---|---|---|---|
| relay-deploy | relay/server.mjs | 275 | yes | |
| | relay/oauth.mjs | 221 | yes | | 
| | relay/package.json | 14 | yes | |
| | render.yaml | 57 | yes | |
| (context) | tests/relay.mjs, tests/relay-e2e.mjs, agent/vignette-webmcp.js (relay ranges), serve.mjs headers, sw.js `PRECACHE` | | partly | |

## Not checked
Nothing was run: no tests, no browser, no load. Render's real `X-Forwarded-For` layout, whether previews inherit `ALLOWED_ORIGINS`, Render's memory limit, real memory under a large hello, and the MCP SDK transport's internals (`@modelcontextprotocol/sdk` 1.32.2) were not looked at. M1 to M4 were checked against the cited lines, not reproduced. The lows are the agent's reading, unchecked except where marked. Production: only the static site's response headers were fetched (they matched `render.yaml`); the relay was not contacted. `origin/main` was fetched and is still 3447ed9. No pull requests are open, and none merged after #3 (the relay) touches `relay/`; #15 changed `render.yaml`.
