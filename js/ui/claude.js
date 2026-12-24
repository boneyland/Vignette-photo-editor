// The in-app Claude panel: the ask bar on the photo, its reply line and details, asking Claude (askClaude), the state and
// rendition it is shown, and a test double for the `sample` capability. makeTools() is in js/ui/tools.js.
import { APP_NAME } from '../core/constants.js';
import { $, el, icon, ctx2d } from '../core/util.js';
import { S, store, __last, state, curPhoto } from '../core/state.js';
import { isCut, outSize, recipeDiff } from '../core/model.js';
import { E, GL } from '../app/gl.js';
import { appEl, coarse, isPhone, invalidate, floatReady, impulseReady, renderWith, syncMasks } from '../app/render.js';
import { canvasBlob } from '../app/export.js';
import { cpuFlat } from '../app/fallback2d.js';
import { applyCov } from '../app/formats.js';
import { goHist } from '../app/history.js';
import { dropTool } from './masks.js';
import { layerMaskHead } from '../app/layer-stack.js';
import { toast } from './toast.js';
import { layersReady } from '../app/layer-tex.js';
import { hooks } from '../core/hooks.js';
import { VL } from '../layers.js';
import { AI } from '../core/ai.js';

// whether a request is running (for the keyboard and the ghost tip), and a reset for the test double
export const askIsBusy = () => askBusy;
export function askReset() {
  askNoImg = askNoTools = false;
  askCool = 0;
  askRepairs = 0;
}

// ---- Claude as retoucher -----------------------------------------------------------------------------
const ASK_SUG = ['Faded 70s postcard', 'Moody blue hour', 'Clean and bright', 'Surprise me'];
const ASK_SUG_FOR = {
  portrait: ['Soft, warm skin', 'Quiet, soft portrait', 'Let the red blouse sing', 'Surprise me'],
  skyline: ['Make the yellow cab pop', 'Golden afternoon light', 'Moody city film', 'Surprise me'],
  waterfall: ['Richer greens, hold the water', 'Moody rainforest', 'Bright and airy', 'Surprise me'],
  beach: ['Warm late-afternoon light', 'Deeper turquoise sea', 'Faded summer postcard', 'Surprise me'],
  camera: ['Moody black and white', 'Warm skin, cool shadows', 'Grainy flash film', 'Surprise me'],
};
state.askCtl = null;
let askBusy = false,
  askRepairs = 0,
  askCool = 0,
  askNoImg = false,
  askNoTools = false,
  askLastText = '';
