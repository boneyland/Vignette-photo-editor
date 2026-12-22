// Actions: Auto and straighten, the dialogs (about, agent relay), the share link, the export dialog and its
// settings (EXP), and copy and paste of settings by group.
// Moved out of vignette.js without changes.
import { clamp, $, el, icon, ctx2d } from '../core/util.js';
import { store, S, state, LIB, __last, dlgBox, curPhoto } from '../core/state.js';
import { MAXM, APP_NAME, APP_SLUG } from '../core/constants.js';
import { DEMO_ORDER } from '../core/demo.js';
import {
  MAX_SPOTS,
  autoParams,
  cloneP,
  decodeRecipe,
  encodeRecipe,
  fitCrop,
  mergeMasks,
  newMask,
  printRange,
  printTone,
  recipeDiff,
  sanitizeRecipe,
  subjectMask,
} from '../core/model.js';
import { findHorizon } from '../core/analysis.js';
import { E, GL } from '../app/gl.js';
import { appEl, cancelTweens, coarse, invalidate, renderWith, settleAnims, syncAll, syncMasks, tweenTo, viewRect } from '../app/render.js';
import { commit, setP } from '../app/history.js';
import { cpuFlat } from '../app/fallback2d.js';
import { applyCov } from '../app/formats.js';
import { capHonoured, deep16, exportName, exportOutDims, renderExport } from '../app/export.js';
import { SAMPLE_ORDER, SRC_MAX, selectImage } from '../app/photos.js';
import { ibtn, seg, slider } from './components.js';
import { askDismiss, askShown, askUI } from './claude.js';
import { manualCrop, refitCrop, setTool } from './masks.js';
import { openCarousel, openStory } from './templates.js';
import { sfx } from './simple.js';
import { agentLinks } from '../core/agent-links.js';
import { shimmer } from './interactions.js';
import { toast } from './toast.js';
import { hooks } from '../core/hooks.js';

export function runAuto() {
  if (!S.cur || !S.cur.stats) return;
  hooks.endIntro();
  const t = autoParams(S.cur.stats);
  const I = S.cur,
    sc = hooks.sceneGuess(I.stats),
    pr = printRange(I.stats),
    print = !!pr;
  if (print) sc.backlit = false;
  // the source clean-ups (descreen, impulse noise, stripes) are worked out once per setting: set them at once, not tweened
  const got = {};
  for (const k of AUTO_INSTANT)
    if (k in t) {
      state.P[k] = got[k] = t[k];
      delete t[k];
    }
  const lev = autoTilt(I, state.P.geo);
  if (lev != null) {
    const manual = manualCrop();
    state.P.geo.angle = lev;
    refitCrop(manual);
  }
  tweenTo(t, 650, () => {
    // backlit: global sliders cannot lift a face against a window without blowing the window, so Auto adds a subject lift
    if (GL && sc.backlit && S.cur === I && !state.P.masks.some(m => m.type === 'subject') && state.P.masks.length < MAXM) {
      const r = subjectMask(I);
      if (r.cover > 0.06 && r.cover < 0.6) {
        const m = newMask('subject', { raster: r.raster });
        Object.assign(m.adj, hooks.subjectLift(r, sc));
        m.name = 'Subject (Auto)';
        state.P.masks.push(m);
        syncAll();
        invalidate(0);
      }
    }
    commit('Auto tone');
  });
  const fx = [
    got.descreen > 0 && 'halftone screen',
    got.impulse > 0 && 'impulse noise',
    got.stripes > 0 && 'stripes',
    lev != null && 'levelled ' + Math.abs(lev).toFixed(1) + '°',
  ].filter(Boolean);
  toast(
    (print
      ? 'Auto: a print or document, so the paper is set to white and the ink ' + (printTone(pr).black ? 'to black' : 'as dark as Blacks goes')
      : sc.backlit
        ? 'Auto: tones from the histogram, and the subject lifted against the bright background'
        : 'Auto: set from this photo’s histogram and colour statistics') + (fx.length ? '. Also fixed: ' + fx.join(', ') : ''),
    fx.length ? 3200 : 2400,
  );
}
const AUTO_INSTANT = ['impulse', 'impulseWin', 'stripes', 'stripeDir', 'descreen'];
// Auto's straightening: only a clear, small tilt (0.3° to 5°: more is likely meant), on a frame not yet rotated,
// flipped or levelled by hand, and only when the winning line is plainly stronger than level. Null to leave it.
export function autoTilt(I, g) {
  if (!I || !I.proxy || g.rot || g.flipH || g.flipV || g.angle || g.perspV || g.perspH) return null;
  const info = {},
    a = findHorizon(I, info);
  return a == null || info.conf < 1.15 || Math.abs(a) < 0.3 || Math.abs(a) > 5 ? null : Math.round(a * 10) / 10;
}

