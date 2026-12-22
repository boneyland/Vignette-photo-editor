// The agent hooks: what agent/vignette-webmcp.js needs to offer the editor's tools to AI agents (it imports agentHooks;
// the tests read the same object through tests/hooks.mjs). Moved out of vignette.js without changes.

import { S, state, LIB } from '../core/state.js';
import { VL } from '../layers.js';
import { E, GL } from '../app/gl.js';
import { mainPipe, snapPipe, renderMain, cmpSnapP } from '../app/render.js';
import { stackPhotos } from '../app/stacking.js';
import { renderExport } from '../app/export.js';
import { openFiles } from '../app/photos.js';
import { addLayer } from './layers-panel.js';
import { stateForClaude, renditionBlob } from './claude.js';
import { showTools } from './onboarding.js';
import { makeTools } from './tools.js';
import { REDUCE_MOTION0 } from './view.js';

// ---- agent hooks: what agent/vignette-webmcp.js needs to offer the editor's tools to any AI agent over WebMCP ------
export const agentHooks = {
  tools: log => showTools(makeTools(log || (() => {}))), // the same tools the in-app Claude uses
  state: () => stateForClaude(),
  current: () => (S.cur ? { name: S.cur.name, width: S.cur.w, height: S.cur.h, history_step: S.cur.hi, webgl2: !!GL } : null),
  open: files => openFiles(files).then(() => {}),
  // files: File or Blob objects, or { name, get: async () => blob } to read each original only when it is decoded
  stack: (files, o) =>
    stackPhotos(
      [...files].map(f =>
        typeof f.get === 'function'
          ? { name: String(f.name || 'Photo').replace(/\.[a-z0-9]+$/i, ''), get: f.get }
          : { name: String(f.name || 'Photo').replace(/\.[a-z0-9]+$/i, ''), blob: f },
      ),
      o,
    ), // the stacked photo opens; resolves { report, skipped, photo }
  // a picture as a new image layer over the current photo; o: { preset, blend, opacity, mask, name, on }. Resolves the layer's state,
  // or null; on: the photo it is for, as photo() gave it, so that it does not land on one opened while the picture was fetched
  photo: () => S.cur,
  layerPresets: () => VL.PRESETS.map(p => ({ id: p.id, name: p.name, tip: p.tip, mask: p.mask })),
  layerBlends: () => VL.BLENDS.map(b => b[0]),
  addLayer: (file, o) => addLayer(file, o).then(L => (L ? stateForClaude().layers.find(l => l.index === state.P.layers.indexOf(L)) : null)),
  preview: long => renditionBlob(long),
  render: o => renderExport(o),
  ready: () => LIB.ready,
  setInstant(on) {
    state.reduceMotion = !!on || state.instantMode;
  }, // for one call (a hidden tab) or a test; off returns to the mode
  // instant mode itself (?instant=1, the set_instant tool): stays until changed or the page reloads. The OS's reduced motion keeps it on
  instantMode(on) {
    if (on != null) {
      state.instantMode = !!on || REDUCE_MOTION0;
      state.reduceMotion = state.instantMode;
    }
    return { instant: state.instantMode, reduced_motion_preference: REDUCE_MOTION0 };
  },
  // the Before and After frames of the view as rendered (RGBA, w x h), for tests
  beforeAfter() {
    if (!GL || !mainPipe.fin) return null;
    renderMain(0);
    return { w: mainPipe.w, h: mainPipe.h, before: E.readBefore(mainPipe), after: E.readFinal(mainPipe) };
  },
  // the snapshot compared in the split (its frame as rendered) and the current frame, for tests
  snapCompare() {
    if (!GL || !mainPipe.fin || !cmpSnapP()) return null;
    state.snapKey = '';
    renderMain(0);
    return { w: mainPipe.w, h: mainPipe.h, snap: E.readFinal(snapPipe), after: E.readFinal(mainPipe), name: S.cmpSnap?.snap?.name }; // no name for the base photo
  },
};
