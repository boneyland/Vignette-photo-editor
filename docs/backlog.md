# Backlog

Smaller fixes, test debt, chores and ideas, not yet scheduled.
Larger gaps are in [missing-features.md](missing-features.md) and the suggested order in [roadmap.md](roadmap.md).
Audit findings and their fix plans are in [`audits/`](../audits/STATUS.md).

Sizes: S, M, L. First written 16 December 2026 at `07fcb12`; checked against `main` at `446538c` on 22 December 2026, without re-running the GPU-only failures or the Subject mask bugs.
The banding and Firefox relay items were checked and closed on 20 December 2026 at `b826a5b`.

## Bugs and tests

| Item | Kind | Size | Notes |
| --- | --- | --- | --- |
| Subject on photos without one | Bug | M | On Beach, Skyline and Waterfall the mask is everything that is not sky. It now says so, in the message and to agents (`isScenery()` in `js/core/model.js`: it meets both sides of the frame), but the mask is still made: a group or a close-up can fill the frame too. The strength of the Otsu split does not separate them (Skyline 0.77, the portraits 0.79). |
| Subject takes in Portrait's sofa | Bug | L | It is in the first guess already, and the colour vote in `subjectRefine()` keeps it. No cue in the 320 px copy separates it: by colour, by the steps in colour on the way from the body and by focus, the trousers here or the hands and hair in Camera measure as far out as the sofa does. It needs a segmentation model, which is a large download, so decide that before step 6 of [selections-and-layers.md](selections-and-layers.md#steps) makes Subject a selection. |
| False "could not be stored" message just after the page loads | Bug | S | A photo opened before the library's database has opened is marked `shut` by `dbPut()` (`js/app/library.js`). If the database opens before the retry, `libNote()` counts that as a failed write (`why.has('shut') && LIB.db`) and shows "Some photos or edits could not be stored". Seen in 5 of 22 scripted page loads in Chrome on a GPU and 0 of 8 on SwiftShader (29 December 2026). Not checked: that the retry stores the photo. It can also show up as a difference in `shot.mjs` screenshots. |
| Prune `tests/software-gl-known-failures.txt` | Chore | S | Remove each line once it passes in CI. The Firefox background-tab line has gone since the first list. |
| Try the Layers panel with a screen reader | Test | S | Moving a layer with Alt ↑ and Alt ↓ says its new place in a live region (`#layer-said`), but nobody has listened to the panel yet. |

## Features

| Item | Kind | Size | Notes |
| --- | --- | --- | --- |
| Cleaner cutout edges at export size | Feature | L | Make transparent erases by the 768 × 768 mask, so thin or hairy edges keep a rim of the old background. See Sharp mask edges in [Selections and cutouts](missing-features.md#selections-and-cutouts). |
| Copy a selection to another photo | Feature | M | Copy to layer puts the piece on the same photo only. The piece is a PNG of its own under a `layer:` key, so pasting it needs a clipboard for layers and a placement for a photo of another size. |
| Selections and layers that feel familiar | Feature | L | Rectangle, ellipse and lasso selections and the Layers panel are built; so is unlocking the Background; moving it and masks that move with their layer are next: steps 3c to 9 of [selections-and-layers.md](selections-and-layers.md#steps). |
| Impulse noise removal on RAW | Feature | M | Skipped for RAW when the tool was added; confirm and enable. |
| Auto: detect mottling and purple fringing | Feature | M | Moiré and lens corrections stay manual; detection is unreliable. |
| Stacking from 16-bit sources | Feature | M | Shots are decoded at 8 bits per channel today. |
| Stream 16-bit export tiles into the encoder | Feature | M | A 16-bit export assembles the whole picture in memory first, so it is capped at 100 MP (see [limits.md](limits.md)). Writing tiles into the PNG or TIFF encoder as they finish would lower the peak and lift the cap; tiles are blocks, not row bands, so the encoder needs rows in order or a re-tiled TIFF. |
| Encode 16-bit exports in a worker | Feature | M | The sample-to-byte and Sub-filter loop in `encodePng16` (`js/app/png16.js`), and the TIFF writer's row conversion, run on the page thread and block it for about a second at 24 MP (not timed). Move them to a module worker as `js/stack-worker.js` does, with the page fallback, a transferred buffer and a `sw.js` entry. |
| Scale the 16-bit export cap to the device | Feature | S | The 100 MP cap is fixed. `navigator.deviceMemory` is Chromium only and capped at 8 GB, so a cap by it needs measuring on phones first; streaming tiles into the encoder (above) makes it unnecessary. |
| Write the edit recipe into exports as XMP | Feature | M | So an exported file reopens with its edit, as Lightroom does with its develop settings. An XMP packet in every format (APP1 in JPEG, `iTXt` in PNG, `XMP ` in WebP, tag 700 in TIFF) holding the recipe that share links and the JSON sidecars already serialise; opening a photo reads it back. Pairs with Lightroom XMP import in [missing-features.md](missing-features.md). Only for files Vignette wrote: a recipe from an untrusted file needs the share link's validation. |
| Super-resolution above 48 MP | Feature | L | Needs tiled processing to fit tab memory (`SR_OUT` in `js/app/stacking.js`). |
| Hue and saturation curves | Feature | M | Hue vs saturation, hue vs hue, hue vs luma, luma vs saturation and saturation vs saturation. Today the colour mixer covers the first three in 8 fixed bands. |
| HSL secondary keying with a matte view | Feature | M | Colour range masks pick one colour with a tolerance and show a tinted overlay; add separate hue, saturation and luma ranges and a black and white matte view. |
| Transform a selection or mask on its own | Feature | M | Same handles as Free Transform, applied to the mask only. |
| Right-click context menu | Feature | M | Photo, layer, mask and Library items; step 7 of [selections-and-layers.md](selections-and-layers.md#steps). |
| Clearer mode button on phones | Design improvement | S | It works as designed: `#b-mode` (`js/ui/simple.js`) names the mode a tap switches to, so it says Simple in Pro mode, but it reads as the current mode. Show both with the current one marked, as the desktop's Simple / Pro switch does. |
| Say in Simple mode that a photo has layers | Feature | S | Simple mode shows a photo's layers but has no list or controls for them, and nothing says they are there. A small chip such as "3 layers", only when there are any, could open the Layers panel in Pro mode. No layer editing in Simple mode. |
| Open OpenRaster and Krita files | Feature | M | ZIP of PNG layers; maps onto image layers. |
| Open PSD, PSB and layered TIFF | Feature | L | Parser library; partial blend and adjustment-layer support. |
| Animated GIF, WebP, APNG and AVIF frames, and GIF export | Feature | M | Only the first frame is imported today. WebCodecs `ImageDecoder` could read every frame where the browser has it; otherwise a WebAssembly decoder. |
| Panorama stitching | Feature | L | OpenCV.js for matching, warping and seams. |
| Wide-gamut (Display P3) view and export | Feature | L | Chromium supports a P3 drawing buffer; Firefox support is patchy. |

## Performance, decisions and ideas

| Item | Kind | Size | Notes |
| --- | --- | --- | --- |
| Faster stripe removal | Perf | M | About 1 s per slider move at 12 MP. `E.destripe` in `js/gpu/engine.js` runs its passes on the GPU, with up to six blocking `readPixels` calls (three spans, two directions): profile it, then reduce or defer the readbacks. |
