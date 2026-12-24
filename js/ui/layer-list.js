// The rows of the Layers panel, from top to bottom: the frame's text, Develop, the layers, the Background (the photo) and the
// layers behind it. Clicking picks the layer or its mask, dragging or Alt and the arrows reorder, a double-click or F2 renames.
import { clamp, el, icon } from '../core/util.js';
import { S, state } from '../core/state.js';
import { isClear } from '../core/model.js';
import { hooks } from '../core/hooks.js';
import { VL } from '../layers.js';
import { commit } from '../app/history.js';
import { layerTexes } from '../app/layer-tex.js';
import {
  BACKGROUND,
  layerById,
  layerMaskHead,
  lockPhoto,
  maskInHand,
  maskTool,
  photoLocked,
  placeLayer,
  renameLayer,
  selLayer,
  stepLayer,
} from '../app/layer-stack.js';
import { keepThumbs, layerThumb, maskThumb, photoThumb } from '../app/layer-thumbs.js';
import { invalidate, isPhone, schedule, settleAnims, syncAll } from '../app/render.js';
import { ibtn } from './components.js';
import { setTool } from './masks.js';

/** @type {HTMLElement} */
let list;
/** @type {HTMLElement} */
let said; // where screen readers hear what a move did
let shown = ''; // what the rows were made from: they are made again only when it changes, so that a click, a drag and the keyboard's focus last
/** @type {{ img: any, done: (ok: boolean) => void } | null} */
let renaming = null;
/** @type {{ id: number, li: HTMLElement, x: number, y: number, on: boolean, to: { behind: boolean, at: number } | null, img: any } | null} */
let drag = null;

// ---- what is in hand ------------------------------------------------------------------------------------------------
// L: a layer, or null for the Background
export function pickLayer(L) {
  if (S.layerMask != null) {
    S.layerMask = null;
    S.overlay = false;
    invalidate(1);
  }
  S.layerSel = L ? L.id : BACKGROUND;
  if (S.tool !== 'layer') setTool('layer', true);
  syncAll();
  schedule();
}
// the layer's mask, with its tool when it has one, and its overlay
export function pickMask(L) {
  const m = state.P.masks[layerMaskHead(L)];
  if (!m) return;
  S.layerSel = L.id;
  S.sel = state.P.masks.indexOf(m);
  S.overlay = true;
  const t = maskTool(m);
  setTool(t, t === 'view', true);
  S.layerMask = m.id;
  syncAll();
  invalidate(1);
}
function moved(L, was) {
  syncAll();
  invalidate(0);
  const behind = L.blend === 'behind';
  sayPlace(L);
  commit((behind === was ? 'Move layer: ' : behind ? 'Layer behind the photo: ' : 'Layer over the photo: ') + L.name);
  if (behind && !was && S.cur && !isClear(S.cur, state.P)) hooks.toast('Under the photo, a layer shows only where the photo is transparent', 3600);
}

// where a layer now is: "Sun, 2 of 4", counted from the top, or its place among those behind the photo
function sayPlace(L) {
  const { over, under } = VL.stack(state.P.layers),
    behind = under.includes(L),
    side = behind ? under : over;
  // a new text node each time, as the same words again would not be read
  said.replaceChildren(L.name + (behind ? ', behind the photo' : '') + ', ' + (side.indexOf(L) + 1) + ' of ' + side.length);
}
// one row up (d < 0) or down
export function stepRow(L, d) {
  const was = L.blend === 'behind';
  if (!stepLayer(L, d)) return;
  S.layerSel = L.id;
  moved(L, was);
}

// ---- rows ------------------------------------------------------------------------------------------------------------
const rowOf = (/** @type {number | string} */ id) => /** @type {HTMLElement | null} */ (list.querySelector('.li[data-layer="' + id + '"]'));
const blendText = L =>
  [L.blend === 'normal' ? '' : (VL.BLENDS.find(b => b[0] === L.blend) || [0, ''])[1], L.opacity < 100 ? Math.round(L.opacity) + '%' : '']
    .filter(Boolean)
    .join(' ');
