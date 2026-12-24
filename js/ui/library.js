// The library UI: decoding a stored photo and opening it, the boot that reads the library, the grid, and choosing what
// is selected (all, none, invert, by flag, rating or label, a box dragged over the grid, the keyboard)
// (docs/es-modules-migration.md, step 4.6). Moved out of vignette.js without changes. The selection bar is in
// library-bar.js.
import { $, el, icon, clamp } from '../core/util.js';
import { store, S, state, LIB, __last } from '../core/state.js';
import { isEdited } from '../core/model.js';
import { E, GL } from '../app/gl.js';
import { appEl, isPhone, invalidate, settleAnims, freeDeblock, freeImpulse, freeStripes, freeTone } from '../app/render.js';
import { LABELS, labelCol, libStart, dbAll, imgFromRec, libSave, markSeen, smallCanvas, libQueue } from '../app/library.js';
import { histReady, histFree, wakePhoto, packOldMasks } from '../app/hist-store.js';
import { dropLayerBlobs, sweepSoon, tabHeld } from '../app/layer-blobs.js';
import { RAW_RX, sourceOfDecoded } from '../app/raw.js';
import { decodeOriginal, setAlpha, freeAlpha, svgOpts, whyNot } from '../app/formats.js';
import { SRC_MAX, setProxy, selectImage, addSample, addDemo, askFor, asked } from '../app/photos.js';
import { ibtn } from './components.js';
import { hideInvite } from './simple.js';
import { loadSavedLooks } from './vibe.js';
import { moreBtn } from './photo-menu.js';
import { batchUndo, buildLibAsk } from './batch.js';
import { MODK } from './palette.js';
import { toast, busy } from './toast.js';
import { FOLD, libOriginal, loadFolders, sidecarRetry } from '../app/folders.js';
import { hooks } from '../core/hooks.js';

