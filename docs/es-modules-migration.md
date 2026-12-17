# Migrating `js/vignette.js` to native ES modules

Status: **Phase 3 in progress (3.1 to 3.11 done)** · Last updated: 2026-12-17 · Data: [es-modules-inventory.md](es-modules-inventory.md)

Track progress in the tables below: tick the box and fill in the PR when a step merges. Update "Status" and "Last updated" above in the same PR.

## Why

`js/vignette.js` is about 10,500 lines in one IIFE with roughly 560 functions sharing one closure. It is hard to navigate and review, parallel PRs conflict, and a person or agent editing it cannot see what an edit touches. Native ES modules (`<script type="module">`, no bundler) give explicit imports and exports, load-time errors for a missing export, small files to read, and modules that Node can test directly.

## Decisions

- **No build step.** The project stays clone, `node serve.mjs`, reload. No bundler, no TypeScript, no transpiling.
- **Native ES modules**, loaded from one `<script type="module" src="js/main.js">`.
- **Incremental.** Each step is its own PR, the editor works after every one, and the mixed state (some modules, some legacy IIFE code) is allowed during the migration.
- **Stop rule.** If Phase 1 or 2 shows the shared state is too tangled, stop and fall back to namespace-style scripts (as `js/layers.js` does with `VL`). Nothing done so far is wasted.

## Rules for every step

