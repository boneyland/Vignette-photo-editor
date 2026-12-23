// Pro folders, the sidebar and its two dialogs: the folder list in the library, Rescan, Reconnect, Re-link, Sidecars and
// Unlink (docs/es-modules-migration.md, step 4.10). Moved out of vignette.js without changes; the logic is in app/folders.js.
import {
  saveRoot,
  SIDE_EXT,
  sidecarQueue,
  dropImages,
  FOLD,
  addFolder,
  rescanRoot,
  pickFolderInput,
  serverFolderHidden,
  hideServerFolder,
  showServerFolder,
  folderSupport,
} from '../app/folders.js';
import { el, icon } from '../core/util.js';
import { APP_NAME } from '../core/constants.js';
import { closeDialog, openDialog } from './actions.js';
import { S, LIB } from '../core/state.js';
import { recipeDiff } from '../core/model.js';
import { curP } from '../app/photos.js';
import { dbDel } from '../app/library.js';
import { LV, syncLibButton, renderLibrary, libVisible } from './library.js';
import { renderStrip } from './panels.js';
import { appEl } from '../app/render.js';
import { CMD_EXTRA } from './palette.js';
import { toast } from './toast.js';

export function sidecarDialog(root) {
  if (root.sidecars) {
    root.sidecars = false;
    saveRoot(root);
    syncFolders();
    toast('Sidecar files off. Files already written stay in the folder.');
    return;
  }
  const b = el('div');
  b.append(
    el(
      'p',
      null,
      APP_NAME +
        ' can write a small text file next to each photo you edit in ' +
        root.name +
        ', named like photo.jpg' +
        SIDE_EXT +
        ', holding the recipe, the stars and the flag.',
    ),
    el(
      'p',
      'note',
      'Your photos are never changed. Another computer that links this folder reads the edits back. Virtual copies are not written. The browser will ask to allow changes in this folder.',
    ),
  );
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri', 'Write sidecars');
  go.type = 'button';
  go.id = 'side-go';
  ft.appendChild(go);
  go.onclick = async () => {
    go.disabled = true;
    let ok = false;
    try {
      const p = await root.handle.requestPermission({ mode: 'readwrite' });
      root.wperm = p;
      ok = p === 'granted';
    } catch (e) {}
    closeDialog();
    if (!ok) {
      toast('Not allowed: sidecar files stay off.');
      return;
    }
    root.sidecars = true;
    saveRoot(root);
    syncFolders();
    toast('Edits in ' + root.name + ' are now written next to the photos.');
    for (const img of S.lib) if (img.lib.fsrc && img.lib.fsrc.root === root.id && Object.keys(recipeDiff(curP(img))).length) sidecarQueue(img);
  };
  openDialog('Write sidecar files?', b, ft);
  go.focus();
}
export function unlinkDialog(root) {
  const n = S.lib.filter(i => i.lib.fsrc && i.lib.fsrc.root === root.id).length;
  const b = el('div');
  b.append(
    el(
      'p',
      null,
      'The ' +
        n.toLocaleString('en-US') +
        (n === 1 ? ' photo' : ' photos') +
        ' from ' +
        root.name +
        ' leave the library, with the edits made here' +
        (root.sidecars ? ' (sidecar files already written stay next to the photos)' : '') +
        '.',
    ),
    el('p', 'note', 'The files in the folder are not touched.'),
  );
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri danger', 'Unlink');
  go.type = 'button';
  go.id = 'unlink-go';
  ft.appendChild(go);
  go.onclick = async () => {
    go.disabled = true;
    await removeRoot(root);
    closeDialog();
  };
  openDialog('Unlink ' + root.name + '?', b, ft);
}
export async function removeRoot(root) {
  if (!FOLD.roots.includes(root)) return; // gone since the dialog opened: a listing that failed, or a second click
  // out of the list before the first wait: a scan still running stops at its next step, and adds nothing after the photos taken here
  FOLD.roots.splice(FOLD.roots.indexOf(root), 1);
  if (root.mode === 'server') hideServerFolder(root);
  if (LV.folder && LV.folder.root === root.id) LV.folder = null;
  // one pass and a few transactions, not some per photo, so unlinking thousands of photos is quick
  await dropImages(new Set(S.lib.filter(i => i.lib.fsrc && i.lib.fsrc.root === root.id)));
  for (const k of [...FOLD.files.keys()]) if (k.startsWith(root.id + '/')) FOLD.files.delete(k);
  for (const k of [...FOLD.handles.keys()]) if (k.startsWith(root.id + '/')) FOLD.handles.delete(k);
  // unless it is back already: the server's folder keeps its id
  if (!FOLD.roots.some(r => r.id === root.id)) {
    dbDel('folders', root.id);
    dbDel('folders', root.id + ':h');
  }
  renderStrip();
  syncLibButton();
  renderLibrary();
  syncFolders();
  toast('Unlinked ' + root.name + '. The files in the folder are untouched.');
}
export function buildFolderSide(L) {
  const side = el('aside', 'lside');
  side.id = 'lib-side';
  side.setAttribute('aria-label', 'Folders');
  LIB.side = side;
  L.classList.add('has-side');
  L.insertBefore(side, L.querySelector('.lgrid'));
  syncFolders();
}
export function syncFolders() {
  const s = LIB.side;
  if (!s) return;
  s.textContent = '';
  const pro = appEl.dataset.mode === 'pro';
  s.hidden = !pro && !FOLD.roots.length;
  const L = /** @type {HTMLElement} made with the sidebar */ (LIB.el);
  L.classList.toggle('side-on', !s.hidden);
  const lh = /** @type {HTMLElement} */ (L.querySelector('.lhd'));
  if (lh && lh.offsetHeight) L.style.setProperty('--sidetop', lh.offsetHeight + 'px');
  const hd = el('div', 'ls-h');
  hd.append(el('b', null, 'Folders'));
  const add = el('button', 'btn ln sm');
  add.type = 'button';
  add.id = 'folder-add';
  add.append(icon('folder'), el('span', null, 'Add folder'));
  add.onclick = addFolder;
  hd.appendChild(add);
  s.appendChild(hd);
  const all = el('button', 'ls-i' + (!LV.folder ? ' on' : ''));
  all.type = 'button';
  all.append(el('span', null, 'All photos'), el('i', null, String(S.lib.length)));
  all.onclick = () => {
    LV.folder = null;
    renderLibrary();
    syncFolders();
  };
  s.appendChild(all);
  for (const r of FOLD.roots) {
    const box = el('div', 'ls-root');
    box.dataset.root = r.id;
    const head = el('button', 'ls-i root' + (LV.folder && LV.folder.root === r.id && !LV.folder.path ? ' on' : ''));
    head.type = 'button';
    head.append(icon('folder'), el('span', null, r.name), el('i', null, String(r.count || 0)));
    if (r.dir) head.title = r.dir;
    head.onclick = () => {
      LV.folder = { root: r.id, path: '' };
      renderLibrary();
      syncFolders();
    };
    box.appendChild(head);
    const st = el('div', 'ls-st'),
      elsewhere = r.mode === 'server' && r.perm !== 'granted' && FOLD.roots.some(x => x.mode === 'server' && x.perm === 'granted');
    st.textContent =
      (r.mode === 'server'
        ? r.perm === 'granted'
          ? 'Shared by the local server'
          : elsewhere
            ? 'Offline: the local server shares another folder'
            : 'Local server not reachable'
        : r.mode === 'live'
          ? r.perm === 'granted'
            ? 'Live link'
            : 'Live link, needs your OK again'
          : 'Snapshot') +
      (r.rawN ? ' · ' + r.rawN + ' RAW' : '') +
      (r.twins ? ' (' + r.twins + ' JPEG twins hidden)' : '') +
      (r.skipped ? ' · ' + r.skipped + ' other files skipped' : '') +
      (r.missing ? ' · ' + r.missing + ' missing' : '') +
      (FOLD.q.length && FOLD.pumping ? ' · thumbnails ' + FOLD.q.length + ' to go' : '');
    if (r.busy) st.textContent = r.busy;
    box.appendChild(st);
    if (elsewhere) box.appendChild(el('p', 'ls-note', 'Its photos and edits are kept. To open them, start the server with this folder.'));
    if (r.mode === 'snapshot') box.appendChild(el('p', 'ls-note', 'This browser view cannot keep a live link; choose the folder again to refresh.'));
    if (r.mode === 'live' && r.kept === false)
      box.appendChild(el('p', 'ls-note', 'This browser could not keep the link: after a reload it will need choosing again.'));
    const acts = el('div', 'ls-acts');
    const btn = (label, fn, id) => {
      const b = el('button', 'chip', label);
      b.type = 'button';
      if (id) b.id = id + '-' + r.id;
      b.onclick = fn;
      acts.appendChild(b);
      return b;
    };
    if (r.mode === 'server') btn('Rescan', () => rescanRoot(r), 'folder-rescan');
    else if (r.mode === 'live' && r.perm !== 'granted') btn('Reconnect', () => rescanRoot(r), 'folder-reconnect');
    else if (r.mode === 'live') btn('Rescan', () => rescanRoot(r), 'folder-rescan');
    else btn('Re-link', () => pickFolderInput(r), 'folder-relink');
    if (r.mode === 'live') {
      const sc = btn(r.sidecars ? 'Sidecars on' : 'Sidecars', () => sidecarDialog(r), 'folder-side');
      sc.classList.toggle('on', !!r.sidecars);
      sc.title = 'Write edits next to the photos (photo.jpg' + SIDE_EXT + ')';
    }
    btn('Unlink', () => unlinkDialog(r), 'folder-unlink');
    box.appendChild(acts);
    // RAW files are ordinary photos now (developed by the RAW engine); nothing to explain here
    // the tree, two levels open, with counts
    const tree = el('div', 'ls-tree');
    const walk = (node, depth) => {
      for (const k of [...node.kids.values()].sort((a, b) => a.name.localeCompare(b.name))) {
        const it = el('button', 'ls-i ls-sub' + (LV.folder && LV.folder.root === r.id && LV.folder.path === k.path ? ' on' : ''));
        it.type = 'button';
        it.style.paddingLeft = 14 + depth * 12 + 'px';
        it.append(el('span', null, k.name), el('i', null, String(k.n)));
        it.onclick = () => {
          LV.folder = { root: r.id, path: k.path };
          renderLibrary();
          syncFolders();
        };
        tree.appendChild(it);
        if (depth < 6) walk(k, depth + 1);
      }
    };
    if (r.tree) walk(r.tree, 0);
    box.appendChild(tree);
    s.appendChild(box);
  }
  if (serverFolderHidden()) {
    const b = el('button', 'chip', 'Show the photos folder');
    b.type = 'button';
    b.id = 'folder-server-show';
    b.onclick = showServerFolder;
    s.appendChild(b);
  }
  const sup = folderSupport();
  const ft = el('p', 'ls-sup');
  ft.id = 'folder-support';
  ft.textContent =
    'Folder access here: ' +
    (sup.live
      ? sup.framed
        ? 'live link if this frame allows it, otherwise choose-again'
        : 'live link'
      : sup.fallback
        ? 'choose again to refresh (no live link in this view)'
        : 'not available') +
    '.';
  s.appendChild(ft);
}
export const inFolder = img => {
  const f = LV.folder;
  if (!f) return true;
  const s = img.lib.fsrc;
  return !!s && s.root === f.root && (!f.path || s.path === f.path || s.path.startsWith(f.path + '/'));
};

CMD_EXTRA.push(() =>
  libVisible()
    ? [
        { g: 'Library', name: 'Add folder…', keys: '', run: addFolder },
        {
          g: 'Library',
          name: 'Test folder access',
          keys: '',
          run: () => {
            const r = folderSupport();
            toast('Folder access: ' + r.path + '. Live picker ' + (r.live ? 'present' : 'absent') + (r.framed ? ', in a frame' : '') + '.', 4200);
          },
        },
      ]
    : [],
);
