# Agent brief (fill in the <...> parts, delete the hints in brackets)

You are auditing one area of the Vignette photo editor repo at `<repo path>`, commit `<short sha>` (`origin/main` unless a branch or PR is named). The repo is on GitHub (`boneyland/vignette-photo-editor`); changes land on `main` through squash-merged pull requests, CI (`.github/workflows/test.yml`) runs on every PR, and `main` deploys to Render (the editor as a static site, the hosted relay as a web service).

**Area:** <n. name> (agent <i> of <k> for this area)
**Kinds in scope:** <bugs, security, performance, test gaps[, structure]>
**Your code:**

- <files, whole: js/ui/panels.js, ...> and, for a file shared with another area, <file> lines <start>-<end> (<subsection name>) ...
- <other files, whole: js/stack.js, serve.mjs, ...>

**Hot spots (last 300 commits):** <file or area> <n>, ... [from SKILL.md step 2; say which of your ranges these touch]
**Merged since the last audit / open PRs touching this area:** <#n title, ...> [so you don't report what is already fixed or in review]
**Leads from Gemini's PR reviews:** <PR #n | file:line | claim, one per line, or "none"> [from SKILL.md step 3; unverified: settle each one]
**Recent diffs to read:** <squash sha -- files, up to five> [read each with `git show <sha> -- <files>` after your own code]

## Rules

- **Read-only.** Don't edit, create, move or delete any file, don't commit, stash, push or switch branches, and don't open, comment on or review PRs. Never send requests that change state to the production deployment (`*.onrender.com`).
- **Read your code in full**, in ranges of at most ~400 lines. Bugs hide in the middle of long functions; don't skim.
- Outside your ranges, only `grep` for names you need (callers, guards, shared helpers) and read a few lines around each hit. Some lines are over 1,000 characters.
- **Go easy on the machine.** Don't start a browser, a dev server or a test suite. If one finding truly needs running code, use a single bounded `node -e` on a sliced function, or one of the node-only tests for your area (`npm run test:imports`, `test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:superres`, `test:relay`, `test:render-build`, `test:png16`, `test:colour`, `test:curve-edit`, `test:frame-no`, `test:frame-size`, `test:mask-geo`, `test:sky`, `test:subject`, `test:hist-steps`, `test:tool-args`, `test:share-codes`, `test:sync-groups`, `test:serve-paths`; `test:formats`, `test:library`, `test:library-folders`, `test:library-sidecars` and `test:library-storage` launch a browser, so they are not among them), with `nice -n 10`, never in parallel with anything else, and no images over 12 MP.

## Read first

- `AGENTS.md`: files, run and test instructions, gotchas. A choice it records is a decision, not a fault: report it only if the code no longer matches it.
- The comment at the top of each of your files, which says what the code is meant to do.
- `<newest audits/ report for this area, if any>`: its open findings. Say for each one in your ranges whether it is fixed, still open or no longer applies.

## How to read

1. Read your code in full, with the area's questions below and the cross-cutting checks after them in mind.
2. **Edge-case pass.** Pick the ten functions in your code that matter most (hottest, longest, or handling input from a file, a link, the network, an agent or a model) and, for each one, write down what it does with: empty, zero, one, the maximum, NaN, negative, a missing or extra field, the wrong type; a call while the previous one is still running, a second call, a call after its photo, dialog or tab is gone; and a throw halfway through. Report what goes wrong, not the table.
3. **Recent diffs.** Read each diff listed above and ask what it broke around it: callers of a function whose arguments or return changed, a handler or test still keyed on markup or a selector it changed, a copy of a rule it changed in one place only, a resource it added with no teardown.
4. **Leads.** Settle each Gemini lead: open the code and say confirmed (it becomes a finding), not a defect (why: the guard is at `file:line`, the case cannot happen because…), or already fixed. Many are speculative; a lead is never a finding on Gemini's word.

## What to look for

