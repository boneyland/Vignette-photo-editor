// EXIF reading in js/core/analysis.js, in node: readExif() on crafted TIFF and JPEG (APP1) headers and exifLine() on odd values.
// A tag of the wrong type is dropped (an ASCII FNumber is not a number, a numeric Make is not text), a truncated or lying
// file never throws, and exifLine() cannot throw or print NaN on a record saved earlier with a string in it.
// usage: npm run test:exif   (node only, no browser)
import { readExif, exifLine, exifNum } from '../js/core/analysis.js';

let bad = 0;
const check = (name, ok, extra = '') => {
  if (!ok) bad++;
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' ' + extra));
};

const SZ = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8];
// A TIFF: header, IFD0 (e0, plus the pointer to the Exif IFD when e1 is given), the Exif IFD, then the values that do not fit in 4 bytes.
// An entry is { tag, type, vals } (vals: numbers, a string for ASCII, [num, den] pairs for rationals) or, to lie, { tag, type, count, raw }.
function tiff(e0, e1, le = true, o = {}) {
  const ents = e1 ? [...e0, { tag: 0x8769, type: o.ptrType || 4, vals: [0], ptr: true }] : e0;
  const ifd0 = 8,
    ifd1 = ifd0 + 2 + ents.length * 12 + 4,
    dataAt = ifd1 + 2 + (e1 ? e1.length : 0) * 12 + 4;
  const bytes = [];
  const w = (n, v) => {
    for (let i = 0; i < n; i++) bytes.push(le ? (v >>> (8 * i)) & 255 : (v >>> (8 * (n - 1 - i))) & 255);
  };
  const data = [];
  const enc = e => {
    const type = e.type,
      vals = e.vals || [];
    const b = [];
    const put = (n, v) => {
      for (let i = 0; i < n; i++) b.push(le ? (v >>> (8 * i)) & 255 : (v >>> (8 * (n - 1 - i))) & 255);
    };
    if (type === 2) for (const ch of vals + '\0') b.push(ch.charCodeAt(0));
    else
      for (const v of vals) {
        if (type === 1) put(1, v);
        else if (type === 3) put(2, v);
        else if (type === 4) put(4, v);
        else if (type === 5 || type === 10) (put(4, v[0]), put(4, v[1]));
      }
    return b;
  };
  const ifd = (list, at) => {
    const out = [];
    const put = (n, v) => {
      for (let i = 0; i < n; i++) out.push(le ? (v >>> (8 * i)) & 255 : (v >>> (8 * (n - 1 - i))) & 255);
    };
    put(2, list.length);
    for (const e of list) {
      put(2, e.tag);
      put(2, e.type);
      const b = e.raw ? [] : enc(e);
      put(4, e.count != null ? e.count : e.type === 2 ? b.length : b.length / (SZ[e.type] || 1));
      if (e.raw) put(4, e.raw);
      else if (e.ptr) put(4, o.exifAt != null ? o.exifAt : ifd1);
      else if (b.length <= 4) {
        for (let i = 0; i < 4; i++) out.push(b[i] || 0);
      } else {
        const off = dataAt + data.length;
        put(4, o.valueAt != null && e.tag === o.valueTag ? o.valueAt : off);
        data.push(...b);
      }
    }
    put(4, 0);
    return out;
  };
  bytes.push(le ? 0x49 : 0x4d, le ? 0x49 : 0x4d);
  w(2, 42);
  w(4, o.ifdAt != null ? o.ifdAt : ifd0);
  bytes.push(...ifd(ents, ifd0), ...(e1 ? ifd(e1, ifd1) : [0, 0, 0, 0, 0, 0]), ...data);
  return Uint8Array.from(bytes);
}
// A JPEG whose APP1 segment carries the TIFF
function jpeg(t) {
  const len = t.length + 8;
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, 0x45, 0x78, 0x69, 0x66, 0, 0, ...t, 0xff, 0xda, 0, 2]);
}
const ab = u8 => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.length);
const read = u8 => readExif(ab(u8));

