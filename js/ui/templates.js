// Templates for posting: a story of 2 to 4 photos, and a panorama carousel (one wide photo cut into 3 to 10 slides
// that line up when swiped). Everything is rendered through the full pipeline, then laid out here.
// Moved out of vignette.js without changes.
import { clamp, el, ctx2d } from '../core/util.js';
import { S, state, __last, dlgBox } from '../core/state.js';
import { outSize } from '../core/model.js';
import { E } from '../app/gl.js';
import { floatReady } from '../app/render.js';
import { canvasBlob, safeBase, savedMeta } from '../app/export.js';
import { withExif } from '../app/export-data.js';
import { sendZips } from '../app/zip.js';
import { seg, ibtn } from './components.js';
import { rrect, loadFonts } from './frames.js';
import { APP_SLUG } from '../core/constants.js';
import { toast } from './toast.js';
import { hooks } from '../core/hooks.js';

const STORY = { W: 1080, H: 1920 };
const STORY_PAPERS = [
  ['#f4f1ea', 'Paper'],
  ['#0d0d0d', 'Black'],
  ['#ffffff', 'White'],
  ['#d9cfc0', 'Sand'],
];
// cells in a 1080x1920 frame for n photos, with a margin m and gap g
function storyCells(n, style, m, g) {
  const W = STORY.W,
    H = STORY.H,
    iw = W - 2 * m,
    ih = H - 2 * m;
  if (style === 'film') {
    const ch = (ih - g * (n - 1)) / n;
    return Array.from({ length: n }, (_, i) => [m, m + i * (ch + g), iw, ch]);
  }
  if (n === 2) {
    const ch = (ih - g) / 2;
    return [
      [m, m, iw, ch],
      [m, m + ch + g, iw, ch],
    ];
  }
  if (n === 3) {
    const top = ih * 0.56,
      bh = ih - top - g,
      bw = (iw - g) / 2;
    return [
      [m, m, iw, top],
      [m, m + top + g, bw, bh],
      [m + bw + g, m + top + g, bw, bh],
    ];
  }
  const cw = (iw - g) / 2,
    ch = (ih - g) / 2;
  return [
    [m, m, cw, ch],
    [m + cw + g, m, cw, ch],
    [m, m + ch + g, cw, ch],
    [m + cw + g, m + ch + g, cw, ch],
  ];
}
function drawCover(x, img, cx, cy, cw, ch, r) {
  const s = Math.max(cw / img.width, ch / img.height),
    w = img.width * s,
    h = img.height * s;
  x.save();
  x.beginPath();
  rrect(x, cx, cy, cw, ch, r || 0);
  x.clip();
  x.drawImage(img, cx + (cw - w) / 2, cy + (ch - h) / 2, w, h);
  x.restore();
}
async function renderPhotoCanvas(img, long) {
  return hooks.withPhoto(img, async (img, P) => {
    await floatReady(img);
    const [ow, oh] = outSize(img, P.geo),
      full = Math.max(ow, oh),
      l = Math.min(long, full),
      s = l / full;
    return hooks.renderCanvas(P, Math.max(8, Math.round(ow * s)), Math.max(8, Math.round(oh * s)), s, 1, img);
  });
}
async function composeStory(canvases, o) {
  const cv = document.createElement('canvas');
  cv.width = STORY.W;
  cv.height = STORY.H;
  const x = ctx2d(cv);
  x.fillStyle = o.paper;
  x.fillRect(0, 0, cv.width, cv.height);
  const cells = storyCells(canvases.length, o.style, o.margin, o.gap);
  cells.forEach((c, i) => drawCover(x, canvases[i], c[0], c[1], c[2], c[3], o.round ? 18 : 0));
  if (o.caption) {
    await loadFonts({ text: [{ font: 'serif' }] });
    x.fillStyle = o.paper === '#0d0d0d' ? '#efefef' : '#1d1d1d';
    x.font = 'italic 46px "Playfair Display", Georgia, serif';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText(o.caption.slice(0, 60), STORY.W / 2, STORY.H - o.margin / 2);
  }
  return cv;
}
function storyPool() {
  // your photos first, newest library photos next; the sample only if there is nothing else
  const pool = [];
  const add = i => {
    if (i && i.kind === 'user' && pool.indexOf(i) < 0) pool.push(i);
  };
  add(S.cur);
  S.imgs.forEach(add);
  S.lib
    .slice()
    .sort((a, b) => ((b.lib && b.lib.added) || 0) - ((a.lib && a.lib.added) || 0))
    .forEach(add);
  if (pool.length < 2)
    S.imgs
      .filter(i => i.kind === 'sample' || i.kind === 'demo')
      .forEach(i => {
        if (pool.indexOf(i) < 0) pool.push(i);
      });
  return pool;
}
export async function openStory(preset) {
  const pool = storyPool();
  let chosen = (preset && preset.length ? preset : pool).slice(0, 4);
  if (chosen.length < 2) chosen = pool.slice(0, Math.min(4, pool.length));
  if (chosen.length < 2) {
    toast('A story needs at least two photos. Open or import another.');
    return;
  }
  const o = { style: 'grid', paper: STORY_PAPERS[0][0], margin: 64, gap: 24, round: false, caption: '' };
  const b = el('div', 'story'),
    prev = el('canvas');
  prev.id = 'story-prev';
  prev.width = 270;
  prev.height = 480;
  const side = el('div', 'story-side'),
    pick = el('div', 'story-pick'),
    msg = el('span', 'msg');
  const row = (label, c) => {
    const r = el('div', 'frow sm');
    r.append(el('span', null, label), c);
    side.appendChild(r);
    return r;
  };
  side.appendChild(el('p', 'note', 'Tap photos to choose 2 to 4. They are laid out on a 1080 × 1920 story.'));
  side.appendChild(pick);
  const refs = new Map(); // the photos' buttons
  pool.slice(0, 16).forEach(img => {
    const t = el('button', 'lref' + (chosen.indexOf(img) >= 0 ? ' on' : ''));
    t.type = 'button';
    t.title = img.name;
    const c = el('canvas');
    c.width = 84;
    c.height = 60;
    const src = img.thumb && img.thumb.width ? img.thumb : null;
    if (src) drawCover(ctx2d(c), src, 0, 0, 84, 60);
    else if (img.lib && (img.lib.thumb || img.lib.thumb0))
      createImageBitmap(img.lib.thumb || img.lib.thumb0).then(
        bm => drawCover(ctx2d(c), bm, 0, 0, 84, 60),
        () => {},
      );
    t.appendChild(c);
    t.onclick = () => {
      const k = chosen.indexOf(img);
      if (k >= 0) {
        if (chosen.length > 2) chosen.splice(k, 1);
      } else if (chosen.length < 4) chosen.push(img);
      else {
        chosen.shift();
        chosen.push(img);
      }
      pick.querySelectorAll('.lref').forEach((q, j) => q.classList.toggle('on', chosen.indexOf(pool[j]) >= 0));
      redraw();
    };
    refs.set(img, t);
    pick.appendChild(t);
  });
  row(
    'Layout',
    seg(
      [
        ['grid', 'Grid'],
        ['film', 'Strip'],
      ],
      () => o.style,
      v => {
        o.style = v;
        redraw();
      },
    ),
  );
  const pp = el('div', 'srow pro');
  STORY_PAPERS.forEach(([c, n]) => {
    const s = el('button', 'sw');
    s.type = 'button';
    s.style.background = c;
    s.title = n;
    s.setAttribute('aria-label', 'Paper ' + n);
    s.onclick = () => {
      o.paper = c;
      pp.querySelectorAll('.sw').forEach(q => q.classList.toggle('on', q === s));
      redraw();
    };
    if (c === o.paper) s.classList.add('on');
    pp.appendChild(s);
  });
  row('Paper', pp);
  row(
    'Margin',
    seg(
      [
        [24, 'Thin'],
        [64, 'Gallery'],
        [120, 'Wide'],
      ],
      () => o.margin,
      v => {
        o.margin = v;
        o.gap = Math.round(v * 0.38);
        redraw();
      },
    ),
  );
  row(
    'Corners',
    seg(
      [
        [false, 'Square'],
        [true, 'Rounded'],
      ],
      () => o.round,
      v => {
        o.round = v;
        redraw();
      },
    ),
  );
  const cap = el('input', 'tin');
  cap.placeholder = 'A line under the photos (optional)';
  cap.maxLength = 60;
  cap.oninput = () => {
    o.caption = cap.value;
    redraw();
  };
  cap.onkeydown = e => e.stopPropagation();
  row('Caption', cap);
  b.append(prev, side);
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri', 'Export story');
  go.type = 'button';
  go.id = 'story-go';
  ft.append(msg, go);
  hooks.openDialog('Story', b, ft);
  dlgBox().classList.add('wide2');
  const cache = new Map();
  let seq = 0;
  async function canvasesFor(long) {
    const out = [];
    for (const img of chosen) {
      const k = img.id + ':' + long;
      if (!cache.has(k)) cache.set(k, await renderPhotoCanvas(img, long));
      out.push(cache.get(k));
    }
    return out;
  }
  // photos that have left the library go from the story too, and it says so; false while fewer than two are left
  function enough() {
    const gone = chosen.filter(i => i.lib && i.lib.gone);
    chosen = chosen.filter(i => !gone.includes(i));
    for (const [img, t] of refs)
      if (img.lib && img.lib.gone) {
        t.disabled = true;
        t.classList.remove('on');
      }
    if (gone.length) toast(gone.map(i => i.name).join(', ') + (gone.length === 1 ? ' is' : ' are') + ' no longer in the library', 3200);
    go.disabled = chosen.length < 2;
    if (go.disabled) msg.textContent = 'Choose at least two photos';
    return !go.disabled;
  }
  async function redraw() {
    const my = ++seq;
    if (!enough()) return;
    msg.textContent = 'Laying out…';
    const cs = await canvasesFor(720);
    if (my !== seq) return;
    if (chosen.some(i => i.lib && i.lib.gone)) return redraw();
    if (cs.some(c => !c)) {
      msg.textContent = 'A photo could not be opened';
      return;
    }
    const cv = await composeStory(cs, o);
    const x = ctx2d(prev);
    x.clearRect(0, 0, prev.width, prev.height);
    x.drawImage(cv, 0, 0, prev.width, prev.height);
    msg.textContent = chosen.length + ' photos';
  }
  go.onclick = async () => {
    const n = chosen.length;
    if (!enough()) return;
    if (chosen.length < n) return redraw(); // shown again without them before it is exported
    go.disabled = true;
    msg.textContent = 'Rendering at full quality…';
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    try {
      const cs = await canvasesFor(1920);
      const cv = await composeStory(cs, o);
      // the saved Author and Copyright; no Camera details, as a story mixes photos
      const blob = await withExif(await canvasBlob(cv, 'image/jpeg', 0.92), null, Object.assign(savedMeta(), { camera: false, w: cv.width, h: cv.height }));
      __last.story = { w: cv.width, h: cv.height, n: chosen.length, size: blob.size };
      msg.textContent = await hooks.deliver(blob, APP_SLUG + '-story.jpg', b);
    } catch (e) {
      console.warn(e);
      msg.textContent = 'Export failed. Try fewer photos.';
    } finally {
      go.disabled = false;
    }
  };
  redraw();
}
// panorama carousel: one photo, cut into N slides of 4:5 (or 1:1) that join seamlessly
function carouselSlices(src, n, aspect) {
  const sh = aspect === '1:1' ? 1080 : 1350,
    sw = 1080,
    W = sw * n,
    s = Math.max(W / src.width, sh / src.height),
    dw = src.width * s,
    dh = src.height * s,
    ox = (W - dw) / 2,
    oy = (sh - dh) / 2,
    out = [];
  for (let i = 0; i < n; i++) {
    const c = document.createElement('canvas');
    c.width = sw;
    c.height = sh;
    const x = ctx2d(c);
    x.imageSmoothingQuality = 'high';
    x.drawImage(src, ox - i * sw, oy, dw, dh);
    out.push(c);
  }
  return out;
}
export async function openCarousel() {
  const img = S.cur; // the slides are of this one, whatever is opened meanwhile
  if (!img) return;
  const [ow, oh] = outSize(img, state.P.geo);
  const o = { n: clamp(Math.round((ow / oh) * 1.25), 3, 10), aspect: '4:5' };
  const b = el('div', 'carousel'),
    strip = el('div', 'car-strip');
  strip.id = 'car-strip';
  const msg = el('span', 'msg'),
    side = el('div');
  const row = (label, c) => {
    const r = el('div', 'frow sm');
    r.append(el('span', null, label), c);
    side.appendChild(r);
    return r;
  };
  const nr = el('div', 'car-n');
  const nv = el('span', 'num');
  const minus = ibtn('minus', 'Fewer slides', () => {
      o.n = Math.max(3, o.n - 1);
      redraw();
    }),
    plus = ibtn('plus', 'More slides', () => {
      o.n = Math.min(10, o.n + 1);
      redraw();
    });
  nr.append(minus, nv, plus);
  row('Slides', nr);
  row(
    'Format',
    seg(
      [
        ['4:5', '4:5 portrait'],
        ['1:1', 'Square'],
      ],
      () => o.aspect,
      v => {
        o.aspect = v;
        redraw();
      },
    ),
  );
  side.appendChild(el('p', 'note', 'Swiping through the slides pans across the whole picture. Exported as a zip of numbered 1080 px JPEGs.'));
  b.append(strip, side);
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri', 'Export slides');
  go.type = 'button';
  go.id = 'car-go';
  ft.append(msg, go);
  hooks.openDialog('Panorama carousel', b, ft);
  dlgBox().classList.add('wide2');
  let src = /** @type {HTMLCanvasElement | null} */ (null);
  async function redraw() {
    nv.textContent = String(o.n);
    if (!src) {
      msg.textContent = 'Rendering…';
      src = await renderPhotoCanvas(img, 2400);
    }
    const sl = carouselSlices(src, o.n, o.aspect);
    strip.textContent = '';
    sl.forEach((c, i) => {
      const w = el('div', 'car-s');
      const pv = el('canvas');
      pv.width = 108;
      pv.height = Math.round((108 * c.height) / c.width);
      ctx2d(pv).drawImage(c, 0, 0, pv.width, pv.height);
      w.append(pv, el('span', 'num', String(i + 1)));
      w.style.animationDelay = i * 30 + 'ms';
      strip.appendChild(w);
    });
    msg.textContent = o.n + ' slides, 1080 × ' + (o.aspect === '1:1' ? 1080 : 1350);
  }
  go.onclick = async () => {
    go.disabled = true;
    msg.textContent = 'Rendering…';
    try {
      const big = await renderPhotoCanvas(img, Math.min(E.maxTex || 4096, 1080 * o.n));
      const sl = carouselSlices(big, o.n, o.aspect),
        files = [];
      for (let i = 0; i < sl.length; i++) {
        // the same Camera details, Author and Copyright as the Export dialog saved
        const bl = await withExif(await canvasBlob(sl[i], 'image/jpeg', 0.92), img, Object.assign(savedMeta(), { w: sl[i].width, h: sl[i].height }));
        files.push({ name: safeBase(img.name) + '-' + String(i + 1).padStart(2, '0') + '.jpg', data: bl });
      }
      msg.textContent = await sendZips(
        files,
        safeBase(img.name) + '-carousel.zip',
        (zip, n) => hooks.deliver(zip, n, b),
        ({ parts, size }) => {
          __last.carousel = {
            n: files.length,
            w: sl[0].width,
            h: sl[0].height,
            size,
            names: files.map(f => f.name),
            ...(parts.length > 1 && { parts }),
          };
        },
      );
    } catch (e) {
      console.warn(e);
      msg.textContent = 'Export failed. Try fewer slides.';
    } finally {
      go.disabled = false;
    }
  };
  redraw();
}
