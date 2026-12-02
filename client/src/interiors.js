// Shared enterable ground-floor building plan for both server collision (server/world.js)
// and client geometry (client/src/chunkWorker.js). Deterministic per building so
// doorways and interior walls match 1:1 between server and client.

export const GF_H = 3.2;     // ground-floor height (metres)
export const DOOR_W = 2.6;   // doorway width (metres)
export const DOOR_H = 2.45;  // doorway height (metres)
export const WALL_T = 0.45;  // wall thickness (metres)

export function isEnterableBuilding(b, bi, cx, cy) {
  if (!b || b[3]) return false; // skip courtyard buildings with holes
  const h = b[0] / 10;
  const t = b[1];
  if (h < 3.5 || t === 6 || t === 9) return false;
  const ring = b[2];
  if (!ring || ring.length < 8 || ring.length > 16) return false;
  let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
  for (let i = 0; i < ring.length; i += 2) {
    x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]);
    z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]);
  }
  if ((x1 - x0) < 110 || (z1 - z0) < 110) return false; // >= 11m x 11m
  const s = (cx * 7919 + cy * 104729 + bi * 2654435761) | 0;
  return ((s >>> 0) % 4) === 0;
}

/**
 * Builds the ground-floor wall segments, doorway lintels, and collision polygons
 * for an enterable building.
 * @returns {{ wallSegs: Array, lintels: Array, collRings: Float32Array[], cx: number, cz: number } | null}
 */
export function buildInteriorPlan(ring, ox, oz) {
  const n = ring.length / 2;
  if (n < 4) return null;
  const pts = [];
  let cx = 0, cz = 0;
  for (let i = 0; i < n; i++) {
    const x = ox + ring[2 * i] / 10, z = oz + ring[2 * i + 1] / 10;
    pts.push([x, z]);
    cx += x; cz += z;
  }
  cx /= n; cz /= n;

  const edges = [];
  for (let i = 0; i < n; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[(i + 1) % n];
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz);
    if (L < 0.2) continue;
    // Unit normal pointing inward toward centroid
    let inx = dz / L, inz = -dx / L;
    const mx = (ax + bx) * 0.5, mz = (az + bz) * 0.5;
    if ((cx - mx) * inx + (cz - mz) * inz < 0) { inx = -inx; inz = -inz; }
    edges.push({ i, ax, az, bx, bz, dx, dz, L, inx, inz });
  }
  if (edges.length < 4) return null;

  // Pick up to 2 doorways on the longest edges (>= 4.2m), preferring non-adjacent edges
  const candidates = edges.filter(e => e.L >= 4.2).sort((a, b) => b.L - a.L);
  if (!candidates.length) return null;
  const doorEdges = new Set([candidates[0].i]);
  for (let k = 1; k < candidates.length; k++) {
    const diff = Math.abs(candidates[k].i - candidates[0].i);
    if (diff !== 1 && diff !== n - 1) { doorEdges.add(candidates[k].i); break; }
  }
  if (doorEdges.size < 2 && candidates.length > 1) doorEdges.add(candidates[1].i);

  const wallSegs = [];
  const lintels = [];
  const collRings = [];

  const pushWall = (x0, z0, x1, z1, inx, inz, isDoorJamb0, isDoorJamb1) => {
    const ix0 = x0 + inx * WALL_T, iz0 = z0 + inz * WALL_T;
    const ix1 = x1 + inx * WALL_T, iz1 = z1 + inz * WALL_T;
    wallSegs.push({ x0, z0, x1, z1, ix0, iz0, ix1, iz1, inx, inz, isDoorJamb0, isDoorJamb1 });
    collRings.push(new Float32Array([x0, z0, x1, z1, ix1, iz1, ix0, iz0]));
  };

  for (const e of edges) {
    const ux = e.dx / e.L, uz = e.dz / e.L;
    if (doorEdges.has(e.i)) {
      const side = (e.L - DOOR_W) * 0.5;
      const d0x = e.ax + ux * side, d0z = e.az + uz * side;
      const d1x = e.ax + ux * (side + DOOR_W), d1z = e.az + uz * (side + DOOR_W);
      pushWall(e.ax, e.az, d0x, d0z, e.inx, e.inz, false, true);
      pushWall(d1x, d1z, e.bx, e.bz, e.inx, e.inz, true, false);
      lintels.push({
        x0: d0x, z0: d0z, x1: d1x, z1: d1z,
        ix0: d0x + e.inx * WALL_T, iz0: d0z + e.inz * WALL_T,
        ix1: d1x + e.inx * WALL_T, iz1: d1z + e.inz * WALL_T,
        inx: e.inx, inz: e.inz,
      });
    } else {
      pushWall(e.ax, e.az, e.bx, e.bz, e.inx, e.inz, false, false);
    }
  }

  return { wallSegs, lintels, collRings, cx, cz };
}
