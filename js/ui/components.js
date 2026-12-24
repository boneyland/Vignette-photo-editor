// Slider and the shared panel components (docs/es-modules-migration.md, step 3.1).
import { clamp, el, icon, ctx2d } from '../core/util.js';
import { store, S, state } from '../core/state.js';
import { DEF, NAMES, rangeOf } from '../core/model.js';
import { syncers, syncAll, stageFor, invalidate, schedule, settlers } from '../app/render.js';
import { commit } from '../app/history.js';
// the luminance histogram of the photo on screen: filled by the scopes (vignette.js), read by the slider's drag histogram
export const lumHist = new Float32Array(256);

// ---- slider ---------------------------------------------------------------------------
// o.commit: what records a change instead of a History step
export function slider(o) {
  const record = o.commit || commit;
  const min = o.min,
    max = o.max,
    step = o.step || 1,
    dec = o.dec || 0,
    def = o.def == null ? 0 : o.def,
    bip = min < 0 && max > 0;
  const root = el('div', 'sl' + (o.grad ? ' grad' : '')),
    lab = el('label', null, o.label),
    tr = el('div', 'tr'),
    fl = el('i', 'fl'),
    th = el('i', 'th'),
    inp = el('input', 'num');
  inp.type = 'text';
  inp.inputMode = 'decimal';
  inp.setAttribute('aria-label', o.label);
  inp.id = 'sl-' + (o.id || o.label).replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  tr.tabIndex = 0;
  tr.setAttribute('role', 'slider');
  tr.setAttribute('aria-label', o.label);
  tr.setAttribute('aria-valuemin', min);
  tr.setAttribute('aria-valuemax', max);
  if (o.grad) tr.style.setProperty('--trk', o.grad);
  if (bip) {
    const ct = el('i', 'ct');
    ct.style.left = (-min / (max - min)) * 100 + '%';
    tr.appendChild(ct);
  }
  const bub = el('i', 'bub');
  tr.append(fl, th, bub);
  root.append(lab, tr, inp);
  // while dragging a tonal slider, the histogram above the track lights the tones it moves
  const zw = o.zone && ZONE_W[o.zone];
  /** @type {HTMLCanvasElement | null} */
  let hc = null;
  if (zw) {
    hc = /** @type {HTMLCanvasElement} */ (el('canvas', 'shist'));
    hc.width = 220;
    hc.height = 30;
    tr.appendChild(hc);
  }
  const fmt = v => (bip && v > 0 ? '+' : '') + (dec ? v.toFixed(dec) : String(Math.round(v)));
  const q = v => clamp(+(Math.round(v / step) * step).toFixed(4), min, max);
  function sync() {
    let v = o.get();
    if (v == null) v = def;
    const p = (v - min) / (max - min),
      z = bip ? -min / (max - min) : 0;
    th.style.left = p * 100 + '%';
    fl.style.left = Math.min(p, z) * 100 + '%';
    fl.style.width = Math.abs(p - z) * 100 + '%';
    if (document.activeElement !== inp) inp.value = fmt(v);
    root.classList.toggle('zero', Math.abs(v - def) < step / 2);
    tr.setAttribute('aria-valuenow', v);
    tr.setAttribute('aria-valuetext', fmt(v));
    bub.style.left = p * 100 + '%';
    bub.textContent = fmt(v) + (drag && drag.k < 1 ? '  ×' + drag.k : '');
  }
  function drawHist() {
    if (!hc) return;
    const x = ctx2d(hc),
      W = hc.width,
      H = hc.height;
    x.clearRect(0, 0, W, H);
    let mx = 0;
    for (let i = 2; i < 254; i++) mx = Math.max(mx, lumHist[i]);
    if (!mx) return;
    for (let i = 0; i < W; i++) {
      const b = Math.floor((i / W) * 256),
        v = Math.sqrt(lumHist[b] / mx),
        wgt = zw(b / 255);
      x.fillStyle = 'rgba(255,255,255,' + (0.1 + 0.62 * wgt).toFixed(3) + ')';
      const hh = Math.max(1, v * (H - 2));
      x.fillRect(i, H - hh, 1, hh);
    }
  }
  /** @type {(() => void) | null} lands the running reset spring, at the default, where it began */
  let springEnd = null;
  // a new drag on this control, or a photo switch, lands the spring first so its reset is committed and not lost
  const endSpring = () => {
    const f = springEnd;
    if (f) f();
  };
  function springReset() {
    endSpring();
    const v0 = o.get();
    if (v0 == null || Math.abs(v0 - def) < step / 2) return;
    o.start && o.start();
    const t0 = performance.now(),
      D = state.reduceMotion ? 0 : 340,
      c1 = 1.4,
      c3 = c1 + 1;
    let raf = 0;
    const land = () => {
      cancelAnimationFrame(raf);
      springEnd = null;
      settlers.delete(endSpring);
      o.set(def);
      sync();
      o.end && o.end();
      record((o.name || o.label) + ' reset');
      root.classList.add('sprung');
      setTimeout(() => root.classList.remove('sprung'), 300);
    };
    const f = now => {
      const t = D ? Math.min(1, (now - t0) / D) : 1,
        e = 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
      o.set(t >= 1 ? def : clamp(v0 + (def - v0) * e, min, max));
      sync();
      if (t < 1) raf = requestAnimationFrame(f);
      else land();
    };
    springEnd = land;
    settlers.add(endSpring);
    raf = requestAnimationFrame(f);
  }
  const lbl = v => (o.name || o.label) + ' ' + fmt(v);
  /** @type {{ x: number, v0: number, orig: number, w: number, l: number, cy: number, rel: boolean, moved: boolean, k: number, hn: number } | null} */
  let drag = null;
  tr.addEventListener('pointerdown', e => {
    if (e.button) return;
    e.preventDefault();
    endSpring();
    tr.setPointerCapture(e.pointerId);
    tr.focus({ preventScroll: true });
    const r = tr.getBoundingClientRect(),
      rel = e.pointerType === 'touch',
      now = performance.now();
    if (rel && now - (tr._tap || 0) < 320) {
      tr._tap = 0;
      springReset();
      return;
    }
    tr._tap = now;
    drag = { x: e.clientX, v0: o.get(), orig: o.get(), w: r.width, l: r.left, cy: r.top + r.height / 2, rel, moved: false, k: 1, hn: 0 };
    root.classList.add('drag');
    S.dragging = true;
    o.start && o.start();
    drawHist();
    if (!rel) {
      const v = q(min + ((e.clientX - r.left) / r.width) * (max - min));
      drag.v0 = v;
      drag.x = e.clientX;
      if (v !== o.get()) {
        o.set(v);
        sync();
        drag.moved = true;
      }
    }
  });
  tr.addEventListener('pointermove', e => {
    if (!drag) return;
    // fine adjust: the further the finger travels away from the track, the slower the value moves
    const dy = Math.abs(e.clientY - drag.cy),
      k = e.shiftKey ? 0.2 : dy > 90 ? 0.1 : dy > 56 ? 0.25 : dy > 30 ? 0.5 : 1;
    if (k !== drag.k) {
      drag.v0 = o.get();
      drag.x = e.clientX;
      drag.k = k;
      root.classList.toggle('fine', k < 1);
      sync();
    }
    if (Math.abs(e.clientX - drag.x) > 3 || drag.moved) tr._tap = 0;
    const v = q(drag.v0 + ((e.clientX - drag.x) / drag.w) * (max - min) * k);
    if (v !== o.get()) {
      o.set(v);
      sync();
      drag.moved = true;
      if (hc && !(drag.hn++ % 6)) drawHist();
    }
  });
  const up = () => {
    if (!drag) return;
    const m = drag.moved;
    drag = null;
    root.classList.remove('drag', 'fine');
    sync();
    S.dragging = false;
    if (S.draft) {
      S.draft = false;
      invalidate(0);
    }
    o.end && o.end();
    if (m) record(lbl(o.get()));
    schedule();
  };
  tr.addEventListener('pointerup', up);
  // the browser takes over a vertical swipe to scroll the drawer: put the value back and record nothing
  tr.addEventListener('pointercancel', () => {
    if (drag && drag.moved) {
      o.set(drag.orig);
      sync();
      drag.moved = false;
    }
    up();
  });
  const reset = () => springReset();
  tr.addEventListener('dblclick', reset);
  lab.addEventListener('dblclick', reset);
  // keyboard: arrows step, Shift coarse (x5), Alt fine (the smallest step), Page keys x10, Home the default,
  // Enter or a digit types a value in the box beside the track
  tr.addEventListener('keydown', e => {
    if (e.key === 'Enter' || /^[0-9.,+-]$/.test(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      inp.focus();
      if (e.key !== 'Enter') inp.value = e.key;
      return;
    }
    const pg = e.key === 'PageUp' ? 10 : e.key === 'PageDown' ? -10 : 0;
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      if (Math.abs(o.get() - def) >= step / 2) {
        o.start && o.start();
        o.set(def);
        sync();
        o.end && o.end();
        record((o.name || o.label) + ' reset');
      }
      return;
    }
    if (!d && !pg) return;
    e.preventDefault();
    e.stopPropagation();
    const ks = Math.max(step, Math.round((max - min) / 200 / step) * step);
    const v = q(o.get() + (pg || d * (e.altKey ? step / ks : e.shiftKey ? 5 : 1)) * ks);
    if (v !== o.get()) {
      o.start && o.start();
      o.set(v);
      sync();
      o.end && o.end();
      record(lbl(v), 'k:' + o.label);
    }
  });
  inp.addEventListener('focus', () => inp.select());
  inp.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') inp.blur();
    if (e.key === 'Escape') {
      inp.value = fmt(o.get());
      inp.blur();
    }
  });
  inp.addEventListener('change', () => {
    const n = parseFloat(inp.value.replace(',', '.'));
    if (Number.isFinite(n)) {
      const v = q(n);
      if (v !== o.get()) {
        o.start && o.start();
        o.set(v);
        o.end && o.end();
        record(lbl(v));
      }
    }
    sync();
  });
  syncers.push(sync);
  root.sync = sync;
  return root;
}
// which tones each slider moves, for the histogram shown while dragging (x: 0 black .. 1 white)
const ZONE_W = {
  exposure: x => 0.55 + 0.45 * x,
  contrast: x => Math.min(1, Math.abs(x - 0.5) * 2.4),
  highlights: x => clamp((x - 0.45) / 0.35, 0, 1),
  shadows: x => clamp((0.55 - x) / 0.35, 0, 1),
  whites: x => clamp((x - 0.72) / 0.2, 0, 1),
  blacks: x => clamp((0.28 - x) / 0.2, 0, 1),
  dehaze: x => 0.4 + 0.6 * clamp((0.6 - x) / 0.6, 0, 1),
  clarity: x => 1 - Math.abs(x - 0.5) * 1.6,
};
// slider bound to a top-level recipe value
export function pslider(key, extra) {
  const r = rangeOf(key);
  return slider(
    Object.assign(
      {
        id: key,
        zone: key,
        label: NAMES[key],
        min: r[0],
        max: r[1],
        step: r[2],
        dec: r[3],
        def: DEF[key],
        get: () => state.P[key],
        set: v => {
          state.P[key] = v;
          invalidate(stageFor(key));
        },
      },
      extra || {},
    ),
  );
}
export function seg(items, get, set) {
  // items: [[value, label, icon]]; with an icon the label is the button's name only
  const s = el('div', 'seg');
  const bs = items.map(([v, l, ic]) => {
    const b = el('button', null, ic ? null : l);
    b.type = 'button';
    if (ic) {
      b.append(icon(ic));
      b.setAttribute('aria-label', l);
    }
    b.onclick = () => {
      set(v);
      sync();
    };
    s.appendChild(b);
    return [v, b];
  });
  const sync = () => bs.forEach(([v, b]) => b.classList.toggle('on', v === get()));
  syncers.push(sync);
  sync();
  return s;
}
export function ibtn(ic, tip, fn) {
  const b = el('button', 'ib');
  b.type = 'button';
  b.appendChild(icon(ic));
  b.title = tip;
  b.setAttribute('aria-label', tip);
  b.onclick = e => {
    e.stopPropagation();
    fn(e);
  };
  return b;
}

