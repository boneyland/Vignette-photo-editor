// Fills core/hooks.js once: the names a module needs but cannot import (an import would make a cycle, or app/ would reach
// up into ui/). Step 4.13 replaced the bind*() calls of step 4.11 with these hooks. js/main.js imports this module first, so the
// hooks are filled before js/pwa.js, the agent script and boot run.
// The imports are in the old evaluation order on purpose: modules register listeners when they run, and the order of those matters.
import './core/demo.js';
import './core/constants.js';
import './core/util.js';
import './core/state.js';
import './core/model.js';
import './core/analysis.js';
import { E, GL } from './app/gl.js';
import { screenFor } from './app/cleanup.js';
import './app/render.js';
import './app/library.js';
import './app/raw.js';
import './app/formats.js';
import { baseFor, freeBase } from './app/stacking.js';
import './app/export.js';
import './app/zip.js';
import { makeImage } from './app/photos.js';
import { render2D } from './app/fallback2d.js';
import { syncModDots } from './ui/components.js';
import { composeFrame } from './ui/frames.js';
import { dropTool, fillAutoMasks, setTool } from './ui/masks.js';
import { layerCommands, selectionToLayer } from './ui/layers-panel.js';
import { noRoomFor, pushRegion, regionMask, selBar } from './ui/selection.js';
import { addDetected, buildMaskEdge, refineRaster } from './ui/refine.js';
import { lightUp, shimmer } from './ui/interactions.js';
import { showAsk } from './ui/claude.js';
import './ui/templates.js';
import { sfx, dial, buildCells, layoutStrip, hideInvite } from './ui/simple.js';
import { attachPhotoLooks } from './ui/vibe.js';
import './ui/photo-menu.js';
import { openDialog, closeDialog, renderCanvas } from './ui/actions.js';
import './app/history.js';
import {
  cap,
  ctaChips,
  syncCta,
  sceneGuess,
  developShow,
  subjectLift,
  showTools,
  canReplay,
  exportReplay,
  blurBackground,
  autoLevel,
} from './ui/onboarding.js';
import { layerTex } from './app/layer-tex.js';
import { setPanels, hPanNote, hHeld, setSplit, setBefore, setClip, rateCur } from './ui/keyboard.js';
import { setCull, syncCullBadge } from './ui/cull.js';
import {
  libUnload,
  libLeave,
  libTrimOpen,
  libOpen,
  LV,
  openLibrary,
  closeLibrary,
  libVisible,
  syncLibNote,
  syncLibButton,
  libFiltered,
  libStill,
  renderLibrary,
  libTile,
  libSelAll,
  libSelNone,
  libSelInvert,
  libSelBy,
  LIB_SEL_BY,
} from './ui/library.js';
import {
  renderLibFoot,
  SYNC_GROUPS,
  applySync,
  libSyncDialog,
  libStats,
  libMatchDialog,
  libDeleteDialog,
  withPhoto,
  libExportDialog,
  deliver,
} from './ui/library-bar.js';
import { LIBU } from './ui/batch.js';
import { makeTools, vecState } from './ui/tools.js';
import './ui/agent-hooks.js';
import { lookCanvas, applyDevelop, renderHistory, renderSnaps, openImg, renderStrip } from './ui/panels.js';
import { LTABS, RTABS, MTABS, setDrawer, setRightTab, setMobileTab, cropTab, layout, rtabIs, showMasksPanel, setTheme } from './ui/layout.js';
import {
  syncClaudeUI,
  ghostArm,
  objectAt,
  ghostClear,
  pointDone,
  pointNote,
  selectByDescription,
  openReference,
  suggestPresetName,
  pickFile,
  claudeJSON,
  clMsg,
  claudeOK,
  writeAlt,
  CL,
  claudeLooks,
  critique,
  sourcePixels,
  zoneStats,
  registerClaudeLooks,
  statsOfBlob,
} from './ui/assist.js';
import './core/region.js';
import './core/look-transfer.js';
import { sidecarQueue } from './app/folders.js';
import { buildFolderSide, syncFolders, inFolder } from './ui/folders.js';
import { SET_MAX, warmOf, cloneV, setSheet, openSet } from './ui/set.js';
import './ui/palette.js';
import { toast, busy } from './ui/toast.js';
import { hint, openedHint, endIntro } from './ui/intro.js';
import { frame, drawOver, compareSnap, compareBase, readoutAt, scopeFresh, setScope } from './ui/view.js';
import { svgSizeDialog } from './ui/svg-size.js';
import './ui/heal.js';
import './ui/status.js';
import { fillHooks } from './core/hooks.js';

// the hooks' type (core/hooks.js casts its object to it), so a hook is checked as the function it is
/** @typedef {typeof filled} Hooks */
const filled = {
  E,
  GL,
  screenFor,
  baseFor,
  freeBase,
  makeImage,
  render2D,
  syncModDots,
  composeFrame,
  selectionToLayer,
  layerCommands,
  fillAutoMasks,
  setTool,
  dropTool,
  selBar,
  noRoomFor,
  regionMask,
  pushRegion,
  addDetected,
  buildMaskEdge,
  refineRaster,
  lightUp,
  shimmer,
  showAsk,
  sfx,
  dial,
  buildCells,
  layoutStrip,
  hideInvite,
  attachPhotoLooks,
  openDialog,
  closeDialog,
  renderCanvas,
  cap,
  ctaChips,
  syncCta,
  sceneGuess,
  developShow,
  subjectLift,
  showTools,
  canReplay,
  exportReplay,
  blurBackground,
  autoLevel,
  layerTex,
  setPanels,
  hPanNote,
  hHeld,
  setSplit,
  setBefore,
  setClip,
  rateCur,
  setCull,
  syncCullBadge,
  libUnload,
  libLeave,
  libTrimOpen,
  libOpen,
  LV,
  openLibrary,
  closeLibrary,
  libVisible,
  syncLibNote,
  syncLibButton,
  libFiltered,
  libStill,
  renderLibrary,
  libTile,
  libSelAll,
  libSelNone,
  libSelInvert,
  libSelBy,
  LIB_SEL_BY,
  renderLibFoot,
  SYNC_GROUPS,
  applySync,
  libSyncDialog,
  libStats,
  libMatchDialog,
  libDeleteDialog,
  withPhoto,
  libExportDialog,
  deliver,
  LIBU,
  makeTools,
  vecState,
  lookCanvas,
  applyDevelop,
  renderHistory,
  renderSnaps,
  openImg,
  renderStrip,
  LTABS,
  RTABS,
  MTABS,
  setDrawer,
  setRightTab,
  setMobileTab,
  cropTab,
  layout,
  rtabIs,
  showMasksPanel,
  setTheme,
  syncClaudeUI,
  ghostArm,
  objectAt,
  ghostClear,
  pointDone,
  pointNote,
  selectByDescription,
  openReference,
  suggestPresetName,
  pickFile,
  claudeJSON,
  clMsg,
  claudeOK,
  writeAlt,
  CL,
  claudeLooks,
  critique,
  sourcePixels,
  zoneStats,
  registerClaudeLooks,
  statsOfBlob,
  sidecarQueue,
  buildFolderSide,
  syncFolders,
  inFolder,
  SET_MAX,
  warmOf,
  cloneV,
  setSheet,
  openSet,
  toast,
  busy,
  hint,
  openedHint,
  endIntro,
  frame,
  drawOver,
  compareSnap,
  compareBase,
  readoutAt,
  scopeFresh,
  setScope,
  svgSizeDialog,
};
fillHooks(filled);
