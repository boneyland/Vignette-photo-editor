# Agent brief (fill in the <...> parts, delete the hints in brackets)

You are auditing one area of the Vignette photo editor repo at `<repo path>`, commit `<short sha>` (`origin/main` unless a branch or PR is named). The repo is on GitHub (`boneyland/vignette-photo-editor`); changes land on `main` through squash-merged pull requests, CI (`.github/workflows/test.yml`) runs on every PR, and `main` deploys to Render (the editor as a static site, the hosted relay as a web service).

**Area:** <n. name> (agent <i> of <k> for this area)
**Kinds in scope:** <bugs, security, performance, test gaps[, structure]>
**Your code:**

- <files, whole: js/ui/panels.js, ...> and, for a file shared with another area, <file> lines <start>-<end> (<subsection name>) ...
- <other files, whole: js/stack.js, serve.mjs, ...>

**Hot spots (last 300 commits):** <file or area> <n>, ... [from SKILL.md step 2; say which of your ranges these touch]
**Merged since the last audit / open PRs touching this area:** <#n title, ...> [so you don't report what is already fixed or in review]

## Rules

- **Read-only.** Don't edit, create, move or delete any file, don't commit, stash, push or switch branches, and don't open, comment on or review PRs. Never send requests that change state to the production deployment (`*.onrender.com`).
- **Read your code in full**, in ranges of at most ~400 lines. Bugs hide in the middle of long functions; don't skim.
- Outside your ranges, only `grep` for names you need (callers, guards, shared helpers) and read a few lines around each hit. Some lines are over 1,000 characters.
- **Go easy on the machine.** Don't start a browser, a dev server or a test suite. If one finding truly needs running code, use a single bounded `node -e` on a sliced function, or one of the node-only tests for your area (`npm run test:imports`, `test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:superres`, `test:relay`, `test:render-build`; `test:formats` and `test:library` launch a browser, so they are not among them), with `nice -n 10`, never in parallel with anything else, and no images over 12 MP.

## Read first

- `AGENTS.md`: files, run and test instructions, gotchas. A choice it records is a decision, not a fault: report it only if the code no longer matches it.
- The comment at the top of each of your files, which says what the code is meant to do.
- `<newest audits/ report for this area, if any>`: its open findings. Say for each one in your ranges whether it is fixed, still open or no longer applies.

## What to look for

