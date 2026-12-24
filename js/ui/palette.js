// The command palette (Ctrl or ⌘ K) and the keyboard shortcuts sheet. Moved out of vignette.js without changes.

import { clamp, $, el, icon } from '../core/util.js';
import { store, S, state, __last, dlgBox } from '../core/state.js';
import { APP_NAME, LOOK_AMT0 } from '../core/constants.js';
import { DEF, LOOKS, NAMES } from '../core/model.js';
import { GL } from '../app/gl.js';
import { appEl, invalidate, isPhone, syncAll } from '../app/render.js';
import { commit, redo, undo } from '../app/history.js';
import { SEC } from './components.js';
import { setTool, zoom100, zoomFit, selMask } from './masks.js';
import { addDetected, refineSel, setOvMode } from './refine.js';
import { liftHead } from '../app/lift.js';
import { photoLocked, selLayer } from '../app/layer-stack.js';
import { setLock, togglePhoto } from './layer-list.js';
import { adjustRegion, canReselect, canSelect, deselect, eraseRegion, hasRegion, invertRegion, liftRegion, reselect, selectAll } from './selection.js';
import { setMode } from './simple.js';
import { toggleClaude } from './claude.js';
import { openCarousel } from './templates.js';
import { openVibe } from './vibe.js';
import { deletePhoto, resetEdits } from './photo-menu.js';
import { closeDialog, copySettings, openAbout, openDialog, openExport, openShare, pasteSettings, runAuto } from './actions.js';
import { hooks } from '../core/hooks.js';

