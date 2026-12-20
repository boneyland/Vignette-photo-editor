// Frames, borders, date stamp and text (docs/es-modules-migration.md, step 3.2).
import { clamp, $, el, icon, sub, ctx2d, frameNo } from '../core/util.js';
import { APP_NAME } from '../core/constants.js';
import { S, state } from '../core/state.js';
import { DEF, FRAME_ASPECTS, FRAME_STYLES, TEXT_FONTS, fitCrop } from '../core/model.js';
import { coarse, cropMode, fullOut, viewRect, syncers, syncAll, invalidate, schedule } from '../app/render.js';
import { commit } from '../app/history.js';
import { section, seg, slider, ibtn } from './components.js';
import { toast } from './toast.js';
import { maxCrop } from './masks.js';
import { hooks } from '../core/hooks.js';
// ============================================================================
// Frames, borders, date stamp and text. One drawing routine serves the screen
// (on the overlay, around the GL picture) and the export (a 2-D canvas).
// ============================================================================
const PAPER = {
  white: '#f6f4ef',
  black: '#0b0b0b',
  film: '#0c0b0a',
  instant: '#f2efe7',
  rounded: '#f6f4ef',
  ticket: '#efe5cf',
  scrap: '#fbfaf6',
  gallery: '#f7f6f2',
};
// frame geometry in photo pixels: outer W x H, photo at x,y (size ow x oh), corner radius r
export function frameLayout(ow, oh, F) {
  if (!F || (F.style === 'none' && F.aspect === 'fit')) return null;
  const sh = Math.min(ow, oh),
    b = (F.size / 100) * sh;
  let l = b,
    r = b,
    t = b,
    bt = b,
    rad = 0,
    orad = 0;
  if (F.style === 'none') l = r = t = bt = 0;
  if (F.style === 'film') {
    const v = Math.max(sh * 0.11, b);
    t = bt = v;
    l = r = Math.max(sh * 0.035, b * 0.4);
  }
  if (F.style === 'instant') {
    const s = Math.max(sh * 0.05, b);
    l = r = t = s;
    bt = s * 3.6;
  }
  if (F.style === 'rounded') {
    rad = sh * 0.035;
    orad = b > 0 ? sh * 0.045 : rad;
  }
  if (F.style === 'ticket') {
    const s = Math.max(sh * 0.04, b);
    l = t = bt = s;
    r = Math.max(sh * 0.36, s * 4);
    orad = sh * 0.03;
  } // a stub on the right
  if (F.style === 'scrap') {
    const s = Math.max(sh * 0.035, b);
    l = r = t = s;
    bt = s * 1.6;
  }
  if (F.style === 'gallery') {
    const s = Math.max(sh * 0.13, b * 2.2);
    l = r = t = s;
    bt = s * 1.35;
  } // a wide mat, a caption under
  let W = ow + l + r,
    H = oh + t + bt,
    x = l,
    y = t;
  if (F.aspect !== 'fit') {
    const [a, c] = F.aspect.split(':').map(Number),
      A = a / c;
    if (W / H < A) {
      const nW = H * A;
      x += (nW - W) / 2;
      W = nW;
    } else {
      const nH = W / A;
      y += (nH - H) / 2;
      H = nH;
    }
  }
  return { W, H, x, y, w: ow, h: oh, r: rad, or: orad };
}
const framePaper = F => (F.style === 'color' ? F.color : F.style === 'none' ? '#ffffff' : PAPER[F.style] || '#f6f4ef');
export function rrect(x, X, Y, W, H, r) {
  if (r <= 0) {
    x.rect(X, Y, W, H);
    return;
  }
  r = Math.min(r, W / 2, H / 2);
  x.moveTo(X + r, Y);
  x.arcTo(X + W, Y, X + W, Y + H, r);
  x.arcTo(X + W, Y + H, X, Y + H, r);
  x.arcTo(X, Y + H, X, Y, r);
  x.arcTo(X, Y, X + W, Y, r);
  x.closePath();
}
// o: outer rect [x,y,w,h] in canvas px; ph: photo rect; k: canvas px per photo px; meta: {date, frameNo}
function paintFrame(x, o, ph, F, L, k, meta, screen) {
  x.save();
  if (screen) {
    // a soft shadow on the bench, outside the paper only
    x.save();
    x.beginPath();
    x.rect(-1e4, -1e4, 3e4, 3e4);
    rrect(x, o[0], o[1], o[2], o[3], L.or * k);
    x.clip('evenodd');
    x.shadowColor = 'rgba(0,0,0,.55)';
    x.shadowBlur = 26;
    x.shadowOffsetY = 8;
    x.fillStyle = '#000';
    x.beginPath();
    rrect(x, o[0], o[1], o[2], o[3], L.or * k);
    x.fill();
    x.restore();
  }
  x.fillStyle = framePaper(F);
  x.beginPath();
  rrect(x, o[0], o[1], o[2], o[3], L.or * k);
  rrect(x, ph[0], ph[1], ph[2], ph[3], L.r * k);
  x.fill('evenodd');
  if (F.style === 'film') paintRebate(x, o, ph, k, meta);
  if (F.style === 'ticket') paintTicket(x, o, ph, k);
  if (F.style === 'scrap') paintTape(x, o, ph);
  if (F.style === 'gallery') {
    x.strokeStyle = 'rgba(0,0,0,.22)';
    x.lineWidth = Math.max(1, Math.min(ph[2], ph[3]) * 0.004);
    x.strokeRect(ph[0] - x.lineWidth * 3, ph[1] - x.lineWidth * 3, ph[2] + x.lineWidth * 6, ph[3] + x.lineWidth * 6);
  }
  if (F.style === 'instant') {
    x.strokeStyle = 'rgba(0,0,0,.18)';
    x.lineWidth = Math.max(1, k * 1.2);
    x.strokeRect(ph[0] - 0.5, ph[1] - 0.5, ph[2] + 1, ph[3] + 1);
  }
  if (F.style !== 'film' && F.style !== 'none' && F.style !== 'black' && !(F.style === 'color' && lumHex(F.color) < 0.3)) {
    // paper tooth: a whisper of texture so it reads as paper
    const g = x.createLinearGradient(o[0], o[1], o[0] + o[2], o[1] + o[3]);
    g.addColorStop(0, 'rgba(255,255,255,.05)');
    g.addColorStop(1, 'rgba(0,0,0,.05)');
    x.fillStyle = g;
    x.beginPath();
    rrect(x, o[0], o[1], o[2], o[3], L.or * k);
    rrect(x, ph[0], ph[1], ph[2], ph[3], L.r * k);
    x.fill('evenodd');
  }
  x.restore();
}
function paintTicket(x, o, ph, k) {
  // perforation between the photo and the stub, with a notch top and bottom
  const sx = ph[0] + ph[2] + (o[0] + o[2] - ph[0] - ph[2]) * 0.16,
    sh = Math.min(ph[2], ph[3]),
    nr = sh * 0.035;
  x.save();
  x.globalCompositeOperation = 'destination-out';
  x.beginPath();
  x.arc(sx, o[1], nr, 0, 6.2832);
  x.arc(sx, o[1] + o[3], nr, 0, 6.2832);
  x.fill();
  x.restore();
  x.save();
  x.strokeStyle = 'rgba(60,40,20,.45)';
  x.lineWidth = Math.max(1, sh * 0.004);
  x.setLineDash([sh * 0.012, sh * 0.012]);
  x.beginPath();
  x.moveTo(sx, o[1] + nr * 1.4);
  x.lineTo(sx, o[1] + o[3] - nr * 1.4);
  x.stroke();
  x.restore();
}
function paintTape(x, o, ph) {
  // two strips of paper tape holding the print down
  const sh = Math.min(ph[2], ph[3]),
    w = sh * 0.3,
    h = sh * 0.075;
  for (const [cx, cy, a] of [
    [ph[0] + sh * 0.02, ph[1] + sh * 0.01, -0.62],
    [ph[0] + ph[2] - sh * 0.02, ph[1] + sh * 0.01, 0.62],
  ]) {
    x.save();
    x.translate(cx, cy);
    x.rotate(a);
    x.fillStyle = 'rgba(236,226,196,.82)';
    x.shadowColor = 'rgba(0,0,0,.18)';
    x.shadowBlur = h * 0.3 * ink(x);
    x.beginPath();
    x.moveTo(-w / 2, -h / 2);
    for (let i = 0; i <= 6; i++) x.lineTo(-w / 2 + (w * i) / 6, -h / 2 + (i % 2 ? h * 0.06 : 0));
    x.lineTo(w / 2, h / 2);
    for (let i = 6; i >= 0; i--) x.lineTo(-w / 2 + (w * i) / 6, h / 2 - (i % 2 ? h * 0.06 : 0));
    x.closePath();
    x.fill();
    x.restore();
  }
}
const lumHex = h => {
  const n = parseInt(h.slice(1), 16);
  return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
};
function paintRebate(x, o, ph, k, meta) {
  // 35 mm rebate: sprocket holes, edge print, frame numbers
  const top = ph[1] - o[1],
    bot = o[1] + o[3] - ph[1] - ph[3],
    sh = Math.min(ph[2], ph[3]);
  const hw = sh * 0.034,
    hh = Math.min(top, bot) * 0.42,
    pitch = sh * 0.0705,
    r = hw * 0.22;
  x.fillStyle = '#e9e4da';
  for (const yc of [o[1] + top * 0.5, o[1] + o[3] - bot * 0.5])
    for (let xx = o[0] + pitch * 0.5; xx < o[0] + o[2] - hw; xx += pitch) {
      x.beginPath();
      rrect(x, xx, yc - hh / 2, hw, hh, r);
      x.fill();
    }
  const fs = Math.max(6, top * 0.17);
  x.font = '700 ' + fs + 'px ' + MONO_STACK;
  x.textBaseline = 'middle';
  x.fillStyle = 'rgba(232,142,52,.88)';
  const y1 = o[1] + top * 0.12 + fs * 0.5,
    y2 = o[1] + o[3] - bot * 0.12 - fs * 0.5,
    n = (meta && meta.frameNo) || 12;
  x.textAlign = 'left';
  x.fillText(APP_NAME.toUpperCase() + ' 400', ph[0] + sh * 0.04, y1);
  x.fillText(n + '   \u25B8 ' + n + 'A', ph[0] + ph[2] * 0.55, y1);
  x.textAlign = 'right';
  x.fillText(n + 1 + 'A', ph[0] + ph[2] - sh * 0.02, y2);
  x.textAlign = 'left';
  let bx = ph[0] + sh * 0.04;
  const bh = fs * 0.8;
  for (let i = 0; i < 22; i++) {
    const wd = (((i * 7 + n) % 3) + 1) * fs * 0.09;
    x.fillRect(bx, y2 - bh / 2, wd, bh);
    bx += wd + fs * 0.12;
  }
}
export const MONO_STACK = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
function dateString(F, img) {
  if (F.dateText) return F.dateText;
  const t = img && img.exif && img.exif.taken;
  /** @type {any} a Date */
  let d = null;
  if (t && /^\d{4}:\d\d:\d\d/.test(t)) d = new Date(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10));
  if (!d || isNaN(d)) d = new Date();
  return "'" + String(d.getFullYear()).slice(2) + '  ' + (d.getMonth() + 1) + '  ' + d.getDate();
}
function paintDate(x, ph, F, img) {
  // the orange imprint of a compact camera's date back
  const sh = Math.min(ph[2], ph[3]),
    fs = Math.max(9, sh * 0.05, ph[2] * 0.034),
    s = dateString(F, img);
  x.save();
  x.font = '600 ' + fs + 'px ' + MONO_STACK;
  x.textAlign = 'right';
  x.textBaseline = 'alphabetic';
  const px = ph[0] + ph[2] - sh * 0.05,
    py = ph[1] + ph[3] - sh * 0.05;
  x.globalCompositeOperation = 'lighter';
  x.shadowColor = 'rgba(255,110,20,.85)';
  x.shadowBlur = fs * 0.55 * ink(x);
  x.fillStyle = 'rgba(255,140,40,.92)';
  x.fillText(s, px, py);
  x.shadowBlur = 0;
  x.fillStyle = 'rgba(255,196,120,.55)';
  x.fillText(s, px, py);
  x.restore();
}
// shadowBlur is in device pixels and ignores the transform, so under the screen's dpr scale it needs the scale itself
// (the length of the x axis, so a rotation, as on the tape, does not shrink it)
const ink = x => {
  const t = x.getTransform();
  return Math.hypot(t.a, t.b);
};
const fontFor = (t, px) => (TEXT_FONTS.find(f => f[0] === t.font) || TEXT_FONTS[0])[2].replace('{s}', String(Math.round(px)));
// text boxes, in outer-frame coordinates (0..1), for hit testing on screen
function paintText(x, o, P, hitOut) {
  const sh = Math.min(o[2], o[3]);
  P.text.forEach((t, i) => {
    if (t.hide) return; // hidden in the Layers panel
    const px = (t.size / 100) * sh;
    x.save();
    x.font = fontFor(t, px);
    x.textAlign = t.align;
    x.textBaseline = 'middle';
    if (t.ls && 'letterSpacing' in x) x.letterSpacing = (t.ls * px).toFixed(1) + 'px';
    const X = o[0] + t.x * o[2],
      Y = o[1] + t.y * o[3];
    const lines = (t.up ? String(t.t).toUpperCase() : String(t.t)).split('\n');
    let wmax = 0;
    for (const l of lines) wmax = Math.max(wmax, x.measureText(l).width);
    if (wmax > o[2] * 0.92) {
      const k = (o[2] * 0.92) / wmax;
      wmax *= k;
      x.font = fontFor(t, px * k);
      if (t.ls && 'letterSpacing' in x) x.letterSpacing = (t.ls * px * k).toFixed(1) + 'px';
    }
    const dark = lumHex(t.color) < 0.5;
    x.shadowColor = dark ? 'rgba(255,255,255,.25)' : 'rgba(0,0,0,.45)';
    x.shadowBlur = px * 0.25 * ink(x);
    x.fillStyle = t.color;
    lines.forEach((l, j) => x.fillText(l, X, Y + (j - (lines.length - 1) / 2) * px * 1.15));
    x.restore();
    if (hitOut) {
      const hw = wmax,
        hh = px * 1.15 * lines.length,
        x0 = t.align === 'left' ? X : t.align === 'right' ? X - hw : X - hw / 2;
      hitOut.push({ i, r: [x0 - 8, Y - hh / 2 - 6, hw + 16, hh + 12] });
    }
  });
}
// ---- on screen -------------------------------------------------------------------------------
state.textHits = [];
export function frameOnScreen() {
  // the outer paper rect on screen, or null
  if (cropMode() || !S.cur) return null;
  const [ow, oh] = fullOut(),
    L = frameLayout(ow, oh, state.P.frame);
  if (!L) return null;
  const r = viewRect(),
    z = r[2] / ow;
  return { L, o: [r[0] - L.x * z, r[1] - L.y * z, L.W * z, L.H * z], ph: r, k: z };
}
export function drawFrameOverlay(x) {
  state.textHits = [];
  if (!S.cur || cropMode()) return;
  const f = frameOnScreen();
  if (f) {
    paintFrame(x, f.o, f.ph, state.P.frame, f.L, f.k, { frameNo: frameNo(S.imgs, S.cur) }, true);
  }
  const o = f ? f.o : viewRect();
  if (state.P.frame.date) paintDate(x, viewRect(), state.P.frame, S.cur);
  if (state.P.text.length) {
    paintText(x, o, state.P, state.textHits);
    if (S.tool === 'frame' && S.textSel >= 0) {
      const h = state.textHits.find(t => t.i === S.textSel);
      if (h) {
        x.save();
        x.setLineDash([4, 3]);
        x.strokeStyle = 'rgba(255,255,255,.85)';
        x.lineWidth = 1;
        x.strokeRect(h.r[0] + 0.5, h.r[1] + 0.5, h.r[2], h.r[3]);
        x.restore();
      }
    }
  }
}
// ---- export: wrap a rendered photo canvas in its frame and text ---------------------------------------
export async function composeFrame(photo, P, img) {
  const ow = photo.width,
    oh = photo.height,
    F = P.frame,
    L = frameLayout(ow, oh, F);
  if (!L && !F.date && !P.text.length) return photo;
  await loadFonts(P);
  const W = L ? Math.round(L.W) : ow,
    H = L ? Math.round(L.H) : oh,
    cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const x = ctx2d(cv);
  const ph = L ? [Math.round(L.x), Math.round(L.y), ow, oh] : [0, 0, ow, oh];
  if (L) {
    x.fillStyle = framePaper(F);
    x.fillRect(0, 0, W, H);
  }
  x.save();
  if (L && L.r > 0) {
    x.beginPath();
    rrect(x, ph[0], ph[1], ow, oh, L.r);
    x.clip();
  }
  x.drawImage(photo, ph[0], ph[1]);
  x.restore();
  if (L) {
    x.save();
    if (L.or > 0) {
      x.globalCompositeOperation = 'destination-in';
      x.beginPath();
      rrect(x, 0, 0, W, H, L.or);
      x.fill();
      x.globalCompositeOperation = 'source-over';
    }
    paintFrame(x, [0, 0, W, H], ph, F, L, 1, { frameNo: frameNo(S.imgs, img) }, false);
    x.restore();
  }
  if (F.date) paintDate(x, ph, F, img);
  if (P.text.length) paintText(x, [0, 0, W, H], P, null);
  if (L && L.or > 0) {
    const c2 = document.createElement('canvas');
    c2.width = W;
    c2.height = H;
    const y = ctx2d(c2);
    y.fillStyle = '#ffffff';
    y.fillRect(0, 0, W, H);
    y.drawImage(cv, 0, 0);
    return c2;
  }
  return cv;
}
export async function loadFonts(P) {
  if (!document.fonts || !document.fonts.load) return;
  try {
    await Promise.race([Promise.all(P.text.map(t => document.fonts.load(fontFor(t, 40), t.t || 'A'))), new Promise(r => setTimeout(r, 1200))]);
  } catch (e) {}
}

