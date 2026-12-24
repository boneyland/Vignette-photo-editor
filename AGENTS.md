# Vignette

A browser photo editor with no build step. Its editing tools are also exposed to AI agents over MCP/WebMCP.

```
MCP client ── stdio ── webmcp-local-relay ── WebSocket (127.0.0.1:9333) ── editor tab (WebMCP tools)
```

On localhost the tools go through a local relay, as above.
Anywhere else (for example on Render) they go through the hosted relay, or straight to a browser with WebMCP built in; [docs/architecture.md](docs/architecture.md) says when each one switches on.

```
remote MCP client (Claude web/desktop/mobile, Claude Code) ── HTTPS /mcp (OAuth or token) ── relay/server.mjs ── wss /page (session or token) ── editor tab
```

## Files

Details for every file and module: [docs/architecture.md](docs/architecture.md).

- `index.html`, `css/vignette.css`, `js/main.js` (entry module) and the editor's modules under `js/core/`, `js/gpu/`, `js/app/` and `js/ui/` (`js/core/hooks.js` holds the names they cannot import, filled once by `js/wiring.js`). The editing tools, shared by the in-app Claude panel and agents, are in `makeTools()` in `js/ui/tools.js`.
- `agent/vignette-webmcp.js` registers those tools (and the file tools) over WebMCP.
- `js/layers.js`, `js/stack.js`, `js/superres.js`, `js/formats.js` (and their workers) image layers, stacking, super-resolution, TIFF/HEIF decoding: modules with few imports.
- `serve.mjs` local server (`--help` for flags); `relay/` the hosted relay and its OAuth server; `render.yaml` the Render Blueprint.
- `sw.js` the service worker; `lib/` vendored code, unmodified; `samples/` sample photos, loaded by URL, so the page must be served.
- Planning: [docs/roadmap.md](docs/roadmap.md), [docs/missing-features.md](docs/missing-features.md), [docs/limits.md](docs/limits.md) (browser and hosting limits), [docs/backlog.md](docs/backlog.md) and [docs/selections-and-layers.md](docs/selections-and-layers.md) (design, steps 1 to 3b and 3d built).

## Making a change

- Changes to code, tests, `render.yaml` or other behaviour go on a branch named for what they do, such as `fix/<topic>`, and reach `main` through a pull request.
  The maintainer reviews and squash-merges each one; an agent never merges or approves a PR.
- A PR's title becomes the squash commit's subject: `<Area>: <what changed>`, for example `Export: ...` or `Layers and frames: ...`.
- CI (`.github/workflows/test.yml`) runs on every PR, and skips a change that touches only Markdown and `.claude/`.
- British spelling in code, comments, the interface and the docs (`colour`, `optimise`).
- When you add a file to `css/`, `js/`, `agent/`, `lib/`, `samples/` or `icons/`, add it to `sw.js`'s `PRECACHE` list (`test:pwa` and the pre-commit hook fail when one is missing).
- When you add or move a module, update `docs/architecture.md`.
- Each folder in `lib/` has a `VERSIONS.txt`; keep the relay CLI in `package.json` on the same version as `lib/webmcp/`.
- Keep the project skills in `.claude/skills/` (`audit-vignette`, `verify-vignette`) in step with the repo.
  When a change adds, moves or removes a file, a test or an `npm run` script, or changes how CI, the review or the deploy works, check whether a skill names it and update the skill too.
  When a skill's step turns out wrong while you follow it, fix the skill as well.
- Update the planning docs when a change ships or finds a gap.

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

`npm install` also turns on a git pre-commit hook that checks the staged files (`npm run check:staged` runs it by hand, `git commit --no-verify` skips it once).
In Markdown it allows no more than two sentences on a line the commit changes, so write one or two sentences per line and don't hard-wrap.

Every suite, what the hook checks, the quick no-browser checks, browser flags and CI notes: [docs/testing.md](docs/testing.md). Headless Firefox needs a GPU for WebGL2; without one use `HEADED=1 xvfb-run -a npm test`.
