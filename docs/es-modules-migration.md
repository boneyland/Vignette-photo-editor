# Migrating `js/vignette.js` to native ES modules

Status: **not started** · Last updated: 2026-12-16

Track progress in the tables below: tick the box and fill in the PR when a step merges. Update "Status" and "Last updated" above in the same PR.

## Why

`js/vignette.js` is about 10,500 lines in one IIFE with roughly 560 functions sharing one closure. It is hard to navigate and review, parallel PRs conflict, and a person or agent editing it cannot see what an edit touches. Native ES modules (`<script type="module">`, no bundler) give explicit imports and exports, load-time errors for a missing export, small files to read, and modules that Node can test directly.

## Decisions

- **No build step.** The project stays clone, `node serve.mjs`, reload. No bundler, no TypeScript, no transpiling.
- **Native ES modules**, loaded from one `<script type="module" src="js/main.js">`.
- **Incremental.** Each step is its own PR, the editor works after every one, and the mixed state (some modules, some legacy IIFE code) is allowed during the migration.
- **Stop rule.** If Phase 1 or 2 shows the shared state is too tangled, stop and fall back to namespace-style scripts (as `js/layers.js` does with `VL`). Nothing done so far is wasted.

## Rules for every step

1. One module (or a small group) per PR. Move code without changing it. No refactors, renames or fixes in the same PR.
2. Explicit `import`/`export`. No new `window.*` globals. The existing ones (`window.VignetteLayers`, anything `agent/vignette-webmcp.js` reads) stay until their last user is migrated.
3. Add every new file to `sw.js` `PRECACHE` and make sure the `render.yaml` static build copies it (`test:pwa` and `test:render-build` fail when one is missing).
4. No circular imports. If a move would create one, move the shared piece into a lower module first.
5. Run before merging: `npm run test:chromium` and `npm run test:firefox` (`HEADED=1 xvfb-run -a` without a GPU), plus the quick checks (`test:impulse`, `test:descreen`, `test:auto`, `test:stack`), plus any suite named in the step. CI must be green.
6. Unedited renders must stay pixel-exact, and undo, reload and export must still work. The e2e suite checks these.
7. Update `AGENTS.md` (Files section) in the same PR as each extraction.
8. Follow the repo's PR workflow: its own worktree and branch, `refactor/esm-<module>`. Only the plan itself (this file) is docs-only and goes straight to `main`.

## Layering

Dependencies point down only:

```
main.js (boot, wire)
  └ ui/        panels, simple mode, interactions, dialogs, Claude panel
      └ app/   actions, export, library, history, render scheduling
          └ core/   state, model (recipe, looks), analysis
              └ gpu/   shaders, engine, pure maths
```

The shared editor state (`P`, `S`, `img`, the GL context, `store`) is the hard part. It moves first, into `core/state.js`, as exported objects that other modules mutate in place. Do not use `export let` for values that get reassigned, because importers cannot assign to them. Wrap reassigned values in an object (`state.img = …`).

## Phases

### Phase 0: preparation

| Done | Step | Notes | PR |
|---|---|---|---|
| [ ] | 0.1 List every top-level binding in `vignette.js` and which section reads or writes it (a table in this doc or `audits/`). Mark the reassigned ones. | Needed to design `state.js`. | |
| [ ] | 0.2 List every `window.*` global read or written across `js/`, `agent/` and `tests/`. | The page and tests use some. | |
| [ ] | 0.3 Make `serve.mjs`, the Render build and `sw.js` serve `.js` module files with a correct JavaScript MIME type and the COOP/COEP headers. Confirm modules and module workers load. | Probably nothing to change. Verify. | |
| [ ] | 0.4 Decide the folder layout (`js/gpu/`, `js/core/`, `js/app/`, `js/ui/`) and record it here. | Layout above is a proposal. | |

### Phase 1: bridge, state and leaf modules

Goal: the page loads `js/main.js` as a module, which imports the extracted modules and then runs the rest of `vignette.js` unchanged.

