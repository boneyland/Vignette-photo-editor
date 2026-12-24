// Places the small #menu by the button that opens it (the ⋯ on a photo, Add image… in the Layers panel).
import { appEl } from '../app/render.js';

// puts a filled #menu under its button, or above when there is no room below; Escape closes it and goes back to the button
export function showMenu(m, anchor) {
  m.style.position = 'fixed';
  m.style.visibility = 'hidden';
  appEl.appendChild(m);
  const a = anchor.getBoundingClientRect(),
    w = m.offsetWidth,
    h = m.offsetHeight,
    W = innerWidth,
    H = innerHeight;
  let x = Math.min(Math.max(8, a.right - w), W - w - 8),
    y = a.bottom + 6;
  if (y + h > H - 8) y = Math.max(8, a.top - h - 6);
  m.style.left = x + 'px';
  m.style.top = y + 'px';
  m.style.right = 'auto';
  m.style.visibility = '';
  m.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      m.remove();
      anchor.focus();
    }
  });
  const f = m.querySelector('button:not(:disabled)');
  if (f) f.focus({ preventScroll: true });
}