// ---- dialogs --------------------------------------------------------------------------------
state.dlgEl = null;
/** @type {any} where the focus was before the dialog opened */
let dlgReturn = null;
const TABBABLE = 'a[href],button,input,select,textarea,summary,[tabindex],[contenteditable="true"]';
/** @param {HTMLElement} root @returns {HTMLElement[]} what Tab reaches inside root, in order */
function tabbables(root) {
  return /** @type {HTMLElement[]} */ ([...root.querySelectorAll(TABBABLE)]).filter(
    e => !(/** @type {any} */ (e).disabled) && e.tabIndex >= 0 && e.getClientRects().length > 0,
  );
}
/** the open modal overlays, oldest first: only the newest one holds the keyboard */
const traps = /** @type {HTMLElement[]} */ ([]);
/** how many open traps made each element inert (an element inert for another reason is not counted, and is left alone) */
const inertBy = /** @type {Map<HTMLElement, number>} */ (new Map());
/** the siblings each open trap saw when it opened: an overlay added later (the palette, a menu) is not one of them */
const seenBy = /** @type {WeakMap<HTMLElement, Set<Element>>} */ (new WeakMap());
/** screen readers must keep hearing these (the toast), so a trap never makes them inert */
const LIVE = '[role="status"],[role="alert"],[aria-live]';
/** @param {KeyboardEvent} e */
function trapKey(e) {
  const root = traps[traps.length - 1];
  if (!root || e.key !== 'Tab' || e.defaultPrevented) return;
  const list = tabbables(root),
    a = document.activeElement;
  // focus inside an overlay opened after this trap (and so not inert) is that overlay's own business
  let top = a;
  while (top && top.parentElement && top.parentElement !== root.parentElement) top = top.parentElement;
  if (top && top.parentElement && top !== root && !seenBy.get(root)?.has(top) && !(/** @type {HTMLElement} */ (top).inert)) return;
  if (!list.length) {
    e.preventDefault();
    return;
  }
  const first = list[0],
    last = list[list.length - 1];
  if (!a || !root.contains(a) || (e.shiftKey && (a === first || a === root)) || (!e.shiftKey && a === last)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  }
}
/**
 * Make a modal overlay modal for the keyboard: its siblings go inert (so Tab, clicks and screen readers stay inside), and Tab and
 * Shift Tab wrap at its ends (also when the focus has fallen to the page after a click on plain text). Overlays can stack (a
 * dialog over the compare view) and close in any order: the newest open one holds Tab, and an element stays inert while any
 * open trap still needs it.
 * @param {HTMLElement} root @returns {() => void} undoes it, once
 */
export function trapFocus(root) {
  const sibs = /** @type {HTMLElement[]} */ ([...(root.parentElement ? root.parentElement.children : [])]);
  seenBy.set(root, new Set(sibs));
  const made = sibs.filter(e => e !== root && e instanceof HTMLElement && !e.matches(LIVE) && (inertBy.has(e) || !e.inert));
  for (const e of made) {
    inertBy.set(e, (inertBy.get(e) || 0) + 1);
    e.inert = true;
  }
  if (!traps.length) document.addEventListener('keydown', trapKey, true);
  traps.push(root);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    traps.splice(traps.lastIndexOf(root), 1);
    if (!traps.length) document.removeEventListener('keydown', trapKey, true);
    for (const e of made) {
      const n = (inertBy.get(e) || 1) - 1;
      if (n > 0) inertBy.set(e, n);
      else {
        inertBy.delete(e);
        e.inert = false;
      }
    }
  };
}
/** @type {(() => void) | null} */
let dlgTrap = null;
/** @type {(() => void) | null} stops the scroll-stop watchers of the open dialog */
let dlgWatch = null;
export function openDialog(title, body, foot) {
  closeDialog();
  dlgReturn = document.activeElement;
  const d = el('div', 'dlg'),
    box = el('div', 'box'),
    h = el('h2', null, title),
    bd = el('div', 'bd');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', title);
  const x = ibtn('x', 'Close', closeDialog);
  h.appendChild(x);
  bd.appendChild(body);
  box.append(h, bd);
  if (foot) box.appendChild(foot);
  d.appendChild(box);
  d.addEventListener('pointerdown', e => {
    if (e.target === d) closeDialog();
  });
  appEl.appendChild(d);
  state.dlgEl = d;
  dlgTrap = trapFocus(d);
  // a body that scrolls but holds nothing to focus (the shortcut list at 200 % zoom) gets a stop, so the keys can scroll it.
  // Callers keep filling the dialog after this returns, so it is checked again when the body or the box changes size or content.
  const stop = () => {
    const need = (bd.scrollHeight > bd.clientHeight + 1 || box.scrollHeight > box.clientHeight + 1) && !tabbables(bd).length;
    if (need === (bd.getAttribute('tabindex') === '0')) return;
    if (need) {
      bd.tabIndex = 0;
      bd.setAttribute('role', 'region');
      bd.setAttribute('aria-label', title);
    } else {
      bd.removeAttribute('tabindex');
      bd.removeAttribute('role');
      bd.removeAttribute('aria-label');
    }
  };
  stop();
  const ro = new ResizeObserver(stop),
    mo = new MutationObserver(stop);
  ro.observe(bd);
  ro.observe(box);
  mo.observe(bd, { childList: true, subtree: true });
  dlgWatch = () => {
    ro.disconnect();
    mo.disconnect();
  };
  x.focus();
  return d;
}
export function closeDialog() {
  if (state.dlgEl) {
    if (state.dlgEl.classList.contains('ask-d') && askShown()) {
      clearTimeout(askUI.t);
      askUI.t = setTimeout(askDismiss, 6000);
    }
    if (dlgTrap) dlgTrap();
    dlgTrap = null;
    if (dlgWatch) dlgWatch();
    dlgWatch = null;
    state.dlgEl.remove();
    state.dlgEl = null;
    if (state.expUrl) {
      URL.revokeObjectURL(state.expUrl);
      state.expUrl = null;
    }
    if (dlgReturn && dlgReturn.focus) dlgReturn.focus();
  }
}
export function openAbout() {
  const b = el('div');
  const p = t => {
    const e = el('p');
    e.textContent = t;
    b.appendChild(e);
    return e;
  };
  const hb = (t, rest) => {
    const e = el('p'),
      s = el('b', null, t);
    e.append(s, document.createTextNode(' ' + rest));
    b.appendChild(e);
  };
  hb(
    'What is real.',
    GL
      ? 'Every slider drives a GPU pipeline that runs in this page: ' +
          (E.float ? '16-bit half-float' : '8-bit (this GPU cannot render to float)') +
          ' linear-light buffers, a filmic shoulder, OKLab colour work, a three-band detail pyramid, dark-channel dehaze, bilateral noise reduction, bloom and halation, and up to ' +
          MAXM +
          ' local masks that can be added, subtracted or intersected. Sky and Subject masks are computed from the picture in JavaScript. EXIF is read from the JPEG bytes here, and its orientation is honoured. Edits are a recipe; the pixels of your photo are never changed.'
      : 'This browser has no WebGL2, so the page is running a reduced canvas pipeline: tone, white balance, curves, looks, saturation, vignette, grain and crop. Masks, the colour mixer, detail and optics need WebGL2.',
  );
  hb(
    'What is simplified.',
    'Photos open as 8-bit sRGB and are worked on at up to ' +
      SRC_MAX +
      " px on the long edge; camera RAW files (Canon, Nikon, Sony, Fujifilm, Panasonic, OM System and Olympus, Pentax, Leica, Hasselblad, Phase One, Samsung, Sigma and DNG) are developed with the camera's white balance by FlashRaw, an open-source RAW decoder (MIT licence) that loads only when you open one. Where the GPU renders in float, a RAW is developed in half-float: the camera-style base curve is fitted to the decoder's own look for each file and keeps rising past display white, so Highlights, Whites and Exposure can bring back what the camera rendering blew out, and shadows lifted far keep their smooth gradations. A file whose look the fit cannot match closely, and every RAW on a GPU without float, is edited as an 8-bit rendering. There is no colour management beyond sRGB. Looks are original recipes with invented names, not copies of any product. Subject selection is a saliency estimate, not a trained segmenter. The three sample photographs are ordinary 8-bit JPEGs embedded in this page; procedural shader scenes stand in only when they cannot be decoded. Heal blends a source patch into up to " +
      MAX_SPOTS +
      ' spots, and Clone copies one exactly; neither synthesises texture. Exports of your own photos are rendered in tiles at the original size. Lens blur uses the Subject mask as its only depth. Soft proof imitates a matte paper; it is not a measured printer profile. Auto level looks for one long horizontal edge. The edit replay is a WebM recorded from a canvas in this page.',
  );
  hb(
    'Privacy.',
    'A photo you open stays in this page. Nothing is uploaded. If Claude is available and you ask it to retouch, one small rendition (768 px) of the current edit goes to Claude with your request, and the page says so at that moment. With a provider you choose (More > AI provider and key), that request goes from this page straight to that provider, and its key is kept in this tab\u2019s memory only, never saved. Share links carry the recipe only. If an agent is connected through the agent relay (More > Agent relay), what it asks for, such as a preview or an export, goes through that relay to the agent. On a site that has its own relay, this tab keeps a connection to it, with nothing sent until an agent you signed in with the code asks; Turn off there stops it.',
  );
  hb(
    'Storage.',
    'Photos you open are kept in this browser\u2019s own storage (IndexedDB) for the Library: the original file, a small thumbnail and the edit recipe, so they are there next time. They never leave this device. Delete a photo in the Library to remove its copy; clearing this site\u2019s data in the browser removes them all. Presets, snapshots and edits to the built-in photo are kept here too.' +
      (!LIB.db || LIB.full ? ' Right now this browser is not letting the page store photos, so the Library lasts only until the page closes.' : ''),
  );
  p('One file, written by Claude.').style.color = 'var(--t1)';
  openDialog('About ' + APP_NAME, b);
}