// ---- keyboard first: command palette, copy and paste by group, the shortcuts sheet -------------------------------
export const CMD_EXTRA = []; // other modules add their own commands: functions that return a list
export const MODK = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘' : 'Ctrl';
// every action, with where it lives and its key. when() hides what does not apply right now
export function commands() {
  const has = () => !!S.cur,
    pro = () => appEl.dataset.mode === 'pro',
    lib = () => hooks.libVisible(),
    sel = () => lib() && hooks.LV.selecting && hooks.LV.sel.size > 0;
  const T = (id, name) => ({
    g: 'Tools',
    sub: {
      view: 'Edit',
      crop: 'Edit',
      wb: 'Edit',
      heal: 'Edit',
      rect: 'Select',
      ellipse: 'Select',
      lasso: 'Select',
      brush: 'Mask',
      linear: 'Mask',
      radial: 'Mask',
      target: 'Touch',
      paint: 'Touch',
    }[id],
    at: '#g-tools [data-tool="' + id + '"]',
    ic: {
      view: 'hand',
      crop: 'crop',
      wb: 'drop',
      heal: 'heal',
      rect: 'marquee',
      ellipse: 'ellipse',
      lasso: 'lasso',
      brush: 'brush',
      linear: 'linear',
      radial: 'radial',
      target: 'target',
      paint: 'paint',
    }[id],
    name,
    keys: {
      view: 'V',
      crop: 'R',
      wb: 'W',
      heal: 'Q',
      rect: 'S',
      ellipse: 'Shift S',
      lasso: 'L',
      brush: 'K',
      linear: 'M',
      radial: 'Shift M',
      target: 'T',
      paint: 'B',
    }[id],
    when: () => has() && !lib(),
    run: () => {
      if (!pro()) setMode('pro');
      setTool(id);
    },
  });
  /**
   * @typedef {object} Command a row of the command palette
   * @property {string} g its group @property {string} name @property {string} [keys] its shortcut @property {() => any} run
   * @property {() => boolean} [when] shown only when it returns true @property {any} [sub] @property {string} [ic] its icon
   * @property {string | (() => any)} [at] where it lives in the editor (a tab, or a function that finds the element)
   */
  /** @type {Command[]} */
  const out = [
    { g: 'File', name: 'Open photos…', keys: '', run: () => $('#file').click() },
    { g: 'File', name: 'Library', keys: 'G', run: () => hooks.openLibrary(), when: () => !lib() },
    { g: 'File', name: 'Back to the photo', keys: 'Esc', run: () => hooks.closeLibrary(), when: lib },
    { g: 'File', name: 'Export…', keys: 'E', run: () => openExport(), when: () => has() && !lib() },
    { g: 'File', name: 'Share recipe link…', keys: '', run: () => openShare(), when: () => has() && !lib() },
    { g: 'File', name: 'Panorama carousel…', keys: '', run: () => openCarousel(), when: () => has() && !lib() },
    { g: 'Edit', name: 'Undo', keys: MODK + ' Z', run: undo, when: () => has() && !lib() },
    { g: 'Edit', name: 'Redo', keys: MODK + ' Shift Z', run: redo, when: () => has() && !lib() },
    { g: 'Edit', name: 'Auto tone', keys: 'A', run: runAuto, when: () => has() && !lib() },
    { g: 'Edit', name: 'Copy edits…', keys: MODK + ' Shift C', run: copySettings, when: () => has() && !lib() },
    { g: 'Edit', name: 'Paste edits…', keys: MODK + ' Shift V', run: pasteSettings, when: () => has() && !lib() && !!S.clipP },
    { g: 'Edit', name: 'Reset edits', keys: '', run: () => resetEdits(), when: () => has() && !lib() },
    { g: 'File', name: 'Delete photo…', keys: '', run: () => deletePhoto(), when: () => has() && !lib() && !!(S.cur && S.cur.dbid) },
    { g: 'Edit', name: 'Reset all develop settings', keys: '', run: () => hooks.applyDevelop({}, 'Reset develop'), when: () => has() && !lib() },
    T('view', 'Move and zoom'),
    T('crop', 'Crop and straighten'),
    T('wb', 'White balance picker'),
    T('heal', 'Heal dust spots'),
    ...(GL && !S.cull ? [T('rect', 'Select a rectangle'), T('ellipse', 'Select an ellipse'), T('lasso', 'Lasso')] : []),
    { g: 'Select', name: 'Select all', keys: MODK + ' A', run: selectAll, when: canSelect },
    { g: 'Select', name: 'Deselect', keys: MODK + ' D', run: deselect, when: hasRegion },
    { g: 'Select', name: 'Reselect', keys: MODK + ' Shift D', run: reselect, when: canReselect },
    { g: 'Select', name: 'Invert selection', keys: MODK + ' I', run: invertRegion, when: hasRegion },
    { g: 'Select', name: 'Adjust the selection', keys: '', ic: 'overlay', run: adjustRegion, when: hasRegion },
    { g: 'Select', name: 'Copy to a new layer', keys: MODK + ' J', ic: 'copy', run: () => liftRegion(false), when: hasRegion },
    { g: 'Select', name: 'Cut to a new layer', keys: MODK + ' Shift J', ic: 'layers', run: () => liftRegion(true), when: hasRegion },
    { g: 'Select', name: 'Erase the selection', keys: 'Delete', ic: 'erase', run: eraseRegion, when: hasRegion },
    T('brush', 'Brush mask'),
    T('linear', 'Linear gradient'),
    T('radial', 'Radial gradient'),
    T('target', 'Touch to adjust'),
    T('paint', 'Paint light and shadow'),
    { g: 'View', name: 'Before / after', keys: 'Space', run: () => hooks.setBefore(!S.before), when: () => has() && !lib() },
    { g: 'View', name: 'Before / after split', keys: 'Y', run: () => hooks.setSplit(!S.splitOn), when: () => has() && !lib() },
    {
      g: 'View',
      name: 'Compare with the base photo',
      run: () => hooks.compareBase(),
      when: () => has() && !lib() && GL && !!(S.cur && S.cur.lib && S.cur.lib.base),
    },
    { g: 'View', name: 'Clipping warnings', keys: 'J', run: () => hooks.setClip(S.clip ? 0 : 3), when: () => has() && !lib() },
    { g: 'View', name: 'Fit or 100%', keys: 'Z', run: () => (S.zoom == null ? zoom100() : zoomFit()), when: () => has() && !lib() },
    {
      g: 'View',
      name: 'Histogram or waveform',
      keys: 'H',
      run: () => hooks.setScope(S.scope === 'hist' ? 'wave' : 'hist'),
      when: () => has() && !lib() && pro(),
    },
    {
      g: 'View',
      name: 'Mask overlay',
      keys: 'O',
      run: () => {
        S.overlay = !S.overlay;
        syncAll();
        invalidate(1);
      },
      when: () => has() && !lib() && pro(),
    },
    { g: 'View', name: 'Cull: one photo at a time', keys: 'C', run: () => hooks.setCull(!S.cull), when: () => has() && !lib() },
    { g: 'View', name: 'Simple mode', keys: '', run: () => setMode('simple'), when: pro },
    { g: 'View', name: 'Pro mode', keys: '', run: () => setMode('pro'), when: () => !pro() },
    { g: 'View', name: 'Light or dark theme', keys: '', run: () => hooks.setTheme(appEl.dataset.theme === 'light' ? 'dark' : 'light') },
    { g: 'Claude', name: 'Open or close Claude', keys: '/', run: () => toggleClaude(), when: () => !!S.sample && !lib() },
    { g: 'Looks', name: 'Match a vibe from a picture…', keys: '', run: () => openVibe(), when: () => has() && !lib() },
    { g: 'Library', name: 'Select all', keys: MODK + ' A', run: hooks.libSelAll, when: lib },
    { g: 'Library', name: 'Select none', keys: MODK + ' D', run: hooks.libSelNone, when: () => lib() && hooks.LV.sel.size > 0 },
    { g: 'Library', name: 'Invert selection', keys: MODK + ' I', run: hooks.libSelInvert, when: lib },
    ...hooks.LIB_SEL_BY.map(([name, fn]) => ({ g: 'Library', name: 'Select ' + name.toLowerCase(), keys: '', run: () => hooks.libSelBy(fn), when: lib })),
    { g: 'Library', name: 'Edit as a set…', keys: '', run: () => hooks.openSet([...hooks.LV.sel]), when: () => sel() && hooks.LV.sel.size >= 2 },
    { g: 'Library', name: 'Sync settings…', keys: '', run: () => hooks.libSyncDialog([...hooks.LV.sel]), when: sel },
    { g: 'Library', name: 'Match look…', keys: '', run: () => hooks.libMatchDialog([...hooks.LV.sel]), when: () => sel() && hooks.LV.sel.size >= 2 },
    { g: 'Library', name: 'Export selected…', keys: '', run: () => hooks.libExportDialog([...hooks.LV.sel]), when: sel },
    { g: 'Help', name: 'Keyboard shortcuts', keys: '?', run: openKeys },
    { g: 'Help', name: 'About ' + APP_NAME, keys: '', run: openAbout },
  ];
  // where each lives on screen (lit while it is the highlighted result) and its icon
  const WHERE = {
    'Open photos…': ['#b-open', 'open'],
    Library: ['#b-lib', 'grid'],
    'Export…': ['#b-export', 'export'],
    'Share recipe link…': ['#b-share', 'link'],
    Undo: ['#b-undo', 'undo'],
    Redo: ['#b-redo', 'redo'],
    'Auto tone': ['#b-auto', 'wand'],
    'Copy edits…': ['#b-copy', 'copy'],
    'Paste edits…': ['#b-paste', 'paste'],
    'Reset edits': [null, 'reset'],
    'Delete photo…': [null, 'trash'],
    'Before / after': ['#b-before', 'before'],
    'Before / after split': ['#b-split', 'split'],
    'Clipping warnings': ['#b-clip', 'clip'],
    'Fit or 100%': ['#b-one', 'one'],
    'Histogram or waveform': ['#scope-mode'],
    'Cull: one photo at a time': ['#b-cull', 'star'],
    'Simple mode': ['#mode-seg [data-m="simple"]'],
    'Pro mode': ['#mode-seg [data-m="pro"]'],
    'Light or dark theme': ['#b-theme', 'contrast'],
    'Open or close Claude': ['#b-claude', 'sparkle'],
    'Keyboard shortcuts': ['#b-keys', 'keys'],
    ['About ' + APP_NAME]: ['#b-about', 'info'],
  };
  for (const c of out) {
    const w = WHERE[c.name];
    if (w) {
      if (w[0] && !c.at) c.at = w[0];
      if (w[1] && !c.ic) c.ic = w[1];
    }
  }
  // panels: the tabs of both sides, and every section in them
  const tabName = {};
  for (const [id, n] of hooks.LTABS.concat(hooks.RTABS)) tabName[id] = n;
  for (const [side, tabs] of [
    ['l', hooks.LTABS],
    ['r', hooks.RTABS],
  ])
    for (const [id, n] of tabs)
      out.push({
        g: 'Panels',
        name: n,
        sub: side === 'l' ? 'Left' : 'Right',
        ic: 'layout',
        at: '#' + side + 'tabs [data-tab="' + id + '"]',
        keys: '',
        when: () => has() && !lib(),
        run: () => showPanel(id),
      });
  for (const id in SEC) {
    const s = SEC[id];
    if (!s.home || !s.el.isConnected || (s.glOnly && !GL)) continue;
    const tab = s.home.split(':')[1],
      h = s.el.querySelector('h3 .hd > span'),
      full = (h && h.textContent) || s.title;
    if (full === tabName[tab]) continue;
    out.push({
      g: 'Panels',
      name: full,
      sub: tabName[tab],
      ic: 'layout',
      at: () => s.el.querySelector('h3'),
      keys: '',
      when: () => has() && !lib(),
      run: () => showPanel(tab, id),
    });
  }
  for (const f of CMD_EXTRA) for (const c of f()) out.push(c);
  // every look, and every slider of the Develop panel by name
  for (const L of LOOKS)
    if (L.id !== 'none' && !L.legacy)
      out.push({
        g: 'Looks',
        name: 'Look: ' + L.name,
        sub: L.fam,
        ic: 'looks',
        keys: '',
        when: () => has() && !lib(),
        run: () => {
          state.P.look = L.id;
          if (state.P.lookAmt < 30) state.P.lookAmt = LOOK_AMT0;
          state.P.lookMood = 0;
          syncAll();
          invalidate(0);
          commit('Look ' + L.name);
        },
      });
  const secOf = inp => {
    const e = inp.closest('.sec');
    for (const id in SEC) if (SEC[id].el === e) return SEC[id].title;
    return '';
  };
  for (const k of Object.keys(NAMES)) {
    const inp = typeof DEF[k] === 'number' && k !== 'fxSeed' && document.getElementById('sl-' + k);
    if (inp)
      out.push({
        g: 'Sliders',
        name: 'Adjust ' + NAMES[k],
        sub: secOf(inp),
        ic: 'set',
        at: () => inp.parentElement,
        keys: '',
        when: () => has() && !lib() && pro(),
        run: () => focusSlider(k),
      });
  }
  return out.filter(c => !c.when || c.when());
}
// open a panel tab (and a section in it): the right tab on a desktop, the matching tab of the drawer on a phone
function showPanel(tab, secId) {
  if (appEl.dataset.mode !== 'pro') setMode('pro');
  if (isPhone()) {
    if (appEl.dataset.drawer === 'min') hooks.setDrawer('mid');
    hooks.setMobileTab(secId && hooks.MTABS.includes(secId) ? secId : tab === 'develop' ? 'light' : tab);
  } else {
    const left = hooks.LTABS.some(t => t[0] === tab),
      c = appEl.classList;
    if (left && c.contains('hide-l')) hooks.setPanels(false, c.contains('hide-r'));
    else if (!left && c.contains('hide-r')) hooks.setPanels(c.contains('hide-l'), false);
    const b = $('#' + (left ? 'l' : 'r') + 'tabs [data-tab="' + tab + '"]');
    if (b) b.click();
  }
  const s = secId && SEC[secId];
  if (!s) return;
  if (s.el.classList.contains('shut')) s.el.querySelector('h3').click();
  s.el.scrollIntoView({ block: 'start', behavior: state.reduceMotion ? 'auto' : 'smooth' });
}
// light up where the highlighted result lives, when it is on screen
function palLight(c) {
  for (const e of document.querySelectorAll('.pal-hl')) e.classList.remove('pal-hl');
  if (!c || !c.at) return;
  /** @type {any} */
  let e = null;
  try {
    e = typeof c.at === 'function' ? c.at() : document.querySelector(c.at);
  } catch (x) {}
  if (e && e.getClientRects().length && !e.closest('[hidden]')) e.classList.add('pal-hl');
}
const PAL_RECENT = 6;
export function focusSlider(k) {
  const inp = document.getElementById('sl-' + k);
  if (!inp) return false;
  const tr = /** @type {HTMLElement} */ (/** @type {HTMLElement} */ (inp.parentElement).querySelector('.tr'));
  const sec = inp.closest('.sec');
  if (sec && sec.classList.contains('shut')) /** @type {HTMLElement} */ (sec.querySelector('h3')).click();
  if (appEl.dataset.mode === 'pro' && typeof hooks.setRightTab === 'function' && !inp.offsetParent) hooks.setRightTab('develop');
  tr.scrollIntoView({ block: 'center', behavior: state.reduceMotion ? 'auto' : 'smooth' });
  tr.focus({ preventScroll: true });
  return true;
}
// fuzzy match: every typed letter in order; word starts and runs score higher, shorter names win ties
export function fuzzy(q, s) {
  q = q.toLowerCase().trim();
  if (!q) return 1;
  s = s.toLowerCase();
  let i = 0,
    score = 0,
    run = 0,
    last = -2;
  for (let j = 0; j < s.length && i < q.length; j++) {
    if (q[i] === ' ') {
      i++;
      j--;
      continue;
    }
    if (s[j] === q[i]) {
      const start = j === 0 || /[\s:/(-]/.test(s[j - 1]);
      run = j === last + 1 ? run + 1 : 0;
      score += 1 + (start ? 6 : 0) + run * 3;
      last = j;
      i++;
    }
  }
  return i < q.length ? 0 : score - s.length * 0.02;
}
export function openPalette() {
  if ($('#pal')) {
    closePalette();
    return;
  }
  const back = el('div', 'pal-bg'),
    box = el('div', 'pal'),
    bar = el('div', 'pal-bar'),
    inp = el('input', 'pal-in'),
    list = el('div', 'pal-l');
  back.id = 'pal';
  inp.type = 'text';
  inp.placeholder = 'Search commands, tools and panels…';
  inp.setAttribute('aria-label', 'Search commands, tools and panels');
  inp.setAttribute('role', 'combobox');
  inp.setAttribute('aria-controls', 'pal-l');
  inp.setAttribute('aria-expanded', 'true');
  inp.autocomplete = 'off';
  inp.spellcheck = false;
  bar.append(icon('loupe'), inp);
  list.id = 'pal-l';
  list.setAttribute('role', 'listbox');
  box.append(bar, list, el('div', 'pal-f', '↑ ↓ to move  ·  Enter to run  ·  Esc to close'));
  back.appendChild(box);
  appEl.appendChild(back);
  $('#b-search').classList.add('on');
  const all = commands();
  let rows = [],
    at = 0;
  const ret = document.activeElement;
  const recent = store
    .get('palRecent', [])
    .map(n => all.find(c => c.name === n))
    .filter(Boolean);
  const draw = () => {
    const q = inp.value.trim();
    if (q) {
      rows = all.map(c => ({ c, s: fuzzy(q, c.name + (c.sub ? ' ' + c.sub : '')) + (fuzzy(q, c.g) > 0 && q.length > 2 ? 0.5 : 0) })).filter(r => r.s > 0);
      rows.sort((a, b) => b.s - a.s);
    } else rows = recent.map(c => ({ c, g: 'Recent' })).concat(all.filter(c => recent.indexOf(c) < 0).map(c => ({ c, g: c.g })));
    rows = rows.slice(0, 60);
    at = clamp(at, 0, Math.max(0, rows.length - 1));
    list.textContent = '';
    let g = null;
    rows.forEach((r, i) => {
      if (!q && r.g !== g) {
        g = r.g;
        list.appendChild(el('div', 'pal-g', g));
      }
      const it = el('div', 'pal-i' + (i === at ? ' on' : ''));
      it.setAttribute('role', 'option');
      it.id = 'pal-o' + i;
      it.setAttribute('aria-selected', i === at ? 'true' : 'false');
      const ic = el('span', 'pal-ic');
      if (r.c.ic) ic.appendChild(icon(r.c.ic));
      it.append(ic, el('span', 'pal-n', r.c.name), el('span', 'pal-p', r.c.g + (r.c.sub ? ' › ' + r.c.sub : '')));
      if (r.c.keys) {
        const k = el('span', 'pal-k');
        r.c.keys.split(' ').forEach(p => k.appendChild(el('kbd', null, p)));
        it.appendChild(k);
      }
      it.onpointerdown = e => {
        e.preventDefault();
        run(i);
      };
      it.onpointermove = () => {
        if (at !== i) {
          at = i;
          mark();
        }
      };
      list.appendChild(it);
    });
    if (!rows.length) list.appendChild(el('div', 'pal-e', 'Nothing matches'));
    inp.setAttribute('aria-activedescendant', rows.length ? 'pal-o' + at : '');
    palLight(rows[at] && rows[at].c);
  };
  const mark = () => {
    list.querySelectorAll('.pal-i').forEach((e, i) => {
      e.classList.toggle('on', i === at);
      e.setAttribute('aria-selected', i === at ? 'true' : 'false');
    });
    const o = list.querySelector('.pal-i.on');
    if (o) o.scrollIntoView({ block: 'nearest' });
    inp.setAttribute('aria-activedescendant', o ? o.id : '');
    palLight(rows[at] && rows[at].c);
  };
  const run = i => {
    const r = rows[i];
    closePalette(true);
    if (!r) return;
    __last.palette = r.c.name;
    store.set('palRecent', [r.c.name].concat(store.get('palRecent', []).filter(n => n !== r.c.name)).slice(0, PAL_RECENT));
    try {
      r.c.run();
    } catch (e) {
      console.warn('command', e);
    }
  };
  inp.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      at = clamp(at + (e.key === 'ArrowDown' ? 1 : -1), 0, rows.length - 1);
      mark();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(at);
    } else if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
      e.preventDefault();
      closePalette();
    }
  });
  inp.addEventListener('input', () => {
    at = 0;
    draw();
  });
  back.addEventListener('pointerdown', e => {
    if (e.target === back) {
      e.preventDefault();
      closePalette();
    }
  });
  back._ret = ret;
  draw();
  inp.focus();
}
function closePalette(running) {
  const p = $('#pal');
  if (!p) return;
  p.remove();
  palLight(null);
  const b = $('#b-search');
  if (b) b.classList.remove('on');
  if (!running && p._ret && p._ret.focus) p._ret.focus();
}

