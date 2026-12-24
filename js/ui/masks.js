// Masks, the crop and geometry panel, the viewport coordinates and the brush (docs/es-modules-migration.md, step 3.3).
import { clamp, $, el, icon, sub } from '../core/util.js';
import { MAXM, MASK_RES } from '../core/constants.js';
import { S, state, curPhoto } from '../core/state.js';
import {
  ASPECTS,
  DEF,
  MASK_ADJ,
  NAMES,
  aspectValue,
  cropInside,
  fitCrop,
  frameSize,
  freeName,
  geoMatrix,
  m3ap,
  m3inv,
  newMask,
  removeMask,
  subjectMask,
  SCENERY,
  turnGeo,
  flipGeo,
} from '../core/model.js';
import { skyMask } from '../core/analysis.js';
import { GL } from '../app/gl.js';
import {
  appEl,
  viewEl,
  coarse,
  DPR,
  cropMode,
  viewRect,
  viewSize,
  fitZoom,
  clampPan,
  syncDab,
  syncers,
  syncAll,
  invalidate,
  schedule,
  showOverlayNow,
} from '../app/render.js';
import { commit } from '../app/history.js';
import { repainted } from '../app/mask-px.js';
import { section, seg, slider, ibtn } from './components.js';
import { toast } from './toast.js';
import { isResting } from '../app/selection.js';
import { hooks } from '../core/hooks.js';
// ============================================================================
// Masks, geometry, the viewport tools and the overlay drawn on top of the photo
// ============================================================================
// delete mask i of the open photo (a group's first mask takes the group with it); returns how many went. The caller redraws and commits
export function dropMask(i) {
  const n = state.P.masks.length;
  S.sel = removeMask(state.P.masks, i, S.sel);
  state.uploaded = [];
  return n - state.P.masks.length;
}
export const selMask = () => (S.sel >= 0 ? state.P.masks[S.sel] : null);
// with something selected, a key held when the drag starts adds to it or takes from it
const addHint = first => (coarse ? 'Add and Subtract are in the bar.' : S.region ? 'Shift adds to the selection, Alt subtracts from it.' : first);
const selectHint = kept => 'Drag to select. ' + addHint('Shift keeps it ' + kept + ', Alt draws from the centre.');
const TOOL_HINT = {
  crop: 'Drag the corners to crop. Use the sliders to straighten.',
  wb: 'Click something that should be neutral grey',
  pick: 'Click the colour you want to select',
  brush: coarse ? 'Paint with one finger, pinch to zoom' : 'Paint the area to adjust. [ and ] change the size, Alt erases.',
  linear: 'Drag to place the gradient',
  radial: 'Drag to draw the ellipse',
  heal: coarse
    ? 'Tap a spot to heal it. Drag a spot or its dashed source to move it; tap a spot to remove it.'
    : 'Click a spot to heal it. Drag a spot or its dashed source to move it; click a spot to remove it. Clone copies without blending.',
  target: 'Drag on the photo. Tone: up and down for light, sideways for warmth. Colour: sideways for hue, up and down for saturation.',
  paint: 'Paint light or shadow onto the photo. A pen’s pressure sets the strength.',
  frame: 'Drag text to move it',
  layer: 'Drag the layer to move it, a corner to scale it, the round handle to turn it (Shift snaps)',
  object: 'Tap an object to select it: the selection grows out to its edges',
  rect: () => selectHint('square'),
  ellipse: () => selectHint('round'),
  lasso: () => 'Draw around what to select. ' + addHint(''),
};
// The tool that others go back to when they are done: Rectangle, until Pan or another selection tool is picked in Pro
let resting = 'rect';
export const restTool = () => (GL && appEl.dataset.mode === 'pro' && !S.cull ? resting : 'view');
// done with a tool; one that is resting already stays
export function dropTool() {
  if (S.tool === restTool()) return;
  setTool(restTool(), true);
  hooks.hint(null);
}
// a tool's button or key: again, it puts the tool down
export function toggleTool(t) {
  if (S.tool !== t) setTool(t);
  else if (!isResting(t)) dropTool();
}
// passing: the switch is not the person's choice of tool, so the one that others go back to stays
export function setTool(t, quiet, passing) {
  if (!passing && isResting(t) && GL && appEl.dataset.mode === 'pro' && !S.cull) resting = t;
  if (S.tool === t) return;
  const prev = S.tool;
  if (!GL && t !== 'view' && t !== 'crop' && t !== 'wb' && t !== 'frame') {
    if (!quiet) toast('This tool needs WebGL2, which this browser does not have');
    if (S.tool !== 'view') t = 'view';
    else return;
  }
  hooks.endIntro();
  S.tool = t;
  if (t === 'layer') S.layerMask = null; // the layer is in hand again, not its mask
  appEl.dataset.tool = t;
  if (t === 'crop' || prev === 'crop') {
    S.zoom = null;
    S.pan = [0, 0];
  }
  if (t === 'crop') hooks.cropTab(true);
  else if (prev === 'crop') hooks.cropTab(false);
  if (t === 'brush') {
    const m = selMask();
    if (!m || m.type !== 'brush') {
      const i = state.P.masks.findIndex(x => x.type === 'brush');
      if (i >= 0) S.sel = i;
      else if (!addMask('brush', true)) {
        S.tool = restTool();
        appEl.dataset.tool = S.tool;
      }
    }
  }
  if ((t === 'linear' || t === 'radial') && !(selMask() && selMask().type === t)) {
    const i = state.P.masks.findIndex(x => x.type === t);
    if (i >= 0) S.sel = i;
    else if (!addMask(t, true)) {
      S.tool = restTool();
      appEl.dataset.tool = S.tool;
    }
  }
  if (!quiet) {
    const tip = S.tool !== 'view' && TOOL_HINT[S.tool];
    if (tip) hooks.hint(typeof tip === 'function' ? tip().trim() : tip, 4200);
    else hooks.hint(null);
  }
  // only tools that change what is rendered (crop shows the whole frame, mask tools show the overlay) re-run the pipeline; a plain switch only redraws
  const re = t2 => /^(crop|brush|linear|radial|heal|pick|color|lum|subject|sky)$/.test(t2);
  buildToolbar2();
  syncAll();
  if (re(t) || re(prev)) invalidate(0);
  else schedule();
}
export function buildToolbar2() {
  const tb = $('#toolbar2');
  tb.textContent = '';
  tb.dataset.k = '';
  tb.hidden = false;
  if (hooks.selBar()) return;
  tb.hidden = appEl.dataset.mode === 'simple' || !(S.tool === 'brush' || S.tool === 'target' || S.tool === 'paint');
  if (tb.hidden) return;
  if (S.tool === 'target' || S.tool === 'paint') {
    const done = el('button', 'btn ln', 'Done');
    done.type = 'button';
    done.onclick = dropTool;
    if (S.tool === 'target')
      tb.append(
        seg(
          [
            ['lum', 'Tone'],
            ['color', 'Colour'],
            ['curve', 'Curve'],
          ],
          () => S.targetMode,
          v => {
            S.targetMode = v;
            syncAll();
          },
        ),
        done,
      );
    else {
      const er = el('button', 'ib');
      er.type = 'button';
      er.appendChild(icon('erase'));
      er.title = 'Erase';
      er.onclick = () => {
        S.paint.erase = !S.paint.erase;
        er.classList.toggle('on', S.paint.erase);
      };
      er.classList.toggle('on', !!S.paint.erase);
      const sz = slider({
          id: 'tb-psize',
          label: 'Size',
          min: 2,
          max: 40,
          def: -1,
          get: () => S.paint.size,
          set: v => {
            S.paint.size = v;
            schedule();
          },
        }),
        fl = slider({
          id: 'tb-pflow',
          label: 'Strength',
          min: 5,
          max: 100,
          def: -1,
          get: () => S.paint.flow,
          set: v => {
            S.paint.flow = v;
          },
        });
      tb.append(
        seg(
          [
            ['light', 'Light'],
            ['shadow', 'Shadow'],
          ],
          () => S.paint.mode,
          v => {
            S.paint.mode = v;
          },
        ),
        sz,
        fl,
        er,
        done,
      );
      sz.sync();
      fl.sync();
    }
    return;
  }
  const mk = (k, label, min, max) =>
    slider({
      id: 'tb-' + k,
      label,
      min,
      max,
      def: -1,
      get: () => S.brush[k],
      set: v => {
        S.brush[k] = v;
        schedule();
      },
    });
  const er = el('button', 'ib');
  er.type = 'button';
  er.appendChild(icon('erase'));
  er.title = 'Erase';
  er.setAttribute('aria-label', 'Erase');
  er.onclick = () => {
    S.brush.erase = !S.brush.erase;
    er.classList.toggle('on', S.brush.erase);
  };
  er.classList.toggle('on', S.brush.erase);
  const done = el('button', 'btn ln', 'Done');
  done.type = 'button';
  done.onclick = dropTool;
  tb.append(mk('size', 'Size', 1, 60), mk('feather', 'Feather', 0, 100), mk('flow', 'Flow', 5, 100), er, done);
  tb.querySelectorAll('.sl').forEach(s => s.sync());
}

