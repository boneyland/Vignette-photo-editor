---
name: audit-vignette
description: Audit the Vignette photo editor repo area by area for bugs, security, performance, test gaps, structure and docs drift, with low-resource parallel agents and a dated report whose fix plan becomes one pull request per item.
argument-hint: "[area[,area...] | all] [fix] [structure]"
---

# Audit Vignette

A thorough audit of the Vignette repo: `js/vignette.js` (the editor, ~10,000 lines and ~1 MB, split by `// ====` banner comments), the modules beside it (`js/stack.js`, `js/superres.js`, `js/formats.js`, `js/layers.js` and their workers), `index.html` and `css/vignette.css`, `serve.mjs`, the WebMCP bridge in `agent/`, the hosted relay in `relay/` (OAuth, private sessions per tab), the Render Blueprint `render.yaml`, CI in `.github/workflows/`, vendored `lib/`, and the tests in `tests/`. It is split into areas so that each run stays small and cheap.

An audit is read-only. It finds and reports; it fixes nothing unless `fix` is given (see Fixing).

## Where the repo lives and how changes land

- **GitHub:** `boneyland/vignette-photo-editor` (private), default branch `main`. Every change reaches `main` through a pull request: YH reviews it and **squash-merges** it (the only merge method allowed; the branch is deleted on merge, and the squash commit's subject ends in `(#<n>)`). Never push to `main`, merge a PR or approve one yourself.
- **CI:** `.github/workflows/test.yml` runs on every PR and on pushes to `main`: the node-only quick checks, then the browser suites in Chromium and Firefox under Xvfb with `SOFTWARE_GL=1` (failures listed in `tests/software-gl-known-failures.txt` print as KNOWN FAIL). It skips changes that touch only `**.md` and `.claude/**`, so an audit report or a skill change gets no CI run. Read a PR's checks with `gh api repos/boneyland/vignette-photo-editor/commits/<sha>/check-runs`.
- **Render:** `render.yaml` deploys from `main`: the editor as a static site (`https://vignette-photo-editor.onrender.com`) and the hosted relay `vignette-relay` (`https://vignette-relay.onrender.com`). Each PR gets a temporary preview of the static site, linked on the PR. Merging to `main` is a production deploy, so a finding in `relay/` or `render.yaml` affects every user of the hosted editor at once.
- **Where you run:** on YH's machine the repo is `/home/yh/projects/Vignette-photo-editor`; each branch gets its own worktree at `.worktrees/<branch>` (excluded in `.git/info/exclude`), never edits in the main tree. In a cloud or project-thread session the repo is a fresh clone: work on a branch with a meaningful name (see Fixing) and push it. Either way, audit the commit at `origin/main` unless the user names a branch or PR (`git fetch origin main` first, and give the sha in the report).

**Cost:** each area agent reads up to ~250 KB of source, so `all` costs many times one area. Say so when the user asks for `all` and offer one area, or a few, at a time. Note each run's agent count and time in its report, so later runs can quote a real figure.

## Usage

Arguments, in any order. Areas: `render`, `develop`, `detail`, `masks-layers`, `geometry`, `io`, `library`, `state`, `ui-a11y`, `assist-share`, `agent-server`, `relay-deploy`, `security-privacy`, `tests`, `docs` (see Areas).

- `/audit-vignette` with no argument: list the areas and their status from `audits/STATUS.md` (on `main`; it may not exist yet before the first committed report), then audit the next area not yet done or changed most since its last audit.
- `/audit-vignette <area>[,<area>]`: audit only the areas named.
- `/audit-vignette all`: audit every area in batches (see Resource limits). Use this only when the user asks for it explicitly.
- Add `fix` to fix the Fix plan's items after the report, one PR each (see Fixing).
- Add `structure` to look for structure candidates too (see Kinds); it is on by default with `all`.
- Read the newest report for the same areas in `audits/` first, if there is one: its open findings and Fix plan feed "Since the last audit". Also list PRs merged since its commit (`gh api 'repos/boneyland/vignette-photo-editor/pulls?state=closed&per_page=50'`, keep those with `merged_at`) and open PRs that touch the area, so a finding already fixed or in review is not reported as new.

## Areas

Every tracked file, and every banner section of `js/vignette.js`, belongs to exactly one area. The mapping below becomes the report's coverage table. Line numbers move with every commit, so find the current ranges first: `grep -nE '^// =+$' -A1 js/vignette.js` (banners) and `grep -n '^// ---- ' js/vignette.js` (subsections). A new banner or file joins the area that fits what it does; say so in the report. Never read the whole of `js/vignette.js` in one agent. Pass each agent only its ranges, plus names it may grep for elsewhere.

Left out (no agent reads them): `lib/` code (vendored, unmodified; its pins are checked in agent-server), `samples/`, `tests/fixtures/`, `photos/`, `exports/`, `thumb.png`, `package-lock.json`, `relay/package-lock.json`, `node_modules/`, `.claude/` (the skills themselves).

1. **render**: GPU engine banner, Built-in photographs, Canvas-2D fallback. The WebGL2 pipeline, shaders, precision, 8 and 16-bit paths, context loss, CPU fallbacks.
2. **develop**: Model banner (recipe, colour maths, curves, looks, LUT, uniforms, statistics; not its geometry, automatic masks or share hash), Panels and components, Simple mode, S1 Steerable looks. Light, white balance, curves, HSL, colour grading, tone mapping, effects. Check the maths, clamping and colour space (linear vs sRGB), and that the JS colour maths still mirrors the GLSL.
3. **detail**: the descreen and impulse-noise subsections of App core, the Stacking banner, `js/stack.js`, `js/stack-worker.js`, `js/superres.js`. Sharpening, denoise, impulse noise, debanding, descreen, moiré, stacking and super-resolution; that superres's GPU and JavaScript paths still do the same arithmetic.
4. **masks-layers**: Picture analysis banner, Model's automatic masks, Image layers banner and `js/layers.js`, Frames/borders/date stamp/text, and the masks refined, skin, refine brush and overlay modes subsections of the first-thirty-seconds banner. Masks (brush, subject, sky, ranges), image layers, blend modes, text.
5. **geometry**: Model's geometry subsection, the Masks/geometry/viewport banner, heal spots, lens blur. Crop, straighten, lens corrections, heal, the working-size proxy vs full-resolution export consistency.
6. **io**: Camera RAW and TIFF/HEIF banners, `js/formats.js`, `js/formats-worker.js`, App core's photos and sample photographs, the Export banner, photo info. File open (JPEG, PNG, TIFF, HEIC, RAW via `lib/flashraw`), EXIF and metadata read/write, export (JPEG, PNG, WebP, size caps), DPI and bit depth.
7. **library**: Library banner, compare and survey, conversational batch editing, reset and delete on many photos. IndexedDB storage, albums, ratings, selection, sync, folder linking, migrations, quota and large-library performance.
8. **state**: the rest of App core (state, render scheduling, history, tweens, thumbnails, scopes), Model's recipe <-> share hash, the Actions banner except `makeTools()`, copy and paste by group. History and undo, snapshots, presets and recipe links (validate parsing of untrusted links), persistence on reload.
9. **ui-a11y**: `index.html`, `css/vignette.css`, Direct interactions, the rest of the first-thirty-seconds banner (captions, three versions, edit replay, command palette, shortcuts sheet), Wiring and boot. Layout and overflow at narrow widths, keyboard shortcuts and conflicts, focus, ARIA, the command palette and search.
10. **assist-share**: the Claude (second pair of eyes) banner, S2 Match a vibe, Templates for posting (story, panorama carousel). What is sent off the device, handling of malformed or partial replies, behaviour offline or rate-limited, carousel splitting at the edges.
11. **agent-server**: `serve.mjs`, `agent/vignette-webmcp.js` (the WebMCP tools and the page side of the hosted relay: `relay.json`, the session secret in `lumens.relaySession`, reconnects, takeover by a newer tab), `makeTools()` and the Agent relay dialog `openRelay()` in `js/vignette.js`, `package.json`, `.gitignore`, and the pins: each `lib/*/VERSIONS.txt` against its files, and the relay CLI in `package.json` against `lib/webmcp/`. Host checks, path traversal, read-only photos folder, never-overwrite exports, tool input validation, when the agent tools switch on (localhost, `relay.json`, a hand-set relay, built-in WebMCP), which tools a static host offers.
12. **relay-deploy**: `relay/server.mjs`, `relay/oauth.mjs`, `relay/package.json`, `render.yaml`. The hosted, multi-user relay in production: OAuth 2.1 (metadata, dynamic client registration, PKCE S256, redirect URI rules, signed stateless codes and tokens, expiry and refresh rotation, what changing `OAUTH_SECRET` or `RELAY_TOKEN` does), session isolation (one session's agent can never reach another session's tab), pairing codes (single use, only while the tab is open), constant-time comparisons, rate limits keyed on `X-Forwarded-For`, socket and tab caps, origin checks (`ALLOWED_ORIGINS`), timeouts, what passes through the relay (previews, state) and what it logs. `render.yaml`: headers match `serve.mjs`, the static build copies every file the page loads (a new top-level folder is missed), env vars documented, the free plan's sleep. Where cheap, compare the live static site's headers with `render.yaml` (`curl -sI https://vignette-photo-editor.onrender.com/`); never send requests that change state to the production relay.
13. **security-privacy**: owns no files. Greps the whole repo for sinks and sources (`innerHTML`, `insertAdjacentHTML`, `new Function`, `eval`, hash and query parsing, `postMessage`, `fetch`, file names and EXIF strings reaching the DOM) and reads around each hit. XSS via file names, EXIF, presets or links; CSP (`index.html` has no meta CSP; `render.yaml` sends only `frame-ancestors`, `object-src` and `base-uri`: say whether a fuller one is worth adding); third-party scripts; anything that leaks photos or metadata, including through the hosted relay to whoever runs it; secrets in the repo, in Render config or in URLs (the `/mcp/<token>` path reaches request logs).
14. **tests**: `tests/` itself and `.github/workflows/test.yml`, judged against areas 1-12. Coverage gaps per area, flaky or browser-specific tests (Chromium and Firefox), tests that assert too little, and node tests that slice a function out of `js/vignette.js` by string search (`tests/impulse.mjs`, `descreen.mjs`, `auto-detect.mjs`), which break when a function is renamed or reformatted. CI: which suites it runs and which it leaves out (compare with the `npm run` scripts; at the time of writing `test:relay` and `test:relay-e2e` were not in CI), whether `paths-ignore` can skip a change that needs testing, and whether every line of `tests/software-gl-known-failures.txt` still fails (a stale line hides a regression).
15. **docs**: `AGENTS.md` (`CLAUDE.md` only includes it), `README.md`, `lib/*/VERSIONS.txt`, comments in `render.yaml` and `test.yml`, and code comments, against the code: files, scripts, flags, test names and behaviour that have moved or gone (for example the `APP_NAME` comment names a `build.sh` the repo doesn't have). The "Host on Render" steps against `render.yaml` and the relay's behaviour. `AGENTS.md` is the second most changed file, so drift there is likely.

Keep each agent under about 3,000 lines or 250 KB of source, whichever comes first (lines in `js/vignette.js` average ~100 characters and a few exceed 1,000). A larger area gets a second or third agent, split by section; at most 3 per area.

## Kinds

Every area is checked for bugs (wrong output, edge cases, races, unhandled failures, stale state), security, performance and test gaps. **Structure** runs only when named or with `all`: rules that only a browser test reaches because they sit in UI code inside `js/vignette.js`, and could move into a plain module beside it with node tests, as `js/stack.js`, `js/formats.js` and `js/layers.js` already did; also an interface as wide as what is behind it (many positional arguments, or many values returned). Structure findings are candidates, not defects.

## Workflow per area

1. **Scope:** find the area's code ranges with grep. Write the file and section to area table down now: it becomes the report's Coverage table. Note the size and pick the agent count (see Areas).
2. **Hot spots:** count which files change most: `git log -300 --no-merges --name-only --pretty=format: | grep -v '^$' | sort | uniq -c | sort -rn | head -25`. As `js/vignette.js` changes in most commits, also map its commits to areas by their subjects (`git log -300 --no-merges --format=%s`, often prefixed `Export:`, `Library:`, `Layers:`, `Super-resolution:`, `Relay:`, `Render:`). Since the repo moved to GitHub, each merged PR is one squash commit, so one commit can span several areas: count it for each area its files touch (`git show --stat <sha>`). Give each agent its area's counts. The same finding costs more in code that changes every week: findings there go earlier in the Fix plan.
3. **Review:** start `general-purpose` subagents with the Agent tool, not `Explore` (Explore reads excerpts, and bugs hide in the middle of long functions). Brief each one from [agent-brief.md](agent-brief.md): fill in the area, its ranges and files, the kinds in scope, the hot-spot counts and the last report, and paste the area's checklist above plus its key questions from the brief. The brief carries the read-only rule, the low-resource rules for agents, the context to read first (`AGENTS.md`, so documented choices aren't reported as faults), the finding format and what to report back (coverage and anything not checked). Bugs outside the area or kind are still reported. When a question paid off, or a new kind of bug turned up, add it to the brief's key questions for that area.

   Severity, the same for every area:
   - **high**: a user gets wrong output, loses an edit or a photo, or is exposed **now** (XSS, a read outside `photos/`, an overwrite in `exports/`, an agent reaching another session's tab, a token or code that can be guessed, replayed or leaked); or two copies of a rule (GLSL vs JS colour maths, superres GPU vs JS, preview vs export) have **already** drifted.
   - **medium**: a real bug with a narrow trigger, a notable performance cost on a 24 MP photo or a large library, or a rule copied in places that each need changing.
   - **low**: everything else worth knowing.
4. **Verify, merge, keep:** check each agent's findings as it reports, while the others run.
   - **Check** every high and medium finding yourself: open the cited lines (one `grep`/`sed` batch per agent is enough) and confirm the scenario happens: the guard isn't elsewhere, the caller can really pass that value. Where cheap, run a node-only test or a tiny Playwright check (see Resource limits). Drop what doesn't hold, move what's overstated to its proper severity, and count both. Lows may go in unchecked, marked so.
   - **Merge** findings several agents reported (the same copied code seen from each side): keep one, with all the locations, noting "reported by N areas". These are usually the most important.
   - **Keep bugs found by accident.** A finding outside the area or kind keeps its real label (`[bug]`), usually high. Never drop a real defect for being out of scope.
   - **Structure candidates, three at most**, in the hottest code. Before keeping one, name the rules and show no node test reaches them (grep `tests/*.mjs` other than `*-e2e.mjs`; a hit only in an e2e test means browser-only); list what the code depends on (the WebGL context, IndexedDB, the DOM, workers, timers) and check each can be passed in, which is worth it only when a test will use a stand-in; and check `AGENTS.md` doesn't record the current shape as intended. High when the rules changed in several of the last 300 commits, medium when settled, else low.
5. **Record:** write the report (template below) as `audits/YYYY-MM-DD-<areas>.md`, then update `audits/STATUS.md` (area, date, commit hash, counts). Later runs then skip areas audited since the last change to their code (`git log <hash>..origin/main -- <files>`). Commit them only when the user asks: then on a branch `audit/YYYY-MM-DD-<areas>` from `origin/main`, pushed, with a PR against `main` titled `Audit YYYY-MM-DD: <areas>` whose body is the report's Summary and Fix plan. It is markdown only, so CI does not run on it. Until it is merged, also put the report where the user can read it (attach it to the reply in a project thread).
6. **Report:** in chat, the summary, the high findings, and the Fix plan's first item as the question of what to fix first (or the PRs opened, with `fix`). Suggest the next area. A high finding in `relay/` or `render.yaml` is live in production: say so first.

### Report template

```
# Audit YYYY-MM-DD: <areas> (<kinds>)
Commit: <short sha> · Agents: <n> · Time: <minutes> · Findings: <high>/<medium>/<low> · Dropped on checking: <n> (<n> moved; <n> duplicates merged)

## Summary
Three to five sentences: the state of the code, what matters most, any bugs found.
Hot spots (last 300 commits): `<file or area>` <n>, ...

## Fix plan
Not started. Each item is one branch and one pull request against main, reviewed and squash-merged by YH once CI
passes, in this order. Line numbers are at commit <sha>; if they have moved, find the code by the quoted evidence.
Tick an item, with its PR number and squash commit, when it is merged.

- [ ] 1. **<bugs first>**: ... (covers H1, M3) · branch `fix/<area>-<topic>` · PR: (none yet)
- [ ] 2. ...
(3-7 items, hot code first, the largest refactors last. A structure item moves rules without changing what the
user sees: agree its interface with the user before any code; its branch adds node tests at the new module and
leaves the e2e tests unedited, as the proof.)

The rest can ride along with a branch that touches the same code, or wait for the next audit.

## Since the last audit
(only if an earlier report covers these areas) Its findings and plan items: fixed (PR #n) / in review (PR #n) / still
open / no longer applies.

## Findings
### High
### Medium
### Low
(each with an ID, in the finding format, its location as a link relative to audits/, e.g.
[js/vignette.js:123](../js/vignette.js#L123), and how it was checked)

## Coverage
| Area | Files and sections | Lines | Read in full | Not covered |

## Not checked
Runtime behaviour not exercised, browsers not run, anything skipped and why; which findings are read from the code
and not reproduced; whether the production deployment was looked at.
```

## Resource limits

- Run **at most 2 subagents at once** when on the user's device, or 4 in the cloud. Queue the rest.
- On YH's machine use the installed browsers (`CHROME`, `FIREFOX`) and the ports clear of YH's editor, as `verify-vignette` describes; Playwright's own browsers are not installed there. A cloud session has Chromium preinstalled (no Firefox WebGL2 without a GPU) and CI runs both browsers on every PR, so prefer pushing a branch and reading CI over a heavy local run.
- Use **only one browser at a time** for tests. Run headless, with Chromium by default. Run Firefox only for the areas where it matters (render, io, ui-a11y, tests).
- Run only the test suites for the area under audit, never the full suite in parallel. Before each test run, check free memory (`free -m`). If less than 2 GB is free, wait or run sequentially.
- Use test images of 12 MP or smaller, and don't keep large decoded buffers in Node scripts.
- Use `nice -n 10` for long test or build commands.
- Read files in ranges, never the whole of `js/vignette.js` (~1 MB) in one go.
- When checking a finding, prefer the node-only tests (`test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:superres`) or a bounded `node -e` on a sliced function; open a browser only when the finding needs one.

## Fixing (only with `fix`, or when the user approves)

- **One Fix plan item, one branch, one PR.** Branch from the latest `origin/main`, named `fix/<area>-<topic>` (for example `fix/relay-redirect-check`); a structure item is `refactor/<area>-<topic>`. On YH's machine, in its own worktree at `.worktrees/<branch>`, never in the main tree. In the cloud, rename the session's default branch to that name before pushing.
- Work through the plan in order (high-severity first), one commit per finding, each with a regression test where practical. A structure item first agrees its interface with the user.
- Before opening the PR, check the change with `verify-vignette` (it picks the tests that cover it and runs them lightly). Run the area's tests in Chromium, then Firefox where it matters, one after the other.
- Push the branch and open a PR against `main`: title in the repo's style (`<Area>: <what changed>`), body with what was wrong, the finding IDs and the report it came from, what changed, how it was tested (the exact `N/M passed` lines), and anything not covered. Add `boneyland` as assignee and request their review. Link the PR in the report's Fix plan item.
- Wait for CI (`test.yml`) and read every failed check before asking for review: fix real failures on the branch; never skip, loosen or quarantine a test to get green, and never add a line to `tests/software-gl-known-failures.txt` for a new failure. For a visible change, look at the PR's Render preview too. For a `relay/` or `render.yaml` change, say in the PR that merging deploys the hosted relay for every user, and what users or agents will notice (for example a sign-out when a secret changes).
- Answer review comments on the same branch. Don't merge; YH squash-merges. Once merged, tick the plan item with the PR number and squash commit (in the next audit report, or on the report's PR if it is still open).
- Report the PRs opened, their CI state, and what's left.
