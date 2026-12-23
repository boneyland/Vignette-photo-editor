// Edit a set: five to ten photos made to sit together as one carousel (docs/es-modules-migration.md, step 4.10).
// Moved out of vignette.js without changes.
import { libCanvas, blobOf, thumbUrl } from '../app/library.js';
import { libStats, libQuick, deliver } from './library-bar.js';
import { autoParams, cloneP, DEVELOP_KEYS, rangeOf, toLin } from '../core/model.js';
import { curP } from '../app/photos.js';
import { clamp, el, ctx2d } from '../core/util.js';
import { sharpExpo, claudeJSON, clMsg } from './assist.js';
import { renderExport, exportZip, safeBase } from '../app/export.js';
import { __last, S, state, dlgBox } from '../core/state.js';
import { APP_SLUG } from '../core/constants.js';
import { openDialog, closeDialog } from './actions.js';
import { ibtn } from './components.js';
import { libStill, renderLibrary } from './library.js';
import { toast } from './toast.js';
import { AI } from '../core/ai.js';

// ---- edit a set: five to ten photos made to sit together as one carousel ----------------------------------
// The page balances each photo on its own (exposure, white balance, tones), puts the hero's look on all of them and
// pulls their palette (warmth, colourfulness) towards the hero or towards the set's median. Claude, when present,
// sees a numbered contact sheet and proposes the order, the cover and small per-photo touches; it is labelled as such.
export const SET_MAX = 10,
  SET_WK = 0.012; // 100 of temp ~ 1.2 log2 units of blue/red