// ---- agent relay: lets remote agents use the editor's tools through a hosted relay (relay/server.mjs) ----
// On a deployment that names its relay (relay.json), the tab has a private session with no setup: the dialog shows the
// address to add in Claude and the code to confirm with. A relay of your own (address and token) can be set below.
export function openRelay() {
  const b = el('div'),
    saved = store.get('agentRelay', null) || {};
  const R = () => agentLinks.relay;
  const intro = el('p', 'note');
  // the deployment's relay: address to add, pairing code, on/off
  const auto = el('div');
  auto.id = 'relay-auto';
  auto.appendChild(
    el(
      'p',
      'note',
      'In Claude (web, desktop or mobile: Settings > Connectors > Add custom connector, or Claude Code: claude mcp add --transport http), add this address:',
    ),
  );
  const addr = el('div', 'field'),
    ai = el('input', 'tin');
  ai.id = 'relay-mcp-url';
  ai.readOnly = true;
  ai.spellcheck = false;
  const cp = el('button', 'btn ln', 'Copy');
  cp.type = 'button';
  cp.onclick = () => {
    navigator.clipboard &&
      navigator.clipboard.writeText(ai.value).then(
        () => toast('Address copied'),
        () => {
          ai.select();
        },
      );
  };
  addr.append(ai, cp);
  auto.appendChild(addr);
  auto.appendChild(el('p', 'note', 'When it asks for a code, enter this one. Each code works once, for this browser only.'));
  const code = el('div');
  code.id = 'relay-code';
  code.style.cssText = 'font:600 26px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.12em;margin:4px 0 10px;user-select:all';
  auto.appendChild(code);
  const arow = el('div', 'field'),
    onb = el('button', 'btn ln'),
    nb = el('button', 'btn ln', 'Sign agents out');
  onb.type = nb.type = 'button';
  onb.id = 'relay-toggle';
  nb.id = 'relay-new-session';
  nb.title = 'Starts a new private session: agents connected before can no longer use this editor until they sign in again';
  onb.onclick = () => {
    const s = R().status();
    R().setAuto(s.autoOff);
    show();
  };
  nb.onclick = () => {
    R().newSession();
    toast('Agents signed out. Connect again with the new code.');
  };
  arow.append(onb, nb);
  auto.appendChild(arow);
  // a relay of your own
  const own = el('details');
  own.id = 'relay-own';
  own.appendChild(el('summary', null, 'Your own relay'));
  own.appendChild(el('p', 'note', 'Paste the address and token of a relay you run (see AGENTS.md). Agents then use the relay’s token, or sign in with it.'));
  const f1 = el('div', 'field'),
    u = el('input', 'tin');
  u.type = 'url';
  u.id = 'relay-url';
  u.placeholder = 'https://your-relay.onrender.com';
  u.value = saved.url || '';
  u.spellcheck = false;
  u.autocomplete = 'off';
  f1.appendChild(u);
  const f2 = el('div', 'field'),
    t = el('input', 'tin');
  t.type = 'password';
  t.id = 'relay-token';
  t.placeholder = 'Relay token';
  t.value = saved.token || '';
  t.autocomplete = 'off';
  f2.appendChild(t);
  for (const i of [u, t])
    i.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') go();
    });
  const row = el('div', 'field'),
    cb = el('button', 'btn ln', 'Connect'),
    db = el('button', 'btn ln', 'Disconnect and forget');
  cb.type = db.type = 'button';
  cb.id = 'relay-connect';
  db.id = 'relay-forget';
  row.append(cb, db);
  own.append(f1, f2, row);
  const st = el('p', 'note');
  st.id = 'relay-status';
  st.setAttribute('aria-live', 'polite');
  const words = {
    off: 'Not connected.',
    connecting: 'Connecting…',
    waiting: 'Waiting for the relay…',
    connected: 'Connected. Agents you sign in can use this editor while this tab is open.',
    error: 'Not connected.',
  };
  const show = () => {
    const s = R() ? R().status() : { state: 'off' };
    st.textContent = (words[s.state] || '') + (s.message && s.state !== 'connecting' ? ' ' + s.message : '');
    st.dataset.state = s.state;
    intro.textContent =
      'Lets an AI agent that is not on this computer, such as Claude on the web, use this editor. Keep this tab open while it works; the photo stays here and only what the agent asks for (a preview, an export) goes to it.';
    const showAuto = !!s.auto && !s.manual;
    auto.hidden = !showAuto;
    ai.value = s.mcpUrl || (s.auto ? s.auto.replace(/\/+$/, '') + '/mcp' : '');
    code.textContent = s.code || (s.autoOff ? 'Off' : '…');
    onb.textContent = s.autoOff ? 'Turn on' : 'Turn off';
    nb.disabled = !!s.autoOff;
    // a relay of your own: the address to add, and the code also signs in to it
    if (s.manual && s.mcpUrl) {
      own.open = true;
    }
    if (!s.auto) own.open = true;
  };
  const go = () => {
    const url = u.value.trim(),
      token = t.value.trim();
    if (!url || !token) {
      toast('Enter the relay address and its token');
      return;
    }
    store.set('agentRelay', { url, token });
    if (R()) R().apply();
    show();
  };
  cb.onclick = go;
  db.onclick = () => {
    store.del('agentRelay');
    u.value = '';
    t.value = '';
    if (R()) {
      if (R().status().auto) R().apply();
      else R().disconnect();
    }
    show();
  };
  b.append(intro, auto, own, st);
  const d = openDialog('Agent relay', b);
  show();
  const on = () => {
    if (!d.isConnected) {
      window.removeEventListener('vignette-relay', on);
      return;
    }
    show();
  };
  window.addEventListener('vignette-relay', on);
}
window.addEventListener('vignette-relay', (/** @type {CustomEvent} */ e) => {
  if (e.detail && e.detail.notice) toast(e.detail.notice, 4000);
});

