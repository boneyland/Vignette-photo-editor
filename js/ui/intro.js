// The hint line and the intro wipe (moved out of js/vignette.js, step 4.11).
import { lerp, $ } from '../core/util.js';
import { store, S, state } from '../core/state.js';
import { appEl, schedule } from '../app/render.js';
import { nudgeStrip } from './simple.js';
import { syncCta } from './onboarding.js';

// ---- hint line ------------------------------------------------------------------------------
// one first hint for every way a photo arrives: single open, multi-import, the end of the intro
export function openedHint(delay) {
  setTimeout(() => {
    if (appEl.dataset.mode === 'simple') {
      hint(store.get('nudged', false) ? null : 'Swipe for looks', 2600);
      nudgeStrip();
    } else hint('Drag any slider. Fix it with Auto.', 3600);
  }, delay || 0);
}
export function hint(msg, ms) {
  const h = $('#hint');
  if (!msg) {
    h.hidden = true;
    return;
  }
  h.textContent = msg;
  h.hidden = false;
  h.style.opacity = 1;
  clearTimeout(hint.t);
  if (ms)
    hint.t = setTimeout(() => {
      h.style.opacity = 0;
      setTimeout(() => {
        h.hidden = true;
      }, 300);
    }, ms);
}
/** @type {number | undefined} its timer */
hint.t = undefined;

// ---- intro: the before/after wipe sweeps once ---------------------------------------------------
export function startIntro() {
  S.intro = { t0: 0 };
  S.splitOn = true;
  S.split = 1;
  $('#b-split').classList.add('on');
  syncCta();
  schedule();
}
export function stepIntro(ts) {
  const I = S.intro;
  if (!I) return false; // (the view loop calls it only while there is one)
  if (!I.t0) I.t0 = ts;
  const t = (ts - I.t0) / 1000;
  const ease = x => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);
  if (state.reduceMotion) {
    S.split = 0.5;
    if (t > 4) endIntro();
    return true;
  }
  if (S.cur && S.cur.upgrading && t < 12) {
    I.t0 = ts;
    S.split = 1;
    return true;
  } // hold on the raw until the full-size render is in
  if (t < 1.3) S.split = 1;
  else if (t < 4.7) S.split = lerp(1, 0, ease((t - 1.3) / 3.4));
  else {
    endIntro();
    return false;
  }
  return true;
}
export function endIntro() {
  if (!S.intro) return;
  S.intro = null;
  S.splitOn = false;
  $('#b-split').classList.remove('on');
  syncCta();
  openedHint(0);
  schedule();
}