// the Claude panel: one button on the photo opens and closes it; closed by default, remembered per viewer
S.claudeOpen = store.get('claudeOpen', false) === true;
export function syncAskPanel() {
  const a = $('#ask'),
    b = $('#b-claude');
  if (!a) return;
  // on a phone a finished reply stands alone (the field comes back when it is dismissed), so together they never sit on the photo
  const open = !!S.sample && S.claudeOpen && !S.cull && !(isPhone() && askShown()),
    mini = !open && !!S.sample && !$('#ask-st').hidden;
  a.hidden = !(open || mini);
  a.classList.toggle('mini', mini);
  if (b) {
    b.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  placeFix();
}
export function toggleClaude(force) {
  if (force == null && isPhone() && askShown() && S.claudeOpen) {
    askDismiss();
    setTimeout(() => $('#ask-in').focus(), 30);
    return;
  } // the reply is in the way of the field: put it away first
  if (!S.sample) {
    hooks.developShow();
    return;
  } // without Claude the one button is the rule-based Fix it, and says so
  const was = S.claudeOpen;
  S.claudeOpen = force == null ? !S.claudeOpen : !!force;
  store.set('claudeOpen', S.claudeOpen);
  hooks.ghostClear();
  syncAskPanel();
  const a = $('#ask');
  if (S.claudeOpen && !was) {
    if (!state.reduceMotion) {
      a.classList.remove('opening');
      void a.offsetWidth;
      a.classList.add('opening');
      setTimeout(() => a.classList.remove('opening'), 260);
    }
    if (!coarse) setTimeout(() => $('#ask-in').focus(), 30);
  }
  if (!S.claudeOpen && document.activeElement === $('#ask-in')) $('#ask-in').blur();
}
export function showAsk(on) {
  const a = $('#ask');
  hooks.syncClaudeUI();
  if (!on) {
    a.hidden = true;
    placeFix();
    return;
  }
  a.classList.add('has-hint');
  hooks.hint(null);
  const sg = $('#ask-sug');
  sg.textContent = '';
  sg.hidden = false;
  hooks.ctaChips(sg);
  hooks.syncCta();
  (ASK_SUG_FOR[S.cur && S.cur.key] || ASK_SUG).forEach(t => {
    const c = el('button', 'chip', t);
    c.type = 'button';
    c.onpointerdown = e => e.preventDefault();
    c.onclick = () => {
      $('#ask-in').value = t;
      askClaude(t);
    };
    sg.appendChild(c);
  });
  syncAskPanel();
  requestAnimationFrame(placeFix);
}
// how long a finished reply stays: 6 s, longer for a long one (about 15 characters a second), at most 30 s
const readMs = t => Math.min(30000, Math.max(6000, 2000 + String(t || '').length * 65));
// the timer that hides a finished reply; it waits while the pointer is over the reply or focus is on its buttons (not
// on the prompt, which keeps focus after a send)
function armHide() {
  clearTimeout(askUI.t);
  const r = $('#ask-st');
  if (!askUI.ms || r.matches(':hover') || r.contains(document.activeElement)) return;
  askUI.t = setTimeout(() => {
    if (!document.querySelector('.dlg.ask-d')) askDismiss();
  }, askUI.ms);
}
export function askUI(o) {
  // o: {busy, text, steps, btn:[label, fn], priv, keep}; keep: an error or a stop, which stays until closed or a new ask
  const a = $('#ask'),
    st = $('#ask-st'),
    simple = appEl.dataset.mode === 'simple';
  st.hidden = !(o.busy || o.text);
  $('#ask-pulse').style.display = o.busy ? '' : 'none';
  // the work happens on the photo: the caption at the top says what is going on; the panel is a one-line pill in both modes,
  // and a finished reply is one line docked at the bottom edge (Undo, Details, close) that hides itself after 6 s
  a.classList.add('pill');
  a.classList.toggle('working', !!o.busy);
  st.classList.remove('open');
  clearTimeout(askUI.t);
  if (!st.dataset.holdWired) {
    st.dataset.holdWired = '1';
    st.addEventListener('pointerleave', () => setTimeout(armHide, 0));
    st.addEventListener('focusout', () => setTimeout(armHide, 0));
    st.addEventListener('pointerenter', () => clearTimeout(askUI.t));
    st.addEventListener('focusin', () => clearTimeout(askUI.t));
  }
  const res = !o.busy && !!o.text;
  a.classList.toggle('res', res);
  $('#ask-tx').textContent = o.busy ? (simple ? AI() + ' is working' + (o.steps ? '' : '…') : lastLine(o.text) || 'Working…') : o.text || '';
  if (o.steps != null) $('#ask-steps').textContent = o.steps;
  if (res) {
    askUI.full = { text: o.text, steps: o.steps != null ? o.steps : $('#ask-steps').textContent };
    $('#ask-head').textContent = headline(o.text);
  }
  $('#ask-more').hidden = !res || (headline(o.text) === String(o.text).trim() && !(askUI.full && askUI.full.steps));
  $('#ask-x').hidden = !res;
  const btn = $('#ask-btn');
  if (o.btn) {
    btn.hidden = false;
    btn.textContent = res && o.btn[0] === 'Undo all' ? 'Undo' : o.btn[0];
    btn.onclick = e => {
      e.stopPropagation();
      o.btn[1]();
    };
  } else btn.hidden = true;
  const pv = $('#ask-priv');
  if (o.priv != null) {
    pv.textContent = o.priv;
    pv.hidden = !o.priv || simple;
  }
  const go = $('#ask-go');
  go.textContent = '';
  go.appendChild(icon(o.busy ? 'stop' : 'send'));
  go.setAttribute('aria-label', o.busy ? 'Stop' : 'Send');
  askUI.ms = res && !o.keep ? readMs(o.text) : 0;
  armHide();
  syncAskPanel();
}
/** @type {number | undefined} its timer */
askUI.t = undefined;
/** how long the reply shown stays, in ms; 0 while it stays until closed */
askUI.ms = 0;
/** @type {{ text: string, steps: any } | undefined} the full answer, when the bubble shows a short one */
askUI.full = undefined;
// the first sentence, short enough for one line
function headline(t) {
  t = String(t || '')
    .replace(/\s+/g, ' ')
    .trim();
  const m = /^(.{12,}?[.!?])(\s|$)/.exec(t);
  let h = m ? m[1] : t;
  if (h.length > 72) h = h.slice(0, 70).replace(/\s+\S*$/, '') + '…';
  return h;
}
function lastLine(t) {
  t = String(t || '')
    .replace(/\s+/g, ' ')
    .trim();
  const p = t.split(/(?<=[.!?])\s+/);
  return p[p.length - 1].slice(-90);
}
export const askShown = () => {
  const a = $('#ask');
  return !!a && a.classList.contains('res') && !$('#ask-st').hidden;
};
export function askDismiss() {
  const a = $('#ask');
  clearTimeout(askUI.t);
  $('#ask-st').hidden = true;
  a.classList.remove('res');
  __last.askDismissed = Date.now();
  syncAskPanel();
}
export function askDetails() {
  const f = askUI.full;
  if (!f) return;
  clearTimeout(askUI.t);
  const b = el('div', 'ask-sheet');
  String(f.text || '')
    .split(/\n+/)
    .filter(Boolean)
    .forEach(p => b.appendChild(el('p', null, p)));
  const parts = String(f.steps || '').split(/\s{2}·\s{2}/),
    tail = /\s{3}\(([^)]*)\)$/.exec(parts[parts.length - 1] || '');
  if (tail) parts[parts.length - 1] = parts[parts.length - 1].slice(0, tail.index);
  const ch = parts.map(x => x.trim()).filter(Boolean);
  if (ch.length) {
    b.appendChild(el('b', null, 'Changes'));
    const ul = el('ul');
    ch.forEach(c => ul.appendChild(el('li', null, c)));
    b.appendChild(ul);
  }
  if (tail) b.appendChild(el('p', 'meta', tail[1]));
  hooks.openDialog(AI(), b).classList.add('ask-d');
}
// Fix it and Ideas always sit above the ask bar, whatever its height, so the bar never swallows their taps
export function placeFix() {
  const a = $('#ask'),
    f = $('#b-claude');
  if (!a || !f) return;
  const h = a.hidden ? 0 : a.offsetHeight + (isPhone() ? 8 : 14);
  const base = isPhone() ? 10 : 12,
    b = h ? h + 8 : base;
  f.style.bottom = b + 'px';
  const g = $('#ghosttip');
  if (g) g.style.bottom = b + 52 + 'px';
  const c = $('#crit');
  if (c) c.style.bottom = b + 56 + 'px';
}
export async function renditionBlob(long) {
  if (!GL) {
    return canvasBlob(cpuFlat(S.cur, state.P, ...fitWH(long)), 'image/jpeg', 0.86);
  }
  const img = S.cur,
    P = state.P, // of this photo: another may be open once the waits below are over
    [ow, oh] = outSize(img, P.geo),
    s = Math.min(1, long / Math.max(ow, oh)),
    w = Math.round(ow * s),
    h = Math.round(oh * s);
  await floatReady(img);
  await layersReady(P);
  await impulseReady(img, P); // last: while anything else is waited for, the view may put another clean-up in its place
  const pipe = E.pipe();
  syncMasks(img, P);
  renderWith(pipe, img, P, w, h, 0, { scale: s, sel: -1 });
  const px = applyCov(E.readFinal(pipe), pipe, false); // a transparent picture goes on white
  E.freePipe(pipe);
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  ctx2d(cv).putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0);
  return canvasBlob(cv, 'image/jpeg', 0.86);
}
const fitWH = long => {
  const [ow, oh] = outSize(S.cur, state.P.geo),
    s = Math.min(1, long / Math.max(ow, oh));
  return [Math.round(ow * s), Math.round(oh * s)];
};
function renderedStats() {
  // tonal facts about the current result, for Claude to check its own work
  const d = hooks.scopeFresh();
  if (!d) return null;
  const { px } = d,
    h = new Uint32Array(256);
  let n = 0,
    r = 0,
    g = 0,
    b = 0,
    ch = 0,
    cl = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue; // transparent: not a tone of the picture
    const y = (px[i] * 54 + px[i + 1] * 183 + px[i + 2] * 19) >> 8;
    h[y]++;
    n++;
    r += px[i];
    g += px[i + 1];
    b += px[i + 2];
    if (px[i] >= 254 || px[i + 1] >= 254 || px[i + 2] >= 254) ch++;
    if (px[i] <= 1 && px[i + 1] <= 1 && px[i + 2] <= 1) cl++;
  }
  if (!n) return null; // all of it is transparent
  const pct = p => {
    let a = 0;
    for (let i = 0; i < 256; i++) {
      a += h[i];
      if (a >= n * p) return Math.round(i / 2.55);
    }
    return 100;
  };
  return {
    luminance_percentiles_0_100: { p1: pct(0.01), p10: pct(0.1), p50: pct(0.5), p90: pct(0.9), p99: pct(0.99) },
    mean_rgb_0_100: [r, g, b].map(v => Math.round(v / n / 2.55)),
    clipped_highlights_percent: +((ch / n) * 100).toFixed(2),
    clipped_shadows_percent: +((cl / n) * 100).toFixed(2),
  };
}
const r4 = v => +v.toFixed(4);
const pt4 = p => p.map(r4);
// a mask's place or range, under the names add_mask takes them by
const maskShape = m =>
  m.type === 'linear'
    ? { from: pt4(m.p0), to: pt4(m.p1) }
    : m.type === 'radial'
      ? { center: pt4(m.c), radius: pt4(m.r), rotation: r4(m.rot), feather: m.feather }
      : m.type === 'sky' || m.type === 'subject'
        ? { feather: m.feather }
        : m.type === 'lum'
          ? { range_from: m.lo, range_to: m.hi, smoothness: m.smooth }
          : m.type === 'color'
            ? { tolerance: m.tol }
            : m.type === 'area'
              ? { feather: m.feather, outlines: m.parts.length }
              : {};
