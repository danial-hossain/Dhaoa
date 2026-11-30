#!/usr/bin/env node
// Offline build-time geospatial pipeline for Dhaoa (Dhaka).
// Input: data/raw/*.osm.pbf (from https://extract.bbbike.org/).
// Uses `osmium merge` + `osmium tags-filter` when installed, or pure-Node PBF reader otherwise.
// Outputs 500m grid tiles at client/public/places/{z}/{x}/{y}.json (+ .json.gz + index.json)
// and writes the coverage report to docs/PLACES_COVERAGE.md.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readOsmPbf } from './osm-pbf.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OV_PATH = path.join(ROOT, 'client/public/map/overview.json');
const DEFAULT_RAW = fs.existsSync('/data/raw') ? '/data/raw' : path.join(ROOT, 'data/raw');
const DEFAULT_OUT = path.join(ROOT, 'client/public/places');
const DEFAULT_REPORT = path.join(ROOT, 'docs/PLACES_COVERAGE.md');
const CELL = 500;

const ROAD_HW = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service']);
const PLACE_VALS = new Set(['suburb', 'neighbourhood', 'quarter', 'village', 'locality']);
const AMENITY_VALS = new Set(['place_of_worship', 'school', 'college', 'university', 'hospital', 'clinic', 'pharmacy', 'bank', 'atm', 'police', 'fire_station', 'marketplace', 'restaurant', 'cafe', 'fuel', 'bus_station', 'post_office']);
const LEISURE_VALS = new Set(['park', 'playground', 'stadium', 'pitch']);
const RAIL_VALS = new Set(['station', 'subway_entrance', 'halt']);
const PT_VALS = new Set(['stop_position', 'platform']);
const LANDUSE_VALS = new Set(['residential', 'commercial', 'industrial']);

// ---- Name resolution & English -> Bengali transliterator ----
const PHRASES = [
  [/\bRoad\b/gi, 'রোড'], [/\bRd\b/gi, 'রোড'], [/\bStreet\b/gi, 'স্ট্রিট'], [/\bSt\b/gi, 'স্ট্রিট'],
  [/\bAvenue\b/gi, 'এভিনিউ'], [/\bAve\b/gi, 'এভিনিউ'], [/\bLane\b/gi, 'লেন'],
  [/\bSarani\b/gi, 'সরণি'], [/\bBazar\b/gi, 'বাজার'], [/\bBazaar\b/gi, 'বাজার'],
  [/\bMarket\b/gi, 'মার্কেট'], [/\bMosque\b/gi, 'মসজিদ'], [/\bMasjid\b/gi, 'মসজিদ'],
  [/\bJame\b/gi, 'জামে'], [/\bSchool\b/gi, 'স্কুল'], [/\bCollege\b/gi, 'কলেজ'],
  [/\bUniversity\b/gi, 'বিশ্ববিদ্যালয়'], [/\bHospital\b/gi, 'হাসপাতাল'], [/\bClinic\b/gi, 'ক্লিনিক'],
  [/\bPharmacy\b/gi, 'ফার্মেসি'], [/\bBank\b/gi, 'ব্যাংক'], [/\bPolice\b/gi, 'পুলিশ'],
  [/\bStation\b/gi, 'স্টেশন'], [/\bMetro\b/gi, 'মেট্রো'], [/\bBridge\b/gi, 'সেতু'],
  [/\bPark\b/gi, 'পার্ক'], [/\bStadium\b/gi, 'স্টেডিয়াম'], [/\bSector\b/gi, 'সেক্টর'],
  [/\bBlock\b/gi, 'ব্লক'], [/\bHousing\b/gi, 'হাউজিং'], [/\bDhaka\b/gi, 'ঢাকা'],
  [/\bMirpur\b/gi, 'মিরপুর'], [/\bUttara\b/gi, 'উত্তরা'], [/\bDhanmondi\b/gi, 'ধানমন্ডি'],
  [/\bGulshan\b/gi, 'গুলশান'], [/\bBanani\b/gi, 'বনানী'], [/\bMohammadpur\b/gi, 'মোহাম্মদপুর'],
  [/\bMotijheel\b/gi, 'মতিঝিল'], [/\bFarmgate\b/gi, 'ফার্মগেট'], [/\bJatrabari\b/gi, 'যাত্রাবাড়ী'],
  [/\bBadda\b/gi, 'বাড্ডা'], [/\bNorth\b/gi, 'উত্তর'], [/\bSouth\b/gi, 'দক্ষিণ'],
  [/\bEast\b/gi, 'পূর্ব'], [/\bWest\b/gi, 'পশ্চিম'], [/\bNew\b/gi, 'নতুন'],
];
const DIGRAPHS = [
  ['sh', 'শ'], ['ch', 'চ'], ['kh', 'খ'], ['gh', 'ঘ'], ['th', 'থ'], ['dh', 'ধ'],
  ['ph', 'ফ'], ['bh', 'ভ'], ['ng', 'ং'], ['ee', 'ী'], ['oo', 'ু'], ['aa', 'া'], ['ai', 'াই'], ['ou', 'ৌ'],
];
const CHAR_MAP = {
  a: 'া', b: 'ব', c: 'ক', d: 'দ', e: 'ে', f: 'ফ', g: 'গ', h: 'হ', i: 'ি', j: 'জ',
  k: 'ক', l: 'ল', m: 'ম', n: 'ন', o: 'ো', p: 'প', q: 'ক', r: 'র', s: 'স', t: 'ত',
  u: 'ু', v: 'ভ', w: 'ও', x: 'ক্স', y: 'ই', z: 'জ',
};
const BN_DIGITS = d => '০১২৩৪৫৬৭৮৯'[d];

