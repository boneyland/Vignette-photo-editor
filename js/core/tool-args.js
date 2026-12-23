// What an AI agent sends to an editing tool, checked before the tool sees it (makeTools() in js/ui/tools.js). No imports and no
// DOM, so a node test can reach it (tests/tool-args.mjs).
// Number('') and Number(null) are 0 and Number(true) is 1, so an argument that is only converted can delete the first mask.

const kind = v => (Array.isArray(v) ? 'a list' : v === '' ? 'empty text' : typeof v === 'string' ? JSON.stringify(v.slice(0, 30)) : typeof v);
const must = (path, what, v) => new Error(path + ' must be ' + what + ', not ' + kind(v));

/** a number, or the text of one ("1.5"): never an empty text, a boolean or a list */
export function numberArg(v, path, whole = false) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw must(path, whole ? 'a whole number' : 'a number', v);
  if (whole && !Number.isInteger(n)) throw new Error(path + ' must be a whole number, not ' + n);
  return n;
}
function check(v, s, path) {
  let out = v;
  if (s.type === 'number' || s.type === 'integer') out = numberArg(v, path, s.type === 'integer');
  else if (s.type === 'boolean') {
    if (typeof v !== 'boolean') throw must(path, 'true or false', v);
  } else if (s.type === 'string') {
    if (typeof v !== 'string') throw must(path, 'text', v);
  } else if (s.type === 'array') {
    if (!Array.isArray(v)) throw must(path, 'a list', v);
    const lo = s.minItems ?? 0,
      hi = s.maxItems ?? Infinity;
    if (v.length < lo || v.length > hi)
      throw new Error(path + ' must have ' + (lo === hi ? lo : hi === Infinity ? 'at least ' + lo : lo + ' to ' + hi) + ' items, not ' + v.length);
    if (s.items) out = v.map((x, k) => check(x, s.items, path + '[' + k + ']'));
  } else if (s.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw must(path, 'an object', v);
    out = fields(v, s, path + '.');
  }
  if (s.enum && !s.enum.includes(out)) throw new Error(path + ' must be one of ' + s.enum.join(', '));
  return out;
}
function fields(o, s, at) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const k of Object.keys(o)) {
    if (o[k] == null || k === '__proto__') continue; // null: not given, as many models fill in the arguments they leave out
    const p = s.properties && Object.hasOwn(s.properties, k) ? s.properties[k] : s.additionalProperties;
    out[k] = p ? check(o[k], p, at + k) : o[k];
  }
  for (const k of s.required || []) if (!Object.hasOwn(out, k)) throw new Error(at + k + ' is required');
  return out;
}
/**
 * The arguments a tool was called with, held to its own inputSchema: a new object with the numbers as numbers and without what
 * is null. Throws, naming the argument, when one has the wrong type, is not one of its choices, or is required and missing.
 * An argument the schema does not name is passed on. Ranges are not checked: the tools hold values to theirs.
 * @returns {Record<string, any>}
 */
export function checkArgs(schema, input) {
  if (input == null) input = {};
  if (typeof input !== 'object' || Array.isArray(input)) throw must('the arguments', 'an object', input);
  return fields(input, schema, '');
}
/** the points of a tone curve in the order of their inputs: pairs of numbers (checkArgs() saw to that) in 0..1, each input once */
export function curvePoints(points) {
  if (points.some(p => p.some(v => v < 0 || v > 1))) throw new Error('points must be [input, output] pairs, each number in 0..1');
  const out = points.map(p => p.slice()).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < out.length; i++) if (out[i][0] === out[i - 1][0]) throw new Error('two points have the same input, ' + out[i][0]);
  return out;
}
/** a crop [x, y, width, height] in fractions of the frame, at least 2% of it each way; a rounding error past the edge is taken off */
export function cropRect(c) {
  const [x, y, w, h] = c,
    e = 0.002;
  if (x < 0 || y < 0 || w < 0.02 || h < 0.02 || x + w > 1 + e || y + h > 1 + e)
    throw new Error('crop must be [x, y, width, height] inside the frame: fractions 0..1, x + width and y + height at most 1, width and height at least 0.02');
  return [x, y, Math.min(w, 1 - x), Math.min(h, 1 - y)];
}