/** the framing as the tools name it: the crop is a part of the whole frame as it is turned, flipped and straightened */
export function geoForClaude() {
  const g = state.P.geo;
  return {
    crop: pt4(g.crop),
    rotated_clockwise_degrees: g.rot * 90, // before the flips
    flipped_horizontal: g.flipH,
    flipped_vertical: g.flipV,
    perspective_vertical: g.perspV,
    perspective_horizontal: g.perspH,
  };
}
// the Background's own settings, as update_layer names them
export function photoState() {
  const { on, lock, opacity, exposure, contrast, saturation } = state.P.bg || VL.PHOTO;
  return { locked: !!lock, visible: on, opacity, exposure, contrast, saturation };
}
export function stateForClaude() {
  const d = recipeDiff(state.P),
    o = {};
  for (const k in d) if (k !== 'masks' && k !== 'geo' && k !== 'bg') o[k] = d[k];
  return {
    settings_changed_from_neutral: o,
    crop_aspect: state.P.geo.aspect,
    straighten_degrees: state.P.geo.angle,
    ...geoForClaude(),
    masks: state.P.masks.map((m, i) => ({
      index: i,
      type: m.type,
      name: m.name,
      on: m.on,
      invert: m.invert,
      amount: m.opacity,
      ...maskShape(m),
      // combined with the masks above it, up to the first one that is not
      ...(i > 0 && m.op ? { combined: { add: 'add', sub: 'subtract', int: 'intersect' }[m.op] } : {}),
      ...(isCut(state.P.masks, i) ? { make_transparent: true } : {}),
      ...(m.layer != null
        ? { shapes_layer: state.P.layers.findIndex(l => l.id === m.layer) }
        : { adjustments: Object.fromEntries(Object.entries(m.adj).filter(([k, v]) => v !== 0)) }),
    })),
    layers: state.P.layers.map((L, i) => {
      const h = layerMaskHead(L);
      return Object.assign(
        {
          index: i,
          kind: L.kind || 'image',
          name: L.name,
          visible: L.on,
          blend: L.blend,
          opacity: L.opacity,
          center: [+L.x.toFixed(3), +L.y.toFixed(3)],
          scale: +L.scale.toFixed(3),
          rotation: L.rot,
          flip: L.flipH,
          flip_vertical: L.flipV,
          exposure: L.exposure,
          contrast: L.contrast,
          saturation: L.saturation,
          mask: h >= 0 ? { type: state.P.masks[h].type, index: h, invert: state.P.masks[h].invert } : null,
        },
        hooks.vecState(L),
      );
    }),
    photo_itself: state.P.bg ? photoState() : 'locked', // the Background
    rendered_result: renderedStats(),
  };
}
export const ADJ_DOC =
  'exposure (-5..5 stops), contrast, highlights, shadows, whites, blacks, fade (0..100, lifts the blacks and softens the whites like faded film), temp (+ warmer, - cooler), tint (+ magenta, - green), vibrance, saturation, texture, clarity, dehaze (all -100..100), sharpen (0..150), sharpMask (0..100), nr and nrColor (noise reduction 0..100), impulse (0..100 salt-and-pepper / impulse noise removal; remove_impulse_noise reports what it did), moire (0..100 colour moiré removal), stripes (0..100 row and column stripe removal; remove_stripe_noise reports what it did), deband (0..100 smooths posterised steps in smooth gradients such as skies; remove_banding), descreen (0..100 removes the halftone dot screen of a scanned printed picture and its moiré; remove_halftone reports what it found), hdr (0..100 HDR look: local tone mapping that pulls detail out of blown highlights and blocked shadows), hdrDetail, hdrBright, hdrContrast, hdrColor (-100..100, its detail and S-curves; apply_hdr_look sets them together), vignette (-100 darkens the corners), grain (0..100), grainSize, grainRough (0..100), halation (0..100, red glow around lights), bloom (0..100), ca (-100..100 colour fringing), lookAmt (0..100 strength of the film look)';