| Done | Step | Approx. lines (now) | PR |
|---|---|---|---|
| [ ] | 1.1 Switch `index.html` to a module entry (`main.js`) that still loads the legacy IIFE. Check load order against `layers.js`, `agent/vignette-webmcp.js` and `pwa.js`, since module scripts are deferred. | n/a | |
| [ ] | 1.2 `gpu/shaders.js`: GLSL sources (`GLSL_COMMON`, the `FS_*` strings). Mostly data. | 5–1259 (part) | |
| [ ] | 1.3 `gpu/engine.js`: render targets, programs, passes. | 5–1259 (rest) | |
| [ ] | 1.4 `core/demo.js`: built-in photographs (`DEMO_COMMON`, `paintDemo2D`). | 1260–1574, 10281–10343 | |
| [ ] | 1.5 `core/model.js`: recipe, looks and colour maths shared with the shaders (pure functions first). | 1575–2411 | |
| [ ] | 1.6 `core/analysis.js`: masks, horizon, heal sources, EXIF on the proxy. | 2412–2530 | |
| [ ] | 1.7 `core/state.js`: `P`, `S`, `img`, `store` and other shared state, with the importing sites updated. | part of 2531–3575 | |

Checkpoint after 1.7: if no cycles were needed and the diffs stayed mechanical, continue. Otherwise apply the stop rule.

### Phase 2: data and decoding

| Done | Step | Approx. lines (now) | Extra suite | PR |
|---|---|---|---|---|
| [ ] | 2.1 `app/library.js`: IndexedDB, blob store, thumbnails. | 3576–4216 | `test:library`, `test:library-select` | |
| [ ] | 2.2 `app/stacking.js`: `stackPhotos()` glue (the worker stays a classic or module worker; decide in 0.3). | 4217–4522 | `test:stack-e2e`, `test:superres-e2e` | |
| [ ] | 2.3 `app/raw.js`: camera RAW decoding glue. | 4523–4756 | e2e | |
| [ ] | 2.4 `app/formats.js`: TIFF, HEIF and SVG decode (`decodeOriginal()`). | 4757–4894 | `test:formats`, `test:svg` | |
| [ ] | 2.5 `app/export.js`: tiled export, encoders. | 8815–9121 | e2e, `test:svg` | |
| [ ] | 2.6 Convert `layers.js`, `formats.js`, `stack.js`, `superres.js` and the workers to modules (drop `window.VignetteLayers`). | n/a | `test:layers`, `test:vector-layers`, `test:formats`, `test:stack-e2e` | |

### Phase 3: UI and features

| Done | Step | Approx. lines (now) | Extra suite | PR |
|---|---|---|---|---|
| [ ] | 3.1 `ui/components.js`: slider and shared panel components. | 4895–5383 | e2e | |
| [ ] | 3.2 `ui/frames.js`: frames, borders, date stamp, text. | 5820–6066 | e2e | |
| [ ] | 3.3 `ui/masks.js`: masks, geometry, viewport tools, overlay. | 6067–6190 | e2e | |
| [ ] | 3.4 `ui/layers-panel.js`: image, text and shape layer UI. | 6191–6819 | `test:layers`, `test:vector-layers` | |
| [ ] | 3.5 `ui/interactions.js`: hold to compare, touch, spring, steerable looks. | 6820–7134 | e2e | |
| [ ] | 3.6 `ui/claude.js`: in-app Claude panel. | 7135–7552 | e2e | |
| [ ] | 3.7 `ui/vibe.js`: match a vibe. | 7553–7862 | e2e | |
| [ ] | 3.8 `ui/templates.js`: story and carousel templates. | 7863–8253 | e2e | |
| [ ] | 3.9 `ui/simple.js`: simple mode. | 5384–5819 | e2e | |
| [ ] | 3.10 `app/actions.js`: Auto, copy and paste, share link, dialogs. | 8254–8814 | e2e | |
| [ ] | 3.11 `ui/onboarding.js`: the first thirty seconds, captions, "Develop it for me". | 9122–10280 | e2e | |

### Phase 4: tools, boot, cleanup

| Done | Step | Notes | PR |
|---|---|---|---|
| [ ] | 4.1 `app/tools.js`: move `makeTools()` (shared by the in-app panel and agents). | Check `agent/vignette-webmcp.js` and `test:webmcp-native`. | |
| [ ] | 4.2 `agent/vignette-webmcp.js` to a module that imports the tools instead of reading globals. | `test:relay-e2e`, `test:relay`. | |
| [ ] | 4.3 Move `wire()` and boot into `main.js`; remove the IIFE wrapper. `vignette.js` should be gone or tiny. | 10344–10506 | |
| [ ] | 4.4 Remove the leftover `window.*` globals and fix `AGENTS.md`, `README.md` and this doc. Run the full suite once in both browsers. | | |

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
- `AGENTS.md` describes the module layout.
- `audit-vignette` and `verify-vignette` skills are updated for the new changes.

## Log

| Date | Note |
|---|---|
| 2026-12-16 | Plan written. Line counts come from the section headers in `js/vignette.js` at commit `ee7851e`. |
