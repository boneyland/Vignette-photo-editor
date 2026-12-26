# Audit 2026-12-20: state, masks-layers (bugs, security, performance, test gaps, structure)

Commit: 4f8ce01 · Agents: 3 (auto: state opus/session, masks-layers ×2 opus/session) · Time: about 40 minutes (agents 7.6, 8.7 and 7.8 min, two at a time) · Findings: 3/19/27 · Dropped on checking: 0 (1 moved up; 2 duplicates merged)

## Summary

Every finding in this report was read from the code; none was reproduced in a browser.

The undo history saved in the library since PR #124 works on the main path.
Three things around it are wrong:

- Six places push their own history step without `commit()`'s rules, so Undo can land on a step the person had undone.
- Opening a photo from the filmstrip never loads its saved history.
- Loaded histories are never freed.

The share-link sanitiser accepts a mask whose `type` is an `Object.prototype` name such as `constructor`.
Such a mask breaks every render of that photo, and on a sample photo it is kept across reloads.

In masks, groups (Add, Subtract, Intersect) behave wrongly when a mask is hidden or deleted.

In layers, preview and export disagree in three places: the film frame number, shadow and glow size on HiDPI screens, and a white fringe on black text edges.
Layers also break after the WebGL context is restored.

Mask quality, from the session's mask-gallery run:

- Sky is good on every sample. PR #117 fixed Beach (now 50.5%) and Portrait's wall (now 0%).
- Subject misses the top of the head on both portraits and half of Camera's jacket, and takes Portrait's sofa.
- On photos with no clear subject, Subject selects everything that is not sky.

Hot spots (last 300 commits, since the ES-modules migration):

| File | Commits |
| --- | --- |
| `js/ui/actions.js` | 16 |
| `js/layers.js` | 8 |
| `js/core/state.js` | 8 |
| `js/core/model.js` | 8 |
| `js/ui/heal.js` | 7 |
| `js/ui/frames.js` | 7 |
| `js/app/history.js` | 7 |
| `js/ui/refine.js` | 5 |
| `js/ui/layers-panel.js` | 5 |