const ifd0 = [
  { tag: 0x010f, type: 2, vals: 'NIKON CORPORATION' },
  { tag: 0x0110, type: 2, vals: 'NIKON Z 6' },
  { tag: 0x0112, type: 3, vals: [6] },
  { tag: 0x0131, type: 2, vals: 'Ver.1.0' },
];
const good = [
  { tag: 0x829a, type: 5, vals: [[1, 250]] },
  { tag: 0x829d, type: 5, vals: [[28, 10]] },
  { tag: 0x8827, type: 3, vals: [400] },
  { tag: 0x9003, type: 2, vals: '2026:12:21 10:00:00' },
  { tag: 0x9204, type: 10, vals: [[-2, 3]] },
  { tag: 0x920a, type: 5, vals: [[350, 10]] },
  { tag: 0xa405, type: 3, vals: [52] },
  { tag: 0xa434, type: 2, vals: 'NIKKOR Z 35mm f/1.8 S' },
];
const wantLine = 'NIKON CORPORATION NIKON Z 6  ·  NIKKOR Z 35mm f/1.8 S  ·  1/250 s  ·  f/2.8  ·  ISO 400  ·  35 mm';

// ---- a valid file, both byte orders, bare TIFF and in a JPEG
for (const le of [true, false]) {
  for (const [kind, wrap] of [
    ['TIFF', u => u],
    ['JPEG', jpeg],
  ]) {
    const x = read(wrap(tiff(ifd0, good, le)));
    const tag = `${kind} ${le ? 'little' : 'big'}-endian`;
    check(
      `${tag}: the text tags`,
      x.make === 'NIKON CORPORATION' &&
        x.model === 'NIKON Z 6' &&
        x.software === 'Ver.1.0' &&
        x.taken === '2026:12:21 10:00:00' &&
        x.lens === 'NIKKOR Z 35mm f/1.8 S',
      JSON.stringify(x),
    );
    check(
      `${tag}: the numeric tags`,
      x.orientation === 6 &&
        x.exposureTime === 1 / 250 &&
        x.fNumber === 2.8 &&
        x.iso === 400 &&
        x.focalLength === 35 &&
        x.focal35 === 52 &&
        Math.abs(x.bias + 2 / 3) < 1e-12,
      JSON.stringify(x),
    );
    check(`${tag}: no exifIFD left over`, !('exifIFD' in x));
    check(`${tag}: exifLine`, exifLine(x) === wantLine, exifLine(x));
  }
}

// ---- tags of the wrong type are dropped, and nothing throws
{
  const asc = [
    { tag: 0x829a, type: 2, vals: '1/250' },
    { tag: 0x829d, type: 2, vals: 'f/2.8' },
    { tag: 0x8827, type: 2, vals: '400' },
    { tag: 0x9204, type: 2, vals: '-0.7' },
    { tag: 0x920a, type: 2, vals: '35 mm' },
    { tag: 0xa405, type: 2, vals: '52' },
  ];
  for (const le of [true, false]) {
    let x, line;
    try {
      x = read(tiff(ifd0, asc, le));
      line = exifLine(x);
    } catch (e) {
      check('ASCII numeric tags do not throw', false, String(e));
      continue;
    }
    check(
      'ASCII numeric tags are dropped',
      ['exposureTime', 'fNumber', 'iso', 'bias', 'focalLength', 'focal35'].every(k => !(k in x)),
      JSON.stringify(x),
    );
    check('the rest of the file is still read', x.make === 'NIKON CORPORATION' && x.orientation === 6, JSON.stringify(x));
    check('exifLine after dropped tags', line === 'NIKON CORPORATION NIKON Z 6', line);
  }
  const numText = [
    { tag: 0x010f, type: 3, vals: [7] },
    { tag: 0x0110, type: 4, vals: [8] },
    { tag: 0x0131, type: 5, vals: [[1, 2]] },
  ];
  const x = read(
    tiff(numText, [
      { tag: 0x9003, type: 3, vals: [5] },
      { tag: 0xa434, type: 4, vals: [9] },
    ]),
  );
  check(
    'numeric text tags (make, model, software, taken, lens) are dropped',
    !('make' in x) && !('model' in x) && !('software' in x) && !('taken' in x) && !('lens' in x),
    JSON.stringify(x),
  );
  const o = read(tiff([{ tag: 0x0112, type: 2, vals: 'up' }], [{ tag: 0x8827, type: 7, vals: [] }]));
  check('an ASCII orientation and an undefined-type ISO are dropped', !('orientation' in o) && !('iso' in o), JSON.stringify(o));
  const c0 = read(tiff([{ tag: 0x0112, type: 3, vals: [], count: 0 }], null));
  check('a numeric tag with a count of 0 is dropped', !('orientation' in c0), JSON.stringify(c0));
  const bt = read(tiff([{ tag: 0x0112, type: 1, vals: [3] }], [{ tag: 0x8827, type: 1, vals: [200] }]));
  check('byte-typed numbers are accepted', bt.orientation === 3 && bt.iso === 200, JSON.stringify(bt));
  const ptr = read(tiff(ifd0, good, true, { ptrType: 2 }));
  check('an Exif IFD pointer of the wrong type is ignored', !('iso' in ptr) && ptr.make === 'NIKON CORPORATION', JSON.stringify(ptr));
}

