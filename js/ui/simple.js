// Simple mode: the photo, a strip of looks you scrub through, a dial, five tools. Both modes drive the same recipe P;
// switching never loses work. Also the sound ticks, the dial, the Simple/Pro switch and the invitation (the first
// screen). Moved out of vignette.js without changes.
import { clamp, $, el, icon, ctx2d } from '../core/util.js';
import { store, S, state } from '../core/state.js';
import { LOOK_AMT0, APP_NAME } from '../core/constants.js';
import { rangeOf, NAMES, DEF, LOOKS, fitCrop, ASPECTS, cloneP, newP, outSize, lookById } from '../core/model.js';
import { GL } from '../app/gl.js';
import { DPR, syncAll, invalidate, schedule, syncers, stageFor, appEl, coarse, settlers } from '../app/render.js';
import { commit, fmtVal } from '../app/history.js';
import { renderTiledSync } from '../app/export.js';
import { selectImage } from '../app/photos.js';
import { seg, ibtn } from './components.js';
import { buildFramePane } from './frames.js';
import { setTool, maxCrop, refitCrop, buildToolbar2 } from './masks.js';
import { shimmer } from './interactions.js';
import { MY_FAM, wireVibeDrop, openVibe } from './vibe.js';
import { toast } from './toast.js';
import { hooks } from '../core/hooks.js';

const INK = () => (appEl.dataset.theme === 'light' ? '20,20,20' : '255,255,255');
// ============================================================================
// Simple mode: the photo, a strip of looks you scrub through, a dial, five tools.
// Both modes drive the same recipe P; switching never loses work.
// ============================================================================

// ---- sound: soft mechanical ticks, only after a gesture, never required -----------------
export const SFX = { on: store.get('sound', true), ctx: /** @type {AudioContext | null} */ (null), last: 0, noise: /** @type {AudioBuffer | null} */ (null) };
function sfxInit() {
  if (SFX.ctx || !SFX.on) {
    if (SFX.ctx && SFX.ctx.state === 'suspended') SFX.ctx.resume().catch(() => {});
    return;
  }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const c = new AC(),
      out = c.createGain();
    out.gain.value = 0.8;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    out.connect(comp);
    comp.connect(c.destination);
    const nb = c.createBuffer(1, Math.round(c.sampleRate * 0.08), c.sampleRate),
      d = nb.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    SFX.ctx = c;
    SFX.out = out;
    SFX.noise = nb;
  } catch (e) {
    SFX.ctx = null;
  }
}
document.addEventListener('pointerdown', sfxInit, true);
document.addEventListener('keydown', sfxInit, true);
export function sfx(kind, k) {
  // kind: tick | detent | snap | shutter
  if (!SFX.on || !SFX.ctx || SFX.ctx.state !== 'running') return;
  const c = SFX.ctx,
    now = c.currentTime;
  if (kind === 'tick' && now - SFX.last < 0.028) return;
  SFX.last = now;
  k = k == null ? 1 : k;
  try {
    const src = c.createBufferSource();
    src.buffer = SFX.noise;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = kind === 'snap' ? 1.4 : 2.6;
    bp.frequency.value = kind === 'tick' ? 3200 + 900 * k : kind === 'detent' ? 2100 : kind === 'shutter' ? 1500 : 1100;
    const g = c.createGain(),
      peak = (kind === 'tick' ? 0.16 : kind === 'detent' ? 0.3 : kind === 'shutter' ? 0.34 : 0.32) * k,
      dec = kind === 'tick' ? 0.018 : kind === 'detent' ? 0.035 : 0.06;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(peak, now + 0.0015);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dec);
    src.connect(bp);
    bp.connect(g);
    g.connect(SFX.out);
    src.start(now);
    src.stop(now + dec + 0.01);
    if (kind !== 'tick') {
      const o = c.createOscillator(),
        og = c.createGain();
      o.frequency.value = kind === 'detent' ? 1250 : 640;
      og.gain.setValueAtTime(0.0001, now);
      og.gain.exponentialRampToValueAtTime(0.05 * k, now + 0.002);
      og.gain.exponentialRampToValueAtTime(0.0001, now + 0.03);
      o.connect(og);
      og.connect(SFX.out);
      o.start(now);
      o.stop(now + 0.04);
    }
  } catch (e) {}
}
export function setSound(on) {
  SFX.on = on;
  store.set('sound', on);
  if (!on && SFX.ctx) {
    try {
      SFX.ctx.close();
    } catch (e) {}
    SFX.ctx = null;
  }
  const b = $('#b-sound');
  if (b) {
    b.textContent = '';
    b.appendChild(icon(on ? 'sound' : 'mute'));
    b.setAttribute('data-tip', on ? 'Sound on' : 'Sound off');
    b.setAttribute('aria-label', on ? 'Sound on' : 'Sound off');
  }
}

