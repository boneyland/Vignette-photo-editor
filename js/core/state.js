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
      if (localStorage.getItem(n) == null) localStorage.setItem(n, localStorage.getItem(k));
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
  set(k, v) {
    try {
      localStorage.setItem(STORE_SLUG + '.' + k, JSON.stringify(v));
    } catch (e) {}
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
  cmpSnap: null,
  before: false,
  /** @type {false | number} off (false or 0), or which warnings show: 1 shadows, 2 highlights, 3 both (setClip turns true into 3) */
  clip: false,
  overlay: true,
  zoom: null,
  pan: [0, 0],
  sel: -1,
  scope: 'hist',
  draft: false,
  clipboard: null,
  presets: store.get('presets', []),
  sample: null,
  downloads: null,
  brush: { size: 12, feather: 60, flow: 70, erase: false, snap: store.get('brushSnap', false) },
  ovMode: store.get('ovMode', 'red'),
  intro: null,
  busy: 0,
  hsl: 0,
  curveCh: 'rgb',
  closed: new Set(), // photos you closed with the filmstrip's ×: left out of the strip until you open them again
};
// S's properties that modules set later, not above: listed for the type checker (npm run typecheck), which reports a
// property S does not have. Add a new one here, or give it a starting value above.
/**
 * @typedef {object} SLater
 * @property {import('../app/photos.js').Photo[]} [lib] the library's photos (ui/library.js)
 * @property {boolean} [cull] cull mode (ui/cull.js) @property {boolean} [cullAdvance] cull moves on after a rating
 * @property {any} [wipe] @property {any} [scrub] @property {boolean} [dragging] @property {any} [touch] @property {boolean} [touchOv]
 * @property {any} [loupe] @property {any} [trail] @property {any} [steer] @property {any} [panV] the pointer and touch gestures (ui/interactions.js, ui/simple.js)
 * @property {number} [textSel] @property {string|null} [layerSel] the selected text box and image layer
 * @property {boolean} [cropManual] @property {any} [baseCmp] @property {any} [clipP] @property {any[]} [clipGroups] @property {string} [clipFrom] copy and paste (ui/actions.js)
 * @property {any} [paint] @property {boolean} [paintOn] @property {boolean} [paintOv] @property {any} [paintDial] @property {string} [targetMode] @property {string} [colorTouch]
 * @property {string} [stool] @property {any} [sctl] @property {string} [fsub] simple mode (ui/simple.js)
 * @property {boolean} [claudeOpen] @property {any} [pointMask] @property {boolean} [pointArm] the Claude panel (ui/claude.js, ui/assist.js)
 * @property {any} [glow] @property {number|null} [glowSel] @property {any} [shim] @property {any} [devIn] @property {boolean} [flash] @property {boolean} [show] @property {boolean} [ctaOff] animations and onboarding
 * @property {(...a: any[]) => void} [syncFrameSub] @property {number} [healSize] @property {string} [healMode] @property {boolean} [proof] @property {boolean} [adjusting] @property {boolean} [maskPanel]
 * @property {any} [fstat] @property {number} [fview] @property {number} [frameMs] @property {any} [fxu] the view loop's timings (ui/view.js) @property {any} [lastStack] the last stack's report
 */
/** @type {Omit<import('./util.js').Closed<typeof s0>, 'cur' | 'imgs'> & { cur: import('../app/photos.js').Photo, imgs: import('../app/photos.js').Photo[] } & SLater} the view and UI state */
export const S = s0;
const st0 = {
  P: undefined,
  lutKey: undefined,
  maskSeq: undefined,
  instantMode: undefined,
  reduceMotion: undefined,
  uploaded: undefined,
  dirtyStage: undefined,
  lastPipeKey: undefined,
  tweens: undefined,
  thumbJobs: undefined,
  SL: undefined,
  textHits: undefined,
  ghostT: undefined,
  dlgEl: undefined,
  expUrl: undefined,
  askCtl: undefined,
  EXPORT_TILE: undefined,
  showBusy: undefined,
  CV: undefined,
  r2d: undefined,
  raf: undefined,
  snapKey: undefined,
  stampGen: undefined,
  expSeq: undefined,
};
/** @type {Omit<import('./util.js').Closed<typeof st0>, 'P'> & { P: import('./model.js').Recipe }} the values that get replaced: read state.P every time */
export const state = st0;
// the photo library (IndexedDB), camera RAW decoder and format worker, and the last export and Claude request
const lib0 = {
  db: null,
  full: false,
  memRecs: new Map(),
  memBlobs: new Map(),
  memLooks: new Map(),
  memFolders: new Map(),
  note: '',
  ready: null,
  saveT: new Map(),
  jobs: [],
  pumping: false,
};
// the library window's elements, which ui/library.js and ui/library-bar.js build and keep here
/**
 * @typedef {object} LibLater
 * @property {HTMLElement} [el] the window @property {HTMLElement} [grid] @property {HTMLElement} [side] @property {HTMLElement} [foot] @property {HTMLElement} [emptyEl]
 * @property {HTMLElement} [noteEl] @property {HTMLInputElement} [zoomEl] the size slider @property {HTMLElement} [filEl] @property {HTMLElement} [countEl] @property {HTMLElement} [selB]
 * @property {HTMLElement} [moreB] @property {any[]} [footItems] @property {ResizeObserver} [footRO]
 */
/** @type {import('./util.js').Closed<typeof lib0> & LibLater} */
export const LIB = lib0;
export const RAW = { lib: null, how: '', err: '' };
export const FMT = { worker: null, broken: false, seq: 0, wait: new Map(), how: '', last: null };
export const __last = { export: null, ask: null };
