// The library's selection bar: rate, flag, label, album, sync, match, quick develop, stack, export, copy, delete, and the
// dialogs behind them; withPhoto() and deliver() are shared with batch and templates (docs/es-modules-migration.md,
// step 4.6). Moved out of vignette.js without changes.
import { $, el, icon, clamp, sub, ctx2d } from '../core/util.js';
import { APP_SLUG } from '../core/constants.js';
import { store, S, state, LIB, __last } from '../core/state.js';
import { DEF, DEVELOP_KEYS, LOOKS, autoParams, cloneP, computeStats, lookById, rangeOf, recipeDiff } from '../core/model.js';
import { exifLine } from '../core/analysis.js';
import { GL } from '../app/gl.js';
import { appEl, syncAll, invalidate, settleAnims } from '../app/render.js';
import { LABELS, labelCol, uid, libMeta, libSave, smallCanvas, libDirty } from '../app/library.js';
import { STACK, STACK_SCALES, STACK_METHODS, stackPhotos, freeBase } from '../app/stacking.js';
import { renderExport, exportZip } from '../app/export.js';
import { asked, curP, makeImage } from '../app/photos.js';
import { commit, pushStep } from '../app/history.js';
import { histFreeAll, maskRest } from '../app/hist-store.js';
import { seg } from './components.js';
import { openDialog, closeDialog, fmtBytes, copySettings, mergeGroups } from './actions.js';
import { pasteMany, resetMany } from './photo-menu.js';
import { openCompare, openSurvey } from './cull.js';
import { openStory } from './templates.js';
import {
  LV,
  libAlbums,
  libFiltered,
  libLoad,
  libTurn,
  libUnload,
  libSetMeta,
  libSelAll,
  libSelNone,
  libSelInvert,
  libStill,
  libRefilter,
  setLibSelecting,
  renderLibrary,
  syncLibButton,
} from './library.js';
import { toast } from './toast.js';
import { renderStrip } from './panels.js';
import { libOriginal, dropImages, FOLD, folderPump } from '../app/folders.js';
import { cullAvailable, cullDialog } from './assist.js';
import { hooks } from '../core/hooks.js';

