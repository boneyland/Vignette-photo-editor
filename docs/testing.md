# Testing

```
npm install
npm run browsers   # once: Playwright's Chromium and Firefox
npm test           # e2e in headless Chromium then Firefox; or test:chromium / test:firefox
```

`npm test` drives every MCP tool through the relay (`stack_photos` is driven by `test:stack-e2e`) and checks preview images, pixel-exact unedited renders, moiré/stripe/banding removal quality and that Before shows the original.

`npm run lint` runs ESLint over the page, the agent script, the service worker, the server, the relay and the tests (`eslint.config.mjs`).
It has correctness rules only, such as a name that is not defined (a function neither imported nor read through `core/hooks.js`), a variable or import that is never used (unused parameters and `catch` bindings are allowed), an assignment to an import or a duplicate key; no style rules, since layout is Prettier's job.
`npm run format` formats every `.js` and `.mjs` file with Prettier (`.prettierrc.json`: print width 160, single quotes; `.prettierignore` leaves out `lib/`), and `npm run format:check`, in CI's quick checks, fails on a file it would change.
`lib/` is not linted.
A deliberate exception gets an `eslint-disable` comment that says why.

`npm run typecheck` (`tests/typecheck.mjs`, in CI's quick checks, about a second) runs TypeScript over the JSDoc of every `.js` file under `js/` and `agent/` (`jsconfig.json` with the page's types, and `jsconfig.workers.json` for the two module workers, with the worker's; `types/browser.d.ts` declares the browser APIs the page's types lack; no build step, the browser still loads the plain `.js`).
`strictNullChecks` is on: `null` and `undefined` are their own types, so reading a property of something that may be null is an error, and a `let x = null` needs a JSDoc type for anything else to be stored in it.
Otherwise not `strict`: a parameter without a JSDoc type is `any` and optional, so a call with an argument missing is caught only once the function has `@param` types; an object literal's type is open unless declared with `Closed<T>` (`js/core/util.js`).
A file with a `// @ts-nocheck` line (put it first) is skipped, and must be listed in `tests/ts-nocheck.txt`; the check fails when a marked file is not on the list or a listed file has lost its marker, so a new file is checked from the start and the list only shrinks (it is empty now: keep it so).
`npm run typecheck -- --list-errors-by-file` counts the errors in each file, the marked ones included.
A 2D canvas context comes from `ctx2d()` (`js/core/util.js`), which the type check knows is never null; the open photo, where code runs only with one, from `curPhoto()`, and the box of a dialog just opened from `dlgBox()` (both in `js/core/state.js`).
For a false alarm, a JSDoc type or cast (`/** @type {HTMLElement} */ (x)`) is the fix; `@ts-ignore` and `@ts-expect-error` need a comment that says why.

`npm install` points git at `.githooks/` (the `prepare` script, `.githooks/install.mjs`, sets `core.hooksPath` unless the clone already has its own hooks folder, which it leaves alone and names), whose `pre-commit` runs `tests/pre-commit.mjs` on the staged copies of the files (the index, so an unstaged fix does not hide a mistake): leftover merge-conflict markers, `.json` and `.webmanifest` that do not parse, Markdown that renders wrongly (`tests/markdown.mjs`: a table with no `|---|` delimiter row, a row whose cell count differs from the header's, since a stray `|` or `||` splits a cell even inside backticks, a table or list straight under a line of text, a code fence never closed, a relative link to a missing file or to a heading a `.md` file does not have, more than two sentences on one line of prose that the commit adds or changes (one sentence or two per line keeps a paragraph readable and its diffs small; Markdown joins the lines back into one paragraph, and nothing is hard-wrapped); `npm run lint:md` checks every tracked `.md` file, `npm run test:markdown` checks the checker against good and broken cases, and CI's quick checks run both), ESLint and Prettier on the staged `.js` and `.mjs`, `npm run typecheck` when a file it reads changes, `sw.js`'s `PRECACHE` against the files the commit leaves (the file half of `test:pwa`: every shipped file listed, nothing listed that is gone), `test:imports` when a module under `js/`, `agent/` or `tests/in-page/` changes (it reads the working tree), and no env files, private keys, shell or editor config from a home folder, or file over 10 MB added.
It takes about a second.
`npm run check:staged` runs it by hand; `git commit --no-verify` skips it once.
In a git worktree with no `node_modules` of its own it uses the main checkout's (`tests/main-deps.mjs`, and `npm run typecheck` takes the main checkout's TypeScript), so one `npm install` there covers every worktree; with neither it skips ESLint, `test:imports` and the type check with a note rather than failing.

