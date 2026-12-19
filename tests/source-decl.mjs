// The source text of a module's top-level declarations, by name, for the node tests that run the editor's own
// functions outside the page (test:impulse, test:descreen, test:auto). It parses the file instead of searching its
// text, so it does not depend on the layout Prettier gives it. `export` is left out; a declaration of several names
// (const a = 1, b = 2) is returned whole under each of them.
import fs from 'node:fs';
import * as espree from 'espree';

export function sourceDecls(...urls) {
  const out = new Map();
  for (const url of urls) {
    const src = fs.readFileSync(url, 'utf8');
    const ast = espree.parse(src, { ecmaVersion: 'latest', sourceType: 'module', range: true });
    for (const top of ast.body) {
      const n = top.type === 'ExportNamedDeclaration' && top.declaration ? top.declaration : top;
      const text = src.slice(n.range[0], n.range[1]) + '\n';
      if (n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration') out.set(n.id.name, text);
      else if (n.type === 'VariableDeclaration') for (const d of n.declarations) if (d.id.type === 'Identifier') out.set(d.id.name, text);
    }
  }
  // decl('name') gives the declaration's text, and stops the test with a message when the name is not there
  const decl = name => {
    if (!out.has(name)) {
      console.error(`${name} is not a top-level declaration in ${urls.map(u => new URL(u).pathname.replace(/.*\/js\//, 'js/')).join(', ')}`);
      process.exit(1);
    }
    return out.get(name);
  };
  decl.has = name => out.has(name);
  return decl;
}
