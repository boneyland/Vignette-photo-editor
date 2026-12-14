---
name: verify-vignette
description: Check that one change to the Vignette photo editor works before YH merges its branch - pick the tests that cover it, run them lightly on YH's machine (browsers through Remote Control), take before/after screenshots and report exactly what passed.
---

# Verify a Vignette change

Use this before telling YH that a branch is ready to merge. It checks **one change**: the files the branch touches and what depends on them. It is not an audit (that is `audit-vignette`, which sweeps the whole repo) and it is not the full suite unless the change needs it.

Verifying is read-only towards the code: it runs tests and takes screenshots. If a check fails, fix the code on the branch and verify again. Never edit, skip or loosen a test to get it to pass; if a test itself is wrong, say so and ask.

## Where things run

- **The repo lives on YH's machine** at `/home/yh/projects/Vignette-photo-editor`. It has no remote and no PRs. Each change is a local branch in its own worktree at `.worktrees/<branch>` (excluded in `.git/info/exclude`), made from `main`. YH merges into `main` (`git merge --no-ff <branch>`, so history reads "Merge branch '<branch>'"). Never merge, rebase or commit on `main` yourself.
- **Browser tests run on YH's machine through Remote Control.** If this session is already on YH's machine (a local or Remote Control session), run them directly. If it is a cloud or project-thread session, start one Remote Control session on the repo folder and give it the exact commands below (worktree path, ports, browser order, resource rules, where to write screenshots). One Remote Control session at a time.
- **Node-only tests** (`test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:superres`) need no browser. From a cloud session they can run in the device shell on the worktree; otherwise run them with the rest.
- The cloud container has no copy of the repo and cannot download Playwright browsers, so never claim a browser result from it.

### Browsers on YH's machine

Playwright's own browsers are **not installed** there; do not run `npm run browsers`. YH's home `CLAUDE.md` says to use the installed browsers, which every test and `shot.mjs` take through env vars:

```
export CHROME=/var/lib/flatpak/exports/bin/io.github.ungoogled_software.ungoogled_chromium
export FIREFOX=/usr/bin/firefox-devedition
```

Set both on every browser command below. The Chromium flatpak cannot start inside the sandboxed Bash tool (`open(O_TMPFILE): Read-only file system` means the sandbox, not a broken browser): run browser commands with the sandbox off. Without `CHROME`, a run fails at once with "Executable doesn't exist at ~/.cache/ms-playwright/..."; that is a setup slip, not a test result.

## 1. Set up the worktree

```
cd /home/yh/projects/Vignette-photo-editor
git worktree add .worktrees/<branch> -b <branch> main      # if it does not exist yet
ln -sfn ../../node_modules .worktrees/<branch>/node_modules   # tests call node_modules/.bin/webmcp-local-relay by path
git -C .worktrees/<branch> status --short && git -C .worktrees/<branch> log --oneline main..HEAD
```

Run every command below from inside `.worktrees/<branch>`, never the main tree, so that the tests load the branch's code. Note the commit hash you verify (`git rev-parse --short HEAD`); a result is only good for that commit. Uncommitted changes: commit them first or say they were included.

## 2. Pick the tests

List what changed: `git diff --stat main...HEAD`. For `js/vignette.js`, see which banner sections the hunks fall in (`git diff -U0 main...HEAD -- js/vignette.js | grep '^@@'`, then `grep -nE '^// =+$' -A1 js/vignette.js` for the banners). Run the union of the rows that match, in the order given (cheapest first):

| What changed | Run |
| --- | --- |
| Impulse noise (`impulseDenoise`) | `test:impulse`, then `test:chromium` |
| Descreen (`screenEst`, `descreenRows`) | `test:descreen`, then `test:chromium` |
| Auto's detectors (`impulseEst`, `stripeEst`, `printPeaks`, `printLevels`) | `test:auto`, then `test:chromium` |
| `js/stack.js`, `js/stack-worker.js`, Stacking banner | `test:stack`, then `test:stack-e2e` |
| `js/superres.js` | `test:superres`, then `test:superres-e2e` (compares WebGL2 with JavaScript) |
| `js/layers.js`, Image layers banner | `test:layers` |
| `js/formats.js`, `js/formats-worker.js`, `lib/utif`, `lib/libheif`, `decodeOriginal()` | `test:formats` |
| Library banner, IndexedDB, photos folder | `test:library`, `test:library-select` |
| Photo info, Export banner | `test:photo-info`, and `test:chromium` for `export_photo` |
| Command palette, search, shortcuts | `test:palette` |
| `makeTools()`, `agent/`, `serve.mjs`, `lib/webmcp`, `package.json` | `test:chromium` (drives every MCP tool through the relay) |
| GPU engine, develop maths, masks, geometry, Before/After, render scheduling | `test:chromium`, plus screenshots (step 4) |
| `index.html`, `css/vignette.css`, panels, layout | `test:palette`, `test:library-select`, plus screenshots |
| Docs only (`AGENTS.md`, `README.md`, comments) | No tests. Check every script, flag, file and test name the text mentions exists (`npm run`, `node serve.mjs --help`, `ls`). |

