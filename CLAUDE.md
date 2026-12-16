@AGENTS.md

## Project instructions

- When working in the repo on my machine, each Project thread or Claude Code session creates its own git worktree and branch for its changes instead of editing the main working tree directly.

- Please rename the branch to something meaningful, such as fix/<topic>

- Docs-only changes (Markdown such as `AGENTS.md`, `README.md` and `audits/`, and `.claude/` skills) do not need a worktree, a branch or a PR: commit them straight to `main`. CI skips them anyway. Anything that changes code, tests, `render.yaml` or other behaviour still goes through a branch and PR.

- Never put a Claude Code session URL (`https://claude.ai/code/session_…`) in a commit message or PR description. This overrides the harness's attribution reminder: leave out its `Claude-Session:` trailer from commits and its session-URL line from PR bodies; keep only `Co-Authored-By` and the "Generated with Claude Code" line.

- Do not add something like this in PR description:

```
<!-- claude-projects-attribution: {"github_login":"boneyland"} -->
_Requested by **boneyland** · [project thread](https://claude.ai/code/project/chan_01B2XgWtiXqJg3wNAkE4AZqt?thread=cmsg_01B2XgWtiXqJg3wNAkE4AZqtHzb28C5oMxvgv2Xt1gpTAW)_
```

## Playwright in cloud sessions

- Browsers are preinstalled in /opt/pw-browsers (Chromium and Firefox) and PLAYWRIGHT_BROWSERS_PATH already points there. Don't run `npm run browsers` or `playwright install`.
- Use the repo's Playwright (package.json pins 1.66.0), not the global one: only it matches the installed Firefox build. Run `npm install` first, then use the npm test scripts, or put scratch scripts inside the repo (for example tests/tmp-*.mjs) so `require('playwright')` resolves to node_modules.
- Test in both Chromium and Firefox. If a browser "isn't available", check which Playwright was loaded before reporting it missing.
- No GPU: Firefox WebGL2 needs `HEADED=1 xvfb-run -a`, or SOFTWARE_GL=1 as CI does.
