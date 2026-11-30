#!/usr/bin/env node
// Build-time geospatial pipeline for Dhaoa (Dhaka).
// Sources (all open & redistributable, NO Google Maps/Places):
//   1. OpenStreetMap (Overpass API) for Dhaka bbox
//   2. Wikidata SPARQL (Dhaka landmarks with Bengali labels)
//   3. Optional Overture Maps Foundation export (client/public/map/overture-dhaka.geojson)
//
// Outputs 500m grid cells under client/public/map/places/<gx>_<gz>.json
// plus client/public/map/places/index.json and a 10-area coverage report.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OV_PATH = path.join(ROOT, 'client/public/map/overview.json');
const OUT_DIR = path.join(ROOT, 'client/public/map/places');
const OVERTURE_PATH = path.join(ROOT, 'client/public/map/overture-dhaka.geojson');
const CELL = 500; // metres

const ov = JSON.parse(fs.readFileSync(OV_PATH, 'utf8'));
const [LON0, LAT0] = ov.origin;
const { kx, ky } = ov;
const toXZ = (lon, lat) => [Math.round((lon - LON0) * kx), Math.round((lat - LAT0) * ky)];
const BBOX = [LAT0, LON0, +(LAT0 + ov.h / ky).toFixed(4), +(LON0 + ov.w / kx).toFixed(4)]; // [s, w, n, e]

// ---- English -> Bengali phonetic & Dhaka-term transliterator ----
const PHRASES = [
  [/\bRoad\b/gi, 'রোড'], [/\bStreet\b/gi, 'স্ট্রিট'], [/\bAvenue\b/gi, 'এভিনিউ'],
  [/\bLane\b/gi, 'লেন'], [/\bSarani\b/gi, 'সরণি'], [/\bBazar\b/gi, 'বাজার'],
  [/\bMarket\b/gi, 'মার্কেট'], [/\bMosque\b/gi, 'মসজিদ'], [/\bMasjid\b/gi, 'মসজিদ'],
  [/\bSchool\b/gi, 'স্কুল'], [/\bCollege\b/gi, 'কলেজ'], [/\bUniversity\b/gi, 'বিশ্ববিদ্যালয়'],
  [/\bHospital\b/gi, 'হাসপাতাল'], [/\bClinic\b/gi, 'ক্লিনিক'], [/\bPark\b/gi, 'পার্ক'],
  [/\bStation\b/gi, 'স্টেশন'], [/\bMetro\b/gi, 'মেট্রো'], [/\bBridge\b/gi, 'সেতু'],
  [/\bSector\b/gi, 'সেক্টর'], [/\bBlock\b/gi, 'ব্লক'], [/\bHousing\b/gi, 'হাউজিং'],
  [/\bDhaka\b/gi, 'ঢাকা'], [/\bNorth\b/gi, 'উত্তর'], [/\bSouth\b/gi, 'দক্ষিণ'],
  [/\bEast\b/gi, 'পূর্ব'], [/\bWest\b/gi, 'পশ্চিম'], [/\bNew\b/gi, 'নিউ'],
];
const DIGITS = { '0':'০','1':'১','2':'২','3':'৩','4':'৪','5':'৫','6':'৬','7':'৭','8':'৮','9':'৯' };
const CONS = {
  sh:'শ', ch:'চ', th:'থ', dh:'ধ', kh:'খ', gh:'ঘ', ph:'ফ', bh:'ভ', ng:'ং',
  b:'ব', c:'ক', d:'ড', f:'ফ', g:'গ', h:'হ', j:'জ', k:'ক', l:'ল', m:'ম',
  n:'ন', p:'প', q:'ক', r:'র', s:'স', t:'ট', v:'ভ', w:'ও', x:'ক্স', y:'ই', z:'জ',
};
const VOW_INIT = { a:'আ', e:'এ', i:'ই', o:'ও', u:'উ' };
const VOW_MATRA = { a:'া', e:'ে', i:'ি', o:'ো', u:'ু' };

