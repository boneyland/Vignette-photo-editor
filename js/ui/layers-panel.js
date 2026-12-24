// Image, text and shape layers: adding, masks, presets, the Layers panel and the layer box on the photo (docs/es-modules-migration.md, step 3.4).
import { clamp, $, el, icon, sub } from '../core/util.js';
import { MAXM, MASK_RES } from '../core/constants.js';
import { S, state, curPhoto } from '../core/state.js';
import { MASK_TYPES, isCut, maskGroupEnd, newMask, subjectMask } from '../core/model.js';
import { skyMask } from '../core/analysis.js';
import { VL } from '../layers.js';
import { E, GL } from '../app/gl.js';
import { coarse, isPhone, viewEl, syncers, syncAll, invalidate, settleAnims, floatReady } from '../app/render.js';
import { commit } from '../app/history.js';
import { uid, dbPut, dbDel } from '../app/library.js';
import { section, seg, slider, ibtn } from './components.js';
import { cutEdge, dropMask, dropTool, setTool, scr2src, src2scr } from './masks.js';
import { refineRaster } from './refine.js';
import { toast, busy } from './toast.js';
import { showMenu } from './menu.js';
import { whyNot } from '../app/formats.js';
import { SAMPLE_ORDER, sampleFile, sampleName, sampleURL } from '../app/photos.js';
import { layerMax, layerSee, layerSource, layerTexes, trimLayerTex, vecEditing } from '../app/layer-tex.js';
import { BACKGROUND, duplicateLayer, inHand, layerMaskHead, layersFull, maskNameOf, photoLook, selLayer, textName } from '../app/layer-stack.js';
import { addingLayers } from '../app/layer-blobs.js';
import { groupHead, liftHead, liftRecipe, liftSelection, watchGroup } from '../app/lift.js';
import { buildLayerList, pickLayer, pickMask, startRename, stepRow, syncLayerList } from './layer-list.js';
import { liftRegion } from './selection.js';
import { hooks } from '../core/hooks.js';
const layerName = n =>
  String(n || 'Layer')
    .replace(/\.[a-z0-9]+$/i, '')
    .slice(0, 60) || 'Layer';