// ---- the dial: a curved ruler with momentum, detents and fine adjust ----------------------------
// o: {label, min, max, step, def, get, set, start, end, fmt, span, tick, major, detents, name, commitLabel}
export function dial(o) {
  const w = el('div', 'dialw'),
    hd = el('div', 'dh'),
    lb = el('span', 'dl'),
    dv = el('span', 'dv num'),
    fn = el('span', 'df', 'Fine'),
    cv = el('canvas');
  hd.append(lb, dv);
  w.append(hd, fn, cv);
  const x = ctx2d(cv);
  /** @type {any} the dial's settings: bind() sets them before the dial is shown */
  let cfg = null,
    anim = 0,
    /** @type {any} */
    drag = null,
    vel = 0,
    rv = 0,
    /** @type {number | null} */
    shown = null,
    /** @type {number | null} */
    lastDet = null,
    /** @type {number | null} */
    lastMaj = null;
  cv.tabIndex = 0;
  cv.setAttribute('role', 'slider');
  function bind(c) {
    endAnim(); // a coast still running belongs to the old control: land it there before cfg changes
    cfg = Object.assign({ step: 1, def: 0, detents: [c.def || 0] }, c);
    if (!cfg.span) cfg.span = (cfg.max - cfg.min) * 0.6;
    if (!cfg.tick) cfg.tick = cfg.span / 50;
    if (!cfg.major) cfg.major = cfg.tick * 5;
    lb.textContent = cfg.label || '';
    cv.setAttribute('aria-label', cfg.label || 'Dial');
    cv.setAttribute('aria-valuemin', String(cfg.min));
    cv.setAttribute('aria-valuemax', String(cfg.max));
    shown = null;
    draw();
  }
  const q = v => clamp(+(Math.round(v / cfg.step) * cfg.step).toFixed(4), cfg.min, cfg.max);
  const fmt = v => (cfg.fmt ? cfg.fmt(v) : (cfg.min < 0 && v > 0 ? '+' : '') + (cfg.step < 1 ? v.toFixed(cfg.step < 0.1 ? 2 : 1) : String(Math.round(v))));
  const ppu = () => cv.clientWidth / cfg.span;
  function draw() {
    if (!cfg) return;
    const W0 = cv.clientWidth,
      d = DPR();
    if (!W0) return;
    const W = Math.round(W0 * d),
      H = Math.round(46 * d);
    if (cv.width !== W || cv.height !== H) {
      cv.width = W;
      cv.height = H;
    }
    const v = cfg.get();
    dv.textContent = fmt(v);
    cv.setAttribute('aria-valuenow', v);
    cv.setAttribute('aria-valuetext', fmt(v));
    x.clearRect(0, 0, W, H);
    const cx = W / 2,
      pu = W / cfg.span,
      half = cfg.span / 2,
      t0 = Math.floor((v - half) / cfg.tick) * cfg.tick;
    const lo = Math.min(cfg.def, v),
      hi = Math.max(cfg.def, v);
    for (let u = t0; u <= v + half + cfg.tick; u += cfg.tick) {
      const uu = +u.toFixed(5);
      if (uu < cfg.min - 1e-6 || uu > cfg.max + 1e-6) continue;
      const px = cx + (uu - v) * pu,
        nx = (px - cx) / (W / 2);
      if (Math.abs(nx) > 1.02) continue;
      const maj = Math.abs(uu / cfg.major - Math.round(uu / cfg.major)) < 1e-4,
        det = cfg.detents.some(dd => Math.abs(dd - uu) < cfg.tick * 0.5);
      const y0 = (7 + nx * nx * 11) * d,
        len = (maj ? 13 : 7) * d,
        ang = nx * 0.32,
        a = Math.pow(Math.max(0, 1 - nx * nx), 1.4);
      const inFill = uu >= lo - 1e-6 && uu <= hi + 1e-6 && Math.abs(hi - lo) > 1e-6;
      x.strokeStyle = inFill ? 'rgba(' + INK() + ',' + (0.95 * a).toFixed(3) + ')' : 'rgba(150,150,150,' + ((maj ? 0.75 : 0.42) * a).toFixed(3) + ')';
      x.lineWidth = (maj ? 1.5 : 1) * d;
      x.beginPath();
      x.moveTo(px, y0);
      x.lineTo(px + Math.sin(ang) * len, y0 + Math.cos(ang) * len);
      x.stroke();
      if (det) {
        x.fillStyle = 'rgba(' + INK() + ',' + (0.9 * a).toFixed(3) + ')';
        x.beginPath();
        x.arc(px + Math.sin(ang) * (len + 6 * d), y0 + Math.cos(ang) * (len + 6 * d), 1.6 * d, 0, 7);
        x.fill();
      }
    }
    x.fillStyle = 'rgb(' + INK() + ')';
    x.beginPath();
    x.roundRect ? x.roundRect(cx - 1.25 * d, 1 * d, 2.5 * d, 27 * d, 1.25 * d) : x.rect(cx - 1.25 * d, 1 * d, 2.5 * d, 27 * d);
    x.fill();
  }
  function setV(v, quiet) {
    // apply a raw value: magnet detents, quantise, ticks
    rv = clamp(v, cfg.min, cfg.max);
    let out = rv;
    const mag = 7 / ppu();
    /** @type {number | null} */
    let det = null;
    for (const dd of cfg.detents)
      if (Math.abs(rv - dd) < mag) {
        out = dd;
        det = dd;
      }
    out = q(out);
    if (det !== null && lastDet !== det && !quiet) sfx('detent');
    lastDet = det;
    const mj = Math.floor(out / cfg.major + 1e-6);
    if (lastMaj !== null && mj !== lastMaj && det === null && !quiet) sfx('tick', 0.7);
    lastMaj = mj;
    if (out !== cfg.get()) {
      cfg.set(out);
      syncAll();
    }
    draw();
  }
  const stopAnim = () => {
    if (anim) cancelAnimationFrame(anim);
    anim = 0;
  };
  /** @type {(() => void) | null} how the running coast or spring lands */
  let settle = null;
  // stop a coast or spring and land it, committing on the control it ran on (a rebind, a new touch or a photo switch)
  const endAnim = () => {
    const f = settle;
    if (!f) return;
    settle = null;
    stopAnim();
    settlers.delete(endAnim);
    f();
  };
  const arm = f => {
    settle = f;
    settlers.add(endAnim);
  };
  const finish = label => {
    S.dragging = false;
    if (S.draft) {
      S.draft = false;
      invalidate(0);
    }
    cfg.end && cfg.end();
    if (label !== false) commit(label || (cfg.name || cfg.label) + ' ' + fmt(cfg.get()));
    schedule();
  };
  cv.addEventListener('pointerdown', e => {
    if (!cfg || e.button > 0) return;
    e.preventDefault();
    endAnim(); // catching a coast keeps its history entry
    cv.setPointerCapture(e.pointerId);
    cv.focus({ preventScroll: true });
    const now = performance.now();
    if (drag === null && dial.lastTap && dial.lastTap.cv === cv && now - dial.lastTap.t < 300) {
      dial.lastTap = null;
      springTo(cfg.def, true);
      return;
    }
    dial.lastTap = { cv, t: now };
    drag = { x: e.clientX, t: e.timeStamp || now, v0: cfg.get(), moved: false, cy: cv.getBoundingClientRect().top + 23 };
    rv = cfg.get();
    vel = 0;
    lastMaj = Math.floor(rv / cfg.major + 1e-6);
    lastDet = cfg.detents.find(dd => dd === rv) ?? null;
    S.dragging = true;
    cfg.start && cfg.start();
    hooks.endIntro();
  });
  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    const now = e.timeStamp || performance.now(),
      dx = e.clientX - drag.x,
      dy = Math.abs(e.clientY - drag.cy); // event time, not handler time: a slow frame should not read as a slow finger
    const gain = clamp(1 - (dy - 40) / 130, 0.12, 1);
    w.classList.toggle('fine', gain < 0.95);
    if (gain < 0.95) fn.textContent = 'Fine ×' + gain.toFixed(2);
    const dv2 = (-dx / ppu()) * gain;
    if (Math.abs(dx) > 1) drag.moved = true;
    drag.gap = drag.gap == null ? now - drag.t : drag.gap * 0.6 + (now - drag.t) * 0.4;
    const dt = clamp(now - drag.t, 1, 48);
    vel = vel * 0.6 + (dv2 / dt) * 0.4;
    drag.x = e.clientX;
    drag.t = now; // dt capped: a janky frame should not kill a flick
    setV(rv + dv2);
  });
  const up = e => {
    if (!drag) return;
    const moved = drag.moved,
      v0 = drag.v0;
    if ((e.timeStamp || performance.now()) - drag.t > Math.max(160 + 2 * (S.frameMs || 0), 3 * (drag.gap || 0))) vel = 0;
    drag = null;
    w.classList.remove('fine'); // finger held still, then lifted: no coast (measured against how often this device delivered moves)
    if (!moved) {
      finish(false);
      return;
    }
    dial.lastTap = null; // a drag is not the first tap of a double tap: catching its coast must not reset the dial
    if (Math.abs(vel) * 16 > cfg.tick * 0.6 && !state.reduceMotion) {
      // momentum
      let last = performance.now();
      const step = ts => {
        const dt = Math.min(40, ts - last);
        last = ts;
        rv += vel * dt;
        vel *= Math.exp(-dt / 260);
        if (rv <= cfg.min || rv >= cfg.max) vel = 0;
        setV(rv);
        if (Math.abs(vel) * 16 > cfg.tick * 0.08) anim = requestAnimationFrame(step);
        else {
          anim = 0;
          endAnim();
        }
      };
      arm(() => (cfg.get() !== v0 ? finish() : finish(false)));
      anim = requestAnimationFrame(step);
    } else if (cfg.get() !== v0) finish();
    else finish(false);
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  function springTo(target, reset) {
    // a short ease-out with a little overshoot
    endAnim();
    const a = cfg.get(),
      t0 = performance.now(),
      ms = state.reduceMotion ? 1 : 260;
    cfg.start && cfg.start();
    S.dragging = true;
    if (a === target) {
      finish(false);
      return;
    }
    const step = ts => {
      const t = clamp((ts - t0) / ms, 0, 1),
        k = 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);
      const v = t >= 1 ? target : a + (target - a) * k;
      cfg.set(clamp(q(v), cfg.min, cfg.max));
      syncAll();
      draw();
      if (t < 1) anim = requestAnimationFrame(step);
      else {
        anim = 0;
        sfx('detent');
        endAnim();
      }
    };
    arm(() => {
      cfg.set(clamp(q(target), cfg.min, cfg.max));
      syncAll();
      draw();
      finish(reset ? (cfg.name || cfg.label) + ' reset' : undefined);
    });
    anim = requestAnimationFrame(step);
  }
  cv.addEventListener('keydown', e => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (!d || !cfg) return;
    e.preventDefault();
    e.stopPropagation();
    cfg.start && cfg.start();
    setV(cfg.get() + d * Math.max(cfg.step, cfg.tick) * (e.shiftKey ? 5 : 1), true);
    cfg.end && cfg.end();
    commit((cfg.name || cfg.label) + ' ' + fmt(cfg.get()), 'k:' + cfg.label);
  });
  w.bind = bind;
  w.draw = draw;
  w.springTo = springTo;
  w.cfg = () => cfg;
  syncers.push(() => {
    if (cfg && w.offsetParent && !anim && !drag) {
      const v = cfg.get();
      if (v !== shown) {
        shown = v;
        draw();
      }
    }
  });
  if (o) bind(o);
  return w;
}
/** @type {{ cv: HTMLCanvasElement, t: number } | null | undefined} the last tap, to spot a double tap */
dial.lastTap = undefined;
// dial settings for a top-level recipe key
function dialCfg(k, extra) {
  const r = rangeOf(k),
    span = k === 'exposure' ? 4 : r[0] < 0 ? 110 : (r[1] - r[0]) * 0.8;
  const tick = k === 'exposure' ? 0.1 : r[1] - r[0] > 150 ? 2 : 2,
    major = k === 'exposure' ? 1 : 10;
  return Object.assign(
    {
      label: SNAME[k] || NAMES[k],
      name: NAMES[k],
      min: r[0],
      max: r[1],
      step: r[2],
      def: DEF[k],
      span,
      tick,
      major,
      detents: [DEF[k]],
      get: () => state.P[k],
      set: v => {
        state.P[k] = v;
        invalidate(stageFor(k));
      },
    },
    extra || {},
  );
}
const SNAME = {
  exposure: 'Brightness',
  temp: 'Warmth',
  lookAmt: 'Intensity',
  vignette: 'Vignette',
  ca: 'Fringe',
  diffuse: 'Soft focus',
  tilt: 'Tilt-shift',
  motion: 'Motion',
  leak: 'Light leak',
};

