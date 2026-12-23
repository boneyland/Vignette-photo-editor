// Pro folders, the logic: link a folder (live handle, <input webkitdirectory> or dropped), list it, keep its records, read
// and write sidecar files, thumbnails and originals, and the photos folder that serve.mjs shares (docs/es-modules-migration.md,
// step 4.10). Moved out of vignette.js without changes; the sidebar and the two dialogs are in ui/folders.js.
import { RAW_RX } from './raw.js';
import { APP_SLUG, APP_NAME } from '../core/constants.js';
import { __last, S, LIB, STORE_SLUG, store } from '../core/state.js';
import { makeImage, curP } from './photos.js';
import {
  uid,
  libMeta,
  dbPut,
  dbDel,
  dbForget,
  dbDropPhotos,
  dbWaits,
  libTx,
  libRetry,
  dbGet,
  smallCanvas,
  thumb0Of,
  libSave,
  libDirty,
  markSeen,
  LABELS,
  DAY,
} from './library.js';
import { pushStep } from './history.js';
import { histDrop, openNow } from './hist-store.js';
import { layerRefs, checkLater, dropLayerBlobs, otherTabs } from './layer-blobs.js';
import { cloneP, sanitizeRecipe, recipeDiff } from '../core/model.js';
import { el, clamp } from '../core/util.js';
import { appEl } from './render.js';
import { TIFF_RX, HEIF_RX, SVG_RX, decodeOriginal } from './formats.js';
import { readExif } from '../core/analysis.js';
import { hooks } from '../core/hooks.js';

// ---- Pro: link a folder ------------------------------------------------------------------------------------------
// Live: a folder handle (showDirectoryPicker) kept in IndexedDB, permission asked again after a reload, Rescan, and
// optional sidecar files next to the photos. Snapshot: a folder chosen with <input webkitdirectory> or dropped; this view
// cannot keep a live link to it, so it says so and offers Re-link. Either way: list first, thumbnails in a queue,
// originals decoded only when a photo is opened; thousands of files without freezing; RAW listed as unsupported.
/**
 * @typedef {object} FolderRoot a linked folder
 * @property {string} id @property {string} name @property {string} mode 'live', 'snapshot' or 'server' @property {any} handle the live link's handle
 * @property {number} created @property {number} count @property {number} rawN @property {number} skipped @property {number} missing @property {any} tree
 * @property {boolean} sidecars @property {string} [perm] the live link's permission; for the server's folders 'granted' on the one it shares now, else 'offline'
 * @property {string} [dir] a server folder's absolute path, which tells one from another (absent in records from before it was kept)
 * @property {boolean} [kept] the live link's handle is stored @property {number} [twins] JPEGs hidden beside their RAW @property {any[]} [raw] @property {number} [scanned]
 * (a root without it was never listed in full, and is not stored)
 * @property {string} [wperm] a live link's permission to write; Sidecars are paused while it is not 'granted' @property {number} [sideBad] sidecars the last scan could not read
 * @property {string | null} [sideErr] why the last sidecar write failed @property {number} [sideErrAt] when that was last said
 * @property {string | null} [busy] what a scan is doing, shown in the sidebar
 */
export const FOLD = {
  roots: /** @type {FolderRoot[]} */ ([]),
  files: new Map(),
  handles: new Map(),
  q: /** @type {import('./photos.js').Photo[]} */ ([]),
  pumping: false,
  sideT: new Map(), // sidecar writes waiting for the edits to settle
  sideRun: Promise.resolve(), // and the writes themselves, one after another
  /** @type {Promise<any> | null | undefined} one scan of the server's folder at a time */
  serverScan: undefined,
  /** @type {Promise<any> | null | undefined} that scan's first part: which of the folders the server shares now */
  serverFound: undefined,
  serverHidden: '', // the path of the folder shared now, if it was unlinked
};
export const IMG_EXT = /\.(jpe?g|png|webp|gif|bmp|avif|tiff?|heic|heif|hif|svg)$/i,
  RAW_EXT = RAW_RX,
  SIDE_EXT = '.' + APP_SLUG + '.json',
  OLD_SIDES = ['.brightloom.json', '.lumens.json']; // sidecars written under the old names are still read
export const fkey = (root, path) => root + '/' + path;
// what this view can do: the live link needs showDirectoryPicker and a top-level (or permitted) frame
export function folderSupport() {
  const live = typeof window.showDirectoryPicker === 'function',
    framed = (() => {
      try {
        return window.self !== window.top;
      } catch (e) {
        return true;
      }
    })();
  const inp = document.createElement('input'),
    dir = 'webkitdirectory' in inp,
    drop = typeof DataTransferItem !== 'undefined' && 'webkitGetAsEntry' in DataTransferItem.prototype;
  const r = {
    live,
    framed,
    fallback: dir,
    drop,
    path: live && !framed ? 'live' : live ? 'live, if this frame allows it (else the fallback)' : dir ? 'fallback (choose again to refresh)' : 'none',
  };
  __last.folderSupport = r;
  return r;
}
// ---- one scan at a time, and none for a folder that has left ---------------------------------------------------------
const turns = new WeakMap();
const SNAPSHOTS = {}; // the turn of matching a snapshot to a folder: each match needs the photos the one before added
/** fn, once every earlier one for this key has ended: two scans of one folder side by side would each add the same photos
 * @template T @param {object} key @param {() => Promise<T>} fn @returns {Promise<T>} */
