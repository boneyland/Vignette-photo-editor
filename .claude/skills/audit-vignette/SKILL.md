---
name: audit-vignette
description: Audit the Vignette photo editor repo area by area for bugs, security, performance, test gaps, structure and docs drift, with low-resource parallel agents and a dated report with a fix plan.
---

# Audit Vignette

A thorough audit of the Vignette repo: `js/vignette.js` (the editor, ~10,000 lines and ~1 MB, split by `// ====` banner comments), the modules beside it (`js/stack.js`, `js/superres.js`, `js/formats.js`, `js/layers.js` and their workers), `index.html` and `css/vignette.css`, `serve.mjs`, the WebMCP bridge in `agent/`, vendored `lib/`, and the tests in `tests/`. It is split into areas so that each run stays small and cheap.

An audit is read-only. It finds and reports; it fixes nothing unless `fix` is given (see Fixing).

**Cost:** each area agent reads up to ~250 KB of source, so `all` costs many times one area. Say so when the user asks for `all` and offer one area, or a few, at a time. Note each run's agent count and time in its report, so later runs can quote a real figure.

## Usage

- `/audit-vignette` with no argument: list the areas and their status from `audits/STATUS.md`, then audit the next area not yet done.
- `/audit-vignette <area>[,<area>]`: audit only the areas named.
- `/audit-vignette all`: audit every area in batches (see Resource limits). Use this only when the user asks for it explicitly.
- Add `fix` to fix the high-severity findings after the report (see Fixing).
- Add `structure` to look for structure candidates too (see Kinds); it is on by default with `all`.
- Read the newest report for the same areas in `audits/` first, if there is one: its open findings and Fix plan feed "Since the last audit".

## Areas

Every tracked file, and every banner section of `js/vignette.js`, belongs to exactly one area. The mapping below becomes the report's coverage table. Line numbers move with every commit, so find the current ranges first: `grep -nE '^// =+$' -A1 js/vignette.js` (banners) and `grep -n '^// ---- ' js/vignette.js` (subsections). A new banner or file joins the area that fits what it does; say so in the report. Never read the whole of `js/vignette.js` in one agent. Pass each agent only its ranges, plus names it may grep for elsewhere.

Left out (no agent reads them): `lib/` code (vendored, unmodified; its pins are checked in agent-server), `samples/`, `tests/fixtures/`, `photos/`, `exports/`, `thumb.png`, `package-lock.json`, `node_modules/`.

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
11. **agent-server**: `serve.mjs`, `agent/vignette-webmcp.js`, `makeTools()` in `js/vignette.js`, `package.json`, `.gitignore`, and the pins: each `lib/*/VERSIONS.txt` against its files, and the relay CLI in `package.json` against `lib/webmcp/`. Host checks, path traversal, read-only photos folder, never-overwrite exports, tool input validation, localhost-only gating.
12. **security-privacy**: owns no files. Greps the whole repo for sinks and sources (`innerHTML`, `insertAdjacentHTML`, `new Function`, `eval`, hash and query parsing, `postMessage`, `fetch`, file names and EXIF strings reaching the DOM) and reads around each hit. XSS via file names, EXIF, presets or links; CSP (`index.html` has none: say whether one is worth adding); third-party scripts; anything that leaks photos or metadata.
13. **tests**: `tests/` itself, judged against areas 1-11. Coverage gaps per area, flaky or browser-specific tests (Chromium and Firefox), tests that assert too little, and node tests that slice a function out of `js/vignette.js` by string search (`tests/impulse.mjs`, `descreen.mjs`, `auto-detect.mjs`), which break when a function is renamed or reformatted.
14. **docs**: `AGENTS.md` (`CLAUDE.md` only includes it), `README.md`, `lib/*/VERSIONS.txt` and code comments, against the code: files, scripts, flags, test names and behaviour that have moved or gone (for example the `APP_NAME` comment names a `build.sh` the repo doesn't have). `AGENTS.md` is the second most changed file, so drift there is likely.

Keep each agent under about 3,000 lines or 250 KB of source, whichever comes first (lines in `js/vignette.js` average ~100 characters and a few exceed 1,000). A larger area gets a second or third agent, split by section; at most 3 per area.

## Kinds

Every area is checked for bugs (wrong output, edge cases, races, unhandled failures, stale state), security, performance and test gaps. **Structure** runs only when named or with `all`: rules that only a browser test reaches because they sit in UI code inside `js/vignette.js`, and could move into a plain module beside it with node tests, as `js/stack.js`, `js/formats.js` and `js/layers.js` already did; also an interface as wide as what is behind it (many positional arguments, or many values returned). Structure findings are candidates, not defects.

## Workflow per area

1. **Scope:** find the area's code ranges with grep. Write the file and section to area table down now: it becomes the report's Coverage table. Note the size and pick the agent count (see Areas).
2. **Hot spots:** count which files change most: `git log -300 --no-merges --name-only --pretty=format: | grep -v '^$' | sort | uniq -c | sort -rn | head -25`. As `js/vignette.js` changes in most commits, also map its commits to areas by their subjects (`git log -300 --no-merges --format=%s`, often prefixed `Export:`, `Library:`, `Layers:`, `Super-resolution:`). Give each agent its area's counts. The same finding costs more in code that changes every week: findings there go earlier in the Fix plan.
3. **Review:** start `general-purpose` subagents with the Agent tool, not `Explore` (Explore reads excerpts, and bugs hide in the middle of long functions). Brief each one from [agent-brief.md](agent-brief.md): fill in the area, its ranges and files, the kinds in scope, the hot-spot counts and the last report, and paste the area's checklist above plus its key questions from the brief. The brief carries the read-only rule, the low-resource rules for agents, the context to read first (`AGENTS.md`, so documented choices aren't reported as faults), the finding format and what to report back (coverage and anything not checked). Bugs outside the area or kind are still reported. When a question paid off, or a new kind of bug turned up, add it to the brief's key questions for that area.

   Severity, the same for every area:
   - **high**: a user gets wrong output, loses an edit or a photo, or is exposed **now** (XSS, a read outside `photos/`, an overwrite in `exports/`); or two copies of a rule (GLSL vs JS colour maths, superres GPU vs JS, preview vs export) have **already** drifted.
   - **medium**: a real bug with a narrow trigger, a notable performance cost on a 24 MP photo or a large library, or a rule copied in places that each need changing.
   - **low**: everything else worth knowing.