export function transliterateEnToBn(en) {
  let s = String(en || '').trim();
  if (!s) return '';
  for (const [re, bn] of PHRASES) s = s.replace(re, bn);
  return s.split(/\s+/).map(tok => {
    if (/[\u0980-\u09FF]/.test(tok)) return tok.replace(/\d/g, BN_DIGITS);
    if (/^\d+$/.test(tok)) return tok.replace(/\d/g, BN_DIGITS);
    let out = '', i = 0;
    const low = tok.toLowerCase();
    while (i < low.length) {
      const two = low.slice(i, i + 2);
      const dg = DIGRAPHS.find(([k]) => k === two);
      if (dg) { out += dg[1]; i += 2; continue; }
      const ch = low[i];
      if (i === 0 && ch === 'a') { out += 'আ'; i++; continue; }
      if (i === 0 && ch === 'e') { out += 'এ'; i++; continue; }
      if (i === 0 && ch === 'i') { out += 'ই'; i++; continue; }
      if (i === 0 && ch === 'o') { out += 'ও'; i++; continue; }
      if (i === 0 && ch === 'u') { out += 'উ'; i++; continue; }
      out += CHAR_MAP[ch] ?? (/\d/.test(ch) ? BN_DIGITS(ch) : ch);
      i++;
    }
    return out;
  }).join(' ');
}

export function resolveNames(t) {
  const rawName = t.name || '';
  const hasBn = /[\u0980-\u09FF]/.test(rawName);
  const hasLat = /[A-Za-z]/.test(rawName);
  let nameBn = t['name:bn'] || (hasBn ? rawName : '');
  const nameEn = t['name:en'] || (hasLat ? rawName : '') || (!hasBn && rawName ? rawName : '') || t.ref || '';
  let transliterated = false;
  if (!nameBn && nameEn) {
    nameBn = transliterateEnToBn(nameEn);
    transliterated = true;
  }
  return { nameBn: nameBn.trim(), nameEn: nameEn.trim(), transliterated };
}

