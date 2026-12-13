# Vignette

A photo editor that runs in the browser. No build step, no framework, no install for users: serve the folder and open the page. Edits are non-destructive and rendered with WebGL2.

## Features

- **Develop**: light, white balance, colour mixer (HSL), tone curve, colour grading, lens corrections and defringe, effects (vignette, grain, halation, bloom, film damage, light leaks, tilt-shift and motion blur).
- **Detail and clean-up**: sharpening, luminance and colour noise reduction, mottling, moiré removal, JPEG artefacts, halos, salt-and-pepper (impulse) noise with a 3×3 or 5×5 window, stripe and banding removal, and Descreen for scans of printed pages (removes the halftone dot screen).
- **Auto and Fix it**: Auto works out tone from the photo and recognises prints (scanned pages, magazines, posters) by their paper and ink, mapping paper to white and ink to black. It also spots impulse noise, stripes, RAW sharpening needs and tilt, and Fix it applies those. Both run locally.
- **Local tools**: crop and straighten, heal, and masks (brush, linear, radial, Subject, Sky, luminance and colour range), plus frames, borders and text.
- **Looks and presets**: built-in looks with strength and mood, "Match a vibe" from a reference picture, presets you can save, group and share as links.
- **History and snapshots**: every edit is a named history step; snapshots save named states to return to. Hold Before to see the original.
- **Library**: photos kept in the browser (IndexedDB) with albums, ratings, culling, batch quick edits and Sync of settings across photos. When served by `serve.mjs`, it also lists the shared photos folder, and Rescan picks up added and removed files. In Chromium you can also link a local folder.
- **RAW**: CR2, CR3, NEF, ARW, DNG, RAF, ORF, RW2, PEF and more, decoded in the browser by the vendored `lib/flashraw` (WebAssembly). Also opens JPEG, PNG, WebP, GIF, AVIF, BMP and HEIC where the browser can read them.
- **Export**: JPEG, PNG or WebP, with an optional size cap, plus social post and story templates and a panorama carousel.
- **Claude**: when the page runs where Claude is available (as a claude.ai artifact), a Claude panel adds Fix it, three versions, ideas, critique, select by description and preset naming. Elsewhere the button falls back to the local Fix it and everything else still works.
- **Agents (MCP/WebMCP)**: on localhost, the editing tools are exposed to MCP clients such as Claude Code through a local relay. See [AGENTS.md](AGENTS.md).

## Run

Needs Node 18 or later. The page must be served, not opened as a file.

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

## Browser support

Tested in current Chromium and Firefox (the end-to-end suite runs in both). WebGL2 is needed for the full editor; without it the GPU-only panels (such as Detail and Lens corrections) are hidden. Other browsers are untested.

## Tests

```
npm install
npm run browsers     # once: installs Playwright's Chromium and Firefox
npm test             # end-to-end in headless Chromium, then Firefox
```

- `npm run test:chromium` or `test:firefox` runs one browser.
- `test:impulse`, `test:descreen` and `test:auto` are quicker checks of the impulse noise filter, Descreen and Auto's detection.
- `test:library` checks the Library picks up added and removed photos.
- `CHROME=/path` or `FIREFOX=/path` uses an installed browser instead.
- Headless Firefox needs a GPU for WebGL2. Without one (CI, containers): `HEADED=1 xvfb-run -a npm test`.

## Layout

```
index.html               markup
css/vignette.css         styles
js/vignette.js           the editor (rendering, panels, Library, Auto, Claude)
agent/vignette-webmcp.js agent tools over WebMCP (localhost only)
serve.mjs                local server
lib/flashraw/            RAW decoder (vendored, unmodified)
lib/webmcp/              WebMCP polyfill and relay widget (vendored, unmodified)
samples/                 sample photos
photos/, exports/        default shared folders (git-ignored)
tests/                   Playwright end-to-end and unit checks
AGENTS.md                notes for AI agents working on or with the editor
```
