// The sample photos' 320 px proxies (sky/*.rgb.gz: width, height as two big-endian uint16, then RGB), for the node tests
// of the automatic masks, which read only img.proxy: test:sky and test:subject.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { MASK_RES } from '../../js/core/constants.js';

const FIX = new URL('./sky/', import.meta.url).pathname;
export function load(name) {
  const f = FIX + name + '.rgb.gz';
  if (!fs.existsSync(f)) throw new Error('missing fixture ' + f + ' (see docs/testing.md, test:sky)');
  const b = zlib.gunzipSync(fs.readFileSync(f));
  if (b.length < 4) throw new Error('fixture ' + f + ' is truncated');
  const w = b.readUInt16BE(0),
    h = b.readUInt16BE(2),
    px = new Uint8Array(w * h * 4);
  if (b.length !== 4 + w * h * 3) throw new Error(`fixture ${f} holds ${b.length - 4} bytes of RGB, not ${w}x${h}x3`);
  for (let i = 0; i < w * h; i++) {
    px[i * 4] = b[4 + i * 3];
    px[i * 4 + 1] = b[5 + i * 3];
    px[i * 4 + 2] = b[6 + i * 3];
    px[i * 4 + 3] = 255;
  }
  return { proxy: { px, w, h }, w, h, name };
}
// the mask's value (0..255) at u, v in 0..1 of the photo
export const at = (r, u, v) => r.raster[Math.min(MASK_RES - 1, Math.floor(v * MASK_RES)) * MASK_RES + Math.min(MASK_RES - 1, Math.floor(u * MASK_RES))];
