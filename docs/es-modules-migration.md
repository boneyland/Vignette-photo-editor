# Migrating `js/vignette.js` to native ES modules

Status: **Phase 4 done (4.1 to 4.15; replanned after 4.3); 5.1 and 5.3 done; 5.2 closed, not done** · Last updated: 2026-12-19 · Data: [es-modules-inventory.md](es-modules-inventory.md)

Track progress in the tables below: tick the box and fill in the PR when a step merges. Update "Status" and "Last updated" above in the same PR, and add a dated entry to the [Log](es-modules-log.md).

**Read before every step:** this page down to the end of "Layering" (Rules for every step, Models and how to run a step with the Sub-agent brief, Sandbox and test-running notes, Layering), then your step's row and the [Log](es-modules-log.md) entries it cites. Why, Decisions, Phase 0 and the finished rows are history; skip them.

## Why

`js/vignette.js` is about 10,500 lines in one IIFE with roughly 560 functions sharing one closure.
It is hard to navigate and review, parallel PRs conflict, and a person or agent editing it cannot see what an edit touches.
Native ES modules (`<script type="module">`, no bundler) give explicit imports and exports, load-time errors for a missing export, small files to read, and modules that Node can test directly.

## Decisions

- **No build step.** The project stays clone, `node serve.mjs`, reload. No bundler, no TypeScript, no transpiling.
- **Native ES modules**, loaded from one `<script type="module" src="js/main.js">`.
- **Incremental.** Each step is its own PR, the editor works after every one, and the mixed state (some modules, some legacy IIFE code) is allowed during the migration.
- **Stop rule.** If Phase 1 or 2 shows the shared state is too tangled, stop and fall back to namespace-style scripts (as `js/layers.js` does with `VL`). Nothing done so far is wasted.

## Rules for every step

