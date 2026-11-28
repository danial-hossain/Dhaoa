// Zone sampling for area-wise ambience + footstep surfaces, from data the
// client already has — no new map files, no extra downloads:
//   - roads: the map overview (OV.roads, classes 0-2/8 = main roads, 3-4 = streets)
//   - green areas + water: the overview polygons (OV.green, OV.water)
//   - bazaars: overview places whose Bangla name contains 'বাজার'
//   - tea stalls + trees: the loaded chunks (world.loaded, via the chunk worker)
// Queries are grid-indexed (100 m cells) and meant to run ~2x/s, not per frame.
const CELL = 100;
const key = (x, z) => Math.floor(x / CELL) + ',' + Math.floor(z / CELL);
const clamp01 = v => Math.max(0, Math.min(1, v));
const fade = (d, r) => clamp01(1 - d / r);

function pip(x, z, r) {
  let ins = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const xi = r[i], zi = r[i + 1], xj = r[j], zj = r[j + 1];
    if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / (zj - zi) + xi)) ins = !ins;
  }
  return ins;
}

function segDist(px, pz, x1, z1, x2, z2) {
  const dx = x2 - x1, dz = z2 - z1, L2 = dx * dx + dz * dz;
  let t = L2 ? ((px - x1) * dx + (pz - z1) * dz) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + dx * t), pz - (z1 + dz * t));
}

// distance to a flat polygon ring [x0,z0,x1,z1,...]: 0 when inside
function polyDist(px, pz, r) {
  if (pip(px, pz, r)) return 0;
  let d = 1e9;
  for (let i = 0; i < r.length - 2; i += 2) d = Math.min(d, segDist(px, pz, r[i], r[i + 1], r[i + 2], r[i + 3]));
  return d;
}

export class ZoneSampler {
  constructor(ov, world) {
    this.world = world;
    this.C = ov.chunk;
    // --- roads: segments in grid cells (bbox cells, so long roads are found) ---
    this.roadCells = new Map();
    for (const r of ov.roads || []) {
      const cls = r[0], line = r[1];
      if (!(cls <= 4 || cls === 8)) continue; // main roads + streets + flyover
      const main = cls <= 2 || cls === 8;
      for (let i = 0; i < line.length - 2; i += 2) {
        const seg = { x1: line[i], z1: line[i + 1], x2: line[i + 2], z2: line[i + 3], main };
        const gx0 = Math.floor(Math.min(seg.x1, seg.x2) / CELL), gx1 = Math.floor(Math.max(seg.x1, seg.x2) / CELL);
        const gz0 = Math.floor(Math.min(seg.z1, seg.z2) / CELL), gz1 = Math.floor(Math.max(seg.z1, seg.z2) / CELL);
        for (let gx = gx0; gx <= gx1; gx++) for (let gz = gz0; gz <= gz1; gz++) {
          const k = gx + ',' + gz;
          let a = this.roadCells.get(k); if (!a) this.roadCells.set(k, a = []);
          a.push(seg);
        }
      }
    }
    // --- green + water polygons, indexed by bbox cells ---
    this.greenCells = this.#indexPolys(ov.green || []);
    this.waterCells = this.#indexPolys(ov.water || []);
    // --- bazaar places (points) ---
    this.markets = (ov.places || [])
      .filter(p => /বাজার|bazar|market/i.test(p[2] + ' ' + p[1]))
      .map(p => [p[3], p[4]]);
  }

  #indexPolys(polys) {
    const cells = new Map();
    for (const r of polys) {
      let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
      for (let i = 0; i < r.length; i += 2) { x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]); z0 = Math.min(z0, r[i + 1]); z1 = Math.max(z1, r[i + 1]); }
      const poly = { r, x0, z0, x1, z1 };
      for (let gx = Math.floor(x0 / CELL); gx <= Math.floor(x1 / CELL); gx++)
        for (let gz = Math.floor(z0 / CELL); gz <= Math.floor(z1 / CELL); gz++) {
          const k = gx + ',' + gz;
          let a = cells.get(k); if (!a) cells.set(k, a = []);
          a.push(poly);
        }
    }
    return cells;
  }

  #nearCells(cells, x, z, rad) {
    const out = new Set();
    const n = Math.ceil(rad / CELL);
    const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL);
    for (let dx = -n; dx <= n; dx++) for (let dz = -n; dz <= n; dz++) {
      const a = cells.get((gx + dx) + ',' + (gz + dz));
      if (a) for (const v of a) out.add(v);
    }
    return out;
  }

  // { traffic, birds, market, water, wind, surface } — every mix value 0..1.
  sample(x, z) {
    // --- roads: nearest main road / street ---
    let dMain = 1e9, dStreet = 1e9;
    for (const s of this.#nearCells(this.roadCells, x, z, 60)) {
      const d = segDist(x, z, s.x1, s.z1, s.x2, s.z2);
      if (s.main) dMain = Math.min(dMain, d); else dStreet = Math.min(dStreet, d);
    }
    const traffic = Math.max(fade(dMain, 45), 0.55 * fade(dStreet, 25));
    // --- green: inside / near a park, or near trees in loaded chunks ---
    let dGreen = 1e9, inGreen = false;
    for (const p of this.#nearCells(this.greenCells, x, z, 60)) {
      if (x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1 && pip(x, z, p.r)) { inGreen = true; dGreen = 0; break; }
      dGreen = Math.min(dGreen, polyDist(x, z, p.r));
    }
    let dTree = 1e9, dStall = 1e9;
    for (const [k, ch] of this.world.loaded) {
      const [cx, cy] = k.split('_').map(Number), C = this.C;
      const x0 = cx * C - 40, x1 = (cx + 1) * C + 40, z0 = cy * C - 40, z1 = (cy + 1) * C + 40;
      if (x < x0 || x > x1 || z < z0 || z > z1) continue;
      for (const arr of [ch.trees, ch.palms]) {
        if (!arr) continue;
        for (let i = 0; i < arr.length; i += 4) dTree = Math.min(dTree, Math.hypot(arr[i] - x, arr[i + 1] - z));
      }
      if (ch.stalls) for (let i = 0; i < ch.stalls.length; i += 2) dStall = Math.min(dStall, Math.hypot(ch.stalls[i] - x, ch.stalls[i + 1] - z));
    }
    const birds = Math.max(inGreen ? 1 : 0, 0.9 * fade(dGreen, 40), 0.8 * fade(dTree, 25));
    // --- market: bazaar place or a tea stall nearby ---
    let dMarket = 1e9;
    for (const m of this.markets) dMarket = Math.min(dMarket, Math.hypot(m[0] - x, m[1] - z));
    const market = Math.max(0.8 * fade(dMarket, 70), fade(dStall, 25));
    // --- water ---
    let dWater = 1e9;
    for (const p of this.#nearCells(this.waterCells, x, z, 60)) dWater = Math.min(dWater, polyDist(x, z, p.r));
    const water = fade(dWater, 50);
    return { traffic, birds, market, water, wind: 0.7, surface: inGreen ? 'grass' : 'road' };
  }
}
