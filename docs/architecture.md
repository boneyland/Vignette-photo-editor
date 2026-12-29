# Architecture: files

What each file does. [AGENTS.md](../AGENTS.md) has the short map; which module may import which is under [Layering](#layering).

- `index.html` markup, `css/vignette.css` styles.
- `js/main.js` the entry module:
  loaded with `type="module"`, so it runs deferred;
  `js/pwa.js` has its own module tag before it, so the service worker registers even if the editor fails to load, and `main.js` imports it for its install hook;
  the editor and the agent script, then holds the wiring and boot: `wire()` (the toolbar, drop, paste and resize handlers), `openMenu()` (the ⋯ menu) and `boot()`
- The editor's modules, which replaced the single `js/vignette.js`:
  - `js/core/util.js`: `clamp`, `lerp`, `$`, `el`, `icon`, `sub`, and `ctx2d()`, a canvas's 2D context, typed as never null
  - `js/core/constants.js`: `MAXM`, `MASK_RES`, the limits of a drawn selection (`AREA_PARTS`, `AREA_PTS`, `AREA_ALL_PTS`, `AREA_LINK_PTS`), `LUT_N`, `FILM_W`, `PIVOT`, shared with the shaders, `APP_NAME` and `APP_SLUG`
  - `js/gpu/shaders.js`: the GLSL sources
  - `js/gpu/engine.js`: `Engine()`, the WebGL2 pipeline;
    it imports nothing above `gpu/`, `core/` leaves and `js/layers.js`
  - `js/gpu/area.js`: drawn selections at the size being rendered (see [Drawn selections](#drawn-selections)): `placeOutline()`, `drawOutlines()`, `areaPlan()` and `areaDrawer()`, which gives the engine `E.areas()`
  - `js/app/gl.js`: the editor's engine instance `E`, `GL` and the `#gl` canvas
  - `js/app/cleanup.js`: the CPU source clean-ups, descreen and impulse noise, with their worker pool
  - `js/app/render.js`: render scheduling, the view's geometry, the CPU-cleaned source passes, tweens and the thumbnail queue;
    it reads six names from `core/hooks.js`, such as `hooks.busy`
  - `js/app/history.js`: the undo history, with `commit()` and `pushStep()`, the one way a step is added to any photo's history;
    it reads five names from `core/hooks.js`, such as `hooks.toast`
  - `js/app/hist-store.js`: a library photo's undo history kept between visits: `histReady()` reads it once, when the photo opens or before a batch edit or reset adds a step to it, and puts it under the steps made since, `histSave()` writes it a moment after each change, `histDrop()` stops its writes when the photo is deleted, and `histFree()` lets go of a closed photo's loaded steps after saving them, as `histFreeAll()` does one by one after an edit of many photos;
    `wakePhoto()` and `maskRest()` there turn a photo's masks into arrays and back (see [Mask pixels at rest](#mask-pixels-at-rest)), and `packOldMasks()` makes records from before that small;
    it is stored in the `blobs` store under `<id>.hist`, each step with only the settings that differ from the defaults, the steps deflated together, and each mask's pixels once however many steps share them, deflated on their own;
    a browser without `CompressionStream` keeps no history between visits;
    one that could not be stored, or whose photo's record is not stored yet, is saved again by `libRetry()`;
    it reads `hooks.renderHistory`
  - `js/app/layer-blobs.js`: deletes image layers' originals, `layer:<uid>` in the `blobs` store, once nothing refers to them: checked when the photos that used them are deleted (`dropLayerBlobs()`), and for every stored original about once a day, a minute after the library has loaded (`sweepLayerBlobs()`), against the other records and histories, this tab's photos, copied edits, batch undo and presets;
    the photos' own originals go the same way, since a virtual copy made in another tab may use one, and the sweep also finds originals, histories and base photos whose photo is gone, if they are over a day old;
    nothing goes while another tab is open, which a Web Lock tells, and the keys skipped then are kept in localStorage and looked at again with the next deletion or at the next start
  - `js/app/mask-px.js`: a mask's pixels, as an array or deflated: `pack()`, once per array, `wakeMasks()`, `restMasks()`, `drawableP()`, `pxId()`, the same number for both forms, and `repainted()`, which every dab of a stroke calls;
  - `js/app/library.js`: the library's storage: IndexedDB, the photo records (a linked photo's also says when it was last changed here, see [Sidecar files](#sidecar-files)), saving, and the grid thumbnail queue;
    what happens when the database does not open or a write fails is in [Library storage](#library-storage);
    it reads five names from `core/hooks.js`, such as `hooks.toast`;
    the grid, `libOpen`, `libLoad` and `libBoot` are in `js/ui/library.js`
  - `js/app/stacking.js`: the stacking glue: the worker handle, `stackJob()`, `stackPhotos()`, the super-resolution base shot, `baseFor()` and `freeBase()`;
    it reads five names from `core/hooks.js`, such as `hooks.toast`;
    the stack dialog is in `js/ui/library-bar.js`;
    `compareBase()` is in `js/ui/view.js`, since it bumps `snapSeq`
  - `js/app/raw.js`: camera RAW: `decodeRaw()`, the float RAW path and curve fit, `sourceOfDecoded()`, the embedded-JPEG fallback, `isRawFile()`, plus `headBytes()` and `plainTiff()`, which the format sniffers share;
    it imports `E`, `GL` and `RAW` directly
  - `js/app/formats.js`: every other original: `decodeOriginal()`, the alpha split and `applyCov()` (which reads the coverage for `coverPixels()`), SVG drawing (`decodeSvg()`, `svgDoc()`, `svgSize()`), and the TIFF and HEIF/HEIC sniffers and decoder with its worker;
    the SVG size dialog is in `js/ui/svg-size.js`
  - `js/app/png16.js`: `encodePng16()`, the 16-bit PNG writer: Sub-filtered rows, zlib from `CompressionStream`, stored blocks (`js/zlib-stored.js`) without it or when it fails, and `iccpChunk()`, the sRGB profile as a PNG chunk;
    imports `crc32` and `SRGB_ICC` only;
    export.js reads a deep pipe's float frame back with `E.readFinalF()`, `samples16()` makes 16-bit samples of it, and export.js writes the PNG here or a TIFF with `VignetteStack.tiff16()`
  - `js/app/zip.js`: `makeZip()`, the stored zip writer, and `crc32()`, which export.js also uses for PNG chunks;
    no imports
  - `js/app/photos.js`: the photos: `SRC_MAX`, the working size limit, `curP()` (a photo's recipe, live for the open one), `makeImage()`, `setProxy()` (the 320 px proxy and its statistics), the built-in demo photographs (`addDemo()`, `demoPlaceholder()`, `upgradeDemo()`) and the sample photographs (`SAMPLE_ORDER`, `sampleStore()`, `sampleURL()`, `sampleName()`, `sampleFile()`, `sampleCredit()`, `addSample()`, `addSamples()`), `openFiles()`, `closeImage()`, `selectImage()` and `askFor()`, the photo last asked for;
    it reads twenty-two names from `core/hooks.js`, such as `hooks.toast`;
    history, stacking and the `ui/` modules import from it
  - `js/app/restore.js`: `restoreContext()`, after a lost graphics context: the pipes emptied (any pipe made elsewhere empties itself at its next render, by `E.gen`) and every loaded photo's textures made again;
    a float source (RAW, 16-bit TIFF) is not kept in memory, so its photo shows at 8 bits until the original is decoded again, and exports, stories, the agent's previews and Copy to layer wait for that (`floatReady()` in render.js)
  - `js/app/export.js`: the export: `renderExport()`, `renderTiled()` and its tiles, the encoders, `exportName()`, `safeBase()` (the one file-name rule), `savedMeta()` (the dialog's saved Camera details, Author and Copyright, which `renderExport()` uses for any caller that passes none) with `metaReserve()` and `capHonoured()` (the File size limit and the formats it applies to), the pair and corner-mark helpers and `canvasBlob()`, and `exportZip()`, which renders many library photos into a zip and names those that failed (the Library's export, a batch and a set use it);
    it reads `hooks.composeFrame` and `hooks.withPhoto` from `core/hooks.js`;
    the export dialog and `EXP` are in `js/ui/actions.js`
  - `js/app/layer-stack.js`: the stack of layers as the panel shows it: `selLayer()` (the active layer; `S.layerSel` is 0 for the Background), `layerMaskHead()`, `maskInHand()`, `placeLayer()`, `stepLayer()`, `moveLayer()`, `renameLayer()` and `duplicateLayer()`, and the unlocked Background: `photoLocked()`, `lockPhoto()`, `inHand()` (what Opacity and the tone sliders act on) and `photoLook()` (what a piece copied out of the photo keeps);
  - `js/app/layer-thumbs.js`: the panel's thumbnails, `layerThumb()`, `maskThumb()` and `photoThumb()`, each drawn again only when its key changes, between renders (`runLayerThumb()`, from `runThumbJob()`);
    a mask's and the Background's come from the geometry and cut passes (`liftThumb()` in lift.js), a picture's from its texture (`E.readPicture()`);
  - `js/app/lift.js`: a mask group's part of the photo as a picture of its own (Copy to layer, Cut to layer): `liftSelection()` draws the undeveloped photo in tiles at the original's size and crops it, with `liftRecipe()`, `liftHead()` and `watchGroup()` (whether the group changed meanwhile);
    `selectionToLayer()` in `js/ui/layers-panel.js` adds it as a layer
  - `js/app/export-data.js`: export's pixel conversion and metadata writers, pure: `coverPixels()` (the 8-bit rule for a transparent picture), `samples16()` and `widen16()` (16-bit samples from a float or 8-bit frame), `exifTags()`, `exifSegment()`, `pngMeta()` and `withExif()`, which finishes a JPEG, PNG or WebP with its metadata and the sRGB profile (a profile the browser's encoder wrote, as Chromium's does in JPEG and WebP, is kept instead);
    it imports only `APP_NAME`, `exifNum()`, `pngChunk()`, `iccpChunk()` and `SRGB_ICC`, so node tests reach it
  - `js/app/fallback2d.js`: the canvas 2D fallback when WebGL2 is missing: `paintDemo2D()`, `cpuRender()`, `render2D()`, `view2D()`, `small2D()`;
    `render.js` reaches `render2D()` through `hooks.render2D`, since this module imports `render.js`
  - `js/ui/components.js`: the slider and the shared panel pieces: `slider()`, `pslider()`, `seg()`, `ibtn()`, `section()` with `SEC`, `resetKeys()`, `syncModDots()`, and `lumHist`, the histogram its drag overlay reads
  - `js/ui/frames.js`: frames, borders, the date stamp, text and the designed templates: `paintFrame()`, `composeFrame()`, `drawFrameOverlay()`, `TPL`, the Frame pane and the Pro Frame section;
    it reads `hooks.dial` and `hooks.shimmer` from `core/hooks.js`
  - `js/ui/masks.js`: tool switching, the Masks panel, the Crop and geometry panel, the screen/photo coordinates, zoom, the brush stamp and the crop and mask handle hit tests: `setTool()`, `addMask()`, `setCut()` (Make transparent), `buildMasks()`, `buildGeo()`, `fillAutoMasks()` (finds Sky and Subject masks that came without their pixels, from a link, a sidecar or a sample photo's saved edits), `scr2src()`, `setZoom()`, `stamp()`;
    it reads ten names from `core/hooks.js`, such as `hooks.endIntro`
  - `js/ui/layers-panel.js`: image, text and shape layers: `addLayer()`, `selectionToLayer()` (Copy to layer, Cut to layer), `addVectorLayer()`, `setLayerMask()`, `applyLayerPreset()`, `removeLayer()`, the Layers panel `buildLayers()` (its Add image… and Double exposure… menu offers a file or a sample photo) and the layer box on the photo, `layerDown()`, `layerMove()`, `drawLayerBox()`;
  - `js/ui/layer-list.js`: the Layers panel's rows, `buildLayerList()` and `syncLayerList()` (they are made again only when what they say changes): picking a layer or its mask (`pickLayer()`, `pickMask()`), dragging, Alt and the arrows (a live region says where the layer went), renaming;
    it reads five names from `core/hooks.js`, such as `hooks.pickFile`;
    the layer textures, `layerTex()`, `layerSource()` and `sharpLayersAt()` are in `js/app/layer-tex.js`
  - `js/ui/interactions.js`: direct interactions on the photo: the pointer handlers, `drawOverlay()`, hold to compare `wipeStart()`, touch to adjust `targetStart()`, painting light and shadow, the 100% loupe, pan inertia, `lightUp()`, `shimmer()`, `stepFx()`, `drawDirect()` and the steerable looks;
    it reads nine names from `core/hooks.js`, such as `hooks.endIntro`
  - `js/ui/api-key.js`: More > AI provider and key: `PROVIDERS`, `openApiKey()`, a login form a password manager can fill with one entry per provider, `useKey()` for Anthropic, `useProvider()` for the OpenAI-compatible ones (Google Gemini among them, through its OpenAI-compatible endpoint) and `forgetKey()`, which set `S.sample` to a sample held in memory only and `ai.name` to the provider's name;
    each provider's address, model and optional model for quick tasks are kept in `store` as `aiProviders`, and the last provider used as `aiProvider`, the key never;
    the models a provider lists fill drop-downs as soon as a key is entered
  - `js/ui/claude.js`: the in-app Claude panel: the ask bar and its reply line, `askClaude()`, `stateForClaude()`, `renditionBlob()`, `ADJ_DOC` and the `mockSample()` test double;
    `makeTools()` is in `js/ui/tools.js`, and it reads fifteen names from `core/hooks.js`, such as `hooks.hint`
  - `js/ui/tools.js`: the editing tools offered to Claude, shared by the in-app Claude panel and agents through `agentHooks.tools()` in `ui/agent-hooks.js`: `makeTools()` with `vecState()`, `vecFromTool()`, `lineFrom()` and `tweenMask()`;
    a step commits on the photo it began on, before a wait or in its animation's callback, and throws when another photo is open by its end;
    in `ui/` because the tools call the layers panel, `maxCrop()` and `stateForClaude()`;
    it imports only modules
  - `js/ui/vibe.js`: match a vibe: `makeVibe()`, `openVibe()`, the looks you keep and Claude's looks for a photo in the `looks` store, `loadSavedLooks()`, `wireVibeDrop()`;
    it reads eleven names from `core/hooks.js`, such as `hooks.pickFile`
  - `js/ui/templates.js`: templates for posting: `openStory()`, a story of 2 to 4 photos, and `openCarousel()`, a panorama cut into slides, with the layout and slicing helpers;
    it reads `hooks.openDialog`, `hooks.deliver`, `hooks.withPhoto` and `hooks.renderCanvas` from `core/hooks.js`
  - `js/ui/simple.js`: Simple mode: the look strip and its intensity bar, the dial, the five Simple tools, `setMode()`, the sound ticks `sfx()`, and the invitation, the first screen, with `showInvite()` and `hideInvite()`;
    it reads nine names from `core/hooks.js`, such as `hooks.endIntro`
  - `js/ui/actions.js`: Auto and straighten, `runAuto()` and `autoTilt()`;
    the dialogs, `openDialog()`, `closeDialog()`, `openAbout()` and the agent-relay dialog `openRelay()`;
    the share link, `recipeCode()`, `applyCode()` and `openShare()`;
    the export dialog, `EXP`, `openExport()`, `renderCanvas()` and `fmtBytes()`;
    copy and paste of settings by group, `CLIP_DEFAULT`, `groupList()`, `copySettings()`, `mergeGroups()` (the one merge behind Paste and Library Sync), `pasteGroups()` and `pasteSettings()`;
    it reads ten names from `core/hooks.js`, such as `hooks.LV`
  - `js/ui/onboarding.js`: the first thirty seconds and the parts people share: the caption line `cap()`, the "Develop it for me" chips and `developShow()`, the rule engine's edit `fixRecipe()` and `sceneGuess()`, `showTools()`, the three versions `ruleVersions()` and `threeVersions()`, the edit replay `canReplay()` and `exportReplay()`, `subjectLift()`, `blurBackground()`, `autoLevel()`, soft proof `setProof()`, the heal bar, and photo info `fileFacts()`, `openInfo()` and `readoutExtra()`;
    it reads six names from `core/hooks.js`, such as `hooks.applyDevelop`;
    the heal tool's pointer handling and the Q and P keys are in `js/ui/heal.js`, because their listener order matters
  - `js/ui/palette.js`: the command palette and the shortcuts sheet: `commands()`, every action with its key and where it lives, `CMD_EXTRA`, which other sections push their own commands onto (the Masks commands are pushed here, since `refine.js` cannot import this module; the folders, compare and batch commands are in their own modules), `MODK`, `fuzzy()`, `focusSlider()`, `openPalette()`, `openKeys()` and the Ctrl or ⌘ K listener;
    it reads twenty-eight names from `core/hooks.js`, such as `hooks.applyDevelop`
  - `js/ui/photo-menu.js`: reset, delete and paste onto many: `edited()`, `resetEdits()`, `deletePhoto()`, `pasteMany()`, `resetMany()`, and the ⋯ menu `photoMenu()` and `moreBtn()`;
    it reads six names from `core/hooks.js`, such as `hooks.libDeleteDialog`
  - `js/ui/menu.js`: `showMenu()`, which places a menu by its button;
  - `js/ui/library.js`: the library UI: `libLoad()`, `libUnload()`, `libTrimOpen()`, `libOpen()` and `libBoot()`, which reads the library and reopens the last photo;
    callers of `libLoad()` for the same photo share one decode, and `openPhoto()`, behind `libOpen()` and `openImg()`, shows a photo only if it is still the last one asked for (`askFor()` in `js/app/photos.js`);
    `libLeave()`, which takes photos out of view and out of the library, and `libTurn()`, which keeps it and `withPhoto()` from running at the same time;
    `LV`, the grid's view state, `openLibrary()`, `closeLibrary()`, `libVisible()`, `renderLibrary()`, which keeps the tile of each photo still shown and touches only what differs, and the tiles `libTile()`;
    choosing what is selected: `setLibSelecting()`, `libSelAll()`, `libSelNone()`, `libSelInvert()`, `libSelBy()` with `LIB_SEL_BY`, the selection menu, the box dragged over the grid `libMarquee()`, `libSetMeta()` and the keys `libKey()`;
    `renderLibrary()` takes what the filters hide out of the selection, and clears an album or folder filter whose target is gone;
    a key acts on the selection while selecting, otherwise on the photo marked by the pointer or the keyboard's focus, and `libStill()` gives a dialog the photos it was opened for that are still selected;
    it reads `hooks.renderStrip`, `hooks.inFolder`, `hooks.buildFolderSide` and `hooks.renderLibFoot` from `core/hooks.js`
  - `js/ui/library-bar.js`: the selection bar `renderLibFoot()` with `libFootFit()` and `libPop()`, and the dialogs behind it: album, Sync settings (`SYNC_GROUPS`, `applySync()`, `libSyncDialog()`), Match look (`libStats()`, `matchLook()`), Quick develop (`libQuick()`), virtual copy, stack, delete, export as zip and info;
    also `withPhoto()`, which renders any library photo through the full pipeline, and `deliver()`, the one way out for generated files, both used by batch and templates;
    it reads `hooks.SET_MAX` and `hooks.openSet` from `core/hooks.js`
  - `js/ui/cull.js`: compare and survey for culling: `focusSharp()`, `sharpBadges()`, `claudeCull()`, the shared overlay `cmpShell()` and `closeCmp()`, `openCompare()`, which holds the previews on screen and those one arrow key away until it closes, and `openSurvey()`;
    and the one-at-a-time cull, `setCull()`, its bar `syncCullBadge()` and `cullFlash()`;
    it reads `hooks.withPhoto`, `hooks.setSheet` and `hooks.rateCur` from `core/hooks.js`
  - `js/ui/batch.js`: conversational batch editing in the library: `buildLibAsk()`, `openBatch()`, the plan by Claude (`batchPlanClaude()`) or the phrase reader (`batchRules()`), `batchValidate()`, `batchPreview()`, `batchApply()` and the library undo `batchUndo()` with `LIBU`, which finds the batch's own step in each history by its key and leaves a photo edited since as it is; the exported zip's link stays under the ask box;
    it reads twelve names from `core/hooks.js`, such as `hooks.LV`
  - `js/ui/refine.js`: refined masks: the guided filter and band solve in `refineRaster()`, `applyEdge()` feather and shift, `refineSel()`, `placeRefined()`, `addDetected()` for skin, sky and subject, the snapping brush `snapStroke()`, the overlay modes and the edge rows `buildMaskEdge()`;
    it reads `hooks.sourcePixels` and `hooks.showMasksPanel` from `core/hooks.js`
  - `js/ui/panels.js`: the panels: Light, HDR look, Colour, Detail, Lens corrections and Effects in `buildDevelop()`, the tone curve `drawCurve()`, the colour mixer, the grading wheels;
    looks, presets, history and snapshots in `buildLeft()`, with `applyDevelop()`, the preset links `presetCode()` and `importPresetCode()`, `renderPresets()`, `renderHistory()` and `renderSnaps()`;
    and the filmstrip, `stripList()`, `openImg()` and `renderStrip()`;
    it reads `hooks.compareSnap`, `hooks.compareBase`, `hooks.openReference` and `hooks.suggestPresetName` from `core/hooks.js`
  - `js/ui/layout.js`: the tabs and the layout: `LTABS`, `RTABS`, `MTABS`, `buildTabs()`, the phone's Tools tab (the tools of `#g-tools`, which is hidden there), its bottom sheet `setDrawer()`, `setRightTab()`, `setMobileTab()`, `cropTab()`, `layout()`, and the two readers of the tab state, `rtabIs()` and `showMasksPanel()`;
    it imports only modules, `panels.js` among them
  - `js/core/region.js`: edge-aware region growing: `geodesic()` and `growRegion()`;
    it reads `hooks.sourcePixels` from `core/hooks.js`
  - `js/core/steps.js`: `addStep()`, the rule for adding a history step, which `pushStep()` uses, and `stepState()`, whether a photo is still at a given step, which Undo batch uses;
    no imports
  - `js/core/tool-args.js`: `checkArgs()`, which holds what an agent sends to a tool to that tool's `inputSchema` (every tool of `makeTools()` goes through it), `numberArg()`, `curvePoints()` and `cropRect()`;
    no imports
  - `js/core/frame-layout.js`: where a frame puts the photo and how large its paper is, `frameLayout()`, and `fitFramed()`, the largest size a photo is exported at so that its paper still fits on a canvas;
    no imports
  - `js/core/outline.js`: the geometry of the selection tools: `toPhoto()`, `combine()`, `moveRegion()`, `simplify()`, `inRegion()` and `traceEdges()` (see [The selection](#the-selection));
    imports `clamp` and constants only
  - `js/app/selection.js`: the open photo's selection and its own undo list: `setRegion()`, `undoRegion()`, `dropRegion()`
  - `js/ui/status.js`: the status line along the bottom of the window (Pro, with a mouse): what a click, a drag and each held key do with the tool in hand;
  - `js/ui/selection.js`: the selection tools' pointer handling, the options bar (there while something is selected, or a selection tool is on), `drawSelection()` (the marching edge), and the commands and keys;
    `ui/masks.js` and `ui/layers-panel.js` reach it through `core/hooks.js`
  - `js/core/curve-edit.js`: the tone curve's point editing without the DOM: `insertPoint()`, `movePoint()`, `parseLevel()`;
    imports `clamp` only
  - `js/core/look-transfer.js`: `lookTransfer()`: a reference photo's grade as a recipe;
    it imports only modules
  - `js/ui/assist.js`: Claude where a human editor wants a second pair of eyes: the guarded call `claudeJSON()` and `clMsg()`, select by description and tap an object (`selectByDescription()`, `objectAt()`, `placeGrown()`), look from a reference, critique cards, culling, alt text, preset names, Claude looks, point and say (`armPoint()`) and the idle suggestion (`ghostArm()`);
    it imports only modules
  - `js/ui/set.js`: edit a set: five to ten photos balanced to sit together as one carousel;
    `openSet()`, `setPlanRule()`, `setPlanClaude()`, `setSheet()`, `setAccept()`, `setExport()`, `SET_MAX`;
    it imports only modules
  - `js/app/folders.js`: the Pro folders, logic: link a folder by live handle, `<input webkitdirectory>` or drop (`linkHandle()`, `linkFiles()`, `linkDropped()`), list it, the records in IndexedDB (`syncRoot()`, `saveRoot()`, `loadFolders()`), originals, thumbnails and sidecar files (`libOriginal()`, `folderFile()`, `readSidecars()`, `sidecarQueue()`, `sidecarsResume()`), the photos folders that `serve.mjs` shares (`linkServer()`: a root per folder, told apart by its path, of which only the one shared now is read), and `dropImages()`, which takes photos out of the library with what is stored for them;
    a snapshot is matched to a linked folder by its photos (`rootHits()`: at least half of them, by path and by the size kept in `lib.fsrc.size`), a live folder by its handle (`liveRootOf()`);
    the scans of one folder run one after the other (`inTurn()`), a listing that fails is not synced (`listRoot()`), and a scan stops once its folder is unlinked;
    it reads ten names from `core/hooks.js`, such as `hooks.toast`
  - `js/ui/folders.js`: the folders sidebar in the library (`buildFolderSide()`, `syncFolders()`, `inFolder()`), the Sidecars button (on, paused, retry) and the Sidecars and Unlink dialogs;
    it imports only modules
  - `js/ui/keyboard.js`: the keyboard: the one `keydown`, `keyup` and `blur` listener set, the side panels hidden with Ctrl/⌘ + .
    (Shift: the filmstrip too) (`setPanels()`), before/after, split and clipping (`setBefore()`, `setSplit()`, `setClip()`), `stepPhoto()`, `rateCur()` and the pan-by-H readers `hPanNote()` and `hHeld()`;
    it reads `hooks.setScope` from `core/hooks.js`
  - `js/app/layer-tex.js`: the textures of the image and vector layers: `layerTex()`, the `layerTexes` cache, `layerSource()`, `layerSee()` (the part of a cut piece that shows, inside its clear margin), `trimLayerTex()`, `sharpLayersAt()` and `layersReady()`;
    it imports only modules
  - `js/wiring.js`: fills `core/hooks.js` once with every slot, so `main.js` imports it first: the hooks are filled before `pwa.js`, the agent script and boot run;
    its imports keep the old evaluation order on purpose, because modules register listeners when they run
  - `js/ui/toast.js`: `toast()` and `busy()`;
    no imports
  - `js/ui/view.js`: the view loop `frame()`, `drawView()` and `runThumbJob()`, the scopes `updateScope()`, `scopeFresh()`, `readoutAt()` and `setScope()`, the before/after comparisons `compareSnap()` and `compareBase()`, and the starting state: `state.P`, the instant-mode flags and `REDUCE_MOTION0`
  - `js/ui/intro.js`: the hint line `hint()` and `openedHint()`, and the intro wipe `startIntro()`, `stepIntro()` and `endIntro()`
  - `js/ui/svg-size.js`: `svgSizeDialog()`, which asks what size to open an SVG at
  - `js/ui/heal.js`: the heal tool: its pointer handling, `drawExtra()` and the Q and P keys;
    `wiring.js` imports it last because listener order matters
  - `tests/in-page/test-hooks.mjs`: not shipped;
    `app` and `agentHooks`, the hooks the tests read;
    no page imports it: `tests/hooks.mjs` imports it into each test page and puts them on `window.__app` and `window.__vignetteAgent` there, so the shipped page has no `window` globals of its own
  - `js/core/hooks.js`: `hooks`: one named slot for each name a module needs but cannot import, because the import would make a cycle or a lower layer would reach up into `app/` or `ui/`;
    a module calls `hooks.toast()` and so on, `fillHooks()` in `js/wiring.js` fills every slot once, and reading a slot before then throws with its name;
    when a new edge would make a cycle, add a slot here and fill it in `wiring.js`
  - `js/core/agent-links.js`: `agentLinks`: what the agent script tells the page, the relay's controls, the tool names and the WebMCP support it found
  - `js/core/ai.js`: `ai.name` and `AI()`: the name the page shows for the AI that answers, Claude unless a provider from More > AI provider and key is in use;
    user-facing text calls `AI()` when it is shown, and so do the History labels of the in-app panel's edits ("Gemini: …");
    an agent's edits stay "Claude: …"
  - `js/core/openai-sample.js`: `openaiSample()`: the same `sample` shape over an OpenAI-compatible Chat Completions API, with streamed tool calls (Gemini's thought signatures go back with each call), and `listModels()`, which checks the address and key and offers only models that can chat (and, where the list says, read images and call tools);
    it imports only `parseJSON` from `api-sample.js`
  - `js/core/api-sample.js`: `apiSample()`: the `sample` capability over the Claude Messages API with a key the person brings, the same shape as the host's `window.claude` one and `mockSample()`: streamed turns, the tool-use loop, `json()`, `limits()`, the host's error codes, and `checkKey()` and `parseJSON()`;
    it imports nothing
  - `js/core/demo.js`: the built-in photographs
  - `js/core/state.js`: `store`, `S`, `LIB`, `RAW`, `FMT`, `__last`, `curPhoto()` (`S.cur` for code that runs only with a photo open; it throws when none is), `dlgBox()` (the box of the dialog just opened), and `state`: the bindings that get replaced, such as the recipe `state.P`, `state.lutKey` and `state.uploaded`;
    always read them through `state`, never keep a copy
  - `js/core/model.js`: the recipe, looks, colour maths, geometry, curves, image statistics, automatic masks and share links;
    it reads `hooks.E`, `hooks.GL`, `hooks.layerTex` and `hooks.screenFor` from `core/hooks.js`
  - `js/core/analysis.js`: picture analysis on the 320 px proxy: the sky mask, horizon, heal sources and EXIF
- The editing tools (shared by the in-app Claude panel and agents) are in `makeTools()` in `js/ui/tools.js`.
- `agent/vignette-webmcp.js` (a module, imported by `main.js` after the editor's modules) registers those tools over WebMCP, taking the editor's hooks from `js/ui/agent-hooks.js` (`agentHooks`: the tools, the current photo, open, stack, add a layer, preview, render, instant mode, and two frame readers for tests; the tests read the same object through `tests/hooks.mjs`), plus the file tools `list_photos`, `open_photo`, `add_layer`, `stack_photos`, `get_preview`, `export_photo`.
  The tools switch on when the page is served from localhost;
  anywhere else, when the deployment names its relay in `relay.json` (every visitor's tab then gets a private session, no setup), once a relay is set by hand under More > Agent relay, or in a browser with WebMCP built in (`document.modelContext`, or `navigator.modelContext` in older builds such as Opera with its WebMCP flag).
  They go on both objects, through the polyfill, which also keeps them visible to extensions such as Claude in Chrome.
- `serve.mjs` local server (no dependencies, `--help` for flags).
  It puts the checked-out commit in `index.html`'s `<meta name="commit">` as it serves the page, and `render.yaml`'s build does the same with `RENDER_GIT_COMMIT`; `openAbout()` shows it.
  An upload to `POST /api/exports` (at most 1 GiB) is streamed to a hidden temporary file in the exports folder, then put under its name without overwriting anything.
  The name keeps letters, marks and digits of any script, its stem cut at 120 characters and 240 bytes; temporary files an hour old or more, left by a stopped server, are removed at start-up.
- `relay/server.mjs` the hosted relay (own `package.json`: `@modelcontextprotocol/sdk` and `ws`): sessions, pairing codes, forwarding.
  `relay/oauth.mjs` its OAuth 2.1 server (metadata, dynamic client registration, PKCE, signed stateless tokens).
  The page side is in `agent/vignette-webmcp.js` (its protocol is described there; it reads `relay.json` and keeps its session secret in `lumens.relaySession`); the Agent relay dialog is `openRelay()` in `js/ui/actions.js` and keeps a hand-set `{ url, token }` in localStorage (`lumens.agentRelay`).
- `jsconfig.json`, `jsconfig.workers.json` (the module workers, with the worker's types) and `types/` the type check (`npm run typecheck`, `tests/typecheck.mjs`), which reads the JSDoc and is not shipped:
  TypeScript checks every `.js` file under `js/` and `agent/` except one marked `// @ts-nocheck`, which must be listed in `tests/ts-nocheck.txt` (empty now), with `strictNullChecks` on.
  The shared shapes are typed where they are made:
  `Closed<T>` in `js/core/util.js` (an object literal's type, closed, so an unknown property is an error),
  `S` and `state` in `js/core/state.js` (with `SLater`, the properties of `S` set elsewhere, and `State`, the type of `state`; `S.cur` may be null),
  `Recipe` and `Look` in `js/core/model.js`,
  `Photo` (the photo record, `makeImage()`) in `js/app/photos.js`,
  `LIB` (with `LibLater`, the library window's elements: `el` is undefined until the window is first opened, the elements made with it are typed as present) in `js/core/state.js`,
  `FolderRoot` (a linked folder, `FOLD.roots`) in `js/app/folders.js`,
  `LV` in `js/ui/library.js`,
  and the hooks, typed as the object `js/wiring.js` fills them with (`Hooks`).
- `render.yaml` Render Blueprint: the editor as a static site and the relay as a web service.
- `js/srgb-icc.js` `SRGB_ICC`, the sRGB profile (ICC v2, 968 bytes, built from the published primaries and curve) that every exported picture and stacked TIFF carries; no imports.
- `js/zlib-stored.js` `stored()`, zlib without compression, for the 16-bit PNG and TIFF writers where `CompressionStream` is missing or fails; no imports.
- `js/stack.js` multi-shot stacking (align, merge, write a 16-bit TIFF; a module exporting `VignetteStack`), run in the module worker `js/stack-worker.js`, or imported on the page when workers are unavailable; `stackPhotos()` in `js/app/stacking.js` decodes the originals and opens the result.
- `js/layers.js` image layers (blend modes, placement, presets, the GPU pass; a module exporting `VL`, with no imports).
  A layer's mask is one of the photo's masks marked `layer: id`; the layer pass runs right after the geometry pass, so develop applies to the composite and Before stays the photo.
  Originals live in the library blob store under `layer:` keys.
  A layer's mask stays where it is on the photo when the layer moves.
  The panel lists the layers with the blend mode Behind under the photo (`VL.stack()`), and moving one there or back changes its blend mode and their order (`VL.restack()`); the Background and Develop rows are the panel's only, never in `P.layers`.
  The Background's own settings are `P.bg` (`null` until it is unlocked, with `lock` once it is locked again; `VL.photo()` validates them): `FS_CUT` applies its tone, past white for a float source, and its opacity to the framed photo before the layers.
  The last layer pass blackens what a hidden photo leaves (`uBare`), so that no blur or glow brings it back.
  A piece copied or cut out of the photo (`piece: true`) therefore has the selection in its own alpha, as a cropped PNG, and no mask.
  It is drawn by `E.lift()`: `FS_GEOM` over the whole photo, with the lens correction centred on the crop (`frameOverPhoto()` in `js/core/model.js`), then `FS_CUT`, which leaves only the group marked 2.
  `VL.pieceAt()` gives its placement, `addLayer()` puts it right above the photo, under the other layers, and `sharpLayersAt()` decodes it at an export's full size.
  A transparent layer's texture holds colours times alpha (`E.premul()`), which the layer shader divides out after filtering, so its edge takes no dark rim from the clear pixels beside it.
  Text and shape layers (`kind: 'text'` or `'shape'`) carry their drawing instead of a picture: `VL.draw()` draws them on a 2-D canvas into a texture at the resolution they cover (`vecTexAt()` in `js/app/layer-tex.js`, cached by `VL.vecKey()`), and `sharpLayersAt()` draws them again at an export's size, so they stay sharp.
  While one is dragged or typed, the view alone draws a smaller draft (`vecEditing()`), and the full one when the changes pause.
  A text layer's `scale` is its type size (one em as a fraction of the photo height).
  Agents add them with `add_text_layer` and `add_shape_layer` and change them with `update_layer`.
  The frame's own text (`P.text`, Frame tab) is separate and stays on top.
- `js/superres.js` multi-frame super-resolution (Wronski et al. 2019 via the IPOL 2023 code, MIT):
  `Job.superres()` on top of `js/stack.js`'s alignment (a module that imports `js/stack.js` and adds to its `Job`), with per-tile refinement, robustness and kernel accumulation in WebGL2 (`srGPU`) or JavaScript (`accumulateCPU`, `robustBand`);
  keep the two paths' arithmetic the same (`test:superres-e2e` compares them).
  Run by the same worker when `scale` is 1.5 or 2.
  `stackPhotos()` keeps the base shot (PNG in the `blobs` store under `<dbid>.base`, described by `img.lib.base`); `compareBase()` shows it, enlarged by `bicubicUp()`, left of the split.
- `js/formats.js` decodes TIFF and HEIF/HEIC (a module exporting `VignetteFormats`, run in the module worker `js/formats-worker.js`, or imported on the page when workers are unavailable).
  The vendored decoders are classic scripts: on the page they load with a `<script>` tag, in the worker (which has no `importScripts`) they are fetched and run in global scope with an indirect `eval`.
  `decodeOriginal()` in `js/app/formats.js` is the one entry point for every original.
  SVG is drawn there by the browser (`decodeSvg()`, through an image element) at whatever size is asked; an SVG photo's size is its `origW`/`origH` (`svgOpts()`), and `sharpLayersAt()` draws SVG layers (and text and shape layers) again at an export's size.
  A transparent original is edited matted on black with its alpha in its own texture (`splitAlpha()`, `img.alphaTex`):
  `FS_GEOM` writes it to the alpha of the framed photo, the layer pass adds layers to it (`p.cov`; the blend mode Behind puts a layer under the picture), `FS_VIEW` draws grey checks under it and `applyCov()` (8-bit, through `coverPixels()`) and `samples16()` (16-bit) in `js/app/export-data.js` un-matte exports (PNG, WebP, TIFF) or put them on white.
  A mask group can make the photo transparent as well (Make transparent: `cut` on the group's first mask; `isCut()`, `cutsOut()` and `isClear()` in `js/core/model.js`).
  `FS_CUT` takes the group's weight out of that alpha before the layers, and leaves the colours whole until the finish pass mats them, so layers, blurs and the develop leave no rim along the cut.
  `E.render()` records on the pipe whether its frame is transparent (`p.clear`, and `p.clearB` for Before); every reader goes by that, never by `img.alphaTex`.
  A Sky or Subject mask that cuts, with its edge feather at 0, is refined against the photo (`cutEdge()` in `js/ui/masks.js`).
  A TIFF takes its alpha from the first extra sample marked associated or unassociated; its float source has an alpha plane of its own from the decoder.
  A HEIF that libheif decodes keeps its alpha too: `F.binRGBA()` weights the binning by it, and divides premultiplied colours by it.
  The library keeps a transparent photo's small original (`thumb0`) as WebP with its alpha (`thumb0Of()`), so an unopened tile shows checks too.
- `manifest.webmanifest`, `icons/`, `sw.js`, `js/pwa.js` make the editor an installable app that works offline.
  `sw.js` precaches every shipped file (its `PRECACHE` list: add a file there when you add one to `css/`, `js/`, `agent/`, `lib/`, `samples/` or `icons/`; `test:pwa` fails when one is missing) and serves network first, so a deploy shows on the next load and the cache is used only when the network fails or takes over 4 s.
  It never handles other origins (the relay), `api/`, `photos/` or `relay.json`.
  `js/pwa.js` registers it (not in automated browsers unless the URL has `?sw=1`; `?sw=0` turns it off) and offers Install app in the More menu.
  Type is self-hosted in `lib/fonts/` (no Google Fonts request).
  Offline, the agent relay waits for the `online` event instead of retrying.
  `render.yaml` copies the extra files.
- `lib/` vendored, unmodified: `flashraw/` (RAW decoder), `utif/` (UTIF.js 3.1.0 and pako, TIFF), `libheif/` (libheif-js 1.23.7, HEIF/HEIC, LGPL-3.0) and `webmcp/` (`@mcp-b/global` and `@mcp-b/webmcp-local-relay` at 7.0.0).
  Each has a `VERSIONS.txt`.
  Keep the relay CLI in `package.json` on the same version as `lib/webmcp/`.
- `samples/` sample photos, loaded by URL, so the page must be served, not opened as a file.

## Layering

Each module imports only from its own layer or one below, and the static imports form no cycle; `test:imports` checks both.

```
main.js, wiring.js (boot, wire)
  └ ui/            panels, tools, interactions, dialogs, Claude panel
      └ app/       export, library, history, render scheduling
          └ core/  state, model (recipe, looks), analysis
              └ gpu/  shaders, engine
```

`gpu/` may also import the leaf modules `core/constants.js` and `core/util.js`.
A module that needs a name from a layer above it, or whose import would close a cycle, reads it through `core/hooks.js`: add a slot there rather than a `window` global.

## Library storage

`libStart()` in `js/app/library.js` opens the database, and `libRead()` in `js/ui/library.js` reads it into the page.
A database that is blocked by an older tab, slow or cannot be opened leaves `LIB.db` null and the reason in `LIB.shut`; one that opens late is read then, and the photos added meanwhile are stored in it.
The connection closes on `versionchange`, after the waiting saves have begun, and is opened again when it is lost.
A database deleted while the page is open (site data cleared) is told by its random id (`meta:id` in `blobs`): the page then says so and writes nothing into a new one, so nothing the person cleared comes back.
Records that cannot be read set `LIB.unread`: the Library says so, and no folder is scanned, since that would add its photos a second time.

`dbPut()` keeps each value in memory (`LIB.memRecs` and so on) until it is on disk, and `dbGet()` reads that first.
A write that fails is listed in `LIB.failed` with its reason, `LIB.note` says what is wrong, and `libRetry()` writes it again: after a deletion, after a later save that succeeds, when the page comes back into view, and on a timer that backs off from 5 seconds to 5 minutes.
A photo's record waits until its original is stored, so a photo never comes back without one.
Each record holds the time it was written (`at`), so that a retry leaves a record alone that another tab has changed or deleted since.
`libFlush()` starts every waiting save when the page is hidden or about to close (`beforeunload`, as Firefox breaks off the later events of a closing tab), before the event is over, so `recOf()` must stay synchronous.

`dbDropPhotos()` deletes photos' records, histories and base photos in one transaction; when it fails, they are tried again while the page is open, and the person is told that they may be back.
The copy from the old database (`safelight-library`) is marked as due by a key in `blobs` (`meta:migrate`), which is deleted in the transaction that makes the copy; `libMigrated` in localStorage keeps it from being made again after the library was deleted.
The browser is asked to keep the library (`navigator.storage.persist()`) once, after the first photo is added.

## Drawn selections

A mask of type `area` is a list of closed outlines (`parts`), points in the 0..1 source coordinates that the other masks use, combined in order by add, subtract and intersect.
It is what a [selection](#the-selection) becomes; the design is in [selections-and-layers.md](selections-and-layers.md).

- It has no pixels at rest, and is not in the 768 × 768 mask texture.
  `E.areas()` draws it for each frame or export tile, one texel for each pixel, so its edge is as sharp in a full-size export as in the view.
- Turning, straightening and correcting perspective keep straight lines straight, so `placeOutline()` moves the points into the frame, and the shaders (mask type 6 in `maskW()`) read the drawing at `vUv`, not at the source position.
- `drawOutlines()` works out the share of each texel that is inside, on the CPU.
  A 2D canvas rounds a long edge by where the canvas begins, which moved outlines by a sixth of a pixel where two tiles met.
- It goes down the drawing once for all shapes together, and only the edges that bound the result count.
  So the time hardly depends on how many shapes there are, and shapes that share an edge leave no line.
- Its work has a limit, shared by the selections of a frame: outlines no person draws, such as those of a hostile link, are drawn coarser past it instead of holding the page up.
- The feather is a distance on the photo, in thousandths of its long edge, so it is the same in every crop, turn, perspective, tile and piece cut to a layer.
  `areaPlan()` picks the part of the photo the frame shows; the outlines are drawn and blurred there, flat, and the last pass of the blur reads it through the frame's matrix.
- That drawing is made coarser when the feather is wide, or when it would pass the largest texture.
  Its texels lie on a grid counted from the photo's corner, so export tiles share them.
- Each pipe keeps the drawings of its own frame (`p.area`) until the outlines, the feather or the framing change.
  It knows the outlines by identity: replace `parts` to edit them, never change them in place.
- Recipes store an outline as one short text, each point as its distance from the one before in 1/100,000 of the photo (`recipeDiff()`).
  All of a recipe's drawn selections together have at most 16,000 points (`AREA_ALL_PTS`); a group past that is dropped whole when the recipe is read, and is not pasted.
- A share link leaves out drawn selections once they have more than 400 points in all, each with its whole group; sidecars and the Library keep them all.
- A sample photo's edits are kept in localStorage; `persist()` says so when it is full.

## The selection

The selection tools (Pro mode, WebGL2) draw one temporary selection on the open photo, `S.region`: `{ parts, invert, feather }`, the fields of an `area` mask.
It is outside the recipe, so it changes no picture and adds no History step; another photo, Simple mode or a reload drops it.

- It is replaced, never changed in place, as `parts` is.
- `js/app/selection.js` keeps its own list of changes since the last History step.
  `undo()` and `redo()` take from that list first, and `commit()` and `goHist()` empty it.
- A shape is drawn in the view and taken to the photo by `toPhoto()`, which cuts it off at the photo's edges before dividing by the perspective: a drag far outside the frame can reach past the horizon.
- An inverted selection is everything but its parts, so what is added to it is subtracted from them (`combine()`).
  Intersecting one that was intersected before it was inverted cannot be written as a list of parts, and is refused with a message.
- The marching edge is traced round what `drawOutlines()` fills at the view's size, so overlapping shapes show one edge.
  It is made again only when the selection or the view changes, and stands still in instant mode and with reduced motion.
  Its animation redraws the overlay canvas only (`drawOver()` in `js/ui/view.js`), and rests while the photo is covered.
- Adjust and Erase add an `area` mask; Copy to layer hands the selection to `selectionToLayer()` with no mask in the recipe, and Cut to layer adds one that makes the photo transparent.

## Mask pixels at rest

A mask's pixels are 768 × 768 bytes (590 KB), and a photo can hold several, in its recipe, its snapshots and each step of its history.

- In an open photo a mask's `raster` and `base` are `Uint8Array`s.
  In a photo that is not open, and in its record, they are the same bytes deflated, as a `Blob`, which stays on disk until it is read.
- Copying, saving, comparing by signature and counting changes work on either form, so a mask that was never inflated is stored again as it was.
- Whatever draws, paints or compares pixels needs the arrays.
  `libLoad()` and `histReady()` wait for them (`wakePhoto()`), and they stay arrays while the photo is open or its history is in memory; `libCanvas()` draws an unopened photo from a copy (`drawableP()`).
- A stroke paints on its array in place, and a save can come in the middle of it: whatever writes into a mask's array must call `repainted()`, or the half-painted mask would be stored for good.
- `recOf()` does not wait, so that a hidden page can save at once: a mask not deflated yet is stored as it is, and `packRecord()` replaces it in the record a moment later.
  It changes only those pixels, so it is no edit and writes over nothing stored meanwhile.
- Records from before this are made small one at a time on a quiet page, a quarter of a minute after the start.
- Damaged pixels (they were read, but do not inflate to a mask) leave that mask empty, with a message; the photo and its other masks open as usual.
- Pixels that could not be read, which may be a passing fault, are never replaced by an empty mask.
  They are taken from the photo's record read afresh; if that fails too, the photo is not opened, with a message, and keeps its `Blob`s, so a save stores what was there.
- The same goes for a stored history: until it can be read, `histReady()` gives false, new steps stay in memory and the stored ones are not written over.
- A browser without `CompressionStream` stores the arrays.

## Sidecar files

A photo of a linked folder can have a sidecar next to it (`photo.jpg.vignette.json`) with its recipe, rating, flag and label, which another computer that links the folder reads back.
`js/app/folders.js` reads them in every linked folder and writes them only in a live one with Sidecars on; virtual copies are neither read nor written.

- The newer edits win.
  The file's `saved` is when they were made, not when they were written.
- The photo's record keeps `changed` (when its recipe, rating, flag or label last changed here, or the time of the sidecar they came from) and `side` (the file's date and size as last read or written, and its time).
  `libSave()` in `js/app/library.js` finds a change by a signature of those four, so a redrawn thumbnail or a rescan is not one.
- A scan reads a sidecar only if its date or size differs from `side`.
  A newer one is taken, with its recipe as a "From sidecar" step in the photo's history; an older one is left, and written over if there are edits here to write.
- A write looks at the file first and follows the same rule, so newer edits from another computer are taken and not written over.
- An open photo is never touched: its newer sidecar waits until the photo is closed, and is not written over meanwhile unless the photo is edited later still.
- A sidecar cannot carry brush masks or picture layers.
  If its recipe differs from the photo's only in those, the photo keeps them; otherwise they go, and Undo brings them back.
- A `saved` that is missing, or more than a day ahead, counts as the file's own date.
  An edit made on top of a sidecar is always timed later than it, even if that computer's clock is ahead.
- A record from before these times were kept, with edits in it, is marked `legacy`: it keeps its edits, and a sidecar that says something else is left as it is until the next change here.
- A file that is damaged or over 16 MB is skipped, with one message per scan, and only a change made here after its date writes over it.
- After a reload the browser usually asks again before a page may write: sidecars are then paused, the button says so, and one click asks and writes what changed meanwhile.
  A failed write is said once per folder, and the photo stays to be written.
