// Server-side view of the Dhaka map: building collision and spawn points.
// Reads the same chunk packs the client renders, but only for the area a match uses.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { genProps, propRing, treeRing } from '../client/src/props.js';
import { isEnterableBuilding, buildInteriorPlan, evalFloorHeight } from '../client/src/interiors.js';

const MAP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../client/public/map');
export const OVERVIEW = JSON.parse(fs.readFileSync(path.join(MAP_DIR, 'overview.json'), 'utf8'));
const C = OVERVIEW.chunk, P = OVERVIEW.pack;

export function lonLatToXZ(lon, lat) {
  return { x: (lon - OVERVIEW.origin[0]) * OVERVIEW.kx, z: (lat - OVERVIEW.origin[1]) * OVERVIEW.ky };
}

export function xzToLonLat(x, z) {
  return { lon: OVERVIEW.origin[0] + x / OVERVIEW.kx, lat: OVERVIEW.origin[1] + z / OVERVIEW.ky };
}

const packCache = new Map();
function loadPack(px, py) {
  const k = `${px}_${py}`;
  if (packCache.has(k)) return packCache.get(k);
  let d = {};
  try { d = JSON.parse(fs.readFileSync(path.join(MAP_DIR, 'packs', `p_${k}.json`), 'utf8')); } catch { d = {}; }
  packCache.set(k, d);
  if (packCache.size > 12) packCache.delete(packCache.keys().next().value);
  return d;
}

const GRID = 25;

