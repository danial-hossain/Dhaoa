// Shared enterable ground-floor building plan for both server collision (server/world.js)
// and client geometry (client/src/chunkWorker.js). Deterministic per building so
// doorways, room partitions, furniture (bed, sofa, table, toilet, wardrobe, crate),
// and collision match 1:1 between server and client.

export const GF_H = 3.2;     // ground-floor height (metres)
export const DOOR_W = 2.8;   // exterior doorway width (metres)
export const DOOR_H = 2.6;   // exterior doorway height (metres)
export const WALL_T = 0.45;  // exterior wall thickness (metres)
export const PART_T = 0.24;  // interior partition wall thickness (metres)

export const INTERIOR_STYLES = [
  // 0: Erangel Apartment (cream walls, warm tile floor, navy/olive accents)
  { inCol: [0.87, 0.84, 0.77], flCol: [0.60, 0.56, 0.50], ceilCol: [0.78, 0.76, 0.72], frameCol: [0.28, 0.20, 0.14], propCol: [0.55, 0.36, 0.20], bedCol: [0.22, 0.36, 0.52], rugCol: [0.62, 0.26, 0.22] },
  // 1: Vikendi Cozy House (mint/sage walls, warm wood-tone floor, teal accents)
  { inCol: [0.76, 0.85, 0.80], flCol: [0.64, 0.54, 0.42], ceilCol: [0.82, 0.84, 0.80], frameCol: [0.30, 0.24, 0.18], propCol: [0.46, 0.32, 0.20], bedCol: [0.20, 0.48, 0.44], rugCol: [0.28, 0.44, 0.56] },
  // 2: GTA Office / Modern (cool sky-grey walls, slate floor, charcoal furniture)
  { inCol: [0.78, 0.82, 0.88], flCol: [0.46, 0.49, 0.54], ceilCol: [0.80, 0.82, 0.85], frameCol: [0.20, 0.22, 0.26], propCol: [0.34, 0.38, 0.44], bedCol: [0.34, 0.36, 0.42], rugCol: [0.26, 0.32, 0.42] },
  // 3: Miramar / Warehouse (warm sand walls, dark concrete floor, wooden crates)
  { inCol: [0.82, 0.75, 0.64], flCol: [0.44, 0.43, 0.41], ceilCol: [0.68, 0.66, 0.62], frameCol: [0.24, 0.22, 0.20], propCol: [0.58, 0.42, 0.24], bedCol: [0.54, 0.32, 0.22], rugCol: [0.52, 0.38, 0.22] },
  // 4: Dhaka Cafe / Shop (soft peach walls, warm terracotta floor)
  { inCol: [0.90, 0.79, 0.72], flCol: [0.64, 0.52, 0.44], ceilCol: [0.84, 0.78, 0.74], frameCol: [0.32, 0.20, 0.14], propCol: [0.48, 0.28, 0.18], bedCol: [0.62, 0.24, 0.26], rugCol: [0.72, 0.54, 0.24] },
  // 5: Hall / Villa (ivory walls, pale marble-tone floor)
  { inCol: [0.90, 0.89, 0.84], flCol: [0.70, 0.68, 0.64], ceilCol: [0.86, 0.85, 0.82], frameCol: [0.26, 0.24, 0.22], propCol: [0.52, 0.40, 0.28], bedCol: [0.36, 0.28, 0.48], rugCol: [0.56, 0.24, 0.28] },
];

function pipPts(x, z, pts) {
  let ins = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], zi = pts[i][1], xj = pts[j][0], zj = pts[j][1];
    if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / (zj - zi) + xi)) ins = !ins;
  }
  return ins;
}

export function isEnterableBuilding(b) {
  if (!b || b[3]) return false;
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
  return (x1 - x0) >= 65 && (z1 - z0) >= 65; // >= 6.5m x 6.5m
}

