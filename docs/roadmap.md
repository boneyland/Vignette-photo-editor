# Roadmap

A suggested order, not a commitment; reorder freely. The details of each item are in [missing-features.md](missing-features.md) and [backlog.md](backlog.md). What browsers, hosting or the agent ecosystem stop us building is in [limits.md](limits.md).

First written 16 December 2026 at `07fcb12`; checked against `main` at `96c3a36` on 20 December 2026.

## Now

- **Free Transform for layers**: corner handles for skew, four-corner distort and perspective, plus Transform Again, for image, text and shape layers.
- **Vertical flip for layers**: layers only flip horizontally (`flipH` in `js/layers.js`); small, and fits in the Free Transform work. The photo itself already has `flipV`.
- **Transform a selection or mask on its own**: move, scale, rotate or distort a mask without its layer, with the same handles.

## Next

- **Selections and cutouts**: a "make transparent" option on masks, "new layer from selection", and lasso and rectangle masks. See [Selections and cutouts](missing-features.md#selections-and-cutouts).
- **Right-click context menu**: layer, mask, photo and Library actions where the pointer is.
- **Open layered files**: OpenRaster and Krita first (ZIP of PNG layers), then PSD, PSB and layered TIFF through a parser library.
- **16-bit TIFF export**: stacks and 16-bit TIFFs are edited in float but can only leave as 8-bit JPEG, PNG or WebP.
- **Stripe removal in a worker**: the slider takes about a second at 12 MP on the main thread.

## Later

- **Panorama stitching**: the hardest one: feature matching, warping and seam blending, probably by bundling OpenCV.js.
- **More Auto detection**: mottling and purple fringing, with cautious thresholds.
- **Wide-gamut output**: Display P3 view and export where the browser supports it.
- **Bracketed HDR merge**: reuse the stack alignment to merge an exposure bracket.
- **Local AI stand-in**: run the in-app Claude buttons through `claude -p`. Less pressing since More > AI provider and key (#102 to #106) lets anyone bring a key.
