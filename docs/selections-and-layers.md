# Selections and layers that feel familiar

Status: **steps 1 to 3b and 3d built** · Written 24 December 2026 against `b9bc8c8`, from reading the code only.
How they work is in [architecture.md](architecture.md#drawn-selections); the Layers panel is under `js/layers.js` there.
Order and scope are in the [roadmap](roadmap.md); the gaps this closes are in [missing-features.md](missing-features.md#selections-and-cutouts).

## Goal

Someone who knows GIMP or Photoshop should be able to select part of a photo, act on it, and arrange layers without learning Vignette's own model first.
Existing edits must render exactly as they do now, and every edit stays a recipe over an untouched original.

## Why it feels different today

|             | GIMP and Photoshop                                  | Vignette today                                                                                      |
| ----------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Selection   | One temporary selection that any command can act on | Each selection is a saved mask with its own sliders                                                 |
| Combining   | Shift adds, Alt subtracts, while drawing            | Add, Subtract and Intersect join whole masks in the Masks panel, and each part uses one of 10 masks |
| Photo       | The bottom layer in the list                        | The same since step 3; it was not in the list                                                       |
| Layer mask  | Moves with its layer, and has a thumbnail           | Stays where it is on the photo, and is a dropdown                                                   |
| Adjustments | Act where they sit in the stack                     | Develop always applies to the photo and all layers together                                         |

## Decisions

- **A selection is temporary; a mask is what it becomes.** Local adjustments stay as they are.
- **Pro mode only.** Simple mode does not change.
- **Outlines, not pixels.** A drawn selection is stored as points on the photo, so its edge is sharp at any export size.
- **Render order is shown, not changed**, until adjustment layers (step 9), which are new things and so alter no existing edit.
- **No painting or cloning on a layer's pixels.** It would need stored bitmaps for each stroke, which conflicts with small saved edits and share links.

## Selections

### Model

The open photo holds one selection, outside its recipe (`state.P`):

```
S.region = { parts: [{ op: 'add' | 'sub' | 'int', pts: [[x, y], …] }], raster?, invert, feather, grow }
```

- `pts` is a closed polygon in the source coordinates masks already use (0..1, as `scr2src()` gives them).
  Rectangles and ellipses are polygons too, because a rectangle on a turned, straightened or perspective-corrected photo is not one on the source.
- `raster` holds a pixel selection (wand, Subject, Sky) at `MASK_RES`, under the polygons.
  A pixel part added after outlines goes underneath them if every part so far is an addition; otherwise all of them are flattened into the raster, and those edges soften to its resolution.
- Lasso points are simplified to about half a source pixel, with at most 2,000 points in a part and 64 parts.
- All of a photo's drawn selections together have at most 16,000 points (`AREA_ALL_PTS`): reading a recipe drops a group past that, so step 2 must not let anyone draw more.

A command that keeps the selection makes a mask of a new type, `area`, with the same fields.
Step 1 reads `parts`, `invert` and `feather` only: `raster` is first made by step 5 and `grow` by step 6, and the reading of each must be released before that.
However many shapes it was drawn with, it is one mask, so it uses one of the 10 places.

### Sharp edges

All mask pixels share one 768 × 768 texture array over the whole photo (`MASK_RES`), which is about 8 source pixels per texel on a 6,000 px wide photo.
Raising it for everything costs memory in every photo and is still soft at 24 MP.

Instead, the outlines are drawn at the resolution being rendered:

- For each view or export tile (`EXPORT_TILE` is 1,536 px), move the polygons into that frame and draw them there, one texel for each pixel.
  The framing keeps straight lines straight, so this works for any crop, turn or perspective, and is sharper than drawing them in source coordinates.
- Draw them with exact cover (`drawOutlines()`), not on a 2D canvas: a canvas rounds long edges, and tiles did not meet.
- These go in a second texture array, allocated only when a photo has an `area` mask or a selection.
- Feather is a blur of the outlines drawn flat on the photo, then read through the framing, so that it is as wide in every crop and perspective.
  A margin of its reach around the tile lets tiles meet without a seam.
- The mask code is in two places, `GLSL_MASKW` in `js/gpu/shaders.js` and its copy in `js/layers.js`, and both need it.
- Pixel parts stay at 768 until the "Cleaner cutout edges" work in the roadmap.

### Tools

| Tool                       | Notes                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Rectangle, Ellipse         | Shift while dragging keeps it square or round; Alt draws from the centre.                                                 |
| Lasso                      | Freehand; closes on release.                                                                                              |
| Polygon                    | Click for corners; Enter, a double-click or the first point closes it, Backspace takes the last corner back, Esc cancels. |
| Magic wand                 | Tolerance and Contiguous. New code: today's object tool grows to edges and has no tolerance.                              |
| Object, Subject, Sky, Skin | Today's detectors, giving a selection rather than a mask.                                                                 |

- Rectangle is the tool in hand by default in Pro, not Pan. Crop, Heal and the others go back to it when they are done, or to Pan or another selection tool if that was picked since.
  The Layers panel does too while no layer is active: after the last one is deleted or undone, or with the Background picked.
  Simple mode and culling use Pan, and a mask's handle still moves the mask.
- An options bar (`#toolbar2`) has New, Add, Subtract and Intersect as icons, then Feather and the tool's own options.
  Holding Shift, Alt or both when a drag starts picks Add, Subtract or Intersect for that drag; touch users have the buttons.
- With a selection tool, dragging inside the selection in New mode moves the outline only.
  A click inside keeps the selection and a click beside it deselects, as in GIMP.
- Ctrl Alt and a drag inside the selection cuts its pixels to a layer and moves them; Ctrl Shift Alt moves a copy.
  These are GIMP's floating selection, but the result is an ordinary layer. GIMP's own keys for the copy, Shift Alt, are Intersect here.
- A status line along the bottom of the window says what a click, a drag and the held keys do, for these tools and all the others.
- Arrow keys nudge it by 1 px and with Shift by 10, instead of changing photo.
- With nothing selected, any mode starts a new selection, and Shift and Alt shape it from the start.
- The options bar shows while something is selected, whatever the tool, and with a selection tool also before that.
  Until something is selected it has only Feather, Select all and, when there is one to bring back, Reselect.
  With another tool it leaves out the operations; Brush, Heal and the Touch tools show their own options instead, and cropping hides the selection and its bar.
- The options bar has buttons for the commands too, as touch users have no keys.
- The selection tools do not belong under Masks: a selection is temporary, and a mask is only one of the things it can become.
  Phones have no toolbar, so there a Tools tab has the same tools.
- The marching edge is a line on the view's overlay canvas, traced round what the shapes come to together.
  The mask overlay's own (`uOvMode` 2 in `js/gpu/shaders.js`) needs a mask in the recipe, and one of its 10 places.
  It stands still when reduced motion is set.

### Commands

| Command                            | Keys                           | Result                                                                           |
| ---------------------------------- | ------------------------------ | -------------------------------------------------------------------------------- |
| Select all, Deselect, Invert       | Ctrl A, Ctrl D, Ctrl I         | As in the Library.                                                               |
| Reselect                           | Ctrl Shift D                   | Brings back the last selection.                                                  |
| Feather, Grow, Shrink, Refine edge |                                | Change the selection. Refine makes it a pixel selection.                         |
| Adjust                             |                                | A new `area` mask, with the Masks panel open.                                    |
| Copy to layer, Cut to layer        | Ctrl J, Ctrl Shift J           | `liftSelection()`, from the photo.                                               |
| Mask layer                         |                                | The selection becomes the active layer's mask.                                   |
| Fill                               | Shift F5                       | A solid colour layer above the active one, masked by the selection.              |
| Erase                              | Delete                         | Makes the Background transparent there, or takes the area out of a layer's mask. |
| Load                               | Ctrl click on a mask thumbnail | Makes a selection of that mask.                                                  |

Commands act on the active layer, as in Photoshop.
Erase on a layer comes with step 5; until then, Delete with the layer tool on only says that it takes from the photo.
Copy to layer can only cut from the photo at first; on another layer it duplicates the layer with the selection as its mask.
A linear, radial, luminance or colour mask loads as pixels.

### Undo

Selecting changes no picture, so it adds no History step.
Selection changes made since the last step have their own short list, which Ctrl Z takes back first; the next edit clears it.
A step that uses the selection up (Adjust, Copy to layer, Cut to layer) gives it back when undone, with the tool that was in hand, and uses it again when redone.
While cropping or culling, which hide the selection, Undo and Redo pass over its own changes; undoing an edit there forgets them, and the selection stays.
Closing the photo or the page drops the selection.

### Keys

M (linear gradient), W (white balance), V, B and C already have other meanings, and photographers use them.
By default the new tools take free letters: S for Rectangle, Shift S for Ellipse, L for Lasso, Shift L for Polygon and I for Magic wand.
A **Shortcuts: Vignette or Photoshop** setting then moves M, L, W, B and the rest to their Photoshop meanings; the tooltips, the palette and the `?` sheet must follow it.
Ctrl D, I and J belong to the browser too: the page takes them in Chromium and Firefox (`test:selection`).
A headless browser cannot show whether a desktop one keeps Ctrl Shift J or Ctrl Shift D for itself, so try those by hand.

## Layers panel

### The list, from top to bottom

1. The frame's text, as now.
2. **Develop**, a fixed row that opens the Develop panel, with the note "applies to everything below".
3. The layers.
4. **Background**: the photo. It cannot be deleted, moved or blended, and its thumbnail shows what has been erased.
5. Layers with the blend mode Behind.

Each layer's row has an eye, a thumbnail, a mask thumbnail, its name, and its blend mode and opacity when they are not the defaults.
The link between the two thumbnails comes with step 4.
Develop has no eye, and the Background only once it has been [unlocked](#unlocking-the-background) (Before shows the photo alone).
Above the list are Blend mode and Opacity for the active layer; below it are Add, Mask, Duplicate and Delete.
The layer's other settings stay under the list.

- Drag a row to reorder, with Alt and the arrow keys as the keyboard way; this replaces the ↑ and ↓ buttons.
- Dragging a layer under Background sets its blend mode to Behind; dragging it back sets Normal.
  Any move in the list puts the layers behind before the ordinary ones in `P.layers`, so that they are drawn as they are listed.
  Choosing Behind as the blend mode moves the row but not the layer's place in `P.layers`, so changing it back loses nothing.
- On touch, a drag starts on the thumbnail: elsewhere a finger scrolls the panel.
- Copy to layer and Cut to layer are in the panel while something is selected.
- The command palette has Rename, Move up, Move down, Duplicate and Delete.
- Double-click a name, or press F2, to rename it. A text layer is named after its text until then.
- Mask below the list adds a brush mask that hides nothing yet, to paint away from; for a layer that has a mask it edits that one.
- Duplicate copies the mask too, so it needs room for it among the photo's 10.
- Clicking the mask thumbnail makes the mask the thing being edited, with a visible frame around it; clicking the layer's goes back.
- Background and Develop are rows of the panel only, never entries in `P.layers`, so saved edits do not change; what an unlocked Background takes is in `P.bg`.

### Unlocking the Background

In GIMP the Background is an ordinary layer; in Photoshop it is locked until its lock is clicked.
Select all and Cut to layer comes close to unlocking it, but makes an 8-bit copy, which loses what a RAW keeps above white.

- An Unlock button on the row; locked stays the default, and a recipe without the new fields renders as it does now.
- Unlocked, the photo itself takes the settings, not a copy, so a RAW keeps its range.
- Step 3b, built: an eye, opacity, and exposure, contrast and saturation of the photo alone, applied before the layers are added.
  Develop still applies to everything.
  They are `P.bg` in the recipe, `null` until it is unlocked.
- Locking it again keeps the settings (`P.bg.lock`): they still show, dimmed, and only the eye still works, as in Photoshop.
- Copy to layer and Cut to layer give the new layer the photo's opacity and tone as its own, so the piece looks the same.
- A mask by luminance or colour that erases the photo measures it without its own tone, so moving a slider does not move the hole.
- Step 3c: position, scale, rotation and flip, with the frame staying where it is.
  Masks, heal spots and drawn selections are stored as places on the photo, so they must move with it.
  Its place among the layers and a blend mode come last: blending the photo with what is behind it is new to the layer pass.

### The box on the photo

Decided on 24 December 2026, after trying steps 3 to 3b by hand; it is step 3d, built on 25 December 2026.

- **A cut or copied piece:** its box, handles and Fit inside follow the visible pixels.
  `VL.pieceAt()` keeps a clear margin round a piece and rounds it out to a grid of 16 photo pixels, up to about 18 photo pixels on each side.
  The margin stays in the stored picture, as filtering and the smaller copies a view is drawn from need it.
  Pieces in saved edits must be drawn where they are now, so the visible part is found when the piece is decoded (`layerSee()` in `js/app/layer-tex.js`), and nothing about it is saved.
- **Fit inside** goes right to the photo's edge for every kind of layer.
- **Shapes and text** keep the boxes they have, with the padding round text, and it is that box that reaches the edge.
- **Hover:** the handle under the mouse is highlighted, and the cursor says whether a drag moves, scales or turns the layer.

### Masks that move with their layer

A mask is evaluated at the photo's position today, so it stays when its layer moves.
A linked mask keeps the layer's placement at the time of linking (`x, y, scale, rot, flipH, flipV`), and the layer shader takes the sample back through the move since then, as one matrix per layer.

- New drawn masks are linked; Subject and Sky are not (open question 1).
  Existing masks have no such field and stay unlinked, so old edits render the same.
- Luminance and colour range masks follow the picture's colours, not a place, so they have no link.
- The overlay and the mask's handles on the photo need the same matrix.

### Right-click menu

One menu component for the photo, layer rows, mask rows and Library tiles, listing commands that already exist in the palette.
It opens on right-click, the Menu key and Shift F10, and a long press on touch where nothing else uses it.
Text fields keep the browser's menu.

### Limits

A photo has 10 masks (`MAXM`), shared by the photo and its layers, and 12 layers, 6 of them pictures.
The develop shader gets eight `vec4`s for every mask, so raising `MAXM` is expensive.
Layer masks do not need them: giving each layer pass only its own group separates the two limits, with 10 for the photo and one group for each layer.

### Adjustment layers and groups

- An adjustment layer (`kind: 'adjust'`) changes what is below it, with exposure, contrast, temperature, tint, hue, saturation and a curve, an opacity and a mask.
  Only changes made pixel by pixel fit in the layer pass; clarity, dehaze, sharpening and the looks stay in Develop.
- A group draws its layers on their own, then puts the result on the stack with one opacity, blend mode and mask.
  It needs one more render target for each level, so start with one level.
- Clipping masks and layer effects are left until someone asks.

## What else must change

| Part           | Change                                                                                                                                                                           |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Saved edits    | `sanitizeMask()` validates `area`: numbers, point and part counts. `isRaster()` and the places that test `type === 'brush'` need to know an `area` may have pixels.              |
| Mask pixels    | An `area` with a raster goes through `js/app/mask-px.js` like any other.                                                                                                         |
| Share links    | An outline-only `area` can go in a link if it is small (400 points in all of them); one with pixels is left out, with its whole group, as brush masks are.                       |
| Older tabs     | A tab still running an older version drops a mask type it does not know, and could write a sidecar without it. Ship the reading of `area` one release before anything makes one. |
| Agents         | `add_mask` gets type `area` with a rectangle, ellipse or points; `update_layer` gets linking and duplicating. A temporary selection has no use for them.                         |
| Without WebGL2 | The tools stay hidden, as Masks and Layers are.                                                                                                                                  |

## Steps

Each is one pull request, and each is useful alone.
Existing edits must stay pixel-exact after every one.

| Step   | What                                                                                                                  | Size | Needs   |
| ------ | --------------------------------------------------------------------------------------------------------------------- | ---- | ------- |
| [x] 1  | `area` masks: the model, validation, the sharp drawing in view and export                                             | L    |         |
| [x] 2  | The selection: Rectangle, Ellipse and Lasso, combining, marching edge, undo; Adjust, Copy, Cut and Erase on the photo | L    | 1       |
| [x] 3  | Layers panel: Background and Develop rows, thumbnails, drag to reorder, rename, duplicate                             | M    |         |
| [x] 3a | Selection commands in reach: the options bar whenever something is selected, and a Tools tab on phones                | S    | 2       |
| [x] 3b | Unlock the Background: an eye, opacity and its own exposure, contrast and saturation                                  | M    | 3       |
| [ ] 3c | The unlocked Background moves: position, scale, rotation and flip, then its place among the layers and a blend mode   | L    | 3b      |
| [x] 3d | The box on the photo: round a piece's visible pixels, Fit inside to the photo's edge, and hover states                | S    | 3       |
| [ ] 4  | Linked layer masks                                                                                                    | M    |         |
| [ ] 5  | Selections with layers: Mask layer, Erase on a layer, Fill, Load from a mask                                          | M    | 2, 3, 4 |
| [ ] 6  | Polygon, Magic wand, and the detectors as selections; Grow, Shrink and Refine                                         | M    | 2       |
| [ ] 7  | Right-click menu                                                                                                      | M    | 3       |
| [ ] 8  | Photoshop shortcuts setting, and separate limits for layer masks                                                      | M    | 2, 3    |
| [ ] 9  | Adjustment layers, then groups                                                                                        | L    | 3, 8    |

After steps 2 and 3, try it with someone who uses GIMP or Photoshop before building the rest.

## Tests

- **Edges:** the same outline exported at full size and tiled, against the polygon's own area, with no seam between tiles, on turned, straightened and perspective-corrected photos.
- **Old edits:** recipes from before each step render the same, pixel for pixel.
- **Combining:** add, subtract and intersect against the same shapes drawn on a canvas.
- **Pointer:** every tool and modifier in `test:pointer`, with touch and the option buttons.
- **Undo:** selection changes and edits interleaved, a photo switched halfway, and a reload.
- **The unlocked Background:** untouched it changes no pixel; its tone against a layer's, its opacity against the exported alpha, and a RAW's highlights.
- **Linked masks:** move, scale, turn and flip a layer, then compare it with the layer and mask moved as one picture.

## Open questions

1. Which layer masks start linked? Photoshop links them all, but a linked Subject or Sky mask would leave the thing it was made from when the layer moves.
   This design links drawn masks and leaves Subject and Sky unlinked, which keeps the Sky replacement and Double exposure presets as they are.
2. Should Photoshop keys be offered on first use, or only in settings?
3. Is a selection that a reload drops good enough, or should it be kept with the photo?