function row(cls, name, tip) {
  const li = el('div', 'li lay ' + cls),
    nm = el('button', 'nm', name);
  nm.type = 'button';
  li.title = tip;
  li.append(nm);
  return li;
}
const gap = () => el('span', 'gap'); // in the eye's place, for a row that has none
const pic = n => {
  const s = el('span', 'lth');
  s.append(n);
  return s;
};
function textRow(t, i) {
  const li = row('text', String(t.t).split('\n')[0].slice(0, 40) || 'Text', 'The frame’s text: edit it in Frame');
  li.prepend(
    ibtn(t.hide ? 'eyeoff' : 'eye', t.hide ? 'Show text' : 'Hide text', () => {
      const T = state.P.text[i];
      if (!T) return;
      if (T.hide) delete T.hide;
      else T.hide = true;
      syncAll();
      schedule();
      commit('Text ' + (T.hide ? 'hidden' : 'shown'));
    }),
    pic(icon('text')),
  );
  li.onclick = () => {
    S.textSel = i;
    S.fsub = 'text';
    if (isPhone()) hooks.setMobileTab('frame');
    else hooks.setRightTab('frame');
    syncAll();
    schedule();
  };
  return li;
}
function developRow() {
  const li = row('dev', 'Develop', 'Develop settings, looks and masks: they apply to everything below, the photo and its layers together');
  li.prepend(gap(), pic(icon('contrast')));
  li.append(el('em', 'lay-bl', 'applies to everything below'));
  li.onclick = () => (isPhone() ? hooks.setMobileTab('light') : hooks.setRightTab('develop'));
  return li;
}
export function togglePhoto() {
  const { bg } = state.P;
  if (!bg) return;
  bg.on = !bg.on;
  syncAll();
  invalidate(0);
  commit('Background ' + (bg.on ? 'shown' : 'hidden'));
}
export function setLock(on) {
  if (!S.cur || on === photoLocked()) return;
  settleAnims(); // a slider's reset may still be moving one of its settings
  lockPhoto(on);
  const focused = list.contains(document.activeElement);
  pickLayer(null);
  invalidate(0);
  commit('Background ' + (on ? 'locked' : 'unlocked'));
  if (focused) /** @type {HTMLElement | null} */ (list.querySelector('.li.base .lock'))?.focus();
}
function photoRow() {
  const { bg } = state.P,
    locked = photoLocked(),
    li = row('base', 'Background', (S.cur ? S.cur.name + ': the' : 'The') + ' photo. It stays where it is; drag a layer under it to put the layer behind');
  li.classList.toggle('off', !!bg && !bg.on);
  li.prepend(bg ? ibtn(bg.on ? 'eye' : 'eyeoff', bg.on ? 'Hide the photo' : 'Show the photo', togglePhoto) : gap(), pic(photoThumb()));
  if (bg) li.append(el('em', 'lay-bl', blendText({ blend: 'normal', opacity: bg.opacity })));
  const lock = ibtn(
    locked ? 'lock' : 'unlock',
    locked
      ? bg
        ? 'Unlock the Background, to change the opacity and tone of the photo'
        : 'Unlock the Background, to hide the photo or give it an opacity and tone of its own'
      : 'Lock the Background: the photo keeps its opacity and tone',
    () => setLock(!locked),
  );
  lock.classList.add('lock');
  li.append(lock);
  li.onclick = () => pickLayer(null);
  return li;
}
function layerRow(L) {
  const { id } = L, // the layer is looked up when something is done: Undo puts another object in its place
    e = VL.isVec(L) ? null : layerTexes.get(L.src),
    li = row(
      L.kind || 'img',
      L.name + (e && e.missing ? ' (missing)' : ''),
      L.name + '\nDrag, or press Alt and an arrow key, to reorder. Double-click the name, or press F2, to rename.',
    );
  li.dataset.layer = String(id);
  li.classList.toggle('off', !L.on);
  li.prepend(
    ibtn(L.on ? 'eye' : 'eyeoff', L.on ? 'Hide layer' : 'Show layer', () => {
      const V = layerById(id);
      if (!V) return;
      V.on = !V.on;
      syncAll();
      invalidate(0);
      commit('Layer ' + (V.on ? 'shown' : 'hidden') + ': ' + V.name);
    }),
    pic(layerThumb(L)),
  );
  const m = state.P.masks[layerMaskHead(L)];
  if (m) {
    const b = el('button', 'lth lmk' + (m.on ? '' : ' off'));
    b.type = 'button';
    b.title = 'Edit the layer’s mask';
    b.setAttribute('aria-label', 'Mask of ' + L.name);
    b.append(maskThumb(L));
    b.onclick = ev => {
      ev.stopPropagation();
      const V = layerById(id);
      if (V) pickMask(V);
    };
    li.querySelector('.lth')?.after(b);
  }
  li.append(el('em', 'lay-bl', blendText(L)));
  li.onclick = () => {
    const V = layerById(id);
    if (V) pickLayer(V);
  };
  return li;
}
const looks = L => [L.id, L.kind, L.name, L.on, blendText(L), VL.isVec(L) || !(layerTexes.get(L.src) || {}).missing];
/** fills the list, or brings the rows it has up to date */
export function syncLayerList() {
  if (!list || !S.cur) return;
  if (renaming && renaming.img !== S.cur) renaming.done(false);
  if (drag && drag.img !== S.cur) endDrag(false);
  if (renaming || (drag && drag.on)) return;
  const P = state.P,
    { over, under } = VL.stack(P.layers),
    mask = L => P.masks[layerMaskHead(L)],
    want = JSON.stringify([
      S.cur.id,
      S.cur.name,
      P.text.map(t => [String(t.t).split('\n')[0], !!t.hide]),
      P.bg && [P.bg.on, P.bg.opacity, photoLocked()],
      ...[over, under].map(s => s.map(L => [looks(L), mask(L) ? mask(L).on : null])),
    ]);
  const visible = !!list.offsetParent;
  if (want !== shown) {
    const had = /** @type {HTMLElement | null} */ (
        list.contains(document.activeElement) ? /** @type {Element} */ (document.activeElement).closest('.li') : null
      ),
      focus = had && (had.dataset.layer || (had.classList.contains('base') ? 'base' : ''));
    shown = want;
    list.replaceChildren(...P.text.map((t, i) => textRow(t, i)).reverse(), developRow(), ...over.map(layerRow), photoRow(), ...under.map(layerRow));
    if (focus) focusRow(focus);
  } else if (visible) {
    photoThumb();
    for (const L of P.layers) {
      layerThumb(L);
      if (mask(L)) maskThumb(L);
    }
  }
  keepThumbs(new Set(['photo', ...P.layers.flatMap(L => ['l' + L.id, 'm' + L.id])]));
  const sl = selLayer(),
    editing = maskInHand();
  for (const li of /** @type {NodeListOf<HTMLElement>} */ (list.querySelectorAll('.li[data-layer],.li.base'))) {
    const on = sl ? li.dataset.layer === String(sl.id) : li.classList.contains('base');
    li.classList.toggle('on', on);
    if (on) li.querySelector('.nm')?.setAttribute('aria-current', 'true');
    else li.querySelector('.nm')?.removeAttribute('aria-current');
    li.querySelectorAll('.lth').forEach(t => t.classList.toggle('ed', on && t.classList.contains('lmk') === editing));
  }
}
function focusRow(id) {
  const nm = /** @type {HTMLElement | null | undefined} */ ((id === 'base' ? list.querySelector('.li.base') : rowOf(id))?.querySelector('.nm'));
  if (nm) nm.focus();
}