export function transliterateEnToBn(en) {
  let s = String(en || '').trim();
  if (!s) return '';
  for (const [re, bn] of PHRASES) s = s.replace(re, bn);
  return s.split(/\s+/).map(tok => {
    if (/[\u0980-\u09FF]/.test(tok)) return tok.replace(/[0-9]/g, d => DIGITS[d]);
    if (/^[0-9]+$/.test(tok)) return tok.replace(/[0-9]/g, d => DIGITS[d]);
    let out = '', i = 0, prevC = false;
    const w = tok.toLowerCase();
    while (i < w.length) {
      const ch2 = w.slice(i, i + 2);
      if (CONS[ch2]) { out += CONS[ch2]; i += 2; prevC = true; continue; }
      const ch = w[i];
      if (CONS[ch]) { out += CONS[ch]; i++; prevC = true; continue; }
      if (VOW_MATRA[ch]) { out += prevC ? VOW_MATRA[ch] : VOW_INIT[ch]; i++; prevC = false; continue; }
      if (DIGITS[ch]) { out += DIGITS[ch]; i++; prevC = false; continue; }
      out += ch; i++; prevC = false;
    }
    return out;
  }).join(' ');
}

function priorityFor(type, subtype) {
  if (type === 'road') {
    if (subtype === 'motorway' || subtype === 'trunk') return 100;
    if (subtype === 'primary') return 90;
    if (subtype === 'secondary') return 75;
    if (subtype === 'tertiary') return 55;
    return 42;
  }
  if (type === 'metro' || subtype === 'hospital' || subtype === 'university' || subtype === 'mall') return 85;
  if (type === 'place') return subtype === 'suburb' ? 88 : 72;
  if (['mosque', 'school', 'college', 'marketplace', 'park', 'bridge'].includes(subtype) || type === 'bridge' || type === 'park') return 65;
  return 40;
}

function classifyOsm(tags) {
  if (tags.highway) return { type: 'road', subtype: tags.highway };
  if (tags.railway === 'station' || tags.public_transport === 'station') return { type: 'metro', subtype: tags.station || 'station' };
  if (tags.man_made === 'bridge') return { type: 'bridge', subtype: 'bridge' };
  if (tags.place) return { type: 'place', subtype: tags.place };
  if (tags.leisure) return { type: 'park', subtype: tags.leisure };
  if (tags.amenity === 'place_of_worship' || /mosque|masjid/i.test(tags.name || '')) return { type: 'landmark', subtype: 'mosque' };
  if (tags.amenity === 'hospital' || tags.amenity === 'clinic') return { type: 'landmark', subtype: 'hospital' };
  if (tags.amenity === 'university' || tags.amenity === 'college' || tags.amenity === 'school') return { type: 'landmark', subtype: tags.amenity };
  if (tags.amenity === 'marketplace') return { type: 'landmark', subtype: 'marketplace' };
  if (tags.shop === 'mall' || tags.shop === 'department_store') return { type: 'landmark', subtype: 'mall' };
  if (tags.shop) return { type: 'shop', subtype: tags.shop };
  if (tags.amenity) return { type: 'landmark', subtype: tags.amenity };
  return { type: 'building', subtype: tags.building || 'other' };
}

function bigrams(s) {
  const n = s.toLowerCase().replace(/[^a-z0-9\u0980-\u09FF]/g, '');
  const set = new Set();
  for (let i = 0; i < n.length - 1; i++) set.add(n.slice(i, i + 2));
  return set;
}
function sim(a, b) {
  if (!a || !b) return 0;
  if (a.toLowerCase() === b.toLowerCase()) return 1;
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return (2 * inter) / (A.size + B.size);
}

async function fetchOverpassQuery(q) {
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];
  let lastErr = null;
  for (const url of endpoints) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(45000),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'Accept': 'application/json',
          'User-Agent': 'DhaoaGamePlacesBuilder/1.0',
        },
        body: 'data=' + encodeURIComponent(q),
      });
      if (!r.ok) throw new Error('Overpass HTTP ' + r.status);
      return await r.json();
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

