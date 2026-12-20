// A 16-bit PNG writer (docs/roadmap.md: 16-bit export). canvas.toBlob writes 8 bits only, so a 16-bit picture is encoded
// here: Sub-filtered rows, big-endian samples, zlib from CompressionStream('deflate') (stored blocks where a browser has
// none), cut into IDAT chunks. Pixels are sRGB-encoded, as the sRGB chunk says. Imports only crc32.
import { crc32 } from './zip.js';

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length),
    v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
// zlib through stored (uncompressed) deflate blocks, for browsers without CompressionStream
function stored(parts) {
  const out = [new Uint8Array([0x78, 0x01])];
  let a = 1,
    b = 0;
  const blocks = [];
  for (const p of parts) {
    for (let i = 0; i < p.length; i++) {
      a = (a + p[i]) % 65521;
      b = (b + a) % 65521;
    }
    blocks.push(p);
  }
  const all = new Uint8Array(blocks.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of blocks) {
    all.set(p, o);
    o += p.length;
  }
  for (let i = 0; i < all.length || i === 0; i += 65535) {
    const n = Math.min(65535, all.length - i),
      h = new Uint8Array(5);
    h[0] = i + n >= all.length ? 1 : 0;
    h[1] = n & 255;
    h[2] = n >> 8;
    h[3] = ~n & 255;
    h[4] = (~n >> 8) & 255;
    out.push(h, all.subarray(i, i + n));
  }
  const ad = new Uint8Array(4);
  new DataView(ad.buffer).setUint32(0, ((b << 16) | a) >>> 0);
  out.push(ad);
  return out;
}
async function deflate(parts) {
  const cs = new CompressionStream('deflate'),
    w = cs.writable.getWriter(),
    r = cs.readable.getReader(),
    out = [];
  const reading = (async () => {
    for (;;) {
      const { done, value } = await r.read();
      if (done) return;
      out.push(value);
    }
  })();
  try {
    for (const p of parts) await w.write(p);
    await w.close();
    await reading;
  } catch (e) {
    reading.catch(() => {}); // already failed here; nothing else should report it
    throw e;
  }
  return out;
}
// px: Uint16Array, w x h x ch (3: RGB, 4: RGBA), 0..65535. o.raw forces stored blocks. Returns a Blob (image/png).
export async function encodePng16(px, w, h, ch, o) {
  o = o || {};
  const bpp = ch * 2,
    rowLen = w * bpp,
    per = Math.max(1, Math.min(h, Math.floor((1 << 20) / (rowLen + 1))));
  const parts = [];
  for (let y0 = 0; y0 < h; y0 += per) {
    const n = Math.min(per, h - y0),
      buf = new Uint8Array(n * (rowLen + 1));
    for (let r = 0; r < n; r++) {
      const ro = r * (rowLen + 1),
        po = (y0 + r) * w * ch,
        cur = i => px[po + i];
      buf[ro] = 1; // Sub: each byte less the one bpp bytes before it
      for (let i = 0; i < w * ch; i++) {
        const v = cur(i);
        buf[ro + 1 + i * 2] = v >> 8;
        buf[ro + 2 + i * 2] = v & 255;
      }
      for (let i = rowLen - 1; i >= bpp; i--) buf[ro + 1 + i] = (buf[ro + 1 + i] - buf[ro + 1 + i - bpp]) & 255;
    }
    parts.push(buf);
  }
  let z;
  if (o.raw || typeof CompressionStream !== 'function') z = stored(parts);
  else
    try {
      z = await deflate(parts);
    } catch (e) {
      z = stored(parts); // a failed stream still gives a valid, larger file
    }
  const ihdr = new Uint8Array(13),
    v = new DataView(ihdr.buffer);
  v.setUint32(0, w);
  v.setUint32(4, h);
  ihdr[8] = 16;
  ihdr[9] = ch === 4 ? 6 : 2;
  const out = [new Uint8Array(SIG), chunk('IHDR', ihdr), chunk('sRGB', new Uint8Array([0]))];
  // IDATs of at most 1 MB, from the compressed pieces as they come
  let cur = [],
    len = 0;
  const flush = () => {
    if (!len) return;
    const d = new Uint8Array(len);
    let o2 = 0;
    for (const c of cur) {
      d.set(c, o2);
      o2 += c.length;
    }
    out.push(chunk('IDAT', d));
    cur = [];
    len = 0;
  };
  for (const c of z) {
    for (let i = 0; i < c.length; i += 1 << 20) {
      const s = c.subarray(i, i + (1 << 20));
      if (len + s.length > 1 << 20) flush();
      cur.push(s);
      len += s.length;
    }
  }
  flush();
  out.push(chunk('IEND', new Uint8Array(0)));
  return new Blob(out, { type: 'image/png' });
}