1. One module (or a small group) per PR. Move code without changing it. No refactors, renames or fixes in the same PR. One exception: turning a reassigned binding into a state property (`P` to `state.P`, `lutKey` to `state.lutKey` and so on, step 1.5) is a rename by necessity. Do it with a script that skips local bindings of the same name and GLSL text (`\bP\b` matches 444 times in `vignette.js`, not all of them the editor's `P`), commit the script's output on its own, and put the script in the PR description so the reviewer can rerun it.
2. Explicit `import`/`export`. No new `window.*` globals. The existing ones (`window.VignetteLayers`, anything `agent/vignette-webmcp.js` reads) stay until their last user is migrated.
3. Add every new file to `sw.js` `PRECACHE` and make sure the `render.yaml` static build copies it (`test:pwa` and `test:render-build` fail when one is missing).
4. No circular imports. If a move would create one, move the shared piece into a lower module first.
5. Run before merging: `npm run test:chromium` and `npm run test:firefox` (`HEADED=1 xvfb-run -a` without a GPU), plus the quick checks (`test:impulse`, `test:descreen`, `test:auto`, `test:stack`), plus any suite named in the step. CI must be green.
6. Unedited renders must stay pixel-exact, and undo, reload and export must still work. The e2e suite checks these.
7. When a step moves a function that `test:impulse`, `test:descreen`, `test:auto`, `test:stack` or `test:superres` loads from source, repoint that test in the same PR. Keep functions that the impulse and descreen worker builds with `toString()` self-contained.
8. Update `docs/architecture.md` in the same PR as each extraction.
9. Follow the repo's PR workflow: its own worktree and branch, `refactor/esm-<module>`. Put the worktree in `.worktrees/esm-<module>` inside the repo (ignored through `.git/info/exclude`), where the sandboxed Bash tool can read, write and run tests; a worktree beside the repo is outside the sandbox. The step's own PR updates docs/es-modules-migration.md.

## Models and how to run a step

The Model column in each phase table says which model a step needs:

- **Sonnet**: a mechanical move. Start the session on Sonnet 5.5 (`/model sonnet`) and let it do the whole step: worktree, move, tests, PR.
- **Opus**: the step needs design decisions or a change that tests may not catch (the state rename, the engine interface, the workers, the agent contract). Run the whole step on Opus.
- **Split**: Opus plans and reviews, a Sonnet sub-agent does the edit. Start the session on Opus and say "use a Sonnet sub-agent for the edit". Then:
  1. Opus creates the worktree (`.worktrees/esm-<module>`) and branch, runs `npm install` in it, reads the code as it is now, and writes the **cut list**: the names that move, the names that are passed in instead of imported (and from where), the import and export lines, the tests to repoint, and anything that must stay self-contained. The cut list goes in the PR description.
  2. Opus spawns the Sonnet sub-agent with a complete brief (see "Sub-agent brief" below). The sub-agent starts with no context, so the brief must stand on its own.
  3. The sub-agent moves the code, updates `sw.js`, `docs/architecture.md` and the repointed tests, and runs the quick checks only (`test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:render-build`). It does not run browser suites, so only one browser runs at a time.
  4. Opus reviews the diff against the cut list (every moved line unchanged, no names left behind, no new globals, no cycles), runs the browser suites itself, then commits and opens the PR.

Write a cut list only when its step starts, from the code at that point: each extraction changes line numbers and which names depend on which, so one written ahead goes stale. A model may be changed for a step when the code shows it is easier or harder than expected; note why in the Log.

### Sub-agent brief

Every brief for a Split step's sub-agent contains all of these:

1. **Where:** the worktree's absolute path. Work only there; never touch the main checkout.
2. **What:** the cut list, word for word as in the PR description.
3. **Rules:** move without changing (rule 1), explicit imports and exports and no new `window.*` globals (rule 2), add new files to `sw.js` `PRECACHE` (rule 3), no circular imports (rule 4), repoint tests that read moved functions and keep the worker's `toString()` functions self-contained (rule 7), update `AGENTS.md` (rule 8). Anything the cut list does not cover: stop and ask in the report, do not decide.
4. **Checks to run:** `npm run test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:render-build`, plus a `node --check` on each new or changed `.js` file. No browser suites: Opus runs those after, so only one browser runs at a time.
5. **Git:** read-only only (`git status`, `git diff`). Never `git add`, `git commit`, `git stash`, `git push`, `git worktree` or `gh`: Opus does those. In the sandbox the worktree's index is read-only anyway.
6. **Sandbox:** inside `.worktrees/` the sandboxed Bash tool can read, write and run the checks. If a check still fails with `Operation not permitted`, `Read-only file system` or a missing file that exists, rerun that command with the sandbox disabled, once; this does not extend to the git and `gh` commands in item 5. Do not give up on a check, skip it or call it passed without its output.
7. **Report:** the files changed, every name moved (and any in the cut list that were not), each check's result with its last lines of output, and anything blocked or unclear. Report failures as failures.

### Sandbox and test-running notes

Found while running steps locally (Claude Code's sandboxed Bash tool):

- **Sandbox off is required for:**
  - `git worktree add`: `.git/worktrees` is read-only in the sandbox. A sandboxed attempt fails partway and leaves the branch behind.
  - `git push` and `gh` (credentials are in GNOME Keyring).
  - Browser suites: Playwright's bundled browsers are not installed and the flatpak cannot start in the sandbox. Use `CHROME=/var/lib/flatpak/exports/bin/io.github.ungoogled_software.ungoogled_chromium`, `FIREFOX=/usr/bin/firefox-devedition` and `TMPDIR=$HOME/.cache/claude-tmp` (the flatpak's read-write override), and pass `chromium` or `firefox` so one browser runs at a time.
- **Works inside the sandbox:** `npm install` in `.worktrees/`, the quick checks (`test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:render-build`), and editing.
- **A crashed browser suite leaves its `node serve.mjs` running on port 8080.** The next suite then talks to that stale server (symptoms: `list_photos` reports another suite's folder, "no such photo", the library tests fail). Before a run, `ps -eo pid,args | grep "[s]erve.mjs"` and kill only the ones you started.
- **`test:render-build` takes more than 120 s**: use a longer timeout or let it run in the background.

## Layering

Dependencies point down only:

```
main.js (boot, wire)
  └ ui/        panels, simple mode, interactions, dialogs, Claude panel
      └ app/   actions, export, library, history, render scheduling
          └ core/   state, model (recipe, looks), analysis
              └ gpu/   shaders, engine, pure maths
```

The shared editor state (`P`, `S`, `img`, `store`) is the hard part. It moves first, into `core/state.js`, as exported objects that other modules mutate in place. Do not use `export let` for values that get reassigned, because importers cannot assign to them. Wrap reassigned values in an object (`state.img = …`). The GPU engine instance (`E`, `GL`) is not part of it: see step 1.6.

## Phases

### Phase 0: preparation

| Done | Step | Notes | PR |
|---|---|---|---|
| [x] | 0.1 List every top-level binding in `vignette.js` and which section reads or writes it. Mark the reassigned ones. | Done: [inventory](es-modules-inventory.md). 978 bindings, 31 reassigned, sections form one big cycle. | #21 |
| [x] | 0.2 List every `window.*` global read or written across `js/`, `agent/` and `tests/`. | Done: [inventory](es-modules-inventory.md). `__app` (8 test files) and `__vignetteAgent` (13) are the contracts. | #21 |
| [x] | 0.3 Make `serve.mjs`, the Render build and `sw.js` serve `.js` module files correctly. Confirm modules and module workers load. | Nothing to change. A probe worked in Chromium and Firefox, including `crossOriginIsolated` in the module worker. | #21 |
| [x] | 0.4 Decide the folder layout and record it here. | Decided below ("Folder layout"). | #21 |

#### What Phase 0 found

1. **The sections are not layered today.** Nearly every section uses every other (one cycle of 23 sections). Each extraction has to move a few helpers down first. The plan below is reordered for that: helpers and state before the GPU engine and the model.
2. **31 bindings are reassigned** (`P`, `lutKey`, `uploaded`, `lastPipeKey`, `maskSeq`, `reduceMotion` and others). They go on a state object. `P` must always be read as `state.P`.
3. **Three node tests read `js/vignette.js` as text** (`test:impulse`, `test:descreen`, `test:auto`) and two `eval` the stack scripts (`test:stack`, `test:superres`). They must be repointed in the PR that moves what they read.
4. **The impulse and descreen worker is built from `Function.toString()`.** Those functions must stay self-contained when moved.
5. **`window.__app` and `window.__vignetteAgent` are the test and agent contracts.** Keep them until the end, and build them from imports.
6. **Classic workers use `importScripts`.** Each must become a module worker in the same PR as its scripts. Both browsers support module workers.

#### Folder layout

```
js/
  main.js              entry module: imports, wire(), boot
  core/                no DOM at import time where possible
    util.js            clamp, lerp, el, $, icon, sub
    state.js           S, P, store and the reassigned lets
    model.js           recipe, looks, colour maths
    analysis.js        masks, horizon, heal sources, EXIF
    demo.js            built-in photographs
  gpu/
    shaders.js         GLSL sources
    engine.js          Engine(): targets, programs, passes
  app/                 gl.js (the E instance), render, history, library, stacking, raw, formats, export, actions, tools, 2D fallback
  ui/                  components, panels, simple mode, interactions, dialogs
  layers.js stack.js superres.js formats.js pwa.js and the workers stay where they are
```

Folders are a guide, not a rule: move a file if a step shows it fits better elsewhere, and record it in the Log.

### Phase 1: bridge, state and leaf modules

Goal: the page loads `js/main.js` as a module, which imports the extracted modules and then runs the rest of `vignette.js` unchanged.

| Done | Step | Model | Approx. lines (now) | PR |
|---|---|---|---|---|
| [x] | 1.1 Switch `index.html` to `<script type="module" src="js/main.js">`, and have `main.js` `import './vignette.js'`, so `vignette.js` becomes a module too. This is the bridge: the legacy code reaches each extracted module with `import`, which a classic script cannot do, and rule 2 rules out globals. `vignette.js` is already `'use strict'`, so strict mode changes nothing. Check load order: `layers.js` (classic) still runs first; `agent/vignette-webmcp.js` starts on `DOMContentLoaded`, which fires after deferred modules have run, so `window.__vignetteAgent` exists in time; check `pwa.js`. The `ResizeObserver` snippet at the top of `vignette.js` (keeps `--toph` equal to the top bar height) would now run after parsing: move it to a small classic script loaded before the module, or check the top bar does not shift on load. | Opus | n/a | #22 |
| [x] | 1.2 `core/util.js`: `clamp`, `lerp`, `$`, `el`, `icon` (lines 1578–1582) and `sub` (4986). Used by every section and by the engine. | Sonnet | n/a | #23 |
| [x] | 1.3 `gpu/shaders.js`: GLSL sources (`GLSL_COMMON`, `FS_*`). Pure data, no imports. | Sonnet | 5–1259 (part) | #23 |
| [x] | 1.4 `core/demo.js`: built-in photographs (`DEMO_COMMON`, `DEMO`, `DEMO_ORDER`). No dependencies. Leave `paintDemo2D` for the 2D fallback step (2.8). | Sonnet | 1260–1574 | #23 |
| [x] | 1.5 `core/state.js`: `store`, `S`, `P`, the 31 reassigned bindings that more than one section uses (see inventory), and `LIB`, `RAW`, `FMT`, `__last`. `P` becomes `state.P` (scripted rename, see rule 1). Largest and riskiest step; split it into two PRs (reads first, then the writers) if the diff passes a few hundred lines. | Opus | part of 2531–3575 | #24 |
| [x] | 1.6 `gpu/engine.js`: `Engine()` only. It must not import `state.js`: that would point `gpu/` up at `core/`, and becomes a cycle as soon as something that `state.js` imports also needs the engine. Pass `P`, or the values the engine reads from it, as arguments. The instance (`E = Engine(glc, FORCE)`, `GL = E.ok`) goes to `app/gl.js`, which reads the `#gl` canvas at load, so it does not belong in `core/`. Needs `clamp` and `sub` from 1.2. | Opus | 5–1259 (rest) | #24 |
| [x] | 1.7 `core/model.js`: first move or inject its upward edges (`screenFor`, `cpuReadable`, `frame`, `isRaster`, `layerTex`, `cap`, `skinMask`, `finishMask`, `keepLargest`). Repoint `test:auto`. | Split | 1575–2411 | #26 |
| [x] | 1.8 `core/analysis.js`: depends on the model and uses `__last` (from actions); do after 1.5 and 1.7. | Sonnet | 2412–2530 | #26 |

Checkpoint after 1.8: if no extra cycles were needed and the diffs stayed mechanical, continue. Otherwise apply the stop rule. Keep `window.__app` and `window.__vignetteAgent` working throughout.

### Phase 2: data and decoding

| Done | Step | Model | Approx. lines (now) | Extra suite | PR |
|---|---|---|---|---|---|
| [x] | 2.1 `app/render.js` and `app/history.js`: the rest of the app core section once state has moved (render scheduling, tweens, thumbnails, history, the impulse and descreen pool). Keep the pool's functions self-contained (rule 7). | Split | 2531–3575 (rest) | `test:impulse`, `test:descreen` | #28 |
| [x] | 2.2 `app/library.js`: IndexedDB, blob store, thumbnails. | Sonnet | 3576–4216 | `test:library`, `test:library-select` | #29 |
| [x] | 2.3 `app/stacking.js`: `stackPhotos()` glue (leave `stack-worker.js` as it is: it becomes a module worker in 2.7, with `stack.js` and `superres.js`). | Sonnet | 4217–4522 | `test:stack-e2e`, `test:superres-e2e` | #30 |
| [x] | 2.4 `app/raw.js`: camera RAW decoding glue. | Sonnet | 4523–4756 | e2e | #31 |
| [x] | 2.5 `app/formats.js`: TIFF, HEIF and SVG decode (`decodeOriginal()`). | Sonnet | 4757–4894 | `test:formats`, `test:svg` | #31 |
| [x] | 2.6 `app/export.js`: tiled export, encoders. | Sonnet | 8815–9121 | e2e, `test:svg` | #32 |
| [x] | 2.7 Convert `layers.js`, `formats.js`, `stack.js`, `superres.js` and the workers to modules (drop `window.VignetteLayers`). | Opus | n/a | `test:layers`, `test:vector-layers`, `test:formats`, `test:stack-e2e` | #33 |
| [x] | 2.8 `app/fallback2d.js`: the canvas 2D fallback (`paintDemo2D` and the rest of its section). | Sonnet | 10281–10343 | e2e | #34 |

### Phase 3: UI and features

| Done | Step | Model | Approx. lines (now) | Extra suite | PR |
|---|---|---|---|---|---|
| [x] | 3.1 `ui/components.js`: slider and shared panel components. | Sonnet | 4895–5383 | e2e | #35 |
| [x] | 3.2 `ui/frames.js`: frames, borders, date stamp, text. | Sonnet | 1843–2089 | e2e | #36 |
| [x] | 3.3 `ui/masks.js`: masks, geometry, viewport tools, overlay. | Sonnet | 6067–6190 | e2e | #37 |
| [x] | 3.4 `ui/layers-panel.js`: image, text and shape layer UI. | Sonnet | 6191–6819 | `test:layers`, `test:vector-layers` | #38 |
| [x] | 3.5 `ui/interactions.js`: pointer handlers, overlay, hold to compare, touch, spring, steerable looks. | Sonnet | 6820–7134 | e2e | #39 |
| [x] | 3.6 `ui/claude.js`: in-app Claude panel. | Sonnet | 7135–7552 | e2e | #41 |
| [x] | 3.7 `ui/vibe.js`: match a vibe. | Sonnet | 7553–7862 | e2e | #42 |
| [x] | 3.8 `ui/templates.js`: story and carousel templates. | Sonnet | 7863–8253 | e2e | #43 |
| [x] | 3.9 `ui/simple.js`: simple mode. | Sonnet | 5384–5819 | e2e | #44 |
| [x] | 3.10 `ui/actions.js` (planned as `app/actions.js`): Auto, copy and paste, share link, dialogs. | Split | 8254–8814 | e2e | #45 |
| [x] | 3.11 `ui/onboarding.js`: the first thirty seconds, captions, "Develop it for me". | Split | 2657–3036 | e2e, `test:pointer`, `test:photo-info` | #46 |
| [ ] | 3.12 `ui/palette.js`: the command palette (`CMD_EXTRA`, `MODK`, `commands`, `showPanel`, `fuzzy`, `openPalette`) and the shortcuts sheet (`openKeys` and its Ctrl K listener). Do first of 3.12–3.16: the later sections push onto `CMD_EXTRA`. | Split | 2699–2835, 2895–2916 | e2e | |
| [ ] | 3.13 `ui/photo-menu.js`: reset, delete and paste onto many (`edited`, `resetEdits`, `deletePhoto`, `pasteMany`, `resetMany`) and the ⋯ menu (`photoMenu`, `moreBtn`). | Sonnet | 2836–2894 | e2e | |
| [ ] | 3.14 `ui/cull.js`: compare and survey (`focusSharp`, `sharpBadges`, `claudeCull`, `cmpShell`, `openCompare`, `openSurvey`). | Sonnet | 2917–3075 | e2e | |
| [ ] | 3.15 `ui/batch.js`: conversational batch editing in the library (`batch*`, `LIBU`, `buildLibAsk`, `openBatch`). | Sonnet | 3076–3252 | e2e | |
| [ ] | 3.16 `ui/refine.js`: refined masks (guided filter, `bandSolve`, `refineRaster`, `applyEdge`, `addDetected`, the snapping brush, overlay modes, `buildMaskEdge`). `showMasksPanel` reads the reassigned `mtab` and `rtab`, so it stays and is handed over. | Sonnet | 3253–3411 | e2e | |

### Phase 4: tools, boot, cleanup

| Done | Step | Model | Notes | PR |
|---|---|---|---|---|
| [ ] | 4.1 `app/tools.js`: move `makeTools()` (shared by the in-app panel and agents). | Split | Check `agent/vignette-webmcp.js` and `test:webmcp-native`. | |
| [ ] | 4.2 `agent/vignette-webmcp.js` to a module that imports the tools instead of reading globals. | Opus | `test:relay-e2e`, `test:relay`. | |
| [ ] | 4.3 Move `wire()` and boot into `main.js`; remove the IIFE wrapper. `vignette.js` should be gone or tiny. | Sonnet | 10344–10506 | |
| [ ] | 4.4 Remove the leftover `window.*` globals and fix `AGENTS.md`, `README.md` and this doc. Run the full suite once in both browsers. | Sonnet | | |

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| Shared reassigned variables do not work across modules | Put them in `state.js` objects (see Layering); find them in step 0.1. |
| Circular imports | Move the shared piece down a layer first; check with a quick import-graph script. |
| Script order changes (modules are deferred and strict) | Step 1.1 is isolated; the e2e suite covers boot. |
| Missing file in the service worker or Render build | `test:pwa` and `test:render-build` in every PR. |
| Slower cold start from many requests | The service worker precaches everything; measure after Phase 2, and consider a `modulepreload` list if it matters. |
| Large PRs that are hard to review | One module per PR; moves only, no behaviour changes. |
| Parallel agents touching the same lines | Work in order of the tables; do not start a step while an earlier one that touches the same section is open. |

## Done when

- `js/vignette.js` no longer exists (or is under about 300 lines of boot).
- No file under `js/` is over about 1,500 lines.
- No `window.*` globals are used between our own files.
- `npm test` is green in Chromium and Firefox, and CI is green.
- `AGENTS.md` and `docs/architecture.md` describe the module layout.
- `audit-vignette` and `verify-vignette` skills are updated for the new changes.

## Log

| Date | Note |
|---|---|
| 2026-12-16 | Plan written. Line counts come from the section headers in `js/vignette.js` at commit `ee7851e`. |
| 2026-12-16 | Phase 0 done (inventory, globals, serving probe, layout). Finding: sections form one dependency cycle, so Phase 1 is reordered (util, shaders, demo, state, engine, model, analysis). Line ranges are from commit `5b202f3`. |
| 2026-12-16 | Review of Phase 0: `E` and `GL` moved out of `state.js` (a cycle with the engine), 1.1 now says `vignette.js` becomes a module, rule 1 allows the scripted `state.P` rename, and steps added for the rest of app core (2.1) and the 2D fallback (2.8). Phase 2 renumbered. |
| 2026-12-16 | 1.1 done: `js/main.js` imports `vignette.js` as a module. Kept the `--toph` snippet in place (only the Library overlay uses it, with a 44px fallback). |
| 2026-12-16 | Added the Model column and "Models and how to run a step": Sonnet for mechanical moves, Opus for state, engine, workers and the agent contract, Split (Opus cut list and review, Sonnet sub-agent edit) for the large moves with judgment calls. |
| 2026-12-16 | Worktrees go in `.worktrees/` (a probe there could read, write and run node tests in the sandbox, but not `git add`). Added the sub-agent brief checklist. |
| 2026-12-16 | 1.2–1.4 done in one PR (three commits): `core/util.js`, `gpu/shaders.js`, `core/demo.js`. The shader sources interpolate `MAXM`, `LUT_N`, `FILM_W` and `PIVOT`, so those (and `MASK_RES`) moved to a new leaf `core/constants.js`, which `shaders.js` imports; `STRIPE_TILE` and `LLF_K` are exported from `shaders.js`. `DEMO_COMMON` stays private to `demo.js`. `test:auto` now reads `util.js` and `constants.js` as well as `vignette.js`. Imports sit at the top of `vignette.js`, outside the IIFE, because `import` cannot appear inside it. |
| 2026-12-16 | 1.5 and 1.6 done in one PR (three commits). `core/state.js` holds `store` (with `STORE_SLUG`, `OLD_SLUG` and the key migration), `S`, `LIB`, `RAW`, `FMT`, `__last` and `state`. `state` has the 20 reassigned bindings that another section reads or writes (`P`, `lutKey`, `maskSeq`, `instantMode`, `reduceMotion`, `uploaded`, `dirtyStage`, `lastPipeKey`, `tweens`, `thumbJobs`, `SL`, `textHits`, `ghostT`, `dlgEl`, `expUrl`, `askCtl`, `EXPORT_TILE`, `showBusy`, `CV`, `r2d`); the other 11 are private to one section and stay `let` until their section moves. The rename was done by a scope-aware script (acorn and eslint-scope, in the PR description), so a declaration became `state.NAME = init` in its old place and values are still computed in the same order; it was one PR, not two, because the scripted commit is reviewed by rerunning the script. `Engine()` needed only `clamp` and shader and constant imports (the inventory's `P`, `E` and `sub` were its own locals), so it takes nothing extra. `app/gl.js` holds `FORCE`, `glc`, `E` and `GL`; `vignette.js` no longer imports the shaders. |
| 2026-12-16 | 1.7 and 1.8 done in one PR (two commits), each edit by a Sonnet sub-agent from an Opus cut list (in the PR description). `core/model.js` took the model section plus five helpers moved down from above it: `finishMask` and `keepLargest` (analysis), `isRaster` (masks), `cpuReadable` (app core) and `skinMask` (onboarding). Four upward edges are injected instead: `E` and `GL` (`app/gl.js`), `layerTex` (layers UI) and `screenFor` (app core; it needs `screenEst`, which moves with the descreen worker in 2.1). `vignette.js` hands them over with `bindModel()` as its first statement; only function bodies read them. `core/analysis.js` needed nothing injected. Checkpoint: no extra cycles, diffs stayed mechanical, so Phase 2 goes ahead. |
| 2026-12-16 | 2.1 done in one PR (three commits), the moves by a Sonnet sub-agent from an Opus cut list (in the PR description). The impulse and descreen pool is a leaf with no imports, so it became its own module, `app/cleanup.js` (tests `test:impulse` and `test:descreen` read it there); `screenFor` is still handed to `core/model.js` by `bindModel()`, because `core/` must not import `app/`. `app/render.js` took render scheduling, the view's geometry, the source passes (impulse, descreen, stripes, deblock, HDR), `renderWith`, `renderMain`, tweens and the thumbnail queue, plus the app core constants they need (`ovc`, `viewEl`, `appEl`, `isPhone`, `coarse`, `DPR`, `PROXY_MAX`, the pipes, `syncers`, `syncAll`, `cropMode`). `app/history.js` took the undo history. The view loop (`frame`, `drawView`), `runThumbJob`, the scopes, `compareSnap` and the intro stay in `vignette.js`: they call the panels, overlay, wipe and looks UI, so they move with the UI in Phase 3. Upward edges are handed over like `bindModel()`: `bindRender()` (6: `busy`, `frame`, `baseFor`, `freeBase`, `frameLayout`, `render2D`) and `bindHistory()` (8: `toast`, `sampleStore`, `libSave`, `libDirty`, `syncModDots`, `renderHistory`, `hideInvite`, `syncCta`). `bindHistory()` runs after `sampleStore` is declared, since a `const` cannot be handed over before its line (the e2e suite caught this; a `bind*` call must come after every `const` it names). `raf`, `snapKey` and `stampGen` became `state` properties (scripted, as in 1.5). History's 8 upward edges are UI hooks that will stay injected after Phase 3 too, since `app/` cannot import `ui/`. |
| 2026-12-16 | 2.2 done. The library section is mostly grid UI, so only its storage moved to `app/library.js`: the labels and `uid`, the IndexedDB open and migration, `libTx`, `dbPut/Get/Del/All`, `libUsage`, the records (`libMeta`, `recOf`, `restoreP`, `imgFromRec`, `libSave`), `smallCanvas`, `blobOf`, `libAdd`, `libDirty` and the thumbnail queue (`libQueue`, `libPump`, `libCanvas`, `libRenderThumb`). `libLoad`, `libUnload`, `libTrimOpen`, `libOpen` and `libBoot` stay: they need the decoders (2.5) and the grid, strip and folders UI. Seven upward edges are handed over by `bindLibrary()`: `toast`, `syncLibNote`, `makeImage`, `sidecarQueue`, `libTile`, `applyCov`, `cpuRender`. `app/history.js` now imports `libSave` and `libDirty` from the library, so they left `bindHistory()`. |
| 2026-12-16 | 2.3 done. `app/stacking.js` took the worker handle (`STACK`, `stackKill`, `stackWorker`, `stackJob`), `stackPhotos`, `stackBase`, `bicubicUp`, `baseFor` and `freeBase`. `compareBase`, `stackSummary` and `libStackDialog` stay in `vignette.js`: they are UI (split view, dialog). `baseFor` and `freeBase` are still handed to `render.js` by `bindRender()`, since `render.js` cannot import a module that imports it. Nine upward edges come in through `bindStacking()` (`toast`, `busy`, `makeImage`, `decodeOriginal`, `openFiles`, `renderSnaps`, `renderHistory`, `compareBase`, `SRC_MAX`), called right after `SRC_MAX` is declared. Done on Sonnet, no sub-agent. |
| 2026-12-16 | 2.4 and 2.5 done in one PR (two commits, plus a one-line fix). `app/raw.js` took the RAW section (RAW sniffing, `decodeRaw`, the float curve fit, `sourceOfDecoded`) and also `headBytes` and `plainTiff`, which the TIFF sniffer shares: that keeps `formats.js` above `raw.js`. `app/formats.js` took `decodeOriginal`, the alpha helpers incl. `applyCov`, SVG, and TIFF/HEIF decoding. `svgSizeDialog` stays in `vignette.js` (UI). `fitRawCurve` has to be exported because `window.__app` lists it; the first test run showed this as a page load error. `bindLibrary()` and `bindStacking()` still hand over `applyCov` and `decodeOriginal` (a later cleanup can import them). `test:svg` "it opens at the size chosen" fails in headless Firefox without a GPU on `main` too. Done on Sonnet, no sub-agent. |
| 2026-12-16 | 2.6 done. `app/export.js` took the export section above the dialog (`state.EXPORT_TILE`, `fullOutSize`, `originalSource`, `renderTiled`, `renderTiledSync`, `exifSegment`, `withExif`, `exportDims`, `exportOutDims`, `encodeTo`, `coverInto`, `renderExport`, `exportName`) plus the helpers it needs from elsewhere: `canvasBlob`, `rawOf`, `cornerMark`, `composePair`, `fileBase` (app core and the Claude section) and `CRC_T`/`crc32` (the zip writer, which now imports `crc32`). `expSeq` is reassigned by the dialog, so it became `state.expSeq` (scripted). The dialog, `EXP`, `exportReward` and `exportReplay` stay in `vignette.js` (UI). Nine upward edges come in through `bindExport()` (`APP_NAME`, `APP_SLUG`, `frameLayout`, `composeFrame`, `layerTex`, `sharpLayersAt`, `layersReady`, `libOriginal`, `cpuRender`), called after `APP_SLUG` is declared. The step's line range in the table was stale (original numbering). Chromium and Firefox e2e (111/111), `test:svg` and `test:pwa` pass. Done on Sonnet, no sub-agent. |
| 2026-12-16 | 2.7 done. `layers.js`, `stack.js`, `superres.js` and `formats.js` became modules by the smallest change: each IIFE now returns its object, exported as `VL`, `VignetteStack` and `VignetteFormats` (`superres.js` imports `stack.js` and still adds `superres` to its `Job`). `index.html` no longer loads `layers.js`; `vignette.js`, `core/model.js`, `app/render.js` and `gpu/engine.js` import `VL` (a leaf with no imports, so the engine may import it). `window.VignetteLayers`, `VignetteStack` and `VignetteFormats` are gone. Both workers are module workers (`{ type: 'module' }`), and the page fallbacks use `import()`. One behaviour had to change: a module worker has no `importScripts`, and the vendored decoders are classic scripts (`libheif.js` declares `var libheif`, which `import()` would not expose), so `formats.js` fetches them and runs them in global scope with an indirect `eval` when there is no `document`; on the page they still load with a `<script>` tag. `test:stack`, `test:superres` and `test:superres-e2e` import the modules instead of evaluating them. Chromium and Firefox: e2e 111/111, `test:formats`, `test:stack-e2e`, `test:layers`, `test:vector-layers`, `test:superres-e2e`, `test:pwa`, `test:render-build` pass, and a probe of the page-side fallbacks (decoders loaded on the page, no globals left) passed in both. |
| 2026-12-17 | 2.8 done. `app/fallback2d.js` took the whole no-WebGL2 section: `paintDemo2D`, `geo2D`, `LIN8`, `cpuRender`, `render2D`, `view2D`, `small2D`. It imports only downward (`core/`, `app/gl.js`, `app/render.js`), so no upward edge is added; `cpuRender` left `bindLibrary()` and `bindExport()` (both import it now). `render2D` is still handed to `render.js` by `bindRender()`, since `fallback2d.js` imports `render.js`. No suite runs the 2D path, so a scratch probe disabled WebGL2 in Chromium: the demo photo draws and the page has no errors (it caught `render2D` missing from `bindRender()` once, which the e2e suite does not notice). `sw.js` precaches the new file. e2e 111/111 in Chromium and Firefox, `test:pwa`, `test:svg` (Chromium), quick checks pass. Done on Sonnet, no sub-agent. |
| 2026-12-17 | 3.1 done. `ui/components.js` took the slider and shared panel pieces: `slider`, `ZONE_W`, `pslider`, `seg`, `ibtn`, `SEC`, `section`, `resetKeys` and `syncModDots` (with its `syncers.push`). `lumHist` (filled by the scopes in `vignette.js`, read by the slider's drag histogram) is now declared in `components.js` and imported by `vignette.js`; it is never reassigned. No new upward edges: `bindHistory()` still hands `syncModDots` to `history.js`, now imported from the module. The step's line range in the table was stale. e2e 111/111 in Chromium and Firefox, `test:pwa` and the quick checks pass. Done on Sonnet, no sub-agent. |
| 2026-12-17 | 3.2 done. `ui/frames.js` took the whole frames section: `PAPER`, `frameLayout`, `framePaper`, `rrect`, the `paint*` routines, `dateString`, `fontFor`, `frameOnScreen`, `drawFrameOverlay`, `composeFrame`, `loadFonts`, the Frame pane (`frameTile`, `buildFramePane`, `addText`), `TPL` with `applyTemplate`, `refreshTemplateTiles`, `templateTile` and the Pro `buildFrameSection`. `APP_NAME` moved down to `core/constants.js` because `TPL` reads it at import time (`vignette.js` and `bindExport()` still get it from there). Four upward edges come in through `bindFrames()`: `toast`, `dial`, `maxCrop`, `shimmer`; `frameLayout` is still handed to `render.js` and `export.js` by their `bind*` calls. The step's line range in the table was stale. Done on Sonnet, no sub-agent. |
| 2026-12-17 | 3.3 done. `ui/masks.js` took the tool switching (`selMask`, `TOOL_HINT`, `setTool`, `buildToolbar2`), the Masks panel (`addMask`, `buildMasks`), the Crop and geometry panel (`maxCrop`, `refitCrop`, `buildGeo`), the screen/photo coordinates (`Hcur`, `scr2out`, `out2scr`, `scr2src`, `src2scr`, `proxyColorAt`), zoom (`setZoom`, `zoomFit`, `zoom100`), the brush stamp (`brushRadiusSrc`, `stamp`) and the crop and mask handle hit tests and drag (`gizmoHit`, `radialHandles`, `cropHit`, `dragCrop`). Scoped down from the step's title: the pointer handlers (`pointerdown`, `pointermove`, `endPtr`, `wheel`) and `drawOverlay` stay in `vignette.js`, because they read `gest`, `hover`, `ptrs` and the layer box, and call the wipe, touch and steering code; they move with the interactions in 3.5 (the layer box with 3.4). Nine upward edges come in through `bindMasks()`: `toast`, `endIntro`, `hint`, `addDetected`, `blurBackground`, `selectByDescription`, `buildMaskEdge`, `autoLevel` and `cropTab`. `cropTab(on)` is new: `setTool` used to assign the reassigned lets `mtab` and `rtab` directly, so that bit of tab switching became a small function in `vignette.js` with the same logic. `maxCrop` is now imported from the module for `bindFrames()`. The step's line range in the table was stale. Done on Sonnet, no sub-agent. |
| 2026-12-17 | 3.4 done. `ui/layers-panel.js` took the layer editing and UI: `selLayer`, `layerName`, `addLayer`, `addVectorLayer`, the layer-mask helpers (`layerMaskHead`, `layerMaskEnd`, `dropLayerMask`, `LAYER_MASKS`, `setLayerMask`), `applyLayerPreset`, `moveLayer`, `removeLayer`, `layerAspect`, the Layers panel (`buildLayers`) and the box on the photo (`layerBox`, `layerDown`, `layerMove`, `drawLayerBox`). Scoped down from the step's range: the layer textures (`layerTexes`, `vecTexes`, `layerTex`, `loadLayer`, `layerSource`, `trimLayerTex`, `sharpLayersAt`, `layersReady`) stay in `vignette.js`, because they are GPU resources that `bindModel()` and `bindExport()` already take from there. Eleven names are exported (the ones `vignette.js` still calls: the pointer handlers, the overlay, `makeTools()` and the agent hooks). Eleven upward edges come in through `bindLayersPanel()`: `toast`, `busy`, `pickFile`, `hint`, `setRightTab`, `setMobileTab`, `layerSource`, `layerTexes`, `trimLayerTex`, `refineRaster` and `rtabIs`. `rtabIs(id)` is new: `addLayer` and `addVectorLayer` read the reassigned `rtab`, so the two `rtab !== 'layers'` tests became `!rtabIs('layers')`, the same logic as `cropTab` in 3.3. The call sits after `layerTexes` is declared. The step's line range in the table was stale. e2e 111/111 in Chromium and Firefox, `test:layers`, `test:vector-layers`, `test:pwa` and the quick checks pass. Done on Sonnet, no sub-agent. |
| 2026-12-17 | 3.5 done. `ui/interactions.js` took the pointer handlers (`pointerdown`, `pointermove`, `endPtr`, `wheel`, with `ptrs`, `gest`, `hover`) and `drawOverlay` that 3.3 left behind, and the whole direct-interactions section: the `spring` helper, hold to compare (`wipe*`), touch to adjust (`target*`, `colorOverlay`), paint light and shadow, the loupe, `lightUp`, `shimmer`, `edgeGlow`, `stepFx`, pan inertia, `drawDirect`, the gesture dispatch (`directDown`, `directMove`, `directUp`) and the steerable looks. Fourteen names are exported (the ones `vignette.js` still calls) plus `hoverAt()`, a getter, since the keyboard's zoom shortcut reads the reassigned `hover`. `LOOK_AMT0` moved down to `core/constants.js` (a plain constant that the module and the looks UI both read). Eleven upward edges come in through `bindInteractions()`: `endIntro`, `hideInvite`, `readoutAt`, `sfx`, `renderStrip`, `snapStroke`, `toast`, `objectAt`, `hint`, `hPanNote` and `hHeld`. `hPanNote()` and `hHeld()` are new: the pointer handler used to set the keyboard's reassigned `hPanned` when `hDown` was held, so that line became a small function in `vignette.js` with the same logic (as `cropTab` in 3.3). The step's line range in the table was stale. Done on Sonnet, no sub-agent. |
| 2026-12-17 | 3.6 done. `ui/claude.js` took the Claude panel and asking: the suggestion chips, `syncAskPanel`, `toggleClaude`, `showAsk`, `askUI`, `headline`, `lastLine`, `askShown`, `askDismiss`, `askDetails`, `placeFix`, `renditionBlob`, `fitWH`, `renderedStats`, `stateForClaude`, `ADJ_DOC`, `buildPrompt`, `ASK_ERR`, `askClaude`, and the `mockSample` test double. Scoped down: `makeTools()` and its helpers (`vecState`, `vecFromTool`, `lineFrom`, `tweenMask`) stay in `vignette.js` for step 4.1. `askBusy` and the other reassigned `ask*` lets are private to the module; the outside reads them through `askIsBusy()` and the mock resets them with `askReset()` (small functions, as `hoverAt()` in 3.5). Sixteen upward edges come in through `bindClaude()`: `toast`, `hint`, `cap`, `ctaChips`, `developShow`, `endIntro`, `ghostClear`, `layersReady`, `makeTools`, `openDialog`, `pointDone`, `scopeFresh`, `showTools`, `syncClaudeUI`, `syncCta`, `vecState` (all function declarations, so the call sits with the other `bind*` calls). The step's line range in the table was stale. Done on Sonnet, no sub-agent. |
| 2026-12-17 | 3.7 done. `ui/vibe.js` took the whole "S2. Match a vibe" section: `MY_FAM`, `vibeName`, `lookFromRecipe`, `refineLook`, the kept-look storage (`lookRec`, `saveLook`, `deleteLook`, `lookFromRec`, `loadSavedLooks`, `VIBE`, `imgLookKey`, `attachPhotoLooks`, `persistPhotoLooks`), `addProLookTile`, `makeVibe`, `openVibe` and `wireVibeDrop`. Seven names are exported (the ones `vignette.js` still calls; `makeVibe` and `openVibe` also feed `window.__app`). The measuring helpers (`zoneStats`, `statsOfBlob`, `lookTransfer`) stay in `vignette.js`. Thirteen upward edges come in through `bindVibe()`: `toast`, `pickFile`, `openDialog`, `closeDialog`, `buildCells`, `layoutStrip`, `registerClaudeLooks`, `lookCanvas`, `lookTransfer`, `statsOfBlob`, `zoneStats`, `claudeJSON`, `clMsg`. The call sits after `const clMsg` (the first run threw a TDZ error at load, which the e2e suite caught). The e2e suite never runs the vibe flow, so a scratch probe ran `makeVibe` on a generated picture in Chromium: the look is made and its tile added. The step's line range in the table was stale. e2e 111/111 in Chromium and Firefox, `test:pwa`, `test:render-build` and the quick checks pass. Done on Sonnet, no sub-agent. |
| 2026-12-17 | 3.8 done. `ui/templates.js` took the "Templates for posting" section: `STORY`, `STORY_PAPERS`, `storyCells`, `drawCover`, `renderPhotoCanvas`, `composeStory`, `storyPool`, `openStory`, `carouselSlices` and `openCarousel`. Scoped down from the step's title: the "edit a set" carousel (the five to ten photo set editor above it) and `TPL` (frame templates, moved in 3.2) are separate features and stay where they are. Two names are exported (`openStory`, `openCarousel`; both also feed `window.__app`). Seven upward edges come in through `bindTemplates()`: `APP_SLUG`, `toast`, `openDialog`, `deliver`, `makeZip`, `withPhoto`, `renderCanvas`; the call sits next to `bindFrames()`, after `APP_SLUG` is declared. The step's line range in the table was stale. Done on Sonnet, no sub-agent. Found, not fixed (moved unchanged): `openStory` draws the picker thumbnails with `createImageBitmap(img.lib.thumb || img.lib.thumb0).then(...)` and no `.catch`, so a failed decode leaves a blank thumbnail and an unhandled rejection. Worth a `.catch` in a later cleanup step (4.4). |
| 2026-12-17 | 3.9 done. `ui/simple.js` took the whole "Simple mode" section (and the `INK` helper above it, which only the dial uses): the sound ticks (`SFX`, `sfx`, `setSound`), the dial, the look strip and its intensity bar, the Simple tools and panes (`PANES`, `buildSimple`, `setSTool`), the crop pane, `setMode`, and the invitation (`showInvite`, `heroStart`, `hideInvite` and the tile helpers). Eighteen names are exported (the ones `vignette.js` still uses). Eleven upward edges come in through `bindSimple()`: `endIntro`, `lookCanvas`, `hint`, `blurBackground`, `autoLevel`, `setSplit`, `layout`, `syncCta`, `syncFolders`, `toast`, `selectImage`; the call sits where the section was, after `lookCanvas` is declared. `vibe.js` and `frames.js` still get `buildCells`, `layoutStrip` and `dial` through their own `bind*()` calls, because `simple.js` imports `vibe.js` (a direct import back would be a cycle). The module's top-level statements (`SFX`, the `pointerdown`/`keydown` listeners, `S.stool` and friends, `state.SL = null`) now run when it is imported, before `vignette.js`'s body. The step's line range in the table was stale. Done on Sonnet, no sub-agent. Found, not fixed (moved unchanged): `heroStart` reschedules itself with `setTimeout` (`heroStart.t`) and stops only when its next tick sees `#invite` hidden or the hero detached, so after the invite closes one more tick (up to 2.4 s) runs and does nothing. Worth a `clearTimeout(heroStart.t)` in `hideInvite()` in a later cleanup step (4.4); it changes behaviour slightly, so not done in a move. Raised by the automated PR review, the rest of which did not hold up. |
| 2026-12-17 | 3.10 done, the edit by a Sonnet sub-agent from an Opus cut list (in the PR description). The module is `ui/actions.js`, not `app/actions.js`: all of it is dialog UI, and it imports `ibtn`, `seg`, `slider`, `askShown`, `setTool`, `openStory`, `sfx` and `shimmer` from `ui/`, which `app/` must not. It took Auto (`runAuto`, `AUTO_INSTANT`, `autoTilt`), the dialogs (`openDialog`, `closeDialog`, `openAbout`, `openRelay` with its `vignette-relay` listener), the share link (`recipeCode`, `applyCode`, `openShare`), `renderCanvas`, `fmtBytes`, the export dialog (`EXP`, `openExport`, `exportReward`, which 2.6 left behind) and copy and paste by group (`CLIP_DEFAULT`, `groupList`, `copySettings`, `pasteGroups`, `pasteSettings`, which sat in the onboarding section). Scoped down: `makeTools()` and its helpers (`vecState`, `vecFromTool`, `lineFrom`, `tweenMask`) stay for 4.1, and `pasteMany` and the reset and delete actions stay with 3.11. `APP_SLUG` moved down to `core/constants.js` because `EXP` reads it at import time. Eighteen names are exported; fourteen upward edges come in through `bindActions()`: `LV`, `SAMPLE_ORDER`, `SRC_MAX`, `SYNC_GROUPS`, `claudeOK`, `canReplay`, `endIntro`, `exportReplay`, `renderLibFoot`, `sceneGuess`, `selectImage`, `subjectLift`, `toast`, `writeAlt`. `bindTemplates()`, `bindClaude()` and `bindVibe()` still hand over `openDialog`, `closeDialog` and `renderCanvas`, because `ui/actions.js` imports their modules. The e2e suite does not click About, Share, Copy, Paste or the export dialog's Save, so a scratch probe did in Chromium: all work, no page errors. e2e 111/111 in Chromium and Firefox, `test:relay-e2e`, `test:pwa`, `test:render-build` and the quick checks pass. The step's line range in the table was stale. Found, not fixed (moved unchanged; raised by the automated PR review, the rest of which did not hold up): `pasteGroups` calls `syncMasks && syncMasks()` with no arguments when the Masks group is pasted, and `syncMasks(img, p)` reads `p.masks`, so that paste throws a TypeError before the tween and commit. Masks is not in `CLIP_DEFAULT`, so only a paste with Masks ticked hits it. Worth `syncMasks(S.cur, state.P)` in a later cleanup step (4.4). |
| 2026-12-17 | 3.11 done, the edit by a Sonnet sub-agent from an Opus cut list (in the PR description). Scoped down: the section the step's line range pointed at had grown to about 1,090 lines holding six features, so `ui/onboarding.js` took only what its header names (370 lines): captions (`cap`), the CTA chips, "Develop it for me" (`developShow`, `fixRecipe`, `sceneGuess`, `subjectLift`, the small-render diff), `showTools` (Claude's tools narrated on the photo), three versions, the edit replay (`canReplay`, `exportReplay`), the heal bar, lens blur, auto level, soft proof (`setProof`), photo info (`fileFacts`, `infoFile`, `openInfo`) and the picker readout. The rest became steps 3.12–3.16 (palette and shortcuts, photo menu, compare and survey, batch, refined masks). Kept in `vignette.js` so listener order stays the same: the heal tool's `viewEl` pointer listeners with `healHover`, `healDrag` and `drawExtra` (heal's capturing `pointerdown` and point-and-say's both call `stopImmediatePropagation`, so registered from a module heal's would win when both are armed), and the Q/P `keydown` listener (it now calls the imported `setProof`). Nineteen names are exported; ten upward edges come in through `bindOnboarding()` (`applyDevelop`, `CL`, `claudeLooks`, `critique`, `endIntro`, `folderFile`, `hint`, `sampleCredit`, `sampleURL`, `toast`), called where the section was, after `const CL`. `bindClaude()`, `bindMasks()` and `bindActions()` still hand over `cap`, `ctaChips`, `developShow`, `showTools`, `syncCta`, `blurBackground`, `autoLevel`, `canReplay`, `exportReplay`, `sceneGuess` and `subjectLift`, now imported, since `onboarding.js` imports their modules. Eleven names left `vignette.js`'s imports. A scratch probe in Chromium ran Fix it, three versions, lens blur and the P and Q keys: all work, no new page errors. e2e 111/111 in Chromium and Firefox, `test:pwa` (both), `test:pointer`, `test:photo-info`, `test:render-build` and the quick checks pass. The step's line range in the table was stale. |