// the sliders set_adjustments takes besides those in ADJ_DOC, which other prompts share: finer controls and effects
export const ADJ_MORE =
  'sharpRadius (0.5..3 px), sharpDetail (0..100), mottle (0..100 brightness mottling), deblock (0..100 JPEG blocks), halo (0..100 sharpening halos), impulseWin (3 or 5, the window of impulse), stripeDir (0 both, 1 rows, 2 columns), lensDist and lensVig (-100..100 lens distortion and vignetting), defringeP and defringeG (0..100 purple and green fringes), the parametric curve pcHi, pcLi, pcDa, pcSh (-100..100 highlights, lights, darks, shadows) with its splits pcS1 (5..45), pcS2 (30..70), pcS3 (55..95), vigMid and vigFeather (0..100) and vigRound (-100..100) shape the vignette, lookMood (-100..100 mood of the film look), dust, scratches, diffuse, glow (0..100), leak (0..100 light leak) with leakType (0..5 shape), leakRot (0..360 degrees), leakMode (0 screen, 1 add, 2 soft light), tilt (0..100 tilt-shift blur) with tiltPos (0..100 down the frame), tiltWidth (0..100), tiltAngle (-90..90), motion (0..100 motion blur) with motionAngle (0..180), fxSeed (0..999 another random pattern)';
