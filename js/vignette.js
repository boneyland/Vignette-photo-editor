import { DEMO_ORDER } from './core/demo.js';
import { VL } from './layers.js';
import { MAXM, MASK_RES, LUT_N, PIVOT, APP_NAME, APP_SLUG, LOOK_AMT0 } from './core/constants.js';
import { clamp, lerp, $, el, icon } from './core/util.js';
import { store, S, state, LIB, RAW, FMT, __last, STORE_SLUG, OLD_SLUG } from './core/state.js';
import { bindModel, DEF, DEVELOP_KEYS, FRAME_ASPECTS, FRAME_STYLES, HSL_HUES, I3, LOOKS, MAX_SPOTS, MOODS, NAMES, TEXT_FONTS, aspectValue, autoParams, boxBlur, buildLut, cloneP, cropInside, decodeRecipe, effective, encodeRecipe, film, finishMask, fitCrop, frameSize, geoMatrix, invFilm, keepLargest, lookById, m3ap, m3inv, moodOf, newMask, newP, oklab, outSize, printLevels, printPeaks, printRange, printTone, rangeOf, recipeDiff, sanitizeRecipe, skinMask, subjectMask, toLin, toSRGB, upsampleMask, wbFromColor, wbGain } from './core/model.js';
import { skyMask, findHorizon, healSource, readExif } from './core/analysis.js';
import { glc, E, GL } from './app/gl.js';
import { screenEst, descreenRows, screenFor } from './app/cleanup.js';
import { ovc, viewEl, appEl, phoneMQ, isPhone, coarse, DPR, PROXY_MAX, mainPipe, thumbPipe, pipeB, snapPipe, syncAll, cropMode, stageFor, invalidate, schedule, viewSize, fullOut, fitZoom, curZoom, viewRect, clampPan, previewSize, syncMasks, devIdentity, renderWith, cmpSnapP, renderMain, showOverlayNow, tweenTo, stepTweens, cancelTweens, queueThumb, bindRender } from './app/render.js';
import { LABELS, uid, libTx, dbPut, dbGet, dbDel, libMeta, libSave, smallCanvas, blobOf, libDirty, libCanvas, bindLibrary } from './app/library.js';
import { RAW_RX, isRawFile, decodeRaw, sourceOfDecoded, embeddedJpegs, fitRawCurve } from './app/raw.js';
import { decodeOriginal, applyCov, TIFF_RX, HEIF_RX, SVG_RX, isSvgFile, svgDoc, svgSize, svgMax, isTiffFile, isHeifFile } from './app/formats.js';
import { baseFor, freeBase, bindStacking } from './app/stacking.js';
import { canvasBlob, composePair, exifSegment, exportDims, exportName, renderExport, renderTiledSync, bindExport } from './app/export.js';
import { crc32, makeZip } from './app/zip.js';
import { SRC_MAX, makeImage, demoPlaceholder, SAMPLE_SWAP, addSample, addDemo, openFiles, selectImage, bindPhotos } from './app/photos.js';
import { cpuRender, render2D, view2D, small2D } from './app/fallback2d.js';
import { ibtn, syncModDots, lumHist } from './ui/components.js';
import { frameLayout, rrect, MONO_STACK, frameOnScreen, drawFrameOverlay, composeFrame, loadFonts, buildFramePane, addText, TPL, applyTemplate, refreshTemplateTiles, buildFrameSection, bindFrames } from './ui/frames.js';
import { selMask, setTool, buildToolbar2, addMask, buildMasks, maxCrop, buildGeo, Hcur, scr2out, out2scr, scr2src, src2scr, proxyColorAt, setZoom, zoomFit, zoom100, brushRadiusSrc, stamp, gizmoHit, radialHandles, cropHit, dragCrop, bindMasks } from './ui/masks.js';
import { addLayer, buildLayers, drawLayerBox, layerDown, layerMove, bindLayersPanel } from './ui/layers-panel.js';
import { bindRefine, refineRaster, applyEdge, refineSel, placeRefined, addDetected, maskCover, snapStroke, setOvMode, buildMaskEdge, rasterToGrid } from './ui/refine.js';
import { drawOverlay, wipeStart, wipeEnd, stepWipe, wipeUniform, bandWeights, targetStart, lightUp, shimmer, stepFx, stepInertia, drawDirect, hoverAt, bindInteractions } from './ui/interactions.js';
import { syncAskPanel, toggleClaude, showAsk, askUI, askShown, askDismiss, askDetails, placeFix, renditionBlob, stateForClaude, ADJ_DOC, askClaude, mockSample, askIsBusy, askReset, bindClaude } from './ui/claude.js';
import { openStory, openCarousel, bindTemplates } from './ui/templates.js';
import { SFX, sfx, setSound, dial, stripLooks, lookThumbDone, buildCells, layoutStrip, glideTo, nudgeStrip, buildSimple, setSTool, setMode, showInvite, inviteThumbs, hideInvite, bindSimple } from './ui/simple.js';
import { MY_FAM, loadSavedLooks, makeVibe, openVibe, attachPhotoLooks, persistPhotoLooks, bindVibe } from './ui/vibe.js';
import { bindPhotoMenu, edited, resetEdits, deletePhoto, pasteMany, resetMany, photoMenu } from './ui/photo-menu.js';
import { runAuto, openDialog, closeDialog, openAbout, openRelay, recipeCode, applyCode, openShare, renderCanvas, openExport, CLIP_DEFAULT, groupList, copySettings, pasteGroups, pasteSettings, bindActions } from './ui/actions.js';
import { commit, afterChange, dropReward, goHist, undo, redo, fmtVal, bindHistory } from './app/history.js';
import { cap, ctaChips, syncCta, sceneGuess, developShow, subjectLift, fixRecipe, showTools, ruleVersions, threeVersions, canReplay, exportReplay, blurBackground, autoLevel, setProof, fileFacts, openInfo, readoutExtra, bindOnboarding } from './ui/onboarding.js';
import { bindCull, focusSharp, sharpBadges, claudeCull, closeCmp, openCompare, openSurvey, setCull, syncCullBadge, cullFlash } from './ui/cull.js';
import { bindLibraryUI, libUnload, libTrimOpen, libOpen, LV, openLibrary, closeLibrary, libVisible, syncLibNote, syncLibButton, libFiltered, renderLibrary, libTile, setLibSelecting, libSelAll, libSelNone, libSelInvert, libSelBy, LIB_SEL_BY, libSetMeta, libKey } from './ui/library.js';
import { bindLibraryBar, renderLibFoot, SYNC_GROUPS, applySync, libSyncDialog, libStats, matchLook, libMatchDialog, libQuick, libDeleteDialog, withPhoto, libExportDialog, deliver } from './ui/library-bar.js';
import { bindBatch, LIBU, batchScope, batchValidate, batchRules, batchPreview, batchApply, batchUndo, openBatch } from './ui/batch.js';
import { bindTools, makeTools, vecState } from './ui/tools.js';
import { agentHooks, bindAgentHooks } from './ui/agent-hooks.js';
import { bindPanels, drawCurve, lookCanvas, applyDevelop, presetCode, importPresetCode, renderPresets, renderHistory, renderSnaps, stripList, openImg, renderStrip } from './ui/panels.js';
import { LTABS, RTABS, MTABS, setDrawer, setRightTab, setMobileTab, cropTab, layout, rtabIs, showMasksPanel } from './ui/layout.js';
import { CMD_EXTRA, MODK, commands, fuzzy, focusSlider, openPalette, openKeys, bindPalette } from './ui/palette.js';
// keeps --toph equal to the top bar height (ran inline before the editor script)
(()=>{const t=document.getElementById('top');if(!t||!window.ResizeObserver)return;new ResizeObserver(()=>document.documentElement.style.setProperty('--toph',t.offsetHeight+'px')).observe(t);})();
bindModel({ E, GL, layerTex, screenFor });
bindRender({ busy, frame, baseFor, freeBase, frameLayout, render2D });
bindLibrary({ toast, syncLibNote, makeImage, sidecarQueue, libTile, applyCov });
// ============================================================================
// App core: state, render scheduling, thumbnails, scopes (the photos are in js/app/photos.js, the history in js/app/history.js).
// ============================================================================
const REDUCE_MOTION0 = matchMedia('(prefers-reduced-motion:reduce)').matches;
// instant mode: no animations and no pauses at the pace of an eye, for agents (often in a headless browser). On with
// ?instant=1 in the address, the set_instant agent tool or the OS's reduced-motion setting; a hidden tab is instant while an agent works
state.instantMode = REDUCE_MOTION0 || /^(1|true|on|yes)?$/i.test(new URLSearchParams(location.search).get('instant') ?? 'no');
state.reduceMotion = state.instantMode;
bindStacking({ toast, busy, decodeOriginal, renderSnaps, renderHistory, compareBase });
bindExport({ APP_NAME, APP_SLUG, frameLayout, composeFrame, layerTex, sharpLayersAt, layersReady, libOriginal });
bindFrames({ toast, dial, maxCrop, shimmer });
bindTemplates({ APP_SLUG, toast, openDialog, deliver, withPhoto, renderCanvas });
bindInteractions({ endIntro, hideInvite, readoutAt, sfx, renderStrip, toast, objectAt, hint, hPanNote, hHeld });
bindClaude({ toast, hint, cap, ctaChips, developShow, endIntro, ghostClear, layersReady, makeTools, openDialog, pointDone, pointNote, scopeFresh, showTools, syncClaudeUI, syncCta, vecState });
bindMasks({ toast, endIntro, hint, cropTab, addDetected, blurBackground, selectByDescription, buildMaskEdge, autoLevel });

state.P = newP();
state.uploaded = [];           // raster refs currently in each GPU mask layer
let slowN = 0, lastFrameTs = 0;
state.dirtyStage = 3; state.raf = 0; let scopeDirty = false, lastScope = 0;

export function toast(msg, ms) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), ms || 2200); }
export function busy(on, label, frac) { const b = $('#busy'); if (on) { b.hidden = false; $('#busy-t').textContent = label || 'Rendering'; $('#busy-b').style.width = Math.round((frac || 0) * 100) + '%'; } else b.hidden = true; }

bindHistory({ toast, syncModDots, renderHistory, hideInvite, syncCta });

state.lastPipeKey = ''; state.snapKey = ''; let snapSeq = 0;
function compareSnap(snap) {
  if (!snap || (S.cmpSnap && S.cmpSnap.snap === snap && S.splitOn)) { S.cmpSnap = null; state.snapKey = ''; if (S.splitOn) setSplit(false); }
  else { S.cmpSnap = { snap, seq: ++snapSeq }; state.snapKey = ''; if (!S.splitOn) setSplit(true); }
  renderSnaps(); invalidate(0);
}
let viewGen = 0;
function frame(ts) {
  state.raf = 0; if (document.hidden || !S.cur) return;
  const [vw, vh] = viewSize(), dpr = DPR();
  const cw = Math.max(2, Math.round(vw * dpr)), ch = Math.max(2, Math.round(vh * dpr));
  if (glc.width !== cw || glc.height !== ch) { glc.width = cw; glc.height = ch; ovc.width = cw; ovc.height = ch; state.dirtyStage = Math.min(state.dirtyStage, 2); if (GL && mainPipe.w) { const [w, h] = previewSize(); if (w !== mainPipe.w || h !== mainPipe.h) state.dirtyStage = 0; } }
  let again = stepTweens(ts); const dt = clamp((ts - (frame.lt || ts)) / 1000, 0, 0.05); if (frame.lt && ts - frame.lt < 1500) S.frameMs = (S.frameMs || 16) * 0.7 + (ts - frame.lt) * 0.3; frame.lt = ts; // how long frames really take here
  if (S.intro) again = stepIntro(ts) || again;
  if (stepWipe(dt)) again = true; if (stepInertia(dt)) again = true;
  const fx = stepFx(ts); if (fx.again) again = true; S.fxu = fx;
  if (state.dirtyStage < 3) {
    if (GL) { const [w, h] = previewSize(); if (w !== mainPipe.w || h !== mainPipe.h) state.dirtyStage = 0; }
    const tr = performance.now(); S.fstat = { stage: state.dirtyStage }; renderMain(state.dirtyStage); viewGen++; state.dirtyStage = 3; scopeDirty = true; S.fstat.render = Math.round(performance.now() - tr);
    // a slider drag that cannot keep up at full resolution drops to the proxy until release
    if (S.dragging && GL && Math.max(mainPipe.w, mainPipe.h) > PROXY_MAX) { slowN = ts - lastFrameTs > 85 ? slowN + 1 : 0; if (slowN >= 3) { S.draft = true; slowN = 0; } }
    lastFrameTs = ts;
  } else if (state.thumbJobs.length) { const tt = performance.now(); runThumbJob(); again = true; S.fstat = { thumb: Math.round(performance.now() - tt) }; }
  const tv = performance.now(); drawView(); drawOverlay(); drawDirect(); drawExtra(); S.fview = Math.round(performance.now() - tv);
  if (S.wipe || S.touch || S.loupe || S.trail) again = true;
  // the scope readback stalls the GPU pipeline, so it runs only while something on screen shows it (histogram, curve,
  // a slider's drag histogram, a picker readout), and less often during a drag on a phone; anything else asks scopeFresh()
  if (scopeDirty && scopeLive()) { const busy = S.dragging || state.tweens.length || S.scrub || S.wipe;
    if (ts - lastScope > (busy && coarse ? 200 : 110)) { updateScope(); lastScope = ts; scopeDirty = false; } else again = true; }
  if (again || state.thumbJobs.length) schedule();
}
export function drawView() {
  const r = viewRect(), [vw, vh] = viewSize();
  const split = S.before && !S.wipe && (state.reduceMotion || !S.cur) ? 2 : S.splitOn && !S.before ? S.split : -1;
  $('#lab-b').hidden = !(S.splitOn || S.before); $('#lab-a').hidden = !S.splitOn || S.before;
  const cs = S.splitOn && !S.before && GL && cmpSnapP() ? S.cmpSnap : null, bs = cs && cs.base && S.cur.lib.base;
  const lb = bs ? 'Base photo, bicubic ' + bs.scale + '×' : cs ? cs.snap.name : 'Before', la = bs ? 'Super-resolution' : cs ? 'Current' : 'After';
  if ($('#lab-b').textContent !== lb) $('#lab-b').textContent = lb; if ($('#lab-a').textContent !== la) $('#lab-a').textContent = la;
  $('#lab-b').style.top = $('#lab-a').style.top = Math.max(12, r[1] + 10) + 'px';
  if (S.splitOn && !S.before) { const sx = r[0] + r[2] * S.split; $('#lab-b').style.left = Math.max(12, r[0] + 10) + 'px'; $('#lab-a').style.right = Math.max(12, vw - r[0] - r[2] + 10) + 'px'; $('#lab-a').style.left = 'auto'; $('#lab-a').style.transform = 'none'; $('#lab-b').style.opacity = sx - r[0] < 70 ? 0 : 1; $('#lab-a').style.opacity = r[0] + r[2] - sx < 60 ? 0 : 1; }
  else { $('#lab-b').style.left = Math.max(12, r[0] + 10) + 'px'; $('#lab-b').style.opacity = 1; }
  if (!GL) { view2D(r, split); return; }
  const z = curZoom() * DPR(), pz = mainPipe.w / fullOut()[0];
  const pulse = 0.55 + 0.25 * Math.sin(performance.now() / 170), fxu = S.fxu || {};
  const ov = fxu.glow ? -fxu.glow : S.touchOv ? pulse : S.paintOv ? 0.45 : (S.overlay && showOverlayNow()) || S.flash ? 1 : 0, ovCol = S.touchOv ? [1, 0.97, 0.9] : S.paintOv ? (S.paint.mode === 'light' ? [1, 0.82, 0.5] : [0.4, 0.55, 1]) : null;
  const bk = fxu.breath || 1, rb = bk === 1 ? r : [r[0] - r[2] * (bk - 1) / 2, r[1] - r[3] * (bk - 1) / 2, r[2] * bk, r[3] * bk];
  const ovMode = !ovCol && ov > 0 && S.overlay ? ({ bw: 1, edge: 2 })[S.ovMode] || 0 : 0;
  const vo = { split, clip: S.clip === true ? 3 : S.clip || 0, overlay: ov, ovCol, ovMode, ovT: ovMode === 2 ? Math.round(performance.now() / 50) % 1000 / 20 : 0, proof: S.proof, alpha: !!(S.cur && S.cur.alphaTex), nearest: z / pz > 2.5, minify: z / pz < 0.6, bg: appEl.dataset.theme === 'light' ? 0.42 : 0.062,
    mixB: S.scrub && S.scrub.b !== S.scrub.a ? S.scrub.t : 0, pipeB, left: cs ? snapPipe : null, wipe: wipeUniform(), devIn: fxu.devIn, shim: fxu.shim };
  // the GPU view pass is skipped when nothing it draws has changed (a tool switch or a panel change does not need it)
  const vr4 = [rb[0] / vw, rb[1] / vh, rb[2] / vw, rb[3] / vh], vkey = JSON.stringify([vr4, glc.width, glc.height, viewGen, Object.assign({}, vo, { pipeB: 0, left: cs ? state.snapKey : 0 })]);
  if (vkey !== drawView.key) { drawView.key = vkey; E.view(mainPipe, vr4, vo); }
  if (vo.ovMode === 2 && !state.reduceMotion) { clearTimeout(drawView.ant); drawView.ant = setTimeout(schedule, 60); }   // the marching edge marches
  const zt = S.zoom == null ? 'Fit' : Math.round(curZoom() * DPR() * 100) + '%'; const zv = $('#zoomv'); if (zv.textContent !== zt) zv.textContent = zt;
}


function runThumbJob() {
  const j = state.thumbJobs.shift(); if (!j) return;
  const img = j.kind === 'strip' ? j.img : S.cur; if (!img || S.imgs.indexOf(img) < 0) return; if (GL && img.kind === 'demo') demoPlaceholder(img); if (GL ? !img.src : !img.bitmap) return;
  let p = img.P, cv;
  if (j.kind === 'look') { p = cloneP(state.P); p.look = j.look; p.lookAmt = LOOK_AMT0; cv = lookCanvas[j.look] || (lookCanvas[j.look] = el('canvas')); } else cv = img.thumb;
  if (!cv) return;
  const [ow, oh] = outSize(img, p.geo), long = j.kind === 'look' ? 168 : 180, s = long / Math.max(ow, oh), w = Math.max(8, Math.round(ow * s)), h = Math.max(8, Math.round(oh * s));
  if (!GL) { const r = cpuRender(img, p, w, h, false); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } cv.getContext('2d').drawImage(r.after, 0, 0); return; }
  if (img === S.cur) syncMasks(img, p);
  renderWith(thumbPipe, img, p, w, h, 0, { scale: s, noRaster: img !== S.cur, sel: -1 });
  const px = applyCov(E.readFinal(thumbPipe), thumbPipe, img, 'checks');
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  const id = new ImageData(new Uint8ClampedArray(px.buffer), w, h);
  cv.getContext('2d').putImageData(id, 0, 0);
  state.lutKey = ''; if (j.kind === 'look') lookThumbDone(j.look); else { inviteThumbs(); if (img === S.cur) refreshTemplateTiles(); }
}