4. **Verify, merge, keep:** check each agent's findings as it reports, while the others run.
   - **Check** every high and medium finding yourself: open the cited lines (one `grep`/`sed` batch per agent is enough) and confirm the scenario happens: the guard isn't elsewhere, the caller can really pass that value. Where cheap, run a node-only test or a tiny Playwright check (see Resource limits). Drop what doesn't hold, move what's overstated to its proper severity, and count both. Lows may go in unchecked, marked so.
   - **Merge** findings several agents reported (the same copied code seen from each side): keep one, with all the locations, noting "reported by N areas". These are usually the most important.
   - **Keep bugs found by accident.** A finding outside the area or kind keeps its real label (`[bug]`), usually high. Never drop a real defect for being out of scope.
   - **Structure candidates, three at most**, in the hottest code. Before keeping one, name the rules and show no node test reaches them (grep `tests/*.mjs` other than `*-e2e.mjs`; a hit only in an e2e test means browser-only); list what the code depends on (the WebGL context, IndexedDB, the DOM, workers, timers) and check each can be passed in, which is worth it only when a test will use a stand-in; and check `AGENTS.md` doesn't record the current shape as intended. High when the rules changed in several of the last 300 commits, medium when settled, else low.
5. **Record:** write the report (template below) as `audits/YYYY-MM-DD-<areas>.md`, then update `audits/STATUS.md` (area, date, commit hash, counts). Later runs then skip areas audited since the last change to their code (`git log <hash>..HEAD -- <files>`). Commit them only when the user asks.
6. **Report:** in chat, the summary, the high findings, and the Fix plan's first item as the question of what to fix first. Suggest the next area.

### Report template

```
# Audit YYYY-MM-DD: <areas> (<kinds>)
Commit: <short sha> · Agents: <n> · Time: <minutes> · Findings: <high>/<medium>/<low> · Dropped on checking: <n> (<n> moved; <n> duplicates merged)

## Summary
Three to five sentences: the state of the code, what matters most, any bugs found.
Hot spots (last 300 commits): `<file or area>` <n>, ...

## Fix plan
Not started. Each item is one local branch in its own worktree, merged into main by the user, in this order. Line
numbers are at commit <sha>; if they have moved, find the code by the quoted evidence. Tick an item, with its branch
and merge commit, when it is merged.

- [ ] 1. **<bugs first>**: ... (covers H1, M3)
- [ ] 2. ...
(3-7 items, hot code first, the largest refactors last. A structure item moves rules without changing what the
user sees: agree its interface with the user before any code; its branch adds node tests at the new module and
leaves the e2e tests unedited, as the proof.)

The rest can ride along with a branch that touches the same code, or wait for the next audit.

## Since the last audit
(only if an earlier report covers these areas) Its findings and plan items: fixed / still open / no longer applies.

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
and not reproduced.
```

## Resource limits (the user's machine)

- Run **at most 2 subagents at once** when on the user's device, or 4 in the cloud. Queue the rest.
- Use **only one browser at a time** for tests. Run headless, with Chromium by default. Run Firefox only for the areas where it matters (render, io, ui-a11y, tests).
- Run only the test suites for the area under audit, never the full suite in parallel. Before each test run, check free memory (`free -m`). If less than 2 GB is free, wait or run sequentially.
- Use test images of 12 MP or smaller, and don't keep large decoded buffers in Node scripts.
- Use `nice -n 10` for long test or build commands.
- Read files in ranges, never the whole of `js/vignette.js` (~1 MB) in one go.
- When checking a finding, prefer the node-only tests (`test:impulse`, `test:descreen`, `test:auto`, `test:stack`, `test:superres`) or a bounded `node -e` on a sliced function; open a browser only when the finding needs one.

## Fixing (only with `fix`, or when the user approves)

- Work in a new git worktree and branch (`audit-fix-<area>`), never in the main working tree.
- Follow the report's Fix plan in order (high-severity findings first), one commit per finding, with a regression test where practical. Tick the plan item, with its branch and merge commit, once the user has merged it into main.
- Run the area's tests in Chromium and Firefox, one after the other.
- Report what was fixed and what's left. Don't merge into main; the user merges.
