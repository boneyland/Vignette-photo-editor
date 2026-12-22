// The originals of image layers are kept in the 'blobs' store under `layer:<uid>` (ui/layers-panel.js). Recipes, snapshots,
// histories and copies hold only the key, so one goes only when the photos that used it are deleted and nothing else refers to it.
// Removing a layer deletes nothing: undo needs the original. Whatever cannot be read keeps every original.
import { S, state, LIB } from '../core/state.js';
import { libTx, dbGet, dbDel } from './library.js';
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

// add the layer keys found anywhere in v (mask pixels are left out: they are large and hold none)
function note(into, v) {
  const s = typeof v === 'string' ? v : JSON.stringify(v, (k, x) => (x instanceof Uint8Array ? 0 : x));
  for (const k of (s && s.match(/layer:[\w-]{1,80}/g)) || []) into.add(k);
}
const photoRecipes = img => [img.P, img.snaps, (img.hist || []).map(h => h.P)];

// the originals these photos refer to: call before their records and histories go
export async function layerRefs(gone) {
  const refs = new Set();
  for (const img of gone) {
    try {
      note(refs, photoRecipes(img));
      note(refs, (await dbGet('photos', img.dbid)) || '');
      note(refs, await histText(await dbGet('blobs', img.dbid + '.hist')));
    } catch (e) {
      console.warn('layer references', e); // what cannot be read is not offered for deletion
    }
  }
  return refs;
}
// what this tab holds: open and listed photos, copied edits, the library's undo, presets
function memoryRefs(into, gone) {
  for (const img of new Set([...S.lib, ...S.imgs, S.cur])) if (img && !gone.has(img)) note(into, photoRecipes(img));
  if (!gone.has(S.cur)) note(into, state.P);
  note(into, [S.clipP, S.clipboard, S.presets]);
  for (const u of hooks.LIBU) for (const it of u.items) if (!gone.has(it.img)) note(into, it.P);
}
// what is stored; throws if any of it cannot be read
async function storedRefs(into) {
  if (LIB.db) {
    for (const name of ['photos', 'looks']) for (const r of await libTx(name, 'readonly', st => st.getAll())) note(into, r);
    for (const key of await libTx('blobs', 'readonly', st => st.getAllKeys()))
      if (String(key).endsWith('.hist')) note(into, await histText(await libTx('blobs', 'readonly', st => st.get(key))));
  }
  for (const r of [...LIB.memRecs.values(), ...LIB.memLooks.values()]) note(into, r); // storage full or missing
  // the built-in photos' saved edits, presets, and whatever else is kept there
  for (let i = 0; i < localStorage.length; i++) note(into, localStorage.getItem(localStorage.key(i) || '') || '');
}
// call once the photos' own records and histories are deleted
export async function dropLayerBlobs(refs, gone) {
  if (!refs.size) return;
  try {
    if (!(await onlyTab())) return;
    const used = new Set();
    memoryRefs(used, gone); // before the reads: a history written meanwhile leaves memory
    await storedRefs(used);
    memoryRefs(used, gone); // and after: edits made meanwhile
    for (const key of refs) if (!used.has(key)) await dbDel('blobs', key);
  } catch (e) {
    console.warn('layer originals kept', e);
  }
}
