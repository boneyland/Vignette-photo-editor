#!/usr/bin/env python3
"""Writes the small matrix/TRC ICC profiles the colour-profile tests use (no dependencies).

The profiles are built from published primaries, white points and tone curves; they are stand-ins with the same
colorimetry as the well-known profiles, not copies of them:
  srgb.icc       sRGB (IEC 61966-2-1): its piecewise curve as a parametric curve
  adobergb.icc   Adobe RGB (1998)-compatible: gamma 563/256 as a one-value curve
  prophoto.icc   ProPhoto (ROMM) RGB-compatible: D50 white, gamma 1.8 as a parametric curve
  displayp3.icc  Display P3: P3 primaries, D65 white, the sRGB curve
  gray22.icc     grey, gamma 2.2
usage: python3 make-profiles.py [out-dir]
"""
import struct, sys, os

D50 = (0.9642, 1.0, 0.8249)

def xy2xyz(x, y): return (x / y, 1.0, (1 - x - y) / y)
def inv3(m):
    a, b, c = m[0]; d, e, f = m[1]; g, h, i = m[2]
    det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
    return [[(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
            [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
            [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det]]
def mul(a, b): return [[sum(a[r][k] * b[k][c] for k in range(3)) for c in range(3)] for r in range(3)]
def mv(a, v): return [sum(a[r][k] * v[k] for k in range(3)) for r in range(3)]

def colorants(prim, white):
    """RGB to XYZ, adapted to D50 by Bradford, as ICC wants: columns are rXYZ, gXYZ, bXYZ"""
    P = [xy2xyz(*p) for p in prim]; M = [[P[c][r] for c in range(3)] for r in range(3)]
    W = xy2xyz(*white); S = mv(inv3(M), W); M = [[M[r][c] * S[c] for c in range(3)] for r in range(3)]
    B = [[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]]
    sw, dw = mv(B, W), mv(B, D50)
    A = mul(inv3(B), mul([[dw[0] / sw[0], 0, 0], [0, dw[1] / sw[1], 0], [0, 0, dw[2] / sw[2]]], B))
    return mul(A, M)

s15 = lambda v: struct.pack('>i', round(v * 65536))
def xyz(v): return b'XYZ ' + b'\0' * 4 + b''.join(s15(c) for c in v)
def curv_gamma(g): return b'curv' + b'\0' * 4 + struct.pack('>IH', 1, round(g * 256)) + b'\0\0'
def para(fn, *p): return b'para' + b'\0' * 4 + struct.pack('>HH', fn, 0) + b''.join(s15(v) for v in p)
def desc(t):
    a = t.encode('ascii') + b'\0'
    return b'desc' + b'\0' * 4 + struct.pack('>I', len(a)) + a + struct.pack('>II', 0, 0) + struct.pack('>HB', 0, 0) + b'\0' * 67
def text(t): return b'text' + b'\0' * 4 + t.encode('ascii') + b'\0'

def profile(space, tags):
    n = len(tags); off = 128 + 4 + 12 * n; table = b''; data = b''
    for sig, body in tags:
        while (off + len(data)) % 4: data += b'\0'
        table += sig.encode('ascii') + struct.pack('>II', off + len(data), len(body)); data += body
    while len(data) % 4: data += b'\0'
    size = off + len(data)
    head = struct.pack('>I', size) + b'\0' * 4 + struct.pack('>I', 0x02100000) + b'mntr' + space.encode('ascii') + b'XYZ '
    head += struct.pack('>6H', 2026, 1, 1, 0, 0, 0) + b'acsp' + b'\0' * 4 + b'\0' * 4 + b'\0' * 8 + b'\0' * 8 + struct.pack('>I', 0)
    head += b''.join(s15(c) for c in D50) + b'\0' * 4 + b'\0' * 16 + b'\0' * 28
    assert len(head) == 128
    return head + struct.pack('>I', n) + table + data

SRGB_CURVE = para(3, 2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045)
D65 = (0.3127, 0.3290)
def rgb(name, prim, white, trc):
    M = colorants(prim, white)
    return profile('RGB ', [('desc', desc(name)), ('cprt', text('No copyright: test profile')), ('wtpt', xyz(D50)),
        ('rXYZ', xyz([M[r][0] for r in range(3)])), ('gXYZ', xyz([M[r][1] for r in range(3)])), ('bXYZ', xyz([M[r][2] for r in range(3)])),
        ('rTRC', trc), ('gTRC', trc), ('bTRC', trc)])

out = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))
files = {
    'srgb.icc': rgb('sRGB (test)', [(0.64, 0.33), (0.30, 0.60), (0.15, 0.06)], D65, SRGB_CURVE),
    'adobergb.icc': rgb('Adobe RGB (1998)-compatible (test)', [(0.64, 0.33), (0.21, 0.71), (0.15, 0.06)], D65, curv_gamma(563 / 256)),
    'prophoto.icc': rgb('ProPhoto RGB-compatible (test)', [(0.7347, 0.2653), (0.1596, 0.8404), (0.0366, 0.0001)], (0.3457, 0.3585), para(0, 1.8)),
    'displayp3.icc': rgb('Display P3 (test)', [(0.680, 0.320), (0.265, 0.690), (0.150, 0.060)], D65, SRGB_CURVE),
    'gray22.icc': profile('GRAY', [('desc', desc('Grey gamma 2.2 (test)')), ('cprt', text('No copyright: test profile')), ('wtpt', xyz(D50)), ('kTRC', curv_gamma(2.2))]),
}
for k, v in files.items():
    open(os.path.join(out, k), 'wb').write(v)
print('wrote', ', '.join(files))
