# Browser limits and things not practical to build

These are set by browsers, hosting or the agent ecosystem, not by the code.
Most have a workaround already; the rest wait on browsers.
Gaps we could build today are in [missing-features.md](missing-features.md).

Kinds: **Browser** (a browser feature most browsers lack), **Design** (a consequence of how Vignette works), **Ecosystem** (agent clients), **Memory** (tab memory), **Hosting**, **Workflow**, and **Not practical** (possible in principle, not worth it now).

First written 16 December 2026 at `07fcb12`; checked against `main` at `96c3a36` on 20 December 2026.

## Agents and WebMCP

| Limit | Kind | Details |
| --- | --- | --- |
| Built-in WebMCP is rare | Browser | Only browsers with native WebMCP, such as Opera with its flag, show the tools to their own assistant (Opera AI, Gemini in Chrome). Firefox and Safari have none. Everyone else reaches the tools through the relay. |
| The editor tab must stay open | Design | The tools live in the page, so the MCP server only works while a Vignette tab is open. It can sit in the background. There is no headless mode. |
| In-app AI buttons need an AI | Ecosystem | Three versions, critique, ideas and select by description need the page to run as a claude.ai artifact or a provider from More > AI provider and key (Anthropic, OpenAI, OpenRouter, Gemini, Ollama or any OpenAI-compatible API; #102 to #106). Claude Code and Cursor do not support MCP sampling, so a connected agent cannot answer them. |
| The relay sees previews | Design | Previews and photo state pass through the hosted relay, so whoever runs it could see them. Photos themselves stay in the tab. |

## Rendering and performance

| Limit | Kind | Details |
| --- | --- | --- |
| WebGL2 is required | Browser | Without it the GPU-only panels (HDR look, Detail, Lens corrections, Colour mixer, Colour grading, Masks and Layers) are hidden. Machines without a GPU fall back to software rendering, which is slow. |
| Software GL test failures | Browser | Checks that fail on SwiftShader or llvmpipe but pass on a real GPU are listed in `tests/software-gl-known-failures.txt`, so CI marks them known. Four remain: the HDR ramp and banding checks, in both browsers. |
| Working size is capped | Memory | The editor works on a copy at most 4096 px long (3072 on touch devices; `SRC_MAX` in `js/app/photos.js`); export renders full size. Super-resolution stops at 48 MP and stacks take up to 16 shots at 8 bits, to stay within tab memory. |
| 16-bit export is capped at 100 MP | Memory | A 16-bit PNG or TIFF is held whole in a `Uint16Array` before it is encoded: 600 MB for RGB and 800 MB for RGBA at 100 MP (`renderTiled` in `js/app/export.js` refuses more). While it is encoded, the compressed file also builds up in Blobs beside it, plus only a few MB of bands being filtered and compressed. That is a peak of about 1.0–1.3 GB at the usual compression (estimated at 0.6 of the raw size), and 1.2 GB (RGB) or 1.6 GB (RGBA) when the picture does not compress or the browser cannot compress; these are worked out from the code, not measured, and leave out the photo itself and what the browser has yet to collect. A phone or a small laptop can run out of memory well before that. |
| A large set is exported as several zips | Format | The zips are written without ZIP64, so one holds under 4 GiB and at most 65,535 files; past that a set is split into `-part-1.zip`, `-part-2.zip` and so on, each a zip of its own (`js/app/zip.js`). |
| TIFF and HEIF decoding is capped in bytes | Memory | A TIFF is refused when its header declares more than 1 GiB of decoded samples (width × height × samples × bits), or one tile of it or one row held as floats would pass that, and a HEIF when its RGBA would pass 512 MiB (about 134 MP), before anything is allocated. A TIFF with strips is decoded one strip at a time and binned to the working size as it goes, so only a file stored as one strip needs its whole frame in memory; a HEIF is binned in the decoder to the size asked for, so thumbnails do not carry the full frame to the page. |
| 16-bit export precision depends on the GPU | Browser | The finished frame is read back as 32-bit floats where the GPU can render to them; otherwise as half floats (about 11 bits, still above 8), and with no float targets at all as the 8-bit frame widened. The export says so when it is not full precision (`precision` in the `renderExport` result). |
| Panorama stitching is heavy | Not practical | Feature matching, warping and seam blending would most likely mean bundling OpenCV.js, several MB of WebAssembly, and a stitched panorama strains tab memory. Possible, but the hardest item on the roadmap. |
| AI denoise | Not practical | Model downloads are large and WebGPU is not in every browser, so learned RAW denoise would be slow or unavailable for many users. |

## Files and hosting

| Limit | Kind | Details |
| --- | --- | --- |
| Linking a local folder is Chromium only | Browser | It uses the File System Access API, which Firefox and Safari do not offer (`<input webkitdirectory>` and drop give a one-off copy). The photos folder through `serve.mjs` works everywhere. |
| Paint.NET PDN and GIMP XCF | Not practical | PDN 4 files use Paint.NET's own binary format with no public spec. XCF is documented but changes between GIMP versions and needs every GIMP blend mode to composite; flattened open only, at best. |
| HEIC decodes natively only in Safari | Browser | Elsewhere a 1.5 MB WebAssembly decoder loads on first use. |
| RAW threads need isolation | Browser | The RAW decoder needs COOP and COEP headers for threads. With `--no-isolation` it runs single-threaded. |
| The free relay sleeps | Hosting | Render's free web service sleeps after 15 minutes and takes about a minute to wake. An open tab keeps it awake; always-on needs a paid instance. |
| Cloud sessions cannot use the maintainer's browsers | Workflow | The Flatpak Chromium and Firefox Developer Edition run only through Remote Control on the maintainer's machine. |
