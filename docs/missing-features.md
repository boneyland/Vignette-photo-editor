# Missing features

Things a photo editor user would expect that Vignette does not have yet, and that the browser does not stop us building.
What the browser or hosting does stop is in [limits.md](limits.md); the suggested order is in [roadmap.md](roadmap.md).
What already exists is in the [README](../README.md).

First written 16 December 2026 at `07fcb12`; checked against `main` at `446538c` on 22 December 2026.
The selection gaps were added on 20 December 2026.
The Agents section was checked against the code at `b9bc8c8` on 24 December 2026, by reading only.

## Selections and cutouts

Vignette's selections are masks (Masks panel, `js/ui/masks.js` and `js/ui/refine.js`): brush (with an edge-snapping brush), linear, radial, Subject, Sky, Skin, luminance and colour range, tap an object (region growing, like a magic wand), select by description (needs an AI provider), invert, feather and edge shift.
A mask limits its own adjustments, or a layer's visibility, or erases the photo to transparency (Make transparent).
Copy to layer and Cut to layer make an image layer of what it selects.
There is also a temporary selection, as in GIMP and Photoshop (`js/ui/selection.js`): Rectangle, Ellipse and Lasso, with add, subtract, intersect, invert and feather.
It can become a mask or a layer, or be erased, but cannot be copied to another photo or filled.
The rest of it is designed in [selections-and-layers.md](selections-and-layers.md).

| Missing | Today's workaround | Notes |
| --- | --- | --- |
| **Copy a selection to another photo** | Copy to layer or Cut to layer (Masks panel) on the photo itself. For another photo: Make transparent on the inverted mask, export a PNG, and add it there with Layers > Add image…. | The copy is made of the photo alone, without the layers over it, at 8 bits a channel: highlights a RAW keeps above white are clipped in it, and pulling the exposure down does not bring them back there. |
| **Polygon lasso and magic wand** | Lasso; tap an object. | Step 6 of [selections-and-layers.md](selections-and-layers.md#steps). |
| **Paths** (pen tool) | None. | |
| **Fill a selection** with a colour, gradient or pattern | A shape layer covering the area, with a mask; a Linear mask gives a gradient. | Solid colour only, no patterns. |
| **Content-aware fill** for large areas | Heal: round spots, its source found automatically or dragged. | Heal and clone suit dust, blemishes and small objects only. |
| **Sharp mask edges at full size** | Refine (guided filter against a 1280 px copy); Make transparent does it by itself for Sky and Subject. | Mask rasters are 768 × 768 over the whole photo (`MASK_RES` in `js/core/constants.js`): fine for adjustments, but a cutout's edge is several pixels wide at 24 MP, and thin things (hair, palm fronds, a mast) keep a rim of the old background or go. A clean cutout needs the mask solved again along its edge at export size (a matte), and the old background's colour taken out of the part-transparent pixels. |

## Layers and transforms

| Feature | Size | Status | Notes |
| --- | --- | --- | --- |
| Move the unlocked Background | Large | Designed | Unlocked, the photo takes an eye, opacity and tone of its own, but no placement, blend mode or place among the layers. See [selections-and-layers.md](selections-and-layers.md#unlocking-the-background). |
| Masks that move with their layer | Medium | Designed | A mask stays put when its layer moves. See [selections-and-layers.md](selections-and-layers.md#masks-that-move-with-their-layer). |
| Adjustment layers and groups | Large | Designed | Develop always applies to the photo and all layers together. |
| Free Transform for layers | Large | Proposed | Layers can only move, scale, rotate and flip horizontally. Skew, four-corner distort and perspective need a corner-based placement in the layer shader and new on-photo handles, plus Transform Again, vertical flip, and transforming a selection or mask on its own. Text stays editable because the transform sits outside the drawing. |
| Right-click context menu | Medium | Not started | There is no custom menu on the photo, layers, masks or Library; every action goes through panels, buttons and search. |

## Files and formats

| Feature | Size | Status | Notes |
| --- | --- | --- | --- |
| Layered file formats | Large | Not started | PSD, PSB, layered TIFF, OpenRaster, Krita `.kra`, GIMP XCF and Paint.NET PDN do not open; a flat TIFF does. OpenRaster and Krita are ZIPs of PNG layers and are the easiest; PSD, PSB and layered TIFF need a parser such as ag-psd. Blend modes and adjustment layers would map only partly onto Vignette's layers. XCF and PDN: see [limits.md](limits.md#files-and-hosting). |
| Animations | Medium | Known gap | Animated GIF, WebP, PNG (APNG) and AVIF open through the browser's `createImageBitmap`, which gives only the first frame, and export cannot write GIF or animated files. |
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
| Core edits without a tool | Medium | Idea | Auto tone, Auto level, perspective, frames, heal spots, white balance as shot, and switching between open photos (the rest of M12 in the [2026-12-23 audit](../audits/2026-12-23-render-agent.md)). |
| Mask tools | Medium | Idea | No Brush or Skin mask, no drawn selection (a mask of type `area`, from Rectangle, Ellipse or Lasso), and no moving, combining, hiding, renaming or refining a mask, nor its edge feather and shift. A mask's range, colour and feather are fixed once it is made, and a radial mask's angle and a luminance mask's smoothness cannot be set at all. |
| Preview of an area, or of Before | Small | Idea | `get_preview` returns the whole edit at up to 2048 px. `remove_moire` and `remove_halftone` tell the agent to check zoomed in, which today means cropping the photo and undoing it. |
| Frame text and templates | Medium | Idea | The Frames panel's own text and templates, and the panorama carousel. Text layers have tools. |
| Reusing edits | Medium | Idea | Copy and paste edits, Sync, Match look, presets, snapshots, share links, and matching a vibe or a reference picture. |
| Library | Medium | Idea | Ratings, picks, colour labels, deleting photos, batch edits and batch export. |
