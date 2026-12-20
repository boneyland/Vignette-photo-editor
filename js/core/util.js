// Small helpers shared by every part of the editor (docs/es-modules-migration.md, step 1.2).

// The film frame's number for a photo: its place among the open photos, from 11 (the rebate's "14 ▸ 14A"); 12 for one that is not open.
// The screen and the export both call it, so they print the same number.
export const frameNo = (imgs, img) => {
  const i = imgs.indexOf(img);
  return i < 0 ? 12 : i + 11;
};

// For the type checker only (npm run typecheck): an object literal's type in a .js file is open, so reading a
// property it does not have is not an error. Closed<typeof x> is the same shape, closed: an unknown property or a
// value of the wrong type is an error. Shared shapes are declared with it (S in core/state.js, Recipe in core/model.js).
/** @template T @typedef {{ [K in keyof T]: T[K] }} Closed */
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const $ = s => document.querySelector(s);
export const el = (tag, cls, txt) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt != null) e.textContent = txt;
  return e;
};
export const icon = n => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('class', 'i');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + n);
  s.appendChild(u);
  return s;
};

export function sub(t) {
  const d = el('div', 'sub');
  d.append(el('span', null, t), el('i', 'ln'));
  return d;
}
// a canvas's 2D context, for the type checker never null: getContext('2d') returns null only for a canvas that already
// has another kind of context, and the editor asks for 2D only on canvases made for it, or on #gl in the 2D fallback,
// where WebGL2 never started
/** @param {HTMLCanvasElement} c @param {CanvasRenderingContext2DSettings} [o] @returns {CanvasRenderingContext2D} */
export const ctx2d = (c, o) => /** @type {CanvasRenderingContext2D} */ (c.getContext('2d', o));
