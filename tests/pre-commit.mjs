// Checks run by the git pre-commit hook (.githooks/pre-commit) on the files a commit is about to record. They read the
// staged copies (the index), not the working tree, so a fix left unstaged does not hide a mistake; test:imports is the
// exception and reads the working tree. Each check is quick and needs no browser:
//  - no leftover merge-conflict markers, and every staged .json / .webmanifest parses,
//  - Markdown that renders wrongly: tables (delimiter row, cell counts, a blank line before), lists, unclosed fences,
//    relative links to missing files or headings, and more than two sentences on a line the commit adds or changes
//    (tests/markdown.mjs; `npm run lint:md` checks every .md file),
//  - ESLint (eslint.config.mjs) passes on the staged .js / .mjs files, and they are formatted as Prettier formats them
//    (.prettierrc.json; `npm run format` fixes them),
//  - sw.js's PRECACHE lists every shipped file the commit would leave, and nothing it would not (what test:pwa checks),
//  - test:imports passes when a module under js/, agent/ or tests/in-page/ changes,
//  - npm run typecheck passes when a file it reads changes (js/, agent/, types/, jsconfig*.json, tests/ts-nocheck.txt),
//  - no secrets (.env, private keys), shell or editor config from a home folder, or file over 10 MB is added.
// `npm install` points git at .githooks (the `prepare` script). Run by hand with `npm run check:staged`;
// skip once with `git commit --no-verify`.
import './main-deps.mjs'; // first: in a worktree without node_modules, packages come from the main checkout's
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkMarkdown } from './markdown.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 64 << 20 });
const failures = [],
  notes = [];
const fail = msg => failures.push(msg);

const staged = git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z').toString().split('\0').filter(Boolean);
const added = new Set(git('diff', '--cached', '--name-only', '--diff-filter=AR', '-z').toString().split('\0').filter(Boolean));
const changed = git('diff', '--cached', '--name-only', '-z').toString().split('\0').filter(Boolean); // deletions included
const MAX_FILE = 10 << 20; // bigger files are refused, so the text checks below see every other one
const size = f =>
  Number(
    git('cat-file', '-s', ':' + f)
      .toString()
      .trim(),
  );
const blob = f => git('show', ':' + f);

// ---- names: secrets, home-folder config, huge files ----
const SECRET = /(^|\/)(\.env(\.(?!example$|sample$)[^/]*)?|id_(rsa|ecdsa|ed25519)|[^/]*\.(pem|key|p12|pfx))$/;
const HOME_DOTFILES = /^(\.bashrc|\.bash_profile|\.profile|\.zshrc|\.zprofile|\.gitconfig|\.ripgreprc|\.npmrc|\.idea\/.*|\.vscode\/.*)$/;
for (const f of added) {
  if (SECRET.test(f)) fail(`${f}: looks like a secret (an env file or a private key); unstage it with \`git reset -- ${f}\``);
  if (HOME_DOTFILES.test(f)) fail(`${f}: shell or editor config that belongs in a home folder, not this repo; unstage it with \`git reset -- ${f}\``);
}
for (const f of staged) {
  const n = size(f);
  if (n > MAX_FILE) fail(`${f}: ${(n / 1048576).toFixed(1)} MB; files over 10 MB do not belong in the repo`);
}

// ---- text: conflict markers, JSON ----
const texts = new Map(); // file -> staged text, for files that are not binary (no NUL byte) and not refused for size
for (const f of staged) {
  if (size(f) > MAX_FILE) continue;
  const b = blob(f);
  if (b.includes(0)) continue;
  texts.set(f, b.toString('utf8'));
}
for (const [f, t] of texts) {
  const m = /^(<{7}|>{7})(?: |$)/m.exec(t);
  if (m) fail(`${f}:${t.slice(0, m.index).split('\n').length}: merge-conflict marker '${m[1]}'`);
  if (/\.(json|webmanifest)$/.test(f))
    try {
      JSON.parse(t);
    } catch (e) {
      fail(`${f}: not valid JSON: ${e.message}`);
    }
}

// ---- Markdown, links resolved against the files the commit leaves ----
const indexed = new Set(git('ls-files', '-z').toString().split('\0').filter(Boolean));
const dirs = new Set(
  [...indexed].flatMap(f =>
    f
      .split('/')
      .slice(0, -1)
      .map((_, k, a) => a.slice(0, k + 1).join('/')),
  ),
);
const readStaged = f => (dirs.has(f) ? '' : !indexed.has(f) ? null : texts.has(f) ? texts.get(f) : /\.md$/.test(f) ? blob(f).toString('utf8') : '');
// the lines of a staged file that the commit adds or changes, from the hunks of `git diff --cached -U0`
const changedLines = f => {
  const out = new Set();
  for (const m of git('diff', '--cached', '-U0', '--no-color', '--', f)
    .toString()
    .matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm))
    for (let k = 0; k < (m[2] === undefined ? 1 : +m[2]); k++) out.add(+m[1] + k);
  return out;
};
for (const [f, t] of texts) if (/\.md$/.test(f) && !f.startsWith('lib/')) failures.push(...checkMarkdown(f, t, readStaged, changedLines(f)));