// ---- masks panel -----------------------------------------------------------------------
export function addMask(type, quiet) {
  if (state.P.masks.length >= MAXM) {
    toast('A photo can carry ' + MAXM + ' masks. Delete one to add another.');
    return null;
  }
  let m;
  if (type === 'sky' || type === 'subject') {
    const r = type === 'sky' ? skyMask(S.cur) : subjectMask(S.cur);
    if (r.cover < 0.01) {
      toast(type === 'sky' ? 'No sky found in this photo' : 'No clear subject found in this photo');
      return null;
    }
    m = newMask(type, { raster: r.raster });
    const wide = type === 'subject' && 'scenery' in r && r.scenery;
    toast(
      (type === 'sky' ? 'Sky' : 'Subject') + ' mask covers ' + Math.round(r.cover * 100) + '% of the frame' + (wide ? '. ' + SCENERY : ''),
      wide ? 4200 : undefined,
    );
  } else if (type === 'brush') m = newMask('brush', { raster: new Uint8Array(MASK_RES * MASK_RES) });
  else m = newMask(type);
  m.name = freeName(state.P.masks, m.name);
  state.P.masks.push(m);
  S.sel = state.P.masks.length - 1;
  S.overlay = true;
  if (!quiet) {
    if (type === 'brush') setTool('brush');
    else if (type === 'linear' || type === 'radial') setTool(type);
    else if (type === 'color') setTool('pick');
    else dropTool();
  }
  syncAll();
  invalidate(1);
  commit('Add mask: ' + m.name);
  return m;
}
// a Sky or Subject mask worked out again from the photo. Its soft edge suits an adjustment, but as the edge of a cutout
// it leaves a glow of the old background: with no feather, a mask that makes the photo transparent follows the picture's own edge
function autoRaster(m, img = S.cur) {
  const r = m.type === 'sky' ? skyMask(img, { feather: m.feather }) : subjectMask(img, { feather: m.feather });
  if (r.cover >= 0.01 && m.cut && !m.feather) r.raster = hooks.refineRaster(img, r.raster);
  return r;
}
/** @type {WeakMap<object, Map<string, Uint8Array | null>>} by the pixels it was found in (img.proxy), so an undo finds the same mask at once */
const refound = new WeakMap();
// A share link, a sidecar and a sample photo's saved edits carry Sky and Subject masks without their pixels (recipeDiff): each such mask
// of these recipes is found again in the photo. One that is not found stays without, and selects nothing.
// Tells whether any was found
export function fillAutoMasks(img, recipes) {
  if (!GL || !img || !img.src || !img.proxy) return false;
  let any = false;
  for (const P of recipes)
    for (const m of P.masks) {
      if (!(m.type === 'sky' || m.type === 'subject') || m.raster) continue;
      const had = refound.get(img.proxy) || new Map(),
        key = [m.type, m.feather, !!m.cut].join();
      refound.set(img.proxy, had);
      if (!had.has(key)) {
        const r = autoRaster(m, img);
        had.set(key, r.cover < 0.01 ? null : r.raster);
      }
      const raster = had.get(key);
      if (!raster) continue;
      m.raster = raster;
      any = true;
    }
  return any;
}
// a mask that has just been made to cut: a Sky or Subject one still at the default feather loses it, and follows the edge.
// One whose edge was refined or shifted by hand is left as it is
export function cutEdge(m) {
  if (!(m.type === 'sky' || m.type === 'subject') || !m.raster || m.refined || m.base || (m.feather && m.feather !== 15)) return;
  const was = m.feather;
  m.feather = 0;
  const r = autoRaster(m);
  if (r.cover < 0.01)
    m.feather = was; // not found again: the mask stays as it was
  else {
    m.raster = r.raster;
    m.softFeather = was; // for uncutEdge()
  }
}
// the mask no longer cuts: the soft edge cutEdge() took away comes back, unless the edge was changed by hand since
export function uncutEdge(m) {
  const was = m.softFeather;
  delete m.softFeather;
  if (was == null || m.feather || m.refined || m.base) return;
  m.feather = was;
  const r = autoRaster(m);
  if (r.cover < 0.01) m.feather = 0;
  else m.raster = r.raster;
}
// erase the photo to transparency where the mask's group selects it, or bring it back
export function setCut(m, on) {
  if (on) {
    m.cut = true;
    cutEdge(m);
    S.overlay = false; // the red overlay would cover what was just made transparent
  } else {
    delete m.cut;
    uncutEdge(m);
  }
  syncAll();
  invalidate(0);
  commit(m.name + (on ? ' made transparent' : ' no longer transparent'));
}
export function buildMasks() {
  const b = section('masks', 'Masks', { home: 'r:masks', plain: true, glOnly: true });
  const add = el('div', 'madd');
  [
    ['brush', 'brush', 'Brush'],
    ['linear', 'linear', 'Linear'],
    ['radial', 'radial', 'Radial'],
    ['sky', 'sky', 'Sky'],
    ['subject', 'subject', 'Subject'],
    ['lum', 'lum', 'Luminance'],
    ['color', 'color', 'Colour'],
  ].forEach(([t, ic, name]) => {
    const bt = el('button');
    bt.type = 'button';
    bt.dataset.add = t;
    bt.append(icon(ic), el('span', null, name));
    bt.onclick = () => addMask(t);
    add.appendChild(bt);
  });
  {
    const bt = el('button');
    bt.type = 'button';
    bt.dataset.add = 'skin';
    bt.append(icon('subject'), el('span', null, 'Skin'));
    bt.title = 'Skin tones, edges refined';
    bt.onclick = () => hooks.addDetected('skin');
    add.appendChild(bt);
  }
  {
    const bt = el('button');
    bt.type = 'button';
    bt.dataset.add = 'object';
    bt.append(icon('target'), el('span', null, 'Object'));
    bt.title = 'Tap an object in the photo to select it';
    bt.onclick = () => toggleTool('object');
    add.appendChild(bt);
    syncers.push(() => bt.classList.toggle('on', S.tool === 'object'));
  }
  {
    const bt = el('button');
    bt.type = 'button';
    bt.dataset.add = 'blurbg';
    bt.append(icon('radial'), el('span', null, 'Blur backgr.'));
    bt.title = 'Lens blur behind the subject';
    bt.onclick = hooks.blurBackground;
    add.appendChild(bt);
  }
  b.appendChild(add);
  {
    const dr = el('div', 'descr');
    dr.dataset.claude = '1';
    dr.hidden = !S.sample;
    const inp = el('input', 'tin');
    inp.id = 'sel-desc';
    inp.placeholder = 'Select by description: the person, the red car…';
    inp.maxLength = 120;
    inp.setAttribute('aria-label', 'Describe what to select');
    const go = el('button', 'chip');
    go.type = 'button';
    go.id = 'sel-go';
    go.append(icon('sparkle'), el('span', null, 'Select'));
    const st = el('p', 'note');
    st.id = 'sel-st';
    st.hidden = true;
    const run = async () => {
      if (!inp.value.trim() || go.disabled) return;
      go.disabled = true;
      st.hidden = false;
      await hooks.selectByDescription(inp.value, t => {
        st.textContent = t;
      });
      go.disabled = false;
    };
    go.onclick = run;
    inp.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') run();
    });
    const r = el('div', 'row');
    r.append(inp, go);
    dr.append(r, st);
    b.appendChild(dr);
  }
  const list = el('div', 'list');
  list.id = 'mask-list';
  list.style.marginTop = '10px';
  b.appendChild(list);
  const ed = el('div');
  ed.id = 'mask-edit';
  b.appendChild(ed);
  const empty = el(
    'p',
    'note',
    'A mask limits its own set of adjustments to part of the photo. Sky and Subject are worked out from the picture here in the page.',
  );
  b.appendChild(empty);
  // editor (built once, bound to whichever mask is selected)
  const row = el('div', 'row');
  row.style.cssText = 'margin:10px 0 4px;flex-wrap:wrap';
  const chip = (label, ic, on, fn) => {
    const c = el('button', 'chip');
    c.type = 'button';
    if (ic) c.appendChild(icon(ic));
    c.appendChild(el('span', null, label));
    c.onclick = fn;
    syncers.push(() => c.classList.toggle('on', !!on()));
    return c;
  };
  row.append(
    chip(
      'Overlay',
      'overlay',
      () => S.overlay,
      () => {
        S.overlay = !S.overlay;
        syncAll();
        invalidate(1);
      },
    ),
    chip(
      'Invert',
      'invert',
      () => selMask() && selMask().invert,
      () => {
        const m = selMask();
        m.invert = !m.invert;
        syncAll();
        invalidate(1);
        commit(m.name + (m.invert ? ' inverted' : ' not inverted'));
      },
    ),
  );
  // a cutout: background removal with Subject inverted, a new sky behind a layer with Sky
  const cCut = chip(
    'Make transparent',
    'cutout',
    () => selMask() && selMask().cut,
    () => {
      const m = selMask();
      if (m) setCut(m, !m.cut);
    },
  );
  cCut.id = 'mask-cut';
  cCut.title = 'Erase the photo where the mask selects it. PNG, WebP and TIFF keep the transparency, a JPEG puts it on white, and layers show through.';
  const toLayer = (cut, id, label, ic, title) => {
    const c = chip(
      label,
      ic,
      () => false,
      () => hooks.selectionToLayer(S.sel, { cut }),
    );
    c.id = id;
    c.title = title;
    return c;
  };
  const cCopyL = toLayer(
      false,
      'mask-copy',
      'Copy to layer',
      'copy',
      'Copy what the mask selects to a new layer, in the same place. Drag the layer to move it.',
    ),
    cCutL = toLayer(true, 'mask-cut-layer', 'Cut to layer', 'layers', 'Move what the mask selects to a new layer: the photo becomes transparent there.');
  row.append(cCut, cCopyL, cCutL);
  const tsp = el('span', 'row');
  row.appendChild(tsp);
  const cPaint = chip(
    'Paint',
    'brush',
    () => S.tool === 'brush',
    () => toggleTool('brush'),
  );
  const cErase = chip(
    'Erase',
    'erase',
    () => S.brush.erase,
    () => {
      S.brush.erase = !S.brush.erase;
      syncAll();
      buildToolbar2();
    },
  );
  const cPick = chip(
    'Pick colour',
    'drop',
    () => S.tool === 'pick',
    () => toggleTool('pick'),
  );
  // false when nothing was found: the mask then stays as it was
  const reMask = m => {
    const r = autoRaster(m);
    if (r.cover < 0.01) {
      toast(m.type === 'sky' ? 'No sky found in this photo' : 'No clear subject found in this photo');
      return false;
    }
    m.raster = r.raster;
    invalidate(1);
    return true;
  };
  const cRe = chip(
    'Recompute',
    'reset',
    () => false,
    () => {
      const m = selMask();
      if (reMask(m)) commit(m.name + ' recomputed');
    },
  );
  const cEdit = chip(
    'Edit on photo',
    'hand',
    () => S.tool === 'linear' || S.tool === 'radial',
    () => {
      const m = selMask();
      toggleTool(m.type);
    },
  );
  tsp.append(cPaint, cErase, cPick, cRe, cEdit);
  ed.appendChild(row);
  const mset = (k, sub2) => v => {
    const m = selMask();
    if (!m) return;
    if (sub2) m[sub2][k] = v;
    else m[k] = v;
    invalidate(1);
  };
  const hold = {
    start: () => {
      S.adjusting = true;
      invalidate(1);
    },
    end: () => {
      S.adjusting = false;
      invalidate(1);
    },
  };
  const ms = (k, label, min, max, def, name, id) =>
    slider(
      Object.assign({
        id: 'mask-' + (id || k),
        label,
        name: 'Mask ' + (name || label).toLowerCase(),
        min,
        max,
        def,
        get: () => (selMask() ? selMask()[k] : def),
        set: mset(k),
      }),
    );
  const tOpts = {
    radial: [ms('feather', 'Feather', 0, 100, 55), ms('rot', 'Angle', -90, 90, 0)],
    lum: [ms('lo', 'From', 0, 100, 60, 'range from'), ms('hi', 'To', 0, 100, 100, 'range to'), ms('smooth', 'Smoothness', 0, 100, 30)],
    color: [ms('tol', 'Tolerance', 1, 100, 30)],
    area: [ms('feather', 'Feather', 0, 100, 0, 'edge feather', 'area-feather')],
  };
  for (const t of ['sky', 'subject'])
    tOpts[t] = [
      slider({
        id: 'mask-edge-' + t,
        label: 'Edge feather',
        name: 'Mask edge feather',
        min: 0,
        max: 100,
        def: 15,
        get: () => (selMask() && selMask().feather != null ? selMask().feather : 15),
        set: v => {
          const m = selMask();
          if (!m) return;
          m.feather = v;
          delete m.softFeather; // the edge is the user's own now
        },
        end: () => {
          const m = selMask();
          if (m && (m.type === 'sky' || m.type === 'subject')) reMask(m);
        },
      }),
    ];
  const optWrap = {};
  for (const t in tOpts) {
    const w = el('div');
    tOpts[t].forEach(s => w.appendChild(s));
    optWrap[t] = w;
    ed.appendChild(w);
  }
  const bw = el('div');
  [
    ['size', 'Brush size', 1, 60],
    ['feather', 'Brush feather', 0, 100],
    ['flow', 'Flow', 5, 100],
  ].forEach(([k, l, a, z]) =>
    bw.appendChild(
      slider({
        id: 'brush-' + k,
        label: l,
        min: a,
        max: z,
        def: -1,
        get: () => S.brush[k],
        set: v => {
          S.brush[k] = v;
        },
      }),
    ),
  );
  ed.appendChild(bw);
  ed.appendChild(ms('opacity', 'Amount', 0, 100, 100, 'amount'));
  ed.appendChild(sub('Adjust inside the mask'));
  const AR = { exposure: [-4, 4, 0.01, 2], blur: [0, 100, 1, 0], noise: [0, 100, 1, 0], moire: [0, 100, 1, 0] },
    ML = { hue: 'Hue', noise: 'Noise', moire: 'Moiré', sharpen: 'Sharpness', blur: 'Blur' };
  const adjWrap = el('div');
  ed.appendChild(adjWrap);
  const compNote = el('p', 'note');
  ed.appendChild(compNote);
  MASK_ADJ.forEach(k => {
    const r = AR[k] || [-100, 100, 1, 0];
    adjWrap.appendChild(
      slider(
        Object.assign(
          {
            id: 'madj-' + k,
            label: ML[k] || NAMES[k],
            name: 'Mask ' + (ML[k] || NAMES[k]).toLowerCase(),
            min: r[0],
            max: r[1],
            step: r[2],
            dec: r[3],
            get: () => (selMask() ? selMask().adj[k] : 0),
            set: v => {
              const m = selMask();
              if (m) {
                m.adj[k] = v;
                invalidate(1);
              }
            },
            grad:
              k === 'temp' ? 'linear-gradient(90deg,#3c66b0,#8a8a8a 50%,#c79a3a)' : k === 'tint' ? 'linear-gradient(90deg,#3f9a4c,#8a8a8a 50%,#b44aa6)' : null,
          },
          hold,
        ),
      ),
    );
  });
  // mask arithmetic: a mask can add to, subtract from, or intersect the mask above it
  const opRow = el('div', 'frow sm');
  opRow.id = 'mask-op';
  const opSeg = seg(
    [
      ['new', 'Own'],
      ['add', 'Add'],
      ['sub', 'Subtract'],
      ['int', 'Intersect'],
    ],
    () => (selMask() && selMask().op) || 'new',
    v => {
      const m = selMask();
      if (!m) return;
      if (v === 'new') delete m.op;
      else m.op = v;
      syncAll();
      invalidate(1);
      commit(
        m.name +
          (v === 'new'
            ? ': own mask'
            : v === 'add'
              ? ': added to the mask above'
              : v === 'sub'
                ? ': subtracted from the mask above'
                : ': intersected with the mask above'),
      );
    },
  );
  opRow.append(el('span', null, 'Combine'), opSeg);
  ed.insertBefore(opRow, ed.firstChild.nextSibling);
  function sync() {
    list.textContent = '';
    state.P.masks.forEach((m, i) => {
      const li = el('div', 'li mask' + (i === S.sel ? ' on' : ''));
      const sw = el('span', 'sw');
      sw.appendChild(icon(m.type === 'lum' ? 'lum' : m.type));
      if (i > 0 && m.op) li.classList.add('comp');
      li.append(sw, el('span', 'nm', (i > 0 && m.op ? { add: '+ ', sub: '− ', int: '∩ ' }[m.op] : '') + m.name));
      li.appendChild(
        ibtn(m.on ? 'eye' : 'eyeoff', m.on ? 'Hide mask' : 'Show mask', () => {
          m.on = !m.on;
          syncAll();
          invalidate(1);
          commit(m.name + (m.on ? ' on' : ' off'));
        }),
      );
      li.appendChild(
        ibtn('trash', 'Delete mask', () => {
          const n = dropMask(i);
          if (S.tool !== 'crop') dropTool();
          syncAll();
          invalidate(1);
          commit('Delete mask: ' + m.name + (n > 1 ? ' and ' + (n - 1) + ' combined with it' : ''));
        }),
      );
      li.onclick = () => {
        if (S.sel !== i) {
          S.sel = i;
          if (S.tool !== 'crop') dropTool();
          syncAll();
          invalidate(1);
        }
      };
      list.appendChild(li);
    });
    const m = selMask();
    ed.hidden = !m;
    empty.hidden = !!m && state.P.masks.length > 0;
    if (state.P.masks.length && !m) empty.hidden = false;
    if (!m) return;
    for (const t in optWrap) optWrap[t].hidden = m.type !== t;
    const si = state.P.masks.indexOf(m),
      comp = si > 0 && !!m.op;
    opRow.hidden = si <= 0;
    adjWrap.hidden = comp;
    compNote.hidden = !comp;
    if (comp) {
      let h = si;
      while (h > 0 && state.P.masks[h].op) h--;
      compNote.textContent =
        'This shape ' + { add: 'adds to', sub: 'is cut out of', int: 'intersects' }[m.op] + ' “' + state.P.masks[h].name + '”. Its adjustments are set there.';
    }
    if (m.layer != null) {
      const L = state.P.layers.find(l => l.id === m.layer);
      adjWrap.hidden = true;
      compNote.hidden = false;
      compNote.textContent = 'This mask shapes the layer “' + (L ? L.name : 'gone') + '”: the layer shows where the mask is. Set the layer itself in Layers.';
    }
    cCut.hidden = cCopyL.hidden = cCutL.hidden = comp || m.layer != null;
    cCut.setAttribute('aria-pressed', String(!!m.cut));
    bw.hidden = m.type !== 'brush';
    cPaint.hidden = cErase.hidden = m.type !== 'brush';
    cPick.hidden = m.type !== 'color';
    cRe.hidden = !(m.type === 'sky' || m.type === 'subject');
    cEdit.hidden = !(m.type === 'linear' || m.type === 'radial');
  }
  syncers.unshift(sync);
  hooks.buildMaskEdge(ed);
}