The editor puts nothing on `window`.
A browser test reads its internals through `tests/hooks.mjs`: `await exposeHooks(page)` right after creating the page adds `window.__app` (`tests/in-page/test-hooks.mjs`), `window.__vignetteAgent` (the agent hooks) and the read-only `__vignetteRelay`, `__vignetteAgentTools` and `__vignetteWebMCPInfo` (`js/core/agent-links.js`) by importing those modules into the page once its own have run.
`goto` and `reload` on that page wait for them.

Faster checks without a browser: `test:imports` (the page's import graph: every import is a relative path to a file that exists and exports the names, `import('…')` with a literal path included, no cycles among the static imports, each module imports only from its own layer or one below, `ui/` > `app/` > `core/` > `gpu/`, and every `hooks.NAME` read has a slot in `js/core/hooks.js` and every slot is read; `--graph` prints the edges), `test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:png16` (the 16-bit PNG writer: every sample read back, rows filtered only as they are written, a compression stream that fails midway, and the sRGB profile), `test:export-data` (export's pixel conversion and metadata writers in `js/app/export-data.js`: the 8 and 16-bit rules agree, the EXIF reads back, and it goes into small JPEG, PNG and WebP files with one sRGB profile, without touching the picture).
`test:impulse` also checks the block size and halo scale that the JPEG clean-up uses for the working copy and for the full-size original.
`tests/icc-parse.mjs` finds the profiles in an exported file and checks their place and contents, for these tests and the browser suites.
`test:export16-e2e` exports 16-bit PNG and TIFF in the browser, and opens the TIFF again to check that its sRGB profile changes no pixels.
It also exports a photo wider than the working copy at full size: its JPEG blocks are evened out, a source clean-up that fails is reported by the export, its dialog, a zip, `export_photo` and Copy to layer, and stripe removal holds two full-size targets at most.
`test:stack-e2e` stacks a burst in the browser; `test:superres-e2e` makes a 2× and 1.5× super-resolution in it and compares WebGL2 with JavaScript.
`test:agent-steps` opens another photo, hides the tab or presses Undo while an agent's step waits or animates.
It also checks the tools that undo, redo, reset and reframe, that malformed arguments are refused and change nothing, and that the tools list every slider they take.
The step must land and commit on the photo it began on, the agent must be told, and `get_photo_state` must describe the edit in a hidden tab.
`test:context-restore` loses the WebGL context and restores it: transparent, RAW and 16-bit photos, a compared snapshot, a super-resolution's base shot and a Look scrub must come back as they were.
An export, an agent's preview and Copy to layer asked for meanwhile wait for the float source, and a restore that fails says so.
`test:compare` checks comparisons: a snapshot's side, and a super-resolution's base shot, drawn again when a clean-up, a layer or a font arrives, with an export made meanwhile.
It also checks that the waveform leaves transparent pixels out, and that Before works without WebGL2.
`test:layers` checks image layers (blend maths, placement, masks, undo, reload).
`test:layers-panel` drives the Layers panel's list with real pointer and key events: rows and thumbnails, dragging and Alt with the arrows (behind the Background too), renaming, duplicating with a mask, picking a layer or its mask, undo, and an old edit that must be listed without being reordered.
`test:background` unlocks the Background: untouched it must change no pixel, its tone must match the same tone on a layer, and its opacity the exported alpha.
It also checks a hidden photo under Bloom, Glow and Clarity, a RAW's highlights, the panel with real clicks and keys, Copy to layer, undo, a reload and the agent's `update_layer` with index -1.
`test:cutout` checks masks that make the photo transparent: the alpha and colours of PNG, 16-bit PNG, JPEG and tiled exports against the mask's own maths, and the view against an export of its size.
It also checks Before, thumbnails and library tiles, groups, hidden and layer masks, layers over and behind the gap, a transparent original, undo, a recipe code, a reload, and the agent's `make_transparent`.
The rest covers framed PNGs, balancing a set, the Before side after a histogram read, the soft edge coming back when it is turned off, and masks made by pointing.
Then Copy to layer and Cut to layer: a copy in place changes neither the view nor the export, with every kind of mask group, crop, turn, lens and perspective correction, heals and clean-ups, and at full size on a photo larger than the working copy.
A moved piece carries its own shape, a cut leaves a hole, undo, redo and a reload keep both, and an empty mask, a double click, a mask edited or a photo switched meanwhile add nothing wrong.
`test:area` checks drawn selections (masks of type `area`): the alpha of a full-size export larger than the working copy, and of cropped, turned and perspective-corrected ones, against the outlines themselves.
Tiles must meet within one level of 255, with and without a feather, and the view must match an export of its size.
A feather must be as wide on the photo in a perspective correction as without, and edits that localStorage has no room for must be reported.
It also checks adjustments, groups, layer masks, Copy to layer, the Masks panel, undo, a lost graphics context and a reload.
`test:selection` draws selections with real pointer and key events: every tool, operation and shaping key, on turned and perspective-corrected photos, and moves them by dragging and by the arrow keys.
It checks the marching edge, the selection's own undo among edits, that undoing a step gives back the selection it used, the browser's keys it takes, and Adjust, Copy, Cut and Erase against exported alpha.
Also which tool is in hand by default and after others, the status line, when the options bar shows with other tools, and the Tools tab on a phone.
Also touch, a second finger, Esc, a photo switched, Simple mode, and what it says when the photo has no room for another mask.
`test:vector-layers` checks text and shape layers (placement, colours, blend modes, opacity, sharp type, the panel, undo, reload).
`test:library` checks the Library picks up added and removed photos, that virtual copies of folder photos open and come and go with the file, and that another `--photos` folder leaves the first one's photos and edits alone.
`test:library-folders` checks linking folders: a picked or dropped folder is told from another of the same name by its photos (path and file size), and Re-link takes only the folder it is for.
Also that a listing that fails changes nothing and says so, that a folder unlinked while it is scanned stays unlinked, and that a live folder added twice is scanned again.
Its live folders are real directories in the browser's private file system, or fakes; where the browser has none, those checks print SKIP.
`test:library-sidecars` checks the sidecar files of a linked folder, using real files in the page's own file system (OPFS) with only the permission calls stubbed.
It covers photos opened or edited while a sidecar is read, which of two edits is the newer, what is written and when, records from before the times were kept, reloads, paused and failing folders, and damaged or oversized files.
`test:library-storage` checks the Library's storage when things go wrong, by making IndexedDB's methods fail in the page: full storage, failed writes, reads and deletions, a page closed in the middle of an edit, and originals shared with a second tab.
It also covers a database that is blocked, slow, lost or changed by a newer version, and the copy from the old database; Chromium's real storage limit is tried too, and prints SKIP in Firefox.
`test:library-select` checks the Library's selection menu, keys and drag-to-select.
Also that hidden photos leave the selection, that dialogs leave out photos that have left the library, that shortcuts with Ctrl, ⌘ or Alt are left to the browser, that filters whose target is gone are cleared, and that of several photos asked for the last one is shown.
It also checks deleting photos, zip exports in which a photo fails or cannot be opened, and photos that leave the library while another is rendered.
`test:library-scale` checks a large library: masks stored deflated and never lost (old records, unopened photos in Sync, Paste, copies and batches, a damaged one), and rescans and keys that leave the other tiles, the scroll and the focus.
It also checks that an edit of many photos lets go of their histories and can still be undone, and that Compare and Survey free their previews and stop measuring when they close.
`test:photo-info` checks Photo info (format, sizes, print size, DPI, bit depth, memory) and the metadata and sRGB profile of JPEG, PNG, WebP and TIFF exports (read back with `exiftool` and `webpinfo`: CI installs both and fails without them, locally a missing one prints SKIP); also that an export given no metadata options follows the saved Export settings, that a File size limit holds with the EXIF and profile counted, and the file-name rule (`safeBase()`).
`test:pointer` presses on the photo with every tool and gesture (mouse, touch, pinch, pen, Simple's steering) and fails on any page error: the agent suites never send pointer events, so a broken handler passes them.
It clicks the cull bar's stars and buttons too, which lie on the photo.
It also drives the develop panels from the keyboard: a shut section header (Enter, Space, `aria-expanded`), a preset row, a History row, a grading wheel (arrows, Shift, Home) and the dial's `aria-valuemin`/`max`.
`test:formats` checks TIFF and HEIC against the PNG references in `tests/fixtures`, opens a generated DNG (`tests/fixtures/mini.dng`, written by `node tests/fixtures/make-dng.mjs`, so it decodes through `js/app/raw.js` and `lib/flashraw`), and checks the decode limits with crafted bytes (a TIFF over the byte cap is refused from its header, TIFF strips that are short, out of order, past the end of the file or truncated, an ICC curve longer than its profile, 400 JPEG starts with no end, and a HEIF binned in the decoder).
It also paints, dehazes and opens a transparent PNG of odd width after a 16-bit TIFF, since a float source must leave the one-byte uploads that follow it working.
It also checks transparent TIFFs built by `tests/fixtures/make-tiff.mjs` (straight and associated alpha, 8- and 16-bit, all eight orientations, binned and larger than the working size): the view, JPEG, PNG and TIFF exports, image layers, and the library tiles of unopened transparent photos.
`test:svg` checks opening SVG (size dialog, default sizes, the photos folder), transparency (view, thumbnails and Look previews, PNG and JPEG exports) and SVG layers (transparent, sharp at export size).
`test:share-codes` feeds hostile share links to the parsers in `js/core/model.js` (malformed, truncated, huge, `NaN`, `__proto__`, preset codes, a round trip, prototype names as a mask `type`, text and shape layers in a link, mask groups that go whole or not at all, an index past the built-in photos; `applyCode` and `importPresetCode` need the DOM, so their regexes are read from the source and their steps repeated).
`test:sky` runs the automatic sky mask on the sample photos' 320 px proxies in `tests/fixtures/sky/` (no browser) and checks its coverage and points that must, or must not, be sky: sky boxed in by palm fronds, a sea horizon, a far hazy ridge, and white walls behind a person that are not sky.
Each fixture is the editor's `img.proxy` for that sample (width and height as two big-endian 16-bit numbers, then RGB, gzipped): regenerate it when a sample photo or the proxy size changes.
`test:subject` runs the automatic subject mask on the same fixtures (no browser): coverage and points on and beside the person on Portrait and Camera, and that Beach, Skyline and Waterfall are taken for scenery.

`test:curve-edit` checks the tone curve's point editing in `js/core/curve-edit.js` (no browser): a click left of a moved black point keeps the points in order, a drag cannot pass a neighbour, and an empty or invalid typed value is ignored.
`test:mask-geo` checks the mask group and quarter-turn rules in `js/core/model.js` (no browser): a hidden mask leaves its group as if it were not there, a hidden first mask switches the group off, a deleted first mask takes its group along, the selection stays on its mask, and a turn goes the way it says with any flips.
It also checks the mask rule of Paste and Library Sync (`mergeMasks()`): whole groups are copied or kept, never a part of one, and the limit on masks leaves out whole copied groups.
It also checks which masks make the photo transparent (`isCut()`).
It also checks how `js/gpu/area.js` places and fills the outlines of drawn selections: exact cover, add, subtract and intersect, and tiles against the whole.
`test:outline` checks the geometry of the selection tools in `js/core/outline.js` (no browser): shapes cut off at the photo under a strong perspective, simplifying, moving, the limits, the traced edge, and add, subtract, intersect and invert in every order against the same rule applied point by point.
`test:frame-no` checks the film frame's number in `js/core/util.js` (no browser): the screen and the export use the one rule, and a photo that is not open gets 12.
`test:frame-size` checks the size a framed photo is exported at (`fitFramed()` in `js/core/frame-layout.js`, no browser): the paper stays inside the browser's canvas limits in every style and shape, and a frame that fits changes nothing.
`test:colour` pins the colour maths in `js/core/model.js` (no browser): `splineEval`, `paramCurve`, `effective`, white balance, OKLab, `computeStats` on degenerate images and `buildLut` (its black-protection and look inputs and its cache).
It also reads `js/gpu/shaders.js` as text and fails, naming the constant, when the shader's OKLab matrices, luma weights, hue centres, white-balance exponents, whites/blacks factor, sRGB transfer or filmic shoulder drift from `model.js`.
`test:exif` checks EXIF reading in `js/core/analysis.js` (no browser): `readExif` on TIFF and JPEG headers it builds (both byte orders, a tag of the wrong type dropped, a zero denominator, lying offsets and counts, every truncation of a valid file) and `exifLine` on strings, NaN, Infinity, zero and negative values.

`test:hist-steps` checks the rule for adding a history step (`addStep()` in `js/core/steps.js`, behind `pushStep()`): the undone steps are cut, the length stays within the cap, and `hi` points at the new step.

`test:tool-args` checks how an agent's arguments are held to a tool's schema (`js/core/tool-args.js`, no browser): `null` counts as not given, an empty text or a boolean is never a number, whole numbers for an index, required arguments and choices, and what a tone curve's points and a crop may be.

`test:sync-groups` checks that every develop key is in exactly one of the copy/paste and Library Sync groups (`SYNC_GROUPS` in `js/ui/library-bar.js`), so a new slider is not silently left out of both, and that every key the panels list is in a group.
`test:serve-paths` starts `serve.mjs` on a free port and sends raw HTTP: `..` in every spelling, hidden files, a symlink out of the photos folder, hostile, long and non-ASCII `export` names, nothing written outside the exports folder or overwritten, a listing that outlives a photo it cannot read, a photo deleted as it is asked for, and stale upload files removed at start-up.
It also checks that an upload over the size limit is refused by its headers, and that the temporary file of an upload never stays.
`test:relay-install` installs `relay/` alone in a temporary folder with `render.yaml`'s own commands and asks its health check (no browser; it needs the npm registry or npm's cache), so a broken `relay/package-lock.json` fails CI instead of the deploy.
`test:zip` checks the zip writer in `js/app/zip.js` (no browser): CRCs against a reference of its own, a set split at a small limit into readable parts, a file too large for any refused, and the part names.
`test:relay` checks the hosted relay without a browser (tokens, origins, forwarding, one tab at a time, timeouts, private sessions and codes, the OAuth flow with the MCP SDK's own client).
`test:render-build` runs `render.yaml`'s static build command into a temp folder and checks every file `sw.js` precaches and every file the page refers to (`index.html`, relative JS imports and literal `import()`, `new Worker`/`new URL(…)` paths, CSS `url()`, the manifest's icons; a regex scan, so a path built at run time is not seen) is published, that nothing outside the command's `cp` list is, `relay.json` is valid, and a `RELAY_URL` that would break it stops the build.
It also checks that the build puts the commit in `index.html`.
`test:relay-e2e` serves the page as a static site on a host that is not localhost, pairs it through the Agent relay dialog and drives it over MCP, then has two visitors connect by themselves through `relay.json` and signs an agent in to one of them with its code.
Its last part, which `connection` as an argument runs alone, puts a stand-in relay in the browser: a refusal that passes, a refused token, a socket gone silent, calls queued when the connection ends, Reconnect after a takeover, and blocked storage.
`test:pwa` checks the manifest, icons and precache list, then reloads the editor, decodes a HEIC and exports with the server stopped.
`test:apikey` checks More > AI provider and key against a faked `api.anthropic.com` and a faked OpenAI-compatible API (for Anthropic: it refuses a wrong key and keeps a good one in memory only, never in storage; an ask streams, runs a tool call that moves a slider and sends the result back with the turn's thinking block; `json()` parses; the quick tier uses the small model; a key the API later refuses, Forget key and a reload all turn Claude off; for an OpenAI-compatible provider: the model list is offered in a drop-down when no model is given, an ask streams a tool call split over chunks that moves Temp and sends the result back, `json()` reads JSON in a code fence, the AI button takes the provider's name, and the provider, address and model are remembered but the key is not; for Gemini: choosing it files the key under its name in the password manager and empties the key field, a key entered loads the models into a drop-down before Use, Other model… opens a field to type one, each provider keeps its own address and model, a key it refuses with a 400 is named as refused, its models are offered without `models/` and without embedding or image models, the thought signature goes back with the tool call, History names Gemini for its edit, a finished reply stays while the pointer is over it and then hides itself after its reading time, a failed ask shows what Gemini said and stays, with the prompt kept, the quick tier uses the model for quick tasks; a model list that names capabilities offers only models with images and tools, and an address with a query keeps it).
`test:webmcp-native` checks the tools are registered on `document.modelContext` and `navigator.modelContext`, once on each object, with stand-ins for a browser's own WebMCP.

