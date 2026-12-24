# Vignette

A photo editor that runs in the browser.
No build step, no framework, no install for users: serve the folder and open the page.
Edits are non-destructive and rendered with WebGL2.
It can be installed as an app and works offline.

![Thumbnail](thumb.png)

## Features

- **Simple and Pro**: Simple is the photo, a strip of looks to scrub through, a dial and five tools; Pro has every panel.
  Both edit the same recipe, so switching never loses work.
  Ctrl or ⌘ K opens a command palette that searches every action.
- **Develop**: light, white balance, colour mixer (HSL), tone curve, colour grading, lens corrections and defringe, effects (vignette, grain, halation, bloom, film damage, light leaks, tilt-shift and motion blur).
- **HDR look**: one-click HDR for a single photo with blown-looking highlights and blocked shadows.
  Local tone mapping with the fast local Laplacian filter (Paris et al. 2011, Aubry et al. 2014) on log luminance compresses the range between large bright and dark areas while keeping (or boosting) the detail in each, without halos; S-curves for brightness, contrast and colour follow.
  Agents call it as `apply_hdr_look`.
- **Detail and clean-up**: sharpening, luminance and colour noise reduction, mottling, moiré removal, JPEG artefacts, halos, salt-and-pepper (impulse) noise with a 3×3 or 5×5 window, stripe and banding removal (sensor lines), gradient debanding (smooths the posterised steps in skies and other smooth gradients), and Descreen for scans of printed pages (removes the halftone dot screen, and the moiré it leaves in a scan made smaller).
- **Stacking**: select several shots of the same scene in the Library and press Stack.
  They are lined up on the sharpest one (shift, rotation and scale, so a handheld burst works) and merged pixel by pixel, so noise falls by about the square root of the number of shots: 4 shots halve it.
  Average (the default) keeps the reference shot wherever something moved, so there are no ghosts; Median removes people or cars that pass through fewer than half of the shots; Plain average suits a tripod and a still scene.
  The result is a new 16-bit TIFF in the Library.
  Up to 16 shots, decoded at 8 bits per channel.
