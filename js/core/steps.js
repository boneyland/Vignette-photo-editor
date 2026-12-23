// The rule for adding a step to a photo's undo history, without the DOM or the store, so a node test can reach it (tests/hist-steps.mjs).
// `pushStep()` in js/app/history.js is the one caller: it cuts the redo tail, adds the step, keeps at most `max` and points `hi` at the new step.
/**
 * @param {{ hist: any[], hi: number }} img
 * @param {any} step
 * @param {number} max
 */
export function addStep(img, step, max) {
  img.hist.length = img.hi + 1;
  img.hist.push(step);
  if (img.hist.length > max) img.hist.splice(0, img.hist.length - max);
  img.hi = img.hist.length - 1;
}
/**
 * Where a photo stands towards one earlier step, found by its key (the library's Undo batch): 'current' when it is the step shown,
 * 'undone' when the photo has gone back past it, 'later' when there are edits on top of it, or when it is no longer in the history.
 * @param {{ hist: any[], hi: number }} img
 * @param {string} key
 * @returns {'current' | 'undone' | 'later'}
 */
export function stepState(img, key) {
  const i = img.hist.findIndex(h => h.key === key);
  return i < 0 || img.hi > i ? 'later' : img.hi === i ? 'current' : 'undone';
}
