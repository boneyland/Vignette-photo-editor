// The page's import graph, without a browser: every ES module under js/, agent/ and tests/in-page/ (the test hooks, which no page imports) must
//  1. import only files that exist, by a relative path (no import map; the page may be served from a subfolder), and only names those files export
//     (a browser fails to load the page otherwise); import('...') with a literal path counts too, for the file and the layers,
//     but not for cycles: it runs after both modules have loaded. A computed import(path), as for the RAW decoder in lib/, is not checked.
//  2. form no import cycle (docs/es-modules-migration.md, rule 4),
//  3. import only from its own layer or one below: ui/ > app/ > core/ > gpu/ (docs/es-modules-migration.md, "Layering"),
//     except that gpu/ may import core/constants.js and core/util.js (leaf modules: step 1.2 put the shaders' constants there),
//     and the standalone modules at js/ top level (layers, formats, stack, superres, their workers) import none of them,
//  4. read only hooks.NAME that core/hooks.js has a slot for, and leave no slot unread (the slots are read by importing it).
// A module that needs a name from a layer above, or one an import would close a cycle with, reads it through core/hooks.js.
// Run with `npm run test:imports`; CI runs it with the quick checks. `--graph` prints the module-to-module edges.
import * as espree from 'espree';
import * as evk from 'eslint-visitor-keys';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = f => path.relative(root, f).split(path.sep).join('/'); // forward slashes on Windows too: the layer rules compare them
const walkDir = d =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap(e => (e.isDirectory() ? walkDir(path.join(d, e.name)) : /\.m?js$/.test(e.name) ? [path.join(d, e.name)] : []));
const files = [...walkDir(path.join(root, 'js')), ...walkDir(path.join(root, 'agent')), ...walkDir(path.join(root, 'tests/in-page'))].sort();

// layers, top to bottom; the standalone modules are their own leaf layer
const LAYERS = { 'js/ui/': 4, 'js/app/': 3, 'js/core/': 2, 'js/gpu/': 1 };
const GPU_MAY_IMPORT = ['js/core/constants.js', 'js/core/util.js'];
const layerOf = f => {
  const r = rel(f);
  for (const [p, n] of Object.entries(LAYERS)) if (r.startsWith(p)) return { name: p.slice(3, -1), n };
  return /^js\/[^/]+\.js$/.test(r) && !['js/main.js', 'js/wiring.js', 'js/pwa.js'].includes(r) ? { name: 'standalone', n: 0 } : null;
};

// the names a declaration binds, destructuring included: export const { a, b: [c, ...d] = [] } = o binds a, c and d
const boundNames = p =>
  !p
    ? []
    : p.type === 'Identifier'
      ? [p.name]
      : p.type === 'ObjectPattern'
        ? p.properties.flatMap(q => boundNames(q.type === 'RestElement' ? q.argument : q.value))
        : p.type === 'ArrayPattern'
          ? p.elements.flatMap(boundNames)
          : p.type === 'RestElement'
            ? boundNames(p.argument)
            : p.type === 'AssignmentPattern'
              ? boundNames(p.left)
              : [];

const failures = [];
const fail = msg => failures.push(msg);
// a specifier to a file path; null (and a failure) for one that is not relative, which the page could not load
const resolve = (f, spec, line) => {
  if (/^\.\.?\//.test(spec)) return path.resolve(path.dirname(f), spec);
  fail(
    `${rel(f)}:${line}: imports '${spec}', which is not a relative path: use one (the page has no import map for a bare name, and an absolute path breaks when the page is served from a subfolder)`,
  );
  return null;
};
const mods = new Map(); // file -> { imports: [{ to, names, line, dynamic }], exports: Set, hookReads: [{ name, line }], star: [] }
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  let ast;
  try {
    ast = espree.parse(src, { ecmaVersion: 'latest', sourceType: 'module', loc: true });
  } catch (e) {
    fail(`${rel(f)}: does not parse: ${e.message}`);
    continue;
  }
  const m = { imports: [], exports: new Set(), hookReads: [], star: [], hooksLocal: null };
  for (const n of ast.body) {
    if (n.type === 'ImportDeclaration') {
      const to = resolve(f, n.source.value, n.loc.start.line);
      if (!to) continue;
      m.imports.push({ to, names: n.specifiers.filter(s => s.type === 'ImportSpecifier').map(s => s.imported.name), line: n.loc.start.line });
      for (const s of n.specifiers)
        if (s.type === 'ImportSpecifier' && s.imported.name === 'hooks' && to === path.join(root, 'js/core/hooks.js')) m.hooksLocal = s.local.name;
    } else if (n.type === 'ExportNamedDeclaration') {
      const d = n.declaration;
      if (d && d.id) m.exports.add(d.id.name);
      if (d && d.declarations) for (const v of d.declarations) for (const name of boundNames(v.id)) m.exports.add(name);
      for (const s of n.specifiers || []) m.exports.add(s.exported.name);
      if (n.source) {
        const to = resolve(f, n.source.value, n.loc.start.line);
        if (to) m.imports.push({ to, names: n.specifiers.map(s => s.local.name), line: n.loc.start.line });
      }
    } else if (n.type === 'ExportDefaultDeclaration') m.exports.add('default');
    else if (n.type === 'ExportAllDeclaration') {
      const to = resolve(f, n.source.value, n.loc.start.line);
      if (to) {
        if (n.exported) m.exports.add(n.exported.name);
        else m.star.push(to);
        m.imports.push({ to, names: [], line: n.loc.start.line });
      }
    } // export * as ns adds only ns
  }
  {
    const visit = node => {
      if (!node || typeof node.type !== 'string') return;
      if (node.type === 'ImportExpression' && node.source.type === 'Literal' && typeof node.source.value === 'string') {
        const to = resolve(f, node.source.value, node.loc.start.line);
        if (to) m.imports.push({ to, names: [], line: node.loc.start.line, dynamic: true });
      }
      if (m.hooksLocal && node.type === 'MemberExpression' && node.object.type === 'Identifier' && node.object.name === m.hooksLocal) {
        if (node.computed) fail(`${rel(f)}:${node.loc.start.line}: hooks[...] read with a computed name: use hooks.NAME`);
        else m.hookReads.push({ name: node.property.name, line: node.loc.start.line });
      }
      for (const k of evk.KEYS[node.type] || []) {
        const c = node[k];
        if (Array.isArray(c)) c.forEach(visit);
        else visit(c);
      }
    };
    visit(ast);
  }
  mods.set(f, m);
}

