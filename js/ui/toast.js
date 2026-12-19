// @ts-nocheck: its type-check errors are not cleared yet (tests/ts-nocheck.txt)
// The toast and the busy bar (moved out of js/vignette.js, docs/es-modules-migration.md step 4.11).
import { $ } from '../core/util.js';

export function toast(msg, ms) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), ms || 2200);
}
export function busy(on, label, frac) {
  const b = $('#busy');
  if (on) {
    b.hidden = false;
    $('#busy-t').textContent = label || 'Rendering';
    $('#busy-b').style.width = Math.round((frac || 0) * 100) + '%';
  } else b.hidden = true;
}
