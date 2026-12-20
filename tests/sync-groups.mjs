// Copy/paste settings and Library Sync work from SYNC_GROUPS (js/ui/library-bar.js). A develop key that is in no group
// is silently never copied or synced, so every key of DEVELOP_KEYS must be in exactly one group, and every key a group
// names must exist in DEF. The modules need the DOM, so their declarations are read from the source and evaluated.
// usage: npm run test:sync-groups   (node only, no browser)
import fs from 'node:fs';
import * as espree from 'espree';
import { sourceDecls } from './source-decl.mjs';

const grab = sourceDecls(new URL('../js/core/model.js', import.meta.url), new URL('../js/ui/library-bar.js', import.meta.url));
// DEF and DEVELOP_KEYS are plain data; SYNC_GROUPS is a literal array
const { DEF, DEVELOP_KEYS, SYNC_GROUPS } = new Function(
  grab('DEF') + grab('DEVELOP_KEYS') + grab('SYNC_GROUPS') + '\nreturn { DEF, DEVELOP_KEYS, SYNC_GROUPS };',
)();

// A develop key deliberately left out of every group goes here, with the reason. Empty today: nothing is left out.
const NOT_SYNCED = /** @type {string[]} */ ([]);

const errors = [];
const fail = m => errors.push(m);

const owner = new Map(); // key -> group ids
const ids = new Set();
for (const [id, , keys] of SYNC_GROUPS) {
  if (ids.has(id)) fail(`group id "${id}" is used twice in SYNC_GROUPS`);
  ids.add(id);
  for (const k of keys) {
    if (!(k in DEF)) fail(`group "${id}" names "${k}", which is not a key of DEF`);
    owner.set(k, [...(owner.get(k) || []), id]);
  }
}
for (const [k, g] of owner) if (g.length > 1) fail(`"${k}" is in several groups: ${g.join(', ')}`);
for (const k of DEVELOP_KEYS)
  if (!owner.has(k) && !NOT_SYNCED.includes(k))
    fail(`develop key "${k}" is in no SYNC_GROUPS group (add it to one, or to NOT_SYNCED in this test with a reason)`);
for (const k of NOT_SYNCED) if (owner.has(k)) fail(`"${k}" is in NOT_SYNCED but also in group "${owner.get(k)}"`);

// every key a panel section lists as a literal array must be synced too (a section's keys may span groups, e.g. Colour is wb + color)
const src = fs.readFileSync(new URL('../js/ui/panels.js', import.meta.url), 'utf8');
const ast = espree.parse(src, { ecmaVersion: 'latest', sourceType: 'module' });
let sections = 0;
(function walk(n) {
  if (!n || typeof n !== 'object') return;
  if (Array.isArray(n)) return n.forEach(walk);
  if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'section' && n.arguments[0]?.type === 'Literal') {
    const opts = n.arguments[2];
    const p = opts?.type === 'ObjectExpression' && opts.properties.find(x => x.key?.name === 'keys');
    if (p && p.value.type === 'ArrayExpression') {
      sections++;
      for (const e of p.value.elements)
        if (e.type === 'Literal' && !owner.has(e.value) && !NOT_SYNCED.includes(e.value))
          fail(`panel section "${n.arguments[0].value}" lists "${e.value}", which is in no SYNC_GROUPS group`);
    }
  }
  for (const k in n) if (k !== 'loc' && k !== 'range') walk(n[k]);
})(ast);
if (sections < 5) fail(`only ${sections} panel sections with literal keys found in js/ui/panels.js; the parse looks broken`);

if (errors.length) {
  console.error(errors.map(e => 'FAIL ' + e).join('\n'));
  process.exit(1);
}
console.log(`ok: ${DEVELOP_KEYS.length} develop keys in ${SYNC_GROUPS.length} groups, ${sections} panel sections checked`);
