// The undo history (docs/es-modules-migration.md, step 2.1).
import { clamp, $ } from '../core/util.js';
import { store, S, state, curPhoto } from '../core/state.js';
import { cloneP, rangeOf, recipeDiff } from '../core/model.js';
import { libSave, libDirty } from './library.js';
import { syncers, syncAll, invalidate, cancelTweens, queueThumb } from './render.js';
import { sampleStore } from './photos.js';
import { histSave, HIST_MAX } from './hist-store.js';
import { hooks } from '../core/hooks.js';
import { addStep } from '../core/steps.js';
import { forgetSteps, isResting, nextRedo, nextUndo, redoRegion, travelSpent, undoRegion } from './selection.js';
// ---- history ---------------------------------------------------------------------------
export function commit(label, key) {
  const I = S.cur;
  if (!I) return;
  forgetSteps();
  const top = I.hist[I.hi],
    now = Date.now();
  if (key && top && top.key === key && I.hi === I.hist.length - 1 && now - top.t < 1500) {
    top.P = cloneP(state.P);
    top.label = label;
    top.t = now;
  } else {
    pushStep(I, label, state.P, key);
  }
  afterChange();
}
// The one way to add a step to a photo's history, open or not: it cuts the steps that were undone, keeps at most HIST_MAX and saves.
// `P` is the recipe to keep: the photo's own, unless the photo is open and its live recipe is `state.P`.
export function pushStep(img, label, P = img.P, key = /** @type {string | undefined} */ (undefined)) {
  addStep(img, { label, P: cloneP(P), t: Date.now(), key }, HIST_MAX);
  histSave(img);
}
// Undo and Redo say which step they would take back or put back, and are off when there is none
export function syncUndoTips() {
  const I = S.cur,
    u = $('#b-undo'),
    r = $('#b-redo');
  if (!u || !r) return;
  const nm = s => {
    s = String(s || 'edit');
    return s.length > 48 ? s.slice(0, 47) + '…' : s;
  };
  const ut = nextUndo() ? 'Undo: ' + nextUndo() : I && I.hi > 0 && I.hist[I.hi] ? 'Undo: ' + nm(I.hist[I.hi].label) : 'Nothing to undo';
  const rt = nextRedo() ? 'Redo: ' + nextRedo() : I && I.hi < I.hist.length - 1 && I.hist[I.hi + 1] ? 'Redo: ' + nm(I.hist[I.hi + 1].label) : 'Nothing to redo';
  const set = (b, t, k) => {
    const v = t + '  ' + k;
    if (b.dataset.tip !== v) {
      b.dataset.tip = v;
      b.setAttribute('aria-label', t);
    }
  };
  set(u, ut, 'Ctrl Z');
  set(r, rt, 'Ctrl Shift Z');
  u.disabled = !nextUndo() && !(I && I.hi > 0);
  r.disabled = !nextRedo() && !(I && I.hi < I.hist.length - 1);
}
syncers.push(syncUndoTips);
export function afterChange() {
  syncUndoTips();
  hooks.renderHistory();
  persist();
  queueThumb(S.cur);
  hooks.syncModDots();
  if (!S.intro) hooks.hideInvite(true);
  dropReward();
  hooks.syncCta();
}
export function dropReward() {
  const r = $('#reward');
  if (r) r.remove();
}
export function setP(np) {
  const I = curPhoto();
  I.P = state.P = np;
  hooks.fillAutoMasks(I, [np]);
  S.sel = clamp(S.sel, state.P.masks.length ? 0 : -1, state.P.masks.length - 1);
  syncAll();
  invalidate(0);
}
export function goHist(i) {
  const I = curPhoto();
  if (i < 0 || i >= I.hist.length || i === I.hi) return;
  cancelTweens();
  forgetSteps();
  const tool = travelSpent(I.hist, I.hi, i);
  I.hi = i;
  setP(cloneP(I.hist[i].P));
  afterChange();
  // with a selection given back comes the tool it was used with, unless another was taken since: those steps leave these in hand
  if (isResting(tool) && (S.tool === 'layer' || isResting(S.tool)) && !S.cull) hooks.setTool(tool, true);
}
// changes of the selection since the last step come first, unless it is hidden (selection.js)
export const undo = () => {
  const own = undoRegion();
  if (own) return hooks.toast('Undo: ' + own, 1100);
  const I = S.cur;
  if (I && I.hi > 0) {
    goHist(I.hi - 1);
    hooks.toast('Undo: ' + I.hist[I.hi + 1].label, 1100);
  }
};
export const redo = () => {
  const own = redoRegion();
  if (own) return hooks.toast('Redo: ' + own, 1100);
  const I = S.cur;
  if (I && I.hi < I.hist.length - 1) {
    goHist(I.hi + 1);
    hooks.toast('Redo: ' + I.hist[I.hi].label, 1100);
  }
};
let unsaved = false; // said once, until a save works again
export function persist() {
  const I = S.cur;
  if (I && I.dbid) {
    libSave(I);
    libDirty(I);
    histSave(I);
    return;
  }
  if (!I || (I.kind !== 'demo' && I.kind !== 'sample')) return;
  const ok = store.set(I.kind === 'sample' ? sampleStore(I.key) : 'img2.' + I.key, {
    P: recipeDiff(state.P),
    snaps: I.snaps.map(s => ({ name: s.name, P: recipeDiff(s.P) })),
  });
  if (!ok && !unsaved)
    hooks.toast('The browser’s storage is full or turned off, so edits to this sample photo will be lost on reload. Deleting snapshots may help.', 6000);
  unsaved = !ok;
}
export const fmtVal = (k, v) => {
  const d = rangeOf(k)[3];
  const s = d ? v.toFixed(d) : String(Math.round(v));
  return (v > 0 && rangeOf(k)[0] < 0 ? '+' : '') + s;
};
