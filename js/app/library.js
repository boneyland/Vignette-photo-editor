// The library's storage: IndexedDB (photos, originals, saved looks, folders), the records, and the grid thumbnails.
// The grid itself, and opening and decoding a photo, stay in vignette.js until the UI moves.
import { clamp, ctx2d } from '../core/util.js';
import { MAXM, MASK_RES } from '../core/constants.js';
import { S, state, LIB, __last, STORE_SLUG, OLD_SLUG, store } from '../core/state.js';
import { cloneP, newP, cutsOut, sanitizeRecipe, sanitizeMask, outSize } from '../core/model.js';
import { E, GL } from './gl.js';
import { thumbPipe, invalidate, renderWith, syncMasks, settleAnims } from './render.js';
import { cpuFlat } from './fallback2d.js';
import { applyCov, splitAlpha } from './formats.js';
import { Z, pxId, isPx, small, samePx, pack, packAll, packedP, eachPx, arraysOf, asleep, drawableP } from './mask-px.js';
import { hooks } from '../core/hooks.js';

export const LABELS = [
  ['', 'None'],
  ['red', '#d8584c'],
  ['amber', '#d9a441'],
  ['green', '#5fae6a'],
  ['blue', '#5a8fe0'],
  ['purple', '#9d74d6'],
];
export const labelCol = id => (LABELS.find(l => l[0] === id) || LABELS[0])[1];
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// ---- the database: opening it, and opening it again -------------------------------------------------------------------
// While it cannot be used, LIB.db is null and LIB.shut says why. Photos and edits then wait in memory, and are stored once it opens:
//   ''        open, or being opened again      none   this browser has none     blocked  another tab keeps an older version of it open
//   slow      not answered yet                 error  it could not be opened: tried again, and after OPEN_TRIES times ('gone') no more
//   lost      the connection broke later on, and it could not be opened again   newer    a newer version of the page has changed it
//   cleared   it was deleted while this page was open: what is shown here is not written into a new one, which the person did not ask for
const OPEN_MS = 8000,
  OPEN_TRIES = 3,
  MIGRATE = 'meta:migrate', // in 'blobs': the copy from the old name's database is still to be done
  DBID = 'meta:id'; // in 'blobs': a random id, by which a page that connects again tells its library from a new one
