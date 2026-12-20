// In a git worktree with no node_modules of its own, resolve packages from the main checkout's node_modules instead,
// so the pre-commit hook can run ESLint and test:imports there without an `npm install` per worktree.
// Imported first by tests/pre-commit.mjs, and passed with --import to the test:imports it starts. Anywhere else
// (the main checkout, CI, a worktree that has run `npm install`) it does nothing.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import * as nodeModule from 'node:module'; // read off the namespace so a Node without register() skips the fallback
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let main = null; // the main checkout: the folder that holds the shared .git
try {
  main = path.dirname(path.resolve(root, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root }).toString().trim()));
} catch {
  /* not in git */
}

/** the main checkout's folder (this one, outside a worktree), or null outside git */
export const mainCheckout = main;

export const usingMainDeps = !!(
  nodeModule.register &&
  main &&
  main !== root &&
  !fs.existsSync(path.join(root, 'node_modules')) &&
  fs.existsSync(path.join(main, 'node_modules'))
);

if (usingMainDeps) {
  // A bare package name that does not resolve from where it was imported is resolved again as if from the main checkout.
  const parent = pathToFileURL(path.join(main, 'package.json')).href;
  const hooks = `export async function resolve(s, c, next) {
    try { return await next(s, c); } catch (e) {
      if (e?.code !== 'ERR_MODULE_NOT_FOUND' || /^[./]|^[a-z]+:/i.test(s)) throw e;
      return next(s, { ...c, parentURL: ${JSON.stringify(parent)} });
    }
  }`;
  nodeModule.register('data:text/javascript,' + encodeURIComponent(hooks));
}