// ---- share link ----------------------------------------------------------------------------------
export function recipeCode() {
  const I = curPhoto();
  const idx =
    I.kind === 'demo'
      ? DEMO_ORDER.indexOf(/** @type {string} a built-in photo's */ (I.key))
      : I.kind === 'sample'
        ? 5 + SAMPLE_ORDER.indexOf(/** @type {string} */ (I.key))
        : 'u';
  return 'r' + idx + '-' + encodeRecipe(state.P);
}
export function applyCode(code, quiet) {
  const m = /^#?r([0-9u])-([0-9A-Za-z]+)$/.exec(String(code).trim());
  if (!m) return false;
  const d = decodeRecipe(m[2]);
  if (!d || typeof d !== 'object') return false;
  let img = S.cur;
  if (m[1] !== 'u') {
    const key = +m[1] >= 5 ? SAMPLE_ORDER[+m[1] - 5] : DEMO_ORDER[+m[1]];
    if (key === undefined) return false; // an index past the built-in photos names none (a user photo has no key)
    img = S.imgs.find(i => i.key === key) || S.cur;
  }
  if (!img) return false;
  if (img !== S.cur) selectImage(img);
  cancelTweens();
  setP(sanitizeRecipe(d));
  commit('Recipe from link');
  if (!quiet) toast('Recipe applied');
  return true;
}
export function openShare() {
  const code = recipeCode();
  try {
    history.replaceState(null, '', '#' + code);
  } catch (e) {
    try {
      location.hash = code;
    } catch (e2) {}
  }
  const b = el('div'),
    p1 = el('p');
  p1.textContent =
    'The edit recipe is now in this page’s address. Copy the page link (your browser’s address bar, or Share) and it reopens with this edit applied.';
  b.appendChild(p1);
  const f = el('div', 'field'),
    inp = el('input');
  inp.type = 'text';
  inp.readOnly = true;
  inp.id = 'share-code';
  inp.value = '#' + code;
  inp.setAttribute('aria-label', 'Recipe code');
  const cp = el('button', 'btn pri', 'Copy code');
  cp.type = 'button';
  cp.onclick = () => {
    const done = () => {
      cp.textContent = 'Copied';
      setTimeout(() => {
        cp.textContent = 'Copy code';
      }, 1400);
    };
    try {
      navigator.clipboard.writeText(inp.value).then(done, () => {
        inp.select();
      });
    } catch (e) {
      inp.select();
    }
  };
  f.append(inp, cp);
  b.appendChild(f);
  const hasBrush = state.P.masks.some(m => m.type === 'brush');
  const n = el('p', 'note');
  n.textContent =
    code.length +
    ' characters. It holds the sliders, curves, look, crop and computed masks' +
    (hasBrush ? '; painted brush masks are too large for a link and are left out' : '') +
    '. The photo itself is never in the link' +
    (curPhoto().kind === 'user' ? ', so on another device the recipe opens on a built-in photo and can be pasted onto any picture.' : '.');
  b.appendChild(n);
  const f2 = el('div', 'field'),
    in2 = el('input');
  in2.type = 'text';
  in2.id = 'share-in';
  in2.placeholder = 'Paste a recipe code to apply it here';
  const ap = el('button', 'btn ln', 'Apply');
  ap.type = 'button';
  ap.onclick = () => {
    if (applyCode(in2.value)) closeDialog();
    else toast('That is not a ' + APP_NAME + ' recipe code');
  };
  in2.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') ap.onclick();
  });
  f2.append(in2, ap);
  b.appendChild(f2);
  openDialog('Share this edit', b);
}