// ---- geometry panel ---------------------------------------------------------------------------
/** @type {number[] | null} */
let cropBase = null;
export function maxCrop(img, geo) {
  const ar = aspectValue(img, geo);
  if (!ar) return [0, 0, 1, 1];
  const [fw, fh] = frameSize(img, geo),
    k = ar / (fw / fh);
  const w = k >= 1 ? 1 : k,
    h = k >= 1 ? 1 / k : 1;
  return [(1 - w) / 2, (1 - h) / 2, w, h];
}
// the crop when someone placed it, or null when it is the largest the aspect and angle allow. Read it before changing
// the geometry, and give it to refitCrop() after
export function manualCrop() {
  const g = state.P.geo,
    auto = fitCrop(S.cur, g, maxCrop(S.cur, g));
  return g.crop.some((v, i) => Math.abs(v - auto[i]) > 2e-3) ? g.crop.slice() : null;
}
export function refitCrop(manual) {
  const g = state.P.geo;
  g.crop = fitCrop(S.cur, g, manual || maxCrop(S.cur, g));
}
export function buildGeo() {
  const b = section('geo', 'Crop and geometry', { home: 'r:geo', plain: true, short: 'Crop' });
  b.appendChild(sub('Aspect'));
  const as = el('div', 'aspects');
  ASPECTS.forEach(([id, name]) => {
    const c = el('button', 'chip', name);
    c.type = 'button';
    c.dataset.aspect = id;
    c.onclick = () => {
      state.P.geo.aspect = id;
      if (id !== 'free') state.P.geo.crop = fitCrop(S.cur, state.P.geo, maxCrop(S.cur, state.P.geo));
      syncAll();
      invalidate(0);
      commit('Aspect ' + name);
    };
    as.appendChild(c);
  });
  syncers.push(() => as.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c.dataset.aspect === state.P.geo.aspect)));
  b.appendChild(as);
  b.appendChild(sub('Straighten'));
  const gs = (k, label, min, max, step, dec) =>
    slider({
      id: 'geo-' + k,
      label,
      min,
      max,
      step,
      dec,
      get: () => state.P.geo[k],
      start: () => {
        cropBase = manualCrop();
      },
      set: v => {
        state.P.geo[k] = v;
        refitCrop(cropBase);
        invalidate(0);
      },
    });
  b.appendChild(gs('angle', 'Angle', -45, 45, 0.1, 1));
  {
    const r = el('div', 'row');
    r.style.margin = '2px 0 8px';
    const c = el('button', 'chip');
    c.type = 'button';
    c.id = 'b-level';
    c.append(icon('fit'), el('span', null, 'Auto level'));
    c.onclick = hooks.autoLevel;
    r.appendChild(c);
    b.appendChild(r);
  }
  const bt = el('div', 'geo-btns');
  const gb = (ic, tip, fn) => {
    const x = el('button', 'btn');
    x.type = 'button';
    x.appendChild(icon(ic));
    x.title = tip;
    x.setAttribute('aria-label', tip);
    x.onclick = fn;
    bt.appendChild(x);
  };
  const rot = d => {
    const g = state.P.geo;
    turnGeo(g, d);
    g.crop = fitCrop(S.cur, g, maxCrop(S.cur, g));
    syncAll();
    invalidate(0);
    commit(d > 0 ? 'Rotate right' : 'Rotate left');
  };
  gb('rotl', 'Rotate left', () => rot(-1));
  gb('rotr', 'Rotate right', () => rot(1));
  gb('fliph', 'Flip horizontal', () => {
    flipGeo(state.P.geo, 'h');
    syncAll();
    invalidate(0);
    commit('Flip horizontal');
  });
  gb('flipv', 'Flip vertical', () => {
    flipGeo(state.P.geo, 'v');
    syncAll();
    invalidate(0);
    commit('Flip vertical');
  });
  b.appendChild(bt);
  const pw = el('div');
  pw.dataset.gl = '1';
  pw.appendChild(sub('Perspective'));
  pw.appendChild(gs('perspV', 'Vertical', -100, 100, 1, 0));
  pw.appendChild(gs('perspH', 'Horizontal', -100, 100, 1, 0));
  b.appendChild(pw);
  const f = el('div', 'field');
  const rs = el('button', 'btn ln', 'Reset');
  rs.type = 'button';
  rs.onclick = () => {
    state.P.geo = JSON.parse(JSON.stringify(DEF.geo));
    syncAll();
    invalidate(0);
    commit('Geometry reset');
  };
  const dn = el('button', 'btn pri', 'Done');
  dn.type = 'button';
  dn.onclick = dropTool;
  const sp = el('span');
  sp.style.flex = '1';
  f.append(rs, sp, dn);
  b.appendChild(f);
}

