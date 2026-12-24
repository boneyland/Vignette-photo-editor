// The open photo's selection (S.region): temporary, outside its recipe, and gone when another photo opens. Its own short undo list
// holds the changes made since the last History step; Undo takes those back first, and the next edit forgets them.
import { S } from '../core/state.js';
import { drawOutlines } from '../gpu/area.js';
import { cropMode, schedule, syncAll } from './render.js';

/** @type {Record<string, string>} the selection tools; everything that asks whether a tool is one looks here */
export const SEL_TOOLS = { rect: 'Rectangle', ellipse: 'Ellipse', lasso: 'Lasso' };
export const isSelTool = t => Object.hasOwn(SEL_TOOLS, t);
// a tool that can stay in hand between others (restTool() in ui/masks.js)
export const isResting = t => t === 'view' || isSelTool(t);

/** @typedef {import('../core/outline.js').Region} Region */
/** @typedef {{ was: Region | null, label: string, key?: string, t: number }} Step what the selection was before (in `redone`: after) a change */
/** @type {Step[]} */
let steps = [],
  /** @type {Step[]} */
  redone = [],
  /** @type {Region | null} for Reselect */
  last = null,
  /** @type {Region | null | undefined} the selection before a slider began to change it */
  held,
  /** @type {WeakMap<object, { r: Region, tool: string }>} the selection that a step of the History used up, and the tool then in hand, by that step */
  spent = new WeakMap(),
  /** @type {Region | null} the last one that Undo gave back */
  given = null;
S.region = null;

const STEPS = 50;
function show() {
  syncAll();
  schedule();
}
function put(r) {
  if (!r && S.region) last = S.region;
  S.region = r;
}
// key: changes of the same kind in quick succession are one step (the arrow keys)
/** @param {Region | null} r @param {string} label @param {string} [key] */
export function setRegion(r, label, key) {
  const was = held === undefined ? S.region || null : held,
    top = steps[steps.length - 1],
    now = Date.now();
  held = undefined;
  if (r === was) return;
  if (key && top && top.key === key && now - top.t < 1000) top.t = now;
  else steps.push({ was, label, key, t: now });
  if (steps.length > STEPS) steps.shift();
  redone = [];
  put(r);
  show();
}
// while a slider moves: setRegion(S.region, …) then makes one step of it
export function previewRegion(r) {
  if (held === undefined) held = S.region || null;
  S.region = r;
  schedule();
}
// the selection became a mask or a layer, by the step of the History just made: nothing for its own list
/** @param {string} tool the one that was in hand before the step */
export function spendRegion(tool) {
  const step = S.cur && S.cur.hist[S.cur.hi];
  if (step && S.region) spent.set(step, { r: S.region, tool });
  put(null);
  forgetSteps();
  show();
}
// the History goes from step `from` to step `to`: what the steps on the way had used up is given back, or used again. A selection
// drawn since then stays. Returns the tool that was in hand with the selection given back, or ''
/** @param {object[]} hist @param {number} from @param {number} to */
export function travelSpent(hist, from, to) {
  let tool = '';
  for (let i = from; i > to; i--) {
    const was = spent.get(hist[i]);
    if (!was || (S.region && S.region !== given)) continue;
    put((given = was.r));
    tool = was.tool;
  }
  for (let i = from + 1; i <= to; i++) if (S.region && spent.get(hist[i])?.r === S.region) put(null);
  return tool;
}
export function forgetSteps() {
  steps = [];
  redone = [];
  held = undefined;
}
// another photo, or Simple mode, which has no selections
export function dropRegion() {
  S.region = last = given = null;
  spent = new WeakMap();
  forgetSteps();
}
export const lastRegion = () => last;
// cropping and culling hide the selection: Undo and Redo then pass over its own changes
export const regionHidden = () => !!S.cull || cropMode();
export const nextUndo = () => (steps.length && !regionHidden() ? steps[steps.length - 1].label : '');
export const nextRedo = () => (redone.length && !regionHidden() ? redone[redone.length - 1].label : '');
function travel(from, to) {
  const s = regionHidden() ? null : from.pop();
  if (!s) return '';
  to.push({ was: S.region || null, label: s.label, t: 0 });
  held = undefined;
  put(s.was);
  show();
  return s.label;
}
// each returns what it took or put back, or '' when there is nothing of the selection's own, or it is hidden
export const undoRegion = () => travel(steps, redone);
export const redoRegion = () => travel(redone, steps);

// a box around all that parts can select: what an intersection cuts off is not in it
/** @param {import('../core/outline.js').Part[]} parts */
function reach(parts) {
  let b = [1, 1, 0, 0];
  for (const { op, pts } of parts) {
    if (op === 'sub') continue;
    const [lo, hi] = op === 'add' ? [Math.min, Math.max] : [Math.max, Math.min],
      own = pts.reduce((v, p) => [Math.min(v[0], p[0]), Math.min(v[1], p[1]), Math.max(v[2], p[0]), Math.max(v[3], p[1])], [1, 1, 0, 0]);
    b = b.map((v, i) => (i < 2 ? lo : hi)(v, own[i]));
    if (b[0] >= b[2] || b[1] >= b[3]) b = [1, 1, 0, 0]; // empty, so far
  }
  return b;
}
// does a selection leave nothing of the photo inside: a shape subtracted that covered it all, or two that do not meet
/** @param {Region} r */
export function selectsNothing(r) {
  const N = 256,
    [x, y, x1, y1] = r.invert ? [0, 0, 1, 1] : reach(r.parts),
    w = x1 - x,
    h = y1 - y;
  if (!(w > 0 && h > 0)) return true;
  const px = drawOutlines(
    r.parts.map(p => ({ op: p.op, pts: p.pts.map(q => [((q[0] - x) / w) * N, ((q[1] - y) / h) * N]) })),
    N,
    N,
  );
  return px.every(v => v === (r.invert ? 255 : 0)); // any cover counts: a cell can be hundreds of the photo's pixels
}
