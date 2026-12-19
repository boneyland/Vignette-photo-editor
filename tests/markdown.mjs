// Markdown mistakes that render wrongly without an error, the kind an edit leaves when nobody looks at the result:
//  - a table without its |---|---| delimiter row, a row with more or fewer cells than the header (a stray | or || splits
//    one), or a table straight under a line of text or a list item (it then renders as part of that paragraph or item),
//  - a list straight under a line of text (some renderers run it into the paragraph),
//  - a code fence that is never closed (the rest of the file renders as code),
//  - a relative link to a file that does not exist, or to a #heading that a Markdown file does not have
//    (#L12 line anchors are left alone).
// checkMarkdown() is used by the pre-commit hook (tests/pre-commit.mjs) on staged files; `npm run lint:md` checks
// every tracked .md file.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LIST = /^ {0,3}([-*+]|\d{1,9}[.)])( +|$)/;
const TABLE = /^ {0,3}\|/;
const DELIM = /^ {0,3}\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const BLOCK_START = /^ {0,3}(#{1,6}(\s|$)|>|<|[-*_](\s*[-*_]){2,}\s*$|\||`{3}|~{3})/; // heading, quote, HTML, rule, table, fence

// cells of a table row: split on | not escaped with \, without the empty ends a leading or trailing | makes
const cells = line => {
  const parts = line.trim().split(/(?<!\\)\|/);
  if (parts[0].trim() === '') parts.shift();
  if (parts.length && parts.at(-1).trim() === '') parts.pop();
  return parts;
};

// GitHub's heading anchors: lower case, markup and punctuation dropped, spaces to -, repeats numbered -1, -2...
export function anchors(text) {
  const seen = new Map(),
    out = new Set();
  let fence = null;
  for (const line of text.split(/\r?\n/)) {
    const f = FENCE.exec(line);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    for (const m of line.matchAll(/<a\s[^>]*(?:id|name)="([^"]+)"/g)) out.add(m[1]);
    const h = /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!h) continue;
    const base = h[1]
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}\p{Pc} -]/gu, '')
      .replace(/ /g, '-');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  return out;
}

// file: repo-relative path; text: its content; readFile(f): another repo file's text, or null when it does not exist
export function checkMarkdown(file, text, readFile) {
  const problems = [];
  const bad = (n, msg) => problems.push(`${file}:${n}: ${msg}`);
  const lines = text.split(/\r?\n/);
  let fence = null,
    fenceLine = 0,
    blockHasList = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      prev = i ? lines[i - 1] : '',
      n = i + 1;
    const f = FENCE.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.slice(f[0].length).trim()) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      fenceLine = n;
      continue;
    }
    if (!line.trim()) {
      blockHasList = false;
      continue;
    }
    const prevText = prev.trim() && !BLOCK_START.test(prev) && !LIST.test(prev) && !/^\s/.test(prev); // a line of paragraph text, not an indented continuation
    if (LIST.test(line)) {
      if (prevText && !blockHasList && !/^\s/.test(line))
        bad(n, 'list right under a line of text: add a blank line before it, or some renderers run it into the paragraph');
      blockHasList = true;
    }
    // a table: a run of lines starting with |, judged at its first line
    if (TABLE.test(line) && !TABLE.test(prev)) {
      let end = i;
      while (end + 1 < lines.length && (TABLE.test(lines[end + 1]) || (end === i && DELIM.test(lines[end + 1]) && lines[end + 1].includes('|')))) end++; // the delimiter row may leave out its outer pipes
      const rows = lines.slice(i, end + 1);
      if (prev.trim() && !/^ {0,3}#{1,6}(\s|$)/.test(prev))
        bad(
          n,
          `table right under ${LIST.test(prev) || blockHasList ? 'a list item' : 'a line of text'}: add a blank line before it, or it renders as part of that`,
        );
      if (rows.length < 2 || !DELIM.test(rows[1])) bad(n + 1, 'table has no |---|---| delimiter row under its header, so it renders as plain text');
      else {
        const want = cells(rows[0]).length;
        if (cells(rows[1]).length !== want) bad(n + 1, `delimiter row has ${cells(rows[1]).length} columns, the header ${want}`);
        rows.forEach((r, k) => {
          if (k > 1 && cells(r).length !== want)
            bad(n + k, `row has ${cells(r).length} cells, the header ${want} (a stray | splits a cell: write \\| for a literal one)`);
        });
      }
      i = end;
      continue;
    }
    // relative links: [text](target) and [label]: target, code spans left out
    const plain = line.replace(/(`+)[\s\S]*?\1/g, '');
    for (const m of plain.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|^ {0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/g)) {
      const target = m[1] ?? m[2];
      if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) continue; // http:, mailto: and the like
      const [p, hash] = target.split('#');
      let decoded;
      try {
        decoded = decodeURIComponent(p.split('?')[0]);
      } catch {
        bad(n, `link to ${p}, whose %-escapes are not valid`);
        continue;
      }
      const rel = p ? path.posix.normalize(path.posix.join(path.posix.dirname(file), decoded)).replace(/\/$/, '') : file;
      const other = !p ? text : rel === '.' ? '' : readFile(rel);
      if (other === null) {
        bad(n, `link to ${p}, which does not exist (${rel})`);
        continue;
      }
      if (hash && !/^L\d+(-L\d+)?$/.test(hash) && /\.md$/.test(rel) && typeof other === 'string' && !anchors(other).has(hash))
        bad(n, `link to #${hash} in ${rel}, which has no such heading`);
    }
  }
  if (fence) bad(fenceLine, `code fence ${fence} is never closed, so the rest of the file renders as code`);
  return problems;
}

// `npm run lint:md`: every tracked .md file, as committed in the working tree
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root }).toString().split('\0').filter(Boolean);
  const dirs = new Set(
    tracked.flatMap(f =>
      f
        .split('/')
        .slice(0, -1)
        .map((_, k, a) => a.slice(0, k + 1).join('/')),
    ),
  );
  const read = f =>
    dirs.has(f)
      ? ''
      : fs.existsSync(path.join(root, f)) && fs.statSync(path.join(root, f)).isFile()
        ? /\.md$/.test(f)
          ? fs.readFileSync(path.join(root, f), 'utf8')
          : ''
        : null;
  const problems = tracked
    .filter(f => /\.md$/.test(f) && !f.startsWith('lib/'))
    .flatMap(f => checkMarkdown(f, fs.readFileSync(path.join(root, f), 'utf8'), read));
  for (const p of problems) console.log('✗ ' + p);
  console.log(problems.length ? `\n${problems.length} problem(s)` : 'Markdown OK');
  process.exit(problems.length ? 1 : 0);
}
