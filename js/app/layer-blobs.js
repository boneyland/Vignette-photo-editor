// The originals of image layers are kept in the 'blobs' store under `layer:<uid>` (ui/layers-panel.js). Recipes, snapshots,
// histories and copies hold only the key, so one goes only when nothing refers to it any more: checked when the photos that
// used it are deleted, and about once a day for all of them (a layer that was undone, and then cut from the history).
// Removing a layer deletes nothing: undo needs the original. Whatever cannot be read keeps every original.
import { S, state, LIB, __last, STORE_SLUG, store } from '../core/state.js';
import { libTx, dbEach, dbDel } from './library.js';
import { histText } from './hist-store.js';
import { hooks } from '../core/hooks.js';

// every open tab holds this lock, shared: another tab's unsaved edits cannot be read, so with one open nothing is deleted
const TAB_LOCK = 'vignette-tab';
if (typeof navigator !== 'undefined' && navigator.locks)
  navigator.locks.request(TAB_LOCK, { mode: 'shared' }, () => new Promise(() => {})).catch(e => console.warn('tab lock', e));
async function onlyTab() {
  if (!navigator.locks) return false;
  const { held } = await navigator.locks.query();
  return (held || []).filter(l => l.name === TAB_LOCK).length === 1;
}

// the keys of layers being added: stored, but not in a recipe yet
export const addingLayers = new Set();

const LAYER_KEY = /^layer:[\w-]{1,80}$/;
// add the layer keys found anywhere in v (mask pixels are left out: they are large and hold none)
function note(into, v) {
  const s = typeof v === 'string' ? v : JSON.stringify(v, (k, x) => (x instanceof Uint8Array ? 0 : x));
  for (const k of (s && s.match(/layer:[\w-]{1,80}/g)) || []) into.add(k);
}
const photoRecipes = img => [img.P, img.snaps, (img.hist || []).map(h => h.P)];

// the originals these photos refer to: call before their records and histories go
export async function layerRefs(gone) {
  const refs = new Set(),
    ids = [...gone].map(i => i.dbid),
    hists = [];
  // what cannot be read is not offered for deletion
  const tryRead = async fn => {
    try {
      await fn();
    } catch (e) {
      console.warn('layer references', e);
    }
  };
  for (const img of gone) note(refs, [photoRecipes(img), LIB.memRecs.get(img.dbid)]);
  if (!LIB.db) return refs;
  await tryRead(() => dbEach('photos', r => note(refs, r || ''), ids));
  await tryRead(() =>
    dbEach(
      'blobs',
      v => v && hists.push(v),
      ids.map(id => id + '.hist'),
    ),
  );
  for (const v of hists) await tryRead(async () => note(refs, await histText(v)));
  return refs;
}
// what this tab holds: open and listed photos, copied edits, the library's undo, presets
function memoryRefs(into, gone) {
  note(into, [...addingLayers]);
  for (const img of new Set([...S.lib, ...S.imgs, S.cur])) if (img && !gone.has(img)) note(into, photoRecipes(img));
  if (!gone.has(S.cur)) note(into, state.P);
  note(into, [S.clipP, S.clipboard, S.presets]);
  for (const u of hooks.LIBU) for (const it of u.items) if (!gone.has(it.img)) note(into, it.P);
}
// what is stored, until enough() says every key asked about was found; throws if any of it cannot be read
async function storedRefs(into, enough) {
  for (const r of [...LIB.memRecs.values(), ...LIB.memLooks.values()]) note(into, r); // storage full or missing
  // the built-in photos' saved edits, presets, and whatever else is kept there, but not the list of keys to look at again
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i) || '';
    if (k !== STORE_SLUG + '.' + LATER) note(into, localStorage.getItem(k) || '');
  }
  if (!LIB.db) return;
  const each = r => {
    note(into, r);
    return !enough();
  };
  for (const name of ['photos', 'looks']) if (!enough()) await dbEach(name, each);
  for (const key of await libTx('blobs', 'readonly', st => st.getAllKeys())) {
    if (enough()) return;
    if (String(key).endsWith('.hist')) note(into, await histText(await libTx('blobs', 'readonly', st => st.get(key))));
  }
}
// The keys still to be checked, kept between visits: a clean-up that was skipped (a second tab, something unreadable) or cut
// short by closing the page is done with the next one, or at the next start.
const LATER = 'layersToCheck';
const later = () => {
  const l = store.get(LATER, []);
  return Array.isArray(l) ? l.filter(k => LAYER_KEY.test(k)) : [];
};
// deletes those of the keys in want that nothing refers to; null when that cannot be told, and then none is
async function dropUnused(want, gone) {
  let dropped = 0;
  try {
    if (!(await onlyTab())) return null;
    const used = new Set();
    memoryRefs(used, gone); // before the reads: a history written meanwhile leaves memory
    await storedRefs(used, () => [...want].every(k => used.has(k)));
    memoryRefs(used, gone); // and after: edits made meanwhile
    for (const key of want)
      if (!used.has(key)) {
        await dbDel('blobs', key);
        dropped++;
      }
    return dropped;
  } catch (e) {
    console.warn('layer originals kept', e);
    return null;
  }
}
// Call once the photos' own records and histories are deleted, or with nothing (once the library is loaded) for what was left.
export async function dropLayerBlobs(refs = new Set(), gone = new Set()) {
  const want = new Set([...later(), ...refs]);
  let dropped = /** @type {number | null} */ (0),
    done = !want.size;
  if (!done) {
    store.set(LATER, [...want]);
    dropped = await dropUnused(want, gone);
    // without the database, only this visit's pictures were looked at
    if (dropped != null && LIB.db) {
      store.set(
        LATER,
        later().filter(k => !want.has(k)),
      );
      done = true;
    }
  }
  __last.layerClean = { done, dropped: dropped || 0 };
}
// The sweep: every stored original, for those left behind by photos that are still here. It may read every stored history,
// so it runs at most once a day, on a quiet page. The keys are not put in LATER: a library with something unreadable in it
// would be read again at every start.
const SWEPT = 'layersSwept',
  DAY = 864e5;
// resolves how many originals went, or null when it did not run or kept everything; now: whatever the time of the last one
export async function sweepLayerBlobs(now = false) {
  try {
    if (!LIB.db || (!now && Math.abs(Date.now() - store.get(SWEPT, 0)) < DAY)) return null;
    const all = await libTx('blobs', 'readonly', st => st.getAllKeys(IDBKeyRange.bound('layer:', 'layer:\uffff'))),
      want = new Set(all.filter(k => LAYER_KEY.test(k)));
    if (!want.size || !(await onlyTab())) return null; // with another tab open: at the next start
    store.set(SWEPT, Date.now());
    return await dropUnused(want, new Set());
  } catch (e) {
    console.warn('layer sweep', e);
    return null;
  }
}
// call once the library is loaded: a minute later, when the page is idle
export function sweepSoon() {
  setTimeout(() => {
    if ('requestIdleCallback' in window) requestIdleCallback(() => sweepLayerBlobs());
    else sweepLayerBlobs();
  }, 60000);
}
