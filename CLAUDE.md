@AGENTS.md

- When working in the repo on my machine, each Project thread or Claude Code session creates its own git worktree and branch for its changes instead of editing the main working tree directly.

- When working in the cloud, please rename the branch to something meaningful, such as fix/<topic>

- Don't write https://claude.ai/code/session... links in commit message and PR description.

- Do not add something like this in PR description:

```
<!-- claude-projects-attribution: {"github_login":"boneyland"} -->
_Requested by **boneyland** · [project thread](https://claude.ai/code/project/chan_01B2XgWtiXqJg3wNAkE4AZqt?thread=cmsg_01B2XgWtiXqJg3wNAkE4AZqtHzb28C5oMxvgv2Xt1gpTAW)_
```
