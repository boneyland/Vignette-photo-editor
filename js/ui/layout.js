// The tabs and the layout: the left and right tabs, the phone's tab row and bottom sheet, layout() and the tab helpers
// that the rest of the editor uses (docs/es-modules-migration.md, step 4.7). Moved out of vignette.js without changes;
// rtabIs() and showMasksPanel() came with them, since they read the tab state.
import { $, el, icon, clamp } from '../core/util.js';
import { store, S, state, __last } from '../core/state.js';
import { GL } from '../app/gl.js';
import { viewEl, appEl, isPhone, invalidate, schedule, syncers } from '../app/render.js';
import { SEC } from './components.js';
import { setTool } from './masks.js';
import { drawCurve, wheelDraws } from './panels.js';
// ---- tabs and layout -------------------------------------------------------------------------------------------
export const LTABS = [
  ['looks', 'Looks'],
  ['presets', 'Presets'],
  ['history', 'History'],
  ['snaps', 'Snapshots'],
];
export const RTABS = [
  ['develop', 'Develop'],
  ['masks', 'Masks'],
  ['layers', 'Layers'],
  ['geo', 'Crop'],
  ['frame', 'Frame'],
];
export const MTABS = [
  'strip',
  'tools',
  'looks',
  'light',
  'hdr',
  'color',
  'curve',
  'hsl',
  'grade',
  'detail',
  'lens',
  'fx',
  'masks',
  'layers',
  'geo',
  'frame',
  'presets',
  'history',
  'snaps',
];
let ltab = store.get('ltab', 'looks'),
  rtab = 'develop',
  mtab = 'looks';