// room for another layer on the open photo, or say why not
function layerRoom(image) {
  const full = layersFull(image);
  if (full) toast(full);
  return !full;
}
// A picture becomes the top layer, covering the photo; o: { preset, blend, opacity, mask, name, on: the photo it is for, the
// open one by default; piece: { place, still, then } for a piece of the photo itself (selectionToLayer) }. Resolves the layer, or null. When another photo is open by the time the picture is decoded and
// stored, it is dropped: the masks a preset makes need the photo's pixels, which a photo that is not open may not have.
export async function addLayer(file, o) {
  o = o || {};
  if (!GL) {
    toast('Layers need WebGL2, which this browser does not have');
    return null;
  }
  const I = o.on || S.cur;
  if (!I) return null;
  const name = layerName(o.name || file.name),
    key = 'layer:' + uid();
  const fits = () => {
    if (S.cur === I) return (!o.piece || o.piece.still()) && layerRoom(true);
    toast(name + ' was not added: another photo was opened meanwhile', 4200);
    return false;
  };
  if (!fits()) return null;
  let src = /** @type {any} */ (null),
    stored = false,
    ok = false;
  busy(true, 'Adding ' + name, 0.4);
  addingLayers.add(key); // the clean-up of unused originals leaves it alone until the recipe has it
  try {
    src = await layerSource(file, layerMax(o.piece), !!o.piece);
    if (!fits()) return null;
    stored = true;
    await dbPut('blobs', file, key);
    ok = fits();
    if (!ok) return null;
  } catch (e) {
    console.warn(e);
    toast((src ? 'Could not add ' : 'Could not read ') + (file.name || 'that picture') + whyNot(e), 4200);
    return null;
  } finally {
    busy(false);
    if (!ok) {
      if (src) E.freeTex(src.tex);
      if (stored) await dbDel('blobs', key);
    }
    addingLayers.delete(key);
  }
  layerTexes.set(key, { src, t: performance.now() });
  const L = VL.make({ id: Math.max(0, ...state.P.layers.map(l => l.id)) + 1, src: key, name, w: src.w, h: src.h });
  if (o.piece) {
    // right above the photo, under the other layers: where it came from, so nothing changes until it is moved
    state.P.layers.unshift(Object.assign(L, o.piece.place, photoLook(state.P), { piece: true }));
    o.piece.then();
  } else state.P.layers.push(L);
  S.layerSel = L.id;
  if (o.preset) applyLayerPreset(L, o.preset);
  if (o.blend && VL.BLENDS.some(b => b[0] === o.blend)) L.blend = o.blend;
  if (o.opacity != null && Number.isFinite(+o.opacity)) L.opacity = clamp(+o.opacity, 0, 100);
  if (o.mask) setLayerMask(L, o.mask);
  trimLayerTex();
  syncAll();
  invalidate(0);
  commit(o.label || 'Add layer: ' + L.name + (o.preset ? ' (' + (VL.PRESETS.find(p => p.id === o.preset) || {}).name + ')' : ''));
  if (!hooks.rtabIs('layers') && !isPhone()) hooks.setRightTab('layers');
  else if (o.piece && isPhone()) hooks.setMobileTab('layers');
  else if (S.tool !== 'layer') setTool('layer', true);
  return L;
}
// Copy to layer and Cut to layer: what the group of mask i selects in the photo becomes an image layer in its own place, and
// a cut makes the photo transparent there too (Make transparent), in one step. o: { cut, name, who: the agent, for the
// History, region: the selection (app/selection.js) to take instead of a mask, by: how far to move the layer, on the photo (0..1) }.
// Resolves { layer }, or { why } when there is none, which has been shown as a toast
let lifting = false;
export async function selectionToLayer(i, o = {}) {
  const no = why => {
    toast(why, 3200);
    return { layer: null, why };
  };
  if (!GL) return no('Layers need WebGL2, which this browser does not have');
  const I = S.cur;
  if (!I) return no('Open a photo first');
  if (lifting) return { layer: null, why: 'Another selection is still being copied' }; // a double click
  settleAnims();
  const R = o.region,
    full = () => (R && o.cut ? hooks.noRoomFor(R) : '');
  let { head, why } = R ? { head: -1, why: full() } : liftHead(state.P.masks, i);
  if (why) return no(why);
  if (I.upgrading || !I.src) return no('The photo is still loading: try again in a moment');
  if (!layerRoom(true)) return { layer: null, why: 'this photo already has as many layers as it can carry' };
  const p = liftRecipe(state.P);
  if (R) {
    // only the masks that make the photo transparent matter to the piece, and the selection goes after them
    p.masks = p.masks.filter((_, k) => isCut(p.masks, groupHead(p.masks, k)));
    if (p.masks.length >= MAXM) return no('This photo is erased by ' + MAXM + ' masks: delete one first');
    head = p.masks.push(hooks.regionMask(R)) - 1;
  }
  const live = R ? null : watchGroup(state.P.masks, head),
    m = p.masks[head], // its own copy: the photo's mask can change or go while the piece is made
    name = o.name || m.name + (o.cut ? ' cut' : ' copy');
  // the piece takes the edge that Make transparent would give the photo: a soft Sky or Subject mask carries a rim of what is beside it
  if (!m.cut) {
    m.cut = true;
    cutEdge(m);
  }
  const edge = { feather: m.feather, raster: R || state.P.masks[head].raster === m.raster ? null : m.raster, softFeather: m.softFeather };
  lifting = true;
  busy(true, (o.cut ? 'Cutting ' : 'Copying ') + m.name, 0.2);
  try {
    await floatReady(I);
    const src = I.src,
      got = await liftSelection(I, p, head, () => S.cur === I && I.src === src);
    if (S.cur !== I) return no(name + ' was not added: another photo was opened meanwhile');
    if (I.src !== src) return no('The photo was still loading: try again');
    if (!got) return no(R ? 'There is nothing of the photo in the selection' : 'Nothing is selected: the mask is empty');
    const { place } = got;
    if (o.by) [place.x, place.y] = [clamp(place.x + o.by[0], -1, 2), clamp(place.y + o.by[1], -1, 2)];
    let changed = false;
    const L = await addLayer(new File([got.blob], name + '.png', { type: 'image/png' }), {
      name,
      on: I,
      label: (o.who ? o.who + ': ' : '') + (o.cut ? 'Cut to layer: ' : 'Copy to layer: ') + m.name,
      piece: {
        place,
        still() {
          const gone = full();
          changed = !!o.cut && (live ? !live(state.P.masks) : !!gone);
          if (changed) toast(gone || 'The mask was changed meanwhile: nothing was cut', 3200);
          return !changed;
        },
        then() {
          S.overlay = false; // the red overlay would cover the piece
          if (R && o.cut) hooks.pushRegion(R, { cut: true });
          const at = o.cut && live && live(state.P.masks);
          if (!at) return;
          at.cut = true;
          if (edge.raster) Object.assign(at, edge); // with the feather it had, for when it no longer cuts
        },
      },
    });
    if (!L) return { layer: null, why: changed ? 'the mask was changed meanwhile' : 'the layer could not be added' };
    const said = [
      got.small && 'The original could not be read: the layer was made from the working copy, at ' + I.w + ' × ' + I.h,
      got.uncleaned && 'The salt & pepper or halftone clean-up failed: the layer was made without it',
    ].filter(Boolean);
    if (said.length) toast(said.join('. '), 4200 * said.length);
    return { layer: L, why: '' };
  } catch (e) {
    console.warn('copy to layer', e);
    return no('Could not make the layer');
  } finally {
    lifting = false;
    busy(false);
  }
}
// a text or shape layer on top; o: the layer's own fields (kind, text, shape, colours, x, y, scale, ...) and blend,
// opacity; validated like a stored layer. Returns the layer, or null.
export function addVectorLayer(o, label) {
  if (!GL) {
    toast('Layers need WebGL2, which this browser does not have');
    return null;
  }
  if (!S.cur) return null;
  if (!layerRoom(false)) return null;
  const id = Math.max(0, ...state.P.layers.map(l => l.id)) + 1,
    A = layerAspect();
  const name = o.name || (o.kind === 'text' ? textName(o.text) : (VL.SHAPES.find(x => x[0] === o.shape) || [0, 'Shape'])[1]);
  const L = VL.sanitize([Object.assign({ x: 0.5, y: 0.5 }, o, { id, name })])[0];
  if (!L) return null;
  if (o.kind === 'shape' && o.w == null && o.h == null && L.shape !== 'line') {
    L.w = Math.min(A, 1) * 0.4;
    L.h = L.shape === 'ellipse' ? L.w : Math.min(A, 1) * 0.28;
  }
  if (o.kind === 'shape' && o.w == null && L.shape === 'line') L.w = A * 0.5;
  state.P.layers.push(L);
  S.layerSel = L.id;
  syncAll();
  invalidate(0);
  commit(label || 'Add ' + (L.kind === 'text' ? 'text' : 'shape') + ' layer: ' + L.name);
  if (!hooks.rtabIs('layers') && !isPhone()) hooks.setRightTab('layers');
  else if (S.tool !== 'layer') setTool('layer', true);
  return L;
}
function dropLayerMask(L) {
  const h = layerMaskHead(L);
  if (h >= 0) dropMask(h);
}
const LAYER_MASKS = [
  ['none', 'No mask'],
  ['subject', 'Subject'],
  ['sky', 'Sky'],
  ['brush', 'Brush'],
  ['linear', 'Linear gradient'],
  ['radial', 'Radial gradient'],
  ['lum', 'Luminance range'],
  ['color', 'Colour range'],
];
// give a layer a new mask of one of the mask types (its old one goes); returns the mask, true for none, or null
export function setLayerMask(L, type) {
  type = { luminance: 'lum', colour: 'color' }[type] || type;
  if (type === 'none') {
    dropLayerMask(L);
    return true;
  }
  if (!Object.hasOwn(MASK_TYPES, type)) return null;
  const h = layerMaskHead(L),
    room = MAXM - state.P.masks.length + (h >= 0 ? maskGroupEnd(state.P.masks, h) - h : 0);
  if (room < 1) {
    toast('A photo can carry ' + MAXM + ' masks. Delete one to give this layer a mask.');
    return null;
  }
  let m;
  if (type === 'sky' || type === 'subject') {
    const r = type === 'sky' ? skyMask(S.cur) : subjectMask(S.cur);
    if (r.cover < 0.01) {
      toast(type === 'sky' ? 'No sky found in this photo' : 'No clear subject found in this photo');
      return null;
    }
    let ras = r.raster;
    try {
      ras = refineRaster(S.cur, r.raster, { wide: 0.01 });
    } catch (e) {
      console.warn('refine', e);
    } // edges snapped to the picture, as the Masks panel does
    m = newMask(type, { raster: ras, base: ras });
  } else if (type === 'brush') m = newMask('brush', { raster: new Uint8Array(MASK_RES * MASK_RES) });
  else m = newMask(type);
  if (type === 'radial') m.c = [clamp(L.x, 0.05, 0.95), clamp(L.y, 0.05, 0.95)];
  dropLayerMask(L);
  m.layer = L.id;
  m.name = maskNameOf(L);
  state.P.masks.push(m);
  S.sel = state.P.masks.length - 1;
  return m;
}
export function applyLayerPreset(L, id) {
  const pr = VL.PRESETS.find(p => p.id === id);
  if (!pr) return false;
  L.blend = pr.blend;
  L.opacity = pr.opacity;
  L.exposure = pr.exposure || 0;
  L.contrast = pr.contrast || 0;
  L.saturation = pr.saturation || 0;
  L.on = true;
  if (pr.mask) setLayerMask(L, pr.mask);
  return true;
}
export function removeLayer(L) {
  const i = state.P.layers.indexOf(L);
  if (i < 0) return;
  dropLayerMask(L);
  state.P.layers.splice(i, 1);
  if (S.layerSel === L.id) S.layerSel = null;
}
const layerAspect = () => curPhoto().w / curPhoto().h;
function copyLayer(L) {
  const { layer, why } = duplicateLayer(L);
  if (!layer) return toast(why, 4200);
  pickLayer(layer);
  invalidate(0);
  commit('Duplicate layer: ' + L.name);
}
// the row under it is active next, as in other editors
function deleteLayer(L) {
  const { over, under } = VL.stack(state.P.layers),
    rows = [...over, null, ...under],
    i = rows.indexOf(L),
    next = rows[i + 1] === undefined ? rows[i - 1] : rows[i + 1];
  removeLayer(L);
  S.layerSel = next ? next.id : BACKGROUND;
  syncAll();
  invalidate(0);
  commit('Delete layer: ' + L.name);
}
// the active layer's commands for the palette
export const layerCommands = {
  rename() {
    const L = selLayer();
    if (!L) return;
    if (isPhone()) hooks.setMobileTab('layers');
    else hooks.setRightTab('layers');
    startRename(L.id);
  },
  step(d) {
    const L = selLayer();
    if (L) stepRow(L, d);
  },
  duplicate: () => copyLayer(selLayer()),
  remove: () => deleteLayer(selLayer()),
};
// Add image… and Double exposure…: a file of your own, or one of the sample photos; o: for addLayer()
function addImageMenu(anchor, o) {
  const old = $('#menu'),
    again = old && old._for === anchor;
  if (old) old.remove();
  if (again) return;
  const m = el('div', 'pmenu laymenu');
  m.id = 'menu';
  m._for = anchor;
  m.setAttribute('role', 'menu');
  m.setAttribute('aria-label', anchor.textContent);
  const it = (pic, label, fn) => {
    const b = el('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.append(pic, el('span', null, label));
    b.onclick = () => {
      m.remove();
      fn();
    };
    m.appendChild(b);
    return b;
  };
  it(icon('open'), 'Choose a file…', () => hooks.pickFile(f => addLayer(f, o))).id = 'la-file';
  m.append(el('div', 'msep'), el('div', 'mhead', 'Sample photos'));
  for (const key of SAMPLE_ORDER) {
    const pic = el('img');
    pic.src = sampleURL(key);
    pic.alt = '';
    it(pic, sampleName(key), () => addSampleLayer(key, o)).dataset.sample = key;
  }
  showMenu(m, anchor);
}
async function addSampleLayer(key, o) {
  const on = S.cur; // the photo it is for, should another be opened while the sample loads
  let f;
  try {
    f = await sampleFile(key);
  } catch (e) {
    console.warn(e);
    toast('Could not load the sample photo ' + sampleName(key), 4200);
    return;
  }
  await addLayer(f, { ...o, on });
}
export function buildLayers() {
  const b = section('layers', 'Layers', { home: 'r:layers', plain: true, glOnly: true, keys: ['layers', 'bg'] });
  const ch = (id, label, ic, fn) => {
    const c = el('button', 'chip');
    c.type = 'button';
    c.id = id;
    if (ic) c.appendChild(icon(ic));
    c.appendChild(el('span', null, label));
    c.onclick = fn;
    return c;
  };
  const head = el('div');
  head.id = 'layer-head';
  const top = el('div', 'row');
  top.id = 'layer-foot';
  const add = ch('layer-add', 'Add image…', 'plus', () => addImageMenu(add));
  const dbl = ch('layer-double', 'Double exposure…', 'layers', () => {
    const L = selLayer();
    if (L && !VL.isVec(L)) {
      if (applyLayerPreset(L, 'double')) {
        syncAll();
        invalidate(0);
        commit('Layer preset: Double exposure');
      }
    } else addImageMenu(dbl, { preset: 'double' });
  });
  for (const b of [add, dbl]) {
    b.setAttribute('aria-haspopup', 'menu');
    // a press outside a menu closes it; a press on its own button leaves that to the click
    b.addEventListener('pointerdown', e => {
      const m = $('#menu');
      if (m && m._for === b) e.stopPropagation();
    });
  }
  top.append(
    add,
    ch('layer-add-text', 'Text', 'text', () => {
      const L = addVectorLayer({ kind: 'text', text: S.cur && S.cur.kind === 'demo' ? S.cur.name : 'Your words', scale: 0.08 });
      if (L)
        setTimeout(() => {
          const t = $('#layer-text');
          if (t && !coarse) {
            t.focus();
            t.select();
          }
        }, 60);
    }),
    ch('layer-add-shape', 'Shape', 'shape', () => addVectorLayer({ kind: 'shape', shape: 'rect' })),
    dbl,
  );
  // of the active layer
  const act = (id, ic, tip, fn) => {
    const c = ibtn(ic, tip, () => {
      const L = selLayer();
      if (L) fn(L);
    });
    c.id = id;
    return c;
  };
  const acts = [
    act('layer-add-mask', 'cutout', 'Mask', L => {
      if (layerMaskHead(L) >= 0) return pickMask(L);
      // a mask that shows all of the layer, to paint away from
      const m = setLayerMask(L, 'brush');
      if (!m || m === true) return;
      m.raster.fill(255);
      pickMask(L);
      invalidate(0);
      commit('Add layer mask: ' + L.name);
      hooks.hint(coarse ? 'Turn on Erase and paint to hide parts of the layer.' : 'Hold Alt and paint to hide parts of the layer.', 4200);
    }),
    act('layer-dup', 'copy', 'Duplicate layer', copyLayer),
    act('layer-del', 'trash', 'Delete layer', deleteLayer),
  ];
  const actRow = el('span', 'row lacts');
  actRow.append(...acts);
  top.append(actRow);
  // what is selected on the photo, while something is
  const sel = el('div', 'row');
  sel.id = 'layer-sel';
  const cCopy = ch('layer-sel-copy', 'Copy to layer', 'copy', () => liftRegion(false)),
    cCut = ch('layer-sel-cut', 'Cut to layer', 'layers', () => liftRegion(true));
  cCopy.title = 'Copy the selected part of the photo to a new layer, in the same place  (Ctrl J)';
  cCut.title = 'Move the selected part of the photo to a new layer: the photo becomes transparent there  (Ctrl Shift J)';
  sel.append(el('span', null, 'Selection'), cCopy, cCut);
  b.append(head, ...buildLayerList(), sel, top);
  const ed = el('div');
  ed.id = 'layer-edit';
  b.appendChild(ed);
  b.appendChild(
    el(
      'p',
      'note',
      'Layers sit over the photo, under the frame’s text. Pictures, text and shapes take blend modes, opacity and masks; text and shapes stay sharp at any size and in every export. Drag a layer on the photo to move it, its corners to scale and the round handle to turn it. In the list, drag a layer to reorder it (by its picture on a touch screen), and double-click its name to rename it; under the Background it shows only where the photo is transparent. Unlock the Background to give the photo an eye, an opacity and a tone of its own, and lock it to keep them as they are; Develop still applies to everything. Before shows the photo alone.',
    ),
  );
  const set = (k, inv) => v => {
    const L = inHand();
    if (!L) return;
    L[k] = v;
    invalidate(inv == null ? 0 : inv);
  };
  // ---- text and shape layers: their drawing, editable at any time ----
  const vk = () => {
    const L = selLayer();
    return L && VL.isVec(L) ? L : null;
  };
  // change a vector layer's drawing through the same validation as a stored layer
  const vset = (f, label) => {
    const L = vk();
    if (!L) return;
    const o = Object.assign({ kind: L.kind }, L),
      own = L.kind !== 'text' || L.name !== textName(L.text); // a name it was given stays
    f(o);
    Object.assign(L, VL.vecProps(o, L));
    if (!own) L.name = textName(L.text);
    invalidate(0);
    if (label) {
      syncAll();
      commit(label);
    } else vecEditing(L); // dragged or typed: more may follow
  };
  const ved = el('div');
  ved.id = 'layer-vec';
  ed.appendChild(ved);
  const vrow = (label, c, host) => {
    const r = el('div', 'frow sm');
    r.append(el('span', null, label), c);
    (host || ved).appendChild(r);
    return r;
  };
  const colIn = (id, aria, get, set1, label) => {
    const c = el('input');
    c.type = 'color';
    c.id = id;
    c.className = 'tcol';
    c.setAttribute('aria-label', aria);
    c.oninput = () => set1(c.value);
    c.onchange = () => {
      set1(c.value);
      syncAll();
      commit(label);
    };
    syncers.push(() => {
      const v = get();
      if (v && document.activeElement !== c) c.value = v;
    });
    return c;
  };
  const tsec = el('div');
  ved.appendChild(tsec);
  tsec.appendChild(sub('Text'));
  const tx = el('textarea', 'tin');
  tx.id = 'layer-text';
  tx.rows = 2;
  tx.maxLength = 500;
  tx.setAttribute('aria-label', 'Layer text');
  tx.style.cssText = 'width:100%;resize:vertical;font:inherit;min-height:44px;box-sizing:border-box';
  tx.addEventListener('input', () =>
    vset(o => {
      o.text = tx.value;
    }),
  );
  tx.addEventListener('change', () => {
    syncAll();
    commit('Text edited');
  });
  tx.addEventListener('keydown', e => e.stopPropagation());
  tsec.appendChild(tx);
  const fsel = el('select', 'lsel-s');
  fsel.id = 'layer-font';
  fsel.setAttribute('aria-label', 'Typeface');
  VL.FONTS.forEach(([v, n]) => {
    const o = el('option', null, n);
    o.value = v;
    fsel.appendChild(o);
  });
  fsel.onchange = () =>
    vset(o => {
      o.font = fsel.value;
    }, 'Typeface ' + fsel.selectedOptions[0].textContent);
  vrow('Typeface', fsel, tsec);
  vrow(
    'Colour',
    colIn(
      'layer-color',
      'Text colour',
      () => (vk() && vk().kind === 'text' ? vk().color : null),
      v =>
        vset(o => {
          o.color = v;
        }),
      'Text colour',
    ),
    tsec,
  );
  vrow(
    'Align',
    seg(
      [
        ['left', 'Left'],
        ['center', 'Centre'],
        ['right', 'Right'],
      ],
      () => (vk() ? vk().align : 'center'),
      v =>
        vset(o => {
          o.align = v;
        }, 'Text align ' + v),
    ),
    tsec,
  );
  const vsl = (id, label, min, max, def, step, dec, get, put, host) => {
    const r = slider({
      id,
      label,
      name: label,
      min,
      max,
      def,
      step,
      dec,
      get: () => {
        const L = vk();
        return L ? get(L) : def;
      },
      set: v => vset(o => put(o, v)),
    });
    (host || ved).appendChild(r);
    return r;
  };
  vsl(
    'layer-size',
    'Type size',
    0.5,
    100,
    8,
    0.1,
    1,
    L => +(L.scale * 100).toFixed(1),
    (o, v) => {
      const L = vk();
      if (L) L.scale = v / 100;
    },
    tsec,
  );
  vsl(
    'layer-ls',
    'Letter spacing',
    -10,
    100,
    0,
    1,
    0,
    L => Math.round(L.ls * 100),
    (o, v) => {
      o.ls = v / 100;
    },
    tsec,
  );
  vsl(
    'layer-lh',
    'Line height',
    70,
    300,
    120,
    1,
    0,
    L => Math.round(L.lh * 100),
    (o, v) => {
      o.lh = v / 100;
    },
    tsec,
  );
  vrow(
    'Outline',
    colIn(
      'layer-outline',
      'Outline colour',
      () => (vk() && vk().kind === 'text' ? vk().outline || '#000000' : null),
      v =>
        vset(o => {
          o.outline = v;
          if (!o.outlineW) o.outlineW = 6;
        }),
      'Text outline colour',
    ),
    tsec,
  );
  vsl(
    'layer-outline-w',
    'Outline width',
    0,
    30,
    0,
    0.5,
    1,
    L => (L.outline ? L.outlineW : 0),
    (o, v) => {
      o.outlineW = v;
      if (v > 0 && !o.outline) o.outline = '#000000';
      if (!v) o.outline = '';
    },
    tsec,
  );
  const ssec = el('div');
  ved.appendChild(ssec);
  ssec.appendChild(sub('Shape'));
  vrow(
    'Shape',
    seg(
      VL.SHAPES,
      () => (vk() ? vk().shape : 'rect'),
      v =>
        vset(o => {
          const L = vk();
          if (v === 'line' && L.shape !== 'line') {
            o.w = Math.max(L.w, L.h);
            if (!o.stroke) o.stroke = o.fill || '#ffffff';
            if (o.strokeW < 0.3) o.strokeW = 0.6;
          } else if (v !== 'line' && L.shape === 'line') {
            o.h = o.w * 0.6;
          }
          o.shape = v;
        }, 'Shape: ' + v),
    ),
    ssec,
  );
  const onOff = (id, aria, k, def, label) => {
    const c = el('input');
    c.type = 'checkbox';
    c.id = id;
    c.setAttribute('aria-label', aria);
    c.onchange = () =>
      vset(
        o => {
          o[k] = c.checked ? vk()['_' + k] || def : '';
          if (!c.checked) vk()['_' + k] = vk()[k];
        },
        label + (c.checked ? ' on' : ' off'),
      );
    syncers.push(() => {
      const L = vk();
      c.checked = !!(L && L[k]);
    });
    return c;
  };
  const fillRow = el('span', 'row');
  fillRow.style.gap = '6px';
  fillRow.append(
    onOff('layer-fill-on', 'Fill', 'fill', '#ffffff', 'Fill'),
    colIn(
      'layer-fill',
      'Fill colour',
      () => (vk() && vk().kind === 'shape' ? vk().fill || vk()._fill || '#ffffff' : null),
      v =>
        vset(o => {
          o.fill = v;
        }),
      'Fill colour',
    ),
  );
  const fillR = vrow('Fill', fillRow, ssec);
  const strRow = el('span', 'row');
  strRow.style.gap = '6px';
  strRow.append(
    onOff('layer-stroke-on', 'Stroke', 'stroke', '#000000', 'Stroke'),
    colIn(
      'layer-stroke',
      'Stroke colour',
      () => (vk() && vk().kind === 'shape' ? vk().stroke || vk()._stroke || '#000000' : null),
      v =>
        vset(o => {
          o.stroke = v;
        }),
      'Stroke colour',
    ),
  );
  vrow('Stroke', strRow, ssec);
  vsl(
    'layer-stroke-w',
    'Stroke width',
    0,
    20,
    1,
    0.1,
    1,
    L => L.strokeW,
    (o, v) => {
      o.strokeW = v;
    },
    ssec,
  );
  const rad = vsl(
    'layer-radius',
    'Corner radius',
    0,
    50,
    0,
    1,
    0,
    L => L.radius,
    (o, v) => {
      o.radius = v;
    },
    ssec,
  );
  const sw = vsl(
    'layer-w',
    'Width',
    0.5,
    400,
    40,
    0.5,
    1,
    L => +(L.w * 100).toFixed(1),
    (o, v) => {
      o.w = v / 100;
    },
    ssec,
  );
  const sh = vsl(
    'layer-h',
    'Height',
    0.5,
    400,
    30,
    0.5,
    1,
    L => +(L.h * 100).toFixed(1),
    (o, v) => {
      o.h = v / 100;
    },
    ssec,
  );
  syncers.push(() => {
    const L = vk();
    ved.hidden = !L;
    if (!L) return;
    tsec.hidden = L.kind !== 'text';
    ssec.hidden = L.kind !== 'shape';
    if (L.kind === 'text') {
      if (document.activeElement !== tx) tx.value = L.text;
      fsel.value = L.font;
    } else {
      const line = L.shape === 'line';
      fillR.hidden = line;
      rad.hidden = L.shape !== 'rect';
      sh.hidden = line;
      sw.querySelector('label').textContent = line ? 'Length' : 'Width';
    }
  });
  const lsl = (k, label, min, max, def, step, dec) =>
    slider({
      id: 'layer-' + k,
      label,
      get name() {
        return (selLayer() ? 'Layer ' : 'Background ') + label.toLowerCase();
      },
      min,
      max,
      def,
      step,
      dec,
      get: () => (selLayer() || state.P.bg || { [k]: def })[k], // a locked Background's too: they show, and cannot be moved
      set: set(k),
    });
  const row = (label, c) => {
    const r = el('div', 'frow sm');
    r.append(el('span', null, label), c);
    ed.appendChild(r);
    return r;
  };
  const bl = el('select', 'lsel-s');
  bl.id = 'layer-blend';
  bl.setAttribute('aria-label', 'Blend mode');
  VL.BLENDS.forEach(([v, n]) => {
    const o = el('option', null, n);
    o.value = v;
    bl.appendChild(o);
  });
  bl.onchange = () => {
    const L = selLayer();
    if (!L) return;
    L.blend = bl.value;
    syncAll();
    invalidate(0);
    commit('Layer blend: ' + bl.selectedOptions[0].textContent);
  };
  const blr = el('div', 'frow sm');
  blr.append(el('span', null, 'Blend'), bl);
  head.append(blr, lsl('opacity', 'Opacity', 0, 100, 100));
  const plSub = sub('Placement');
  ed.appendChild(plSub);
  const scl = slider({
    id: 'layer-scale',
    label: 'Scale',
    name: 'Layer scale',
    min: 1, // for a piece of the photo; other layers stop at 5 (VL.scaleRange)
    max: 400,
    def: 100,
    get: () => (selLayer() ? Math.round(selLayer().scale * 100) : 100),
    set: v => {
      const L = selLayer();
      if (L) {
        const r = VL.scaleRange(L);
        L.scale = clamp(v / 100, r[0], r[1]);
        invalidate(0);
      }
    },
  });
  ed.appendChild(scl);
  ed.appendChild(lsl('rot', 'Rotation', -180, 180, 0, 0.5, 1));
  const pr = el('div', 'row');
  pr.style.cssText = 'flex-wrap:wrap;gap:6px;margin:6px 0';
  const place = (label, f) => {
    const L = selLayer();
    if (!L) return;
    f(L);
    syncAll();
    invalidate(0);
    commit('Layer: ' + label);
  };
  const cFill = ch('layer-fill', 'Fill', 'fit', () =>
    place('fill', L => {
      L.scale = 1;
      L.x = 0.5;
      L.y = 0.5;
      L.rot = 0;
    }),
  );
  pr.append(
    cFill,
    ch('layer-fit', 'Fit inside', 'one', () =>
      place('fit inside', L => {
        const A = layerAspect(),
          see = layerSee(L);
        L.scale = VL.fitScale(L, A, see);
        L.x = 0.5;
        L.y = 0.5;
        L.rot = 0;
        const c = VL.middle(L, A, see); // a piece is seldom in the middle of its picture
        L.x += 0.5 - c[0];
        L.y += 0.5 - c[1];
      }),
    ),
    ch('layer-flip', 'Flip horizontal', 'fliph', () =>
      place('flip horizontal', L => {
        L.flipH = !L.flipH;
      }),
    ),
    ch('layer-flipv', 'Flip vertical', 'flipv', () =>
      place('flip vertical', L => {
        L.flipV = !L.flipV;
      }),
    ),
  );
  ed.appendChild(pr);
  const tone = el('div');
  tone.id = 'layer-tone';
  const toneSub = sub('Tone of the layer');
  tone.appendChild(toneSub);
  tone.appendChild(lsl('exposure', 'Exposure', -3, 3, 0, 0.01, 2));
  tone.appendChild(lsl('contrast', 'Contrast', -100, 100, 0));
  tone.appendChild(lsl('saturation', 'Saturation', -100, 100, 0));
  ed.appendChild(tone);
  ed.appendChild(sub('Mask'));
  const mk = el('select', 'lsel-s');
  mk.id = 'layer-mask';
  mk.setAttribute('aria-label', 'Layer mask');
  LAYER_MASKS.forEach(([v, n]) => {
    const o = el('option', null, n);
    o.value = v;
    mk.appendChild(o);
  });
  const drawn = el('option', null, MASK_TYPES.area); // shown for a layer that has one, not offered: it is drawn on the photo
  drawn.value = 'area';
  drawn.hidden = drawn.disabled = true;
  mk.appendChild(drawn);
  mk.onchange = () => {
    const L = selLayer();
    if (!L) return;
    const m = setLayerMask(L, mk.value);
    if (!m) {
      syncAll();
      return;
    }
    S.overlay = mk.value !== 'none';
    syncAll();
    invalidate(0);
    commit(mk.value === 'none' ? 'Layer mask removed' : 'Layer mask: ' + mk.selectedOptions[0].textContent);
    if (mk.value === 'brush') {
      pickMask(L);
      hooks.hint('Paint where the layer should show. Alt erases.', 4200);
    }
  };
  row('Shape', mk);
  const mr = el('div', 'row');
  mr.style.cssText = 'flex-wrap:wrap;gap:6px;margin:6px 0';
  const lmask = () => {
    const L = selLayer(),
      h = L ? layerMaskHead(L) : -1;
    return h >= 0 ? state.P.masks[h] : null;
  };
  const cInv = ch('layer-mask-invert', 'Invert', 'invert', () => {
    const m = lmask();
    if (!m) return;
    m.invert = !m.invert;
    syncAll();
    invalidate(0);
    commit('Layer mask ' + (m.invert ? 'inverted' : 'not inverted'));
  });
  const cPaint = ch('layer-mask-paint', 'Paint', 'brush', () => {
    const L = selLayer();
    if (!L || !lmask()) return;
    if (S.tool === 'brush') pickLayer(L);
    else pickMask(L);
  });
  const cEdit = ch('layer-mask-edit', 'Edit in Masks', 'overlay', () => {
    const m = lmask();
    if (!m) return;
    S.sel = state.P.masks.indexOf(m);
    S.overlay = true;
    if (isPhone()) hooks.setMobileTab('masks');
    else hooks.setRightTab('masks');
    syncAll();
    invalidate(1);
  });
  mr.append(cInv, cPaint, cEdit);
  ed.appendChild(mr);
  const psSub = sub('Presets');
  ed.appendChild(psSub);
  const ps = el('div', 'row');
  ps.style.cssText = 'flex-wrap:wrap;gap:6px';
  for (const p of VL.PRESETS) {
    const c = ch('layer-preset-' + p.id, p.name, null, () => {
      const L = selLayer();
      if (L && applyLayerPreset(L, p.id)) {
        syncAll();
        invalidate(0);
        commit('Layer preset: ' + p.name);
      }
    });
    c.title = p.tip;
    ps.appendChild(c);
  }
  ed.appendChild(ps);
  function sync() {
    syncLayerList();
    const sl = selLayer(),
      own = inHand(); // the Background has an opacity and a tone, and nothing else of a layer
    // not `inert`, which the dialogs' focus trap puts on and takes off
    for (const part of [head, tone]) {
      for (const c of part.querySelectorAll('input')) c.disabled = !own;
      for (const tr of /** @type {NodeListOf<HTMLElement>} */ (part.querySelectorAll('.tr'))) {
        tr.tabIndex = own ? 0 : -1;
        tr.setAttribute('aria-disabled', String(!own));
      }
      part.classList.toggle('off', !own);
    }
    bl.disabled = !sl;
    blr.classList.toggle('off', !sl);
    sel.hidden = !S.region;
    for (const c of acts) c.disabled = !sl;
    bl.value = sl ? sl.blend : 'normal';
    ed.hidden = !own && !state.P.bg;
    for (const c of ed.children) /** @type {HTMLElement} */ (c).hidden = !sl && c !== tone;
    /** @type {HTMLElement} */ (toneSub.firstChild).textContent = 'Tone of the ' + (sl ? 'layer' : 'photo');
    if (!sl) return;
    const vec = VL.isVec(sl);
    scl.hidden = vec && sl.kind === 'text';
    cFill.hidden = tone.hidden = psSub.hidden = ps.hidden = vec;
    const m = lmask();
    mk.value = m ? m.type : 'none';
    cInv.hidden = cEdit.hidden = !m;
    cPaint.hidden = !m || m.type !== 'brush';
    cInv.classList.toggle('on', !!(m && m.invert));
    cPaint.classList.toggle('on', S.tool === 'brush');
  }
  // with no layer to move (it was deleted or undone, or the Background is active) the layer tool would only pan the photo
  syncers.push(() => {
    if (S.tool === 'layer' && !selLayer()) dropTool();
  });
  syncers.unshift(sync);
}
// ---- on the photo: the selected layer's box, dragged to move, scaled from a corner, turned from the round handle ----
// round what shows of a piece of the photo (layerSee), and round the whole of any other layer
function layerBox(L) {
  const A = layerAspect(),
    [u0, v0, u1, v1] = layerSee(L) || [0, 0, 1, 1],
    [l, r] = L.flipH ? [u1, u0] : [u0, u1],
    [t, b] = L.flipV ? [v1, v0] : [v0, v1],
    at = (u, v) => src2scr(VL.toSrc(L, A, u, v));
  const ctr = src2scr(VL.middle(L, A, layerSee(L))),
    tm = at((u0 + u1) / 2, t),
    d = [tm[0] - ctr[0], tm[1] - ctr[1]],
    n = Math.hypot(d[0], d[1]) || 1;
  return { c: [at(l, t), at(r, t), at(r, b), at(l, b)], ctr, tm, rh: [tm[0] + (d[0] / n) * 26, tm[1] + (d[1] / n) * 26] };
}
// what a drag from here would do: turn, scale (from the corner i) or move the layer; null outside the box
/** @returns {{ h: 'rot' | 'scale' | 'move', i: number } | null} */
function gripAt(bx, x, y) {
  const R = coarse ? 22 : 11,
    far = bx.c.map(p => Math.hypot(p[0] - x, p[1] - y)),
    i = far.indexOf(Math.min(...far));
  if (Math.hypot(bx.rh[0] - x, bx.rh[1] - y) < R) return { h: 'rot', i: -1 };
  if (far[i] < R) return { h: 'scale', i };
  let inside = false;
  for (let k = 0, j = 3; k < 4; j = k++) {
    const a = bx.c[k],
      b = bx.c[j];
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside ? { h: 'move', i: -1 } : null;
}
export function layerDown(x, y) {
  const L = selLayer();
  if (!L || !L.on) return null;
  const bx = layerBox(L),
    grip = gripAt(bx, x, y),
    s0 = scr2src(x, y),
    A = layerAspect(),
    mid = VL.middle(L, A, layerSee(L)); // stays in place while the layer is scaled or turned
  if (!grip) return null;
  return {
    kind: 'layer',
    ...grip,
    L,
    l0: { x: L.x, y: L.y, scale: L.scale, rot: L.rot },
    s0,
    mid,
    ctr: bx.ctr,
    a0: Math.atan2(y - bx.ctr[1], x - bx.ctr[0]),
    d0: Math.hypot((s0[0] - mid[0]) * A, s0[1] - mid[1]),
  };
}
export function layerMove(g, x, y, e) {
  const L = g.L,
    s = scr2src(x, y),
    A = layerAspect();
  g.moved = true;
  if (g.h === 'move') {
    L.x = clamp(g.l0.x + s[0] - g.s0[0], -1, 2);
    L.y = clamp(g.l0.y + s[1] - g.s0[1], -1, 2);
  } else {
    if (g.h === 'scale') {
      const r = VL.scaleRange(L);
      L.scale = clamp((g.l0.scale * Math.hypot((s[0] - g.mid[0]) * A, s[1] - g.mid[1])) / Math.max(1e-4, g.d0), r[0], r[1]);
    } else {
      let r = g.l0.rot + ((Math.atan2(y - g.ctr[1], x - g.ctr[0]) - g.a0) * 180) / Math.PI;
      r = ((r + 540) % 360) - 180;
      if (e && e.shiftKey) r = Math.round(r / 15) * 15;
      L.rot = Math.round(r * 10) / 10;
    }
    const see = layerSee(L);
    if (see) {
      const c = VL.middle(L, A, see);
      L.x = clamp(L.x + g.mid[0] - c[0], -1, 2);
      L.y = clamp(L.y + g.mid[1] - c[1], -1, 2);
    }
  }
  syncAll();
  invalidate(0);
}
// the cursor for a corner: the way it is dragged, from the middle of the box out
const SCALE_CURSORS = ['ew', 'nwse', 'ns', 'nesw'];
// mouse: where it is over the photo, or null; g: the drag of the layer under way, if any
export function drawLayerBox(x, mouse, g) {
  const L = selLayer(),
    bx = L && L.on && S.cur ? layerBox(L) : null,
    grip = bx && (g || (mouse && gripAt(bx, mouse[0], mouse[1])));
  let cursor = grip ? grip.h : '';
  if (bx && grip && grip.h === 'scale') {
    const p = bx.c[grip.i];
    cursor = SCALE_CURSORS[(Math.round(Math.atan2(p[1] - bx.ctr[1], p[0] - bx.ctr[0]) / (Math.PI / 4)) + 4) % 4];
  }
  if (viewEl.dataset.grip !== cursor) viewEl.dataset.grip = cursor;
  if (!bx) return;
  for (const [col, lw] of [
    ['rgba(0,0,0,.55)', 3],
    ['#fff', 1],
  ]) {
    x.strokeStyle = col;
    x.lineWidth = lw;
    x.beginPath();
    bx.c.forEach((p, i) => (i ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1])));
    x.closePath();
    x.moveTo(bx.tm[0], bx.tm[1]);
    x.lineTo(bx.rh[0], bx.rh[1]);
    x.stroke();
  }
  // the handles; the one under the mouse is larger, in a ring
  const handle = (hot, path) => {
    if (hot) {
      x.fillStyle = 'rgba(255,255,255,.35)';
      path(5);
      x.fill();
    }
    x.fillStyle = '#fff';
    x.strokeStyle = 'rgba(0,0,0,.7)';
    x.lineWidth = 1.5;
    path(hot ? 1.5 : 0);
    x.fill();
    x.stroke();
  };
  bx.c.forEach((p, i) =>
    handle(!!grip && grip.h === 'scale' && grip.i === i, more => {
      const r = 4.5 + more;
      x.beginPath();
      x.rect(p[0] - r, p[1] - r, 2 * r, 2 * r);
    }),
  );
  handle(!!grip && grip.h === 'rot', more => {
    x.beginPath();
    x.arc(bx.rh[0], bx.rh[1], 5.5 + more, 0, 7);
  });
  x.lineWidth = 1;
}
