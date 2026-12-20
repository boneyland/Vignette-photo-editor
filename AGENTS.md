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

Details for every file and module: [docs/architecture.md](docs/architecture.md).

- `index.html`, `css/vignette.css`, `js/main.js` (entry module) and the editor's modules under `js/core/`, `js/gpu/`, `js/app/` and `js/ui/` (`js/core/hooks.js` holds the names they cannot import, filled once by `js/wiring.js`; the single `js/vignette.js` was split up in `docs/es-modules-migration.md`). The editing tools, shared by the in-app Claude panel and agents, are in `makeTools()` in `js/ui/tools.js`.
- `agent/vignette-webmcp.js` registers those tools (and the file tools) over WebMCP.
- `serve.mjs` local server (`--help` for flags); `relay/` the hosted relay and its OAuth server; `render.yaml` the Render Blueprint.
- `js/layers.js`, `js/stack.js`, `js/superres.js`, `js/formats.js` (and their workers) image layers, stacking, super-resolution, TIFF/HEIF decoding: modules with few imports.
- `sw.js` precaches every shipped file: add a file to its `PRECACHE` list when you add one to `css/`, `js/`, `agent/`, `lib/`, `samples/` or `icons/` (`test:pwa` fails when one is missing).
- `lib/` vendored, unmodified (each has a `VERSIONS.txt`; keep the relay CLI in `package.json` on the same version as `lib/webmcp/`). `samples/` sample photos, loaded by URL, so the page must be served.
- When you add or move a module, update `docs/architecture.md`.
- Planning: [docs/roadmap.md](docs/roadmap.md), [docs/missing-features.md](docs/missing-features.md), [docs/limits.md](docs/limits.md) (browser and hosting limits) and [docs/backlog.md](docs/backlog.md). Update them when a change ships or finds a gap.

## Run

Needs Node 22+.

```
node serve.mjs --photos ~/Pictures/to-edit --exports ~/Pictures/edited
```

Defaults are `./photos` (read only) and `./exports` (write only, never overwrites).
Open <http://localhost:8080/>.
The Library also lists the photos folder.

Connect an agent (Claude Code shown; other clients take the same command):

```
claude mcp add --scope project vignette -- npx -y @mcp-b/webmcp-local-relay@7.0.0 --widget-origin http://localhost:8080,http://127.0.0.1:8080
```

Gotchas:

- Server and relay listen on 127.0.0.1 only, and the server rejects non-localhost Host headers. Agents can only read `photos/` and write `exports/`, through the page.
- Different port: `node serve.mjs --port 9000`, open `http://localhost:9000/?relay=9333`, and update `--widget-origin` to match.
- Use one editor tab. With two, the relay suffixes the tool names.
- Agent edits land in History labelled "Claude: ...".
- Each editing step animates its sliders and lasts at least 1.25 s so a person can follow it.
  For batch work or a headless browser, open the page with `?instant=1` or have the agent call `set_instant` with `on: true`: steps then apply at once.
  The OS's reduced-motion setting, and a hidden tab while an agent works, do the same.

## Host on Render

`render.yaml` describes the static editor and the relay web service. Setup, connecting an agent, behaviour, OAuth and security notes: [docs/hosting.md](docs/hosting.md).

## Test

```
npm install
npm run browsers   # once: Playwright's Chromium and Firefox
npm test           # e2e in headless Chromium then Firefox; or test:chromium / test:firefox
npm run lint       # ESLint, correctness rules only (no style rules)
npm run format     # Prettier, the only layout rules; CI and the pre-commit hook check it
npm run typecheck  # TypeScript over the JSDoc, no build step; files marked // @ts-nocheck are in tests/ts-nocheck.txt, strictNullChecks on
```

`npm install` also turns on a git pre-commit hook (`.githooks/pre-commit`, checks in `tests/pre-commit.mjs`; `npm run check:staged` runs it by hand, `git commit --no-verify` skips it once). It checks the staged files: conflict markers, JSON, Markdown (tables, lists, code fences, links, no more than two sentences on a line it changes; `npm run lint:md` checks every `.md` file), ESLint, Prettier, `sw.js`'s `PRECACHE`, `test:imports`, the type check, and no secrets, home-folder dotfiles or files over 10 MB.

Every suite, the quick no-browser checks, browser flags and CI notes: [docs/testing.md](docs/testing.md). Headless Firefox needs a GPU for WebGL2; without one use `HEADED=1 xvfb-run -a npm test`.