// ---- a rational with a zero denominator, and a signed one
{
  const x = read(
    tiff(
      [],
      [
        { tag: 0x829a, type: 5, vals: [[1, 0]] },
        { tag: 0x829d, type: 5, vals: [[28, 0]] },
        { tag: 0x9204, type: 10, vals: [[5, 0]] },
        { tag: 0x920a, type: 5, vals: [[0, 0]] },
      ],
    ),
  );
  check('a zero denominator gives 0, not Infinity or NaN', x.exposureTime === 0 && x.fNumber === 0 && x.bias === 0 && x.focalLength === 0, JSON.stringify(x));
  check('exifLine skips those zeros', exifLine(x) === '', exifLine(x));
  const n = read(tiff([], [{ tag: 0x9204, type: 10, vals: [[0xfffffffd | 0, 1]] }]));
  check('a signed rational is signed', n.bias === -3, JSON.stringify(n));
}

// ---- lying offsets and counts
{
  const flaws = {
    'IFD0 offset past the end': tiff(ifd0, good, true, { ifdAt: 1e6 }),
    'IFD0 offset 0xffffffff': tiff(ifd0, good, true, { ifdAt: 0xffffffff }),
    'IFD0 offset in the last byte': tiff(ifd0, good, true, { ifdAt: 1e3 }),
    'Exif IFD offset past the end': tiff(ifd0, good, true, { exifAt: 5e6 }),
    'Exif IFD offset 0xffffffff': tiff(ifd0, good, false, { exifAt: 0xffffffff }),
    'a value offset past the end': tiff(ifd0, good, true, { valueTag: 0x010f, valueAt: 9e6 }),
    'a value offset 0xfffffff0': tiff(ifd0, good, false, { valueTag: 0x0110, valueAt: 0xfffffff0 }),
    'a count of 0xffffffff': tiff([{ tag: 0x010f, type: 2, count: 0xffffffff, raw: 20 }, ...ifd0.slice(1)], good),
    'a huge rational count': tiff([], [{ tag: 0x829d, type: 5, count: 0x40000000, raw: 40 }]),
    'an unknown type 99': tiff([{ tag: 0x0112, type: 99, count: 1, raw: 1 }], good),
    'an IFD entry count of 65535': (() => {
      const t = tiff(ifd0, good);
      t[8] = 255;
      t[9] = 255;
      return t;
    })(),
  };
  for (const [name, t] of Object.entries(flaws))
    for (const [kind, f] of [
      ['TIFF', t],
      ['JPEG', jpeg(t)],
    ]) {
      try {
        const x = read(f);
        check(`${name} (${kind}): an object, exifLine a string`, x && typeof x === 'object' && typeof exifLine(x) === 'string');
      } catch (e) {
        check(`${name} (${kind}) does not throw`, false, String(e));
      }
    }
  const past = read(tiff(ifd0, good, true, { valueTag: 0x010f, valueAt: 9e6 }));
  check(
    'a tag whose value lies past the end is dropped, the others kept',
    !('make' in past) && past.model === 'NIKON Z 6' && past.iso === 400,
    JSON.stringify(past),
  );
}