async function fetchOverpass() {
  const [s, w, n, e] = BBOX;
  const queries = [
    `[out:json][timeout:35];(
      way["highway"~"motorway|trunk|primary|secondary|tertiary"]["name"](${s},${w},${n},${e});
      node["railway"="station"]["name"](${s},${w},${n},${e});
      node["public_transport"]["name"](${s},${w},${n},${e});
      way["man_made"="bridge"]["name"](${s},${w},${n},${e});
      node["place"~"suburb|neighbourhood|quarter"]["name"](${s},${w},${n},${e});
    );out center tags;`,
    `[out:json][timeout:35];(
      node["amenity"~"mosque|place_of_worship|school|college|university|hospital|clinic|marketplace|bus_station"]["name"](${s},${w},${n},${e});
      way["amenity"~"mosque|place_of_worship|school|college|university|hospital|marketplace"]["name"](${s},${w},${n},${e});
      node["shop"~"mall|supermarket|department_store"]["name"](${s},${w},${n},${e});
      node["leisure"~"park|stadium|playground"]["name"](${s},${w},${n},${e});
    );out center tags;`,
  ];
  const elements = [];
  for (const q of queries) {
    try {
      const j = await fetchOverpassQuery(q);
      if (j?.elements) elements.push(...j.elements);
    } catch (e) {
      console.warn('Overpass sub-query failed:', e.message);
    }
  }
  return elements.map(el => {
    const t = el.tags || {};
    const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
    if (lat == null || lon == null) return null;
    const nameEn = t['name:en'] || t.name || t.ref || '';
    const nameBn = t['name:bn'] || (/[\u0980-\u09FF]/.test(t.name || '') ? t.name : '');
    if (!nameEn && !nameBn) return null;
    const { type, subtype } = classifyOsm(t);
    return { id: `osm:${el.type[0]}${el.id}`, nameBn, nameEn, type, subtype, lat, lon, priority: priorityFor(type, subtype), source: 'osm' };
  }).filter(Boolean);
}

async function fetchWikidata() {
  const [s, w, n, e] = BBOX;
  const sparql = `SELECT ?item ?itemLabelBn ?itemLabelEn ?coord WHERE {
    SERVICE wikibase:box {
      ?item wdt:P625 ?coord .
      bd:serviceParam wikibase:cornerSouthWest "Point(${w} ${s})"^^geo:wktLiteral .
      bd:serviceParam wikibase:cornerNorthEast "Point(${e} ${n})"^^geo:wktLiteral .
    }
    OPTIONAL { ?item rdfs:label ?itemLabelBn FILTER(LANG(?itemLabelBn) = "bn") }
    OPTIONAL { ?item rdfs:label ?itemLabelEn FILTER(LANG(?itemLabelEn) = "en") }
    FILTER(BOUND(?itemLabelBn) || BOUND(?itemLabelEn))
  } LIMIT 2000`;
  const r = await fetch('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(sparql), {
    signal: AbortSignal.timeout(30000),
    headers: { 'Accept': 'application/sparql-results+json', 'User-Agent': 'DhaoaGamePlacesBuilder/1.0' },
  });
  if (!r.ok) throw new Error('Wikidata HTTP ' + r.status);
  const j = await r.json();
  return (j.results?.bindings || []).map(b => {
    const m = /Point\(([-\d.]+)\s+([-\d.]+)\)/.exec(b.coord?.value || '');
    if (!m) return null;
    const lon = parseFloat(m[1]), lat = parseFloat(m[2]);
    return {
      id: 'wd:' + b.item.value.split('/').pop(),
      nameBn: b.itemLabelBn?.value || '',
      nameEn: b.itemLabelEn?.value || '',
      type: 'landmark', subtype: 'wikidata', lat, lon, priority: 70, source: 'wikidata',
    };
  }).filter(Boolean);
}

function loadOvertureOptional() {
  if (!fs.existsSync(OVERTURE_PATH)) return [];
  const gj = JSON.parse(fs.readFileSync(OVERTURE_PATH, 'utf8'));
  return (gj.features || []).map((f, i) => {
    const p = f.properties || {};
    if (p.confidence != null && p.confidence < 0.6) return null;
    const coords = f.geometry?.coordinates;
    if (!Array.isArray(coords) || typeof coords[0] !== 'number') return null;
    const nameEn = p.names?.primary || p.name || '';
    const nameBn = p.names?.common?.bn || '';
    const sub = p.categories?.primary || p.class || 'place';
    const type = p.theme === 'transportation' ? 'road' : 'landmark';
    return { id: `ov:${p.id || i}`, nameBn, nameEn, type, subtype: sub, lat: coords[1], lon: coords[0], priority: priorityFor(type, sub), source: 'overture' };
  }).filter(Boolean);
}

