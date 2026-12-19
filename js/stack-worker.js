// Runs js/stack.js (and js/superres.js, for a run with o.scale above 1) off the page. Messages: { id, cmd: 'new' | 'add' |
// 'run' | 'free', ... }; replies { id, ok, r | err }, and { id, progress } while a run goes. A run replies with the report
// and the merged picture as a 16-bit TIFF.
// A module worker.
import { VignetteStack } from './stack.js';
import './superres.js';
/** @type {any} */
let job = null;
onmessage = async e => {
  const m = e.data || {};
  try {
    if (m.cmd === 'new') {
      job = new VignetteStack.Job(m.o);
      postMessage({ id: m.id, ok: true });
    } else if (m.cmd === 'add') {
      if (!job) throw new Error('no stack started');
      postMessage({ id: m.id, ok: true, r: job.add(new Uint8Array(m.buf), m.w, m.h, m.name) });
    } else if (m.cmd === 'run') {
      if (!job) throw new Error('no stack started');
      const prog = p => postMessage({ id: m.id, progress: p });
      if (m.o && m.o.scale > 1) {
        const r = await job.superres(m.o, prog);
        job = null;
        postMessage({ id: m.id, ok: true, r: { report: r.report, w: r.w, h: r.h, tif: r.tif } }, [r.tif.buffer]);
        return;
      }
      const r = job.run(m.o, prog);
      job = null;
      postMessage({ id: m.id, progress: { stage: 'save' } });
      const tif = await VignetteStack.tiff16(r.px, r.w, r.h);
      postMessage({ id: m.id, ok: true, r: { report: r.report, w: r.w, h: r.h, tif } }, [tif.buffer]);
    } else if (m.cmd === 'free') {
      job = null;
      postMessage({ id: m.id, ok: true });
    }
  } catch (err) {
    if (m.cmd === 'run') job = null;
    postMessage({ id: m.id, ok: false, err: String((err && err.message) || err), report: err && err.report });
  }
};