// ---- a truncated file, at every length
for (const [kind, full] of [
  ['TIFF little-endian', tiff(ifd0, good, true)],
  ['TIFF big-endian', tiff(ifd0, good, false)],
  ['JPEG', jpeg(tiff(ifd0, good, true))],
]) {
  let ok = true,
    why = '';
  for (let n = 0; n <= full.length; n++) {
    try {
      const x = readExif(ab(full.slice(0, n)));
      if (!x || typeof x !== 'object' || typeof exifLine(x) !== 'string' || exifLine(x).includes('NaN') || exifLine(x).includes('Infinity'))
        ((ok = false), (why = `length ${n}`));
    } catch (e) {
      ok = false;
      why = `length ${n}: ${e}`;
    }
  }
  check(`${kind}: every truncation (0 to ${full.length} bytes) returns an object`, ok, why);
}
check(
  'an empty buffer and a buffer of one byte return {}',
  Object.keys(readExif(new ArrayBuffer(0))).length === 0 && Object.keys(readExif(new ArrayBuffer(1))).length === 0,
);
check('a PNG header returns {}', Object.keys(readExif(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]).buffer)).length === 0);

// ---- exifLine and exifNum on records saved earlier, with strings and other odd values in them
{
  const odd = {
    'strings everywhere': {
      make: 'Canon',
      model: 'Canon EOS R',
      lens: 'RF',
      exposureTime: '1/250',
      fNumber: '2.8',
      iso: '400',
      focalLength: '50',
      bias: '-0.7',
      focal35: '75',
    },
    NaN: { exposureTime: NaN, fNumber: NaN, iso: NaN, focalLength: NaN },
    Infinity: { exposureTime: Infinity, fNumber: Infinity, iso: Infinity, focalLength: -Infinity },
    zeros: { exposureTime: 0, fNumber: 0, iso: 0, focalLength: 0 },
    'negative exposure': { exposureTime: -0.5, fNumber: -2.8, iso: -100, focalLength: -50 },
    'null and undefined': { exposureTime: null, fNumber: undefined, iso: null, make: null, model: undefined },
    objects: { exposureTime: {}, fNumber: [], iso: [400], make: {}, model: 5, lens: 7 },
    booleans: { exposureTime: true, fNumber: false, iso: true },
  };
  for (const [name, x] of Object.entries(odd)) {
    try {
      const s = exifLine(x);
      check(`exifLine: ${name} does not throw or print NaN/Infinity/undefined`, typeof s === 'string' && !/NaN|Infinity|undefined|null|\[object/.test(s), s);
    } catch (e) {
      check(`exifLine: ${name} does not throw`, false, String(e));
    }
  }
  check(
    'exifLine: strings in the numeric fields are ignored, text kept',
    exifLine(odd['strings everywhere']) === 'Canon EOS R  ·  RF',
    exifLine(odd['strings everywhere']),
  );
  check('exifLine: a negative exposure is not printed as 1/-2', exifLine(odd['negative exposure']) === '', exifLine(odd['negative exposure']));
  check('exifLine: null, undefined and an empty object give an empty line', exifLine(null) === '' && exifLine(undefined) === '' && exifLine({}) === '');
  check(
    'exifLine: a long exposure and a rounded one',
    exifLine({ exposureTime: 2 }) === '2 s' && exifLine({ exposureTime: 0.5 }) === '0.5 s' && exifLine({ exposureTime: 1 / 3 }) === '1/3 s',
  );
  check(
    'exifNum: finite numbers pass, everything else gives 0',
    exifNum(2.8) === 2.8 && exifNum(-1) === -1 && ['2.8', NaN, Infinity, null, undefined, {}, [], true].every(v => exifNum(v) === 0),
  );
}

console.log(bad ? `\n${bad} check(s) failed` : '\nall exif checks passed');
process.exit(bad ? 1 : 0);