function classify(t, isWay) {
  if (t.highway && ROAD_HW.has(t.highway)) return { type: 'road', subtype: t.highway, importantUnnamed: true };
  if (!isWay && t.place && PLACE_VALS.has(t.place)) return { type: 'place', subtype: t.place, importantUnnamed: false };
  if (t.railway && RAIL_VALS.has(t.railway)) return { type: 'metro', subtype: t.railway, importantUnnamed: true };
  if (t.public_transport && PT_VALS.has(t.public_transport)) return { type: 'transit', subtype: t.public_transport, importantUnnamed: true };
  if (isWay && (t.man_made === 'bridge' || t.bridge === 'yes')) return { type: 'bridge', subtype: 'bridge', importantUnnamed: false };
  if (t.amenity && AMENITY_VALS.has(t.amenity)) {
    const sub = t.amenity === 'place_of_worship' && t.religion === 'muslim' ? 'mosque'
      : t.amenity === 'place_of_worship' ? 'worship' : t.amenity;
    if (t.amenity === 'place_of_worship' && t.religion !== 'muslim') return null;
    return { type: 'amenity', subtype: sub, importantUnnamed: true };
  }
  if (t.shop) return { type: 'shop', subtype: t.shop, importantUnnamed: true };
  if (t.leisure && LEISURE_VALS.has(t.leisure)) return { type: 'leisure', subtype: t.leisure, importantUnnamed: true };
  if (t.building && t.building !== 'no') return { type: 'building', subtype: t.building, importantUnnamed: false };
  if (isWay && t.landuse && LANDUSE_VALS.has(t.landuse)) return { type: 'landuse', subtype: t.landuse, importantUnnamed: false };
  return null;
}

function priorityFor(type, sub) {
  if (type === 'road') {
    if (sub === 'motorway' || sub === 'trunk' || sub === 'primary') return 95;
    if (sub === 'secondary') return 75;
    if (sub === 'tertiary') return 58;
    return 44;
  }
  if (type === 'metro' || sub === 'hospital' || sub === 'university' || sub === 'mall') return 84;
  if (type === 'bridge') return 78;
  if (type === 'place') return sub === 'suburb' ? 76 : 66;
  if (sub === 'mosque' || sub === 'school' || sub === 'college' || sub === 'marketplace' || sub === 'park' || sub === 'stadium') return 64;
  if (type === 'amenity' || type === 'leisure' || type === 'transit') return 52;
  if (type === 'shop') return 42;
  return 38;
}

// ---- Douglas-Peucker polyline simplification (~3m tolerance) ----
function perpDist(p, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const len2 = dx * dx + dz * dz;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
}
function simplifyDP(pts, tol = 3) {
  if (pts.length <= 2) return pts;
  let maxD = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpDist(pts[i], pts[0], pts[pts.length - 1]);
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD > tol) {
    const L = simplifyDP(pts.slice(0, idx + 1), tol);
    const R = simplifyDP(pts.slice(idx), tol);
    return L.slice(0, -1).concat(R);
  }
  return [pts[0], pts[pts.length - 1]];
}