// ---- export ----------------------------------------------------------------------------------------
state.expUrl = null;
export function renderCanvas(p, w, h, s, sharp, img = S.cur) {
  // one recipe, rendered through the pipeline to a 2-D canvas
  if (!GL) return cpuFlat(img, p, w, h);
  const pipe = E.pipe();
  syncMasks(img, p);
  renderWith(pipe, img, p, w, h, 0, { scale: s, sel: -1, outSharp: [0, 0.4, 0.8, 1.3][sharp || 0], seed: 0 });
  const px = applyCov(E.readFinal(pipe), pipe, img, false); // a JPEG follows: a transparent picture goes on white
  E.freePipe(pipe);
  state.lastPipeKey = '';
  state.lutKey = '';
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  ctx2d(cv).putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0);
  return cv;
}
export const fmtBytes = n => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

// ---- the dialog -----------------------------------------------------------------------------------------
export const EXP = Object.assign(
  {
    fmt: 'jpg',
    depth: 8,
    q: 90,
    sharp: 1,
    layout: 'edit',
    mark: false,
    size: { mode: 'full', long: 2048, mp: 12, mb: 2 },
    tpl: '{name}-' + APP_SLUG,
    exif: true,
    artist: '',
    copyright: '',
    target: 'post',
  },
  store.get('export2', {}),
);
if (typeof EXP.tpl === 'string') EXP.tpl = EXP.tpl.replace(/\b(safelight|lumens|brightloom)\b/gi, APP_SLUG); // a template saved under the old name follows the rename
if (!EXP.size || typeof EXP.size !== 'object') EXP.size = { mode: 'full', long: 2048, mp: 12, mb: 2 };
export function openExport() {
  if (!S.cur) return;
  if (S.tool === 'crop') setTool('view');
  const img = S.cur,
    b = el('div', 'expd'),
    msg = el('span', 'msg');
  const save = () => store.set('export2', EXP);
  // the three destinations
  const tg = el('div', 'etargets');
  const T = [
    ['post', 'Post', '4:5  ·  1080 × 1350', 'r45'],
    ['story', 'Story', '9:16  ·  1080 × 1920', 'r916'],
    ['carousel', 'Carousel', 'a wide photo in 3–10 slides', 'rcar'],
    ['file', 'Custom', '', 'rfull'],
  ]; // your own size, format and layout: its size line follows the settings under More
  const tiles = {};
  T.forEach(([id, name, sub, cls]) => {
    const t = el('button', 'etg ' + cls);
    t.type = 'button';
    t.id = 'exp-t-' + id;
    const fr = el('i', 'shape');
    t.append(fr, el('b', null, name), el('span', 'num', sub));
    tiles[id] = t;
    t.onclick = () => {
      if (id === 'carousel') {
        openCarousel();
        return;
      }
      EXP.target = id;
      save();
      upd();
    };
    tg.appendChild(t);
  });
  b.appendChild(tg);
  // story with several photos, from the library
  const multi = el('button', 'linkb');
  multi.type = 'button';
  multi.id = 'exp-story';
  multi.textContent = 'Story with 2 to 4 photos';
  multi.onclick = () => openStory();
  const dims = el('span', 'num edims');
  dims.id = 'exp-dims';
  const sumRow = el('div', 'esum');
  sumRow.append(dims, el('span', 'sp'), multi);
  b.appendChild(sumRow);
  // More: the file settings
  const more = el('details', 'emore');
  more.id = 'exp-more';
  const sm = el('summary', null, 'More settings');
  more.appendChild(sm);
  b.appendChild(more);
  const row = (label, c) => {
    const r = el('div', 'frow');
    r.append(el('span', null, label), c);
    more.appendChild(r);
    return r;
  };
  row(
    'Format',
    seg(
      [
        ['jpg', 'JPEG'],
        ['png', 'PNG'],
        ['webp', 'WebP'],
        ['tif', 'TIFF'],
      ],
      () => EXP.fmt,
      v => {
        EXP.fmt = v;
        upd();
      },
    ),
  );
  const dseg = seg(
    [
      [8, '8-bit'],
      [16, '16-bit'],
    ],
    () => EXP.depth,
    v => {
      EXP.depth = v;
      upd();
    },
  );
  dseg.id = 'exp-depth';
  const drow = row('Bit depth', dseg);
  const qs = slider({
    id: 'exp-q',
    label: 'Quality',
    min: 30,
    max: 100,
    def: -1,
    get: () => EXP.q,
    set: v => {
      EXP.q = v;
      save();
    },
  });
  qs.style.gridTemplateColumns = '0 minmax(0,1fr) 40px';
  qs.sync();
  const qrow = row('Quality', qs);
  const szw = el('div', 'esz'),
    szIn = el('input', 'tin num');
  szIn.type = 'number';
  szIn.id = 'exp-size-v';
  szIn.onkeydown = e => e.stopPropagation();
  const szSeg = seg(
    [
      ['full', 'Original'],
      ['long', 'Long edge'],
      ['mp', 'Megapixels'],
      ['bytes', 'File size'],
    ],
    () => EXP.size.mode,
    v => {
      EXP.size.mode = v;
      upd();
    },
  );
  const szNote = el('span', 'msg', 'A size limit only works for JPEG and WebP; a PNG or TIFF is saved whole.');
  szNote.id = 'exp-size-note';
  szw.append(szSeg, szIn, szNote);
  const szRow = row('Size', szw);
  szIn.oninput = () => {
    const v = +szIn.value;
    if (!(v > 0)) return;
    if (EXP.size.mode === 'long') EXP.size.long = Math.round(clamp(v, 64, 16384));
    else if (EXP.size.mode === 'mp') EXP.size.mp = clamp(v, 0.1, 200);
    else if (EXP.size.mode === 'bytes') EXP.size.mb = clamp(v, 0.05, 100);
    updDims();
    save();
  };
  row(
    'Output sharpening',
    seg(
      [
        [0, 'Off'],
        [1, 'Low'],
        [2, 'Standard'],
        [3, 'High'],
      ],
      () => EXP.sharp,
      v => {
        EXP.sharp = v;
        upd();
      },
    ),
  );
  row(
    'Layout',
    seg(
      [
        ['edit', 'Edited'],
        ['pair', 'Before + after'],
        ['split', 'Split'],
      ],
      () => EXP.layout || 'edit',
      v => {
        EXP.layout = v;
        upd();
      },
    ),
  );
  const mk = row(
    'Corner mark',
    seg(
      [
        [false, 'Off'],
        [true, 'On'],
      ],
      () => EXP.mark === true,
      v => {
        EXP.mark = v;
        upd();
      },
    ),
  );
  row(
    'Camera details',
    seg(
      [
        [true, 'Keep'],
        [false, 'Strip'],
      ],
      () => EXP.exif !== false,
      v => {
        EXP.exif = v;
        upd();
      },
    ),
  );
  const cr = el('input', 'tin');
  cr.id = 'exp-copy';
  cr.placeholder = '© Your name';
  cr.value = EXP.copyright || '';
  cr.maxLength = 80;
  cr.onkeydown = e => e.stopPropagation();
  cr.oninput = () => {
    EXP.copyright = cr.value;
    EXP.artist = cr.value.replace(/^\s*(©|\(c\))\s*\d*\s*/i, '');
    save();
  };
  row('Copyright', cr);
  const fn = el('input', 'tin');
  fn.id = 'exp-name';
  fn.value = EXP.tpl;
  fn.maxLength = 80;
  fn.onkeydown = e => e.stopPropagation();
  fn.oninput = () => {
    EXP.tpl = fn.value;
    save();
    updName();
  };
  row('File name', fn);
  const fnHelp = el('p', 'note');
  fnHelp.id = 'exp-name-ex';
  more.appendChild(fnHelp);
  if (S.sample) {
    const ah = el('div', 'alth');
    ah.hidden = true;
    const ab = el('button', 'chip');
    ab.type = 'button';
    ab.id = 'exp-alt';
    ab.append(icon('sparkle'), el('span', null, 'Write alt text and a caption'));
    ab.onclick = () => {
      ab.disabled = true;
      hooks.writeAlt(ah).then(() => {
        ab.disabled = false;
      });
    };
    const ar = row('Words', ab);
    ar.dataset.claude = '1';
    more.appendChild(ah);
  }
  const note = el('p', 'note');
  note.textContent =
    'Rendered here, on this device, from the original file' +
    ((img.origW ?? 0) > img.w ? ' (' + img.origW + ' px; you edit a ' + Math.max(img.w, img.h) + ' px working copy)' : '') +
    '. Nothing is uploaded.';
  more.appendChild(note);
  const prev = el('img');
  prev.id = 'exp-prev';
  prev.hidden = true;
  prev.alt = 'Exported image';
  b.appendChild(prev);
  const bar = el('div', 'eprog');
  bar.hidden = true;
  const bb = el('b');
  bar.appendChild(bb);
  b.appendChild(bar);
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri big', 'Save');
  go.type = 'button';
  go.id = 'exp-go';
  ft.append(msg);
  if (hooks.canReplay()) {
    const rp = el('button', 'btn ln', 'Replay video');
    rp.type = 'button';
    rp.id = 'exp-replay';
    rp.title = 'A short WebM of this edit building up, step by step';
    rp.onclick = () => hooks.exportReplay(rp, msg, b);
    ft.appendChild(rp);
  }
  ft.appendChild(go);
  const opts = () => ({
    fmt: EXP.fmt,
    depth: EXP.fmt === 'tif' ? 16 : EXP.depth,
    q: EXP.q,
    sharp: EXP.sharp,
    layout: EXP.target === 'file' ? EXP.layout : 'edit',
    mark: EXP.mark === true,
    size: EXP.target === 'file' ? EXP.size : { mode: 'full' },
    target: EXP.target === 'file' ? null : EXP.target,
    exif: EXP.exif !== false,
    copyright: EXP.copyright,
    artist: EXP.artist,
    maxBytes: EXP.target === 'file' && EXP.size.mode === 'bytes' && capHonoured(EXP) ? EXP.size.mb * 1048576 : 0,
  });
  function updName() {
    fnHelp.textContent =
      'Saves as ' +
      exportName(EXP.tpl, { w: 0, h: 0, fmt: EXP.fmt === 'jpg' ? 'jpg' : EXP.fmt }, img).replace(/-?0x0|0-0/, '') +
      '.  Tokens: {name} {date} {n} {w} {h} {look}';
  }
  function updDims() {
    try {
      const [cw, ch] = exportOutDims(img, state.P, Object.assign(opts(), { size: EXP.size, layout: EXP.layout, target: null }));
      tiles.file.lastChild.textContent = cw + ' × ' + ch;
    } catch (e) {}
    const o = opts(),
      [w, h] = exportOutDims(img, state.P, o);
    dims.textContent =
      w +
      ' × ' +
      h +
      ' px' +
      (opts().maxBytes ? ', at most ' + EXP.size.mb + ' MB' : '') +
      (EXP.target === 'file' && state.P.frame.style !== 'none' && o.layout !== 'pair' && o.layout !== 'split' // those never draw a frame
        ? deep16(o)
          ? ', frame left out of a 16-bit file'
          : ', frame included'
        : '');
    __last.exportDims = [w, h];
  }
  function upd() {
    for (const id in tiles) tiles[id].classList.toggle('on', EXP.target === id);
    const file = EXP.target === 'file';
    szRow.style.display = file ? '' : 'none';
    mk.style.display = file && (EXP.layout === 'pair' || EXP.layout === 'split') ? '' : 'none';
    more.querySelectorAll('.frow').forEach(r => {
      if (r.firstChild && r.firstChild.textContent === 'Layout') r.style.display = file ? '' : 'none';
    });
    qrow.style.display = EXP.fmt === 'png' || EXP.fmt === 'tif' ? 'none' : '';
    drow.style.display = EXP.fmt === 'png' ? '' : 'none';
    const m = EXP.size.mode;
    const capOk = capHonoured(EXP);
    szSeg.lastChild.style.display = capOk ? '' : 'none'; // File size: PNG and 16-bit files have no quality to trade
    szNote.style.display = !capOk && m === 'bytes' ? '' : 'none';
    szIn.style.display = m === 'full' || (m === 'bytes' && !capOk) ? 'none' : '';
    szIn.value = m === 'long' ? EXP.size.long : m === 'mp' ? EXP.size.mp : EXP.size.mb;
    szIn.step = m === 'long' ? 1 : 0.1;
    szIn.setAttribute('aria-label', m === 'long' ? 'Long edge in pixels' : m === 'mp' ? 'Megapixels' : 'Largest file size in MB');
    go.textContent = EXP.target === 'post' ? 'Save post' : EXP.target === 'story' ? 'Save story' : 'Save photo';
    updDims();
    updName();
    save();
  }
  go.onclick = async () => {
    go.disabled = true;
    msg.textContent = 'Rendering…';
    bar.hidden = false;
    bb.style.width = '4%';
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    try {
      const o = opts();
      o.onProgress = f => {
        bb.style.width = Math.round(4 + f * 90) + '%';
      };
      o.keepCanvas = true;
      const r = await renderExport(o);
      invalidate(0);
      bb.style.width = '100%';
      state.expSeq++;
      store.set('expSeq', state.expSeq);
      const name = exportName(
        EXP.tpl,
        r,
        img,
        EXP.target === 'post' ? '-post' : EXP.target === 'story' ? '-story' : o.layout === 'pair' || o.layout === 'split' ? '-before-after' : '',
      );
      const info =
        r.w +
        ' × ' +
        r.h +
        ', ' +
        fmtBytes(r.blob.size) +
        (r.depth === 16 ? ', 16-bit' : '') +
        (r.precision && r.precision < 16
          ? ' (this graphics card renders in ' + (r.precision === 8 ? '8 bits, so no finer than a normal export' : 'half precision, about 11 bits') + ')'
          : '') +
        (r.fromCopy ? ' (the original could not be read: enlarged from the working copy)' : '') +
        (r.frameSkipped ? ', frame left out (16-bit files have none)' : '') +
        (r.depth8
          ? ' (a Post, Story or before/after is 8-bit: saved as ' + (EXP.fmt === 'tif' ? 'an 8-bit PNG instead of a TIFF' : 'an 8-bit PNG') + ')'
          : r.fmt !== EXP.fmt
            ? ' (' + (r.fmt === 'jpg' ? 'JPEG' : r.fmt.toUpperCase()) + ': this browser cannot encode ' + EXP.fmt.toUpperCase() + ')'
            : '');
      __last.export = { name, w: r.w, h: r.h, size: r.blob.size, type: r.blob.type, target: EXP.target };
      const showInline = why => {
        if (state.expUrl) URL.revokeObjectURL(state.expUrl);
        state.expUrl = URL.createObjectURL(r.blob);
        prev.src = state.expUrl;
        prev.hidden = false;
        msg.textContent = why + ' ' + (coarse ? 'Touch and hold the picture to save it.' : 'Right-click the picture to save it.') + ' ' + info;
      };
      if (S.downloads) {
        try {
          const res = await S.downloads.save({ filename: name, data: r.blob });
          msg.textContent = '';
          exportReward(r, name, info, res && res.status === 'delivered');
        } catch (e) {
          const c = e && e.code;
          if (c === 'declined') msg.textContent = 'Not saved. ' + info;
          else if (c === 'rate_limited') msg.textContent = 'Another save is still open. Finish it, then export again.';
          else if (c === 'too_large') msg.textContent = 'That file is too large for this destination. Choose a smaller size under More.';
          else showInline('Saving is not available in this view.');
        }
      } else showInline('Rendered.');
    } catch (e) {
      console.warn(e);
      msg.textContent = 'Export failed. Try a smaller size under More.';
    }
    bar.hidden = true;
    go.disabled = false;
  };
  openDialog('Export', b, ft);
  dlgBox().classList.add('expbox');
  upd();
}
// the reward: the print flies out of the photo into a card, the photo shimmers, and the next step is offered
function exportReward(r, name, info, delivered) {
  const src = r.canvas;
  closeDialog();
  shimmer();
  const card = el('div', 'reward');
  card.id = 'reward';
  card.setAttribute('role', 'status');
  const th = el('canvas');
  const k = Math.min(1, 220 / Math.max(src.width, src.height));
  th.width = Math.round(src.width * k);
  th.height = Math.round(src.height * k);
  ctx2d(th).drawImage(src, 0, 0, th.width, th.height);
  const tx = el('div', 'rtx');
  tx.append(el('b', null, delivered ? 'Sent' : 'Saved'), el('span', null, name), el('span', 'num', info));
  const acts = el('div', 'racts');
  if (S.sample && hooks.claudeOK()) {
    const cap = el('button', 'btn pri');
    cap.type = 'button';
    cap.id = 'reward-cap';
    cap.append(icon('sparkle'), el('span', null, 'Post kit'));
    cap.title = 'Claude writes a caption and alt text, and finds the best 4:5 crop';
    const out = el('div', 'rcap');
    out.hidden = true;
    cap.onclick = () => {
      cap.disabled = true;
      hooks.writeAlt(out, true).then(() => {
        cap.hidden = true;
      });
    };
    acts.appendChild(cap);
    card.appendChild(out);
  }
  const again = el('button', 'btn ln', 'Another size');
  again.type = 'button';
  again.onclick = () => {
    card.remove();
    openExport();
  };
  const x = ibtn('x', 'Close', () => card.remove());
  x.classList.add('rx');
  acts.appendChild(again);
  card.prepend(th, tx, acts, x);
  const old = $('#reward');
  if (old) old.remove();
  $('#view').appendChild(card);
  // the print shrinks from the photo's place into the card
  if (!state.reduceMotion) {
    const vr = viewRect(),
      vb = $('#view').getBoundingClientRect(),
      cb = th.getBoundingClientRect();
    const sx = vr[2] / Math.max(1, cb.width),
      dx = vb.left + vr[0] + vr[2] / 2 - (cb.left + cb.width / 2),
      dy = vb.top + vr[1] + vr[3] / 2 - (cb.top + cb.height / 2);
    th.animate(
      [
        { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + sx.toFixed(3) + ')', opacity: 0.9 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: 520, easing: 'cubic-bezier(.2,.8,.2,1)' },
    );
  }
  sfx('shutter', 0.6);
  clearTimeout(exportReward.t);
  exportReward.t = setTimeout(() => {
    if (card.isConnected && !card.querySelector('.rcap:not([hidden])')) card.classList.add('out');
    setTimeout(() => {
      if (card.classList.contains('out')) card.remove();
    }, 400);
  }, 9000);
}
/** @type {number | undefined} its timer */
exportReward.t = undefined;

// ---- copy and paste settings, by group -------------------------------------------------------------------------
export const CLIP_DEFAULT = ['light', 'wb', 'color', 'curve', 'grade', 'look', 'detail', 'fx'];
export function groupList(on, diff, onlyIn) {
  const grid = el('div', 'lgroups');
  for (const [id, name, keys] of hooks.SYNC_GROUPS) {
    if (onlyIn && !onlyIn.includes(id)) continue;
    const lab = el('label', 'lgrp'),
      cb = el('input');
    cb.type = 'checkbox';
    cb.checked = on.has(id);
    cb.dataset.g = id;
    cb.onchange = () => {
      if (cb.checked) on.add(id);
      else on.delete(id);
    };
    const used = keys.some(k => k in diff);
    lab.append(cb, el('span', null, name), el('i', null, used ? 'set' : 'default'));
    lab.classList.toggle('used', used);
    grid.appendChild(lab);
  }
  return grid;
}
export function copySettings(groups, from) {
  const img = from && from.P ? from : S.cur;
  if (!img) return;
  const src = img === S.cur ? state.P : img.P;
  const done = g => {
    S.clipP = cloneP(src);
    S.clipGroups = g;
    S.clipFrom = img.name;
    S.clipboard = recipeDiff(src);
    store.set('clipGroups', g);
    $('#b-paste').disabled = false;
    const names = hooks.SYNC_GROUPS.filter(x => g.includes(x[0])).map(x => x[1]);
    toast('Copied ' + (names.length > 3 ? names.length + ' groups' : names.join(', ')) + '. Open another photo and paste.', 2600);
    if (hooks.LV.selecting) hooks.renderLibFoot();
  };
  if (Array.isArray(groups)) {
    done(groups);
    return;
  }
  const on = new Set(store.get('clipGroups', CLIP_DEFAULT)),
    b = el('div');
  b.append(el('p', 'note', 'Choose what to copy from ' + img.name + '. Groups marked “set” have been changed on it.'), groupList(on, recipeDiff(src)));
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri', 'Copy');
  go.type = 'button';
  go.id = 'copy-go';
  ft.appendChild(go);
  go.onclick = () => {
    closeDialog();
    done([...on]);
  };
  openDialog('Copy edits', b, ft);
  go.focus();
}
// Paste and Sync: write the ticked groups of the recipe `sp` into `P`, the recipe of `img`. The sliders' numbers are returned
// instead, for the caller to glide to or set
export function mergeGroups(img, P, sp, groups) {
  const nums = {};
  for (const [id, , keys] of hooks.SYNC_GROUPS)
    if (groups.includes(id))
      for (const k of keys) {
        if (k === 'masks') {
          const sel = P === state.P ? P.masks[S.sel] : null;
          P.masks = mergeMasks(P.masks, sp.masks);
          if (P === state.P) {
            // the selection stays on its mask; when that one is replaced, on a mask that is there, as after Undo
            const i = P.masks.indexOf(sel);
            S.sel = i >= 0 ? i : clamp(S.sel, P.masks.length ? 0 : -1, P.masks.length - 1);
          }
        } else if (typeof sp[k] === 'number') nums[k] = sp[k];
        else P[k] = JSON.parse(JSON.stringify(sp[k]));
      }
  // a crop that fits a straightened photo can reach past the edges of one with another shape. A folder photo still waiting
  // for its thumbnail has a stand-in size, so its crop is taken as it is
  if (groups.includes('geo') && !(img.lib && img.lib.pending)) P.geo.crop = fitCrop(img, P.geo, P.geo.crop);
  return nums;
}
export function pasteGroups(groups, label) {
  const sp = S.clipP;
  if (!sp || !S.cur) return Promise.resolve();
  settleAnims(); // a running Auto, preset or dial lands and commits first, as its own undo step
  const tgt = mergeGroups(S.cur, state.P, sp, groups);
  return tweenTo(tgt, 380, () => {
    syncAll();
    invalidate(0);
    commit(label || 'Paste settings');
  });
}
export function pasteSettings(groups) {
  if (!S.clipP) {
    toast('Nothing copied yet');
    return;
  }
  if (Array.isArray(groups)) return pasteGroups(groups);
  const on = new Set(S.clipGroups || CLIP_DEFAULT),
    b = el('div');
  b.append(
    el('p', 'note', 'Paste these groups' + (S.clipFrom ? ' from ' + S.clipFrom : '') + ' onto ' + (S.cur ? S.cur.name : 'this photo') + '. One undo step.'),
    groupList(on, recipeDiff(S.clipP), S.clipGroups),
  );
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri', 'Paste');
  go.type = 'button';
  go.id = 'paste-go';
  ft.appendChild(go);
  go.onclick = () => {
    const g = [...on];
    S.clipGroups = g;
    closeDialog();
    pasteGroups(g, 'Paste edits');
  };
  openDialog('Paste edits', b, ft);
  go.focus();
}
