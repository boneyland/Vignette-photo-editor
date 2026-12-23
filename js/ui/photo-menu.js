// Reset, delete and paste onto many photos, and the ⋯ menu on a filmstrip thumbnail or library tile. Moved out of vignette.js without changes.

import { $, el, icon } from '../core/util.js';
import { S, state } from '../core/state.js';
import { newP, recipeDiff } from '../core/model.js';
import { appEl, cancelTweens } from '../app/render.js';
import { commit, pushStep, setP } from '../app/history.js';
import { libDirty, libSave } from '../app/library.js';
import { histReady, histFree } from '../app/hist-store.js';
import { asleep } from '../app/mask-px.js';
import { closeImage } from '../app/photos.js';
import { CLIP_DEFAULT, closeDialog, copySettings, groupList, openDialog, pasteSettings } from './actions.js';
import { toast } from './toast.js';
import { hooks } from '../core/hooks.js';

// ---- reset, delete, and the same on many photos from the library ------------------------------------------------
// has this photo been touched at all? (develop, crop, masks, heal spots, frame, text)
export function edited(img) {
  const p = img === S.cur ? state.P : img.P;
  return !!p && (Object.keys(recipeDiff(p)).length > 0 || p.masks.length > 0 || (p.layers || []).length > 0 || (p.spots || []).length > 0);
}
// back to the photo as it came in: one undo step, so Undo brings everything back
export function resetEdits() {
  if (!S.cur) return;
  if (!edited(S.cur)) {
    toast('No edits on this photo yet');
    return;
  }
  cancelTweens();
  setP(newP());
  S.textSel = -1;
  commit('Reset edits');
  toast('Edits reset. Undo brings them back.', 2600);
}
// a library photo is deleted from this device after a confirmation; a sample is just taken out of the strip
export function deletePhoto(img) {
  img = img || S.cur;
  if (!img) return;
  if (img.dbid && S.lib.indexOf(img) >= 0) {
    hooks.libDeleteDialog([img]);
    return;
  }
  if (S.imgs.length < 2) {
    toast('This is the only photo open');
    return;
  }
  closeImage(img);
  toast('Removed ' + img.name + ' from this session');
}
export function pasteMany(list) {
  if (!S.clipP) {
    toast('Nothing copied yet');
    return;
  }
  if (!list.length) return;
  const still = hooks.libStill(list),
    on = new Set(S.clipGroups || CLIP_DEFAULT),
    b = el('div');
  b.append(
    el(
      'p',
      'note',
      'Paste these groups' +
        (S.clipFrom ? ' from ' + S.clipFrom : '') +
        ' onto ' +
        (list.length === 1 ? list[0].name : list.length + ' photos') +
        '. Each photo keeps its own history, so Undo on a photo takes its paste back.',
    ),
    groupList(on, recipeDiff(S.clipP), S.clipGroups),
  );
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri', list.length === 1 ? 'Paste' : 'Paste onto ' + list.length);
  go.type = 'button';
  go.id = 'lib-paste-go';
  ft.appendChild(go);
  go.onclick = () => {
    const g = [...on];
    S.clipGroups = g;
    const now = still();
    closeDialog();
    if (!now.length) return;
    const n = hooks.applySync({ P: S.clipP, name: S.clipFrom || 'copied edits' }, now, g, 'Paste edits');
    hooks.renderLibrary();
    toast('Pasted onto ' + n + (n === 1 ? ' photo' : ' photos'));
  };
  openDialog('Paste edits', b, ft);
  go.focus();
}
export function resetMany(list) {
  const todo = list.filter(edited);
  if (!todo.length) {
    toast(list.length === 1 ? 'No edits on this photo yet' : 'No edits on these photos yet');
    return;
  }
  const still = hooks.libStill(todo),
    b = el('div');
  b.appendChild(
    el(
      'p',
      'note',
      'Put ' +
        (todo.length === 1 ? todo[0].name : todo.length + ' photos') +
        ' back the way ' +
        (todo.length === 1 ? 'it' : 'they') +
        ' came in: develop, crop, masks, heal spots, frame and text. Each photo keeps its history, so Undo on a photo brings its edits back.',
    ),
  );
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri', 'Reset ' + (todo.length === 1 ? 'edits' : todo.length + ' photos'));
  go.type = 'button';
  go.id = 'lib-reset-go';
  ft.appendChild(go);
  go.onclick = async () => {
    const now = still();
    if (!now.length) return closeDialog();
    go.disabled = true;
    const unread = [];
    for (const img of now) {
      const ready = await histReady(img); // the photo's steps from earlier visits, so Undo can bring its edits back; one photo at a time, as a history can be tens of MB
      if (!ready && asleep(img.P)) {
        unread.push(img.name); // reset, its masks would be in no stored step
        continue;
      }
      if (img === S.cur) {
        cancelTweens();
        setP(newP());
        commit('Reset edits');
      } else {
        img.P = newP();
        pushStep(img, 'Reset edits');
      }
      libSave(img);
      libDirty(img);
      await histFree(img); // a photo that is not open does not keep its history in memory
    }
    closeDialog();
    hooks.renderLibrary();
    const n = now.length - unread.length;
    toast('Reset ' + n + (n === 1 ? ' photo' : ' photos') + (unread.length ? '. Could not be read just now, so left as before: ' + unread.join(', ') : ''));
  };
  openDialog('Reset edits?', b, ft);
  go.focus();
}

