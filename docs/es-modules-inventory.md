# ES modules migration: inventory (steps 0.1 to 0.3)

Measured 2026-12-16 at commit `5b202f3`. Part of [es-modules-migration.md](es-modules-migration.md).

How it was made: a throwaway script read `js/vignette.js`, took every declaration that starts at column 0 inside the IIFE (the body is not indented), skipped template-literal text (the GLSL), and counted the words that mention each name per section.
It is a text match, not a parser, so it over-counts a little (a local variable with the same name counts as a use) and misses `const a = 1, b = 2` second declarators.
Treat the numbers as a guide, not as proof.
Re-check a name with a search before moving it.

Sections are the `// ====` headers in the file (the table in the plan).

## 0.1 Top-level bindings

978 top-level bindings (functions, `const`, `let`).

| Section | Lines | const | function | let | used by another section |
|---|---|---|---|---|---|
| gpu shaders and engine | 5–1259 | 37 | 1 | 0 | 6 |
| demo photographs | 1260–1574 | 3 | 0 | 0 | 2 |
| model (recipe, looks, colour maths) | 1575–2411 | 47 | 42 | 2 | 71 |
| analysis | 2412–2530 | 0 | 7 | 0 | 7 |
| app core (state, render, history) | 2531–3575 | 60 | 80 | 13 | 95 |
| library | 3576–4216 | 14 | 62 | 0 | 45 |
| stacking | 4217–4522 | 4 | 22 | 0 | 15 |
| raw | 4523–4756 | 8 | 17 | 0 | 15 |
| formats (TIFF, HEIF) | 4757–4894 | 6 | 13 | 0 | 13 |
| components | 4895–5383 | 11 | 32 | 2 | 29 |
| simple mode | 5384–5819 | 13 | 36 | 1 | 19 |
| frames | 5820–6066 | 7 | 20 | 1 | 14 |
| masks, geometry | 6067–6190 | 3 | 4 | 0 | 6 |
| layers UI | 6191–6819 | 19 | 44 | 2 | 33 |
| interactions | 6820–7085 | 6 | 29 | 0 | 17 |
| steerable looks | 7086–7134 | 0 | 9 | 0 | 6 |
| Claude panel | 7135–7552 | 8 | 30 | 1 | 32 |
| vibe | 7553–7862 | 9 | 21 | 0 | 17 |
| templates | 7863–8253 | 10 | 40 | 0 | 21 |
| actions | 8254–8814 | 12 | 33 | 3 | 33 |
| export | 8815–9121 | 1 | 14 | 2 | 8 |
| onboarding | 9122–10280 | 14 | 88 | 3 | 65 |
| canvas 2D fallback | 10281–10343 | 1 | 6 | 1 | 6 |
| wire and boot | 10344–10506 | 0 | 4 | 0 | 1 |

### Finding 1: the sections are not layered

At section level the dependency graph is **one single cycle containing 23 of the 24 sections** (only `demo` is free).
The model uses the app core and the app core uses the model; `analysis` uses `actions`; `onboarding` is used by `app-core`, `library`, `model`, and so on.
The layering in the plan (`gpu → core → app → ui`) is a target, not a description of the file today.
Each extraction must first move the few upward edges down or inject them.

Upward edges that block the first extractions (name, where it lives now):

- **gpu engine** needs `clamp` (model), `sub` (components), `E` and `P` (app core).
- **model** needs `E GL S P screenFor cpuReadable frame` (app core), `finishMask keepLargest` (analysis, which also needs the model: a cycle), `isRaster` (masks), `layerTex` (layers UI), `cap skinMask` (onboarding), `sub` (components).
- **analysis** needs `S` (app core) and `__last` (actions).
- `demo` needs nothing. `DEMO` and `DEMO_ORDER` are used by app core, actions and boot.

Small helpers that everyone uses sit in the middle of the model section: `clamp`, `lerp`, `$`, `el`, `icon` (lines 1578–1582) and `sub` (line 4986, components). They are the first thing to move.

### Finding 2: 31 bindings are reassigned

A module cannot assign to an imported binding, and `export let` is read-only for importers, so each of these needs to become a property of a state object (or get a setter) before the code that writes it moves. Written in = sections that assign to it.

| Name | Declared in | Writes | Written in (besides its own section) |
|---|---|---|---|
| `lutKey` | model | 13 | app-core, library, stacking, interactions, actions, export, onboarding, canvas2d, boot |
| `P` | app core | 8 | gpu, model, stacking |
| `uploaded` | app core | 15 | stacking, masks, layers UI, Claude panel, actions, onboarding, boot |
| `lastPipeKey` | app core | 7 | stacking, interactions, actions, export, boot |
| `maskSeq` | model | 4 | app-core, library, onboarding |
| `reduceMotion` | app core | 2 | boot (read in 10 sections) |
| `instantMode` | app core | 1 | boot |
| `EXPORT_TILE` | export | 1 | boot (read by simple mode, boot) |
| `expUrl` | actions | 2 | export |
| `dlgEl` | actions | 2 | none (read by vibe, templates, export, onboarding) |
| `SL` | simple mode | 1 | none (read by Claude panel, vibe) |
| `textHits` | frames | 1 | none (read by interactions) |
| `showBusy` | onboarding | 3 | none (read by Claude panel) |
| `tweens`, `thumbJobs` | app core | 2 each | none (read by actions, Claude panel, vibe, boot) |
| `dirtyStage` | app core | 5 | none (read by boot) |
| `CV`, `r2d`, `ghostT`, `askCtl` | onboarding, 2D fallback, Claude panel, actions | 1–3 | none (read by boot) |
| `slowN`, `imgSeq`, `transSeq`, `viewGen`, `scopeData`, `curveCv`, `ltab`, `cropBase`, `spaceDown`, `expSeq`, `healHover` | various | 1–3 | none (private to their section) |