// ---- looks in families ------------------------------------------------------------------------
const FAMS = ['Classic', 'Warm', 'Cool', 'Faded', 'Cinematic', 'Night', 'Mono'];
export function stripLooks() {
  const out = [LOOKS[0]];
  if (S.cur && S.cur.claudeLooks) out.push(...S.cur.claudeLooks);
  for (const L of LOOKS) if (L.fam === MY_FAM) out.push(L);
  for (const f of FAMS) for (const L of LOOKS) if (L.fam === f && !L.legacy && !L.mine) out.push(L);
  return out;
}
state.SL = null; // the strip's state
export function lookThumbDone(id) {
  if (!state.SL) return;
  const c = state.SL.cells.find(c => c.L.id === id);
  if (!c) return;
  const src = hooks.lookCanvas[id],
    x = ctx2d(c.cv);
  if (!src || !src.width) return;
  const s = Math.min(src.width, src.height),
    sx = (src.width - s) / 2,
    sy = (src.height - s) / 2;
  x.drawImage(src, sx, sy, s, s, 0, 0, c.cv.width, c.cv.height);
}
function buildLookPane(host) {
  const pane = el('div', 'spane');
  pane.dataset.pane = 'looks';
  const strip = el('div', 'lstrip'),
    track = el('div', 'ltrack'),
    mark = el('div', 'lmark');
  track.appendChild(mark);
  strip.append(track);
  strip.setAttribute('aria-label', 'Looks: swipe or tap');
  strip.setAttribute('role', 'slider');
  strip.setAttribute('aria-valuemin', '0');
  state.SL = { pos: 0, cells: [], looks: [], strip, track, mark, anim: 0, CW: 72, labs: [] };
  buildCells();
  const ib = intensityBar();
  state.SL.amt = ib;
  pane.append(strip, ib);
  host.appendChild(pane);
  // scrubbing: the strip follows the finger; the look under the ring blends live on the photo
  /** @type {{ x: number, x0: number, p0: number, t: number, v: number, moved: boolean } | null} */
  let drag = null;
  strip.addEventListener('pointerdown', e => {
    if (e.button > 0 || e.target.closest('.sref,.lfam')) return;
    e.preventDefault();
    strip.setPointerCapture(e.pointerId);
    stopGlide();
    hooks.endIntro();
    hideInvite(true);
    nudgeDone();
    drag = { x: e.clientX, x0: e.clientX, p0: state.SL.pos, t: e.timeStamp || performance.now(), v: 0, moved: false };
    startScrub();
    strip.classList.add('drag');
  });
  strip.addEventListener('pointermove', e => {
    if (!drag) return;
    const now = e.timeStamp || performance.now(),
      dx = e.clientX - drag.x,
      dt = clamp(now - drag.t, 1, 48);
    drag.v = drag.v * 0.55 + (-dx / state.SL.CW / dt) * 0.45;
    drag.x = e.clientX;
    drag.t = now;
    if (Math.abs(e.clientX - drag.x0) > 4) drag.moved = true;
    if (drag.moved) setPos(state.SL.pos - dx / state.SL.CW);
  });
  const up = e => {
    if (!drag) return;
    const d = drag;
    drag = null;
    strip.classList.remove('drag');
    if (!d.moved) {
      const i = cellAt(e.clientX);
      if (i >= 0) glideTo(i, true);
      else {
        S.scrub = null;
        invalidate(1);
      }
      return;
    }
    if ((e.timeStamp || performance.now()) - d.t > 140) d.v = 0;
    const target = clamp(Math.round(state.SL.pos + (state.reduceMotion ? 0 : d.v * 200)), 0, state.SL.looks.length - 1);
    glideTo(target, true, d.v * 1000);
  };
  strip.addEventListener('pointerup', up);
  strip.addEventListener('pointercancel', up);
  strip.addEventListener(
    'wheel',
    e => {
      e.preventDefault();
      stopGlide();
      startScrub();
      setPos(state.SL.pos + ((Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / state.SL.CW) * 0.6);
      clearTimeout(state.SL.wt);
      state.SL.wt = setTimeout(() => glideTo(Math.round(state.SL.pos), true), 160);
    },
    { passive: false },
  );
  strip.tabIndex = 0;
  strip.addEventListener('keydown', e => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    startScrub();
    glideTo(clamp(Math.round(state.SL.pos) + d, 0, state.SL.looks.length - 1), true);
  });
  syncers.push(syncStrip);
  wireVibeDrop(strip);
  requestAnimationFrame(() => {
    state.SL.pos = Math.max(
      0,
      state.SL.looks.findIndex(L => L.id === state.P.look),
    );
    layoutStrip();
  });
  return pane;
}
// (re)build the cells: Claude's looks for this photo first when there are any, then the families, then "From a photo"
export function buildCells() {
  const looks = stripLooks(),
    CW = state.SL.CW,
    tr = state.SL.track;
  state.SL.cells.forEach(c => c.el.remove());
  state.SL.labs.forEach(l => l.remove());
  if (state.SL.ref) state.SL.ref.remove();
  state.SL.cells = [];
  state.SL.labs = [];
  state.SL.looks = looks;
  looks.forEach((L, i) => {
    const c = el('div', 'lcell'),
      cv = el('canvas');
    cv.width = 112;
    cv.height = 112;
    c.style.left = i * CW + 'px';
    if (L.mine) c.classList.add('mine');
    c.append(cv, el('span', null, L.id === 'none' ? 'Original' : L.name));
    tr.appendChild(c);
    state.SL.cells.push({ el: c, cv, L });
    const fam = L.fam || '';
    if (i > 0 && fam !== (looks[i - 1].fam || '')) {
      const lb = el('button', 'lfam', fam);
      lb.type = 'button';
      lb.style.left = i * CW + 'px';
      lb.title = fam;
      const pv = state.SL.labs[state.SL.labs.length - 1];
      if (pv) pv.style.maxWidth = i * CW - parseFloat(pv.style.left) - 6 + 'px';
      lb.onclick = () => glideTo(i, true);
      tr.appendChild(lb);
      state.SL.labs.push(lb);
      c.classList.add('sep');
    }
    if (hooks.lookCanvas[L.id] && hooks.lookCanvas[L.id].width) requestAnimationFrame(() => lookThumbDone(L.id));
  });
  const rf = el('button', 'sref');
  rf.type = 'button';
  rf.id = 's-ref';
  rf.style.left = looks.length * CW + 6 + 'px';
  rf.append(icon('plus'), el('span', null, 'Match a vibe'));
  rf.title = 'Make a look from any picture: a film still, a screenshot. You keep it.';
  rf.onclick = () => openVibe();
  tr.appendChild(rf);
  state.SL.ref = rf;
  state.SL.totalW = looks.length * CW + 6 + 70;
  layoutStrip();
}
function cellAt(clientX) {
  const r = state.SL.strip.getBoundingClientRect(),
    x = clientX - r.left - state.SL.off;
  const i = Math.floor(x / state.SL.CW);
  return i >= 0 && i < state.SL.looks.length ? i : -1;
}
function stripOff(pos) {
  const W = state.SL.strip.clientWidth || 360,
    g = 12,
    CW = state.SL.CW;
  return clamp(W / 2 - CW / 2 - pos * CW, Math.min(g, W - g - state.SL.totalW), g);
}
export function layoutStrip() {
  if (!state.SL) return;
  const CW = state.SL.CW,
    off = stripOff(state.SL.pos);
  state.SL.off = off;
  state.SL.track.style.transform = 'translate3d(' + off.toFixed(1) + 'px,0,0)';
  state.SL.mark.style.transform =
    'translate3d(' +
    (state.SL.pos * CW + (CW - 62) / 2).toFixed(1) +
    'px,' +
    (-3 * Math.max(0, 1 - Math.abs(state.SL.pos - Math.round(state.SL.pos)) * 2)).toFixed(2) +
    'px,0)';
  const near = clamp(Math.round(state.SL.pos), 0, state.SL.looks.length - 1),
    nl = state.SL.looks[near];
  // the strip is a slider over the looks: Left and Right step through them
  const sv = state.SL.strip;
  sv.setAttribute('aria-valuemax', String(state.SL.looks.length - 1));
  sv.setAttribute('aria-valuenow', String(near));
  sv.setAttribute('aria-valuetext', nl ? (nl.id === 'none' ? 'Original' : nl.name) : '');
  state.SL.cells.forEach((c, i) => {
    const d = Math.abs(i - state.SL.pos),
      lift = 3 * Math.max(0, 1 - d);
    c.el.style.transform = lift > 0.01 ? 'translate3d(0,' + (-lift).toFixed(2) + 'px,0)' : '';
    c.el.classList.toggle('cur', i === near);
  });
  if (state.SL.amt) state.SL.amt.sync();
}
function syncStrip() {
  if (!state.SL || S.scrub || state.SL.anim) return;
  if (state.SL.forImg !== S.cur) {
    const had = state.SL.looks.some(L => L.mine),
      has = !!(S.cur && S.cur.claudeLooks);
    state.SL.forImg = S.cur;
    if (had || has) buildCells();
  }
  const i = Math.max(
    0,
    state.SL.looks.findIndex(L => L.id === state.P.look),
  );
  if (Math.abs(state.SL.pos - i) > 1e-3) {
    state.SL.pos = i;
    layoutStrip();
  }
  if (state.SL.amt) state.SL.amt.sync();
}
function startScrub() {
  if (S.scrub) return;
  const amt = state.P.look === 'none' ? LOOK_AMT0 : state.P.lookAmt;
  S.scrub = { a: state.P.look, b: state.P.look, t: 0, amt, from: state.P.look, ka: null, kb: null };
  state.SL.lastCell = Math.round(state.SL.pos);
}
function setPos(p) {
  const n = state.SL.looks.length;
  p = clamp(p, -0.35, n - 0.65);
  state.SL.pos = p;
  layoutStrip();
  const pc = clamp(p, 0, n - 1),
    f = Math.floor(pc),
    fr = pc - f,
    a = state.SL.looks[f].id,
    b = state.SL.looks[Math.min(n - 1, f + 1)].id;
  // detents: the blend rests on a whole look near each cell, and moves between them in the middle
  const t = fr < 0.18 ? 0 : fr > 0.82 ? 1 : (fr - 0.18) / 0.64,
    te = t * t * (3 - 2 * t);
  const sc = S.scrub;
  if (sc) {
    if (sc.a !== a || sc.b !== b) {
      sc.a = a;
      sc.b = b;
      invalidate(1);
    }
    sc.t = a === b ? 0 : te;
  }
  const cell = Math.round(pc);
  if (cell !== state.SL.lastCell) {
    state.SL.lastCell = cell;
    sfx('tick', 1);
  }
  const near = state.SL.looks[cell];
  lookName(near.id === 'none' ? 'Original' : near.name, near.id === 'none' ? 'no look' : (near.fam || '') + (near.tag ? '  ·  ' + near.tag : ''));
  schedule();
}
function stopGlide() {
  glideLand = null;
  if (state.SL && state.SL.anim) {
    cancelAnimationFrame(state.SL.anim);
    state.SL.anim = 0;
  }
  settlers.delete(glideEnd);
}
// a photo switch lands a glide that applies a look on the photo it began on, not on the next one
function glideEnd() {
  if (!glideLand) return;
  const f = glideLand;
  stopGlide();
  f();
}
/** @type {(() => void) | null} */
let glideLand = null;
// a critically damped spring (zeta 0.85, settles in about 300 ms), carrying the finger's speed in
export function glideTo(i, apply, v0) {
  stopGlide();
  startScrub();
  let x = state.SL.pos,
    v = v0 || 0,
    last = performance.now();
  const K = 246,
    C = 26.7;
  if (state.reduceMotion) {
    setPos(i);
    if (apply) landLook(state.SL.looks[i]);
    return;
  }
  const land = () => {
    glideLand = null;
    setPos(i);
    state.SL.anim = 0;
    sfx('snap', 0.8);
    if (apply) landLook(state.SL.looks[i]);
    else {
      S.scrub = null;
      invalidate(1);
      setTimeout(() => lookName(null), 700);
    }
  };
  const step = ts => {
    let dt = Math.min(0.034, Math.max(0, (ts - last) / 1000));
    last = ts;
    while (dt > 0) {
      const h = Math.min(dt, 0.008);
      const a = -K * (x - i) - C * v;
      v += a * h;
      x += v * h;
      dt -= h;
    }
    setPos(x);
    if (Math.abs(x - i) > 0.003 || Math.abs(v) > 0.03) state.SL.anim = requestAnimationFrame(step);
    else {
      settlers.delete(glideEnd);
      land();
    }
  };
  glideLand = land;
  settlers.add(glideEnd);
  state.SL.anim = requestAnimationFrame(step);
}
function landLook(L) {
  const sc = S.scrub;
  S.scrub = null;
  if (L.id !== state.P.look) {
    const wasNone = state.P.look === 'none';
    state.P.look = L.id;
    if (L.id !== 'none' && (wasNone || !sc)) state.P.lookAmt = sc ? sc.amt : LOOK_AMT0;
    if (L.mine) state.P.lookAmt = 100;
    syncAll();
    invalidate(1);
    commit(L.id === 'none' ? 'Look: original' : 'Look: ' + L.name);
    shimmer();
  } else invalidate(1);
  setTimeout(() => lookName(null), 700);
}
// intensity: a full-width bar, so it never shows an empty half; double tap returns to 70%
function intensityBar() {
  const w = el('div', 'ibar'),
    lb = el('span', null, 'Intensity'),
    tr = el('div', 'itr'),
    fill = el('i', 'ifill'),
    th = el('i', 'ithumb'),
    v = el('b', 'num');
  tr.append(fill, th);
  w.append(lb, tr, v);
  tr.setAttribute('role', 'slider');
  tr.setAttribute('aria-label', 'Look intensity');
  tr.tabIndex = 0;
  /** @type {{ a0: number, m: number } | null} */
  let drag = null,
    lastTap = 0;
  const val = () => (state.P.look === 'none' ? 0 : state.P.lookAmt);
  w.sync = () => {
    const a = val();
    fill.style.width = a + '%';
    th.style.left = a + '%';
    v.textContent = Math.round(a) + '%';
    tr.setAttribute('aria-valuenow', Math.round(a));
    tr.setAttribute('aria-valuetext', Math.round(a) + '%');
    w.classList.toggle('off', state.P.look === 'none' && !S.scrub);
  };
  const setFrom = x => {
    const r = tr.getBoundingClientRect();
    const a = Math.round(clamp((x - r.left) / r.width, 0, 1) * 100);
    if (a !== state.P.lookAmt) {
      state.P.lookAmt = a;
      invalidate(1);
      w.sync();
      const m = Math.round(a / 10);
      if (drag && m !== drag.m) {
        // (called only while dragging)
        drag.m = m;
        sfx('tick', 0.7);
      }
    }
  };
  tr.addEventListener('pointerdown', e => {
    if (state.P.look === 'none' || e.button > 0) return;
    e.preventDefault();
    tr.setPointerCapture(e.pointerId);
    const now = performance.now();
    if (now - lastTap < 300) {
      lastTap = 0;
      state.P.lookAmt = LOOK_AMT0;
      invalidate(1);
      w.sync();
      commit('Look strength ' + LOOK_AMT0 + '%');
      sfx('detent');
      return;
    }
    lastTap = now;
    drag = { a0: state.P.lookAmt, m: -1 };
    S.dragging = true;
    setFrom(e.clientX);
  });
  tr.addEventListener('pointermove', e => {
    if (drag) setFrom(e.clientX);
  });
  const up = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    S.dragging = false;
    invalidate(0);
    if (state.P.lookAmt !== d.a0) commit('Look strength ' + Math.round(state.P.lookAmt) + '%');
  };
  tr.addEventListener('pointerup', up);
  tr.addEventListener('pointercancel', up);
  tr.addEventListener('keydown', e => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (!d || state.P.look === 'none') return;
    e.preventDefault();
    e.stopPropagation();
    state.P.lookAmt = clamp(state.P.lookAmt + d * (e.shiftKey ? 10 : 2), 0, 100);
    invalidate(1);
    w.sync();
    commit('Look strength ' + Math.round(state.P.lookAmt) + '%', 'k:amt');
  });
  syncers.push(w.sync);
  return w;
}
// the first time, the strip leans 24 px to show it moves
export function nudgeStrip() {
  if (!state.SL || state.reduceMotion || store.get('nudged', false) || appEl.dataset.mode !== 'simple' || S.stool !== 'looks') return;
  store.set('nudged', true);
  try {
    state.SL.track.animate([{ translate: '0 0' }, { translate: '-24px 0', offset: 0.5, easing: 'cubic-bezier(.3,1.4,.5,1)' }, { translate: '0 0' }], {
      duration: 840,
      delay: 500,
      easing: 'cubic-bezier(.3,1.4,.5,1)',
    });
  } catch (e) {}
}
function nudgeDone() {
  store.set('nudged', true);
}
function lookName(name, sub) {
  const n = $('#lookname');
  if (!name) {
    n.classList.remove('show');
    return;
  }
  n.querySelector('b').textContent = name;
  n.querySelector('span').textContent = sub || '';
  n.classList.add('show');
}

