// A 16-bit PNG writer (docs/roadmap.md: 16-bit export). canvas.toBlob writes 8 bits only, so a 16-bit picture is encoded
// here: Sub-filtered rows, big-endian samples, zlib from CompressionStream('deflate') (stored blocks where a browser has
// none), cut into IDAT chunks. Pixels are sRGB-encoded, as the profile in the iCCP chunk says. The rows are filtered and
// compressed a band at a time and each IDAT goes into a Blob of its own, so beside px only about a band is held. Imports only
// crc32 and the profile.
import { crc32 } from './zip.js';
import { SRGB_ICC } from '../srgb-icc.js';

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length),
    v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
// the filtered rows, in bands of whole rows of about 1 MB, each made only when asked for
function* bands(px, w, h, ch) {
  const bpp = ch * 2,
    rowLen = w * bpp,
    per = Math.max(1, Math.min(h, Math.floor((1 << 20) / (rowLen + 1))));
  for (let y0 = 0; y0 < h; y0 += per) {
    const n = Math.min(per, h - y0),
      buf = new Uint8Array(n * (rowLen + 1));
    for (let r = 0; r < n; r++) {
      const ro = r * (rowLen + 1),
        po = (y0 + r) * w * ch;
      buf[ro] = 1; // Sub: each byte less the one bpp bytes before it
      for (let i = 0; i < w * ch; i++) {
        const v = px[po + i];
        buf[ro + 1 + i * 2] = v >> 8;
        buf[ro + 2 + i * 2] = v & 255;
      }
      for (let i = rowLen - 1; i >= bpp; i--) buf[ro + 1 + i] = (buf[ro + 1 + i] - buf[ro + 1 + i - bpp]) & 255;
    }
    yield buf;
  }
}
// gathers zlib bytes, as they come, into IDAT chunks of at most 1 MB; each chunk goes into a Blob at once, out of the page's heap
function idatWriter() {
  const buf = new Uint8Array(1 << 20),
    out = /** @type {Blob[]} */ ([]);
  let len = 0;
  const flush = () => {
    if (len) out.push(new Blob([pngChunk('IDAT', buf.subarray(0, len))]));
    len = 0;
  };
  return {
    push(/** @type {Uint8Array} */ p) {
      for (let i = 0; i < p.length;) {
        const n = Math.min(p.length - i, buf.length - len);
        buf.set(p.subarray(i, i + n), len);
        len += n;
        i += n;
        if (len === buf.length) flush();
      }
    },
    end() {
      flush();
      return out;
    },
  };
}
// zlib through stored (uncompressed) deflate blocks, for browsers without CompressionStream; total: the bytes in src
function stored(src, total, emit) {
  emit(new Uint8Array([0x78, 0x01]));
  let a = 1,
    b = 0,
    left = total;
  for (const p of src) {
    for (let i = 0; i < p.length; i++) {
      a = (a + p[i]) % 65521;
      b = (b + a) % 65521;
    }
    for (let i = 0; i < p.length; i += 65535) {
      const n = Math.min(65535, p.length - i),
        h = new Uint8Array(5);
      left -= n;
      h[0] = left ? 0 : 1; // the last block of the stream says so
      h[1] = n & 255;
      h[2] = n >> 8;
      h[3] = ~n & 255;
      h[4] = (~n >> 8) & 255;
      emit(h);
      emit(p.subarray(i, i + n));
    }
  }
  const ad = new Uint8Array(4);
  new DataView(ad.buffer).setUint32(0, ((b << 16) | a) >>> 0);
  emit(ad);
}
// the sRGB profile as an iCCP chunk: its name, 0, the compression method (0), then a zlib stream. Stored blocks do: deflating
// 1 KB would save a couple of hundred bytes and need the async stream that some browsers lack
export function iccpChunk() {
  const d = [0x73, 0x52, 0x47, 0x42, 0, 0]; // 'sRGB'
  stored([SRGB_ICC], SRGB_ICC.length, p => d.push(...p));
  return pngChunk('iCCP', new Uint8Array(d));
}
async function deflate(src, emit) {
  const cs = new CompressionStream('deflate'),
    w = cs.writable.getWriter(),
    r = cs.readable.getReader();
  const reading = (async () => {
    for (;;) {
      const { done, value } = await r.read();
      if (done) return;
      emit(value);
    }
  })();
  // rejects when the reading does: a write or the close then stops waiting for a reader that has gone
  const broken = new Promise((_, rej) => reading.catch(rej));
  broken.catch(() => {});
  try {
    for (const p of src) await Promise.race([w.write(p), broken]);
    await Promise.race([w.close(), broken]);
    await reading;
  } catch (e) {
    // let go of both ends; already failed here, so what they say to this is of no interest
    r.cancel(e).catch(() => {});
    w.abort(e).catch(() => {});
    throw e;
  }
}
// px: Uint16Array, w x h x ch (3: RGB, 4: RGBA), 0..65535. o.raw forces stored blocks; o.meta: ready chunks to place after
// IHDR. Returns a Blob (image/png).
export async function encodePng16(px, w, h, ch, o) {
  o = o || {};
  const ihdr = new Uint8Array(13),
    v = new DataView(ihdr.buffer);
  v.setUint32(0, w);
  v.setUint32(4, h);
  ihdr[8] = 16;
  ihdr[9] = ch === 4 ? 6 : 2;
  let idat = /** @type {Blob[] | null} */ (null);
  if (!o.raw && typeof CompressionStream === 'function')
    try {
      const out = idatWriter();
      await deflate(bands(px, w, h, ch), out.push);
      idat = out.end();
    } catch (e) {
      console.warn('png compression', e); // a failed stream still gives a valid, larger file
    }
  if (!idat) {
    const out = idatWriter(); // afresh: none of a failed attempt's chunks
    stored(bands(px, w, h, ch), h * (w * ch * 2 + 1), out.push);
    idat = out.end();
  }
  return new Blob([new Uint8Array(SIG), pngChunk('IHDR', ihdr), ...(o.meta || []), iccpChunk(), ...idat, pngChunk('IEND', new Uint8Array(0))], {
    type: 'image/png',
  });
}
