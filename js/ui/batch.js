// Conversational batch editing in the library: the ask box, the plan (Claude’s or the phrase reader’s), the review dialog and the library’s own undo. Moved out of vignette.js without changes.

import { APP_SLUG, LOOK_AMT0 } from '../core/constants.js';
import { $, el, icon, clamp, ctx2d } from '../core/util.js';
import { S, state, __last, dlgBox } from '../core/state.js';
import { LOOKS, DEVELOP_KEYS, NAMES, autoParams, cloneP, lookById, rangeOf, recipeDiff } from '../core/model.js';
import { syncAll, syncers, invalidate } from '../app/render.js';
import { commit, pushStep, afterChange, setP, fmtVal } from '../app/history.js';
import { libSave, libDirty, libCanvas, blobOf } from '../app/library.js';
import { histReady, histSave } from '../app/hist-store.js';
import { renderExport, exportZip } from '../app/export.js';
import { openDialog, closeDialog } from './actions.js';
import { MODK, CMD_EXTRA } from './palette.js';
import { curP } from '../app/photos.js';
import { toast } from './toast.js';
import { hooks } from '../core/hooks.js';
import { AI } from '../core/ai.js';

// ---- conversational batch editing in the library -------------------------------------------------------------------
// "warm up everything from the beach by a touch", "make the indoor ones match the third", "export the 4-star ones at
// 2048". Claude sees a numbered contact sheet and the metadata and answers with a plan of operations over the photo
// numbers; without Claude a small phrase reader handles the simple cases. The plan is shown, per photo, before and
// after; nothing changes until Apply, and the whole batch is one undo.
const BATCH_MAX = 40,
  BATCH_OPS = ['adjust', 'set', 'look', 'match', 'auto', 'rate', 'flag', 'album', 'export'];
