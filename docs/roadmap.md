# Roadmap

A suggested order, not a commitment; reorder freely.
The details of each item are in [missing-features.md](missing-features.md) and [backlog.md](backlog.md).
What browsers, hosting or the agent ecosystem stop us building is in [limits.md](limits.md).

First written 16 December 2026 at `07fcb12`; checked against `main` at `446538c` on 22 December 2026.
The order: anything that may be broken first, then the items that finish shipped features or are cheap for what they give.
Selections and layers moved to the front on 24 December 2026.
On 20 December 2026 the two possible bugs were ruled out: the banding and HDR ramp checks pass on a real GPU with Chromium 160 (they fail only on software GL), and the Firefox `test:relay-e2e` check passes locally and in CI.

## Now

**Selections and layers that feel familiar** to GIMP and Photoshop users, in Pro mode, one pull request per step.
The design, with every step and its open questions, is in [selections-and-layers.md](selections-and-layers.md).

1. **Sharp outline masks**, the base for drawn selections: done.
   Release it before step 2 merges, so that open tabs on an older version cannot drop such a mask.
2. **A real selection**: rectangle, ellipse and lasso with add, subtract and intersect, then adjust, copy, cut or erase it: done.
3. **A familiar Layers panel**: the photo as Background, thumbnails, drag to reorder, rename and duplicate: done.
4. **Selection commands in reach**: the options bar whenever something is selected, and a Tools tab on phones: done.
5. **Unlock the Background**: the photo takes an eye, opacity and tone of its own, like any layer: done.

All five are built: try them with a GIMP or Photoshop user now, before the steps under Next.

## Next

- **A better box round layers** ([step 3d](selections-and-layers.md#the-box-on-the-photo)): it hugs a cut piece, Fit inside reaches the photo's edge for every layer, and the handles react to the mouse. Small, and found while trying the steps above.
- **Move the unlocked Background** ([step 3c](selections-and-layers.md#unlocking-the-background)): position, scale, rotation and flip like any layer, then its place among the layers and a blend mode.
- **The rest of selections and layers** ([steps 4 to 8](selections-and-layers.md#steps)): masks that move with their layer, selections on layers, fill, polygon and magic wand, a right-click menu, and Photoshop shortcuts.
- **Drawing layer**: draw on the photo with a brush, on a layer that saves each stroke as a path with a colour, size and softness, not as pixels.
  Saved edits stay small, strokes stay sharp at any export size, and the layer moves and masks like any other. After step 5; smudging and textured brushes are out of scope.
- **Faster stripe removal**: the slider takes about a second at 12 MP.
  Profile it first: the heavy passes already run on the GPU, so a worker alone may not help.
- **Free Transform for layers**: corner handles for skew, four-corner distort and perspective, plus Transform Again, for image, text and shape layers. Large, and mostly for compositing.
- **Vertical flip for layers**: layers only flip horizontally (`flipH` in `js/layers.js`); small, and fits in the Free Transform work. The photo itself already has `flipV`.
- **Transform a selection or mask on its own**: move, scale, rotate or distort a mask without its layer, with the Free Transform handles.
- **Cleaner cutout edges**: a matte along the mask's edge at export size, with the old background's colour taken out; see Sharp mask edges in [Selections and cutouts](missing-features.md#selections-and-cutouts).

## Later

- **Adjustment layers and groups**: step 9 of the [same design](selections-and-layers.md#adjustment-layers-and-groups); the largest change to the render order.
- **Open layered files**: OpenRaster and Krita first (ZIP of PNG layers), then PSD, PSB and layered TIFF through a parser library.
- **Panorama stitching**: the hardest one: feature matching, warping and seam blending, probably by bundling OpenCV.js.
- **More Auto detection**: mottling and purple fringing, with cautious thresholds.
- **Wide-gamut output**: Display P3 view and export where the browser supports it.
- **Bracketed HDR merge**: reuse the stack alignment to merge an exposure bracket.
- **Lens profiles and Lightroom XMP import**: wait until someone asks.
