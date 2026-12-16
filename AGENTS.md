# Vignette

A browser photo editor with no build step. Its editing tools are also exposed to AI agents over MCP/WebMCP.

```
MCP client ── stdio ── webmcp-local-relay ── WebSocket (127.0.0.1:9333) ── editor tab (WebMCP tools)
```

The agent tools switch on when the page is served from localhost. Anywhere else (for example on Render) they switch on when the deployment names its relay in `relay.json` (every visitor's tab then gets a private session, no setup), once a relay is set by hand under More > Agent relay, or in a browser with WebMCP built in (`document.modelContext`, or `navigator.modelContext` in older builds such as Opera with its WebMCP flag; the tools go on both, through the polyfill, which also keeps them visible to extensions such as Claude in Chrome):

```
remote MCP client (Claude web/desktop/mobile, Claude Code) ── HTTPS /mcp (OAuth or token) ── relay/server.mjs ── wss /page (session or token) ── editor tab
```

## Files

- `index.html` markup, `css/vignette.css` styles, `js/main.js` the entry module (loaded with `type="module"`, so it runs deferred, after the classic scripts `js/layers.js`, `agent/vignette-webmcp.js` and `js/pwa.js`), `js/vignette.js` the editor, imported by `main.js` and being split into modules (`docs/es-modules-migration.md`). Extracted so far: `js/core/util.js` (`clamp`, `lerp`, `$`, `el`, `icon`, `sub`), `js/core/constants.js` (`MAXM`, `MASK_RES`, `LUT_N`, `FILM_W`, `PIVOT`, shared with the shaders), `js/gpu/shaders.js` (the GLSL sources), `js/gpu/engine.js` (`Engine()`, the WebGL2 pipeline; it imports nothing above `gpu/` and `core/` leaves), `js/app/gl.js` (the editor's engine instance `E`, `GL` and the `#gl` canvas), `js/app/cleanup.js` (the CPU source clean-ups, descreen and impulse noise, with their worker pool), `js/app/render.js` (render scheduling, the view's geometry, the CPU-cleaned source passes, tweens and the thumbnail queue; `bindRender()` hands it `busy`, `frame`, `baseFor`, `freeBase`, `frameLayout` and `render2D`), `js/app/history.js` (the undo history; `bindHistory()` hands it `toast`, `sampleStore`, `syncModDots`, `renderHistory`, `hideInvite` and `syncCta`), `js/app/library.js` (the library's storage: IndexedDB, the photo records, saving, and the grid thumbnail queue; `bindLibrary()` hands it `toast`, `syncLibNote`, `makeImage`, `sidecarQueue`, `libTile`, `applyCov` and `cpuRender`; the grid, `libOpen`, `libLoad` and `libBoot` stay in `vignette.js` until the UI moves), `js/app/stacking.js` (the stacking glue: the worker handle, `stackJob()`, `stackPhotos()`, the super-resolution base shot, `baseFor()` and `freeBase()`; `bindStacking()` hands it `toast`, `busy`, `makeImage`, `decodeOriginal`, `openFiles`, `renderSnaps`, `renderHistory`, `compareBase` and `SRC_MAX`; the stack dialog and `compareBase()` stay in `vignette.js`), `js/app/raw.js` (camera RAW: `decodeRaw()`, the float RAW path and curve fit, `sourceOfDecoded()`, the embedded-JPEG fallback, `isRawFile()`, plus `headBytes()` and `plainTiff()`, which the format sniffers share; it imports `E`, `GL` and `RAW` directly), `js/core/demo.js` (the built-in photographs), `js/core/state.js` (`store`, `S`, `LIB`, `RAW`, `FMT`, `__last`, and `state`: the bindings that get replaced, such as the recipe `state.P`, `state.lutKey` and `state.uploaded`; always read them through `state`, never keep a copy), `js/core/model.js` (the recipe, looks, colour maths, geometry, curves, image statistics, automatic masks and share links; `bindModel()` hands it `E`, `GL`, `layerTex` and `screenFor`) and `js/core/analysis.js` (picture analysis on the 320 px proxy: the sky mask, horizon, heal sources and EXIF). The editing tools (shared by the in-app Claude panel and agents) are in `makeTools()` in `js/vignette.js`.
- `agent/vignette-webmcp.js` registers those tools over WebMCP, plus the file tools `list_photos`, `open_photo`, `add_layer`, `stack_photos`, `get_preview`, `export_photo`.
- `serve.mjs` local server (no dependencies, `--help` for flags).
- `relay/server.mjs` the hosted relay (own `package.json`: `@modelcontextprotocol/sdk` and `ws`): sessions, pairing codes, forwarding. `relay/oauth.mjs` its OAuth 2.1 server (metadata, dynamic client registration, PKCE, signed stateless tokens). The page side is in `agent/vignette-webmcp.js` (its protocol is described there; it reads `relay.json` and keeps its session secret in `lumens.relaySession`); the Agent relay dialog is `openRelay()` in `js/vignette.js` and keeps a hand-set `{ url, token }` in localStorage (`lumens.agentRelay`).
- `render.yaml` Render Blueprint: the editor as a static site and the relay as a web service.
- `js/stack.js` multi-shot stacking (align, merge, write a 16-bit TIFF), run in `js/stack-worker.js`; `stackPhotos()` in `js/vignette.js` decodes the originals and opens the result.
- `js/layers.js` image layers (blend modes, placement, presets, the GPU pass). A layer's mask is one of the photo's masks marked `layer: id`; the layer pass runs right after the geometry pass, so develop applies to the composite and Before stays the photo. Originals live in the library blob store under `layer:` keys. Text and shape layers (`kind: 'text'` or `'shape'`) carry their drawing instead of a picture: `VL.draw()` draws them on a 2-D canvas into a texture at the resolution they cover (`vecTexAt()` in `js/vignette.js`, cached by `VL.vecKey()`), and `sharpLayersAt()` draws them again at an export's size, so they stay sharp. A text layer's `scale` is its type size (one em as a fraction of the photo height). Agents add them with `add_text_layer` and `add_shape_layer` and change them with `update_layer`. The frame's own text (`P.text`, Frame tab) is separate and stays on top.
- `js/superres.js` multi-frame super-resolution (Wronski et al. 2019 via the IPOL 2023 code, MIT): `Job.superres()` on top of `js/stack.js`'s alignment, with per-tile refinement, robustness and kernel accumulation in WebGL2 (`srGPU`) or JavaScript (`accumulateCPU`, `robustBand`); keep the two paths' arithmetic the same (`test:superres-e2e` compares them). Run by the same worker when `scale` is 1.5 or 2. `stackPhotos()` keeps the base shot (PNG in the `blobs` store under `<dbid>.base`, described by `img.lib.base`); `compareBase()` shows it, enlarged by `bicubicUp()`, left of the split.
- `js/formats.js` decodes TIFF and HEIF/HEIC (in the worker `js/formats-worker.js`); `decodeOriginal()` in `js/vignette.js` is the one entry point for every original. SVG is drawn there by the browser (`decodeSvg()`, through an image element) at whatever size is asked; an SVG photo's size is its `origW`/`origH` (`svgOpts()`), and `sharpLayersAt()` draws SVG layers (and text and shape layers) again at an export's size. A transparent original is edited matted on black with its alpha in its own texture (`splitAlpha()`, `img.alphaTex`): `FS_GEOM` writes it to the alpha of the framed photo, the layer pass adds layers to it (`p.cov`), `FS_VIEW` draws grey checks under it and `applyCov()` un-mattes exports (PNG, WebP) or puts them on white.
- `manifest.webmanifest`, `icons/`, `sw.js`, `js/pwa.js` make the editor an installable app that works offline. `sw.js` precaches every shipped file (its `PRECACHE` list: add a file there when you add one to `css/`, `js/`, `agent/`, `lib/`, `samples/` or `icons/`; `test:pwa` fails when one is missing) and serves network first, so a deploy shows on the next load and the cache is used only when the network fails or takes over 4 s. It never handles other origins (the relay), `api/`, `photos/` or `relay.json`. `js/pwa.js` registers it (not in automated browsers unless the URL has `?sw=1`; `?sw=0` turns it off) and offers Install app in the More menu. Type is self-hosted in `lib/fonts/` (no Google Fonts request). Offline, the agent relay waits for the `online` event instead of retrying. `render.yaml` copies the extra files.
- `lib/` vendored, unmodified: `flashraw/` (RAW decoder), `utif/` (UTIF.js 3.1.0 and pako, TIFF), `libheif/` (libheif-js 1.23.7, HEIF/HEIC, LGPL-3.0) and `webmcp/` (`@mcp-b/global` and `@mcp-b/webmcp-local-relay` at 7.0.0). Each has a `VERSIONS.txt`. Keep the relay CLI in `package.json` on the same version as `lib/webmcp/`.
- `samples/` sample photos, loaded by URL, so the page must be served, not opened as a file.

## Run

Needs Node 18+.

```
node serve.mjs --photos ~/Pictures/to-edit --exports ~/Pictures/edited
```

Defaults are `./photos` (read only) and `./exports` (write only, never overwrites). Open <http://localhost:8080/>. The Library also lists the photos folder.

Connect an agent (Claude Code shown; other clients take the same command):

```
claude mcp add --scope project vignette -- npx -y @mcp-b/webmcp-local-relay@7.0.0 --widget-origin http://localhost:8080,http://127.0.0.1:8080
```

Gotchas:

- Server and relay listen on 127.0.0.1 only, and the server rejects non-localhost Host headers. Agents can only read `photos/` and write `exports/`, through the page.
- Different port: `node serve.mjs --port 9000`, open `http://localhost:9000/?relay=9333`, and update `--widget-origin` to match.
- Use one editor tab. With two, the relay suffixes the tool names.
- Agent edits land in History labelled "Claude: ...".
- Each editing step animates its sliders and lasts at least 1.25 s so a person can follow it. For batch work or a headless browser, open the page with `?instant=1` or have the agent call `set_instant` with `on: true`: steps then apply at once. The OS's reduced-motion setting, and a hidden tab while an agent works, do the same.

## Host on Render

`render.yaml` describes two services; nothing is deployed until you create them.

1. In Render: New > Blueprint, pick this repository. It creates `vignette-photo-editor` (static site: the files the page needs, with the same COOP/COEP headers as `serve.mjs`, plus `relay.json` naming the relay from its `RELAY_URL`) and `vignette-relay` (Node web service, `relay/`).
2. When asked for `ALLOWED_ORIGINS`, give the static site's address, such as `https://vignette-photo-editor.onrender.com` (comma separated; add `http://localhost:8080` to pair a local editor too). Leave it empty to let pages from any site open sessions. If the relay's address is not `https://vignette-relay.onrender.com`, set `RELAY_URL` on the static site to it.
3. That is all. Anyone who opens the static site gets a private session on the relay automatically.

Connect an agent (each user, for their own editor):

1. Open the editor and More > Agent relay. It shows the address to add (`https://vignette-relay.onrender.com/mcp`) and a pairing code.
2. Claude web, desktop or mobile: Settings > Connectors > Add custom connector, paste the address, leave the OAuth fields empty, Connect. Claude Code: `claude mcp add --transport http vignette-remote https://vignette-relay.onrender.com/mcp`, then `/mcp` to sign in.
3. The relay's sign-in page opens: type the code from the editor and Approve. The editor says an agent connected and shows a new code (each works once).
4. The agent now drives that browser's editor, and only it, whenever that tab is open. It keeps working after reloads and relay restarts. Sign agents out (in the dialog) starts a new session, so agents signed in before must sign in again. Turn off stops this browser connecting at all.

Your own relay with its token (the setup from before, still supported): `RELAY_TOKEN` is on the relay's Environment page (Render generates it). Paste the relay address and token under More > Agent relay > Your own relay; that tab is the owner session. Agents reach it with the header `Authorization: Bearer <token>`, with `https://vignette-relay.onrender.com/mcp/<token>` for clients that cannot set headers, or through OAuth by typing the token, or the tab's code, on the sign-in page. Anyone with the token can drive the owner tab, so treat it as a password; to revoke, change it and pair again.

How it behaves:

- One tab per session: a newer tab of the same browser (or with the token) takes over and the older one is told so. Keep the tab open (it can be in the background) while the agent works. `relay_status` tells the agent whether its tab is connected.
- On a static host there are no photos or exports folders: the agent edits the photo open in the tab, `list_photos`, `open_photo`, `add_layer` and `stack_photos` are not offered, and `export_photo` downloads the file in your browser. Through `serve.mjs` with a hosted relay set, the folder tools are offered too.
- The relay keeps nothing on disk. Photos stay in the tab; only what a tool returns (a preview, state) passes through it, so whoever runs the relay could see those for every user.
- OAuth: clients register themselves (DCR, public clients, PKCE S256). Redirects must be `https://` or `http://` on localhost/127.0.0.1 (any port). Registration is limited to 60 a minute per address and the redirect URIs together must fit a 2000-character client id; `/mcp` answers CORS preflights (any origin, bearer tokens only) so browser-based MCP clients can connect. Client ids, codes and tokens are signed, not stored, so they survive restarts. They are signed with `OAUTH_SECRET` if set, else with a key derived from `RELAY_TOKEN`; changing either signs every agent out. The relay names itself from `PUBLIC_URL`, or `RENDER_EXTERNAL_URL` on Render, or the request's Host header. Access tokens last an hour, refresh tokens 30 days and are rotated. Which codes and refresh tokens were used is remembered in memory only, so after a restart (a Render sleep or redeploy) a code from before it is refused (sign in again) but a refresh token already used before it works once more until it expires; a stolen, already-rotated refresh token is therefore replayable across a restart, and changing `OAUTH_SECRET` revokes it.
- PR previews: each pull request's temporary static site is a new address that the relay's `ALLOWED_ORIGINS` does not name, so its editor cannot pair an agent with the production relay; add the preview's address there to try that. `RELAY_URL` must be a plain address (the build stops otherwise), and `PUBLIC_URL` should be set on the relay if it has a custom domain.
- Up time: the static site is always up. A free web service sleeps after 15 minutes without traffic and takes about a minute to wake on the next request or connection. An open, connected tab pings it every minute, which counts as traffic, so it stays awake while any tab is open; the first agent call after it has slept waits for it to wake, and the tab keeps retrying meanwhile. Free services share 750 instance hours a month per workspace, enough for one service running all month. For always-on use, change the relay to a paid instance type (Starter) in its settings.
- Run the relay locally: `RELAY_TOKEN=<secret of 16+ characters> npm run relay:hosted -- --port 10000`, then pair the page with `http://localhost:10000` (plain `ws://` is accepted only for localhost). It listens on 127.0.0.1 unless `--host` says otherwise; on Render (which sets `RENDER`) on every interface.
- Security: tokens and codes are compared in constant time. Wrong tokens and wrong pairing codes are limited to 10 a minute per address (the connection's own address, or with `TRUST_PROXY_HOPS` set the `X-Forwarded-For` entry that many places from the end: 1 on Render, where the host's proxy adds the last entry; with no trusted proxy the header is ignored); the right token is never refused, but once an address is limited even a right code waits, so codes (8 characters, about 2^40) cannot be guessed. A code works once and only while its tab is open. The sign-in page shows where it sends the user back to; approve only a sign-in you started. At most 16 page sockets may wait for their hello at once (3 from one address), a frame before the hello is accepted may be 2 MB (then 64 MB), a tab's tool list is cut to 1 MB (descriptions to 8000 characters), an address may open 30 private sessions a minute, 3000 sessions are kept (the longest-idle is forgotten first), 2000 tabs may be connected, 20 from one address. A token in the `/mcp/<token>` path can show up in the host's request logs, so prefer the Bearer header or OAuth.
- The local relay (`npm run relay`, `@mcp-b/webmcp-local-relay`) is unchanged and still works on localhost, alongside a hosted one.

## Test

```
npm install
npm run browsers   # once: Playwright's Chromium and Firefox
npm test           # e2e in headless Chromium then Firefox; or test:chromium / test:firefox
```

`npm test` drives every MCP tool through the relay (`stack_photos` is driven by `test:stack-e2e`) and checks preview images, pixel-exact unedited renders, moiré/stripe/banding removal quality and that Before shows the original.

Faster checks without a browser: `test:impulse`, `test:descreen`, `test:auto`, `test:stack`. `test:stack-e2e` stacks a burst in the browser; `test:superres-e2e` makes a 2× and 1.5× super-resolution in it and compares WebGL2 with JavaScript. `test:layers` checks image layers (blend maths, placement, masks, undo, reload). `test:vector-layers` checks text and shape layers (placement, colours, blend modes, opacity, sharp type, the panel, undo, reload). `test:library` checks the Library picks up added and removed photos. `test:library-select` checks the Library's selection menu, keys and drag-to-select. `test:photo-info` checks Photo info (format, sizes, print size, DPI, bit depth, memory). `test:formats` checks TIFF and HEIC against the PNG references in `tests/fixtures`. `test:svg` checks opening SVG (size dialog, default sizes, the photos folder), transparency (view, thumbnails and Look previews, PNG and JPEG exports) and SVG layers (transparent, sharp at export size). `test:relay` checks the hosted relay without a browser (tokens, origins, forwarding, one tab at a time, timeouts, private sessions and codes, the OAuth flow with the MCP SDK's own client). `test:render-build` runs `render.yaml`'s static build command into a temp folder and checks every file the page loads and `sw.js` precaches is published, `relay.json` is valid, and a `RELAY_URL` that would break it stops the build. `test:relay-e2e` serves the page as a static site on a host that is not localhost, pairs it through the Agent relay dialog and drives it over MCP, then has two visitors connect by themselves through `relay.json` and signs an agent in to one of them with its code. `test:pwa` checks the manifest, icons and precache list, then reloads the editor, decodes a HEIC and exports with the server stopped. `test:webmcp-native` checks the tools are registered on `document.modelContext` and `navigator.modelContext`, once on each object, with stand-ins for a browser's own WebMCP.

- `CHROME=/path` or `FIREFOX=/path` uses an installed browser.
- Headless Firefox needs a GPU for WebGL2. Without one (CI, containers): `HEADED=1 xvfb-run -a npm test`.
- CI (`.github/workflows/test.yml`) runs the quick checks, then every browser suite in Chromium and Firefox under Xvfb with `SOFTWARE_GL=1`, which puts Chromium's WebGL on Mesa llvmpipe instead of SwiftShader (`tests/chrome-gl.mjs`, 2-3× faster there) and tolerates the GPU-less failures listed in `tests/software-gl-known-failures.txt`.
