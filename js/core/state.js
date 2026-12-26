// The editor state shared between modules (docs/es-modules-migration.md, step 1.5). Objects here are mutated in place;
// a value that gets replaced (the recipe P, the LUT key and so on) is a property of `state`, so read it as state.P every
// time and never keep a reference to it. Each `state` property is set where js/vignette.js used to declare it.

// where this browser keeps settings and the library: still under the round 5-13 name, so renaming the app never
// moves anyone's photos, linked folders or saved looks (nobody sees these keys)
export const STORE_SLUG = 'lumens';
export const OLD_SLUG = 'safelight'; // the round 1-5 name: settings, the library and share links made under it still load
// settings move to the new prefix on first use; a key under the old prefix is copied once, then the old copy is left alone
(function migrateStore() {
  try {
    const ks = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.indexOf(OLD_SLUG + '.') === 0) ks.push(k);
    }
    for (const k of ks) {
      const n = STORE_SLUG + k.slice(OLD_SLUG.length);
      const v = localStorage.getItem(k);
      if (v != null && localStorage.getItem(n) == null) localStorage.setItem(n, v);
      localStorage.removeItem(k);
    }
  } catch (e) {}
})();
export const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem(STORE_SLUG + '.' + k);
      return v == null ? d : JSON.parse(v);
    } catch (e) {
      return d;
    }
  },
  /** @returns {boolean} false when it was not kept: storage is full, or turned off */
  set(k, v) {
    try {
      localStorage.setItem(STORE_SLUG + '.' + k, JSON.stringify(v));
      return true;
    } catch (e) {
      return false;
    }
  },
  del(k) {
    try {
      localStorage.removeItem(STORE_SLUG + '.' + k);
    } catch (e) {}
  },
};

const s0 = {
  imgs: [],
  cur: null,
  tool: 'view',
  splitOn: false,
  split: 0.5,
  /** @type {{ snap?: any, seq: number, base?: boolean } | null} the before picture: a snapshot, or the original (base) */
  cmpSnap: null,
  before: false,
  /** @type {false | number} off (false or 0), or which warnings show: 1 shadows, 2 highlights, 3 both (setClip turns true into 3) */
  clip: false,
  overlay: true,
  /** @type {any} */
  zoom: null,
  pan: [0, 0],
  sel: -1,
  scope: 'hist',
  draft: false,
  /** @type {any} */
  clipboard: null,
  presets: store.get('presets', []),
  /** @type {any} */
  sample: null,
  /** @type {any} */
  downloads: null,
  brush: { size: 12, feather: 60, flow: 70, erase: false, snap: store.get('brushSnap', false) },
  ovMode: store.get('ovMode', 'red'),
  /** @type {{ t0: number } | null} */
  intro: null,
  busy: 0,
  hsl: 0,
  curveCh: 'rgb',
  /** @type {import('../app/photos.js').Photo[]} */
  lib: [], // the library's photos (ui/library.js)
  textSel: -1, // the selected text box (ui/frames.js), -1 for none
  fsub: 'style', // the Frame pane's sub-tab (ui/frames.js)
  healSize: 2.2, // the heal brush's radius, % of the photo's height (ui/heal.js, ui/onboarding.js)
  healMode: 'heal', // or 'clone'
  closed: new Set(), // photos you closed with the filmstrip's ×: left out of the strip until you open them again
};
// S's properties that modules set later, not above: listed for the type checker (npm run typecheck), which reports a
// property S does not have. Add a new one here, or give it a starting value above.
/**
 * @typedef {object} SLater
 * @property {boolean} [cull] cull mode (ui/cull.js) @property {boolean} [cullAdvance] cull moves on after a rating
 * @property {any} [wipe] @property {any} [scrub] @property {boolean} [dragging] @property {any} [touch] @property {boolean} [touchOv]
 * @property {any} [loupe] @property {any} [trail] @property {any} [steer] @property {any} [panV] the pointer and touch gestures (ui/interactions.js, ui/simple.js)
 * @property {number|null} [layerSel] the active layer's id, 0 for the photo, null for the top layer (app/layer-stack.js) @property {number|null} [layerMask] the id of the layer mask being edited
 * @property {import('./outline.js').Region | null} [region] the selection (app/selection.js), never changed in place @property {string} [selOp] what the next shape does to it: new, add, sub or int @property {number} [selFeather] the feather of the next one
 * @property {any} [rendering] the library photo withPhoto() is rendering (ui/library-bar.js)
 * @property {any} [baseCmp] @property {any} [clipP] @property {any[]} [clipGroups] @property {string} [clipFrom] copy and paste (ui/actions.js)
 * @property {any} [paint] @property {boolean} [paintOn] @property {boolean} [paintOv] @property {any} [paintDial] @property {string} [targetMode] @property {string} [colorTouch]
 * @property {string} [stool] @property {any} [sctl] simple mode (ui/simple.js)
 * @property {boolean} [claudeOpen] @property {any} [pointMask] @property {boolean} [pointArm] the Claude panel (ui/claude.js, ui/assist.js)
 * @property {any} [glow] @property {number|null} [glowSel] @property {any} [shim] @property {any} [devIn] @property {boolean} [flash] @property {boolean} [show] @property {boolean} [ctaOff] animations and onboarding
 * @property {(...a: any[]) => void} [syncFrameSub] @property {boolean} [proof] @property {boolean} [adjusting] @property {boolean} [maskPanel]
 * @property {any} [fstat] @property {number} [fview] @property {number} [frameMs] @property {any} [fxu] the view loop's timings (ui/view.js) @property {any} [lastStack] the last stack's report
 */
