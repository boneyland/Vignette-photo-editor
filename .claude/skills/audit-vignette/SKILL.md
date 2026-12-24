---
name: audit-vignette
description: Audit the Vignette photo editor repo area by area for bugs, security, performance, test gaps, structure, docs drift, accessibility and UI design, with low-resource parallel agents and a dated report whose fix plan becomes one pull request per item.
argument-hint: "[all | render|develop|detail|masks-layers|io|library|state|ui-code|assist-share|agent|server-pwa|relay-deploy|security-privacy|tests|docs|a11y|ui, comma-separated] [fix] [structure] [model=auto (default)|session|fable|opus|sonnet|haiku]"
---

# Audit Vignette

A thorough audit of the Vignette repo: the editor's modules (`js/main.js`, `js/wiring.js` and the folders `js/core/`, `js/gpu/`, `js/app/`, `js/ui/`, about 35,000 lines in about 67 files at 2026-12-21 (recount with `git ls-files js/main.js js/wiring.js js/core js/gpu js/app js/ui | xargs wc -l`); [docs/architecture.md](../../../docs/architecture.md) says which is which) and the modules beside them (`js/stack.js`, `js/superres.js`, `js/formats.js`, `js/layers.js` and their workers), `index.html` and `css/vignette.css`, `serve.mjs`, the installable-app files (`sw.js`, `js/pwa.js`, `manifest.webmanifest`, `icons/`), the WebMCP bridge in `agent/`, the hosted relay in `relay/` (OAuth, private sessions per tab), the Render Blueprint `render.yaml`, CI in `.github/workflows/`, vendored `lib/`, and the tests in `tests/`. It is split into areas so that each run stays small and cheap.

An audit is read-only. It finds and reports; it fixes nothing unless `fix` is given (see Fixing).

## Where the repo lives and how changes land