[Paste the area's checklist from SKILL.md, then add its key questions. Ones worth asking:]

- **render**: what happens on `webglcontextlost`; half-float targets where `EXT_color_buffer_float` is missing; texture v=0 convention kept in every pass; does the Canvas-2D fallback say what it can't do? GL state carried between passes: a target made mid-pass (`target()`, `tex2d()` bind on the active unit) or a unit left bound from an earlier pass that the next draw samples while it renders into the same texture (WebGL refuses the draw as a feedback loop and the target stays black; Before's `LB` did this on a zoom); a mipmap flag (`mip`, `bmip`) not reset when its texture is drawn again; every Before path (`L0`, `LB`, a compared snapshot) at each of the three working sizes (fit, proxy, full), since a size change makes every target again.
- **develop**: does the JS colour maths (Model's "mirrors the GLSL") still match the shader, value by value? Clamps before `pow`/`log`; linear vs sRGB at each step; every slider key (Fade included) present in the recipe, the uniforms, the share hash, presets and the agent tool schema. Canvases in the panels (grading wheels, tone curve): each one's draw gives up at zero size, so is it drawn again when its section opens (`section()` in `js/ui/components.js` only toggles `shut`), its tab shows or the panel is resized, after a reload with the section collapsed?
- **detail**: GPU vs JavaScript superres arithmetic; worker failure and fallback; memory for N full-size frames; tile edges (halo) in impulse and descreen.
- **masks-layers**: masks marked `layer: id` kept, renamed and deleted with their layer; brush masks after a library reload; mask resolution vs the full-size export; text and shape layers: `vecTexAt()` cache key (`VL.vecKey()`) covers every drawing field, `sharpLayersAt()` draws the same thing as the screen at export size, empty or huge text, and `update_layer` fields that don't apply to the layer's kind.
- **masks-layers** (geometry too): does the proxy edit map exactly onto the full-resolution export (crop, rotate, heal positions)?
- **io**: malformed or truncated files (TIFF strips, HEIC, RAW); EXIF orientation; metadata kept or stripped as Export says; 16-bit paths; size caps; SVG (scripts, external references, huge or missing width/height, `svgOpts()` sizes) and alpha (matte on black, `applyCov()` on each export format, thumbnails and Look previews, layers over a transparent photo).
- **library**: IndexedDB upgrades and migrations; quota errors; blobs left behind after delete (`layer:` keys, `<dbid>.base`); performance at thousands of photos.
- **state**: undo across every kind of edit; share-hash parsing of hostile input; what survives a reload.
- **ui-code**: narrow widths; shortcut clashes with browser and OS keys; focus after dialogs close; labels on icon buttons (`ibtn()` sets a tooltip: does it set `aria-label` too?). Anything drawn on a canvas that is hidden at load (a collapsed section, a closed tab, the phone drawer at its tab row, a panel hidden by Ctrl/⌘ + .): what draws it when it appears?
- **a11y** (when an agent reads the code behind the scan's findings): where each unnamed or low-contrast element is built, and whether one helper fixes them all; slider ARIA kept in step when a value changes by key, drag, Auto, undo or an agent; every overlay's open, Escape and close paths, and where focus goes on each.
- **assist-share**: what leaves the device and when; malformed, partial or slow replies; offline; carousel slices at the edges.
- **agent**: tool argument validation in `makeTools()`; when the agent tools switch on (localhost, `relay.json`, hand-set relay); the page side of the relay: session secret storage, reconnect and backoff, takeover by a newer tab, what a static host offers; registration on `document.modelContext` and `navigator.modelContext`; instant mode. Tool coverage: every action in `commands()` and the panels, against what `makeTools()` and the file tools can do (by parameter); give the table, Action | Where in the UI | Tool (or none) | Gap.
- **server-pwa**: `serve.mjs` Host check, path traversal (`..`, encoded, symlinks), never-overwrite exports; the service worker (`sw.js`: `PRECACHE` against the shipped files, network-first fallback, what it must never handle, stale caches after a deploy) and `js/pwa.js`; `VERSIONS.txt` and `package.json` pins.
- **relay-deploy**: can one session's agent reach another session's tab, by guessing, replaying or racing? OAuth: redirect URI checks (scheme, host, exact match at token time), PKCE enforced, codes single-use, token type confusion (access vs refresh vs client id, all signed with one key), expiry, refresh rotation; pairing codes single-use and tied to an open tab; rate limits that a spoofed `X-Forwarded-For` defeats; constant-time comparisons everywhere a secret is compared; caps on sockets and tabs; timeouts that leave state behind; origin checks; what is logged. `render.yaml`: headers the same as `serve.mjs`, the static build's `cp` list copying every file the page loads (`sw.js`, the manifest and `icons/` included), env vars and defaults as `AGENTS.md` says.
- **security-privacy**: every `innerHTML`/`insertAdjacentHTML`/`new Function`/`eval` hit fed by a file name, EXIF, preset, link or agent; anything that sends a photo or its metadata off the device.
- **tests**: behaviour in your areas no test reaches; tests that pass whatever the code does; source-slicing tests that break on a rename; suites CI does not run (diff `package.json` scripts and `tests/*.mjs` against `test.yml`), `paths-ignore` gaps, stale lines in `tests/software-gl-known-failures.txt` (from the code you can only check each name still matches a check; whether it still fails is read from CI by the session); what a known-failure line tolerates besides the GPU-less difference (a crash folded into the same assertion, a prefix that matches other checks); checks skipped silently when a tool such as `exiftool` is missing; unseeded randomness; a suite reusing a server already on its port; agent tools no test calls (grep each `makeTools()` name in `tests/`); view states no test combines (the split or a snapshot compare while the zoom crosses a working size, after an edit that gives Before its own pass) and panel canvases no test opens from collapsed; `gemini-pr-review.yml`'s trust in the PR's own files.
- **docs**: each claim in `AGENTS.md` and `README.md` (files, scripts, flags, tests, behaviour, the Render and relay setup) against the code and `render.yaml`; comments that name things that don't exist.
- **structure** (if in scope): rules only an `-e2e` test reaches that could move to a plain module; what they depend on (WebGL, IndexedDB, DOM, workers, timers) and whether each can be passed in.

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
3. **Coverage:** each range and file you were given, `read in full` or `partly read` (which lines, and why).
4. **Not checked:** what you couldn't judge from reading (runtime, a browser, a GPU) and anything you skipped.

Keep it to findings and evidence; no summary of what the code does.
