// Named slots for the names a module needs but cannot import (docs/es-modules-migration.md, step 4.13): an import
// would make a cycle, or a lower layer (core/, app/) would reach up into one above it (app/, ui/). A module calls
// hooks.toast(...) and so on; js/wiring.js fills every slot once, after all modules have run and before boot.
// Reading a slot before then throws with its name. Each line lists the slots whose names live in that module.
const SLOTS = [
  'E GL', // app/gl.js
  'screenFor', // app/cleanup.js
  'render2D', // app/fallback2d.js
  'sidecarQueue', // app/folders.js
  'layerTex', // app/layer-tex.js
  'makeImage', // app/photos.js
  'baseFor freeBase', // app/stacking.js
  'openDialog closeDialog renderCanvas', // ui/actions.js
  'sourcePixels pickFile registerClaudeLooks statsOfBlob zoneStats claudeJSON clMsg objectAt ghostClear pointDone pointNote syncClaudeUI selectByDescription ghostArm openReference suggestPresetName claudeOK writeAlt CL claudeLooks critique', // ui/assist.js
  'LIBU', // ui/batch.js
  'showAsk', // ui/claude.js
  'syncModDots', // ui/components.js
  'syncCullBadge setCull', // ui/cull.js
  'syncFolders inFolder buildFolderSide', // ui/folders.js
  'composeFrame', // ui/frames.js
  'shimmer lightUp', // ui/interactions.js
  'endIntro hint openedHint', // ui/intro.js
  'hPanNote hHeld setSplit setBefore setClip setPanels rateCur', // ui/keyboard.js
  'cropTab setMobileTab layout setRightTab rtabIs setDrawer setTheme LTABS MTABS RTABS showMasksPanel', // ui/layout.js
  'deliver withPhoto renderLibFoot SYNC_GROUPS libExportDialog libMatchDialog libSyncDialog libDeleteDialog applySync libStats', // ui/library-bar.js
  'syncLibNote libTile syncLibButton libVisible renderLibrary libTrimOpen closeLibrary libUnload libLeave LV libSelAll libSelBy libSelInvert libSelNone openLibrary LIB_SEL_BY libOpen libFiltered libStill', // ui/library.js
  'selectionToLayer layerCommands', // ui/layers-panel.js
  'setTool dropTool fillAutoMasks', // ui/masks.js
  'selBar noRoomFor regionMask pushRegion', // ui/selection.js
  'cap ctaChips developShow showTools syncCta blurBackground autoLevel canReplay exportReplay sceneGuess subjectLift', // ui/onboarding.js
  'lookCanvas renderSnaps renderHistory renderStrip applyDevelop openImg', // ui/panels.js
  'addDetected buildMaskEdge refineRaster', // ui/refine.js
  'SET_MAX openSet setSheet warmOf cloneV', // ui/set.js
  'buildCells layoutStrip dial hideInvite sfx', // ui/simple.js
  'svgSizeDialog', // ui/svg-size.js
  'busy toast', // ui/toast.js
  'makeTools vecState', // ui/tools.js
  'attachPhotoLooks', // ui/vibe.js
  'frame drawOver compareBase readoutAt scopeFresh compareSnap setScope', // ui/view.js
]
  .join(' ')
  .split(' ');

export const hooks = /** @type {import('../wiring.js').Hooks} */ ({});
for (const name of SLOTS)
  Object.defineProperty(hooks, name, {
    enumerable: true,
    configurable: true,
    get() {
      throw new Error(`hooks.${name} is not filled yet (js/wiring.js fills the hooks once every module has run)`);
    },
  });

// called once, by js/wiring.js, with every slot
export function fillHooks(o) {
  const unknown = Object.keys(o).filter(k => !SLOTS.includes(k)),
    missing = SLOTS.filter(k => !(k in o));
  if (Object.isFrozen(hooks)) throw new Error('fillHooks() was called twice');
  if (unknown.length || missing.length)
    throw new Error(
      'fillHooks(): ' + [unknown.length && 'not a hook: ' + unknown.join(', '), missing.length && 'missing: ' + missing.join(', ')].filter(Boolean).join('; '),
    );
  for (const name of SLOTS) Object.defineProperty(hooks, name, { enumerable: true, value: o[name] });
  Object.freeze(hooks);
}