/** @type {Omit<import('./util.js').Closed<typeof s0>, 'cur' | 'imgs'> & { cur: import('../app/photos.js').Photo | null, imgs: import('../app/photos.js').Photo[] } & SLater} the view and UI state (cur: null until the first photo opens) */
export const S = s0;
// the values that get replaced: read state.P every time. Each is set where it was declared before the migration.
/**
 * @typedef {object} State
 * @property {import('./model.js').Recipe} P the recipe being edited
 * @property {string} lutKey @property {number} maskSeq @property {boolean} instantMode @property {boolean} reduceMotion
 * @property {any[]} uploaded @property {number} dirtyStage @property {string} lastPipeKey @property {any[]} tweens @property {any[]} thumbJobs
 * @property {any} SL simple mode's look strip @property {any[]} textHits @property {number} ghostT @property {HTMLElement | null} dlgEl
 * @property {string | null} expUrl @property {AbortController | null} askCtl @property {number} EXPORT_TILE @property {boolean} showBusy
 * @property {any} CV compare and survey @property {any} r2d the 2D fallback's render @property {number} raf @property {string} snapKey
 * @property {number} stampGen @property {number} expSeq
 */
/** @returns {import('../app/photos.js').Photo} the open photo, for code that runs only while one is open (an Error otherwise) */
export function curPhoto() {
  if (!S.cur) throw new Error('no photo is open');
  return S.cur;
}
/** @returns {HTMLElement} the box of the dialog openDialog() (ui/actions.js) just opened (an Error when none is open) */
export function dlgBox() {
  const b = state.dlgEl && state.dlgEl.querySelector('.box');
  if (!b) throw new Error(state.dlgEl ? 'the open dialog has no .box' : 'no dialog is open');
  return /** @type {HTMLElement} */ (b);
}
/** @type {State} */
export const state = /** @type {any} */ ({});
// the photo library (IndexedDB), camera RAW decoder and format worker, and the last export and Claude request
const lib0 = {
  /** @type {IDBDatabase | null} */
  db: null,
  shut: '', // why it is not open (app/library.js)
  unread: true, // the stored photos are not read yet, or could not be
  unreadN: 0, // how many could not
  full: false, // something waits for want of room
  /** @type {Map<string, { store: string, key: string, why: string, size: number }>} what could not be written, and why */
  failed: new Map(),
  /** @type {Map<string, number>} when the records this tab read or wrote were stored */
  known: new Map(),
  /** @type {Set<string>} deleted photos that are still stored */
  dels: new Set(),
  // what is not on disk yet
  memRecs: new Map(),
  memBlobs: new Map(),
  memLooks: new Map(),
  memFolders: new Map(),
  note: '',
  /** @type {Promise<any> | null} */
  ready: null,
  saveT: new Map(),
  /** @type {import('../app/photos.js').Photo[]} */
  jobs: [],
  pumping: false,
  /** @type {any[]} the selection bar's buttons, for its More menu (ui/library-bar.js) */
  footItems: [],
};
// the library window's elements, which ui/library.js and ui/library-bar.js build and keep here. The window is made on
// first open (buildLibrary() in ui/library.js), so el is undefined until then and code checks it first; the elements
// made with it (grid to selB) are typed as present, since they are read only once el is there
/**
 * @typedef {object} LibLater
 * @property {HTMLElement} [el] the window @property {HTMLElement} grid @property {HTMLElement} [side] @property {HTMLElement} foot @property {HTMLElement} emptyEl
 * @property {HTMLElement} noteEl @property {HTMLInputElement} zoomEl the size slider @property {HTMLElement} filEl @property {HTMLElement} countEl @property {HTMLElement} selB
 * @property {HTMLElement} [moreB] @property {ResizeObserver} [footRO]
 */
/** @type {import('./util.js').Closed<typeof lib0> & LibLater} */
export const LIB = /** @type {any} the elements come later */ (lib0);
export const RAW = { lib: /** @type {Promise<any> | null} the decoder, loading or loaded */ (null), how: '', err: '' };
export const FMT = { worker: /** @type {Worker | null} */ (null), broken: false, seq: 0, wait: new Map(), how: '', last: /** @type {any} */ (null) };
/** @type {Record<string, any>} the last export, Claude request and so on, for the tests and agents */
export const __last = { export: null, ask: null };