// ---- Simple tools -------------------------------------------------------------------------------
const STOOLS = [
  ['looks', 'Looks', 'looks'],
  ['light', 'Light', 'sun'],
  ['color', 'Colour', 'drop2'],
  ['fx', 'Effects', 'fx'],
  ['crop', 'Crop', 'crop'],
  ['frame', 'Frame', 'frame'],
];
const SCTL = {
  light: [
    ['exposure', 'sun'],
    ['contrast', 'contrast'],
    ['highlights', 'hi'],
    ['shadows', 'lo'],
    ['whites', 'whites'],
    ['blacks', 'blacks'],
    ['fade', 'blacks'],
  ],
  color: [
    ['temp', 'temp'],
    ['tint', 'tint'],
    ['vibrance', 'vib'],
    ['saturation', 'sat'],
  ],
  fx: [
    ['grain', 'grain'],
    ['dust', 'dust'],
    ['leak', 'leak'],
    ['tilt', 'blur'],
    ['halation', 'halo'],
    ['glow', 'glow'],
    ['diffuse', 'soft'],
    ['vignette', 'vig'],
    ['scratches', 'dust'],
    ['motion', 'blur'],
    ['ca', 'fringe'],
  ],
};
const STOOL_KEYS = {
  light: ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'fade'],
  color: ['temp', 'tint', 'vibrance', 'saturation', 'hsl'],
  fx: ['grain', 'dust', 'scratches', 'leak', 'tilt', 'motion', 'halation', 'glow', 'diffuse', 'vignette', 'ca', 'bloom'],
  crop: ['geo'],
  frame: ['frame', 'text'],
  looks: ['look'],
};
S.stool = 'looks';
S.sctl = { light: 'exposure', color: 'temp', fx: 'grain' };
S.targetMode = 'lum';
S.paint = { mode: 'light', size: 10, flow: 55 };
S.colorTouch = 'hs';
const PANES = {};
export function buildSimple() {
  const host = $('#spanel'),
    bar = $('#stools');
  PANES.looks = buildLookPane(host);
  for (const t of ['light', 'color', 'fx']) PANES[t] = buildCtlPane(host, t);
  PANES.crop = buildCropPane(host);
  PANES.frame = buildFramePane(host);
  STOOLS.forEach(([id, name, ic]) => {
    const b = el('button', 'stool');
    b.type = 'button';
    b.dataset.st = id;
    b.append(icon(ic), el('span', null, name));
    b.onclick = () => setSTool(id);
    bar.appendChild(b);
  });
  syncers.push(() =>
    bar.querySelectorAll('.stool').forEach(b => {
      b.classList.toggle('on', b.dataset.st === S.stool);
      const ks = STOOL_KEYS[b.dataset.st];
      b.classList.toggle(
        'mod',
        ks.some(k => (k === 'look' ? state.P.look !== 'none' : JSON.stringify(state.P[k]) !== JSON.stringify(DEF[k]))),
      );
    }),
  );
  setSTool('looks', true);
}
function paneGhost(old) {
  for (const g of old.parentNode.querySelectorAll('.spane.ghost')) g.remove();
  const g = old.cloneNode(true);
  g.classList.add('ghost');
  g.classList.remove('off');
  g.removeAttribute('data-pane');
  g.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
  g.setAttribute('aria-hidden', 'true');
  const src = old.querySelectorAll('canvas'),
    dst = g.querySelectorAll('canvas');
  dst.forEach((c, i) => {
    try {
      ctx2d(c).drawImage(src[i], 0, 0);
    } catch (e) {}
  });
  old.parentNode.appendChild(g);
  const kill = () => g.remove();
  try {
    g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, easing: 'linear', fill: 'forwards' }).onfinish = kill;
  } catch (e) {
    kill();
  }
  setTimeout(kill, 160);
}
export function setSTool(id, quiet) {
  const was = S.stool;
  S.stool = id;
  // the outgoing pane is hidden at once; a static copy of it fades out over 90 ms so nothing double-exposes
  const old = was !== id && PANES[was];
  if (old && !state.reduceMotion && old.parentNode) paneGhost(old);
  for (const k in PANES) PANES[k].classList.toggle('off', k !== id);
  if (was !== id && !state.reduceMotion && PANES[id])
    [...PANES[id].children]
      .filter(c => !c.hidden)
      .forEach((c, i) => {
        try {
          c.animate(
            [
              { opacity: 0, transform: 'translateY(6px)' },
              { opacity: 1, transform: 'none' },
            ],
            { duration: 200, delay: 70 + i * 40, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'backwards' },
          );
        } catch (e) {}
      }); // old pane out in 90 ms, new rows rise in 200 ms, 40 ms apart
  if (appEl.dataset.mode === 'simple') applySToolMode();
  if (!quiet) {
    hooks.endIntro();
    hideInvite(true);
  }
  syncAll();
  requestAnimationFrame(() => {
    layoutStrip();
    PANES[id].querySelectorAll('.dialw').forEach(d => d.draw());
  });
  const hints = {
    light: coarse ? 'Press on the photo and drag: up and down for light, sideways for warmth' : 'Drag on the photo: up and down for light, sideways for warmth',
    color: 'Drag on a colour in the photo: sideways shifts its hue, up and down its saturation',
    crop: 'Drag the corners. Turn the dial to straighten.',
    frame: null,
    fx: null,
    looks: null,
  };
  // the on-photo hint teaches the gesture the first two times; after that the line in the panel is enough
  const seen = store.get('hintN.' + id, 0);
  if (!quiet && hints[id] && seen < 2) {
    hooks.hint(hints[id], 4200);
    store.set('hintN.' + id, seen + 1);
  } else if (!quiet) hooks.hint(null);
}
function applySToolMode() {
  // which on-photo tool each Simple tool arms
  const id = S.stool;
  const want = id === 'crop' ? 'crop' : id === 'light' ? (S.paintOn ? 'paint' : 'target') : id === 'color' ? 'target' : id === 'frame' ? 'frame' : 'view';
  if (id === 'light') S.targetMode = 'lum';
  if (id === 'color') S.targetMode = 'color';
  if (S.tool !== want) setTool(want, true);
}
function ctlChip(k, ic, onclick, label) {
  const c = el('button', 'cchip');
  c.type = 'button';
  c.dataset.k = k;
  const v = el('b');
  c.append(icon(ic), el('span', null, label || SNAME[k] || NAMES[k]), v);
  c.onclick = onclick;
  c.sync = () => {
    if (!(k in DEF)) return;
    const d = state.P[k] !== DEF[k];
    c.classList.toggle('mod', d);
    v.textContent = d ? fmtVal(k, state.P[k]) : '';
  };
  syncers.push(c.sync);
  return c;
}
function buildCtlPane(host, tool) {
  const pane = el('div', 'spane');
  pane.dataset.pane = tool;
  const chips = el('div', 'cchips'),
    extra = el('div'),
    note = el('div', 'snote'),
    dl = dial(dialCfg(S.sctl[tool]));
  const pick = k => {
    S.sctl[tool] = k;
    dl.bind(dialCfg(k));
    chips.querySelectorAll('.cchip[data-k]').forEach(c => c.classList.toggle('on', c.dataset.k === k));
    syncExtra();
    dl.hidden = false;
  };
  for (const [k, ic] of SCTL[tool])
    chips.appendChild(
      ctlChip(k, ic, () => {
        if (tool === 'light' && S.paintOn) setPaint(false);
        pick(k);
      }),
    );
  if (tool === 'light') {
    const pc = el('button', 'cchip tog');
    pc.type = 'button';
    pc.dataset.k = 'paint';
    pc.append(icon('paint'), el('span', null, 'Paint light'));
    pc.onclick = () => setPaint(!S.paintOn);
    chips.appendChild(pc);
    syncers.push(() => {
      pc.classList.toggle('on', !!S.paintOn);
    });
    const pr = el('div', 'srow');
    pr.dataset.for = 'paint';
    const seg2 = seg(
      [
        ['light', 'Light'],
        ['shadow', 'Shadow'],
      ],
      () => S.paint.mode,
      v => {
        S.paint.mode = v;
      },
    );
    seg2.style.minWidth = '150px';
    const er = el('button', 'chip', 'Erase');
    er.type = 'button';
    er.onclick = () => {
      S.paint.erase = !S.paint.erase;
      er.classList.toggle('on', S.paint.erase);
    };
    pr.append(seg2, er);
    extra.appendChild(pr);
    S.paintDial = dial({
      label: 'Brush size',
      min: 2,
      max: 40,
      step: 1,
      def: 10,
      span: 30,
      tick: 1,
      major: 5,
      detents: [10],
      get: () => S.paint.size,
      set: v => {
        S.paint.size = v;
        schedule();
      },
      fmt: v => Math.round(v) + '',
    });
    S.paintDial.hidden = true;
    pane._pd = S.paintDial;
  }
  if (tool === 'color') {
    const cr = el('div', 'srow');
    cr.dataset.for = 'touch';
    cr.style.justifyContent = 'center';
    const s2 = seg(
      [
        ['hs', 'Touch: hue and saturation'],
        ['l', 'Touch: luminance'],
      ],
      () => S.colorTouch,
      v => {
        S.colorTouch = v;
      },
    );
    cr.appendChild(s2);
    extra.appendChild(cr);
  }
  if (tool === 'fx') {
    const lr = el('div', 'srow');
    lr.dataset.for = 'leak';
    for (let i = 0; i < 6; i++) {
      const b = el('button', 'lk');
      b.type = 'button';
      b.title = LEAK_NAMES[i];
      b.setAttribute('aria-label', 'Leak: ' + LEAK_NAMES[i]);
      b.style.background = LEAK_SW[i];
      b.onclick = () => {
        state.P.leakType = i;
        if (!state.P.leak) state.P.leak = 60;
        invalidate(2);
        syncAll();
        commit('Leak: ' + LEAK_NAMES[i]);
      };
      lr.appendChild(b);
      syncers.push(() => b.classList.toggle('on', state.P.leakType === i && state.P.leak > 0));
    }
    const rot = el('button', 'chip');
    rot.type = 'button';
    rot.append(icon('rotr'), el('span', null, 'Turn'));
    rot.onclick = () => {
      state.P.leakRot = (Math.round(state.P.leakRot / 45) * 45 + 90) % 360;
      invalidate(2);
      syncAll();
      commit('Leak turned');
    };
    const bl = el('button', 'chip');
    bl.type = 'button';
    bl.onclick = () => {
      state.P.leakMode = (state.P.leakMode + 1) % 3;
      invalidate(2);
      syncAll();
      commit('Leak blend ' + ['screen', 'add', 'soft light'][state.P.leakMode]);
    };
    syncers.push(() => {
      bl.textContent = ['Screen', 'Add', 'Soft light'][state.P.leakMode];
    });
    const sd = el('button', 'chip');
    sd.type = 'button';
    sd.append(icon('dice'), el('span', null, 'Vary'));
    sd.title = 'Another variation of the leak and dust';
    sd.onclick = () => {
      state.P.fxSeed = (state.P.fxSeed * 7 + 131) % 997;
      invalidate(2);
      syncAll();
      commit('Effects varied');
    };
    lr.append(rot, bl, sd);
    extra.appendChild(lr);
    const br = el('div', 'srow');
    br.dataset.for = 'blur';
    const bseg = seg(
      [
        ['tilt', 'Tilt-shift'],
        ['motion', 'Motion'],
        ['bg', 'Background'],
      ],
      () => (S.sctl.fx === 'motion' ? 'motion' : S.sctl.fx === 'tilt' ? 'tilt' : 'bg'),
      v => {
        if (v === 'bg') {
          hooks.blurBackground();
        } else pick(v);
      },
    );
    bseg.style.minWidth = '250px';
    br.appendChild(bseg);
    extra.appendChild(br);
  }
  const syncExtra = () => {
    extra.querySelectorAll('[data-for]').forEach(r => {
      const f = r.dataset.for;
      r.hidden = !(f === 'paint'
        ? S.paintOn
        : f === 'leak'
          ? S.sctl.fx === 'leak'
          : f === 'blur'
            ? S.sctl.fx === 'tilt' || S.sctl.fx === 'motion'
            : f === 'touch');
    });
    if (pane._pd) {
      pane._pd.hidden = !S.paintOn;
      dl.hidden = !!S.paintOn;
    }
  };
  syncers.push(syncExtra);
  pane.append(note, chips, extra, dl);
  if (pane._pd) pane.appendChild(pane._pd);
  if (tool === 'light') note.textContent = 'Or press on the photo and drag';
  if (tool === 'color') note.textContent = 'Or drag on a colour in the photo';
  host.appendChild(pane);
  pick(S.sctl[tool]);
  return pane;
}
export const LEAK_NAMES = ['Edge', 'Corner burn', 'Prism', 'Flare', 'Long edge', 'Two edges'];
const LEAK_SW = [
  'linear-gradient(90deg,#2a1a12,#c8501a 70%,#ffd08a)',
  'radial-gradient(circle at 100% 100%,#fff3d8,#e0303c 40%,#2a1414 80%)',
  'linear-gradient(135deg,#222 20%,#e04a4a,#e8d040,#40c070,#4080e0,#222 80%)',
  'radial-gradient(circle at 75% 25%,#fff1cc,#d08a40 35%,#241a14 70%)',
  'linear-gradient(90deg,#2a1a12 20%,#ff8a2a 60%,#fff 95%)',
  'linear-gradient(90deg,#ffb04a,#2a1a12 35%,#2a1a12 65%,#ff4a1a)',
];
function setPaint(on) {
  S.paintOn = on;
  if (on) {
    hooks.hint(
      coarse
        ? 'Paint with a finger. Light brightens, Shadow darkens.'
        : 'Paint on the photo. Light brightens, Shadow darkens. A pen’s pressure sets the strength.',
      4200,
    );
  }
  applySToolMode();
  syncAll();
}
function buildCropPane(host) {
  const pane = el('div', 'spane');
  pane.dataset.pane = 'crop';
  const ar = el('div', 'srow');
  for (const [id, name] of [
    ['orig', 'Original'],
    ['free', 'Free'],
    ['1:1', '1:1'],
    ['4:5', '4:5'],
    ['9:16', '9:16'],
    ['3:2', '3:2'],
    ['16:9', '16:9'],
  ]) {
    const c = el('button', 'chip', name);
    c.type = 'button';
    c.onclick = () => {
      state.P.geo.aspect = id;
      S.cropManual = false;
      if (id !== 'free') state.P.geo.crop = fitCrop(S.cur, state.P.geo, maxCrop(S.cur, state.P.geo));
      syncAll();
      invalidate(0);
      commit('Aspect ' + name);
    };
    syncers.push(() => c.classList.toggle('on', state.P.geo.aspect === id));
    ar.appendChild(c);
  }
  /** @type {number[] | null} */
  let base = null;
  const st = dial({
    label: 'Straighten',
    name: 'Straighten',
    min: -45,
    max: 45,
    step: 0.1,
    def: 0,
    span: 24,
    tick: 0.5,
    major: 5,
    detents: [0],
    get: () => state.P.geo.angle,
    start: () => {
      base = S.cropManual ? state.P.geo.crop.slice() : null;
    },
    set: v => {
      state.P.geo.angle = v;
      refitCrop(base);
      invalidate(0);
    },
    fmt: v => (v > 0 ? '+' : '') + v.toFixed(1) + '°',
  });
  const act = el('div', 'srow');
  act.style.justifyContent = 'center';
  const b = (ic, label, fn) => {
    const x = el('button', 'chip');
    x.type = 'button';
    x.append(icon(ic), el('span', null, label));
    x.onclick = fn;
    act.appendChild(x);
  };
  b('rotl', 'Rotate', () => {
    const g = state.P.geo;
    g.rot = (g.rot + 3) % 4;
    if (g.aspect !== 'orig' && g.aspect !== 'free' && g.aspect !== '1:1') {
      const [a, c] = g.aspect.split(':');
      const sw = c + ':' + a;
      if (ASPECTS.some(x => x[0] === sw)) g.aspect = sw;
    }
    S.cropManual = false;
    g.crop = fitCrop(S.cur, g, maxCrop(S.cur, g));
    syncAll();
    invalidate(0);
    commit('Rotate left');
  });
  b('fliph', 'Flip', () => {
    const g = state.P.geo;
    g.flipH = !g.flipH;
    g.crop[0] = 1 - g.crop[0] - g.crop[2];
    g.angle = -g.angle;
    g.perspH = -g.perspH;
    syncAll();
    invalidate(0);
    commit('Flip horizontal');
  });
  b('fit', 'Auto level', hooks.autoLevel);
  b('reset', 'Reset', () => {
    state.P.geo = JSON.parse(JSON.stringify(DEF.geo));
    S.cropManual = false;
    syncAll();
    invalidate(0);
    commit('Geometry reset');
  });
  pane.append(ar, st, act);
  host.appendChild(pane);
  return pane;
}

