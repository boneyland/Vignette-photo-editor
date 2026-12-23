// After a lost graphics context (a GPU reset, a driver update, sleep) every texture and target belongs to the dead context:
// this makes the open photos' again. js/main.js calls it from E.onrestored.
import { S, state } from '../core/state.js';
import { DEMO } from '../core/demo.js';
import { hooks } from '../core/hooks.js';
import { $ } from '../core/util.js';
import { E } from './gl.js';
import { mainPipe, thumbPipe, pipeB, snapPipe, invalidate, queueThumb, syncAll, freeDeblock, freeImpulse, freeStripes, freeTone } from './render.js';
import { resetLayerTexes } from './layer-tex.js';
import { SRC_MAX, upgradeDemo } from './photos.js';
import { decodeOriginal, svgOpts } from './formats.js';
import { sourceOfDecoded } from './raw.js';
import { libOriginal } from './folders.js';

let chain = Promise.resolve(); // the originals being decoded again, across restores: two at once would double the memory
// Everything on the GPU that can be made at once. A float source (a RAW or 16-bit TIFF) is not kept in memory, so its photo
// shows from its 8-bit bitmap until the original is decoded again.
export function restoreContext() {
  // these are read between renders too; any other pipe empties itself at its next render (E.gen)
  for (const p of [mainPipe, thumbPipe, pipeB, snapPipe]) E.forgetPipe(p);
  E.progLayer = null;
  resetLayerTexes();
  state.uploaded = [];
  state.lutKey = '';
  state.lastPipeKey = '';
  state.snapKey = '';
  const base = S.baseCmp && S.baseCmp.b, // the enlarged base shot of a super-resolution, compared in the split
    photos = new Set([S.cur, ...S.imgs, ...S.lib, S.rendering, base].filter(i => i && i.src)), // S.lib: one loaded for an export is not in S.imgs
    floats = [],
    failed = [];
  for (const img of photos)
    try {
      if (remake(img)) floats.push(img);
    } catch (e) {
      console.warn('restoring ' + img.name, e);
      failed.push(img);
    }
  invalidate(0);
  if (S.cur && S.cur.kind === 'demo') upgradeDemo(S.cur);
  if (failed.length) hooks.toast('Could not restore ' + (failed.length > 1 ? failed.length + ' photos' : failed[0].name) + '. Reload the page.', 8000);
  // one at a time, the open photo (first in the set) before the others
  for (const img of floats) {
    const standIn = img.src;
    /** @type {Promise<void>} */
    const p = (chain = chain
      .then(() => redevelop(img, standIn))
      .then(() => {
        if (img.redev === p) img.redev = null;
      }));
    img.redev = p;
  }
}
// true when the photo had a float source, which now has an 8-bit stand-in
function remake(img) {
  const float = !!(img.src.hdr || img.src.standIn); // a stand-in: lost again before the original was decoded
  img.dbk = img.stp = img.imp = img.tmo = null;
  if (img.kind === 'demo') {
    const d = DEMO[img.key],
      s = 384 / Math.max(d.w, d.h);
    img.src = E.renderScene(img.key, d.fs, Math.round(d.w * s), Math.round(d.h * s), true);
    img.full = false;
    img.upgrading = false;
    return false;
  }
  img.src = E.sourceFrom(img.bitmap, img.w, img.h);
  if (float) img.src.standIn = true;
  if (img.alphaTex) img.alphaTex = E.alphaFrom(img.alphaTex);
  return float;
}
// decode the original again and put its float source in place of the stand-in. Never rejects
async function redevelop(img, standIn) {
  const still = () => img.src === standIn && !E.lost; // not let go of, nor lost again (which makes another stand-in, and asks again)
  if (!still()) return;
  // the busy bar is used only when free, and taken away only if it is still this one
  const label = 'Developing ' + img.name + ' again',
    show = S.cur === img && $('#busy').hidden;
  if (show) hooks.busy(true, label, 0.5);
  try {
    const blob = img.lib ? await libOriginal(img, true) : null;
    if (!still()) return;
    if (!blob) throw new Error('the original is out of reach');
    const dec = await decodeOriginal(blob, SRC_MAX, svgOpts(img));
    if (dec.bmp && dec.bmp.close) dec.bmp.close(); // img.bitmap is the same picture
    if (!still()) return;
    const f = sourceOfDecoded(dec, SRC_MAX);
    if (!f) throw new Error('no float source');
    if (f.w !== img.w || f.h !== img.h) {
      E.freeTex(f.src.tex);
      throw new Error('the original has changed');
    }
    freeDeblock(img);
    freeStripes(img);
    freeImpulse(img);
    freeTone(img);
    E.freeTex(standIn.tex);
    img.src = f.src;
    img.trans = null; // a dehaze map made meanwhile is the stand-in's
    if (S.cur === img) {
      state.snapKey = '';
      invalidate(0);
      queueThumb(img);
      syncAll();
    }
  } catch (e) {
    console.warn('float source of ' + img.name, e);
    if (still()) hooks.toast('The graphics context was lost, and ' + img.name + ' could not be developed again: it is at 8 bits until you open it again', 6000);
  } finally {
    if (show && $('#busy-t').textContent === label) hooks.busy(false);
  }
}