// ---- the selection bar: rate, flag, label, album, sync, match, quick develop, export, copy, delete ----
export function renderLibFoot() {
  const f = LIB.foot;
  if (!f) return;
  const n = LV.sel.size,
    focus = f.contains(document.activeElement) && document.activeElement ? document.activeElement.id : '';
  f.hidden = !LV.selecting;
  f.textContent = '';
  LIB.footItems = [];
  if (!LV.selecting) return;
  const list = [...LV.sel],
    still = libStill(list), // a menu of the bar can stay open while the selection changes
    set = (fn, label) => {
      const now = still();
      if (now.length) libSetMeta(now, fn, label);
    };
  f.appendChild(el('span', 'lcount', n ? n + ' selected' : 'Tap photos to select'));
  const shown = libFiltered().length,
    qs = el('div', 'lqsel');
  qs.setAttribute('role', 'group');
  qs.setAttribute('aria-label', 'Selection');
  [
    ['select', 'All', libSelAll, 'lib-sel-all', n >= shown],
    ['x', 'None', libSelNone, 'lib-sel-none', !n],
    ['invert', 'Invert', libSelInvert, 'lib-sel-inv', !shown],
  ].forEach(([ic, label, fn, id, off]) => {
    const b = el('button', 'lact');
    b.type = 'button';
    b.id = id;
    b.append(icon(ic), el('span', null, label));
    b.disabled = off;
    b.onclick = fn;
    qs.appendChild(b);
  });
  f.appendChild(qs);
  // every action below can fold into More when the bar is too wide for the window (libFootFit)
  const act = (ic, label, fn, id, need) => {
    const b = el('button', 'lact');
    b.type = 'button';
    if (id) b.id = id;
    b.append(typeof ic === 'string' ? icon(ic) : ic, el('span', null, label));
    b.disabled = n < (need || 1);
    b.onclick = () => {
      const now = still();
      if (now.length >= (need || 1)) fn(now);
    };
    f.appendChild(b);
    LIB.footItems.push({ b, label });
    return b;
  };
  // stars and colour labels fold into one button each, with a small menu
  const same = k => {
    const v = list.length ? list[0].lib[k] : null;
    return list.every(i => i.lib[k] === v) ? v : null;
  };
  const rate = act(
    'star',
    'Rate',
    () =>
      libPop(rate, 'rate', it => {
        const r0 = same('rating');
        for (let r = 5; r >= 1; r--)
          it(
            null,
            '★'.repeat(r) + '☆'.repeat(5 - r),
            () =>
              set(
                m => {
                  m.rating = r;
                },
                r + (r === 1 ? ' star' : ' stars'),
              ),
            String(r),
            r0 === r,
            'lstarrow',
          );
        it(
          null,
          'No rating',
          () =>
            set(m => {
              m.rating = 0;
            }, 'Rating cleared'),
          '0',
          r0 === 0,
        );
      }),
    'lib-rate',
  );
  const dot = el('i', 'ldoti');
  const l0 = same('label');
  if (l0) dot.style.background = labelCol(l0);
  const lab = act(
    dot,
    'Label',
    () =>
      libPop(lab, 'label', it => {
        LABELS.forEach(([id, c], k) => {
          const d = el('i', 'mdot' + (id ? '' : ' none'));
          if (id) d.style.background = c;
          it(
            d,
            id ? id[0].toUpperCase() + id.slice(1) : 'No label',
            () => {
              set(m => {
                m.label = id;
              });
              renderLibFoot();
            },
            id ? String(k + 5) : '',
            l0 === id,
          );
        });
      }),
    'lib-label',
  );
  act(
    'flag',
    'Pick',
    now =>
      libSetMeta(now, m => {
        m.flag = m.flag === 1 ? 0 : 1;
      }),
    'lib-pick',
  );
  act(
    'reject',
    'Reject',
    now =>
      libSetMeta(now, m => {
        m.flag = m.flag === -1 ? 0 : -1;
      }),
    'lib-reject',
  );
  // the everyday ones first, so they stay out of More longest
  act('export', 'Export', now => libExportDialog(now), 'lib-export');
  act('copy', 'Copy edits', now => copySettings(null, now[0]), 'lib-copy').disabled = n !== 1;
  act('paste', 'Paste edits', now => pasteMany(now), 'lib-paste').disabled = !n || !S.clipP;
  act('reset', 'Reset edits', now => resetMany(now), 'lib-reset');
  act('trash', 'Delete', now => libDeleteDialog(now), 'lib-del');
  act('album', 'Album', now => libAlbumDialog(now), 'lib-album');
  act('sync', 'Sync settings', now => libSyncDialog(now), 'lib-sync');
  act('sparkle', 'Match look', now => libMatchDialog(now), 'lib-match', 2);
  act('compare', 'Compare', now => openCompare(now), 'lib-compare', 2);
  act('grid', 'Survey', now => openSurvey(now), 'lib-survey', 2);
  act('stack', 'Stack', now => libStackDialog(now), 'lib-stack', 2);
  act(
    'set',
    'Edit as a set',
    now => {
      if (now.length > hooks.SET_MAX) {
        toast('Select up to ' + hooks.SET_MAX + ' photos for a set');
        return;
      }
      hooks.openSet(now);
    },
    'lib-set',
    2,
  );
  act('wand', 'Quick develop', now => libQuickDialog(now), 'lib-quick');
  if (typeof cullAvailable === 'function' && cullAvailable()) act('sparkle', 'Suggest picks', now => cullDialog(now), 'lib-cull', 2);
  act(
    'layout',
    'Story',
    now => {
      if (now.length < 2 || now.length > 4) {
        toast('Select 2 to 4 photos for a story');
        return;
      }
      openStory(now);
    },
    'lib-story',
    2,
  );
  act('layers', 'Virtual copy', now => libVirtualCopy(now), 'lib-vc');
  act('info', 'Info', now => libInfo(now[0]), 'lib-info');
  const more = el('button', 'lact lmorebtn');
  more.type = 'button';
  more.id = 'lib-more';
  more.append(icon('more'), el('span', null, 'More'));
  more.setAttribute('aria-haspopup', 'menu');
  more.hidden = true;
  more.onclick = e => {
    e.stopPropagation();
    libPop(more, 'more', it => {
      for (const x of LIB.footItems)
        if (x.b.hidden) {
          const ic = x.b.querySelector('svg, i');
          it(ic ? ic.cloneNode(true) : null, x.label, () => x.b.click(), '', false, '', x.b.disabled);
        }
    });
  };
  f.appendChild(more);
  LIB.moreB = more;
  libFootFit();
  if (focus) document.getElementById(focus)?.focus({ preventScroll: true }); // the button is a new one
  if (!LIB.footRO && window.ResizeObserver) {
    LIB.footRO = new ResizeObserver(() => {
      if (!LIB.foot.hidden) libFootFit();
    });
    LIB.footRO.observe(/** @type {HTMLElement} the library is open */ (LIB.el));
  }
}
// the bar never scrolls or clips: the actions that do not fit go, last first, into More
function libFootFit() {
  const f = LIB.foot,
    items = LIB.footItems || [],
    more = LIB.moreB;
  if (!f || f.hidden || !more) return;
  items.forEach(x => {
    x.b.hidden = false;
  });
  more.hidden = true;
  if (f.scrollWidth <= f.clientWidth + 1) return;
  more.hidden = false;
  for (let i = items.length - 1; i >= 0 && f.scrollWidth > f.clientWidth + 1; i--) items[i].b.hidden = true;
}
// a small menu over a button in the library: it(icon, label, run, key, checked, cls, disabled)
function libPop(anchor, key, build) {
  const old = $('#menu');
  const again = old && old._for === key;
  if (old) old.remove();
  if (again) return;
  const m = el('div');
  m.id = 'menu';
  m.classList.add('pmenu', 'lpop');
  m._for = key;
  m.setAttribute('role', 'menu');
  build((ic, label, fn, kb, on, cls, off) => {
    const b = el('button');
    b.type = 'button';
    b.setAttribute('role', on != null ? 'menuitemradio' : 'menuitem');
    if (on != null) b.setAttribute('aria-checked', on ? 'true' : 'false');
    if (cls) b.classList.add(cls);
    if (on) b.classList.add('on');
    if (ic) b.appendChild(ic);
    b.appendChild(el('span', null, label));
    if (kb) b.appendChild(el('kbd', null, kb));
    if (off) b.disabled = true;
    b.onclick = e => {
      e.stopPropagation();
      m.remove();
      fn(e);
    };
    m.appendChild(b);
    return b;
  });
  m.style.position = 'fixed';
  m.style.visibility = 'hidden';
  appEl.appendChild(m);
  const a = anchor.getBoundingClientRect(),
    w = m.offsetWidth,
    h = m.offsetHeight,
    W = innerWidth,
    H = innerHeight;
  const x = Math.min(Math.max(8, a.left + a.width / 2 - w / 2), W - w - 8);
  let y = a.top - h - 8;
  if (y < 8) y = Math.min(a.bottom + 6, H - h - 8);
  m.style.left = x + 'px';
  m.style.top = Math.max(8, y) + 'px';
  m.style.right = 'auto';
  m.style.visibility = '';
  m.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      m.remove();
      anchor.focus();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const bs = [...m.querySelectorAll('button:not(:disabled)')],
        i = bs.indexOf(document.activeElement);
      const nx = bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length];
      if (nx) nx.focus();
    }
  });
  const fb = m.querySelector('button.on:not(:disabled)') || m.querySelector('button:not(:disabled)');
  if (fb) fb.focus({ preventScroll: true });
}
function libAlbumDialog(list) {
  const still = libStill(list),
    b = el('div'),
    inp = el('input', 'tin');
  inp.placeholder = 'New album name';
  inp.maxLength = 40;
  inp.id = 'lib-album-in';
  const ex = el('div', 'lchips');
  libAlbums().forEach(a => {
    const c = el('button', 'lchip', a);
    c.type = 'button';
    c.onclick = () => {
      add(a);
    };
    ex.appendChild(c);
  });
  const add = name => {
    name = String(name || '')
      .trim()
      .slice(0, 40);
    if (!name) return;
    const now = still();
    closeDialog();
    if (!now.length) return;
    libSetMeta(now, m => {
      if (m.albums.indexOf(name) < 0) m.albums.push(name);
    });
    toast('Added to ' + name);
    renderLibrary();
  };
  b.append(el('p', 'note', 'Albums are just names: a photo can be in several.'), ex, inp);
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri', 'Add');
  go.type = 'button';
  go.id = 'lib-album-go';
  go.onclick = () => add(inp.value);
  ft.appendChild(go);
  inp.onkeydown = e => {
    if (e.key === 'Enter') add(inp.value);
  };
  openDialog('Add ' + list.length + (list.length === 1 ? ' photo' : ' photos') + ' to an album', b, ft);
  inp.focus();
}
// what Sync can carry, grouped the way a photographer thinks about it
/** @type {[string, string, string[]][]} id, label, the recipe keys it syncs */
export const SYNC_GROUPS = [
  ['light', 'Light', ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'fade']],
  ['hdr', 'HDR look', ['hdr', 'hdrDetail', 'hdrBright', 'hdrContrast', 'hdrColor']],
  ['wb', 'White balance', ['temp', 'tint']],
  ['color', 'Colour', ['vibrance', 'saturation', 'hsl']],
  ['curve', 'Tone curve', ['curve', 'pcHi', 'pcLi', 'pcDa', 'pcSh', 'pcS1', 'pcS2', 'pcS3']],
  ['grade', 'Colour grading', ['grade']],
  ['look', 'Look', ['look', 'lookAmt', 'lookMood']],
  ['detail', 'Detail', ['texture', 'clarity', 'dehaze', 'sharpen', 'sharpRadius', 'sharpDetail', 'sharpMask', 'nr', 'nrColor', 'ca']],
  ['cleanup', 'Clean-up', ['deblock', 'mottle', 'halo', 'impulse', 'impulseWin', 'moire', 'stripes', 'stripeDir', 'descreen', 'deband']],
  ['lens', 'Lens corrections', ['lensDist', 'lensVig', 'defringeP', 'defringeG']],
  [
    'fx',
    'Effects',
    [
      'vignette',
      'vigMid',
      'vigRound',
      'vigFeather',
      'grain',
      'grainSize',
      'grainRough',
      'halation',
      'bloom',
      'dust',
      'scratches',
      'leak',
      'leakType',
      'leakRot',
      'leakMode',
      'diffuse',
      'glow',
      'tilt',
      'tiltPos',
      'tiltWidth',
      'tiltAngle',
      'motion',
      'motionAngle',
      'fxSeed',
    ],
  ],
  ['masks', 'Gradient masks', ['masks']],
  ['geo', 'Crop and straighten', ['geo']],
  ['frame', 'Frame and border', ['frame']],
  ['text', 'Text', ['text']],
];
const SYNC_DEFAULT = ['light', 'wb', 'color', 'curve', 'grade', 'look', 'detail', 'fx'];
function syncSource(list) {
  return list.length === 1 && S.cur && S.cur.kind === 'user' && S.cur !== list[0] ? S.cur : list[0];
}
// the photo a Sync or Match takes its settings from has left the library since the dialog opened: nothing is changed
function sourceGone(src) {
  if (!src.lib?.gone) return false;
  toast(src.name + ' is no longer in the library, so nothing was changed', 3200);
  return true;
}
function refPicker(list, get, set, max) {
  const row = el('div', 'lrefs');
  list.slice(0, max || 14).forEach(img => {
    const t = el('button', 'lref' + (img === get() ? ' on' : ''));
    t.type = 'button';
    t.title = img.name;
    const im = el('img');
    im.alt = img.name;
    const bl = img.lib.thumb || img.lib.thumb0;
    if (bl) im.src = img.lib.url || (img.lib.url = URL.createObjectURL(bl));
    t.appendChild(im);
    t.onclick = () => {
      set(img);
      row.querySelectorAll('.lref').forEach(q => q.classList.toggle('on', q === t));
    };
    row.appendChild(t);
  });
  return row;
}
export function applySync(src, targets, groups, label) {
  label = label || 'Synced from ' + src.name;
  if (src === S.cur || targets.includes(S.cur)) settleAnims(); // a running Auto, preset or dial lands and commits first: copied in full, or not over the sync
  const sp = src === S.cur ? state.P : src.P;
  let n = 0;
  for (const img of targets) {
    if (img === src) continue;
    const t = img === S.cur ? state.P : img.P;
    Object.assign(t, mergeGroups(img, t, sp, groups));
    if (img === S.cur) {
      syncAll();
      invalidate(0);
      commit(label);
    } else {
      pushStep(img, label);
    }
    libSave(img);
    libDirty(img);
    n++;
  }
  histFreeAll(targets);
  return n;
}
// onIn: the groups ticked so far, kept when picking another source rebuilds the dialog
/** @param {import('../app/photos.js').Photo[]} list @param {import('../app/photos.js').Photo} [srcIn] @param {Set<string>} [onIn] */
export function libSyncDialog(list, srcIn, onIn) {
  const src = srcIn || syncSource(list),
    targets = list.length === 1 && src !== list[0] ? list : list.filter(i => i !== src);
  if (!src) return;
  const still = libStill(targets),
    b = el('div'),
    on = onIn || new Set(store.get('syncGroups', SYNC_DEFAULT));
  const head = el('div', 'lsrc');
  const im = el('img');
  im.alt = '';
  if (src.lib.thumb || src.lib.thumb0) {
    const u = src.lib.url || (src.lib.url = URL.createObjectURL(src.lib.thumb || src.lib.thumb0));
    im.src = u;
  }
  head.append(im, el('div', null, 'From ' + src.name + ' to ' + (targets.length || 'no') + (targets.length === 1 ? ' other photo' : ' other photos')));
  b.appendChild(head);
  if (list.length > 1) {
    b.appendChild(el('p', 'note', 'The settings come from the highlighted photo. Tap another to use it instead.'));
    b.appendChild(
      refPicker(
        list,
        () => src,
        img => libSyncDialog(list, img, on),
      ),
    );
  }
  const grid = el('div', 'lgroups');
  const diff = recipeDiff(src === S.cur ? state.P : src.P);
  for (const [id, name, keys] of SYNC_GROUPS) {
    const lab = el('label', 'lgrp'),
      cb = el('input');
    cb.type = 'checkbox';
    cb.checked = on.has(id);
    cb.dataset.g = id;
    cb.onchange = () => {
      if (cb.checked) on.add(id);
      else on.delete(id);
    };
    const used = keys.some(k => k in diff);
    lab.append(cb, el('span', null, name), el('i', null, used ? 'set' : 'default'));
    lab.classList.toggle('used', used);
    grid.appendChild(lab);
  }
  const quick = el('div', 'lchips');
  const all = el('button', 'lchip', 'All'),
    none = el('button', 'lchip', 'None'),
    dev = el('button', 'lchip', 'Develop only');
  [all, none, dev].forEach(x => {
    x.type = 'button';
    quick.appendChild(x);
  });
  const set = ids => {
    on.clear();
    ids.forEach(i => on.add(i));
    grid.querySelectorAll('input').forEach(c => {
      c.checked = on.has(c.dataset.g);
    });
  };
  all.onclick = () => set(SYNC_GROUPS.map(g => g[0]));
  none.onclick = () => set([]);
  dev.onclick = () => set(SYNC_DEFAULT);
  b.append(
    quick,
    grid,
    el('p', 'note', 'Painted, sky, subject and layer masks, any mask combined with one, and heal spots belong to one photo and are never synced.'),
  );
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri', 'Sync');
  go.type = 'button';
  go.id = 'lib-sync-go';
  go.disabled = !targets.length;
  go.onclick = () => {
    const g = [...on];
    store.set('syncGroups', g);
    const now = still();
    closeDialog();
    if (!now.length || sourceGone(src)) return;
    const n = applySync(src, now, g);
    libRefilter();
    toast('Synced ' + n + (n === 1 ? ' photo' : ' photos') + ' from ' + src.name);
  };
  ft.appendChild(go);
  openDialog('Sync settings', b, ft);
}
// match look: each photo first gets its own neutral exposure and white balance, then the source's look on top,
// so a dark frame and a bright one end up looking like the same roll
export async function libStats(img) {
  if (img.stats) return img.stats;
  if (!img.lib.thumb0) return null;
  const b = await createImageBitmap(img.lib.thumb0),
    c = smallCanvas(b, b.width, b.height, 200),
    x = ctx2d(c, { willReadFrequently: true });
  img.stats = computeStats(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
  return img.stats;
}
export async function matchLook(src, targets) {
  const ss = await libStats(src);
  if (!ss) return 0;
  const a0 = autoParams(ss),
    sp = src === S.cur ? state.P : src.P;
  let n = 0;
  for (const img of targets) {
    if (img === src) continue;
    const st = await libStats(img);
    if (!st || img.lib.gone) continue;
    const a1 = autoParams(st),
      t = img === S.cur ? state.P : img.P;
    for (const k of DEVELOP_KEYS) t[k] = typeof sp[k] === 'object' ? JSON.parse(JSON.stringify(sp[k])) : sp[k];
    for (const k of ['exposure', 'temp', 'tint']) t[k] = clamp(Math.round((a1[k] + (sp[k] - a0[k])) * 100) / 100, rangeOf(k)[0], rangeOf(k)[1]);
    for (const k of ['whites', 'blacks', 'shadows', 'highlights']) t[k] = clamp(Math.round(a1[k] + (sp[k] - a0[k])), rangeOf(k)[0], rangeOf(k)[1]);
    if (img === S.cur) {
      syncAll();
      invalidate(0);
      commit('Matched to ' + src.name);
    } else {
      pushStep(img, 'Matched to ' + src.name);
    }
    libSave(img);
    libDirty(img);
    n++;
  }
  histFreeAll(targets);
  return n;
}
export function libMatchDialog(list) {
  const still = libStill(list),
    b = el('div');
  let src = syncSource(list);
  b.appendChild(
    el(
      'p',
      'note',
      'Every photo is first balanced on its own (exposure, white balance, highlights and shadows), then the look of the reference goes on top. Pick the reference:',
    ),
  );
  b.appendChild(
    refPicker(
      list,
      () => src,
      img => {
        src = img;
      },
    ),
  );
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri', 'Match ' + (list.length - 1) + ' to the reference');
  go.type = 'button';
  go.id = 'lib-match-go';
  go.onclick = async () => {
    if (sourceGone(src)) return closeDialog();
    go.disabled = true;
    const n = await matchLook(src, still());
    closeDialog();
    libRefilter();
    if (!n) return;
    toast('Matched ' + n + (n === 1 ? ' photo' : ' photos') + ' to ' + src.name, 2600);
  };
  ft.appendChild(go);
  openDialog('Match look across these', b, ft);
}
// quick develop: relative nudges and a look, straight from the grid
export function libQuick(list, fn, label) {
  for (const img of list) {
    const t = img === S.cur ? state.P : img.P;
    fn(t, img);
    if (img === S.cur) {
      syncAll();
      invalidate(0);
      commit(label);
    } else {
      pushStep(img, label);
    }
    libSave(img);
    libDirty(img);
  }
  histFreeAll(list);
}
function libQuickDialog(list) {
  const still = libStill(list),
    b = el('div', 'lquick');
  const nud = (name, k, steps) => {
    const r = el('div', 'frow');
    r.appendChild(el('span', null, name));
    const g = el('div', 'lchips');
    steps.forEach(([lab, d]) => {
      const x = el('button', 'lchip', lab);
      x.type = 'button';
      x.onclick = () =>
        libQuick(
          still(),
          t => {
            t[k] = clamp(Math.round((t[k] + d) * 100) / 100, rangeOf(k)[0], rangeOf(k)[1]);
          },
          name + ' ' + lab,
        );
      g.appendChild(x);
    });
    r.appendChild(g);
    b.appendChild(r);
  };
  nud('Exposure', 'exposure', [
    ['−⅓', -0.33],
    ['+⅓', 0.33],
    ['+1', 1],
  ]);
  nud('Contrast', 'contrast', [
    ['−10', -10],
    ['+10', 10],
  ]);
  nud('Warmth', 'temp', [
    ['Cooler', -8],
    ['Warmer', 8],
  ]);
  nud('Vibrance', 'vibrance', [
    ['−10', -10],
    ['+10', 10],
  ]);
  const r = el('div', 'frow');
  r.appendChild(el('span', null, 'Auto'));
  const au = el('button', 'lchip', 'Auto tone each');
  au.type = 'button';
  au.id = 'lib-quick-auto';
  au.onclick = async () => {
    const now = still();
    for (const img of now) {
      const st = await libStats(img);
      if (!st || img.lib.gone) continue;
      const a = autoParams(st);
      libQuick([img], t => Object.assign(t, a), 'Auto tone');
    }
    if (now.length) toast('Auto tone on ' + now.length + (now.length === 1 ? ' photo' : ' photos'));
  };
  const rs = el('button', 'lchip', 'Reset');
  rs.type = 'button';
  rs.onclick = () =>
    libQuick(
      still(),
      t => {
        for (const k of DEVELOP_KEYS) t[k] = typeof DEF[k] === 'object' ? JSON.parse(JSON.stringify(DEF[k])) : DEF[k];
      },
      'Reset develop',
    );
  const g = el('div', 'lchips');
  g.append(au, rs);
  r.appendChild(g);
  b.appendChild(r);
  const lr = el('div', 'frow');
  lr.appendChild(el('span', null, 'Look'));
  const ls = el('select', 'lsel-s');
  ls.id = 'lib-quick-look';
  LOOKS.forEach(L => {
    const o = el('option', null, L.id === 'none' ? 'No look' : L.name + (L.fam ? '  ·  ' + L.fam : ''));
    o.value = L.id;
    ls.appendChild(o);
  });
  ls.onchange = () =>
    libQuick(
      still(),
      t => {
        t.look = ls.value;
        if (t.lookAmt < 30) t.lookAmt = 70;
      },
      'Look ' + lookById(ls.value).name,
    );
  lr.appendChild(ls);
  b.appendChild(lr);
  b.appendChild(el('p', 'note', 'Each button nudges every selected photo from where it is now. Undo is per photo, in its history.'));
  openDialog('Quick develop: ' + list.length + (list.length === 1 ? ' photo' : ' photos'), b);
}
function libVirtualCopy(list) {
  for (const src of list) {
    const img = makeImage({
      name: src.name + ' (copy)',
      kind: 'user',
      w: src.w,
      h: src.h,
      origW: src.origW,
      origH: src.origH,
      exif: src.exif,
      stats: src.stats,
    });
    img.dbid = uid();
    img.P = cloneP(src === S.cur ? state.P : src.P);
    img.hist = [{ label: 'Virtual copy of ' + src.name, P: cloneP(img.P), t: Date.now() }];
    img.hi = 0;
    img.lib = libMeta({
      blob: src.lib.blob,
      fsrc: src.lib.fsrc && { ...src.lib.fsrc }, // a folder photo has no stored original: the copy reads the same file
      missing: src.lib.missing,
      pending: src.lib.pending,
      bad: src.lib.bad,
      vcOf: src.dbid,
      thumb0: src.lib.thumb0,
      thumb: src.lib.thumb,
      label: src.lib.label,
      albums: src.lib.albums.slice(),
      added: src.lib.added + 1,
      stale: false,
    });
    S.lib.splice(S.lib.indexOf(src), 0, img);
    libSave(img, true);
    maskRest(img); // a copy of an open photo has its masks as arrays
    if (!img.lib.fsrc) continue;
    // a folder photo is stored only once its thumbnail is made: without its record, the next scan would take the copy for it
    libSave(src, true);
    if (!img.lib.thumb0) FOLD.q.push(img);
  }
  folderPump();
  toast(list.length === 1 ? 'Virtual copy made: same original, its own recipe' : list.length + ' virtual copies made');
  renderLibrary();
}
function stackSummary(r) {
  const R = r.report,
    out = R.frames.filter(f => !f.used);
  return (
    (R.scale > 1
      ? 'Super-resolution ' + R.scale + '× from ' + R.used + ' photos: ' + R.out_width + ' × ' + R.out_height
      : 'Stacked ' + R.used + ' photos: noise ' + (R.noise_reduction > 1.05 ? 'down ' + R.noise_reduction.toFixed(1) + '×' : 'about the same')) +
    (out.length ? '. Left out ' + out.map(f => f.name).join(', ') + ': ' + out[0].why_left_out : '') +
    (r.skipped.length ? '. Skipped ' + r.skipped.join(', ') : '')
  );
}
function libStackDialog(list, st) {
  if (list.length > STACK.MAX) {
    toast('Select up to ' + STACK.MAX + ' photos to stack');
    return;
  }
  const still = libStill(list);
  st = st || { method: store.get('stackMethod', 'robust'), scale: +store.get('stackScale', 1) || 1, ref: null };
  const b = el('div');
  b.appendChild(
    el(
      'p',
      'note',
      'For several shots of the same scene. They are lined up on one of them (handheld is fine) and merged, so noise falls by about the square root of the number of shots: 4 shots halve it. The result is a new photo; the originals are not changed.',
    ),
  );
  b.appendChild(sub('Size'));
  const sz = el('div', 'lchips'),
    szAbout = el('p', 'note');
  sz.id = 'lib-stack-scale';
  for (const [k, label] of STACK_SCALES) {
    const c = el('button', 'lchip', label);
    c.type = 'button';
    c.dataset.s = k;
    c.onclick = () => {
      st.scale = k;
      syncM();
    };
    sz.appendChild(c);
  }
  b.append(sz, szAbout, sub('Merge'));
  const about = el('p', 'note'),
    meth = el('div', 'lchips');
  meth.id = 'lib-stack-method';
  const syncM = () => {
    const sr = st.scale > 1;
    sz.querySelectorAll('.lchip').forEach(c => c.classList.toggle('on', +c.dataset.s === st.scale));
    szAbout.textContent = sr
      ? 'Super-resolution: a handheld camera never sits still, so each shot samples the scene a fraction of a pixel apart. They are lined up to a tenth of a pixel or so and merged onto a ' +
        st.scale +
        '× finer grid, which recovers detail and removes the moiré that any one shot has, as well as noise. Works best with 8 or more shots of a still scene, taken by hand; on a tripod there is nothing between the pixels to recover.'
      : 'The stack is the size of one shot.';
    meth.querySelectorAll('.lchip').forEach(c => {
      c.classList.toggle('on', !sr && c.dataset.m === st.method);
      c.disabled = sr;
    });
    about.textContent = sr
      ? 'Super-resolution has its own merge: each shot counts where it agrees with the reference, so whatever moved comes from the reference alone and leaves no ghost.'
      : (STACK_METHODS.find(m => m[0] === st.method) || STACK_METHODS[0])[2];
    go.textContent = (sr ? 'Make ' + st.scale + '× from ' : 'Stack ') + list.length + ' photos';
  };
  for (const [id, label] of STACK_METHODS) {
    const c = el('button', 'lchip', label);
    c.type = 'button';
    c.dataset.m = id;
    c.onclick = () => {
      st.method = id;
      syncM();
    };
    meth.appendChild(c);
  }
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri', 'Stack ' + list.length + ' photos');
  go.type = 'button';
  go.id = 'lib-stack-go';
  syncM();
  b.append(meth, about, sub('Line up on'));
  const auto = el('div', 'lchips'),
    sharp = el('button', 'lchip' + (st.ref ? '' : ' on'), 'The sharpest');
  sharp.type = 'button';
  auto.appendChild(sharp);
  const refs = refPicker(
    list,
    () => st.ref,
    img => {
      st.ref = img;
      sharp.classList.remove('on');
    },
    STACK.MAX,
  );
  sharp.onclick = () => {
    st.ref = null;
    sharp.classList.add('on');
    refs.querySelectorAll('.lref').forEach(q => q.classList.remove('on'));
  };
  b.append(auto, refs, el('p', 'note', 'Anything that moved is taken from this shot.'));
  go.onclick = async () => {
    store.set('stackMethod', st.method);
    store.set('stackScale', st.scale);
    const now = still();
    closeDialog();
    if (now.length < 2) {
      if (now.length) toast('Select two or more photos to stack');
      return;
    }
    setLibSelecting(false);
    try {
      const r = await stackPhotos(
        now.map(img => ({ name: img.name, exif: img.exif, get: () => libOriginal(img) })),
        { method: st.method, scale: st.scale, ref: st.ref && now.includes(st.ref) ? now.indexOf(st.ref) : undefined },
      );
      S.lastStack = r;
      toast(stackSummary(r) + (st.scale > 1 && GL ? '. Compare it with the base photo under Snapshots.' : ''), 7000);
    } catch (e) {
      console.warn(e);
      toast('Could not stack: ' + e.message, 5000);
    }
  };
  ft.appendChild(go);
  openDialog('Stack ' + list.length + ' photos', b, ft);
}
export function libDeleteDialog(list) {
  const still = libStill(list),
    b = el('div');
  b.appendChild(
    el(
      'p',
      'note',
      'This removes ' +
        (list.length === 1 ? 'the photo, its original and its edit' : 'these ' + list.length + ' photos, their originals and their edits') +
        ' from this device. It cannot be undone.' +
        (list.some(i => i.lib.fsrc) ? ' Files in linked folders are not touched.' : ''),
    ),
  );
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri danger', 'Delete');
  go.type = 'button';
  go.id = 'lib-del-go';
  go.onclick = async () => {
    go.disabled = true;
    const now = still(),
      ok = !now.length || (await libDelete(now));
    closeDialog();
    if (!now.length) return;
    setLibSelecting(false);
    renderLibrary();
    if (ok) toast(now.length === 1 ? 'Deleted' : 'Deleted ' + now.length + ' photos');
    else
      toast(
        (now.length === 1 ? now[0].name : now.length + ' photos') +
          ' could not be deleted from storage, and may be back when you reload the page. The page tries again until you close it.',
        5200,
      );
  };
  ft.appendChild(go);
  openDialog('Delete ' + (list.length === 1 ? list[0].name : list.length + ' photos') + '?', b, ft);
}
async function libDelete(list) {
  const ok = await dropImages(new Set(list));
  if (S.baseCmp && list.includes(S.baseCmp.for)) freeBase();
  renderStrip();
  syncLibButton();
  return ok;
}
// Render any photo of the library through the full pipeline, at a size: used by batch export and templates. Null when its
// original cannot be opened or it has left the library. fn gets the photo and its recipe, and must render from those: the
// person goes on editing S.cur and state.P meanwhile, and may open another photo. Each call takes a turn (libTurn): fn must
// not call withPhoto() or remove photos, which would wait for this one for ever.
/** @template T @param {any} img @param {(img: any, P: any) => T | Promise<T>} fn @returns {Promise<T | null>} */
export function withPhoto(img, fn) {
  return libTurn(async () => {
    // it cannot leave during the load either: a removal takes a turn too
    if ((img.lib && img.lib.gone) || !(await libLoad(img))) return null;
    S.rendering = img; // libUnload() leaves it loaded until the render is over
    try {
      if (img === S.cur) settleAnims(); // the edit in full, not half-way through a tween
      return await fn(img, curP(img));
    } finally {
      S.rendering = null;
      if (S.imgs.indexOf(img) < 0 && S.cur !== img && asked?.img !== img) libUnload(img); // nor when it is about to be shown
    }
  });
}
export function libExportDialog(list) {
  const still = libStill(list),
    b = el('div'),
    msg = el('span', 'msg');
  const o = { long: 2048, fmt: 'jpg', q: 88 };
  const row = (label, c) => {
    const r = el('div', 'frow');
    r.append(el('span', null, label), c);
    b.appendChild(r);
  };
  row(
    'Format',
    seg(
      [
        ['jpg', 'JPEG'],
        ['png', 'PNG'],
        ['webp', 'WebP'],
      ],
      () => o.fmt,
      v => {
        o.fmt = v;
      },
    ),
  );
  row(
    'Long edge',
    seg(
      [
        [0, 'Full'],
        [2048, '2048'],
        [1600, '1600'],
        [1080, '1080'],
      ],
      () => o.long,
      v => {
        o.long = v;
      },
    ),
  );
  b.appendChild(el('p', 'note', 'Each photo is rendered here through the full pipeline and packed into one zip. Nothing is uploaded.'));
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri', 'Export ' + list.length + ' as zip');
  go.type = 'button';
  go.id = 'lib-exp-go';
  ft.append(msg, go);
  go.onclick = async () => {
    const now = still();
    if (!now.length) return closeDialog();
    go.disabled = true;
    try {
      const r = await exportZip(
        now.map(img => ({ img, render: (img, P) => renderExport({ img, P, long: o.long, fmt: o.fmt, q: o.q, sharp: 1, layout: 'edit' }) })),
        {
          before: i => {
            msg.textContent = 'Rendering ' + (i + 1) + ' of ' + now.length + '…';
            return new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
          },
          zipName: n => APP_SLUG + '-' + n + '-photos.zip',
          send: (zip, n) => deliver(zip, n, b),
          made: (files, name, { parts, size }) => {
            __last.zip = { name, size, files: files.map(f => f.name), ...(parts.length > 1 && { parts }) };
          },
        },
      );
      msg.textContent = r.msg;
      if (r.bad) toast(r.bad, 5000);
    } catch (e) {
      console.warn(e);
      msg.textContent = 'Could not export: ' + e.message;
      toast(msg.textContent, 5000);
    } finally {
      go.disabled = false;
    }
  };
  openDialog('Export ' + list.length + (list.length === 1 ? ' photo' : ' photos'), b, ft);
}
// one way out for every generated file: the downloads capability if granted, else an inline link to keep
export async function deliver(blob, name, host) {
  const info = fmtBytes(blob.size);
  if (S.downloads) {
    try {
      const res = await S.downloads.save({ filename: name, data: blob });
      return (res && res.status === 'delivered' ? 'Sent: ' : 'Saved: ') + name + ', ' + info;
    } catch (e) {
      const c = e && e.code;
      if (c === 'declined') return 'Not saved.';
      if (c === 'rate_limited') return 'Another save is still open. Finish it, then try again.';
      if (c === 'too_large') return 'That file is too large for this destination. Try a smaller size.';
    }
  }
  if (host) {
    const u = URL.createObjectURL(blob);
    const a = el('a', 'btn ln', 'Open ' + name);
    a.href = u;
    a.target = '_blank';
    a.rel = 'noopener';
    a.setAttribute('download', name);
    host.appendChild(a);
  }
  return 'Ready: ' + name + ', ' + info + (host || S.downloads ? '' : '. Saving files is not available in this view.');
}
function libInfo(img) {
  const b = el('div'),
    row = (k, v) => {
      if (!v) return;
      const r = el('div', 'frow sm');
      r.append(el('span', null, k), el('span', 'num', String(v)));
      b.appendChild(r);
    };
  const x = img.exif || {};
  row('File', img.name);
  row('Size', (img.origW || img.w) + ' × ' + (img.origH || img.h) + ' px');
  row('Added', new Date(img.lib.added).toLocaleString());
  row('Taken', x.taken);
  row('Camera', [x.make, x.model].filter(Boolean).join(' '));
  row('Lens', x.lens);
  row('Exposure', exifLine(img.exif));
  row('Rating', img.lib.rating ? '★'.repeat(img.lib.rating) : 'none');
  row('Albums', img.lib.albums.join(', '));
  row('Edits', Object.keys(recipeDiff(img.P)).filter(k => k !== 'geo').length + ' settings changed');
  if (!img.exif) b.appendChild(el('p', 'note', 'This file carries no camera information (EXIF).'));
  openDialog(img.name, b);
}
