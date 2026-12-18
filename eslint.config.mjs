// ESLint for correctness only: names that are not defined, assignments to imports or constants, duplicate keys and
// the like. No style rules and no formatter: the code's dense layout is deliberate (docs/es-modules-migration.md,
// "After the migration"). Run with `npm run lint`; CI runs it with the quick checks.
import globals from 'globals';

const rules = {
  'no-undef': 'error',
  'no-import-assign': 'error',
  'no-const-assign': 'error',
  'no-func-assign': 'error',
  'no-class-assign': 'error',
  'no-redeclare': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-args': 'error',
  'no-dupe-else-if': 'error',
  'no-duplicate-case': 'error',
  'no-self-assign': 'error',
  'no-unsafe-negation': 'error',
  'no-unsafe-finally': 'error',
  'no-unreachable': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error',
  'no-obj-calls': 'error',
  'no-setter-return': 'error',
  'getter-return': 'error',
  'no-compare-neg-zero': 'error',
  // unused parameters are allowed (callbacks and handlers share a signature), and so are unused catch bindings
  'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
};

export default [
  { ignores: ['lib/**', 'node_modules/**', 'relay/node_modules/**', '.worktrees/**', '.claude/**', 'public/**'] },
  // the page: ES modules
  { files: ['js/**/*.js', 'agent/**/*.js'], languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.browser }, rules },
  // module workers
  { files: ['js/*-worker.js'], languageOptions: { globals: globals.worker } },
  { files: ['sw.js'], languageOptions: { ecmaVersion: 'latest', sourceType: 'script', globals: globals.serviceworker }, rules },
  // Node: the local server, the hosted relay, the tests (whose page.evaluate callbacks run in the browser)
  { files: ['serve.mjs', 'relay/**/*.mjs'], languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.node }, rules },
  { files: ['tests/**/*.mjs'], languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.node, ...globals.browser } }, rules },
];
