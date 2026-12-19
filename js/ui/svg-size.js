// The dialog that asks what size to open an SVG at (moved out of js/vignette.js, step 4.11).
import { el } from '../core/util.js';
import { appEl } from '../app/render.js';
import { svgDoc, svgSize, svgMax } from '../app/formats.js';
import { openDialog, closeDialog } from './actions.js';

// asks the size to open an SVG at, as its long edge in px; resolves 0 if the dialog is closed
export async function svgSizeDialog(f) {
  const d = await svgDoc(f),
    max = svgMax(),
    def = Math.max(...svgSize(d));
  return new Promise(res => {
    let done = false;
    const fin = v => {
      if (done) return;
      done = true;
      mo.disconnect();
      res(v);
    };
    const b = el('div'),
      inp = el('input', 'tin');
    inp.type = 'number';
    inp.min = 16;
    inp.max = max;
    inp.step = 1;
    inp.value = def;
    inp.id = 'svg-long';
    inp.setAttribute('aria-label', 'Long edge in pixels');
    const val = () => Math.max(16, Math.min(max, Math.round(+inp.value || def))),
      sz = el('p', 'note num');
    const upd = () => {
      const [w, h] = svgSize(d, val());
      sz.textContent = w + ' × ' + h + ' px';
    };
    const ch = el('div', 'lchips');
    [1000, 2000, 4000, 6000, 8000]
      .filter(v => v <= max)
      .forEach(v => {
        const c = el('button', 'lchip', v + ' px');
        c.type = 'button';
        c.onclick = () => {
          inp.value = v;
          upd();
        };
        ch.appendChild(c);
      });
    b.append(
      el(
        'p',
        'note',
        'A vector picture has no pixels of its own. Choose the size to draw it at, as its long edge: it stays sharp up to that size, and exports at it.',
      ),
      ch,
      inp,
      sz,
    );
    const ft = el('div', 'ft'),
      go = el('button', 'btn pri', 'Open');
    go.type = 'button';
    go.id = 'svg-go';
    const ok = () => {
      const v = val();
      fin(v);
      closeDialog();
    };
    go.onclick = ok;
    ft.appendChild(go);
    inp.oninput = upd;
    inp.onkeydown = e => {
      if (e.key === 'Enter') ok();
    };
    upd();
    const dl = openDialog('Open ' + (f.name || 'the SVG') + ' at', b, ft);
    inp.focus();
    inp.select();
    const mo = new MutationObserver(() => {
      if (!dl.isConnected) fin(0);
    });
    mo.observe(appEl, { childList: true });
  });
}
