// Compare and survey, for culling: the sharpness badges, Claude's eyes and picks, and the two overlays; and the one-at-a-time cull
// (step 4.6). Moved out of vignette.js without changes.

import { $, el, icon, clamp, ctx2d } from '../core/util.js';
import { store, S, state, __last } from '../core/state.js';
import { appEl, DPR, invalidate, schedule, syncAll } from '../app/render.js';
import { libSave, libCanvas, recipeSig, smallCanvas, thumbUrl } from '../app/library.js';
import { decodeOriginal, isSvgFile, isTiffFile, isHeifFile } from '../app/formats.js';
import { isRawFile } from '../app/raw.js';
import { ibtn } from './components.js';
import { trapFocus } from './actions.js';
import { dropTool, setTool, zoomFit } from './masks.js';
import { hideInvite } from './simple.js';
import { LV, libTile, libVisible, renderLibrary } from './library.js';
import { CMD_EXTRA } from './palette.js';
import { toast } from './toast.js';
import { libOriginal } from '../app/folders.js';
import { curP } from '../app/photos.js';
import { claudeJSON, clMsg } from './assist.js';
import { stripList } from './panels.js';
import { hooks } from '../core/hooks.js';
import { AI } from '../core/ai.js';

// ---- compare and survey, for culling ----------------------------------------------------------------------------
// Compare: the select on the left, a candidate on the right, zoom and pan locked together. Survey: up to twelve tiled,
// drop the ones that lose. Both show a measured sharpness badge; Claude's view of eyes and picks is shown as its opinion.
// focus sharpness: the original decoded at 1200 px, Laplacian variance per block; the focus region is the sharpest
// eighth of the frame, so a soft background behind a sharp subject does not count against it
export async function focusSharp(img) {
  if (img._sharp) return img._sharp;
  /** @type {any} a canvas or a bitmap */
  let src = null;
  try {
    const blob = img.lib ? await libOriginal(img) : null;
    if (blob && ((await isSvgFile(blob)) || (await isRawFile(blob)) || (await isTiffFile(blob)) || (await isHeifFile(blob)))) {
      const b = (await decodeOriginal(blob, 1200, { thumb: true })).bmp;
      src = smallCanvas(b, b.width, b.height, Math.min(1200, Math.max(b.width, b.height)));
      if (b.close) b.close();
    } else if (blob) {
      const W = img.origW || img.w,
        H = img.origH || img.h,
        s = Math.min(1, 1200 / Math.max(W, H));
      try {
        src = await createImageBitmap(blob, {
          resizeWidth: Math.max(16, Math.round(W * s)),
          resizeHeight: Math.max(16, Math.round(H * s)),
          resizeQuality: 'high',
          imageOrientation: 'from-image',
        });
      } catch (e) {
        src = await createImageBitmap(blob);
      }
    } else if (img.bitmap) src = img.bitmap;
  } catch (e) {
    src = null;
  }
  if (!src) return { score: 0, box: null };
  let w, h, d;
  try {
    // the bitmap is closed whatever happens below
    const c = smallCanvas(src, src.width, src.height, 1200),
      x = ctx2d(c, { willReadFrequently: true });
    w = c.width;
    h = c.height;
    if (!(w > 0 && h > 0)) return { score: 0, box: null };
    d = x.getImageData(0, 0, w, h).data;
    freeCv(c);
  } finally {
    if (src !== img.bitmap && src.close) src.close();
  }
  const Y = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) Y[i] = (d[i * 4] * 0.2126 + d[i * 4 + 1] * 0.7152 + d[i * 4 + 2] * 0.0722) / 255;
  const B = 8,
    bw = Math.floor(w / B),
    bh = Math.floor(h / B),
    blocks = [];
  for (let by = 0; by < B; by++)
    for (let bx = 0; bx < B; bx++) {
      let s = 0,
        s2 = 0,
        n = 0;
      for (let y = Math.max(1, by * bh); y < Math.min(h - 1, (by + 1) * bh); y++)
        for (let xx = Math.max(1, bx * bw); xx < Math.min(w - 1, (bx + 1) * bw); xx++) {
          const i = y * w + xx,
            l = 4 * Y[i] - Y[i - 1] - Y[i + 1] - Y[i - w] - Y[i + w];
          s += l;
          s2 += l * l;
          n++;
        }
      blocks.push({ v: n ? s2 / n - (s / n) * (s / n) : 0, bx, by });
    }
  blocks.sort((a, b) => b.v - a.v);
  const top = blocks.slice(0, (B * B) / 8),
    score = (top.reduce((a, b) => a + b.v, 0) / top.length) * 1e4;
  const bx = top.reduce((a, b) => a + b.bx, 0) / top.length,
    by = top.reduce((a, b) => a + b.by, 0) / top.length;
  img._sharp = { score, box: [(bx + 0.5) / B, (by + 0.5) / B] };
  return img._sharp;
}
// a burst: the photos shown together. Badges are relative to the sharpest of them
/** @param {any[]} list @param {() => boolean} [on] asked before each photo's original is decoded: null once it says no */
export async function sharpBadges(list, on = () => true) {
  const m = [];
  for (const img of list) {
    if (!on()) return null;
    m.push((await focusSharp(img)).score);
  }
  if (!on()) return null;
  const mx = Math.max(1e-6, ...m),
    best = m.indexOf(mx);
  const out = new Map();
  list.forEach((img, i) => out.set(img, { rel: Math.round(Math.sqrt(m[i] / mx) * 100), raw: m[i], best: i === best && list.length > 1 }));
  __last.sharp = list.map(img => ({ name: img.name, rel: out.get(img).rel, best: out.get(img).best }));
  return out;
}
function sharpBadge(b) {
  const e = el('span', 'cbadge' + (b.best ? ' best' : b.rel < 70 ? ' soft' : ''), b.best ? 'Sharpest' : 'Sharp ' + b.rel);
  e.title = 'Measured focus sharpness, relative to the sharpest photo here';
  return e;
}
// rendered preview of a library photo through its own recipe
const cmpRender = (img, long) => (img === S.cur ? libCanvas(img, state.P, long) : hooks.withPhoto(img, (img, P) => libCanvas(img, P, long, true)));
// a canvas of 1600 px holds 7 MB or so: given back now, not whenever the collector comes by
const freeCv = cv => {
  if (cv) cv.width = cv.height = 0;
};
// Claude: closed eyes and picks, from one contact sheet
/** @param {any[]} list @param {() => boolean} [on] asked before each photo is rendered and before anything is sent: null once it says no */
export async function claudeCull(list, on = () => true) {
  const items = [];
  let sheet;
  try {
    for (const img of list) {
      if (!on()) return null;
      items.push({ img, p: curP(img), after: await cmpRender(img, 300) }); // p: for one that cannot be loaded, its small copy is drawn
    }
    if (!on()) return null;
    sheet = await hooks.setSheet(items);
  } finally {
    for (const o of items) freeCv(o.after);
  }
  const r = await claudeJSON(
    'The contact sheet shows ' +
      list.length +
      ' photos from one shoot, numbered 1 to ' +
      list.length +
      '. For each: are the eyes of the main person closed or half closed (mid-blink)? And which are the keepers a photo editor would pick? ' +
      'Reply with only JSON: [{"n": 1, "eyes": "open" | "closed" | "none", "pick": true | false, "note": "at most 8 words"}], one entry per photo. Use "none" when no face is visible.',
    { images: [sheet] },
  );
  const out = new Map();
  if (!Array.isArray(r)) throw { code: 'invalid_json' };
  for (const e of r) {
    const k = Math.round(Number(e && e.n));
    if (!(k >= 1 && k <= list.length)) continue;
    out.set(list[k - 1], {
      eyes: ['open', 'closed', 'none'].includes(e.eyes) ? e.eyes : 'none',
      pick: e.pick === true,
      note: typeof e.note === 'string' ? e.note.replace(/\s+/g, ' ').trim().slice(0, 60) : '',
    });
  }
  __last.claudeCull = list.map(img => Object.assign({ name: img.name }, out.get(img) || {}));
  return out;
}
function claudeBadges(host, o) {
  if (!o) return;
  if (o.eyes === 'closed') host.appendChild(Object.assign(el('span', 'cbadge cl warn', 'Eyes closed?'), { title: AI() + '’s opinion' }));
  if (o.pick) host.appendChild(Object.assign(el('span', 'cbadge cl pick', AI() + '’s pick'), { title: AI() + '’s opinion' }));
}
// ---- the overlay shared by both views ------------------------------------------------------------------------------
state.CV = null;
/** @type {(() => void) | null} */
let cmpUntrap = null;
function cmpShell(title) {
  closeCmp();
  const back = document.activeElement; // read before the page goes inert: closing puts the focus back here
  const v = el('div', 'cmpv'),
    bar = el('div', 'cmp-bar'),
    body = el('div', 'cmp-body'),
    foot = el('div', 'cmp-foot');
  v.id = 'cmpv';
  v.setAttribute('role', 'dialog');
  v.setAttribute('aria-modal', 'true');
  v.setAttribute('aria-label', title);
  bar.append(el('b', null, title), el('span', 'cmp-hint'));
  const x = ibtn('x', 'Close  Esc', closeCmp);
  x.classList.add('cmp-x');
  bar.appendChild(x);
  v.append(bar, body, foot);
  appEl.appendChild(v);
  cmpUntrap = trapFocus(v);
  x.focus();
  return { v, bar, body, foot, hint: bar.querySelector('.cmp-hint'), back };
}
export function closeCmp() {
  if (cmpUntrap) cmpUntrap();
  cmpUntrap = null;
  if (!state.CV) {
    const o = $('#cmpv');
    if (o) o.remove();
    return;
  }
  state.CV.v.remove();
  if (state.CV.ro) state.CV.ro.disconnect();
  window.removeEventListener('keydown', state.CV.key, true);
  if (state.CV.free) state.CV.free();
  let back = state.CV.back;
  state.CV = null;
  if (libVisible()) renderLibrary();
  if (back && !back.isConnected && back.id) back = document.getElementById(back.id); // the selection bar's button, made anew
  if (back && back.focus) back.focus();
}
function flagOf(img, f) {
  if (img.lib.gone) {
    toast(img.name + ' is no longer in the library');
    return;
  }
  img.lib.flag = img.lib.flag === f ? 0 : f;
  libSave(img);
  libTile(img);
  toast(img.name + ': ' + (img.lib.flag === 1 ? 'picked' : img.lib.flag === -1 ? 'rejected' : 'flag cleared'));
}
// ---- compare -------------------------------------------------------------------------------------------------------
export async function openCompare(list) {
  list = list.filter(i => i.lib);
  if (list.length < 2) {
    toast('Select two or more photos to compare');
    return;
  }
  const sh = cmpShell('Compare'),
    st = {
      list,
      sel: list[0],
      cand: list[1],
      z: 1,
      c: [0.5, 0.5],
      badges: /** @type {Map<any, any> | null} */ (null),
      claude: /** @type {Map<any, any> | null} */ (null),
    };
  state.CV = Object.assign(sh, { kind: 'compare', st });
  sh.v.classList.add('compare');
  sh.hint.textContent = '← →  next candidate  ·  ↑  make it the select  ·  P / X  pick or reject the select  ·  Z  zoom';
  const pane = role => {
    const p = el('div', 'cmp-pane ' + role),
      cv = el('canvas'),
      lab = el('div', 'cmp-lab'),
      bad = el('div', 'cmp-badges');
    p.append(cv, lab, bad);
    sh.body.appendChild(p);
    return { p, cv, lab, bad };
  };
  const A = pane('sel'),
    B = pane('cand');
  const swap = el('button', 'btn', 'Swap'),
    next = el('button', 'btn', 'Next candidate'),
    pick = el('button', 'btn pri', 'Pick the select'),
    ask = el('button', 'btn', 'Ask ' + AI() + ': eyes and picks'),
    zb = el('button', 'btn', 'Zoom');
  [swap, next, pick, ask, zb].forEach(b => {
    b.type = 'button';
  });
  swap.id = 'cmp-swap';
  next.id = 'cmp-next';
  pick.id = 'cmp-pick';
  ask.id = 'cmp-claude';
  zb.id = 'cmp-zoom';
  ask.hidden = !S.sample;
  const say = el('span', 'msg');
  sh.foot.append(say, zb, ask, swap, next, pick);
  /** @type {Map<any, { sig: string, cv: HTMLCanvasElement | null }>} the previews on screen, and the last ones shown beside them */
  const srcs = new Map();
  const cvOf = img => srcs.get(img)?.cv;
  const open = () => state.CV === sh;
  const draw = () => {
    for (const [P_, img] of [
      [A, st.sel],
      [B, st.cand],
    ]) {
      const cv = P_.cv,
        r = P_.p.getBoundingClientRect(),
        dpr = DPR(),
        W = Math.max(8, Math.round(r.width * dpr)),
        H = Math.max(8, Math.round(r.height * dpr));
      if (cv.width !== W || cv.height !== H) {
        cv.width = W;
        cv.height = H;
      }
      const x = ctx2d(cv);
      x.fillStyle = '#0b0b0b';
      x.fillRect(0, 0, W, H);
      const s = cvOf(img);
      if (!s) continue;
      const fit = Math.min(W / s.width, H / s.height) * 0.96,
        k = fit * st.z,
        dw = s.width * k,
        dh = s.height * k;
      const ox = st.z === 1 ? (W - dw) / 2 : W / 2 - st.c[0] * dw,
        oy = st.z === 1 ? (H - dh) / 2 : H / 2 - st.c[1] * dh;
      x.imageSmoothingQuality = 'high';
      x.drawImage(s, ox, oy, dw, dh);
    }
  };
  const labels = () => {
    for (const [P_, img, role] of [
      [A, st.sel, 'Select'],
      [B, st.cand, 'Candidate'],
    ]) {
      P_.lab.textContent = '';
      P_.lab.append(
        el('b', null, role),
        el(
          'span',
          null,
          img.name + (img.lib.gone ? '  ·  no longer in the library' : img.lib.flag === 1 ? '  ·  picked' : img.lib.flag === -1 ? '  ·  rejected' : ''),
        ),
      );
      P_.bad.textContent = '';
      if (st.badges && st.badges.get(img)) P_.bad.appendChild(sharpBadge(st.badges.get(img)));
      claudeBadges(P_.bad, st.claude && st.claude.get(img));
    }
    __last.compare = { sel: st.sel.name, cand: st.cand.name, z: st.z, c: st.c.slice() };
  };
  const others = () => st.list.filter(i => i !== st.sel);
  // the select, the candidate, and the candidates an arrow key away
  const near = () => {
    const o = others(),
      i = o.indexOf(st.cand);
    return new Set([st.sel, st.cand, o[(i + 1) % o.length], o[(i - 1 + o.length) % o.length]]);
  };
  // one preview at a time, always of what is on screen by then: an arrow key held down does not render every photo it passes
  const render = async () => {
    for (;;) {
      const img = [st.sel, st.cand].find(i => srcs.get(i)?.sig !== recipeSig(curP(i)));
      if (!img) return;
      const sig = recipeSig(curP(img)),
        cv = await cmpRender(img, 1600).catch(e => {
          console.warn('compare', e);
          return null;
        });
      if (!open()) return freeCv(cv); // closed meanwhile
      freeCv(cvOf(img));
      srcs.set(img, { sig, cv }); // also without a picture, or it would be tried for ever
      const keep = near();
      for (const [i, s] of srcs)
        if (!keep.has(i)) {
          freeCv(s.cv);
          srcs.delete(i);
        }
      draw();
    }
  };
  /** @type {Promise<void> | null} */
  let rendering = null;
  const load = () => {
    labels();
    draw();
    return (rendering =
      rendering ||
      render().finally(() => {
        rendering = null;
      }));
  };
  sh.free = () => {
    for (const s of srcs.values()) freeCv(s.cv);
    srcs.clear();
  };
  const step = d => {
    const o = others(),
      i = o.indexOf(st.cand);
    st.cand = o[(i + d + o.length) % o.length];
    load();
  };
  const doSwap = () => {
    const t = st.sel;
    st.sel = st.cand;
    st.cand = t;
    load();
  };
  const zoomTo = (z, at) => {
    if (at) st.c = at;
    st.z = z;
    zb.textContent = z === 1 ? 'Zoom' : 'Fit';
    draw();
    labels();
  };
  swap.onclick = doSwap;
  next.onclick = () => step(1);
  pick.onclick = () => {
    flagOf(st.sel, 1);
    labels();
  };
  zb.onclick = () => zoomTo(st.z === 1 ? 3 : 1, st.z === 1 ? (st.badges && st.badges.get(st.sel) && st.sel._sharp.box) || [0.5, 0.5] : null);
  // drag in either pane pans both; the wheel zooms both about the pointer
  for (const P_ of [A, B]) {
    /** @type {{ x: number, y: number, c: number[] } | null} */
    let dr = null;
    P_.p.addEventListener('pointerdown', e => {
      if (st.z === 1) return;
      dr = { x: e.clientX, y: e.clientY, c: st.c.slice() };
      P_.p.setPointerCapture(e.pointerId);
    });
    P_.p.addEventListener('pointermove', e => {
      if (!dr) return;
      const s = cvOf(P_ === A ? st.sel : st.cand);
      if (!s) return;
      const r = P_.p.getBoundingClientRect(),
        k = Math.min(r.width / s.width, r.height / s.height) * 0.96 * st.z;
      st.c = [clamp(dr.c[0] - (e.clientX - dr.x) / (s.width * k), 0, 1), clamp(dr.c[1] - (e.clientY - dr.y) / (s.height * k), 0, 1)];
      draw();
    });
    P_.p.addEventListener('pointerup', () => {
      if (dr) labels();
      dr = null;
    });
    P_.p.addEventListener('dblclick', e => {
      const s = cvOf(P_ === A ? st.sel : st.cand);
      if (!s) return;
      const r = P_.p.getBoundingClientRect(),
        k = Math.min(r.width / s.width, r.height / s.height) * 0.96,
        dw = s.width * k,
        dh = s.height * k;
      zoomTo(st.z === 1 ? 3 : 1, [clamp((e.clientX - r.left - (r.width - dw) / 2) / dw, 0, 1), clamp((e.clientY - r.top - (r.height - dh) / 2) / dh, 0, 1)]);
    });
    P_.p.addEventListener(
      'wheel',
      e => {
        e.preventDefault();
        zoomTo(clamp(Math.round(st.z * (e.deltaY < 0 ? 1.25 : 0.8) * 100) / 100, 1, 8));
      },
      { passive: false },
    );
  }
  ask.onclick = async () => {
    ask.disabled = true;
    say.textContent = 'Sending one small contact sheet to ' + AI() + '…';
    try {
      const said = await claudeCull(st.list, open);
      if (!said || !open()) return; // closed: nothing more is rendered or sent
      st.claude = said;
      say.textContent = 'Badges marked ' + AI() + ' are ' + AI() + '’s opinion, not a measurement.';
      labels();
    } catch (e) {
      say.textContent = clMsg(e);
    }
    ask.disabled = false;
  };
  state.CV.key = e => {
    if (!state.CV || state.CV.kind !== 'compare' || document.querySelector('.dlg,#pal')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return; // the browser's: Ctrl + P, Alt + ←
    const k = e.key;
    const map = {
      ArrowRight: () => step(1),
      ArrowLeft: () => step(-1),
      ArrowUp: doSwap,
      ArrowDown: doSwap,
      p: () => {
        flagOf(st.sel, 1);
        labels();
      },
      x: () => {
        flagOf(st.sel, -1);
        labels();
      },
      z: () => zb.onclick(),
      Escape: closeCmp,
    };
    const f = map[k.length === 1 ? k.toLowerCase() : k];
    if (f) {
      e.preventDefault();
      e.stopImmediatePropagation();
      f();
    }
  };
  window.addEventListener('keydown', state.CV.key, true);
  state.CV.draw = draw;
  state.CV.st = st;
  state.CV.zoomTo = zoomTo;
  state.CV.swap = doSwap;
  state.CV.step = step;
  state.CV.srcs = srcs;
  sh.ro = new ResizeObserver(() => open() && draw());
  sh.ro.observe(sh.body);
  await load();
  const badges = await sharpBadges(st.list, open);
  if (!badges) return; // closed
  st.badges = badges;
  labels();
}
// ---- survey ---------------------------------------------------------------------------------------------------------
/** whether Enter on this target is the control's own (a button, a link, a field), not "compare the last two" @param {EventTarget | null} t */
function ownsEnter(t) {
  return t instanceof Element && !!t.closest('button,a,input,select,textarea,summary,[role="button"]');
}
export async function openSurvey(list) {
  list = list.filter(i => i.lib).slice(0, 12);
  if (list.length < 2) {
    toast('Select two or more photos to survey');
    return;
  }
  const sh = cmpShell('Survey'),
    st = { list: list.slice(), badges: /** @type {Map<any, any> | null} */ (null), claude: /** @type {Map<any, any> | null} */ (null) };
  state.CV = Object.assign(sh, { kind: 'survey', st });
  sh.v.classList.add('survey');
  sh.hint.textContent = 'Drop the ones that lose: × or Delete on a focused photo  ·  P pick  ·  Enter compare the last two';
  const say = el('span', 'msg'),
    ask = el('button', 'btn', 'Ask ' + AI() + ': eyes and picks'),
    pickAll = el('button', 'btn pri', 'Pick the remaining');
  ask.type = pickAll.type = 'button';
  ask.id = 'srv-claude';
  pickAll.id = 'srv-pick';
  ask.hidden = !S.sample;
  sh.foot.append(say, ask, pickAll);
  const tiles = new Map();
  const grid = () => {
    // the column count that makes the tiles largest
    const r = sh.body.getBoundingClientRect(),
      n = st.list.length,
      ar = st.list.reduce((a, i) => a + (i.origW || i.w) / (i.origH || i.h), 0) / n;
    let best = 1,
      bs = 0;
    for (let c = 1; c <= n; c++) {
      const rows = Math.ceil(n / c),
        w = r.width / c,
        h = r.height / rows - 30,
        s = Math.min(w, h * ar);
      if (s > bs) {
        bs = s;
        best = c;
      }
    }
    sh.body.style.gridTemplateColumns = 'repeat(' + best + ', minmax(0, 1fr))';
    sh.body.style.gridTemplateRows = 'repeat(' + Math.ceil(n / best) + ', minmax(0, 1fr))';
  };
  const drop = img => {
    const i = st.list.indexOf(img);
    if (i < 0 || st.list.length <= 1) return;
    st.list.splice(i, 1);
    const t = tiles.get(img);
    tiles.delete(img);
    // focus in the dropped tile (its button, or its × pressed with the keyboard) moves on to the next photo, not to the page
    if (t.contains(document.activeElement)) {
      const n = st.list[Math.min(i, st.list.length - 1)];
      /** @type {HTMLElement | null | undefined} */ (tiles.get(n)?.querySelector('.srv-stop'))?.focus();
    }
    t.classList.add('gone');
    setTimeout(
      () => {
        t.remove();
        grid();
      },
      state.reduceMotion ? 0 : 180,
    );
    __last.survey = st.list.map(i => i.name);
    say.textContent = st.list.length + ' left';
    if (st.list.length >= 2) refreshBadges();
  };
  const badgeOf = img => {
    const t = tiles.get(img);
    if (!t) return;
    const b = t.querySelector('.cmp-badges');
    b.textContent = '';
    if (st.badges && st.badges.get(img)) b.appendChild(sharpBadge(st.badges.get(img)));
    claudeBadges(b, st.claude && st.claude.get(img));
  };
  const open = () => state.CV === sh;
  let pass = 0;
  const refreshBadges = async () => {
    const mine = ++pass, // a photo dropped meanwhile starts another pass
      badges = await sharpBadges(st.list.slice(), () => open() && mine === pass);
    if (!badges) return;
    st.badges = badges;
    st.list.forEach(badgeOf);
  };
  for (const img of st.list) {
    const t = el('div', 'srv-t'),
      fr = el('div', 'srv-fr'),
      im = el('img'),
      bad = el('div', 'cmp-badges'),
      x = ibtn('x', 'Drop ' + img.name, () => drop(img));
    // a group, not a button, so the × button is not nested in another control. The keyboard stop is the photo itself, an
    // image rather than a button: it has no click, and Delete, P and Enter are the survey's keys for the focused photo
    t.setAttribute('role', 'group');
    t.setAttribute('aria-label', img.name);
    const stop = el('div', 'srv-stop');
    stop.tabIndex = 0;
    stop.setAttribute('role', 'img');
    stop.setAttribute('aria-label', img.name);
    stop.setAttribute('aria-keyshortcuts', 'Delete P Enter');
    im.alt = ''; // the stop carries the name
    const u = thumbUrl(img);
    if (u) im.src = u;
    x.classList.add('srv-x');
    const cap = el('div', 'srv-cap');
    cap.append(el('span', 'srv-nm', img.name), bad);
    fr.append(im);
    t.append(fr, cap, stop, x);
    sh.body.appendChild(t);
    tiles.set(img, t);
    t.onkeydown = e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        drop(img);
      } else if (e.key === 'p' || e.key === 'P') {
        e.stopPropagation();
        flagOf(img, 1);
      }
    };
  }
  grid();
  sh.ro = new ResizeObserver(() => open() && grid());
  sh.ro.observe(sh.body);
  // sharper previews replace the thumbnails as they render
  (async () => {
    for (const img of st.list.slice()) {
      if (!open()) return;
      if (!tiles.has(img)) continue; // dropped
      const cv = await cmpRender(img, 900).catch(e => console.warn('survey', e));
      if (cv && open() && tiles.has(img)) tiles.get(img).querySelector('img').src = cv.toDataURL('image/jpeg', 0.88);
      freeCv(cv);
    }
  })();
  ask.onclick = async () => {
    ask.disabled = true;
    say.textContent = 'Sending one small contact sheet to ' + AI() + '…';
    try {
      const said = await claudeCull(st.list, open);
      if (!said || !open()) return; // closed: nothing more is rendered or sent
      st.claude = said;
      say.textContent = 'Badges marked ' + AI() + ' are ' + AI() + '’s opinion, not a measurement.';
      st.list.forEach(badgeOf);
    } catch (e) {
      say.textContent = clMsg(e);
    }
    ask.disabled = false;
  };
  pickAll.onclick = () => {
    const now = st.list.filter(i => !i.lib.gone);
    for (const img of now) {
      img.lib.flag = 1;
      libSave(img);
      libTile(img);
    }
    toast('Picked ' + now.length);
    closeCmp();
  };
  state.CV.key = e => {
    if (!state.CV || state.CV.kind !== 'survey' || document.querySelector('.dlg,#pal')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeCmp();
    } else if (e.key === 'Enter' && st.list.length >= 2 && !ownsEnter(e.target)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const l = st.list.slice(-2);
      openCompare(l);
    }
  };
  window.addEventListener('keydown', state.CV.key, true);
  state.CV.drop = drop;
  __last.survey = st.list.map(i => i.name);
  await refreshBadges();
}
// ---- cull: one photo at a time, full size, rate and flag from the keyboard, optionally move on by itself --
S.cullAdvance = store.get('cullAdvance', true);
export function setCull(on) {
  if (on && !S.cur) return;
  appEl.classList.toggle('cull', !!on);
  S.cull = !!on;
  const h = $('#cullhud');
  h.hidden = !on;
  if (on) {
    setTool('view');
    zoomFit();
    hideInvite(true);
  } else dropTool();
  syncAll(); // the tool may not have changed, and Undo's button says what it takes back here
  const b = $('#b-cull');
  if (b) b.classList.toggle('on', !!on);
  syncCullBadge();
  invalidate(2);
  requestAnimationFrame(() => {
    invalidate(0);
    schedule();
  });
}
export function syncCullBadge() {
  const h = $('#cullhud');
  if (!h || h.hidden || !S.cur) return;
  h.textContent = '';
  const L = stripList(),
    i = L.indexOf(S.cur),
    m = S.cur.lib || null;
  const nm = el('b', null, S.cur.name),
    pos = el('span', 'num', i + 1 + ' / ' + L.length);
  // only a photo in the library has somewhere to keep a rating
  const stars = el('span', 'cstars');
  for (let k = 1; m && k <= 5; k++) {
    const st = el('button', 'cst' + (m && m.rating >= k ? ' on' : ''));
    st.type = 'button';
    st.setAttribute('aria-label', k + ' stars');
    st.appendChild(icon('star'));
    st.onclick = () => {
      if (S.cur && S.cur.lib)
        hooks.rateCur(mm => {
          mm.rating = mm.rating === k ? 0 : k;
        }, String(k));
    };
    stars.appendChild(st);
  }
  const fl = el(
    'span',
    'cflag' + (m && m.flag === 1 ? ' pick' : m && m.flag === -1 ? ' rej' : ''),
    m
      ? m.flag === 1
        ? 'Pick'
        : m.flag === -1
          ? 'Rejected'
          : 'Unflagged'
      : S.cur.kind === 'user'
        ? 'Not in the library, so it can’t be rated'
        : 'Sample photos can’t be rated',
  );
  const adv = el('button', 'chip' + (S.cullAdvance ? ' on' : ''));
  adv.type = 'button';
  adv.id = 'cull-adv';
  adv.textContent = 'Auto-advance ' + (S.cullAdvance ? 'on' : 'off');
  adv.title = 'Move to the next photo after you rate or flag one  N';
  adv.onclick = () => {
    S.cullAdvance = !S.cullAdvance;
    store.set('cullAdvance', S.cullAdvance);
    syncCullBadge();
  };
  const x = el('button', 'chip', 'Done');
  x.type = 'button';
  x.id = 'cull-done';
  x.onclick = () => setCull(false);
  const rate = m ? '0\u20135 stars  \u00b7  P pick  \u00b7  X reject  \u00b7  U clear  \u00b7  ' : '',
    keys = el('span', 'ckeys', '\u2190 \u2192 move  \u00b7  ' + rate + 'Z zoom');
  h.append(nm, pos, ...(m ? [stars] : []), fl, el('span', 'sp'), keys, adv, x);
}
export function cullFlash(txt) {
  let f = $('#cullflash');
  if (!f) {
    f = el('div');
    f.id = 'cullflash';
    $('#view').appendChild(f);
  }
  f.textContent = txt;
  f.classList.remove('go');
  void f.offsetWidth;
  f.classList.add('go');
}

CMD_EXTRA.push(() => {
  const sel = libVisible() && LV.selecting && LV.sel.size >= 2;
  return sel
    ? [
        { g: 'Library', name: 'Compare selected', keys: '', run: () => openCompare([...LV.sel]) },
        { g: 'Library', name: 'Survey selected', keys: '', run: () => openSurvey([...LV.sel]) },
      ]
    : [];
});