// ---- modes ---------------------------------------------------------------------------------------
export function setMode(m, quiet) {
  if (m !== 'simple' && m !== 'pro') m = 'pro';
  const prev = appEl.dataset.mode;
  appEl.dataset.mode = m;
  store.set('mode', m);
  $('#b-mode').textContent = m === 'simple' ? 'Pro' : 'Simple';
  $('#b-mode').setAttribute('aria-label', m === 'simple' ? 'Switch to Pro' : 'Switch to Simple');
  $('#mode-seg')
    .querySelectorAll('button')
    .forEach(b => b.classList.toggle('on', b.dataset.m === m));
  if (m === 'simple') {
    if (S.splitOn) hooks.setSplit(false);
    applySToolMode();
  } else if (S.tool === 'frame' || (prev === 'simple' && (S.tool === 'target' || S.tool === 'paint'))) setTool('view', true);
  buildToolbar2();
  hooks.layout();
  hooks.syncCta();
  S.zoom = null;
  S.pan = [0, 0];
  hooks.syncFolders();
  requestAnimationFrame(() => {
    layoutStrip();
    document.querySelectorAll('#simple .dialw').forEach((/** @type {HTMLElement & { draw: () => void }} */ d) => d.draw());
    invalidate(0);
  });
  if (!quiet && prev && prev !== m) toast(m === 'simple' ? 'Simple: looks, a dial and five tools' : 'Pro: the full develop panel. Same edit.', 1800);
}
// ---- the invitation: open your own photos, or try one of ours ---------------------------------------
export function showInvite() {
  // the first screen: your own photos first; three sample photographs to try; one of them cycling through looks at rest
  const v = $('#invite');
  v.textContent = '';
  v.classList.remove('gone');
  v.hidden = false;
  appEl.classList.add('empty');
  const x = ibtn('x', 'Close', () => hideInvite(false));
  x.classList.add('x');
  const big = el('button', 'big');
  big.type = 'button';
  big.id = 'inv-open';
  big.append(icon('open'), el('span', null, 'Edit your own photos'));
  big.onclick = () => $('#file').click();
  const demos = el('div', 'demos'),
    tiles = el('div', 'itiles');
  const pool = S.imgs.filter(i => i.kind === 'sample');
  const list = pool.length ? pool : S.imgs.filter(i => i.kind === 'demo').slice(0, 1);
  list.forEach((img, k) => {
    const b = el('button', 'itile');
    b.type = 'button';
    if (k === 0) b.id = 'inv-sample';
    b.dataset.key = img.key;
    const cv = el('canvas');
    cv.width = 240;
    cv.height = 180;
    b.append(cv, el('span', null, img.name));
    b.setAttribute('aria-label', 'Try the sample photo: ' + img.name);
    b.onclick = () => {
      if (S.cur !== img) selectImage(img);
      hideInvite(false);
    };
    b._img = img;
    tiles.appendChild(b);
  });
  demos.append(el('div', 'ilab', list.length > 1 ? 'Or try one of these' : 'Or try a sample photo'), tiles);
  const mark = el('div', 'imark');
  mark.append(el('i'), el('span', null, APP_NAME));
  const hero = el('div', 'ihero');
  hero.setAttribute('aria-hidden', 'true');
  const hcap = el('div', 'ihcap'),
    hstrip = el('div', 'ihstrip');
  hero.append(hcap);
  const body = el('div', 'ibody');
  body.append(
    mark,
    el('h4', null, 'Edit your photos here'),
    el('p', null, 'Pick one, a few, or a whole folder. They stay on this device: nothing is uploaded.'),
    big,
    demos,
  );
  const left = el('div', 'ileft');
  left.append(hero, hstrip);
  v.append(left, x, body);
  inviteThumbs();
  hooks.syncCta();
  heroStart(hero, hcap, hstrip);
}
// the first frame at rest: one sample, printed large, moving through looks while a little strip scrubs beneath it
const HERO_KEY = 'camera'; // the welcome screen's big photo (Robert, 2026-12-07)
const HERO_LOOKS = {
  beach: ['goldenhr', 'tealhour', 'saturday', 'paper', 'nordlys'],
  camera: ['pacific', 'ashgrove', 'saturday', 'noir', 'apricot'],
  portrait: ['pacific', 'apricot', 'saturday', 'tealhour', 'ashgrove'],
  skyline: ['nordlys', 'saturday', 'goldenhr', 'tealhour', 'noir'],
  waterfall: ['verde', 'saturday', 'nordlys', 'paper', 'ashgrove'],
};
const TILE_LOOK = { portrait: 'pacific', skyline: 'nordlys', waterfall: 'verde', beach: 'goldenhr', camera: 'ashgrove' };
function heroStart(hero, hcap, hstrip) {
  // One print is made at a time, each just before it is needed: the first one at once, then the three sample tiles,
  // then the next look a beat before the crossfade. Every print is a full render read back from the GPU, so making
  // all five up front used to hold the main thread for seconds while the first screen was meant to be calm.
  clearTimeout(heroStart.t);
  let k = 0,
    tries = 0,
    tiled = false;
  const frames = [];
  const make = (img, looks) => {
    const id = looks[frames.length],
      p = Object.assign(cloneP(img.P || newP()), { look: id, lookAmt: 70 });
    // sharp on the screen it is shown on: the hero is filled edge to edge (cover), at the device's pixel density, up to 3000 px
    const [ow, oh] = outSize(img, p.geo),
      hw = hero.clientWidth || 390,
      hh = hero.clientHeight || 300,
      dpr = Math.min(devicePixelRatio || 1, 3);
    const sc = Math.min(1, 3000 / Math.max(ow, oh), Math.max(hw / ow, hh / oh) * dpr * 1.05, state.EXPORT_TILE / Math.max(ow, oh)); // one GPU pass: up to the export tile size (1536)
    /** @type {HTMLCanvasElement | null} */
    let cv = null;
    try {
      cv = renderTiledSync(img, p, Math.round(ow * sc), Math.round(oh * sc));
    } catch (e) {
      cv = null;
    }
    if (!cv) return false;
    cv.className = 'ihf';
    hero.insertBefore(cv, hcap);
    frames.push([cv, lookById(id).name]);
    const chip = el('canvas', 'ihc');
    chip.width = 72;
    chip.height = 72;
    const cx = ctx2d(chip),
      s2 = Math.max(72 / cv.width, 72 / cv.height);
    cx.drawImage(cv, (72 - cv.width * s2) / 2, (72 - cv.height * s2) / 2, cv.width * s2, cv.height * s2);
    hstrip.appendChild(chip);
    if (frames.length === 1) {
      cv.classList.add('on');
      chip.classList.add('on');
      hcap.textContent = frames[0][1];
    }
    return true;
  };
  const idle = fn => (typeof window.requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 600 }) : setTimeout(fn, 60));
  const step = () => {
    if (!hero.isConnected || $('#invite').hidden) return;
    const img =
      S.imgs.find(i => i.key === HERO_KEY) ||
      (S.cur && (S.cur.kind === 'sample' || S.cur.kind === 'demo') ? S.cur : S.imgs.find(i => i.kind === 'sample' || i.kind === 'demo'));
    if (!GL || !img || !img.src) {
      if (++tries < 40) heroStart.t = setTimeout(step, 250);
      return;
    }
    const looks = HERO_LOOKS[img.key] || ['saturday', 'nordlys', 'goldenhr', 'tealhour', 'noir'],
      n = state.reduceMotion ? 1 : looks.length;
    if (!frames.length) {
      make(img, looks);
      heroStart.t = setTimeout(step, 400);
      return;
    }
    if (!tiled) {
      tiled = true;
      idle(() => {
        if (hero.isConnected) inviteTiles();
      });
      heroStart.t = setTimeout(step, 1600);
      return;
    }
    if (frames.length < 2 && n > 1) {
      idle(() => {
        if (hero.isConnected && frames.length < 2) make(img, looks);
      });
      heroStart.t = setTimeout(step, 900);
      return;
    }
    if (n > 1 && frames.length > 1) {
      const chips = hstrip.children,
        m = frames.length;
      frames[k % m][0].classList.remove('on');
      chips[k % m].classList.remove('on');
      k++;
      const [cv, name] = frames[k % m];
      cv.classList.add('on');
      chips[k % m].classList.add('on');
      hcap.textContent = name;
      // the print after this one is made now, while this one is on screen for 2.4 s
      if (frames.length < n && k % m === m - 1)
        idle(() => {
          if (hero.isConnected && frames.length < n) make(img, looks);
        });
    }
    if (n > 1) heroStart.t = setTimeout(step, 2400);
  };
  heroStart.t = setTimeout(step, 120);
}
/** @type {number | undefined} its timer */
heroStart.t = undefined;
function inviteTiles() {
  // each sample tile shows the photo in a look that suits it, rendered once
  document.querySelectorAll('#invite .itile').forEach((/** @type {HTMLElement & { _done?: boolean, _img?: any }} */ b) => {
    if (b._done || !b._img || !b._img.src) return;
    b._done = true;
    const img = b._img,
      cv = /** @type {HTMLCanvasElement} every tile has one */ (b.querySelector('canvas'));
    const p = Object.assign(cloneP(img.P || newP()), { look: TILE_LOOK[img.key] || 'saturday', lookAmt: 70 }),
      [ow, oh] = outSize(img, p.geo),
      sc = Math.min(1, 360 / Math.max(ow, oh));
    /** @type {HTMLCanvasElement | null} */
    let r = null;
    try {
      r = renderTiledSync(img, p, Math.round(ow * sc), Math.round(oh * sc));
    } catch (e) {
      r = null;
    }
    if (!r) {
      b._done = false;
      return;
    }
    const x = ctx2d(cv),
      s2 = Math.max(cv.width / r.width, cv.height / r.height);
    x.drawImage(r, (cv.width - r.width * s2) / 2, (cv.height - r.height * s2) / 2, r.width * s2, r.height * s2);
  });
}
export function inviteThumbs() {
  const v = $('#invite');
  if (v.hidden) return;
  v.querySelectorAll('.itile').forEach(b => {
    const t = b._img.thumb,
      cv = b.querySelector('canvas');
    if (b._done || !t || !t.width) return;
    const x = ctx2d(cv),
      s = Math.max(cv.width / t.width, cv.height / t.height);
    x.drawImage(t, (cv.width - t.width * s) / 2, (cv.height - t.height * s) / 2, t.width * s, t.height * s);
  });
}
export function hideInvite(soft) {
  const v = $('#invite');
  if (v.hidden) return;
  clearTimeout(heroStart.t);
  v.classList.add('gone');
  appEl.classList.remove('empty');
  setTimeout(() => {
    v.hidden = true;
    hooks.syncCta();
  }, 260);
  if (!soft) store.set('inviteOff', true);
}