/** @type {string | null} the id of the database this page has used ('' when it could not be given one); null before the first */
let dbId = null;
/** @type {Promise<void> | null} an open that is not answered yet */
let opening = null;
let openFails = 0;
/** @type {(() => Promise<boolean>) | null} reads what is stored into the page (ui/library.js); false when it could not. Null before boot gets there */
let reader = null;
let readFailed = false;
async function readStored() {
  try {
    LIB.unread = !(reader && (await reader()));
  } catch (e) {
    console.warn('library read', e);
  }
  readFailed = LIB.unread;
}
export function libStart(/** @type {() => Promise<boolean>} */ read) {
  reader = read;
  return openDB();
}
// resolves once it is open, or cannot be, or takes too long; one that opens late is taken all the same
function openDB() {
  if (opening) return opening;
  return (opening = new Promise(res => {
    const wait = why => {
      LIB.shut = why;
      libNote();
      res();
    };
    const t = setTimeout(() => wait(LIB.shut === 'blocked' ? 'blocked' : 'slow'), OPEN_MS);
    const fail = async e => {
      clearTimeout(t);
      opening = null;
      const n = String((e && e.name) || '');
      let why = LIB.unread ? 'error' : 'lost';
      if (n === 'VersionError') why = 'newer';
      else if (LIB.unread && (!window.indexedDB || /^(Security|InvalidState|NotSupported)Error$/.test(n))) why = 'none';
      else if (LIB.unread && ++openFails >= OPEN_TRIES) why = 'gone';
      console.warn('library open', e);
      LIB.shut = why;
      if (why === 'none' || why === 'gone') await readStored(); // nothing to read, but folders work in memory
      wait(why);
      retryLater();
    };
    let r,
      other = false;
    try {
      r = indexedDB.open(STORE_SLUG + '-library', 3);
    } catch (e) {
      queueMicrotask(() => fail(e)); // once `opening` is set, which it clears
      return;
    }
    r.onupgradeneeded = e => {
      const d = r.result,
        tx = /** @type {IDBTransaction} */ (r.transaction);
      if (!e.oldVersion && dbId !== null) {
        other = true;
        tx.abort(); // or a new, empty one would be made
        return;
      }
      if (!d.objectStoreNames.contains('photos')) d.createObjectStore('photos', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
      if (!d.objectStoreNames.contains('looks')) d.createObjectStore('looks', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('folders')) d.createObjectStore('folders', { keyPath: 'id' });
      if (e.oldVersion) return;
      const blobs = tx.objectStore('blobs');
      blobs.put(uid(), DBID);
      // not a second time after the library was deleted: that would bring back photos deleted since
      if (!store.get('libMigrated', false)) blobs.put(1, MIGRATE);
    };
    const deleted = () => {
      clearTimeout(t);
      opening = null;
      cleared();
      res();
    };
    r.onblocked = () => wait('blocked');
    r.onerror = () => (other ? deleted() : fail(r.error));
    r.onsuccess = async () => {
      const db = r.result;
      // a newer version of the page wants to change it, or it is being deleted: let go, or that waits for this tab
      db.onversionchange = e => {
        const mine = LIB.db === db;
        if (mine && e.newVersion !== null) libFlush(); // closing lets the writes that have begun finish
        db.close();
        if (mine && e.newVersion === null) cleared();
        else lost(db);
      };
      db.onclose = () => lost(db); // the browser closed it: a disk error, or the site's data was cleared
      const id = await idOfDb(db);
      if (dbId && id !== null && id !== dbId) {
        db.close();
        deleted();
        return;
      }
      if (dbId === null) dbId = id || '';
      try {
        await libMigrate(db);
      } catch (e) {
        console.warn('the old library was not copied', e);
        hooks.toast('Photos from an earlier version of this page could not be copied yet. They are kept, and tried again at the next start.', 5200);
      }
      clearTimeout(t);
      opening = null;
      openFails = 0;
      LIB.db = db;
      LIB.shut = '';
      if (LIB.unread) await readStored();
      libNote();
      res();
      if (toRetry()) retryLater(0);
    };
  }));
}
// the database's id, given to one from before there were ids; '' when it has none and cannot be given one, null when it cannot be read
/** @returns {Promise<string | null>} */
async function idOfDb(db) {
  try {
    return await new Promise((res, rej) => {
      const tx = db.transaction('blobs', 'readwrite'),
        st = tx.objectStore('blobs'),
        rq = st.get(DBID);
      let id = uid();
      rq.onsuccess = () => {
        if (rq.result) id = rq.result;
        else st.put(id, DBID);
      };
      tx.oncomplete = () => res(id);
      tx.onabort = () => (rq.readyState === 'done' && !rq.error ? res('') : rej(tx.error));
    });
  } catch (e) {
    console.warn('library id', e);
    return null;
  }
}
function cleared() {
  LIB.db = null;
  LIB.shut = 'cleared';
  LIB.known.clear(); // nothing of it is stored any more
  LIB.dels.clear();
  libNote();
}
function lost(db) {
  if (!db || LIB.db !== db) return;
  LIB.db = null;
  LIB.shut = '';
  retryLater(300);
}
// A library made under the old name: its photos and originals are copied into the new database once, so a returning viewer keeps everything.
// All of them and the mark that says it is still to be done go in one transaction, so a copy that fails is tried again at the next
// start, and one that was made never is: it would bring back photos deleted since.
// The old database is opened without being created (an upgrade from version 0 is aborted) and is left in place.
async function libMigrate(db) {
  /** @returns {Promise<any>} */
  const end = tx =>
    new Promise((res, rej) => {
      tx.oncomplete = () => res(undefined);
      tx.onabort = () => rej(tx.error || new Error('aborted'));
    });
  let tx = db.transaction('blobs', 'readonly'),
    done = end(tx);
  const mark = tx.objectStore('blobs').get(MIGRATE);
  await done;
  if (!mark.result) return;
  /** @type {IDBDatabase | null} */
  const od = await new Promise((res, rej) => {
    const o = indexedDB.open(OLD_SLUG + '-library');
    let none = false;
    o.onupgradeneeded = () => {
      none = true;
      /** @type {IDBTransaction} */ (o.transaction).abort();
    };
    o.onerror = () => (none ? res(null) : rej(o.error));
    o.onsuccess = () => res(o.result);
  });
  const names = od ? ['photos', 'blobs'].filter(n => od.objectStoreNames.contains(n)) : [],
    got = {};
  if (od)
    try {
      if (names.length) {
        tx = od.transaction(names, 'readonly');
        done = end(tx);
        for (const nm of names) got[nm] = { v: tx.objectStore(nm).getAll(), k: tx.objectStore(nm).getAllKeys() };
        await done;
      }
    } finally {
      od.close();
    }
  let n = 0;
  tx = db.transaction(['photos', 'blobs'], 'readwrite');
  done = end(tx);
  const blobs = tx.objectStore('blobs'),
    due = blobs.get(MIGRATE);
  due.onsuccess = () => {
    if (!due.result) return; // another tab has just done it
    for (const nm of names) {
      const dst = tx.objectStore(nm);
      got[nm].v.result.forEach((v, i) => {
        const k = got[nm].k.result[i],
          have = dst.getKey(k);
        have.onsuccess = () => {
          if (have.result !== undefined) return;
          nm === 'photos' ? dst.put(v) : dst.put(v, k);
          n++;
        };
      });
    }
    blobs.delete(MIGRATE);
  };
  await done;
  if (n) __last.libMigrated = n;
  if (od) store.set('libMigrated', true);
}
// fn gets the store, or each of them, and may return the request whose result is wanted
export function libTx(/** @type {string | string[]} */ store, /** @type {IDBTransactionMode} */ mode, fn) {
  return new Promise((res, rej) => {
    let out,
      /** @type {any} */
      err = null;
    try {
      if (!LIB.db) throw new Error('the library is not open');
      let tx;
      try {
        tx = LIB.db.transaction(store, mode);
      } catch (e) {
        if (e.name === 'InvalidStateError') lost(LIB.db); // the connection is gone, and nothing said so
        throw e;
      }
      const rq = fn(...[].concat(/** @type {any} */ (store)).map(n => tx.objectStore(n)));
      if (rq)
        rq.onsuccess = () => {
          out = rq.result;
        };
      tx.oncomplete = () => res(out);
      // a failed request aborts the transaction, which has no error of its own until then
      tx.onerror = e => {
        err = err || (e.target && /** @type {IDBRequest} */ (e.target).error);
      };
      tx.onabort = () => rej(tx.error || err || new Error('aborted'));
    } catch (e) {
      rej(e);
    }
  });
}

// ---- writing, and what waits when a write fails ------------------------------------------------------------------------
// A value is in memory (LIB.mem*) from the moment it is to be written until it is on disk, so dbGet() always gives the newest. One whose
// write failed is in LIB.failed too, with the reason, and is tried again: `full` no room, `shut` no database, `held` a record whose
// original is not on disk (alone it would come back as a photo that cannot be opened), `bad` cannot be stored as it is, so not
// tried again until it is saved anew, `gone` a photo that was deleted in another tab and is still shown here (the same), `other`.
const memOf = store => (store === 'blobs' ? LIB.memBlobs : store === 'looks' ? LIB.memLooks : store === 'folders' ? LIB.memFolders : LIB.memRecs);
const idOf = (store, key) => store + ' ' + key;
export const dbWaits = (store, key) => LIB.failed.has(idOf(store, key));
const SHUT_NOTE = {
  none: 'This browser is not letting the page store photos: they are kept until you close the page.',
  blocked: 'An older version of this page is open in another tab and keeps your library closed. Close that tab, and your photos appear here.',
  slow: 'Your library is taking long to open. Your photos appear here when it has. If they do not, reload the page.',
  error: 'Your library could not be opened, so your stored photos are not shown. The page tries again.',
  gone: 'Your library could not be opened, so your stored photos are not shown. Reload the page to try again. New photos and edits are kept until then.',
  lost: 'The page lost its connection to your library and is trying to get it back. New photos and edits are kept until you close the page.',
  cleared:
    'Your library was deleted from this browser, in another tab or with the site’s data. What is still shown here is kept until you close or reload the page.',
  newer: 'A newer version of this page has updated your library. Reload this page to use it. Changes made here since are kept until then.',
};
let said = '',
  saidAt = 0;
// what the Library says about storage, from what is the case now; a new trouble is said in a message too, once
export function libNote() {
  const why = new Set([...LIB.failed.values()].map(f => f.why)),
    was = LIB.note;
  LIB.full = why.has('full');
  let kind = '';
  if (LIB.shut) {
    kind = LIB.shut;
    LIB.note = SHUT_NOTE[kind];
  } else if (readFailed && LIB.db) {
    kind = 'unread';
    LIB.note = 'Your stored photos could not be read. Nothing was deleted, and the page tries again.';
  } else if (LIB.full) {
    kind = 'full';
    LIB.note = 'Storage for this page is full: new photos and edits that do not fit are kept until you close the page. Delete a few photos to make room.';
  } else if (why.has('other') || (why.has('shut') && LIB.db)) {
    kind = 'other';
    LIB.note = 'Some photos or edits could not be stored: they are kept until you close the page, and tried again.';
  } else if (why.has('bad')) {
    kind = 'bad';
    LIB.note = 'A photo or an edit could not be stored: it is kept until you close the page.';
  } else if (why.has('gone')) {
    kind = 'gone';
    LIB.note = 'A photo shown here was deleted in another tab, so the edits that waited for it are not stored.';
  } else if (LIB.dels.size) {
    kind = 'dels';
    LIB.note = 'Some deleted photos could not be removed from storage yet, and may be back when you reload the page.';
  } else if (LIB.unreadN) {
    LIB.note =
      LIB.unreadN === 1
        ? 'One of your stored photos could not be read, and is not shown.'
        : LIB.unreadN + ' of your stored photos could not be read, and are not shown.';
  } else LIB.note = '';
  if (LIB.note === was) return;
  hooks.syncLibNote();
  if (!kind || kind === 'none' || kind === 'dels') return; // no storage at all is no news, and whoever deletes says it
  if (kind === said && Date.now() - saidAt < 60000) return; // failing and working by turns
  said = kind;
  saidAt = Date.now();
  hooks.toast(LIB.note, 5200);
}
export const whyOf = e => {
  const n = String((e && e.name) || '');
  if (n === 'QuotaExceededError' || /quota/i.test(String((e && e.message) || ''))) return 'full';
  if (n === 'DataCloneError') return 'bad';
  return LIB.db ? 'other' : 'shut';
};
function miss(store, key, val, why) {
  LIB.failed.set(idOf(store, key), { store, key, why, size: (val && val.size) || 0 });
  libNote();
  retryLater();
  return false;
}
// what waits is no longer wanted
export function dbForget(store, key) {
  memOf(store).delete(key);
  if (LIB.failed.delete(idOf(store, key))) libNote();
}
// Everything up to the write itself is synchronous: a page being closed gets no further
export async function dbPut(store, val, key) {
  if (key == null) val.at = Date.now();
  const k = key == null ? val.id : key;
  memOf(store).set(k, val);
  if (!LIB.db) return miss(store, k, val, 'shut');
  if (store === 'photos' && val.blob && LIB.memBlobs.has(val.blob)) return miss(store, k, val, 'held');
  // no room for one as small as this: left to libRetry(), rather than failing once for each photo of an import
  if (store === 'blobs') for (const f of LIB.failed.values()) if (f.why === 'full' && f.size <= val.size) return miss(store, k, val, 'full');
  return write(store, k, val, false);
}
// `again`: a write that waited. Another tab may have written or deleted the record since, and then that is what counts
async function write(store, k, val, again) {
  const mem = memOf(store),
    id = idOf(store, k),
    keyed = store !== 'blobs';
  let at = val.at || 0,
    /** @type {any} */
    bad = null;
  try {
    await libTx(store, 'readwrite', st => {
      if (!keyed || !again) {
        keyed ? st.put(val) : st.put(val, k);
        // now, not once the page has heard that the put went well: a page being closed hears no more, and its open transactions are undone
        if (st.transaction.commit) st.transaction.commit();
      } else {
        const rq = st.get(k),
          known = LIB.known.get(id); // the time of the one this tab read or wrote last
        rq.onsuccess = () => {
          const old = rq.result;
          if (old ? (old.at || 0) !== known && (old.at || 0) > at : known !== undefined) {
            at = old ? old.at || 0 : undefined;
            return;
          }
          try {
            st.put(val);
          } catch (e) {
            bad = e;
            st.transaction.abort();
          }
        };
      }
    });
  } catch (e) {
    console.warn('library write', bad || e);
    return mem.get(k) === val ? miss(store, k, val, whyOf(bad || e)) : false; // else a newer one, or a deletion, has taken its place
  }
  if (keyed) at === undefined ? LIB.known.delete(id) : LIB.known.set(id, at);
  if (mem.get(k) === val) {
    if (at === undefined && store === 'photos') return miss(store, k, val, 'gone');
    mem.delete(k);
    if (LIB.failed.delete(id)) {
      libNote();
      if (!again) retryLater(1000); // its history waited for it
    }
  }
  // the records that waited for this original
  if (!keyed)
    await Promise.all(
      [...LIB.failed.values()].map(f => {
        const rec = f.why === 'held' && LIB.memRecs.get(f.key);
        return rec && rec.blob === k && write('photos', f.key, rec, true);
      }),
    );
  // there is room again, or whatever it was has passed
  if (!again && [...LIB.failed.values()].some(f => f.store !== 'blobs' && !NO_USE.includes(f.why))) retryLater(1000);
  return true;
}
// is it open, once it has been given the time to open again?
export async function dbOpen() {
  if (!LIB.db && toRetry()) await openDB();
  return !!LIB.db;
}
// closed, and not tried again on this page
export const dbShut = () => !LIB.db && !toRetry();
export async function dbGet(store, key) {
  const m = memOf(store);
  if (m.has(key)) return m.get(key);
  if (!(await dbOpen())) return m.has(key) ? m.get(key) : null;
  try {
    return await libTx(store, 'readonly', st => st.get(key));
  } catch (e) {
    return null;
  }
}
// false when it is still stored
export async function dbDel(store, key) {
  dbForget(store, key);
  if (!LIB.db) return LIB.shut === 'none' || LIB.shut === 'cleared';
  try {
    await libTx(store, 'readwrite', st => st.delete(key));
    LIB.known.delete(idOf(store, key));
    return true;
  } catch (e) {
    console.warn('library delete', e);
    return false;
  }
}
// Deleted photos' records, histories and base photos go together or not at all: a photo that is still stored must still open.
// False when they are still there; they are then tried again, for as long as the page is open.
export async function dbDropPhotos(ids) {
  for (const id of ids) {
    dbForget('photos', id);
    dbForget('blobs', id + '.base');
    if (LIB.db || LIB.known.has(idOf('photos', id))) LIB.dels.add(id); // else it never was on disk
  }
  const ok = LIB.db ? await dropDels() : !ids.some(id => LIB.dels.has(id));
  libNote();
  if (!ok) retryLater();
  return ok;
}
async function dropDels() {
  const ids = [...LIB.dels];
  try {
    await libTx(['photos', 'blobs'], 'readwrite', (photos, blobs) => {
      for (const id of ids) {
        photos.delete(id);
        for (const x of ['.hist', '.base']) blobs.delete(id + x);
      }
    });
  } catch (e) {
    console.warn('library delete', e);
    return false;
  }
  for (const id of ids) {
    LIB.dels.delete(id);
    LIB.known.delete(idOf('photos', id));
  }
  return true;
}

// ---- trying again ------------------------------------------------------------------------------------------------------
// After photos are deleted, when a later save goes through, when the page comes back into view, and by a timer that waits twice as
// long each time. One pass tries the small ones first and stops at the first that finds no room.
const RETRY_MIN = 5000,
  RETRY_MAX = 300000;
let retryT = /** @type {any} */ (0),
  retryDue = Infinity,
  retryWait = RETRY_MIN,
  retryAt = 0;
/** @type {Promise<void> | null} */
let retrying = null;
/** the parts of modules that import this one: free room (layer-blobs.js), and store what was left out (hist-store.js; true: some still is) */
export const retryHooks = { free: async () => {}, left: async () => false };
const NO_USE = ['bad', 'held', 'gone'];
// is there anything a pass could do?
const toRetry = () =>
  !!reader &&
  !['none', 'gone', 'newer', 'cleared'].includes(LIB.shut) &&
  (!LIB.db || LIB.unread || LIB.dels.size > 0 || [...LIB.failed.values()].some(f => !NO_USE.includes(f.why)));
export function retryLater(ms = retryWait) {
  const due = Date.now() + ms;
  if (due >= retryDue) return;
  clearTimeout(retryT);
  retryDue = due;
  retryT = setTimeout(() => {
    retryDue = Infinity;
    libRetry();
  }, ms);
}
// `fresh`: something has changed, such as photos deleted, so the waiting starts over
export async function libRetry(fresh = false) {
  if (fresh) retryWait = RETRY_MIN;
  if (retrying) {
    await retrying;
    if (!fresh) return;
  }
  clearTimeout(retryT);
  retryDue = Infinity;
  retryAt = Date.now();
  let left = false;
  const pass = (retrying = (async () => {
    if (toRetry()) {
      if (!LIB.db) await openDB();
      if (!LIB.db) return;
      if (LIB.unread) await readStored();
      if (LIB.dels.size ? await dropDels() : LIB.full) await retryHooks.free();
      const list = [...LIB.failed.values()]
        .filter(f => !NO_USE.includes(f.why))
        .sort((a, b) => +(a.store === 'blobs') - +(b.store === 'blobs') || a.size - b.size);
      for (const f of list) {
        const id = idOf(f.store, f.key),
          val = memOf(f.store).get(f.key);
        if (LIB.failed.get(id) !== f || !val || !LIB.db) continue; // written, saved again or deleted meanwhile
        if (f.store === 'photos' && val.blob && LIB.memBlobs.has(val.blob)) {
          f.why = 'held';
          continue;
        }
        if (!(await write(f.store, f.key, val, true)) && LIB.failed.get(id)?.why === 'full') break;
      }
      libNote();
    }
    if (LIB.db) left = await retryHooks.left();
  })().catch(e => console.warn('library retry', e)));
  await pass;
  if (retrying === pass) retrying = null;
  if (left || toRetry()) {
    retryLater();
    retryWait = Math.min(retryWait * 2, RETRY_MAX);
  } else retryWait = RETRY_MIN;
}
// each(value) for these keys, or for every record until it returns false: one transaction, one value in memory at a time
export function dbEach(store, each, keys) {
  return libTx(store, 'readonly', st => {
    if (!keys) {
      const rq = st.openCursor();
      rq.onsuccess = () => {
        const c = rq.result;
        if (c && each(c.value) !== false) c.continue();
      };
      return;
    }
    let i = 0;
    const next = () => {
      if (i >= keys.length) return;
      const rq = st.get(keys[i++]);
      rq.onsuccess = () => {
        each(rq.result);
        next();
      };
    };
    next();
  });
}
// every photo's record, or null when they cannot be read, which must not look like an empty library
export async function dbAll() {
  if (!LIB.db) return LIB.shut === 'none' || LIB.shut === 'gone' ? [] : null;
  LIB.unreadN = 0;
  try {
    return await libTx('photos', 'readonly', st => st.getAll());
  } catch (e) {
    console.warn('library read', e);
  }
  // too much for one answer, or a damaged one among them: one by one
  try {
    const keys = await libTx('photos', 'readonly', st => st.getAllKeys()),
      recs = [];
    for (const k of keys)
      try {
        recs.push(await libTx('photos', 'readonly', st => st.get(k)));
      } catch (e) {
        LIB.unreadN++;
      }
    if (recs.length || !keys.length) return recs;
  } catch (e) {
    console.warn('library read', e);
  }
  LIB.unreadN = 0;
  return null;
}
export async function libUsage() {
  try {
    const e = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
    return e && e.quota ? e : null;
  } catch (e) {
    return null;
  }
}

// ---- records ---------------------------------------------------------------------------------------
export function libMeta(o) {
  return Object.assign(
    { rating: 0, flag: 0, label: '', albums: [], added: Date.now(), blob: null, vcOf: null, thumb: null, thumb0: null, stale: true, url: null, url0: null },
    o,
  );
}
// ---- when a linked photo was last changed here ---------------------------------------------------------------------
// A linked photo's sidecar may be written by another computer too, and the newer of the two wins (app/folders.js), so its record keeps
//   changed  when its recipe, rating, flag or label last changed (ms; 0: never), or the time of the sidecar they were taken from
//   side     the sidecar as last read or written: { m, s: the file's date and size, t: the time of its edits, bad: it could not be read }
//   legacy   it was edited before these times were kept, so whether its edits or its sidecar's are the newer is not known
// Every edit ends in libSave(), and so do a redrawn thumbnail and a rescan. A signature of the four tells an edit from those.
export const DAY = 864e5;
function sigOf(P, m) {
  const s = JSON.stringify([P, m.rating, m.flag, m.label], (k, v) => (v instanceof Uint8Array || v instanceof Blob ? pxId(v) : v));
  let a = 5381,
    b = 52711; // two 32-bit hashes: the text itself would be megabytes for a large library
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = (Math.imul(a, 33) ^ c) | 0;
    b = (Math.imul(b, 31) + c) | 0;
  }
  return a + '.' + b + '.' + s.length;
}
// a recipe by itself, mask pixels included (Compare's previews)
export const recipeSig = P => sigOf(P, {});
let blankSig = '';
const blank = () => blankSig || (blankSig = sigOf(newP(), { rating: 0, flag: 0, label: '' }));
// take the photo as it is now as known, so that the next save does not count it as changed here
export const markSeen = img => {
  img.lib.sig = sigOf(img.P, img.lib);
};
function noteChange(img) {
  const m = img.lib;
  if (!m.fsrc || m.vcOf) return; // the only photos with a sidecar
  const sig = sigOf(img.P, m);
  if (sig === (m.sig || blank())) return;
  m.sig = sig;
  m.legacy = false;
  // later than the sidecar it was made on top of, even if that computer's clock is ahead of this one's
  m.changed = Math.max(Date.now(), (m.changed || 0) + 1, m.side ? m.side.t + 1 : 0);
}
const sideOf = s => (s && [s.m, s.s, s.t].every(Number.isFinite) ? { m: s.m, s: s.s, t: Math.min(s.t, Date.now() + DAY), ...(s.bad && { bad: true }) } : null);
function recOf(img) {
  const m = img.lib;
  return {
    id: img.dbid,
    name: img.name,
    w: img.w,
    h: img.h,
    origW: img.origW || img.w,
    origH: img.origH || img.h,
    exif: img.exif || null,
    stats: img.stats || null,
    rating: m.rating,
    flag: m.flag,
    label: m.label,
    albums: m.albums.slice(0, 20),
    added: m.added,
    blob: m.blob,
    vcOf: m.vcOf,
    thumb: m.thumb,
    thumb0: m.thumb0,
    fsrc: m.fsrc || null,
    ...(m.fsrc && !m.vcOf && { changed: m.changed || 0, side: m.side || null, legacy: !!m.legacy }),
    missing: !!m.missing,
    base: m.base || null,
    // the masks' pixels deflated, or as they are where that is not done yet (packRecord). Masks and snapshots that share an array share
    // one Blob too, which a record holds once
    P: packedP(img.P),
    snaps: img.snaps.map(s => ({ name: s.name, P: packedP(s.P) })),
    v: 3,
  };
}
const recipesIn = r => [r.P, ...(Array.isArray(r.snaps) ? r.snaps.map(s => s && s.P) : [])];
// the photo's recipes as they are stored now, for mask pixels that could not be read (wakeMasks() in mask-px.js)
export const storedRecipes = img => async () => {
  const r = img.dbid && (await dbGet('photos', img.dbid));
  return r ? recipesIn(r) : [];
};
// A record that holds pixels as they are, from before they were deflated or because that was not done yet, gets those deflated. In the
// record there is, like saveSizes() (folders.js), and only where its pixels are these: no edit, here or in another tab, is written over.
/** @param {string} id @param {Uint8Array[]} arrays */
export async function packRecord(id, arrays) {
  if (!Z || !LIB.db || LIB.full || !arrays.length) return;
  try {
    await Promise.all(arrays.map(pack));
    await libTx('photos', 'readwrite', st => {
      const rq = st.get(id);
      rq.onsuccess = () => {
        const r = rq.result;
        if (!r) return; // deleted since
        let n = 0;
        eachPx(recipesIn(r), (m, k, v) => {
          const a = v instanceof Uint8Array && arrays.find(a => samePx(a, v));
          if (a) {
            m[k] = small(a);
            n++;
          }
        });
        if (n) st.put(r);
      };
    });
  } catch (e) {
    console.warn('mask pixels not packed', e); // the record is whole as it is
  }
}
// a recipe kept in this browser's library: the masks come back with their painted and detected pixels, brush masks included
// (a link or a sidecar cannot carry those, so sanitizeRecipe leaves brush masks out)
export function restoreP(raw) {
  const p = sanitizeRecipe(raw);
  if (!raw || !Array.isArray(raw.masks)) return p;
  const px = r => isPx(r) || (r instanceof Blob && r.size > 0); // deflated: read when the photo is opened (mask-px.js)
  p.masks = [];
  for (const s of raw.masks.slice(0, MAXM)) {
    const m = sanitizeMask(s, true);
    if (!m) continue;
    // the same id as before: the history's steps and the edit replay match a mask across steps by it
    if (Number.isInteger(s.id) && s.id > 0 && s.id < 1e9 && !p.masks.some(o => o.id === s.id)) {
      m.id = s.id;
      state.maskSeq = Math.max(state.maskSeq, s.id + 1);
    }
    if (px(s.raster)) m.raster = s.raster;
    else if (m.type === 'brush') m.raster = new Uint8Array(MASK_RES * MASK_RES);
    if (px(s.base)) m.base = s.base;
    if (s.refined) m.refined = true;
    for (const k of ['edgeShift', 'edgeFeather']) if (Number.isFinite(s[k])) m[k] = s[k];
    p.masks.push(m);
  }
  return p;
}
export function imgFromRec(r) {
  const img = hooks.makeImage({
    name: String(r.name || 'Photo').slice(0, 80),
    kind: 'user',
    w: r.w,
    h: r.h,
    origW: r.origW,
    origH: r.origH,
    exif: r.exif,
    stats: r.stats,
  });
  img.dbid = r.id;
  img.P = restoreP(r.P);
  img.snaps = Array.isArray(r.snaps) ? r.snaps.slice(0, 20).map(s => ({ name: String(s.name).slice(0, 40), P: restoreP(s.P) })) : [];
  img.hist = [{ label: 'From your library', P: cloneP(img.P), t: Date.now() }];
  img.hi = 0;
  img.lib = libMeta({
    rating: clamp(r.rating | 0, 0, 5),
    flag: clamp(r.flag | 0, -1, 1),
    label: LABELS.some(l => l[0] === r.label) ? r.label : '',
    albums: Array.isArray(r.albums) ? r.albums.map(String) : [],
    added: r.added || Date.now(),
    blob: r.fsrc ? null : r.blob || r.id,
    // the size tells a folder from another with the same file names (rootHits() in folders.js); absent in older records
    fsrc:
      r.fsrc && typeof r.fsrc.root === 'string' && typeof r.fsrc.path === 'string'
        ? { root: r.fsrc.root, path: r.fsrc.path, ...(Number.isFinite(r.fsrc.size) && { size: r.fsrc.size }) }
        : null,
    missing: !!r.missing,
    pending: !!r.fsrc && !r.thumb0,
    vcOf: r.vcOf || null,
    thumb: r.thumb || null,
    thumb0: r.thumb0 || null,
    stale: !r.thumb,
    base:
      r.base && r.base.w > 0 && r.base.h > 0 && r.base.scale > 1
        ? { w: r.base.w, h: r.base.h, scale: r.base.scale, name: String(r.base.name || '').slice(0, 80) }
        : null,
  });
  if (img.lib.fsrc && !img.lib.vcOf) {
    const m = img.lib,
      now = Date.now();
    markSeen(img);
    m.side = sideOf(r.side);
    if (Number.isFinite(r.changed)) {
      // a time more than a day ahead is from a clock that was wrong then: kept, it would beat every later sidecar
      m.changed = r.changed > now + DAY ? now : r.changed;
      m.legacy = !!r.legacy;
    } else {
      // a record from before these times were kept: its edits count as made now, so no sidecar already there replaces them
      m.legacy = m.sig !== blank();
      m.changed = m.legacy ? now : 0;
    }
  }
  return img;
}
export function libSave(img, now) {
  if (!img || !img.dbid) return;
  noteChange(img);
  packAll([img.P, ...img.snaps.map(s => s.P)]); // ready, most often, by the time the record is written
  clearTimeout(LIB.saveT.get(img.dbid));
  const go = () => {
    LIB.saveT.delete(img.dbid);
    if (!S.lib.includes(img)) return; // deleted since: a late save would write a ghost record back
    if (img.lib.fsrc) hooks.sidecarQueue(img);
    const rec = recOf(img),
      raw = arraysOf(recipesIn(rec)),
      put = dbPut('photos', rec);
    if (raw.length) put.then(() => packRecord(rec.id, raw));
    return put;
  };
  if (now) return go();
  LIB.saveT.set(img.dbid, setTimeout(go, 600));
}
// Write now what waits for its 0.6 s. A hidden page may be closed without another word, and then only a write that has begun is
// finished, so nothing here waits (recOf() included).
export function libFlush() {
  settleAnims(); // running animations land, and are saved as any edit
  const I = S.cur,
    step = I && I.dbid && I.hist[I.hi];
  // a slider still held has changed the recipe, but nothing is saved until it is let go
  if (I && step && !LIB.saveT.has(I.dbid) && sigOf(I.P, I.lib) !== sigOf(step.P, I.lib)) libSave(I, true);
  for (const img of S.lib) if (LIB.saveT.has(img.dbid)) libSave(img, true);
}
if (typeof document !== 'undefined') {
  // before the history's own (hist-store.js imports this module), so that it sees what the animations added
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) libFlush();
    else if (toRetry() && Date.now() - retryAt > RETRY_MIN) libRetry();
  });
  // Firefox breaks off the handlers of the two events around this one when they are still running as the tab closes, and the save
  // with them. For this one it waits, about a second. A phone may close a page without it, so the others stay
  window.addEventListener('beforeunload', libFlush);
  window.addEventListener('pagehide', libFlush);
}
// the object URL of a photo's tile, made once; '' while there is none (a linked photo not read yet, or one that cannot be)
export const thumbUrl = img => {
  const b = img.lib.thumb || img.lib.thumb0;
  return img.lib.url || (b ? (img.lib.url = URL.createObjectURL(b)) : '');
};
export const smallCanvas = (src, sw, sh, long) => {
  const s = long / Math.max(sw, sh),
    c = document.createElement('canvas');
  c.width = Math.max(8, Math.round(sw * s));
  c.height = Math.max(8, Math.round(sh * s));
  const x = ctx2d(c);
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, c.width, c.height);
  return c;
};
export const blobOf = (cv, q, type) =>
  new Promise(res => {
    try {
      cv.toBlob(b => res(b), type || 'image/jpeg', q || 0.86);
    } catch (e) {
      res(null);
    }
  });

