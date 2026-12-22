// Decodes TIFF and HEIF/HEIC off the page with js/formats.js; the decoders load on first use.
// in: { id, kind: 'tiff' | 'heif', buf, o }   out: { id, ok, r } or { id, ok: false, err, told }
// A module worker.
import { VignetteFormats } from './formats.js';
const BASE = new URL('../', self.location.href).href;
self.onmessage = async e => {
  const { id, kind, buf, o } = e.data || {};
  try {
    await VignetteFormats.load(kind, BASE);
    const r = kind === 'tiff' ? VignetteFormats.tiff(buf, o) : await VignetteFormats.heif(buf, { ...o, base: BASE });
    self.postMessage(
      { id, ok: true, r },
      [r.rgba, r.lin, r.alpha].flatMap(a => (a ? [a.buffer] : [])),
    );
  } catch (err) {
    self.postMessage({ id, ok: false, err: String((err && err.message) || err), told: !!(err && err.told), load: !!(err && /load/i.test(err.message || '')) });
  }
};
