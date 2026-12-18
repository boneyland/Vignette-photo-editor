// Test hooks: inert unless a test calls them. No page imports this module; tests/hooks.mjs imports it into the page and
// puts `app` on window.__app and `agentHooks` on window.__vignetteAgent there (step 4.12; both used to be set here).
import { DEMO_ORDER } from '../core/demo.js';
import { MASK_RES, LOOK_AMT0 } from '../core/constants.js';
import { store, S, state, LIB, RAW, FMT, __last } from '../core/state.js';
import { DEF, DEVELOP_KEYS, LOOKS, MOODS, autoParams, printLevels, printPeaks, printRange, printTone, skinMask, subjectMask } from '../core/model.js';
import { skyMask, findHorizon, healSource, readExif } from '../core/analysis.js';
import { E, GL } from '../app/gl.js';
import { screenEst, descreenRows, screenFor } from '../app/cleanup.js';
import { mainPipe, snapPipe, syncAll, invalidate, viewRect, previewSize } from '../app/render.js';
import { libSave, libCanvas } from '../app/library.js';
import { decodeRaw, embeddedJpegs, fitRawCurve } from '../app/raw.js';
import { decodeOriginal } from '../app/formats.js';
import { composePair, exifSegment, renderExport } from '../app/export.js';
import { crc32, makeZip } from '../app/zip.js';
import { SAMPLE_SWAP, addSample, addDemo, openFiles, selectImage } from '../app/photos.js';
import { frameLayout, composeFrame, addText, TPL, applyTemplate } from './frames.js';
import { selMask, setTool, addMask, setZoom, zoomFit, zoom100 } from './masks.js';
import { refineRaster, applyEdge, refineSel, placeRefined, addDetected, maskCover, snapStroke, setOvMode, rasterToGrid } from './refine.js';
import { wipeStart, wipeEnd, targetStart, lightUp, shimmer } from './interactions.js';
import { syncAskPanel, toggleClaude, showAsk, askClaude, mockSample, askIsBusy, askReset } from './claude.js';
import { openStory, openCarousel } from './templates.js';
import { dial, stripLooks, glideTo, setSTool, setMode, showInvite, hideInvite } from './simple.js';
import { loadSavedLooks, makeVibe, openVibe } from './vibe.js';
import { edited, resetEdits, deletePhoto, pasteMany, resetMany, photoMenu } from './photo-menu.js';
import { runAuto, recipeCode, applyCode, openExport, copySettings, pasteGroups, pasteSettings } from './actions.js';
import { commit, undo, redo } from '../app/history.js';
import { developShow, fixRecipe, ruleVersions, threeVersions, canReplay, exportReplay, blurBackground, autoLevel, fileFacts, openInfo } from './onboarding.js';
import { focusSharp, sharpBadges, claudeCull, closeCmp, openCompare, openSurvey } from './cull.js';
import { libOpen, LV, openLibrary, closeLibrary, libVisible, renderLibrary, setLibSelecting, libSetMeta } from './library.js';
import { renderLibFoot, applySync, matchLook } from './library-bar.js';
import { LIBU, batchScope, batchValidate, batchRules, batchPreview, batchApply, batchUndo, openBatch } from './batch.js';
import { agentHooks } from './agent-hooks.js';
import { presetCode, importPresetCode, renderStrip } from './panels.js';
import { setDrawer } from './layout.js';
import { syncClaudeUI, selectByDescription, claudeLooks, critique, sourcePixels, applyReference, zoneStats } from './assist.js';
import { growRegion } from '../core/region.js';
import { lookTransfer } from '../core/look-transfer.js';
import { FOLD, folderSupport, addFolder, linkHandle, linkFiles, linkDropped, rescanRoot, syncRoot, loadFolders, writeSidecar, listEntries, libOriginal } from '../app/folders.js';
import { syncFolders, sidecarDialog, removeRoot } from './folders.js';
import { setPlanRule, setPlanClaude, setAccept, setExport, openSet } from './set.js';
import { commands, fuzzy, focusSlider, openPalette, openKeys } from './palette.js';
import { startIntro } from './intro.js';
import { compareBase } from './view.js';