// thumb0, the stored small copy of the picture before any edit: a JPEG, or for a transparent one a format that keeps
// its alpha (WebP; a browser that cannot write it gives a PNG)
export function thumb0Of(cv) {
  const d = ctx2d(cv).getImageData(0, 0, cv.width, cv.height).data;
  let type = 'image/jpeg';
  for (let i = 3; i < d.length && type === 'image/jpeg'; i += 4) if (d[i] < 255) type = 'image/webp';
  return blobOf(cv, 0.84, type);
}
// give cv, holding a transparent picture's colours matted on black, its transparency back: al is its alpha, at any size
function unmatte(cv, al) {
  const c = document.createElement('canvas');
  c.width = al.w;
  c.height = al.h;
  const im = ctx2d(c).createImageData(al.w, al.h);
  for (let i = 0; i < al.data.length; i++) im.data[i * 4 + 3] = al.data[i];
  ctx2d(c).putImageData(im, 0, 0);
  // drawn at exactly cv's size: smallCanvas would round its own from al's, and a pixel's difference would skew every row
  const s = document.createElement('canvas');
  s.width = cv.width;
  s.height = cv.height;
  const sx = ctx2d(s);
  sx.imageSmoothingQuality = 'high';
  sx.drawImage(c, 0, 0, s.width, s.height);
  const a = sx.getImageData(0, 0, s.width, s.height).data,
    x = ctx2d(cv),
    px = x.getImageData(0, 0, cv.width, cv.height);
  c.width = c.height = 0;
  for (let i = 0; i < px.data.length; i += 4) {
    const v = a[i + 3];
    for (let k = 0; k < 3; k++) px.data[i + k] = v ? (px.data[i + k] * 255) / v : 0;
    px.data[i + 3] = v;
  }
  x.putImageData(px, 0, 0);
}
// the originals being stored whose photo is not in the library yet: the clean-up of unused ones leaves them alone (layer-blobs.js)
export const addingBlobs = new Set();
// called by openFiles for every new photo: store the original and make it a library record
export async function libAdd(img, file, alpha) {
  img.dbid = uid();
  img.lib = libMeta({ blob: img.dbid });
  const t0 = smallCanvas(img.bitmap, img.w, img.h, 360);
  if (alpha) unmatte(t0, alpha);
  img.lib.thumb0 = await thumb0Of(t0);
  addingBlobs.add(img.dbid);
  try {
    await dbPut('blobs', file, img.dbid);
    S.lib.unshift(img);
  } finally {
    addingBlobs.delete(img.dbid);
  }
  if (await libSave(img, true)) askPersist();
  libDirty(img);
}
// Ask once that the browser does not clear the library to make room for other sites. Firefox asks the person, so not before there is
// a photo to keep; a no changes nothing.
async function askPersist() {
  const st = navigator.storage;
  if (!st || !st.persist || store.get('persistAsked', false)) return;
  store.set('persistAsked', true);
  try {
    if (!(await st.persisted())) await st.persist();
  } catch (e) {
    console.warn('storage', e);
  }
}
export function libDirty(img) {
  if (!img || !img.lib) return;
  img.lib.stale = true;
  if (LIB.el && !LIB.el.hidden) libQueue(img);
}

