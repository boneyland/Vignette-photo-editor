// Entry module (docs/es-modules-migration.md): the editor's modules run when they are imported, then the wiring and boot below.
import './wiring.js'; // every other module, in their old evaluation order, then the bind*() calls
import { toast, busy } from './ui/toast.js';
import { setScope, drawView } from './ui/view.js';
import { hint, startIntro } from './ui/intro.js';
import { armPoint, ghostArm, syncClaudeUI } from './ui/assist.js';
import { setSplit, setClip, setBefore } from './ui/keyboard.js';
import { buildLeft, buildDevelop, renderPresets, renderStrip, importPresetCode } from './ui/panels.js';
import { buildTabs, layout, setTheme } from './ui/layout.js';
import { openLibrary, libVisible, libBoot } from './ui/library.js';
import { setCull } from './ui/cull.js';
import { asked, openFiles, upgradeDemo, addSamples, addDemo, selectImage } from './app/photos.js';
import { linkDropped } from './app/folders.js';
import { $, el, icon } from './core/util.js';
import { appEl, syncers, isPhone, clampPan, invalidate, viewEl, phoneMQ, schedule, mainPipe, thumbPipe } from './app/render.js';
import { setTool, zoomFit, zoom100, buildMasks, buildGeo } from './ui/masks.js';
import { S, state, store, LIB } from './core/state.js';
import { runAuto, copySettings, pasteSettings, openShare, openAbout, openExport, openRelay, applyCode } from './ui/actions.js';
import { keyOffered, openApiKey } from './ui/api-key.js';
import { undo, redo } from './app/history.js';
import { openKeys, openPalette, MODK } from './ui/palette.js';
import { setMode, setSound, SFX, buildSimple, showInvite } from './ui/simple.js';
import { toggleClaude, askShown, askDetails, askDismiss, placeFix, askClaude, askIsBusy, showAsk } from './ui/claude.js';
import { GL, E } from './app/gl.js';
import { DEMO } from './core/demo.js';
import { resetEdits, edited, deletePhoto } from './ui/photo-menu.js';
import { buildLayers } from './ui/layers-panel.js';
import { resetLayerTexes } from './app/layer-tex.js';
import { buildFrameSection } from './ui/frames.js';
import { pwa } from './pwa.js';
import { agentLinks } from './core/agent-links.js';
import { AI } from './core/ai.js';
import '../agent/vignette-webmcp.js'; // the agent tools (WebMCP and the relays), after the editor has set up its hooks