// A World holds collision for the chunks covering a circle (the match area).
export class World {
  constructor(cx, cz, radius) {
    this.chunks = new Map();
    const r = radius + C;
    for (let x = Math.floor((cx - r) / C); x <= Math.floor((cx + r) / C); x++)
      for (let y = Math.floor((cz - r) / C); y <= Math.floor((cz + r) / C); y++) {
        if (x < 0 || y < 0 || x >= OVERVIEW.ncx || y >= OVERVIEW.ncy) continue;
        const d = loadPack(Math.floor(x / P), Math.floor(y / P))[`${x}_${y}`];
        this.chunks.set(`${x}_${y}`, this.#buildChunk(x, y, d));
      }
  }

  #buildChunk(cx, cy, d) {
    const ox = cx * C, oz = cy * C;
    const rings = [], grid = new Map(), roads = [], floors = [];
    let bi = 0;
    const seenRings = new Set();
    const pushColRing = (ring, h, yMin = 0, yMax = 10) => {
      let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
      for (let i = 0; i < ring.length; i += 2) {
        x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]);
        z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]);
      }
      const idx = rings.length;
      rings.push({ ring, x0, z0, x1, z1, h, yMin, yMax });
      for (let gx = Math.floor(x0 / GRID); gx <= Math.floor(x1 / GRID); gx++)
        for (let gz = Math.floor(z0 / GRID); gz <= Math.floor(z1 / GRID); gz++) {
          const k = gx + ',' + gz; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(idx);
        }
    };
    for (const b of (d && d.b) || []) {
      bi++;
      const ringKey = b[2].join(',');
      if (seenRings.has(ringKey)) continue;
      seenRings.add(ringKey);
      const s = (cx * 7919 + cy * 104729 + bi * 2654435761) | 0;
      const plan = isEnterableBuilding(b) ? buildInteriorPlan(b[2], ox, oz, s, b[0] / 10) : null;
      if (plan) {
        for (const bx of plan.collBoxes) pushColRing(bx.ring, b[0] / 10, bx.yMin, bx.yMax);
        if (plan.floorSurface) floors.push(plan.floorSurface);
      } else {
        const src = b[2], ring = new Float32Array(src.length);
        for (let i = 0; i < src.length; i += 2) {
          ring[i] = ox + src[i] / 10; ring[i + 1] = oz + src[i + 1] / 10;
        }
        pushColRing(ring, b[0] / 10, 0, b[0] / 10);
      }
    }
    // parked vehicles, poles, stalls and bins: same generator as the browser, so collision matches what players see
    const pr = genProps(d, cx, cy, C);
    const addRing = (ring, h) => {
      let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
      for (let i = 0; i < ring.length; i += 2) { x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]); z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]); }
      const idx = rings.length;
      rings.push({ ring: Float32Array.from(ring), x0, z0, x1, z1, h, yMin: 0, yMax: 10, prop: true });
      for (let gx = Math.floor(x0 / GRID); gx <= Math.floor(x1 / GRID); gx++)
        for (let gz = Math.floor(z0 / GRID); gz <= Math.floor(z1 / GRID); gz++) {
          const k = gx + ',' + gz; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(idx);
        }
    };
    for (const p of pr.props) addRing(propRing(p), 2);
    // tree trunks (street trees and park trees) block the same way on both sides
    for (const t of pr.trees) addRing(treeRing(t), 2);
    for (const r of (d && d.r) || []) {
      const cls = r[0], elev = r[2];
      if (elev > 0 || cls < 1 || cls > 7) continue; // ground-level streets and lanes (no motorways)
      const line = r[3], pts = [];
      for (let i = 0; i < line.length; i += 2) pts.push([ox + line[i] / 10, oz + line[i + 1] / 10]);
      roads.push(pts);
    }
    return { rings, grid, roads, floors };
  }

  // Is the point inside a building footprint? Unknown chunks count as free.
  blocked(x, z, y = 0) {
    const ch = this.chunks.get(`${Math.floor(x / C)}_${Math.floor(z / C)}`);
    if (!ch) return false;
    const a = ch.grid.get(Math.floor(x / GRID) + ',' + Math.floor(z / GRID));
    if (!a) return false;
    for (const i of a) {
      const b = ch.rings[i];
      if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) continue;
      if (b.yMin != null && (y < b.yMin - 0.2 || y > b.yMax + 0.2)) continue;
      if (pip(x, z, b.ring)) return true;
    }
    return false;
  }

  floorHeight(x, z, curY = 0) {
    const ch = this.chunks.get(`${Math.floor(x / C)}_${Math.floor(z / C)}`);
    if (!ch || !ch.floors || !ch.floors.length) return 0;
    return evalFloorHeight(ch.floors, x, z, curY);
  }

  clear(x, z, r, y = 0) {
    if (this.blocked(x, z, y)) return false;
    for (let a = 0; a < 6.28; a += 0.785) if (this.blocked(x + Math.cos(a) * r, z + Math.sin(a) * r, y)) return false;
    return true;
  }

  // Does the straight segment between two points cross a building? (sampled every 0.4 m)
  segmentBlocked(x0, z0, x1, z1, y = 0) {
    const L = Math.hypot(x1 - x0, z1 - z0), n = Math.ceil(L / 0.4);
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      if (this.blocked(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, y)) return true;
    }
    return false;
  }

  // Candidate spawn points along ground-level streets inside a circle, clear of buildings.
  spawnPoints(cx, cz, radius, rand) {
    const pts = [];
    for (const ch of this.chunks.values())
      for (const line of ch.roads)
        for (let i = 0; i < line.length - 1; i++) {
          const [ax, az] = line[i], [bx, bz] = line[i + 1];
          const L = Math.hypot(bx - ax, bz - az);
          for (let t = 4; t < L; t += 9) {
            const x = ax + (bx - ax) * t / L, z = az + (bz - az) * t / L;
            if (Math.hypot(x - cx, z - cz) > radius) continue;
            if (this.clear(x, z, 1.2)) pts.push([x, z]);
          }
        }
    for (let i = pts.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pts[i], pts[j]] = [pts[j], pts[i]]; }
    return pts;
  }
}