/**
 * Builds ground-floor exterior walls (with up to 3 doorways), interior room
 * partition with doorway, and PUBG/GTA-style furniture (bed, sofa, table,
 * toilet/sink, wardrobe, crates, rug) with 1:1 server/client collision.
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
  const doorCenters = [];

  const pushWall = (wx0, wz0, wx1, wz1, inx, inz, thickness, isDoorJamb0, isDoorJamb1, isInterior = false) => {
    const ix0 = wx0 + inx * thickness, iz0 = wz0 + inz * thickness;
    const ix1 = wx1 + inx * thickness, iz1 = wz1 + inz * thickness;
    wallSegs.push({ x0: wx0, z0: wz0, x1: wx1, z1: wz1, ix0, iz0, ix1, iz1, inx, inz, isDoorJamb0, isDoorJamb1, isInterior });
    collRings.push(new Float32Array([wx0, wz0, wx1, wz1, ix1, iz1, ix0, iz0]));
  };

  for (const e of edges) {
    const ux = e.dx / e.L, uz = e.dz / e.L;
    if (doorEdges.has(e.i)) {
      const side = (e.L - DOOR_W) * 0.5;
      const d0x = e.ax + ux * side, d0z = e.az + uz * side;
      const d1x = e.ax + ux * (side + DOOR_W), d1z = e.az + uz * (side + DOOR_W);
      pushWall(e.ax, e.az, d0x, d0z, e.inx, e.inz, WALL_T, false, true);
      pushWall(d1x, d1z, e.bx, e.bz, e.inx, e.inz, WALL_T, true, false);
      doorCenters.push([(d0x + d1x) * 0.5, (d0z + d1z) * 0.5]);
      lintels.push({
        x0: d0x, z0: d0z, x1: d1x, z1: d1z,
        ix0: d0x + e.inx * WALL_T, iz0: d0z + e.inz * WALL_T,
        ix1: d1x + e.inx * WALL_T, iz1: d1z + e.inz * WALL_T,
        inx: e.inx, inz: e.inz, isInterior: false,
      });
    } else {
      pushWall(e.ax, e.az, e.bx, e.bz, e.inx, e.inz, WALL_T, false, false);
    }
  }

  const styleIdx = (seed >>> 0) % INTERIOR_STYLES.length;
  const style = INTERIOR_STYLES[styleIdx];
  const bw = x1 - x0, bd = z1 - z0;

  // Interior partition wall with open doorway on larger rooms (>= 11m x 11m)
  // Runs parallel to the longest edge, passing near the centroid, inset safely from outer walls.
  const mainEdge = candidates[0];
  const mux = mainEdge.dx / mainEdge.L, muz = mainEdge.dz / mainEdge.L;
  const mnx = mainEdge.inx, mnz = mainEdge.inz;
  const yaw = Math.atan2(mux, muz);

  if (bw >= 11 && bd >= 11 && mainEdge.L >= 9.0) {
    // Walk outward from centroid along +/- (mux, muz) to find interior span
    const scanMax = Math.min(mainEdge.L * 0.45, 12);
    let neg = 0, pos = 0;
    for (let s = 0.5; s <= scanMax; s += 0.5) {
      if (pipPts(cx - mux * s, cz - muz * s, pts)) neg = s; else break;
    }
    for (let s = 0.5; s <= scanMax; s += 0.5) {
      if (pipPts(cx + mux * s, cz + muz * s, pts)) pos = s; else break;
    }
    const span = neg + pos - 1.8; // leave 0.9m margin on each side
    if (span >= 5.2) {
      const px0 = cx - mux * (neg - 0.9), pz0 = cz - muz * (neg - 0.9);
      const px1 = cx + mux * (pos - 0.9), pz1 = cz + muz * (pos - 0.9);
      const pL = Math.hypot(px1 - px0, pz1 - pz0);
      const iDoorW = 2.2;
      const side = (pL - iDoorW) * 0.5;
      const pux = (px1 - px0) / pL, puz = (pz1 - pz0) / pL;
      const d0x = px0 + pux * side, d0z = pz0 + puz * side;
      const d1x = px0 + pux * (side + iDoorW), d1z = pz0 + puz * (side + iDoorW);
      pushWall(px0, pz0, d0x, d0z, mnx, mnz, PART_T, false, true, true);
      pushWall(d1x, d1z, px1, pz1, mnx, mnz, PART_T, true, false, true);
      lintels.push({
        x0: d0x, z0: d0z, x1: d1x, z1: d1z,
        ix0: d0x + mnx * PART_T, iz0: d0z + mnz * PART_T,
        ix1: d1x + mnx * PART_T, iz1: d1z + mnz * PART_T,
        inx: mnx, inz: mnz, isInterior: true,
      });
    }
  }

  // Interior furniture (bed, sofa, table, toilet, wardrobe, crate, rug)
  // Helper: checks that a candidate spot is well inside the polygon and >= 2.2m from all doorways
  const furniture = [];
  const spotOk = (fx, fz, rad = 1.3) => {
    if (!pipPts(fx, fz, pts)) return false;
    for (let a = 0; a < 6.28; a += 1.57) {
      if (!pipPts(fx + Math.cos(a) * rad, fz + Math.sin(a) * rad, pts)) return false;
    }
    for (const [dx, dz] of doorCenters) {
      if (Math.hypot(fx - dx, fz - dz) < 2.4) return false;
    }
    for (const f of furniture) {
      if (Math.hypot(fx - f.x, fz - f.z) < 2.2) return false;
    }
    return true;
  };
  const addFootprint = (fx, fz, w, d) => {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const hw = w * 0.5, hd = d * 0.5;
    const P = (lx, lz) => [fx + lx * c + lz * s, fz - lx * s + lz * c];
    const [a0, a1] = P(-hw, -hd), [b0, b1] = P(hw, -hd), [c0, c1] = P(hw, hd), [d0, d1] = P(-hw, hd);
    collRings.push(new Float32Array([a0, a1, b0, b1, c0, c1, d0, d1]));
  };

  // Try placing up to 4 varied PUBG/GTA furniture items inside the building
  const offsets = [
    [-2.4, -2.4, 'bed'],
    [2.4, 2.2, 'table'],
    [-2.4, 2.4, 'sofa'],
    [2.4, -2.4, 'toilet'],
    [0, 0, 'crate'],
  ];
  for (let i = 0; i < offsets.length; i++) {
    const [oxL, ozL, kind0] = offsets[(i + styleIdx) % offsets.length];
    const fx = cx + mux * oxL + mnx * ozL;
    const fz = cz + muz * oxL + mnz * ozL;
    if (!spotOk(fx, fz, kind0 === 'toilet' ? 1.1 : 1.4)) continue;
    // Rotate kinds by styleIdx for variety across buildings
    const kind = (kind0 === 'crate' && styleIdx !== 3) ? 'wardrobe' : kind0;
    furniture.push({ kind, x: fx, z: fz, yaw });
    if (kind === 'bed') addFootprint(fx, fz, 1.35, 2.05);
    else if (kind === 'table') addFootprint(fx, fz, 1.4, 1.0);
    else if (kind === 'sofa') addFootprint(fx, fz, 1.85, 0.9);
    else if (kind === 'toilet') addFootprint(fx, fz, 1.2, 0.85);
    else if (kind === 'wardrobe') addFootprint(fx, fz, 1.3, 0.65);
    else if (kind === 'crate') addFootprint(fx, fz, 1.1, 1.1);
    if (furniture.length >= 4) break;
  }

  return { wallSegs, lintels, collRings, style, furniture, cx, cz };
}