// Merge touching road segments with the same name + subtype into continuous polylines
function mergeRoads(roads) {
  const byKey = new Map();
  for (const r of roads) {
    const key = `${r.subtype}|${(r.nameBn || r.nameEn).toLowerCase()}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(r);
  }
  const merged = [];
  const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 6;
  for (const group of byKey.values()) {
    const chains = [];
    for (const seg of group) {
      let pts = seg.geom;
      if (!pts || pts.length < 2) continue;
      let attached = false;
      for (const ch of chains) {
        const cStart = ch.pts[0], cEnd = ch.pts[ch.pts.length - 1];
        const sStart = pts[0], sEnd = pts[pts.length - 1];
        if (near(cEnd, sStart)) { ch.pts.push(...pts.slice(1)); attached = true; break; }
        if (near(cEnd, sEnd)) { ch.pts.push(...pts.slice(0, -1).reverse()); attached = true; break; }
        if (near(cStart, sEnd)) { ch.pts.unshift(...pts.slice(0, -1)); attached = true; break; }
        if (near(cStart, sStart)) { ch.pts.unshift(...pts.slice(1).reverse()); attached = true; break; }
      }
      if (!attached) chains.push({ base: seg, pts: [...pts] });
    }
    for (const ch of chains) {
      const simp = simplifyDP(ch.pts, 3).map(([x, z]) => [Math.round(x), Math.round(z)]);
      const mid = simp[Math.floor(simp.length / 2)];
      merged.push({ ...ch.base, x: mid[0], z: mid[1], geom: simp });
    }
  }
  return merged;
}

function hasOsmium() {
  const r = spawnSync('osmium', ['--version'], { stdio: 'ignore' });
  return r.status === 0;
}

function maybeOsmiumMerge(pbfFiles, tmpDir) {
  if (!hasOsmium()) return pbfFiles;
  const merged = path.join(tmpDir, 'merged.osm.pbf');
  const filtered = path.join(tmpDir, 'filtered.osm.pbf');
  if (pbfFiles.length > 1) {
    execFileSync('osmium', ['merge', '--overwrite', '-o', merged, ...pbfFiles], { stdio: 'inherit' });
  } else {
    fs.copyFileSync(pbfFiles[0], merged);
  }
  execFileSync('osmium', [
    'tags-filter', '--overwrite', '-o', filtered, merged,
    'w/highway', 'n/place', 'nw/amenity', 'nw/shop', 'nw/leisure',
    'nw/railway', 'nw/public_transport', 'w/man_made=bridge', 'w/bridge=yes',
    'nw/building', 'w/landuse',
  ], { stdio: 'inherit' });
  return [filtered];
}

export function runPipeline({ rawDir = DEFAULT_RAW, outDir = DEFAULT_OUT, reportPath = DEFAULT_REPORT } = {}) {
  const ov = JSON.parse(fs.readFileSync(OV_PATH, 'utf8'));
  const [LON0, LAT0] = ov.origin;
  const { kx, ky } = ov;
  const toXZ = (lon, lat) => [Math.round((lon - LON0) * kx), Math.round((lat - LAT0) * ky)];

  if (!fs.existsSync(rawDir)) throw new Error(`Missing raw PBF directory: ${rawDir}`);
  const pbfFiles = fs.readdirSync(rawDir).filter(f => f.endsWith('.osm.pbf')).map(f => path.join(rawDir, f));
  if (!pbfFiles.length) throw new Error(`No *.osm.pbf files found in ${rawDir}. Download Dhaka extract from https://extract.bbbike.org/`);

  const tmpDir = path.join(ROOT, '.tmp-osm');
  let inputFiles = pbfFiles;
  if (hasOsmium()) {
    fs.mkdirSync(tmpDir, { recursive: true });
    inputFiles = maybeOsmiumMerge(pbfFiles, tmpDir);
  }

  const nodeCoords = new Map(); // id -> [lat, lon]
  const seenNodes = new Set(), seenWays = new Set();
  const namedPoints = [];
  const namedRoads = [];
  const unnamedImportant = new Map(); // "type=subtype" -> count

  for (const f of inputFiles) {
    readOsmPbf(f, {
      onNode(id, lat, lon, tags) {
        nodeCoords.set(id, [lat, lon]);
        if (seenNodes.has(id)) return;
        seenNodes.add(id);
        const cls = classify(tags, false);
        if (!cls) return;
        const { nameBn, nameEn, transliterated } = resolveNames(tags);
        if (!nameBn && !nameEn) {
          if (cls.importantUnnamed) {
            const k = `${cls.type}:${cls.subtype}`;
            unnamedImportant.set(k, (unnamedImportant.get(k) || 0) + 1);
          }
          return;
        }
        const [x, z] = toXZ(lon, lat);
        namedPoints.push({
          id: `osm:n${id}`, nameBn, nameEn, type: cls.type, subtype: cls.subtype,
          lat: +lat.toFixed(6), lon: +lon.toFixed(6), x, z, geom: null,
          priority: priorityFor(cls.type, cls.subtype), transliterated,
        });
      },
      onWay(id, refs, tags) {
        if (seenWays.has(id)) return;
        seenWays.add(id);
        const cls = classify(tags, true);
        if (!cls) return;
        const ptsLatLon = refs.map(r => nodeCoords.get(r)).filter(Boolean);
        if (!ptsLatLon.length) return;
        const { nameBn, nameEn, transliterated } = resolveNames(tags);
        if (!nameBn && !nameEn) {
          if (cls.importantUnnamed) {
            const k = `${cls.type}:${cls.subtype}`;
            unnamedImportant.set(k, (unnamedImportant.get(k) || 0) + 1);
          }
          return;
        }
        const ptsXZ = ptsLatLon.map(([lat, lon]) => toXZ(lon, lat));
        const mid = ptsLatLon[Math.floor(ptsLatLon.length / 2)];
        const [mx, mz] = toXZ(mid[1], mid[0]);
        if (cls.type === 'road') {
          namedRoads.push({
            id: `osm:w${id}`, nameBn, nameEn, type: 'road', subtype: cls.subtype,
            lat: +mid[0].toFixed(6), lon: +mid[1].toFixed(6), x: mx, z: mz,
            geom: ptsXZ, priority: priorityFor('road', cls.subtype), transliterated,
          });
        } else {
          namedPoints.push({
            id: `osm:w${id}`, nameBn, nameEn, type: cls.type, subtype: cls.subtype,
            lat: +mid[0].toFixed(6), lon: +mid[1].toFixed(6), x: mx, z: mz,
            geom: null, priority: priorityFor(cls.type, cls.subtype), transliterated,
          });
        }
      },
    });
  }

  if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });

  const mergedRoads = mergeRoads(namedRoads);
  const allFeatures = [...namedPoints, ...mergedRoads];

  // Shard into 500m cells: {outDir}/{z}/{x}/{y}.json (+ .json.gz)
  fs.rmSync(outDir, { recursive: true, force: true });
  const cells = new Map();
  for (const f of allFeatures) {
    const gx = Math.floor(f.x / CELL), gz = Math.floor(f.z / CELL);
    const key = `0/${gx}/${gz}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(f);
  }

  const indexCells = {};
  for (const [key, list] of cells) {
    list.sort((a, b) => b.priority - a.priority);
    const filePath = path.join(outDir, key + '.json');
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const json = JSON.stringify(list);
    fs.writeFileSync(filePath, json);
    fs.writeFileSync(filePath + '.gz', zlib.gzipSync(json));
    const [, gx, gz] = key.split('/').map(Number);
    indexCells[key] = {
      bbox: [gx * CELL, gz * CELL, (gx + 1) * CELL, (gz + 1) * CELL],
      count: list.length,
      bytes: Buffer.byteLength(json),
    };
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify({
    cellSize: CELL, z: 0, origin: ov.origin, kx, ky,
    total: allFeatures.length, cells: indexCells,
  }));

  // Coverage report
  const byType = {};
  let nativeBn = 0, transBn = 0;
  for (const f of allFeatures) {
    byType[f.type] = (byType[f.type] || 0) + 1;
    if (f.nameBn && !f.transliterated) nativeBn++;
    else if (f.nameBn && f.transliterated) transBn++;
  }
  const bnPct = allFeatures.length ? (((nativeBn + transBn) / allFeatures.length) * 100).toFixed(1) : '0.0';
  const AREAS = [
    ['Mohammadpur', 23.7654, 90.3584], ['Mirpur', 23.8042, 90.3686],
    ['Uttara', 23.8759, 90.3795], ['Dhanmondi', 23.7461, 90.3742],
    ['Gulshan', 23.7925, 90.4078], ['Old Dhaka', 23.7104, 90.4074],
    ['Motijheel', 23.7330, 90.4172], ['Farmgate', 23.7574, 90.3887],
    ['Jatrabari', 23.7105, 90.4345], ['Badda', 23.7805, 90.4267],
  ];
  const areaLines = AREAS.map(([name, lat, lon]) => {
    const [ax, az] = toXZ(lon, lat);
    const cnt = allFeatures.filter(f => Math.hypot(f.x - ax, f.z - az) <= 564).length;
    return `| ${name} | ${cnt} / km² |`;
  });
  const topUnnamed = [...unnamedImportant.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20);

  const md = [
    '# Dhaka Places Coverage Report',
    '',
    `- **Total named features:** ${allFeatures.length}`,
    `- **Bengali coverage:** ${bnPct}% (Native: ${nativeBn}, Transliterated: ${transBn})`,
    '',
    '## Features by Type',
    ...Object.entries(byType).map(([k, v]) => `- \`${k}\`: ${v}`),
    '',
    '## Named-Feature Density (10 Dhaka Areas)',
    '| Area | Density |',
    '|---|---|',
    ...areaLines,
    '',
    '## Top 20 Unnamed-but-Important Feature Types (OSM Fix Targets)',
    '| Feature (`type:subtype`) | Unnamed Count |',
    '|---|---|',
    ...(topUnnamed.length ? topUnnamed.map(([k, v]) => `| \`${k}\` | ${v} |`) : ['| (none) | 0 |']),
    '',
  ].join('\n');

  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, md);
  console.log(md);
  return { total: allFeatures.length, nativeBn, transBn, cells: Object.keys(indexCells).length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runPipeline();
}