[Paste the area's checklist from SKILL.md, then add its key questions. Ones worth asking:]

- **render**: what happens on `webglcontextlost`; half-float targets where `EXT_color_buffer_float` is missing; texture v=0 convention kept in every pass; does the Canvas-2D fallback say what it can't do? GL state carried between passes: a target made mid-pass (`target()`, `tex2d()` bind on the active unit) or a unit left bound from an earlier pass that the next draw samples while it renders into the same texture (WebGL refuses the draw as a feedback loop and the target stays black; Before's `LB` did this on a zoom); a mipmap flag (`mip`, `bmip`) not reset when its texture is drawn again; every Before path (`L0`, `LB`, a compared snapshot) at each of the three working sizes (fit, proxy, full), since a size change makes every target again.
  `pixelStorei` settings one upload leaves for the next (alignment 4 after a RAW broke odd-width one-byte uploads, 2026-12-23).
  A copy of the photo made for an export with only `src` replaced: does every pass take sizes from `src` or from the working copy's `img.w` (the JPEG block size did not, 2026-12-23)?
  `onrestored` against everything made on the context: each pipe, alpha textures, float sources, the compared photo.
- **develop**: does the JS colour maths (Model's "mirrors the GLSL") still match the shader, value by value?
  Clamps before `pow`/`log`; linear vs sRGB at each step; every slider key (Fade included) present in the recipe, the uniforms, the share hash, presets and the agent tool schema.
  Canvases in the panels (grading wheels, tone curve): each one's draw gives up at zero size, so is it drawn again when its section opens (`section()` in `js/ui/components.js` only toggles `shut`), its tab shows or the panel is resized, after a reload with the section collapsed?
  Every group key list (`SYNC_GROUPS` for Copy/paste and Sync, `SEC[id].keys`, `DEV_KEYS`, batch's and Simple's lists) against `DEF`: a key the panel shows in a section but its group leaves out (the parametric curve was missing from "Tone curve" in 2026-12-20).
  Animations that run after the gesture (a dial's coast, `springReset`, `tweenTo` for presets and paste, the look strip's glide): what stops them when the control is rebound to another key, a new pointer catches them, or the photo changes, and do they still commit, once, on the right photo?
- **detail**: GPU vs JavaScript superres arithmetic; worker failure and fallback; memory for N full-size frames; tile edges (halo) in impulse and descreen.
- **masks-layers**: masks marked `layer: id` kept, renamed and deleted with their layer; brush masks after a library reload; mask resolution vs the full-size export; text and shape layers: `vecTexAt()` cache key (`VL.vecKey()`) covers every drawing field, `sharpLayersAt()` draws the same thing as the screen at export size, empty or huge text, and `update_layer` fields that don't apply to the layer's kind.
- **masks-layers** (geometry too): does the proxy edit map exactly onto the full-resolution export (crop, rotate, heal positions)?
  Values the preview and the export each pass on their own (the film `frameNo` differed in 2026-12-20); `shadowBlur` drawn under `setTransform(dpr)`, which the transform does not scale; layer programs, targets and texture caches reset in `onrestored`; a mask group (Add, Subtract, Intersect) when one member is hidden or deleted; rotate with a flip on.
- **io**: malformed or truncated files (TIFF strips, HEIC, RAW); EXIF orientation; metadata kept or stripped as Export says; 16-bit paths; size caps; SVG (scripts, external references, huge or missing width/height, `svgOpts()` sizes) and alpha (matte on black, `applyCov()` on each export format, thumbnails and Look previews, layers over a transparent photo).
  Every alpha branch (each export format, 8 and 16-bit, the view) set beside the arithmetic of `coverPixels()` (`js/app/export-data.js`, behind `applyCov()`): premultiplied colours multiplied by coverage twice (the 16-bit TIFF did, 2026-12-21). Every `decodeOriginal()` caller (photos, layers, thumbnails) and what it does with `dec.alpha` and `dec.size`: image layers dropped a PNG's alpha, and a downscaled transparent photo recorded its shrunk size as the original.
  `readExif()` values against what `exifLine()` and Photo info assume: a tag stored as another type (ASCII FNumber) reached `.toFixed` and threw.
  Every caller of `renderExport()` (dialog, agent, library zip, batch, set, templates) passes the user's saved metadata and size options, not only the dialog.
- **library**: IndexedDB upgrades and migrations; quota errors; blobs left behind after delete (`layer:` keys, `<dbid>.base`); performance at thousands of photos.
  Each selection-bar dialog (Sync, Match look, Export, Album, Stack): what the person changed in it, kept when the dialog rebuilds itself (Sync's photo picker calls `libSyncDialog()` again, which reads the ticks back from storage, so unticked groups came back in 2026-12-20).
  Each bulk action and its undo against what happened in between: a later edit, a photo opened, hidden by the filter, without a thumbnail, or changed in another tab (Undo batch cut later edits in 2026-12-22).
  Anything written from outside onto a photo that may be open: does it go through `setP()`, or leave `img.P` and `state.P` apart? Anything matched by name only (a folder, a file): what if two share it?
- **masks-layers**: the automatic masks against the session's mask-gallery sheets: for each miss or false sky, which step of `skyMask()` or `subjectMask()` decides it (the seed, a colour or gradient threshold, the rule that sky touches the top, the blur before upsampling), and what change would fix it without breaking the other samples.
- **state**: undo across every kind of edit; share-hash parsing of hostile input; what survives a reload.
  Prototype names as values, not only as keys: a `type` or id looked up in a plain object (`MASK_TYPES[s.type]` let `constructor` through in 2026-12-20).
  Every `hist.push` outside `commit()` (grep it): does it cut the redo tail and cap at `HIST_MAX` as `commit()` does? And every path that opens a library photo (`libOpen`, `openImg`): does it load the saved history?
- **ui-code**: narrow widths; shortcut clashes with browser and OS keys; focus after dialogs close; labels on icon buttons (`ibtn()` sets a tooltip: does it set `aria-label` too?). Anything drawn on a canvas that is hidden at load (a collapsed section, a closed tab, the phone drawer at its tab row, a panel hidden by Ctrl/⌘ + .): what draws it when it appears?
- **a11y** (when an agent reads the code behind the scan's findings): where each unnamed or low-contrast element is built, and whether one helper fixes them all; slider ARIA kept in step when a value changes by key, drag, Auto, undo or an agent; every overlay's open, Escape and close paths, and where focus goes on each.
- **assist-share**: what leaves the device and when; malformed, partial or slow replies; offline; carousel slices at the edges. AI providers: every path the key can take (grep `localStorage`, `sessionStorage`, `console.`, `history`/labels, error strings, `JSON.stringify` near it); switching provider mid-request (does the old reply, or the old key, land on the new one?); a base address that is `http:` to another host, or has a path, query or credentials; error bodies and model lists in every shape a provider sends (an array, a string, no `error` field, capability fields missing so that every model is filtered out); the tool loop's bound and what a model's bad arguments do; an `AbortController` on every request, aborted on close, and its rejection caught.
- **agent**: tool argument validation in `makeTools()`; when the agent tools switch on (localhost, `relay.json`, hand-set relay); the page side of the relay: session secret storage, reconnect and backoff, takeover by a newer tab, what a static host offers; registration on `document.modelContext` and `navigator.modelContext`; instant mode. Tool coverage: every action in `commands()` and the panels, against what `makeTools()` and the file tools can do (by parameter); give the table, Action | Where in the UI | Tool (or none) | Gap.
  Every `await` in a tool: what if the photo changes, or the tab is hidden, during it, and does the commit still land on the photo the step began on (it did not in 2026-12-23)?
  What a hidden tab leaves stale, since `frame()` does nothing there (the statistics in `get_photo_state`, 2026-12-23).
- **server-pwa**: `serve.mjs` Host check, path traversal (`..`, encoded, symlinks), never-overwrite exports; the service worker (`sw.js`: `PRECACHE` against the shipped files, network-first fallback, what it must never handle, stale caches after a deploy) and `js/pwa.js`; `VERSIONS.txt` and `package.json` pins.
- **relay-deploy**: can one session's agent reach another session's tab, by guessing, replaying or racing?
  OAuth: redirect URI checks (scheme, host, exact match at token time), PKCE enforced, codes single-use, token type confusion (access vs refresh vs client id, all signed with one key), expiry, refresh rotation; pairing codes single-use and tied to an open tab; rate limits that a spoofed `X-Forwarded-For` defeats; constant-time comparisons everywhere a secret is compared; caps on sockets and tabs; timeouts that leave state behind; origin checks; what is logged.
  `render.yaml`: headers the same as `serve.mjs`, the static build's `cp` list copying every file the page loads (`sw.js`, the manifest and `icons/` included), env vars and defaults as `AGENTS.md` says.
- **security-privacy**: every `innerHTML`/`insertAdjacentHTML`/`new Function`/`eval` hit fed by a file name, EXIF, preset, link or agent; anything that sends a photo or its metadata off the device.
- **tests**: behaviour in your areas no test reaches; tests that pass whatever the code does; source-slicing tests that break on a rename; suites CI does not run (diff `package.json` scripts and `tests/*.mjs` against `test.yml`), `paths-ignore` gaps, stale lines in `tests/software-gl-known-failures.txt` (from the code you can only check each name still matches a check; whether it still fails is read from CI by the session); what a known-failure line tolerates besides the GPU-less difference (a crash folded into the same assertion, a prefix that matches other checks); checks skipped silently when a tool such as `exiftool` is missing; unseeded randomness; a suite reusing a server already on its port; agent tools no test calls (grep each `makeTools()` name in `tests/`); view states no test combines (the split or a snapshot compare while the zoom crosses a working size, after an edit that gives Before its own pass) and panel canvases no test opens from collapsed; `gemini-pr-review.yml`'s trust in the PR's own files.
- **docs**: each claim in `AGENTS.md` and `README.md` (files, scripts, flags, tests, behaviour, the Render and relay setup) against the code and `render.yaml`; comments that name things that don't exist.
- **structure** (if in scope): rules only an `-e2e` test reaches that could move to a plain module; what they depend on (WebGL, IndexedDB, DOM, workers, timers) and whether each can be passed in.

## Cross-cutting checks (every area)

Run these over all of your code, whatever the area. They are the classes of bug the per-PR review kept finding and the area audits missed; the PR in brackets is where one turned up.

- **Resource lifecycle.** Each `ResizeObserver`, `MutationObserver`, `IntersectionObserver`, `addEventListener` on `window` or `document`, `setInterval`, `requestAnimationFrame` loop, object URL, `ImageBitmap`, `VideoFrame`, media stream track, `Worker`, WebGL texture or framebuffer, `CompressionStream` reader or writer, IndexedDB transaction and `AbortController`: what releases it, and does that run on every exit, the error path and a second open included? A builder that runs again (a panel rebuilt, a dialog reopened, a photo switched) and adds another observer or listener each time (#108 `ResizeObserver` per grading canvas; #73 a bitmap not closed, stream tracks left running).
- **Interrupted gestures.** Every `pointerdown` with `setPointerCapture` or a drag state also ends on `pointercancel` and `lostpointercapture`, and on the element being removed or the tab hidden mid-drag; otherwise the drag state sticks (#67 heal spots).
- **Lookups that can be null.** `$()`/`querySelector` on an element that only exists in some modes or after a dialog opened; `curPhoto()` or `S.cur` with no photo; `img.lib.thumb || img.lib.thumb0` when neither exists; a destructured return from a function that can return `null` (#54, #65). Check whether the caller can actually reach it with that state before reporting.
- **Async races.** A reply, decode or fetch that resolves after the photo, provider, dialog or zoom it was for has changed, and applies anyway; two quick clicks starting two runs; a busy flag or spinner not reset when the awaited thing throws; an aborted fetch's rejection left uncaught.
- **Error paths.** What a throw halfway leaves behind: a half-applied recipe, a history entry with no change, a dialog stuck open, an export file half written, a `catch (e) {}` that hides the one failure the user needed to see.
- **Input fallbacks.** Parsing of anything from outside (a file, a link, a sidecar, a server listing, a provider's JSON, an agent's arguments, a model's tool call): arrays where an object was expected, primitives, missing fields, `..` or `\` in a path (#66, #73), a date or number out of the field's range (#58 DOS dates before 1980), a filter so strict that a valid input gives an empty result. Loops driven by outside input have a bound.
- **Event delegation and selectors.** A handler that filters on `closest('button, …')` or a class, against the markup that is built now (#98). Ids or classes used by `css/vignette.css`, tests or `trapFocus()` that the code no longer creates.
- **State lost on a rebuild.** A dialog, panel or bar built again from its own control (a picker, a tab, a resize) that starts from stored or default values, not from what the person just set, so their changes vanish.
- **Focus and lists that empty.** Removing the last item (a tile, a mask, a layer, a survey photo) leaves focus somewhere visible and the view in a sane state.
- **Peak memory.** The largest allocation on each path at the size caps (100 MP export, a 24 MP photo at full size, N stacked frames): whole-image `Float32Array`s held alongside their `Uint16Array` and canvas copies, `getImageData` on a full-size canvas, an array of frames kept after it is used. Give the peak in MB at the cap, and say whether it could stream or tile instead (#110's review: a 1.6 GB `Float32Array` plus an 800 MB `Uint16Array` for a 100 MP 16-bit export).
- **Optimisations.** Work that runs per frame, per slider `input` or per photo in a loop and need not: allocation or `new Float32Array` per draw, `gl.getParameter`/`getError`/`readPixels` in the render loop (each stalls the GPU), a full re-render per `input` event without `requestAnimationFrame` coalescing, a heavy synchronous pass (guided filter, region growing, statistics) on the main thread at full size that could run on the proxy or in a worker, one IndexedDB transaction per photo where one batch would do, `JSON.stringify` to compare recipes in a hot path, caches with no bound or with a key that misses a field. Give a rough cost (ms or MB on a 24 MP photo, or per 1,000 library photos) or mark it `uncertain`.
- **Hard-coded environment.** Production URLs, origins or ports in code that also runs on localhost, a PR preview or a fork; feature detection missing where the browser list in `AGENTS.md` lacks the API.

Report bugs you find outside your kinds or area too, labelled `[bug]`. Never drop a real defect for being out of scope.

## Severity

- **high**: a user gets wrong output, loses an edit or a photo, or is exposed **now** (XSS, a read outside `photos/`, an overwrite in `exports/`, an agent reaching another session's tab, a token or code that can be guessed, replayed or leaked); or two copies of a rule (GLSL vs JS colour maths, superres GPU vs JS, preview vs export) have **already** drifted.
- **medium**: a real bug with a narrow trigger, a notable performance cost on a 24 MP photo or a large library, or a rule copied in places that each need changing.
- **low**: everything else worth knowing.

## Report back

1. **Findings**, most severe first, one per line:
   `severity | file:line | problem | why it matters | suggested fix`
   then the code quoted as evidence (a few lines), and the trigger: what the user or caller does to hit it. Mark anything you aren't sure of as `uncertain`, and say what would settle it.
2. **Earlier findings** (if a report was given): fixed / still open / no longer applies, each with its ID.
   **Leads:** each Gemini lead, `PR #n | confirmed (finding ref) / not a defect (why, with file:line) / fixed (where)`, and whether your own reading had already found it.
3. **Coverage:** each range and file you were given, `read in full` or `partly read` (which lines, and why).
4. **Not checked:** what you couldn't judge from reading (runtime, a browser, a GPU) and anything you skipped.

Keep it to findings and evidence; no summary of what the code does.
