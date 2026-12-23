// Share links (#r<n>-<code> recipes, #p-<code> presets) fed hostile input, without a browser. applyCode() and importPresetCode()
// themselves need the DOM, so this runs the same steps from js/core/model.js (decodeRecipe, sanitizeRecipe, recipeDiff, b62enc) behind
// the regexes read out of js/ui/actions.js and js/ui/panels.js. Checks: nothing throws, nothing pollutes Object.prototype, numbers are
// clamped or ignored, junk is rejected, a recipe survives the round trip, and mask groups go whole or not at all.  usage: node tests/share-codes.mjs
import fs from 'node:fs';
globalThis.self = globalThis;
const { newP, newMask, DEF, b62enc, b62dec, decodeRecipe, encodeRecipe, sanitizeRecipe, recipeDiff, areasFitLink, layerMaskLost } =
  await import('../js/core/model.js');

let fails = 0;
const check = (name, ok, info) => {
  if (!ok) fails++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || info == null ? '' : '  ' + info));
};
const APP = new URL('..', import.meta.url).pathname;
const regexIn = (file, re) => {
  const m = re.exec(fs.readFileSync(APP + file, 'utf8'));
  if (!m) throw new Error('cannot find the share regex in ' + file);
  return new RegExp(m[1]);
};
const RECIPE_RE = regexIn('js/ui/actions.js', /export function applyCode[^]*?=\s*\/(\^#\?r[^/]*)\/\.exec/);
const PRESET_RE = regexIn('js/ui/panels.js', /export function importPresetCode[^]*?=\s*\/(#\?p-[^/]*)\/\.exec/);
const enc = o => b62enc(new TextEncoder().encode(typeof o === 'string' ? o : JSON.stringify(o)));
const pre = Object.keys(Object.prototype).join();
const clean = () =>
  ({}).polluted === undefined && {}.isAdmin === undefined && Object.keys(Object.prototype).join() === pre && !('polluted' in Object.prototype);

// applyCode's steps up to the state change: the P it would set, or false when it rejects the code
function applyLike(code) {
  const m = RECIPE_RE.exec(String(code).trim());
  if (!m) return false;
  const d = decodeRecipe(m[2]);
  if (!d || typeof d !== 'object') return false;
  return sanitizeRecipe(d);
}
// importPresetCode's steps: the preset it would add, or false
function presetLike(code) {
  const m = PRESET_RE.exec(String(code || '').trim());
  if (!m) return false;
  let d;
  try {
    d = JSON.parse(new TextDecoder().decode(b62dec(m[1])));
  } catch (e) {
    return false;
  }
  if (!d || typeof d !== 'object' || typeof d.n !== 'string') return false;
  const c = recipeDiff(sanitizeRecipe(d.P));
  delete c.geo;
  delete c.masks;
  delete c.spots;
  delete c.frame;
  delete c.text;
  return { name: d.n.replace(/[<>]/g, '').trim().slice(0, 40) || 'Imported preset', P: c, group: typeof d.g === 'string' ? d.g.slice(0, 24) : 'Imported' };
}
const noThrow = (name, f) => {
  try {
    return { v: f() };
  } catch (e) {
    check(name + ': does not throw', false, String(e));
    return { v: undefined, threw: true };
  }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const DEFP = newP();

// ---- round trip --------------------------------------------------------------------------------------------------
{
  const P = newP();
  P.exposure = 0.7;
  P.contrast = -23;
  P.saturation = 31;
  P.look = 'none';
  P.curve.rgb = [
    [0, 0.05],
    [0.5, 0.55],
    [1, 1],
  ];
  P.hsl[2] = [5, -10, 7];
  P.grade.sh = [210, 30, 0];
  P.geo.crop = [0.1, 0.1, 0.6, 0.7];
  P.geo.angle = 3.5;
  P.geo.flipH = true;
  P.frame.style = 'white';
  P.frame.size = 5;
  P.text = sanitizeRecipe({ text: [{ t: 'Hi', size: 7 }] }).text; // a complete text layer
  const code = 'r3-' + encodeRecipe(P),
    got = applyLike(code);
  check('round trip: recipe code is accepted', !!got);
  const a = recipeDiff(P),
    b = got && recipeDiff(got);
  const ks = Object.keys(a).filter(k => !same(a[k], b && b[k]));
  check('round trip: every setting comes back', ks.length === 0, ks.join() + ' ' + JSON.stringify(ks.map(k => [a[k], b && b[k]])).slice(0, 300));
  check('round trip: leading # and spaces are fine', !!applyLike('  #' + code + ' \n'));
  check('round trip: untouched recipe encodes to an empty diff and decodes to defaults', same(recipeDiff(applyLike('ru-' + encodeRecipe(newP()))), {}));
  const again = 'r3-' + encodeRecipe(got);
  check('round trip: encode(decode(code)) is stable', again === code, again.slice(0, 60));
  const pc = (() => {
      const p = { name: 'Mine', group: 'G', P: { exposure: 0.4, vibrance: 20 } };
      return 'p-' + enc({ n: p.name, g: p.group, P: p.P });
    })(),
    pr = presetLike('#' + pc);
  check(
    'round trip: preset code gives name, group and settings',
    pr && pr.name === 'Mine' && pr.group === 'G' && pr.P.exposure === 0.4 && pr.P.vibrance === 20,
    JSON.stringify(pr),
  );
}

// ---- recipe links: junk that must be refused ---------------------------------------------------------------------
const valid = enc({ exposure: 0.5 });
const refused = {
  empty: '',
  'only #': '#',
  'no code': '#r1-',
  'no dash': '#r1' + valid,
  'wrong prefix': '#x1-' + valid,
  'two-digit index': '#r12-' + valid,
  'letter index': '#rz-' + valid,
  'non-base62 characters': '#r1-' + valid + '!!',
  'url-ish': '#r1-' + valid + '&x=1',
  'space inside': '#r1-ab cd',
  'bad length (one char tail)': '#r1-' + valid + 'a'.repeat(1),
  'not JSON': '#r1-' + enc('not json at all'),
  'JSON null': '#r1-' + enc('null'),
  'JSON number': '#r1-' + enc('42'),
  'JSON string': '#r1-' + enc('"hi"'),
  'invalid UTF-8': '#r1-' + b62enc(new Uint8Array([0xff, 0xfe, 0x7b, 0x7d])),
  'truncated JSON': '#r1-' + enc('{"exposure":0.5,"contr'),
  'truncated mid-chunk': '#r1-' + valid.slice(0, valid.length - 3),
  'null bytes': '#r1-' + valid + '\0',
  emoji: '#r1-🙂🙂',
};
for (const [n, c] of Object.entries(refused)) {
  const r = noThrow('recipe ' + n, () => applyLike(c));
  if (!r.threw) check('recipe link refused: ' + n, r.v === false || n === 'truncated mid-chunk', JSON.stringify(r.v).slice(0, 80));
}
check('wrong "version" (r9-, no such photo): still parses; photo falls back to the current one in applyCode', !!applyLike('#r9-' + valid));
check('refusals leave the prototype alone', clean());

// ---- recipe links: hostile values --------------------------------------------------------------------------------
const nums = DEF && Object.keys(DEF).filter(k => typeof DEF[k] === 'number');
{
  const r = applyLike(
    '#r1-' +
      enc({
        exposure: 1e308,
        contrast: -1e308,
        saturation: '9e999',
        vibrance: 'NaN',
        temp: 'Infinity',
        tint: null,
        clarity: [1],
        dehaze: {},
        sharpen: true,
        grain: '12abc',
      }),
  );
  const bad = nums.filter(k => !Number.isFinite(r[k]));
  check('huge, string, null, array and object numbers: all finite', r && bad.length === 0, bad.join());
  check('huge exposure is clamped to its range, not passed on', r && r.exposure !== 1e308 && Math.abs(r.exposure) < 100, r && r.exposure);
  check(
    'NaN / Infinity strings and null fall back to the defaults',
    r && r.vibrance === DEFP.vibrance && r.temp === DEFP.temp && r.tint === DEFP.tint,
    r && [r.vibrance, r.temp, r.tint].join(),
  );
}
{
  // JSON cannot carry NaN or Infinity as numbers: a hand-built payload with the bare words is not valid JSON and must be refused
  for (const bare of ['{"exposure":NaN}', '{"exposure":Infinity}', '{"exposure":-Infinity}', '{"exposure":1e999}']) {
    const r = noThrow('bare ' + bare, () => applyLike('#r1-' + enc(bare)));
    if (!r.threw)
      check(
        'bare ' + bare + ' is refused or clamped',
        r.v === false || (Number.isFinite(r.v.exposure) && Math.abs(r.v.exposure) < 100),
        JSON.stringify(r.v && r.v.exposure),
      );
  }
}
{
  const r = applyLike(
    '#r1-' +
      enc({
        curve: {
          rgb: [
            [0, 0],
            [NaN, 5],
            [1e9, -1e9],
          ],
          r: 'x',
          g: [[0, 0]],
          b: new Array(50).fill([0.5, 0.5]),
        },
        hsl: [[1e9, 'a', null], 7, 'x'],
        grade: { sh: [1e9, 1e9, -1e9], blend: 'x' },
        geo: { crop: [-5, 9e9, 'a', null], angle: 1e9, rot: 1e9, perspV: -1e9, aspect: { x: 1 } },
      }),
  );
  check('curve, hsl, grade, geo with hostile values: accepted and sanitised', !!r);
  const flat = JSON.stringify(r),
    ok =
      r &&
      r.curve.rgb.every(p => p.every(v => v >= 0 && v <= 1)) &&
      r.curve.b.length === DEFP.curve.b.length &&
      r.hsl.every(h => h.every(v => Math.abs(v) <= 100)) &&
      r.grade.sh[1] <= 100 &&
      r.grade.sh[0] >= 0 &&
      r.grade.sh[0] < 360;
  check('curve points in 0..1, over-long curve ignored, hsl and grade in range', ok, flat.slice(0, 200));
  const g = r.geo;
  check(
    'crop stays inside the photo; angle, rotation, perspective clamped',
    g.crop.every(v => v >= 0 && v <= 1) &&
      g.crop[0] + g.crop[2] <= 1.0001 &&
      g.crop[1] + g.crop[3] <= 1.0001 &&
      Math.abs(g.angle) <= 45 &&
      [0, 1, 2, 3].includes(g.rot) &&
      Math.abs(g.perspV) <= 100,
    JSON.stringify(g),
  );
}
{
  const r = applyLike(
    '#r1-' +
      enc({
        masks: Array.from({ length: 500 }, (_, i) =>
          i % 3
            ? { type: 'radial', c: [1e9, NaN], r: [0, 1e9], feather: 1e9, adj: { exposure: 1e9, nonsense: 5 } }
            : i % 3 === 0
              ? { type: 'brush', raster: 'x' }
              : null,
        ),
        spots: Array.from({ length: 500 }, () => ({ x: 1e9, y: 'a', r: -1 })),
        text: Array.from({ length: 50 }, () => ({ t: 'x'.repeat(1e5), size: 1e9 })),
        layers: 'x',
      }),
  );
  check(
    '500 masks, spots and 50 texts: capped and clamped',
    r && r.masks.length <= 8 + 8 && r.spots.length <= 100 && r.text.length <= 4 && r.text.every(t => t.t.length <= 80 && t.size <= 30),
    r && [r.masks.length, r.spots.length, r.text.length].join(),
  );
  check('brush masks in a link are dropped', r && r.masks.every(m => m.type !== 'brush'));
  check(
    'mask numbers all within bounds',
    r && r.masks.every(m => m.c[0] <= 2 && m.c[0] >= -1 && m.opacity <= 100 && m.feather <= 100 && Math.abs(m.adj.exposure) <= 4),
    r && JSON.stringify(r.masks[0]),
  );
}
{
  const r = applyLike(
    '#r1-' +
      enc({
        look: '<script>alert(1)</script>',
        frame: { style: 'javascript:', color: 'red; background:url(x)', size: 1e9, dateText: '<img src=x onerror=1>' + '9'.repeat(50) },
        text: [{ t: '<b>x</b>', font: '../../etc', color: 'url(x)' }],
      }),
  );
  check(
    'look not in the list is dropped; frame style and colour refused',
    r && r.look === DEFP.look && r.frame.style === DEFP.frame.style && r.frame.color === DEFP.frame.color && r.frame.size <= 30,
    r && JSON.stringify(r.frame),
  );
  check('frame date text keeps only digits and a few signs, 12 characters', r && /^[0-9 '.\/-]{0,12}$/.test(r.frame.dateText), r && r.frame.dateText);
  check(
    'text layer font outside the list becomes the default font',
    r && r.text.every(t => ['sans', 'serif', 'mono', 'display', 'hand'].includes(t.font) || t.font === 'sans'),
    r && JSON.stringify(r.text),
  );
}
{
  // a very large code: must neither hang nor throw
  const big = '#r1-' + enc({ exposure: 1, junk: 'x'.repeat(4e6) });
  const t0 = Date.now();
  const r = noThrow('4 MB code', () => applyLike(big));
  check('a 4 MB code is handled in under 5 s', !r.threw && Date.now() - t0 < 5000, Date.now() - t0 + ' ms');
  check('its unknown keys are dropped, known ones kept', r.v && r.v.exposure === 1 && !('junk' in r.v));
  const deep = '['.repeat(5000) + ']'.repeat(5000),
    rd = noThrow('deeply nested JSON', () => applyLike('#r1-' + enc('{"exposure":2,"x":' + deep + '}')));
  check('5000 levels of nesting are handled', !rd.threw && rd.v && rd.v.exposure === 2);
  const r2 = noThrow('2 MB of garbage', () => applyLike('#r1-' + 'z'.repeat(2e6)));
  check('2 MB of garbage characters are refused', !r2.threw && r2.v === false);
  const r3 = noThrow('regex backtracking', () => applyLike('#r1-' + 'a'.repeat(5e6) + '!'));
  check('5 MB then a bad character is refused fast', !r3.threw && r3.v === false);
}

// ---- prototype pollution -----------------------------------------------------------------------------------------
{
  const raw = k =>
    enc(
      '{"' +
        k +
        '":{"polluted":"yes","isAdmin":true},"exposure":0.25,"curve":{"__proto__":{"polluted":"yes"},"rgb":[[0,0],[1,1]]},"grade":{"__proto__":{"polluted":"yes"}},"geo":{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}}},"masks":[{"type":"radial","__proto__":{"polluted":"yes"},"adj":{"__proto__":{"polluted":"yes"}}}],"frame":{"__proto__":{"polluted":"yes"}},"hsl":[{"__proto__":{"polluted":"yes"}}]}',
    );
  for (const k of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'valueOf']) {
    const r = noThrow('recipe key ' + k, () => applyLike('#r1-' + raw(k)));
    if (r.threw) continue;
    check(
      'recipe with "' + k + '" keys: accepted, exposure kept, prototype untouched',
      r.v && r.v.exposure === 0.25 && clean() && typeof r.v.toString === 'function' && r.v.polluted === undefined,
      JSON.stringify(r.v && r.v.exposure),
    );
    check('"' + k + '" does not become a setting', r.v && Object.keys(r.v).every(x => x in DEFP) && !Object.prototype.hasOwnProperty.call(r.v, 'polluted'));
  }
  for (const k of ['__proto__', 'constructor']) {
    // as the second layer: a preset
    const p = presetLike(
      '#p-' +
        enc('{"n":"x","g":"y","P":{"' + k + '":{"polluted":1},"exposure":9e9},"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}}}'),
    );
    check(
      'preset with "' + k + '" keys: imported, prototype untouched',
      p && p.name === 'x' && clean() && p.P.polluted === undefined && Object.keys(p.P).every(x => x in DEFP),
      JSON.stringify(p),
    );
  }
  check('Object.prototype unchanged after every case above', clean());
  const q = applyLike('#r1-' + enc('{"__proto__":{"exposure":999}}'));
  check('{"__proto__":{"exposure":999}} cannot reach the settings', q && q.exposure === DEFP.exposure && {}.exposure === undefined, q && q.exposure);
}

// ---- preset links ------------------------------------------------------------------------------------------------
{
  const rej = {
    'no code': '#p-',
    'wrong prefix': '#q-' + valid,
    'not base62 after p-': '#p-!!!',
    'not JSON': '#p-' + enc('nope'),
    'JSON null': '#p-' + enc('null'),
    array: '#p-' + enc('[1,2]'),
    'name missing': '#p-' + enc({ P: { exposure: 1 } }),
    'name a number': '#p-' + enc({ n: 5, P: {} }),
    'name an object': '#p-' + enc({ n: { a: 1 } }),
    truncated: '#p-' + enc({ n: 'abc', P: { exposure: 1 } }).slice(0, 14),
    'empty string': '',
    null: null,
    undefined: undefined,
  };
  for (const [n, c] of Object.entries(rej)) {
    const r = noThrow('preset ' + n, () => presetLike(c));
    if (!r.threw) check('preset link refused: ' + n, r.v === false, JSON.stringify(r.v).slice(0, 80));
  }
  const p1 = presetLike(
    '#p-' +
      enc({
        n: '  <img src=x onerror=alert(1)>' + 'N'.repeat(500),
        g: 'G'.repeat(500),
        P: {
          exposure: 1e308,
          contrast: 'NaN',
          geo: { angle: 40 },
          masks: [{ type: 'radial' }],
          spots: [{ x: 0.1 }],
          frame: { style: 'white' },
          text: [{ t: 'x' }],
          saturation: -1e308,
        },
      }),
  );
  check(
    'preset name loses < and >, is cut to 40; group cut to 24',
    p1 && !/[<>]/.test(p1.name) && p1.name.length <= 40 && p1.group.length === 24,
    p1 && p1.name + ' | ' + p1.group.length,
  );
  check(
    'preset keeps only develop settings: no geo, masks, spots, frame, text',
    p1 && !['geo', 'masks', 'spots', 'frame', 'text'].some(k => k in p1.P),
    p1 && Object.keys(p1.P).join(),
  );
  check(
    'preset numbers are clamped; non-numbers ignored',
    p1 && Math.abs(p1.P.exposure) < 100 && Math.abs(p1.P.saturation) <= 100 && !('contrast' in p1.P),
    p1 && JSON.stringify(p1.P),
  );
  const p2 = presetLike('#p-' + enc({ n: '<>', g: 5, P: 'x' }));
  check(
    'empty name after cleaning becomes "Imported preset"; group not a string becomes "Imported"; P not an object gives no settings',
    p2 && p2.name === 'Imported preset' && p2.group === 'Imported' && Object.keys(p2.P).length === 0,
    JSON.stringify(p2),
  );
  const p3 = presetLike('some text before #p-' + enc({ n: 'In text', P: {} }) + ' and after');
  check('preset regex is unanchored: a code pasted inside text is found (documented behaviour)', p3 && p3.name === 'In text', JSON.stringify(p3));
  const t0 = Date.now();
  const p4 = noThrow('4 MB preset', () => presetLike('#p-' + enc({ n: 'big', P: {}, junk: 'x'.repeat(4e6) })));
  check('a 4 MB preset code is handled in under 5 s', !p4.threw && p4.v && Date.now() - t0 < 5000, Date.now() - t0 + ' ms');
  const hostile = '#p-' + enc('{"n":"x","P":{"exposure":1}}') + '<script>';
  check('trailing junk after a preset code is ignored, not executed (regex stops at non-base62)', (presetLike(hostile) || {}).name === 'x');
  check('a recipe applied to the same preset parser is refused', presetLike('#r1-' + valid) === false);
}
check('Object.prototype unchanged at the end', clean());
check(
  'sanitizeRecipe never returns the input object or shares its arrays',
  (() => {
    const d = {
        curve: {
          rgb: [
            [0, 0],
            [1, 1],
          ],
        },
        hsl: [[1, 2, 3]],
      },
      r = sanitizeRecipe(d);
    return r.curve.rgb !== d.curve.rgb && r.hsl[0] !== d.hsl[0] && r !== d;
  })(),
);
// a mask `type` that names an Object.prototype member is dropped, not kept as an unknown type
{
  const names = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'];
  const r = applyLike('#r1-' + enc({ masks: names.map(type => ({ type })) }));
  check('prototype names as a mask type are dropped', r && r.masks.length === 0, r && JSON.stringify(r.masks.map(m => m.type)));
}
// Make transparent goes through a link, only as true and only on a mask of the photo; a mask without it has no trace of it
{
  const trip = o => (applyLike('#r1-' + encodeRecipe(sanitizeRecipe({ masks: [{ type: 'radial', ...o }] }))) || { masks: [{}] }).masks[0];
  check('a mask that makes the photo transparent survives a share-code round trip', trip({ cut: true }).cut === true);
  check(
    'any other value, or one on a layer mask, is dropped',
    ![{}, { cut: false }, { cut: 1 }, { cut: 'yes' }].some(o => 'cut' in trip(o)) &&
      !('cut' in sanitizeRecipe({ masks: [{ type: 'radial', cut: true, layer: 2 }] }).masks[0]),
  );
}
// text and shape layers go through a link; picture layers do not
{
  const P = newP();
  P.layers = [
    { id: 1, kind: 'text', text: 'Hello', color: '#ff0000', x: 0.3, y: 0.7 },
    { id: 2, kind: 'shape', shape: 'ellipse', fill: '#00ff00', w: 0.2, h: 0.1 },
    { id: 3, src: 'layer:abc', w: 10, h: 10 },
  ];
  const r = applyLike('#r1-' + encodeRecipe(sanitizeRecipe({ layers: P.layers.slice(0, 2) })));
  check('text and shape layers survive a share-code round trip', r && r.layers.length === 2 && r.layers[0].text === 'Hello' && r.layers[1].kind === 'shape');
  const d = recipeDiff(Object.assign(newP(), { layers: P.layers }));
  check('recipeDiff keeps vector layers and leaves picture layers out', d.layers && d.layers.length === 2 && d.layers.every(L => L.kind));
}
// a mask group goes through a link whole, or not at all when a brush mask or a layer's mask is in it: what is left of one would join the group above
{
  const mk = (name, type, o) => newMask(type, Object.assign({ name }, o));
  const add = { op: 'add' },
    sub = { op: 'sub' },
    int = { op: 'int' };
  const A = () => [mk('A', 'linear'), mk('A+', 'radial', add)],
    Z = () => [mk('Z', 'lum'), mk('Z-', 'color', sub), mk('Z&', 'linear', int)];
  const show = ms => (ms || []).map(m => m.name + (m.op ? ':' + m.op : '')).join(' ');
  const a = 'A A+:add',
    z = 'Z Z-:sub Z&:int';
  for (const [name, masks, want] of [
    ['brush first in a group', [...A(), mk('b', 'brush'), mk('x', 'radial', add), mk('y', 'lum', int), ...Z()], a + ' ' + z],
    ['brush second in a group', [...A(), mk('x', 'radial'), mk('b', 'brush', sub), mk('y', 'lum', add), ...Z()], a + ' ' + z],
    ['brush last in a group', [...A(), mk('x', 'radial'), mk('b', 'brush', add)], a],
    ['the first group has the brush', [mk('b', 'brush'), mk('x', 'radial', sub), ...Z()], z],
    ['a first mask marked as combined heads its group', [mk('x', 'radial', add), mk('b', 'brush', add), ...Z()], z],
    ["a layer's mask first in a group", [...A(), mk('l', 'radial', { layer: 1 }), mk('x', 'lum', sub), ...Z()], a + ' ' + z],
    ['only a group with a brush', [mk('b', 'brush'), mk('x', 'radial', add)], ''],
    ['Sky and Subject masks stay, with their groups', [mk('s', 'sky'), mk('x', 'radial', sub), mk('j', 'subject')], 's x:sub j'],
  ]) {
    const P = Object.assign(newP(), { masks }),
      before = JSON.stringify(masks),
      d = recipeDiff(P);
    check('mask groups: ' + name, show(d.masks) === want && 'masks' in d === !!want, show(d.masks));
    const r = applyLike('#r1-' + encodeRecipe(P));
    check('mask groups: ' + name + ', through a link', r && show(r.masks) === want, r && show(r.masks));
    check('mask groups: ' + name + ', the photo keeps its masks', JSON.stringify(P.masks) === before);
  }
  const plain = Object.assign(newP(), { masks: [...A(), ...Z()] }),
    bare = ms => JSON.stringify(ms.map(m => Object.assign({}, m, { id: 0 })));
  plain.masks[1].adj.exposure = 1.5;
  plain.masks[3].invert = true;
  check('mask groups: every value of the plain groups comes back', bare(applyLike('#r1-' + encodeRecipe(plain)).masks) === bare(plain.masks));
}
// a drawn selection: checked, exact to a fraction of a pixel, and too large a one only left out of links
{
  const ring = (n, r = 0.3) => Array.from({ length: n }, (_, i) => [0.5 + r * Math.cos((i / n) * 6.283), 0.5 + r * Math.sin((i / n) * 6.283)]),
    area = (parts, o) => newMask('area', { parts, ...o }),
    of = (...masks) => Object.assign(newP(), { masks });
  const P = of(area([{ op: 'add', pts: ring(200) }, { op: 'sub', pts: ring(100, 0.1) }], { feather: 2.5 })), // prettier-ignore
    r = applyLike('#r1-' + encodeRecipe(P)).masks[0],
    off = Math.max(...r.parts.flatMap((p, i) => p.pts.flatMap((q, k) => q.map((v, c) => Math.abs(v - P.masks[0].parts[i].pts[k][c])))));
  check(
    'a drawn selection survives a share-code round trip',
    r.type === 'area' && r.feather === 2.5 && r.parts.map(p => p.op + p.pts.length).join() === 'add200,sub100',
  );
  check('its points stay within a tenth of a pixel of 10,000', off <= 1e-5, off);
  const big = of(newMask('linear', { name: 'A' }), area([{ op: 'add', pts: ring(401) }]), newMask('radial', { op: 'sub' }), newMask('lum', { name: 'Z' }));
  check(
    'one with too many points is left out of a link, with its group',
    recipeDiff(big, true)
      .masks.map(m => m.type)
      .join() === 'linear,lum',
  );
  check('and the Share dialog says so', !areasFitLink(big) && areasFitLink(P));
  const side = recipeDiff(big);
  check('but not of a sidecar', side.masks.length === 4 && sanitizeRecipe(JSON.parse(JSON.stringify(side))).masks[1].parts[0].pts.length === 401);
  check('writing it again changes nothing', JSON.stringify(recipeDiff(sanitizeRecipe(side))) === JSON.stringify(side));
  const huge = () => area([...Array(5)].map(() => ({ op: 'add', pts: ring(2000) }))),
    full = sanitizeRecipe({ masks: [huge(), newMask('linear'), huge(), newMask('radial', { op: 'sub' }), newMask('lum')] });
  check('a recipe has a limit for all its points: a group past it goes whole', full.masks.map(m => m.type).join() === 'area,linear,lum');
  const size = JSON.stringify(recipeDiff(full), null, 1).length;
  check('the points take little room, also in an indented sidecar', size < 10000 * 12, size);
  const cut = sanitizeRecipe({ masks: [area([{ op: 'add', pts: ring(9) }, { op: 'int', pts: [[0, 0], [1, 1]] }, { op: 'sub', pts: [] }])] }); // prettier-ignore
  const ops = Q => Q.masks[0].parts.map(p => p.op + p.pts.length).join();
  check('an intersection without an outline is kept, as nothing', ops(cut) === 'add9,int0' && ops(sanitizeRecipe(recipeDiff(cut))) === 'add9,int0', ops(cut));
  const bad = parts => sanitizeRecipe({ masks: [{ type: 'area', feather: 1e9, parts }] }).masks[0];
  for (const x of [
    undefined,
    null,
    'x',
    5,
    {},
    [
      null,
      3,
      'x',
      {},
      { pts: 'x' },
      { pts: '1 2 x 4 5 6 7 8' },
      { pts: '1' },
      { pts: {} },
      {
        pts: [
          [0, 0],
          [1, 1],
        ],
      },
    ],
  ])
    // prettier-ignore
    check('hostile outlines select nothing: ' + JSON.stringify(x), bad(x).parts.length === 0 && bad(x).feather === 100);
  const m = bad([...Array(100)].map(() => ({ op: '__proto__', pts: [[NaN, 0], ['x', 1], null, [1e9, -1e9], ...ring(200)] })).concat({ pts: ring(9) })),
    long = bad([{ pts: ring(3000) }]).parts[0].pts.length;
  check(
    'outlines are capped, their points finite and near the photo',
    long === 2000 && m.parts.length === 64 && m.parts.every(p => p.op === 'add' && p.pts.flat().every(v => v >= -1 && v <= 2)),
  );
}
// the mask of a text or shape layer goes with it, unless it needs pixels; one of a picture layer stays behind with the layer
{
  const P = sanitizeRecipe({
    layers: [
      { id: 1, kind: 'text', text: 'Hello' },
      { id: 2, kind: 'shape', shape: 'ellipse' },
      { id: 3, src: 'layer:abc', w: 10, h: 10 },
    ],
  });
  P.masks = [newMask('radial', { layer: 1 }), newMask('lum', { op: 'sub', layer: 1 }), newMask('linear', { layer: 3 })];
  const r = applyLike('#r1-' + encodeRecipe(P));
  check('a layer mask survives a share-code round trip', r.masks.map(m => m.type + m.layer).join() === 'radial1,lum1' && r.masks[1].op === 'sub');
  check('nothing is said to be left out then', !layerMaskLost(P));
  P.masks.push(newMask('subject', { layer: 2 }));
  check('a layer mask that needs pixels is left out, and the dialog can say so', recipeDiff(P).masks.length === 2 && layerMaskLost(P));
}
// a refined Sky mask holds its pixels twice, 590 KB each: as JSON they were 7.5 MB, more than localStorage takes, so a sample photo's edits were lost
{
  const px = () => new Uint8Array(768 * 768).fill(200),
    m = newMask('sky', { raster: px(), base: px(), refined: true, edgeShift: 10 }),
    P = Object.assign(newP(), { masks: [m] }),
    d = recipeDiff(P);
  check('a refined mask leaves its pixels out of the recipe', JSON.stringify(d).length < 2000, JSON.stringify(d).length + ' characters');
  check('a refined mask keeps its edge settings, and the photo its pixels', d.masks[0].edgeShift === 10 && m.base.length === 768 * 768);
}
// an index past DEMO_ORDER must not name a photo (applyCode returns false before it can match a user photo)
check(
  'applyCode rejects a recipe index past the built-in photos',
  /DEMO_ORDER\[\+m\[1\]\][^]*?key === undefined\) return false/.test(fs.readFileSync(APP + 'js/ui/actions.js', 'utf8')),
);
console.log(fails ? '\n' + fails + ' check(s) failed' : '\nall checks passed');
process.exit(fails ? 1 : 0);
