// zlib through stored (uncompressed) deflate blocks, for a browser without CompressionStream or one where it fails: a valid,
// larger file. Used by the 16-bit PNG (js/app/png16.js) and TIFF (js/stack.js) writers. No imports.
// src: Uint8Arrays (or what makes them); total: the bytes in them; emit: takes each piece of the stream
export function stored(src, total, emit) {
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