// ---- the ⋯ on a filmstrip thumbnail or a library tile: the same edit actions for that one photo ----------------
export function photoMenu(img, anchor) {
  const old = $('#menu');
  const again = old && old._img === img;
  if (old) old.remove();
  if (again || !img) return;
  const m = el('div');
  m.id = 'menu';
  m.classList.add('pmenu');
  m._img = img;
  m.setAttribute('role', 'menu');
  m.setAttribute('aria-label', img.name);
  const it = (ic, label, fn, id, off) => {
    const b = el('button');
    b.type = 'button';
    b.id = id;
    b.setAttribute('role', 'menuitem');
    b.append(icon(ic), el('span', null, label));
    if (off) b.disabled = true;
    b.onclick = e => {
      e.stopPropagation();
      m.remove();
      fn();
    };
    m.appendChild(b);
    return b;
  };
  m.appendChild(el('div', 'mhead', img.name));
  const isCur = img === S.cur,
    inLib = !!img.dbid && S.lib.indexOf(img) >= 0;
  if (!isCur) it('open', 'Open', () => (inLib ? hooks.libOpen(img) : hooks.openImg(img)), 'pm-open');
  it('copy', 'Copy edits', () => copySettings(null, img), 'pm-copy');
  it('paste', 'Paste edits', () => (isCur ? pasteSettings() : pasteMany([img])), 'pm-paste', !S.clipP);
  it('reset', 'Reset edits', () => (isCur ? resetEdits() : resetMany([img])), 'pm-reset', !edited(img));
  m.appendChild(el('div', 'msep'));
  it('trash', inLib ? 'Delete photo' : 'Remove photo', () => deletePhoto(img), 'pm-del', !inLib && S.imgs.length < 2).classList.add('danger');
  m.style.position = 'fixed';
  m.style.visibility = 'hidden';
  appEl.appendChild(m);
  const a = anchor.getBoundingClientRect(),
    w = m.offsetWidth,
    h = m.offsetHeight,
    W = innerWidth,
    H = innerHeight;
  let x = Math.min(Math.max(8, a.right - w), W - w - 8),
    y = a.bottom + 6;
  if (y + h > H - 8) y = Math.max(8, a.top - h - 6);
  m.style.left = x + 'px';
  m.style.top = y + 'px';
  m.style.right = 'auto';
  m.style.visibility = '';
  m.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      m.remove();
      anchor.focus();
    }
  });
  const f = m.querySelector('button:not(:disabled)');
  if (f) f.focus({ preventScroll: true });
}
// the ⋯ button itself; pointer events stop here so a long press or a tile tap underneath does not fire
export function moreBtn(img, cls) {
  const b = el('button', cls);
  b.type = 'button';
  b.appendChild(icon('more'));
  b.setAttribute('aria-label', 'More for ' + img.name);
  b.setAttribute('aria-haspopup', 'menu');
  b.addEventListener('pointerdown', e => e.stopPropagation());
  b.addEventListener('pointerup', e => e.stopPropagation());
  b.onclick = e => {
    e.stopPropagation();
    e.preventDefault();
    photoMenu(img, b);
  };
  b.onkeydown = e => e.stopPropagation();
  return b;
}
