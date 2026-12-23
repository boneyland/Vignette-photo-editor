// What an agent sends to an editing tool, held to the tool's schema (js/core/tool-args.js), and the points and crops it may give.
// usage: npm run test:tool-args   (node only, no browser)
import { checkArgs, cropRect, curvePoints } from '../js/core/tool-args.js';

const errors = [];
const check = (ok, m) => ok || errors.push(m);
const J = JSON.stringify;
const refuses = (f, re, m) => {
  try {
    errors.push(m + ': taken as ' + J(f()));
  } catch (e) {
    check(re.test(e.message), m + ': ' + e.message);
  }
};
const S = {
  type: 'object',
  properties: {
    index: { type: 'integer' },
    amount: { type: 'number' },
    on: { type: 'boolean' },
    name: { type: 'string' },
    kind: { type: 'string', enum: ['a', 'b'] },
    window: { type: 'number', enum: [3, 5] },
    at: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
    values: { type: 'object', additionalProperties: { type: 'number' } },
  },
  required: ['index'],
};
const ok = (input, want, m) => check(J(checkArgs(S, input)) === J(want), m + ': ' + J(checkArgs(S, input)));

ok({ index: 0, on: false, at: [0, 1] }, { index: 0, on: false, at: [0, 1] }, 'good arguments pass');
ok({ index: '2', window: '5' }, { index: 2, window: 5 }, 'a number as text becomes a number');
ok({ index: 1, amount: null, values: { x: null, y: 2 } }, { index: 1, values: { y: 2 } }, 'null counts as not given');
ok({ index: 1, extra: 'x' }, { index: 1, extra: 'x' }, 'an argument the schema does not name is passed on');
for (const index of [null, undefined]) refuses(() => checkArgs(S, { index }), /^index is required$/, 'index ' + index);
for (const index of ['', ' ', 0.4, true, false, [0], {}, 'x', NaN, Infinity, '1.5'])
  refuses(() => checkArgs(S, { index }), /^index must be a whole number/, 'index ' + J(index));
refuses(() => checkArgs(S, undefined), /^index is required$/, 'no arguments');
refuses(() => checkArgs(S, [1]), /must be an object/, 'a list of arguments');
refuses(() => checkArgs(S, { index: 0, on: 'false' }), /^on must be true or false/, 'a boolean as text');
refuses(() => checkArgs(S, { index: 0, name: 5 }), /^name must be text/, 'a number for text');
refuses(() => checkArgs(S, { index: 0, kind: 'c' }), /^kind must be one of a, b$/, 'not one of the choices');
refuses(() => checkArgs(S, { index: 0, window: 4 }), /^window must be one of 3, 5$/, 'not one of the numbers');
refuses(() => checkArgs(S, { index: 0, at: [1] }), /^at must have 2 items, not 1$/, 'a short list');
refuses(() => checkArgs(S, { index: 0, at: [1, null] }), /^at\[1\] must be a number/, 'null in a list');
refuses(() => checkArgs(S, { index: 0, values: { x: '' } }), /^values\.x must be a number/, 'an empty slider value');
refuses(() => checkArgs(S, { index: 0, values: [1] }), /^values must be an object/, 'a list for an object');
{
  const input = JSON.parse('{"index":0,"__proto__":{"on":true},"values":{"y":"3"}}'),
    out = checkArgs(S, input);
  check(out.on === undefined && input.values.y === '3', 'no prototype is taken in, and the input is not changed');
}

check(
  J(
    curvePoints([
      [1, 1],
      [0, 0.1],
    ]),
  ) === '[[0,0.1],[1,1]]',
  'curve points are put in order',
);
refuses(
  () =>
    curvePoints([
      [0, 0],
      [255, 255],
    ]),
  /0\.\.1/,
  'curve points in levels',
);
refuses(
  () =>
    curvePoints([
      [0, 0],
      [0, 1],
    ]),
  /same input/,
  'two points with one input',
);

check(J(cropRect([0.1, 0.2, 0.5, 0.4])) === '[0.1,0.2,0.5,0.4]', 'a crop passes');
check(J(cropRect([0.5, 0, 0.5001, 1])) === '[0.5,0,0.5,1]', 'a rounding error past the edge is taken off');
for (const c of [
  [-0.1, 0, 1, 1],
  [0, 0, 0, 1],
  [0.5, 0, 0.6, 1],
  [0, 0.9, 1, 0.2],
  [100, 100, 400, 300],
])
  refuses(() => cropRect(c), /^crop must be/, 'crop ' + J(c));

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log('tool arguments: all checks passed');
