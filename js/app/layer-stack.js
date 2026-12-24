// The stack of layers as the Layers panel shows it, and what changes it: the layer in hand, its mask, order, names, copies.
// The photo is the panel's Background row: layers with the blend mode Behind are listed under it, all others over it. The
// recipe holds no such row, only P.layers in the order they are drawn (VL.stack).
import { AREA_ALL_PTS, MAXM } from '../core/constants.js';
import { S, state } from '../core/state.js';
import { areaPts, bgActs, cloneP, freeName, maskGroupEnd } from '../core/model.js';
import { VL } from '../layers.js';

export const BACKGROUND = 0; // S.layerSel when the photo itself is the active row: no layer has this id
// the active layer: the top one until another is chosen; null for the Background, or without layers
export const selLayer = () =>
  S.layerSel === BACKGROUND ? null : state.P.layers.find(l => l.id === S.layerSel) || state.P.layers[state.P.layers.length - 1] || null;
// the Background is locked until it is unlocked, and can be locked again with the settings it has (P.bg.lock)
export const photoLocked = () => !state.P.bg || !!state.P.bg.lock;
// what Opacity and the tone sliders act on: the active layer, or the photo while the Background is unlocked
export const inHand = () => selLayer() || (photoLocked() ? null : state.P.bg);
// locking changes nothing in the picture; with nothing set there is nothing to keep either
export function lockPhoto(on) {
  const bg = { ...VL.PHOTO, ...state.P.bg };
  delete bg.lock;
  state.P.bg = !on ? bg : bgActs(state.P) ? { ...bg, lock: true } : null;
  S.layerSel = BACKGROUND;
}
// the settings of the photo that a piece copied out of it keeps, as a layer
export function photoLook(P) {
  if (!P.bg) return {};
  const { opacity, exposure, contrast, saturation } = P.bg;
  return { opacity, exposure, contrast, saturation };
}
export const layerById = id => state.P.layers.find(l => l.id === id) || null;
export function layerMaskHead(L) {
  return state.P.masks.findIndex((m, i) => m.layer === L.id && !(i > 0 && m.op));
}
// the tool that edits a layer's mask on the photo; the other types have none, and show while nothing else is in hand
export const maskTool = m => ({ brush: 'brush', linear: 'linear', radial: 'radial' })[m.type] || 'view';
// is the active layer's mask what is being edited, rather than the layer (its thumbnail was clicked)
export function maskInHand() {
  if (S.layerMask == null) return false;
  const m = state.P.masks[S.sel],
    L = selLayer();
  return !!(m && L && m.id === S.layerMask && m.layer === L.id && S.tool === maskTool(m));
}
// why the open photo has no room for another layer, or ''
export function layersFull(image) {
  const l = state.P.layers,
    max = l.length >= VL.MAX ? VL.MAX + ' layers' : image && l.filter(x => !VL.isVec(x)).length >= VL.MAX_IMAGE ? VL.MAX_IMAGE + ' image layers' : '';
  return max && 'A photo can carry ' + max;
}
// to: an index in P.layers, as the agents' tools count
export function moveLayer(L, to) {
  const i = state.P.layers.indexOf(L),
    j = Math.min(Math.max(to, 0), state.P.layers.length - 1);
  if (i < 0 || i === j) return false;
  state.P.layers.splice(i, 1);
  state.P.layers.splice(j, 0, L);
  return true;
}
// put a layer over or behind the photo, `at` places from the top of that part (not counting itself); false when it is there already.
// Crossing the photo changes its blend mode: Behind under it, Normal back over it
export function placeLayer(L, behind, at) {
  const to = VL.restack(state.P.layers, L, behind, at);
  if (!to) return false;
  if (behind) L.blend = 'behind';
  else if (L.blend === 'behind') L.blend = 'normal';
  state.P.layers = to;
  return true;
}
// one row up (d < 0) or down in the panel, the Background being a row
export function stepLayer(L, d) {
  const { over, under } = VL.stack(state.P.layers),
    behind = under.includes(L),
    side = behind ? under : over,
    i = side.indexOf(L),
    j = i + (d < 0 ? -1 : 1);
  if (i < 0) return false;
  if (j >= 0 && j < side.length) return placeLayer(L, behind, j);
  if (d < 0) return behind && placeLayer(L, false, over.length);
  return !behind && placeLayer(L, true, 0);
}
// the name a text layer has until it is given one of its own
export const textName = t =>
  String(t || 'Text')
    .split('\n')[0]
    .slice(0, 40) || 'Text';
export const maskNameOf = L => ('Layer mask: ' + L.name).slice(0, 40);
export function renameLayer(L, name) {
  name = String(name).trim().slice(0, 60);
  if (!name || name === L.name) return false;
  const m = state.P.masks[layerMaskHead(L)],
    follows = m && m.name === maskNameOf(L);
  L.name = name;
  if (follows) m.name = maskNameOf(L);
  return true;
}
// a copy of a layer with its mask, in the same place and right above it. The picture itself is shared. Gives { layer }, or { why } it cannot be
export function duplicateLayer(L) {
  const { layers, masks } = state.P,
    h = layerMaskHead(L),
    group = h < 0 ? [] : masks.slice(h, maskGroupEnd(masks, h));
  let why = layersFull(!VL.isVec(L));
  if (!why && masks.length + group.length > MAXM) why = 'A photo can carry ' + MAXM + ' masks, too few for a copy of this layer’s. Delete a mask first.';
  if (!why && group.length && areaPts(masks) + areaPts(group) > AREA_ALL_PTS)
    why = 'The drawn selections in this photo have too many points together for a copy of this layer’s mask. Delete a mask made from one first.';
  if (why) return { layer: null, why };
  const c = cloneP(/** @type {any} */ ({ layers: [L], masks: group })),
    N = c.layers[0];
  N.id = Math.max(...layers.map(l => l.id)) + 1;
  N.name = freeName(layers, L.name.replace(/ copy( \d+)?$/, '').slice(0, 50) + ' copy');
  c.masks.forEach((m, i) => {
    m.id = state.maskSeq++;
    m.layer = N.id;
    if (!i) {
      delete m.op;
      if (m.name === maskNameOf(L)) m.name = maskNameOf(N);
    }
  });
  layers.splice(layers.indexOf(L) + (L.blend === 'behind' ? 0 : 1), 0, N); // those behind are listed the other way round
  masks.push(...c.masks);
  S.layerSel = N.id;
  return { layer: N, why: '' };
}
