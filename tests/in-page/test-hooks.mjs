// Test hooks: inert unless a test calls them. No page imports this module; tests/hooks.mjs imports it into the page and
// puts `app` on window.__app and `agentHooks` on window.__vignetteAgent there (step 4.12; both used to be set here).
import { DEMO_ORDER } from '../../js/core/demo.js';
import { MASK_RES, LOOK_AMT0 } from '../../js/core/constants.js';
import { store, S, state, LIB, RAW, FMT, __last } from '../../js/core/state.js';
import { DEF, DEVELOP_KEYS, LOOKS, MOODS, autoParams, printLevels, printPeaks, printRange, printTone, skinMask, subjectMask } from '../../js/core/model.js';
import { skyMask, findHorizon, healSource, readExif } from '../../js/core/analysis.js';
import { E, GL } from '../../js/app/gl.js';
import { screenEst, descreenRows, screenFor } from '../../js/app/cleanup.js';
import { mainPipe, snapPipe, syncAll, invalidate, viewRect, previewSize } from '../../js/app/render.js';
import { libSave, libCanvas, dbGet } from '../../js/app/library.js';
import { histSave } from '../../js/app/hist-store.js';
import { decodeRaw, embeddedJpegs, fitRawCurve } from '../../js/app/raw.js';
import { decodeOriginal } from '../../js/app/formats.js';
import { composePair, renderExport, renderTiledSync } from '../../js/app/export.js';
import { exifSegment } from '../../js/app/export-data.js';
import { crc32, makeZips } from '../../js/app/zip.js';
import { SAMPLE_SWAP, addSample, addDemo, openFiles, selectImage } from '../../js/app/photos.js';
import { frameLayout } from '../../js/core/frame-layout.js';
import { composeFrame, addText, TPL, applyTemplate } from '../../js/ui/frames.js';
import { selMask, setTool, addMask, setZoom, zoomFit, zoom100 } from '../../js/ui/masks.js';
import { refineRaster, applyEdge, refineSel, placeRefined, addDetected, maskCover, snapStroke, setOvMode, rasterToGrid } from '../../js/ui/refine.js';
import { wipeStart, wipeEnd, targetStart, lightUp, shimmer } from '../../js/ui/interactions.js';
import { syncAskPanel, toggleClaude, showAsk, askClaude, mockSample, askIsBusy, askReset } from '../../js/ui/claude.js';
import { openStory, openCarousel } from '../../js/ui/templates.js';
import { dial, stripLooks, glideTo, setSTool, setMode, showInvite, hideInvite } from '../../js/ui/simple.js';
import { loadSavedLooks, makeVibe, openVibe } from '../../js/ui/vibe.js';
import { edited, resetEdits, deletePhoto, pasteMany, resetMany, photoMenu } from '../../js/ui/photo-menu.js';
import {
  runAuto,
  recipeCode,
  applyCode,
  openExport,
  copySettings,
  pasteGroups,
  pasteSettings,
  trapFocus,
  openDialog,
  renderCanvas,
} from '../../js/ui/actions.js';
import { commit, undo, redo } from '../../js/app/history.js';
import {
  developShow,
  fixRecipe,
  ruleVersions,
  threeVersions,
  canReplay,
  exportReplay,
  blurBackground,
  autoLevel,
  fileFacts,
  openInfo,
} from '../../js/ui/onboarding.js';
import { focusSharp, sharpBadges, claudeCull, closeCmp, openCompare, openSurvey } from '../../js/ui/cull.js';
import { libOpen, libUnload, LV, openLibrary, closeLibrary, libVisible, renderLibrary, setLibSelecting, libSetMeta } from '../../js/ui/library.js';
import { renderLibFoot, applySync, matchLook, libDeleteDialog, libExportDialog, withPhoto } from '../../js/ui/library-bar.js';
import { LIBU, batchScope, batchValidate, batchRules, batchPreview, batchApply, batchUndo, openBatch } from '../../js/ui/batch.js';
import { agentHooks } from '../../js/ui/agent-hooks.js';
import { presetCode, importPresetCode, renderStrip, applyDevelop, openImg } from '../../js/ui/panels.js';
import { setDrawer } from '../../js/ui/layout.js';
import { syncClaudeUI, selectByDescription, claudeLooks, critique, sourcePixels, applyReference, zoneStats, objectAt } from '../../js/ui/assist.js';
import { growRegion } from '../../js/core/region.js';
import { lookTransfer } from '../../js/core/look-transfer.js';
import {
  FOLD,
  folderSupport,
  addFolder,
  linkHandle,
  linkFiles,
  linkDropped,
  rescanRoot,
  syncRoot,
  loadFolders,
  writeSidecar,
  listEntries,
  linkServer,
  libOriginal,
} from '../../js/app/folders.js';
import { syncFolders, sidecarDialog, removeRoot } from '../../js/ui/folders.js';
import { setPlanRule, setPlanClaude, setAccept, setExport, openSet } from '../../js/ui/set.js';
import { commands, fuzzy, focusSlider, openPalette, openKeys } from '../../js/ui/palette.js';
import { startIntro } from '../../js/ui/intro.js';
import { compareBase } from '../../js/ui/view.js';