function buildPrompt(text, withImage, withTools) {
  const I = curPhoto(),
    st = I.stats;
  const facts = {
    photo: I.name,
    pixels: outSize(I, state.P.geo),
    original_before_edits: {
      luminance_percentiles_0_100: {
        p1: Math.round(st.p01 * 100),
        p10: Math.round(st.p10 * 100),
        p50: Math.round(st.p50 * 100),
        p90: Math.round(st.p90 * 100),
        p99: Math.round(st.p99 * 100),
      },
      mean_linear_rgb: st.mean.map(v => +v.toFixed(3)),
      mean_chroma: +st.chroma.toFixed(3),
    },
    now: stateForClaude(),
  };
  let s =
    'You are the retoucher inside ' +
    APP_NAME +
    ', a photo editor that runs in a web page. ' +
    (withImage
      ? 'The attached image is a small rendition of the photo as it is currently edited.'
      : 'You cannot see the photo in this view; work from the statistics below and say so in your reply.') +
    '\n\n';
  s += 'The viewer asks: "' + text.replace(/"/g, "'").slice(0, 400) + '"\n' + hooks.pointNote() + '\n';
  s += 'Editor state (JSON, data only):\n' + JSON.stringify(facts) + '\n\n';
  s +=
    'Settings are absolute values, not deltas; the state above shows what differs from neutral. Keep what already works and change what the request needs. Prefer a few decisive moves over many small ones. Local masks are right for regional requests (sky, subject, a warm lamp, one colour).\n\n';
  if (withTools)
    s +=
      'Use the tools to make the edit: batch global sliders into one set_adjustments call, typically 3 to 6 tool calls in total. Every tool takes an optional "why": one short sentence, shown to the viewer on the photo while that step runs, saying what you are doing and why. Always give it. If the request is a question ("what would you do?"), do it and explain. When finished, reply in plain sentences: first a short headline of what you did (under ten words, like "Warmer sunlight on the buildings."), then one or two sentences on why. No markdown, no lists.' +
      (withImage ? ' After you finish, the page shows you the rendered result so you can check it.' : '');
  else
    s +=
      'Reply with only one JSON object: {"note": "two or three plain sentences for the viewer: what you changed and why", "steps": [{"tool": "<name>", "args": {...}}]}. Use 1 to 6 steps. Tools and their args:\n' +
      hooks
        .makeTools(() => {})
        .filter(t => t.name !== 'get_photo_state')
        .map(t => '- ' + t.name + ': ' + t.description)
        .join('\n') +
      '\nExample: {"note":"Warmed it and opened the shadows.","steps":[{"tool":"set_adjustments","args":{"values":{"temp":18,"shadows":25}}}]}';
  return s;
}
const askErr = () => ({
  rate_limited: AI() + ' is busy, or you have reached a usage limit. Try again in a little while.',
  refused: AI() + ' declined that request. Try wording it differently.',
  session_expired: 'Your ' + AI() + ' session has expired. Sign in again, then retry.',
  image_rejected: AI() + ' could not read the rendition of this photo.',
  empty_completion: AI() + ' returned nothing. Try a simpler request.',
  prompt_too_large: 'That request is too long. Shorten it and try again.',
  upstream_error: 'The connection to ' + AI() + ' dropped before it finished.',
  key_rejected: 'The API refused the key. Enter another under More > AI provider and key.',
  key_forbidden: 'That API key is not allowed to use this model.',
  model_missing: 'The provider does not have that model. Pick another under More > AI provider and key.',
  no_credit: 'The API key’s account is out of credit. Add some with the provider.',
});
export async function askClaude(text) {
  text = String(text || '').trim();
  if (!text || !S.sample) return;
  if (askBusy) return;
  const now = Date.now();
  if (now < askCool) {
    askUI({ text: 'Give it ' + Math.ceil((askCool - now) / 1000) + ' more seconds before asking again.' });
    return;
  }
  hooks.endIntro();
  dropTool();
  askBusy = true;
  askLastText = text;
  state.askCtl = new AbortController();
  const ctl = state.askCtl,
    sample = S.sample;
  const steps = [],
    t0 = Date.now(),
    img0 = curPhoto(),
    top0 = img0.hist[img0.hi]; // the step itself, not its place: an undo by a tool, or the cap on steps, can put another one there
  const log = s => {
    steps.push(s);
    askUI({ busy: true, text: stream || 'Working…', steps: steps.join('  ·  '), btn: ['Stop', () => ctl.abort()] });
  };
  let stream = '';
  $('#ask-sug').hidden = true;
  hooks.syncCta();
  askUI({ busy: true, text: 'Thinking…', steps: '', btn: ['Stop', () => ctl.abort()], priv: '' });
  /** @type {{ text: string, steps: any[], outcome: string, mode: any, reply: any, code: any, checked?: boolean, checkError?: string, said?: string }} what the last request did (__last.ask, read by the tests) */
  const rec = (__last.ask = { text, steps, outcome: 'running', mode: null, reply: null, code: null });
  try {
    /** @type {any} */
    let lim = null;
    try {
      lim = await sample.limits();
    } catch (e) {}
    const canImg = !!(lim && lim.images) && (!Array.isArray(lim.images.mediaTypes) || lim.images.mediaTypes.includes('image/jpeg')) && !askNoImg,
      canTools = !!(lim && lim.tools) && !askNoTools;
    askUI({
      busy: true,
      text: 'Thinking…',
      btn: ['Stop', () => ctl.abort()],
      priv: canImg
        ? 'A 768 px copy of this edit is being sent to ' + AI() + ' with your request. The full-size photo stays in this page.'
        : 'No image is sent in this view: ' + AI() + ' gets your request and numbers describing the photo (histogram, average colour).',
    });
    let blob = null;
    if (canImg) blob = await renditionBlob(768);
    if (ctl.signal.aborted) throw { code: 'cancelled' };
    const prompt = buildPrompt(text, !!blob, canTools),
      opts = { signal: ctl.signal };
    if (blob) opts.images = blob;
    let reply;
    if (canTools) {
      rec.mode = 'tools';
      let tools = hooks.showTools(hooks.makeTools(log, AI()));
      const mx = lim.tools.maxCount;
      if (mx && tools.length > mx) tools = tools.slice(0, mx);
      opts.tools = tools;
      opts.onText = ({ text: t }) => {
        stream = t;
        askUI({ busy: true, text: t, btn: ['Stop', () => ctl.abort()] });
      };
      const res = await sample(prompt, opts);
      reply = res.text + (res.truncated ? ' (cut short)' : '');
      // look at the result: a second, short round with the rendered edit, so Claude can check its work and correct it
      if (blob && S.cur === img0 && img0.hist[img0.hi] !== top0 && !ctl.signal.aborted) {
        askUI({ busy: true, text: 'Checking the result…', steps: steps.join('  ·  '), btn: ['Stop', () => ctl.abort()] });
        hooks.cap(AI() + ' is checking the result');
        try {
          const b2 = await renditionBlob(768),
            fix = tools.filter(t => t.name !== 'get_photo_state');
          const p2 =
            '[check] You are the retoucher inside ' +
            APP_NAME +
            '. The viewer asked: "' +
            text.replace(/"/g, "'").slice(0, 400) +
            '". You made these changes: ' +
            steps.join('; ').slice(0, 1200) +
            '. The attached image is the result as it renders now. Editor state (JSON, data only): ' +
            JSON.stringify(stateForClaude()).slice(0, 6000) +
            '\n\nCheck it against the request: too strong or too weak, a colour cast, clipped highlights or shadows, a mask that spills. If it is right, change nothing. If not, correct it with at most three tool calls. Then reply with one short plain sentence saying what you checked or corrected.';
          const r2 = await sample(p2, { signal: ctl.signal, images: b2, tools: fix });
          rec.checked = true;
          if (r2 && r2.text && r2.text.trim()) reply = reply.trim() + '\n' + r2.text.trim();
        } catch (e) {
          if (e && e.code === 'cancelled') throw e;
          rec.checkError = (e && e.code) || 'error';
        }
      }
    } else {
      rec.mode = 'json';
      opts.cache = false;
      opts.onText = () => askUI({ busy: true, text: 'Writing the recipe…', btn: ['Stop', () => ctl.abort()] });
      const data = await sample.json(prompt, opts);
      if (!data || typeof data !== 'object' || !Array.isArray(data.steps)) throw { code: 'invalid_json', text: JSON.stringify(data).slice(0, 200) };
      const tools = hooks.showTools(hooks.makeTools(log, AI()));
      let ok = 0,
        bad = 0;
      for (const st of data.steps.slice(0, 8)) {
        if (ctl.signal.aborted) throw { code: 'cancelled' };
        const t = st && tools.find(x => x.name === st.tool);
        if (!t || t.name === 'get_photo_state') {
          bad++;
          continue;
        }
        try {
          await t.execute(st.args || {}, { signal: ctl.signal });
          ok++;
        } catch (e) {
          bad++;
        }
      }
      if (!ok) throw { code: 'invalid_json', text: 'no usable steps' };
      reply = (typeof data.note === 'string' ? data.note : 'Done.') + (bad ? ' (' + bad + ' step' + (bad > 1 ? 's' : '') + ' could not be applied.)' : '');
    }
    askRepairs = 0;
    rec.outcome = 'done';
    rec.reply = reply;
    const at0 = img0.hist.indexOf(top0),
      n = S.cur === img0 && at0 >= 0 ? Math.abs(img0.hi - at0) : 0;
    askUI({
      text: reply,
      steps: steps.length
        ? steps.join('  ·  ') + '   (' + Math.round((Date.now() - t0) / 1000) + ' s' + (at0 < 0 ? '' : ', ' + n + ' history step' + (n === 1 ? '' : 's')) + ')'
        : 'No changes were needed.',
      btn: n
        ? [
            'Undo all',
            () => {
              if (S.cur === img0) {
                const at = img0.hist.indexOf(top0); // gone once someone undid past it and made another edit
                if (at >= 0) goHist(at);
                askUI({ text: at >= 0 ? 'Reverted to how it was before you asked.' : 'How it was before you asked is no longer in History.', steps: '' });
              }
            },
          ]
        : null,
      priv: '',
    });
    $('#ask-in').value = '';
  } catch (e) {
    const code = (e && e.code) || 'upstream_error';
    rec.outcome = 'error';
    rec.code = code;
    // a provider from More > AI provider and key: its own words, so a failure can be told apart from a dropped line
    const said =
      sample && /** @type {any} */ (sample).viaKey && e && typeof e.message === 'string' && e.message !== code
        ? ' ' + AI() + ' said: “' + (e.message.length > 240 ? e.message.slice(0, 239) + '…' : e.message) + '”'
        : '';
    rec.said = said;
    const kept = steps.length ? steps.join('  ·  ') : '';
    const retry = ['Try again', () => askClaude(askLastText)];
    // an error or a stop stays until it is closed or the next ask: it carries Try again and the provider's words
    const show = o => askUI(Object.assign({ keep: true }, o));
    if (code === 'cancelled')
      show({ text: steps.length ? 'Stopped. What ' + AI() + ' had already changed is in History.' : 'Stopped.', steps: kept, priv: '' });
    else if (['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'].includes(code)) {
      S.sample = null;
      showAsk(false);
      toast(AI() + ' is not available here. Auto and the looks do the same job by hand.', 3600);
    } else if (code === 'images_unavailable') {
      askNoImg = true;
      show({ text: 'This view cannot send images to ' + AI() + '. Ask again and it will work from the numbers instead.', steps: kept, btn: retry, priv: '' });
    } else if (code === 'tools_unavailable') {
      askNoTools = true;
      show({
        text: 'This view cannot let ' + AI() + ' drive the sliders directly. Ask again and it will send a recipe instead.' + said,
        steps: kept,
        btn: retry,
        priv: '',
      });
    } else if (code === 'invalid_json') {
      askRepairs++;
      show({
        text: askRepairs < 3 ? AI() + '’s answer was not a usable recipe.' : 'Still not a usable recipe. Try a simpler request.',
        steps: kept,
        btn: askRepairs < 3 ? retry : null,
        priv: '',
      });
    } else if (code === 'rate_limited') {
      askCool = Date.now() + 20000;
      show({ text: askErr().rate_limited + said, steps: kept, priv: '' });
    } else if (code === 'refused') show({ text: askErr().refused + said, steps: kept, priv: '' });
    else
      show({
        text: (askErr()[code] || askErr().upstream_error) + said + (steps.length ? ' The steps listed were applied and are in History.' : ''),
        steps: kept,
        btn: code === 'upstream_error' || !askErr()[code] ? retry : null,
        priv: '',
      });
  }
  hooks.pointDone();
  askBusy = false;
  state.askCtl = null;
  $('#ask-sug').hidden = false; // the chips belong to the panel: back as soon as the run ends
  hooks.cap(null);
  S.flash = false;
  invalidate(1);
  hooks.syncCta();
}
// A test double for the `sample` capability. Inert unless a test calls __app.mock().
// a reply as long as the real ones: a headline, then several sentences (used by the round-6 tests)
const MOCK_LONG =
  'Warmer sunlight on the street. I raised the colour temperature and added a touch of magenta so the brick and the glass tower pick up a late-afternoon glow, lifted the shadows under the overpass, and pulled the highlights back so the pale clouds keep their detail. A sky mask cools and deepens the sky slightly so the warmth reads on the buildings rather than everywhere, and a linear gradient darkens the road a little to hold the eye on the tower. If it feels too orange, lowering Temp is the quickest fix.';
export function mockSample(spec) {
  const rec = { calls: /** @type {any[]} */ ([]), results: /** @type {any[]} */ ([]) };
  const run = (json, input, opts) =>
    new Promise((res, rej) => {
      opts = opts || {};
      const isCheck = typeof input === 'string' && input.startsWith('[check]');
      rec.calls.push({
        check: isCheck,
        json,
        input,
        hasImage: !!opts.images,
        nImages: Array.isArray(opts.images) ? opts.images.length : opts.images ? 1 : 0,
        tier: opts.modelTier || null,
        cache: opts.cache,
        tools: (opts.tools || []).map(t => t.name),
      });
      const sig = opts.signal;
      let acc = '',
        dead = false;
      const fail = (code, text) => {
        if (dead) return;
        dead = true;
        const e = { code, message: 'mock ' + code };
        if (text) e.text = text;
        rej(e);
      };
      if (sig) {
        if (sig.aborted) return fail('cancelled');
        sig.addEventListener('abort', () => fail('cancelled', acc));
      }
      const wait = ms => new Promise(r => setTimeout(r, ms));
      (async () => {
        await wait(spec.delay == null ? 40 : spec.delay);
        if (dead) return;
        if (spec.fail && !spec.failAfter) return fail(spec.fail);
        if (opts.images && spec.images === false) return fail('images_unavailable');
        if (opts.tools && spec.tools === false) return fail('tools_unavailable');
        const script = isCheck ? spec.checkScript : spec.script;
        if (!json && opts.tools && script) {
          let n = 0;
          for (const st of script) {
            if (dead) return;
            const t = opts.tools.find(x => x.name === st.tool);
            let r;
            try {
              r = t ? await t.execute(st.args || {}, { signal: sig || new AbortController().signal }) : 'Error: no such tool';
            } catch (e) {
              r = 'Error: ' + (e && e.message);
            }
            rec.results.push(r);
            n++;
            if (spec.fail && spec.failAfter === n) return fail(spec.fail, acc);
            await wait(spec.stepDelay == null ? 30 : spec.stepDelay);
          }
        }
        const jv = json && typeof spec.json === 'function' ? spec.json(typeof input === 'string' ? input : JSON.stringify(input), opts) : spec.json;
        const text = json
          ? spec.badJson
            ? 'Here is what I would do: brighten it.'
            : JSON.stringify(jv)
          : isCheck
            ? spec.checkText || 'Checked the result: it does what you asked.'
            : spec.long
              ? MOCK_LONG
              : spec.text || 'Done.';
        for (const part of text.match(/[\s\S]{1,14}/g) || []) {
          if (dead) return;
          acc += part;
          try {
            opts.onText && opts.onText({ text: acc, delta: part });
          } catch (e) {}
          await wait(spec.charDelay == null ? 4 : spec.charDelay);
        }
        if (dead) return;
        dead = true;
        if (json) {
          if (spec.badJson) return rej({ code: 'invalid_json', message: 'mock', text });
          res(JSON.parse(text));
        } else res({ text: acc, truncated: !!spec.truncated, modelTierApplied: 'default' });
      })();
    });
  const f = (i, o) => run(false, i, o);
  f.json = (i, o) => run(true, i, o);
  f.limits = async () => {
    const l = { maxPromptBytes: 262144 };
    if (spec.images !== false || spec.limitsLie) l.images = { maxCount: 4, maxInputBytes: 2e7, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] };
    if (spec.tools !== false || spec.limitsLie) l.tools = { maxCount: spec.maxTools || 16 };
    if (spec.noLimits) throw { code: 'upstream_error' };
    return l;
  };
  f.rec = rec;
  return f;
}