Most of these commits are the typecheck, strictNullChecks and Prettier sweeps (#87-#93).

## Fix plan

Done: every item below is merged.
Each item is one branch and one pull request against main, reviewed and squash-merged by the maintainer once CI passes, in this order.
Line numbers are at commit 4f8ce01; if they have moved, find the code by the quoted evidence.
Tick an item, with its PR number, in a commit on that PR's own branch.

- [x] 1. **Recipes from outside** (covers H1, M3, L-S6) · branch `fix/state-recipe-input` · PR: #125
  - Use `Object.hasOwn(MASK_TYPES, …)` in all four checks, and add a share-codes case for a prototype name as a mask `type`.
  - Give `recipeDiff` the vector layers and make `edited()` count layers.
  - A crafted `#r3`/`#r4` code must not switch photos.
- [x] 2. **History steps** (covers H3, M1, M4, L-S1, L-S5) · branch `fix/state-history-steps` · PR: #126
  - Add one `pushStep(img, label)` in `js/app/history.js` that cuts the redo tail, caps at `HIST_MAX` and saves, and use it at the seven push sites.
  - Add `histReady` to `openImg`.
  - Load histories one at a time in `resetMany` and free them in `libUnload`.
  - Make `histDrop` wait for a write in flight, and stop `pack` caching a failed deflate.
- [x] 3. **Layers: preview vs export** (covers H2, M11, M12, M13, M14) · branch `fix/layers-preview-export` · PR: #127
  - One `frameNo(img)` used by both paths, and `shadowBlur` scaled by `dpr` on screen.
  - An edge-colour parse that keeps black.
  - Layers skipped, not drawn unmasked, when their raster mask is unavailable.
  - Layer GL state reset in `onrestored`.
- [x] 4. **Masks panel and geometry UI**:
  - Hiding a grouped mask leaves its group as if it were not there.
  - Deleting a head deletes its components.
  - The selection index follows a delete.
  - Heal ends on `pointercancel` and `lostpointercapture`, and lets pinch through.
  - Rotate is reversed on a photo with one flip.
  - `set_geometry` keeps a manual crop on straighten.

  (covers M5, M6, M7, M8, M9, L-M2) · branch `fix/masks-groups-gestures` · PR: #144
- [x] 5. **Paste and Sync of masks** (covers M2, L-S2; structure S2) · branch `fix/state-paste-masks` · PR: #146
  - One shared `mergeGroups()` used by `pasteGroups` and `applySync`: it copies whole op-chains, skips `layer:` masks and keeps the target's chained masks.
  - `cancelTweens(true)` in paste.
- [x] 6. **Layer resources** (covers M15, M16, M17, M18, M19) · branch `fix/layers-resources` · PR: #147
  - `addLayer` stays on its photo across the decode and checks the counts again.
  - Free `sharpLayersAt` textures inside the `try`.
  - Sweep `layer:` blobs that no recipe, history or snapshot refers to.
  - Debounce vector redraws while dragging, and cap the framed export size below the canvas limits.
- [x] 7. **Subject mask** (covers M10, L-M10, L-M11) · branch `fix/masks-subject` · PR: #148
  - Sample the side colours only above 0.6 h, and refuse a weak Otsu split.
  - Not done in #148: neither the split nor the mask's shape tells reliably whether there is a subject (see `docs/backlog.md`).
  - Add `tests/subject-mask.mjs` (node) on the sky fixtures to measure it.
- [x] 8. **Library renders do not borrow the open photo** (covers L-S9, and the mixed recipes in L-S3) · branch `fix/audit-lows` · PR: #145

The rest can ride along with a branch that touches the same code, or wait for the next audit.

## Since the last audit

There is no earlier audit of `state` or `masks-layers`.
The 2026-12-20 develop audit's finding that the parametric curve was missing from "Tone curve" in `SYNC_GROUPS` is fixed: `js/ui/library-bar.js:366` lists `pcHi`-`pcS3`, and `tests/sync-groups.mjs` checks every develop key.

## Leads from PR reviews

| PR | Claim (Gemini) | Location | Outcome | Agent found it on its own |
| --- | --- | --- | --- | --- |
| #124 | `sameP` uses `JSON.stringify` and a byte compare: main-thread cost, and it throws on circular data | `js/app/hist-store.js` ~46-65 | Not a defect: it runs once per history read, and recipes are JSON trees | no |
| #124 | `histLoad` only warns on a corrupt history | `js/app/hist-store.js:79-81` | Confirmed, low (L-S7): only the undo history is lost, and the next save replaces it | no |
| #124 | A tab closed while a write is in flight loses the last steps | `js/app/hist-store.js` ~135-170 | Confirmed, low: inherent to async storage; `s.again` re-runs correctly (see L-S8) | no |
| #124 | No compression fallback | `js/app/hist-store.js:17` | Fixed in the same PR (1549722): no history is kept without `CompressionStream` | n/a |
| #92 | `curPhoto()` throws with no photo; `dlgBox()` throws when there is no `.box` | `js/core/state.js` ~120-125 | Not a defect: `S.cur` is never set back to null after boot, and `openDialog` always builds a `.box` | n/a |
| #96, #99 | `trapFocus`: stale `seenBy`, stacked modals, zero tabbables, root not attached | `js/ui/actions.js` ~24-47 | Not a defect: roots are new on each open, `inertBy` counts stacked traps, both callers attach the root first, and every dialog has a close button | n/a |
| #120 | A settler that throws stops the others; paste commits during a photo switch | `js/app/render.js:527-532`, `js/app/photos.js:443` | Not a defect: no settler can throw, and the commit lands on the old photo, which is correct. Paste's own `cancelTweens()` is L-S2. | yes (L-S2) |
| #117 | The sea-horizon loop indexes out of range on a tiny proxy | `js/core/analysis.js` ~103-116, 164-177 | Not a defect: the loop bounds keep `y-3 ≥ 0` and `y+2 ≤ h-2`, and it does not run when h < 7 | n/a |
| #117 | An empty `top` gives a NaN noise floor | `js/core/analysis.js:31` | Not a defect: `top[…]` falls back to 0, and every threshold is `max(floor, …)` | n/a |
| #117 | `proxyPlanes` on a null proxy | `js/core/model.js:2484` | Not a defect: every caller has a photo with a proxy | n/a |

Misses: none.
No lead was confirmed that the agents' own reading had missed, and no user report since the area's last audit was missed.
Key questions that paid off this run were added to the agent brief (see Coverage).

## Findings

### High

**H1. A share link, preset or sidecar can carry a mask whose `type` is an `Object.prototype` name, and every render of that photo then throws.**
[js/core/model.js:3054](../js/core/model.js#L3054), [js/core/model.js:1582](../js/core/model.js#L1582); the same check at [js/ui/layers-panel.js:138](../js/ui/layers-panel.js#L138) and [js/ui/tools.js:444](../js/ui/tools.js#L444).

- `sanitizeMask` tests `!MASK_TYPES[s.type]`. For `constructor`, `toString` or `__proto__` that lookup returns an inherited, truthy value, so the mask is kept.
- `buildUniforms` treats any unknown type as a colour mask (`ty = 5`) and reads `m.lab[0]` from an undefined `lab`, so every render throws.
- At boot, `#r6-…` is applied to the skyline sample and committed. `persist()` stores it through `recipeDiff` (the mask is not a brush mask), so the photo keeps failing to render after a reload, until Reset edits.
- The same input arrives through `readSidecar` in a linked folder, `#p-` presets, the agent's `add_mask` and `layers-panel`.
- `tests/share-codes.mjs` tests prototype names as keys, never as the value of `type`.
- Checked: in node by the agent (`sanitizeRecipe`, then encode and decode, then `buildUniforms` throws), and by the session in the code. Fix in plan item 1.

**H2. The film frame number differs between preview and export: two copies of the rule have drifted.**
[js/ui/frames.js:324](../js/ui/frames.js#L324) passes `S.imgs.indexOf(S.cur) + 11`; [js/ui/frames.js:379](../js/ui/frames.js#L379) (`composeFrame`) passes `12`.

- The rebate text ("14 ▸ 14A") and the bar-code widths on screen are not what is exported.
- No test exports a frame.
- Checked: read by the session. Plan item 3.

**H3. Six places add a history step by hand, without `commit()`'s rules, and Undo can then go to a step the person had undone.**
[js/ui/library-bar.js:456](../js/ui/library-bar.js#L456), [:574](../js/ui/library-bar.js#L574), [:625](../js/ui/library-bar.js#L625), [js/ui/batch.js:393](../js/ui/batch.js#L393), [js/ui/photo-menu.js:120](../js/ui/photo-menu.js#L120), [js/app/folders.js:479](../js/app/folders.js#L479); against [js/app/history.js:21-24](../js/app/history.js#L21).

- Only `commit()` cuts the redo tail (`hist.length = hi + 1`) and caps the length at `HIST_MAX`.
- Trigger: edit A → B → C, undo to B, then Reset, batch-edit, Sync or Match that photo from the Library. The new step goes after C, so the first Undo lands on C.
- The history also grows with no cap.
- Since PR #124 a history outlives a reload, so a photo with redo steps left is the usual case.
- Checked: read by the session (`grep 'hist.push'` gives exactly these seven sites). Plan item 2.

### Medium

**M1. Opening a library photo from the filmstrip, ←/→ or ⋯ Open does not load its saved history.**
[js/ui/panels.js:1344-1365](../js/ui/panels.js#L1344) (`openImg`).

- PR #124 added `histReady` only to `libOpen` ([js/ui/library.js:105](../js/ui/library.js#L105)).
- Opened through `openImg`, the photo shows one step and Undo is disabled until the first edit merges the stored steps.
- Checked: read by the session.

**M2. Paste and Sync of masks copy `op` and `layer` but not the masks they chain to.**
[js/ui/actions.js:1122-1130](../js/ui/actions.js#L1122) and the same code at [js/ui/library-bar.js:440-448](../js/ui/library-bar.js#L440).

- A pasted `linear op:'sub'` carves into whichever of the target's masks comes before it.
- The filter drops the target's gradients even when they are chained to its brush mask.
- A pasted mask with `layer: N` attaches to the target's layer N.
- Checked: in node by the agent (`op` kept); read by the session. Plan item 5.

**M3. Text and shape layers are left out of share links and of a sample photo's saved recipe, and `edited()` ignores layers.**
[js/core/model.js:2929-2946](../js/core/model.js#L2929), [js/ui/photo-menu.js:17-19](../js/ui/photo-menu.js#L17).

- `recipeDiff` skips `layers`. Its comment explains this for image layers ("a link cannot carry the pictures"), but vector layers need no pictures and `sanitizeRecipe` accepts them back.
- A sample photo's text layer is gone after a reload.
- A photo whose only edit is a layer says "No edits on this photo yet".
- Checked: in node by the agent (only `exposure` survives); read by the session.

**M4. Loaded histories are never freed, and Reset on many photos inflates all of them at once.**
[js/ui/photo-menu.js:111](../js/ui/photo-menu.js#L111) (`Promise.all(todo.map(histReady))`), `libUnload` in [js/ui/library.js](../js/ui/library.js).

- With painting, a history holds up to 80 × 590 KB ≈ 47 MB per photo (about twice that with refined `base` copies).
- The peak during Reset is that cost summed over the selection.
- Checked: read by the session, unchecked in a browser.

**M5. The eye toggle on a mask in a group gives the wrong result.**
[js/core/model.js:1583-1600](../js/core/model.js#L1583), shader group loop at [js/gpu/shaders.js:467-472](../js/gpu/shaders.js#L467).

- A hidden head gets weight 0, but its adjustments still apply wherever an Add component is.
- A hidden Intersect component sets the group's weight to 0 (`gw *= 0`), so the whole group vanishes.
- Both happen in preview and export.
- Checked: read by the session.

**M6. Deleting a group's head re-attaches its components to the group above.**
[js/ui/masks.js:589-597](../js/ui/masks.js#L589), and `update_mask` remove in `js/ui/tools.js`.

- Only one mask is spliced out, so `[A, B, C(add)]` minus B leaves C adding to A.
- If the head was at index 0, its components become standalone masks with zero adjustments.
- `dropLayerMask` already removes the whole group.
- Checked: read by the session.

**M7. After deleting a mask above the selected one, the selection moves to the next mask.**
[js/ui/masks.js:592](../js/ui/masks.js#L592) (`S.sel = Math.min(S.sel, len - 1)`).

- Sliders and Paint then edit a different mask.
- Checked: read by the session.

**M8. The Heal drag has no `pointercancel` or `lostpointercapture` handling, and a pinch adds spots.**
[js/ui/heal.js:19-66](../js/ui/heal.js#L19).

- After a cancelled drag, `healDrag` stays set. The next tap moves the stale spot, or deletes it.
- The capture-phase `pointerdown` stops every pointer, so each finger of a pinch adds a spot.
- This is the same class of bug as #67.
- Checked: read by the session (no cancel listener in the file).

**M9. Rotate turns the wrong way on a photo with exactly one flip.**
[js/ui/masks.js:719-732](../js/ui/masks.js#L719), [js/ui/simple.js:1330](../js/ui/simple.js#L1330), against `geoMatrix` [js/core/model.js:1407-1427](../js/core/model.js#L1407).

- The flip is applied after the rotation, so `rot + 1` turns counter-clockwise when one flip is on.
- Checked: in node by the agent. Moved up from low-medium, because the output is visibly wrong.

**M10. Subject mask quality.**
See the sheets in `exports/audit/2026-12-20-masks/` (git-ignored).

- **Portrait, 39.1%:** misses the hair above the forehead and at the sides, and takes the black sofa.
- **Camera, 37.2%:** misses the top of the head and the right third of the jacket, on a diagonal.
- **Beach 38.5%, skyline 48.4%, waterfall 77.1%:** these photos have no subject, and the mask is everything not sky.
- **Cause of the misses:** the first-guess saliency counts the colours along the left and right edges at every height as background ([js/core/model.js:2526](../js/core/model.js#L2526)). A body that runs off a side therefore scores near zero.
- **Portrait's face:** `keepLargest` then drops it ([:2595-2597](../js/core/model.js#L2595)).
- **Camera's hair:** the GrabCut vote gives it to background ([:2657-2675](../js/core/model.js#L2657)).
- **Measured fix (agent, node, same fixtures):** sample the side colours only above 0.6 h. Portrait goes to 42.9% and Camera to 43.4%, both with the head and jacket in. Beach goes to 29.5, skyline 53.6, waterfall 59.5.
- **Sofa:** no variant tried removes it. It comes in through the GrabCut colour vote, inside `reach` ([:2656](../js/core/model.js#L2656)).
- **No-subject scenes:** the Otsu split ([:2570-2594](../js/core/model.js#L2570)) always yields a foreground, so it needs a weak-split check.

**M11. Black text, outlines and strokes get a light fringe.**
[js/layers.js:482](../js/layers.js#L482).

- `parseInt(…) || 0xffffff` reads `#000000` (0) as white, so the clear texels around a black edge are white.
- Linear filtering then pulls white into the black edge, in preview and in a rotated or offset export.
- Black is the panel's default outline and stroke.
- Checked: read by the session. How visible the fringe is was not seen in a browser.

**M12. Shadows and glows in frame text, the date stamp and tape are half size in the preview on a 2× screen.**
[js/ui/frames.js:187](../js/ui/frames.js#L187), [:262](../js/ui/frames.js#L262), [:295](../js/ui/frames.js#L295), drawn under `setTransform(dpr)` at [js/ui/interactions.js:1126](../js/ui/interactions.js#L1126).

- `shadowBlur` ignores the transform, so the preview does not match the export.
- Checked: read by the session.

**M13. Layers break after a lost WebGL context is restored.**
[js/main.js:285-310](../js/main.js#L285), [js/layers.js:303](../js/layers.js#L303).

- `onrestored` does not reset `E.progLayer`, `p.LY0`/`LY1`, `layerTexes` or the vector textures.
- With any visible layer, the view and exports use objects from the dead context.
- Checked: read by the session. What the screen shows was not seen.

**M14. Thumbnails of photos that are not open show a raster-masked layer over the whole frame.**
[js/layers.js:348-353](../js/layers.js#L348).

- With `noRaster`, `maskOk` fails and the layer is drawn unmasked.
- This affects Double exposure, Sky replacement and brush-masked layers in the library grid, set, batch and cull previews.
- Checked: read by the session.

**M15. Adding an image layer, then switching photo during the decode, puts the layer on the other photo.**
[js/ui/layers-panel.js:39-60](../js/ui/layers-panel.js#L39).

- `#busy` does not block clicks, and `state.P` is read again after the `await`.
- Two quick adds can also make 7 image layers. `VL.sanitize` drops the 7th on reload.
- Checked: read by the session.

**M16. A framed export near the size cap can exceed the canvas area limit.**
[js/ui/frames.js:351-357](../js/ui/frames.js#L351), [:384-393](../js/ui/frames.js#L384).

- Gallery at 6% on a 16384 px export gives about 276 MP, over Chrome's 268 MP. `rounded` keeps a third full-size copy.
- Unchecked: how each browser fails.

**M17. Editing a text or shape layer redraws the full-size texture on every input event (performance).**
[js/app/layer-tex.js:19-48](../js/app/layer-tex.js#L19).

- Each redraw is up to 4096 px: a canvas, `getImageData`, a JavaScript loop over every pixel and an upload. That is about 90 MB per event for a shape covering a 24 MP photo.
- Up to 16 stale textures stay cached.
- Unchecked: read only.

**M18. `sharpLayersAt` holds every export-size layer texture at once, and leaks them on an early throw.**
[js/app/layer-tex.js:145-161](../js/app/layer-tex.js#L145), [js/app/export.js:162-179](../js/app/export.js#L162).

- The `try` that frees them starts after `throw new Error('canvas')`.
- 12 full-frame shapes at 8192 px wide hold about 2 GB.
- Checked: read by the session.

**M19. An image layer's original file is never deleted from IndexedDB.**
[js/ui/layers-panel.js:50-51](../js/ui/layers-panel.js#L50), [js/ui/library-bar.js:896-907](../js/ui/library-bar.js#L896).

- No code deletes `layer:<uid>` blobs: not when the photo is deleted, and there is no sweep.
- Every picture ever added, even one undone, stays stored.
- Checked: read by the session (`grep "dbDel('blobs'"` gives three sites, none for layers).

### Low

Lows are from the agents and were not checked one by one.

State:

- **L-S1.** `histDrop` does not wait for a history write in flight, so a deleted photo can leave an orphan `<dbid>.hist` ([js/app/hist-store.js:163-195](../js/app/hist-store.js#L163)).
- **L-S2.** `pasteGroups` calls `cancelTweens()` without finishing the tweens, so an Auto or preset tween still running loses its commit ([js/ui/actions.js:1117](../js/ui/actions.js#L1117)).
- **L-S3.** An export re-reads `S.cur` and `state.P` after each `await`, so a photo switch or an agent edit during a long export mixes recipes.
  - After Escape, the inline image's object URL is not revoked until the next dialog closes.
  - Nothing stops a second export from starting.
  - ([js/app/export.js:613-693](../js/app/export.js#L613), [js/ui/actions.js:913-979](../js/ui/actions.js#L913))
  - Mixed recipes fixed in #145: an export works on its own copy of the recipe. The other two are open.
- **L-S4.** `slim` and `recipeDiff` store only the values that differ from `DEF`, and `VERSION` is not tied to `DEF`.
  - If a default changes in a later version, old steps and links get the new value.
- **L-S5.** `pack` caches a failed deflate for good ([js/app/hist-store.js:26-30](../js/app/hist-store.js#L26)).
- **L-S6.** A `#r3`/`#r4` code whose index is past `DEMO_ORDER` matches the first user photo, and Apply replaces that photo's recipe ([js/ui/actions.js:469](../js/ui/actions.js#L469)).
- **L-S7.** A corrupt stored history is dropped with only a `console.warn` (lead from #124).
- **L-S8.** Two tabs on one photo: the last write wins. A quota failure is silent, and old `.hist` blobs are never trimmed.
- **L-S9 [bug].** `withPhoto` lends `S.cur` and `state.P` to another photo across an `await` ([js/ui/library-bar.js:921-941](../js/ui/library-bar.js#L921)).
  - An edit made meanwhile lands on the borrowed photo, or is thrown away by the `finally`.
  - Fixed in #145: a render gets the photo and recipe, and `S.cur` and `state.P` stay with the open photo.

Masks and geometry:

- **L-M1 [bug].** `placeGrown` and `add_mask` commit on whatever photo is open when their animation (about 420 ms) ends ([js/ui/assist.js:149-195](../js/ui/assist.js#L149)).
- **L-M2.** `set_geometry` with only `straighten` replaces a manual crop with the largest crop ([js/ui/tools.js:793](../js/ui/tools.js#L793)).
  - `S.cropManual` is global, not per photo.
- **L-M3.** The "Refining the edge" indicator never paints, because `busy(true)` and the work run in one task ([js/ui/refine.js:238-245](../js/ui/refine.js#L238), [:301-307](../js/ui/refine.js#L301)).
- **L-M4.** Refine memory: `img._rp` (about 15 MB) is never freed, and `guidedRGB` peaks at about 100 MB.
- **L-M5.** Edge feather on Sky or Subject reruns the whole mask (50-240 ms) on each arrow key press ([js/ui/masks.js:469-472](../js/ui/masks.js#L469)).
- **L-M6.** Each brush dab allocates its dirty rectangle ([js/gpu/engine.js:555-562](../js/gpu/engine.js#L555)).
- **L-M7.** The heal spot limit `48` is a literal in the shader, a copy of `MAX_SPOTS` ([js/gpu/shaders.js:34](../js/gpu/shaders.js#L34)).
- **L-M8.** `cropInside` accepts NaN crops. No caller can pass NaN today.
- **L-M9.** The comment on `healSize` says "% of the long side"; it is a fraction of the height ([js/core/state.js:82](../js/core/state.js#L82)).
- **L-M10.** Beach sky misses the pocket under the umbrella, because the boxed-in pass's `py / k < h * 0.55` test ([js/core/analysis.js:119](../js/core/analysis.js#L119)) runs before the horizon cut.
  - Proposed: rerun the boxed-in pass up to the horizon.
  - Measured in node: Beach goes to 51.5%, and all 19 sky checks pass.
- **L-M11.** Sky and Subject from the Masks panel use the 320 px raster unrefined, so frond edges are coarse.
  - `addDetected`'s refine is used only for Skin.

Layers and frames:

- **L-L1.** A failed `update_layer` leaves earlier changes applied with no history step ([js/ui/tools.js:707-731](../js/ui/tools.js#L707)).
- **L-L2.** A line with its stroke off, or with width 0, still draws ([js/layers.js:106](../js/layers.js#L106), [:450](../js/layers.js#L450)).
- **L-L3.** Dragging a layer rebuilds the Layers and Frame lists on every pointer move ([js/ui/layers-panel.js:922-940](../js/ui/layers-panel.js#L922)).
- **L-L4.** A framed export flattens transparency onto the paper colour; `rounded` flattens onto white.
  - On screen the transparency is kept.
  - Whether this is intended is uncertain.
- **L-L5.** Delete after undoing "Text added" commits a step that changes nothing, because `textSel` is not clamped ([js/ui/frames.js:577-585](../js/ui/frames.js#L577)).
- **L-L6.** At a small or large `scale`, `update_layer` clamps the width and height asked for, without a note ([js/ui/tools.js:88-91](../js/ui/tools.js#L88)).
- **L-L7.** `VL.sanitize` renumbers duplicate layer ids without remapping the masks' `layer` ids ([js/layers.js:119-121](../js/layers.js#L119)).
  - Only corrupt or hand-written data can trigger it.

Test gaps (not counted):

- No node test for:
  - `subjectMask`, `skinMask` or `keepLargest`;
  - the geometry functions (`geoMatrix`, `cropInside`, `fitCrop`, `outSize`);
  - `js/layers.js`, which loads in node as it is;
  - hist-store's merge.
- No test exports a frame or a date stamp.
- No test of context loss with layers.
- No pixel check of black text edges.
- No test that a photo switch during `addLayer` keeps the layer on its photo.

### Structure candidates

- **S1 (medium).** Move hist-store's pure parts (`slim`, `sameP`, `mergeInto`, step encode and decode) and a single `pushStep` into a module that node tests can reach.
  - They need only `DEF`, `HIST_MAX` and `clamp`; `deflate`/`inflate` and `restoreP` can be passed in.
  - No node test reaches them now; such tests would have caught H3.
- **S2 (medium).** Move the crop-handle, rotate and flip rules (`js/ui/masks.js` 645-779 and 938-992, copied in `js/ui/simple.js` 1286-1355) into a `js/core/geometry.js` with node tests.
  - `img`, `geo` and the point in output uv can be passed in.
  - This would fix M9 once, for both copies.
- **S3 (low).** Move `frameLayout`, `framePaper`, `dateString` and the frame number (`js/ui/frames.js:27-87`, `240-248`) out of a module that imports the DOM. Node tests could then pin each style's layout and the outer size, which covers H2 and M16.

The merge of Paste and Sync (M2) is an S-type change as well. It rides with plan item 5.

## Coverage

The check for files no area names found two:

- `js/app/hist-store.js` joined `state`.
- `js/core/curve-edit.js` joins `develop`; it was not read in this run.

| Area | Files and sections | Lines | Read in full | Not covered |
| --- | --- | --- | --- | --- |
| state | `js/core/state.js`, `js/core/hooks.js`, `js/app/history.js`, `js/app/hist-store.js` | 539 | yes | n/a |
| state | `js/core/model.js` 2889-3123 (recipe and share hash) | 235 | yes | n/a |
| state | `js/ui/actions.js` 1-290 and 451-1167 (dialogs, share link, export, export dialog, copy and paste) | 1007 | yes | 291-450 (relay, agent area) |
| masks-layers (masks, geometry) | `js/ui/masks.js`, `js/ui/refine.js`, `js/ui/heal.js`, `js/core/analysis.js`, `js/core/region.js` | 2247 | yes | the diffs of #92, #91 and #73 were not read line by line |
| masks-layers (masks, geometry) | `js/core/model.js` 1376-1485 (geometry), 2393-2888 (automatic masks, skin) | 606 | yes | n/a |
| masks-layers (masks, geometry) | lens blur in `js/gpu/shaders.js` 440-500 | 60 | yes | n/a |
| masks-layers (layers, frames) | `js/layers.js`, `js/app/layer-tex.js`, `js/ui/layers-panel.js`, `js/ui/frames.js` | 2726 | yes | n/a |
| masks-layers (layers, frames) | `js/ui/tools.js` layer tools, `add_layer` in `agent/vignette-webmcp.js` | about 300 | partly | the other tools |

The session ran `mask-gallery.mjs` once in Chromium (ungoogled-chromium, headless, port 8181), on 5 photos × 2 masks.

Key questions added to the agent brief from this run:

- Prototype names as *values* (a `type` looked up in a plain object).
- Hand-copied history pushes.
- Arguments that the preview and the export each pass separately (`frameNo`).
- `shadowBlur` under `setTransform`.
- Layer GL state on context restore.
- Mask groups on hide and delete.

## Not checked

- No browser test suite was run.
- Every finding is read from the code, or reproduced in node on a sliced function (H1, M2, M3, M9, the sky and subject variants).
- How visible M11 is, what the screen shows for M13, and M16's failure mode in each browser were not seen.
- Firefox was not run.
- No screen reader was used.
- Not traced:
  - whether every kind of edit pushes exactly one history step (only paste, sync, batch, reset, sidecar, link and Auto were traced);
  - presets and snapshot storage;
  - two exports at once;
  - the cost of re-putting IndexedDB blobs.
- The production deployment was not looked at; these areas do not touch it.