- **GitHub:** `boneyland/vignette-photo-editor` (public), default branch `main`.
  Every change to code, tests or deployment config reaches `main` through a pull request; docs-only changes (Markdown, `audits/`, `.claude/` skills) are committed straight to `main` when the user asks, with no PR (see `CLAUDE.md`).
  The maintainer (`boneyland`) reviews each PR and **squash-merges** it (the only merge method allowed; the branch is deleted on merge, and the squash commit's subject ends in `(#<n>)`).
  Never push to `main` unless the user asks, push code changes there at all, or merge or approve a PR yourself.
- **CI:** `.github/workflows/test.yml` runs on every PR and on pushes to `main`: the node-only quick checks, then the browser suites in Chromium and Firefox under Xvfb with `SOFTWARE_GL=1` (failures listed in `tests/software-gl-known-failures.txt` print as KNOWN FAIL).
  It skips changes that touch only `**.md` and `.claude/**`, so an audit report or a skill change gets no CI run.
  Read a PR's checks with `gh api repos/boneyland/vignette-photo-editor/commits/<sha>/check-runs`.
- **Render:** `render.yaml` deploys from `main`: the editor as a static site (`https://vignette-photo-editor.onrender.com`) and the hosted relay `vignette-relay` (`https://vignette-relay.onrender.com`).
  Each PR gets a temporary preview of the static site, linked on the PR.
  Merging to `main` is a production deploy, so a finding in `relay/` or `render.yaml` affects every user of the hosted editor at once.
- **Where you run:** on the maintainer's machine each branch gets its own worktree at `.worktrees/<branch>` inside the repo (excluded in `.git/info/exclude`), never edits in the main tree.
  In a cloud or project-thread session the repo is a fresh clone: work on a branch with a meaningful name (see Fixing) and push it.
  Either way, audit the commit at `origin/main` unless the user names a branch or PR (`git fetch origin main` first, and give the sha in the report).

**Cost:** each area agent reads up to ~500 KB of source, so `all` costs many times one area.
Say so when the user asks for `all` and offer one area, or a few, at a time.
Note each run's agent count and time in its report, so later runs can quote a real figure.

## Usage

Arguments, in any order. Areas: `render`, `develop`, `detail`, `masks-layers` (with geometry), `io`, `library`, `state`, `ui-code`, `assist-share`, `agent`, `server-pwa`, `relay-deploy`, `security-privacy`, `tests`, `docs`, `a11y`, `ui` (see Areas).

- `/audit-vignette` with no argument: list the areas and their status from `audits/STATUS.md` (on `main`; it may not exist yet before the first committed report), then audit the next area not yet done or changed most since its last audit.
- `/audit-vignette <area>[,<area>]`: audit only the areas named.
- `/audit-vignette all`: audit every area in batches (see Resource limits). Use this only when the user asks for it explicitly.
- Add `fix` to fix the Fix plan's items after the report, one PR each (see Fixing).
- Add `structure` to look for structure candidates too (see Kinds); it is on by default with `all`.
- Add `model=<name>` (`fable`, `opus`, `sonnet` or `haiku`) to run the subagents on that model: pass it as the Agent tool's `model` on every subagent the run starts.
  Add `model=session` to leave `model` out so they all inherit the session's model. Reject any other name rather than guess, and note that a costlier model than the session's raises the run's cost.
- Without a `model=` argument, or with `model=auto`, the session picks a model per area, never one costlier than its own.
  - **Session's model** for areas where a miss is subtle or costly: `render`, `develop`, `detail`, `masks-layers`, `io`, `state`, `assist-share`, `agent`, `relay-deploy`, `security-privacy`. These hold copied maths that drifts, bugs deep in long functions, untrusted input and security reasoning.
  - **`sonnet`** (or the session's model, if that is cheaper) for areas that are mostly checklists and comparing text against code: `docs`, `tests`, `server-pwa`, `library`, `ui-code`.
  - Move an area up to the session's model when its leads include a high-severity point, its recent diffs are large, or its last report found a high-severity bug; never move one down from that list.
  - Before starting the agents, print one line per area with its model and the reason, and record the choice in the report header.
- Read the newest report for the same areas in `audits/` first, if there is one: its open findings and Fix plan feed "Since the last audit". Also list PRs merged since its commit (`gh api 'repos/boneyland/vignette-photo-editor/pulls?state=closed&per_page=50'`, keep those with `merged_at`) and open PRs that touch the area, so a finding already fixed or in review is not reported as new.

## Areas

Every tracked file belongs to exactly one area (a long file may be split by section between two areas, as `js/core/model.js` is).
The mapping below becomes the report's coverage table.
Line numbers move with every commit, so find the current ranges first: `grep -nE '^// ---- ' <file>` lists a file's subsections.
A new file joins the area that fits what it does; say so in the report.
Check the mapping against `git ls-files js/` first, since files are added.
Pass each agent only its files and ranges, plus names it may grep for elsewhere.

Left out (no agent reads them): `lib/` code (vendored, unmodified; its pins are checked in server-pwa), `samples/`, `tests/fixtures/`, `photos/`, `exports/`, `thumb.png`, `package-lock.json`, `relay/package-lock.json`, `node_modules/`, `.claude/` (the skills themselves).

1. **render**: `js/gpu/engine.js`, `js/gpu/shaders.js`, `js/core/constants.js`, `js/core/demo.js`, `js/app/gl.js`, `js/app/render.js`, `js/app/fallback2d.js`, `js/ui/view.js` (view loop, scopes, before/after). The WebGL2 pipeline, shaders, precision, 8 and 16-bit paths, context loss, CPU fallbacks.
2. **develop**: `js/core/model.js` (recipe, colour maths, curves, looks, LUT, uniforms, statistics; not its geometry, automatic masks or share hash), `js/core/curve-edit.js` (tone-curve point editing), `js/ui/panels.js`, `js/ui/components.js`, `js/ui/simple.js`, the steerable-looks part of `js/ui/interactions.js`.
   Light (including Fade), white balance, curves, HSL, colour grading, tone mapping, effects.
   Check the maths, clamping and colour space (linear vs sRGB), and that the JS colour maths still mirrors the GLSL.
   Tests: `test:colour`, `test:curve-edit`.
3. **detail**: `js/app/cleanup.js` (descreen and impulse noise), `js/app/stacking.js`, `js/stack.js`, `js/stack-worker.js`, `js/superres.js`. Sharpening, denoise, impulse noise, debanding, descreen, moiré, stacking and super-resolution; that superres's GPU and JavaScript paths still do the same arithmetic.
4. **masks-layers** (includes geometry): `js/core/analysis.js`, `js/core/region.js`, `js/core/model.js`'s automatic masks and skin, `js/layers.js`, `js/app/layer-tex.js`, `js/app/lift.js`, `js/app/mask-px.js` (a mask's pixels, as an array or deflated), `js/app/layer-stack.js`, `js/app/layer-thumbs.js`, `js/ui/layer-list.js`, `js/ui/layers-panel.js`, `js/ui/frames.js` (frames, borders, date stamp, text), `js/core/frame-layout.js` (the paper's size), `js/ui/refine.js` (refined masks, refine brush, overlay modes) the masks part of `js/ui/masks.js`, and the geometry side: `js/core/model.js`'s geometry subsection, the crop, geometry and viewport parts of `js/ui/masks.js`, `js/ui/heal.js` (heal spots), lens blur (a mask-painted effect: its "Blur background" mask preset in `js/ui/masks.js` and the `blur` key in `js/core/model.js`; read its shader in `js/gpu/shaders.js`, around `float lb=`, though `render` owns that file).
   Masks (brush, subject, sky, ranges), image layers, blend modes, frame text; crop, straighten, lens corrections, heal, the working-size proxy vs full-resolution export consistency.
   Also the vector text and shape layers (`kind: 'text'` or `'shape'`) in the layer modules: `VL.draw()`, `vecTexAt()` and its cache key `VL.vecKey()`, `sharpLayersAt()` redrawing them at export size (the screen texture and the export must agree), a text layer's `scale` as type size, their masks and blend modes, undo and reload, and the `add_text_layer`, `add_shape_layer` and `update_layer` tools' arguments against what the drawing code accepts.
   Also drawn selections (`js/gpu/area.js`, masks of type `area`): outlines filled at the size being rendered, their limits, and tiles that meet; and the selection they come from (`js/core/outline.js`, `js/app/selection.js`, `js/ui/selection.js`).
   Tests: `test:layers`, `test:vector-layers`, `test:layers-panel`, `test:background` (the photo's own settings, `P.bg`), `test:area` (drawn selections), `test:selection` and `test:outline` (the selection tools), `test:cutout` (masks that make the photo transparent), `test:sky` (`skyMask()` on the samples), `test:subject` (`subjectMask()` on them), `test:frame-no`, `test:frame-size` (the framed export's cap), `test:mask-geo` (mask groups, which masks Paste and Sync copy, quarter turns).
   **Mask quality**: a code read cannot tell whether a mask is good, so the session runs [mask-gallery.mjs](mask-gallery.mjs) itself (one browser, the same set-up as the a11y scan) and looks at every sheet before briefing the agents:

   ```
   nice -n 10 node .claude/skills/audit-vignette/mask-gallery.mjs --out exports/audit/YYYY-MM-DD-masks
   ```

   It runs Sky and Subject on each photo in `samples/` and writes, per photo and mask, the photo, the photo with the mask tinted red and the mask alone, with its coverage.
   Look for sky missed (left at the frame's edges, between buildings, behind leaves, a clear blue sky not found at all: Beach covered 0% on 2026-12-20), and for sky taken where there is none (an indoor wall, water, a white shirt: Portrait's wall was 53% "sky").
   Each is a finding, with the sheet cited; give the agents the coverage numbers and what the sheets show, so they can trace the cause in `skyMask()` or `subjectMask()` (seed, thresholds, the connected-to-the-top rule).
   With reference masks drawn by hand (`--refs <dir>`, `<photo>-<mask>.png`, white = selected) it also gives IoU and the share missed or taken, so a fix can be measured before and after.
5. **io**: `js/app/raw.js`, `js/app/formats.js`, `js/formats.js`, `js/formats-worker.js`, `js/app/photos.js` (photos and sample photographs), `js/app/export.js`, `js/app/export-data.js` (export's pixel conversion and metadata writers), `js/srgb-icc.js` (the sRGB profile in every export), `js/app/png16.js` (16-bit PNG encoder), `js/zlib-stored.js` (zlib without compression), `js/app/zip.js`, `js/ui/svg-size.js`, photo info (the `// ---- photo info` section of `js/ui/onboarding.js`), EXIF read (`readExif()` and `exifLine()` at the end of `js/core/analysis.js`), the TIFF writer (`TiffWriter` and `K.tiff16` in `js/stack.js`).
   File open (JPEG, PNG, TIFF, HEIC, SVG, RAW via `lib/flashraw`), EXIF and metadata read/write, export (JPEG, PNG, WebP, size caps), DPI and bit depth.
   SVG and transparency: `decodeSvg()` (drawn by the browser through an image element: scripts and external references must not run or load), `svgOpts()` and the size dialog, `splitAlpha()` and `img.alphaTex`, the alpha path through `FS_GEOM`, the layer pass (`p.cov`) and `FS_VIEW`, and `applyCov()` un-matting PNG and WebP exports or putting JPEG on white.
   Tests: `test:formats`, `test:svg`, `test:photo-info`, `test:png16`, `test:zip`, `test:export-data`, `test:exif`, `test:export16-e2e`.
6. **library**: `js/app/library.js`, `js/app/layer-blobs.js` (which stored layer pictures go when a photo is deleted), `js/app/folders.js`, `js/ui/folders.js`, `js/ui/library.js`, `js/ui/library-bar.js`, `js/ui/cull.js` (compare and survey), `js/ui/batch.js` (conversational batch editing), `js/ui/photo-menu.js` (reset and delete on many photos). IndexedDB storage, albums, ratings, selection, sync, folder linking, migrations, quota and large-library performance.
7. **state**: `js/core/state.js`, `js/core/hooks.js`, `js/app/history.js`, `js/core/steps.js` (`pushStep()`'s rule: redo tail, cap), `js/app/hist-store.js` (a library photo's history kept between visits, under `<dbid>.hist`), `js/core/model.js`'s recipe <-> share hash, `js/ui/actions.js` (except the relay dialog), copy and paste by group. History and undo, snapshots, presets and recipe links (validate parsing of untrusted links), persistence on reload.
   Tests: `test:hist-steps`, `test:share-codes`, `test:sync-groups`, `test:mask-geo` (the mask rule of Paste and Sync).
8. **ui-code** (called `ui-a11y` before the `a11y` and `ui` areas were added): `index.html`, `css/vignette.css`, `js/main.js`, `js/wiring.js`, `js/core/util.js` (`el()`, `icon()` and the other small shared helpers), `js/ui/interactions.js` (direct interactions), `js/ui/onboarding.js` (captions, three versions, edit replay), `js/ui/palette.js` (command palette, shortcuts sheet), `js/ui/keyboard.js`, `js/ui/layout.js`, `js/ui/intro.js`, `js/ui/toast.js`.
   The code behind the interface: layout and overflow at narrow widths, keyboard shortcuts and conflicts, focus handling, ARIA in the markup and in `el()`/`ibtn()` calls, the command palette and search.
   The running app is judged by `a11y` and `ui`; when either has a recent report, take its open findings as leads for where to read.
9. **assist-share**: `js/ui/claude.js`, `js/ui/assist.js` (critique, culling, alt text, preset names), `js/ui/vibe.js` (match a vibe), `js/core/look-transfer.js`, `js/ui/templates.js` (story, panorama carousel), `js/ui/set.js` (edit a set), and the AI providers: `js/core/ai.js`, `js/core/api-sample.js` (Claude with the user's own key), `js/core/openai-sample.js` (OpenAI-compatible providers, Gemini, Ollama), `js/ui/api-key.js` (provider, key and model settings).
   What is sent off the device, handling of malformed or partial replies, behaviour offline or rate-limited, carousel splitting at the edges.
   The providers: the key stays in memory only (never in `localStorage`, a URL, a log, an error message or a history label) and goes only to the provider it was entered for; a user-typed base address (`normalizeBase()`: scheme, `http:` to a non-local host sending the key in clear, a path or query that redirects it); the tool loop (`MAX_ROUNDS`, malformed or endless tool calls, a reply that names a tool or argument the editor lacks); each provider's error and model-list shapes (arrays, missing fields, empty lists); aborts and timeouts on every request, and a stale reply landing after the provider or photo changed.
10. **agent**: `agent/vignette-webmcp.js` (the WebMCP tools and the page side of the hosted relay: `relay.json`, the session secret in `lumens.relaySession`, reconnects, takeover by a newer tab), `makeTools()` in `js/ui/tools.js`, `js/core/tool-args.js` (every call held to its tool's schema; `test:tool-args`), `js/ui/agent-hooks.js`, `js/core/agent-links.js` and the Agent relay dialog `openRelay()` in `js/ui/actions.js`.
    Tool input validation, when the agent tools switch on (localhost, `relay.json`, a hand-set relay, built-in WebMCP: registered on both `document.modelContext` and `navigator.modelContext`, once on each, through the polyfill; `test:webmcp-native`), instant mode (`?instant=1`, `set_instant`, reduced motion, a hidden tab), steps whose photo is switched or whose tab is hidden midway (`test:agent-steps`), which tools a static host offers.
    **Tool coverage:** list the editor's user-facing actions (the command palette's `commands()`, plus panel controls it leaves out, such as sliders, masks, layers, Looks, export options), list what the agent tools reach (`makeTools()` and the file tools in `agent/vignette-webmcp.js`, by their parameters, not only their names), and report each action no tool can do, or can do only in part (for example a slider group with some keys missing from a tool's schema).
    Report it as a table, Action | Where in the UI | Tool (or none) | Gap, under a "Tool coverage" heading after Findings.
    A missing tool is a finding of kind `[gap]`: medium when it is a core edit an agent is likely to be asked for, else low; an action left out on purpose (for example one AGENTS.md or a code comment says agents should not do) is noted, not reported.
    Also check the reverse: a tool argument the editor no longer supports.
11. **server-pwa**: `serve.mjs`, `package.json`, `.gitignore`, the installable app (`sw.js`, `js/pwa.js`, `manifest.webmanifest`, `icons/`: the `PRECACHE` list against every shipped file in `css/`, `js/`, `agent/`, `lib/`, `samples/` and `icons/`, network first with the 4 s fallback, never handling other origins, `api/`, `photos/` or `relay.json`, registration skipped in automated browsers unless `?sw=1`, cache versioning so a deploy is not stuck behind an old cache, the offline relay waiting for `online`; `test:pwa`), and the pins: each `lib/*/VERSIONS.txt` against its files, and the relay CLI in `package.json` against `lib/webmcp/`. Host checks, path traversal, read-only photos folder, never-overwrite exports.
    Tests: `test:pwa`, `test:serve-paths`.
12. **relay-deploy**: `relay/server.mjs`, `relay/oauth.mjs`, `relay/package.json`, `render.yaml`.
    The hosted, multi-user relay in production: OAuth 2.1 (metadata, dynamic client registration, PKCE S256, redirect URI rules, signed stateless codes and tokens, expiry and refresh rotation, what changing `OAUTH_SECRET` or `RELAY_TOKEN` does), session isolation (one session's agent can never reach another session's tab), pairing codes (single use, only while the tab is open), constant-time comparisons, rate limits keyed on `X-Forwarded-For`, socket and tab caps, origin checks (`ALLOWED_ORIGINS`), timeouts, what passes through the relay (previews, state) and what it logs.
    `render.yaml`: headers match `serve.mjs`, the static build copies every file the page loads (its `cp` list names each top-level file and folder, so a new one such as `sw.js`, `manifest.webmanifest` or `icons/` is missed until added; compare it with `sw.js`'s `PRECACHE` and the files `index.html` loads), env vars documented, the free plan's sleep.
    Where cheap, compare the live static site's headers with `render.yaml` (`curl -sI https://vignette-photo-editor.onrender.com/`); never send requests that change state to the production relay.
13. **security-privacy**: owns no files.
    Greps the whole repo for sinks and sources (`innerHTML`, `insertAdjacentHTML`, `new Function`, `eval`, hash and query parsing, `postMessage`, `fetch`, file names and EXIF strings reaching the DOM) and reads around each hit.
    XSS via file names, EXIF, presets or links; CSP (`index.html` has no meta CSP; `render.yaml` sends only `frame-ancestors`, `object-src` and `base-uri`: say whether a fuller one is worth adding); third-party scripts; anything that leaks photos or metadata, including through the hosted relay to whoever runs it; secrets in the repo, in Render config or in URLs (the `/mcp/<token>` path reaches request logs); `.github/workflows/gemini-pr-review.yml` sends each PR's diff to Google's Gemini API.
    The user's AI keys (`js/ui/api-key.js` and the `*-sample.js` clients): where each can end up (storage, the share hash, exports, the relay, an agent tool's reply, the console), and `anthropic-dangerous-direct-browser-access` exposing it to any script on the page.
    Untrusted text reaching a model that can call tools: file names, EXIF, a photo's own content, a share link or a library sidecar steering the in-app assistant or an agent into an edit, a delete or an export.
    Supply chain: actions in `.github/workflows/` pinned by tag rather than commit sha, `npx -y` without a version, vendored `lib/` code loaded from a CDN anywhere.
14. **tests**: `tests/` itself, `.githooks/`, `eslint.config.mjs`, `jsconfig.json`, `jsconfig.workers.json`, `types/` and the CI workflows in `.github/workflows/` (`test.yml`, and `gemini-pr-review.yml`: its permissions, what a PR's own files can make it do, and the secret it holds), judged against areas 1-12.
    Two agents fit: CI with the node-only tests (every `tests/*.mjs` that is not `*-e2e.mjs`, `formats.mjs`, `library-photos.mjs`, `library-folders.mjs` or `library-sidecars.mjs`; see the list under Resource limits) and their helpers (`source-decl.mjs`, `hooks.mjs`, `main-deps.mjs`, `serve-helper.mjs`, `icc-parse.mjs`), and the browser suites (every `*-e2e.mjs`, plus `formats.mjs`, `library-photos.mjs`, `library-folders.mjs` and `library-sidecars.mjs`, which launch a browser too).
    Coverage gaps per area, flaky or browser-specific tests (Chromium and Firefox), tests that assert too little, and node tests that run the editor's own functions outside the page through `sourceDecls()` (`tests/source-decl.mjs`, which parses the module, so reformatting is safe but a rename still breaks them).
    CI: which suites it runs and which it leaves out (diff the `npm run test:*` scripts in `package.json`, and the `tests/*.mjs` files, against the steps in `test.yml`, in both the node job and the browser matrix; list every one that is missing, don't rely on an earlier report), whether `paths-ignore` can skip a change that needs testing, and whether every line of `tests/software-gl-known-failures.txt` still fails (a stale line hides a regression).
    Agents can't run the browser suites, so **read `main`'s latest CI run yourself** while they work: `gh run list --workflow test.yml --branch main --limit 1`, then each browser job's log with `gh api --allow-escape-sequences repos/boneyland/vignette-photo-editor/actions/jobs/<job id>/logs > <scratch file>` (`gh run view --log` downloads one large zip and failed on network errors here), and grep it for `KNOWN FAIL` (each listed line, and by how much it fails: a tolerated check can hide a far larger failure than its comment says), checks skipped or labelled `(skipped…)`, the values a check prints (for example `(visible)` where it means to test a hidden tab), and `renderer`.
    In the 2026-12-18 audit this settled more findings than any agent.
15. **docs**: `AGENTS.md` (`CLAUDE.md` only includes it), `README.md`, `lib/*/VERSIONS.txt`, comments in `render.yaml` and `test.yml`, and code comments, against the code: files, scripts, flags, test names and behaviour that have moved or gone (for example the `APP_NAME` comment names a `build.sh` the repo doesn't have).
    The "Host on Render" steps against `render.yaml` and the relay's behaviour.
    `AGENTS.md` is the second most changed file, so drift there is likely.

16. **a11y**: owns no files; audits the running editor against WCAG 2.1 AA, then reads the code behind each failure (in the files of `ui-code` and the modules that build the panel concerned).
    See [Accessibility and UI](#accessibility-and-ui-a11y-ui).
    What to check, by WCAG criterion:
    - **Names, roles, values (1.1.1, 1.3.1, 3.3.2, 4.1.2):** every icon button has an accessible name (`aria-label`, not only a `data-tip` tooltip); every slider (`.sl .tr`) is `role="slider"` with `aria-valuenow`, `aria-valuemin`, `aria-valuemax` and an `aria-valuetext` in the unit shown (EV, K, %), updated as it moves, including when an agent or Auto moves it; toggles say `aria-pressed`; Look tiles and Library thumbnails have names; the photo canvas has a text alternative; the page has `lang`.
    - **Keyboard (2.1.1, 2.1.2, 2.4.3):** every tool, panel, Look, mask and layer control can be reached and used without a mouse, in a sensible order, in Simple and Pro mode and in the phone layout.
      In Pro, Tab moves focus and Ctrl/⌘ + . hides the panels (`togglePanels()`; with Shift the filmstrip too, matched on the physical key): check that Tab reaches every toolbar and panel control, and that Enter, Space and the arrows on a focused control act on it rather than firing editor shortcuts.
      Canvas work (crop, heal, brush, gradient, split) needs a keyboard path or an equivalent control.
      No shortcut fires while typing in a field.
    - **Focus (2.4.7; 2.4.11 from WCAG 2.2 where cheap):** a visible ring on everything that takes focus (`:focus-visible` in `css/vignette.css`, the slider track's own ring); focus never lands on something hidden or off screen.
    - **Dialogs and overlays:** `openDialog()`, the command palette (`#pal`), compare (`#cmpv`), the Library, the Claude panel and the shortcuts sheet: focus moves in on open, stays inside while open (no trap missing, none left behind), Escape closes, and focus returns to the control that opened it (`dlgReturn`).
    - **Contrast (1.4.3, 1.4.11):** the dark UI's greys (`--t1`, `--t2`, `--t3` and friends against `--bg*`) for text at 4.5:1 (3:1 at 18.66 px bold or 24 px), and slider tracks, thumbs, focus rings and the active-tool state at 3:1. Text drawn over the photo (captions, labels on the view, the date stamp is content and exempt) needs a backing.
    - **Zoom and reflow (1.4.4, 1.4.10):** at 200% zoom (`--zoom 2`) and at 320 CSS px wide nothing is cut off or needs scrolling both ways, panels still open, dialogs still fit.
    - **Motion and time (2.2.2, 2.3.3):** animated slider steps, the Before/After wipe and toasts respect `prefers-reduced-motion`; a toast that carries an action stays long enough to use it.
    - **Targets (2.5.8, AA in WCAG 2.2, worth knowing):** controls at least 24 x 24 CSS px, or spaced so.
17. **ui**: owns no files; a design critique of the running editor from screenshots, for a new or changed panel or dialog, or for the whole app (Simple, Pro, the Library, the phone layout, the main dialogs).
    See [Accessibility and UI](#accessibility-and-ui-a11y-ui).
    Per screen: **first impression** (what draws the eye in two seconds, and should it be the photo; is the next step obvious to someone new); **usability** (can the task be done, are controls where a Lightroom or Photos user would look, needless steps, controls that do nothing visible); **hierarchy** (reading order, what is emphasised, spacing, type sizes); **consistency** with the rest of the app (the same spacing, radii, icon set, button styles `btn`/`ib`/`pri`/`ln`, wording and British spelling, the same behaviour for similar controls, Simple and Pro agreeing).
    Note what works well too, so a fix does not undo it.
    Findings are about what a person sees; give the screenshot and the CSS or code to change.

Keep each agent under about 4,500 lines or 500 KB of source (about 130k tokens), whichever comes first (some lines exceed 1,000 characters, but the editor averages ~37 bytes a line, so the line limit usually binds first).
Each agent still reads in ranges of at most ~400 lines.
A larger area gets a second or third agent, split by section; at most 3 per area.

## Kinds

Every area is checked for bugs (wrong output, edge cases, races, unhandled failures, stale state), security, performance and test gaps.
The area checklists say what is particular to each area; the **cross-cutting checks** in [agent-brief.md](agent-brief.md#cross-cutting-checks-every-area) are the generic bug classes every agent runs over its own code as well (resource lifecycle, interrupted gestures, null lookups, async races, error paths, input fallbacks, peak memory, optimisations).
They are what the per-PR Gemini review kept finding and the area audits missed, because those read for each area's domain rules and not for these.
**Structure** runs only when named or with `all`: rules that only a browser test reaches because they sit in UI code, and could move into a plain module with node tests, as `js/stack.js`, `js/formats.js` and `js/layers.js` already did; also an interface as wide as what is behind it (many positional arguments, or many values returned).
Structure findings are candidates, not defects.

## Workflow per area

1. **Scope:** take the area's files from Areas, whole.
   Only the four files shared between areas need ranges: `js/core/model.js`, `js/ui/masks.js`, `js/ui/interactions.js` and `js/ui/actions.js`; find them with `grep -n '^// ---- ' <file>` (in `interactions.js` the steerable looks start at the `// S1.` comment instead: `grep -n '^// S1\.'`) and give each subsection to exactly one area.
   Write the file and section to area table down now: it becomes the report's Coverage table.
   Note the size and pick the agent count (see Areas).
   Then list every tracked file no area names, and give each one to an area before going on (the AI-provider files went unaudited for weeks this way):

   ```
   for f in $(git ls-files js agent relay serve.mjs sw.js index.html '.githooks/*' '.github/*' types 'jsconfig*'); d="\`${f%%/*}/\`"; case $f in js/* | agent/* | relay/*) d="$f" ;; esac; grep -qF -e "$(basename $f)" -e "$d" .claude/skills/audit-vignette/SKILL.md || echo "$f"; done
   ```

   Name each one in the report's Coverage table, with the area it joined; if it will stay there, add it to that area in this file too.
2. **Hot spots:** count which files change most: `git log -300 --no-merges --name-only --pretty=format: | grep -v '^$' | sort | uniq -c | sort -rn | head -25`.
   Leave out `js/vignette.js`: it held the whole editor until the ES modules migration deleted it (step 4.11, PR #67), so older commits count there, not against the modules that replaced it; a module's count only starts at that migration.
   Also map commits to areas by their subjects (`git log -300 --no-merges --format=%s`, often prefixed `Export:`, `Library:`, `Layers:`, `Super-resolution:`, `Relay:`, `Render:`).
   Since the repo moved to GitHub, each merged PR is one squash commit, so one commit can span several areas: count it for each area its files touch (`git show --stat <sha>`).
   Give each agent its area's counts: filter the file counts to the area's own files (for example `| grep -E '^(tests/|\.github/)'` for `tests`), since docs such as `docs/` and `AGENTS.md` top the repo-wide list.
   The same finding costs more in code that changes every week: findings there go earlier in the Fix plan.
3. **Leads:** before the agents start, collect two kinds of lead per area, cheaply, yourself (on the maintainer's machine `gh` needs the sandbox off):
   - **Gemini's reviews.** Every PR gets one comment from `gemini-pr-review.yml`, marked `<!-- gemini-pr-review -->` and rewritten on each push.
     GitHub keeps every earlier version, so read them all: each push got a fresh review, the reviews vary a lot from run to run, and a point raised on an early push and gone from the last one is either fixed by the next commit (the maintainer agreed it was real) or dropped by chance (still open).
     For the PRs merged since the area's last audit (or the last 40 if it has none) that touch its files (`gh api repos/boneyland/vignette-photo-editor/pulls/<n>/files --jq '.[].filename'`), fetch every version, newest first (each `diff` is that version's whole text, not a diff; PR #110 had 10):

     ```
     gh api graphql -F n=<n> -f query='query($n:Int!){repository(owner:"boneyland",name:"vignette-photo-editor"){pullRequest(number:$n){comments(first:100){nodes{author{login} body userContentEdits(first:100){nodes{editedAt diff}}}}}}}' \
       --jq '.data.repository.pullRequest.comments.nodes[] | select(.author.login=="github-actions" and (.body | contains("<!-- gemini-pr-review -->"))) | if (.userContentEdits.nodes | length) == 0 then "## only\n\(.body)" else (.userContentEdits.nodes[] | "## \(.editedAt)\n\(.diff // "")") end'
     ```

     (A comment never edited has no saved versions, so the query prints its `body`.)
     Merge the points across versions (the same claim reworded is one lead), noting for each the first and last version that raised it and whether a commit between them touched that code (`gh api repos/boneyland/vignette-photo-editor/pulls/<n>/commits --jq '.[] | "\(.sha[0:7]) \(.commit.committer.date) \(.commit.message | split("\n")[0])"'`).
     Keep each point under its "Bugs, security risks or edge cases" heading that names a file and a concrete failure, and check whether the PR's later commits or a later PR (`git log -S'<code>'`) dealt with it.
     Many points are speculative ("ensure that…", a guard that already exists, a platform the project doesn't support): a lead, never a finding until checked.
     Pass the open ones to the agent, one line each, `PR #n | file:line | claim`.
   - **Recent diffs.** For the five largest of those PRs, the diff of the area's files (`git show <squash sha> -- <files>`), so the agent reads what changed with the question Gemini asks and an area read misses: what did this change break around it? A selector or markup change that an event handler's `closest()` or a test still expects (PR #98 made the library tile's opener a `<button>`, and the tile's click guard on `closest('button')` then swallowed every click); a function whose callers, return shape or arguments changed; a new resource with no teardown; a copied rule changed in one copy only.
4. **Review:** for `a11y` and `ui`, follow [Accessibility and UI](#accessibility-and-ui-a11y-ui) instead of this step.
   Otherwise start `general-purpose` subagents with the Agent tool, not `Explore` (Explore reads excerpts, and bugs hide in the middle of long functions).
   Pass each the model Usage gives it: the area's chosen model by default (`auto`), the named one with `model=<name>`, none with `model=session`.
   Brief each one from [agent-brief.md](agent-brief.md): fill in the area, its ranges and files, the kinds in scope, the hot-spot counts, the leads and the last report, and paste the area's checklist above plus its key questions from the brief.
   The brief carries the read-only rule, the low-resource rules for agents, the context to read first (`AGENTS.md`, so documented choices aren't reported as faults), the cross-cutting checks, the edge-case pass over the hottest functions, the finding format and what to report back (coverage, the leads settled and anything not checked).
   Bugs outside the area or kind are still reported.
   When a question paid off, or a new kind of bug turned up, add it to the brief's key questions for that area.

   Severity, the same for every area:
   - **high**: a user gets wrong output, loses an edit or a photo, or is exposed **now** (XSS, a read outside `photos/`, an overwrite in `exports/`, an agent reaching another session's tab, a token or code that can be guessed, replayed or leaked); or two copies of a rule (GLSL vs JS colour maths, superres GPU vs JS, preview vs export) have **already** drifted.
   - **medium**: a real bug with a narrow trigger, a notable performance cost on a 24 MP photo or a large library, or a rule copied in places that each need changing.
   - **low**: everything else worth knowing.
5. **Verify, merge, keep:** check each agent's findings as it reports, while the others run.
   - **Check** every high and medium finding yourself: open the cited lines (one `grep`/`sed` batch per agent is enough) and confirm the scenario happens: the guard isn't elsewhere, the caller can really pass that value.
     Where cheap, run a node-only test or a tiny Playwright check (see Resource limits).
     Drop what doesn't hold, move what's overstated to its proper severity, and count both.
     Lows may go in unchecked, marked so.
   - **Merge** findings several agents reported (the same copied code seen from each side): keep one, with all the locations, noting "reported by N areas". These are usually the most important.
   - **Keep bugs found by accident.** A finding outside the area or kind keeps its real label (`[bug]`), usually high. Never drop a real defect for being out of scope.
   - **Structure candidates, three at most**, in the hottest code.
     Before keeping one, name the rules and show no node test reaches them (grep `tests/*.mjs` other than `*-e2e.mjs`; a hit only in an e2e test means browser-only); list what the code depends on (the WebGL context, IndexedDB, the DOM, workers, timers) and check each can be passed in, which is worth it only when a test will use a stand-in; and check `AGENTS.md` doesn't record the current shape as intended.
     High when the rules changed in several of the last 300 commits, medium when settled, else low.
   - **Recall check.** Before writing the report, set the Gemini leads beside the findings: each lead the agent settled is confirmed (a finding), not a defect (one line why) or fixed (PR).
     A lead confirmed by you but missed by the agent's own reading, and any real bug a reviewer or user reported in the area since the last audit, is a miss: name the check that would have caught it and add it to the brief's cross-cutting checks or the area's key questions, in the same commit as the report.
     This is how the brief learns.
6. **Record:** write the report (template below) as `audits/YYYY-MM-DD-<areas>.md`, then update `audits/STATUS.md` (area, date, commit hash, counts).
   Later runs then skip areas audited since the last change to their code (`git log <hash>..origin/main -- <files>`).
   Commit them only when the user asks: then straight to `main` with the subject `Audit YYYY-MM-DD: <areas>` (markdown only, so no PR and no CI run), and push only if the user asks.
   In a cloud or project-thread session, where `main` can't be pushed to directly, use a branch `audit/YYYY-MM-DD-<areas>` and a PR with the Summary and Fix plan as its body.
   Until the report is on `main`, also put it where the user can read it (attach it to the reply in a project thread).
7. **Report:** in chat, the summary, the high findings, and the Fix plan's first item as the question of what to fix first (or the PRs opened, with `fix`).
   Suggest the next area.
   A high finding in `relay/` or `render.yaml` is live in production: say so first.

### Report template

```
# Audit YYYY-MM-DD: <areas> (<kinds>)
Commit: <short sha> · Agents: <n> (<model, "session", or with auto each area's: render opus, docs sonnet>) · Time: <minutes> · Findings: <high>/<medium>/<low> · Dropped on checking: <n> (<n> moved; <n> duplicates merged)

## Summary
Three to five sentences: the state of the code, what matters most, any bugs found.
Hot spots (last 300 commits): `<file or area>` <n>, ...

## Fix plan
Not started. Each item is one branch and one pull request against main, reviewed and squash-merged by the maintainer once CI
passes, in this order. Line numbers are at commit <sha>; if they have moved, find the code by the quoted evidence.
Tick an item, with its PR number, in a commit on that PR's own branch.

- [ ] 1. **<bugs first>**: ... (covers H1, M3) · branch `fix/<area>-<topic>` · PR: (none yet)
- [ ] 2. ...
(3-7 items, hot code first, the largest refactors last. A structure item moves rules without changing what the
user sees: agree its interface with the user before any code; its branch adds node tests at the new module and
leaves the e2e tests unedited, as the proof.)

The rest can ride along with a branch that touches the same code, or wait for the next audit.

## Since the last audit
(only if an earlier report covers these areas) Its findings and plan items: fixed (PR #n) / in review (PR #n) / still
open / no longer applies.

## Leads from PR reviews
| PR | Claim (Gemini) | Location | Outcome: finding ID / not a defect (why) / fixed (PR) | Agent found it on its own |
Misses (a lead confirmed that the reading did not find): the check added to the brief for each.

## Findings
### High
### Medium
### Low
(each with an ID, in the finding format, its location as a link relative to audits/, e.g.
[js/app/export.js:123](../js/app/export.js#L123), and how it was checked)

## Coverage
| Area | Files and sections | Lines | Read in full | Not covered |

## Not checked
Runtime behaviour not exercised, browsers not run, anything skipped and why; which findings are read from the code
and not reproduced; whether the production deployment was looked at.
```

## Accessibility and UI (a11y, ui)

These two areas look at the running editor, not at a file list, so they skip the per-area agents: the session runs one browser itself, then reads only the code behind what it found. Audit `origin/main` (or the named branch) from a clean checkout, as for every area.

1. **Set up.** `npm ci`, then `npm i --no-save axe-core` (axe-core is not a dependency; `--no-save` leaves `package.json` and the lock file alone, and the scan runs without it, minus the automated rules).
   In a cloud session use the preinstalled Chromium.
   On the maintainer's machine set `CHROME` and `FIREFOX`, run with the sandbox off and keep to port 8180, as `verify-vignette` describes.
2. **Scan.** [a11y-scan.mjs](a11y-scan.mjs) serves the checkout, opens the editor with `?instant=1` and, per state, writes a screenshot and checks axe-core's WCAG 2.1 A/AA rules, a Tab walk (stops, visible ring, focus off screen, focus leaving an open modal, what Escape does and where focus goes) and layout (horizontal scroll, controls cut off at the window's edge, controls partly clipped by a box that hides its overflow, controls covered by another element, pairs of controls whose boxes overlap with their outline counted, targets under 24 px).
   A state can also return a **probe**, `{ probe, ok, detail }`, for behaviour a screenshot cannot show; a failed probe is a finding.
   Its default states are `view`, `library`, `info`, `palette`, `keys`, `ask` (the Ask bar with its hint and suggestions, through a stub provider), `sync` (the Library's Sync settings dialog over three photos) and `sync-switch` (the same after changing the ticked groups and picking another source photo; its probe checks the ticks are kept).
   A dialog or bar that only appears after a few steps is not seen unless a state opens it: when the area under audit has one (a Library action's dialog, an export, a mask panel), add a state for it, and add it to the defaults when it is worth keeping.
   Add more with `--state "<name>=<js>"`, for example `--state "simple=__app.setMode('simple')"` or `--state "relay=document.querySelector('#b-more').click(); await new Promise(r => setTimeout(r, 300)); document.querySelector('#m-relay').click()"`.
   Run it at 100% and at 200% zoom, one after the other:

   ```
   D=exports/audit/YYYY-MM-DD-a11y   # git-ignored
   nice -n 10 node .claude/skills/audit-vignette/a11y-scan.mjs --out $D/chromium
   nice -n 10 node .claude/skills/audit-vignette/a11y-scan.mjs --out $D/chromium-zoom2 --zoom 2
   ```

   then once in Firefox (`--browser firefox`) on the maintainer's machine, or say it was not run.
   At 200% zoom (a 700 x 450 CSS px viewport) the editor switches to its phone layout, so that run covers the phone layout too.
   `report.json` holds each state's axe violations (rule, WCAG criteria, the first elements), the Tab order, the layout lists and the probe.
   The layout lists are leads: check each against its screenshot.
   Some overlaps are on purpose (the filmstrip's More button sits on its thumbnail); a clipped or covered button, or a selection ring drawn over its neighbour, is a finding.
3. **By hand**, for what a scan cannot judge: the keyboard path through the hot tools (adjust a slider and type a value, pick a Look, crop, add a mask, export) in Simple and Pro; whether each ring is visible enough against its background (look at the screenshot, not only the computed style); slider ARIA as values change (read `aria-valuenow`/`aria-valuetext` before and after a key press); `prefers-reduced-motion` (`page.emulateMedia({ reducedMotion: 'reduce' })`). Screen readers are not available here: read the names and roles from the accessibility tree (`page.accessibility.snapshot()` or axe's results) and say in Not checked that no screen reader was used.
4. **Find the cause.** axe reports elements, not causes: group its nodes by rule, find the code that builds them (grep the class or id in `js/` and `css/vignette.css`), and write one finding per cause, with how many elements it affects.
   For contrast, give the two colours, the ratio and the CSS variable to change; check that a fix does not break another state (the same variable is used widely).
   Drop an axe result that is wrong in context (for example, text over the photo), and say so.
5. **ui.** Look at the scan's screenshots yourself (and, for one panel or dialog, take a closer one with `verify-vignette`'s `shot.mjs --target <selector>`), screen by screen, through the questions under the `ui` area. Keep it to what a person sees and could change; a subjective point is low unless it stops a task.

Severity for these areas, in place of the general one:

- **high**: a keyboard or screen-reader user cannot do a core task (open a photo, adjust it, undo, export) or cannot leave a dialog; focus is lost with no way back; body text under 3:1. For `ui`: a person is likely to lose work or cannot find a core control.
- **medium**: a whole kind of control is unnamed, below contrast or out of reach by keyboard (all icon buttons, all sliders, a whole panel); a dialog with no focus trap or no focus return; reflow broken at 200%. For `ui`: an inconsistency or hierarchy problem across a whole screen.
- **low**: single elements, criteria from WCAG 2.2 only (target size, focus not obscured), polish.

Each finding gives its WCAG criterion (`a11y`) or the screenshot it was seen in (`ui`), the elements affected, and the code that builds them as a link. The report adds, after Findings:

```
## Contrast (a11y)
| Element | Foreground | Background | Ratio | Needed | Passes |

## Keyboard (a11y)
| State | Tab stops | Without a ring | Outside the modal | Escape | Focus after closing |

## What works well (ui)
```

Screenshots stay in `exports/audit/` (git-ignored); attach the ones the findings cite to the reply, and do not commit them. A fix item from these areas is checked with the same scan on its branch, and its PR quotes the before and after lines.

## Resource limits

- Run **at most 2 subagents at once** when on the user's device, or 4 in the cloud. Queue the rest.
- On the maintainer's machine use the installed browsers (`CHROME`, `FIREFOX`) and the ports clear of the maintainer's editor, as `verify-vignette` describes; Playwright's own browsers are not installed there. A cloud session has Chromium preinstalled (no Firefox WebGL2 without a GPU) and CI runs both browsers on every PR, so prefer pushing a branch and reading CI over a heavy local run.
- Use **only one browser at a time** for tests.
  Run headless, with Chromium by default.
  Run Firefox only for the areas where it matters (render, io, ui-code, a11y, tests).
- Run only the test suites for the area under audit, never the full suite in parallel.
  Before each test run, check free memory (`free -m`).
  If less than 2 GB is free, wait or run sequentially.
- Use test images of 12 MP or smaller, and don't keep large decoded buffers in Node scripts.
- Use `nice -n 10` for long test or build commands.
- Read files in ranges of at most ~400 lines.
- When checking a finding, prefer the node-only tests (`test:imports`, `test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:superres`, `test:relay`, `test:relay-install`, `test:render-build`, `test:png16`, `test:zip`, `test:export-data`, `test:colour`, `test:exif`, `test:curve-edit`, `test:frame-no`, `test:frame-size`, `test:mask-geo`, `test:sky`, `test:subject`, `test:hist-steps`, `test:tool-args`, `test:share-codes`, `test:sync-groups`, `test:serve-paths`, `test:markdown`; `test:formats`, `test:library` and `test:library-folders` launch a browser) or a bounded `node -e` on a sliced function; open a browser only when the finding needs one.
  New ones appear often: `grep -L chromium tests/*.mjs` against the `test:*` scripts in `package.json` finds them.

## Fixing (only with `fix`, or when the user approves)

- **One Fix plan item, one branch, one PR.** Branch from the latest `origin/main`, named `fix/<area>-<topic>` (for example `fix/relay-redirect-check`); a structure item is `refactor/<area>-<topic>`.
  On the maintainer's machine, in its own worktree at `.worktrees/<branch>`, never in the main tree.
  In the cloud, rename the session's default branch to that name before pushing.
- Work through the plan in order (high-severity first), one commit per finding, each with a regression test where practical. A structure item first agrees its interface with the user.
- Before opening the PR, check the change with `verify-vignette` (it picks the tests that cover it and runs them lightly). Run the area's tests in Chromium, then Firefox where it matters, one after the other.
- Push the branch and open a PR against `main`: title in the repo's style (`<Area>: <what changed>`), body with what was wrong, the finding IDs and the report it came from, what changed, how it was tested (the exact `N/M passed` lines), and anything not covered.
  Add `boneyland` as assignee and request their review.
  Link the PR in the report's Fix plan item.
- Wait for CI (`test.yml`) and read every failed check before asking for review: fix real failures on the branch; never skip, loosen or quarantine a test to get green, and never add a line to `tests/software-gl-known-failures.txt` for a new failure.
  For a visible change, look at the PR's Render preview too.
  For a `relay/` or `render.yaml` change, say in the PR that merging deploys the hosted relay for every user, and what users or agents will notice (for example a sign-out when a secret changes).
- Answer review comments on the same branch.
  Don't merge; the maintainer squash-merges.
  Tick the plan item with its PR number on the same branch, in the PR itself (`- [x] 1. … · PR: #<n>`), so the merge updates the report on `main`; never on `main` after the merge.
  The report must already be on `main` when the branch is cut (commit it first if it isn't), or the branch has no report to tick.
- Report the PRs opened, their CI state, and what's left.