// ============================================================================
// Wiring and boot
// ============================================================================
// keeps --toph equal to the top bar height (ran inline before the editor script)
(() => {
  const t = document.getElementById('top');
  if (!t || !window.ResizeObserver) return;
  new ResizeObserver(() => document.documentElement.style.setProperty('--toph', t.offsetHeight + 'px')).observe(t);
})();
function wire() {
  $('#b-open').onclick = () => $('#file').click();
  $('#file').addEventListener('change', e => {
    const f = [...e.target.files];
    e.target.value = '';
    if (f.length) openFiles(f, { ask: true });
  });
  appEl.querySelectorAll('#g-tools [data-tool]').forEach(b => {
    b.onclick = () => setTool(S.tool === b.dataset.tool ? 'view' : b.dataset.tool);
  });
  syncers.push(() => appEl.querySelectorAll('#g-tools [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === S.tool)));
  $('#b-split').onclick = () => setSplit(!S.splitOn);
  $('#b-clip').onclick = () => setClip(S.clip ? 0 : 3);
  $('#clip-l').onclick = () => setClip((S.clip || 0) ^ 2);
  $('#clip-h').onclick = () => setClip((S.clip || 0) ^ 1); // each triangle toggles its own warning, as in Lightroom
  for (const id of ['#b-before', '#b-before-m']) {
    const b = $(id);
    b.addEventListener('pointerdown', e => {
      e.preventDefault();
      b.setPointerCapture(e.pointerId);
      setBefore(true);
    });
    const up = () => setBefore(false);
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('keydown', e => {
      if (e.key === ' ' || e.key === 'Enter') setBefore(true);
    });
    b.addEventListener('keyup', up);
    b.addEventListener('contextmenu', e => e.preventDefault());
  }
  $('#b-cull').onclick = () => setCull(!S.cull);
  $('#b-fit').onclick = zoomFit;
  $('#b-one').onclick = () => (S.zoom == null ? zoom100() : zoomFit());
  $('#zoomv').onclick = () => (S.zoom == null ? zoom100() : zoomFit());
  $('#b-auto').onclick = runAuto;
  $('#b-undo').onclick = undo;
  $('#b-redo').onclick = redo;
  $('#b-copy').onclick = copySettings;
  $('#b-paste').onclick = pasteSettings;
  $('#b-paste').disabled = true;
  $('#b-share').onclick = openShare;
  $('#b-keys').onclick = openKeys;
  $('#b-search').onclick = () => openPalette();
  $('#b-search').dataset.tip = 'Search commands, tools and panels  ' + MODK + ' K';
  $('#b-about').onclick = openAbout;
  $('#b-export').onclick = openExport;
  $('#b-more').onclick = e => {
    e.stopPropagation();
    openMenu();
  };
  $('#b-mode').onclick = () => setMode(appEl.dataset.mode === 'simple' ? 'pro' : 'simple');
  $('#mode-seg')
    .querySelectorAll('button')
    .forEach(b => {
      b.onclick = () => setMode(b.dataset.m);
    });
  $('#b-claude').onclick = e => {
    e.stopPropagation();
    toggleClaude();
  };
  $('#ask-st').addEventListener('click', e => {
    if (e.target.closest('button')) return;
    if (askShown()) askDetails();
  });
  $('#ask-more').onclick = e => {
    e.stopPropagation();
    askDetails();
  };
  $('#ask-x').onclick = e => {
    e.stopPropagation();
    askDismiss();
  };
  {
    let y0 = null;
    const st = $('#ask-st');
    st.addEventListener('pointerdown', e => {
      y0 = askShown() ? e.clientY : null;
    });
    let yl = 0;
    st.addEventListener('pointermove', e => {
      if (y0 == null) return;
      yl = e.clientY;
      if (yl - y0 > 18) {
        y0 = null;
        askDismiss();
      }
    });
    st.addEventListener('pointerup', () => {
      y0 = null;
    });
    st.addEventListener('pointercancel', () => {
      if (y0 != null && yl - y0 > 8) askDismiss();
      y0 = null;
    });
  }
  // a tap anywhere else puts the reply away
  document.addEventListener(
    'pointerdown',
    e => {
      if (askShown() && !(/** @type {HTMLElement} */ (e.target).closest('#ask,.dlg,#b-claude,#toast'))) askDismiss();
    },
    true,
  );
  if (window.ResizeObserver) new ResizeObserver(() => placeFix()).observe($('#ask'));
  for (const id of ['#b-claude', '#ghosttip', '#crit']) {
    $(id).addEventListener('pointerdown', e => e.stopPropagation());
  }
  $('#b-theme').onclick = () => setTheme(appEl.dataset.theme === 'light' ? 'dark' : 'light');
  $('#b-lib').onclick = () => openLibrary();
  $('#b-sound').onclick = () => setSound(!SFX.on);
  setSound(SFX.on);
  ['#invite', '#readout'].forEach(q => $(q).addEventListener('pointerdown', e => e.stopPropagation()));
  $('#scope-mode')
    .querySelectorAll('button')
    .forEach(b => {
      b.onclick = () => setScope(b.dataset.m);
    });
  $('#scope-c').addEventListener('click', () => {
    if (isPhone()) setScope(S.scope === 'hist' ? 'wave' : 'hist');
  });
  // drag-drop and paste
  let dragN = 0;
  window.addEventListener('dragenter', e => {
    if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) {
      dragN++;
      $('#drop').hidden = false;
      e.preventDefault();
    }
  });
  window.addEventListener('dragover', e => {
    if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    dragN = Math.max(0, dragN - 1);
    if (!dragN) $('#drop').hidden = true;
  });
  window.addEventListener('drop', e => {
    e.preventDefault();
    dragN = 0;
    $('#drop').hidden = true;
    const dt = e.dataTransfer;
    if (!dt) return;
    // a dropped folder: read its entries now (they are only valid during the event), then walk them
    const dirs = [],
      loose = [];
    try {
      for (const it of [...(dt.items || [])]) {
        if (it.kind !== 'file') continue;
        const en = it.webkitGetAsEntry && it.webkitGetAsEntry();
        if (en && en.isDirectory) dirs.push(en);
        else {
          const f = it.getAsFile && it.getAsFile();
          if (f) loose.push(f);
        }
      }
    } catch (err) {}
    if (dirs.length) {
      if (!libVisible()) openLibrary();
      linkDropped(dirs);
      if (loose.length) openFiles(loose, { ask: true });
      return;
    }
    const f = loose.length ? loose : [...(dt.files || [])];
    if (f.length) openFiles(f, { ask: true });
  });
  window.addEventListener('paste', e => {
    const t = /** @type {HTMLElement} */ (e.target);
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) {
      const tx = e.clipboardData && e.clipboardData.getData('text');
      if (tx) return;
    }
    const fs = e.clipboardData ? [...e.clipboardData.files].filter(f => /^image\//.test(f.type)) : [];
    if (fs.length) {
      e.preventDefault();
      openFiles(fs, { ask: true });
    }
  });
  // ask box
  const ai = $('#ask-in');
  ai.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      askClaude(ai.value);
    }
    if (e.key === 'Escape') {
      ai.blur();
      if (S.claudeOpen) toggleClaude(false);
    }
  });
  ai.addEventListener('focus', () => {
    if (!askIsBusy()) {
      $('#ask-sug').hidden = false;
      placeFix();
      $('#ask-priv').hidden = false;
      $('#ask-priv').textContent = 'Asking sends your request and a small (768 px) copy of this edit to ' + AI() + '. The full-size photo stays in this page.';
    }
  });
  ai.addEventListener('blur', () => {
    setTimeout(() => {
      if (document.activeElement !== ai) {
        if (!askIsBusy()) $('#ask-priv').hidden = true;
      }
    }, 120);
  });
  $('#ask-point').onclick = () => armPoint();
  document.addEventListener(
    'pointerdown',
    e => {
      if ($('#ghosttip').hidden && state.ghostT) ghostArm();
    },
    true,
  ); // any touch restarts the idle clock
  $('#ask-go').onclick = () => {
    if (askIsBusy() && state.askCtl) state.askCtl.abort();
    else askClaude(ai.value);
  };
  // layout changes
  const onResize = () => {
    layout();
    S.pan = [0, 0];
    if (S.zoom != null) clampPan();
    invalidate(2);
  };
  if (window.ResizeObserver)
    new ResizeObserver(() => {
      invalidate(2);
    }).observe(viewEl);
  window.addEventListener('resize', onResize);
  phoneMQ.addEventListener ? phoneMQ.addEventListener('change', onResize) : phoneMQ.addListener(onResize);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) schedule();
  });
  document.addEventListener('pointerdown', e => {
    const m = $('#menu');
    if (m && !m.contains(e.target)) m.remove();
  });
  if (GL) {
    E.onlost = () => {
      busy(true, 'The graphics context was lost. Restoring…', 0);
    };
    E.onrestored = () => {
      drawView.key = '';
      for (const p of [mainPipe, thumbPipe]) {
        p.L0 = p.L1 = p.LDb = p.L2 = p.LMo = p.LMl = p.LB = p.LY0 = p.LY1 = p.bfin = p.before = p.S1 = p.S2 = p.dev = p.fin = null;
        p.G = [];
        p.D = [];
        p.B = [];
        p.Uc = [];
        p.w = p.h = 0;
      }
      E.progLayer = null;
      resetLayerTexes();
      state.uploaded = [];
      state.lutKey = '';
      state.lastPipeKey = '';
      for (const img of S.imgs) {
        img.dbk = img.stp = img.imp = img.tmo = null;
        if (img.kind === 'demo') {
          const d = DEMO[img.key],
            s = 384 / Math.max(d.w, d.h);
          img.src = E.renderScene(img.key, d.fs, Math.round(d.w * s), Math.round(d.h * s), true);
          img.full = false;
          img.upgrading = false;
        } else img.src = E.sourceFrom(img.bitmap, img.w, img.h);
      }
      busy(false);
      invalidate(0);
      if (S.cur && S.cur.kind === 'demo') upgradeDemo(S.cur);
    };
  }
}
function openMenu() {
  const old = $('#menu');
  if (old) {
    old.remove();
    return;
  }
  const m = el('div');
  m.id = 'menu';
  m.style.right = 'max(8px, env(safe-area-inset-right, 0px))';
  m.style.top = '50px';
  const it = (ic, label, fn, id, off) => {
    const b = el('button');
    b.type = 'button';
    if (id) b.id = id;
    b.append(icon(ic), el('span', null, label));
    if (off) b.disabled = true;
    b.onclick = () => {
      m.remove();
      fn();
    };
    m.appendChild(b);
    return b;
  };
  const sep = () => m.appendChild(el('div', 'msep'));
  const ph = isPhone(),
    K = (b, k) => {
      if (!ph && b) b.appendChild(el('kbd', null, k));
    };
  if (ph) it('export', 'Export', openExport);
  // the edits on this photo: copy, paste, reset, and the photo itself
  K(
    it('copy', 'Copy edits', () => copySettings(), 'm-copy', !S.cur),
    MODK + ' Shift C',
  );
  K(
    it('paste', 'Paste edits', () => pasteSettings(), 'm-paste', !S.clipP || !S.cur),
    MODK + ' Shift V',
  );
  it('reset', 'Reset edits', resetEdits, 'm-reset', !S.cur || !edited(S.cur));
  const del = it('trash', S.cur && S.cur.dbid ? 'Delete photo' : 'Remove photo', () => deletePhoto(), 'm-del', !S.cur || (!S.cur.dbid && S.imgs.length < 2));
  del.classList.add('danger');
  sep();
  if (ph) {
    it('split', S.splitOn ? 'Hide before / after split' : 'Before / after split', () => setSplit(!S.splitOn));
    it('clip', S.clip ? 'Hide clipping warnings' : 'Clipping warnings', () => setClip(S.clip ? 0 : 3));
    it('one', S.zoom == null ? 'Zoom to 100%' : 'Zoom to fit', () => (S.zoom == null ? zoom100() : zoomFit()));
  }
  it('sound', SFX.on ? 'Sound off' : 'Sound on', () => setSound(!SFX.on));
  it('contrast', appEl.dataset.theme === 'light' ? 'Dark theme' : 'Light theme', () => setTheme(appEl.dataset.theme === 'light' ? 'dark' : 'light'));
  it('link', 'Share the recipe', openShare);
  if (agentLinks.relay) it('sparkle', 'Agent relay', openRelay, 'm-relay');
  if (keyOffered()) it('sparkle', 'AI provider and key', openApiKey, 'm-apikey');
  if (!ph) it('keys', 'Keyboard shortcuts', openKeys);
  if (pwa.canInstall()) it('export', 'Install app', () => pwa.install(), 'm-install');
  it('info', 'About', openAbout);
  appEl.appendChild(m);
}
function boot() {
  window.addEventListener('offline', () => toast('You are offline. Editing keeps working; the agent relay is paused.', 3600));
  window.addEventListener('online', () => toast('Back online'));
  setTheme(store.get('theme', 'dark'));
  buildLeft();
  buildDevelop();
  buildMasks();
  buildLayers();
  buildGeo();
  buildFrameSection();
  buildTabs();
  buildSimple();
  wire();
  setMode(store.get('mode', isPhone() ? 'simple' : 'pro'), true);
  if (!GL) {
    document.querySelectorAll('[data-gl]').forEach((/** @type {HTMLElement} */ e) => {
      e.hidden = true;
    });
    appEl.querySelectorAll('#g-tools [data-tool="brush"],#g-tools [data-tool="linear"],#g-tools [data-tool="radial"],#b-clip,#b-one').forEach(b => {
      b.hidden = true;
    });
  }
  // the three sample photographs decode first (a few tens of ms); the procedural scenes are only a fallback and a test fixture
  let fromHash = false;
  const h = location.hash;
  layout();
  renderPresets();
  const ready = addSamples()
    .then(
      n => {
        if (!n) addDemo('ridge', false);
      },
      () => addDemo('ridge', false),
    )
    .then(() => {
      const first = S.imgs.find(i => i.key === (isPhone() ? 'portrait' : 'skyline')) || S.imgs[0];
      if (!asked || !S.cur) selectImage(first); // else a photo was opened meanwhile
      renderStrip();
      if (h && /^#r[0-9u]-/.test(h)) fromHash = applyCode(h, true);
      if (h && /^#p-/.test(h)) {
        importPresetCode(h);
        fromHash = true;
      }
      if (fromHash && !/^#p-/.test(h)) hint('Opened from a shared recipe', 4000);
      else if (S.cur && S.cur.kind === 'demo') startIntro();
      $('#b-claude').hidden = false;
      syncClaudeUI();
      return libBoot().then(
        n => {
          if (!n && !S.lib.length && !store.get('inviteOff', false) && !fromHash && S.cur && (S.cur.kind === 'sample' || S.cur.kind === 'demo')) showInvite();
        },
        e => {
          console.warn(e);
        },
      );
    });
  LIB.ready = ready;
  if (!GL) toast('This browser has no WebGL2: running the reduced canvas pipeline', 4200);
  // capabilities arrive later, or never; the page is complete without them
  const cl = window.claude;
  if (cl && typeof cl.use === 'function') {
    try {
      cl.use('sample').then(
        s => {
          if (s && !S.sample) {
            S.sample = s;
            showAsk(true);
          }
        },
        () => {},
      );
    } catch (e) {}
    try {
      cl.use('downloads').then(
        d => {
          if (d && !S.downloads) S.downloads = d;
        },
        () => {},
      );
    } catch (e) {}
  }
}
boot();
