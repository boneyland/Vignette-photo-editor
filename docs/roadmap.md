# Roadmap

A suggested order, not a commitment; reorder freely. The details of each item are in [missing-features.md](missing-features.md) and [backlog.md](backlog.md). What browsers, hosting or the agent ecosystem stop us building is in [limits.md](limits.md).

First written 16 December 2026 at `07fcb12`; checked against `main` at `96c3a36` and reordered on 20 December 2026: anything that may be broken first, then the items that finish shipped features or are cheap for what they give. Later that day the two possible bugs were ruled out: the banding and HDR ramp checks pass on a real GPU with Chromium 160 (they fail only on software GL), and the Firefox `test:relay-e2e` check passes locally and in CI.

## Now

- **16-bit TIFF and PNG export**: stacks, super-resolution and 16-bit TIFFs are edited in float but can only leave as 8-bit JPEG, PNG or WebP, because `canvas.toBlob` writes 8 bits only, which throws away what stacking is for. A TIFF writer already exists in `js/stack.js`; a 16-bit PNG needs its own encoder, from `CompressionStream('deflate')` and the `crc32` in `js/app/zip.js`. Both need the float render read back at full precision. JPEG and WebP stay 8-bit (the formats allow no more in practice).
- **Make transparent and new layer from selection** (one pull request): a mask option that erases to alpha, which the pipeline already carries, gives background removal and sky replacement from the Subject and Sky masks; copying the masked part into a new image layer completes cut, copy and paste. See [Selections and cutouts](missing-features.md#selections-and-cutouts).

## Next

- **Stripe removal in a worker**: the slider takes about a second at 12 MP on the main thread.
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