// ---- test hooks: inert unless a test calls them -----------------------------------------------------------------
export const app = {
  libExportDialog,
  withPhoto,
  linkServer,
  histSave,
  openInfo,
  fileFacts,
  exifSegment,
  printRange,
  printPeaks,
  printLevels,
  printTone,
  fixRecipe,
  screenEst,
  screenFor,
  descreenRows,
  autoParams,
  developShow,
  threeVersions,
  findHorizon,
  healSource,
  readExif,
  autoLevel,
  blurBackground,
  exportReplay,
  canReplay,
  composePair,
  ruleVersions,
  S,
  get P() {
    return state.P;
  },
  E,
  last: __last,
  DEF,
  subjectMask,
  skinMask,
  refineRaster,
  MASK_RES,
  lib: () => S.lib,
  dbGet,
  tweening: () => state.tweens.length,
  // the open photo's history as stored: the steps' and the masks' sizes in bytes, after any pending write
  async histStored() {
    const I = S.cur;
    if (!I || !I.dbid) return null;
    await histSave(I, true);
    const v = await dbGet('blobs', I.dbid + '.hist');
    if (!v) return null;
    const n = b => (b instanceof Blob ? b.size : b.byteLength != null ? b.byteLength : b.length);
    return { z: v.z, hi: v.hi, steps: n(v.steps), ras: v.ras.map(n) };
  },
  libReady: () => LIB.ready,
  openLibrary,
  closeLibrary,
  libOpen,
  openImg,
  libUnload,
  libSetMeta,
  applySync,
  libDeleteDialog,
  matchLook,
  makeZips,
  crc32,
  libVisible,
  LV,
  LIB,
  renderLibFoot,
  setLibSelecting,
  presetCode,
  importPresetCode,
  applyDevelop,
  openCarousel,
  openStory,
  renderCanvas,
  renderTiledSync,
  syncClaudeUI,
  selectByDescription,
  growRegion,
  lookTransfer,
  critique,
  applyReference,
  zoneStats,
  LOOKS,
  DEVELOP_KEYS,
  MOODS,
  openVibe,
  makeVibe,
  loadSavedLooks,
  claudeLooks,
  skyMaskRaw: () => skyMask(S.cur),
  skyMaskOf: o => skyMask(o),
  sourcePixels,
  addDetected,
  applyEdge,
  refineSel,
  snapStroke,
  setOvMode,
  maskCover,
  placeRefined,
  rasterToGrid,
  selMask: () => selMask(),
  renderLibrary,
  libSave,
  folderSupport,
  addFolder,
  linkHandle,
  linkFiles,
  linkDropped,
  rescanRoot,
  syncRoot,
  FOLD,
  loadFolders,
  sidecarDialog,
  writeSidecar,
  listEntries,
  libOriginal,
  removeRoot,
  syncFolders,
  openBatch,
  batchRules,
  batchValidate,
  batchPreview,
  batchApply,
  batchUndo,
  batchScope,
  LIBU,
  openCompare,
  openSurvey,
  focusSharp,
  sharpBadges,
  claudeCull,
  closeCmp,
  CVs: () => state.CV,
  openPalette,
  commands,
  fuzzy,
  copySettings,
  pasteSettings,
  pasteGroups,
  photoMenu,
  swapSample: async (key, b64) => {
    SAMPLE_SWAP[key] = b64;
    const i = S.imgs.findIndex(x => x.key === key),
      img = await addSample(key);
    if (i >= 0) {
      const was = S.imgs[i];
      S.imgs[i] = img;
      if (S.cur === was) selectImage(img);
    }
    renderStrip();
    return img.name;
  },
  resetEdits,
  deletePhoto,
  pasteMany,
  resetMany,
  edited,
  focusSlider,
  openKeys,
  trapFocus,
  openDialog,
  openSet,
  setPlanRule,
  setPlanClaude,
  setAccept,
  setExport,
  libCanvas,
  hideInvite,
  showInvite,
  setMode,
  setSTool,
  glideTo: i => glideTo(i, true),
  stripLooks,
  LOOK_AMT0,
  subjProbe: () => {
    const r = subjectMask(S.cur);
    const { w, h } = S.cur.proxy;
    return { cover: r.cover, ym: r.ym, w, h };
  },
  wipeStart,
  wipeEnd,
  targetStart,
  shimmer,
  lightUp,
  developIn: lightUp,
  frameLayout,
  composeFrame,
  addText,
  dial,
  mock(spec) {
    S.sample = mockSample(spec || {});
    showAsk(true);
    if (!(spec && spec.closed)) {
      S.claudeOpen = true;
      syncAskPanel();
    }
    askReset();
    return S.sample.rec;
  },
  mockDownloads(spec) {
    const saved = [];
    S.downloads = {
      save: async req => {
        if (spec && spec.fail) throw { code: spec.fail, message: 'mock' };
        saved.push({ filename: req.filename, size: req.data.size, type: req.data.type });
        return { status: 'saved' };
      },
    };
    return saved;
  },
  setDrawerState: setDrawer,
  ask: t => askClaude(t),
  toggleClaude,
  syncAskPanel,
  stop: () => state.askCtl && state.askCtl.abort(),
  askBusy: askIsBusy,
  set(k, v) {
    state.P[k] = v;
    syncAll();
    invalidate(0);
    commit(k + ' ' + v);
  },
  commit,
  setTool,
  addMask,
  objectAt,
  gl: () => GL,
  undo,
  redo,
  runAuto,
  applyCode,
  recipeCode,
  selectImage: i => selectImage(S.imgs[i]),
  renderExport,
  openFiles,
  raw: () => RAW,
  formats: () => FMT,
  decodeOriginal,
  decodeRaw,
  embeddedJpegs,
  readSource: (img, w, h) => E.readSource(img.src, w, h),
  fitRawCurve,
  rawSrcRead: (H, w, h) => {
    const s = E.sourceFromRaw(H.data, H.w, H.h, H.curve, H.range, w, h, H.orient);
    const px = E.readSource(s, w, h);
    E.freeTex(s.tex);
    return px;
  },
  skyMask,
  viewRect,
  previewSize: () => previewSize(),
  setZoom,
  zoom100,
  zoomFit,
  pixel(u, v) {
    if (!GL) {
      if (!state.r2d) return null;
      const c = state.r2d.after;
      return [...c.getContext('2d', { willReadFrequently: true }).getImageData(Math.floor(u * (c.width - 1)), Math.floor(v * (c.height - 1)), 1, 1).data];
    }
    const p = mainPipe,
      gl = E.gl,
      px = new Uint8Array(4);
    E.bind(p.fin);
    gl.readPixels(Math.floor(u * (p.w - 1)), Math.floor(v * (p.h - 1)), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return [...px];
  },
  // the Before frame's mean level (0-255 over R, G and B) and size, and whether it went through its own pass (LB)
  beforeMean() {
    const p = mainPipe,
      px = GL && E.readBefore(p);
    if (!px) return null;
    let s = 0;
    for (let i = 0; i < px.length; i += 4) s += px[i] + px[i + 1] + px[i + 2];
    return { mean: s / (px.length * 0.75), w: p.w, h: p.h, own: p.before === p.LB };
  },
  idle() {
    return new Promise(res => {
      const t = () => {
        if (state.dirtyStage >= 3 && !state.tweens.length && !state.thumbJobs.length && !S.cur.upgrading && !state.raf) res(true);
        else setTimeout(t, 60);
      };
      t();
    });
  },
  intro() {
    startIntro();
  },
  force(m) {
    if (m) store.set('force', m);
    else store.del('force');
  },
  exportTile(n) {
    state.EXPORT_TILE = n;
  },
  compareBase,
  splitFrames: () =>
    snapPipe && snapPipe.fin && mainPipe.fin
      ? { w: mainPipe.w, h: mainPipe.h, left: E.readFinal(snapPipe), right: E.readFinal(mainPipe), lw: snapPipe.w, lh: snapPipe.h }
      : null,
  openExport,
  applyTemplate,
  TPL,
  addDemos() {
    if (!GL) return;
    for (const k of DEMO_ORDER) if (!S.imgs.some(i => i.key === k)) addDemo(k, true);
    renderStrip();
  },
};
// the agent hooks (js/ui/agent-hooks.js), which agent/vignette-webmcp.js uses, are the other object the tests read
export { agentHooks };