// ---- the shortcuts sheet, grouped ------------------------------------------------------------------------------
export function openKeys() {
  const b = el('div', 'keysheet');
  const G = [
    [
      'Anywhere',
      [
        [MODK + ' K', 'Command palette: every action'],
        ['?', 'This sheet'],
        ['/', 'Open or close Claude'],
        ['G', 'Library'],
        ['Esc', 'Close, cancel, back'],
      ],
    ],
    [
      'Compare',
      [
        ['Space', 'Before / after (tap toggles, hold peeks)'],
        ['\\', 'Hold to peek at the original'],
        ['Y', 'Before / after split'],
        ['J', 'Clipping warnings'],
        ['Z', 'Fit or 100%'],
        [MODK + ' 0  ' + MODK + ' 1', 'Fit, 100%'],
        ['H', 'Hold and drag to pan; tap: histogram or waveform'],
      ],
    ],
    [
      'Tools (Pro)',
      [
        ['V', 'Move and zoom'],
        ['R', 'Crop and straighten'],
        ['W', 'White balance picker'],
        ['K', 'Brush mask (K is Claude in Simple)'],
        ['M  Shift M', 'Linear, radial gradient'],
        ['T', 'Touch to adjust'],
        ['B', 'Paint light and shadow'],
        ['[  ]', 'Brush size'],
        ['X', 'Brush erase'],
        ['O', 'Mask overlay'],
      ],
    ],
    [
      'Select (Pro)',
      [
        ['S  Shift S', 'Rectangle, ellipse'],
        ['L', 'Lasso'],
        ['Shift  Alt', 'As a drag starts: add, subtract (both: intersect)'],
        ['Shift  Alt', 'While dragging: square or round, from the centre'],
        ['← → ↑ ↓', 'Move the selection by a pixel (Shift: 10)'],
        ['Drag inside', 'Move the outline (click beside it: deselect)'],
        [MODK + ' Alt drag', 'Inside: cut the pixels to a layer and move them (Shift: a copy)'],
        [MODK + ' A  ' + MODK + ' D', 'Select all, deselect'],
        [MODK + ' Shift D', 'Reselect'],
        [MODK + ' I', 'Invert'],
        [MODK + ' J  ' + MODK + ' Shift J', 'Copy, cut to a new layer'],
        ['Delete', 'Erase'],
      ],
    ],
    [
      'Layers list (Pro)',
      [
        ['Alt ↑ ↓', 'Move the layer up or down'],
        ['↑ ↓', 'Go from row to row'],
        ['F2', 'Rename the layer (or double-click its name)'],
      ],
    ],
    [
      'Edit',
      [
        ['A', 'Auto tone'],
        [MODK + ' Z', 'Undo'],
        [MODK + ' Shift Z', 'Redo'],
        [MODK + ' .', 'Hide or show the panels (Shift: filmstrip too)'],
        [MODK + ' Shift C', 'Copy edits, by group'],
        [MODK + ' Shift V', 'Paste edits, by group'],
        ['E', 'Export'],
      ],
    ],
    [
      'Sliders',
      [
        ['Tab  Shift Tab', 'Move between controls and sliders'],
        ['← →', 'Step'],
        ['Shift ← →', 'Five steps'],
        ['Alt ← →', 'Finest step'],
        ['Page Up  Page Down', 'Ten steps'],
        ['Home', 'Back to the default'],
        ['Enter or a digit', 'Type a value'],
        ['Double-click', 'Reset'],
      ],
    ],
    [
      'Rate and cull',
      [
        ['C', 'Cull: one photo at a time'],
        ['0 – 5', 'Stars'],
        ['P  X  U', 'Pick, reject, clear'],
        ['6 – 9', 'Colour label'],
        ['N', 'Auto-advance'],
        ['← →', 'Previous, next photo'],
      ],
    ],
    [
      'Library selection',
      [
        [MODK + ' A', 'Select all'],
        [MODK + ' D', 'Select none'],
        [MODK + ' I', 'Invert selection'],
        [MODK + ' click  Shift click', 'Add one, add a range'],
        ['Drag', 'Select with a box'],
        [MODK + ' drag  Shift drag', 'Add with a box'],
        ['Alt drag', 'Take away with a box'],
      ],
    ],
  ];
  for (const [title, rows] of G) {
    const sec = el('section', 'ks');
    sec.appendChild(el('h3', null, title));
    const g = el('div', 'keys');
    for (const [k, t] of rows) {
      const kc = el('span');
      k.split('  ').forEach((s, i) => {
        if (i) kc.appendChild(document.createTextNode(' '));
        s.split(' ').forEach((p, j) => {
          if (j) kc.appendChild(document.createTextNode(' '));
          kc.appendChild(el('kbd', null, p));
        });
      });
      g.append(kc, el('span', null, t));
    }
    sec.appendChild(g);
    b.appendChild(sec);
  }
  openDialog('Keyboard shortcuts', b);
  dlgBox().classList.add('wide2');
}
window.addEventListener(
  'keydown',
  e => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (document.querySelector('.dlg')) closeDialog();
      openPalette();
    }
  },
  true,
);

