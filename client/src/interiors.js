// Shared enterable ground-floor building plan for both server collision (server/world.js)
// and client geometry (client/src/chunkWorker.js). Deterministic per building so
// doorways, interior walls, styles, and cover props match 1:1 between server and client.

export const GF_H = 3.2;     // ground-floor height (metres)
export const DOOR_W = 2.8;   // doorway width (metres)
export const DOOR_H = 2.6;   // doorway height (metres)
export const WALL_T = 0.45;  // wall thickness (metres)

export const INTERIOR_STYLES = [
  // 0: Shop (cream walls, warm tile floor, wood counter)
  { inCol: [0.88, 0.85, 0.78], flCol: [0.62, 0.58, 0.52], ceilCol: [0.78, 0.76, 0.72], frameCol: [0.28, 0.20, 0.14], propCol: [0.55, 0.36, 0.20] },
  // 1: Apartment (mint walls, light stone floor, furniture block)
  { inCol: [0.76, 0.86, 0.80], flCol: [0.66, 0.64, 0.58], ceilCol: [0.82, 0.84, 0.80], frameCol: [0.30, 0.24, 0.18], propCol: [0.46, 0.34, 0.24] },
  // 2: Office (cool sky-grey walls, slate floor, desk/pillar)
  { inCol: [0.78, 0.82, 0.88], flCol: [0.46, 0.49, 0.54], ceilCol: [0.80, 0.82, 0.85], frameCol: [0.20, 0.22, 0.26], propCol: [0.34, 0.38, 0.44] },
  // 3: Warehouse (warm sand walls, dark concrete floor, crate/pillar)
  { inCol: [0.82, 0.76, 0.66], flCol: [0.44, 0.43, 0.41], ceilCol: [0.68, 0.66, 0.62], frameCol: [0.24, 0.22, 0.20], propCol: [0.58, 0.42, 0.24] },
  // 4: Cafe / Tea Hall (soft peach walls, warm terracotta floor, counter)
  { inCol: [0.90, 0.79, 0.72], flCol: [0.64, 0.52, 0.44], ceilCol: [0.84, 0.78, 0.74], frameCol: [0.32, 0.20, 0.14], propCol: [0.48, 0.28, 0.18] },
  // 5: Hall (ivory walls, pale marble-tone floor, column)
  { inCol: [0.90, 0.89, 0.84], flCol: [0.70, 0.68, 0.64], ceilCol: [0.86, 0.85, 0.82], frameCol: [0.26, 0.24, 0.22], propCol: [0.68, 0.66, 0.62] },
];

export function isEnterableBuilding(b) {
  if (!b || b[3]) return false; // skip courtyard buildings with holes
  const h = b[0] / 10;
  const t = b[1];
  if (h < 3.5 || t === 6 || t === 9) return false;
  const ring = b[2];
  if (!ring || ring.length < 8 || ring.length > 32) return false;
  let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
  for (let i = 0; i < ring.length; i += 2) {
    x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]);
    z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]);
  }
  return (x1 - x0) >= 65 && (z1 - z0) >= 65; // >= 6.5m x 6.5m across the entire map
}

/**
 * Builds the ground-floor wall segments, doorway lintels, interior style,
 * optional central cover prop, and collision polygons for an enterable building.
 */
export function buildInteriorPlan(ring, ox, oz, seed = 0) {
  const n = ring.length / 2;
  if (n < 4) return null;
  const pts = [];
  let cx = 0, cz = 0;
  let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
  for (let i = 0; i < n; i++) {
    const x = ox + ring[2 * i] / 10, z = oz + ring[2 * i + 1] / 10;
    pts.push([x, z]);
    cx += x; cz += z;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  cx /= n; cz /= n;

  const edges = [];
  for (let i = 0; i < n; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[(i + 1) % n];
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz);
    if (L < 0.2) continue;
    let inx = dz / L, inz = -dx / L;
    const mx = (ax + bx) * 0.5, mz = (az + bz) * 0.5;
    if ((cx - mx) * inx + (cz - mz) * inz < 0) { inx = -inx; inz = -inz; }
    edges.push({ i, ax, az, bx, bz, dx, dz, L, inx, inz });
  }
  if (edges.length < 4) return null;

  // Pick up to 3 doorways on edges >= 4.2m so front, side, and back entrances are easy to find
  const candidates = edges.filter(e => e.L >= 4.2).sort((a, b) => b.L - a.L);
  if (!candidates.length) return null;
  const doorEdges = new Set([candidates[0].i]);
  for (let k = 1; k < candidates.length && doorEdges.size < 3; k++) {
    const diff = Math.abs(candidates[k].i - candidates[0].i);
    if (diff !== 1 && diff !== n - 1) doorEdges.add(candidates[k].i);
  }
  for (let k = 1; k < candidates.length && doorEdges.size < 3; k++) {
    doorEdges.add(candidates[k].i);
  }

  const wallSegs = [];
  const lintels = [];
  const collRings = [];

  const pushWall = (wx0, wz0, wx1, wz1, inx, inz, isDoorJamb0, isDoorJamb1) => {
    const ix0 = wx0 + inx * WALL_T, iz0 = wz0 + inz * WALL_T;
    const ix1 = wx1 + inx * WALL_T, iz1 = wz1 + inz * WALL_T;
    wallSegs.push({ x0: wx0, z0: wz0, x1: wx1, z1: wz1, ix0, iz0, ix1, iz1, inx, inz, isDoorJamb0, isDoorJamb1 });
    collRings.push(new Float32Array([wx0, wz0, wx1, wz1, ix1, iz1, ix0, iz0]));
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

  const styleIdx = (seed >>> 0) % INTERIOR_STYLES.length;
  const style = INTERIOR_STYLES[styleIdx];

  // Add a central cover prop (pillar or counter) inside large rooms (>= 13m x 13m)
  let coverBox = null;
  if ((x1 - x0) >= 13 && (z1 - z0) >= 13) {
    const isPillar = styleIdx === 2 || styleIdx === 5;
    const w = isPillar ? 1.5 : 2.0;
    const h = isPillar ? GF_H - 0.04 : 1.15;
    const hw = w * 0.5;
    coverBox = { cx, cz, w, h, col: style.propCol };
    collRings.push(new Float32Array([cx - hw, cz - hw, cx + hw, cz - hw, cx + hw, cz + hw, cx - hw, cz + hw]));
  }

  return { wallSegs, lintels, collRings, style, coverBox, cx, cz };
}
