# Roadmap

A suggested order, not a commitment; reorder freely.
The details of each item are in [missing-features.md](missing-features.md) and [backlog.md](backlog.md).
What browsers, hosting or the agent ecosystem stop us building is in [limits.md](limits.md).

First written 16 December 2026 at `07fcb12`; checked against `main` at `446538c` on 22 December 2026.
The order: anything that may be broken first, then the items that finish shipped features or are cheap for what they give.
On 20 December 2026 the two possible bugs were ruled out: the banding and HDR ramp checks pass on a real GPU with Chromium 160 (they fail only on software GL), and the Firefox `test:relay-e2e` check passes locally and in CI.

## Now

- **Links and presets keep mask groups whole**: a small bug fix; see `recipeDiff()` in [backlog.md](backlog.md#bugs-and-tests).
- **Make transparent**: a mask option that erases to alpha, which the pipeline already carries, gives background removal and sky replacement from the Subject and Sky masks.
  Mask rasters are 768 × 768, so check the cutout's edges at export size first.
- **New layer from selection** (its own pull request, after Make transparent): copying the masked part into a new image layer completes cut, copy and paste.
  See [Selections and cutouts](missing-features.md#selections-and-cutouts).

## Next

- **sRGB profile in exports**: small, and finishes the 16-bit export for print.
- **Faster stripe removal**: the slider takes about a second at 12 MP.
  Profile it first: the heavy passes already run on the GPU, so a worker alone may not help.
- **Free Transform for layers**: corner handles for skew, four-corner distort and perspective, plus Transform Again, for image, text and shape layers. Large, and mostly for compositing.
- **Vertical flip for layers**: layers only flip horizontally (`flipH` in `js/layers.js`); small, and fits in the Free Transform work. The photo itself already has `flipV`.
- **Transform a selection or mask on its own**: move, scale, rotate or distort a mask without its layer, with the Free Transform handles.
- **Lasso and rectangle masks**: fill the brush raster, so the mask model does not change.
- **Right-click context menu**: layer, mask, photo and Library actions where the pointer is.

## Later

- **Open layered files**: OpenRaster and Krita first (ZIP of PNG layers), then PSD, PSB and layered TIFF through a parser library.
- **Panorama stitching**: the hardest one: feature matching, warping and seam blending, probably by bundling OpenCV.js.
- **More Auto detection**: mottling and purple fringing, with cautious thresholds.
- **Wide-gamut output**: Display P3 view and export where the browser supports it.
- **Bracketed HDR merge**: reuse the stack alignment to merge an exposure bracket.
- **Lens profiles and Lightroom XMP import**: wait until someone asks.
