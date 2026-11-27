// Server-side view of the Dhaka map: building collision and spawn points.
// Reads the same chunk packs the client renders, but only for the area a match uses.
import fs from 'node:fs';
import path from 'node:path';

const MAP_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../client/public/map');
export const OVERVIEW = JSON.parse(fs.readFileSync(path.join(MAP_DIR, 'overview.json'), 'utf8'));
const C = OVERVIEW.chunk, P = OVERVIEW.pack;

export function lonLatToXZ(lon, lat) {
  return { x: (lon - OVERVIEW.origin[0]) * OVERVIEW.kx, z: (lat - OVERVIEW.origin[1]) * OVERVIEW.ky };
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
    const rings = [], grid = new Map(), roads = [];
    for (const b of (d && d.b) || []) {
      const src = b[2], ring = new Float32Array(src.length);
      let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
      for (let i = 0; i < src.length; i += 2) {
        const X = ox + src[i] / 10, Z = oz + src[i + 1] / 10;
        ring[i] = X; ring[i + 1] = Z;
        x0 = Math.min(x0, X); x1 = Math.max(x1, X); z0 = Math.min(z0, Z); z1 = Math.max(z1, Z);
      }
      const idx = rings.length;
      rings.push({ ring, x0, z0, x1, z1, h: b[0] / 10 });
      for (let gx = Math.floor(x0 / GRID); gx <= Math.floor(x1 / GRID); gx++)
        for (let gz = Math.floor(z0 / GRID); gz <= Math.floor(z1 / GRID); gz++) {
          const k = gx + ',' + gz; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(idx);
        }
    }
    for (const r of (d && d.r) || []) {
      const cls = r[0], elev = r[2];
      if (elev > 0 || cls < 2 || cls > 7) continue; // ground-level streets and lanes only
      const line = r[3], pts = [];
      for (let i = 0; i < line.length; i += 2) pts.push([ox + line[i] / 10, oz + line[i + 1] / 10]);
      roads.push(pts);
    }
    return { rings, grid, roads };
  }

  // Is the point inside a building footprint? Unknown chunks count as free.
  blocked(x, z) {
    const ch = this.chunks.get(`${Math.floor(x / C)}_${Math.floor(z / C)}`);
    if (!ch) return false;
    const a = ch.grid.get(Math.floor(x / GRID) + ',' + Math.floor(z / GRID));
    if (!a) return false;
    for (const i of a) {
      const b = ch.rings[i];
      if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) continue;
      if (pip(x, z, b.ring)) return true;
    }
    return false;
  }

  clear(x, z, r) {
    if (this.blocked(x, z)) return false;
    for (let a = 0; a < 6.28; a += 0.785) if (this.blocked(x + Math.cos(a) * r, z + Math.sin(a) * r)) return false;
    return true;
  }

  // Does the straight segment between two points cross a building? (sampled every 0.4 m)
  segmentBlocked(x0, z0, x1, z1) {
    const L = Math.hypot(x1 - x0, z1 - z0), n = Math.ceil(L / 0.4);
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      if (this.blocked(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t)) return true;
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

function pip(x, z, r) {
  let ins = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const xi = r[i], zi = r[i + 1], xj = r[j], zj = r[j + 1];
    if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / (zj - zi) + xi)) ins = !ins;
  }
  return ins;
}