// ---- sections ---------------------------------------------------------------------------
export const SEC = {};
export function section(id, title, o) {
  const s = el('section', 'sec' + (o.plain ? ' plain' : '')),
    h = el('h3'),
    b = el('div', 'body');
  s.id = 'sec-' + id;
  const ch = icon('chev');
  ch.classList.add('chev');
  // the toggle is a real button (Tab, Enter, Space); the reset button stays beside it, not inside it
  const hd = el('button', 'hd');
  hd.type = 'button';
  hd.setAttribute('aria-controls', 'sec-body-' + id);
  b.id = 'sec-body-' + id;
  hd.append(ch, el('span', null, title), el('i', 'dot'));
  h.appendChild(hd);
  const hx = el('span', 'hx');
  h.appendChild(hx);
  if (o.reset) hx.appendChild(ibtn('reset', 'Reset ' + title.toLowerCase(), o.reset));
  const open = () => hd.setAttribute('aria-expanded', s.classList.contains('shut') ? 'false' : 'true');
  h.onclick = () => {
    s.classList.toggle('shut');
    store.set('shut.' + id, s.classList.contains('shut'));
    open();
  };
  if (store.get('shut.' + id, !!o.shut)) s.classList.add('shut');
  open();
  s.append(h, b);
  SEC[id] = { el: s, body: b, title: o.short || title, keys: o.keys, home: o.home, glOnly: o.glOnly };
  return b;
}
export function resetKeys(keys, label) {
  keys.forEach(k => {
    state.P[k] = JSON.parse(JSON.stringify(DEF[k]));
  });
  syncAll();
  invalidate(0);
  commit(label + ' reset');
}
export function syncModDots() {
  for (const id in SEC) {
    const s = SEC[id];
    if (!s.keys) continue;
    s.el.classList.toggle(
      'mod',
      s.keys.some(k => JSON.stringify(state.P[k]) !== JSON.stringify(DEF[k])),
    );
  }
}
syncers.push(syncModDots);
