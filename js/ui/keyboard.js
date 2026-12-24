import { clamp, $ } from '../core/util.js';
import { store, S, state, curPhoto } from '../core/state.js';
import { appEl, isPhone, viewRect, syncAll, invalidate, schedule } from '../app/render.js';
import { libSave } from '../app/library.js';
import { dropReward, undo, redo } from '../app/history.js';
import { zoomFit, zoom100, setTool, buildToolbar2, dropTool, toggleTool, restTool } from './masks.js';
import { hoverAt, wipeStart, wipeEnd } from './interactions.js';
import { closeDialog, openExport, runAuto, copySettings, pasteSettings } from './actions.js';
import { openKeys } from './palette.js';
import { libKey, libTile, openLibrary, closeLibrary, libVisible } from './library.js';
import { askShown, askDismiss, toggleClaude } from './claude.js';
import { cap } from './onboarding.js';
import { renderSnaps, stripList, openImg } from './panels.js';
import { setCull, cullFlash, syncCullBadge } from './cull.js';
import { endIntro } from './intro.js';
import { selKey } from './selection.js';
import { hooks } from '../core/hooks.js';

// ---- keyboard ----------------------------------------------------------------------------------------------------
// ---- side panels: hide either one, or both with Ctrl/⌘ + . (Shift: the filmstrip too) ----
export function setPanels(l, r, strip) {
  const c = appEl.classList;
  c.toggle('hide-l', !!l);
  c.toggle('hide-r', !!r);
  if (strip !== undefined) c.toggle('hide-strip', !!strip);
  try {
    store.set('panels', [!!l, !!r, c.contains('hide-strip')]);
  } catch (e) {}
  const bl = $('#b-pl'),
    br = $('#b-pr');
  if (bl) bl.dataset.tip = (l ? 'Show' : 'Hide') + ' left panel';
  if (br) br.dataset.tip = (r ? 'Show' : 'Hide') + ' right panel';
  requestAnimationFrame(() => {
    try {
      window.dispatchEvent(new Event('resize'));
      invalidate(1);
      schedule();
    } catch (e) {}
  });
}
function togglePanels(withStrip) {
  const c = appEl.classList,
    any = !c.contains('hide-l') || !c.contains('hide-r') || (withStrip && !c.contains('hide-strip'));
  setPanels(any, any, withStrip ? any : undefined);
}
$('#b-pl').onclick = () => setPanels(!appEl.classList.contains('hide-l'), appEl.classList.contains('hide-r'));
$('#b-pr').onclick = () => setPanels(appEl.classList.contains('hide-l'), !appEl.classList.contains('hide-r'));
{
  let p = null;
  try {
    p = store.get('panels', null);
  } catch (e) {}
  if (Array.isArray(p)) setPanels(p[0], p[1], p[2]);
}
let spaceAt = 0,
  spacePrev = false,
  hDown = 0,
  hPanned = false;
export function hPanNote() {
  if (hDown) hPanned = true;
}
export function hHeld() {
  return !!hDown;
}
export function setSplit(on) {
  endIntro();
  S.splitOn = on;
  if (on) S.split = 0.5;
  $('#b-split').classList.toggle('on', on);
  if (!on && S.cmpSnap) {
    S.cmpSnap = null;
    state.snapKey = '';
    renderSnaps();
  }
  schedule();
}
export function setBefore(on) {
  if (S.before === on) return;
  endIntro();
  S.before = on;
  $('#b-before').classList.toggle('on', on);
  if (!state.reduceMotion && S.cur) {
    const r = viewRect();
    if (on) wipeStart(r[0] + r[2] * 0.5, r[1] + r[3] * 0.5);
    else wipeEnd();
  }
  schedule();
}
export function setClip(on) {
  S.clip = on === true ? 3 : on || 0;
  $('#b-clip').classList.toggle('on', !!S.clip);
  schedule();
}
// the mask and selection tools: Simple mode has no controls for them
const PRO_KEYS = new Set(['k', 'm', 's', 'l']);
// controls that take Enter, Space or the arrows for themselves when they have keyboard focus
const CONTROL =
  'button,a[href],select,summary,[role=button],[role=link],[role=menuitem],[role=tab],[role=radio],[role=checkbox],[role=switch],[role=option],[role=slider]';