export function buildTabs() {
  const mk = (host, tabs, get, set) => {
    tabs.forEach(([id, name]) => {
      const b = el('button', 'tab', name);
      b.type = 'button';
      b.dataset.tab = id;
      b.onclick = () => set(id);
      host.appendChild(b);
    });
  };
  mk(
    $('#ltabs'),
    LTABS,
    () => ltab,
    id => {
      ltab = id;
      store.set('ltab', id);
      layout();
    },
  );
  mk(
    $('#rtabs'),
    RTABS,
    () => rtab,
    id => setRightTab(id),
  );
  const mt = $('#mtabs');
  MTABS.forEach(id => {
    const b = el('button', 'tab', id === 'strip' ? 'Photos' : id === 'tools' ? 'Tools' : id === 'geo' ? 'Crop' : SEC[id].title);
    b.type = 'button';
    b.dataset.tab = id;
    b.onclick = () => {
      if (appEl.dataset.drawer === 'min') setDrawer('mid');
      setMobileTab(id);
    };
    mt.appendChild(b);
  });
  buildDrawerHandle(mt);
  buildToolsTab();
}
// the desktop toolbar's tools (#g-tools in index.html), which a phone has no room for
const toolsSec = el('section', 'sec');
toolsSec.id = 'sec-tools';
const TOOL_NAMES = {
  view: 'Move',
  crop: 'Crop',
  wb: 'White bal.',
  heal: 'Heal',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  lasso: 'Lasso',
  brush: 'Brush',
  linear: 'Linear',
  radial: 'Radial',
  target: 'Adjust',
  paint: 'Paint light',
};
function buildToolsTab() {
  const body = el('div', 'body');
  for (const grp of $('#g-tools').querySelectorAll('.grp')) {
    const name = grp.getAttribute('aria-label'),
      row = el('div', 'madd');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', name);
    for (const from of grp.querySelectorAll('[data-tool]')) {
      const t = from.dataset.tool;
      if (!GL && !/^(view|crop|wb)$/.test(t)) continue; // as setTool() has it
      const b = el('button');
      b.type = 'button';
      b.dataset.tool = t;
      b.setAttribute('aria-label', from.getAttribute('aria-label'));
      b.append(icon(from.querySelector('use').getAttribute('href').slice(3)), el('span', null, TOOL_NAMES[t]));
      b.onclick = () => setTool(S.tool === t ? 'view' : t);
      syncers.push(() => {
        b.classList.toggle('on', S.tool === t);
        b.setAttribute('aria-pressed', String(S.tool === t));
      });
      row.appendChild(b);
    }
    if (row.firstChild) body.append(el('p', 'tgh', name), row);
  }
  toolsSec.appendChild(body);
}
// phone Pro: the controls are a bottom sheet. Its handle drags it down to just the tab row (the whole screen for the photo)
// or up for more rows; a tap toggles between the tab row and the normal height
const DRAWER = { min: 0, mid: 0.3, max: 0.58 };
export function setDrawer(st, quiet) {
  if (!(st in DRAWER)) st = 'mid';
  appEl.dataset.drawer = st;
  store.set('drawer', st);
  const d = $('#drawer');
  if (d) d.style.flexBasis = '';
  const h = $('#dhandle');
  if (h) {
    h.setAttribute('aria-expanded', st === 'min' ? 'false' : 'true');
    h.setAttribute('aria-label', st === 'min' ? 'Show the controls' : 'Hide the controls');
  }
  __last.drawer = st;
  if (!quiet) invalidate(2);
}
function buildDrawerHandle(mt) {
  const h = el('button');
  h.type = 'button';
  h.id = 'dhandle';
  mt.parentNode.insertBefore(h, mt);
  setDrawer(store.get('drawer', 'mid'), true);
  let y0 = null,
    h0 = 0,
    moved = false;
  const main = $('#main'),
    dr = $('#drawer');
  h.addEventListener('pointerdown', e => {
    y0 = e.clientY;
    moved = false;
    h0 = appEl.dataset.drawer === 'min' ? 0 : dr.getBoundingClientRect().height;
    h.setPointerCapture(e.pointerId);
  });
  h.addEventListener('pointermove', e => {
    if (y0 == null) return;
    const dy = e.clientY - y0;
    if (Math.abs(dy) > 6) moved = true;
    if (!moved) return;
    const mh = main.getBoundingClientRect().height,
      nh = clamp(h0 - dy, 0, mh * 0.7);
    appEl.dataset.drawer = 'drag';
    dr.style.flexBasis = nh + 'px';
    invalidate(2);
  });
  const end = e => {
    if (y0 == null) return;
    const dy = e.clientY - y0;
    y0 = null;
    if (!moved) {
      setDrawer(appEl.dataset.drawer === 'min' ? 'mid' : 'min');
      return;
    }
    const mh = main.getBoundingClientRect().height,
      f = clamp(h0 - dy, 0, mh) / mh;
    setDrawer(f < 0.15 ? 'min' : f < 0.44 ? 'mid' : 'max');
  };
  h.addEventListener('pointerup', end);
  h.addEventListener('pointercancel', end);
}
function tabTool(id) {
  if (id !== 'layers') S.layerMask = null;
  if (id === 'geo' && S.tool !== 'crop') setTool('crop');
  else if (id === 'frame' && S.tool !== 'frame') setTool('frame', true);
  else if (id === 'layers' && S.tool !== 'layer' && GL) setTool('layer', true);
  else if ((id !== 'geo' && S.tool === 'crop') || (id !== 'frame' && S.tool === 'frame') || (id !== 'layers' && S.tool === 'layer')) setTool('view');
}
export function setRightTab(id) {
  rtab = id;
  layout();
  tabTool(id);
}
export function setMobileTab(id) {
  mtab = id;
  layout();
  tabTool(id);
  const b = $('#mtabs').querySelector('[data-tab="' + id + '"]');
  if (b && b.scrollIntoView) b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: state.reduceMotion ? 'auto' : 'smooth' });
}
const stripSec = el('section', 'sec');
stripSec.id = 'sec-strip';
export function cropTab(on) {
  // the crop tool opens the Crop tab and, when it ends, goes back to where the person was
  if (on) {
    if (isPhone()) {
      if (mtab !== 'geo') {
        mtab = 'geo';
        layout();
      }
    } else if (rtab !== 'geo') {
      rtab = 'geo';
      layout();
    }
  } else {
    if (isPhone()) {
      if (mtab === 'geo') {
        mtab = 'light';
        layout();
      }
    } else if (rtab === 'geo') {
      rtab = 'develop';
      layout();
    }
  }
}
export function layout() {
  const ph = isPhone(),
    dr = $('#drawer'),
    ls = $('#lscroll'),
    rs = $('#rscroll');
  if (ph) {
    for (const id in SEC) {
      if (SEC[id].el.parentNode !== dr) dr.appendChild(SEC[id].el);
      SEC[id].el.classList.toggle('cur', id === mtab);
    }
    if (stripSec.parentNode !== dr) {
      dr.appendChild(stripSec);
      stripSec.appendChild($('#strip'));
    }
    stripSec.classList.toggle('cur', mtab === 'strip');
    if (toolsSec.parentNode !== dr) dr.appendChild(toolsSec);
    toolsSec.classList.toggle('cur', mtab === 'tools');
    if ($('#scope').parentNode !== viewEl) viewEl.appendChild($('#scope'));
    $('#mtabs')
      .querySelectorAll('.tab')
      .forEach(b => b.classList.toggle('on', b.dataset.tab === mtab));
  } else {
    for (const id in SEC) {
      const [side, tab] = SEC[id].home.split(':'),
        host = side === 'l' ? ls : rs;
      if (SEC[id].el.parentNode !== host) host.appendChild(SEC[id].el);
      SEC[id].el.classList.remove('cur');
      SEC[id].el.hidden = tab !== (side === 'l' ? ltab : rtab);
    }
    if ($('#strip').parentNode !== $('#stage')) $('#stage').appendChild($('#strip'));
    if ($('#scope').parentNode !== $('#right')) $('#right').insertBefore($('#scope'), $('#rtabs'));
    $('#ltabs')
      .querySelectorAll('.tab')
      .forEach(b => b.classList.toggle('on', b.dataset.tab === ltab));
    $('#rtabs')
      .querySelectorAll('.tab')
      .forEach(b => b.classList.toggle('on', b.dataset.tab === rtab));
  }
  if (ph) for (const id in SEC) SEC[id].el.hidden = false;
  S.maskPanel = ph ? mtab === 'masks' : rtab === 'masks';
  if (!GL)
    for (const id in SEC)
      if (SEC[id].glOnly) {
        SEC[id].el.hidden = true;
        const t = $('#mtabs').querySelector('[data-tab="' + id + '"]');
        if (t) t.hidden = true;
      }
  drawCurve();
  wheelDraws.forEach(f => f());
  invalidate(2);
}
export function rtabIs(id) {
  return rtab === id;
}
export function showMasksPanel() {
  if (appEl.dataset.mode !== 'pro') return;
  if (isPhone()) {
    if (mtab !== 'masks') setMobileTab('masks');
  } else if (rtab !== 'masks') setRightTab('masks');
}

// ---- theme ----
export function setTheme(t) {
  appEl.dataset.theme = t === 'light' ? 'light' : 'dark';
  store.set('theme', appEl.dataset.theme);
  const b = $('#b-theme');
  if (b) b.classList.toggle('on', t === 'light');
  document.querySelectorAll('#simple .dialw').forEach((/** @type {HTMLElement & { draw?: () => void }} */ d) => d.draw && d.draw());
  schedule();
}
