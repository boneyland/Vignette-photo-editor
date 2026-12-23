// Match a vibe: any reference picture becomes a look tile you keep. Also the looks you keep and Claude's looks for a photo
// (store "looks" in IndexedDB), and dropping a picture on the look strip. Moved out of vignette.js without changes.
import { LOOK_AMT0 } from '../core/constants.js';
import { clamp, $, el } from '../core/util.js';
import { S, LIB, __last, state, curPhoto } from '../core/state.js';
import { DEF, I3, LOOKS, rangeOf } from '../core/model.js';
import { syncAll, invalidate, schedule, cancelTweens, queueLooks } from '../app/render.js';
import { libTx, dbPut, dbDel, uid, blobOf } from '../app/library.js';
import { commit, goHist } from '../app/history.js';
import { shimmer } from './interactions.js';
import { renditionBlob, ADJ_DOC } from './claude.js';
import { toast } from './toast.js';
import { lookTransfer } from '../core/look-transfer.js';
import { hooks } from '../core/hooks.js';
import { AI } from '../core/ai.js';

// ============================================================================
// S2. Match a vibe: any reference picture (a film still, a feed screenshot) becomes a look tile you keep.
// The page measures the reference (tone percentiles, per-zone colour, chroma, per-band hue, grain, vignette) and
// builds a look from it; with Claude, Claude sees the reference and the photo, refines the look with validated
// slider deltas and names it. Looks you keep, and Claude's looks for a photo, live in IndexedDB (store "looks").
// ============================================================================
export const MY_FAM = 'Yours';
function vibeName(d) {
  const g = d.grade.mid[1] ? d.grade.mid : d.grade.hi,
    warm = g[1] > 6 && (g[0] < 110 || g[0] > 320),
    cool = g[1] > 6 && g[0] > 160 && g[0] < 290,
    faded = d.curve.rgb[0][1] > 0.05;
  return (d.saturation === -100 ? 'Mono' : warm ? 'Warm' : cool ? 'Cool' : 'Matched') + (faded ? ' matte' : ' vibe');
}
// a look definition from a measured recipe (lookTransfer): curve -> look tone curve, grading -> split tone,
// saturation -> look saturation (or mono), colour mixer -> look bands, grain and vignette -> effects
function lookFromRecipe(d, id, name, tag) {
  const gz = z => {
    const h = (z[0] * Math.PI) / 180,
      s = (z[1] / 100) * 0.085;
    return [+(s * Math.cos(h)).toFixed(4), +(s * Math.sin(h)).toFixed(4)];
  };
  const mid = d.grade.mid || [0, 0, 0],
    sh = d.grade.sh[1] ? d.grade.sh : mid,
    hi = d.grade.hi[1] ? d.grade.hi : mid;
  const L = { id, fam: MY_FAM, mine: true, saved: true, name, tag: tag || 'matched', mtx: I3, adj: {}, fx: {} };
  L.cm = d.curve.rgb.map(p => [p[0], p[1]]);
  const a = gz(sh),
    b = gz(hi);
  L.ts = a;
  L.th = b;
  if (d.saturation === -100) L.mono = [0.3, 0.59, 0.11];
  else L.sat = +clamp((d.saturation / 100) * 0.6, -0.5, 0.3).toFixed(3);
  L.hsl = (d.hsl || []).map(b => [b[0], b[1], b[2]]);
  if (L.hsl.length !== 8) delete L.hsl;
  if (d.grain) {
    L.fx.grain = d.grain;
    L.fx.grainSize = 30;
    L.fx.grainRough = 50;
  }
  if (d.vignette) L.fx.vignette = d.vignette;
  return L;
}
// Claude's refinement: slider deltas only, each validated against its range and capped, merged into the look
function refineLook(L, r) {
  const out = { applied: /** @type {string[]} */ ([]) };
  if (!r || typeof r !== 'object') return out;
  const v = r.values && typeof r.values === 'object' ? r.values : {};
  for (const k in v) {
    if (typeof DEF[k] !== 'number' || k === 'fxSeed' || k === 'lookAmt' || k === 'lookMood' || k === 'leakType') continue;
    const n = Number(v[k]);
    if (!Number.isFinite(n)) continue;
    const rg = rangeOf(k),
      cap = k === 'exposure' ? 1 : Math.min(40, (rg[1] - rg[0]) / 4),
      dv = clamp(n, -cap, cap);
    const fxk = ['grain', 'vignette', 'halation', 'bloom', 'glow', 'diffuse'].includes(k);
    const tgt = fxk ? L.fx : L.adj;
    tgt[k] = clamp((tgt[k] || 0) + dv, rg[0], rg[1]);
    out.applied.push(k);
  }
  if (typeof r.name === 'string' && r.name.trim()) L.name = r.name.replace(/["<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
  if (typeof r.description === 'string') L.tag = r.description.replace(/\s+/g, ' ').trim().slice(0, 90);
  return out;
}
const lookRec = L => ({ id: L.id, v: 1, L: JSON.parse(JSON.stringify(L)), forImg: L.forImg || null, added: L.added || Date.now(), thumb: L.thumb || null });
async function saveLook(L) {
  L.added = L.added || Date.now();
  return dbPut('looks', lookRec(L));
}
async function deleteLook(id) {
  await dbDel('looks', id);
  const k = LOOKS.findIndex(l => l.id === id);
  if (k > 0) LOOKS.splice(k, 1);
}
function lookFromRec(r) {
  // validate a stored look before it joins LOOKS
  if (!r || !r.L || typeof r.L.id !== 'string') return null;
  const s = r.L,
    L = {
      id: s.id.slice(0, 60),
      fam: s.forImg ? 'For this photo' : MY_FAM,
      mine: true,
      saved: true,
      name: String(s.name || 'Look').slice(0, 24),
      tag: String(s.tag || '').slice(0, 90),
      mtx: Array.isArray(s.mtx) && s.mtx.length === 9 ? s.mtx.map(Number) : I3,
      adj: {},
      fx: {},
    };
  for (const g of ['adj', 'fx'])
    if (s[g] && typeof s[g] === 'object')
      for (const k in s[g])
        if (typeof DEF[k] === 'number') {
          const n = Number(s[g][k]);
          if (Number.isFinite(n)) {
            const rg = rangeOf(k);
            L[g][k] = clamp(n, rg[0], rg[1]);
          }
        }
  const pts = c =>
    Array.isArray(c) && c.length >= 2 && c.length <= 12 && c.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))
      ? c.map(p => [clamp(p[0], 0, 1), clamp(p[1], 0, 1)])
      : null;
  for (const k of ['cm', 'cr', 'cg', 'cb']) {
    const c = pts(s[k]);
    if (c) L[k] = c;
  }
  for (const k of ['ts', 'th']) if (Array.isArray(s[k]) && s[k].length >= 2) L[k] = [clamp(+s[k][0] || 0, -0.1, 0.1), clamp(+s[k][1] || 0, -0.1, 0.1)];
  if (Array.isArray(s.mono) && s.mono.length === 3) L.mono = s.mono.map(v => clamp(+v || 0, 0, 1));
  if (Number.isFinite(+s.sat)) L.sat = clamp(+s.sat, -1, 1);
  if (Array.isArray(s.hsl) && s.hsl.length === 8) L.hsl = s.hsl.map(b => [0, 1, 2].map(j => clamp(+(b && b[j]) || 0, -100, 100)));
  L.forImg = r.forImg || null;
  L.added = r.added || 0;
  L.thumb = typeof r.thumb === 'string' && r.thumb.startsWith('data:image/') ? r.thumb : null;
  return L;
}
// at boot: the looks you kept join the strip (family "Yours"); Claude's looks wait for their photo
export async function loadSavedLooks() {
  let recs = [];
  if (LIB.db && LIB.db.objectStoreNames.contains('looks')) {
    try {
      recs = (await libTx('looks', 'readonly', st => st.getAll())) || [];
    } catch (e) {
      recs = [];
    }
  }
  for (const v of LIB.memLooks.values()) recs.push(v);
  recs.sort((a, b) => (a.added || 0) - (b.added || 0));
  let n = 0;
  for (const r of recs) {
    const L = lookFromRec(r);
    if (!L || LOOKS.some(l => l.id === L.id) || (VIBE.byImg[L.forImg] || []).some(l => l.id === L.id)) continue;
    n++;
    if (L.forImg) (VIBE.byImg[L.forImg] = VIBE.byImg[L.forImg] || []).push(L);
    else {
      LOOKS.push(L);
      addProLookTile(L);
    }
  }
  attachPhotoLooks(S.cur);
  if (state.SL) hooks.buildCells();
  queueLooks();
  if (S.cur && /^(my|cl)-/.test(state.P.look)) {
    syncAll();
    invalidate(1);
  }
  __last.savedLooks = n;
  return n;
}
const VIBE = { byImg: {}, busy: false };
const imgLookKey = I => (I ? I.dbid || (I.kind === 'sample' || I.kind === 'demo' ? I.kind + ':' + I.key : null) : null);
export function attachPhotoLooks(I) {
  const k = imgLookKey(I);
  if (!I || !k || I.claudeLooks || !VIBE.byImg[k]) return;
  I.claudeLooks = VIBE.byImg[k];
  hooks.registerClaudeLooks(I);
}
export function persistPhotoLooks(I) {
  const k = imgLookKey(I);
  if (!k || !I.claudeLooks) return;
  VIBE.byImg[k] = I.claudeLooks;
  I.claudeLooks.forEach((L, i) => {
    L.forImg = k;
    L.added = Date.now() + i;
    saveLook(L);
  });
}
// the Pro look grid gains a tile for each kept look
function addProLookTile(L) {
  const grid = $('#look-grid');
  if (!grid || grid.querySelector('[data-look="' + CSS.escape(L.id) + '"]')) return;
  const t = el('button', 'look mine');
  t.type = 'button';
  t.dataset.look = L.id;
  const cv = el('canvas');
  cv.width = 168;
  cv.height = 112;
  hooks.lookCanvas[L.id] = cv;
  const sp = el('span', null, L.name);
  sp.appendChild(el('em', null, L.tag));
  t.append(cv, sp);
  t.onclick = () => {
    if (state.P.look === L.id) return;
    state.P.look = L.id;
    state.P.lookAmt = LOOK_AMT0;
    state.P.lookMood = 0;
    syncAll();
    invalidate(1);
    commit('Look: ' + L.name);
  };
  grid.appendChild(t);
}
// the whole flow, without UI: measure, build, refine with Claude when there is one, keep, apply
export async function makeVibe(file, say) {
  say = say || (() => {});
  if (!S.cur || !S.cur.proxy) {
    say('Open a photo first.');
    return null;
  }
  let ref;
  try {
    ref = await hooks.statsOfBlob(file, 360);
  } catch (e) {
    say('That file could not be read as a picture.');
    return null;
  }
  const pr = S.cur.proxy,
    tgt = hooks.zoneStats(pr.px, pr.w, pr.h),
    d = lookTransfer(ref.st, tgt);
  const n0 = vibeName(d);
  const L = lookFromRecipe(d, 'my-' + uid(), n0, 'matched from a picture');
  // the overall cast: the mean OKLab shift of the three tone zones becomes warmth and tint, so a warm still really warms a blue sky
  {
    let da = 0,
      db = 0;
    for (let i = 0; i < 3; i++) {
      da += (ref.st.zones[i][0] - tgt.zones[i][0]) / 3;
      db += (ref.st.zones[i][1] - tgt.zones[i][1]) / 3;
    }
    const t = Math.round(clamp((db / 0.04) * 30, -45, 45)),
      ti = Math.round(clamp((da / 0.04) * 12, -20, 20));
    if (Math.abs(t) > 2) L.adj.temp = t;
    if (Math.abs(ti) > 2) L.adj.tint = ti;
  }
  try {
    L.thumb = ref.canvas.toDataURL('image/jpeg', 0.7);
  } catch (e) {}
  let by = 'page',
    err = null,
    applied = [];
  if (S.sample) {
    say(AI() + ' is looking at the reference and your photo…');
    try {
      const refBlob = await blobOf(ref.canvas, 0.85),
        me = await renditionBlob(512);
      const r = await hooks.claudeJSON(
        'Image 1 is a reference picture whose colour and mood a person wants. Image 2 is their photo. The editor measured the reference and built a look from it: ' +
          JSON.stringify({
            tone_curve: d.curve.rgb,
            split_tone_shadows: d.grade.sh,
            split_tone_highlights: d.grade.hi,
            saturation: d.saturation,
            grain: d.grain,
            vignette: d.vignette,
          }) +
          '.\nRefine it so the photo really feels like the reference: give slider deltas added on top (small, each within about plus or minus 30; exposure within plus or minus 0.6). Sliders: ' +
          ADJ_DOC +
          '.\nKeep skin natural. Name the look (2 or 3 words, evocative, about light and colour, no brand or film names, no quotes) and describe it in one short sentence.\nReply with only JSON: {"name":"...","description":"...","values":{"contrast":6,"temp":-4}}',
        { images: [refBlob, me] },
      );
      const out = refineLook(L, r);
      applied = out.applied;
      by = 'claude';
    } catch (e) {
      err = hooks.clMsg(e);
    }
  }
  LOOKS.push(L);
  await saveLook(L);
  addProLookTile(L);
  cancelTweens();
  state.P.look = L.id;
  state.P.lookAmt = LOOK_AMT0;
  state.P.lookMood = 0;
  syncAll();
  invalidate(1);
  commit('Vibe: ' + L.name);
  shimmer();
  if (state.SL) {
    hooks.buildCells();
    const i = state.SL.looks.findIndex(x => x.id === L.id);
    if (i >= 0) {
      state.SL.pos = i;
      hooks.layoutStrip();
    }
  }
  state.thumbJobs.push({ kind: 'look', look: L.id });
  schedule();
  __last.vibe = { id: L.id, name: L.name, by, err, applied, recipe: d };
  return { L, by, err, applied, refCanvas: ref.canvas };
}
export function openVibe(file) {
  if (!S.cur) return;
  const go = async f => {
    const b = el('div', 'refd'),
      msg = el('p', 'note', 'Measuring the picture…'),
      row = el('div', 'refrow'),
      cvHost = el('div', 'refimg');
    const nm = el('input', 'tin');
    nm.maxLength = 24;
    nm.placeholder = 'Name this look';
    nm.id = 'vibe-name';
    const desc = el('p', 'refdesc');
    b.append(row, msg, nm, desc);
    row.append(cvHost, el('div', 'refarrow', '→'), el('div', 'refme', 'a look tile you keep, now on your photo'));
    const ft = el('div', 'ft'),
      keep = el('button', 'btn pri', 'Keep'),
      drop = el('button', 'btn ln', 'Discard');
    keep.type = drop.type = 'button';
    keep.id = 'vibe-keep';
    drop.id = 'vibe-drop';
    keep.disabled = drop.disabled = true;
    ft.append(drop, keep);
    hooks.openDialog('Match a vibe', b, ft);
    const hi0 = curPhoto().hi,
      r = await makeVibe(f, t => {
        msg.textContent = t;
      });
    if (!r) return;
    r.refCanvas.style.cssText = 'width:100%;height:auto;display:block;border-radius:4px';
    cvHost.appendChild(r.refCanvas);
    nm.value = r.L.name;
    desc.textContent = r.L.tag || '';
    keep.disabled = drop.disabled = false;
    msg.textContent =
      'Tone, split tone, saturation, colour bands, grain and vignette were measured from the picture.' +
      (r.by === 'claude'
        ? ' ' + AI() + ' saw both pictures, refined ' + (r.applied.length ? r.applied.join(', ') : 'nothing') + ' and named it.'
        : r.err
          ? ' ' + r.err
          : S.sample
            ? ''
            : ' (Without ' + AI() + ' the look is measured only.)') +
      ' It is saved in this browser.';
    const rename = () => {
      const v = nm.value.trim();
      if (v && v !== r.L.name) {
        r.L.name = v.slice(0, 24);
        saveLook(r.L);
        if (state.SL) hooks.buildCells();
        const t = document.querySelector('#look-grid [data-look="' + CSS.escape(r.L.id) + '"] span');
        if (t && t.firstChild) t.firstChild.textContent = r.L.name;
      }
    };
    keep.onclick = () => {
      rename();
      hooks.closeDialog();
      toast('Kept: ' + r.L.name + ' (in Looks, under ' + MY_FAM + ')');
    };
    drop.onclick = async () => {
      goHist(hi0);
      await deleteLook(r.L.id);
      const t = document.querySelector('#look-grid [data-look="' + CSS.escape(r.L.id) + '"]');
      if (t) t.remove();
      if (state.SL) hooks.buildCells();
      hooks.closeDialog();
    };
  };
  if (file) go(file);
  else hooks.pickFile(go);
}
// drop a picture on the look strip (or the Pro look grid) to match its vibe
export function wireVibeDrop(host) {
  if (!host) return;
  host.addEventListener('dragover', e => {
    if (e.dataTransfer && [...(e.dataTransfer.items || [])].some(i => i.kind === 'file')) {
      e.preventDefault();
      e.stopPropagation();
      host.classList.add('vdrop');
    }
  });
  host.addEventListener('dragleave', () => host.classList.remove('vdrop'));
  host.addEventListener('drop', e => {
    host.classList.remove('vdrop');
    const f = e.dataTransfer && [...e.dataTransfer.files].find(f => /^image\//.test(f.type));
    if (!f) return;
    e.preventDefault();
    e.stopPropagation();
    openVibe(f);
  });
}
