# Testing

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