// ---- coordinates ------------------------------------------------------------------------------------
export const Hcur = () => geoMatrix(S.cur, state.P.geo, cropMode());
export const scr2out = (x, y) => {
  const r = viewRect();
  return [(x - r[0]) / r[2], (y - r[1]) / r[3]];
};
export const out2scr = (u, v) => {
  const r = viewRect();
  return [r[0] + u * r[2], r[1] + v * r[3]];
};
export const scr2src = (x, y) => {
  const o = scr2out(x, y);
  return m3ap(Hcur(), o[0], o[1]);
};
export const src2scr = s => {
  const o = m3ap(m3inv(Hcur()), s[0], s[1]);
  return out2scr(o[0], o[1]);
};
export function proxyColorAt(s) {
  // mean of a 5x5 patch of the proxy at source uv
  const { px, w, h } = curPhoto().proxy,
    cx = Math.round(s[0] * w),
    cy = Math.round(s[1] * h);
  let r = 0,
    g = 0,
    b = 0,
    n = 0;
  for (let y = cy - 2; y <= cy + 2; y++)
    for (let x = cx - 2; x <= cx + 2; x++) {
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const i = (y * w + x) * 4;
      r += px[i];
      g += px[i + 1];
      b += px[i + 2];
      n++;
    }
  return n ? [r / n, g / n, b / n] : null;
}
export function setZoom(z, cx, cy, exact) {
  // exact: an explicit 100%, never snapped to Fit or clamped below it
  const [vw, vh] = viewSize();
  if (cx == null) {
    cx = vw / 2;
    cy = vh / 2;
  }
  const fit = fitZoom();
  z = clamp(z, exact ? Math.min(z, fit * 0.5) : fit * 0.5, 8 / DPR());
  const r = viewRect(),
    u = (cx - r[0]) / r[2],
    v = (cy - r[1]) / r[3];
  if (!exact && Math.abs(z - fit) < fit * 0.02) {
    S.zoom = null;
    S.pan = [0, 0];
  } else {
    S.zoom = z;
    S.pan = [0, 0];
    const r2 = viewRect();
    S.pan = [cx - (r2[0] + u * r2[2]), cy - (r2[1] + v * r2[3])];
    clampPan();
  }
  viewEl.classList.toggle('pan', S.zoom != null);
  invalidate(2);
}
export const zoomFit = () => {
  S.zoom = null;
  S.pan = [0, 0];
  viewEl.classList.remove('pan');
  invalidate(2);
};
export const zoom100 = (cx, cy) => setZoom(1 / DPR(), cx, cy, true);

