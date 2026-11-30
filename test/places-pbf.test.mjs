import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { runPipeline, transliterateEnToBn } from '../scripts/build-places-pbf.mjs';

// Minimal protobuf encoder to build a valid synthetic .osm.pbf test fixture
const varint = n => {
  let v = BigInt(n);
  const out = [];
  while (v >= 0x80n) { out.push(Number(v & 0x7fn) | 0x80); v >>= 7n; }
  out.push(Number(v));
  return Buffer.from(out);
};
const zigzag = n => (BigInt(n) << 1n) ^ (BigInt(n) >> 63n);
const fieldBytes = (f, b) => Buffer.concat([varint((f << 3) | 2), varint(b.length), b]);
const fieldVarint = (f, v) => Buffer.concat([varint((f << 3) | 0), varint(v)]);

function makePbf(nodes, ways) {
  const strList = [''];
  const strIdx = s => {
    let i = strList.indexOf(s);
    if (i < 0) { i = strList.length; strList.push(s); }
    return i;
  };
  // DenseNodes
  const ids = [], lats = [], lons = [], kvs = [];
  let pId = 0, pLat = 0, pLon = 0;
  for (const n of nodes) {
    const rLat = Math.round(n.lat * 1e7), rLon = Math.round(n.lon * 1e7);
    ids.push(varint(zigzag(n.id - pId))); pId = n.id;
    lats.push(varint(zigzag(rLat - pLat))); pLat = rLat;
    lons.push(varint(zigzag(rLon - pLon))); pLon = rLon;
    for (const [k, v] of Object.entries(n.tags || {})) {
      kvs.push(varint(strIdx(k)), varint(strIdx(v)));
    }
    kvs.push(varint(0));
  }
  const dense = Buffer.concat([
    fieldBytes(1, Buffer.concat(ids)),
    fieldBytes(8, Buffer.concat(lats)),
    fieldBytes(9, Buffer.concat(lons)),
    fieldBytes(10, Buffer.concat(kvs)),
  ]);
  const wayBufs = ways.map(w => {
    const ks = [], vs = [], rs = [];
    let pr = 0;
    for (const [k, v] of Object.entries(w.tags || {})) { ks.push(varint(strIdx(k))); vs.push(varint(strIdx(v))); }
    for (const r of w.refs) { rs.push(varint(zigzag(r - pr))); pr = r; }
    return Buffer.concat([
      fieldVarint(1, w.id),
      fieldBytes(2, Buffer.concat(ks)),
      fieldBytes(3, Buffer.concat(vs)),
      fieldBytes(8, Buffer.concat(rs)),
    ]);
  });
  const stBuf = Buffer.concat(strList.map(s => fieldBytes(1, Buffer.from(s, 'utf8'))));
  const primGroup = Buffer.concat([fieldBytes(2, dense), ...wayBufs.map(wb => fieldBytes(3, wb))]);
  const primBlock = Buffer.concat([fieldBytes(1, stBuf), fieldBytes(2, primGroup)]);
  const zData = zlib.deflateSync(primBlock);
  const blob = Buffer.concat([fieldVarint(2, primBlock.length), fieldBytes(3, zData)]);
  const hdr = Buffer.concat([fieldBytes(1, Buffer.from('OSMData')), fieldVarint(3, blob.length)]);
  const len = Buffer.alloc(4); len.writeUInt32BE(hdr.length, 0);
  return Buffer.concat([len, hdr, blob]);
}

const tmp = fs.mkdtempSync(path.join(process.cwd(), '.tmp-pbf-test-'));
try {
  const rawDir = path.join(tmp, 'raw');
  const outDir = path.join(tmp, 'out');
  const repPath = path.join(tmp, 'report.md');
  fs.mkdirSync(rawDir, { recursive: true });

  // Part 1 & Part 2 (overlapping node/way to verify deduplication + touching road merge)
  const nodes1 = [
    { id: 1, lat: 23.7500, lon: 90.3800 },
    { id: 2, lat: 23.7510, lon: 90.3800 },
    { id: 10, lat: 23.7505, lon: 90.3805, tags: { amenity: 'place_of_worship', religion: 'muslim', name: 'Baitul Aman Masjid' } },
    { id: 11, lat: 23.7506, lon: 90.3806, tags: { amenity: 'school' } }, // unnamed important
  ];
  const ways1 = [
    { id: 100, refs: [1, 2], tags: { highway: 'primary', 'name:en': 'Mirpur Road', 'name:bn': 'মিরপুর রোড' } },
  ];
  const nodes2 = [
    { id: 2, lat: 23.7510, lon: 90.3800 }, // duplicate node
    { id: 3, lat: 23.7520, lon: 90.3800 },
    { id: 12, lat: 23.7515, lon: 90.3808, tags: { place: 'neighbourhood', name: 'ধানমন্ডি' } },
  ];
  const ways2 = [
    { id: 101, refs: [2, 3], tags: { highway: 'primary', 'name:en': 'Mirpur Road', 'name:bn': 'মিরপুর রোড' } }, // touches way 100
    { id: 102, refs: [1, 3], tags: { highway: 'residential' } }, // unnamed road
  ];

  fs.writeFileSync(path.join(rawDir, 'north.osm.pbf'), makePbf(nodes1, ways1));
  fs.writeFileSync(path.join(rawDir, 'south.osm.pbf'), makePbf(nodes2, ways2));

  const res = runPipeline({ rawDir, outDir, reportPath: repPath });
  assert.equal(res.total, 3, 'Expected 2 POIs + 1 merged road');

  const idx = JSON.parse(fs.readFileSync(path.join(outDir, 'index.json'), 'utf8'));
  const cellKeys = Object.keys(idx.cells);
  assert.ok(cellKeys.length >= 1, 'Expected at least 1 grid cell');
  const all = cellKeys.flatMap(k => JSON.parse(fs.readFileSync(path.join(outDir, k + '.json'), 'utf8')));
  const road = all.find(f => f.type === 'road');
  assert.ok(road && Array.isArray(road.geom) && road.geom.length >= 2, 'Merged road must have simplified geom polyline');
  assert.equal(road.nameBn, 'মিরপুর রোড');

  const mosque = all.find(f => f.subtype === 'mosque');
  assert.equal(mosque.transliterated, true);
  assert.ok(/মসজিদ/.test(mosque.nameBn), `Expected মসজিদ in ${mosque.nameBn}`);

  const rep = fs.readFileSync(repPath, 'utf8');
  assert.ok(rep.includes('`amenity:school`'), 'Report must list unnamed school');
  assert.ok(rep.includes('`road:residential`'), 'Report must list unnamed residential road');
  assert.ok(fs.existsSync(path.join(outDir, cellKeys[0] + '.json.gz')), 'Expected .json.gz alongside .json');
  assert.ok(/রোড/.test(transliterateEnToBn('Station Road')));
  console.log('places-pbf.test.mjs PASSED');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
