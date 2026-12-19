// Small helpers shared by every part of the editor (docs/es-modules-migration.md, step 1.2).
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
