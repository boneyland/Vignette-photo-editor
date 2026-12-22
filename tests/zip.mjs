// The zip writer (js/app/zip.js) without a browser: Blob inputs, the CRCs against a bit-by-bit one, a set split by a small limit
// with every part a whole zip, a file too large for any part refused, and the part names sendZips() hands on.
// usage: node tests/zip.mjs
import { crc32, makeZips, sendZips } from '../js/app/zip.js';

let fails = 0;
const check = (name, ok, extra) => {
  if (!ok) fails++;
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (!ok && extra ? '  (' + extra + ')' : ''));
};
// CRC-32 a bit at a time, apart from the table in zip.js (zlib.crc32 needs Node 22.2, package.json allows 22.0)
function refCrc(u8) {
  let c = 0xffffffff;
  for (const b of u8) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
// reads a stored zip from its end record, as an unzipper does; throws on anything out of place
async function unzip(blob) {
  const u = Buffer.from(await blob.arrayBuffer()),
    end = u.length - 22;
  if (u.readUInt32LE(end) !== 0x06054b50) throw new Error('no end record');
  const n = u.readUInt16LE(end + 10),
    size = u.readUInt32LE(end + 12),
    start = u.readUInt32LE(end + 16);
  if (start + size !== end) throw new Error('central directory out of place');
  const files = [];
  let at = start,
    local = 0;
  for (let i = 0; i < n; i++) {
    if (u.readUInt32LE(at) !== 0x02014b50) throw new Error('central entry');
    const crc = u.readUInt32LE(at + 16),
      len = u.readUInt32LE(at + 20),
      nl = u.readUInt16LE(at + 28),
      off = u.readUInt32LE(at + 42),
      name = u.toString('utf8', at + 46, at + 46 + nl);
    if (off !== local || u.readUInt32LE(off) !== 0x04034b50 || u.readUInt32LE(off + 14) !== crc || u.readUInt32LE(off + 18) !== len)
      throw new Error('local header of ' + name);
    const data = u.subarray(off + 30 + nl, off + 30 + nl + len);
    if (refCrc(data) !== crc) throw new Error('CRC of ' + name);
    files.push({ name, data });
    local = off + 30 + nl + len;
    at += 46 + nl;
  }
  if (local !== start) throw new Error('gap before the central directory');
  return files;
}
const files = [0, 1, 2, 3, 4].map(i => {
  const bytes = Buffer.alloc(200000 + i, i * 37 + 1);
  for (let k = 0; k < bytes.length; k += 7) bytes[k] = k;
  return { name: 'photo ' + i + ' é.jpg', bytes, data: new Blob([bytes]) };
});
const same = got => got.length === files.length && got.every((f, i) => f.name === files[i].name && f.data.equals(files[i].bytes));
check('crc32 in pieces agrees with the reference', crc32(files[1].bytes.subarray(999), crc32(files[1].bytes.subarray(0, 999))) === refCrc(files[1].bytes));

const one = await makeZips(files);
check('one zip, of type application/zip', one.length === 1 && one[0].type === 'application/zip');
check('every file reads back, CRCs right', same(await unzip(one[0])));

// each entry: 30 + 46 header bytes, the name twice, the data; 22 for the end record
const cost = f => 76 + 2 * Buffer.byteLength(f.name) + f.bytes.length,
  two = 22 + cost(files[0]) + cost(files[1]);
for (const [limit, want] of [
  [two, [2, 1, 1, 1]], // the later, longer files do not fit in pairs
  [two + 10, [2, 2, 1]],
  [500000, [2, 2, 1]],
]) {
  const parts = await makeZips(files, { bytes: limit }),
    got = await Promise.all(parts.map(unzip));
  check(
    'split at ' + limit + ' bytes: each part within it and readable, all files in order',
    parts.every(p => p.size <= limit) && got.map(g => g.length).join() === want.join() && same(got.flat()),
    parts.map(p => p.size).join() + ' / ' + got.map(g => g.length).join(),
  );
}
const counted = await makeZips(files, { count: 2 });
check('split by the file count', counted.length === 3 && same((await Promise.all(counted.map(unzip))).flat()));

const fits = 22 + cost(files[4]);
check('a file that just fits gets a part of its own', (await makeZips([files[4]], { bytes: fits }))[0].size === fits);
const err = await makeZips(files, { bytes: fits - 1 }).then(
  () => null,
  e => e.message,
);
check('a file no part can hold is refused, by name', !!err && err.includes(files[4].name) && /too large/.test(err), err);
// past 4 GiB by the sizes alone: nothing is read, so no such data is needed
const huge = { name: 'huge.png', data: /** @type {any} */ ({ size: 2 ** 32 - 1 }) };
check(
  'a file of 4 GiB less one byte is refused at the default limit',
  await makeZips([huge]).then(
    () => false,
    e => /huge\.png/.test(e.message),
  ),
);
check('no files: one empty zip', (await makeZips([])).map(z => z.size).join() === '22');

for (const [limit, names] of [
  [undefined, ['set.zip']],
  [{ count: 3 }, ['set-part-1.zip', 'set-part-2.zip']],
]) {
  const sent = [];
  let made = null;
  const msg = await sendZips(
    files,
    'set.zip',
    async (blob, name) => (sent.push({ blob, name, after: !!made }), 'Saved: ' + name),
    m => (made = m),
    limit,
  );
  check(
    'sendZips: ' + names.join(' and '),
    sent.map(s => s.name).join() === names.join() && sent.every(s => s.after) && made.parts.join() === names.join(),
    sent.map(s => s.name).join(),
  );
  check(
    'sendZips: the size is of all parts, and the message names each',
    made.size === sent.reduce((s, p) => s + p.blob.size, 0) && msg === names.map(n => 'Saved: ' + n).join(' · '),
    msg,
  );
}
let n = 0;
const said = await sendZips(
  files,
  'set.zip',
  async () => (n++ ? 'Saved.' : 'Not saved.'),
  () => {},
  { count: 3 },
);
check('a part that was not saved is named', said === 'set-part-1.zip: Not saved. · set-part-2.zip: Saved.', said);
console.log(fails ? fails + ' FAILED' : 'all passed');
process.exit(fails ? 1 : 0);
