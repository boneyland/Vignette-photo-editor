// A small uncompressed RGB TIFF with one extra sample, built in memory for the alpha tests (tests/formats.mjs).
// pixel(x, y) gives [r, g, b, extra] in 0..1 as the file stores them (associated alpha: colours already multiplied).
// extraSamples is tag 338: 1 associated alpha, 2 unassociated, 0 unspecified data. orient is tag 274.
export function makeTiff({ w, h, bits = 16, extraSamples = 2, orient = 1, pixel }) {
  const tags = [
      [256, 4, [w]],
      [257, 4, [h]],
      [258, 3, [bits, bits, bits, bits]],
      [259, 3, [1]],
      [262, 3, [2]],
      [273, 4, [0]], // filled in below
      [274, 3, [orient]],
      [277, 3, [4]],
      [278, 4, [h]],
      [279, 4, [(w * h * 4 * bits) / 8]],
      [338, 3, [extraSamples]],
    ],
    bitsAt = 8 + 2 + tags.length * 12 + 4,
    dataAt = bitsAt + 8,
    b = Buffer.alloc(dataAt + (w * h * 4 * bits) / 8),
    max = 2 ** bits - 1;
  tags[5][2] = [dataAt];
  b.write('II');
  b.writeUInt16LE(42, 2);
  b.writeUInt32LE(8, 4);
  b.writeUInt16LE(tags.length, 8);
  tags.forEach(([tag, type, val], i) => {
    const e = 10 + i * 12;
    b.writeUInt16LE(tag, e);
    b.writeUInt16LE(type, e + 2);
    b.writeUInt32LE(val.length, e + 4);
    if (val.length > 2) {
      b.writeUInt32LE(bitsAt, e + 8);
      val.forEach((v, k) => b.writeUInt16LE(v, bitsAt + k * 2));
    } else if (type === 3) b.writeUInt16LE(val[0], e + 8);
    else b.writeUInt32LE(val[0], e + 8);
  });
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = pixel(x, y);
      for (let c = 0; c < 4; c++) {
        const v = Math.round(p[c] * max),
          at = dataAt + ((y * w + x) * 4 + c) * (bits / 8);
        if (bits === 16) b.writeUInt16LE(v, at);
        else b[at] = v;
      }
    }
  return b;
}
