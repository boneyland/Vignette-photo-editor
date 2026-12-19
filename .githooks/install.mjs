// `npm install` runs this (the `prepare` script): point git at .githooks, unless this clone already uses its own
// hooks folder, which is left alone. Outside a git checkout (a Render build, a tarball) it does nothing.
import { execFileSync } from 'node:child_process';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
try {
  git('rev-parse', '--git-dir');
} catch {
  process.exit(0);
}
let current = '';
try {
  current = git('config', '--local', 'core.hooksPath');
} catch {
  /* unset */
}
if (current && current !== '.githooks')
  console.log(`core.hooksPath is already ${current}: left as is, so .githooks/pre-commit will not run (set it to .githooks to use it)`);
else if (!current)
  try {
    git('config', '--local', 'core.hooksPath', '.githooks');
  } catch {
    console.log(
      'could not set core.hooksPath (no write access to .git/config?), so .githooks/pre-commit will not run: run `git config core.hooksPath .githooks` to turn it on',
    );
  }