// the Masks commands (refine.js cannot import this module: palette.js reaches it through simple.js and interactions.js)
const hasLayer = () => !!selLayer();
const canLift = () => !!selMask() && !liftHead(state.P.masks, S.sel).why;
CMD_EXTRA.push(() =>
  S.cur && !hooks.libVisible() && appEl.dataset.mode === 'pro' && GL
    ? [
        {
          g: 'Masks',
          name: 'Select skin',
          keys: '',
          run: () => {
            addDetected('skin');
          },
        },
        {
          g: 'Masks',
          name: 'Select sky (refined)',
          keys: '',
          run: () => {
            addDetected('sky');
          },
        },
        {
          g: 'Masks',
          name: 'Select subject (refined)',
          keys: '',
          run: () => {
            addDetected('subject');
          },
        },
        { g: 'Masks', name: 'Refine mask edge', keys: '', run: refineSel, when: () => !!(selMask() && selMask().raster) },
        { g: 'Masks', name: 'Copy mask to layer', keys: '', run: () => hooks.selectionToLayer(S.sel), when: canLift },
        { g: 'Masks', name: 'Cut mask to layer', keys: '', run: () => hooks.selectionToLayer(S.sel, { cut: true }), when: canLift },
        { g: 'Layers', name: 'Rename layer', keys: 'F2', ic: 'text', run: () => hooks.layerCommands.rename(), when: hasLayer },
        { g: 'Layers', name: 'Move layer up', keys: 'Alt ↑', ic: 'layers', run: () => hooks.layerCommands.step(-1), when: hasLayer },
        { g: 'Layers', name: 'Move layer down', keys: 'Alt ↓', ic: 'layers', run: () => hooks.layerCommands.step(1), when: hasLayer },
        { g: 'Layers', name: 'Duplicate layer', keys: '', ic: 'copy', run: () => hooks.layerCommands.duplicate(), when: hasLayer },
        { g: 'Layers', name: 'Delete layer', keys: '', ic: 'trash', run: () => hooks.layerCommands.remove(), when: hasLayer },
        { g: 'Layers', name: 'Unlock the Background', keys: '', ic: 'unlock', run: () => setLock(false), when: () => !!S.cur && photoLocked() },
        { g: 'Layers', name: 'Lock the Background', keys: '', ic: 'lock', run: () => setLock(true), when: () => !!S.cur && !photoLocked() },
        { g: 'Layers', name: 'Show or hide the photo', keys: '', ic: 'eye', run: togglePhoto, when: () => !!S.cur && !!state.P.bg },
        { g: 'Masks', name: 'Overlay: red', keys: '', run: () => setOvMode('red') },
        { g: 'Masks', name: 'Overlay: white on black', keys: '', run: () => setOvMode('bw') },
        { g: 'Masks', name: 'Overlay: marching edge', keys: '', run: () => setOvMode('edge') },
      ].filter(c => !c.when || c.when())
    : [],
);