const BATCH_KEYS = [
  'exposure',
  'contrast',
  'highlights',
  'shadows',
  'whites',
  'blacks',
  'fade',
  'temp',
  'tint',
  'vibrance',
  'saturation',
  'texture',
  'clarity',
  'dehaze',
  'vignette',
  'grain',
  'lookAmt',
  'lookMood',
  'sharpen',
  'nr',
];
export const LIBU = []; // the library's own undo: one entry per applied batch
export function batchScope() {
  const a = hooks.LV.selecting && hooks.LV.sel.size ? hooks.libFiltered().filter(i => hooks.LV.sel.has(i)) : hooks.libFiltered();
  return a.slice(0, BATCH_MAX);
}
async function batchMeta(list) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const img = list[i],
      m = img.lib,
      st = await hooks.libStats(img),
      x = img.exif || {};
    out.push({
      n: i + 1,
      name: img.name,
      rating: m.rating,
      flag: m.flag === 1 ? 'pick' : m.flag === -1 ? 'reject' : '',
      label: m.label || '',
      albums: m.albums,
      taken: x.taken || '',
      camera: [x.make, x.model].filter(Boolean).join(' '),
      size: [img.origW || img.w, img.origH || img.h],
      look: curP(img).look === 'none' ? '' : lookById(curP(img).look).name,
      edited: Object.keys(recipeDiff(curP(img))).length > 0,
      brightness: st ? +st.p50.toFixed(2) : null,
      warmth: st ? +(-hooks.warmOf(st)).toFixed(2) : null,
    });
  }
  return out;
}
async function batchSheet(list) {
  const n = list.length,
    cols = Math.ceil(Math.sqrt(n * 1.4)),
    rows = Math.ceil(n / cols),
    cw = Math.min(220, Math.floor(1100 / cols)),
    ch = Math.round(cw * 0.75);
  const c = document.createElement('canvas');
  c.width = cols * cw;
  c.height = rows * ch;
  const x = ctx2d(c);
  x.fillStyle = '#111';
  x.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < n; i++) {
    const blob = list[i].lib.thumb || list[i].lib.thumb0;
    if (!blob) continue;
    let b;
    try {
      b = await createImageBitmap(blob);
    } catch (e) {
      continue;
    }
    const s = Math.min((cw - 8) / b.width, (ch - 8) / b.height),
      w = b.width * s,
      h = b.height * s,
      X = (i % cols) * cw + (cw - w) / 2,
      Y = Math.floor(i / cols) * ch + (ch - h) / 2;
    x.drawImage(b, X, Y, w, h);
    if (b.close) b.close();
    x.fillStyle = 'rgba(0,0,0,.72)';
    x.fillRect(X, Y, 30, 24);
    x.fillStyle = '#fff';
    x.font = 'bold 16px sans-serif';
    x.fillText(String(i + 1), X + 6, Y + 18);
  }
  return blobOf(c, 0.85);
}
// validate whatever came back into a plan the page understands
export function batchValidate(r, n) {
  const ids = a => (Array.isArray(a) ? [...new Set(a.map(v => Math.round(Number(v))).filter(k => k >= 1 && k <= n))] : []);
  const vals = (v, rel) => {
    const o = {};
    if (!v || typeof v !== 'object') return o;
    for (const k of BATCH_KEYS) {
      if (!(k in v)) continue;
      const x = Number(v[k]);
      if (!Number.isFinite(x)) continue;
      const rg = rangeOf(k);
      o[k] = rel ? clamp(x, k === 'exposure' ? -2 : -(rg[1] - rg[0]) / 4, k === 'exposure' ? 2 : (rg[1] - rg[0]) / 4) : clamp(x, rg[0], rg[1]);
    }
    return o;
  };
  const ops = [];
  for (const o of (r && Array.isArray(r.ops) ? r.ops : []).slice(0, 20)) {
    if (!o || !BATCH_OPS.includes(o.op)) continue;
    const ph = ids(o.photos);
    if (!ph.length) continue;
    const e = { op: o.op, photos: ph };
    if (o.op === 'adjust' || o.op === 'set') {
      e.values = vals(o.values, o.op === 'adjust');
      if (!Object.keys(e.values).length) continue;
    } else if (o.op === 'look') {
      const L = LOOKS.find(l => l.id === o.look) || LOOKS.find(l => l.name.toLowerCase() === String(o.look || '').toLowerCase());
      if (!L) continue;
      e.look = L.id;
      e.amount = clamp(Math.round(Number(o.amount) || LOOK_AMT0), 0, 100);
    } else if (o.op === 'match') {
      const t = Math.round(Number(o.to));
      if (!(t >= 1 && t <= n)) continue;
      e.to = t;
      e.photos = ph.filter(k => k !== t);
      if (!e.photos.length) continue;
    } else if (o.op === 'rate') {
      e.rating = clamp(Math.round(Number(o.rating)), 0, 5);
      if (!Number.isFinite(e.rating)) continue;
    } else if (o.op === 'flag') {
      e.flag = o.flag === 'pick' ? 1 : o.flag === 'reject' ? -1 : 0;
    } else if (o.op === 'album') {
      e.album = String(o.album || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 40);
      if (!e.album) continue;
    } else if (o.op === 'export') {
      const L = Math.round(Number(o.long));
      e.long = Number.isFinite(L) && L > 0 ? clamp(L, 256, 8000) : 0;
      e.fmt = ['jpg', 'png', 'webp'].includes(o.fmt) ? o.fmt : 'jpg';
    }
    ops.push(e);
  }
  return { summary: typeof (r && r.summary) === 'string' ? r.summary.replace(/\s+/g, ' ').trim().slice(0, 200) : '', ops };
}
// without Claude: a few plain phrases
const ORD = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, last: -1 };
export function batchRules(text, list) {
  const t = ' ' + String(text).toLowerCase().replace(/[’']/g, '') + ' ',
    n = list.length;
  let ph = list.map((_, i) => i + 1);
  const st = /(\d)[ -]?stars?/.exec(t);
  if (st && !/\b(rate|give)\b/.test(t)) {
    const k = +st[1],
      more = /(or more|and up|\+|at least)/.test(t);
    ph = ph.filter(i => (more ? list[i - 1].lib.rating >= k : list[i - 1].lib.rating === k));
  }
  // a linked folder named in the request ("the Saturday ones", "everything in Day two") narrows it to that folder
  const fold = [];
  for (const img of list) {
    const f = img.lib.fsrc;
    if (f)
      f.path
        .split('/')
        .slice(0, -1)
        .forEach(seg => {
          const k = seg.toLowerCase();
          if (k.length > 2 && fold.indexOf(k) < 0) fold.push(k);
        });
  }
  const named = fold
    .filter(k => t.indexOf(' ' + k.replace(/[’']/g, '') + ' ') >= 0 || t.indexOf(' ' + k.replace(/[’']/g, '') + 's ') >= 0)
    .sort((a, b) => b.length - a.length)[0];
  if (named)
    ph = ph.filter(i => {
      const f = list[i - 1].lib.fsrc;
      return !!f && f.path.toLowerCase().split('/').slice(0, -1).indexOf(named) >= 0;
    });
  if (/\b(picks|picked)\b/.test(t)) ph = ph.filter(i => list[i - 1].lib.flag === 1);
  if (/\b(unedited|untouched)\b/.test(t)) ph = ph.filter(i => !Object.keys(recipeDiff(curP(list[i - 1]))).length);
  const amt = /(a touch|a little|slightly|a bit|a tad)/.test(t) ? 0.5 : /(a lot|much|really|very)/.test(t) ? 2 : 1,
    ops = [],
    adj = {};
  const add = (k, v) => {
    adj[k] = Math.round(((adj[k] || 0) + v * amt) * 100) / 100;
  };
  if (/\bwarm(er|th| up| them)?\b/.test(t)) add('temp', 10);
  if (/\bcool(er| down| them)?\b|\bcolder\b/.test(t)) add('temp', -10);
  if (/\b(brighter|brighten|lighter|lift)\b/.test(t)) add('exposure', 0.35);
  if (/\b(darker|darken|dimmer)\b/.test(t)) add('exposure', -0.35);
  if (/more contrast|punch|punchier/.test(t)) add('contrast', 14);
  if (/less contrast|flatter|softer/.test(t)) add('contrast', -14);
  if (/more (colou?r|saturat|vibran)|more vivid|richer/.test(t)) add('vibrance', 14);
  if (/less (colou?r|saturat|vibran)|muted/.test(t)) add('vibrance', -14);
  if (Object.keys(adj).length && ph.length) ops.push({ op: 'adjust', photos: ph, values: adj });
  const mt = /match (?:the )?(\w+)(?: one| photo)?|match (?:photo |number )?(\d+)/.exec(t);
  if (mt) {
    let k = mt[2] ? +mt[2] : ORD[mt[1]] || +mt[1];
    if (k === -1) k = n;
    if (k >= 1 && k <= n) ops.push({ op: 'match', photos: ph.filter(i => i !== k), to: k });
  }
  if (/\bauto\b/.test(t)) ops.push({ op: 'auto', photos: ph });
  for (const L of LOOKS)
    if (
      L.id !== 'none' &&
      !L.legacy &&
      (t.indexOf(' ' + L.name.toLowerCase() + ' ') >= 0 || (/\blook\b/.test(t) && t.indexOf(' ' + L.name.toLowerCase().replace(/ \d+$/, '') + ' ') >= 0))
    ) {
      ops.push({ op: 'look', photos: ph, look: L.id, amount: LOOK_AMT0 });
      break;
    }
  if (/black and white|\bmono\b|monochrome/.test(t) && !ops.some(o => o.op === 'look')) ops.push({ op: 'look', photos: ph, look: 'ashgrove', amount: 80 });
  const rt = /\b(?:rate|give)(?: them| these| it)? (\d) ?stars?/.exec(t);
  if (rt) ops.push({ op: 'rate', photos: ph, rating: +rt[1] });
  if (/\b(pick|flag) them\b|\bmark .* picks?\b/.test(t)) ops.push({ op: 'flag', photos: ph, flag: 'pick' });
  const ex = /\bexport\b/.test(t);
  if (ex) {
    const L = /(\d{3,4}) ?(px|pixels)?(?: long edge| long| wide)?/.exec(t.replace(/(\d)[ -]?stars?/, ''));
    ops.push({ op: 'export', photos: ph, long: L ? +L[1] : 0, fmt: /\bpng\b/.test(t) ? 'png' : /\bwebp\b/.test(t) ? 'webp' : 'jpg' });
  }
  return batchValidate({ summary: '', ops }, n);
}
async function batchPlanClaude(text, list) {
  const meta = await batchMeta(list),
    sheet = await batchSheet(list),
    looks = LOOKS.filter(l => l.id !== 'none' && !l.legacy)
      .map(l => l.id + ' (' + l.name + ', ' + l.fam + ')')
      .join('; ');
  const r = await hooks.claudeJSON(
    'You are editing a photo library. The contact sheet shows ' +
      list.length +
      ' photos numbered 1 to ' +
      list.length +
      '. Their metadata: ' +
      JSON.stringify(meta) +
      '\n' +
      'The request: "' +
      String(text).slice(0, 400) +
      '"\n' +
      'Answer with a plan of operations over the photo numbers. Judge content (indoor, beach, people, night...) from the contact sheet. Operations:\n' +
      '{"op":"adjust","photos":[n],"values":{"temp":6}} relative changes (exposure in stops; others in slider units, a touch is about 5);\n' +
      '{"op":"set","photos":[n],"values":{...}} absolute values; {"op":"look","photos":[n],"look":"id","amount":70} with look ids: ' +
      looks +
      ';\n' +
      '{"op":"match","photos":[n],"to":n} make photos match another; {"op":"auto","photos":[n]}; {"op":"rate","photos":[n],"rating":0-5}; {"op":"flag","photos":[n],"flag":"pick"|"reject"|"none"};\n' +
      '{"op":"album","photos":[n],"album":"name"}; {"op":"export","photos":[n],"long":2048,"fmt":"jpg"|"png"|"webp"} (long 0 = full size).\n' +
      'Value names: ' +
      BATCH_KEYS.join(', ') +
      '. Only include photos the request is about.\n' +
      'Reply with only JSON: {"summary": "one sentence saying what you will do", "ops": [...]}',
    { images: [sheet] },
  );
  return batchValidate(r, list.length);
}
// what the plan does to each photo, without touching anything
export async function batchPreview(plan, list) {
  const per = new Map(),
    get = img => {
      if (!per.has(img))
        per.set(img, {
          img,
          p: cloneP(curP(img)),
          meta: { rating: img.lib.rating, flag: img.lib.flag, albums: img.lib.albums.slice() },
          notes: [],
          dev: false,
          exp: null,
        });
      return per.get(img);
    };
  for (const o of plan.ops) {
    const imgs = o.photos.map(k => list[k - 1]);
    if (o.op === 'adjust' || o.op === 'set')
      for (const img of imgs) {
        const e = get(img);
        for (const k in o.values) {
          const rg = rangeOf(k);
          e.p[k] = clamp(Math.round(((o.op === 'adjust' ? e.p[k] : 0) + o.values[k]) * 100) / 100, rg[0], rg[1]);
        }
        e.dev = true;
        e.notes.push(
          Object.keys(o.values)
            .map(k => NAMES[k] + ' ' + (f => (o.op === 'adjust' && o.values[k] > 0 && f[0] !== '+' ? '+' + f : f))(fmtVal(k, o.values[k])))
            .join(', '),
        );
      }
    else if (o.op === 'look')
      for (const img of imgs) {
        const e = get(img);
        e.p.look = o.look;
        e.p.lookAmt = o.amount;
        e.p.lookMood = 0;
        e.dev = true;
        e.notes.push('Look ' + lookById(o.look).name + ' ' + o.amount + '%');
      }
    else if (o.op === 'auto')
      for (const img of imgs) {
        const st = await hooks.libStats(img);
        if (!st) continue;
        const e = get(img);
        Object.assign(e.p, autoParams(st));
        e.dev = true;
        e.notes.push('Auto tone');
      }
    else if (o.op === 'match') {
      const src = list[o.to - 1],
        ss = await hooks.libStats(src);
      if (!ss) continue;
      const a0 = autoParams(ss),
        sp = per.has(src) ? per.get(src).p : curP(src);
      for (const img of imgs) {
        const st = await hooks.libStats(img);
        if (!st) continue;
        const a1 = autoParams(st),
          e = get(img);
        for (const k of DEVELOP_KEYS) e.p[k] = hooks.cloneV(sp[k]);
        for (const k of ['exposure', 'temp', 'tint']) e.p[k] = clamp(Math.round((a1[k] + (sp[k] - a0[k])) * 100) / 100, rangeOf(k)[0], rangeOf(k)[1]);
        for (const k of ['whites', 'blacks', 'shadows', 'highlights']) e.p[k] = clamp(Math.round(a1[k] + (sp[k] - a0[k])), rangeOf(k)[0], rangeOf(k)[1]);
        e.dev = true;
        e.notes.push('Match ' + src.name);
      }
    } else if (o.op === 'rate')
      for (const img of imgs) {
        const e = get(img);
        e.meta.rating = o.rating;
        e.notes.push(o.rating ? o.rating + (o.rating === 1 ? ' star' : ' stars') : 'No stars');
      }
    else if (o.op === 'flag')
      for (const img of imgs) {
        const e = get(img);
        e.meta.flag = o.flag;
        e.notes.push(o.flag === 1 ? 'Pick' : o.flag === -1 ? 'Reject' : 'Clear flag');
      }
    else if (o.op === 'album')
      for (const img of imgs) {
        const e = get(img);
        if (!e.meta.albums.includes(o.album)) e.meta.albums.push(o.album);
        e.notes.push('Album ' + o.album);
      }
    else if (o.op === 'export')
      for (const img of imgs) {
        const e = get(img);
        e.exp = { long: o.long, fmt: o.fmt };
        e.notes.push('Export ' + (o.long ? o.long + ' px' : 'full size') + ' ' + o.fmt.toUpperCase());
      }
  }
  return [...per.values()];
}
// resolves { msg, bad }: what the export said, and which photos it could not export ('' for none)
export async function batchApply(rows, label) {
  const undo = { label, items: /** @type {any[]} */ ([]) };
  for (const e of rows) {
    const img = e.img;
    if (e.dev) await histReady(img); // the steps from earlier visits first, so the undo below counts from them
    const t = curP(img);
    undo.items.push({
      img,
      P: cloneP(t),
      meta: { rating: img.lib.rating, flag: img.lib.flag, albums: img.lib.albums.slice() },
      hl: img.hist.length,
      hi: img.hi,
      dev: e.dev,
    });
    if (e.dev) {
      for (const k of DEVELOP_KEYS) t[k] = hooks.cloneV(e.p[k]);
      if (img === S.cur) {
        syncAll();
        invalidate(0);
        commit(label);
      } else {
        pushStep(img, label);
      }
      libDirty(img);
    }
    img.lib.rating = e.meta.rating;
    img.lib.flag = e.meta.flag;
    img.lib.albums = e.meta.albums.slice();
    libSave(img);
    hooks.libTile(img);
  }
  LIBU.push(undo);
  syncLibUndo();
  const ex = rows.filter(e => e.exp);
  let out = { msg: '', bad: '' };
  if (ex.length) {
    try {
      out = await exportZip(
        ex.map(e => ({ img: e.img, render: (img, P) => renderExport({ img, P, long: e.exp.long, fmt: e.exp.fmt, q: 88, sharp: 1, layout: 'edit' }) })),
        {
          zipName: n => APP_SLUG + '-' + n + '-photos.zip',
          send: (zip, n) => hooks.deliver(zip, n, null),
          made: (files, name, { parts }) => {
            __last.batchZip = { name, files: files.map(f => f.name), dims: files.map(f => f.w + 'x' + f.h), ...(parts.length > 1 && { parts }) };
          },
        },
      );
    } catch (e) {
      // the edits above are in and can be undone: only the zip is missing
      console.warn(e);
      const bad = 'Could not export: ' + ((e && e.message) || e);
      out = { msg: bad, bad };
    }
  }
  hooks.renderLibrary();
  return out;
}
export function batchUndo() {
  const u = LIBU.pop();
  if (!u) return false;
  for (const it of u.items) {
    const img = it.img;
    img.lib.rating = it.meta.rating;
    img.lib.flag = it.meta.flag;
    img.lib.albums = it.meta.albums;
    if (it.dev) {
      img.hist.length = Math.min(img.hist.length, it.hl);
      img.hi = Math.min(it.hi, img.hist.length - 1);
      if (img === S.cur) {
        setP(cloneP(it.P));
        afterChange && afterChange();
      } else {
        img.P = cloneP(it.P);
        histSave(img);
      }
      libDirty(img);
    }
    libSave(img);
    hooks.libTile(img);
  }
  syncLibUndo();
  hooks.renderLibrary();
  toast('Undone: ' + u.label, 2400);
  return true;
}
function syncLibUndo() {
  const b = $('#lib-undo');
  if (!b) return;
  b.hidden = !LIBU.length;
  if (LIBU.length) b.title = 'Undo: ' + LIBU[LIBU.length - 1].label + '  ' + MODK + ' Z';
}
// the ask box in the library, and the review
export function buildLibAsk(host) {
  const f = el('form', 'lask');
  f.id = 'lib-ask';
  const inp = el('input', 'tin');
  inp.id = 'lib-ask-in';
  inp.maxLength = 300;
  inp.autocomplete = 'off';
  const go = el('button', 'btn');
  go.type = 'submit';
  go.id = 'lib-ask-go';
  go.append(icon('sparkle'), el('span', null, 'Plan'));
  const un = el('button', 'btn ln');
  un.type = 'button';
  un.id = 'lib-undo';
  un.hidden = true;
  un.append(icon('undo'), el('span', null, 'Undo batch'));
  un.onclick = batchUndo;
  const sync = () => {
    inp.placeholder = S.sample
      ? 'Ask for a change to these photos: “warm up the beach ones a touch”'
      : 'Type a change: “warmer”, “match the third one”, “export the 4-star ones at 2048”';
    inp.setAttribute('aria-label', inp.placeholder);
  };
  sync();
  syncers.push(sync);
  inp.addEventListener('keydown', e => e.stopPropagation());
  f.onsubmit = e => {
    e.preventDefault();
    const v = inp.value.trim();
    if (v) openBatch(v);
  };
  f.append(inp, go, un);
  host.appendChild(f);
  return f;
}
export async function openBatch(text) {
  const list = batchScope();
  if (!list.length) {
    toast('No photos here to change');
    return;
  }
  const b = el('div', 'batch'),
    say = el('p', 'note'),
    opsEl = el('div', 'b-ops'),
    rowsEl = el('div', 'b-rows');
  b.append(say, opsEl, rowsEl);
  const ft = el('div', 'ft'),
    msg = el('span', 'msg'),
    go = el('button', 'btn pri', 'Apply');
  go.type = 'button';
  go.id = 'batch-go';
  go.disabled = true;
  ft.append(msg, go);
  openDialog('“' + text.slice(0, 60) + (text.length > 60 ? '…' : '') + '”', b, ft);
  dlgBox().classList.add('wide2');
  say.textContent = S.sample
    ? 'Sending one contact sheet of ' + list.length + ' small thumbnails and their details to ' + AI() + '. The originals stay on this device…'
    : 'Reading the request…';
  /** @type {{ summary?: string, ops: any[] } | null} */
  let plan = null,
    by = 'page';
  if (S.sample) {
    try {
      plan = await batchPlanClaude(text, list);
      by = 'claude';
    } catch (e) {
      say.textContent = hooks.clMsg(e) + ' Trying the simple phrase reader instead.';
    }
  }
  if (!plan || !plan.ops.length) {
    const r = batchRules(text, list);
    if (r.ops.length) {
      plan = r;
      by = 'page';
    }
  }
  if (!state.dlgEl) return;
  if (!plan || !plan.ops.length) {
    say.textContent =
      (by === 'claude'
        ? AI() + ' did not find anything to change for that.'
        : 'Without ' +
          AI() +
          ' only simple requests work: warmer or cooler, brighter or darker, more or less contrast or colour, a look name, auto, match the third one, rate them 4 stars, export at 2048.') +
      ' Nothing was changed.';
    __last.batch = { by, ops: [] };
    return;
  }
  const rows = await batchPreview(plan, list);
  if (!state.dlgEl) return;
  say.textContent =
    (by === 'claude' ? AI() + '’s plan: ' + (plan.summary || 'as below').replace(/[.\s]+$/, '') : 'Read as: ' + plan.ops.map(o => o.op).join(', ')) +
    '. Untick any photo to leave it out; nothing changes until Apply.';
  for (const o of plan.ops)
    opsEl.appendChild(el('span', 'lchip', o.op[0].toUpperCase() + o.op.slice(1) + ' · ' + o.photos.length + (o.photos.length === 1 ? ' photo' : ' photos')));
  const use = new Set(rows);
  const cnt = () => {
    go.textContent = 'Apply to ' + use.size + (use.size === 1 ? ' photo' : ' photos');
    go.disabled = !use.size;
  };
  for (const e of rows) {
    const r = el('label', 'b-row'),
      cb = el('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.onchange = () => {
      cb.checked ? use.add(e) : use.delete(e);
      r.classList.toggle('off', !cb.checked);
      cnt();
    };
    const bi = el('img');
    bi.alt = 'Before';
    bi.src = e.img.lib.url || (e.img.lib.url = URL.createObjectURL(e.img.lib.thumb || e.img.lib.thumb0));
    const ai = el('canvas', 'b-after');
    ai.setAttribute('aria-label', 'After');
    const tx = el('div');
    tx.append(el('b', null, e.img.name), el('span', null, e.notes.join('  ·  ')));
    r.append(cb, bi, el('span', 'b-arr', '→'), ai, tx);
    rowsEl.appendChild(r);
    e.row = r;
    e.cv = ai;
  }
  cnt();
  __last.batch = { by, summary: plan.summary, ops: plan.ops.map(o => Object.assign({}, o)), rows: rows.map(e => ({ name: e.img.name, notes: e.notes })) };
  go.onclick = async () => {
    go.disabled = true;
    msg.textContent = 'Applying…';
    const label = 'Batch: ' + (plan.summary || text).slice(0, 48);
    try {
      const { msg: said, bad } = await batchApply(
        rows.filter(e => use.has(e)),
        label,
      );
      closeDialog();
      toast(
        'Applied to ' +
          use.size +
          (use.size === 1 ? ' photo' : ' photos') +
          '. ' +
          (said ? said.replace(/\.$/, '') + '. ' : '') +
          'Undo batch is beside the box.',
        bad ? 7000 : 3600,
      );
    } catch (e) {
      console.warn(e);
      msg.textContent = 'Could not apply: ' + ((e && e.message) || e);
      go.disabled = false;
    }
  };
  for (const e of rows) {
    if (!state.dlgEl) return;
    const cv = e.dev ? await libCanvas(e.img, e.p, 160) : null;
    /** @type {any} the canvas, or a thumbnail's bitmap */
    let src = cv;
    if (!src) {
      const tb = e.img.lib.thumb || e.img.lib.thumb0;
      try {
        src = tb ? await createImageBitmap(tb) : null;
      } catch (er) {
        src = null;
      }
    }
    if (!src) continue;
    e.cv.width = src.width;
    e.cv.height = src.height;
    ctx2d(e.cv).drawImage(src, 0, 0);
    if (!cv && src.close) src.close();
  }
}

CMD_EXTRA.push(() =>
  hooks.libVisible()
    ? [{ g: 'Library', name: 'Undo the last batch', keys: MODK + ' Z', run: batchUndo, when: () => LIBU.length > 0 }].filter(c => c.when())
    : [],
);