// ============================================================================
// The library: every photo you open is kept on this device (IndexedDB: the
// original file, its recipe, its ratings and two small thumbnails). Nothing is
// uploaded. When IndexedDB is missing or full, the library keeps working in
// memory for this visit and says so.
// ============================================================================
const LAST_PHOTO = store.get('lastPhoto', null); // read before boot selects a built-in photo
/** @type {Map<any, { p: Promise<any[] | null>, quiet: boolean }>} the photos being decoded now: a second caller waits for the first one's */
const loading = new Map();
// decode the stored original back into a working image; quiet: say nothing and ask for nothing if it is out of reach.
// say: where to put why it failed, instead of a toast
/** @param {any} img @param {boolean} [quiet] @param {(msg: string, ms?: number) => void} [say] */
export async function libLoad(img, quiet, say = toast) {
  const had = img.src || img.bitmap;
  while (!img.src && !img.bitmap) {
    const other = loading.get(img);
    let l = other;
    if (!l) {
      l = { quiet: !!quiet, p: decodeInto(img, quiet).finally(() => loading.delete(img)) };
      loading.set(img, l);
    }
    const why = await l.p;
    if (!why) continue; // once more only if it was let go of meanwhile
    if (other && other.quiet && !quiet) continue; // that one could not ask for the folder, nor say what is wrong
    if (!quiet && why.length) say(why[0], why[1]);
    return false;
  }
  try {
    await wakePhoto(img); // now that it counts as open, so its masks stay awake (hist-store.js)
  } catch (e) {
    // opened without them, the next save would store the photo without them
    console.warn('mask pixels', e);
    if (!had && img !== S.cur && !S.imgs.includes(img)) libUnload(img);
    if (!quiet) say('The masks of ' + img.name + ' could not be read just now, so it was not opened. Try again.', 5200);
    return false;
  }
  if (!img.src && !img.bitmap) return libLoad(img, quiet, say); // let go of meanwhile
  if (hooks.fillAutoMasks(img, [img.P, ...img.snaps.map(s => s.P)]) && img.lib.sig) markSeen(img); // not an edit
  return true;
}
// null when the photo is loaded, else what to say about it (nothing for one deleted meanwhile)
async function decodeInto(img, quiet) {
  /** @type {any[]} */
  let why = ['The original of ' + img.name + ' is missing from this device'];
  const blob = await libOriginal(img, quiet, (...a) => (why = a));
  if (img.lib.gone) return [];
  if (!blob) return why;
  try {
    const dec = await decodeOriginal(blob, SRC_MAX, svgOpts(img)),
      bmp = dec.bmp,
      fsrc = GL ? sourceOfDecoded(dec, SRC_MAX) : null;
    if (fsrc) {
      img.w = fsrc.w;
      img.h = fsrc.h;
      img.bitmap = bmp;
      img.src = fsrc.src;
      setAlpha(img, dec);
    } else {
      let w = bmp.width,
        h = bmp.height,
        src = bmp;
      if (Math.max(w, h) > SRC_MAX) {
        const k = SRC_MAX / Math.max(w, h);
        w = Math.round(w * k);
        h = Math.round(h * k);
        src = smallCanvas(bmp, bmp.width, bmp.height, Math.max(w, h));
      }
      img.w = w;
      img.h = h;
      img.bitmap = src;
      img.seeThrough = !!dec.seeThrough;
      if (GL) {
        img.src = E.sourceFrom(src, w, h);
        setAlpha(img, dec);
      }
    }
    // what was noted before may be the sensor's size (a folder's thumbnail, folderThumb()), or a developed RAW's before its preview had to do
    if (dec.size && (dec.preview || (dec.exif && dec.exif.raw))) [img.origW, img.origH] = dec.size;
    img.trans = null;
    setProxy(img);
  } catch (e) {
    console.warn(e);
    return ['Could not decode ' + img.name + whyNot(e), 4200];
  }
  if (!img.lib.gone) return null;
  libUnload(img); // deleted while it was decoded
  return [];
}
export function libUnload(img) {
  const i = S.imgs.indexOf(img);
  if (i >= 0) S.imgs.splice(i, 1);
  if (S.rendering === img) return; // withPhoto() unloads it after the render
  freeDeblock(img);
  freeStripes(img);
  freeImpulse(img);
  freeTone(img);
  freeAlpha(img);
  if (GL && img.src) E.freeTex(img.src.tex);
  if (img.bitmap && img.bitmap.close) img.bitmap.close();
  img.src = null;
  img.bitmap = null;
  img.proxy = null;
  // saves what is waiting, then lets go of the loaded steps; the next open reads them again
  histFree(img).then(() => sidecarRetry(img));
}
// One at a time, in the order asked: a render that lends S.cur to another photo (withPhoto in library-bar.js), or photos
// leaving, which has to read and change the real S.cur. A removal so waits for the photo being rendered, not for the rest
// of an export, whose next photo queues behind it.
let turn = Promise.resolve();
/** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
export function libTurn(fn) {
  const p = turn.then(fn);
  turn = p.then(
    () => {},
    () => {},
  );
  return p;
}
// Photos leave the library: if the one in view is among them, another is shown first. Then they are out of S.lib and S.imgs
// in one go and marked, so none can be opened or saved while their records are deleted (dropImages in app/folders.js).
export const libLeave = gone => libTurn(() => leaveNow(gone));
async function leaveNow(gone) {
  if (gone.has(S.cur)) {
    settleAnims(); // running animations land on the photo they began on, while it is still in the library
    const next = S.imgs.find(q => !gone.has(q)) || (await libNext(gone));
    if (gone.has(S.cur)) selectImage(next); // else the user opened another one meanwhile
  }
  for (const img of gone) img.lib.gone = true;
  for (const a of [S.lib, S.imgs]) {
    const keep = a.filter(i => !gone.has(i));
    a.length = 0;
    for (const i of keep) a.push(i);
  }
  hooks.renderStrip();
}
// what to show when no other photo is open: another of yours (a few tries: an original may be out of reach), else a sample, as at the start
async function libNext(gone) {
  let next;
  for (const img of S.lib.filter(i => !gone.has(i) && !i.lib.missing && !i.lib.bad).slice(0, 3)) {
    if (await libLoad(img, true)) {
      await histReady(img);
      next = img;
      break;
    }
    if (!gone.has(S.cur)) return S.cur;
  }
  next = next || (await addSample(isPhone() ? 'portrait' : 'skyline').catch(e => console.warn(e))) || addDemo('ridge', false);
  if (S.imgs.indexOf(next) < 0) S.imgs.push(next);
  return next;
}
// keep at most five of your photos decoded at once (the filmstrip); the rest wait in the library
export function libTrimOpen(keep) {
  const open = S.imgs.filter(i => i.kind === 'user' && i !== keep && i !== S.cur);
  while (open.length > 4) libUnload(open.shift());
}
// Load a photo and show it. If another was asked for meanwhile, it only joins the open photos, and says nothing if it failed.
// fromLib: opened in the Library, which closes when the photo is ready; closing it before then takes the request back.
export async function openPhoto(img, fromLib) {
  const me = askFor(img);
  me.fromLib = !!fromLib;
  let last = false;
  if (img.dbid && !img.src && !img.bitmap) {
    me.bar = true;
    busy(true, 'Opening ' + img.name, 0.4);
  }
  try {
    do {
      if (img.dbid && !img.src && !img.bitmap) {
        if (!(await libLoad(img, false, (...a) => me === asked && toast(...a)))) return;
        img.thumb = null;
      }
      await histReady(img); // the steps from earlier visits
    } while (img.dbid && !img.src && !img.bitmap); // an export that had it loaded has just let go of it, and of its steps
  } finally {
    last = me === asked;
    if (last) askFor(null); // answered, and the busy bar with it; for another photo, the bar is about that one
  }
  if (img.lib && img.lib.gone) {
    libUnload(img); // deleted while it was loading
    return;
  }
  if (!last && S.closed.has(img) && S.cur !== img && asked?.img !== img) {
    libUnload(img); // closed while it was loading: not in the filmstrip, so not kept open
    return;
  }
  if (S.imgs.indexOf(img) < 0) S.imgs.push(img);
  if (img.dbid) libTrimOpen(last ? img : null);
  if (last) {
    if (fromLib) closeLibrary();
    selectImage(img);
  }
  hooks.renderStrip();
}
export async function libOpen(img) {
  if (!img || (img.lib && img.lib.gone)) return;
  if (S.cur === img) {
    askFor(null); // back to it, from one still loading
    closeLibrary();
  } else await openPhoto(img, true);
}
// Read what is stored into the page: at boot, or later when the database opens late or could not be read at first, so photos may
// have been added meanwhile. They stay, and are stored by libRetry(). False when it could not be read: then the folders are not
// loaded either, as listing one would add all its photos a second time, without their edits.
async function libRead() {
  const recs = await dbAll();
  if (!recs) return false;
  const have = new Set(S.lib.map(i => i.dbid));
  for (const r of recs) {
    if (!r || !r.id || !r.w || !r.h || have.has(r.id) || LIB.dels.has(r.id)) continue;
    LIB.known.set('photos ' + r.id, r.at || 0);
    try {
      S.lib.push(imgFromRec(r));
    } catch (e) {
      console.warn('skipped a damaged record', e);
    }
  }
  S.lib.sort((a, b) => (b.lib.added || 0) - (a.lib.added || 0));
  let ok = true;
  try {
    ok = await loadFolders();
  } catch (e) {
    console.warn('folders', e);
  }
  if (ok) {
    try {
      await loadSavedLooks();
    } catch (e) {
      console.warn('saved looks', e);
    }
    dropLayerBlobs(); // what an earlier clean-up had to leave
    sweepSoon();
    setTimeout(() => packOldMasks().catch(e => console.warn('masks', e)), 15000);
  }
  syncLibButton();
  if (libVisible()) renderLibrary();
  return ok;
}
// boot: read the library, reopen the photo you were last editing. Resolves how many photos it has, or -1 when they are not read (yet)
export async function libBoot() {
  await tabHeld; // before anything is read: another tab's clean-up must know of this one
  await libStart(libRead);
  syncLibNote();
  const last = LAST_PHOTO,
    img = last && S.lib.find(i => i.dbid === last);
  if (img && !location.hash && !asked) {
    hideInvite(true);
    await openPhoto(img); // the Library stays, if it was opened meanwhile
  }
  return LIB.unread ? -1 : S.lib.length;
}

// ---- the grid ---------------------------------------------------------------------------------------
const FILTERS = [
  ['all', 'All'],
  ['picks', 'Picks'],
  ['rated', '3 stars +'],
  ['edited', 'Edited'],
  ['rejected', 'Rejected'],
];
const lv0 = {
  filter: FILTERS.map(f => f[0]).find(f => f === store.get('libFilter', 'all')) || 'all', // one that is not on the bar could not be seen or cleared there
  sort: store.get('libSort', 'added'),
  size: store.get(isPhone() ? 'libSizeM' : 'libSize', isPhone() ? 112 : 176),
  sizeNow: 0,
  album: '',
  label: '',
  selecting: false,
  sel: new Set(),
  before: false,
  last: null,
  tiles: new Map(),
};
/** @type {import('../core/util.js').Closed<typeof lv0> & { folder?: any, hover?: import('../app/photos.js').Photo | null, at?: [number, number] | null, base?: Set<any> | null, zt?: number, rtok?: number, laid?: number, bar?: string, view?: string, empty?: string, refocus?: any }} the library grid's view state; set later: the open folder, the photo last pointed at or focused, where the pointer is, what was selected before the box being dragged, the zoom animation frame, the render token, a count of the changes to which tiles there are and where, what the filter bar, the grid and the empty note were last made for, and what gets the focus back once its tile is in the grid again */
export const LV = lv0;
export function openLibrary() {
  if (!LIB.el) buildLibrary();
  const L = /** @type {HTMLElement} buildLibrary() made it */ (LIB.el);
  hideInvite(true);
  L.hidden = false;
  appEl.classList.add('lib-on');
  L.classList.remove('in');
  void L.offsetWidth;
  L.classList.add('in');
  renderLibrary();
  for (const img of S.lib) {
    if (img.lib.pending || img.lib.missing) continue;
    if (img.lib.fsrc && !img.lib.thumb && !isEdited(img.P)) continue;
    if (img.lib.stale || !img.lib.thumb) libQueue(img);
  }
}
export function closeLibrary() {
  if (!LIB.el || LIB.el.hidden) return;
  if (asked?.fromLib) askFor(null); // back to the photo in view, from one still loading
  LIB.el.hidden = true;
  appEl.classList.remove('lib-on');
  setLibSelecting(false);
  invalidate(0);
}
export const libVisible = () => !!(LIB.el && !LIB.el.hidden);
// the Library button is a toggle: pressed while the Library is showing, it goes back to the photo being edited
/** @type {HTMLElement} */ (document.getElementById('b-lib')).addEventListener(
  'click',
  e => {
    if (libVisible() && S.cur) {
      e.stopImmediatePropagation();
      e.preventDefault();
      closeLibrary();
    }
  },
  true,
);
export function syncLibNote() {
  if (LIB.noteEl) {
    LIB.noteEl.textContent = LIB.note;
    LIB.noteEl.hidden = !LIB.note;
  }
  if (LIB.unread && !S.lib.length && libVisible()) renderLibrary(); // the empty grid says it too
}
export function syncLibButton() {
  const b = $('#b-lib');
  if (b) b.classList.toggle('dot', S.lib.length > 0);
}
function buildLibrary() {
  const L = el('div');
  L.id = 'lib';
  L.hidden = true;
  L.setAttribute('role', 'region');
  L.setAttribute('aria-label', 'Library');
  const hd = el('div', 'lhd'),
    back = ibtn('back', 'Back to the photo', closeLibrary);
  back.id = 'lib-back';
  const ttl = el('div', 'lttl');
  ttl.append(el('h3', null, 'Library'), (LIB.countEl = el('span', 'num')));
  const imp = el('button', 'btn pri');
  imp.type = 'button';
  imp.id = 'lib-import';
  imp.setAttribute('aria-label', 'Import');
  imp.append(icon('open'), el('span', null, 'Import'));
  imp.onclick = () => $('#file').click();
  const selB = el('button', 'btn ln');
  selB.type = 'button';
  selB.id = 'lib-select';
  selB.append(icon('select'), el('span', null, 'Select'));
  selB.onclick = () => setLibSelecting(!LV.selecting);
  LIB.selB = selB;
  const selM = el('button', 'btn ln');
  selM.type = 'button';
  selM.id = 'lib-selmenu';
  selM.appendChild(icon('chev'));
  selM.title = 'Select all, none, invert, or by flag, rating, label';
  selM.setAttribute('aria-label', 'Selection options');
  selM.setAttribute('aria-haspopup', 'menu');
  selM.onclick = e => {
    e.stopPropagation();
    libSelMenu(selM);
  };
  const selG = el('div', 'lselg');
  selG.append(selB, selM);
  const ba = el('button', 'btn ln');
  ba.type = 'button';
  ba.id = 'lib-before';
  ba.append(icon('before'), el('span', null, 'Before'));
  ba.title = 'Show the originals (hold, or click to toggle)';
  ba.onclick = () => {
    LV.before = !LV.before;
    ba.classList.toggle('on', LV.before);
    renderLibrary();
  };
  hd.append(back, ttl, el('span', 'sp'), ba, selG, imp);
  const bar = el('div', 'lbar');
  const fil = el('div', 'lfil');
  LIB.filEl = fil;
  const sortSel = el('select', 'lsel-s');
  sortSel.id = 'lib-sort';
  sortSel.setAttribute('aria-label', 'Sort');
  [
    ['added', 'Newest first'],
    ['taken', 'Date taken'],
    ['rating', 'Rating'],
    ['name', 'Name'],
  ].forEach(([v, t]) => {
    const o = el('option', null, t);
    o.value = v;
    sortSel.appendChild(o);
  });
  sortSel.value = LV.sort;
  sortSel.onchange = () => {
    LV.sort = sortSel.value;
    store.set('libSort', LV.sort);
    renderLibrary();
  };
  const zoom = el('input');
  zoom.type = 'range';
  zoom.min = 96;
  zoom.max = 320;
  zoom.value = LV.size;
  zoom.id = 'lib-zoom';
  zoom.setAttribute('aria-label', 'Thumbnail size');
  zoom.oninput = () => libZoomTo(+zoom.value);
  LIB.zoomEl = zoom;
  bar.append(fil, el('span', 'sp'), sortSel, zoom);
  const note = el('div', 'lnote');
  LIB.noteEl = note;
  note.hidden = !LIB.note;
  note.textContent = LIB.note;
  const grid = el('div', 'lgrid');
  grid.id = 'lib-grid';
  LIB.grid = grid;
  const empty = el('div', 'lempty');
  LIB.emptyEl = empty;
  const foot = el('div', 'lfoot');
  foot.id = 'lib-foot';
  foot.hidden = true;
  LIB.foot = foot;
  const askRow = el('div', 'laskw');
  buildLibAsk(askRow);
  L.append(hd, askRow, bar, note, grid, empty, foot);
  // pinch and ctrl-wheel zoom the grid, smoothly
  grid.addEventListener(
    'wheel',
    e => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      libZoomTo(LV.size * Math.exp(-e.deltaY * 0.004));
    },
    { passive: false },
  );
  const pts = new Map();
  let pd = 0,
    ps = 0;
  grid.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pd = Math.hypot(a[0] - b[0], a[1] - b[1]);
      ps = LV.size;
    }
  });
  grid.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2 && pd > 0) {
      const [a, b] = [...pts.values()];
      libZoomTo((ps * Math.hypot(a[0] - b[0], a[1] - b[1])) / pd);
    }
  });
  const up = e => {
    pts.delete(e.pointerId);
    if (pts.size < 2) pd = 0;
  };
  grid.addEventListener('pointerup', up);
  grid.addEventListener('pointercancel', up);
  grid.style.touchAction = 'pan-y';
  grid.addEventListener('mousemove', e => {
    LV.at = [e.clientX, e.clientY];
  });
  grid.addEventListener('mouseleave', () => {
    LV.at = null;
  });
  grid.addEventListener(
    'pointerdown',
    e => {
      if (/** @type {Element} */ (e.target).closest('.ltile')) pressed = true;
    },
    true,
  );
  libMarquee(grid);
  appEl.appendChild(L);
  LIB.el = L;
  hooks.buildFolderSide(L);
  libZoomTo(LV.size, true);
}
function libZoomTo(v, instant) {
  LV.size = isPhone() ? clamp(v, 84, 240) : clamp(v, 96, 320);
  store.set(isPhone() ? 'libSizeM' : 'libSize', Math.round(LV.size));
  if (LIB.zoomEl) LIB.zoomEl.value = LV.size;
  if (instant || state.reduceMotion) {
    LV.sizeNow = LV.size;
    LIB.grid.style.setProperty('--sz', LV.size + 'px');
    return;
  }
  if (LV.zt) return;
  const tick = () => {
    LV.sizeNow += (LV.size - LV.sizeNow) * 0.32;
    if (Math.abs(LV.size - LV.sizeNow) < 0.5) LV.sizeNow = LV.size;
    LIB.grid.style.setProperty('--sz', LV.sizeNow.toFixed(1) + 'px');
    LV.zt = LV.sizeNow !== LV.size ? requestAnimationFrame(tick) : 0;
  };
  LV.zt = requestAnimationFrame(tick);
}
export function libAlbums() {
  const s = new Set();
  S.lib.forEach(i => i.lib.albums.forEach(a => s.add(a)));
  return [...s].sort();
}
export function libFiltered() {
  let a = S.lib.filter(i => {
    const m = i.lib;
    if (!hooks.inFolder(i)) return false;
    if (LV.filter === 'picks' && m.flag !== 1) return false;
    if (LV.filter === 'rated' && m.rating < 3) return false;
    if (LV.filter === 'rejected' ? m.flag !== -1 : LV.filter !== 'all' && m.flag === -1) return false;
    if (LV.filter === 'edited' && !isEdited(i.P)) return false;
    if (LV.label && m.label !== LV.label) return false;
    if (LV.album && m.albums.indexOf(LV.album) < 0) return false;
    return true;
  });
  const taken = i => (i.exif && i.exif.taken) || '';
  const cmp =
    {
      added: (x, y) => y.lib.added - x.lib.added,
      taken: (x, y) => String(taken(y)).localeCompare(String(taken(x))) || y.lib.added - x.lib.added,
      rating: (x, y) => y.lib.rating - x.lib.rating || y.lib.added - x.lib.added,
      name: (x, y) => x.name.localeCompare(y.name),
    }[LV.sort] || (() => 0);
  return a.sort(cmp);
}
function renderLibFilters() {
  const f = LIB.filEl;
  f.textContent = '';
  const chip = (id, label) => {
    const b = el('button', 'lchip' + (LV.filter === id ? ' on' : ''), label);
    b.type = 'button';
    b.dataset.f = id;
    b.onclick = () => {
      LV.filter = id;
      store.set('libFilter', id);
      renderLibrary();
    };
    f.appendChild(b);
  };
  for (const [id, label] of FILTERS) chip(id, label);
  const dots = el('div', 'ldots');
  LABELS.slice(1).forEach(([id, c]) => {
    const d = el('button', 'ldot' + (LV.label === id ? ' on' : ''));
    d.type = 'button';
    d.style.background = c;
    d.title = 'Only ' + id;
    d.setAttribute('aria-label', 'Only ' + id + ' label');
    d.onclick = () => {
      LV.label = LV.label === id ? '' : id;
      renderLibrary();
    };
    dots.appendChild(d);
  });
  f.appendChild(dots);
  const al = libAlbums();
  if (al.length) {
    const s = el('select', 'lsel-s');
    s.setAttribute('aria-label', 'Album');
    const o0 = el('option', null, 'All albums');
    o0.value = '';
    s.appendChild(o0);
    al.forEach(a => {
      const o = el('option', null, a);
      o.value = a;
      s.appendChild(o);
    });
    s.value = LV.album;
    s.onchange = () => {
      LV.album = s.value;
      renderLibrary();
    };
    f.appendChild(s);
  }
}
// An album no photo is in any more, or a folder that is gone, would hide every photo, and its control may be gone too: the
// album filter is cleared, and the folder becomes the nearest one above that is still there
function dropGoneFilters() {
  if (LV.album && !S.lib.some(i => i.lib.albums.includes(LV.album))) LV.album = '';
  if (!LV.folder) return;
  const root = FOLD.roots.find(r => r.id === LV.folder.root);
  if (!root) LV.folder = null;
  else
    while (LV.folder.path && !inTree(root.tree, LV.folder.path) && !S.lib.some(hooks.inFolder))
      LV.folder = { root: root.id, path: LV.folder.path.split('/').slice(0, -1).join('/') };
}
const inTree = (tree, path) => !!path.split('/').reduce((n, k) => n && n.kids.get(k), tree);
// What the filters hide leaves the selection, whatever hid it, so that every action is on photos that can be seen. Also what
// was selected before the box being dragged, which would bring it back.
function dropHidden(list) {
  const shown = /** @type {Set<any>} */ (new Set(list));
  for (const s of [LV.sel, LV.base]) if (s) for (const i of s) if (!shown.has(i)) s.delete(i);
  if (!shown.has(LV.last)) LV.last = null;
  if (!shown.has(LV.hover)) LV.hover = null;
}
// What changed is changed: a photo still shown keeps its tile, so the scroll position, the keyboard focus and the pictures stay, and with
// nothing changed nothing is touched. Focus on a tile that goes moves to the next one, or the one before
const tileAt = e => {
  while (e && !e._img) e = e.nextElementSibling; // the drag box is in the grid too
  return e;
};
export function renderLibrary() {
  if (!LIB.el) return;
  dropGoneFilters();
  const list = libFiltered(),
    g = LIB.grid,
    bar = JSON.stringify([LV.filter, LV.label, LV.album, libAlbums()]);
  if (bar !== LV.bar) renderLibFilters();
  LV.bar = bar;
  dropHidden(list);
  LIB.countEl.textContent = S.lib.length
    ? list.length === S.lib.length
      ? S.lib.length + (S.lib.length === 1 ? ' photo' : ' photos')
      : list.length + ' of ' + S.lib.length
    : '';
  // large folders: the first screens at once, the rest in slices so the page never stalls; no entrance animation past 60 tiles
  const tok = (LV.rtok = (LV.rtok || 0) + 1),
    shown = new Set(list);
  // The tile that has the focus loses it while it is out of the grid, which can be for some slices, or into the next render: it gets it
  // back when it is put in, unless something else was focused meanwhile
  const focused = () => {
    const a = document.activeElement;
    if (g.contains(a)) return a;
    return LV.refocus && !LV.refocus.isConnected && (!a || a === document.body) ? LV.refocus : null;
  };
  let focus = /** @type {any} */ (focused()),
    changed = false;
  const own = focus && focus.closest('.ltile');
  if (own && !shown.has(own._img)) {
    let n = own;
    while (n && !shown.has(n._img)) n = n.nextElementSibling;
    if (!n) for (n = own; n && !shown.has(n._img);) n = n.previousElementSibling;
    focus = n ? n.querySelector('.lopen') : LIB.filEl.querySelector('.on');
  }
  g.classList.toggle('many', list.length > 60);
  // the browser's own scroll anchoring would follow the first tile in view to its new row; the position itself is kept
  const still = fn => {
    const top = g.scrollTop;
    changed = false;
    g.style.overflowAnchor = 'none';
    fn();
    if (changed) {
      LV.laid = (LV.laid || 0) + 1;
      if (g.scrollTop !== top) g.scrollTop = top; // reading it lays the tiles out, before anchoring is back on
      if (focus && focus !== document.activeElement && focus.isConnected) focus.focus({ preventScroll: true }); // moving a tile drops it
    }
    LV.refocus = focus && !focus.isConnected ? focus : null;
    g.style.overflowAnchor = '';
  };
  let i = 0,
    at = /** @type {any} the tile now at the place of list[i] */ (null);
  const place = max => {
    for (let made = 0; i < list.length; i++) {
      let t = LV.tiles.get(list[i]);
      if (t) libTile(list[i]);
      else if (made++ < max) t = libTileEl(list[i]);
      else return;
      if (at && t !== at && tileAt(at.nextElementSibling) === t) {
        at.remove(); // the photo here goes further down: put back in its turn, so that one tile moves and not all between
        at = t;
        changed = true;
      }
      if (t === at) at = tileAt(at.nextElementSibling);
      else {
        g.insertBefore(t, at);
        changed = true;
      }
    }
    __last.libRendered = list.length;
  };
  still(() => {
    for (const [img, t] of LV.tiles)
      if (!shown.has(img)) {
        t.remove();
        LV.tiles.delete(img);
        changed = true;
      }
    at = tileAt(g.firstElementChild);
    place(120);
  });
  const more = () => {
    if (LV.rtok !== tok) return;
    focus = focused();
    still(() => place(200));
    if (i < list.length) setTimeout(more, 16);
  };
  if (i < list.length) setTimeout(more, 16);
  // another filter, order or folder is seen from its top
  const view = JSON.stringify([LV.filter, LV.label, LV.album, LV.sort, LV.folder]);
  if (view !== LV.view && LV.view) g.scrollTop = 0;
  LV.view = view;
  LIB.emptyEl.hidden = list.length > 0;
  const empty = list.length ? '' : S.lib.length ? 'filter' : 'library ' + (LIB.unread ? 'unread ' + LIB.note : '');
  if (empty !== LV.empty) LIB.emptyEl.textContent = '';
  if (empty && empty !== LV.empty) {
    if (!S.lib.length) {
      const b = el('button', 'big');
      b.type = 'button';
      b.append(icon('open'), el('span', null, 'Open your photos'));
      b.onclick = () => $('#file').click();
      LIB.emptyEl.append(
        el('div', 'lart'),
        el('h4', null, !LIB.unread ? 'Your library is empty' : LIB.note ? 'Your photos cannot be shown' : 'Opening your library…'),
        el(
          'p',
          null,
          LIB.unread ? LIB.note : 'Bring in a batch: pick many photos at once, drop a folder’s worth here, or paste one. They stay on this device.',
        ),
        b,
      );
    } else LIB.emptyEl.append(el('p', null, 'Nothing matches this filter.'));
  }
  LV.empty = empty;
  hooks.renderLibFoot();
}
let selSrN = 0;
function libTileEl(img) {
  const t = el('div', 'ltile');
  // a group, not a button: the open control is the inner button, so the ⋯ button is not nested in another control
  t.setAttribute('role', 'group');
  t.setAttribute('aria-label', img.name);
  t.dataset.id = img.dbid;
  t._img = img;
  const fr = el('div', 'lfr'),
    im = el('img');
  im.alt = '';
  im.draggable = false;
  fr.appendChild(im);
  const badges = el('div', 'lbad'),
    name = el('div', 'lnm'),
    chk = el('span', 'lchk');
  const open = el('button', 'lopen');
  open.type = 'button';
  open.setAttribute('aria-label', 'Open ' + img.name); // the name too: lists of buttons and voice control see only the button
  const sr = el('span', 'lsr'); // "Selected" for the Open button's description (Space toggles the selection)
  sr.id = 'lsel' + ++selSrN;
  t.append(fr, open, chk, badges, name, moreBtn(img, 'lmore'), sr);
  LV.tiles.set(img, t);
  libTile(img);
  t.onclick = e => {
    if (LV.selecting || e.shiftKey || e.metaKey || e.ctrlKey) {
      libToggleSel(img, e.shiftKey);
      return;
    }
    libOpen(img);
  };
  open.onkeydown = e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      libOpen(img);
    } else if (e.key === ' ') {
      e.preventDefault();
      libToggleSel(img);
    }
  };
  t.onmouseenter = () => {
    LV.hover = img;
  };
  t.addEventListener('focusin', () => {
    LV.hover = img;
  });
  t.onmouseleave = () => {
    if (LV.hover === img) LV.hover = null;
  };
  t.addEventListener('focusout', () => {
    if (LV.hover === img) LV.hover = null;
  });
  // touch: long-press starts selecting
  // the press is also timed from the events themselves, so a busy main thread (thumbnails rendering) cannot turn a long press into a tap
  let lp = 0,
    lpT = 0;
  const lpFire = () => {
    lp = -1;
    if (!LV.selecting) setLibSelecting(true);
    libToggleSel(img);
  };
  t.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    lpT = e.timeStamp;
    lp = setTimeout(lpFire, 480);
  });
  const cl = () => {
    if (lp > 0) clearTimeout(lp);
  };
  t.addEventListener('pointerup', e => {
    if (lp > 0 && e.pointerType === 'touch' && e.timeStamp - lpT >= 480) {
      clearTimeout(lp);
      lpFire();
      return;
    }
    cl();
  });
  t.addEventListener('pointercancel', cl);
  t.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' && lp > 0 && Math.abs(e.movementX) + Math.abs(e.movementY) > 6) clearTimeout(lp);
  });
  t.addEventListener(
    'click',
    e => {
      if (lp === -1) {
        e.stopImmediatePropagation();
        lp = 0;
      }
    },
    true,
  );
  return t;
}
export function libTile(img) {
  const t = LV.tiles.get(img);
  if (!t) return;
  const m = img.lib,
    im = t.querySelector('img');
  const blob = LV.before ? m.thumb0 : m.thumb || m.thumb0,
    key = LV.before ? 'url0' : m.thumb ? 'url' : 'url0';
  if (blob && !m[key]) m[key] = URL.createObjectURL(blob);
  if (blob && im.src !== m[key]) {
    im.src = m[key];
  }
  const ar = img.w / img.h,
    sel = LV.sel.has(img),
    rf = (img.exif && img.exif.raw) || (m.fsrc && RAW_RX.test(m.fsrc.path) && m.fsrc.path.split('.').pop().toUpperCase());
  // all that is shown below: a tile that shows it already is left alone
  const is = [
    img.name,
    ar,
    sel,
    img === S.cur,
    m.rating,
    m.flag,
    m.label,
    !!m.vcOf,
    !!m.missing,
    !!m.bad,
    !!m.stale && !LV.before,
    !!m.pending && !m.thumb0,
    rf,
  ].join('|');
  if (t._is === is) return;
  t._is = is;
  t.style.setProperty('--ar', String(clamp(ar, 0.5, 2)));
  t.classList.toggle('sel', sel);
  const sr = t.querySelector('.lsr'),
    open = t.querySelector('.lopen');
  if (sr && open) {
    sr.textContent = sel ? 'Selected' : '';
    if (sel) open.setAttribute('aria-describedby', sr.id);
    else open.removeAttribute('aria-describedby');
  }
  t.classList.toggle('rej', m.flag === -1);
  t.classList.toggle('cur', img === S.cur);
  t.classList.toggle('stale', !!m.stale && !LV.before);
  t.classList.toggle('pend', !!m.pending && !m.thumb0);
  t.classList.toggle('miss', !!m.missing);
  const b = t.querySelector('.lbad');
  b.textContent = '';
  if (m.rating) {
    const st = el('span', 'lst', '★'.repeat(m.rating));
    st.setAttribute('aria-label', m.rating + ' stars');
    b.appendChild(st);
  }
  if (m.flag === 1) b.appendChild(el('span', 'lpk', 'Pick'));
  if (m.flag === -1) b.appendChild(el('span', 'lpk rj', 'Reject'));
  if (m.vcOf) b.appendChild(el('span', 'lpk', 'Copy'));
  if (m.missing) b.appendChild(el('span', 'lpk rj', 'Missing'));
  else if (m.bad) b.appendChild(el('span', 'lpk rj', 'Cannot read'));
  if (m.label) {
    const d = el('i', 'llb');
    d.style.background = labelCol(m.label);
    b.appendChild(d);
  }
  if (rf) b.appendChild(el('span', 'lpk lraw', rf));
  t.querySelector('.lnm').textContent = img.name;
}
export function setLibSelecting(on) {
  LV.selecting = on;
  if (!on) {
    LV.sel.clear();
    LV.last = LV.base = null;
  }
  if (LIB.el) {
    LIB.el.classList.toggle('selecting', on);
    LIB.selB.classList.toggle('on', on);
    /** @type {HTMLElement} its label */ (LIB.selB.querySelector('span')).textContent = on ? 'Done' : 'Select';
    for (const img of LV.tiles.keys()) libTile(img);
    hooks.renderLibFoot();
  }
}
function libToggleSel(img, range) {
  if (!LV.selecting) setLibSelecting(true);
  if (range) {
    // from the last photo clicked; with none, or one that is gone or hidden, this photo alone, and the next range starts here
    const list = /** @type {any[]} */ (libFiltered()),
      a = list.indexOf(LV.last),
      b = list.indexOf(img);
    if (a >= 0 && b >= 0) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) LV.sel.add(list[i]);
    else LV.sel.add(img);
  } else if (LV.sel.has(img)) LV.sel.delete(img);
  else LV.sel.add(img);
  LV.last = img;
  libTile(img);
  if (range) for (const i of LV.tiles.keys()) libTile(i);
  hooks.renderLibFoot();
}
// ---- choosing what is selected: all, none, invert, by flag, rating or label, and dragging a box ---------------------
// all of these work on the photos the filters show, and leave the library in select mode
function libSelSync() {
  for (const i of LV.tiles.keys()) libTile(i);
  hooks.renderLibFoot();
}
export function libSelAll() {
  setLibSelecting(true);
  libFiltered().forEach(i => LV.sel.add(i));
  libSelSync();
}
export function libSelNone() {
  if (!LV.selecting) return;
  LV.sel.clear();
  LV.last = null;
  libSelSync();
}
export function libSelInvert() {
  setLibSelecting(true);
  for (const i of libFiltered()) {
    if (LV.sel.has(i)) LV.sel.delete(i);
    else LV.sel.add(i);
  }
  libSelSync();
}
// add: keep what is already selected (Shift-click in the menu)
export function libSelBy(fn, add) {
  setLibSelecting(true);
  if (!add) LV.sel.clear();
  let n = 0;
  for (const i of libFiltered())
    if (fn(i)) {
      LV.sel.add(i);
      n++;
    }
  libSelSync();
  toast(n ? (add ? 'Added ' : 'Selected ') + n + (n === 1 ? ' photo' : ' photos') : 'No photos here match', 1400);
  return n;
}
/** @type {[string, (img: any) => boolean][]} */
export const LIB_SEL_BY = [
  ['Picks', i => i.lib.flag === 1],
  ['Rejected', i => i.lib.flag === -1],
  ['Unflagged', i => !i.lib.flag],
  ['5 stars', i => i.lib.rating >= 5],
  ['4 stars or more', i => i.lib.rating >= 4],
  ['3 stars or more', i => i.lib.rating >= 3],
  ['Unrated', i => !i.lib.rating],
  ['Edited', i => isEdited(i.P)],
  ['Not edited', i => !isEdited(i.P)],
  ...LABELS.slice(1).map(([id]) => /** @type {[string, (img: any) => boolean]} */ ([id[0].toUpperCase() + id.slice(1) + ' label', i => i.lib.label === id])),
];
function libSelMenu(anchor) {
  const old = $('#menu');
  const again = old && old._for === 'libsel';
  if (old) old.remove();
  if (again) return;
  const m = el('div');
  m.id = 'menu';
  m.classList.add('pmenu', 'lselmenu');
  m._for = 'libsel';
  m.setAttribute('role', 'menu');
  m.setAttribute('aria-label', 'Selection options');
  const shown = libFiltered().length;
  const it = (ic, label, fn, id, kb, off) => {
    const b = el('button');
    b.type = 'button';
    if (id) b.id = id;
    b.setAttribute('role', 'menuitem');
    if (ic) b.appendChild(icon(ic));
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
  };
  it('select', 'Select all', libSelAll, 'ls-all', MODK + ' A', !shown);
  it('x', 'Select none', libSelNone, 'ls-none', MODK + ' D', !LV.sel.size);
  it('invert', 'Invert selection', libSelInvert, 'ls-inv', MODK + ' I', !shown);
  m.appendChild(el('div', 'msep'));
  m.appendChild(el('div', 'mhead', 'Select by · Shift-click adds'));
  const ic = { Picks: 'flag', Rejected: 'reject', Edited: 'wand' };
  LIB_SEL_BY.forEach(([name, fn], k) => {
    if (k === 3 || k === 7 || k === 9) m.appendChild(el('div', 'msep'));
    const b = it(ic[name] || (/star/.test(name) ? 'star' : null), name, e => libSelBy(fn, e.shiftKey), 'ls-by-' + k, '', !shown);
    if (!b.querySelector('svg')) {
      const lab = LABELS.find(([id]) => name.toLowerCase().startsWith(id) && id);
      const d = el('i', 'mdot');
      if (lab) d.style.background = lab[1];
      b.prepend(d);
    }
  });
  m.style.position = 'fixed';
  m.style.visibility = 'hidden';
  appEl.appendChild(m);
  const a = anchor.getBoundingClientRect(),
    w = m.offsetWidth,
    h = m.offsetHeight,
    W = innerWidth,
    H = innerHeight;
  const x = Math.min(Math.max(8, a.right - w), W - w - 8);
  let y = a.bottom + 6;
  if (y + h > H - 8) y = Math.max(8, H - h - 8);
  m.style.left = x + 'px';
  m.style.top = y + 'px';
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
  const f = m.querySelector('button:not(:disabled)');
  if (f) f.focus({ preventScroll: true });
}
// drag a box over the grid with the mouse to select the photos it touches: Shift or Ctrl/Cmd adds to the selection,
// Alt takes away. A drag can start on a tile (tiles are not draggable: dropping files from the desktop goes through the
// window's drop handler, which this never touches). Touch keeps scrolling and long-press.
function libMarquee(grid) {
  /** @type {any} the box being dragged over the grid */
  let D = null;
  const box = el('div', 'lmarq');
  box.hidden = true;
  const pt = e => {
    const r = grid.getBoundingClientRect();
    return [e.clientX - r.left + grid.scrollLeft, e.clientY - r.top + grid.scrollTop];
  };
  const rects = () => {
    const r = grid.getBoundingClientRect(),
      out = [];
    for (const [img, t] of LV.tiles) {
      if (!t.isConnected) continue;
      const b = t.getBoundingClientRect();
      out.push([img, b.left - r.left + grid.scrollLeft, b.top - r.top + grid.scrollTop, b.right - r.left + grid.scrollLeft, b.bottom - r.top + grid.scrollTop]);
    }
    return out;
  };
  const drop = () => {
    if (D) {
      cancelAnimationFrame(D.raf);
      cancelAnimationFrame(D.q);
    }
    D = LV.base = null;
    box.hidden = true;
    grid.classList.remove('marq');
  };
  const measure = () => {
    D.rs = rects();
    D.laid = LV.laid;
  };
  const update = () => {
    if (!D || !D.on) return;
    if (!LV.base) return drop(); // Escape, or the Library closed
    const [x0, y0] = D.a,
      [x1, y1] = D.b,
      l = Math.min(x0, x1),
      t = Math.min(y0, y1),
      r = Math.max(x0, x1),
      b = Math.max(y0, y1);
    Object.assign(box.style, { left: l + 'px', top: t + 'px', width: r - l + 'px', height: b - t + 'px' });
    if (D.laid !== LV.laid) measure(); // more tiles rendered in, or others, or in another order
    const next = new Set(LV.base);
    for (const [img, a, c, d, e] of D.rs)
      if (a < r && d > l && c < b && e > t) {
        if (D.mode === 'sub') next.delete(img);
        else next.add(img);
      }
    const changed = [];
    for (const i of LV.tiles.keys()) if (next.has(i) !== LV.sel.has(i)) changed.push(i);
    if (changed.length) {
      LV.sel.clear();
      next.forEach(i => LV.sel.add(i));
      changed.forEach(libTile);
      hooks.renderLibFoot();
    }
  };
  // scroll the grid when the pointer sits near its top or bottom edge
  const auto = () => {
    if (!D || !D.on) return;
    if (!LV.base) return drop();
    const r = grid.getBoundingClientRect(),
      y = D.cy,
      edge = 40;
    let v = 0;
    if (y < r.top + edge) v = -Math.ceil((r.top + edge - y) / 3);
    else if (y > r.bottom - edge) v = Math.ceil((y - r.bottom + edge) / 3);
    if (v) {
      const s0 = grid.scrollTop;
      grid.scrollTop += Math.max(-30, Math.min(30, v));
      if (grid.scrollTop !== s0) {
        D.b = [D.cx - r.left + grid.scrollLeft, D.cy - r.top + grid.scrollTop];
        update();
      }
    }
    D.raf = requestAnimationFrame(auto);
  };
  grid.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    if (D) end(e); // its release never came
    if (e.target.closest('button:not(.lopen), input, select, a, .lmore')) return;
    // past the content on the right edge is the scrollbar
    if (e.offsetX > grid.clientWidth && e.target === grid) return;
    D = {
      id: e.pointerId,
      a: pt(e),
      b: pt(e),
      x: e.clientX,
      y: e.clientY,
      cx: e.clientX,
      cy: e.clientY,
      on: false,
      mode: e.altKey ? 'sub' : e.shiftKey || e.ctrlKey || e.metaKey ? 'add' : 'new',
      tile: e.target.closest('.ltile'),
    };
  });
  grid.addEventListener('pointermove', e => {
    if (!D || e.pointerId !== D.id) return;
    if (!(e.buttons & 1)) return end(e); // let go outside the window, or over a menu
    D.cx = e.clientX;
    D.cy = e.clientY;
    if (!D.on) {
      if (Math.hypot(e.clientX - D.x, e.clientY - D.y) < 6) return;
      D.on = true;
      try {
        grid.setPointerCapture(e.pointerId);
      } catch (_) {}
      if (!LV.selecting) setLibSelecting(true);
      LV.base = D.mode === 'new' ? new Set() : new Set(LV.sel);
      measure();
      grid.classList.add('marq');
      box.hidden = false;
      if (box.parentNode !== grid) grid.appendChild(box);
      D.raf = requestAnimationFrame(auto);
    }
    e.preventDefault();
    D.b = pt(e);
    if (!D.q)
      D.q = requestAnimationFrame(() => {
        if (D) {
          D.q = 0;
          update();
        }
      });
  });
  const end = e => {
    if (!D || e.pointerId !== D.id) return;
    const was = D;
    if (was.on) {
      if (e.type === 'pointerup') was.b = pt(e); // otherwise the box ends where it was last seen held
      update();
      // the click that follows the drag must not open or toggle the tile under the pointer
      const eat = ev => {
        ev.stopImmediatePropagation();
        ev.preventDefault();
      };
      window.addEventListener('click', eat, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', eat, true), 0);
      if (LV.sel.size) LV.last = null;
    } else if (e.type === 'pointerup' && !was.tile && e.target === grid && LV.selecting && was.mode === 'new') libSelNone(); // a plain click on the empty grid clears the selection
    drop();
  };
  grid.addEventListener('pointerup', end);
  grid.addEventListener('pointercancel', end);
  grid.addEventListener('lostpointercapture', e => {
    if (D && D.on) end(e);
  });
  // a context menu takes the release for itself
  grid.addEventListener('contextmenu', () => {
    if (D) end({ type: 'contextmenu', pointerId: D.id });
  });
}
// A tile focused by a press is not marked by the keyboard, nor is one that a script moves that focus to, until Tab moves it
// (:focus-visible cannot tell in Firefox, see keyboard.js)
let pressed = false;
window.addEventListener('keydown', e => e.key === 'Tab' && (pressed = false), true);
// The photo a key acts on when none are being selected: the one marked by the pointer or by the keyboard's focus,
// the later of the two. Looked up when the key is pressed: tiles scroll, move and go under a pointer at rest.
function libMarked() {
  const g = LIB.grid,
    tile = q => /** @type {(HTMLElement & { _img?: any }) | null | undefined} */ (q?.closest('.ltile')),
    r = g.getBoundingClientRect(),
    p = LV.at && tile(document.elementFromPoint(LV.at[0], LV.at[1])),
    // a tile that has only just come under the pointer is not marked yet
    over = p && (p._img === LV.hover || p.matches(':hover')) ? p._img : null,
    k = document.activeElement,
    f = k && !pressed && k.matches('.lopen') ? tile(k) : null,
    b = f && f.getBoundingClientRect(),
    // scrolled out of sight, its mark cannot be seen
    foc = b && b.bottom > r.top && b.top < r.bottom ? f._img : null,
    img = LV.hover && (LV.hover === over || LV.hover === foc) ? LV.hover : over || foc;
  return img && !img.lib.gone ? img : null;
}
// While selecting, the selection only: when a key has emptied it (the photos left the filter), the next one must not fall to
// whichever photo has moved under the pointer
function libTargets() {
  if (LV.selecting) return [...LV.sel];
  const img = libMarked();
  return img ? [img] : [];
}
// The photos a dialog or menu was opened for, as they are when its button is pressed: a scan or a sidecar may have taken some
// out of the library, or out of the selection, since
export function libStill(list) {
  const sel = list.length > 0 && list.every(i => LV.sel.has(i));
  return () => {
    const now = list.filter(i => !i.lib.gone && (!sel || LV.sel.has(i)));
    if (list.length && !now.length) toast(list.length === 1 ? 'That photo is no longer shown here' : 'Those photos are no longer shown here', 2600);
    return now;
  };
}
// after a rating, a flag, a label or an edit: with a filter on, other photos may be the ones to show
export function libRefilter() {
  if (LV.filter !== 'all' || LV.label) renderLibrary();
}
export function libSetMeta(list, fn, label) {
  for (const img of list) {
    fn(img.lib);
    libSave(img);
    libTile(img);
  }
  if (label) toast(label, 1200);
  libRefilter();
}
export function libKey(e) {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
  const k = e.key,
    mod = (e.metaKey || e.ctrlKey) && !e.altKey;
  if (k === 'Escape') {
    e.stopPropagation();
    if (LV.selecting) setLibSelecting(false);
    else closeLibrary();
    return;
  }
  if (mod && k.toLowerCase() === 'z' && !e.shiftKey) {
    e.preventDefault();
    if (!batchUndo()) toast('Nothing to undo here. Each photo keeps its own history.');
    return;
  }
  if (mod && k.toLowerCase() === 'a') {
    e.preventDefault();
    if (e.shiftKey) libSelNone();
    else libSelAll();
    return;
  }
  if (mod && !e.shiftKey && k.toLowerCase() === 'd') {
    e.preventDefault();
    libSelNone();
    return;
  }
  if (mod && !e.shiftKey && k.toLowerCase() === 'i') {
    e.preventDefault();
    libSelInvert();
    return;
  }
  // the rest are plain keys: with Ctrl, ⌘ or Alt they are the browser's (Ctrl + 0, Ctrl + P), and one held down must not go
  // on to the photos that move up as others leave the filter
  if (e.ctrlKey || e.metaKey || e.altKey || (e.getModifierState && e.getModifierState('AltGraph')) || e.repeat) return;
  // where digits need Shift (AZERTY), the digit's key without it counts too
  const n = /^[0-9]$/.test(k) ? k : (!e.shiftKey && /^Digit([0-9])$/.exec(e.code || '')?.[1]) || '',
    flag = { p: 1, x: -1, u: 0 }[k.toLowerCase()];
  if (!n && flag === undefined) return;
  const list = libTargets();
  if (!list.length) {
    if (LV.selecting) toast('No photos selected', 1400);
    return;
  }
  e.stopPropagation();
  if (n) e.preventDefault();
  if (flag !== undefined)
    libSetMeta(
      list,
      m => {
        m.flag = flag;
      },
      flag === 1 ? 'Picked' : flag ? 'Rejected' : 'Flag cleared',
    );
  else if (+n <= 5)
    libSetMeta(
      list,
      m => {
        m.rating = +n;
      },
      n === '0' ? 'Rating cleared' : n + (n === '1' ? ' star' : ' stars'),
    );
  else {
    const id = LABELS[+n - 5][0];
    libSetMeta(list, m => {
      m.label = m.label === id ? '' : id;
    });
  }
}
