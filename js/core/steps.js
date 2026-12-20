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