function inTurn(key, fn) {
  const p = (turns.get(key) || Promise.resolve()).then(fn);
  turns.set(
    key,
    p.then(
      () => {},
      () => {},
    ),
  );
  return p;
}
// still in the sidebar? Asked after every wait of a scan: a folder unlinked meanwhile must not get its photos back
const linked = root => FOLD.roots.includes(root);
// ---- listing ----------------------------------------------------------------------------------------------------
export const yieldNow = () => new Promise(r => setTimeout(r, 0));
export async function listHandle(dir, prefix, out, st) {
  for await (const h of dir.values()) {
    const path = prefix ? prefix + '/' + h.name : h.name;
    if (h.kind === 'directory') {
      if (!h.name.startsWith('.')) await listHandle(h, path, out, st);
      continue;
    }
    out.push({ path, name: h.name, h });
    if (++st.n % 200 === 0) {
      st.tick && st.tick(st.n);
      await yieldNow();
    }
  }
  return out;
}
export async function listEntries(entry, prefix, out, st) {
  // a dropped folder: FileSystemDirectoryEntry, read in batches. A folder that cannot be read ends the listing with its
  // error, as photos left out would count as missing; one file that cannot (a dead link) is only noted in st.unread
  if (entry.isFile) {
    const path = prefix ? prefix + '/' + entry.name : entry.name,
      f = await new Promise((res, rej) => entry.file(res, rej)).catch(e => {
        (st.unread = st.unread || []).push(path);
        st.error = e;
        return null;
      });
    if (f) {
      out.push({ path, name: entry.name, file: f });
      if (++st.n % 200 === 0) {
        st.tick && st.tick(st.n);
        await yieldNow();
      }
    }
    return out;
  }
  if (!entry.isDirectory || entry.name.startsWith('.')) return out;
  const rd = entry.createReader(),
    path = prefix == null ? '' : prefix ? prefix + '/' + entry.name : entry.name;
  for (;;) {
    const batch = await new Promise((res, rej) => rd.readEntries(res, rej));
    if (!batch.length) break;
    for (const e of batch) await listEntries(e, path, out, st);
  }
  return out;
}
// A root's listing by list(st), with the sidebar saying so meanwhile; null if it fails, even part-way. Then nothing may be
// synced, as the photos not listed would be marked missing: the person is told, and a folder not linked before leaves the sidebar.
async function listRoot(root, list) {
  const st = /** @type {{ n: number, tick: (n: number) => void, unread?: string[], error?: any }} */ ({
    n: 0,
    tick: n => busyFolder(root, 'Listing ' + root.name + '… ' + n + ' files'),
  });
  busyFolder(root, 'Listing ' + root.name + '…');
  try {
    const out = await list(st);
    if (!out.length && st.error) throw st.error; // not one file could be read: the folder is out of reach
    return { list: out, unread: st.unread || [] };
  } catch (e) {
    __last.folderListError = e && (e.name || String(e));
    if (!linked(root)) return null; // unlinked meanwhile: nothing to tell
    const refused = !!e && e.name === 'NotAllowedError',
      fresh = !root.scanned && !photosOf(root).length;
    if (refused && root.mode === 'live') root.perm = 'prompt'; // so that it offers Reconnect
    if (fresh) dropRoot(root);
    hooks.toast(
      'Could not read all of ' +
        root.name +
        (fresh ? ', so it was not added. ' : ', so its photos and edits were left as they are. ') +
        (!refused
          ? 'Check that its drive or card is connected, then try again.'
          : root.mode === 'live' && !fresh
            ? 'This page may not read it any more: press Reconnect and allow it.'
            : 'This page was not allowed to read it: try again and allow it.'),
      5200,
    );
    return null;
  } finally {
    busyFolder(root, null);
  }
}
// ---- a root and its records --------------------------------------------------------------------------------------
export function folderTree(paths) {
  const root = { name: '', path: '', n: 0, kids: new Map() };
  for (const p of paths) {
    const parts = p.split('/');
    parts.pop();
    let node = root;
    root.n++;
    for (let i = 0; i < parts.length; i++) {
      const sub = parts.slice(0, i + 1).join('/');
      if (!node.kids.has(parts[i])) node.kids.set(parts[i], { name: parts[i], path: sub, n: 0, kids: new Map() });
      node = node.kids.get(parts[i]);
      node.n++;
    }
  }
  return root;
}
// is this path under a folder the server could not read ('' for all of it), or itself a file it could not look at?
const inUnread = unread => {
  const s = new Set(unread);
  return path => s.has('') || path.split('/').some((_, i, a) => s.has(a.slice(0, i + 1).join('/')));
};
const photosOf = root => S.lib.filter(i => i.lib.fsrc && i.lib.fsrc.root === root.id);
// o.unread: what the server could not read; o.unreadable: files of a dropped folder that are there, but could not be opened
export async function syncRoot(root, list, o) {
  if (!linked(root)) return null;
  o = o || {};
  const T = performance.now(),
    byPath = /** @type {Map<string, import('./photos.js').Photo[]>} a file's photo and its virtual copies */ (new Map()),
    seen = new Set(o.unreadable),
    sized = [], // photos whose file size was not known, or has changed
    imgs = [],
    raw = [],
    side = new Map();
  let skipped = 0;
  for (const img of photosOf(root)) {
    const a = byPath.get(img.lib.fsrc.path);
    if (a) a.push(img);
    else byPath.set(img.lib.fsrc.path, [img]);
  }
  for (const e of list) {
    if (e.name.endsWith(SIDE_EXT)) side.set(e.path.slice(0, -SIDE_EXT.length), e);
    else if (OLD_SIDES.some(x => e.name.endsWith(x))) {
      const x = /** @type {string} found by some() above */ (OLD_SIDES.find(x => e.name.endsWith(x))),
        k = e.path.slice(0, -x.length);
      if (!side.has(k)) side.set(k, e);
    } else if (IMG_EXT.test(e.name)) imgs.push(e);
    else if (RAW_EXT.test(e.name)) {
      raw.push(e.path);
      imgs.push(e);
    } else skipped++;
  }
  // a camera shooting RAW + JPEG writes two files per photo: show the RAW, and keep the JPEG twin only if it was already in the library
  let twins = 0;
  if (raw.length) {
    const rawBase = new Set(raw.map(p => p.replace(/\.[^./]+$/, '').toLowerCase()));
    for (let i = imgs.length - 1; i >= 0; i--) {
      const e = imgs[i];
      if (/\.jpe?g$/i.test(e.name) && rawBase.has(e.path.replace(/\.[^./]+$/, '').toLowerCase()) && !byPath.has(e.path)) {
        imgs.splice(i, 1);
        twins++;
      }
    }
  }
  let added = 0,
    k = 0;
  for (const e of imgs) {
    seen.add(e.path);
    if (e.file) FOLD.files.set(fkey(root.id, e.path), e.file);
    if (e.h) FOLD.handles.set(fkey(root.id, e.path), e.h);
    const have = byPath.get(e.path);
    if (!have) {
      const img = makeImage({ name: e.name.replace(/\.[^.]+$/, '').slice(0, 80), kind: 'user', w: 1500, h: 1000 });
      img.dbid = uid();
      img.lib = libMeta({ fsrc: { root: root.id, path: e.path, ...(e.file && { size: e.file.size }) }, blob: null, pending: true, added: Date.now() - k });
      img.hist = [{ label: 'From folder ' + root.name, P: cloneP(img.P), t: Date.now() }];
      img.hi = 0;
      S.lib.push(img);
      added++;
      FOLD.q.push(img);
    } else {
      let size = e.file ? e.file.size : undefined;
      if (e.h && have.some(i => i.lib.fsrc.size === undefined)) {
        size = await sizeOf(e.h); // stored before sizes were kept
        if (!linked(root)) return null;
      }
      for (const img of have) {
        if (size !== undefined && img.lib.fsrc.size !== size) {
          img.lib.fsrc.size = size;
          sized.push(img);
        }
        if (img.lib.missing) {
          img.lib.missing = false;
          hooks.libTile(img);
        }
        if (!img.lib.thumb0) FOLD.q.push(img);
      }
    }
    if (++k % 400 === 0) {
      await yieldNow();
      if (!linked(root)) return null; // removeRoot() took the photos added so far with it
    }
  }
  saveSizes(sized);
  // a photo gone from the server's photos folder leaves the library; elsewhere, and under a folder the server could not
  // read (o.unread), the photo is kept, marked missing, in case it comes back
  const unlisted = inUnread(o.unread);
  let missing = 0;
  const gone = new Set();
  for (const [p, have] of byPath)
    if (!seen.has(p)) {
      if (root.mode === 'server' && !unlisted(p)) have.forEach(i => gone.add(i));
      else {
        for (const i of have) i.lib.missing = true;
        missing++; // files, as the other counts
      }
    }
  if (gone.size) {
    await dropImages(gone);
    hooks.renderStrip();
    hooks.syncLibButton();
    if (!linked(root)) return null;
  }
  Object.assign(root, { count: imgs.length, raw: [], rawN: raw.length, twins, skipped, missing, tree: folderTree(imgs.map(e => e.path)), scanned: Date.now() });
  const was = saved.get(root);
  if (!was || was.text !== rootText(root) || was.handle !== root.handle) saveRoot(root); // a scan that found nothing new writes nothing
  hooks.renderLibrary(); // and changes nothing on the page
  folderPump();
  hooks.syncFolders();
  await readSidecars(root, side); // now, not with the thumbnails: a reload may come before those are made
  __last.folderScan = {
    root: root.name,
    mode: root.mode,
    images: imgs.length,
    added,
    raw: raw.length,
    twins,
    skipped,
    missing,
    removed: gone.size,
    sidecars: side.size,
    ms: Math.round(performance.now() - T),
  };
  return __last.folderScan;
}
const sizeOf = async h => {
  try {
    return (await h.getFile()).size;
  } catch (e) {
    return undefined;
  }
};
// Into the records there are, in one transaction, rather than with libSave(), which would write each photo's whole record
// again, thumbnails and masks included.
function saveSizes(imgs) {
  if (!LIB.db || !imgs.length) return;
  libTx('photos', 'readwrite', st => {
    for (const img of imgs) {
      const rq = st.get(img.dbid);
      rq.onsuccess = () => {
        const r = rq.result;
        if (r && r.fsrc) st.put({ ...r, fsrc: { ...r.fsrc, size: img.lib.fsrc.size } });
      };
    }
  }).catch(e => console.warn('file sizes', e));
}
const rootRec = root => ({
  id: root.id,
  name: root.name,
  mode: root.mode,
  created: root.created,
  count: root.count,
  rawN: root.rawN,
  twins: root.twins || 0,
  skipped: root.skipped,
  missing: root.missing,
  scanned: root.scanned,
  sidecars: !!root.sidecars,
  ...(root.dir && { dir: root.dir }),
});
// what is stored of each root, but for the time of the scan
/** @type {WeakMap<FolderRoot, { text: string, handle: any }>} */
const saved = new WeakMap();
const rootText = root => JSON.stringify({ ...rootRec(root), scanned: !!root.scanned });
export function saveRoot(root) {
  saved.set(root, { text: rootText(root), handle: root.handle });
  const put = dbPut('folders', rootRec(root));
  // the handle in a record of its own: if this browser cannot store it, the folder is still listed, as a snapshot
  if (root.handle && LIB.db)
    libTx('folders', 'readwrite', st => st.put({ id: root.id + ':h', handle: root.handle })).then(
      () => {
        root.kept = true;
      },
      () => {
        root.kept = false;
        hooks.syncFolders();
      },
    );
  return put;
}
const rootName = name => String(name || 'Folder').slice(0, 60);
export function newRoot(name, mode, handle) {
  const r = {
    id: 'f' + uid(),
    name: rootName(name),
    mode,
    handle: handle || null,
    created: Date.now(),
    count: 0,
    rawN: 0,
    skipped: 0,
    missing: 0,
    tree: null,
    sidecars: false,
  };
  FOLD.roots.push(r);
  return r;
}
// take a root with no photos out of the sidebar again
function dropRoot(root) {
  if (linked(root)) FOLD.roots.splice(FOLD.roots.indexOf(root), 1);
  if (hooks.LV.folder && hooks.LV.folder.root === root.id) {
    hooks.LV.folder = null;
    hooks.renderLibrary();
  }
  hooks.syncFolders();
}
// How many of a root's files are in this listing, or 0 if fewer than half are: then it is another folder. A path alone does
// not tell, as every camera card has a DCIM/100CANON/IMG_0001.jpg, so the size must be the same too, where it is known.
function rootHits(root, list) {
  const sizes = new Map(),
    files = new Map(list.map(e => [e.path, e.file ? e.file.size : undefined]));
  for (const { lib } of photosOf(root)) if (sizes.get(lib.fsrc.path) === undefined) sizes.set(lib.fsrc.path, lib.fsrc.size); // a virtual copy is no file of its own
  let hits = 0;
  for (const [path, size] of sizes) {
    if (!files.has(path)) continue;
    const now = files.get(path);
    if (size === undefined || now === undefined || size === now) hits++;
  }
  return hits * 2 >= sizes.size ? hits : 0;
}
// the snapshot folder of this name that this listing is of, or null. One without photos has only its name to go by, and is
// taken if none has the photos; one not scanned yet is another folder still being listed.
function snapshotOf(name, list) {
  let best = /** @type {FolderRoot | null} */ (null),
    most = 0;
  for (const r of FOLD.roots) {
    if (r.mode !== 'snapshot' || r.name !== name) continue;
    const n = rootHits(r, list);
    if (n > most) {
      best = r;
      most = n;
    }
  }
  return best || FOLD.roots.find(r => r.mode === 'snapshot' && r.name === name && r.scanned && !photosOf(r).length) || null;
}
// ---- the three ways in -------------------------------------------------------------------------------------------
export async function addFolder() {
  const sup = folderSupport();
  if (sup.live && window.showDirectoryPicker) {
    let h = null;
    try {
      h = await window.showDirectoryPicker({ id: STORE_SLUG, mode: 'read' });
    } catch (e) {
      if (e && e.name === 'AbortError') return null;
      __last.folderLiveError = e && (e.name || String(e));
    } // a frame that may not show pickers: fall back
    if (h) return linkHandle(h); // not in the try: a folder that cannot be read is no reason for the other picker
  }
  if (sup.fallback) return pickFolderInput();
  hooks.toast('This browser cannot open a folder here. Select the photos instead.');
  return null;
}
// the live folder that is the same folder on disk as this handle, or null
async function liveRootOf(h) {
  for (const r of [...FOLD.roots]) {
    if (r.mode !== 'live' || !r.handle) continue;
    let same = r.handle === h;
    try {
      same = same || (await r.handle.isSameEntry(h));
    } catch (e) {} // this browser cannot tell
    if (same && linked(r)) return r;
  }
  return null;
}
const FINDING = {}; // the turn of finding a handle's root: a folder added twice at once must find the first one's
export async function linkHandle(h, existing) {
  const root = existing || (await inTurn(FINDING, async () => (await liveRootOf(h)) || newRoot(h.name, 'live', h)));
  return inTurn(root, async () => {
    if (!linked(root)) return null;
    root.handle = h;
    root.mode = 'live';
    root.perm = 'granted';
    const got = await listRoot(root, st => listHandle(h, '', [], st));
    return got && syncRoot(root, got.list);
  });
}
export function pickFolderInput(relink) {
  return new Promise(res => {
    const inp = el('input');
    inp.type = 'file';
    inp.multiple = true;
    inp.setAttribute('webkitdirectory', '');
    inp.hidden = true;
    inp.id = 'folder-input';
    appEl.appendChild(inp);
    inp.onchange = async () => {
      const files = [...inp.files];
      inp.remove();
      if (!files.length) {
        res(null);
        return;
      }
      res(await linkFiles(files, relink));
    };
    inp.addEventListener('cancel', () => {
      inp.remove();
      res(null);
    });
    inp.click();
  });
}
export async function linkFiles(files, relink) {
  const top = rootName((files[0].webkitRelativePath || files[0].name).split('/')[0]);
  const list = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i],
      rp = f.webkitRelativePath || f.name,
      path = rp.split('/').slice(1).join('/') || f.name;
    list.push({ path, name: f.name, file: f });
    if (i % 2000 === 1999) await yieldNow();
  }
  return inTurn(SNAPSHOTS, async () => {
    if (relink) {
      if (!linked(relink)) return null;
      if (rootHits(relink, list) || !photosOf(relink).length) {
        relink.name = top; // it may have been renamed
        return syncSnapshot(relink, list);
      }
      hooks.toast(
        'That is another folder: fewer than half of the photos of ' +
          relink.name +
          ' are in it. It was linked on its own, and ' +
          relink.name +
          ' was left as it is.',
        5200,
      );
    }
    return syncSnapshot(snapshotOf(top, list) || newRoot(top, 'snapshot'), list);
  });
}
function syncSnapshot(root, list, unreadable) {
  root.mode = 'snapshot';
  return inTurn(root, () => syncRoot(root, list, { unreadable }));
}
export async function linkDropped(entries) {
  const out = [];
  for (const en of entries) {
    // a root of its own while it is listed: only its photos tell whether the folder is linked already
    const own = newRoot(en.name, 'snapshot');
    const got = await listRoot(own, st => listEntries(en, null, [], st));
    out.push(
      got &&
        (await inTurn(SNAPSHOTS, async () => {
          if (!linked(own)) return null;
          const root = snapshotOf(own.name, got.list);
          if (root) dropRoot(own);
          return syncSnapshot(root || own, got.list, got.unread);
        })),
    );
    const left = got ? got.unread.filter(p => IMG_EXT.test(p) || RAW_EXT.test(p)).length : 0;
    if (left) hooks.toast(left + (left === 1 ? ' photo' : ' photos') + ' in ' + own.name + ' could not be read.', 4200);
  }
  return out;
}
export async function rescanRoot(root) {
  if (root.mode === 'server') return linkServer();
  if (root.mode !== 'live' || !root.handle) {
    pickFolderInput(root);
    return null;
  }
  if (!(await ensurePerm(root, 'read'))) return null;
  return linkHandle(root.handle, root);
}
export async function ensurePerm(root, mode, quiet) {
  // quiet: only look (a background job has no click to ask with)
  const h = root.handle;
  if (!h || !h.queryPermission) return false;
  try {
    let p = await h.queryPermission({ mode });
    if (p !== 'granted' && !quiet) p = await h.requestPermission({ mode });
    root.perm = p;
    hooks.syncFolders();
    return p === 'granted';
  } catch (e) {
    root.perm = 'denied';
    hooks.syncFolders();
    return false;
  }
}
// ---- originals, thumbnails, sidecars ------------------------------------------------------------------------------
export async function folderFile(fs, quiet) {
  const k = fkey(fs.root, fs.path);
  if (FOLD.files.has(k)) return FOLD.files.get(k);
  const root = FOLD.roots.find(r => r.id === fs.root);
  if (root && root.mode === 'server') {
    if (root.perm !== 'granted') {
      if (!quiet) scanSoon(); // the server may be back, or share this folder again
      await FOLD.serverFound;
      // never from the folder shared now: it may have another picture under the same name
      if (/** @type {string | undefined} */ (root.perm) !== 'granted') return null;
    }
    return serverFile(root, fs.path);
  }
  if (!root || !root.handle) return null;
  if (root.perm !== 'granted' && !(await ensurePerm(root, 'read', quiet))) return null;
  try {
    let h = FOLD.handles.get(k);
    if (!h) {
      let d = root.handle;
      const parts = fs.path.split('/'),
        name = parts.pop();
      for (const p of parts) d = await d.getDirectoryHandle(p);
      h = await d.getFileHandle(name);
      if (linked(root)) FOLD.handles.set(k, h); // not for a folder unlinked meanwhile
    }
    return await h.getFile();
  } catch (e) {
    return null;
  }
}
// quiet: no permission prompt and no message, for a photo the user did not ask to open; say: where the message goes
/** @param {any} img @param {boolean} [quiet] @param {(msg: string, ms?: number) => void} [say] */
export async function libOriginal(img, quiet, say = hooks.toast) {
  if (img.lib.fsrc) {
    const f = await folderFile(img.lib.fsrc, quiet);
    if (!f && !quiet) {
      const r = FOLD.roots.find(x => x.id === img.lib.fsrc.root);
      say(
        r && r.mode === 'snapshot'
          ? 'This folder was linked as a snapshot: choose it again (Re-link) to open the original.'
          : r && r.mode === 'server'
            ? FOLD.roots.some(x => x.mode === 'server' && x.perm === 'granted' && x !== r)
              ? 'The local server shares another folder now. To open this photo, start it with --photos ' + (r.dir || 'and the path of ' + r.name) + '.'
              : 'The original is not reachable: is the local server (node serve.mjs) still running?'
            : 'The original is not reachable: reconnect the folder in the library.',
        3600,
      );
    }
    return f;
  }
  return dbGet('blobs', img.lib.blob);
}
export function folderPump() {
  if (FOLD.pumping) return;
  FOLD.pumping = true;
  const step = async () => {
    const img = FOLD.q.shift();
    if (!img) {
      FOLD.pumping = false;
      hooks.syncFolders();
      return;
    }
    try {
      await folderThumb(img);
    } catch (e) {
      console.warn('folder thumb', e);
    }
    if (FOLD.q.length % 40 === 0) hooks.syncFolders();
    setTimeout(step, 0);
  };
  step();
}
export async function folderThumb(img) {
  if (S.lib.indexOf(img) < 0 || img.lib.thumb0) return;
  const f = await folderFile(img.lib.fsrc, true);
  if (!f) return;
  img.lib.fsrc.size = f.size; // a live link's listing does not have it
  const isRaw = RAW_EXT.test(f.name);
  let b,
    /** @type {any} */
    dec = null;
  try {
    if (isRaw || TIFF_RX.test(f.name) || HEIF_RX.test(f.name) || SVG_RX.test(f.name)) {
      dec = await decodeOriginal(f, 360, { thumb: true });
      b = dec.bmp;
    } else b = await createImageBitmap(f, { imageOrientation: 'from-image' });
  } catch (e) {
    img.lib.bad = true;
    img.lib.pending = false;
    hooks.libTile(img);
    return;
  }
  // a RAW's size is its developed size, not its preview's
  const big = dec && dec.size;
  img.w = img.origW = big ? big[0] : b.width;
  img.h = img.origH = big ? big[1] : b.height;
  const c = smallCanvas(b, b.width, b.height, 360);
  if (b.close) b.close();
  img.lib.thumb0 = await thumb0Of(c);
  img.lib.pending = false;
  img.lib.stale = false;
  if (dec && dec.exif) img.exif = dec.exif;
  else if (/\.jpe?g$/i.test(f.name)) {
    try {
      img.exif = readExif(await f.slice(0, 393216).arrayBuffer());
    } catch (e) {}
  }
  libSave(img);
  // a transparent one is drawn over checks, as an open photo's tile is; one edited already, or with a sidecar's edits, shows them
  if (img.lib.thumb0?.type !== 'image/jpeg' || Object.keys(recipeDiff(curP(img))).length) libDirty(img);
  hooks.libTile(img);
}
// ---- sidecars ------------------------------------------------------------------------------------------------------
// The newer one wins, by the time of the edits (`saved` in the file, `changed` in the photo's record, app/library.js), not by the time
// of the write. A sidecar newer than the edits made here is taken, as a step in the photo's history. One that is not is left alone, and
// written over if there are edits here to write. An open photo is never touched: a newer sidecar waits until it is closed.
const SIDE_MAX = 16 << 20; // bytes: one from before refined masks left their pixels out may hold several MB per mask
const isNow = (k, f) => !!k && k.m === f.lastModified && k.s === f.size; // the file is as it was last read or written
// are there edits here that the sidecar does not hold? With edits of unknown age, only when there is no sidecar yet
const sideDue = img => {
  const m = img.lib;
  return !m.vcOf && !m.missing && (m.changed || 0) > (m.side ? m.side.t : 0) && !(m.legacy && m.side);
};
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
// what a sidecar can carry of a recipe, as text that compares: a mask's keys may come in another order from a file
const sideText = r => JSON.stringify(recipeDiff(sanitizeRecipe(r)));
/**
 * A sidecar's text, checked: null for one that holds nothing usable.
 * @returns {{ P: import('../core/model.js').Recipe | null, text: string, rating: number | null, flag: number | null, label: string | null, t: number } | null}
 */