async function main() {
  let raw = [];
  try { raw.push(...await fetchOverpass()); console.log('OSM features:', raw.length); }
  catch (e) { console.warn('Overpass fetch failed (falling back to overview places):', e.message); }
  try { const wd = await fetchWikidata(); raw.push(...wd); console.log('Wikidata features:', wd.length); }
  catch (e) { console.warn('Wikidata fetch failed:', e.message); }
  const ovExtra = loadOvertureOptional();
  if (ovExtra.length) { raw.push(...ovExtra); console.log('Overture features:', ovExtra.length); }

  if (!raw.length) {
    for (let i = 0; i < (ov.places || []).length; i++) {
      const [kind, en, bn, x, z] = ov.places[i];
      raw.push({
        id: 'ov:' + i, nameBn: bn || '', nameEn: en || '',
        type: 'place', subtype: kind === 0 ? 'suburb' : kind === 1 ? 'neighbourhood' : 'quarter',
        lat: +(LAT0 + z / ky).toFixed(6), lon: +(LON0 + x / kx).toFixed(6),
        priority: kind === 0 ? 88 : 72, source: 'osm',
      });
    }
  }

  // Normalize + transliterate + project
  for (const f of raw) {
    const [x, z] = toXZ(f.lon, f.lat);
    f.x = x; f.z = z;
    if (!f.nameBn && f.nameEn) { f.nameBn = transliterateEnToBn(f.nameEn); f.transliterated = true; }
  }

  // Deduplicate within 40m of same type and similarity > 0.8
  const grid = new Map();
  const deduped = [];
  for (const f of raw) {
    if (f.x < 0 || f.z < 0 || f.x > ov.w || f.z > ov.h) continue;
    const gx = Math.floor(f.x / 50), gz = Math.floor(f.z / 50);
    let dup = null;
    for (let dx = -1; dx <= 1 && !dup; dx++) for (let dz = -1; dz <= 1 && !dup; dz++) {
      const bucket = grid.get(`${gx + dx}_${gz + dz}`);
      if (!bucket) continue;
      for (const e of bucket) {
        if (e.type !== f.type) continue;
        if (Math.hypot(e.x - f.x, e.z - f.z) > 40) continue;
        if (sim(e.nameBn || e.nameEn, f.nameBn || f.nameEn) > 0.8 || sim(e.nameEn, f.nameEn) > 0.8) { dup = e; break; }
      }
    }
    if (dup) {
      if (!dup.nameBn && f.nameBn) { dup.nameBn = f.nameBn; dup.transliterated = f.transliterated; }
      if (f.priority > dup.priority) dup.priority = f.priority;
      continue;
    }
    const k = `${gx}_${gz}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(f);
    deduped.push(f);
  }

  // Write 500m grid cells + index.json
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const cells = new Map();
  for (const f of deduped) {
    const cx = Math.floor(f.x / CELL), cz = Math.floor(f.z / CELL);
    const k = `${cx}_${cz}`;
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(f);
  }
  const index = {};
  for (const [k, arr] of cells) {
    arr.sort((a, b) => b.priority - a.priority);
    fs.writeFileSync(path.join(OUT_DIR, k + '.json'), JSON.stringify(arr));
    index[k] = arr.length;
  }
  fs.writeFileSync(path.join(OUT_DIR, 'index.json'), JSON.stringify({ cell: CELL, count: deduped.length, cells: index }));

  // Coverage report
  const byType = {};
  let bnCount = 0;
  for (const f of deduped) {
    byType[f.type] = (byType[f.type] || 0) + 1;
    if (f.nameBn) bnCount++;
  }
  console.log('\n--- Dhaka Places Coverage Report ---');
  console.log('Total features:', deduped.length, '| Bengali %:', ((bnCount / Math.max(1, deduped.length)) * 100).toFixed(1) + '%');
  console.log('Counts by type:', byType);
  const SAMPLES = [
    ['Mohammadpur', 23.765, 90.358], ['Mirpur', 23.807, 90.369], ['Uttara', 23.875, 90.398],
    ['Dhanmondi', 23.746, 90.374], ['Gulshan', 23.792, 90.415], ['Old Dhaka', 23.712, 90.406],
    ['Motijheel', 23.733, 90.417], ['Farmgate', 23.756, 90.387], ['Jatrabari', 23.710, 90.435], ['Badda', 23.780, 90.426],
  ];
  for (const [name, lat, lon] of SAMPLES) {
    const [sx, sz] = toXZ(lon, lat);
    const n = deduped.filter(f => Math.hypot(f.x - sx, f.z - sz) <= 564).length; // 1 km^2 circle (r=564m)
    console.log(`  ${name.padEnd(12)}: ${n} / km²`);
  }
}

main();