// ---- renaming --------------------------------------------------------------------------------------------------------
export function startRename(id) {
  const li = rowOf(id),
    L = layerById(id),
    nm = li && li.querySelector('.nm');
  if (!L || !nm || renaming) return;
  const inp = /** @type {HTMLInputElement} */ (el('input', 'nmin')),
    img = S.cur;
  inp.value = L.name;
  inp.maxLength = 60;
  inp.setAttribute('aria-label', 'Layer name');
  const done = ok => {
    if (!renaming) return;
    const focused = document.activeElement === inp;
    renaming = null;
    shown = '';
    const V = S.cur === img ? layerById(id) : null,
      changed = ok && V && renameLayer(V, inp.value);
    syncAll();
    if (changed) commit('Rename layer: ' + V.name);
    if (focused && V) focusRow(id);
  };
  renaming = { img, done };
  inp.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.isComposing) done(true);
    else if (e.key === 'Escape') done(false);
  });
  inp.addEventListener('blur', () => done(true));
  inp.addEventListener('click', e => e.stopPropagation());
  nm.replaceWith(inp);
  inp.focus();
  inp.select();
}

// ---- dragging --------------------------------------------------------------------------------------------------------
// where a drop at this height goes, and the line that shows it. The rows a layer can be among: the others, and the Background
function aim(y) {
  if (!drag) return;
  const rows = /** @type {HTMLElement[]} */ ([...list.querySelectorAll('.li[data-layer],.li.base')]).filter(r => drag && r !== drag.li),
    base = rows.findIndex(r => r.classList.contains('base')),
    k = rows.filter(r => {
      const b = r.getBoundingClientRect();
      return y > b.top + b.height / 2;
    }).length;
  drag.to = k <= base ? { behind: false, at: k } : { behind: true, at: k - base - 1 };
  clearLine();
  if (k < rows.length) rows[k].classList.add('dropa');
  else rows[k - 1].classList.add('dropb');
}
const clearLine = () => list.querySelectorAll('.dropa,.dropb').forEach(r => r.classList.remove('dropa', 'dropb'));
function endDrag(drop) {
  const d = drag;
  if (!d) return;
  drag = null;
  clearLine();
  d.li.classList.remove('drag');
  list.classList.remove('dragging');
  if (!d.on) return;
  // the click that ends a drag picks nothing
  const eat = e => {
    e.stopPropagation();
    e.preventDefault();
  };
  list.addEventListener('click', eat, { capture: true, once: true });
  setTimeout(() => list.removeEventListener('click', eat, true), 0);
  const L = drop && d.to && S.cur === d.img ? layerById(d.id) : null,
    was = !!L && L.blend === 'behind';
  if (L && d.to && placeLayer(L, d.to.behind, d.to.at)) {
    S.layerSel = L.id;
    moved(L, was);
  } else syncAll(); // what changed while the rows were held
}
function onDown(e) {
  const t = /** @type {Element} */ (e.target),
    li = /** @type {HTMLElement | null} */ (t.closest('.li[data-layer]'));
  if (!li || e.button || drag || renaming || t.closest('.ib,input')) return;
  if (e.pointerType === 'touch' && !t.closest('.lth')) return; // elsewhere a finger scrolls the panel
  drag = { id: +(li.dataset.layer || 0), li, x: e.clientX, y: e.clientY, on: false, to: null, img: S.cur };
}
function onMove(e) {
  if (!drag) return;
  if (!drag.on) {
    if (!e.buttons) return endDrag(false); // released outside the window
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    drag.on = true;
    drag.li.classList.add('drag');
    list.classList.add('dragging');
    try {
      drag.li.setPointerCapture(e.pointerId);
    } catch (err) {} // the pointer went meanwhile
  }
  aim(e.clientY);
}
function onKey(e) {
  const li = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('.li')),
    L = li && li.dataset.layer ? layerById(+li.dataset.layer) : null,
    d = { ArrowUp: -1, ArrowDown: 1 }[e.key];
  if (!li || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (d && e.altKey) {
    e.preventDefault();
    e.stopPropagation();
    if (!L) return;
    stepRow(L, d);
  } else if (d) {
    // the arrows alone go from row to row
    e.preventDefault();
    e.stopPropagation();
    const rows = [...list.children],
      to = rows[clamp(rows.indexOf(li) + d, 0, rows.length - 1)];
    /** @type {HTMLElement | null} */ (to.querySelector('.nm'))?.focus();
  } else if (e.key === 'F2' && L) {
    e.preventDefault();
    e.stopPropagation();
    startRename(L.id);
  }
}
// the list, and the live region that says where a moved layer went
export function buildLayerList() {
  list = el('div', 'list');
  list.id = 'layer-list';
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', 'Layers, from top to bottom');
  said = el('div');
  said.id = 'layer-said';
  said.setAttribute('aria-live', 'polite');
  list.addEventListener('pointerdown', onDown);
  list.addEventListener('keydown', onKey);
  list.addEventListener('dblclick', e => {
    const t = /** @type {Element} */ (e.target),
      li = /** @type {HTMLElement | null} */ (t.closest('.li[data-layer]'));
    if (li && t.closest('.nm')) startRename(+(li.dataset.layer || 0));
  });
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', () => endDrag(true));
  window.addEventListener('pointercancel', () => endDrag(false));
  window.addEventListener(
    'keydown',
    e => {
      if (e.key !== 'Escape' || !drag || !drag.on) return;
      e.stopPropagation();
      endDrag(false);
    },
    true,
  );
  return [list, said];
}
