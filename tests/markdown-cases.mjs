// Cases for tests/markdown.mjs, the Markdown check the pre-commit hook and `npm run lint:md` run: what it must pass
// and what it must catch, each mistake on its own. Run with `npm run test:markdown`; CI runs it with the quick checks.
import { anchors, checkMarkdown } from './markdown.mjs';

const files = { 'docs/other.md': '# Other doc\n\n## Using `foo()` here\n\n## Notes\n\n## Notes\n', 'js/a.js': '' };
const read = f => (f === 'docs' ? '' : f in files ? files[f] : null);
const check = text => checkMarkdown('docs/x.md', text, read);
let failed = 0;
const expect = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ': ' + detail}`);
  if (!ok) failed++;
};
const clean = (name, text) => {
  const p = check(text);
  expect('passes: ' + name, !p.length, p.join('; '));
};
const catches = (name, text, line, re) => {
  const p = check(text);
  expect('catches: ' + name, p.length === 1 && p[0].startsWith(`docs/x.md:${line}: `) && re.test(p[0]), p.join('; ') || 'nothing reported');
};

expect(
  'anchors drop code spans and punctuation, number repeats',
  ['other-doc', 'using-foo-here', 'notes', 'notes-1'].every(a => anchors(files['docs/other.md']).has(a)),
  [...anchors(files['docs/other.md'])].join(', '),
);

clean('a table under a heading, escaped \\| and a cell count that matches', '## Areas\n| A | B |\n|:--|--:|\n| `a \\|\\| b` | 2 |\n');
clean('a table after a blank line, without outer pipes on the delimiter', 'Text.\n\n| A | B |\n---|---\n| 1 | 2 |\n');
clean('a list after a blank line, an indented continuation, then the next item', 'Text:\n\n1. one\n   more of one\n\n2. two\n   more of two\n3. three\n');
clean('pipes, lists and tables inside a closed code fence', 'Text\n```\n| A | B |\n- not a list\n```\n');
clean(
  'links to files, folders, headings, line anchors and the web',
  '[a](other.md) [b](other.md#using-foo-here) [c](other.md#notes-1) [d](../js/a.js#L3) [e](./) [f](https://x.org/nope.md) [g](#top)\n\n# Top\n',
);
clean('a link inside a code span is not followed', 'Use `[x](missing.md)` to link.\n');

clean('Windows line endings', '# Top\r\n\r\n| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n\r\n[x](#top)\r\n');
catches('a stray | with Windows line endings', '| A | B |\r\n|---|---|\r\n| 1 | 2 | 3 |\r\n', 3, /row has 3 cells, the header 2/);
catches('a table with no delimiter row', '| A | B |\n| 1 | 2 |\n', 2, /no \|---\|---\| delimiter/);
catches('a stray || splitting a cell', '| A | B |\n|---|---|\n| `a || b` | 2 |\n', 3, /row has 4 cells, the header 2/);
catches('a delimiter row with the wrong count', '| A | B | C |\n|---|---|\n', 2, /delimiter row has 2 columns, the header 3/);
catches('a table under a line of text', 'Some text\n| A | B |\n|---|---|\n', 2, /table right under a line of text/);
catches('a table under a list item', '- item\n| A | B |\n|---|---|\n', 2, /table right under a list item/);
catches('a list under a line of text', 'Notes:\n- item\n', 2, /list right under a line of text/);
catches('a code fence never closed', 'Text\n\n```js\ncode\n', 3, /never closed/);
catches('a link to a missing file', 'See [x](gone.md).\n', 1, /gone\.md, which does not exist/);
catches('a link with a bad %-escape', 'See [x](bad%ZZ.md).\n', 1, /%-escapes are not valid/);
catches('a link to a missing heading', 'See [x](other.md#nope).\n', 1, /#nope in docs\/other\.md, which has no such heading/);
catches('a link to a missing heading in the same file', '# Here\n\nSee [x](#there).\n', 3, /#there in docs\/x\.md/);

clean('two sentences on a line, then one per line', 'One here. Two here.\nThree here.\nFour here.\n');
clean(
  'abbreviations, initials, code spans, link addresses and a bold label are not sentence ends',
  'Use e.g. Foo, i.e. Bar, vs. Baz and J. Smith. Run `a. B. C. D` there.\nSee [x](https://x.org/a. B. C) and [y](https://x.org/b. C. D).\n\n**Scan.** One here. Two here.\n',
);
clean(
  'sentences in a table row, a heading and a code fence',
  '# One. Two. Three.\n\n| A | B |\n|---|---|\n| One. Two. | Three. Four. |\n\n```\nOne. Two. Three.\n```\n',
);
catches('three sentences on a line', 'Text.\n\nOne here. Two here. Three here.\n', 3, /3 sentences on one line/);
catches('three sentences in a list item', '- One here. Two here. `Three` here.\n', 1, /3 sentences on one line/);
catches('three sentences in a quote', '> One here! Two here? (Three here.)\n', 1, /3 sentences on one line/);
{
  const text = 'One here. Two here. Three here.\nFour here.\n';
  const p = checkMarkdown('docs/x.md', text, read, new Set([2]));
  expect('a line the commit leaves alone is not checked for sentences', !p.length, p.join('; '));
  const q = checkMarkdown('docs/x.md', text, read, new Set([1]));
  expect('a line the commit changes is', q.length === 1 && /^docs\/x\.md:1: 3 sentences/.test(q[0]), q.join('; ') || 'nothing reported');
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