/** the control a mouse press last focused, until focus moves elsewhere (:focus-visible cannot tell: Firefox drops it on Tab after a script's focus()) */
let clicked = /** @type {Element | null} */ (null);
window.addEventListener('pointerdown', e => (clicked = e.target instanceof Element ? e.target.closest(CONTROL) : null), true);
window.addEventListener('focusin', e => e.target !== clicked && (clicked = null), true);
window.addEventListener('keydown', e => {
  const t = /** @type {HTMLElement} */ (e.target),
    typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  const mod = e.metaKey || e.ctrlKey,
    k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (document.querySelector('.dlg')) {
    if (e.key === 'Escape') closeDialog();
    return;
  }
  if (document.querySelector('#cmpv,#pal')) return;
  if (libVisible()) {
    if (!typing && t.tagName !== 'SELECT' && !mod && !e.altKey && k === 'g' && S.cur) {
      e.preventDefault();
      closeLibrary();
      return;
    }
    if (!typing) libKey(e);
    return;
  }
  if (e.key === 'Escape' && $('#reward')) {
    dropReward();
    return;
  }
  if (!typing && !mod && e.key === '/') {
    e.preventDefault();
    toggleClaude();
    return;
  }
  if (!typing && !mod && (e.key === 'k' || e.key === 'K') && appEl.dataset.mode === 'simple') {
    e.preventDefault();
    toggleClaude();
    return;
  } // in Pro, K stays the brush (the Lightroom key)
  if (e.key === 'Escape' && (askShown() || !$('#cap').hidden)) {
    askDismiss();
    cap(null);
    if (S.claudeOpen) toggleClaude(false);
    return;
  } // Escape puts every Claude surface away
  if (e.key === 'Escape' && S.claudeOpen && S.sample && !typing) {
    toggleClaude(false);
    return;
  }
  if (mod && k === 'z') {
    if (typing) return;
    e.preventDefault();
    e.shiftKey ? redo() : undo();
    return;
  }
  if (mod && k === 'y') {
    if (typing) return;
    e.preventDefault();
    redo();
    return;
  }
  if (mod && (k === '0' || k === '1') && !typing) {
    e.preventDefault();
    k === '0' ? zoomFit() : zoom100();
    return;
  }
  // Hide or show the panels (with Shift, the filmstrip too). This was Tab, which keyboard users need for moving focus.
  // Match the physical key: Shift+. is ':' on a German layout and AZERTY needs Shift for '.'
  if (mod && !typing && (e.code ? e.code === 'Period' : k === '.' || k === '>') && appEl.dataset.mode === 'pro' && !isPhone()) {
    e.preventDefault();
    togglePanels(e.shiftKey);
    return;
  }
  if (mod && e.shiftKey && k === 'c') {
    e.preventDefault();
    copySettings();
    return;
  }
  if (mod && e.shiftKey && k === 'v') {
    e.preventDefault();
    pasteSettings();
    return;
  }
  const onControl = t !== clicked && !!t?.closest?.(CONTROL);
  if (!typing && selKey(e, k, onControl)) {
    e.preventDefault();
    return;
  }
  if (typing || mod || e.altKey) return;
  // A control reached with the keyboard keeps Enter, Space and the arrows for itself (a keyboard user's "click").
  // Not one clicked with the mouse, which keeps focus: Space must still mean before/after then.
  if ((k === 'Enter' || k === ' ' || k.startsWith('Arrow')) && onControl) return;
  // Space: a tap toggles before/after, a hold shows the original only while held
  if (k === ' ') {
    e.preventDefault();
    if (!e.repeat && !spaceAt) {
      spaceAt = performance.now();
      spacePrev = S.before;
      setBefore(!S.before);
    }
    return;
  }
  // H: hold and drag to pan (as the middle button does); a quick tap still flips histogram and waveform
  if (k === 'h' && !e.shiftKey) {
    e.preventDefault();
    if (!e.repeat && !hDown) {
      hDown = performance.now();
      hPanned = false;
    }
    return;
  }
  if (k === '\\') {
    e.preventDefault();
    setBefore(true);
    return;
  }
  if (e.repeat) return;
  const map = {
    v: () => setTool('view'),
    r: () => toggleTool('crop'),
    w: () => toggleTool('wb'),
    k: () => toggleTool('brush'),
    m: () => setTool(e.shiftKey ? 'radial' : 'linear'),
    s: () => setTool(e.shiftKey ? 'ellipse' : 'rect'),
    l: () => setTool('lasso'),
    y: () => setSplit(!S.splitOn),
    j: () => setClip(S.clip ? 0 : 3),
    o: () => {
      S.overlay = !S.overlay;
      syncAll();
      invalidate(1);
    },
    z: () => (S.zoom == null ? zoom100(hoverAt()?.[0] ?? null, hoverAt()?.[1] ?? null) : zoomFit()),
    a: runAuto,
    e: () => openExport(),
    '[': () => {
      S.brush.size = clamp(S.brush.size - 2, 1, 60);
      buildToolbar2();
      syncAll();
      schedule();
    },
    ']': () => {
      S.brush.size = clamp(S.brush.size + 2, 1, 60);
      buildToolbar2();
      syncAll();
      schedule();
    },
    x: () => {
      S.brush.erase = !S.brush.erase;
      buildToolbar2();
      syncAll();
      schedule();
    },
    '?': openKeys,
    '/': openKeys,
    c: () => setCull(!S.cull),
    n: () => {
      if (S.cull) {
        S.cullAdvance = !S.cullAdvance;
        store.set('cullAdvance', S.cullAdvance);
        syncCullBadge();
      }
    },
    t: () => toggleTool('target'),
    b: () => toggleTool('paint'),
    g: () => openLibrary(),
    Escape: () => {
      if (S.cull) setCull(false);
      else if (S.tool !== restTool()) dropTool();
      else if (S.tool !== 'view') setTool('view');
      else if (S.splitOn) setSplit(false);
    },
    Enter: () => {
      if (S.tool === 'crop') dropTool();
    },
    ArrowLeft: () => stepPhoto(-1),
    ArrowRight: () => stepPhoto(1),
  };
  // culling in Develop, as in the library: 0-5 stars, P pick, X reject (brush erase while painting), U unflag, 6-9 colour labels
  if (S.cur && S.cur.lib && !(k === 'x' && S.tool === 'brush')) {
    const meta = {
      0: m => {
        m.rating = 0;
      },
      1: m => {
        m.rating = 1;
      },
      2: m => {
        m.rating = 2;
      },
      3: m => {
        m.rating = 3;
      },
      4: m => {
        m.rating = 4;
      },
      5: m => {
        m.rating = 5;
      },
      p: m => {
        m.flag = 1;
      },
      x: m => {
        m.flag = -1;
      },
      u: m => {
        m.flag = 0;
      },
      6: m => {
        m.label = m.label === 'red' ? '' : 'red';
      },
      7: m => {
        m.label = m.label === 'amber' ? '' : 'amber';
      },
      8: m => {
        m.label = m.label === 'green' ? '' : 'green';
      },
      9: m => {
        m.label = m.label === 'blue' ? '' : 'blue';
      },
    };
    if (meta[k]) {
      e.preventDefault();
      rateCur(meta[k], k);
      return;
    }
  }
  if (PRO_KEYS.has(k) && appEl.dataset.mode !== 'pro') return;
  if (S.cull && (k === 's' || k === 'l')) return; // culling hides the selection and its bar
  if (S.cull && k === 'x' && S.tool !== 'brush') return; // Reject, on a photo that is not in the library: not the brush's erase
  if (map[k]) {
    e.preventDefault();
    map[k]();
  }
});
window.addEventListener('keyup', e => {
  if (e.key === ' ' && spaceAt) {
    const held = performance.now() - spaceAt;
    spaceAt = 0;
    if (held >= 300) setBefore(spacePrev);
  }
  if ((e.key === 'h' || e.key === 'H') && hDown) {
    const t = performance.now() - hDown;
    hDown = 0;
    if (!hPanned && t < 300) hooks.setScope(S.scope === 'hist' ? 'wave' : 'hist');
  }
  if (e.key === '\\') setBefore(false);
});
window.addEventListener('blur', () => {
  hDown = 0;
  if (spaceAt) {
    spaceAt = 0;
    setBefore(spacePrev);
  }
  setBefore(false);
});
export function stepPhoto(d) {
  const L = stripList(),
    i = S.cur ? L.indexOf(S.cur) : -1,
    j = i + d;
  if (i >= 0 && j >= 0 && j < L.length) openImg(L[j]);
}
export function rateCur(fn, k) {
  const img = curPhoto();
  fn(img.lib);
  libSave(img);
  if (libVisible()) libTile(img);
  const m = img.lib,
    txt = /[0-5]/.test(k)
      ? m.rating
        ? '\u2605'.repeat(m.rating)
        : 'No stars'
      : k === 'p'
        ? 'Pick'
        : k === 'x'
          ? 'Rejected'
          : k === 'u'
            ? 'Unflagged'
            : m.label
              ? m.label[0].toUpperCase() + m.label.slice(1) + ' label'
              : 'No label';
  cullFlash(txt);
  syncCullBadge();
  if (S.cullAdvance && (/[1-5]/.test(k) || k === 'p' || k === 'x')) setTimeout(() => stepPhoto(1), 260);
}