// ---- grid thumbnails: rendered through the same pipeline, from the stored small original when the photo is not open ----
export function libQueue(img) {
  if (LIB.jobs.indexOf(img) < 0) LIB.jobs.push(img);
  libPump();
}
function libPump() {
  if (LIB.pumping) return;
  LIB.pumping = true;
  const step = async () => {
    const img = LIB.jobs.shift();
    if (!img) {
      LIB.pumping = false;
      return;
    }
    try {
      await libRenderThumb(img);
    } catch (e) {
      console.warn('thumb', e);
    }
    requestAnimationFrame(() => setTimeout(step, 0));
  };
  requestAnimationFrame(step);
}
// any library photo through the pipeline with any recipe, at a small size (thumbnails, set previews). Painted, sky and subject
// masks show for the open photo, and with rasters, for a loaded one whose own recipe p is. A transparent picture is put over
// grey checks, or with alpha, keeps its transparency
export async function libCanvas(img, p, long, rasters = false, alpha = false) {
  if (rasters || img === S.cur || cutsOut(p))
    try {
      p = await drawableP(p, storedRecipes(img)); // before the rest, which reads p without a wait
    } catch (e) {
      console.warn('mask pixels', e); // no picture rather than one without the mask
      return null;
    }
  const [ow, oh] = outSize(img, p.geo),
    s = long / Math.max(ow, oh),
    w = Math.max(8, Math.round(ow * s)),
    h = Math.max(8, Math.round(oh * s));
  /** @type {HTMLCanvasElement | null} */
  let cv = null,
    /** @type {any} */
    tmp = null;
  if (GL) {
    let src = img.src,
      /** @type {any} a transparent thumb0's alpha */
      tmpA = null;
    if (!src) {
      if (!img.lib.thumb0) return null;
      const b = await createImageBitmap(img.lib.thumb0);
      // one that kept its transparency is matted on black with its alpha beside it, as an open photo is
      const d = await splitAlpha({ bmp: b }, Infinity, null, img.lib.thumb0.type !== 'image/jpeg');
      src = tmp = E.sourceFrom(d.bmp, d.bmp.width, d.bmp.height);
      if (d.alpha) tmpA = E.alphaFrom(d.alpha);
      d.bmp.close && d.bmp.close();
    }
    const proxy = { w: img.w, h: img.h, src, stats: img.stats, alphaTex: img.src ? img.alphaTex : tmpA };
    const own = (img === S.cur || (rasters && !!img.src)) && !asleep(p); // asleep: opened during a wait above
    const ras = own || cutsOut(p); // a mask that makes the photo transparent must show, whichever photo is open
    if (ras) syncMasks(img, p);
    renderWith(thumbPipe, own ? img : proxy, p, w, h, 0, { scale: s, noRaster: !ras, sel: -1, seed: 0 });
    const px = applyCov(E.readFinal(thumbPipe), thumbPipe, alpha || 'checks');
    cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    ctx2d(cv).putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0);
    if (tmp) E.freeTex(tmp.tex);
    if (tmpA) E.freeTex(tmpA.tex);
    state.lutKey = '';
    invalidate(1);
  } else if (img.bitmap) {
    cv = cpuFlat(img, p, w, h);
  } else if (img.lib.thumb0) {
    const b = await createImageBitmap(img.lib.thumb0);
    cv = smallCanvas(b, b.width, b.height, long);
  }
  return cv;
}
async function libRenderThumb(img) {
  if (!img.lib || S.lib.indexOf(img) < 0) return;
  const cv = await libCanvas(img, img.P, 360);
  if (!cv) return;
  img.lib.thumb = await blobOf(cv, 0.86);
  img.lib.stale = false;
  if (img.lib.url) URL.revokeObjectURL(img.lib.url);
  img.lib.url = null;
  libSave(img);
  hooks.libTile(img);
}