export const warmOf = st => Math.log2(Math.max(1e-4, st.mean[2])) - Math.log2(Math.max(1e-4, st.mean[0]));
export const median = a => {
  const s = a.slice().sort((x, y) => x - y),
    n = s.length;
  return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0;
};
export const cloneV = v => (typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v);
// where a recipe really lands: mean luminance and warmth (r - b) of a small render, in 0..255 sRGB
export async function setMeasure(img, p) {
  const c = await libCanvas(img, p, 96, false, true);
  if (!c) return [128, 0];
  const d = ctx2d(c).getImageData(0, 0, c.width, c.height).data;
  let y = 0,
    w = 0,
    n = 0;
  for (let k = 0; k < d.length; k += 4) {
    const a = d[k + 3] / 255; // what is transparent does not count
    y += a * (0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]);
    w += a * (d[k] - d[k + 2]);
    n += a;
  }
  return n ? [y / n, w / n] : [128, 0];
}
export function setMedoid(feats) {
  let best = 0,
    bd = Infinity;
  feats.forEach((f, i) => {
    let d = 0;
    feats.forEach(g => {
      d += Math.hypot(f[0] - g[0], f[1] - g[1], f[2] - g[2]);
    });
    if (d < bd) {
      bd = d;
      best = i;
    }
  });
  return best;
}
// the rule plan: a recipe per photo, an order and a cover. hero = null means "match to the set's median"
export async function setPlanRule(list, hero) {
  const items = [];
  for (const img of list) {
    const st = await libStats(img);
    if (st) items.push({ img, st, a: autoParams(st), warm: warmOf(st) });
  }
  if (items.length < 2) return null;
  const feats = items.map(o => [o.st.p50 * 4, o.warm, o.st.chroma * 20]);
  const H = hero ? items.find(o => o.img === hero) || items[0] : items[setMedoid(feats)],
    hp = curP(H.img);
  // where each photo lands after its own balance, and the palette target
  const afterWarm = (o, temp) => o.warm - temp * SET_WK;
  const cAfter = (o, p) => o.st.chroma * (1 + ((p.vibrance || 0) + (p.saturation || 0)) / 200);
  const tWarm = hero ? afterWarm(H, hp.temp) : median(items.map(o => afterWarm(o, o.a.temp)));
  const tChroma = hero ? cAfter(H, hp) : median(items.map(o => cAfter(o, o.a)));
  for (const o of items) {
    const p = cloneP(curP(o.img));
    if (o !== H) {
      for (const k of DEVELOP_KEYS) p[k] = cloneV(hp[k]);
      const off = k => (hero ? hp[k] - H.a[k] : 0); // a chosen hero carries its own edits; the median carries none
      for (const k of ['exposure', 'temp', 'tint']) p[k] = clamp(Math.round((o.a[k] + off(k)) * 100) / 100, rangeOf(k)[0], rangeOf(k)[1]);
      for (const k of ['whites', 'blacks', 'shadows', 'highlights']) p[k] = clamp(Math.round(o.a[k] + off(k)), rangeOf(k)[0], rangeOf(k)[1]);
    } else if (!hero) Object.assign(p, o.a); // in median mode the hero is balanced like the others
    // palette: most of the remaining warmth gap, and colourfulness by vibrance
    const gap = afterWarm(o, p.temp) - tWarm;
    p.temp = clamp(Math.round(p.temp + clamp((gap * 0.6) / SET_WK, -25, 25)), rangeOf('temp')[0], rangeOf('temp')[1]);
    const f = tChroma / Math.max(1e-3, o.st.chroma);
    p.vibrance = clamp(Math.round(((f - 1) * 200 - (p.saturation || 0)) * 0.7 + (p.vibrance || 0) * 0.3), -40, 40);
    if (o === H && hero) {
      p.temp = hp.temp;
      p.vibrance = hp.vibrance;
    } // a chosen hero stays exactly as it is
    o.p = p;
  }
  // close the loop: render each photo small, measure where it really lands, and walk exposure and warmth to the target
  for (const o of items) o.m = await setMeasure(o.img, o.p);
  const tY = hero ? H.m[0] : median(items.map(o => o.m[0])),
    tW = hero ? H.m[1] : median(items.map(o => o.m[1]));
  for (const o of items) {
    if (hero && o === H) continue;
    let kT = 0.9; // temp units per unit of (r - b), refined by the secant
    for (let it = 0; it < 4; it++) {
      const [y, w] = o.m,
        dEv = clamp(Math.log2(toLin(clamp(tY, 3, 252) / 255) / toLin(clamp(y, 3, 252) / 255)), -1.2, 1.2),
        dW = tW - w;
      if (Math.abs(dEv) < 0.04 && Math.abs(dW) < 2) break;
      const rgE = rangeOf('exposure'),
        rgT = rangeOf('temp'),
        t0 = o.p.temp;
      o.p.exposure = clamp(Math.round((o.p.exposure + dEv * 0.85) * 100) / 100, Math.max(rgE[0], -2.5), Math.min(rgE[1], 2.5));
      o.p.temp = clamp(Math.round(o.p.temp + clamp(dW * kT, -40, 40)), rgT[0], rgT[1]);
      const m = await setMeasure(o.img, o.p);
      if (o.p.temp !== t0 && Math.abs(m[1] - w) > 0.5) kT = clamp((o.p.temp - t0) / (m[1] - w), 0.2, 4);
      o.m = m;
    }
  }
  // order: by capture time when every photo has one, else light to dark like a day; the cover leads
  const tech = [];
  for (const o of items) tech.push(await sharpExpo(o.img));
  const smax = Math.max(1e-6, ...tech.map(t => t.sharp));
  items.forEach((o, i) => {
    o.tech = (0.5 * tech[i].sharp) / smax + 0.5 * tech[i].expo;
  });
  const timed = items.every(o => o.img.exif && o.img.exif.taken);
  const cover = hero ? H : items.reduce((b, o) => (o.tech > b.tech ? o : b), items[0]);
  const rest = items.filter(o => o !== cover).sort((x, y) => (timed ? String(x.img.exif.taken).localeCompare(String(y.img.exif.taken)) : y.st.p50 - x.st.p50));
  return {
    items: [cover].concat(rest),
    hero: H.img,
    cover: cover.img,
    mode: hero ? 'hero' : 'median',
    by: 'page',
    why: timed ? 'by time taken' : 'light to dark',
  };
}
// a numbered contact sheet: one image, whatever Claude's image count
export async function setSheet(items) {
  const n = items.length,
    cols = n <= 4 ? 2 : n <= 9 ? 3 : 4,
    rows = Math.ceil(n / cols),
    cw = 300,
    ch = 220,
    c = document.createElement('canvas');
  c.width = cols * cw;
  c.height = rows * ch;
  const x = ctx2d(c);
  x.fillStyle = '#111';
  x.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < n; i++) {
    const o = items[i],
      cv = o.after || (await libCanvas(o.img, o.p, 300));
    if (!cv) continue;
    const s = Math.min((cw - 12) / cv.width, (ch - 12) / cv.height),
      w = cv.width * s,
      h = cv.height * s,
      X = (i % cols) * cw + (cw - w) / 2,
      Y = Math.floor(i / cols) * ch + (ch - h) / 2;
    x.drawImage(cv, X, Y, w, h);
    x.fillStyle = 'rgba(0,0,0,.7)';
    x.fillRect(X, Y, 34, 30);
    x.fillStyle = '#fff';
    x.font = 'bold 20px sans-serif';
    x.fillText(String(i + 1), X + 8, Y + 22);
  }
  return blobOf(c, 0.85);
}
// Claude: order, cover and small touches, validated and capped
export async function setPlanClaude(plan) {
  const n = plan.items.length,
    sheet = await setSheet(plan.items);
  const r = await claudeJSON(
    'The contact sheet shows ' +
      n +
      ' photos, numbered 1 to ' +
      n +
      ', that will be posted together as one swipeable carousel. The page has already balanced them to sit together (same look, matched exposure, white balance and colour). ' +
      'As a photo editor: choose the cover (the strongest opening image), the order that tells the best story, and any small corrections a photo still needs to match the others. ' +
      'Reply with only JSON: {"title": "2 to 4 words", "cover": 1, "order": [1, 2, ...], "notes": [{"n": 1, "note": "at most 10 words"}], "per": [{"n": 1, "values": {"exposure": 0.1, "temp": -3}}]}. ' +
      'values are small changes on top of what is there (exposure within 0.5, others within 15) using these names only: exposure, contrast, highlights, shadows, whites, blacks, temp, tint, vibrance, saturation, clarity, dehaze. Leave a photo out of per if it needs nothing.',
    { images: [sheet] },
  );
  if (!r || typeof r !== 'object') throw { code: 'invalid_json' };
  const idx = v => {
    const k = Math.round(Number(v));
    return k >= 1 && k <= n ? k - 1 : -1;
  };
  const applied = [];
  if (Array.isArray(r.per))
    for (const e of r.per) {
      const i = idx(e && e.n);
      if (i < 0 || !e.values || typeof e.values !== 'object') continue;
      const p = plan.items[i].p;
      for (const k of ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'temp', 'tint', 'vibrance', 'saturation', 'clarity', 'dehaze']) {
        if (!(k in e.values)) continue;
        const v = Number(e.values[k]);
        if (!Number.isFinite(v)) continue;
        const rg = rangeOf(k),
          cap = k === 'exposure' ? 0.5 : 15;
        p[k] = clamp(Math.round((p[k] + clamp(v, -cap, cap)) * 100) / 100, rg[0], rg[1]);
        applied.push(i + 1 + ':' + k);
      }
    }
  const notes = {};
  if (Array.isArray(r.notes))
    for (const e of r.notes) {
      const i = idx(e && e.n);
      if (i >= 0 && typeof e.note === 'string') notes[i] = e.note.replace(/\s+/g, ' ').trim().slice(0, 80);
    }
  plan.items.forEach((o, i) => {
    o.note = notes[i] || '';
  });
  const seen = new Set(),
    ord = [];
  if (Array.isArray(r.order))
    for (const v of r.order) {
      const i = idx(v);
      if (i >= 0 && !seen.has(i)) {
        seen.add(i);
        ord.push(i);
      }
    }
  for (let i = 0; i < n; i++) if (!seen.has(i)) ord.push(i);
  const c = idx(r.cover);
  if (c >= 0) {
    ord.splice(ord.indexOf(c), 1);
    ord.unshift(c);
  }
  plan.items = ord.map(i => plan.items[i]);
  plan.cover = plan.items[0].img;
  plan.by = 'claude';
  plan.title = typeof r.title === 'string' ? r.title.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  plan.applied = applied;
  plan.why = AI() + '’s order';
  return plan;
}
export function setAccept(plan, which) {
  let n = 0;
  for (const o of plan.items) {
    if ((which && !which.has(o)) || o.img.lib?.gone) continue;
    libQuick(
      [o.img],
      t => {
        for (const k of DEVELOP_KEYS) t[k] = cloneV(o.p[k]);
      },
      'Edited as a set',
    );
    n++;
  }
  return n;
}
export async function setExport(plan, which, host) {
  const list = plan.items.filter(o => !which || which.has(o));
  const { msg } = await exportZip(
    list.map((o, i) => ({
      img: o.img,
      name: String(i + 1).padStart(2, '0') + '-' + safeBase(o.img.name),
      render: (img, own) => {
        const P = cloneP(own); // the plan's develop settings on a copy: the photo's own recipe is not touched
        for (const k of DEVELOP_KEYS) P[k] = cloneV(o.p[k]);
        return renderExport({ img, P, target: 'post', fmt: 'jpg', q: 90, sharp: 1 });
      },
    })),
    {
      zipName: n => APP_SLUG + '-carousel-' + n + '.zip',
      send: (zip, n) => deliver(zip, n, host),
      made: (files, name, { parts, size }) => {
        __last.setZip = {
          name,
          size,
          files: files.map(f => f.name),
          dims: files.map(f => f.w + 'x' + f.h),
          ...(parts.length > 1 && { parts }),
        };
      },
    },
  );
  return msg;
}
// the dialog: pick a reference, see every slide before and after, keep what works
export async function openSet(list) {
  list = list.slice(0, SET_MAX);
  if (list.length < 2) {
    toast('Select 2 to 10 photos');
    return;
  }
  const still = libStill(list),
    b = el('div', 'setd'),
    msg = el('span', 'msg'),
    head = el('div', 'set-h'),
    car = el('div', 'set-car');
  car.id = 'set-car';
  let hero = null,
    /** @type {(NonNullable<Awaited<ReturnType<typeof setPlanRule>>> & { title?: string, applied?: any[] }) | null} the plan shown: setPlanRule()'s, then Claude's */
    plan = null,
    use = new Set(),
    gen = 0;
  const pick = el('div', 'lrefs set-refs');
  const refBtn = (label, img) => {
    const x = el('button', 'lref' + (img === hero ? ' on' : ''));
    x.type = 'button';
    x.title = label;
    x.setAttribute('aria-label', 'Match to ' + label);
    if (img) {
      const im = el('img');
      im.alt = '';
      const u = thumbUrl(img);
      if (u) im.src = u;
      x.appendChild(im);
    } else {
      x.classList.add('med');
      x.textContent = 'Set median';
      x.id = 'set-median';
    }
    x.onclick = () => {
      hero = img;
      pick.querySelectorAll('.lref').forEach(e => e.classList.toggle('on', e === x));
      build();
    };
    return x;
  };
  pick.appendChild(refBtn('Set median', null));
  list.forEach(img => pick.appendChild(refBtn(img.name, img)));
  head.append(el('p', 'note', 'Every photo is balanced on its own, then given the same look and pulled towards one palette. Match to:'), pick);
  const say = el('p', 'note set-say');
  say.hidden = true;
  b.append(head, car, say);
  const ft = el('div', 'ft'),
    ask = el('button', 'btn', 'Ask ' + AI() + ' for order and cover'),
    ex = el('button', 'btn', 'Export carousel'),
    go = el('button', 'btn pri', 'Accept');
  ask.type = ex.type = go.type = 'button';
  ask.id = 'set-claude';
  ex.id = 'set-export';
  go.id = 'set-accept';
  ask.hidden = !S.sample;
  ft.append(msg, ask, ex, go);
  openDialog('Edit ' + list.length + ' photos as a set', b, ft);
  dlgBox().classList.add('wide2');
  const count = () => {
    go.textContent = use.size === (plan ? plan.items.length : 0) ? 'Accept all' : 'Accept ' + use.size;
    go.disabled = !use.size;
    ex.disabled = !use.size;
  };
  async function slides() {
    const g = gen,
      pl = plan; // the plan these slides show
    if (!pl) return;
    car.textContent = '';
    pl.items.forEach((o, i) => {
      const s = el('div', 'set-s' + (use.has(o) ? '' : ' off')),
        fr = el('div', 'set-fr'),
        cv = el('canvas'),
        tag = el('span', 'set-tag', i === 0 ? 'Cover' : String(i + 1));
      fr.append(cv, tag);
      s.appendChild(fr);
      const bar = el('div', 'set-bar'),
        cb = el('label', 'set-use'),
        inp = el('input');
      inp.type = 'checkbox';
      inp.checked = use.has(o);
      inp.setAttribute('aria-label', 'Use the set edit on ' + o.img.name);
      inp.onchange = () => {
        inp.checked ? use.add(o) : use.delete(o);
        s.classList.toggle('off', !inp.checked);
        count();
      };
      cb.append(inp, el('span', null, 'Use'));
      const bf = el('button', 'chip set-bf', 'Before');
      bf.type = 'button';
      bf.setAttribute('aria-pressed', 'false');
      const show = on => {
        const c = on ? o.before : o.after;
        if (!c) return;
        cv.width = c.width;
        cv.height = c.height;
        ctx2d(cv).drawImage(c, 0, 0);
        bf.setAttribute('aria-pressed', on ? 'true' : 'false');
        bf.classList.toggle('on', on);
        s.classList.toggle('before', on);
      };
      bf.onclick = () => show(bf.getAttribute('aria-pressed') !== 'true');
      const mv = (d, ic, lab) => {
        const m = ibtn(ic, lab, () => {
          const j = i + d;
          if (j < 0 || j >= pl.items.length) return;
          pl.items.splice(i, 1);
          pl.items.splice(j, 0, o);
          pl.cover = pl.items[0].img;
          slides();
        });
        m.disabled = i + d < 0 || i + d >= pl.items.length;
        return m;
      };
      bar.append(cb, bf, mv(-1, 'back', 'Move earlier'), mv(1, 'fwd', 'Move later'));
      s.append(bar, el('span', 'set-nm', o.img.name));
      if (o.note) s.appendChild(el('span', 'set-note', o.note));
      o.show = show;
      car.appendChild(s);
    });
    for (const o of pl.items) {
      if (g !== gen) return;
      if (!o.after) o.after = await libCanvas(o.img, o.p, 420);
      if (!o.before) o.before = await libCanvas(o.img, curP(o.img), 420);
      if (g !== gen) return;
      o.show && o.show(false);
      await new Promise(r => setTimeout(r, 0));
    }
  }
  async function build() {
    const g = ++gen;
    msg.textContent = 'Balancing ' + list.length + ' photos…';
    say.hidden = true;
    plan = await setPlanRule(list, hero);
    if (g !== gen || !state.dlgEl) return;
    if (!plan) {
      msg.textContent = 'These photos could not be measured.';
      return;
    }
    use = new Set(plan.items);
    count();
    __last.set = { by: 'page', mode: plan.mode, hero: plan.hero.name, cover: plan.cover.name, order: plan.items.map(o => o.img.name) };
    msg.textContent =
      (plan.mode === 'hero' ? 'Matched to ' + plan.hero.name : 'Matched to the set’s median (' + plan.hero.name + ' leads the look)') +
      ', ordered ' +
      plan.why +
      '.';
    await slides();
  }
  ask.onclick = async () => {
    if (!plan) return;
    ask.disabled = true;
    const g = gen;
    msg.textContent = 'Sending one 900 px contact sheet to ' + AI() + '. The originals stay on this device…';
    try {
      await setPlanClaude(plan);
      if (g !== gen) return;
      plan.items.forEach(o => {
        o.after = null;
      });
      use = new Set(plan.items);
      count();
      say.hidden = false;
      say.textContent =
        AI() +
        '’s opinion' +
        (plan.title ? ', “' + plan.title + '”' : '') +
        ': cover ' +
        plan.cover.name +
        ', order as shown' +
        (plan.applied && plan.applied.length ? ', with ' + plan.applied.length + ' small corrections.' : '.') +
        ' Move slides or untick any you disagree with.';
      msg.textContent = '';
      __last.set = {
        by: 'claude',
        mode: plan.mode,
        hero: plan.hero.name,
        cover: plan.cover.name,
        order: plan.items.map(o => o.img.name),
        applied: plan.applied,
        title: plan.title,
      };
      await slides();
    } catch (e) {
      msg.textContent = clMsg(e) + ' The page’s own plan stays.';
    }
    ask.disabled = false;
  };
  // the slides ticked, of the photos still there
  const ticked = () => {
    const now = new Set(still());
    return new Set([...use].filter(o => now.has(o.img)));
  };
  go.onclick = () => {
    const which = ticked();
    closeDialog();
    if (!which.size) return;
    const n = setAccept(plan, which);
    renderLibrary();
    toast('Edited ' + n + (n === 1 ? ' photo' : ' photos') + ' as a set. Undo is in each photo’s history.', 3000);
  };
  ex.onclick = async () => {
    const which = ticked();
    if (!which.size) return closeDialog();
    ex.disabled = go.disabled = true;
    msg.textContent = 'Rendering ' + which.size + ' slides at 1080 × 1350…';
    try {
      msg.textContent = await setExport(plan, which, b);
    } catch (e) {
      console.warn(e);
      msg.textContent = 'Could not export: ' + ((e && e.message) || e);
    } finally {
      ex.disabled = go.disabled = false;
    }
  };
  await build();
}