// ---- the Frame pane (Simple; S.textSel and S.fsub start in core/state.js) ----------------------------------
function frameTile(style) {
  // a tiny drawing of each frame style
  const cv = el('canvas');
  cv.width = 112;
  cv.height = 112;
  const x = ctx2d(cv);
  const F = Object.assign({}, DEF.frame, { style, size: style === 'none' ? 0 : 8, color: '#c9b79a' }),
    L = frameLayout(60, 40, F) || { W: 60, H: 40, x: 0, y: 0, w: 60, h: 40, r: 0, or: 0 };
  const k = Math.min(96 / L.W, 96 / L.H),
    ox = (112 - L.W * k) / 2,
    oy = (112 - L.H * k) / 2,
    ph = [ox + L.x * k, oy + L.y * k, 60 * k, 40 * k];
  const g = x.createLinearGradient(0, ph[1], 0, ph[1] + ph[3]);
  g.addColorStop(0, '#6b7c93');
  g.addColorStop(0.55, '#c99a6a');
  g.addColorStop(1, '#3b3a36');
  x.fillStyle = g;
  x.beginPath();
  rrect(x, ph[0], ph[1], ph[2], ph[3], L.r * k);
  x.fill();
  if (style !== 'none') paintFrame(x, [ox, oy, L.W * k, L.H * k], ph, F, L, k, { frameNo: 7 }, false);
  else {
    x.strokeStyle = 'rgba(255,255,255,.35)';
    x.setLineDash([3, 3]);
    x.strokeRect(ph[0] + 0.5, ph[1] + 0.5, ph[2] - 1, ph[3] - 1);
  }
  return cv;
}
const FRAME_COLORS = ['#f3efe6', '#e9dcc6', '#c8b49a', '#8a9a86', '#4c5a6e', '#a8473a', '#1c1c1c'];
export function buildFramePane(host) {
  const pane = el('div', 'spane');
  pane.dataset.pane = 'frame';
  const sr = el('div', 'srow ftiles');
  for (const T of TPL) {
    const b = el('button', 'ftile tpl');
    b.type = 'button';
    b.dataset.tpl = T.id;
    b.setAttribute('aria-label', 'Template: ' + T.name);
    b.append(templateTile(T), el('span', null, T.name));
    b.onclick = () => {
      applyTemplate(T);
      S.fsub = 'style';
      syncFrameSub();
    };
    sr.appendChild(b);
  }
  sr.appendChild(el('i', 'fsep'));
  for (const [id, name] of FRAME_STYLES) {
    const b = el('button', 'ftile');
    b.type = 'button';
    b.title = name;
    b.setAttribute('aria-label', 'Frame: ' + name);
    const cv = frameTile(id);
    b.append(cv, el('span', null, name));
    b.onclick = () => {
      state.P.frame.style = id;
      if (id !== 'none' && state.P.frame.size < 2 && id !== 'film') state.P.frame.size = 5;
      syncAll();
      invalidate(2);
      commit('Frame: ' + name);
      S.fsub = id === 'color' ? 'color' : 'style';
      syncFrameSub();
    };
    sr.appendChild(b);
    syncers.push(() => b.classList.toggle('on', state.P.frame.style === id && !state.P.text.length));
  }
  const fr = el('div', 'srow');
  for (const [id, name] of FRAME_ASPECTS) {
    const c = el('button', 'chip', name);
    c.type = 'button';
    c.onclick = () => {
      state.P.frame.aspect = id;
      syncAll();
      invalidate(2);
      commit('Format ' + name);
    };
    syncers.push(() => c.classList.toggle('on', state.P.frame.aspect === id));
    fr.appendChild(c);
  }
  const dt = el('button', 'chip');
  dt.type = 'button';
  dt.append(icon('date'), el('span', null, 'Date'));
  dt.onclick = () => {
    state.P.frame.date = !state.P.frame.date;
    syncAll();
    schedule();
    commit(state.P.frame.date ? 'Date stamp on' : 'Date stamp off');
  };
  syncers.push(() => dt.classList.toggle('on', state.P.frame.date));
  fr.appendChild(dt);
  const tx = el('button', 'chip');
  tx.type = 'button';
  tx.append(icon('text'), el('span', null, 'Text'));
  tx.onclick = () => {
    if (!state.P.text.length) addText();
    else {
      S.textSel = Math.max(0, S.textSel);
    }
    S.fsub = 'text';
    syncFrameSub();
    syncAll();
    schedule();
  };
  syncers.push(() => tx.classList.toggle('on', S.fsub === 'text'));
  fr.appendChild(tx);
  const sz = hooks.dial({
    label: 'Border',
    name: 'Border',
    min: 0,
    max: 30,
    step: 0.5,
    def: 5,
    span: 24,
    tick: 0.5,
    major: 5,
    detents: [5],
    get: () => state.P.frame.size,
    set: v => {
      state.P.frame.size = v;
      schedule();
    },
    fmt: v => v.toFixed(1) + '%',
  });
  const cr = el('div', 'srow');
  cr.style.justifyContent = 'center';
  FRAME_COLORS.forEach(c => {
    const b = el('button', 'sw');
    b.type = 'button';
    b.style.background = c;
    b.setAttribute('aria-label', 'Frame colour ' + c);
    b.onclick = () => {
      state.P.frame.color = c;
      if (state.P.frame.style !== 'color') state.P.frame.style = 'color';
      syncAll();
      schedule();
      commit('Frame colour');
    };
    syncers.push(() => b.classList.toggle('on', state.P.frame.style === 'color' && state.P.frame.color === c));
    cr.appendChild(b);
  });
  // text editor row
  const te = el('div');
  const r1 = el('div', 'srow'),
    inp = el('input', 'tin');
  inp.type = 'text';
  inp.maxLength = 80;
  inp.placeholder = 'Your words';
  inp.id = 'text-in';
  inp.addEventListener('input', () => {
    const t = state.P.text[S.textSel];
    if (t) {
      t.t = inp.value;
      schedule();
    }
  });
  inp.addEventListener('change', () => commit('Text edited'));
  inp.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') inp.blur();
  });
  const add = el('button', 'chip');
  add.type = 'button';
  add.appendChild(icon('plus'));
  add.title = 'Another line of text';
  add.setAttribute('aria-label', 'Add text');
  add.onclick = () => {
    addText();
    syncFrameSub();
  };
  const del = el('button', 'chip');
  del.type = 'button';
  del.appendChild(icon('trash'));
  del.setAttribute('aria-label', 'Delete text');
  del.onclick = () => {
    if (S.textSel >= 0) {
      state.P.text.splice(S.textSel, 1);
      S.textSel = state.P.text.length - 1;
      if (S.textSel < 0) S.fsub = 'style';
      syncFrameSub();
      schedule();
      commit('Text removed');
    }
  };
  r1.append(inp, add, del);
  const r2 = el('div', 'srow');
  TEXT_FONTS.forEach(([id, name, css]) => {
    const b = el('button', 'chip', name);
    b.type = 'button';
    b.style.font = css.replace('{s}', '13').replace(/^italic /, 'italic ');
    b.onclick = () => {
      const t = state.P.text[S.textSel];
      if (t) {
        t.font = id;
        schedule();
        syncAll();
        commit('Typeface ' + name);
      }
    };
    syncers.push(() => b.classList.toggle('on', !!state.P.text[S.textSel] && state.P.text[S.textSel].font === id));
    r2.appendChild(b);
  });
  ['#ffffff', '#111111', '#f1e4c8', '#ff8a3a'].forEach(c => {
    const b = el('button', 'sw');
    b.type = 'button';
    b.style.cssText = 'width:24px;height:24px;background:' + c;
    b.setAttribute('aria-label', 'Text colour ' + c);
    b.onclick = () => {
      const t = state.P.text[S.textSel];
      if (t) {
        t.color = c;
        schedule();
        syncAll();
        commit('Text colour');
      }
    };
    syncers.push(() => b.classList.toggle('on', !!state.P.text[S.textSel] && state.P.text[S.textSel].color === c));
    r2.appendChild(b);
  });
  te.append(r1, r2);
  const tsz = hooks.dial({
    label: 'Text size',
    min: 2,
    max: 30,
    step: 0.5,
    def: 7,
    span: 20,
    tick: 0.5,
    major: 5,
    detents: [7],
    get: () => (state.P.text[S.textSel] ? state.P.text[S.textSel].size : 7),
    set: v => {
      const t = state.P.text[S.textSel];
      if (t) {
        t.size = v;
        schedule();
      }
    },
    fmt: v => v.toFixed(1),
  });
  function syncFrameSub() {
    const txt = S.fsub === 'text' && state.P.text.length;
    te.hidden = !txt;
    sr.hidden = !!txt;
    tsz.hidden = !txt;
    cr.hidden = txt || state.P.frame.style !== 'color';
    sz.hidden = txt || state.P.frame.style === 'none' || (state.P.frame.style === 'color' && false);
    if (txt) {
      const t = state.P.text[S.textSel];
      if (t && document.activeElement !== inp) inp.value = t.t;
      requestAnimationFrame(() => tsz.draw());
    } else requestAnimationFrame(() => sz.draw());
  }
  S.syncFrameSub = syncFrameSub;
  syncers.push(syncFrameSub);
  pane.append(sr, te, fr, cr, sz, tsz);
  host.appendChild(pane);
  syncFrameSub();
  return pane;
}
export function addText(t) {
  if (state.P.text.length >= 4) {
    toast('Four text layers is the limit');
    return;
  }
  const y = state.P.frame.style === 'instant' ? 0.92 : [0.86, 0.14, 0.5][state.P.text.length];
  state.P.text.push(
    Object.assign({
      t: t || (S.cur && S.cur.kind === 'demo' ? S.cur.name : 'Your words'),
      font: state.P.frame.style === 'instant' ? 'hand' : 'serif',
      size: 7,
      x: 0.5,
      y,
      color: state.P.frame.style === 'instant' || state.P.frame.style === 'white' ? '#1c1c1c' : '#ffffff',
      align: 'center',
    }),
  );
  S.textSel = state.P.text.length - 1;
  S.fsub = 'text';
  syncAll();
  schedule();
  commit('Text added');
  setTimeout(() => {
    const i = $('#text-in');
    if (i && !coarse) {
      i.focus();
      i.select();
    }
  }, 60);
}
// ---- designed templates: a frame and its type, set together --------------------------------------------
export const TPL = [
  {
    id: 'cover',
    name: 'Cover',
    frame: { style: 'none', aspect: 'fit' },
    geo: '4:5',
    text: [
      { t: APP_NAME.toUpperCase(), font: 'mast', size: 17, y: 0.1, color: '#ffffff', ls: 0.06 },
      { t: 'The light issue', font: 'serif', size: 5.2, y: 0.2, color: '#ffffff' },
      { t: 'Twelve frames from a slow week', font: 'sans', size: 3.2, x: 0.07, y: 0.9, align: 'left', color: '#ffffff', up: true, ls: 0.12 },
    ],
  },
  {
    id: 'ticket',
    name: 'Ticket',
    frame: { style: 'ticket', size: 3, aspect: 'fit' },
    text: [
      { t: 'ADMIT\nONE', font: 'wide', size: 6.5, x: 0.89, y: 0.42, color: '#5a3a22', ls: 0.04 },
      { t: 'No. 0412', font: 'mono', size: 3.4, x: 0.89, y: 0.7, color: '#5a3a22' },
    ],
  },
  {
    id: 'scrap',
    name: 'Scrapbook',
    frame: { style: 'scrap', size: 4, aspect: 'fit' },
    text: [{ t: 'the good days', font: 'hand', size: 7.5, y: 0.955, color: '#2a2a2a' }],
  },
  {
    id: 'instant',
    name: 'Instant',
    frame: { style: 'instant', size: 5, aspect: 'fit' },
    geo: '1:1',
    text: [{ t: 'summer, again', font: 'hand', size: 8, y: 0.9, color: '#1c1c1c' }],
  },
  { id: 'contact', name: 'Contact', frame: { style: 'film', size: 2, aspect: 'fit', date: false }, text: [] },
  {
    id: 'postcard',
    name: 'Postcard',
    frame: { style: 'white', size: 4, aspect: 'fit' },
    text: [
      { t: 'Greetings from', font: 'hand', size: 7, x: 0.08, y: 0.13, align: 'left', color: '#ffffff' },
      { t: 'SOMEWHERE', font: 'wide', size: 13, x: 0.08, y: 0.25, align: 'left', color: '#ffffff', ls: 0.02 },
    ],
  },
  {
    id: 'gallery',
    name: 'Gallery',
    frame: { style: 'gallery', size: 6, aspect: 'fit' },
    text: [{ t: 'Untitled (morning), 2026', font: 'sans', size: 2.6, y: 0.935, color: '#3a3a3a', ls: 0.04 }],
  },
  {
    id: 'zine',
    name: 'Zine',
    frame: { style: 'black', size: 2.5, aspect: '4:5' },
    text: [
      { t: 'VOL. 03', font: 'mono', size: 3.4, x: 0.06, y: 0.045, align: 'left', color: '#f1e4c8', ls: 0.1 },
      { t: 'night walks', font: 'serif', size: 6, x: 0.94, y: 0.955, align: 'right', color: '#f1e4c8' },
    ],
  },
  { id: 'dateback', name: 'Date back', frame: { style: 'none', aspect: 'fit', date: true }, text: [] },
  {
    id: 'story',
    name: 'Story card',
    frame: { style: 'color', color: '#e9dcc6', size: 5, aspect: '9:16' },
    text: [
      { t: 'a little update', font: 'serif', size: 6.5, y: 0.1, color: '#2a2420' },
      { t: '@yourname', font: 'sans', size: 2.8, y: 0.93, color: '#2a2420', ls: 0.14 },
    ],
  },
];
export function applyTemplate(T) {
  state.P.frame = Object.assign(JSON.parse(JSON.stringify(DEF.frame)), T.frame);
  state.P.text = T.text.map(t => Object.assign({ x: 0.5, align: 'center', ls: 0, up: false }, t));
  if (T.geo && S.cur) {
    state.P.geo.aspect = T.geo;
    S.cropManual = false;
    state.P.geo.crop = fitCrop(S.cur, state.P.geo, maxCrop(S.cur, state.P.geo));
    invalidate(0);
  }
  S.textSel = state.P.text.length ? 0 : -1;
  syncAll();
  invalidate(2);
  commit('Template: ' + T.name);
  hooks.shimmer();
}
export function refreshTemplateTiles() {
  // the template tiles show the photo you are on
  document.querySelectorAll('canvas[data-tpl]').forEach((/** @type {HTMLCanvasElement} */ c) => {
    const T = TPL.find(t => t.id === c.dataset.tpl);
    if (T) c.replaceWith(templateTile(T));
  });
}
function templateTile(T) {
  // a small drawing of the template, with lines for its type
  const cv = el('canvas');
  cv.width = 112;
  cv.height = 112;
  const x = ctx2d(cv);
  const F = Object.assign({}, DEF.frame, T.frame),
    pw = T.geo === '4:5' ? 48 : 60,
    phh = T.geo === '1:1' || T.geo === '4:5' ? 60 : 40,
    L = frameLayout(pw, phh, F) || { W: pw, H: phh, x: 0, y: 0, w: pw, h: phh, r: 0, or: 0 };
  const k = Math.min(96 / L.W, 96 / L.H),
    ox = (112 - L.W * k) / 2,
    oy = (112 - L.H * k) / 2,
    ph = [ox + L.x * k, oy + L.y * k, pw * k, phh * k];
  if (!frameLayout(pw, phh, F)) {
    ph[0] = ox;
    ph[1] = oy;
  }
  cv.dataset.tpl = T.id;
  const th = S.cur && S.cur.thumb && S.cur.thumb.width > 1 ? S.cur.thumb : null;
  x.save();
  x.beginPath();
  rrect(x, ph[0], ph[1], ph[2], ph[3], L.r * k);
  x.clip();
  if (th) {
    const s = Math.max(ph[2] / th.width, ph[3] / th.height),
      dw = th.width * s,
      dh = th.height * s;
    x.drawImage(th, ph[0] + (ph[2] - dw) / 2, ph[1] + (ph[3] - dh) / 2, dw, dh);
  } // your photo, not a stand-in
  else {
    const g = x.createLinearGradient(0, ph[1], 0, ph[1] + ph[3]);
    g.addColorStop(0, '#6b7c93');
    g.addColorStop(0.55, '#c99a6a');
    g.addColorStop(1, '#3b3a36');
    x.fillStyle = g;
    x.fillRect(ph[0], ph[1], ph[2], ph[3]);
  }
  x.restore();
  if (F.style !== 'none') paintFrame(x, [ox, oy, L.W * k, L.H * k], ph, F, L, k, { frameNo: 7 }, false);
  const o = [ox, oy, L.W * k, L.H * k];
  for (const t of T.text) {
    const w = Math.min(o[2] * 0.7, (t.t.length * t.size * 0.055 * o[2]) / 10 + 6),
      hh = Math.max(1.5, (t.size / 100) * Math.min(o[2], o[3]) * 0.6),
      X = o[0] + (t.x == null ? 0.5 : t.x) * o[2],
      Y = o[1] + t.y * o[3];
    x.fillStyle = t.color;
    x.globalAlpha = 0.9;
    const x0 = t.align === 'left' ? X : t.align === 'right' ? X - w : X - w / 2;
    x.fillRect(x0, Y - hh / 2, w, hh);
    x.globalAlpha = 1;
  }
  if (F.date) {
    x.fillStyle = '#ff8a3a';
    x.fillRect(ph[0] + ph[2] * 0.62, ph[1] + ph[3] * 0.84, ph[2] * 0.3, ph[3] * 0.06);
  }
  return cv;
}
// ---- the same frame and text controls as a Pro panel section ------------------------------------------------
export function buildFrameSection() {
  const b = section('frame', 'Frame and text', {
    home: 'r:frame',
    short: 'Frame',
    keys: ['frame', 'text'],
    reset: () => {
      state.P.frame = JSON.parse(JSON.stringify(DEF.frame));
      state.P.text = [];
      S.textSel = -1;
      syncAll();
      invalidate(2);
      commit('Frame reset');
    },
  });
  const row = (label, c) => {
    const r = el('div', 'frow sm');
    r.append(el('span', null, label), c);
    b.appendChild(r);
    return r;
  };
  {
    const tr = el('div', 'srow pro ftiles');
    for (const T of TPL) {
      const bt = el('button', 'ftile tpl');
      bt.type = 'button';
      bt.append(templateTile(T), el('span', null, T.name));
      bt.onclick = () => applyTemplate(T);
      tr.appendChild(bt);
    }
    b.appendChild(sub('Templates'));
    b.appendChild(tr);
  }
  row(
    'Border',
    seg(
      FRAME_STYLES.map(([id, n]) => [id, n]),
      () => state.P.frame.style,
      v => {
        state.P.frame.style = v;
        if (v !== 'none' && state.P.frame.size < 2 && v !== 'film') state.P.frame.size = 5;
        syncAll();
        invalidate(2);
        commit('Frame: ' + v);
      },
    ),
  ).classList.add('wrap');
  row(
    'Format',
    seg(
      FRAME_ASPECTS.map(([id, n]) => [id, n]),
      () => state.P.frame.aspect,
      v => {
        state.P.frame.aspect = v;
        syncAll();
        invalidate(2);
        commit('Format ' + v);
      },
    ),
  );
  b.appendChild(
    slider({
      id: 'frame-size',
      label: 'Width',
      min: 0,
      max: 30,
      step: 0.5,
      dec: 1,
      def: 5,
      get: () => state.P.frame.size,
      set: v => {
        state.P.frame.size = v;
        schedule();
      },
    }),
  );
  const cr = el('div', 'srow pro');
  FRAME_COLORS.forEach(c => {
    const x = el('button', 'sw');
    x.type = 'button';
    x.style.background = c;
    x.setAttribute('aria-label', 'Frame colour ' + c);
    x.onclick = () => {
      state.P.frame.color = c;
      if (state.P.frame.style !== 'color') state.P.frame.style = 'color';
      syncAll();
      schedule();
      commit('Frame colour');
    };
    syncers.push(() => x.classList.toggle('on', state.P.frame.style === 'color' && state.P.frame.color === c));
    cr.appendChild(x);
  });
  row('Colour', cr);
  row(
    'Date stamp',
    seg(
      [
        [false, 'Off'],
        [true, 'On'],
      ],
      () => state.P.frame.date,
      v => {
        state.P.frame.date = v;
        schedule();
        commit(v ? 'Date stamp on' : 'Date stamp off');
      },
    ),
  );
  const list = el('div', 'tlist');
  b.appendChild(list);
  const add = el('button', 'chip');
  add.type = 'button';
  add.id = 'pro-add-text';
  add.append(icon('text'), el('span', null, 'Add text'));
  add.onclick = () => {
    addText();
    renderList();
  };
  const ar = el('div', 'frow sm');
  ar.append(el('span'), add);
  b.appendChild(ar);
  b.appendChild(el('p', 'note', 'Drag text on the photo to place it. Frames and text are part of the recipe and of every export.'));
  function renderList() {
    list.textContent = '';
    state.P.text.forEach((t, i) => {
      const r = el('div', 'trow' + (i === S.textSel ? ' on' : '')),
        inp = el('input', 'tin');
      inp.value = t.t;
      inp.maxLength = 80;
      inp.setAttribute('aria-label', 'Text ' + (i + 1));
      inp.onfocus = () => {
        S.textSel = i;
        schedule();
        list.querySelectorAll('.trow').forEach((q, j) => q.classList.toggle('on', j === i));
      };
      inp.oninput = () => {
        t.t = inp.value;
        schedule();
      };
      inp.onchange = () => commit('Text edited');
      inp.onkeydown = e => {
        e.stopPropagation();
        if (e.key === 'Enter') inp.blur();
      };
      const f = el('select', 'lsel-s');
      TEXT_FONTS.forEach(([id, n]) => {
        const o = el('option', null, n);
        o.value = id;
        f.appendChild(o);
      });
      f.value = t.font;
      f.onchange = () => {
        t.font = f.value;
        schedule();
        commit('Typeface');
      };
      const sz = el('input');
      sz.type = 'number';
      sz.min = 2;
      sz.max = 30;
      sz.step = 0.5;
      sz.value = t.size;
      sz.className = 'tin num';
      sz.style.width = '58px';
      sz.setAttribute('aria-label', 'Text size');
      sz.onchange = () => {
        t.size = clamp(+sz.value || 7, 2, 30);
        schedule();
        commit('Text size');
      };
      const col = el('input');
      col.type = 'color';
      col.value = /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : '#ffffff';
      col.className = 'tcol';
      col.setAttribute('aria-label', 'Text colour');
      col.oninput = () => {
        t.color = col.value;
        schedule();
      };
      col.onchange = () => commit('Text colour');
      const del = ibtn('trash', 'Delete text', () => {
        state.P.text.splice(i, 1);
        S.textSel = state.P.text.length - 1;
        schedule();
        commit('Text removed');
        renderList();
      });
      r.append(inp, f, sz, col, del);
      list.appendChild(r);
    });
  }
  syncers.push(() => {
    if (!list.contains(document.activeElement)) renderList();
  });
}