// Street graph for bot navigation: road vertices (merged at junctions) joined along each road.
export class RoadGraph {
  constructor(world, cx, cz, radius) {
    const key = (x, z) => Math.round(x * 2) + ',' + Math.round(z * 2);
    const idx = new Map(); this.x = []; this.z = []; this.adj = [];
    const node = (x, z) => {
      const k = key(x, z); let i = idx.get(k);
      if (i === undefined) { i = this.x.length; idx.set(k, i); this.x.push(x); this.z.push(z); this.adj.push([]); }
      return i;
    };
    for (const ch of world.chunks.values())
      for (const line of ch.roads) {
        let prev = -1;
        for (const [x, z] of line) {
          if (Math.hypot(x - cx, z - cz) > radius) { prev = -1; continue; }
          // split long segments so bots can stop or turn mid-block
          if (prev >= 0) {
            const px = this.x[prev], pz = this.z[prev], L = Math.hypot(x - px, z - pz), n = Math.ceil(L / 25);
            for (let s = 1; s <= n; s++) {
              const i = node(px + (x - px) * s / n, pz + (z - pz) * s / n);
              if (i !== prev) { const d = Math.hypot(this.x[i] - this.x[prev], this.z[i] - this.z[prev]); this.adj[prev].push([i, d]); this.adj[i].push([prev, d]); }
              prev = i;
            }
          } else prev = node(x, z);
        }
      }
    this.grid = new Map();
    for (let i = 0; i < this.x.length; i++) {
      const g = Math.floor(this.x[i] / 30) + ',' + Math.floor(this.z[i] / 30);
      let a = this.grid.get(g); if (!a) this.grid.set(g, a = []); a.push(i);
    }
  }

  nearest(x, z) {
    let best = -1, bd = 1e18;
    for (let r = 0; r < 6 && best < 0; r++) {
      const gx = Math.floor(x / 30), gz = Math.floor(z / 30);
      for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (const i of this.grid.get((gx + dx) + ',' + (gz + dz)) || []) {
          if (!this.adj[i].length) continue;
          const d = (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2; if (d < bd) { bd = d; best = i; }
        }
      }
    }
    return best;
  }

  // random node inside a circle (falls back to nearest to its centre)
  randomIn(cx, cz, r, rand, filter) {
    for (let t = 0; t < 60; t++) {
      const a = rand() * Math.PI * 2, d = Math.sqrt(rand()) * r;
      const i = this.nearest(cx + Math.cos(a) * d, cz + Math.sin(a) * d);
      if (i >= 0 && Math.hypot(this.x[i] - cx, this.z[i] - cz) <= r && (!filter || filter(i))) return i;
    }
    return this.nearest(cx, cz);
  }

  // A* shortest path, returns node indices (start excluded) or null
  path(a, b, maxNodes = 6000) {
    if (a < 0 || b < 0) return null;
    if (a === b) return [b];
    const g = new Map([[a, 0]]), from = new Map(), open = new Heap(), closed = new Set();
    open.push(this.#h(a, b), a);
    while (open.size && closed.size < maxNodes) {
      const cur = open.pop();
      if (cur === b) { const out = [b]; let c = b; while (from.get(c) !== a) { c = from.get(c); out.push(c); } return out.reverse(); }
      if (closed.has(cur)) continue; closed.add(cur);
      for (const [n, d] of this.adj[cur]) {
        const ng = g.get(cur) + d;
        if (ng < (g.get(n) ?? Infinity)) { g.set(n, ng); from.set(n, cur); open.push(ng + this.#h(n, b), n); }
      }
    }
    return null;
  }
  #h(a, b) { return Math.hypot(this.x[a] - this.x[b], this.z[a] - this.z[b]); }
}

class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v, top = v[0], lk = k.pop(), lv = v.pop(), n = k.length;
    if (n) {
      let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= lk) break; k[i] = k[c]; v[i] = v[c]; i = c; }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}

function pip(x, z, r) {
  let ins = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const xi = r[i], zi = r[i + 1], xj = r[j], zj = r[j + 1];
    if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / (zj - zi) + xi)) ins = !ins;
  }
  return ins;
}
