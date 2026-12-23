// The rules for a photo's history steps (js/core/steps.js). addStep, used by pushStep in js/app/history.js: the steps that were
// undone are cut, the length stays within the cap, and `hi` points at the new step. stepState, used by the library's Undo batch.
// usage: npm run test:hist-steps   (node only, no browser)
import { addStep, stepState } from '../js/core/steps.js';

const errors = [];
const check = (ok, m) => ok || errors.push(m);
const labels = img => img.hist.map(h => h.label).join(',');
const photo = (n, hi) => ({ hist: Array.from({ length: n }, (_, i) => ({ label: 'S' + i })), hi });

// edit A -> B -> C, undo to B, then add a step: C is gone, the new step is last and current
let img = photo(3, 1);
addStep(img, { label: 'Reset' }, 80);
check(labels(img) === 'S0,S1,Reset', 'redo tail cut: got ' + labels(img));
check(img.hi === 2, 'hi at the new step: ' + img.hi);

// at the top: nothing is cut
img = photo(3, 2);
addStep(img, { label: 'N' }, 80);
check(labels(img) === 'S0,S1,S2,N' && img.hi === 3, 'append at the top: ' + labels(img) + ' hi ' + img.hi);

// at the cap the oldest step goes, and hi follows
img = photo(5, 4);
addStep(img, { label: 'N' }, 5);
check(labels(img) === 'S1,S2,S3,S4,N' && img.hi === 4, 'cap: ' + labels(img) + ' hi ' + img.hi);

// a history already over the cap (from before) comes back to it
img = photo(8, 7);
addStep(img, { label: 'N' }, 5);
check(img.hist.length === 5 && img.hist[4].label === 'N' && img.hi === 4, 'over the cap: ' + labels(img) + ' hi ' + img.hi);

// undone steps cut and the cap together
img = photo(5, 2);
addStep(img, { label: 'N' }, 4);
check(labels(img) === 'S0,S1,S2,N' && img.hi === 3, 'cut then cap: ' + labels(img) + ' hi ' + img.hi);

// Undo batch: only a photo still at the batch's own step is taken back
img = photo(2, 1);
addStep(img, { label: 'Batch', key: 'b1' }, 80);
check(stepState(img, 'b1') === 'current', 'at the step: ' + stepState(img, 'b1'));
addStep(img, { label: 'Edit' }, 80);
check(stepState(img, 'b1') === 'later', 'an edit on top: ' + stepState(img, 'b1'));
img.hi = 2;
check(stepState(img, 'b1') === 'current', 'back at the step, with a redo: ' + stepState(img, 'b1'));
img.hi = 1;
check(stepState(img, 'b1') === 'undone', 'gone back past it: ' + stepState(img, 'b1'));
addStep(img, { label: 'Other' }, 80);
check(stepState(img, 'b1') === 'later', 'cut from the history: ' + stepState(img, 'b1'));

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log('hist-steps: ok');