1. One module (or a small group) per PR.
   Move code without changing it.
   No refactors, renames or fixes in the same PR (except 4.14a–d, which are the fixes parked by earlier steps: they change behaviour on purpose, one fix per commit, and move no code).
   One exception: turning a reassigned binding into a state property (`P` to `state.P`, `lutKey` to `state.lutKey` and so on, step 1.5) is a rename by necessity.
   Do it with a script that skips local bindings of the same name and GLSL text (`\bP\b` matches 444 times in `vignette.js`, not all of them the editor's `P`), commit the script's output on its own, and put the script in the PR description so the reviewer can rerun it.
2. Explicit `import`/`export`.
   No new `window.*` globals.
   Since 4.12 the page sets none of its own; the tests reach it through `tests/hooks.mjs`.
3. Add every new file to `sw.js` `PRECACHE` and make sure the `render.yaml` static build copies it (`test:pwa` and `test:render-build` fail when one is missing).
4. No circular imports. If a move would create one, move the shared piece into a lower module first.
5. Run before merging: `npm run test:chromium` and `npm run test:firefox` (`HEADED=1 xvfb-run -a` without a GPU), plus `npm run lint` and the quick checks (`test:imports`, `test:impulse`, `test:descreen`, `test:auto`, `test:stack`), plus any suite named in the step. CI must be green.
6. Unedited renders must stay pixel-exact, and undo, reload and export must still work. The e2e suite checks these.
7. When a step moves a function that `test:impulse`, `test:descreen`, `test:auto`, `test:stack` or `test:superres` loads from source, repoint that test in the same PR. Keep functions that the impulse and descreen worker builds with `toString()` self-contained.
8. Update `docs/architecture.md` in the same PR as each extraction.
9. Follow the repo's PR workflow: its own worktree and branch, `refactor/esm-<module>`.
   Put the worktree in `.worktrees/esm-<module>` inside the repo (ignored through `.git/info/exclude`), where the sandboxed Bash tool can read, write and run tests; a worktree beside the repo is outside the sandbox.
   The step's own PR updates docs/es-modules-migration.md.

## Models and how to run a step

The Model column in each phase table says which model a step needs:

- **Sonnet**: a mechanical move. Start the session on Sonnet 5.5 (`/model sonnet`) and let it do the whole step: worktree, move, tests, PR.
- **Opus**: the step needs design decisions or a change that tests may not catch (the state rename, the engine interface, the workers, the agent contract). Run the whole step on Opus.
- **Split**: Opus plans and reviews, a Sonnet sub-agent does the edit.
  Start the session on Opus and say "use a Sonnet sub-agent for the edit".
  Then:
  1. Opus creates the worktree (`.worktrees/esm-<module>`) and branch, runs `npm install` in it, reads the code as it is now, and writes the **cut list**: the names that move, the names that are passed in instead of imported (and from where), the import and export lines, the tests to repoint, and anything that must stay self-contained. The cut list goes in the PR description.
  2. Opus spawns the Sonnet sub-agent with a complete brief (see "Sub-agent brief" below). The sub-agent starts with no context, so the brief must stand on its own.
  3. The sub-agent moves the code, updates `sw.js`, `docs/architecture.md` and the repointed tests, and runs the quick checks only (`test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:render-build`). It does not run browser suites, so only one browser runs at a time.
  4. Opus reviews the diff against the cut list (every moved line unchanged, no names left behind, no new globals, no cycles), runs the browser suites itself, then commits and opens the PR.

Write a cut list only when its step starts, from the code at that point: each extraction changes line numbers and which names depend on which, so one written ahead goes stale. A model may be changed for a step when the code shows it is easier or harder than expected; note why in the [Log](es-modules-log.md).

### Sub-agent brief

Every brief for a Split step's sub-agent contains all of these:

1. **Where:** the worktree's absolute path. Work only there; never touch the main checkout.
2. **What:** the cut list, word for word as in the PR description.
3. **Rules:** move without changing (rule 1), explicit imports and exports and no new `window.*` globals (rule 2), add new files to `sw.js` `PRECACHE` (rule 3), no circular imports (rule 4), repoint tests that read moved functions and keep the worker's `toString()` functions self-contained (rule 7), update `docs/architecture.md` (rule 8). Anything the cut list does not cover: stop and ask in the report, do not decide.
4. **Checks to run:** `npm run lint`, `npm run test:imports`, `npm run test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:render-build`, plus a `node --check` on each new or changed `.js` file. No browser suites: Opus runs those after, so only one browser runs at a time.
5. **Git:** read-only only (`git status`, `git diff`).
   Never `git add`, `git commit`, `git stash`, `git push`, `git worktree` or `gh`: Opus does those.
   In the sandbox the worktree's index is read-only anyway.
6. **Sandbox:** inside `.worktrees/` the sandboxed Bash tool can read, write and run the checks.
   If a check still fails with `Operation not permitted`, `Read-only file system` or a missing file that exists, rerun that command with the sandbox disabled, once; this does not extend to the git and `gh` commands in item 5.
   Do not give up on a check, skip it or call it passed without its output.
7. **Report:** the files changed, every name moved (and any in the cut list that were not), each check's result with its last lines of output, and anything blocked or unclear. Report failures as failures.

### Sandbox and test-running notes

Found while running steps locally (Claude Code's sandboxed Bash tool):

- **Sandbox off is required for:**
  - `git worktree add`: `.git/worktrees` is read-only in the sandbox. A sandboxed attempt fails partway and leaves the branch behind.
  - `git push` and `gh` (credentials are in GNOME Keyring).
  - Browser suites: Playwright's bundled browsers are not installed and the flatpak cannot start in the sandbox. Use `CHROME=/var/lib/flatpak/exports/bin/io.github.ungoogled_software.ungoogled_chromium`, `FIREFOX=/usr/bin/firefox-devedition` and `TMPDIR=$HOME/.cache/claude-tmp` (the flatpak's read-write override), and pass `chromium` or `firefox` so one browser runs at a time.
- **Works inside the sandbox:** `npm install` in `.worktrees/`, the quick checks (`test:imports`, `test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:render-build`), and editing.
- **A crashed browser suite leaves its `node serve.mjs` running on port 8080.** The next suite then talks to that stale server (symptoms: `list_photos` reports another suite's folder, "no such photo", the library tests fail). Before a run, `ps -eo pid,args | grep "[s]erve.mjs"` and kill only the ones you started.
- **`test:render-build` takes more than 120 s**: use a longer timeout or let it run in the background.
- **Found in step 5.1 (2026-12-19):**
  - Relay port 9333 is often held by your own relay (the `vignette` MCP server), and the suites refuse to start: run them with `RELAY_PORT=9334`.
  - `xvfb-run` is not installed on this machine, but it has a GPU, so headless Firefox works: run `npm run test:firefox` without `HEADED=1 xvfb-run -a`.
  - Adding a package (`npm install --save-dev …`) needs the sandbox off: the npm cache is read-only inside it. `npm install` from the lock file works inside.
  - `git add` and `git commit` in a worktree need the sandbox off too (the worktree's index is read-only inside it).
  - `$TMPDIR` is a different folder inside and outside the sandbox. Keep a file that both need (a backup made in the sandbox and restored outside it, say) inside the worktree, for example under `node_modules/.cache/`.
  - The pre-commit hook runs `test:imports` and `npm run typecheck` on the working tree, not on the staged files. To split a change into several commits, make the working tree match each commit before you make it.

## Layering

Dependencies point down only:

```
main.js (boot, wire)
  └ ui/        panels, simple mode, interactions, dialogs, Claude panel
      └ app/   actions, export, library, history, render scheduling
          └ core/   state, model (recipe, looks), analysis
              └ gpu/   shaders, engine, pure maths
```

The shared editor state (`P`, `S`, `img`, `store`) is the hard part.
It moves first, into `core/state.js`, as exported objects that other modules mutate in place.
Do not use `export let` for values that get reassigned, because importers cannot assign to them.
Wrap reassigned values in an object (`state.img = …`).
The GPU engine instance (`E`, `GL`) is not part of it: see step 1.6.

Where a module needs a name from a layer above it, or an import would close a cycle, it reads the name through `core/hooks.js` (`hooks.toast()` and so on), which `js/wiring.js` fills once before boot (step 4.13). Add a slot there rather than a new `window.*` global or a setter.

## Phases

### Phase 0: preparation

| Done | Step | Notes | PR |
|---|---|---|---|
| [x] | 0.1 List every top-level binding in `vignette.js` and which section reads or writes it. Mark the reassigned ones. | Done: [inventory](es-modules-inventory.md). 978 bindings, 31 reassigned, sections form one big cycle. | #21 |
| [x] | 0.2 List every `window.*` global read or written across `js/`, `agent/` and `tests/`. | Done: [inventory](es-modules-inventory.md). `__app` (8 test files) and `__vignetteAgent` (13) are the contracts. | #21 |
| [x] | 0.3 Make `serve.mjs`, the Render build and `sw.js` serve `.js` module files correctly. Confirm modules and module workers load. | Nothing to change. A probe worked in Chromium and Firefox, including `crossOriginIsolated` in the module worker. | #21 |
| [x] | 0.4 Decide the folder layout and record it here. | Decided below ("Folder layout"). | #21 |

#### What Phase 0 found

1. **The sections are not layered today.** Nearly every section uses every other (one cycle of 23 sections).
   Each extraction has to move a few helpers down first.
   The plan below is reordered for that: helpers and state before the GPU engine and the model.
2. **31 bindings are reassigned** (`P`, `lutKey`, `uploaded`, `lastPipeKey`, `maskSeq`, `reduceMotion` and others).
   They go on a state object.
   `P` must always be read as `state.P`.
3. **Three node tests read `js/vignette.js` as text** (`test:impulse`, `test:descreen`, `test:auto`) and two `eval` the stack scripts (`test:stack`, `test:superres`). They must be repointed in the PR that moves what they read.
4. **The impulse and descreen worker is built from `Function.toString()`.** Those functions must stay self-contained when moved.
5. **`window.__app` and `window.__vignetteAgent` are the test and agent contracts.**
   Keep them until the end, and build them from imports.
   (Done in 4.12: both are gone from the page; `ui/test-hooks.js` exports them and `tests/hooks.mjs` puts them on the test page.)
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

Folders are a guide, not a rule: move a file if a step shows it fits better elsewhere, and record it in the [Log](es-modules-log.md).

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

Checkpoint after 1.8: if no extra cycles were needed and the diffs stayed mechanical, continue.
Otherwise apply the stop rule.
Keep `window.__app` and `window.__vignetteAgent` working throughout.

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
| [x] | 3.12 `ui/palette.js`: the command palette (`CMD_EXTRA`, `MODK`, `commands`, `showPanel`, `fuzzy`, `openPalette`) and the shortcuts sheet (`openKeys` and its Ctrl K listener). Do first of 3.12–3.16: the later sections push onto `CMD_EXTRA`. | Split | 2699–2835, 2895–2916 | e2e | #47 |
| [x] | 3.13 `ui/photo-menu.js`: reset, delete and paste onto many (`edited`, `resetEdits`, `deletePhoto`, `pasteMany`, `resetMany`) and the ⋯ menu (`photoMenu`, `moreBtn`). | Sonnet | 2836–2894 | e2e | #48 |
| [x] | 3.14 `ui/cull.js`: compare and survey (`focusSharp`, `sharpBadges`, `claudeCull`, `cmpShell`, `openCompare`, `openSurvey`). | Sonnet | 2917–3075 | e2e | #49 |
| [x] | 3.15 `ui/batch.js`: conversational batch editing in the library (`batch*`, `LIBU`, `buildLibAsk`, `openBatch`). | Sonnet | 3076–3252 | e2e | #51 |
| [x] | 3.16 `ui/refine.js`: refined masks (guided filter, `bandSolve`, `refineRaster`, `applyEdge`, `addDetected`, the snapping brush, overlay modes, `buildMaskEdge`). `showMasksPanel` reads the reassigned `mtab` and `rtab`, so it stays and is handed over. | Sonnet | 3253–3411 | e2e | #54 |

### Phase 4: tools, boot, cleanup

| Done | Step | Model | Notes | PR |
|---|---|---|---|---|
| [x] | 4.1 `ui/tools.js` (planned as `app/tools.js`): move `makeTools()` (shared by the in-app panel and agents). | Split | Check `agent/vignette-webmcp.js` and `test:webmcp-native`. | #55 |
| [x] | 4.2 `agent/vignette-webmcp.js` to a module that imports the tools instead of reading globals. | Opus | `test:relay-e2e`, `test:relay`. | #56 |
| [x] | 4.3 Move `wire()` and boot into `main.js`; remove the IIFE wrapper. `vignette.js` should be gone or tiny. | Sonnet | 10344–10506 | #57 |
| [x] | 4.4 `app/zip.js`: the zip writer (the "small zip writer" part of the library section). No imports; turns the `makeZip` edges in `bindTemplates()` and `bindBatch()` into imports. | Sonnet | Do first: later steps import it. | #58 |
| [x] | 4.5 `app/photos.js`: the photos part of the app core leftovers (`makeImage`, `openFiles`, `selectImage`, `addDemo`, the sample photographs). Scopes, the hint line and the intro go to `ui/` (this PR or the next, per the cut list). | Split | `openFiles` and `selectImage` are used by most modules: check for cycles. | #59 |
| [x] | 4.6 The library UI: the grid and choosing what is selected (`ui/library.js`), the selection bar (`ui/library-bar.js`), and the one-at-a-time cull (with them, or into `ui/cull.js`). | Split | Largest section left (~670 lines). `test:library`, `test:library-select`. | #61 |
| [x] | 4.7 The panels: Light, Colour, Detail, Effects, tone curve, colour mixer, grading wheels, looks, presets, history and snapshots, filmstrip (`ui/panels.js`), and tabs and layout (`ui/layout.js`: `layout()` and `setRightTab()` are used everywhere). | Split | After 4.6 (both use `layout()`). | #63 |
| [x] | 4.8 The layer textures that 3.4 left (`layerTex`, `loadLayer`, `layerSource` and the rest) to `app/layer-tex.js`; the keyboard and side panels to `ui/keyboard.js`. | Sonnet | `test:layers`, `test:vector-layers`. | #64 |
| [x] | 4.9 The Claude helpers: `growRegion`, `geodesic` and `lookTransfer` (pure maths) to `core/`; critique, culling, alt text, preset names, Claude looks, point and say and the idle suggestion to `ui/assist.js`. | Sonnet | | #65 |
| [x] | 4.10 Edit a set (`ui/set.js`) and the Pro folders (`app/folders.js` for listing, records and sidecars; `ui/folders.js` for the sidebar). One PR, two commits. | Sonnet | |  #66 |
| [x] | 4.11 The tail: the heal tool to `ui/heal.js`, theme, and each `CMD_EXTRA.push` into the module it belongs to; then delete `vignette.js` (or leave under ~300 lines of boot). Also what 4.5 left of the app core: the view loop (`frame`, `drawView`, `runThumbJob`, `compareSnap`) and the scopes (`updateScope`, `scopeFresh`, `readoutAt`), the hint line (`hint`, `openedHint`) and the intro (`startIntro`, `stepIntro`, `endIntro`), unless an earlier step's cut list takes them. | Sonnet | | #67 |
| [x] | 4.12 (was 4.4) Remove the leftover `window.*` globals (`window.__app` becomes a test-hooks module that `main.js` imports; the tests read `agentHooks` instead of `window.__vignetteAgent`) and fix `AGENTS.md`, `README.md` and this doc. In the same PR, repoint the two skill scripts that drive the page through `window.__vignetteAgent` (`.claude/skills/verify-vignette/shot.mjs`, `.claude/skills/audit-vignette/a11y-scan.mjs`), or keep a page handle they can reach: `page.evaluate` cannot `import`. Run the full suite once in both browsers. | Sonnet | | #68 |
| [x] | 4.13 (was 4.5) Shrink the `bind*()` calls. First delete every argument that has become a plain import (a module's `bind*` still hands over names that are now exported by a module it could import). For the edges that must stay (an import would be a cycle, or `app/` would reach up into `ui/`), replace the per-module `bind*()` functions with one `core/hooks.js` of named slots (`hooks.toast` and so on) that `main.js` fills once, and that throws by name when an unfilled hook is called. No behaviour change; run the full suite in both browsers. Last, turn on ESLint's `no-unused-vars` in `eslint.config.mjs` and clear what it finds (about 85 today, mostly imports that `vignette.js` no longer uses). | Opus | After 4.4 to 4.11, which turn many edges into imports. | #69 |
| [x] | 4.14a Pasting with Masks ticked (from 3.10): `pasteGroups` in `ui/actions.js` calls `syncMasks && syncMasks()` with no arguments, and `syncMasks(img, p)` reads `p.masks`, so the paste throws a TypeError before the tween and commit. Call `syncMasks(S.cur, state.P)`, and add an e2e check that pastes with Masks ticked. | Sonnet | A real bug; can go first, on its own. |  #71 |
| [x] | 4.14b WebMCP tools registered twice (from the review of 4.12; a bug from before the migration): in a browser with built-in WebMCP, a tab that loaded offline (so `relay.json` failed and there is no auto relay) registers every tool a second time when the `online` event runs `start()` again, since `agent/vignette-webmcp.js` guards only the polyfill load (`webmcpLoaded`), not `startWebMCP()`. Run it once (a module-level promise), and on `online` only `connect()` when `findAuto()` now finds a relay. | Sonnet | `test:webmcp-native`, `test:relay-e2e`. |  #72 |
| [x] | 4.14c Hardening parked by the step reviews (see their [Log](es-modules-log.md) entries), one commit each, one PR: 3.8, 3.15 and 4.9 a `.catch` on `createImageBitmap` in `openStory`, in `batchSheet` and the preview loop of `openBatch`, and in `cullDialog` (`ui/assist.js`, which also needs a check that `img.lib.thumb` or `img.lib.thumb0` exists); 4.9 the `ghostArm` timer checks `I.stats` before `sceneGuess(I.stats)`; 3.9 `clearTimeout(heroStart.t)` in `hideInvite()`; 3.11 stop the recorder's stream tracks in a `finally` in `exportReplay`; 3.14 `try`/`finally` (close the bitmap), a `w > 0 && h > 0` guard in `focusSharp`, and `ResizeObserver.disconnect()` in `closeCmp()` for compare and survey; 3.16 a null check on `sourcePixels(...)` in `refinePlanes` and a size guard on the refine passes; 4.4 `makeZip` clamps the DOS year with `Math.max(0, …)` (a clock before 1980 gives a wrong date field); 4.10 `linkServer` in `app/folders.js` skips listing entries with a `.` or `..` segment, which `serverUrl` encodes but does not reject; 4.11 the folders `CMD_EXTRA.push` in `ui/folders.js` runs synchronously like the other three (it imports `CMD_EXTRA` from `palette.js` now), without its `setTimeout(…, 0)` and stale comment. | Sonnet | Behaviour changes, small ones; after 4.14a. |  #73 |
| [x] | 4.14d `js/ui/test-hooks.js` is precached and shipped to every visitor though only tests import it (from the review of 4.12), because `test:pwa` wants every `js/` file precached. Move it out of `js/`, or exempt it in `pwa-e2e`. | Sonnet | `test:pwa` in both browsers; `tests/hooks.mjs`, `shot.mjs` and `a11y-scan.mjs` import it. | #74 |
| [x] | 4.15 Update the `audit-vignette` and `verify-vignette` skills for the final layout: both `SKILL.md` files and `audit-vignette/agent-brief.md` still describe one `js/vignette.js` split by `// ====` banners (audit areas by banner, agents told to grep `vignette.js`). Map the audit areas to modules instead. Docs only, straight to `main`. | Sonnet | After 4.11 (layout final). Two lines of `verify-vignette` were fixed early, on 2026-12-18. | straight to `main` |
### After the migration

Not part of "Done when"; start once Phase 4 is finished, since rule 1 allows moves only and annotations would churn while code still moves.

| Done | Step | Model | Notes | PR |
|---|---|---|---|---|
| [x] | 5.1 Type checking with JSDoc, no build step: `// @ts-check` and `tsc --noEmit --checkJs` as a devDependency, run in the quick checks only (the browser still loads the plain `.js`). First `@typedef`s for the shared shapes: `S`, `state`, the image record (`makeImage()`), `LIB`, `LV`, and the `core/hooks.js` slots from 4.13. Turn it on for `core/` and `app/` first, then `ui/` module by module where it finds real problems. Do not annotate every function: the value is in the shared shapes and the handovers (the kind of bug it catches: a name neither imported nor handed over, as `pointNote` in #60; a call with arguments missing, as `pasteGroups` → `syncMasks()` in 4.14a). | Opus | After 4.13. Planned as `// @ts-check` per file; done the other way round: every file is checked except those marked `// @ts-nocheck`, listed in `tests/ts-nocheck.txt`, which only shrinks. Part 1: tooling, CI and the pre-commit hook, `Closed<T>`, `S`, `state`, `Recipe` and the hooks typed; `core/`, `gpu/`, `app/`, `agent/` and 16 more files checked, 22 marked. Part 2: `Photo` (the photo record; `S.cur`, `S.imgs` and `S.lib` typed with it), `LIB`, `LV` and `Look` closed, and 16 marked files cleared: 59 of 65 checked. Part 3: the last six cleared (`main.js`, `ui/actions.js`, `ui/claude.js`, `ui/onboarding.js`, `ui/simple.js`, `ui/view.js`), and the two module workers checked with the worker's types (`jsconfig.workers.json`): all 67 files checked, none marked. | #88, #89, #90 |
| [-] | 5.2 (closed, not done: see the [Log](es-modules-log.md), 2026-12-19) Generate `sw.js` `PRECACHE` (moved from 4.14, from Gemini's review of #67): it is a hand-kept list that `test:pwa` checks, so a new file that is not added fails CI. Generate it from the `css/`, `js/`, `agent/`, `lib/`, `samples/` and `icons/` folders in a script that `test:pwa` runs or checks, instead of editing it by hand. A tooling change, not a fix: decide first, since the project has no build step. | Sonnet | Decision first. After 4.14d (which changes what is precached). | |
| [x] | 5.3 `strictNullChecks`, once 5.1 is done: turn it on, count the findings in each folder, fix them folder by folder (`core/` first), as 5.1 did with its marked files. | Opus | After 5.1. Done as a second pass of `npm run typecheck` with the option on, failing on every file except those in `tests/strict-null-pending.txt`, which only shrinks; when it is empty the option moves into `jsconfig.json`. A first count: 2,088 errors in 52 files (core 28, gpu 435, app 263, agent 11, ui 1,216, the root modules 135). Part 1: `core/`, `gpu/`, `app/` and `agent/` cleared, with `ctx2d()`, `curPhoto()`, `State` and `FolderRoot`; 754 errors left in 34 files (`ui/` 624, the root modules and the stack worker 130). Part 2: `ui/` cleared (624 errors), with `dlgBox()`; 130 left in `js/formats.js`, `layers.js`, `main.js`, `pwa.js`, `stack.js`, `superres.js` and `stack-worker.js`. Part 3: those cleared, and the option moved into `jsconfig.json` (the second pass and the list are gone). | #91, #92, #93 |

Prettier: adopted on 2026-12-19, before 5.1, with no branches open.
One commit reformatted every `.js` and `.mjs` file (print width 160, single quotes, no parentheses around a single arrow parameter); it is listed in `.git-blame-ignore-revs` (`git config blame.ignoreRevsFile .git-blame-ignore-revs` to use it).
`npm run format:check` is in the quick checks and the pre-commit hook checks staged files.
The three node tests that cut functions out of the source by searching its text (`test:impulse`, `test:descreen`, `test:auto`) now take them by name from a parse (`tests/source-decl.mjs`), so layout no longer matters to them.
Measured over every `.js` and `.mjs` file outside `lib/`: 18,841 lines became 49,689, and 1.76 MB became 1.92 MB (9% more, nearly all indentation).

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| Shared reassigned variables do not work across modules | Put them in `state.js` objects (see Layering); find them in step 0.1. |
| Circular imports | Move the shared piece down a layer first, or read it through `core/hooks.js`. `test:imports` (in CI) fails on a cycle or an upward import. |
| Script order changes (modules are deferred and strict) | Step 1.1 is isolated; the e2e suite covers boot. |
| Missing file in the service worker or Render build | `test:pwa` and `test:render-build` in every PR. |
| Slower cold start from many requests | The service worker precaches everything; measure after Phase 2, and consider a `modulepreload` list if it matters. |
| Large PRs that are hard to review | One module per PR; moves only, no behaviour changes. |
| Parallel agents touching the same lines | Work in order of the tables; do not start a step while an earlier one that touches the same section is open. |

## Done when

- `js/vignette.js` no longer exists (or is under about 300 lines of boot).
- No file under `js/` is over about 100 KB (the goal was about 1,500 lines before the Prettier reformat; the largest, `core/model.js`, is 99 KB).
- No `window.*` globals are used between our own files.
- `npm test` is green in Chromium and Firefox, and CI is green.
- `AGENTS.md` and `docs/architecture.md` describe the module layout.
- `audit-vignette` and `verify-vignette` skills are updated for the new changes.

## Log

Moved to [es-modules-log.md](es-modules-log.md).