`P` (the current edit) is the important one.
It is read in 19 sections and replaced 8 times (when a photo is selected, on undo and so on), so importers must always go through `state.P`, never keep a reference to it.
The ones private to one section can stay `let` inside their module.

`S` (editor state), `E` (the GPU engine, `Engine(glc, FORCE)`) and `GL` (a boolean, never reassigned) are `const`, so they can be exported as they are.

### Finding 3: tests read the source text

These tests do not run the app. They cut functions out of `js/vignette.js` by searching for `function name(` and evaluating the text, so they will fail the moment a function moves:

| Test | Reads | Now in |
|---|---|---|
| `test:impulse` | `impulseDenoise`, `impulseRun`, `IMP_HALO` | app core |
| `test:descreen` | `screenEst`, `descreenRows` | app core |
| `test:auto` | `impulseEst`, `stripeEst`, `printPeaks`, `printLevels` | model |

Each extraction PR that moves one of these must repoint its test (best: `import` the new module in Node, which needs the module to avoid touching the DOM at load time). `test:stack` and `test:superres` `eval` `js/stack.js`, `js/superres.js` and the vendored `UTIF`/`pako` as scripts, so step 2.7 must change them to `import` at the same time.

## 0.2 Globals

Written by our own files:

| Global | Set in | Read by | Notes |
|---|---|---|---|
| `window.VignetteLayers` | `js/layers.js` | `vignette.js` (7 places) | step 2.7 |
| `VignetteStack` | `js/stack.js` (an IIFE that receives `self`) | `vignette.js` (4), `js/superres.js`, `test:stack*` | `superres.js` adds to it, so load order matters; also used in workers |
| `VignetteFormats` | `js/formats.js` | `vignette.js` (2) and `formats-worker.js` | also loaded by `importScripts` |
| `window.__app` | `vignette.js` end (about 16 members used) | **8 test files, 75 uses** | test hooks; the contract the e2e suites depend on. Keep it working until the last step |
| `window.__vignetteAgent` | `vignette.js` end | `agent/vignette-webmcp.js`, **13 test files, 41 uses** | the agent bridge; step 4.2 |
| `window.__vignetteWebMCP`, `__vignetteWebMCPInfo`, `__vignetteAgentTools`, `__vignetteRelay` | `agent/vignette-webmcp.js` | `vignette.js` (`__vignetteRelay`) and tests | |
| `window.__pwa` | `js/pwa.js` | `vignette.js` (3) | |
| `window.__bootMs` | `vignette.js` | tests | |

Read from vendored code (classic scripts that set globals, which stay as they are): `UTIF`, `pako`, `FlashRaw`, `libheif`. `window.claude` is an optional host object.

`index.html` has no inline handlers and no inline scripts: four `<script src>` tags (`layers.js`, `vignette.js`, `agent/vignette-webmcp.js`, `pwa.js`) in that order. One `ResizeObserver` snippet at the top of `vignette.js` runs before the IIFE.

Workers: `stack-worker.js` uses `importScripts('stack.js', 'superres.js')`, `formats-worker.js` uses `importScripts(BASE + 'js/formats.js')`, and `formats.js` itself branches on `importScripts`.
A classic worker cannot `import` a module, so each of these workers must become a module worker (`new Worker(url, { type: 'module' })`) in the same PR that turns its scripts into modules.
There is also a third worker, the impulse and descreen pool (`vignette.js:3148`): it is built at run time from `f.toString()` of `impulseDenoise`, `dsFFT`, `dsLoad`, `dsWin`, `dsSpan`, `dsBox`, `dsMask`, `dsLinF`, `dsEncF`, `dsTab` and `descreenRows`, pasted into a Blob.
**Those functions must stay self-contained** (no imports, no references to outside names) wherever they move to, or the worker breaks without any error at load time.
`test:impulse` and `test:descreen` exercise it.

## 0.3 Serving modules

Checked on `serve.mjs` and `render.yaml`, no change needed.

- `serve.mjs` serves `.js` as `text/javascript`, sends COOP/COEP/CORP on every file, and serves nested folders. Any folder under `js/` works.
- `render.yaml` copies `css js agent lib samples icons` with `cp -R` (subfolders included) and puts the COOP/COEP headers on all paths.
- A probe page (a module that imports a module from a subfolder, plus a module worker that imports the same module, served by a copy of `serve.mjs`) works in **Chromium and Firefox Developer Edition**: modules load, `crossOriginIsolated` is true in the page and in the module worker, `SharedArrayBuffer` exists. A module imported by a worker is a separate instance from the page's, as expected: workers must not rely on shared state.
- `sw.js` `PRECACHE` is an explicit list.
  `test:pwa` walks `css js agent lib samples icons` recursively and fails when a shipped file is not listed, so new subfolders are covered.
  `test:render-build` checks every `<script src>` in `index.html` and every precached file is published; it does not follow `import`s, so the precache test is what catches a missing module.
- Cross-origin isolation (needed by the RAW decoder's threads) is unaffected by module scripts: they are same-origin.
