// npm run typecheck: TypeScript checks the page's JavaScript from its JSDoc, with no build step (jsconfig.json, and
// jsconfig.workers.json for the module workers, which get the worker's types; the browser still loads the plain .js). Every file under js/ and agent/ is checked, except a file with a `// @ts-nocheck`
// line (the first line, by convention), which must be listed in tests/ts-nocheck.txt. The list only shrinks: this fails when a file has the
// marker and is not listed (a new file is checked from the start), and when a listed file no longer has it (take it
// off the list). Options: --list-errors-by-file prints the error count of every file, the marked ones included.
// strictNullChecks (step 5.3, docs/es-modules-migration.md) runs as a second pass with the option on: every file must pass
// it except those listed in tests/strict-null-pending.txt, a list that also only shrinks (a listed file that passes must
// come off it). When the list is empty the option moves into jsconfig.json and the second pass and the list go.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = f => path.relative(root, f).split(path.sep).join('/');
const failures = [];
// on any line, not just the first: TypeScript honours the marker anywhere in a file's opening comments, and a file it
// skips must be on the list
const MARK = /^[ \t]*\/\/\/?[ \t]*@ts-nocheck\b/gm;

const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = ['js', 'agent'].flatMap(d => walk(path.join(root, d))).filter(f => f.endsWith('.js'));
// the page's files, and the module workers on their own (they need the worker's types, not the page's)
const CONFIGS = ['jsconfig.json', 'jsconfig.workers.json'];
const runTsc = (dir, extra = []) => CONFIGS.map(c => spawnSync(tsc, ['-p', path.join(dir, c), '--pretty', 'false', ...extra], { cwd: dir, encoding: 'utf8' }));
const readList = f =>
  new Set(
    fs
      .readFileSync(path.join(root, f), 'utf8')
      .split('\n')
      .map(l => l.replace(/#.*/, '').trim())
      .filter(Boolean),
  );
// error counts by file in tsc's output
const countErrors = out => {
  const counts = new Map();
  for (const m of out.matchAll(/^([^\s(]+\.js)\(\d+,\d+\): error/gm)) counts.set(m[1], (counts.get(m[1]) || 0) + 1);
  return counts;
};
// the marked files against the list
const listed = readList('tests/ts-nocheck.txt');
const marked = new Set(files.filter(f => fs.readFileSync(f, 'utf8').search(MARK) >= 0).map(rel));
for (const f of marked)
  if (!listed.has(f)) failures.push(`${f}: has // @ts-nocheck but is not in tests/ts-nocheck.txt; a new file is type-checked: fix its errors instead`);
for (const f of listed)
  if (!marked.has(f))
    failures.push(
      fs.existsSync(path.join(root, f))
        ? `${f}: no longer has // @ts-nocheck: take it off tests/ts-nocheck.txt`
        : `${f}: listed in tests/ts-nocheck.txt but does not exist`,
    );

// tsc itself
const tsc = path.join(root, 'node_modules/.bin/tsc');
if (!fs.existsSync(tsc)) {
  console.error('typecheck: TypeScript is not installed: run `npm install`');
  process.exit(1);
}
const byFile = process.argv.includes('--list-errors-by-file');
const runs = runTsc(root);
const out = runs
  .map(r => (r.stdout + r.stderr).trim())
  .filter(Boolean)
  .join('\n');
if (byFile) {
  // a marked file's errors are hidden by its marker, so count them in a copy with the markers taken out
  fs.mkdirSync(path.join(root, 'node_modules/.cache'), { recursive: true });
  const tmp = fs.mkdtempSync(path.join(root, 'node_modules/.cache/typecheck-'));
  try {
    for (const d of ['js', 'agent', 'types']) fs.cpSync(path.join(root, d), path.join(tmp, d), { recursive: true });
    for (const f of marked) {
      const p = path.join(tmp, f);
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(MARK, '//'));
    }
    for (const c of CONFIGS) fs.copyFileSync(path.join(root, c), path.join(tmp, c));
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(tmp, 'node_modules'), 'junction'); // a junction needs no admin rights on Windows
    const all = runTsc(tmp)
      .map(r => r.stdout + r.stderr)
      .join('\n');
    const counts = countErrors(all);
    for (const [f, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(4)}  ${f}${marked.has(f) ? '  (marked)' : ''}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
if (runs.some(r => r.status !== 0)) failures.push('tsc:\n' + out);

// the strictNullChecks pass: its errors count only in files not on the pending list
const pending = readList('tests/strict-null-pending.txt');
const strictOut = runTsc(root, ['--strictNullChecks'])
  .map(r => r.stdout + r.stderr)
  .join('\n');
const strictCounts = countErrors(strictOut);
const strictErrs = strictOut.split('\n').filter(l => /^[^\s(]+\.js\(\d+,\d+\): error/.test(l) && !pending.has(l.slice(0, l.indexOf('('))));
if (strictErrs.length) failures.push('tsc --strictNullChecks (a file not in tests/strict-null-pending.txt):\n' + strictErrs.join('\n'));
for (const f of pending)
  if (!fs.existsSync(path.join(root, f))) failures.push(`${f}: listed in tests/strict-null-pending.txt but does not exist`);
  else if (!strictCounts.has(f)) failures.push(`${f}: passes strictNullChecks now: take it off tests/strict-null-pending.txt`);
if (byFile && strictCounts.size) {
  console.log('\nstrictNullChecks:');
  for (const [f, n] of [...strictCounts].sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(4)}  ${f}${pending.has(f) ? '  (pending)' : ''}`);
}

if (failures.length) {
  console.error(failures.map(f => '✗ ' + f).join('\n'));
  process.exit(1);
}
console.log(
  `${files.length - marked.size} of ${files.length} files type-checked (${marked.size} marked // @ts-nocheck), ` +
    `${files.length - pending.size} with strictNullChecks (${pending.size} pending): no errors`,
);
