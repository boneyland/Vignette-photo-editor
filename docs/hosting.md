# Host on Render

`render.yaml` describes two services; nothing is deployed until you create them.

1. In Render: New > Blueprint, pick this repository. It creates `vignette-photo-editor` (static site: the files the page needs, with the same COOP/COEP headers as `serve.mjs`, plus `relay.json` naming the relay from its `RELAY_URL`) and `vignette-relay` (Node web service, `relay/`).
2. When asked for `ALLOWED_ORIGINS`, give the static site's address, such as `https://vignette-photo-editor.onrender.com` (comma separated; add `http://localhost:8080` to pair a local editor too).
   Leave it empty to let pages from any site open sessions.
   If the relay's address is not `https://vignette-relay.onrender.com`, set `RELAY_URL` on the static site to it.
3. That is all. Anyone who opens the static site gets a private session on the relay automatically.

Connect an agent (each user, for their own editor):

1. Open the editor and More > Agent relay. It shows the address to add (`https://vignette-relay.onrender.com/mcp`) and a pairing code.
2. Claude web, desktop or mobile: Settings > Connectors > Add custom connector, paste the address, leave the OAuth fields empty, Connect. Claude Code: `claude mcp add --transport http vignette-remote https://vignette-relay.onrender.com/mcp`, then `/mcp` to sign in.
3. The relay's sign-in page opens: type the code from the editor and Approve. The editor says an agent connected and shows a new code (each works once).
4. The agent now drives that browser's editor, and only it, whenever that tab is open.
   It keeps working after reloads and relay restarts.
   Sign agents out (in the dialog) starts a new session, so agents signed in before must sign in again.
   Turn off stops this browser connecting at all.

Your own relay with its token (the setup from before, still supported): `RELAY_TOKEN` is on the relay's Environment page (Render generates it).
Paste the relay address and token under More > Agent relay > Your own relay; that tab is the owner session.
Agents reach it with the header `Authorization: Bearer <token>`, with `https://vignette-relay.onrender.com/mcp/<token>` for clients that cannot set headers, or through OAuth by typing the token, or the tab's code, on the sign-in page.
Anyone with the token can drive the owner tab, so treat it as a password; to revoke, change it and pair again.

How it behaves:

- One tab per session: a newer tab of the same browser (or with the token) takes over and the older one is told so.
  The older one stays off until you press Reconnect in its More > Agent relay.
  Keep the tab open (it can be in the background) while the agent works.
  `relay_status` tells the agent whether its tab is connected.
- A tab reconnects by itself when the connection drops or the relay stops answering, and waits at least a minute when the relay refuses it for now (too many connections, or full).
  Only a wrong token stops it.
  Calls still queued when the connection ends are not run.
- On a static host there are no photos or exports folders: the agent edits the photo open in the tab, `list_photos`, `open_photo`, `add_layer` and `stack_photos` are not offered, and `export_photo` downloads the file in your browser. Through `serve.mjs` with a hosted relay set, the folder tools are offered too.
- The relay keeps nothing on disk. Photos stay in the tab; only what a tool returns (a preview, state) passes through it, so whoever runs the relay could see those for every user.
- OAuth: clients register themselves (DCR, public clients, PKCE S256).
  Redirects must be `https://` or `http://` on localhost/127.0.0.1 (any port).
  Registration is limited to 60 a minute per address and the redirect URIs together must fit a 2000-character client id; `/mcp` answers CORS preflights (any origin, bearer tokens only) so browser-based MCP clients can connect.
  Client ids, codes and tokens are signed, not stored, so they survive restarts.
  They are signed with `OAUTH_SECRET` if set, else with a key derived from `RELAY_TOKEN`; changing either signs every agent out.
  The relay names itself from `PUBLIC_URL`, or `RENDER_EXTERNAL_URL` on Render, or the request's Host header.
  Access tokens last an hour, refresh tokens 30 days and are rotated.
  Which codes and refresh tokens were used is remembered in memory only, so after a restart (a Render sleep or redeploy) a code from before it is refused (sign in again) but a refresh token already used before it works once more until it expires; a stolen, already-rotated refresh token is therefore replayable across a restart, and changing `OAUTH_SECRET` revokes it.
- Builds: Render rebuilds the editor, and makes a pull request's preview, only when a file it publishes changes (the build filter in `render.yaml`).
- PR previews: each pull request's temporary static site is a new address that the relay's `ALLOWED_ORIGINS` does not name, so its editor cannot pair an agent with the production relay; add the preview's address there to try that. `RELAY_URL` must be a plain address (the build stops otherwise), and `PUBLIC_URL` should be set on the relay if it has a custom domain.
- Up time: the static site is always up.
  A free web service sleeps after 15 minutes without traffic and takes about a minute to wake on the next request or connection.
  An open, connected tab pings it every 30 seconds, which counts as traffic, so it stays awake while any tab is open; the first agent call after it has slept waits for it to wake, and the tab keeps retrying meanwhile.
  Free services share 750 instance hours a month per workspace, enough for one service running all month.
  For always-on use, change the relay to a paid instance type (Starter) in its settings.
- Run the relay locally: `RELAY_TOKEN=<secret of 16+ characters> npm run relay:hosted -- --port 10000`, then pair the page with `http://localhost:10000` (plain `ws://` is accepted only for localhost). It listens on 127.0.0.1 unless `--host` says otherwise; on Render (which sets `RENDER`) on every interface.
- Security: tokens and codes are compared in constant time.
  Wrong tokens and wrong pairing codes are limited to 10 a minute per address (the connection's own address, or with `TRUST_PROXY_HOPS` set the `X-Forwarded-For` entry that many places from the end: 1 on Render, where the host's proxy adds the last entry; with no trusted proxy the header is ignored); the right token is never refused, but once an address is limited even a right code waits, so codes (8 characters, about 2^40) cannot be guessed.
  A code works once and only while its tab is open.
  The sign-in page shows where it sends the user back to; approve only a sign-in you started.
  At most 16 page sockets may wait for their hello at once (3 from one address), a frame before the hello is accepted may be 2 MB (then 64 MB), a tab's tool list is cut to 1 MB (descriptions to 8000 characters), an address may open 30 private sessions a minute, 3000 sessions are kept (the longest-idle is forgotten first), 2000 tabs may be connected, 20 from one address.
  A token in the `/mcp/<token>` path can show up in the host's request logs, so prefer the Bearer header or OAuth.
- The local relay (`npm run relay`, `@mcp-b/webmcp-local-relay`) is unchanged and still works on localhost, alongside a hosted one.

## AI features on the hosted site

Outside Claude, the in-app AI features need a provider under More > AI provider and key: an Anthropic key, OpenAI, OpenRouter, a Google Gemini key from AI Studio, Ollama, or another OpenAI-compatible API that lets web pages call it.
The page calls the provider directly; nothing goes through Render or the relay.
The key is kept in the tab's memory only.

To use Ollama on your own computer with the hosted editor, start it with the site's address allowed, such as `OLLAMA_ORIGINS=https://vignette-photo-editor.onrender.com ollama serve`. The browser may also ask whether the page may reach devices on your network.