// 1. imports resolve, and the names exist
const exportsOf = (f, seen = new Set()) => {
  const m = mods.get(f);
  if (!m || seen.has(f)) return new Set();
  seen.add(f);
  const s = new Set(m.exports);
  for (const t of m.star) for (const e of exportsOf(t, seen)) if (e !== 'default') s.add(e);
  return s;
};
for (const [f, m] of mods)
  for (const imp of m.imports) {
    if (!fs.existsSync(imp.to)) {
      fail(`${rel(f)}:${imp.line}: imports ${rel(imp.to)}, which does not exist`);
      continue;
    }
    if (!mods.has(imp.to)) continue; // outside js/ and agent/ (none today)
    const ex = exportsOf(imp.to);
    for (const n of imp.names) if (!ex.has(n)) fail(`${rel(f)}:${imp.line}: imports { ${n} } from ${rel(imp.to)}, which does not export it`);
  }

// 2. no cycles (Tarjan's strongly connected components; each component of more than one module is a cycle)
{
  let idx = 0;
  const index = new Map(),
    low = new Map(),
    on = new Set(),
    stack = [];
  const edges = f =>
    (mods.get(f)
      ? mods
          .get(f)
          .imports.filter(i => !i.dynamic)
          .map(i => i.to)
      : []
    ).filter(t => mods.has(t));
  const strong = v => {
    index.set(v, idx);
    low.set(v, idx);
    idx++;
    stack.push(v);
    on.add(v);
    for (const w of edges(v)) {
      if (!index.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
    }
    if (low.get(v) === index.get(v)) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        on.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length > 1 || edges(v).includes(v)) fail(`import cycle: ${comp.map(rel).sort().join(', ')}`);
    }
  };
  for (const f of mods.keys()) if (!index.has(f)) strong(f);
}

// 3. layering; a module in a js/ folder that LAYERS does not name would go unchecked, so it fails instead
for (const f of mods.keys())
  if (/^js\/[^/]+\//.test(rel(f)) && !layerOf(f))
    fail(`${rel(f)}: its folder is in no layer: add it to LAYERS in tests/imports.mjs (and to the layering in docs/es-modules-migration.md)`);
for (const [f, m] of mods) {
  const a = layerOf(f);
  if (!a) continue;
  for (const imp of m.imports) {
    const b = layerOf(imp.to);
    if (!b) {
      if (mods.has(imp.to)) fail(`${rel(f)}:${imp.line}: imports ${rel(imp.to)}, which only main.js may import`);
      continue;
    }
    if (a.name === 'gpu' && GPU_MAY_IMPORT.includes(rel(imp.to))) continue;
    if (a.name === 'standalone' && b.name !== 'standalone')
      fail(`${rel(f)}:${imp.line}: imports ${rel(imp.to)}, but the standalone modules at js/ top level import only each other`);
    else if (a.name !== 'standalone' && b.n > a.n)
      fail(
        `${rel(f)}:${imp.line}: ${a.name}/ imports ${rel(imp.to)} from ${b.name === 'standalone' ? 'js/' : b.name + '/'}, a layer above it: read it through core/hooks.js instead`,
      );
  }
}

// 4. hooks: every read has a slot, every slot is read
{
  // the slots as the page sees them: core/hooks.js has no imports and no browser APIs, so it loads in Node as it is
  let slots = null;
  try {
    slots = new Set(Object.keys((await import(pathToFileURL(path.join(root, 'js/core/hooks.js')).href)).hooks));
  } catch (e) {
    fail(`js/core/hooks.js: cannot load it in Node to read its slots (keep it free of imports and browser APIs, such as document or window): ${e.message}`);
  }
  if (slots) {
    const read = new Set();
    for (const [f, m] of mods)
      for (const r of m.hookReads) {
        read.add(r.name);
        if (!slots.has(r.name)) fail(`${rel(f)}:${r.line}: reads hooks.${r.name}, which core/hooks.js has no slot for`);
      }
    for (const s of slots) if (!read.has(s)) fail(`js/core/hooks.js: slot ${s} is never read: remove it (and its fill in js/wiring.js)`);
  }
}

if (process.argv.includes('--graph')) for (const [f, m] of mods) for (const i of m.imports) console.log(`${rel(f)} -> ${rel(i.to)}`);
if (failures.length) {
  for (const x of failures) console.log('FAIL ' + x);
  console.log(`\n${failures.length} problem(s) in ${mods.size} modules`);
  process.exit(1);
}
const edges = [...mods.values()].reduce((n, m) => n + m.imports.length, 0);
console.log(`${mods.size} modules, ${edges} imports: all resolve, no cycles, layers respected, hooks match their slots\nall passed`);