Notes:
- A node-only test slices its function out of `js/vignette.js` by string search; if it fails with "not found", the function was renamed or reformatted, which is a real finding.
- A new feature without a test is not verified by unrelated passing tests. Add a check to the nearest test file on the branch, or say plainly that nothing covers it.
- When the change touches code shared by many areas (`App core`, `Model`, render scheduling, history), add `test:chromium` even if a narrower row matched.

### Firefox

Every browser test takes `chromium` or `firefox` as an argument and runs both when given neither. Pass one browser each time. Run Chromium first; run the same tests in Firefox (`test:firefox` for the agent suite, `node tests/<file>.mjs firefox` for the others) only when Chromium passes and the change touches rendering or WebGL2, decoding, input events (keys, drag, wheel, drops), CSS or layout, or storage. Otherwise say "Chromium only". Headless Firefox needs a GPU for WebGL2; without one: `HEADED=1 xvfb-run -a node tests/<file>.mjs firefox`.

The full `npm test` (agent suite in both browsers) is for changes to the agent bridge, `serve.mjs` or the render pipeline, or when YH asks.

## 3. Run them lightly

YH's machine is a working machine; keep the load small.

- **One test process and one browser at a time.** Never run tests in parallel or in the background while another runs. Headless only (except the Firefox GPU case above).
- **Ports clear of YH's editor:** YH may have the editor on 8080 and the relay on 9333. Run every browser test with `PORT=8180 RELAY_PORT=9433` (and `CHROME`, `FIREFOX` as above).
- **Check memory first:** `free -m`; if less than 2 GB is available, wait, and say so.
- **Lower priority and a time limit:** `nice -n 10 timeout 900 npm run <script>` (or `nice -n 10 timeout 900 node tests/<file>.mjs chromium`). Record how long each run took.
- **Clean up:** each test starts and stops its own `serve.mjs` and relay. After a run, check none is left: `pgrep -af "serve.mjs --port 818|webmcp-local-relay --port 9433|ungoogled_chromium|firefox-devedition"`. Stop only those you started, by PID.
- Keep extra test photos at 12 MP or smaller. Do not copy YH's `photos/` into a test.
- A failed run is re-run once, alone, to tell flaky from broken. Report both results.

## 4. Look at it: serve and screenshot

For a visible change, show it, do not just describe it. Tests pass on things they check; a screenshot catches what they do not.

**Before/after** (main against the branch, same browser, viewport, photo and state):

```
cd /home/yh/projects/Vignette-photo-editor/.worktrees/<branch>
nice -n 10 node ../../.claude/skills/verify-vignette/shot.mjs --before ../.. --after . \
  --out ../../exports/verify/<branch>/<name> --photo samples/beach.jpg [--target view|page|<selector>] [--eval "<js>"] [--browser firefox]
```

Run it with `CHROME` set and the sandbox off, as above. It serves both checkouts on 8180 and 8181, takes the same shot of each in one headless browser (hiding the Before/After labels, the agent caption and the timed hint toast), writes `before.png`, `after.png` and `compare.png` (side by side) and prints the share of pixels that differ by more than 6 levels. `--eval` runs in the page before the shot to reach the state to show, for example `await window.__app.openInfo()`, or `window.__vignetteAgent.tools()` calls for an edit. `--target view` (the default) is the photo view only; use `page` or a selector for panels and dialogs. Page errors are printed and make it exit 1.

Read the numbers before the picture: an unrelated change should give 0% on `--target view`; a pixel change should be where the change says. Then look at `compare.png` yourself before describing it.

`exports/` is git-ignored, so `exports/verify/<branch>/` keeps screenshots out of both trees. From a cloud session, fetch them with the device file tools and attach them to the reply; delete that folder once YH has merged.

**Serving by hand** (for an interaction no script covers): from the worktree, `node serve.mjs --port 8181 --photos ./samples --exports /tmp/vignette-verify-exports` (photos is read-only, exports never overwrites; agent tools only switch on from localhost). Stop it when done.

## 5. Report faithfully

Report to YH in this shape, in British English, without em dashes:

```
Verified <branch> at <short sha> (<n> commits on main <main sha>).
Ran: <script> chromium 41/41 passed (3m10s); <script> firefox 40/41 passed, 1 failed: "<check name>  <info>" (re-ran: failed again).
Not run: <tests and why, e.g. "Firefox: change does not touch rendering or input">.
Screenshots: compare.png (view, beach.jpg, Chromium): 0.000% pixels differ outside the panel.
Not covered: <what no test or screenshot checked>.
Ready to merge: yes / no, because <reason>.   Merge with: git merge --no-ff <branch>
```

- Quote the `N/M passed` line each runner prints and every `FAIL` line in full. Never write "all tests pass" after running a subset; name the subset.
- Say which browsers, and if Firefox ran headed under xvfb.
- Say what was not checked and why. A test that did not run because of a timeout, a busy port or low memory is "not run", not "passed".
- Show the screenshots you describe. If a picture and a number disagree, say so.
- Hand-over: branch name, worktree path and the merge command. After YH merges: `git worktree remove .worktrees/<branch>` and `git branch -d <branch>`, only when YH asks.