- **Super-resolution**: in the same dialog, Size 1.5× or 2× merges the burst onto a finer grid instead.
  A hand never holds still, so each shot samples the scene a fraction of a pixel apart; the shots are lined up to a few hundredths of a pixel (the stack's alignment, refined per 32 px tile) and every output pixel takes the nearby pixels of every shot through a kernel shaped by the local edges, weighed by how well that shot agrees with the reference there.
  This recovers detail finer than one shot holds, removes its moiré, reduces noise, and leaves no ghosts of what moved.
  A port of Wronski et al., [Handheld Multi-Frame Super-Resolution](https://arxiv.org/abs/1905.03277) (SIGGRAPH 2019), following the [IPOL 2023 reimplementation](https://www.ipol.im/pub/art/2023/460/) and its [code](https://github.com/Jamy-L/Handheld-Multi-Frame-Super-Resolution) (MIT), adapted from raw Bayer data to ordinary RGB photos.
  It runs in WebGL2 where available (eight 12 MP shots at 2×: about half a minute, most of it lining up), else in JavaScript.
  Works best with 8 or more handheld shots of a still scene; a tripod burst has nothing between the pixels to recover.
  The result is at most 48 MP; larger shots are scaled down first.
- **Compare with the base photo**: a super-resolution keeps the shot it was lined up on.
  Under Snapshots, its split button (or "Compare with the base photo" in search) puts that shot, enlarged by bicubic to the same size, left of the split line and the super-resolution right of it, with the current edit on both.
  The editor works on a copy at most 4096 px long, so a picture larger than that is compared at that size; export renders the full one.
- **Auto and Fix it**: Auto works out tone from the photo and recognises prints (scanned pages, magazines, posters) by their paper and ink, mapping paper to white and ink to black.
  It also spots impulse noise, stripes, RAW sharpening needs and tilt, and Fix it applies those.
  Both run locally.
- **Local tools**: crop and straighten, heal, and masks (brush, linear, radial, Subject, Sky, luminance and colour range), plus frames, borders and text.
- **Selections** (Pro): drag a rectangle or an ellipse, or draw around something with the lasso; Shift adds, Alt subtracts, both intersect.
  Drag inside to move the outline, or with Ctrl Alt to move the pixels on a layer of their own.
  The line along the bottom of the window says what each key and drag does.
  Then adjust what is inside, copy or cut it to a layer, or erase it, with an edge that stays sharp at full size.
- **Cutouts**: a mask's Make transparent erases the photo where the mask selects it: remove a background with Subject inverted, or a sky with Sky and put a new one under it as a layer with the blend mode Behind.
  Copy to layer puts what the mask selects on a layer of its own, in place, ready to move, scale or duplicate; Cut to layer leaves the photo transparent there.
  Hair, leaves and other fine edges are approximate.
- **Layers**: pictures, text and shapes stacked over the photo, each with a blend mode, opacity, placement, its own tone and an optional mask (any of the mask tools).
  The list has thumbnails and the photo as its Background: drag to reorder, or under the Background to put a layer behind the photo.
  Unlock the Background to hide the photo or give it an opacity, exposure, contrast and saturation of its own.
  Text, shape and SVG layers are drawn again at the export's size, so they stay sharp.
- **Looks and presets**: built-in looks with strength and mood, "Match a vibe" from a reference picture, presets you can save, group and share as links.
- **Before and after**: Space shows the original (a tap toggles it, a hold shows it while held); Y splits the view, with a line to drag between before and after. A snapshot can take Before's place in the split.
- **History and snapshots**: every edit is a named history step, and a library photo's history is still there after a reload; snapshots save named states to return to.
- **Library**: photos kept in the browser (IndexedDB) with albums, ratings, culling, batch quick edits and Sync of settings across photos.
  When served by `serve.mjs`, it also lists the shared photos folder, and Rescan picks up added and removed files.
  Started with another `--photos` folder, it lists that one too, and keeps the first one's photos and edits, offline, until that folder is shared again.
  In Chromium you can also link a local folder.
- **RAW**: CR2, CR3, NEF, ARW, DNG, RAF, ORF, RW2, PEF and more, decoded in the browser by the vendored `lib/flashraw` (WebAssembly).
- **TIFF and HEIF/HEIC**: TIFF (8- and 16-bit; uncompressed, LZW, Deflate or PackBits; RGB, grey, palette or CMYK; stripped or tiled) is decoded by the vendored `lib/utif`, and a 16-bit TIFF is edited in float, keeping its precision.
  HEIF/HEIC opens natively where the browser can (Safari) and otherwise through the vendored `lib/libheif` (WebAssembly, about 1.5 MB, fetched only when a HEIC is opened).
  Both decode in a worker.
  Colour profiles are converted to sRGB on load: matrix/TRC ICC profiles in TIFF and HEIF (Adobe RGB, ProPhoto, Display P3, grey gamma and the like) and HEIF's nclx descriptions.
  Profiles built on lookup tables, CMYK profiles and HDR (PQ, HLG) curves are not converted, so such pixels are taken as sRGB.
  Not supported: floating-point, BigTIFF and JPEG-compressed TIFFs.
- **SVG**: opened as a photo at a size you choose (its long edge; 4000 px by default), or added as a layer for logos and watermarks.
  The browser draws it, so scripts and outside images or fonts in the file are ignored.
  A layer is drawn again at the export's size, so its edges stay sharp.
- **Other formats**: JPEG, PNG, WebP, GIF, AVIF and BMP, as far as the browser reads them.
- **Transparency**: a transparent SVG, PNG, WebP, GIF, AVIF or TIFF stays transparent: the view and library tiles show it over grey checks, PNG, WebP and TIFF exports keep the alpha, and JPEG puts it on white. Layers fill the transparent parts, and one with the blend mode Behind shows only there.
- **Export**: JPEG, PNG or WebP, with an optional size cap, plus social post and story templates and a panorama carousel.
  A PNG can be 16-bit (More > Bit depth) and TIFF is always 16-bit (agents: `format` `tif`, `bit_depth` 16): the finished frame is read back from the GPU as floats, so a stack, a super-resolution or a 16-bit TIFF leaves at full precision.
  A 16-bit file has no frame, date or text, no Post, Story or before/after layout (those are 8-bit pictures), and is limited to 100 MP.
  A TIFF carries the same metadata as the other formats: the copyright, and the camera fields unless Metadata is set to Strip.
  Every exported picture carries a small sRGB colour profile (about 1 KB), so other apps and print shops know what its colours mean.
- **Claude**: when the page runs where Claude is available (as a claude.ai artifact), or anywhere with a provider you bring (More > AI provider and key: an Anthropic key, OpenAI, OpenRouter, a Google Gemini key from AI Studio, Ollama on your own computer, or any other OpenAI-compatible API; the key is kept in the tab's memory only and sent only to that provider), a Claude panel adds Fix it, three versions, ideas, critique, select by description and preset naming. Elsewhere the button falls back to the local Fix it and everything else still works.
- **Agents (MCP/WebMCP)**: the editing tools are exposed to MCP clients such as Claude Code.
  On localhost they go through a local relay; on a hosted copy, through the hosted relay (Claude web, desktop and mobile connect to it with OAuth, and each browser tab gets a private session); in a browser with WebMCP built in, they are registered with it directly.
  An agent's edits land in History labelled "Claude: ...".
  See [AGENTS.md](AGENTS.md) and [docs/hosting.md](docs/hosting.md).
- **Installable and offline**: a service worker keeps every file the editor needs, so the page installs as an app and keeps working without a network (the AI features and the agent relay need one).

## Run

Needs Node 22 or later (older releases no longer get security fixes). The page must be served, not opened as a file.

```
node serve.mjs                # or: npm start
```

Then open <http://localhost:8080/>.

| Flag | Default | Purpose |
| --- | --- | --- |
| `--port <n>` | `8080` (or `PORT`) | Port to listen on |
| `--photos <dir>` | `./photos` (or `VIGNETTE_PHOTOS`) | Folder shared read only with the Library and agents |
| `--exports <dir>` | `./exports` (or `VIGNETTE_EXPORTS`) | Folder agents export to; never overwrites |
| `--no-isolation` | off | Drops the COOP/COEP headers. The RAW decoder then runs without threads |
| `--help` | | Prints usage |

The server has no dependencies, listens on 127.0.0.1 only and rejects requests whose Host is not localhost.

To connect an AI agent, see [AGENTS.md](AGENTS.md).

## Host on Render

`render.yaml` is a Render Blueprint for two services: the editor as a static site, and the relay that lets agents reach it from anywhere (`relay/`). Setup, connecting an agent and security notes: [docs/hosting.md](docs/hosting.md).

## Browser support

Tested in current Chromium and Firefox (the end-to-end suite runs in both).
WebGL2 is needed for the full editor; without it the GPU-only panels (HDR look, Detail, Lens corrections, Colour mixer, Colour grading, Masks and Layers) are hidden.
Other browsers are untested.

## Tests

```
npm install
npm run browsers     # once: installs Playwright's Chromium and Firefox
npm test             # end-to-end in headless Chromium, then Firefox
npm run lint         # ESLint (correctness rules only)
npm run format       # Prettier
npm run typecheck    # TypeScript over the JSDoc, no build step
```

`npm install` also turns on a git pre-commit hook that checks the staged files (`npm run check:staged` runs it by hand).
Every suite, browser flags and CI notes: [docs/testing.md](docs/testing.md).
The ones most often run alone:

- `npm run test:chromium` or `test:firefox` runs one browser.
- `test:impulse`, `test:descreen` and `test:auto` are quicker checks of the impulse noise filter, Descreen and Auto's detection.
- `test:stack` checks stacking without a browser on synthetic bursts with known motion: alignment, noise reduction, no ghosts, the 16-bit TIFF. `test:stack-e2e` stacks a burst in the browser, through the agent tool and through the Library.
- `test:superres` checks super-resolution without a browser on a synthetic burst with detail past one frame's resolution: alignment, closeness to the true scene against one frame enlarged and against the stack, moiré, ghosts, the TIFF. `test:superres-e2e` checks in the browser that the WebGL2 merge matches the JavaScript one, and runs it through the agent tool and the Library.
- `test:library` checks the Library picks up added and removed photos; `test:library-folders` checks linking, re-linking and unlinking folders.
- `test:library-sidecars` checks the sidecar files next to the photos of a linked folder: which edits are the newer, open photos, reloads, paused and failing folders, damaged files.
- `test:library-storage` checks what happens when the Library's storage is full or fails, the page is closed in the middle of an edit, a second tab shares a photo, or the database opens late.
- `test:formats` opens the TIFF and HEIC files in `tests/fixtures` by every route and compares them with their PNG references.
- `test:area` checks drawn selections: sharp at any size, with no seams between export tiles. `test:selection` drives the selection tools; `test:outline` checks their geometry without a browser.
- `test:cutout` checks masks that make the photo transparent, and Copy to layer and Cut to layer; `test:layers` and `test:vector-layers` check image, text and shape layers, `test:layers-panel` the Layers panel, and `test:background` the photo's own settings once its Background is unlocked; `test:pointer` drives every tool and gesture on the photo with real pointer events; `test:palette` the command palette; `test:pwa` the service worker and offline use.
- `test:relay` and `test:relay-e2e` check the hosted relay (OAuth, private sessions) without and with a browser; `test:render-build` the Render static build.
- `test:png16` checks the 16-bit PNG writer without a browser (RGB and RGBA, compressed and stored, every sample read back, one sRGB profile). `test:export16-e2e` exports a 16-bit PNG and TIFF in the browser and checks they carry more than 8 bits of tone and agree with the 8-bit export.
- `test:svg` opens SVG files (the size dialog, default sizes, the photos folder), checks transparency (grey checks in the view, alpha in PNG exports, white in JPEG, a transparent PNG too) and that an SVG layer stays transparent and sharp in a large export.
- `CHROME=/path` or `FIREFOX=/path` uses an installed browser instead.
- Headless Firefox needs a GPU for WebGL2. Without one (CI, containers): `HEADED=1 xvfb-run -a npm test`.

## Layout

```
index.html               markup
css/vignette.css         styles
js/main.js               entry module; imports the editor
js/{core,gpu,app,ui}/     the editor (rendering, panels, Library, Auto, Claude); docs/architecture.md says which file does what
js/layers.js             image, text and shape layers
js/formats.js            TIFF and HEIF/HEIC decoding, run by js/formats-worker.js
js/stack.js              multi-shot stacking (alignment, merge, 16-bit TIFF), run by js/stack-worker.js
js/superres.js           multi-frame super-resolution (on top of js/stack.js; WebGL2 or JavaScript)
js/pwa.js, sw.js         installable app and offline cache (sw.js lists every shipped file)
manifest.webmanifest, icons/  app manifest and icons
agent/vignette-webmcp.js agent tools over WebMCP
serve.mjs                local server
relay/                   hosted relay and its OAuth server
render.yaml              Render Blueprint (static editor and relay)
lib/flashraw/            RAW decoder (vendored, unmodified)
lib/utif/                TIFF decoder: UTIF.js and pako (vendored, unmodified)
lib/libheif/             HEIF/HEIC decoder: libheif-js, LGPL-3.0 (vendored, unmodified)
lib/webmcp/              WebMCP polyfill and relay widget (vendored, unmodified)
lib/fonts/               fonts for the interface, text layers and templates (SIL Open Font License)
samples/                 sample photos
photos/, exports/        default shared folders (git-ignored)
tests/                   Playwright end-to-end and unit checks; fixtures/ holds small TIFF and HEIC samples
docs/                    architecture, hosting and testing notes
audits/                  dated audit reports
AGENTS.md                notes for AI agents working on or with the editor
```
