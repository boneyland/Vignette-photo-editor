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
`strictNullChecks` is on (step 5.3 of `docs/es-modules-migration.md`): `null` and `undefined` are their own types, so reading a property of something that may be null is an error, and a `let x = null` needs a JSDoc type for anything else to be stored in it.
Otherwise not `strict`: a parameter without a JSDoc type is `any` and optional, so a call with an argument missing is caught only once the function has `@param` types; an object literal's type is open unless declared with `Closed<T>` (`js/core/util.js`).
A file with a `// @ts-nocheck` line (put it first) is skipped, and must be listed in `tests/ts-nocheck.txt`; the check fails when a marked file is not on the list or a listed file has lost its marker, so a new file is checked from the start and the list only shrinks (it has been empty since step 5.1 finished: keep it so).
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

Faster checks without a browser: `test:imports` (the page's import graph: every import is a relative path to a file that exists and exports the names, `import('…')` with a literal path included, no cycles among the static imports, each module imports only from its own layer or one below, `ui/` > `app/` > `core/` > `gpu/`, and every `hooks.NAME` read has a slot in `js/core/hooks.js` and every slot is read; `--graph` prints the edges), `test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:png16` (the 16-bit PNG writer).
`test:export16-e2e` exports 16-bit PNG and TIFF in the browser.
`test:stack-e2e` stacks a burst in the browser; `test:superres-e2e` makes a 2× and 1.5× super-resolution in it and compares WebGL2 with JavaScript.
`test:layers` checks image layers (blend maths, placement, masks, undo, reload).
`test:vector-layers` checks text and shape layers (placement, colours, blend modes, opacity, sharp type, the panel, undo, reload).
`test:library` checks the Library picks up added and removed photos.
`test:library-select` checks the Library's selection menu, keys and drag-to-select.
`test:photo-info` checks Photo info (format, sizes, print size, DPI, bit depth, memory) and the metadata of JPEG, PNG and WebP exports (read back with `exiftool` and `webpinfo`: CI installs both and fails without them, locally a missing one prints SKIP).
`test:pointer` presses on the photo with every tool and gesture (mouse, touch, pinch, pen, Simple's steering) and fails on any page error: the agent suites never send pointer events, so a broken handler passes them. It also drives the develop panels from the keyboard: a shut section header (Enter, Space, `aria-expanded`), a preset row, a History row, a grading wheel (arrows, Shift, Home) and the dial's `aria-valuemin`/`max`.
`test:formats` checks TIFF and HEIC against the PNG references in `tests/fixtures`.
`test:svg` checks opening SVG (size dialog, default sizes, the photos folder), transparency (view, thumbnails and Look previews, PNG and JPEG exports) and SVG layers (transparent, sharp at export size).
`test:share-codes` feeds hostile share links to the parsers in `js/core/model.js` (malformed, truncated, huge, `NaN`, `__proto__`, preset codes, a round trip, prototype names as a mask `type`, text and shape layers in a link, an index past the built-in photos; `applyCode` and `importPresetCode` need the DOM, so their regexes are read from the source and their steps repeated).
`test:sky` runs the automatic sky mask on the sample photos' 320 px proxies in `tests/fixtures/sky/` (no browser) and checks its coverage and points that must, or must not, be sky: sky boxed in by palm fronds, a sea horizon, a far hazy ridge, and white walls behind a person that are not sky.
Each fixture is the editor's `img.proxy` for that sample (width and height as two big-endian 16-bit numbers, then RGB, gzipped): regenerate it when a sample photo or the proxy size changes.

`test:curve-edit` checks the tone curve's point editing in `js/core/curve-edit.js` (no browser): a click left of a moved black point keeps the points in order, a drag cannot pass a neighbour, and an empty or invalid typed value is ignored.
`test:frame-no` checks the film frame's number in `js/core/util.js` (no browser): the screen and the export use the one rule, and a photo that is not open gets 12.
`test:colour` pins the colour maths in `js/core/model.js` (no browser): `splineEval`, `paramCurve`, `effective`, white balance, OKLab, `computeStats` on degenerate images and `buildLut` (its black-protection and look inputs and its cache).
It also reads `js/gpu/shaders.js` as text and fails, naming the constant, when the shader's OKLab matrices, luma weights, hue centres, white-balance exponents, whites/blacks factor, sRGB transfer or filmic shoulder drift from `model.js`.
`test:exif` checks EXIF reading in `js/core/analysis.js` (no browser): `readExif` on TIFF and JPEG headers it builds (both byte orders, a tag of the wrong type dropped, a zero denominator, lying offsets and counts, every truncation of a valid file) and `exifLine` on strings, NaN, Infinity, zero and negative values.

`test:hist-steps` checks the rule for adding a history step (`addStep()` in `js/core/steps.js`, behind `pushStep()`): the undone steps are cut, the length stays within the cap, and `hi` points at the new step.

`test:sync-groups` checks that every develop key is in exactly one of the copy/paste and Library Sync groups (`SYNC_GROUPS` in `js/ui/library-bar.js`), so a new slider is not silently left out of both, and that every key the panels list is in a group.
`test:serve-paths` starts `serve.mjs` on a free port and sends raw HTTP: `..` in every spelling, hidden files, a symlink out of the photos folder, hostile `export` names, nothing written outside the exports folder or overwritten.
`test:relay` checks the hosted relay without a browser (tokens, origins, forwarding, one tab at a time, timeouts, private sessions and codes, the OAuth flow with the MCP SDK's own client).
`test:render-build` runs `render.yaml`'s static build command into a temp folder and checks every file `sw.js` precaches and every file the page refers to (`index.html`, relative JS imports and literal `import()`, `new Worker`/`new URL(…)` paths, CSS `url()`, the manifest's icons; a regex scan, so a path built at run time is not seen) is published, that nothing outside the command's `cp` list is, `relay.json` is valid, and a `RELAY_URL` that would break it stops the build.
`test:relay-e2e` serves the page as a static site on a host that is not localhost, pairs it through the Agent relay dialog and drives it over MCP, then has two visitors connect by themselves through `relay.json` and signs an agent in to one of them with its code.
`test:pwa` checks the manifest, icons and precache list, then reloads the editor, decodes a HEIC and exports with the server stopped.
`test:apikey` checks More > AI provider and key against a faked `api.anthropic.com` and a faked OpenAI-compatible API (for Anthropic: it refuses a wrong key and keeps a good one in memory only, never in storage; an ask streams, runs a tool call that moves a slider and sends the result back with the turn's thinking block; `json()` parses; the quick tier uses the small model; a key the API later refuses, Forget key and a reload all turn Claude off; for an OpenAI-compatible provider: the model list is offered in a drop-down when no model is given, an ask streams a tool call split over chunks that moves Temp and sends the result back, `json()` reads JSON in a code fence, the AI button takes the provider's name, and the provider, address and model are remembered but the key is not; for Gemini: choosing it files the key under its name in the password manager and empties the key field, a key entered loads the models into a drop-down before Use, Other model… opens a field to type one, each provider keeps its own address and model, a key it refuses with a 400 is named as refused, its models are offered without `models/` and without embedding or image models, the thought signature goes back with the tool call, History names Gemini for its edit, a finished reply stays while the pointer is over it and then hides itself after its reading time, a failed ask shows what Gemini said and stays, with the prompt kept, the quick tier uses the model for quick tasks; a model list that names capabilities offers only models with images and tools, and an address with a query keeps it).
`test:webmcp-native` checks the tools are registered on `document.modelContext` and `navigator.modelContext`, once on each object, with stand-ins for a browser's own WebMCP.

- `CHROME=/path` or `FIREFOX=/path` uses an installed browser.
- The browser suites start `serve.mjs` through `tests/serve-helper.mjs` on port 8080 (`PORT=…` picks another).
  They fail at once, naming the port, when it is already in use (your own `node serve.mjs`, another worktree's run), instead of testing that server.
  The suites that start a relay (`webmcp-local-relay`, port 9333, `RELAY_PORT=…` picks another) fail the same way when that port is taken, after waiting up to 5 s for the previous browser's relay to close: a second relay on a busy port joins the first instead of failing, so the suite would drive your own editor tab's tools.
  The helper also removes its temp folders and stops its servers on Ctrl-C.
- Headless Firefox needs a GPU for WebGL2. Without one (CI, containers): `HEADED=1 xvfb-run -a npm test`.
- CI (`.github/workflows/test.yml`) runs the lint and the quick checks, then every browser suite in Chromium and Firefox under Xvfb with `SOFTWARE_GL=1`, which puts Chromium's WebGL on Mesa llvmpipe instead of SwiftShader (`tests/chrome-gl.mjs`, 2-3× faster there) and tolerates the GPU-less failures listed by exact name in `tests/software-gl-known-failures.txt`, each only up to a size bound set in `tests/agent-e2e.mjs`.
  A push to a PR that changes only docs (`*.md`, `.claude/`) skips the test jobs (the `changes` job looks at that push's files, since `paths-ignore` judges the whole PR), and the Gemini review runs when a PR opens or reopens, not on every push.
  A new push to a PR cancels its superseded run; pushes to `main` each keep theirs.
