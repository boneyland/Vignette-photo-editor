# Missing features

Things a photo editor user would expect that Vignette does not have yet, and that the browser does not stop us building. What the browser or hosting does stop is in [limits.md](limits.md); the suggested order is in [roadmap.md](roadmap.md). What already exists is in the [README](../README.md).

First written 16 December 2026 at `07fcb12`; checked against `main` at `96c3a36` on 20 December 2026. The selection gaps were added on 20 December 2026.

## Selections and cutouts

Vignette's selections are masks (Masks panel, `js/ui/masks.js` and `js/ui/refine.js`): brush (with an edge-snapping brush), linear, radial, Subject, Sky, Skin, luminance and colour range, tap an object (region growing, like a magic wand), select by description (needs an AI provider), invert, feather and edge shift. A mask limits its own adjustments, or a layer's visibility. It cannot be cut, copied, filled or deleted as a GIMP or Photoshop selection can.

| Missing | Today's workaround | Notes |
| --- | --- | --- |
| **Make transparent** (delete to alpha) | None for a real cutout. A mask with exposure pulled right down turns the area black. | Most of the plumbing exists: the geometry pass already carries a transparent original's alpha (`uAlpha` in `js/gpu/shaders.js`), the view draws checks, PNG and WebP exports keep it, and layers already show through transparent areas. A mask option that multiplies into that alpha would give background removal (Subject, inverted) and replace the sky or background with a layer. |
| **New layer from selection** (copy or cut to a layer) | Layers > Add image…, pick the same photo file, mask it, then move it. Clone mode in the heal tool for small areas. | Layers can only be added from a file (`addLayer()` in `js/ui/layers-panel.js`). The command would copy the masked part of the photo into a new image layer and give it the mask. With "make transparent" it also gives a real cut. |
| **Rectangle and ellipse select** (hard-edged) | Radial mask with feather at 0; no rectangle. | |
| **Free and polygon lasso** | Brush mask. | Could fill the existing brush raster, so the mask model would not change. |
| **Paths** (pen tool) | None. | |
| **Fill a selection** with a colour, gradient or pattern | A shape layer covering the area, with a mask; a Linear mask gives a gradient. | Solid colour only, no patterns. |
| **Content-aware fill** for large areas | Heal: round spots, its source found automatically or dragged. | Heal and clone suit dust, blemishes and small objects only. |
| **Sharp mask edges at full size** | Refine (guided filter against a 1280 px copy). | Mask rasters are 768 × 768 over the whole photo (`MASK_RES` in `js/core/constants.js`): fine for adjustments, but a hard transparent edge would look soft or stepped on a large photo. A clean cutout needs the mask to follow edges at export size. |

## Layers and transforms

| Feature | Size | Status | Notes |
| --- | --- | --- | --- |
| Free Transform for layers | Large | Proposed | Layers can only move, scale, rotate and flip horizontally. Skew, four-corner distort and perspective need a corner-based placement in the layer shader and new on-photo handles, plus Transform Again, vertical flip, and transforming a selection or mask on its own. Text stays editable because the transform sits outside the drawing. |
| Right-click context menu | Medium | Not started | There is no custom menu on the photo, layers, masks or Library; every action goes through panels, buttons and search. |

## Files and formats

| Feature | Size | Status | Notes |
| --- | --- | --- | --- |
| Layered file formats | Large | Not started | PSD, PSB, layered TIFF, OpenRaster, Krita `.kra`, GIMP XCF and Paint.NET PDN do not open; a flat TIFF does. OpenRaster and Krita are ZIPs of PNG layers and are the easiest; PSD, PSB and layered TIFF need a parser such as ag-psd. Blend modes and adjustment layers would map only partly onto Vignette's layers. XCF and PDN: see [limits.md](limits.md#files-and-hosting). |
| Animations | Medium | Known gap | Animated GIF, WebP, PNG (APNG) and AVIF open through the browser's `createImageBitmap`, which gives only the first frame, and export cannot write GIF or animated files. |
| 16-bit TIFF and PNG export | Medium | Not started | Export offers JPEG, PNG and WebP at 8 bits (`canvas.toBlob` writes no more). A stack or super-resolution is made as a 16-bit TIFF, but its precision is lost on the way out. A small TIFF writer already exists in `js/stack.js`; 16-bit PNG needs its own encoder (`CompressionStream('deflate')` and `crc32` from `js/app/zip.js`). JPEG and WebP have no usable 16-bit form. |
| AVIF and JPEG XL export | Medium | Idea | Browsers do not encode these from a canvas reliably, so it needs a WebAssembly encoder of a few MB, loaded only when chosen. |
| Lightroom XMP import | Medium | Idea | Edits live in IndexedDB and Vignette's own JSON sidecars. Reading Lightroom XMP settings or presets would ease moving existing work across. |
| Fuller colour management | Medium | Known gap | Lookup-table ICC profiles, CMYK profiles and PQ or HLG HDR curves are read as sRGB. Floating-point, BigTIFF and JPEG-compressed TIFFs do not open. |

## Develop

| Feature | Size | Status | Notes |
| --- | --- | --- | --- |
| Lens profile corrections | Large | Idea | Lens corrections are manual sliders. There is no camera and lens database to fix distortion and vignetting automatically from EXIF. |
| Bracketed HDR and focus stacking | Large | Idea | The HDR look works on one photo. Merging an exposure bracket, or stacking for depth of field, could reuse the burst alignment. |

## Agents

| Feature | Size | Status | Notes |
| --- | --- | --- | --- |
| Folder tools on the hosted site | Medium | By design | On a static host, `list_photos`, `open_photo`, `add_layer` and `stack_photos` are not offered (`agent/vignette-webmcp.js`); the agent edits only the open photo. |
