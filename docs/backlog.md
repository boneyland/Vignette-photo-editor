# Backlog

Smaller fixes, test debt, chores and ideas, not yet scheduled.
Larger gaps are in [missing-features.md](missing-features.md) and the suggested order in [roadmap.md](roadmap.md).
Audit findings and their fix plans are in [`audits/`](../audits/STATUS.md).

Sizes: S, M, L. First written 16 December 2026 at `07fcb12`; checked against `main` at `446538c` on 22 December 2026, without re-running the GPU-only failures or the Subject mask bugs.
The banding and Firefox relay items were checked and closed on 20 December 2026 at `b826a5b`.

## Bugs and tests

| Item | Kind | Size | Notes |
| --- | --- | --- | --- |
| HDR look at full strength and detail steps back on a GPU | Bug | S | `apply_hdr_look at full strength and detail keeps the ramp smooth` fails on a real GPU (Radeon 610M, Chromium 159 and 160): one step back of 2 levels (`230:75>73`). Passes on llvmpipe in CI. Cause not found. |
| Subject on photos without one | Bug | M | On Beach, Skyline and Waterfall the mask is everything that is not sky. Two checks were tried and dropped in #148: the strength of the Otsu split does not separate them (Skyline 0.77, the portraits 0.79), and the mask's shape changes its answer on Beach when pixels move by one level, so it depended on the graphics card. |
| Subject takes in Portrait's sofa | Bug | M | It comes in through the colour vote in `subjectRefine()` (`js/core/model.js`). |
| Fade check tests the single brightest pixel | Test | S | `set_adjustments accepts fade and lifts the blacks` needs the brightest pixel below 255 after Fade 60; on a GPU 5 of 137,728 pixels stay at 255 and it fails, though the 99.9th percentile drops 252 to 247 (in CI the max is 254.86, a near miss). Test a high percentile instead. Fade itself works. |
| Photos edited only with a brush or picture layers count as unedited | Bug | S | The Library's Edited filter, batch's "unedited" photos and thumbnails test `recipeDiff()`, which leaves those masks and layers out. `edited()` in `js/ui/photo-menu.js` has the right test. |
| Sky and Subject masks from a link have no pixels | Bug | S | They do nothing until Recompute, and masks combined with them act alone until then; the saved edits of the sample photos too. From reading the code, not reproduced. |
| A failed `update_layer` leaves part of its change | Bug | S | It changes the layer field by field and throws at the first bad value (`js/ui/tools.js`), so what came before stays without a History step. L-L1 in the [state and masks audit](../audits/2026-12-20-state-masks-layers.md). |
| RAW that falls back to its preview reports the sensor's size | Bug | S | `decodeRaw()` in `js/app/raw.js` returns the sensor's `size` with the smaller preview, so a full-size export upscales it. L11 in the [io audit](../audits/2026-12-21-io.md). |
| TIFF export has no fallback when compression fails | Bug | S | `deflate()` in `js/stack.js` lets the error through, where the 16-bit PNG encoder stores the data uncompressed. L7 in the [io audit](../audits/2026-12-21-io.md). |
| Prune `tests/software-gl-known-failures.txt` | Chore | S | Remove each line once it passes in CI. The Firefox background-tab line has gone since the first list. |
| Moving a layer in the Layers panel is not announced | Bug | S | Alt ↑ and Alt ↓ keep the focus on the moved row, but a screen reader hears nothing of its new place. A polite live region in `js/ui/layer-list.js` could say "Sun, 2 of 4", or that it is now behind the photo. The panel has not been tried with a screen reader. |
| A cut piece's box stands off its pixels | Bug | S | The box, handles and Fit inside count the clear margin `VL.pieceAt()` leaves, up to about 18 photo pixels a side. Step 3d of [selections-and-layers.md](selections-and-layers.md#the-box-on-the-photo). |
| Fit inside leaves a gap for text and shapes only | Bug | S | `VL.fitScale()` (`js/layers.js`) scales them to 90% of the photo; it should reach the edge for every layer. Step 3d, as above. |
| Layer handles do not react to the mouse | Bug | S | No highlight and no cursor for move, scale or turn. Step 3d, as above. |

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
| Vertical flip for layers | Feature | S | Only `flipH` exists in the layer model (`js/layers.js`). |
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
| Relay on a paid Render instance | Decision | S | Only if the agent is needed without a tab keeping it awake. |
| Local `claude -p` stand-in for the AI buttons | Idea | M | Keeps the in-app buttons working without a key; check plan terms first. Less needed since More > AI provider and key. |
