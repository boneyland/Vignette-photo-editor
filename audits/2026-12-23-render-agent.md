# Audit 2026-12-23: render, agent (bugs, security, performance, test gaps, structure)
Commit: 0f4afa9 · Agents: 2 (session's model, Opus 5.6, for both areas) · Time: about 9 minutes of agent time (5 and 4 minutes, side by side) · Findings: 2/12/26 · Dropped on checking: 0 (0 moved; 1 narrowed; 0 duplicates merged)

## Summary
First audit of both areas.
The render pipeline is careful about freeing what it makes, and the agent tools refuse most bad input; no security hole was found in either.
Two high findings give wrong output now, and both were reproduced: after any RAW or 16-bit TIFF, brush strokes go missing and some transparent photos turn invisible; and a full-size export of a large JPEG cleans a block grid that is not there.
The restore after a lost graphics context leaves transparent, RAW and compared photos wrong.
On the agent side, a step can commit to a photo opened meanwhile, some steps hang in a background tab, and a temporary refusal by the relay cuts the agent off until a reload.

Hot spots (last 300 commits): `js/ui/actions.js` 27 (all sections), `agent/vignette-webmcp.js` 24, `js/ui/tools.js` 13, `js/app/render.js` 12, `js/gpu/engine.js` 9, `js/ui/view.js` 8, `js/ui/agent-hooks.js` 8.

## Fix plan
Done: every item below is merged.
Each item is one branch and one pull request against main, reviewed and squash-merged by the maintainer once CI passes, in this order.
Line numbers are at commit 0f4afa9; if they have moved, find the code by the quoted evidence.
Tick an item, with its PR number, in a commit on that PR's own branch.

- [x] 1. **Uploads after a RAW or 16-bit TIFF**: the pixel alignment put back to 1, with a test that paints and opens an odd-width transparent picture after one (covers H1) · branch `fix/render-upload-alignment` · PR: #160
- [x] 2. **Source clean-ups at the size of their source**: block size and halo scale from the picture being cleaned, stripes with two targets, a failed clean-up reported by the export (covers H2, M6, L2) · branch `fix/render-source-cleanup` · PR: #161
- [x] 3. **Agent steps stay on their photo and finish in a hidden tab** (covers M7, M8, M9, L12, part of L26) · branch `fix/agent-steps` · PR: #162
- [x] 4. **The page side of the relay**: retry after a temporary refusal, drop queued calls when the connection ends, a Reconnect for a tab that was taken over (covers M10, M11, L19, L20, L21, L22, L23) · branch `fix/agent-relay-connection` · PR: #163
- [x] 5. **Restore after a lost context**: alpha, float sources, all four pipes, and an error that clears the overlay (covers M1, M2, M3, L4) · branch `fix/render-context-restore` · PR: #165
- [x] 6. **Comparisons**: the snapshot side drawn again when its clean-up or layers arrive, Before without WebGL2, the waveform (covers M4, M5, L3, L5) · branch `fix/render-compare` · PR: #166
- [x] 7. **Agent tools for the core edits that have none**, starting with undo, redo, reset, rotate, flip and free crop, and strict arguments (covers L9, L10, L24, L25 and part of M12) · branch `feature/agent-core-edits` · PR: #167

Item 7 did undo, redo, reset, rotate, flip and free crop; the rest of M12 is in [docs/missing-features.md](../docs/missing-features.md).
The rest can ride along with a branch that touches the same code, or wait for the next audit.

## Leads from PR reviews
| PR | Claim (Gemini) | Location | Outcome | Agent found it on its own |
| --- | --- | --- | --- | --- |
| #152 | `E.lift()` blocks on `readPixels` | `js/gpu/engine.js` 1261 | Not a defect: tiles are 1536 px plus a margin, and `lift.js` yields between them; related waste is L7 | yes |
| #152 | An early error leaves targets behind | `js/app/lift.js` 62 | Not a defect: all are freed in `finally` | yes |
| #151 | Dividing by an alpha near 0 | `js/gpu/shaders.js` 456 | Not a defect: guarded and clamped | yes |
| #151 | Pyramid index with `p.D` empty | `js/gpu/engine.js` 509 | Not a defect: `ensure()` always makes one level | yes |
| #147 | `freeTex` called twice | `js/app/export.js` 235 | Not a defect: shared textures go through a `Set` | no |
| #137 | Very faint pixels now processed | `js/gpu/shaders.js` | Not a defect: weighted by their coverage at output | yes |
| #137 | White hard-coded in `cpuFlat` | `js/app/fallback2d.js` 179 | Not a defect for its JPEG callers | no |
| #120 | A settler that throws, or lingers | `js/app/render.js` 541 | Not a defect: each takes itself off the list before it lands | no |
| #110 | `FLOAT` read from `RGBA16F` | `js/gpu/engine.js` 1293 | Not a defect: allowed, and an error is thrown | yes |
| #110 | Half-float fallback loses precision silently | `js/app/export.js` 489 | Fixed: the export reports 8, 16 or 11 bits | yes |
| #110 | `bit_depth` as text, or missing for a TIFF | `agent/vignette-webmcp.js` 363 | Fixed | n/a |
| #107 | Binding restored on another unit | `js/gpu/engine.js` 141 | Not a defect: the active unit does not change in between | yes |
| #88 | Look not found | `js/core/model.js` 1239 | Not a defect: falls back to the first look | no |
| #148 | A preset applied without its mask | `js/ui/tools.js` 769 | By design, with a note; the note beside it is wrong (L11) | n/a |
| #72 | The first tool list is cached | `agent/vignette-webmcp.js` 726 | Not a defect: the list is built once per page | n/a |
| #56 | A hook called before it is bound | `js/ui/agent-hooks.js` | Not a defect: static imports, filled first by `js/wiring.js` | n/a |
| #55 | Empty colours skip the check | `js/ui/tools.js` 63 | Not a defect: they mean "no colour" | n/a |
| #55 | `update_layer` index | `js/ui/tools.js` 757 | Confirmed (L9) | yes |
| #67 | `window.__app` in production | | No longer applies: only the tests set it | n/a |

Misses: none.

## Findings
The session read the code behind every high and medium finding.
H1, H2, M1, M2, M7, M8 and M9 were also reproduced in headless Chromium (ungoogled-chromium, one run, small pictures); M3 to M6 and M10 to M12 are read from the code only.
The lows are the agents', and were not all checked: L9 to L11, L15, L16 and L18 match the source.

### High

**H1. Opening a RAW or 16-bit TIFF breaks later one-byte uploads.** [js/gpu/engine.js:298](../js/gpu/engine.js#L298) (`sourceFromRaw`)

- `gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)` is never put back to the 1 that `init()` sets, so WebGL refuses any R8 upload whose width is not a multiple of 4.
- Reproduced: after a 100 x 70 16-bit TIFF, a brush stroke on another photo gave GL error 1282, and 2.9% of the view differed from what the mask holds; before the TIFF, 0%.
- Reproduced: a half-transparent PNG 401 px wide exported with a mean alpha of 127.5 before the TIFF and 0 after it, so the photo is invisible.
- Dehaze on a photo whose map has such a width keeps the previous photo's map (read, not reproduced).
- The brush mask is right in the recipe but wrong on screen and in an export, until something uploads it whole, such as a photo switch.
- Fix: set the alignment back to 1.
- No test paints, or opens a transparent picture of odd width, after a float source.

**H2. JPEG clean-up uses the working copy's block size on the full-size original.** [js/app/render.js:326](../js/app/render.js#L326) (`deblockSrc`), called with the original from [js/app/export.js:166](../js/app/export.js#L166) and [js/app/lift.js:29](../js/app/lift.js#L29)

- `const B = (8 * img.w) / (img.origW || img.w)` keeps the working copy's `img.w` while `src` is the original.
- Reproduced with 8 px blocks 5 levels apart in a 4800 px picture: the export passes B = 6.83, and the step at block edges goes from 5 to 4.56. With B = 8 it goes to 0.59.
- The halo slider's scale is wrong in the same way, and past twice the working size the clean-up is skipped.
- Trigger: JPEG artefacts or Halos above 0 on a photo over 4096 px (3072 on touch devices), exported at full size, or Copy to layer. Auto can set the first.
- Fix: work out B from the width of the source being cleaned.

### Medium

**M1. A transparent photo renders wrong after a lost context.** [js/main.js:301](../js/main.js#L301) (`E.onrestored`)

- The handler makes `img.src` again but not `img.alphaTex`, which belongs to the dead context.
- Reproduced: mean alpha of an exported PNG 127.5 before, 77 after.
- Trigger: a GPU reset, driver update or sleep with a transparent PNG, SVG, TIFF or HEIC open.

**M2. A RAW or 16-bit TIFF drops to 8 bits after a lost context.** [js/main.js:309](../js/main.js#L309)

- It is made again from its 8-bit bitmap with `E.sourceFrom`, so highlights above white are gone, with no message.
- Reproduced: the source is float before and not after.
- An export larger than the working copy decodes the original again and is not affected.

**M3. Compare and the look scrub keep targets of the dead context.** [js/main.js:288](../js/main.js#L288)

- The handler clears `mainPipe` and `thumbPipe` only; `pipeB`, `snapPipe`, `state.snapKey` and `S.baseCmp` stay.
- Trigger: a lost context while comparing a snapshot, or a look scrub after one at the same size.

**M4. A compared snapshot is not drawn again when its clean-up or layers arrive.** [js/app/render.js:511](../js/app/render.js#L511)

- The key is the photo, size, scale, crop mode, snapshot and geometry; the worker's result and a layer's texture only call `invalidate(0)`.
- Trigger: compare a snapshot that has Impulse noise or Descreen while the current edit does not. Its side stays uncleaned until the zoom or framing changes.
- Fix: clear `state.snapKey` where those land, as [js/app/stacking.js:409](../js/app/stacking.js#L409) does.

**M5. Without WebGL2, Before shows the edited photo.** [js/ui/view.js:155](../js/ui/view.js#L155)

- `setBefore()` starts the wipe, `drawView()` then passes no split, and `view2D()` knows nothing of the wipe.
- The label still says "Before". Reduced motion avoids it.

**M6. Stripe removal holds six full-size float targets.** [js/gpu/engine.js:643-740](../js/gpu/engine.js#L643)

- `made` keeps each pass's target until the end; the next pass reads only the one before.
- About 540 MB of GPU memory for a 4096 x 2731 working copy and 1.15 GB for a 24 MP export (calculated, not measured), which risks a lost context.
- Fix: free each target once the next pass has read it.

**M7. An agent step finishes on whatever photo is open by then.** [js/ui/tools.js:127-133](../js/ui/tools.js#L127) (`done`), [:483](../js/ui/tools.js#L483), and each tool that waits before `done()`

- `commit()` runs after `await tweenTo(…)`, but the photo switch ends the tween before `S.cur` changes, as the comment on `tweenTo` warns.
- Reproduced by switching 150 ms into `set_adjustments`: the first photo keeps the edit with no History step, and the second gets "Claude: Contrast +44" with nothing changed.
- `add_mask` did the same and returned index -1.
- The first photo's edit is not saved until its next commit, so a reload can lose it (read, not reproduced).
- Fix: commit in `tweenTo`'s `done`, and stop with an error when `S.cur` changed during a wait.

**M8. A step that waits before it animates hangs when the tab is hidden during the wait.** [js/ui/tools.js:483](../js/ui/tools.js#L483), [:856](../js/ui/tools.js#L856), [js/app/render.js:552](../js/app/render.js#L552)

- Narrowed on checking: an animation already running does land, since `libFlush()` calls `settleAnims()` when the tab hides.
- One that starts afterwards gets no frames. The wrapper in [agent/vignette-webmcp.js:110](../agent/vignette-webmcp.js#L110) looks at `document.hidden` once, before the call.
- Reproduced with `add_mask`, hiding the tab 150 ms in: still waiting 4 s later, with the next call queued behind it, until the tab was shown.
- The same path is open to the tools that wait for a clean-up first (Impulse noise, Descreen, Stripes, HDR look), and to the in-app panel, which has no such wrapper (read, not reproduced).
- Fix: `tweenTo` and `tweenMask` treat a hidden tab as no animation.

**M9. `get_photo_state` gives the statistics from before the edit in a hidden tab.**
[js/ui/view.js:289](../js/ui/view.js#L289) (`scopeFresh`)

- Only `frame()` renders and marks the scope stale, and it returns early in a hidden tab.
- Reproduced: after exposure -3 the tool still said a median of 54 and 32% clipped highlights; once shown, 19 and 0%.
- The tool's own description tells the agent to check its work with it. `get_preview` renders on its own and is right.

**M10. A temporary refusal by the relay stops reconnecting for good.** [agent/vignette-webmcp.js:642](../agent/vignette-webmcp.js#L642)

- Every `hello/rejected` sets `stop = true`, but the relay sends `reason: 'rate'` or `'busy'` with "wait a minute" and "try again later" ([relay/server.mjs:494-513](../relay/server.mjs#L494)).
- Trigger: many tabs or reconnects from one address, such as an office after a redeploy.
- Fix: stop only for `reason: 'token'`; otherwise wait at least a minute and try again.

**M11. Queued calls still run after the connection ends.** [agent/vignette-webmcp.js:670](../agent/vignette-webmcp.js#L670)

- A call is skipped only when a `cancel` message named it; a closed socket, "Turn off" and "Sign agents out" do not count.
- A signed-out agent's queued edits still land, and an agent that retries after a drop gets duplicates.
- Fix: also skip a call when `R.ws !== ws`.

**M12. Core edits have no agent tool.** [gap] [js/ui/tools.js](../js/ui/tools.js) (`makeTools`)

- None for undo, redo, reset, Auto tone, rotate, flip, free crop, perspective, frames, heal spots, or changing a mask's shape or how masks combine.
- On the hosted site an agent cannot switch between open photos either. See Tool coverage.

### Low

Render:

- **L1** [js/gpu/engine.js:936](../js/gpu/engine.js#L936): `sharpAt()` acts on the texture bound last, which is the alpha's, so a transparent photo, and Before with a source clean-up, keep 4x anisotropy near 1:1. How visible it is, is uncertain.
- **L2** [js/app/render.js:256](../js/app/render.js#L256), [js/app/export.js:177](../js/app/export.js#L177): when the clean-up worker fails, the export goes ahead without it and says nothing.
- **L3** [js/ui/view.js:397](../js/ui/view.js#L397): the waveform counts transparent pixels, which the histogram skips.
- **L4** [js/gpu/engine.js:1405](../js/gpu/engine.js#L1405): a throw during the restore is only logged, and the "Restoring…" overlay stays.
- **L5** [js/ui/actions.js:270](../js/ui/actions.js#L270): the note on the reduced mode leaves out much that `cpuRender()` ignores: colour grading, layers, the HDR look, dehaze and the film effects.
- **L6** [js/app/fallback2d.js:83](../js/app/fallback2d.js#L83): the framed photo is drawn twice per slider step without WebGL2.
- **L7** [js/gpu/engine.js:1262](../js/gpu/engine.js#L1262): each Copy to layer tile also draws a Before frame that nothing reads.
- **L8** [js/app/render.js:252](../js/app/render.js#L252): each open photo keeps up to four full-size cleaned copies, about 120 MB each as float; uncertain, measure with several HDR-look photos open.

Agent:

- **L9** [js/ui/tools.js:557](../js/ui/tools.js#L557), [:596](../js/ui/tools.js#L596), [:757](../js/ui/tools.js#L757): an index of `null`, `''` or 0.4 becomes 0, and `true` becomes 1, so `{index: null, remove: true}` deletes the first one (undoable). `{exposure: null}` sets 0 in the same way.
- **L10** [js/ui/tools.js:336](../js/ui/tools.js#L336): two malformed curve points reset the curve and report success.
- **L11** [js/ui/tools.js:808](../js/ui/tools.js#L808): when a layer's new mask cannot be made, the note says it keeps no mask, but the old one stays.
- **L12** [agent/vignette-webmcp.js:365](../agent/vignette-webmcp.js#L365): `export_photo` and `get_preview` read the photo's name after rendering, so a photo opened meanwhile gives its name.
- **L13** [agent/vignette-webmcp.js:175](../agent/vignette-webmcp.js#L175): `open_photo` compares names only, so a failed open passes when the open photo has the same name.
- **L14** [js/ui/tools.js:648](../js/ui/tools.js#L648), [:700](../js/ui/tools.js#L700): text and shape layers are labelled "Claude" in History whichever AI made them.
- **L15** [js/ui/tools.js:410](../js/ui/tools.js#L410): `apply_look` keeps the last look's Mood, which the palette, vibe and batch reset.
- **L16** [agent/vignette-webmcp.js:205](../agent/vignette-webmcp.js#L205): `add_layer` ignores an unknown preset or blend, which `update_layer` refuses.
- **L17** [agent/vignette-webmcp.js:362](../agent/vignette-webmcp.js#L362): an unknown export format becomes JPEG without a note.
- ~~**L18** [agent/vignette-webmcp.js:367](../agent/vignette-webmcp.js#L367): "Trip 10.30" is saved as "Trip 10", since anything like an extension is cut.~~ Fixed in PR #196.
- **L19** [agent/vignette-webmcp.js:506](../agent/vignette-webmcp.js#L506): with `localStorage` blocked, each reconnect makes a new session, and the agent loses the tab.
- **L20** [agent/vignette-webmcp.js:639](../agent/vignette-webmcp.js#L639): the page sends pings but never checks for an answer, so a dead socket can show "Connected"; uncertain for how long.
- **L21** [agent/vignette-webmcp.js:647](../agent/vignette-webmcp.js#L647), [js/ui/actions.js:392](../js/ui/actions.js#L392): a tab that was taken over has no Reconnect.
- **L22** [js/ui/actions.js:435](../js/ui/actions.js#L435): each opening of the relay dialog leaves a `window` listener until the next relay event.
- **L23** [js/ui/actions.js:351](../js/ui/actions.js#L351), [agent/vignette-webmcp.js:11](../agent/vignette-webmcp.js#L11): the text points to `AGENTS.md` for running a relay; that is now in `docs/hosting.md`.
- **L24** [js/ui/claude.js:360](../js/ui/claude.js#L360), [js/ui/tools.js:419](../js/ui/tools.js#L419): the tools take many more slider and mask names than they list, blur included.
- **L25** [js/ui/claude.js:326](../js/ui/claude.js#L326): `get_photo_state` leaves out a mask's amount, position and combining, and the crop, rotation, flip and perspective.
- **L26** [test gap] No test hides the tab or switches photo during a step, loses a WebGL context, has the relay refuse a tab from the page's side, or presses Before without WebGL2.

## Tool coverage
| Action | Where in the UI | Tool (or none) | Gap |
| --- | --- | --- | --- |
| Open a photo | File, toolbar | `open_photo`, `list_photos` | Localhost only, by design |
| Switch between open or Library photos | Filmstrip, Library | none | **Medium** |
| Undo, redo, go to a History step | Toolbar, History | none | **Medium** |
| Reset edits | Palette, photo menu | none | **Medium** |
| Auto tone | Toolbar | none | **Medium** |
| Light, Colour, Detail, Lens, Effects sliders | Develop | `set_adjustments` | Many names not listed (L24) |
| Noise, moiré, banding, stripes, descreen, HDR look | Develop | `remove_*`, `apply_hdr_look` | None |
| Tone curve, by points | Develop | `set_tone_curve` | None (L10) |
| Parametric curve | Develop | `set_adjustments` | Names not listed |
| Colour mixer, colour grading | Develop | `set_color_mixer`, `set_color_grading` | None |
| White balance picker | Tools | `set_adjustments` | Low: cannot sample a neutral point |
| Look and strength | Looks | `apply_look` | Mood (L15) |
| Save a Look, match a vibe or a reference | Looks, Presets | none | Low |
| Presets, snapshots | Presets, Snapshots | none | Low |
| Copy or paste edits, recipe link | Toolbar, Share | none | Low |
| Straighten, preset aspect | Crop | `set_geometry` | None |
| Free crop rectangle | Crop | none | **Medium** |
| Rotate 90°, flip | Crop | none | **Medium** |
| Perspective | Crop | none | **Medium** |
| Auto level | Crop | none | Low |
| Sky, subject, gradient, luminance, colour masks | Masks | `add_mask` | Low: no radial angle or luminance smoothness |
| Select an object | Tap, ask | `select_region` | None |
| Brush, paint light, touch to adjust | Tools | none | Low: pointer gestures |
| Select skin | Masks | none | Low |
| Mask sliders, amount, invert, delete, Make transparent | Masks | `update_mask` | Some names not listed |
| Move or resize a gradient, change feather or range | Masks | none | **Medium** |
| Combine masks | Masks | none | **Medium** |
| Hide a mask, refine its edge, recompute | Masks | none | Low |
| Blur the background | One click | `add_mask` with `blur` | Not listed (L24) |
| Copy or cut a selection to a layer | Masks | `copy_to_layer` | None |
| Add a picture layer | Layers | `add_layer` | Localhost only, by design |
| Text and shape layers | Layers | `add_text_layer`, `add_shape_layer`, `update_layer` | None |
| Layer blend, opacity, place, tone, mask, order, delete | Layers | `update_layer` | None |
| Heal and clone spots | Heal | none | **Medium** |
| Frame style, width, colour, date | Frame and text | none | **Medium** |
| Caption on the frame, templates | Frame and text | none | Low |
| Export format, bit depth, quality, long edge, name | Export | `export_photo` | None |
| Export by file size or megapixels | Export | none | Low |
| Output sharpening | Export | none | Low: the dialog's default is Low, an agent's export gets none |
| Post, Story, before/after, corner mark | Export | none | Low |
| Camera details, copyright | Export | none | By design: the saved settings apply |
| Carousel, edit replay | File, Export | none | Low |
| Stack photos, super-resolution | Library | `stack_photos` | Localhost only, by design |
| Batch export, sync, match look, edit as a set | Library | none | Low |
| Rate, flag, label, cull | Library | none | Low |
| Delete a photo, add a folder | Library, File | none | On purpose: destructive, or needs the person's permission |
| Before/after, zoom, scope, theme, mode | View | none | View only |
| Instant mode | URL | `set_instant` | None |

No tool has an argument that the editor no longer supports.

## Structure candidates
Not defects.
No node test reaches any of these rules.

1. **The page's relay connection** (medium): `socketUrl()`, the choice of target, retry delays, and what a refusal, takeover, close or cancel does, in [agent/vignette-webmcp.js:463-698](../agent/vignette-webmcp.js#L463).
   It needs a WebSocket, timers, `localStorage` and `fetch`, which can all be passed in.
   `tests/relay.mjs` covers only the server.
   It would hold the tests for item 4.
2. **Source clean-up settings** (medium): block size, halo scale, stripe and HDR options and their cache keys, in [js/app/render.js:303-365](../js/app/render.js#L303).
   They depend only on sizes and the recipe.
   A node test there would have caught H2.
3. **Tool arguments to recipe values** (low): `vecFromTool()`, `lineFrom()`, `adjIn()`, and the index and curve checks, in [js/ui/tools.js:63-155](../js/ui/tools.js#L63).
   They need the photo's aspect, the ranges and `VL`, all plain.
   It would hold the tests for L9 and L10.

## Coverage
| Area | Files and sections | Lines | Read in full | Not covered |
| --- | --- | --- | --- | --- |
| render | `js/gpu/engine.js`, `js/gpu/shaders.js`, `js/core/constants.js`, `js/app/gl.js`, `js/app/render.js`, `js/app/fallback2d.js`, `js/ui/view.js` | 3,533 | yes | |
| render | `js/core/demo.js` | 340 | yes | The scenes' maths was not checked line by line |
| agent | `agent/vignette-webmcp.js`, `js/ui/tools.js`, `js/ui/agent-hooks.js`, `js/core/agent-links.js` | 1,676 | yes | |
| agent | `js/ui/actions.js` 288-447 (agent relay) | 160 | yes | |

`js/app/mask-px.js` was in no area; it joins `masks-layers` and was not read in this audit.

## Not checked
- Firefox, a real GPU's limits and timings, and mobile. The GPU memory figures are calculated.
- M3 to M6, M10 and M11 were not reproduced. Neither were the lows.
- Real sockets after sleep (L20), and downloads started from a background tab.
- The vendored `lib/webmcp/` code, and whether it checks arguments against the schemas.
- The test suites were not run, and the production deployment was not looked at.