// ---- scopes -------------------------------------------------------------------------------
const scopeC = $('#scope-c'), scopeX = scopeC.getContext('2d');
let scopeData = null;
// does anything visible need the scope live right now: the histogram, a slider's drag histogram, a picker readout
const shown = e => !!(e && e.offsetWidth && e.offsetHeight && !e.closest('[hidden]'));
const scopeLive = () => { const inv = $('#invite'); if (inv && !inv.hidden) return false;
  return shown($('#scope')) || shown($('#curve')) || !!document.querySelector('.sl.drag .shist') || !!S.touch || S.tool === 'pick' || S.tool === 'wb'; };
function scopeFresh() { if (scopeDirty && S.cur && (!GL || mainPipe.fin)) { updateScope(); scopeDirty = false; } return scopeData; }
// when the histogram or the curve comes into view, bring it up to date
if (window.IntersectionObserver) { const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) schedule(); }); requestAnimationFrame(() => ['#scope', '#curve'].forEach(q => { const e = $(q); if (e) io.observe(e); })); }
function updateScope() {
  let d;
  if (GL) { if (!mainPipe.fin) return; d = E.readSmall(mainPipe); } else d = small2D();
  if (!d) return; scopeData = d;
  const { px, w, h } = d, W = scopeC.width, H = scopeC.height;
  scopeX.globalCompositeOperation = 'source-over'; scopeX.fillStyle = '#0a0a0a'; scopeX.fillRect(0, 0, W, H);
  scopeX.strokeStyle = '#1e1e1e'; scopeX.lineWidth = 1; scopeX.beginPath(); for (let i = 1; i < 4; i++) { scopeX.moveTo(Math.round(W * i / 4) + .5, 0); scopeX.lineTo(Math.round(W * i / 4) + .5, H); } scopeX.stroke();
  const hr = new Uint32Array(256), hg = new Uint32Array(256), hb = new Uint32Array(256), hl = new Uint32Array(256); let cl = 0, chh = 0, n = 0;
  for (let i = 0; i < px.length; i += 4) { const r = px[i], g = px[i + 1], b = px[i + 2]; hr[r]++; hg[g]++; hb[b]++; hl[(r * 54 + g * 183 + b * 19) >> 8]++; n++; if (r >= 254 || g >= 254 || b >= 254) chh++; if (r <= 1 && g <= 1 && b <= 1) cl++; }
  for (let i = 0; i < 256; i++) lumHist[i] = hl[i];
  $('#clip-l').classList.toggle('hot', cl / n > 0.002); $('#clip-h').classList.toggle('hot', chh / n > 0.002); { const c = S.clip === true ? 3 : S.clip || 0; $('#clip-l').classList.toggle('on', !!(c & 2)); $('#clip-h').classList.toggle('on', !!(c & 1)); }
  if (S.scope === 'hist') {
    let mx = 1; for (let i = 2; i < 254; i++) mx = Math.max(mx, hr[i], hg[i], hb[i]); mx *= 1.08;
    scopeX.globalCompositeOperation = 'lighter';
    const drawH = (hh, col) => { scopeX.fillStyle = col; scopeX.beginPath(); scopeX.moveTo(0, H); for (let i = 0; i < 256; i++) scopeX.lineTo(i / 255 * W, H - Math.min(1, Math.sqrt(hh[i] / mx)) * (H - 6)); scopeX.lineTo(W, H); scopeX.fill(); };
    drawH(hr, 'rgb(128,52,48)'); drawH(hg, 'rgb(46,110,58)'); drawH(hb, 'rgb(50,70,138)');
    scopeX.globalCompositeOperation = 'source-over'; scopeX.strokeStyle = 'rgba(255,255,255,.55)'; scopeX.lineWidth = 1.5; scopeX.beginPath();
    for (let i = 0; i < 256; i++) { const y = H - Math.min(1, Math.sqrt(hl[i] / mx)) * (H - 6); i ? scopeX.lineTo(i / 255 * W, y) : scopeX.moveTo(0, y); } scopeX.stroke();
  } else {
    const WW = 300, HH = 112; if (!updateScope.id) { updateScope.id = new ImageData(WW, HH); updateScope.acc = new Uint16Array(WW * HH * 3); updateScope.cv = document.createElement('canvas'); updateScope.cv.width = WW; updateScope.cv.height = HH; }
    const acc = updateScope.acc, id = updateScope.id; acc.fill(0);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, cx = (x * WW / w) | 0;
      for (let c = 0; c < 3; c++) { const yy = HH - 1 - ((px[i + c] * (HH - 1) / 255) | 0); acc[(yy * WW + cx) * 3 + c]++; } }
    const k = 255 / Math.max(6, h * 0.11);
    for (let i = 0; i < WW * HH; i++) { id.data[i * 4] = Math.min(255, 12 + acc[i * 3] * k); id.data[i * 4 + 1] = Math.min(255, 12 + acc[i * 3 + 1] * k); id.data[i * 4 + 2] = Math.min(255, 12 + acc[i * 3 + 2] * k); id.data[i * 4 + 3] = 255; }
    updateScope.cv.getContext('2d').putImageData(id, 0, 0); scopeX.imageSmoothingEnabled = true; scopeX.drawImage(updateScope.cv, 0, 0, W, H);
    scopeX.strokeStyle = 'rgba(255,255,255,.12)'; scopeX.beginPath(); for (const v of [0.25, 0.5, 0.75]) { scopeX.moveTo(0, Math.round(H * v) + .5); scopeX.lineTo(W, Math.round(H * v) + .5); } scopeX.stroke();
  }
  if (typeof drawCurve === 'function') drawCurve();
}
// RGB under the pointer, from the scope's downsampled frame
function readoutAt(u, v) {
  const sp = $('#scope-rd').querySelectorAll('b');
  if (u != null) scopeFresh();
  if (!scopeData || u == null || u < 0 || u > 1 || v < 0 || v > 1) { sp.forEach(b => b.textContent = '--'); readoutExtra(null); return null; }
  const { px, w, h } = scopeData, i = (clamp(Math.floor(v * h), 0, h - 1) * w + clamp(Math.floor(u * w), 0, w - 1)) * 4;
  sp[0].textContent = (px[i] / 2.55).toFixed(0); sp[1].textContent = (px[i + 1] / 2.55).toFixed(0); sp[2].textContent = (px[i + 2] / 2.55).toFixed(0); readoutExtra(px[i], px[i + 1], px[i + 2]);
  return [px[i], px[i + 1], px[i + 2]];
}

// ---- hint line ------------------------------------------------------------------------------
// one first hint for every way a photo arrives: single open, multi-import, the end of the intro
function openedHint(delay) { setTimeout(() => { if (appEl.dataset.mode === 'simple') { hint(store.get('nudged', false) ? null : 'Swipe for looks', 2600); nudgeStrip(); } else hint('Drag any slider. Fix it with Auto.', 3600); }, delay || 0); }
export function hint(msg, ms) { const h = $('#hint'); if (!msg) { h.hidden = true; return; } h.textContent = msg; h.hidden = false; h.style.opacity = 1; clearTimeout(hint.t); if (ms) hint.t = setTimeout(() => { h.style.opacity = 0; setTimeout(() => { h.hidden = true; }, 300); }, ms); }

// ---- intro: the before/after wipe sweeps once ---------------------------------------------------
export function startIntro() { S.intro = { t0: 0 }; S.splitOn = true; S.split = 1; $('#b-split').classList.add('on'); syncCta(); schedule(); }
function stepIntro(ts) {
  const I = S.intro; if (!I.t0) I.t0 = ts; const t = (ts - I.t0) / 1000;
  const ease = x => x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  if (state.reduceMotion) { S.split = 0.5; if (t > 4) endIntro(); return true; }
  if (S.cur && S.cur.upgrading && t < 12) { I.t0 = ts; S.split = 1; return true; }   // hold on the raw until the full-size render is in
  if (t < 1.3) S.split = 1; else if (t < 4.7) S.split = lerp(1, 0, ease((t - 1.3) / 3.4)); else { endIntro(); return false; }
  return true;
}
function endIntro() { if (!S.intro) return; S.intro = null; S.splitOn = false; $('#b-split').classList.remove('on'); syncCta(); openedHint(0); schedule(); }
bindPhotos({ toast, busy, svgSizeDialog, syncLibButton, libVisible, renderLibrary, libTrimOpen, renderStrip, setMobileTab, closeLibrary, libUnload, renderHistory, renderSnaps, openedHint, endIntro, syncCullBadge, ghostArm, lightUp, setTool, attachPhotoLooks, showAsk, hideInvite });
// compare a super-resolution with its base shot (enlarged by bicubic) in the split view, the current edit on both
function compareBase(on) {
  const now = !!(S.cmpSnap && S.cmpSnap.base && S.splitOn); if (on == null) on = !now;
  if (!on) { if (S.cmpSnap && S.cmpSnap.base) { S.cmpSnap = null; state.snapKey = ''; if (S.splitOn) setSplit(false); } }
  else if (S.cur && S.cur.lib && S.cur.lib.base && GL) { S.cmpSnap = { base: true, seq: ++snapSeq }; state.snapKey = ''; if (!S.splitOn) setSplit(true); }
  renderSnaps(); invalidate(0);
}
// asks the size to open an SVG at, as its long edge in px; resolves 0 if the dialog is closed
async function svgSizeDialog(f) {
  const d = await svgDoc(f), max = svgMax(), def = Math.max(...svgSize(d));
  return new Promise(res => {
    let done = false; const fin = v => { if (done) return; done = true; mo.disconnect(); res(v); };
    const b = el('div'), inp = el('input', 'tin'); inp.type = 'number'; inp.min = 16; inp.max = max; inp.step = 1; inp.value = def; inp.id = 'svg-long'; inp.setAttribute('aria-label', 'Long edge in pixels');
    const val = () => Math.max(16, Math.min(max, Math.round(+inp.value || def))), sz = el('p', 'note num');
    const upd = () => { const [w, h] = svgSize(d, val()); sz.textContent = w + ' × ' + h + ' px'; };
    const ch = el('div', 'lchips'); [1000, 2000, 4000, 6000, 8000].filter(v => v <= max).forEach(v => { const c = el('button', 'lchip', v + ' px'); c.type = 'button'; c.onclick = () => { inp.value = v; upd(); }; ch.appendChild(c); });
    b.append(el('p', 'note', 'A vector picture has no pixels of its own. Choose the size to draw it at, as its long edge: it stays sharp up to that size, and exports at it.'), ch, inp, sz);
    const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Open'); go.type = 'button'; go.id = 'svg-go';
    const ok = () => { const v = val(); fin(v); closeDialog(); };
    go.onclick = ok; ft.appendChild(go); inp.oninput = upd; inp.onkeydown = e => { if (e.key === 'Enter') ok(); }; upd();
    const dl = openDialog('Open ' + (f.name || 'the SVG') + ' at', b, ft); inp.focus(); inp.select();
    const mo = new MutationObserver(() => { if (!dl.isConnected) fin(0); }); mo.observe(appEl, { childList: true });
  });
}
// ---- panels (js/ui/panels.js), tabs and layout (js/ui/layout.js) ----------------------------------------------------
bindPanels({ toast, busy, hint, compareSnap, compareBase, openReference, suggestPresetName });
bindSimple({ endIntro, lookCanvas, hint, blurBackground, autoLevel, setSplit, layout, syncCta, syncFolders, toast });
// ============================================================================
// Image layers: pictures over the photo with blend modes, opacity, placement and a mask (see js/layers.js). The
// originals are kept in the library's blob store; the recipe holds only their keys, so undo, snapshots and the library
// carry layers like any other setting.
// ============================================================================
const LAYER_MAX = Math.min(SRC_MAX, 3072);   // a layer's working size (long edge); kept smaller than a photo to spare GPU memory
const layerTexes = new Map();   // blob key -> { src: {tex, w, h}, t } once decoded, { loading } meanwhile, { missing } if it is gone
bindLayersPanel({ toast, busy, pickFile, hint, setRightTab, setMobileTab, rtabIs, layerSource, layerTexes, trimLayerTex });
// vector layers (text, shapes): drawn at the resolution they cover in the working copy (twice it, so zooming in past
// 100% stays sharp), and drawn again at an export's size by sharpLayersAt
const vecTexes = new Map();   // vecKey + size -> { src: {tex, w, h}, t }
const VEC_KEEP = 16;
function vecMax() { return Math.min(E.maxTex || 4096, 4096); }
function vecTexAt(L, ppu, maxPx, cache) {
  const [w, h] = VL.texSize(L, ppu, maxPx, !cache), key = VL.vecKey(L) + '@' + w + 'x' + h;
  if (cache) { const e = vecTexes.get(key); if (e) { e.t = performance.now(); return e.src; } }
  let src; try { src = E.sourceFrom(VL.draw(L, w, h), w, h); } catch (e) { console.warn('vector layer', e); return null; }
  if (!cache) return src;
  vecTexes.set(key, { src, t: performance.now() });
  if (vecTexes.size > VEC_KEEP) { const old = [...vecTexes].sort((a, b) => a[1].t - b[1].t); for (const [k, e] of old.slice(0, vecTexes.size - VEC_KEEP)) { E.freeTex(e.src.tex); vecTexes.delete(k); } }
  return src;
}
function dropVecTexes() { for (const e of vecTexes.values()) E.freeTex(e.src.tex); vecTexes.clear(); }
if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', () => { if (!GL) return; VL.clearMetrics(); dropVecTexes(); if (S.cur && S.cur.P.layers.some(VL.isVec)) { invalidate(0); queueThumb(S.cur); syncAll(); } });
function layerTex(L, img) {
  if (VL.isVec(L)) { if (!GL) return null; const I = img || S.cur; return I ? vecTexAt(L, I.h * 2, vecMax(), true) : null; }
  const e = layerTexes.get(L.src); if (e && e.src) { e.t = performance.now(); return e.src; } if (!e) loadLayer(L.src); return null; }
function loadLayer(key) {
  const had = layerTexes.get(key); if (had) return had.loading || Promise.resolve();
  const ent = {}; layerTexes.set(key, ent);
  ent.loading = (async () => {
    try { const blob = await dbGet('blobs', key); if (!blob) ent.missing = true; else ent.src = await layerSource(blob); }
    catch (e) { console.warn('layer', e); ent.missing = true; }
    ent.loading = null;
    if (ent.src) { ent.t = performance.now(); trimLayerTex(); invalidate(0); if (S.cur) queueThumb(S.cur); syncAll(); }
  })();
  return ent.loading;
}
// long: the long edge to decode at, LAYER_MAX unless an export asks for an SVG layer larger (sharpLayersAt); an SVG keeps its transparency
async function layerSource(blob, long) {
  if (!GL) throw new Error('needs WebGL2');
  const lim = long || LAYER_MAX, svg = await isSvgFile(blob);
  const dec = await decodeOriginal(blob, lim, svg ? { alpha: true, svgLong: lim } : null), fsrc = sourceOfDecoded(dec, lim);
  if (fsrc) { if (dec.bmp && dec.bmp.close) dec.bmp.close(); return fsrc.src; }
  const bmp = dec.bmp; let w = bmp.width, h = bmp.height, src = bmp;
  if (Math.max(w, h) > lim) { src = smallCanvas(bmp, w, h, lim); w = src.width; h = src.height; }
  const t = E.sourceFrom(src, w, h); if (bmp.close) bmp.close(); return t;
}
// at most eight decoded layers stay on the GPU; the least recently drawn that the open photo does not use go first
function trimLayerTex() {
  const used = new Set(S.cur ? S.cur.P.layers.map(l => l.src) : []), ready = [...layerTexes].filter(([k, e]) => e.src && !used.has(k)).sort((a, b) => a[1].t - b[1].t);
  let n = [...layerTexes.values()].filter(e => e.src).length;
  for (const [k, e] of ready) { if (n <= 8) break; E.freeTex(e.src.tex); layerTexes.delete(k); n--; }
}
// An export draws each SVG layer again at the size it covers there (layers otherwise stop at LAYER_MAX), so a logo or
// watermark stays sharp. s: output px per working-copy px. Gives blob key -> texture, for renderWith's o.layerTex.
// Vector layers are drawn again too, at the export's own resolution. Gives layer -> texture, all to be freed after.
async function sharpLayersAt(img, p, s) {
  const want = new Map(), out = new Map(); if (!GL) return out;
  for (const L of p.layers || []) {
    if (!L.on || L.opacity <= 0) continue;
    if (VL.isVec(L)) { await VL.fontsReady(L); const t = vecTexAt(L, img.h * s, svgMax(), false); if (t) out.set(L, t); continue; }
    const e = layerTexes.get(L.src); if (!e || !e.src) continue;
    const px = Math.ceil(Math.max(...VL.size(L, img.w / img.h)) * img.h * s);
    if (px > Math.max(e.src.w, e.src.h) * 1.05) want.set(L.src, Math.max(want.get(L.src) || 0, Math.min(svgMax(), px)));
  }
  for (const [key, px] of want) {
    try { const blob = await dbGet('blobs', key); if (blob && await isSvgFile(blob)) { const t = await layerSource(blob, px); for (const L of p.layers) if (L.src === key && !out.has(L)) out.set(L, t); } } catch (e) { console.warn('svg layer', e); }
  }
  return out;
}
async function layersReady(p) { await Promise.all((p.layers || []).filter(l => l.on).map(l => { if (VL.isVec(l)) return VL.fontsReady(l); layerTex(l); const e = layerTexes.get(l.src); return e && e.loading; })); }

// ---- keyboard ----------------------------------------------------------------------------------------------------
// ---- side panels: hide either one, or both with Tab (Shift Tab also hides the filmstrip) ----
function setPanels(l, r, strip) {
  const c = appEl.classList; c.toggle('hide-l', !!l); c.toggle('hide-r', !!r); if (strip !== undefined) c.toggle('hide-strip', !!strip);
  try { store.set('panels', [!!l, !!r, c.contains('hide-strip')]); } catch (e) {}
  const bl = $('#b-pl'), br = $('#b-pr'); if (bl) bl.dataset.tip = (l ? 'Show' : 'Hide') + ' left panel'; if (br) br.dataset.tip = (r ? 'Show' : 'Hide') + ' right panel';
  requestAnimationFrame(() => { try { window.dispatchEvent(new Event('resize')); invalidate(1); schedule(); } catch (e) {} });
}
function togglePanels(withStrip) { const c = appEl.classList, any = !c.contains('hide-l') || !c.contains('hide-r') || (withStrip && !c.contains('hide-strip')); setPanels(any, any, withStrip ? any : undefined); }
$('#b-pl').onclick = () => setPanels(!appEl.classList.contains('hide-l'), appEl.classList.contains('hide-r'));
$('#b-pr').onclick = () => setPanels(appEl.classList.contains('hide-l'), !appEl.classList.contains('hide-r'));
{ let p = null; try { p = store.get('panels', null); } catch (e) {} if (Array.isArray(p)) setPanels(p[0], p[1], p[2]); }
let spaceDown = false, spaceAt = 0, spacePrev = false, hDown = 0, hPanned = false;   // spaceDown now means: H is held for panning
function hPanNote() { if (hDown) hPanned = true; }
function hHeld() { return !!hDown; }
export function setSplit(on) { endIntro(); S.splitOn = on; if (on) S.split = 0.5; $('#b-split').classList.toggle('on', on); if (!on && S.cmpSnap) { S.cmpSnap = null; state.snapKey = ''; renderSnaps(); } schedule(); }
export function setBefore(on) { if (S.before === on) return; endIntro(); S.before = on; $('#b-before').classList.toggle('on', on);
  if (!state.reduceMotion && S.cur) { const r = viewRect(); if (on) wipeStart(r[0] + r[2] * 0.5, r[1] + r[3] * 0.5); else wipeEnd(); } schedule(); }
