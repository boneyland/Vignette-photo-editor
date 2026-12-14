# Vignette

A browser photo editor with no build step. Its editing tools are also exposed to AI agents over MCP/WebMCP.

```
MCP client ── stdio ── webmcp-local-relay ── WebSocket (127.0.0.1:9333) ── editor tab (WebMCP tools)
```

The agent tools switch on only when the page is served from localhost.

## Files

- `index.html` markup, `css/vignette.css` styles, `js/vignette.js` the editor. The editing tools (shared by the in-app Claude panel and agents) are in `makeTools()` there.
- `agent/vignette-webmcp.js` registers those tools over WebMCP, plus the file tools `list_photos`, `open_photo`, `add_layer`, `stack_photos`, `get_preview`, `export_photo`.
- `serve.mjs` local server (no dependencies, `--help` for flags).
- `js/stack.js` multi-shot stacking (align, merge, write a 16-bit TIFF), run in `js/stack-worker.js`; `stackPhotos()` in `js/vignette.js` decodes the originals and opens the result.
- `js/layers.js` image layers (blend modes, placement, presets, the GPU pass). A layer's mask is one of the photo's masks marked `layer: id`; the layer pass runs right after the geometry pass, so develop applies to the composite and Before stays the photo. Originals live in the library blob store under `layer:` keys.
- `js/superres.js` multi-frame super-resolution (Wronski et al. 2019 via the IPOL 2023 code, MIT): `Job.superres()` on top of `js/stack.js`'s alignment, with per-tile refinement, robustness and kernel accumulation in WebGL2 (`srGPU`) or JavaScript (`accumulateCPU`, `robustBand`); keep the two paths' arithmetic the same (`test:superres-e2e` compares them). Run by the same worker when `scale` is 1.5 or 2. `stackPhotos()` keeps the base shot (PNG in the `blobs` store under `<dbid>.base`, described by `img.lib.base`); `compareBase()` shows it, enlarged by `bicubicUp()`, left of the split.
- `js/formats.js` decodes TIFF and HEIF/HEIC (in the worker `js/formats-worker.js`); `decodeOriginal()` in `js/vignette.js` is the one entry point for every original.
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

## Test

```
npm install
npm run browsers   # once: Playwright's Chromium and Firefox
npm test           # e2e in headless Chromium then Firefox; or test:chromium / test:firefox
```

`npm test` drives every MCP tool through the relay (`stack_photos` is driven by `test:stack-e2e`) and checks preview images, pixel-exact unedited renders, moiré/stripe/banding removal quality and that Before shows the original.

Faster checks without a browser: `test:impulse`, `test:descreen`, `test:auto`, `test:stack`. `test:stack-e2e` stacks a burst in the browser; `test:superres-e2e` makes a 2× and 1.5× super-resolution in it and compares WebGL2 with JavaScript. `test:layers` checks image layers (blend maths, placement, masks, undo, reload). `test:library` checks the Library picks up added and removed photos. `test:library-select` checks the Library's selection menu, keys and drag-to-select. `test:photo-info` checks Photo info (format, sizes, print size, DPI, bit depth, memory). `test:formats` checks TIFF and HEIC against the PNG references in `tests/fixtures`.

- `CHROME=/path` or `FIREFOX=/path` uses an installed browser.
- Headless Firefox needs a GPU for WebGL2. Without one (CI, containers): `HEADED=1 xvfb-run -a npm test`.
- CI (`.github/workflows/test.yml`) runs the quick checks, then every browser suite in Chromium and Firefox under Xvfb with `SOFTWARE_GL=1`, which tolerates the GPU-less failures listed in `tests/software-gl-known-failures.txt`.
