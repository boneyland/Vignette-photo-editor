// Decodes TIFF and HEIF/HEIC off the page with js/formats.js; the decoders load on first use.
// in: { id, kind: 'tiff' | 'heif', buf, o }   out: { id, ok, r } or { id, ok: false, err }
const BASE = new URL('../', self.location.href).href;
importScripts(BASE + 'js/formats.js');
self.onmessage = async e => {
  const { id, kind, buf, o } = e.data || {};
  try {
    await self.VignetteFormats.load(kind, BASE);
    const r = kind === 'tiff' ? self.VignetteFormats.tiff(buf, o) : await self.VignetteFormats.heif(buf, { ...o, base: BASE });
    self.postMessage({ id, ok: true, r }, [r.rgba.buffer].concat(r.lin ? [r.lin.buffer] : []));
  } catch (err) { self.postMessage({ id, ok: false, err: String(err && err.message || err), load: !!(err && /load/i.test(err.message || '')) }); }
};