export function setClip(on) { S.clip = on === true ? 3 : on || 0; $('#b-clip').classList.toggle('on', !!S.clip); schedule(); if (S.scopeDirty !== undefined) S.scopeDirty = true; }
window.addEventListener('keydown', e => {
  const t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  const mod = e.metaKey || e.ctrlKey, k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (document.querySelector('.dlg')) { if (e.key === 'Escape') closeDialog(); return; }
  if (document.querySelector('#cmpv,#pal')) return;
  if (libVisible()) { if (!typing && !mod && !e.altKey && k === 'g' && S.cur) { e.preventDefault(); closeLibrary(); return; } if (!typing) libKey(e); return; }
  if (e.key === 'Escape' && $('#reward')) { dropReward(); return; }
  if (!typing && !mod && e.key === '/') { e.preventDefault(); toggleClaude(); return; }
  if (!typing && !mod && (e.key === 'k' || e.key === 'K') && appEl.dataset.mode === 'simple') { e.preventDefault(); toggleClaude(); return; }   // in Pro, K stays the brush (the Lightroom key)
  if (e.key === 'Escape' && (askShown() || !$('#cap').hidden)) { askDismiss(); cap(null); if (S.claudeOpen) toggleClaude(false); return; }   // Escape puts every Claude surface away
  if (e.key === 'Escape' && S.claudeOpen && S.sample && !typing) { toggleClaude(false); return; }
  if (mod && k === 'z') { if (typing) return; e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && k === 'y') { if (typing) return; e.preventDefault(); redo(); return; }
  if (mod && (k === '0' || k === '1') && !typing) { e.preventDefault(); k === '0' ? zoomFit() : zoom100(); return; }
  if (mod && e.shiftKey && k === 'c') { e.preventDefault(); copySettings(); return; }
  if (mod && e.shiftKey && k === 'v') { e.preventDefault(); pasteSettings(); return; }
  if (typing || mod || e.altKey) return;
  if (e.key === 'Tab') { if (appEl.dataset.mode === 'pro' && !isPhone()) { e.preventDefault(); togglePanels(e.shiftKey); } return; }
  // Space: a tap toggles before/after, a hold shows the original only while held
  if (k === ' ') { e.preventDefault(); if (!e.repeat && !spaceAt) { spaceAt = performance.now(); spacePrev = S.before; setBefore(!S.before); } return; }
  // H: hold and drag to pan (as the middle button does); a quick tap still flips histogram and waveform
  if (k === 'h' && !e.shiftKey) { e.preventDefault(); if (!e.repeat && !hDown) { hDown = performance.now(); hPanned = false; } return; }
  if (k === '\\') { e.preventDefault(); setBefore(true); return; }
  if (e.repeat) return;
  const map = { v: () => setTool('view'), r: () => setTool(S.tool === 'crop' ? 'view' : 'crop'), w: () => setTool(S.tool === 'wb' ? 'view' : 'wb'), k: () => setTool(S.tool === 'brush' ? 'view' : 'brush'),
    m: () => setTool(e.shiftKey ? 'radial' : 'linear'), y: () => setSplit(!S.splitOn), j: () => setClip(S.clip ? 0 : 3), o: () => { S.overlay = !S.overlay; syncAll(); invalidate(1); },
    z: () => S.zoom == null ? zoom100(hoverAt() ? hoverAt()[0] : null, hoverAt() ? hoverAt()[1] : null) : zoomFit(), a: runAuto, e: () => openExport(),
    '[': () => { S.brush.size = clamp(S.brush.size - 2, 1, 60); buildToolbar2(); syncAll(); schedule(); }, ']': () => { S.brush.size = clamp(S.brush.size + 2, 1, 60); buildToolbar2(); syncAll(); schedule(); },
    x: () => { S.brush.erase = !S.brush.erase; buildToolbar2(); syncAll(); schedule(); }, '?': openKeys, '/': openKeys,
    c: () => setCull(!S.cull), n: () => { if (S.cull) { S.cullAdvance = !S.cullAdvance; store.set('cullAdvance', S.cullAdvance); syncCullBadge(); } }, t: () => setTool(S.tool === 'target' ? 'view' : 'target'), b: () => setTool(S.tool === 'paint' ? 'view' : 'paint'), g: () => openLibrary(),
    Escape: () => { if (S.cull) setCull(false); else if (S.tool !== 'view') setTool('view'); else if (S.splitOn) setSplit(false); },
    Enter: () => { if (S.tool === 'crop') setTool('view'); },
    ArrowLeft: () => stepPhoto(-1), ArrowRight: () => stepPhoto(1)
  };
  // culling in Develop, as in the library: 0-5 stars, P pick, X reject (brush erase while painting), U unflag, 6-9 colour labels
  if (S.cur && S.cur.lib && !(k === 'x' && S.tool === 'brush')) {
    const meta = { '0': m => { m.rating = 0; }, '1': m => { m.rating = 1; }, '2': m => { m.rating = 2; }, '3': m => { m.rating = 3; }, '4': m => { m.rating = 4; }, '5': m => { m.rating = 5; },
      p: m => { m.flag = 1; }, x: m => { m.flag = -1; }, u: m => { m.flag = 0; }, '6': m => { m.label = m.label === 'red' ? '' : 'red'; }, '7': m => { m.label = m.label === 'amber' ? '' : 'amber'; }, '8': m => { m.label = m.label === 'green' ? '' : 'green'; }, '9': m => { m.label = m.label === 'blue' ? '' : 'blue'; } };
    if (meta[k]) { e.preventDefault(); rateCur(meta[k], k); return; }
  }
  if (map[k]) { e.preventDefault(); map[k](); }
});
window.addEventListener('keyup', e => {
  if (e.key === ' ' && spaceAt) { const held = performance.now() - spaceAt; spaceAt = 0; if (held >= 300) setBefore(spacePrev); }
  if ((e.key === 'h' || e.key === 'H') && hDown) { const t = performance.now() - hDown; hDown = 0; spaceDown = false; if (!hPanned && t < 300) setScope(S.scope === 'hist' ? 'wave' : 'hist'); }
  if (e.key === '\\') setBefore(false); });
window.addEventListener('blur', () => { spaceDown = false; hDown = 0; if (spaceAt) { spaceAt = 0; setBefore(spacePrev); } setBefore(false); });
function stepPhoto(d) { const L = stripList(), i = L.indexOf(S.cur), j = i + d; if (i >= 0 && j >= 0 && j < L.length) openImg(L[j]); }
function rateCur(fn, k) {
  const img = S.cur; fn(img.lib); libSave(img); if (libVisible()) libTile(img);
  const m = img.lib, txt = /[0-5]/.test(k) ? (m.rating ? '\u2605'.repeat(m.rating) : 'No stars') : k === 'p' ? 'Pick' : k === 'x' ? 'Rejected' : k === 'u' ? 'Unflagged' : (m.label ? m.label[0].toUpperCase() + m.label.slice(1) + ' label' : 'No label');
  cullFlash(txt); syncCullBadge();
  if (S.cullAdvance && (/[1-5]/.test(k) || k === 'p' || k === 'x')) setTimeout(() => stepPhoto(1), 260);
}
export function setScope(m) { S.scope = m; $('#scope-mode').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.m === m)); scopeDirty = true; schedule(); }
// ============================================================================
// Claude where a human editor would want a second pair of eyes, and the
// classical machinery under it that works without Claude:
//  - growRegion: edge-aware selection grown from seed points (geodesic
//    distance in OKLab, guided-filter edges). Claude supplies the seeds from a
//    small rendition ("the red car"), or you tap the object yourself.
//  - lookTransfer: the grade of a reference photo, measured statistically and
//    written into the recipe (curve, grading wheels, colour mixer, grain).
//  - critique cards, culling, alt text and captions, preset names.
// Every call: an explicit tap, said on screen when an image goes, no retries.
// ============================================================================
const CL = { cool: 0, busy: false };
const claudeOK = () => !!S.sample;
export function syncClaudeUI() { document.querySelectorAll('[data-claude]').forEach(e => { e.hidden = !S.sample; });
  const b = $('#b-claude'); if (b) { b.querySelector('span').textContent = S.sample ? 'Claude' : 'Fix it'; b.title = S.sample ? 'Claude: fix it, versions, ideas, or ask (/)' : 'Fix it: an automatic edit worked out here, without Claude'; b.setAttribute('aria-label', S.sample ? 'Claude' : 'Fix it (automatic, without Claude)'); } }
const CL_ERR = {
  rate_limited: 'Claude is busy for this view. Give it a moment, then try again.',
  refused: 'Claude would not do that one.',
  prompt_too_large: 'That was too much to send in one go.',
  image_rejected: 'That image could not be sent.',
  images_unavailable: 'This view cannot send images to Claude.',
  invalid_json: 'Claude’s answer was not usable. Try again.',
  session_expired: 'Your Claude session has expired. Reload to sign in again.',
  empty_completion: 'Claude sent an empty answer. Try again.',
  upstream_error: 'Claude is not answering right now. Try again in a moment.'
};
// one guarded call: limits check for images, a cool-down after rate limits, absence handled once
async function claudeJSON(prompt, o) {
  o = o || {}; if (!S.sample) throw { code: 'not_granted' };
  if (Date.now() < CL.cool) throw { code: 'rate_limited', soft: true };
  const sample = S.sample, opts = { signal: o.signal };
  if (o.tier) opts.modelTier = o.tier;
  if (o.images) {
    let lim = null; try { lim = await sample.limits(); } catch (e) {}
    if (!lim || !lim.images) throw { code: 'images_unavailable' };
    const n = Math.max(1, lim.images.maxCount || 1); opts.images = Array.isArray(o.images) ? o.images.slice(0, n) : o.images;
  }
  if (o.onText) opts.onText = o.onText;
  try { return await sample.json(prompt, opts); }
  catch (e) {
    const code = e && e.code;
    if (['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'].includes(code)) { S.sample = null; showAsk(false); syncClaudeUI(); toast('Claude is not available here. Everything else still works.', 3400); }
    if (code === 'rate_limited') CL.cool = Date.now() + 20000;
    throw e;
  }
}
const clMsg = e => (e && e.code === 'cancelled') ? 'Stopped.' : (CL_ERR[e && e.code] || CL_ERR.upstream_error);
// handed over after lookCanvas and clMsg are declared (a const cannot be handed over before its line)
bindVibe({ toast, pickFile, openDialog, closeDialog, buildCells, layoutStrip, registerClaudeLooks, lookCanvas, lookTransfer, statsOfBlob, zoneStats, claudeJSON, clMsg });
const sendNote = long => 'A ' + long + ' px copy of this photo is sent to Claude. The original stays on this device.';
const P1000 = v => clamp(Number(v) / 1000, 0, 1);

// ---- edge-aware region growing ---------------------------------------------------------------------
function sourcePixels(img, long) {
  const s = long / Math.max(img.w, img.h), w = Math.max(16, Math.round(img.w * s)), h = Math.max(16, Math.round(img.h * s));
  if (GL && img.src) return { px: E.readSource(img.src, w, h), w, h };
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img.bitmap, 0, 0, w, h);
  return { px: x.getImageData(0, 0, w, h).data, w, h };
}
// output uv (what you see) -> source uv (what the mask grid covers)
function outToSrc(u, v) { const M = geoMatrix(S.cur, state.P.geo); const s = m3ap(M, u, v); return [clamp(s[0], 0, 1), clamp(s[1], 0, 1)]; }
function geodesic(cost, w, h, seeds, block) {
  // Dijkstra with an indexed binary heap (decrease-key), so the heap never holds more than one entry per pixel
  const n = w * h, D = new Float32Array(n).fill(1e9), H = new Int32Array(n), pos = new Int32Array(n).fill(-1); let hn = 0;
  const sw = (a, b) => { const t = H[a]; H[a] = H[b]; H[b] = t; pos[H[a]] = a; pos[H[b]] = b; };
  const up = k => { while (k > 0) { const p = (k - 1) >> 1; if (D[H[p]] <= D[H[k]]) break; sw(p, k); k = p; } };
  const down = k => { for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < hn && D[H[l]] < D[H[m]]) m = l; if (r < hn && D[H[r]] < D[H[m]]) m = r; if (m === k) break; sw(m, k); k = m; } };
  const set = (i, d) => { D[i] = d; if (pos[i] < 0) { H[hn] = i; pos[i] = hn; up(hn++); } else up(pos[i]); };
  for (const i of seeds) if (i >= 0 && i < n && !(block && block[i]) && D[i] > 0) set(i, 0);
  while (hn > 0) {
    const i = H[0]; hn--; pos[i] = -2; if (hn > 0) { H[0] = H[hn]; pos[H[0]] = 0; down(0); }
    const d = D[i], x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i + w < n ? i + w : -1]) {
      if (j < 0 || pos[j] === -2 || (block && block[j])) continue; const nd = d + 0.5 * (cost[i] + cost[j]); if (nd < D[j]) set(j, nd);
    }
  }
  return D;
}
// fg / bg: [[u,v]] source uv; boxes: [[u0,v0,u1,v1]] source uv. Returns {q (soft 0..1 grid), Df, w, h, cover}
function growRegion(img, fg, bg, boxes) {
  const { px, w, h } = sourcePixels(img, 420), n = w * h;
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n), Y = new Float32Array(n);
  for (let i = 0; i < n; i++) { const r = toLin(px[i * 4] / 255), g = toLin(px[i * 4 + 1] / 255), b = toLin(px[i * 4 + 2] / 255), o = oklab(r, g, b); L[i] = o[0]; A[i] = o[1] * 1.6; B[i] = o[2] * 1.6; Y[i] = px[i * 4 + 1] / 255; }
  // a local edge strength per pixel: big colour steps are expensive to cross
  const cost = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, r = x < w - 1 ? i + 1 : i, d = y < h - 1 ? i + w : i;
    const g1 = Math.hypot(L[r] - L[i], A[r] - A[i], B[r] - B[i]), g2 = Math.hypot(L[d] - L[i], A[d] - A[i], B[d] - B[i]), g = Math.max(g1, g2);
    cost[i] = 0.004 + g * 1.2 + g * g * 60;
  }
  const idx = ([u, v]) => clamp(Math.round(v * (h - 1)), 0, h - 1) * w + clamp(Math.round(u * (w - 1)), 0, w - 1);
  let block = null;
  const fgS = fg.map(idx), bgS = bg.map(idx);
  if (boxes && boxes.length) {
    // everything well outside the boxes is background; the ring just outside them seeds it
    block = new Uint8Array(n).fill(1);
    for (const [u0, v0, u1, v1] of boxes) { const mx = (u1 - u0) * 0.06 + 0.01, my = (v1 - v0) * 0.06 + 0.01, x0 = clamp(Math.floor((u0 - mx) * w), 0, w - 1), x1 = clamp(Math.ceil((u1 + mx) * w), 0, w - 1), y0 = clamp(Math.floor((v0 - my) * h), 0, h - 1), y1 = clamp(Math.ceil((v1 + my) * h), 0, h - 1);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) block[y * w + x] = 0;
      for (const [cu, cv] of [[(u0 + u1) / 2, (v0 + v1) / 2], [u0 + (u1 - u0) * 0.35, (v0 + v1) / 2], [u0 + (u1 - u0) * 0.65, (v0 + v1) / 2], [(u0 + u1) / 2, v0 + (v1 - v0) * 0.35], [(u0 + u1) / 2, v0 + (v1 - v0) * 0.65]]) if (!fg.length) fgS.push(idx([cu, cv])); }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (block[i]) continue; const edge = (x > 0 && block[i - 1]) || (x < w - 1 && block[i + 1]) || (y > 0 && block[i - w]) || (y < h - 1 && block[i + w]) || x === 0 || y === 0 || x === w - 1 || y === h - 1; if (edge) bgS.push(i); }
  }
  if (!bgS.length) { // no background hint: the frame's border, away from the seeds
    const far = i => fg.every(([u, v]) => Math.hypot((i % w) / w - u, Math.floor(i / w) / h - v) > 0.18);
    for (let x = 0; x < w; x += 3) { if (far(x)) bgS.push(x); if (far((h - 1) * w + x)) bgS.push((h - 1) * w + x); }
    for (let y = 0; y < h; y += 3) { if (far(y * w)) bgS.push(y * w); if (far(y * w + w - 1)) bgS.push(y * w + w - 1); }
  }
  const Df = geodesic(cost, w, h, fgS, block), Db = geodesic(cost, w, h, bgS, null);
  const g = new Float32Array(n); let cov = 0;
  for (let i = 0; i < n; i++) { const a = Df[i], b = Db[i]; const p = (block && block[i]) ? 0 : b / (a + b + 1e-6); g[i] = clamp((p - 0.42) / 0.16, 0, 1); }
  const hard = new Uint8Array(n); for (let i = 0; i < n; i++) hard[i] = g[i] > 0.5 ? 1 : 0;
  keepLargest(hard, w, h); for (let i = 0; i < n; i++) if (!hard[i]) g[i] *= 0.15;
  const q = finishMask(Y, g, w, h, { feather: 8 });
  for (let i = 0; i < n; i++) cov += q[i];
  let mx = 0; for (let i = 0; i < n; i++) if (q[i] > 0.5 && Df[i] < 1e8 && Df[i] > mx) mx = Df[i];
  return { q, Df, w, h, cover: cov / n, maxD: mx || 1 };
}
// show it growing out from the seeds, then settle; the mask is a brush mask so it can be refined by hand
function placeGrown(r, name, adj) {
  if (state.P.masks.length >= MAXM) { toast('A photo can carry ' + MAXM + ' masks. Delete one to add another.'); return null; }
  const m = newMask('brush', { name: String(name || 'Selection').slice(0, 40), raster: new Uint8Array(MASK_RES * MASK_RES) }); m.grown = true;
  if (adj) Object.assign(m.adj, adj);
  state.P.masks.push(m); const ix = state.P.masks.length - 1; S.sel = ix; S.overlay = true; syncAll();
  const frames = state.reduceMotion ? [1] : [0.12, 0.26, 0.42, 0.6, 0.8, 1], q = r.q, D = r.Df, tmp = new Float32Array(q.length);
  return new Promise(res => {
    let k = 0; const step = () => {
      const t = frames[k], lim = r.maxD * t * 1.02, soft = r.maxD * 0.08;
      for (let i = 0; i < q.length; i++) tmp[i] = t >= 1 ? q[i] : q[i] * clamp((lim - D[i]) / soft + 1, 0, 1);
      m.raster = upsampleMask(tmp, r.w, r.h); state.uploaded[ix] = null; invalidate(1); S.glowSel = null; S.sel = ix; S.glow = { t0: 0, ms: 520 };   // the selection grows as a glowing edge
      if (++k < frames.length) setTimeout(step, 70); else { if (GL && typeof refineRaster === 'function') { m.raster = refineRaster(S.cur, m.raster); m.base = m.raster; m.refined = true; m.edgeShift = 0; m.edgeFeather = 0; state.uploaded[ix] = null; invalidate(1); } commit('Select: ' + m.name); res(m); }
    };
    step();
  });
}
// tap an object (no Claude): one seed where you tap, the border as background
function objectAt(u, v) {
  if (!GL) return; const s = outToSrc(u, v), r = growRegion(S.cur, [s], [], null);
  if (r.cover < 0.004 || r.cover > 0.92) { toast('Could not find a clear object there. Try the middle of it.'); return; }
  placeGrown(r, 'Object').then(() => toast('Selected ' + Math.round(r.cover * 100) + '% of the frame. Paint or erase to refine it.', 2800));
  setTool('view');
}
// select by description: Claude looks at a 512 px rendition and returns boxes and points on it
async function selectByDescription(desc, ui) {
  desc = String(desc || '').trim().slice(0, 120); if (!desc || !S.cur || !GL) return null;
  const say = t => { if (ui) ui(t); };
  say('Looking for ' + desc + '…  ' + sendNote(512));
  let data; const [ow, oh] = outSize(S.cur, state.P.geo);
  try {
    const blob = await renditionBlob(512);
    data = await claudeJSON('You help a photo editor make a selection mask. The attached image is a ' + ow + ' x ' + oh + ' photo. Select: "' + desc + '".\n'
      + 'Reply with only JSON: {"found": true or false, "label": "two or three words naming what you selected", "boxes": [[x0, y0, x1, y1]], "inside": [[x, y]], "outside": [[x, y]], "polygon": [[x, y]]}. polygon is optional: an outline of the main instance, 6 to 24 points.\n'
      + 'Coordinates are 0..1000 across the width and down the height, origin top-left. boxes: a tight box around each instance (at most 4). inside: 3 to 8 points clearly on the thing, spread over its parts. outside: 2 to 6 points just beside it that are NOT part of it. If it is not in the photo, found is false and the lists are empty.', { images: blob });
  } catch (e) { say(clMsg(e)); return null; }
  if (!data || typeof data !== 'object' || data.found === false) { say('Claude did not find ' + desc + ' in this photo.'); return null; }
  const pts = a => (Array.isArray(a) ? a : []).filter(p => Array.isArray(p) && p.length >= 2 && p.every(v => Number.isFinite(Number(v)))).slice(0, 10).map(p => outToSrc(P1000(p[0]), P1000(p[1])));
  const boxes = (Array.isArray(data.boxes) ? data.boxes : []).filter(b => Array.isArray(b) && b.length >= 4 && b.every(v => Number.isFinite(Number(v)))).slice(0, 4).map(b => {
    const a = outToSrc(P1000(Math.min(b[0], b[2])), P1000(Math.min(b[1], b[3]))), c = outToSrc(P1000(Math.max(b[0], b[2])), P1000(Math.max(b[1], b[3])));
    return [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[0], c[0]), Math.max(a[1], c[1])]; }).filter(b => b[2] - b[0] > 0.004 && b[3] - b[1] > 0.004);
  const fg = pts(data.inside), bg = pts(data.outside);
  // an outline, when given: its box bounds the growth and points well inside it seed it
  const poly = (Array.isArray(data.polygon) ? data.polygon : []).filter(p => Array.isArray(p) && p.length >= 2 && p.every(v => Number.isFinite(Number(v)))).slice(0, 40).map(p => outToSrc(P1000(p[0]), P1000(p[1])));
  if (poly.length >= 3) {
    const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]), bx = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; if (bx[2] - bx[0] > 0.004 && bx[3] - bx[1] > 0.004 && boxes.length < 4) boxes.push(bx);
    const inside = (u, v) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > v) !== (yj > v) && u < (xj - xi) * (v - yi) / (yj - yi + 1e-9) + xi) c = !c; } return c; };
    for (let k = 0; k < 64 && fg.length < 12; k++) { const u = bx[0] + (bx[2] - bx[0]) * ((k % 8) + 0.5) / 8, v = bx[1] + (bx[3] - bx[1]) * (Math.floor(k / 8) + 0.5) / 8; if (inside(u, v) && [[0.02, 0], [-0.02, 0], [0, 0.02], [0, -0.02]].every(([du, dv]) => inside(u + du, v + dv))) fg.push([u, v]); }
  }
  if (!fg.length && !boxes.length) { say('Claude’s answer had no usable points.'); return null; }
  const r = growRegion(S.cur, fg, bg, boxes);
  if (r.cover < 0.002) { say('The selection came out empty. Try describing it differently.'); return null; }
  const label = typeof data.label === 'string' && data.label.trim() ? data.label.trim().slice(0, 32) : desc.slice(0, 32);
  const m = await placeGrown(r, label.charAt(0).toUpperCase() + label.slice(1));
  say('Selected ' + label + ' (' + Math.round(r.cover * 100) + '% of the frame). Its sliders are below; paint or erase to refine.');
  __last.select = { desc, label, cover: r.cover, boxes: boxes.length, inside: fg.length, outside: bg.length, polygon: poly.length, refined: !!m && !!m.refined };
  return m;
}