// ---- ESLint on the staged copies ----
const lintable = [...texts.keys()].filter(f => /\.m?js$/.test(f));
if (lintable.length) {
  let ESLint;
  try {
    ({ ESLint } = await import('eslint'));
  } catch {
    notes.push('ESLint is not installed: run `npm install` to lint staged files');
  }
  if (ESLint) {
    const eslint = new ESLint({ cwd: root });
    const results = [];
    for (const f of lintable) results.push(...(await eslint.lintText(texts.get(f), { filePath: path.join(root, f), warnIgnored: false })));
    const bad = results.filter(r => r.errorCount);
    if (bad.length) fail('ESLint:\n' + (await (await eslint.loadFormatter('stylish')).format(bad)).trim());
  }
}

// ---- Prettier on the staged copies ----
if (lintable.length) {
  let prettier;
  try {
    prettier = await import('prettier');
  } catch {
    notes.push('Prettier is not installed: run `npm install` to check the formatting of staged files');
  }
  if (prettier) {
    const unformatted = [];
    for (const f of lintable) {
      const file = path.join(root, f);
      if ((await prettier.getFileInfo(file, { ignorePath: path.join(root, '.prettierignore') })).ignored) continue;
      if (!(await prettier.check(texts.get(f), { ...(await prettier.resolveConfig(file)), filepath: file }))) unformatted.push(f);
    }
    if (unformatted.length) fail(`not formatted by Prettier: ${unformatted.join(', ')}; run \`npm run format\` and stage again`);
  }
}

// ---- sw.js PRECACHE against the files the commit leaves ----
const inIndex = [...indexed];
const SHIPPED_DIRS = /^(css|js|agent|lib|samples|icons)\//;
if (changed.some(f => SHIPPED_DIRS.test(f) || f === 'sw.js')) {
  const m = /const PRECACHE = (\[[\s\S]*?\n\]);/.exec(blob('sw.js').toString());
  if (!m) fail('sw.js: no `const PRECACHE = [...]` list found');
  // read the list without running it: only quoted strings, commas and // comments may be in it (comments go first,
  // so a quote in one is not read as a string; the file names hold no //)
  const list = m && m[1].replace(/\/\/[^\n]*/g, '');
  const strs = m && [...list.matchAll(/'([^'\\\n]*)'|"([^"\\\n]*)"/g)].map(x => x[1] ?? x[2]);
  const rest = m && list.replace(/'[^'\\\n]*'|"[^"\\\n]*"/g, '').replace(/[[\],\s]/g, '');
  if (m && rest) fail(`sw.js: PRECACHE holds more than quoted file names (${rest.slice(0, 40)}), which this check cannot read`);
  else if (m) {
    const PRECACHE = strs;
    // the same rule as tests/pwa-e2e.mjs: licences, VERSIONS files and Markdown are not shipped, icons/icon.svg is
    const shipped = inIndex.filter(f => SHIPPED_DIRS.test(f) && (!/(LICENSE|VERSIONS)[^/]*$|\.md$|icons\/icon\.svg$/.test(f) || f === 'icons/icon.svg'));
    const missing = shipped.filter(f => !PRECACHE.includes(f));
    const gone = PRECACHE.filter(f => f !== './' && !indexed.has(f));
    if (missing.length) fail(`sw.js: add to PRECACHE: ${missing.join(', ')}`);
    if (gone.length) fail(`sw.js: PRECACHE lists files the commit does not have: ${gone.join(', ')}`);
  }
}

// ---- the import graph (reads the working tree) ----
if (changed.some(f => /^(js|agent|tests\/in-page)\/.*\.m?js$/.test(f))) {
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(path.join(root, 'tests/main-deps.mjs')).href, path.join(root, 'tests/imports.mjs')], {
    cwd: root,
    encoding: 'utf8',
  });
  if (/ERR_MODULE_NOT_FOUND/.test(r.stderr)) notes.push('test:imports needs its packages: run `npm install`');
  else if (r.status !== 0) fail('test:imports:\n' + (r.stdout + r.stderr).trim());
}

// ---- the type check (reads the working tree; about a second) ----
if (changed.some(f => /^(js|agent)\/.*\.js$|^types\/|^jsconfig(\.workers)?\.json$|^tests\/ts-nocheck\.txt$/.test(f))) {
  const r = spawnSync(process.execPath, [path.join(root, 'tests/typecheck.mjs')], { cwd: root, encoding: 'utf8' });
  if (/TypeScript is not installed/.test(r.stderr)) notes.push('the type check needs TypeScript: run `npm install`');
  else if (r.status !== 0) fail('npm run typecheck:\n' + (r.stdout + r.stderr).trim());
}

for (const n of notes) console.error('pre-commit: skipped: ' + n);
if (failures.length) {
  console.error(failures.map(f => '✗ ' + f).join('\n'));
  console.error(
    `\npre-commit: ${failures.length} problem${failures.length > 1 ? 's' : ''}; fix and stage again, or commit with --no-verify to skip the checks`,
  );
  process.exit(1);
}