function parseSidecar(txt, f) {
  try {
    const j = JSON.parse(txt);
    if (!plain(j)) return null;
    const now = Date.now(),
      saved = typeof j.saved === 'string' ? Date.parse(j.saved) : NaN,
      out = {
        P: plain(j.recipe) ? sanitizeRecipe(j.recipe) : null,
        text: plain(j.recipe) ? sideText(j.recipe) : '',
        rating: Number.isFinite(j.rating) ? clamp(Math.round(j.rating), 0, 5) : null,
        flag: [-1, 0, 1].includes(j.flag) ? j.flag : null,
        label: typeof j.label === 'string' && LABELS.some(l => l[0] === j.label) ? j.label : null,
        // no time, or one over a day ahead (a wrong clock, which would win for ever): the file's own date instead
        t: saved > 0 && saved <= now + DAY ? saved : Math.min(f.lastModified, now),
      };
    return out.P || out.rating != null || out.flag != null || out.label != null ? out : null;
  } catch (e) {
    return null;
  }
}
// Look at a sidecar that is not as it was last seen, and take it if it is newer. Everything about the photo is looked at after the
// read, as it may be opened, edited or deleted meanwhile. `e` is its entry { file } or { h }, to read it again once the photo is closed.
/** @returns {Promise<'' | 'bad' | 'kept' | 'held' | 'taken' | 'replaced'>} 'replaced': its recipe was taken over one from before */
async function checkSidecar(img, f, e) {
  if (!f.size) return ''; // a write that was cut short: nothing is lost by writing over it
  const j = f.size <= SIDE_MAX ? parseSidecar(await f.text(), f) : null,
    m = img.lib;
  if (!S.lib.includes(img)) return '';
  const seen = (/** @type {number} */ t, bad = false) => {
    m.side = { m: f.lastModified, s: f.size, t, ...(bad && { bad }) };
    m.sideWait = null;
    libSave(img);
  };
  if (!j) {
    // as if its edits were made when it was written: only a later change here writes over it
    seen(Math.min(f.lastModified, Date.now()), true);
    return 'bad';
  }
  const recipe = !!j.P && j.text !== sideText(recipeDiff(img.P)), // the same but for what a sidecar cannot carry: the one here stays
    same = !recipe && (j.rating ?? m.rating) === m.rating && (j.flag ?? m.flag) === m.flag && (j.label ?? m.label) === m.label;
  if (same) {
    if (m.legacy || j.t > (m.changed || 0)) m.changed = j.t;
    m.legacy = false;
  } else if ((m.legacy && !m.side) || j.t <= (m.changed || 0)) {
    // the edits here are newer, or either may be: they stay
  } else if (openNow(img)) {
    m.sideWait = e;
    return 'held';
  } else {
    const had = !!m.changed;
    if (recipe) {
      img.P = /** @type {import('../core/model.js').Recipe} */ (j.P);
      pushStep(img, 'From sidecar');
    }
    m.rating = j.rating ?? m.rating;
    m.flag = j.flag ?? m.flag;
    m.label = j.label ?? m.label;
    m.changed = j.t;
    m.legacy = false;
    markSeen(img); // not a change made here
    seen(j.t);
    if (recipe) libDirty(img);
    hooks.libTile(img);
    __last.sidecarRead = (__last.sidecarRead || 0) + 1;
    return had && recipe ? 'replaced' : 'taken';
  }
  seen(j.t);
  return 'kept';
}
// a scan's sidecars: those whose file has changed since it was last read or written are read, one at a time
async function readSidecars(root, side) {
  let n = 0,
    bad = 0,
    took = 0,
    over = 0;
  if (side.size)
    for (const img of photosOf(root)) {
      const e = img.lib.vcOf ? null : side.get(img.lib.fsrc.path);
      if (!e) continue;
      if (++n % 100 === 0) await yieldNow();
      try {
        const f = e.file || (e.h && (await e.h.getFile()));
        if (!f) continue;
        const r = !isNow(img.lib.side, f) ? await checkSidecar(img, f, e) : img.lib.side.bad ? 'bad' : '';
        if (r === 'bad') bad++;
        if (r === 'taken' || r === 'replaced') took++;
        if (r === 'replaced') over++;
      } catch (e) {
        if (!e || e.name !== 'NotFoundError') bad++; // else deleted since the listing
      }
    }
  if (!FOLD.roots.includes(root)) return;
  root.sideBad = bad;
  if (took) hooks.renderLibrary();
  if (bad || took) hooks.syncFolders();
  const files = k => k.toLocaleString('en-US') + (k === 1 ? ' sidecar file' : ' sidecar files'),
    say = [
      bad && files(bad) + ' in ' + root.name + ' could not be read and ' + (bad === 1 ? 'was' : 'were') + ' skipped.',
      over && files(over) + ' had newer edits, now used. The earlier ones are in each photo’s History.',
    ].filter(Boolean);
  if (say.length) hooks.toast(say.join(' '), 5200);
  await sidecarsResume(root); // what changed while they were paused, or before a reload cut the write off
}
// an open photo's newer sidecar was left waiting: look again now that the photo is closed
export async function sidecarRetry(img) {
  const e = img.lib && img.lib.sideWait;
  if (!e) return;
  img.lib.sideWait = null;
  try {
    const f = e.file || (await e.h.getFile());
    await checkSidecar(img, f, e);
  } catch (e) {
    console.warn('sidecar', e); // the next scan reads it
  }
}
// may this folder be written to? Only looks: a background job has no click to ask with
async function sidePerm(root) {
  let p = 'prompt';
  try {
    p = await root.handle.queryPermission({ mode: 'readwrite' });
  } catch (e) {}
  if (root.wperm !== p) {
    root.wperm = p;
    hooks.syncFolders(); // the sidebar says when they are paused
  }
  return p === 'granted';
}
// write what is still to be written, if that is allowed. False when it is not
export async function sidecarsResume(root) {
  if (!root.sidecars || root.mode !== 'live' || !root.handle || !(await sidePerm(root))) return false;
  for (const img of photosOf(root)) sidecarQueue(img);
  return true;
}
export function sidecarQueue(img) {
  const fs = img.lib.fsrc,
    root = fs && FOLD.roots.find(r => r.id === fs.root);
  if (!sideDue(img)) return; // nor for a virtual copy: the file next to the photo holds the original's edits
  if (!root || !root.sidecars || root.mode !== 'live' || !root.handle) return;
  clearTimeout(FOLD.sideT.get(img.dbid));
  FOLD.sideT.set(
    img.dbid,
    setTimeout(() => {
      FOLD.sideT.delete(img.dbid);
      FOLD.sideRun = FOLD.sideRun.then(() => writeSidecar(img, root)); // one at a time: there may be thousands to catch up on
    }, 900),
  );
}
export async function writeSidecar(img, root) {
  // again after each wait: Sidecars may be turned off, the photo deleted, or a newer sidecar taken meanwhile
  const due = () => S.lib.includes(img) && FOLD.roots.includes(root) && root.sidecars && sideDue(img);
  if (!due() || !(await sidePerm(root))) return; // paused: it stays due
  try {
    let d = root.handle;
    const parts = img.lib.fsrc.path.split('/'),
      name = parts.pop() + SIDE_EXT;
    for (const p of parts) d = await d.getDirectoryHandle(p);
    const old = await d.getFileHandle(name).catch(e => {
      if (e && e.name === 'NotFoundError') return null;
      throw e;
    });
    if (old) {
      const f = await old.getFile(); // written by another computer since?
      if (!isNow(img.lib.side, f) && (await checkSidecar(img, f, { h: old })) === 'held') return;
    }
    if (!due()) return;
    const fh = old || (await d.getFileHandle(name, { create: true }));
    let w, t, text;
    try {
      w = await fh.createWritable();
      t = img.lib.changed;
      text = JSON.stringify(
        {
          app: APP_NAME,
          v: 1,
          recipe: recipeDiff(curP(img)),
          rating: img.lib.rating,
          flag: img.lib.flag,
          label: img.lib.label,
          saved: new Date(t).toISOString(), // when they were made: written later, they must not look newer than they are
        },
        null,
        1,
      );
      await w.write(text);
      await w.close();
    } catch (e) {
      if (w && w.abort) await w.abort().catch(() => {});
      if (!old && d.removeEntry) await d.removeEntry(name).catch(() => {}); // the empty file made above
      throw e;
    }
    const f = await fh.getFile(),
      s = new Blob([text]).size;
    img.lib.side = { m: f.size === s ? f.lastModified : 0, s, t }; // another size: someone else's already, to be read
    libSave(img);
    if (root.sideErr) {
      root.sideErr = null;
      hooks.syncFolders();
    }
    __last.sidecarWrote = (__last.sidecarWrote || 0) + 1;
  } catch (e) {
    __last.sidecarError = e && (e.name || String(e));
    if (await sidePerm(root)) sideFailed(root, e); // else the permission was taken back: paused
  }
}
// said once per folder, not for each photo. The photos stay due: the next save, scan or Retry writes them
function sideFailed(root, e) {
  if (root.sideErr) return;
  root.sideErr = String((e && (e.message || e.name)) || 'unknown error').slice(0, 160);
  hooks.syncFolders();
  if (Date.now() - (root.sideErrAt || 0) < 60000) return; // failing and working by turns
  root.sideErrAt = Date.now();
  hooks.toast('Sidecar files in ' + root.name + ' could not be written. Your edits are kept in this browser.', 5200);
}
// Take photos out of the library (not the files): their records, thumbnails and open tabs. False when they could not be removed from
// storage: they are out of the library here, but would be back after a reload, so whoever asked must say so.
export async function dropImages(gone) {
  await hooks.libLeave(gone); // out of view, S.lib and S.imgs first: nothing can open or save them during the reads below
  const LV = hooks.LV,
    was = LV.sel.size;
  for (const img of gone) LV.sel.delete(img);
  if (gone.has(LV.last)) LV.last = null;
  if (LV.sel.size !== was) hooks.renderLibFoot(); // with none left it asks for photos, as after None
  const layers = await layerRefs(gone);
  for (const img of gone) {
    clearTimeout(LIB.saveT.get(img.dbid));
    LIB.saveT.delete(img.dbid);
    clearTimeout(FOLD.sideT.get(img.dbid));
    if (img.lib.url) URL.revokeObjectURL(img.lib.url);
    if (img.lib.url0) URL.revokeObjectURL(img.lib.url0);
  }
  FOLD.q = FOLD.q.filter(i => !gone.has(i));
  LIB.jobs = LIB.jobs.filter(i => !gone.has(i));
  await histDrop(gone); // before libUnload, which would write a waiting history back
  const ok = await dbDropPhotos([...gone].map(i => i.dbid));
  for (const img of gone) if (img.src || img.bitmap) hooks.libUnload(img);
  // The originals: a virtual copy may still use one, here or in another tab, so they go with the clean-up of unused layers
  const used = new Set(S.lib.map(i => i.lib.blob));
  for (const { lib } of gone) {
    if (!lib.blob || used.has(lib.blob)) continue;
    layers.add(lib.blob);
    if (dbWaits('blobs', lib.blob)) dbForget('blobs', lib.blob); // never stored, so no other tab has it
  }
  if (ok)
    freeRoom(layers, gone).catch(e => console.warn('storage', e)); // not awaited: it may read the whole library
  else checkLater(layers); // still in use by the stored records
  return ok;
}
async function freeRoom(blobs, gone) {
  const done = await dropLayerBlobs(blobs, gone);
  await libRetry(true);
  if (!done && LIB.full && (await otherTabs()))
    hooks.toast('Deleted photos still take up room while this page is open in another tab. Close the other tabs.', 5200);
}
// ---- boot: bring the folders back ---------------------------------------------------------------------------------
// Virtual copies of folder photos used to be stored without their file, and could not be opened: take it from the photo they
// were made from. imgFromRec() gives a record with no original its own id as the key, which a copy never has otherwise.
function repairCopies() {
  const byId = new Map(S.lib.map(i => [i.dbid, i]));
  for (const img of S.lib) {
    if (!img.lib.vcOf || img.lib.fsrc || img.lib.blob !== img.dbid) continue;
    let src = byId.get(img.lib.vcOf);
    for (let n = 0; src && !src.lib.fsrc && src.lib.vcOf && n < 100; n++) src = byId.get(src.lib.vcOf); // a copy of a copy
    if (!src || !src.lib.fsrc) continue;
    Object.assign(img.lib, { blob: null, fsrc: { ...src.lib.fsrc }, missing: src.lib.missing, pending: !img.lib.thumb0 });
    libSave(img);
  }
}
// False when they could not be read: then no folder is listed either, which would add all its photos anew
export async function loadFolders() {
  repairCopies();
  let recs = [];
  if (LIB.db) {
    try {
      recs = await libTx('folders', 'readonly', st => st.getAll());
    } catch (e) {
      console.warn('folders', e);
      return false;
    }
  } else recs = [...LIB.memFolders.values()];
  const hs = new Map();
  for (const r of recs || []) if (r && /:h$/.test(r.id)) hs.set(r.id.slice(0, -2), r.handle);
  for (const r of recs || []) {
    if (!r || /:h$/.test(r.id) || FOLD.roots.some(x => x.id === r.id)) continue;
    const root = Object.assign({ handle: hs.get(r.id) || null, tree: null }, r);
    root.kept = !!root.handle;
    saved.set(root, { text: rootText(root), handle: root.handle });
    if (root.mode === 'live' && root.handle) {
      try {
        root.perm = await root.handle.queryPermission({ mode: 'read' });
      } catch (e) {
        root.perm = 'prompt';
      }
    } else root.perm = 'none';
    // after a reload the permission to write is usually back to asking: then sidecars are paused, and say so
    if (root.mode === 'live' && root.sidecars) await sidePerm(root);
    root.tree = folderTree(new Set(photosOf(root).map(i => i.lib.fsrc.path))); // files: a virtual copy is not one
    FOLD.roots.push(root);
    if (root.mode === 'server') {
      root.perm = 'offline';
      continue;
    } // linkServer() below rescans it
    if (root.perm === 'granted') rescanRoot(root).catch(e => console.warn('folder', e));
  }
  for (const root of FOLD.roots) if (root.handle && !root.kept) saveRoot(root); // linked before the library was open
  hooks.syncFolders();
  linkServer();
  return true;
}
// ---- the photos folder that serve.mjs shares --------------------------------------------------------------------------
// Served from this machine by serve.mjs, the library lists its photos folder (./photos, or --photos) as a folder of its
// own, rescanned on every load and whenever the tab comes back into view, so photos dropped into it just appear, and
// photos removed from it leave the library on the next scan, unless none are left (other folders keep them, marked missing).
// Files are read through the server (read only); Unlink hides it until "Show the photos folder" is pressed.
// Each folder ever shared (--photos) has a root of its own, told apart by its path (root.dir): scanning one never touches
// the photos of another, which stay in the library, offline, until the server shares their folder again.
export const onLocalServer = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && /^https?:$/.test(location.protocol);
export const serverUrl = path => new URL('photos/' + path.split('/').map(encodeURIComponent).join('/'), location.href);
async function serverFile(root, path) {
  try {
    const r = await fetch(serverUrl(path), { cache: 'no-store' });
    // the server may have been started again with another folder since the last scan: the answer names the one it came from
    // (not from a serve.mjs that has been running since before it did so: there the last scan is all there is to go by)
    const from = r.headers.get('x-photos-folder');
    if (from !== null && from !== encodeURIComponent(root.dir)) {
      scanSoon();
      return null;
    }
    if (!r.ok) return null;
    const b = await r.blob();
    return new File([b], path.split('/').pop(), { type: b.type || '' });
  } catch (e) {
    return null;
  }
}
// the unlinked folders' paths, or true (from before paths were kept) for whatever folder is shared
const serverOff = () => {
  const v = store.get('serverFolderOff', false);
  return v === true || Array.isArray(v) ? v : [];
};
export const serverFolderHidden = () => onLocalServer() && (serverOff() === true || !!FOLD.serverHidden);
export function hideServerFolder(root) {
  const off = serverOff();
  if (!root.dir || off === true) return;
  store.set('serverFolderOff', [...off.filter(d => d !== root.dir), root.dir]);
  if (root.perm === 'granted') FOLD.serverHidden = root.dir;
}
export async function showServerFolder() {
  // a scan running since before Unlink would hide the folder again, and linkServer() would only wait for that one
  if (FOLD.serverScan) await FOLD.serverScan.catch(() => {});
  const off = serverOff(),
    rest = off === true ? [] : off.filter(d => d !== FOLD.serverHidden);
  if (rest.length) store.set('serverFolderOff', rest);
  else store.del('serverFolderOff');
  FOLD.serverHidden = '';
  return linkServer();
}
// the same id for the same folder in every tab
async function serverId(dir) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(dir)));
  return 'fs' + [...h.slice(0, 10)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function serverRoot(id, name) {
  return Object.assign(newRoot(name, 'server'), { id, perm: 'offline' });
}
// A root from before paths were kept has only the folder's name, which another folder may share: it is taken for the folder
// shared now if at least half of its photos are there. The rest may be another folder's, so they are kept, in an offline root.
async function adoptRoot(dir, name, list, unread) {
  const listed = new Set(list.map(e => e.path)),
    unlisted = inUnread(unread);
  for (const root of FOLD.roots) {
    if (root.mode !== 'server' || root.dir || root.name !== name) continue;
    const all = photosOf(root),
      rest = all.filter(i => !listed.has(i.lib.fsrc.path) && !unlisted(i.lib.fsrc.path));
    if (all.length && (!list.length || rest.length * 2 > all.length)) continue;
    if (rest.length) {
      const other = serverRoot('f' + uid(), name),
        paths = new Set(rest.map(i => i.lib.fsrc.path));
      Object.assign(other, { count: paths.size, tree: folderTree(paths) });
      await saveRoot(other); // the root first: a photo is never stored under one that is not
      if (!linked(root)) {
        // unlinked meanwhile, and all its photos with it
        dropRoot(other);
        dbDel('folders', other.id);
        return root;
      }
      for (const img of rest) img.lib.fsrc = { ...img.lib.fsrc, root: other.id };
      await Promise.all(rest.map(img => libSave(img, true)));
    }
    root.dir = dir;
    return root;
  }
  return null;
}
// ask the server which folder it shares, and make that folder's root the only one its files are read for
async function findServer() {
  /** @type {any} */
  let j = null;
  try {
    const r = await fetch(new URL('api/photos', location.href), { cache: 'no-store' });
    if (r.ok) j = await r.json();
  } catch (e) {}
  const roots = () => FOLD.roots.filter(r => r.mode === 'server'),
    ok = !!j && Array.isArray(j.photos), // else opened from another server, or serve.mjs stopped
    dir = ok ? String(j.folder || 'photos') : '',
    off = serverOff();
  FOLD.serverHidden = ok && off !== true && off.includes(dir) ? dir : '';
  if (!ok || off === true || FOLD.serverHidden) {
    for (const r of roots()) r.perm = 'offline';
    hooks.syncFolders();
    return null;
  }
  const name = (dir.split(/[\\/]/).filter(Boolean).pop() || 'photos').slice(0, 60);
  const list = j.photos
    .filter(p => p && typeof p.path === 'string' && !p.path.split('/').some(s => s === '.' || s === '..'))
    .map(p => ({ path: p.path, name: p.path.split('/').pop() }));
  const unread = Array.isArray(j.unread) ? j.unread : [],
    used = r => S.lib.some(i => i.lib.fsrc && i.lib.fsrc.root === r.id),
    known = roots().filter(r => r.dir === dir);
  const root = known.find(used) || (await adoptRoot(dir, name, list, unread)) || known[0] || serverRoot(await serverId(dir), name);
  if (!linked(root)) {
    // unlinked while this waited: it stays so, also if its path was not known until now
    root.dir = dir;
    hideServerFolder(root);
    FOLD.serverHidden = dir;
    for (const r of roots()) r.perm = 'offline';
    hooks.syncFolders();
    return null;
  }
  Object.assign(root, { name, dir });
  for (const r of roots()) {
    r.perm = r === root ? 'granted' : 'offline';
    if (r === root || used(r)) continue;
    // another folder with nothing in the library: not worth a line in the sidebar. Its record stays, as another tab may use it
    FOLD.roots.splice(FOLD.roots.indexOf(r), 1);
    if (hooks.LV.folder && hooks.LV.folder.root === r.id) hooks.LV.folder = null;
  }
  FOLD.roots.splice(FOLD.roots.indexOf(root), 1);
  FOLD.roots.unshift(root); // the one shared now is listed first
  // An empty folder may be a drive that is not mounted: it counts as unread, so its photos are kept, marked missing, with their edits
  return { root, list, unread: list.length ? unread : [''] };
}
export async function linkServer() {
  if (!onLocalServer() || serverOff() === true) return null;
  if (FOLD.serverScan) return FOLD.serverScan; // one scan at a time, so a photo is never added twice
  const found = (FOLD.serverFound = findServer());
  const run = (async () => {
    let f;
    try {
      f = await found;
    } finally {
      FOLD.serverFound = null; // before the sync, which may itself open a photo and wait for this
    }
    return f && syncRoot(f.root, f.list, { unread: f.unread });
  })();
  FOLD.serverScan = run;
  try {
    return await run;
  } finally {
    FOLD.serverScan = null;
  }
}
// a scan nobody waits for, not more often than every 1.5 s
let lastSoon = 0;
function scanSoon() {
  if (Date.now() - lastSoon < 1500) return;
  lastSoon = Date.now();
  linkServer().catch(e => console.warn('photos folder', e));
}
{
  const again = () => {
    if (!document.hidden && (FOLD.serverHidden || FOLD.roots.some(r => r.mode === 'server'))) scanSoon();
  };
  window.addEventListener('focus', again);
  document.addEventListener('visibilitychange', again);
}
export function busyFolder(root, txt) {
  root.busy = txt;
  hooks.syncFolders();
}