// ---- brush ---------------------------------------------------------------------------------------------
export function brushRadiusSrc() {
  const I = curPhoto();
  return (S.brush.size / 100) * Math.max(I.w, I.h) * 0.25;
}
export function stamp(m, layer, s) {
  state.stampGen++;
  const img = curPhoto(),
    rp = brushRadiusSrc(),
    rx = (rp / img.w) * MASK_RES,
    ry = (rp / img.h) * MASK_RES,
    cx = s[0] * MASK_RES,
    cy = s[1] * MASK_RES;
  const x0 = clamp(Math.floor(cx - rx - 1), 0, MASK_RES - 1),
    x1 = clamp(Math.ceil(cx + rx + 1), 0, MASK_RES - 1),
    y0 = clamp(Math.floor(cy - ry - 1), 0, MASK_RES - 1),
    y1 = clamp(Math.ceil(cy + ry + 1), 0, MASK_RES - 1);
  if (x1 < x0 || y1 < y0 || cx < -rx || cy < -ry || cx > MASK_RES + rx || cy > MASK_RES + ry) return;
  const hard = 1 - S.brush.feather / 100,
    flow = (S.brush.flow / 100) * 0.45,
    er = S.brush.erase,
    d = m.raster;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const dd = Math.hypot((x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry);
      if (dd >= 1) continue;
      let a = dd <= hard ? 1 : 1 - (dd - hard) / (1 - hard + 1e-4);
      a = a * a * (3 - 2 * a) * flow;
      const i = y * MASK_RES + x;
      d[i] = er ? d[i] * (1 - a) : d[i] + (255 - d[i]) * a;
    }
  repainted(d);
  syncDab(layer, d, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
}

export function gizmoHit(x, y) {
  const m = selMask();
  if (!m || !m.on || (!showOverlayNow() && !(S.tool === 'linear' || S.tool === 'radial'))) return null;
  const R = coarse ? 22 : 11;
  const near = p => Math.hypot(p[0] - x, p[1] - y) < R;
  if (m.type === 'linear') {
    const a = src2scr(m.p0),
      b = src2scr(m.p1),
      c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (near(a)) return 'p0';
    if (near(b)) return 'p1';
    if (near(c)) return 'mid';
  }
  if (m.type === 'radial') {
    const h = radialHandles(m);
    if (near(h.c)) return 'c';
    if (near(h.x1) || near(h.x0)) return 'rx';
    if (near(h.y1) || near(h.y0)) return 'ry';
  }
  return null;
}
export function radialHandles(m) {
  const asp = curPhoto().w / curPhoto().h,
    t = (m.rot * Math.PI) / 180,
    cs = Math.cos(t),
    sn = Math.sin(t),
    pc = [m.c[0] * asp, m.c[1]];
  const at = (ax, ay) => src2scr([(pc[0] + ax * cs - ay * sn) / asp, pc[1] + ax * sn + ay * cs]);
  return { c: src2scr(m.c), x1: at(m.r[0], 0), x0: at(-m.r[0], 0), y1: at(0, m.r[1]), y0: at(0, -m.r[1]), at };
}
export function cropHit(x, y) {
  const c = state.P.geo.crop,
    a = out2scr(c[0], c[1]),
    b = out2scr(c[0] + c[2], c[1] + c[3]),
    R = coarse ? 24 : 12;
  const nx0 = Math.abs(x - a[0]) < R,
    nx1 = Math.abs(x - b[0]) < R,
    ny0 = Math.abs(y - a[1]) < R,
    ny1 = Math.abs(y - b[1]) < R;
  const inx = x > a[0] - R && x < b[0] + R,
    iny = y > a[1] - R && y < b[1] + R;
  if (!inx || !iny) return null;
  if (nx0 && ny0) return 'nw';
  if (nx1 && ny0) return 'ne';
  if (nx0 && ny1) return 'sw';
  if (nx1 && ny1) return 'se';
  if (nx0) return 'w';
  if (nx1) return 'e';
  if (ny0) return 'n';
  if (ny1) return 's';
  return 'move';
}
export function dragCrop(g, x, y) {
  const o = scr2out(x, y),
    s = g.start,
    ar = aspectValue(S.cur, state.P.geo),
    [fw, fh] = frameSize(S.cur, state.P.geo),
    an = ar ? ar / (fw / fh) : 0,
    MIN = 0.06;
  let x0 = s[0],
    y0 = s[1],
    x1 = s[0] + s[2],
    y1 = s[1] + s[3];
  const h = g.handle;
  if (h === 'move') {
    const dx = clamp(o[0] - g.o0[0], -x0, 1 - x1),
      dy = clamp(o[1] - g.o0[1], -y0, 1 - y1);
    x0 += dx;
    x1 += dx;
    y0 += dy;
    y1 += dy;
  } else {
    if (h.includes('w')) x0 = clamp(o[0], 0, x1 - MIN);
    if (h.includes('e')) x1 = clamp(o[0], x0 + MIN, 1);
    if (h.includes('n')) y0 = clamp(o[1], 0, y1 - MIN);
    if (h.includes('s')) y1 = clamp(o[1], y0 + MIN, 1);
    if (an) {
      let w = x1 - x0,
        hh = y1 - y0;
      if (h === 'n' || h === 's') {
        w = hh * an;
        const cx = (s[0] + s[0] + s[2]) / 2;
        x0 = cx - w / 2;
        x1 = cx + w / 2;
      } else if (h === 'e' || h === 'w') {
        hh = w / an;
        const cy = (s[1] + s[1] + s[3]) / 2;
        y0 = cy - hh / 2;
        y1 = cy + hh / 2;
      } else {
        if (w / an > hh) hh = w / an;
        else w = hh * an;
        if (h.includes('w')) x0 = x1 - w;
        else x1 = x0 + w;
        if (h.includes('n')) y0 = y1 - hh;
        else y1 = y0 + hh;
      }
      if (x0 < 0 || y0 < 0 || x1 > 1 || y1 > 1) return;
    }
  }
  const c = [x0, y0, x1 - x0, y1 - y0];
  if (!cropInside(S.cur, state.P.geo, c)) return;
  state.P.geo.crop = c;
  g.moved = true;
  invalidate(0);
}
