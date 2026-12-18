import { DEMO_ORDER } from './core/demo.js';
import { MASK_RES, LUT_N, PIVOT, APP_NAME, APP_SLUG, LOOK_AMT0 } from './core/constants.js';
import { clamp, lerp, $, el, icon } from './core/util.js';
import { store, S, state, LIB, RAW, FMT, __last, STORE_SLUG, OLD_SLUG } from './core/state.js';
import { bindModel, DEF, DEVELOP_KEYS, FRAME_ASPECTS, FRAME_STYLES, LOOKS, MAX_SPOTS, MOODS, TEXT_FONTS, aspectValue, autoParams, boxBlur, buildLut, cloneP, cropInside, decodeRecipe, effective, encodeRecipe, film, frameSize, invFilm, m3inv, moodOf, newP, outSize, printLevels, printPeaks, printRange, printTone, rangeOf, recipeDiff, sanitizeRecipe, skinMask, subjectMask, toLin, toSRGB, wbFromColor, wbGain } from './core/model.js';
import { skyMask, findHorizon, healSource, readExif } from './core/analysis.js';
import { glc, E, GL } from './app/gl.js';
import { screenEst, descreenRows, screenFor } from './app/cleanup.js';
import { ovc, viewEl, appEl, phoneMQ, coarse, DPR, PROXY_MAX, mainPipe, thumbPipe, pipeB, snapPipe, syncAll, cropMode, stageFor, invalidate, schedule, viewSize, fullOut, fitZoom, curZoom, viewRect, clampPan, previewSize, syncMasks, devIdentity, renderWith, cmpSnapP, renderMain, showOverlayNow, stepTweens, bindRender } from './app/render.js';
import { LABELS, uid, libTx, dbPut, dbGet, dbDel, libMeta, libSave, smallCanvas, blobOf, libDirty, libCanvas, bindLibrary } from './app/library.js';
import { RAW_RX, isRawFile, decodeRaw, embeddedJpegs, fitRawCurve } from './app/raw.js';
import { decodeOriginal, applyCov, TIFF_RX, HEIF_RX, SVG_RX, svgDoc, svgSize, svgMax, isTiffFile, isHeifFile } from './app/formats.js';
import { baseFor, freeBase, bindStacking } from './app/stacking.js';
import { canvasBlob, composePair, exifSegment, exportDims, exportName, renderExport, renderTiledSync, bindExport } from './app/export.js';
import { crc32, makeZip } from './app/zip.js';
import { makeImage, demoPlaceholder, SAMPLE_SWAP, addSample, addDemo, openFiles, selectImage, bindPhotos } from './app/photos.js';
import { cpuRender, render2D, view2D, small2D } from './app/fallback2d.js';
import { ibtn, syncModDots, lumHist } from './ui/components.js';
import { frameLayout, rrect, MONO_STACK, frameOnScreen, drawFrameOverlay, composeFrame, loadFonts, buildFramePane, addText, TPL, applyTemplate, refreshTemplateTiles, buildFrameSection, bindFrames } from './ui/frames.js';
import { selMask, setTool, addMask, buildMasks, maxCrop, buildGeo, Hcur, scr2out, out2scr, scr2src, src2scr, proxyColorAt, setZoom, zoomFit, zoom100, brushRadiusSrc, stamp, gizmoHit, radialHandles, cropHit, dragCrop, bindMasks } from './ui/masks.js';
import { addLayer, buildLayers, drawLayerBox, layerDown, layerMove, bindLayersPanel } from './ui/layers-panel.js';
import { bindRefine, refineRaster, applyEdge, refineSel, placeRefined, addDetected, maskCover, snapStroke, setOvMode, buildMaskEdge, rasterToGrid } from './ui/refine.js';
import { drawOverlay, wipeStart, wipeEnd, stepWipe, wipeUniform, targetStart, lightUp, shimmer, stepFx, stepInertia, drawDirect, bindInteractions } from './ui/interactions.js';
import { syncAskPanel, toggleClaude, showAsk, askUI, askDetails, askClaude, mockSample, askIsBusy, askReset, bindClaude } from './ui/claude.js';
import { openStory, openCarousel, bindTemplates } from './ui/templates.js';
import { SFX, sfx, setSound, dial, stripLooks, lookThumbDone, buildCells, layoutStrip, glideTo, nudgeStrip, buildSimple, setSTool, setMode, showInvite, inviteThumbs, hideInvite, bindSimple } from './ui/simple.js';
import { MY_FAM, loadSavedLooks, makeVibe, openVibe, attachPhotoLooks, bindVibe } from './ui/vibe.js';
import { bindPhotoMenu, edited, resetEdits, deletePhoto, pasteMany, resetMany, photoMenu } from './ui/photo-menu.js';
import { runAuto, openDialog, closeDialog, openAbout, openRelay, recipeCode, applyCode, openShare, renderCanvas, openExport, CLIP_DEFAULT, groupList, copySettings, pasteGroups, pasteSettings, bindActions } from './ui/actions.js';
import { commit, afterChange, undo, redo, bindHistory } from './app/history.js';
import { cap, ctaChips, syncCta, sceneGuess, developShow, subjectLift, fixRecipe, showTools, ruleVersions, threeVersions, canReplay, exportReplay, blurBackground, autoLevel, setProof, fileFacts, openInfo, readoutExtra, bindOnboarding } from './ui/onboarding.js';
import { layerTex, layerTexes, layerSource, trimLayerTex, sharpLayersAt, layersReady } from './app/layer-tex.js';
import { bindKeyboard, setPanels, hPanNote, hHeld, setSplit, setBefore, setClip, rateCur } from './ui/keyboard.js';
import { bindCull, focusSharp, sharpBadges, claudeCull, closeCmp, openCompare, openSurvey, setCull, syncCullBadge } from './ui/cull.js';
import { bindLibraryUI, libUnload, libTrimOpen, libOpen, LV, openLibrary, closeLibrary, libVisible, syncLibNote, syncLibButton, libFiltered, renderLibrary, libTile, setLibSelecting, libSelAll, libSelNone, libSelInvert, libSelBy, LIB_SEL_BY, libSetMeta } from './ui/library.js';
import { bindLibraryBar, renderLibFoot, SYNC_GROUPS, applySync, libSyncDialog, libStats, matchLook, libMatchDialog, libQuick, libDeleteDialog, withPhoto, libExportDialog, deliver } from './ui/library-bar.js';
import { bindBatch, LIBU, batchScope, batchValidate, batchRules, batchPreview, batchApply, batchUndo, openBatch } from './ui/batch.js';
import { bindTools, makeTools, vecState } from './ui/tools.js';
import { agentHooks, bindAgentHooks } from './ui/agent-hooks.js';
import { bindPanels, drawCurve, lookCanvas, applyDevelop, presetCode, importPresetCode, renderHistory, renderSnaps, stripList, openImg, renderStrip } from './ui/panels.js';
import { LTABS, RTABS, MTABS, setDrawer, setRightTab, setMobileTab, cropTab, layout, rtabIs, showMasksPanel } from './ui/layout.js';
import { syncClaudeUI, ghostArm, objectAt, ghostClear, pointDone, pointNote, selectByDescription, openReference, suggestPresetName, pickFile, sharpExpo, claudeJSON, clMsg, cullAvailable, cullDialog, claudeOK, writeAlt, P1000, outToSrc, placeGrown, CL, claudeLooks, critique, sourcePixels, applyReference, zoneStats, registerClaudeLooks, statsOfBlob, bindAssist } from './ui/assist.js';
import { geodesic, growRegion, bindRegion } from './core/region.js';
import { lookTransfer } from './core/look-transfer.js';
import { curP } from './app/photos.js';
import { bindSet, SET_MAX, warmOf, cloneV, setSheet, setPlanRule, setPlanClaude, setAccept, setExport, openSet } from './ui/set.js';
import { CMD_EXTRA, MODK, commands, fuzzy, focusSlider, openPalette, openKeys, bindPalette } from './ui/palette.js';
// keeps --toph equal to the top bar height (ran inline before the editor script)
(()=>{const t=document.getElementById('top');if(!t||!window.ResizeObserver)return;new ResizeObserver(()=>document.documentElement.style.setProperty('--toph',t.offsetHeight+'px')).observe(t);})();
bindModel({ E, GL, layerTex, screenFor });
bindRegion({ sourcePixels });
bindAssist({ toast, endIntro, hint });
bindVibe({ toast, pickFile, openDialog, closeDialog, buildCells, layoutStrip, registerClaudeLooks, lookCanvas, lookTransfer, statsOfBlob, zoneStats, claudeJSON, clMsg });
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
bindKeyboard({ endIntro, setScope });
bindLayersPanel({ toast, busy, pickFile, hint, setRightTab, setMobileTab, rtabIs, layerSource, layerTexes, trimLayerTex });

export function setScope(m) { S.scope = m; $('#scope-mode').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.m === m)); scopeDirty = true; schedule(); }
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
bindSet({ toast });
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
