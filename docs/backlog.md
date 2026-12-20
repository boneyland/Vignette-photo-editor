# Backlog

Smaller fixes, test debt, chores and ideas, not yet scheduled. Larger gaps are in [missing-features.md](missing-features.md) and the suggested order in [roadmap.md](roadmap.md). Audit findings and their fix plans are in [`audits/`](../audits/STATUS.md).

Sizes: S, M, L. First written 16 December 2026 at `07fcb12`; checked against `main` at `96c3a36` on 20 December 2026.

## Bugs and tests

| Item | Kind | Size | Notes |
| --- | --- | --- | --- |
| HDR ramp and banding checks fail on Chromium 160 SwiftShader | Test | S | Pass on Chromium 158 and on a real GPU; listed in `tests/software-gl-known-failures.txt` for both browsers. Worth a look if Chromium 160 users see banding steps. |
| One Firefox check in `test:relay-e2e` fails on main | Bug | S | Seen while testing PR 11; not caused by it. Not checked again since. |
| Prune `tests/software-gl-known-failures.txt` | Chore | S | Remove each line once it passes in CI. The Firefox background-tab line has gone since the first list. |

## Features

| Item | Kind | Size | Notes |
| --- | --- | --- | --- |
| Make transparent: a mask option that erases to alpha | Feature | M | See [Selections and cutouts](missing-features.md#selections-and-cutouts). |
| New layer from selection | Feature | M | Copies the masked part of the photo into an image layer with the mask. |
| Lasso and rectangle masks | Feature | M | Fill the brush raster; no new mask model. |
| Impulse noise removal on RAW | Feature | M | Skipped for RAW when the tool was added; confirm and enable. |
| Auto: detect mottling and purple fringing | Feature | M | Moiré and lens corrections stay manual; detection is unreliable. |
| Stacking from 16-bit sources | Feature | M | Shots are decoded at 8 bits per channel today. |
| Super-resolution above 48 MP | Feature | L | Needs tiled processing to fit tab memory (`SR_OUT` in `js/app/stacking.js`). |
| Hue and saturation curves | Feature | M | Hue vs saturation, hue vs hue, hue vs luma, luma vs saturation and saturation vs saturation. Today the colour mixer covers the first three in 8 fixed bands. |
| HSL secondary keying with a matte view | Feature | M | Colour range masks pick one colour with a tolerance and show a tinted overlay; add separate hue, saturation and luma ranges and a black and white matte view. |
| Vertical flip for layers | Feature | S | Only `flipH` exists in the layer model (`js/layers.js`). |
| Transform a selection or mask on its own | Feature | M | Same handles as Free Transform, applied to the mask only. |
| Right-click context menu | Feature | M | Photo, layer, mask and Library items. |
| Open OpenRaster and Krita files | Feature | M | ZIP of PNG layers; maps onto image layers. |
| Open PSD, PSB and layered TIFF | Feature | L | Parser library; partial blend and adjustment-layer support. |
| Animated GIF, WebP, APNG and AVIF frames, and GIF export | Feature | M | Only the first frame is imported today. WebCodecs `ImageDecoder` could read every frame where the browser has it; otherwise a WebAssembly decoder. |
| Panorama stitching | Feature | L | OpenCV.js for matching, warping and seams. |
| Wide-gamut (Display P3) view and export | Feature | L | Chromium supports a P3 drawing buffer; Firefox support is patchy. |

## Performance, decisions and ideas

| Item | Kind | Size | Notes |
| --- | --- | --- | --- |
| Move stripe removal off the main thread | Perf | M | About 1 s per slider move at 12 MP. |
| Relay on a paid Render instance | Decision | S | Only if the agent is needed without a tab keeping it awake. |
| Local `claude -p` stand-in for the AI buttons | Idea | M | Keeps the in-app buttons working without a key; check plan terms first. Less needed since More > AI provider and key. |