// ---- look from a reference photo --------------------------------------------------------------------
function zoneStats(px, w, h) {
  const n = w * h, Ls = new Float32Array(n), As = new Float32Array(n), Bs = new Float32Array(n), Ys = new Float32Array(n); let C = 0;
  for (let i = 0; i < n; i++) { const r = toLin(px[i * 4] / 255), g = toLin(px[i * 4 + 1] / 255), b = toLin(px[i * 4 + 2] / 255), o = oklab(r, g, b); Ls[i] = o[0]; As[i] = o[1]; Bs[i] = o[2]; C += Math.hypot(o[1], o[2]); Ys[i] = (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255; }
  const ys = Float32Array.from(Ys).sort(), pc = q => ys[Math.min(n - 1, Math.floor(q * n))];
  const ls = Float32Array.from(Ls).sort(), t1 = ls[Math.floor(n / 3)], t2 = ls[Math.floor(2 * n / 3)];
  const z = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < n; i++) { const k = Ls[i] < t1 ? 0 : Ls[i] < t2 ? 1 : 2; z[k][0] += As[i]; z[k][1] += Bs[i]; z[k][2]++; }
  const zones = z.map(v => [v[0] / Math.max(1, v[2]), v[1] / Math.max(1, v[2])]);
  // hue bands: mean hue and chroma of the clearly coloured pixels in each band
  const bands = HSL_HUES.map(() => ({ x: 0, y: 0, c: 0, n: 0 }));
  for (let i = 0; i < n; i++) { const c = Math.hypot(As[i], Bs[i]); if (c < 0.035) continue; const hd = (Math.atan2(Bs[i], As[i]) * 180 / Math.PI + 360) % 360, wts = bandWeights(hd); let bi = 0; for (let k = 1; k < 8; k++) if (wts[k] > wts[bi]) bi = k; const b = bands[bi]; b.x += As[i] / c; b.y += Bs[i] / c; b.c += c; b.n++; }
  // noise: residual against a 3x3 mean on flat areas
  let ns = 0, nn = 0; for (let y = 1; y < h - 1; y += 2) for (let x = 1; x < w - 1; x += 2) { const i = y * w + x; let m = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) m += Ys[i + dy * w + dx]; m /= 9; const gx = Math.abs(Ys[i + 1] - Ys[i - 1]) + Math.abs(Ys[i + w] - Ys[i - w]); if (gx < 0.05) { ns += Math.abs(Ys[i] - m); nn++; } }
  // vignette: corners against the centre
  let cc = 0, cn = 0, ce = 0, cen = 0; for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) { const dx = (x / w - 0.5) * 2, dy = (y / h - 0.5) * 2, r = Math.hypot(dx, dy); const v = Ys[y * w + x]; if (r > 1.15) { cc += v; cn++; } else if (r < 0.5) { ce += v; cen++; } }
  return { pct: [0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99].map(pc), zones, chroma: C / n, bands: bands.map(b => b.n > n * 0.015 ? { hue: (Math.atan2(b.y, b.x) * 180 / Math.PI + 360) % 360, c: b.c / b.n } : null), noise: nn ? ns / nn : 0, vig: cn && cen ? (cc / cn) / Math.max(0.02, ce / cen) : 1 };
}
async function statsOfBlob(blob, long) { const b = await createImageBitmap(blob), c = smallCanvas(b, b.width, b.height, long || 320), x = c.getContext('2d', { willReadFrequently: true }); if (b.close) b.close(); return { st: zoneStats(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height), canvas: c }; }
// turn the difference between two photos' statistics into a recipe (develop keys only)
function lookTransfer(ref, tgt) {
  const d = {}, k = 0.85, rp = ref.pct, tp = tgt.pct;
  // tone: map the photo's luminance percentiles onto the reference's
  const pts = [[0, clamp((rp[0] - tp[0]) * k, 0, 0.22)]];
  for (const j of [2, 3, 4]) { const x = clamp(tp[j], 0.06, 0.94), y = clamp(x + (rp[j] - tp[j]) * k, 0.03, 0.97); if (x - pts[pts.length - 1][0] > 0.08) pts.push([+x.toFixed(3), +y.toFixed(3)]); }
  pts.push([1, clamp(1 - (tp[6] - rp[6]) * k, 0.78, 1)]);
  for (let i = 1; i < pts.length; i++) pts[i][1] = Math.max(pts[i][1], pts[i - 1][1] + 0.02);
  d.curve = { rgb: pts.map(p => [+p[0].toFixed(3), +clamp(p[1], 0, 1).toFixed(3)]), r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] };
  // colour: per-zone shift in OKLab a/b becomes the three grading wheels
  const z = ['sh', 'mid', 'hi'], grade = { sh: [0, 0, 0], mid: [0, 0, 0], hi: [0, 0, 0], blend: 55, balance: 0 };
  z.forEach((zz, i) => { const da = ref.zones[i][0] - tgt.zones[i][0], db = ref.zones[i][1] - tgt.zones[i][1], m = Math.hypot(da, db); if (m < 0.002) return; grade[zz] = [Math.round((Math.atan2(db, da) * 180 / Math.PI + 360) % 360), Math.round(clamp(m / 0.085 * 100 * 1.25, 0, 60)), 0]; });
  d.grade = grade;
  // saturation, and full mono when the reference has no colour at all
  const ratio = ref.chroma / Math.max(0.004, tgt.chroma);
  d.saturation = ref.chroma < 0.012 ? -100 : Math.round(clamp((ratio - 1) * 70, -80, 45)); d.vibrance = 0;
  // colour mixer: where both photos have a band, bend its hue and saturation towards the reference
  d.hsl = HSL_HUES.map((_, i) => { const a = ref.bands[i], b = tgt.bands[i]; if (!a || !b || d.saturation === -100) return [0, 0, 0]; const dh = ((a.hue - b.hue + 540) % 360) - 180; return [Math.round(clamp(dh / 36 * 100 * 0.6, -45, 45)), Math.round(clamp((a.c / b.c / Math.max(0.3, ratio) - 1) * 50, -50, 40)), 0]; });
  d.grain = Math.round(clamp((ref.noise - tgt.noise - 0.004) / 0.018 * 55, 0, 60)); d.grainSize = 30; d.grainRough = 50;
  d.vignette = Math.round(clamp((ref.vig - tgt.vig) * 140, -45, 10));
  d.look = 'none'; d.lookAmt = 100;
  return d;
}
async function applyReference(file, ui) {
  const say = t => { if (ui) ui(t); };
  if (!S.cur || !S.cur.proxy && !S.cur.stats) return null;
  let ref; try { ref = await statsOfBlob(file, 360); } catch (e) { say('That file could not be read as a photo.'); return null; }
  const pr = S.cur.proxy; if (!pr) { say('Open the photo first.'); return null; }
  const tgt = zoneStats(pr.px, pr.w, pr.h), d = lookTransfer(ref.st, tgt);
  const base = {}; for (const k of DEVELOP_KEYS) base[k] = typeof DEF[k] === 'object' ? JSON.parse(JSON.stringify(DEF[k])) : DEF[k];
  cancelTweens(); const t = sanitizeRecipe(Object.assign(base, d), state.P); for (const k of DEVELOP_KEYS) state.P[k] = typeof t[k] === 'object' ? JSON.parse(JSON.stringify(t[k])) : t[k];
  syncAll(); invalidate(0); commit('Look from a reference'); shimmer();
  __last.reference = { recipe: d };
  return { recipe: d, refCanvas: ref.canvas, ref: ref.st };
}
// Claude names and describes the look (or a plain fallback name without Claude)
async function nameLook(refCanvas, d) {
  const fallback = () => { const warm = d.grade.mid[1] > 6 && (d.grade.mid[0] < 110 || d.grade.mid[0] > 320), cool = d.grade.mid[1] > 6 && d.grade.mid[0] > 160 && d.grade.mid[0] < 290, faded = d.curve.rgb[0][1] > 0.05; return { name: (d.saturation === -100 ? 'Mono' : warm ? 'Warm' : cool ? 'Cool' : 'Matched') + (faded ? ' matte' : '') + ' look', description: '' }; };
  if (!S.sample) return fallback();
  try {
    const blob = await blobOf(refCanvas, 0.85), sum = JSON.stringify({ tone_curve: d.curve.rgb, grading: d.grade, saturation: d.saturation, grain: d.grain, vignette: d.vignette });
    const r = await claudeJSON('The attached image is a reference photo whose colour grade a person wants to save as a preset. The editor measured this grade from it: ' + sum + '.\nName the look like a colour grade (2 to 3 words, evocative, no brand names, no quotes) and describe it in one sentence of at most 18 words, about light and colour, not the subject.\nReply with only JSON: {"name": "...", "description": "..."}', { images: blob, tier: 'quick' });
    const name = r && typeof r.name === 'string' ? r.name.replace(/["<>]/g, '').trim().slice(0, 32) : ''; const desc = r && typeof r.description === 'string' ? r.description.trim().slice(0, 160) : '';
    return name ? { name, description: desc, byClaude: true } : fallback();
  } catch (e) { return Object.assign(fallback(), { err: clMsg(e) }); }
}
function pickFile(cb) { const i = el('input'); i.type = 'file'; i.accept = 'image/*'; i.hidden = true; i.onchange = () => { const f = i.files && i.files[0]; i.remove(); if (f) cb(f); }; appEl.appendChild(i); i.click(); }
function openReference() {
  if (!S.cur) return;
  pickFile(async f => {
    const b = el('div', 'refd'), msg = el('p', 'note', 'Measuring the reference…'), row = el('div', 'refrow'), cvHost = el('div', 'refimg');
    const nm = el('input', 'tin'); nm.maxLength = 32; nm.placeholder = 'Name this look'; nm.id = 'ref-name';
    const desc = el('p', 'refdesc'); b.append(row, msg, nm, desc); row.append(cvHost, el('div', 'refarrow', '→'), el('div', 'refme', 'your photo, now graded the same way'));
    const ft = el('div', 'ft'), save = el('button', 'btn pri', 'Save as preset'); save.type = 'button'; save.id = 'ref-save'; save.disabled = true;
    const undoB = el('button', 'btn ln', 'Undo'); undoB.type = 'button'; ft.append(undoB, save);
    openDialog('Look from a reference', b, ft);
    const hi0 = S.cur.hi, r = await applyReference(f, t => { msg.textContent = t; });
    if (!r) return;
    r.refCanvas.style.cssText = 'width:100%;height:auto;display:block;border-radius:4px'; cvHost.appendChild(r.refCanvas);
    msg.textContent = 'Tone curve, grading wheels, colour mixer, grain and vignette were measured from the reference and set here.' + (S.sample ? ' Asking Claude to name it… (the small reference image is sent; your photo is not)' : '');
    undoB.onclick = () => { goHist(hi0); closeDialog(); };
    const n = await nameLook(r.refCanvas, r.recipe); nm.value = n.name; desc.textContent = n.description || ''; save.disabled = false;
    msg.textContent = 'Tone curve, grading wheels, colour mixer, grain and vignette were measured from the reference and set here.' + (n.byClaude ? ' Named by Claude.' : n.err ? ' ' + n.err : '');
    save.onclick = () => { const d = recipeDiff(state.P); delete d.geo; delete d.masks; delete d.spots; delete d.frame; delete d.text; S.presets.push({ name: nm.value.trim() || n.name, P: d, group: 'From references', note: n.description || '' }); store.set('presets', S.presets); renderPresets(); closeDialog(); toast('Saved: ' + (nm.value.trim() || n.name)); };
  });
}

// ---- critique: two or three concrete suggestions, each a one-tap card ----------------------------------
async function critique(host) {
  if (!S.sample || CL.busy) return; CL.busy = true;
  host.hidden = false; host.textContent = ''; const st = el('div', 'crit-st', 'Claude is looking…'); const pv = el('div', 'crit-pv', sendNote(640)); host.append(st, pv);
  const ctl = new AbortController(); const stop = el('button', 'chip', 'Stop'); stop.type = 'button'; stop.onclick = () => ctl.abort(); host.appendChild(stop);
  try {
    const blob = await renditionBlob(640);
    const data = await claudeJSON('You are a picky photo editor giving notes on the attached photo as it is edited now. Current settings: ' + JSON.stringify(stateForClaude()) + '.\n'
      + 'Give 2 or 3 concrete suggestions that would make it a better photograph, each one fixable with these sliders: ' + ADJ_DOC + ', plus look (one of ' + LOOKS.filter(l => !l.legacy).map(l => l.id).join(', ') + ').\n'
      + 'Reply with only JSON: [{"title": "at most 5 words", "why": "one sentence about this photo", "change": {"slider": absolute value, ...}}]. Use 1 to 4 sliders per suggestion.', { images: blob, signal: ctl.signal });
    const list = (Array.isArray(data) ? data : data && Array.isArray(data.suggestions) ? data.suggestions : []).slice(0, 3);
    host.textContent = '';
    if (!list.length) { host.appendChild(el('div', 'crit-st', 'Claude had no suggestions this time.')); }
    list.forEach((s, i) => {
      const ch = sanitizeChange(s && s.change); const keys = Object.keys(ch); if (!keys.length) return;
      const c = el('button', 'crit'); c.type = 'button'; c.dataset.i = i;
      const t = el('b', null, String(s.title || 'Suggestion').slice(0, 48)), w = el('span', null, String(s.why || '').slice(0, 180)), k = el('i', null, keys.map(x => (NAMES[x] || x) + ' ' + fmtChange(x, ch[x])).join(', '));
      c.append(t, w, k);
      c.onclick = async () => { c.disabled = true; c.classList.add('done'); const tw = {}, lk = ch.look; for (const x of keys) if (x !== 'look') tw[x] = ch[x]; if (lk) { state.P.look = lk; if (state.P.lookAmt < 30) state.P.lookAmt = 70; invalidate(1); } await tweenTo(tw, 520); syncAll(); commit('Suggestion: ' + t.textContent); shimmer(); };
      host.appendChild(c);
    });
    const x = el('button', 'chip', 'Close'); x.type = 'button'; x.onclick = () => { host.hidden = true; }; host.appendChild(x);
    __last.critique = list;
  } catch (e) { host.textContent = ''; host.appendChild(el('div', 'crit-st', clMsg(e))); const x = el('button', 'chip', 'Close'); x.type = 'button'; x.onclick = () => { host.hidden = true; }; host.appendChild(x); }
  CL.busy = false;
}
function sanitizeChange(c) {
  const out = {}; if (!c || typeof c !== 'object') return out;
  for (const k in c) { if (k === 'look') { if (LOOKS.some(l => l.id === c.look)) out.look = c.look; continue; } if (typeof DEF[k] !== 'number' || k === 'fxSeed') continue; const v = Number(c[k]); if (!Number.isFinite(v)) continue; const r = rangeOf(k); out[k] = clamp(v, r[0], r[1]); }
  return out;
}
const fmtChange = (k, v) => k === 'look' ? lookById(v).name : fmtVal(k, v);

// ---- culling: the page measures sharpness and exposure, Claude judges moments and composition ------------
const cullAvailable = () => !!S.sample;
async function sharpExpo(img) {
  const blob = img.lib.thumb0; if (!blob) return { sharp: 0, expo: 0 };
  const b = await createImageBitmap(blob), c = smallCanvas(b, b.width, b.height, 320), x = c.getContext('2d', { willReadFrequently: true }), w = c.width, h = c.height, d = x.getImageData(0, 0, w, h).data;
  if (b.close) b.close();
  const Y = new Float32Array(w * h); for (let i = 0; i < w * h; i++) Y[i] = (d[i * 4] * 0.2126 + d[i * 4 + 1] * 0.7152 + d[i * 4 + 2] * 0.0722) / 255;
  let s = 0, s2 = 0, n = 0, clip = 0, mean = 0;
  for (let y = 1; y < h - 1; y++) for (let xx = 1; xx < w - 1; xx++) { const i = y * w + xx, l = 4 * Y[i] - Y[i - 1] - Y[i + 1] - Y[i - w] - Y[i + w]; s += l; s2 += l * l; n++; }
  for (let i = 0; i < w * h; i++) { mean += Y[i]; if (Y[i] > 0.985 || Y[i] < 0.01) clip++; }
  const lapVar = s2 / n - (s / n) * (s / n); mean /= w * h;
  return { sharp: lapVar, expo: clamp(1 - Math.abs(mean - 0.46) * 2.2 - clip / (w * h) * 4, 0, 1) };
}
async function cullDialog(list) {
  list = list.slice(0, 12);
  const b = el('div'), msg = el('p', 'note', 'Measuring sharpness and exposure here…'), out = el('div', 'cull'); b.append(msg, out);
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Flag the suggested picks'); go.type = 'button'; go.id = 'cull-go'; go.disabled = true; ft.appendChild(go);
  openDialog('Suggest picks', b, ft);
  const m = []; for (const img of list) m.push(await sharpExpo(img));
  const smax = Math.max(1e-6, ...m.map(v => v.sharp));
  msg.textContent = 'Sending ' + list.length + ' tiny copies (256 px) to Claude to judge expression and composition. The originals stay on this device.';
  const blobs = []; for (const img of list) { const bm = await createImageBitmap(img.lib.thumb || img.lib.thumb0); const c = smallCanvas(bm, bm.width, bm.height, 256); if (bm.close) bm.close(); blobs.push(await blobOf(c, 0.8)); }
  let judged = null;
  try {
    let lim = null; try { lim = await S.sample.limits(); } catch (e) {}
    const maxN = lim && lim.images ? lim.images.maxCount || 1 : 0; const nSend = Math.min(blobs.length, maxN);
    if (!nSend) throw { code: 'images_unavailable' };
    judged = await claudeJSON('These ' + nSend + ' images are similar shots from one shoot, in order (image 1 is the first). Measured in the page (0..1, higher is better): ' + JSON.stringify(list.slice(0, nSend).map((img, i) => ({ image: i + 1, sharpness: +(m[i].sharp / smax).toFixed(2), exposure: +m[i].expo.toFixed(2) }))) + '.\n'
      + 'Judge each for expression, moment and composition, as a photo editor culling. Reply with only JSON: [{"image": 1, "score": 0..10, "note": "at most 8 words"}] covering every image, then nothing else.', { images: blobs.slice(0, nSend) });
  } catch (e) { msg.textContent = clMsg(e) + ' Ranking by the page’s own measurements only.'; }
  const rows = list.map((img, i) => { const j = Array.isArray(judged) ? judged.find(x => x && Number(x.image) === i + 1) : null; const cs = j ? clamp(Number(j.score) / 10, 0, 1) : null; const tech = 0.5 * (m[i].sharp / smax) + 0.5 * m[i].expo; return { img, tech, cs, note: j && typeof j.note === 'string' ? j.note.slice(0, 80) : '', score: cs == null ? tech : 0.6 * cs + 0.4 * tech }; }).sort((a, b) => b.score - a.score);
  const nPick = Math.max(1, Math.round(rows.length / 3));
  if (judged) msg.textContent = 'Ranked by Claude’s judgement (60%) and the measured sharpness and exposure (40%). The top ' + nPick + ' are suggested.';
  rows.forEach((r, i) => { const row = el('div', 'cullr' + (i < nPick ? ' pick' : '')), im = el('img'); im.alt = r.img.name; im.src = r.img.lib.url || (r.img.lib.url = URL.createObjectURL(r.img.lib.thumb || r.img.lib.thumb0)); const tx = el('div'); tx.append(el('b', null, r.img.name), el('span', null, (r.note ? r.note + '  ·  ' : '') + 'sharp ' + Math.round(r.tech * 100) + (r.cs != null ? '  ·  Claude ' + Math.round(r.cs * 10) + '/10' : ''))); row.append(el('span', 'num', String(i + 1)), im, tx); out.appendChild(row); });
  go.disabled = false; go.onclick = () => { rows.forEach((r, i) => { r.img.lib.flag = i < nPick ? 1 : r.img.lib.flag === 1 ? 0 : r.img.lib.flag; libSave(r.img); libTile(r.img); }); closeDialog(); toast('Flagged ' + nPick + ' as picks'); };
  __last.cull = rows.map(r => ({ name: r.img.name, score: +r.score.toFixed(3), claude: r.cs }));
}

// ---- alt text and a caption, for export ------------------------------------------------------------------
async function writeAlt(host, kit) { // alt text and a caption; as a post kit, also the best 4:5 crop
  if (!S.sample) return; host.textContent = ''; host.hidden = false; const st = el('p', 'note', 'Claude is writing… ' + sendNote(640)); host.appendChild(st); const I = S.cur;
  try {
    const blob = await renditionBlob(640);
    const r = await claudeJSON('Write for the attached photo: "alt": alt text for a screen reader (one sentence, at most 25 words, what is in the picture and its light, no "image of"), and "caption": a short social caption (at most 12 words, no hashtags, no emoji).' + (kit ? ' Also "crop": where the centre of the best 4:5 portrait crop for a feed post would be, as [x, y] from 0 to 1000 across and down the image.' : '') + '\nReply with only JSON: {"alt": "...", "caption": "..."' + (kit ? ', "crop": [500, 450]' : '') + '}', { images: blob, tier: 'quick' });
    host.textContent = '';
    for (const [k, label] of [['caption', 'Caption'], ['alt', 'Alt text']]) { const v = r && typeof r[k] === 'string' ? r[k].trim().slice(0, 300) : ''; if (!v) continue; const row = el('div', 'altr'), ta = el('textarea', 'tin'); ta.value = v; ta.rows = 2; ta.id = 'alt-' + k; ta.setAttribute('aria-label', label);
      const cp = el('button', 'chip', 'Copy'); cp.type = 'button'; cp.onclick = async () => { try { await navigator.clipboard.writeText(ta.value); cp.textContent = 'Copied'; } catch (e) { ta.select(); cp.textContent = 'Selected'; } };
      const hd = el('div', 'altr-h'); hd.append(el('span', null, label), cp); row.append(hd, ta); host.appendChild(row); }
    const c = r && Array.isArray(r.crop) && r.crop.length >= 2 ? r.crop.map(Number) : null;
    if (kit && c && c.every(Number.isFinite) && S.cur === I) { const b = el('button', 'chip'); b.type = 'button'; b.id = 'kit-crop'; b.append(icon('crop'), el('span', null, 'Use Claude’s 4:5 crop'));
      b.onclick = () => { const g = state.P.geo; g.aspect = '4:5'; S.cropManual = true; const m = maxCrop(I, g), cx = clamp(c[0] / 1000, 0, 1), cy = clamp(c[1] / 1000, 0, 1); g.crop = fitCrop(I, g, [clamp(cx - m[2] / 2, 0, 1 - m[2]), clamp(cy - m[3] / 2, 0, 1 - m[3]), m[2], m[3]]); syncAll(); invalidate(0); commit('Claude: 4:5 crop'); b.disabled = true; b.lastChild.textContent = 'Cropped to 4:5'; };
      host.appendChild(b); }
    __last.alt = r;
  } catch (e) { st.textContent = clMsg(e); }
}
// ---- a preset name from the settings alone (quick tier, text only) ---------------------------------------
async function suggestPresetName(inp) {
  if (!S.sample) return; const d = recipeDiff(state.P); delete d.geo; delete d.masks; delete d.spots;
  inp.placeholder = 'Claude is naming it…';
  try { const r = await claudeJSON('Name a photo editing preset with these settings (2 or 3 words, evocative, like a mood or a place, no quotes, no brand names): ' + JSON.stringify(d).slice(0, 3000) + '\nReply with only JSON: {"name": "..."}', { tier: 'quick' }); if (r && typeof r.name === 'string' && !inp.value) inp.value = r.name.replace(/["<>]/g, '').trim().slice(0, 32); }
  catch (e) { toast(clMsg(e)); }
  inp.placeholder = 'Preset name';
}
// ---- looks Claude makes for this photo: the first cells of the strip, named after what is in it ----------
function claudeLookEntry(I, i, v) {
  const base = v.base && LOOKS.find(l => l.id === v.base && !l.mine && l.id !== 'none'), adj = {};
  if (v.values && typeof v.values === 'object') for (const k in v.values) { if (typeof DEF[k] !== 'number' || k === 'fxSeed' || k === 'lookAmt') continue; const n = Number(v.values[k]); if (!Number.isFinite(n)) continue; const r = rangeOf(k); adj[k] = clamp(n, r[0], r[1]); }
  const e = { id: 'cl-' + uid() + '-' + i, fam: 'For this photo', mine: true, name: String(v.name || 'Look ' + (i + 1)).replace(/\s+/g, ' ').trim().slice(0, 18), tag: String(v.why || '').slice(0, 90), mtx: I3, sat: 0 };
  if (base) for (const k of ['mtx', 'sat', 'mono', 'cm', 'cr', 'cg', 'cb', 'ts', 'th', 'hsl']) if (base[k] != null) e[k] = base[k];
  const fx = {}, ad = {};
  for (const k in adj) (['grain', 'vignette', 'halation', 'bloom', 'glow', 'leak', 'dust', 'diffuse'].includes(k) ? fx : ad)[k] = adj[k];
  if (base && base.fx) for (const k in base.fx) if (!(k in fx)) fx[k] = base.fx[k];
  e.adj = ad; e.fx = fx; return e;
}
function registerClaudeLooks(I) { for (const L of (I && I.claudeLooks) || []) if (!LOOKS.includes(L)) LOOKS.push(L); }
async function claudeLooks() {
  if (!S.sample || CL.busy || !S.cur) return; CL.busy = true; const I = S.cur, ctl = new AbortController(); CL.lookCtl = ctl;
  const b = $('#chip-ideas') || $('#b-claude'); b.classList.add('busy'); endIntro(); hideInvite(true); if (S.stool !== 'looks') setSTool('looks');
  cap('Claude is looking at this photo…');
  try {
    const blob = await renditionBlob(640);
    const data = await claudeJSON('You are the colourist inside ' + APP_NAME + ', a photo editor. The attached image is the photo as it is now. Make three looks for this particular photo, each named after something in it (two or three words, like "Harbour Dusk" or "Her Red Coat"), each clearly different in mood.\n'
      + 'A look is a base look plus absolute slider values that finish it. Base looks: ' + LOOKS.filter(l => !l.legacy && !l.mine && l.id !== 'none').map(l => l.id + ' (' + l.tag + ')').join(', ') + '.\nSliders: ' + ADJ_DOC + '.\n'
      + 'Keep skin natural. Reply with only JSON: {"looks":[{"name":"...","why":"one short sentence","base":"pacific","values":{"exposure":0.2,"temp":8}}, ... three in all]}', { images: blob, signal: ctl.signal });
    const arr = (data && Array.isArray(data.looks) ? data.looks : Array.isArray(data) ? data : []).slice(0, 3).filter(v => v && typeof v === 'object');
    if (S.cur !== I) return;
    if (!arr.length) { cap('Claude had no looks for this one.', null, true); return; }
    for (const L of I.claudeLooks || []) { const k = LOOKS.indexOf(L); if (k > 0 && state.P.look !== L.id) { LOOKS.splice(k, 1); dbDel('looks', L.id); } }
    I.claudeLooks = arr.map((v, i) => claudeLookEntry(I, i, v)); registerClaudeLooks(I); persistPhotoLooks(I);   // kept in IndexedDB with the photo
    __last.claudeLooks = I.claudeLooks.map(l => l.name);
    buildCells(); for (const L of I.claudeLooks) state.thumbJobs.push({ kind: 'look', look: L.id }); schedule();
    glideTo(1, false);
    cap('Three looks made for this photo', 'They are first in the strip. Tap one to try it.', true);
  } catch (e) { if (S.cur === I) cap(clMsg(e), null, true); }
  finally { CL.busy = false; b.classList.remove('busy'); }
}

// ---- point and say: tap the photo, then ask ("this, but warmer"); the tapped thing becomes a mask Claude can edit ----
export function armPoint() { if (!S.sample || !S.cur || !GL) return; S.pointArm = !S.pointArm; $('#ask-point').classList.toggle('on', S.pointArm); if (S.pointArm) hint(isPhone() ? 'Tap the part of the photo you mean' : 'Click the part of the photo you mean', 3000); }
viewEl.addEventListener('pointerdown', async e => {
  if (!S.pointArm || e.button || e.target.closest('#ask,#toolbar2,#b-claude,#ghosttip,#crit,#cap')) return; e.stopImmediatePropagation(); e.preventDefault();
  S.pointArm = false; $('#ask-point').classList.remove('on');
  const r0 = viewEl.getBoundingClientRect(), s = scr2src(e.clientX - r0.left, e.clientY - r0.top); if (s[0] < 0 || s[0] > 1 || s[1] < 0 || s[1] > 1) return;
  const I = S.cur, d = 0.03, fg = [s, [s[0] + d * 0.5, s[1]], [s[0] - d * 0.5, s[1]], [s[0], s[1] + d * 0.5], [s[0], s[1] - d * 0.5]];
  const g = growRegion(I, fg, [], []); if (!g || g.cover < 0.002) { toast('Could not find a clear shape there. Try the middle of it.'); return; }
  const old = S.pointMask && state.P.masks.indexOf(S.pointMask); if (old >= 0 && !Object.values(S.pointMask.adj).some(v => v)) { state.P.masks.splice(old, 1); state.uploaded = []; }
  const m = await placeGrown(g, 'Where you pointed'); if (!m || S.cur !== I) return; S.pointMask = m;
  cap('Got it. Now say what to do with it', 'For example: "this, but warmer" or "make it pop".', true);
  const ai = $('#ask-in'); ai.placeholder = 'What should change there?'; ai.focus();
}, true);
function pointNote() { // for the prompt
  const m = S.pointMask, i = m ? state.P.masks.indexOf(m) : -1; if (i < 0) return '';
  return '\nThe viewer pointed at something in the photo before asking. Mask index ' + i + ' ("Where you pointed") now covers it, with no adjustments yet. When the request says "this", "here" or "it", it means that thing: edit it with update_mask on index ' + i + ' rather than global sliders.\n';
}
function pointDone() { const m = S.pointMask; S.pointMask = null; $('#ask-in').placeholder = 'Ask Claude to retouch this photo'; if (!m) return; const i = state.P.masks.indexOf(m); if (i >= 0 && !Object.values(m.adj).some(v => v)) { state.P.masks.splice(i, 1); state.uploaded = []; S.sel = Math.min(S.sel, state.P.masks.length - 1); syncAll(); invalidate(1); } }
// ---- one gentle suggestion when nothing has happened for a while (rule-based: it never calls Claude by itself) ----
state.ghostT = 0;
function ghostClear() { clearTimeout(state.ghostT); const g = $('#ghosttip'); if (g) { g.hidden = true; g.classList.remove('out'); } const d = document.querySelector('#b-claude .gdot'); if (d) d.hidden = true; }
// the suggestion sits on the Claude button: a small dot, and one line just above it that fades after 8 s
export function ghostArm() { ghostClear(); if (!S.cur || appEl.dataset.mode !== 'simple') return; const I = S.cur; if (I.ghosted || I.kind === 'demo') return;
  state.ghostT = setTimeout(() => { if (S.cur !== I || I.hi > 0 || appEl.dataset.mode !== 'simple' || S.stool !== 'looks' || state.showBusy || askIsBusy() || S.claudeOpen || !$('#invite').hidden || document.hidden) return; I.ghosted = true;
    const sc = sceneGuess(I.stats), id = sc.night ? 'neon' : sc.backlit ? 'pacific' : I.stats.chroma > 0.06 ? 'goldenhr' : 'verde', L = lookById(id);
    const g = $('#ghosttip'), d = document.querySelector('#b-claude .gdot'); g.textContent = 'Try ' + L.name + ': ' + (sc.night ? 'made for night light' : sc.backlit ? 'soft on backlit skin' : 'suits this light'); g.hidden = false; g.classList.remove('out'); if (d) d.hidden = false; placeFix();
    g.onclick = e => { e.stopPropagation(); ghostClear(); const i = state.SL.looks.findIndex(x => x.id === id); if (i >= 0) glideTo(i, true); };
    setTimeout(() => { if (!g.hidden) { g.classList.add('out'); setTimeout(() => { g.hidden = true; g.classList.remove('out'); }, 300); } }, 8000);
  }, 10000); }
// ---- edit a set: five to ten photos made to sit together as one carousel ----------------------------------
// The page balances each photo on its own (exposure, white balance, tones), puts the hero's look on all of them and
// pulls their palette (warmth, colourfulness) towards the hero or towards the set's median. Claude, when present,
// sees a numbered contact sheet and proposes the order, the cover and small per-photo touches; it is labelled as such.
const SET_MAX = 10, SET_WK = 0.012;                       // 100 of temp ~ 1.2 log2 units of blue/red
const warmOf = st => Math.log2(Math.max(1e-4, st.mean[2])) - Math.log2(Math.max(1e-4, st.mean[0]));
const median = a => { const s = a.slice().sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };
const curP = img => img === S.cur ? state.P : img.P;
const cloneV = v => typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
// where a recipe really lands: mean luminance and warmth (r - b) of a small render, in 0..255 sRGB
async function setMeasure(img, p) {
  const c = await libCanvas(img, p, 96); if (!c) return [128, 0];
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let y = 0, w = 0, n = 0;
  for (let k = 0; k < d.length; k += 4) { y += 0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]; w += d[k] - d[k + 2]; n++; }
  return [y / n, w / n];
}
function setMedoid(feats) {
  let best = 0, bd = Infinity;
  feats.forEach((f, i) => { let d = 0; feats.forEach(g => { d += Math.hypot(f[0] - g[0], f[1] - g[1], f[2] - g[2]); }); if (d < bd) { bd = d; best = i; } });
  return best;
}
// the rule plan: a recipe per photo, an order and a cover. hero = null means "match to the set's median"
async function setPlanRule(list, hero) {
  const items = [];
  for (const img of list) { const st = await libStats(img); if (st) items.push({ img, st, a: autoParams(st), warm: warmOf(st) }); }
  if (items.length < 2) return null;
  const feats = items.map(o => [o.st.p50 * 4, o.warm, o.st.chroma * 20]);
  const H = hero ? items.find(o => o.img === hero) || items[0] : items[setMedoid(feats)], hp = curP(H.img);
  // where each photo lands after its own balance, and the palette target
  const afterWarm = (o, temp) => o.warm - temp * SET_WK;
  const cAfter = (o, p) => o.st.chroma * (1 + ((p.vibrance || 0) + (p.saturation || 0)) / 200);
  const tWarm = hero ? afterWarm(H, hp.temp) : median(items.map(o => afterWarm(o, o.a.temp)));
  const tChroma = hero ? cAfter(H, hp) : median(items.map(o => cAfter(o, o.a)));
  for (const o of items) {
    const p = cloneP(curP(o.img));
    if (o !== H) {
      for (const k of DEVELOP_KEYS) p[k] = cloneV(hp[k]);
      const off = k => hero ? hp[k] - H.a[k] : 0;      // a chosen hero carries its own edits; the median carries none
      for (const k of ['exposure', 'temp', 'tint']) p[k] = clamp(Math.round((o.a[k] + off(k)) * 100) / 100, rangeOf(k)[0], rangeOf(k)[1]);
      for (const k of ['whites', 'blacks', 'shadows', 'highlights']) p[k] = clamp(Math.round(o.a[k] + off(k)), rangeOf(k)[0], rangeOf(k)[1]);
    } else if (!hero) Object.assign(p, o.a);           // in median mode the hero is balanced like the others
    // palette: most of the remaining warmth gap, and colourfulness by vibrance
    const gap = afterWarm(o, p.temp) - tWarm; p.temp = clamp(Math.round(p.temp + clamp(gap * 0.6 / SET_WK, -25, 25)), rangeOf('temp')[0], rangeOf('temp')[1]);
    const f = tChroma / Math.max(1e-3, o.st.chroma); p.vibrance = clamp(Math.round(((f - 1) * 200 - (p.saturation || 0)) * 0.7 + (p.vibrance || 0) * 0.3), -40, 40);
    if (o === H && hero) { p.temp = hp.temp; p.vibrance = hp.vibrance; }   // a chosen hero stays exactly as it is
    o.p = p;
  }
  // close the loop: render each photo small, measure where it really lands, and walk exposure and warmth to the target
  for (const o of items) o.m = await setMeasure(o.img, o.p);
  const tY = hero ? H.m[0] : median(items.map(o => o.m[0])), tW = hero ? H.m[1] : median(items.map(o => o.m[1]));
  for (const o of items) {
    if (hero && o === H) continue;
    let kT = 0.9;                                          // temp units per unit of (r - b), refined by the secant
    for (let it = 0; it < 4; it++) {
      const [y, w] = o.m, dEv = clamp(Math.log2(toLin(clamp(tY, 3, 252) / 255) / toLin(clamp(y, 3, 252) / 255)), -1.2, 1.2), dW = tW - w;
      if (Math.abs(dEv) < 0.04 && Math.abs(dW) < 2) break;
      const rgE = rangeOf('exposure'), rgT = rangeOf('temp'), t0 = o.p.temp;
      o.p.exposure = clamp(Math.round((o.p.exposure + dEv * 0.85) * 100) / 100, Math.max(rgE[0], -2.5), Math.min(rgE[1], 2.5));
      o.p.temp = clamp(Math.round(o.p.temp + clamp(dW * kT, -40, 40)), rgT[0], rgT[1]);
      const m = await setMeasure(o.img, o.p);
      if (o.p.temp !== t0 && Math.abs(m[1] - w) > 0.5) kT = clamp((o.p.temp - t0) / (m[1] - w), 0.2, 4);
      o.m = m;
    }
  }
  // order: by capture time when every photo has one, else light to dark like a day; the cover leads
  const tech = []; for (const o of items) tech.push(await sharpExpo(o.img));
  const smax = Math.max(1e-6, ...tech.map(t => t.sharp)); items.forEach((o, i) => { o.tech = 0.5 * tech[i].sharp / smax + 0.5 * tech[i].expo; });
  const timed = items.every(o => o.img.exif && o.img.exif.taken);
  const cover = hero ? H : items.reduce((b, o) => o.tech > b.tech ? o : b, items[0]);
  const rest = items.filter(o => o !== cover).sort((x, y) => timed ? String(x.img.exif.taken).localeCompare(String(y.img.exif.taken)) : y.st.p50 - x.st.p50);
  return { items: [cover].concat(rest), hero: H.img, cover: cover.img, mode: hero ? 'hero' : 'median', by: 'page', why: timed ? 'by time taken' : 'light to dark' };
}
// a numbered contact sheet: one image, whatever Claude's image count
async function setSheet(items) {
  const n = items.length, cols = n <= 4 ? 2 : n <= 9 ? 3 : 4, rows = Math.ceil(n / cols), cw = 300, ch = 220, c = document.createElement('canvas'); c.width = cols * cw; c.height = rows * ch;
  const x = c.getContext('2d'); x.fillStyle = '#111'; x.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < n; i++) {
    const o = items[i], cv = o.after || await libCanvas(o.img, o.p, 300); if (!cv) continue;
    const s = Math.min((cw - 12) / cv.width, (ch - 12) / cv.height), w = cv.width * s, h = cv.height * s, X = (i % cols) * cw + (cw - w) / 2, Y = Math.floor(i / cols) * ch + (ch - h) / 2;
    x.drawImage(cv, X, Y, w, h); x.fillStyle = 'rgba(0,0,0,.7)'; x.fillRect(X, Y, 34, 30); x.fillStyle = '#fff'; x.font = 'bold 20px sans-serif'; x.fillText(String(i + 1), X + 8, Y + 22);
  }
  return blobOf(c, 0.85);
}
// Claude: order, cover and small touches, validated and capped
async function setPlanClaude(plan) {
  const n = plan.items.length, sheet = await setSheet(plan.items);
  const r = await claudeJSON('The contact sheet shows ' + n + ' photos, numbered 1 to ' + n + ', that will be posted together as one swipeable carousel. The page has already balanced them to sit together (same look, matched exposure, white balance and colour). '
    + 'As a photo editor: choose the cover (the strongest opening image), the order that tells the best story, and any small corrections a photo still needs to match the others. '
    + 'Reply with only JSON: {"title": "2 to 4 words", "cover": 1, "order": [1, 2, ...], "notes": [{"n": 1, "note": "at most 10 words"}], "per": [{"n": 1, "values": {"exposure": 0.1, "temp": -3}}]}. '
    + 'values are small changes on top of what is there (exposure within 0.5, others within 15) using these names only: exposure, contrast, highlights, shadows, whites, blacks, temp, tint, vibrance, saturation, clarity, dehaze. Leave a photo out of per if it needs nothing.', { images: [sheet] });
  if (!r || typeof r !== 'object') throw { code: 'invalid_json' };
  const idx = v => { const k = Math.round(Number(v)); return k >= 1 && k <= n ? k - 1 : -1; };
  const applied = [];
  if (Array.isArray(r.per)) for (const e of r.per) {
    const i = idx(e && e.n); if (i < 0 || !e.values || typeof e.values !== 'object') continue; const p = plan.items[i].p;
    for (const k of ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'temp', 'tint', 'vibrance', 'saturation', 'clarity', 'dehaze']) {
      if (!(k in e.values)) continue; const v = Number(e.values[k]); if (!Number.isFinite(v)) continue; const rg = rangeOf(k), cap = k === 'exposure' ? 0.5 : 15;
      p[k] = clamp(Math.round((p[k] + clamp(v, -cap, cap)) * 100) / 100, rg[0], rg[1]); applied.push((i + 1) + ':' + k);
    }
  }
  const notes = {}; if (Array.isArray(r.notes)) for (const e of r.notes) { const i = idx(e && e.n); if (i >= 0 && typeof e.note === 'string') notes[i] = e.note.replace(/\s+/g, ' ').trim().slice(0, 80); }
  plan.items.forEach((o, i) => { o.note = notes[i] || ''; });
  const seen = new Set(), ord = []; if (Array.isArray(r.order)) for (const v of r.order) { const i = idx(v); if (i >= 0 && !seen.has(i)) { seen.add(i); ord.push(i); } }
  for (let i = 0; i < n; i++) if (!seen.has(i)) ord.push(i);
  const c = idx(r.cover); if (c >= 0) { ord.splice(ord.indexOf(c), 1); ord.unshift(c); }
  plan.items = ord.map(i => plan.items[i]); plan.cover = plan.items[0].img; plan.by = 'claude';
  plan.title = typeof r.title === 'string' ? r.title.replace(/\s+/g, ' ').trim().slice(0, 40) : ''; plan.applied = applied; plan.why = 'Claude’s order';
  return plan;
}
function setAccept(plan, which) {
  let n = 0;
  for (const o of plan.items) { if (which && !which.has(o)) continue; libQuick([o.img], t => { for (const k of DEVELOP_KEYS) t[k] = cloneV(o.p[k]); }, 'Edited as a set'); n++; }
  return n;
}
async function setExport(plan, which, host) {
  const files = [], list = plan.items.filter(o => !which || which.has(o));
  for (let i = 0; i < list.length; i++) {
    const o = list[i], t = curP(o.img), keep = {}; for (const k of DEVELOP_KEYS) keep[k] = cloneV(t[k]);
    let r = null;
    try { r = await withPhoto(o.img, () => { const q = curP(o.img); for (const k of DEVELOP_KEYS) q[k] = cloneV(o.p[k]); return renderExport({ target: 'post', fmt: 'jpg', q: 90, sharp: 1 }); }); }
    finally { const q = curP(o.img); for (const k of DEVELOP_KEYS) q[k] = keep[k]; invalidate(0); }
    if (!r) continue; const base = o.img.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'photo';
    files.push({ name: String(i + 1).padStart(2, '0') + '-' + base + '.jpg', data: new Uint8Array(await r.blob.arrayBuffer()), w: r.w, h: r.h });
  }
  const zip = makeZip(files); __last.setZip = { name: APP_SLUG + '-carousel-' + files.length + '.zip', size: zip.size, files: files.map(f => f.name), dims: files.map(f => f.w + 'x' + f.h) };
  return deliver(zip, __last.setZip.name, host);
}
// the dialog: pick a reference, see every slide before and after, keep what works
async function openSet(list) {
  list = list.slice(0, SET_MAX); if (list.length < 2) { toast('Select 2 to 10 photos'); return; }
  const b = el('div', 'setd'), msg = el('span', 'msg'), head = el('div', 'set-h'), car = el('div', 'set-car'); car.id = 'set-car';
  let hero = null, plan = null, use = new Set(), gen = 0;
  const pick = el('div', 'lrefs set-refs');
  const refBtn = (label, img) => { const x = el('button', 'lref' + (img === hero ? ' on' : '')); x.type = 'button'; x.title = label; x.setAttribute('aria-label', 'Match to ' + label);
    if (img) { const im = el('img'); im.alt = ''; im.src = img.lib.url || (img.lib.url = URL.createObjectURL(img.lib.thumb || img.lib.thumb0)); x.appendChild(im); } else { x.classList.add('med'); x.textContent = 'Set median'; x.id = 'set-median'; }
    x.onclick = () => { hero = img; pick.querySelectorAll('.lref').forEach(e => e.classList.toggle('on', e === x)); build(); }; return x; };
  pick.appendChild(refBtn('Set median', null)); list.forEach(img => pick.appendChild(refBtn(img.name, img)));
  head.append(el('p', 'note', 'Every photo is balanced on its own, then given the same look and pulled towards one palette. Match to:'), pick);
  const say = el('p', 'note set-say'); say.hidden = true;
  b.append(head, car, say);
  const ft = el('div', 'ft'), ask = el('button', 'btn', 'Ask Claude for order and cover'), ex = el('button', 'btn', 'Export carousel'), go = el('button', 'btn pri', 'Accept');
  ask.type = ex.type = go.type = 'button'; ask.id = 'set-claude'; ex.id = 'set-export'; go.id = 'set-accept'; ask.hidden = !S.sample;
  ft.append(msg, ask, ex, go);
  openDialog('Edit ' + list.length + ' photos as a set', b, ft); state.dlgEl.querySelector('.box').classList.add('wide2');
  const count = () => { go.textContent = use.size === (plan ? plan.items.length : 0) ? 'Accept all' : 'Accept ' + use.size; go.disabled = !use.size; ex.disabled = !use.size; };
  async function slides() {
    const g = gen; car.textContent = '';
    plan.items.forEach((o, i) => {
      const s = el('div', 'set-s' + (use.has(o) ? '' : ' off')), fr = el('div', 'set-fr'), cv = el('canvas'), tag = el('span', 'set-tag', i === 0 ? 'Cover' : String(i + 1));
      fr.append(cv, tag); s.appendChild(fr);
      const bar = el('div', 'set-bar'), cb = el('label', 'set-use'), inp = el('input'); inp.type = 'checkbox'; inp.checked = use.has(o); inp.setAttribute('aria-label', 'Use the set edit on ' + o.img.name);
      inp.onchange = () => { inp.checked ? use.add(o) : use.delete(o); s.classList.toggle('off', !inp.checked); count(); }; cb.append(inp, el('span', null, 'Use'));
      const bf = el('button', 'chip set-bf', 'Before'); bf.type = 'button'; bf.setAttribute('aria-pressed', 'false');
      const show = on => { const c = on ? o.before : o.after; if (!c) return; cv.width = c.width; cv.height = c.height; cv.getContext('2d').drawImage(c, 0, 0); bf.setAttribute('aria-pressed', on ? 'true' : 'false'); bf.classList.toggle('on', on); s.classList.toggle('before', on); };
      bf.onclick = () => show(bf.getAttribute('aria-pressed') !== 'true');
      const mv = (d, ic, lab) => { const m = ibtn(ic, lab, () => { const j = i + d; if (j < 0 || j >= plan.items.length) return; plan.items.splice(i, 1); plan.items.splice(j, 0, o); plan.cover = plan.items[0].img; slides(); }); m.disabled = (i + d < 0 || i + d >= plan.items.length); return m; };
      bar.append(cb, bf, mv(-1, 'back', 'Move earlier'), mv(1, 'fwd', 'Move later'));
      s.append(bar, el('span', 'set-nm', o.img.name));
      if (o.note) s.appendChild(el('span', 'set-note', o.note));
      o.show = show; car.appendChild(s);
    });
    for (const o of plan.items) { if (g !== gen) return; if (!o.after) o.after = await libCanvas(o.img, o.p, 420); if (!o.before) o.before = await libCanvas(o.img, curP(o.img), 420); if (g !== gen) return; o.show && o.show(false); await new Promise(r => setTimeout(r, 0)); }
  }
  async function build() {
    const g = ++gen; msg.textContent = 'Balancing ' + list.length + ' photos…'; say.hidden = true;
    plan = await setPlanRule(list, hero); if (g !== gen || !state.dlgEl) return;
    if (!plan) { msg.textContent = 'These photos could not be measured.'; return; }
    use = new Set(plan.items); count(); __last.set = { by: 'page', mode: plan.mode, hero: plan.hero.name, cover: plan.cover.name, order: plan.items.map(o => o.img.name) };
    msg.textContent = (plan.mode === 'hero' ? 'Matched to ' + plan.hero.name : 'Matched to the set’s median (' + plan.hero.name + ' leads the look)') + ', ordered ' + plan.why + '.';
    await slides();
  }
  ask.onclick = async () => {
    if (!plan) return; ask.disabled = true; const g = gen; msg.textContent = 'Sending one 900 px contact sheet to Claude. The originals stay on this device…';
    try { await setPlanClaude(plan); if (g !== gen) return; plan.items.forEach(o => { o.after = null; }); use = new Set(plan.items); count();
      say.hidden = false; say.textContent = 'Claude’s opinion' + (plan.title ? ', “' + plan.title + '”' : '') + ': cover ' + plan.cover.name + ', order as shown' + (plan.applied.length ? ', with ' + plan.applied.length + ' small corrections.' : '.') + ' Move slides or untick any you disagree with.';
      msg.textContent = ''; __last.set = { by: 'claude', mode: plan.mode, hero: plan.hero.name, cover: plan.cover.name, order: plan.items.map(o => o.img.name), applied: plan.applied, title: plan.title };
      await slides(); }
    catch (e) { msg.textContent = clMsg(e) + ' The page’s own plan stays.'; }
    ask.disabled = false;
  };
  go.onclick = () => { const n = setAccept(plan, use); closeDialog(); renderLibrary(); toast('Edited ' + n + (n === 1 ? ' photo' : ' photos') + ' as a set. Undo is in each photo’s history.', 3000); };
  ex.onclick = async () => { ex.disabled = go.disabled = true; msg.textContent = 'Rendering ' + use.size + ' slides at 1080 × 1350…'; msg.textContent = await setExport(plan, use, b); ex.disabled = go.disabled = false; };
  await build();
}
// ---- Pro: link a folder ------------------------------------------------------------------------------------------
// Live: a folder handle (showDirectoryPicker) kept in IndexedDB, permission asked again after a reload, Rescan, and
// optional sidecar files next to the photos. Snapshot: a folder chosen with <input webkitdirectory> or dropped; this view
// cannot keep a live link to it, so it says so and offers Re-link. Either way: list first, thumbnails in a queue,
// originals decoded only when a photo is opened; thousands of files without freezing; RAW listed as unsupported.
const FOLD = { roots: [], files: new Map(), handles: new Map(), q: [], pumping: false, sideT: new Map() };
const IMG_EXT = /\.(jpe?g|png|webp|gif|bmp|avif|tiff?|heic|heif|hif|svg)$/i, RAW_EXT = RAW_RX, SIDE_EXT = '.' + APP_SLUG + '.json', OLD_SIDES = ['.brightloom.json', '.lumens.json'];   // sidecars written under the old names are still read
const fkey = (root, path) => root + '/' + path;
// what this view can do: the live link needs showDirectoryPicker and a top-level (or permitted) frame
function folderSupport() {
  const live = typeof window.showDirectoryPicker === 'function', framed = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
  const inp = document.createElement('input'), dir = 'webkitdirectory' in inp, drop = typeof DataTransferItem !== 'undefined' && 'webkitGetAsEntry' in DataTransferItem.prototype;
  const r = { live, framed, fallback: dir, drop, path: live && !framed ? 'live' : live ? 'live, if this frame allows it (else the fallback)' : dir ? 'fallback (choose again to refresh)' : 'none' };
  __last.folderSupport = r; return r;
}
// ---- listing ----------------------------------------------------------------------------------------------------
const yieldNow = () => new Promise(r => setTimeout(r, 0));
async function listHandle(dir, prefix, out, st) {
  for await (const h of dir.values()) {
    const path = prefix ? prefix + '/' + h.name : h.name;
    if (h.kind === 'directory') { if (!h.name.startsWith('.')) await listHandle(h, path, out, st); continue; }
    out.push({ path, name: h.name, h }); if (++st.n % 200 === 0) { st.tick && st.tick(st.n); await yieldNow(); }
  }
  return out;
}
async function listEntries(entry, prefix, out, st) {   // a dropped folder: FileSystemDirectoryEntry, read in batches
  if (entry.isFile) { const f = await new Promise((res, rej) => entry.file(res, rej)).catch(() => null); if (f) { out.push({ path: prefix ? prefix + '/' + entry.name : entry.name, name: entry.name, file: f }); if (++st.n % 200 === 0) { st.tick && st.tick(st.n); await yieldNow(); } } return out; }
  if (!entry.isDirectory || entry.name.startsWith('.')) return out;
  const rd = entry.createReader(), path = prefix == null ? '' : prefix ? prefix + '/' + entry.name : entry.name;
  for (;;) { const batch = await new Promise((res, rej) => rd.readEntries(res, rej)).catch(() => []); if (!batch.length) break; for (const e of batch) await listEntries(e, path, out, st); }
  return out;
}
// ---- a root and its records --------------------------------------------------------------------------------------
function folderTree(paths) {
  const root = { name: '', path: '', n: 0, kids: new Map() };
  for (const p of paths) { const parts = p.split('/'); parts.pop(); let node = root; root.n++;
    for (let i = 0; i < parts.length; i++) { const sub = parts.slice(0, i + 1).join('/'); if (!node.kids.has(parts[i])) node.kids.set(parts[i], { name: parts[i], path: sub, n: 0, kids: new Map() }); node = node.kids.get(parts[i]); node.n++; } }
  return root;
}
async function syncRoot(root, list, o) {
  o = o || {}; const T = performance.now(), byPath = new Map(), seen = new Set(), imgs = [], raw = [], side = new Map(); let skipped = 0;
  for (const img of S.lib) if (img.lib.fsrc && img.lib.fsrc.root === root.id) byPath.set(img.lib.fsrc.path, img);
  for (const e of list) { if (e.name.endsWith(SIDE_EXT)) side.set(e.path.slice(0, -SIDE_EXT.length), e); else if (OLD_SIDES.some(x => e.name.endsWith(x))) { const x = OLD_SIDES.find(x => e.name.endsWith(x)), k = e.path.slice(0, -x.length); if (!side.has(k)) side.set(k, e); } else if (IMG_EXT.test(e.name)) imgs.push(e); else if (RAW_EXT.test(e.name)) { raw.push(e.path); imgs.push(e); } else skipped++; }
  // a camera shooting RAW + JPEG writes two files per photo: show the RAW, and keep the JPEG twin only if it was already in the library
  let twins = 0; if (raw.length) { const rawBase = new Set(raw.map(p => p.replace(/\.[^./]+$/, '').toLowerCase()));
    for (let i = imgs.length - 1; i >= 0; i--) { const e = imgs[i]; if (/\.jpe?g$/i.test(e.name) && rawBase.has(e.path.replace(/\.[^./]+$/, '').toLowerCase()) && !byPath.has(e.path)) { imgs.splice(i, 1); twins++; } } }
  let added = 0, k = 0;
  for (const e of imgs) {
    seen.add(e.path); if (e.file) FOLD.files.set(fkey(root.id, e.path), e.file); if (e.h) FOLD.handles.set(fkey(root.id, e.path), e.h);
    let img = byPath.get(e.path);
    if (!img) {
      img = makeImage({ name: e.name.replace(/\.[^.]+$/, '').slice(0, 80), kind: 'user', w: 1500, h: 1000 }); img.dbid = uid();
      img.lib = libMeta({ fsrc: { root: root.id, path: e.path }, blob: null, pending: true, added: Date.now() - k }); img.hist = [{ label: 'From folder ' + root.name, P: cloneP(img.P), t: Date.now() }]; img.hi = 0;
      if (side.has(e.path)) img.lib.sidecar = side.get(e.path);
      S.lib.push(img); added++; FOLD.q.push(img);
    } else { if (img.lib.missing) { img.lib.missing = false; libTile(img); } if (!img.lib.thumb0) FOLD.q.push(img); }
    if (++k % 400 === 0) await yieldNow();
  }
  // a photo gone from the server's photos folder leaves the library; elsewhere it is kept, marked missing, in case the folder comes back
  let missing = 0; const gone = new Set(); for (const [p, img] of byPath) if (!seen.has(p)) { if (root.mode === 'server') gone.add(img); else { img.lib.missing = true; missing++; } }
  if (gone.size) { await dropImages(gone); renderStrip(); syncLibButton(); }
  Object.assign(root, { count: imgs.length, raw: [], rawN: raw.length, twins, skipped, missing, tree: folderTree(imgs.map(e => e.path)), scanned: Date.now() });
  saveRoot(root); renderLibrary(); folderPump(); syncFolders();
  __last.folderScan = { root: root.name, mode: root.mode, images: imgs.length, added, raw: raw.length, twins, skipped, missing, removed: gone.size, sidecars: side.size, ms: Math.round(performance.now() - T) };
  return __last.folderScan;
}
function saveRoot(root) {
  const rec = { id: root.id, name: root.name, mode: root.mode, created: root.created, count: root.count, rawN: root.rawN, twins: root.twins || 0, skipped: root.skipped, missing: root.missing, scanned: root.scanned, sidecars: !!root.sidecars };
  dbPut('folders', rec);
  // the handle in a record of its own: if this browser cannot store it, the folder is still listed, as a snapshot
  if (root.handle && LIB.db) libTx('folders', 'readwrite', st => st.put({ id: root.id + ':h', handle: root.handle })).then(() => { root.kept = true; }, () => { root.kept = false; syncFolders(); });
}
function newRoot(name, mode, handle) { const r = { id: 'f' + uid(), name: String(name || 'Folder').slice(0, 60), mode, handle: handle || null, created: Date.now(), count: 0, rawN: 0, skipped: 0, missing: 0, tree: null, sidecars: false }; FOLD.roots.push(r); return r; }
// ---- the three ways in -------------------------------------------------------------------------------------------
async function addFolder() {
  const sup = folderSupport();
  if (sup.live) {
    try { const h = await window.showDirectoryPicker({ id: STORE_SLUG, mode: 'read' }); return linkHandle(h); }
    catch (e) { if (e && e.name === 'AbortError') return null; __last.folderLiveError = e && (e.name || String(e)); }   // a frame that may not show pickers: fall back
  }
  if (sup.fallback) return pickFolderInput();
  toast('This browser cannot open a folder here. Select the photos instead.'); return null;
}
async function linkHandle(h, existing) {
  const root = existing || newRoot(h.name, 'live', h); root.handle = h; root.mode = 'live'; root.perm = 'granted';
  busyFolder(root, 'Listing ' + root.name + '…'); const st = { n: 0, tick: n => busyFolder(root, 'Listing ' + root.name + '… ' + n + ' files') };
  const list = await listHandle(h, '', [], st); busyFolder(root, null); return syncRoot(root, list);
}
function pickFolderInput(relink) {
  return new Promise(res => {
    const inp = el('input'); inp.type = 'file'; inp.multiple = true; inp.setAttribute('webkitdirectory', ''); inp.hidden = true; inp.id = 'folder-input'; appEl.appendChild(inp);
    inp.onchange = async () => { const files = [...inp.files]; inp.remove(); if (!files.length) { res(null); return; } res(await linkFiles(files, relink)); };
    inp.addEventListener('cancel', () => { inp.remove(); res(null); }); inp.click();
  });
}
async function linkFiles(files, relink) {
  const top = (files[0].webkitRelativePath || files[0].name).split('/')[0] || 'Folder';
  const root = relink || FOLD.roots.find(r => r.mode === 'snapshot' && r.name === top) || newRoot(top, 'snapshot'); root.mode = 'snapshot';
  const list = []; for (let i = 0; i < files.length; i++) { const f = files[i], rp = f.webkitRelativePath || f.name, path = rp.split('/').slice(1).join('/') || f.name; list.push({ path, name: f.name, file: f }); if (i % 2000 === 1999) await yieldNow(); }
  return syncRoot(root, list);
}
export async function linkDropped(entries) {
  const out = []; for (const en of entries) {
    const root = FOLD.roots.find(r => r.mode === 'snapshot' && r.name === en.name) || newRoot(en.name, 'snapshot'); root.mode = 'snapshot';
    busyFolder(root, 'Listing ' + root.name + '…'); const list = await listEntries(en, null, [], { n: 0 }); busyFolder(root, null); out.push(await syncRoot(root, list));
  }
  return out;
}
async function rescanRoot(root) {
  if (root.mode === 'server') return linkServer();
  if (root.mode !== 'live' || !root.handle) { pickFolderInput(root); return null; }
  if (!(await ensurePerm(root, 'read'))) return null; return linkHandle(root.handle, root);
}
async function ensurePerm(root, mode, quiet) {   // quiet: only look (a background job has no click to ask with)
  const h = root.handle; if (!h || !h.queryPermission) return false;
  try { let p = await h.queryPermission({ mode }); if (p !== 'granted' && !quiet) p = await h.requestPermission({ mode }); root.perm = p; syncFolders(); return p === 'granted'; } catch (e) { root.perm = 'denied'; syncFolders(); return false; }
}
// ---- originals, thumbnails, sidecars ------------------------------------------------------------------------------
async function folderFile(fs, quiet) {
  const k = fkey(fs.root, fs.path); if (FOLD.files.has(k)) return FOLD.files.get(k);
  const root = FOLD.roots.find(r => r.id === fs.root); if (root && root.mode === 'server') return serverFile(fs.path);
  if (!root || !root.handle) return null;
  if (root.perm !== 'granted' && !(await ensurePerm(root, 'read', quiet))) return null;
  try { let h = FOLD.handles.get(k); if (!h) { let d = root.handle; const parts = fs.path.split('/'), name = parts.pop(); for (const p of parts) d = await d.getDirectoryHandle(p); h = await d.getFileHandle(name); FOLD.handles.set(k, h); } return await h.getFile(); }
  catch (e) { return null; }
}
async function libOriginal(img) {
  if (img.lib.fsrc) { const f = await folderFile(img.lib.fsrc); if (!f) { const r = FOLD.roots.find(x => x.id === img.lib.fsrc.root); toast(r && r.mode === 'snapshot' ? 'This folder was linked as a snapshot: choose it again (Re-link) to open the original.' : r && r.mode === 'server' ? 'The original is not reachable: is the local server (node serve.mjs) still running?' : 'The original is not reachable: reconnect the folder in the library.', 3600); } return f; }
  return dbGet('blobs', img.lib.blob);
}
function folderPump() {
  if (FOLD.pumping) return; FOLD.pumping = true;
  const step = async () => {
    const img = FOLD.q.shift(); if (!img) { FOLD.pumping = false; syncFolders(); return; }
    try { await folderThumb(img); } catch (e) { console.warn('folder thumb', e); }
    if (FOLD.q.length % 40 === 0) syncFolders();
    setTimeout(step, 0);
  };
  step();
}
async function folderThumb(img) {
  if (S.lib.indexOf(img) < 0 || img.lib.thumb0) return; const f = await folderFile(img.lib.fsrc, true); if (!f) return;
  const isRaw = RAW_EXT.test(f.name); let b, dec = null;
  try { if (isRaw || TIFF_RX.test(f.name) || HEIF_RX.test(f.name) || SVG_RX.test(f.name)) { dec = await decodeOriginal(f, 360, { thumb: true }); b = dec.bmp; } else b = await createImageBitmap(f, { imageOrientation: 'from-image' }); } catch (e) { img.lib.bad = true; img.lib.pending = false; libTile(img); return; }
  // a RAW's size is its developed size, not its preview's
  const big = dec && dec.size; img.w = img.origW = big ? big[0] : b.width; img.h = img.origH = big ? big[1] : b.height; const c = smallCanvas(b, b.width, b.height, 360); if (b.close) b.close();
  img.lib.thumb0 = await blobOf(c, 0.84); img.lib.pending = false; img.lib.stale = false;
  if (dec && dec.exif) img.exif = dec.exif; else if (/\.jpe?g$/i.test(f.name)) { try { img.exif = readExif(await f.slice(0, 393216).arrayBuffer()); } catch (e) {} }
  if (img.lib.sidecar) { await readSidecar(img); delete img.lib.sidecar; }
  libSave(img); libTile(img);
}
async function readSidecar(img) {
  try { const e = img.lib.sidecar, f = e.file || (e.h && await e.h.getFile()); if (!f) return; const j = JSON.parse(await f.text()); if (!j || typeof j !== 'object') return;
    if (j.recipe && typeof j.recipe === 'object') { img.P = sanitizeRecipe(j.recipe); img.hist.push({ label: 'From sidecar', P: cloneP(img.P), t: Date.now() }); img.hi = img.hist.length - 1; img.lib.stale = true; libDirty(img); }
    if (Number.isFinite(j.rating)) img.lib.rating = clamp(Math.round(j.rating), 0, 5); if (j.flag === 1 || j.flag === -1 || j.flag === 0) img.lib.flag = j.flag; if (typeof j.label === 'string' && LABELS.some(l => l[0] === j.label)) img.lib.label = j.label;
    __last.sidecarRead = (__last.sidecarRead || 0) + 1; } catch (e) {}
}
function sidecarQueue(img) {
  const fs = img.lib.fsrc, root = fs && FOLD.roots.find(r => r.id === fs.root); if (!root || !root.sidecars || root.mode !== 'live' || !root.handle) return;
  clearTimeout(FOLD.sideT.get(img.dbid)); FOLD.sideT.set(img.dbid, setTimeout(() => writeSidecar(img, root), 900));
}
async function writeSidecar(img, root) {
  try {
    if (root.wperm !== 'granted') { const p = await root.handle.queryPermission({ mode: 'readwrite' }); root.wperm = p; if (p !== 'granted') return; }
    let d = root.handle; const parts = img.lib.fsrc.path.split('/'), name = parts.pop(); for (const p of parts) d = await d.getDirectoryHandle(p);
    const fh = await d.getFileHandle(name + SIDE_EXT, { create: true }), w = await fh.createWritable();
    await w.write(JSON.stringify({ app: APP_NAME, v: 1, recipe: recipeDiff(curP(img)), rating: img.lib.rating, flag: img.lib.flag, label: img.lib.label, saved: new Date().toISOString() }, null, 1)); await w.close();
    __last.sidecarWrote = (__last.sidecarWrote || 0) + 1;
  } catch (e) { __last.sidecarError = e && (e.name || String(e)); }
}
function sidecarDialog(root) {
  if (root.sidecars) { root.sidecars = false; saveRoot(root); syncFolders(); toast('Sidecar files off. Files already written stay in the folder.'); return; }
  const b = el('div'); b.append(el('p', null, APP_NAME + ' can write a small text file next to each photo you edit in ' + root.name + ', named like photo.jpg' + SIDE_EXT + ', holding the recipe, the stars and the flag.'),
    el('p', 'note', 'Your photos are never changed. Another computer that links this folder reads the edits back. The browser will ask to allow changes in this folder.'));
  const ft = el('div', 'ft'), go = el('button', 'btn pri', 'Write sidecars'); go.type = 'button'; go.id = 'side-go'; ft.appendChild(go);
  go.onclick = async () => { go.disabled = true; let ok = false; try { const p = await root.handle.requestPermission({ mode: 'readwrite' }); root.wperm = p; ok = p === 'granted'; } catch (e) {} closeDialog();
    if (!ok) { toast('Not allowed: sidecar files stay off.'); return; } root.sidecars = true; saveRoot(root); syncFolders(); toast('Edits in ' + root.name + ' are now written next to the photos.'); for (const img of S.lib) if (img.lib.fsrc && img.lib.fsrc.root === root.id && Object.keys(recipeDiff(curP(img))).length) sidecarQueue(img); };
  openDialog('Write sidecar files?', b, ft); go.focus();
}
function unlinkDialog(root) {
  const n = S.lib.filter(i => i.lib.fsrc && i.lib.fsrc.root === root.id).length;
  const b = el('div'); b.append(el('p', null, 'The ' + n.toLocaleString('en-US') + (n === 1 ? ' photo' : ' photos') + ' from ' + root.name + ' leave the library, with the edits made here' + (root.sidecars ? ' (sidecar files already written stay next to the photos)' : '') + '.'), el('p', 'note', 'The files in the folder are not touched.'));
  const ft = el('div', 'ft'), go = el('button', 'btn pri danger', 'Unlink'); go.type = 'button'; go.id = 'unlink-go'; ft.appendChild(go);
  go.onclick = async () => { go.disabled = true; await removeRoot(root); closeDialog(); };
  openDialog('Unlink ' + root.name + '?', b, ft);
}
// take photos out of the library (not the files): their records, thumbnails and open tabs
async function dropImages(gone) {
  for (const img of gone) { clearTimeout(LIB.saveT.get(img.dbid)); clearTimeout(FOLD.sideT.get(img.dbid)); LIB.memRecs.delete(img.dbid); if (img.lib.url) URL.revokeObjectURL(img.lib.url); if (img.lib.url0) URL.revokeObjectURL(img.lib.url0); }
  const keep = S.lib.filter(i => !gone.has(i)); S.lib.length = 0; for (const i of keep) S.lib.push(i); FOLD.q = FOLD.q.filter(i => !gone.has(i)); LIB.jobs = LIB.jobs.filter(i => !gone.has(i));
  if (LIB.db) { try { await libTx('photos', 'readwrite', st => { for (const img of gone) st.delete(img.dbid); }); } catch (e) {} }
  for (const img of [...S.imgs]) if (gone.has(img)) { if (S.cur === img) { const o = S.imgs.find(q => !gone.has(q)); libUnload(img); if (o) selectImage(o); } else libUnload(img); }
}
async function removeRoot(root) {
  // one pass and one transaction, so unlinking thousands of photos is quick
  await dropImages(new Set(S.lib.filter(i => i.lib.fsrc && i.lib.fsrc.root === root.id)));
  for (const k of [...FOLD.files.keys()]) if (k.startsWith(root.id + '/')) FOLD.files.delete(k);
  for (const k of [...FOLD.handles.keys()]) if (k.startsWith(root.id + '/')) FOLD.handles.delete(k);
  if (root.mode === 'server') store.set('serverFolderOff', true);
  FOLD.roots.splice(FOLD.roots.indexOf(root), 1); dbDel('folders', root.id); dbDel('folders', root.id + ':h'); if (LV.folder && LV.folder.root === root.id) LV.folder = null;
  renderStrip(); syncLibButton(); renderLibrary(); syncFolders();
  toast('Unlinked ' + root.name + '. The files in the folder are untouched.');
}
// ---- boot: bring the folders back ---------------------------------------------------------------------------------
async function loadFolders() {
  let recs = [];
  if (LIB.db) { try { recs = await libTx('folders', 'readonly', st => st.getAll()); } catch (e) { recs = []; } } else recs = [...LIB.memFolders.values()];
  const hs = new Map(); for (const r of recs || []) if (r && /:h$/.test(r.id)) hs.set(r.id.slice(0, -2), r.handle);
  for (const r of recs || []) { if (!r || /:h$/.test(r.id)) continue; const root = Object.assign({ handle: hs.get(r.id) || null, tree: null }, r); root.kept = !!root.handle;
    if (root.mode === 'live' && root.handle) { try { root.perm = await root.handle.queryPermission({ mode: 'read' }); } catch (e) { root.perm = 'prompt'; } } else root.perm = 'none';
    root.tree = folderTree(S.lib.filter(i => i.lib.fsrc && i.lib.fsrc.root === root.id).map(i => i.lib.fsrc.path)); FOLD.roots.push(root);
    if (root.mode === 'server') { root.perm = 'offline'; continue; }   // linkServer() below rescans it
    if (root.perm === 'granted') rescanRoot(root); }
  syncFolders(); linkServer();
}
// ---- the photos folder that serve.mjs shares --------------------------------------------------------------------------
// Served from this machine by serve.mjs, the library lists its photos folder (./photos, or --photos) as a folder of its
// own, rescanned on every load and whenever the tab comes back into view, so photos dropped into it just appear, and
// photos removed from it leave the library on the next scan (other folders keep them, marked missing).
// Files are read through the server (read only); Unlink hides it until "Show the photos folder" is pressed.
const SERVER_ROOT = 'fserver';
const onLocalServer = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && /^https?:$/.test(location.protocol);
const serverUrl = path => new URL('photos/' + path.split('/').map(encodeURIComponent).join('/'), location.href);
async function serverFile(path) {
  try { const r = await fetch(serverUrl(path), { cache: 'no-store' }); if (!r.ok) return null; const b = await r.blob(); return new File([b], path.split('/').pop(), { type: b.type || '' }); }
  catch (e) { return null; }
}
async function linkServer() {
  if (!onLocalServer() || store.get('serverFolderOff', false)) return null;
  if (FOLD.serverScan) return FOLD.serverScan;   // one scan at a time, so a photo is never added twice
  const run = (async () => {
    let j = null; try { const r = await fetch(new URL('api/photos', location.href), { cache: 'no-store' }); if (r.ok) j = await r.json(); } catch (e) {}
    let root = FOLD.roots.find(r => r.id === SERVER_ROOT);
    if (!j || !Array.isArray(j.photos)) { if (root) { root.perm = 'offline'; syncFolders(); } return null; }   // opened from another server, or serve.mjs stopped
    const name = String(j.folder || 'photos').split(/[\\/]/).filter(Boolean).pop() || 'photos';
    if (!root) { root = { id: SERVER_ROOT, name, mode: 'server', handle: null, created: Date.now(), count: 0, rawN: 0, skipped: 0, missing: 0, tree: null, sidecars: false }; FOLD.roots.unshift(root); }
    Object.assign(root, { name: name.slice(0, 60), mode: 'server', perm: 'granted' });
    const list = j.photos.filter(p => p && typeof p.path === 'string').map(p => ({ path: p.path, name: p.path.split('/').pop() }));
    return syncRoot(root, list);
  })();
  FOLD.serverScan = run; try { return await run; } finally { FOLD.serverScan = null; }
}
function showServerFolder() { store.del('serverFolderOff'); return linkServer(); }
{ let t = 0; const again = () => { if (document.hidden || !FOLD.roots.some(r => r.id === SERVER_ROOT) || Date.now() - t < 1500) return; t = Date.now(); linkServer(); };
  window.addEventListener('focus', again); document.addEventListener('visibilitychange', again); }
// ---- the sidebar ----------------------------------------------------------------------------------------------------
function busyFolder(root, txt) { root.busy = txt; syncFolders(); }
function buildFolderSide(L) {
  const side = el('aside', 'lside'); side.id = 'lib-side'; side.setAttribute('aria-label', 'Folders'); LIB.side = side;
  L.classList.add('has-side'); L.insertBefore(side, L.querySelector('.lgrid')); syncFolders();
}
function syncFolders() {
  const s = LIB.side; if (!s) return; s.textContent = ''; const pro = appEl.dataset.mode === 'pro'; s.hidden = !pro && !FOLD.roots.length; LIB.el.classList.toggle('side-on', !s.hidden);
  const lh = LIB.el.querySelector('.lhd'); if (lh && lh.offsetHeight) LIB.el.style.setProperty('--sidetop', lh.offsetHeight + 'px');
  const hd = el('div', 'ls-h'); hd.append(el('b', null, 'Folders'));
  const add = el('button', 'btn ln sm'); add.type = 'button'; add.id = 'folder-add'; add.append(icon('folder'), el('span', null, 'Add folder')); add.onclick = addFolder; hd.appendChild(add); s.appendChild(hd);
  const all = el('button', 'ls-i' + (!LV.folder ? ' on' : '')); all.type = 'button'; all.append(el('span', null, 'All photos'), el('i', null, String(S.lib.length))); all.onclick = () => { LV.folder = null; renderLibrary(); syncFolders(); }; s.appendChild(all);
  for (const r of FOLD.roots) {
    const box = el('div', 'ls-root'); box.dataset.root = r.id;
    const head = el('button', 'ls-i root' + (LV.folder && LV.folder.root === r.id && !LV.folder.path ? ' on' : '')); head.type = 'button'; head.append(icon('folder'), el('span', null, r.name), el('i', null, String(r.count || 0)));
    head.onclick = () => { LV.folder = { root: r.id, path: '' }; renderLibrary(); syncFolders(); }; box.appendChild(head);
    const st = el('div', 'ls-st');
    st.textContent = (r.mode === 'server' ? (r.perm === 'granted' ? 'Shared by the local server' : 'Local server not reachable') : r.mode === 'live' ? (r.perm === 'granted' ? 'Live link' : 'Live link, needs your OK again') : 'Snapshot') + (r.rawN ? ' · ' + r.rawN + ' RAW' : '') + (r.twins ? ' (' + r.twins + ' JPEG twins hidden)' : '') + (r.skipped ? ' · ' + r.skipped + ' other files skipped' : '') + (r.missing ? ' · ' + r.missing + ' missing' : '') + (FOLD.q.length && FOLD.pumping ? ' · thumbnails ' + FOLD.q.length + ' to go' : '');
    if (r.busy) st.textContent = r.busy; box.appendChild(st);
    if (r.mode === 'snapshot') box.appendChild(el('p', 'ls-note', 'This browser view cannot keep a live link; choose the folder again to refresh.'));
    if (r.mode === 'live' && r.kept === false) box.appendChild(el('p', 'ls-note', 'This browser could not keep the link: after a reload it will need choosing again.'));
    const acts = el('div', 'ls-acts');
    const btn = (label, fn, id) => { const b = el('button', 'chip', label); b.type = 'button'; if (id) b.id = id + '-' + r.id; b.onclick = fn; acts.appendChild(b); return b; };
    if (r.mode === 'server') btn('Rescan', () => rescanRoot(r), 'folder-rescan');
    else if (r.mode === 'live' && r.perm !== 'granted') btn('Reconnect', () => rescanRoot(r), 'folder-reconnect');
    else if (r.mode === 'live') btn('Rescan', () => rescanRoot(r), 'folder-rescan');
    else btn('Re-link', () => pickFolderInput(r), 'folder-relink');
    if (r.mode === 'live') { const sc = btn(r.sidecars ? 'Sidecars on' : 'Sidecars', () => sidecarDialog(r), 'folder-side'); sc.classList.toggle('on', !!r.sidecars); sc.title = 'Write edits next to the photos (photo.jpg' + SIDE_EXT + ')'; }
    btn('Unlink', () => unlinkDialog(r), 'folder-unlink');
    box.appendChild(acts);
    // RAW files are ordinary photos now (developed by the RAW engine); nothing to explain here
    // the tree, two levels open, with counts
    const tree = el('div', 'ls-tree'); const walk = (node, depth) => { for (const k of [...node.kids.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      const it = el('button', 'ls-i ls-sub' + (LV.folder && LV.folder.root === r.id && LV.folder.path === k.path ? ' on' : '')); it.type = 'button'; it.style.paddingLeft = (14 + depth * 12) + 'px'; it.append(el('span', null, k.name), el('i', null, String(k.n)));
      it.onclick = () => { LV.folder = { root: r.id, path: k.path }; renderLibrary(); syncFolders(); }; tree.appendChild(it); if (depth < 6) walk(k, depth + 1); } };
    if (r.tree) walk(r.tree, 0); box.appendChild(tree); s.appendChild(box);
  }
  if (onLocalServer() && store.get('serverFolderOff', false)) { const b = el('button', 'chip', 'Show the photos folder'); b.type = 'button'; b.id = 'folder-server-show'; b.onclick = showServerFolder; s.appendChild(b); }
  const sup = folderSupport(); const ft = el('p', 'ls-sup'); ft.id = 'folder-support';
  ft.textContent = 'Folder access here: ' + (sup.live ? (sup.framed ? 'live link if this frame allows it, otherwise choose-again' : 'live link') : sup.fallback ? 'choose again to refresh (no live link in this view)' : 'not available') + '.';
  s.appendChild(ft);
}
const inFolder = img => { const f = LV.folder; if (!f) return true; const s = img.lib.fsrc; return !!s && s.root === f.root && (!f.path || s.path === f.path || s.path.startsWith(f.path + '/')); };
bindLibraryUI({ toast, busy, renderStrip, libOriginal, loadFolders, inFolder, buildFolderSide, renderLibFoot });
bindLibraryBar({ toast, renderStrip, libOriginal, cullAvailable, cullDialog, SET_MAX, openSet });
// registered after 86-keys has defined the command list
setTimeout(() => CMD_EXTRA.push(() => libVisible() ? [{ g: 'Library', name: 'Add folder…', keys: '', run: addFolder }, { g: 'Library', name: 'Test folder access', keys: '', run: () => { const r = folderSupport(); toast('Folder access: ' + r.path + '. Live picker ' + (r.live ? 'present' : 'absent') + (r.framed ? ', in a frame' : '') + '.', 4200); } }] : []), 0);
// ============================================================================
// Claude as retoucher: the editing tools (makeTools) are in js/ui/tools.js. Auto, copy/paste, share link, export and the dialogs are in js/ui/actions.js
// ============================================================================
bindActions({ LV, SYNC_GROUPS, claudeOK, canReplay, endIntro, exportReplay, renderLibFoot, sceneGuess, subjectLift, toast, writeAlt });
bindTools({ P1000, outToSrc, growRegion, placeGrown, renderStrip });
// ============================================================================
// The first thirty seconds, and the parts people share: now js/ui/onboarding.js. What stays here: the heal tool's
// pointer handling and drawExtra, and the Q and P keys (their listener order matters).
// ============================================================================
bindOnboarding({ applyDevelop, CL, claudeLooks, critique, endIntro, folderFile, hint, toast });
let healHover = null, healDrag = null;
viewEl.addEventListener('pointermove', e => { if (S.tool !== 'heal') return; const r = viewEl.getBoundingClientRect(); healHover = [e.clientX - r.left, e.clientY - r.top];
  if (healDrag) { const s = scr2src(healHover[0], healHover[1]), o = healDrag.o, d = [s[0] - healDrag.s0[0], s[1] - healDrag.s0[1]]; if (Math.hypot(d[0], d[1]) > 0.002) healDrag.moved = true;
    if (healDrag.what === 'src') { o.dx = clamp(healDrag.d0[0] + d[0], -0.5, 0.5); o.dy = clamp(healDrag.d0[1] + d[1], -0.5, 0.5); }
    else { o.x = clamp(healDrag.p0[0] + d[0], 0, 1); o.y = clamp(healDrag.p0[1] + d[1], 0, 1); }
    invalidate(0); }
  schedule(); });
viewEl.addEventListener('pointerleave', () => { healHover = null; schedule(); });
viewEl.addEventListener('pointerup', () => { if (!healDrag) return; const h = healDrag; healDrag = null;
  if (!h.moved && h.what === 'spot') { state.P.spots.splice(state.P.spots.indexOf(h.o), 1); invalidate(0); commit('Heal spot removed'); return; }   // a click on a spot, without moving, removes it
  if (h.moved) commit(h.what === 'src' ? 'Heal source moved' : 'Heal spot moved'); });
viewEl.addEventListener('pointerdown', e => {
  if (S.tool !== 'heal' || e.button || e.target.closest('#toolbar2,#ask,#cta,#scope')) return; e.stopImmediatePropagation(); e.preventDefault();
  const r = viewEl.getBoundingClientRect(), s = scr2src(e.clientX - r.left, e.clientY - r.top); if (s[0] < -0.2 || s[0] > 1.2 || s[1] < -0.2 || s[1] > 1.2) return;
  try { viewEl.setPointerCapture(e.pointerId); } catch (er) {}
  const asp = S.cur.w / S.cur.h, hs = state.P.spots.findIndex(o => Math.hypot((o.x + o.dx - s[0]) * asp, o.y + o.dy - s[1]) < o.r), hit = state.P.spots.findIndex(o => Math.hypot((o.x - s[0]) * asp, o.y - s[1]) < o.r);
  if (hit >= 0) { const o = state.P.spots[hit]; healDrag = { what: 'spot', o, s0: s, p0: [o.x, o.y] }; return; }
  if (hs >= 0) { const o = state.P.spots[hs]; healDrag = { what: 'src', o, s0: s, d0: [o.dx, o.dy] }; return; }
  if (s[0] < 0 || s[0] > 1 || s[1] < 0 || s[1] > 1) return;
  if (state.P.spots.length >= MAX_SPOTS) { toast('That is ' + MAX_SPOTS + ' spots, the limit. Remove one to add another.'); return; }
  const rr = S.healSize / 100, src = healSource(S.cur, s[0], s[1], rr), o = { x: s[0], y: s[1], r: rr, dx: src.dx, dy: src.dy, g: src.g }; if (S.healMode === 'clone') { o.c = 1; o.g = 1; }
  state.P.spots.push(o); invalidate(0); commit(S.healMode === 'clone' ? 'Clone spot' : 'Heal spot');
}, true);
function drawExtra() { // heal circles, drawn over the overlay canvas
  if (S.tool !== 'heal' || !S.cur) return; const x = ovc.getContext('2d'), d = DPR(); x.save(); x.setTransform(d, 0, 0, d, 0, 0);
  const vr = viewRect(), rad = r => { const a = src2scr([0.5, 0.5]), b = src2scr([0.5, 0.5 + r]); return Math.hypot(a[0] - b[0], a[1] - b[1]); };
  x.lineWidth = 1.2;
  for (const o of state.P.spots) { const a = src2scr([o.x, o.y]), b = src2scr([o.x + o.dx, o.y + o.dy]), R = rad(o.r);
    x.strokeStyle = 'rgba(0,0,0,.6)'; x.beginPath(); x.arc(a[0], a[1], R + 1, 0, 6.2832); x.stroke();
    x.strokeStyle = o.c ? '#ffd58a' : '#fff'; x.beginPath(); x.arc(a[0], a[1], R, 0, 6.2832); x.stroke();
    x.setLineDash([3, 3]); x.beginPath(); x.arc(b[0], b[1], R, 0, 6.2832); x.moveTo(a[0], a[1]); x.lineTo(b[0], b[1]); x.stroke(); x.setLineDash([]); }
  if (healHover) { x.strokeStyle = 'rgba(255,255,255,.85)'; x.beginPath(); x.arc(healHover[0], healHover[1], rad(S.healSize / 100), 0, 6.2832); x.stroke(); }
  x.restore();
}
// Q heal, P soft proof
window.addEventListener('keydown', e => { if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '') || state.dlgEl || libVisible()) return; const k = e.key.toLowerCase(); if (k === 'q') setTool(S.tool === 'heal' ? 'view' : 'heal'); else if (k === 'p' && GL) setProof(!S.proof); });
bindPalette({ applyDevelop, closeLibrary, compareBase, libExportDialog, libMatchDialog, libSelAll, libSelBy, libSelInvert, libSelNone, libSyncDialog, openLibrary, openSet, setBefore, setClip, setCull, setDrawer, setMobileTab, setPanels, setRightTab, setScope, setSplit, setTheme, LIB_SEL_BY, LTABS, LV, MTABS, RTABS, libVisible });
bindPhotoMenu({ toast, libDeleteDialog, applySync, renderLibrary, libOpen, openImg });

bindCull({ toast, libOriginal, libTile, curP, withPhoto, setSheet, claudeJSON, clMsg, libVisible, renderLibrary, stripList, rateCur });
CMD_EXTRA.push(() => {
  const sel = libVisible() && LV.selecting && LV.sel.size >= 2;
  return sel ? [{ g: 'Library', name: 'Compare selected', keys: '', run: () => openCompare([...LV.sel]) }, { g: 'Library', name: 'Survey selected', keys: '', run: () => openSurvey([...LV.sel]) }] : [];
});
bindBatch({ LV, libFiltered, libStats, libTile, curP, warmOf, cloneV, withPhoto, deliver, claudeJSON, clMsg, toast, renderLibrary });
CMD_EXTRA.push(() => libVisible() ? [{ g: 'Library', name: 'Undo the last batch', keys: MODK + ' Z', run: batchUndo, when: () => LIBU.length > 0 }].filter(c => c.when()) : []);
bindRefine({ toast, busy, geodesic, sourcePixels, showMasksPanel });
CMD_EXTRA.push(() => S.cur && !libVisible() && appEl.dataset.mode === 'pro' && GL ? [
  { g: 'Masks', name: 'Select skin', keys: '', run: () => { addDetected('skin'); } },
  { g: 'Masks', name: 'Select sky (refined)', keys: '', run: () => { addDetected('sky'); } },
  { g: 'Masks', name: 'Select subject (refined)', keys: '', run: () => { addDetected('subject'); } },
  { g: 'Masks', name: 'Refine mask edge', keys: '', run: refineSel, when: () => !!(selMask() && selMask().raster) },
  { g: 'Masks', name: 'Overlay: red', keys: '', run: () => setOvMode('red') }, { g: 'Masks', name: 'Overlay: white on black', keys: '', run: () => setOvMode('bw') }, { g: 'Masks', name: 'Overlay: marching edge', keys: '', run: () => setOvMode('edge') }
].filter(c => !c.when || c.when()) : []);

// ============================================================================
// Theme
// ============================================================================
export function setTheme(t) { appEl.dataset.theme = t === 'light' ? 'light' : 'dark'; store.set('theme', appEl.dataset.theme); const b = $('#b-theme'); if (b) b.classList.toggle('on', t === 'light'); document.querySelectorAll('#simple .dialw').forEach(d => d.draw && d.draw()); schedule(); }

// ---- test hooks: inert unless a test calls them -----------------------------------------------------------------
window.__app = {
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
// ---- agent hooks (js/ui/agent-hooks.js): agent/vignette-webmcp.js imports them; the tests read the same object here
bindAgentHooks({ REDUCE_MOTION0 });
window.__vignetteAgent = agentHooks;
