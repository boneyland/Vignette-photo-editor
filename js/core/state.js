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

export const S = {
  imgs: [],
  cur: null,
  tool: 'view',
  splitOn: false,
  split: 0.5,
  cmpSnap: null,
  before: false,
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
export const state = {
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
};
// the photo library (IndexedDB), camera RAW decoder and format worker, and the last export and Claude request
export const LIB = {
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
export const RAW = { lib: null, how: '', err: '' };
export const FMT = { worker: null, broken: false, seq: 0, wait: new Map(), how: '', last: null };
export const __last = { export: null, ask: null };