// ---- test hooks: inert unless a test calls them -----------------------------------------------------------------
export const app = {
  openInfo, fileFacts, exifSegment, printRange, printPeaks, printLevels, printTone, fixRecipe, screenEst, screenFor, descreenRows, autoParams, developShow, threeVersions, findHorizon, healSource, readExif, autoLevel, blurBackground, exportReplay, canReplay, composePair, ruleVersions,
  S, get P() { return state.P; }, E, last: __last, DEF, subjectMask, skinMask, refineRaster, MASK_RES,
  lib: () => S.lib, libReady: () => LIB.ready, openLibrary, closeLibrary, libOpen, libSetMeta, applySync, matchLook, makeZip, crc32, libVisible, LV, LIB, renderLibFoot, setLibSelecting, presetCode, importPresetCode, openCarousel, openStory, syncClaudeUI, selectByDescription, growRegion, lookTransfer, critique, applyReference, zoneStats,
  LOOKS, DEVELOP_KEYS, MOODS, openVibe, makeVibe, loadSavedLooks, claudeLooks, skyMaskRaw: () => skyMask(S.cur), skyMaskOf: o => skyMask(o), sourcePixels, addDetected, applyEdge, refineSel, snapStroke, setOvMode, maskCover, placeRefined, rasterToGrid, selMask: () => selMask(), renderLibrary, libSave, folderSupport, addFolder, linkHandle, linkFiles, linkDropped, rescanRoot, syncRoot, FOLD, loadFolders, sidecarDialog, writeSidecar, listEntries, libOriginal, removeRoot, syncFolders, openBatch, batchRules, batchValidate, batchPreview, batchApply, batchUndo, batchScope, LIBU, openCompare, openSurvey, focusSharp, sharpBadges, claudeCull, closeCmp, CVs: () => state.CV, openPalette, commands, fuzzy, copySettings, pasteSettings, pasteGroups, photoMenu, swapSample: async (key, b64) => { SAMPLE_SWAP[key] = b64; const i = S.imgs.findIndex(x => x.key === key), img = await addSample(key); if (i >= 0) { const was = S.imgs[i]; S.imgs[i] = img; if (S.cur === was) selectImage(img); } renderStrip(); return img.name; }, resetEdits, deletePhoto, pasteMany, resetMany, edited, focusSlider, openKeys, openSet, setPlanRule, setPlanClaude, setAccept, setExport, libCanvas, hideInvite, showInvite, setMode, setSTool, glideTo: i => glideTo(i, true), stripLooks, LOOK_AMT0, subjProbe: () => { const r = subjectMask(S.cur); const { w, h } = S.cur.proxy; return { cover: r.cover, ym: r.ym, w, h }; }, wipeStart, wipeEnd, targetStart, shimmer, lightUp, developIn: lightUp, frameLayout, composeFrame, addText, dial,
  mock(spec) { S.sample = mockSample(spec || {}); showAsk(true); if (!(spec && spec.closed)) { S.claudeOpen = true; syncAskPanel(); } askReset(); return S.sample.rec; },
  mockDownloads(spec) { const saved = []; S.downloads = { save: async req => { if (spec && spec.fail) throw { code: spec.fail, message: 'mock' }; saved.push({ filename: req.filename, size: req.data.size, type: req.data.type }); return { status: 'saved' }; } }; return saved; },
  setDrawerState: setDrawer, ask: t => askClaude(t), toggleClaude, syncAskPanel, stop: () => state.askCtl && state.askCtl.abort(), askBusy: askIsBusy,
  set(k, v) { state.P[k] = v; syncAll(); invalidate(0); commit(k + ' ' + v); }, commit, setTool, addMask, undo, redo, runAuto, applyCode, recipeCode, selectImage: i => selectImage(S.imgs[i]),
  renderExport, openFiles, raw: () => RAW, formats: () => FMT, decodeOriginal, decodeRaw, embeddedJpegs, readSource: (img, w, h) => E.readSource(img.src, w, h), fitRawCurve, rawSrcRead: (H, w, h) => { const s = E.sourceFromRaw(H.data, H.w, H.h, H.curve, H.range, w, h, H.orient); const px = E.readSource(s, w, h); E.freeTex(s.tex); return px; }, skyMask, viewRect, previewSize: () => previewSize(), setZoom, zoom100, zoomFit,
  pixel(u, v) { if (!GL) { if (!state.r2d) return null; const c = state.r2d.after; return [...c.getContext('2d', { willReadFrequently: true }).getImageData(Math.floor(u * (c.width - 1)), Math.floor(v * (c.height - 1)), 1, 1).data]; } const p = mainPipe, gl = E.gl, px = new Uint8Array(4); E.bind(p.fin); gl.readPixels(Math.floor(u * (p.w - 1)), Math.floor(v * (p.h - 1)), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return [...px]; },
  idle() { return new Promise(res => { const t = () => { if (state.dirtyStage >= 3 && !state.tweens.length && !state.thumbJobs.length && !S.cur.upgrading && !state.raf) res(true); else setTimeout(t, 60); }; t(); }); },
  intro() { startIntro(); },
  force(m) { if (m) store.set('force', m); else store.del('force'); },
  exportTile(n) { state.EXPORT_TILE = n; },
  compareBase, splitFrames: () => snapPipe && snapPipe.fin && mainPipe.fin ? { w: mainPipe.w, h: mainPipe.h, left: E.readFinal(snapPipe), right: E.readFinal(mainPipe), lw: snapPipe.w, lh: snapPipe.h } : null,
  openExport, applyTemplate, TPL, 
  addDemos() { if (!GL) return; for (const k of DEMO_ORDER) if (!S.imgs.some(i => i.key === k)) addDemo(k, true); renderStrip(); }
};
// the agent hooks (js/ui/agent-hooks.js), which agent/vignette-webmcp.js uses, are the other object the tests read
export { agentHooks };
