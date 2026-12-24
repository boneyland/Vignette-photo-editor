// The status line along the bottom of the window (Pro, with a mouse): what a click, a drag and each key do right now, with the tool in
// hand. For the selection tools it follows the keys that are held and whether the pointer is inside the selection.
import { $, el } from '../core/util.js';
import { S, state } from '../core/state.js';
import { GL } from '../app/gl.js';
import { appEl, syncers } from '../app/render.js';
import { selLayer } from '../app/layer-stack.js';
import { hoverAt } from './interactions.js';
import { MODK } from './palette.js';
import { selState } from './selection.js';

/** @typedef {[string, string]} Tip a key or a gesture, and what it does */
const keys = { shift: false, alt: false, mod: false };
const LIFT = MODK + ' Alt',
  COPY = MODK + ' Shift Alt',
  /** @type {Record<string, string>} */
  OP = { add: 'add to the selection', sub: 'subtract from the selection', int: 'keep only what is in both' },
  /** @type {Record<string, string>} */
  SHAPE = { rect: 'select a rectangle', ellipse: 'select an ellipse', lasso: 'draw around what to select' };
/** @type {Record<string, Tip>} */
const SHAPING = { rect: ['Shift', 'square'], ellipse: ['Shift', 'round'] };

/** @returns {Tip[]} */
function selTips(s) {
  const shaping = /** @type {Tip[]} */ (SHAPING[S.tool] ? [SHAPING[S.tool], ['Alt', 'from the centre']] : []),
    esc = /** @type {Tip} */ (['Esc', 'cancel']);
  if (s.live) {
    if (s.live.lift) return [['Release', (s.live.lift === 'cut' ? 'move the pixels' : 'put a copy of the pixels') + ' here, on a new layer'], esc];
    if (s.live.move) return [['Release', 'move the outline here'], esc];
    return [['Release', s.live.op === 'new' ? 'select this' : OP[s.live.op]], ...shaping, esc];
  }
  if (!s.region)
    return [
      ['Drag', SHAPE[S.tool]],
      ...shaping,
      [MODK + ' A', 'select all'],
      ...(S.zoom != null ? /** @type {Tip[]} */ ([['H drag', 'pan']]) : []),
      ['V', 'move and zoom'],
    ];
  const inside = s.inside && !!hoverAt();
  if (keys.alt && keys.mod) {
    if (!inside) return [['Drag', 'from inside the selection, to move ' + (keys.shift ? 'a copy of its pixels' : 'its pixels')]];
    return [['Drag', (keys.shift ? 'move a copy of the pixels' : 'cut the pixels and move them') + ', on a new layer']];
  }
  const held = keys.shift && keys.alt ? 'int' : keys.shift ? 'add' : keys.alt ? 'sub' : '';
  if (held) return [['Drag', OP[held]]];
  /** @type {Tip[]} */
  const out = [];
  if (S.selOp && S.selOp !== 'new') out.push(['Drag', OP[S.selOp]]);
  else if (inside && s.region.parts.length) out.push(['Drag', 'move the outline'], ['Arrows', 'nudge it']);
  else out.push(['Drag', 'new selection']);
  if (S.selOp === 'new' && !inside) out.push(['Click', 'deselect']);
  if (S.zoom != null) out.push(['H drag', 'pan']);
  if (inside) out.push([LIFT + ' drag', 'move the pixels'], [COPY + ' drag', 'move a copy']);
  return [...out, ['Shift', 'add'], ['Alt', 'subtract'], ['Shift Alt', 'intersect'], ['Delete', 'erase']];
}
/** @type {Record<string, () => Tip[]>} */
const TIPS = {
  view: () => [
    ...(GL ? /** @type {Tip[]} */ ([['Wheel', 'zoom']]) : []),
    ...(S.zoom != null ? /** @type {Tip[]} */ ([['Drag', 'pan']]) : []),
    ['Double-click', S.zoom == null ? '100%' : 'fit'],
    ['Space', 'before and after'],
    ...(S.region
      ? /** @type {Tip[]} */ ([
          [MODK + ' J', 'copy the selection to a layer'],
          [MODK + ' Shift J', 'cut it to a layer'],
          ['Delete', 'erase it'],
          [MODK + ' D', 'deselect'],
        ])
      : /** @type {Tip[]} */ ([['?', 'all shortcuts']])),
  ],
  crop: () => [
    ['Drag', 'a corner or a side to crop, inside to move the frame'],
    ['Enter', 'done'],
  ],
  wb: () => [['Click', 'something that should be neutral grey']],
  pick: () => [['Click', 'the colour to select']],
  object: () => [['Click', 'an object to select it']],
  brush: () => {
    const erase = !!S.brush.erase !== keys.alt;
    return [
      ['Drag', erase ? 'erase from the mask' : 'paint the mask'],
      ...(keys.alt ? [] : /** @type {Tip[]} */ ([['Alt', erase ? 'paint' : 'erase']])),
      ['[  ]', 'size'],
      ['X', S.brush.erase ? 'switch to painting' : 'switch to erasing'],
      ['O', 'mask overlay'],
    ];
  },
  linear: () => [
    ['Drag', 'place the gradient, or a handle to change it'],
    ['O', 'mask overlay'],
  ],
  radial: () => [
    ['Drag', 'draw the ellipse, or a handle to change it'],
    ['O', 'mask overlay'],
  ],
  heal: () => [
    ['Click', 'heal a spot, or remove one'],
    ['Drag', 'a spot or its dashed source to move it'],
  ],
  target: () =>
    S.targetMode === 'color'
      ? [
          ['Drag ← →', 'hue of the colour there'],
          ['Drag ↑ ↓', 'its saturation'],
        ]
      : S.targetMode === 'curve'
        ? [['Drag ↑ ↓', 'curve at the tone there']]
        : [
            ['Drag ↑ ↓', 'light of the tone there'],
            ['Drag ← →', 'its warmth'],
          ],
  paint: () => [['Drag', S.paint.erase ? 'erase painted light and shadow' : 'paint ' + (S.paint.mode === 'shadow' ? 'shadow' : 'light')]],
  frame: () => [['Drag', 'text to move it']],
  layer: () => {
    const L = selLayer();
    if (!L) return [['Click', 'a layer in the Layers list to move it on the photo']];
    return [
      ['Drag', 'move the layer'],
      ['Corner', 'scale'],
      ['Round handle', keys.shift ? 'turn, in steps of 15°' : 'turn'],
      ...(keys.shift ? [] : /** @type {Tip[]} */ ([['Shift', 'turn in steps']])),
    ];
  },
};
function tips() {
  if (!S.cur) return [];
  const s = selState();
  if (s) return selTips(s);
  return TIPS[S.tool] ? TIPS[S.tool]() : [];
}
let shown = '',
  due = 0;
function show() {
  due = 0;
  if (appEl.dataset.mode !== 'pro' || state.dlgEl) return;
  const now = tips(),
    key = JSON.stringify(now);
  if (key === shown) return;
  shown = key;
  $('#status').replaceChildren(
    ...now.map(([k, what]) => {
      const t = el('span');
      t.append(el('kbd', null, k), ' ' + what);
      return t;
    }),
  );
}
// after the handlers of the event that asks for it, and once for each frame at most
const queue = () => {
  due = due || requestAnimationFrame(show);
};
syncers.push(queue);
for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel', 'keydown', 'keyup'])
  window.addEventListener(
    t,
    ev => {
      const e = /** @type {KeyboardEvent} */ (ev);
      Object.assign(keys, { shift: e.shiftKey, alt: e.altKey, mod: e.ctrlKey || e.metaKey });
      queue();
    },
    { capture: true, passive: true },
  );
// a key can come up in another window, which tells this one nothing
window.addEventListener('blur', () => {
  Object.assign(keys, { shift: false, alt: false, mod: false });
  queue();
});