- `CHROME=/path` or `FIREFOX=/path` uses an installed browser.
- The browser suites start `serve.mjs` through `tests/serve-helper.mjs` on port 8080 (`PORT=…` picks another).
  They fail at once, naming the port, when it is already in use (your own `node serve.mjs`, another worktree's run), instead of testing that server.
  The suites that start a relay (`webmcp-local-relay`, port 9333, `RELAY_PORT=…` picks another) fail the same way when that port is taken, after waiting up to 5 s for the previous browser's relay to close: a second relay on a busy port joins the first instead of failing, so the suite would drive your own editor tab's tools.
  The helper also removes its temp folders and stops its servers on Ctrl-C.
- Chromium's WebGL runs on the GPU when there is a render node (`/dev/dri/renderD*`) the user can open, headless too, on Mesa llvmpipe with `SOFTWARE_GL=1` (CI, below), and on SwiftShader otherwise (`tests/chrome-gl.mjs`).
  The main suite prints the renderer each browser used.
- Headless Firefox needs a GPU for WebGL2. Without one (CI, containers): `HEADED=1 xvfb-run -a npm test`.
- CI (`.github/workflows/test.yml`) runs the lint and the quick checks, then every browser suite in Chromium and Firefox under Xvfb with `SOFTWARE_GL=1`, which puts Chromium's WebGL on Mesa llvmpipe instead of SwiftShader (`tests/chrome-gl.mjs`, 2-3× faster there) and tolerates the GPU-less failures listed by exact name in `tests/software-gl-known-failures.txt`, each only up to a size bound set in `tests/agent-e2e.mjs`.
  A PR that changes only docs (`*.md`, `.claude/`) skips the test jobs; `paths-ignore` judges the whole PR, so a docs-only push to a PR that also changes code still runs them.
  The Gemini review runs when a PR opens or reopens and on every push to it (for branches of this repo, not forks), with the same `paths-ignore`.
  A new push to a PR cancels its superseded run; pushes to `main` each keep theirs.
