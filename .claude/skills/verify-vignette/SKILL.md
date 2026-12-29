---
name: verify-vignette
description: Check that one change to the Vignette photo editor works before its pull request goes for review - pick the tests that cover it, run them lightly (the maintainer's machine through Remote Control, or the cloud clone), read the PR's CI, take before/after screenshots and report exactly what passed.
argument-hint: "[branch | PR number]"
---

# Verify a Vignette change

Use this before asking for review of a pull request, or saying that one is ready to merge.
Give it a branch name or a PR number; with neither, it verifies the current branch.
It checks **one change**: the files the branch touches and what depends on them.
It is not an audit (that is `audit-vignette`, which sweeps the whole repo) and it is not the full suite unless the change needs it.

Verifying is read-only towards the code: it runs tests and takes screenshots.
If a check fails, fix the code on the branch and verify again.
Never edit, skip or loosen a test to get it to pass; if a test itself is wrong, say so and ask.

## Where things run

- **The repo is on GitHub** at `boneyland/vignette-photo-editor` (public), default branch `main`.
  Every change is a branch (`fix/<topic>`, `feat/<topic>`, `refactor/<topic>`, ...) pushed to GitHub with a pull request against `main`.
  The maintainer (`boneyland`) reviews it and **squash-merges** it (the only merge method allowed; GitHub deletes the branch on merge).
  Never push to `main`, merge, approve or rebase someone else's branch yourself.
- **CI** (`.github/workflows/test.yml`) runs on every PR: the lint and the node-only quick checks, then the browser suites in Chromium and Firefox under Xvfb with `SOFTWARE_GL=1` (failures listed in `tests/software-gl-known-failures.txt` print as KNOWN FAIL).
  It skips changes that touch only `**.md` or `.claude/**`.
  CI is a second opinion, not a replacement for this skill: its GPU-less renders tolerate known image-quality failures that a real GPU must pass.
- **Render** deploys `main` (the editor as a static site at `https://vignette-photo-editor.onrender.com`, the hosted relay at `https://vignette-relay.onrender.com`) and gives each PR a temporary preview of the static site, linked on the PR. Merging is a production deploy.
- **On the maintainer's machine** each branch gets its own worktree at `.worktrees/<branch>` inside the repo (excluded in `.git/info/exclude`); never edit, check out or pull in the main tree.
- **Browser tests run on the maintainer's machine through Remote Control.** If this session is already on the maintainer's machine (a local or Remote Control session), run them directly.
  If it is a cloud or project-thread session, start one Remote Control session on the repo folder and give it the exact commands below (worktree path, ports, browser order, resource rules, where to write screenshots).
  One Remote Control session at a time.
- **Node-only checks** (`npm run lint`, `test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:png16`, `test:zip`, `test:export-data`, `test:serve-paths`, `test:superres`, `test:tool-args`) need no browser. From a cloud session they can run in the device shell on the worktree; otherwise run them with the rest.
- **In a cloud or project-thread session** the repo is a fresh clone and Playwright's Chromium is preinstalled (`CHROME=$(ls -d /opt/pw-browsers/chromium-*/chrome-linux*/chrome | head -1)`; never `npm run browsers`).
  Node-only tests and Chromium suites that do not judge rendering quality (`test:relay`, `test:relay-e2e`, `test:library`, `test:library-folders`, `test:library-sidecars`, `test:library-storage`, `test:library-select`, `test:library-scale`, `test:palette`, `test:photo-info`) can run there after `npm ci`.
  It has no GPU, so rendering, WebGL2 and Firefox results come from the maintainer's machine (or CI, with its known failures); say which machine each result came from.

### Browsers on the maintainer's machine

Playwright's own browsers are **not installed** there; do not run `npm run browsers`. The home `CLAUDE.md` on that machine says to use the installed browsers, which every test and `shot.mjs` take through env vars:

```
export CHROME=/usr/bin/google-chrome
export FIREFOX=/usr/bin/firefox-devedition
```

Set both on every browser command below.
Google Chrome cannot start inside the sandboxed Bash tool (`socket() failed: Operation not permitted`, or a complaint about the SUID sandbox helper, means the sandbox, not a broken browser): run browser commands with the sandbox off.
Both browsers render on the GPU there, headless too (`tests/chrome-gl.mjs` picks it for Chrome); `npm test` prints each browser's renderer, so check it before reporting a real-GPU result.
Without `CHROME`, a run fails at once with "Executable doesn't exist at ~/.cache/ms-playwright/..."; that is a setup slip, not a test result.

## 1. Set up the worktree

```
cd "$(git rev-parse --path-format=absolute --git-common-dir)/.."   # the main checkout, from anywhere in the repo or a worktree
git fetch origin main <branch>                                 # for a PR number: gh api repos/boneyland/vignette-photo-editor/pulls/<n> --jq .head.ref
git worktree add .worktrees/<branch> <branch> 2>/dev/null || git worktree add .worktrees/<branch> -b <branch> origin/<branch>   # if it does not exist yet
git -C .worktrees/<branch> pull --ff-only                      # an existing worktree: bring it up to the pushed head
ln -sfn ../../node_modules .worktrees/<branch>/node_modules   # tests call node_modules/.bin/webmcp-local-relay by path
git -C .worktrees/<branch> status --short && git -C .worktrees/<branch> log --oneline origin/main..HEAD
```

In the cloud clone, `git fetch origin main <branch> && git checkout <branch>` instead. If the branch is behind `origin/main` and conflicts, say so: it needs `origin/main` merged in before it can be verified.

Run every command below from inside `.worktrees/<branch>`, never the main tree, so that the tests load the branch's code.
Note the commit hash you verify (`git rev-parse --short HEAD`); a result is only good for that commit.
Check it is the PR's head (`gh api repos/boneyland/vignette-photo-editor/pulls/<n> --jq .head.sha`): a result for an unpushed or older commit does not verify the PR.
Uncommitted changes: commit and push them first or say they were included.

## 2. Pick the tests

List what changed: `git diff --stat origin/main...HEAD`. The editor is split into modules under `js/core/`, `js/gpu/`, `js/app/` and `js/ui/` (one feature per file; [docs/architecture.md](../../../docs/architecture.md) says which is which), so the changed file names usually say which rows below match.

Always start with `npm run lint`, whatever changed: ESLint with correctness rules only (`eslint.config.mjs`), a few seconds, no browser.
It fails on a name that is not defined (a function neither imported nor handed over by a `bind*()` call), an assignment to an import or a constant, a duplicate key and the like.
A failure is a real finding: fix the code.
An `eslint-disable` comment is only for a deliberate exception and must say why.
A branch from before the lint was added has no `lint` script: say so, and run `npx eslint .` with `main`'s `eslint.config.mjs` only if asked.

Then run the union of the rows that match, in the order given (cheapest first):

| What changed | Run |
| --- | --- |
| Impulse noise (`impulseDenoise`) | `test:impulse`, then `test:chromium` |
| Descreen (`screenEst`, `descreenRows`) | `test:descreen`, then `test:chromium` |
| The other source clean-ups: JPEG blocks and halos (`deblockSrc`, `blockScale`), stripes (`E.destripe`), a clean-up that fails (`impulseFailed`) or lands late | `test:impulse`, then `test:compare`, `test:export16-e2e`, `test:cutout`, `test:chromium` |
| Auto's detectors (`impulseEst`, `stripeEst`, `printPeaks`, `printLevels`) | `test:auto`, then `test:chromium` |
| `js/stack.js`, `js/stack-worker.js`, `js/app/stacking.js` | `test:stack`, then `test:stack-e2e` |
| `js/app/png16.js`, `js/zlib-stored.js` (also the TIFF writer's fallback) | `test:png16`, `test:stack`, then `test:export16-e2e` |
| `js/srgb-icc.js` (the sRGB profile in every export) | `test:export-data`, `test:png16`, `test:stack`, then `test:export16-e2e`, `test:photo-info` |
| `js/app/zip.js` | `test:zip`, then `test:chromium` |
| `js/app/export-data.js` (export's pixel conversion and metadata writers) | `test:export-data`, then `test:export16-e2e`, `test:photo-info`, `test:svg` |
| `serve.mjs` | `test:serve-paths`, then `test:chromium` |
| `js/superres.js` | `test:superres`, then `test:superres-e2e` (compares WebGL2 with JavaScript) |
| `js/layers.js`, `js/app/layer-tex.js`, `js/app/lift.js`, `js/ui/layers-panel.js` | `test:layers`, `test:vector-layers`, `test:layers-panel`, `test:cutout` |
| The Layers panel's list: `js/ui/layer-list.js`, `js/app/layer-stack.js`, `js/app/layer-thumbs.js` | `test:layers-panel` in both browsers, then `test:layers` |
| Drawn selections: `js/gpu/area.js`, masks of type `area` | `test:mask-geo`, `test:share-codes`, then `test:area` in both browsers |
| The selection tools: `js/core/outline.js`, `js/app/selection.js`, `js/ui/selection.js` | `test:outline`, then `test:selection` in both browsers and `test:pointer` |
| The unlocked Background: `P.bg`, `bgActs()`, `lockPhoto()`, its tone and opacity in `FS_CUT` | `test:background` in both browsers, then `test:layers-panel`, `test:cutout` |
| Make transparent: `FS_CUT`, `isCut()`, `cutEdge()`, and anything that decides whether a frame is transparent (`pipe.clear`, `applyCov()`) | `test:mask-geo`, `test:cutout`, `test:svg`, `test:formats` |
| `js/app/layer-blobs.js` (deleting unused originals), `js/app/hist-store.js` | `test:library`, `test:library-storage`, `test:library-select` |
| `js/core/frame-layout.js`, `js/ui/frames.js` | `test:frame-size`, `test:frame-no`, then `test:chromium` |
| `js/formats.js`, `js/formats-worker.js`, `lib/utif`, `lib/libheif`, `decodeOriginal()`, `js/app/raw.js`, `lib/flashraw` | `test:formats` (also opens the generated `tests/fixtures/mini.dng`) |
| `js/app/library.js`, `js/app/hist-store.js`, `js/app/mask-px.js`, `js/ui/cull.js`, `js/app/folders.js`, `js/ui/folders.js`, `js/ui/library*.js`, IndexedDB, photos folder, sidecar files | `test:library`, `test:library-folders`, `test:library-sidecars`, `test:library-storage`, `test:library-select`, `test:library-scale` |
| Photo info, `js/app/export.js` | `test:photo-info`, and `test:chromium` for `export_photo` |
| Command palette, search, shortcuts | `test:palette` |
| `makeTools()`, `agent/`, `lib/webmcp`, `package.json` | `test:tool-args` (`js/core/tool-args.js`, no browser), `test:agent-steps` (a photo switched or the tab hidden during a step; undo, redo, reset, framing and refused arguments), then `test:chromium` (drives every MCP tool through the relay) |
| The automatic masks: `skyMask()` (`js/core/analysis.js`), `subjectMask()` (`js/core/model.js`) | `test:sky`, `test:subject`, then `test:layers` (the double exposure preset) and `test:chromium` |
| Mask groups, the masks Paste and Sync copy, rotate and flip (`js/core/model.js`), `js/ui/heal.js` | `test:mask-geo`, then `test:pointer` and `test:chromium` |
| GPU engine, develop maths, masks, geometry, Before/After, render scheduling | `test:chromium`, plus screenshots (step 4) |
| Comparisons: a snapshot or base shot in the split (`cmpSnapP()`, `state.snapKey`), Before without WebGL2 (`view2D()`), the waveform (`updateScope()`) | `test:compare`, then `test:chromium` |
| A lost graphics context (`js/app/restore.js`, `E.onrestored`), a new pipe, texture or cache that outlives a frame | `test:context-restore`, then `test:formats` |
| `index.html`, `css/vignette.css`, panels, layout | `test:palette`, `test:library-select`, plus screenshots |
| `relay/package.json`, `relay/package-lock.json` | `test:relay-install`, and the next row |
| `relay/server.mjs`, `relay/oauth.mjs`, `relay/package.json`, the relay half of `agent/vignette-webmcp.js`, `openRelay()` | `test:relay`, then `test:relay-e2e` |
| `render.yaml` | `test:relay-e2e`; then, once Render has built the PR preview, load it and check its response headers (`curl -sI <preview URL>`) against `render.yaml` |
| `.github/workflows/` | The PR's own CI run is the test: read every job (step 6) |
| Docs only (`AGENTS.md`, `README.md`, comments) | No tests. Check every script, flag, file and test name the text mentions exists (`npm run`, `node serve.mjs --help`, `ls`). |

Notes:

- A node-only test slices its function out of the source by string search (the file is named at the top of the test, for example `js/app/cleanup.js` or `js/core/model.js`); if it fails with "not found", the function was renamed or reformatted, which is a real finding.
- A new feature without a test is not verified by unrelated passing tests. Add a check to the nearest test file on the branch, or say plainly that nothing covers it.
- When the change touches code shared by many areas (`App core`, `Model`, render scheduling, history), add `test:chromium` even if a narrower row matched.

### Firefox

Every browser test takes `chromium` or `firefox` as an argument and runs both when given neither.
Pass one browser each time.
Run Chromium first; run the same tests in Firefox (`test:firefox` for the agent suite, `node tests/<file>.mjs firefox` for the others) only when Chromium passes and the change touches rendering or WebGL2, decoding, input events (keys, drag, wheel, drops), CSS or layout, or storage.
Otherwise say "Chromium only".
Headless Firefox needs a GPU for WebGL2; without one: `HEADED=1 xvfb-run -a node tests/<file>.mjs firefox`.

The full `npm test` (agent suite in both browsers) is for changes to the agent bridge, `serve.mjs` or the render pipeline, or when asked.

## 3. Run them lightly

The maintainer's machine is a working machine; keep the load small.

- **One test process and one browser at a time.** Never run tests in parallel or in the background while another runs. Headless only (except the Firefox GPU case above).
- **Ports clear of the maintainer's editor:** The maintainer may have the editor on 8080 and the relay on 9333. Run every browser test with `PORT=8180 RELAY_PORT=9433` (and `CHROME`, `FIREFOX` as above).
- **Check memory first:** `free -m`; if less than 2 GB is available, wait, and say so.
- **Lower priority and a time limit:** `nice -n 10 timeout 900 npm run <script>` (or `nice -n 10 timeout 900 node tests/<file>.mjs chromium`). Record how long each run took.
- **Clean up:** each test starts and stops its own `serve.mjs` and relay.
  After a run, check none is left: `pgrep -af "serve.mjs --port 818|webmcp-local-relay --port 9433|playwright_chromiumdev_profile|firefox-devedition"`.
  Stop only those you started, by PID.
- Keep extra test photos at 12 MP or smaller. Do not copy the maintainer's `photos/` into a test.
- A failed run is re-run once, alone, to tell flaky from broken. Report both results.

## 4. Look at it: serve and screenshot

For a visible change, show it, do not just describe it. Tests pass on things they check; a screenshot catches what they do not.

**Before/after** (`origin/main` against the branch, same browser, viewport, photo and state). Compare with `origin/main`, not the local `main`, which may be behind; keep a detached worktree of it, refreshed each time:

```
cd "$(git rev-parse --path-format=absolute --git-common-dir)/.."   # the main checkout, from anywhere in the repo or a worktree
git worktree add --detach .worktrees/_main origin/main 2>/dev/null || git -C .worktrees/_main checkout -q --detach origin/main
ln -sfn ../../node_modules .worktrees/_main/node_modules
```

Then:

```
cd "$(git rev-parse --path-format=absolute --git-common-dir)/../.worktrees/<branch>"
nice -n 10 node ../../.claude/skills/verify-vignette/shot.mjs --before ../_main --after . \
  --out ../../exports/verify/<branch>/<name> --photo samples/beach.jpg [--target view|page|<selector>] [--eval "<js>"] [--browser firefox]
```

Run it with `CHROME` set and the sandbox off, as above.
It serves both checkouts on 8180 and 8181, takes the same shot of each in one headless browser (hiding the Before/After labels, the agent caption and the timed hint toast), writes `before.png`, `after.png` and `compare.png` (side by side) and prints the share of pixels that differ by more than 6 levels.
`--eval` runs in the page before the shot to reach the state to show, for example `await window.__app.openInfo()`, or `window.__vignetteAgent.tools()` calls for an edit.
`--target view` (the default) is the photo view only; use `page` or a selector for panels and dialogs.
Page errors are printed and make it exit 1.

Read the numbers before the picture: an unrelated change should give 0% on `--target view`; a pixel change should be where the change says. Then look at `compare.png` yourself before describing it.

`exports/` is git-ignored, so `exports/verify/<branch>/` keeps screenshots out of both trees.
From a cloud session, fetch them with the device file tools and attach them to the reply; delete that folder once it has merged.
Do not commit screenshots to the branch; if one helps the review, describe it in the PR and attach it in the reply.

**Serving by hand** (for an interaction no script covers): from the worktree, `node serve.mjs --port 8181 --photos ./samples --exports /tmp/vignette-verify-exports` (photos is read-only, exports never overwrites; agent tools only switch on from localhost). Stop it when done.

## 5. Read the PR's CI

CI runs the suites in both browsers on every push to the PR. Once your own runs are done, read its result for the commit you verified:

```
gh api repos/boneyland/vignette-photo-editor/commits/<sha>/check-runs --jq '.check_runs[] | "\(.name): \(.status) \(.conclusion)"'
```

Wait for it to finish (a PR event or a later check, not a sleep loop).
For a failed job, read its log (the job's `details_url`) and say whether the failure is the change's, a line that belongs in `tests/software-gl-known-failures.txt` because it fails only without a GPU and passes on the maintainer's machine (say so, with your passing run, and let the maintainer decide), or also red on `main`.
Never add a known-failure line for a new failure to get green.
A change CI skips (`**.md`, `.claude/**`) has no run: say so.

## 6. Report faithfully

Report in this shape, in British English, without em dashes:

```
Verified <branch> (PR #<n>) at <short sha>, the PR's head (<n> commits on origin/main <main sha>).
Ran: lint clean; <script> chromium 41/41 passed (3m10s); <script> firefox 40/41 passed, 1 failed: "<check name>  <info>" (re-ran: failed again).
Not run: <tests and why, e.g. "Firefox: change does not touch rendering or input">.
Screenshots: compare.png (view, beach.jpg, Chromium): 0.000% pixels differ outside the panel.
CI: quick (lint and node-only checks) passed; browser (chromium) passed; browser (firefox) failed 1: "<check name>" (known GPU-less failure / the change's / also red on main).
Render preview: <URL>, looked at / not needed.
Not covered: <what no test or screenshot checked>.
Ready for review: yes / no, because <reason>.   PR: https://github.com/boneyland/vignette-photo-editor/pull/<n> (the maintainer squash-merges)
```

- Quote the `N/M passed` line each runner prints and every `FAIL` line in full. Never write "all tests pass" after running a subset; name the subset.
- Say which browsers, and if Firefox ran headed under xvfb.
- Say what was not checked and why. A test that did not run because of a timeout, a busy port or low memory is "not run", not "passed".
- Show the screenshots you describe. If a picture and a number disagree, say so.
- Say which machine each run came from (the maintainer's, the cloud clone, CI).
- If the verified commit is not the PR's head, or a push lands after you verified, the result is stale: say so.
- Hand-over: the PR link, branch name and worktree path.
  Never merge it yourself.
  After it is squash-merged, GitHub deletes the remote branch; the local one needs `git branch -D <branch>` (a squash merge is not an ancestor, so `-d` refuses), after `git worktree remove .worktrees/<branch>`, only when asked.
