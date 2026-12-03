// Shared enterable ground-floor building plan for both server collision (server/world.js)
// and client geometry (client/src/chunkWorker.js). Deterministic per building so
// doorways, windows, room partitions, doors, PUBG/GTA furniture, clutter, and
// collision match 1:1 between server and client.

export const GF_H = 3.2;     // ground-floor height (metres)
export const DOOR_W = 2.8;   // exterior doorway width (metres)
export const DOOR_H = 2.6;   // exterior doorway height (metres)
export const WIN_W = 1.8;    // exterior window opening width (metres)
export const WIN_Y0 = 1.05;  // window sill height (metres)
export const WIN_Y1 = 2.25;  // window top height (metres)
export const WALL_T = 0.45;  // exterior wall thickness (metres)
export const PART_T = 0.24;  // interior partition wall thickness (metres)

// floorSub: 1 = tile grid, 2 = wood planks, 3 = warehouse/concrete
export const INTERIOR_STYLES = [
  // 0: Erangel Apartment (living + bedroom, wood planks)
  { name: 'apartment', floorSub: 2, inCol: [0.87, 0.84, 0.77], flCol: [0.60, 0.48, 0.36], ceilCol: [0.78, 0.76, 0.72], frameCol: [0.28, 0.20, 0.14], propCol: [0.55, 0.36, 0.20], bedCol: [0.22, 0.36, 0.52], rugCol: [0.62, 0.26, 0.22] },
  // 1: Vikendi House (kitchen + bathroom/bedroom, tile floor)
  { name: 'vikendi',   floorSub: 1, inCol: [0.76, 0.85, 0.80], flCol: [0.66, 0.64, 0.58], ceilCol: [0.82, 0.84, 0.80], frameCol: [0.30, 0.24, 0.18], propCol: [0.46, 0.32, 0.20], bedCol: [0.20, 0.48, 0.44], rugCol: [0.28, 0.44, 0.56] },
  // 2: GTA Office (office desks + filing/meeting, tile floor)
  { name: 'office',    floorSub: 1, inCol: [0.78, 0.82, 0.88], flCol: [0.46, 0.49, 0.54], ceilCol: [0.80, 0.82, 0.85], frameCol: [0.20, 0.22, 0.26], propCol: [0.34, 0.38, 0.44], bedCol: [0.34, 0.36, 0.42], rugCol: [0.26, 0.32, 0.42] },
  // 3: Miramar Warehouse (shelves + crates + barrels, concrete floor)
  { name: 'warehouse', floorSub: 3, inCol: [0.82, 0.75, 0.64], flCol: [0.44, 0.43, 0.41], ceilCol: [0.68, 0.66, 0.62], frameCol: [0.24, 0.22, 0.20], propCol: [0.58, 0.42, 0.24], bedCol: [0.54, 0.32, 0.22], rugCol: [0.52, 0.38, 0.22] },
  // 4: Dhaka Shop / Cafe (shop counter + display shelves + fridge, tile floor)
  { name: 'shop',      floorSub: 1, inCol: [0.90, 0.79, 0.72], flCol: [0.64, 0.56, 0.48], ceilCol: [0.84, 0.78, 0.74], frameCol: [0.32, 0.20, 0.14], propCol: [0.48, 0.28, 0.18], bedCol: [0.62, 0.24, 0.26], rugCol: [0.72, 0.54, 0.24] },
  // 5: Villa / Hall (grand living + bedroom/bath, wood planks)
  { name: 'villa',     floorSub: 2, inCol: [0.90, 0.89, 0.84], flCol: [0.66, 0.54, 0.40], ceilCol: [0.86, 0.85, 0.82], frameCol: [0.26, 0.24, 0.22], propCol: [0.52, 0.40, 0.28], bedCol: [0.36, 0.28, 0.48], rugCol: [0.56, 0.24, 0.28] },
];

const ROOM_SETS = {
  apartment: ['sofa', 'tvunit', 'bed', 'wardrobe'],
  vikendi:   ['kitchen', 'table', 'toilet', 'bed'],
  office:    ['desk', 'desk', 'wardrobe', 'sofa'],
  warehouse: ['shelf', 'crate', 'shelf', 'crate'],
  shop:      ['counter', 'shelf', 'kitchen', 'table'],
  villa:     ['sofa', 'tvunit', 'bed', 'toilet'],
};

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
 * Builds ground-floor exterior walls (with doorways & real window openings),
 * interior room partition with doorway & open door leaf, ceiling light state,
 * room-type furniture & clutter, and 1:1 server/client collision polygons.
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
  const windows = [];
  const doors = [];
  const wallDecor = [];
  const collRings = [];
  const doorCenters = [];

  const pushWall = (wx0, wz0, wx1, wz1, inx, inz, thickness, isDoorJamb0, isDoorJamb1, isInterior = false, yMin = 0, yMax = null) => {
    const ix0 = wx0 + inx * thickness, iz0 = wz0 + inz * thickness;
    const ix1 = wx1 + inx * thickness, iz1 = wz1 + inz * thickness;
    wallSegs.push({ x0: wx0, z0: wz0, x1: wx1, z1: wz1, ix0, iz0, ix1, iz1, inx, inz, isDoorJamb0, isDoorJamb1, isInterior, yMin, yMax });
    if (yMin === 0) collRings.push(new Float32Array([wx0, wz0, wx1, wz1, ix1, iz1, ix0, iz0]));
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
    } else if (e.L >= 5.0) {
      // Real window opening (sill 1.05m..2.25m) on solid exterior walls >= 5.0m
      const side = (e.L - WIN_W) * 0.5;
      const w0x = e.ax + ux * side, w0z = e.az + uz * side;
      const w1x = e.ax + ux * (side + WIN_W), w1z = e.az + uz * (side + WIN_W);
      pushWall(e.ax, e.az, w0x, w0z, e.inx, e.inz, WALL_T, false, false);
      pushWall(w1x, w1z, e.bx, e.bz, e.inx, e.inz, WALL_T, false, false);
      // Full-length under-sill collision wall (0..WIN_Y0) + top lintel (WIN_Y1..gfTop)
      pushWall(w0x, w0z, w1x, w1z, e.inx, e.inz, WALL_T, false, false, false, 0, WIN_Y0);
      pushWall(w0x, w0z, w1x, w1z, e.inx, e.inz, WALL_T, false, false, false, WIN_Y1, null);
      windows.push({
        x0: w0x, z0: w0z, x1: w1x, z1: w1z,
        ix0: w0x + e.inx * WALL_T, iz0: w0z + e.inz * WALL_T,
        ix1: w1x + e.inx * WALL_T, iz1: w1z + e.inz * WALL_T,
        inx: e.inx, inz: e.inz,
      });
    } else {
      pushWall(e.ax, e.az, e.bx, e.bz, e.inx, e.inz, WALL_T, false, false);
      if (e.L >= 3.2) {
        // Wall picture or wall clock on solid interior wall face
        wallDecor.push({
          kind: (e.i + (seed >>> 0)) % 2 === 0 ? 'picture' : 'clock',
          x: (e.ax + e.bx) * 0.5 + e.inx * (WALL_T + 0.03),
          z: (e.az + e.bz) * 0.5 + e.inz * (WALL_T + 0.03),
          yaw: Math.atan2(e.inx, e.inz),
        });
      }
    }
  }

  const styleIdx = (seed >>> 0) % INTERIOR_STYLES.length;
  const style = INTERIOR_STYLES[styleIdx];
  const lightsOn = ((seed >>> 3) % 4) !== 0 ? 0.85 : 0.12; // 75% lit, 25% dim
  const bw = x1 - x0, bd = z1 - z0;

  const mainEdge = candidates[0];
  const mux = mainEdge.dx / mainEdge.L, muz = mainEdge.dz / mainEdge.L;
  const mnx = mainEdge.inx, mnz = mainEdge.inz;
  const yaw = Math.atan2(mux, muz);

  let hasPartition = false;
  if (bw >= 11 && bd >= 11 && mainEdge.L >= 9.0) {
    const scanMax = Math.min(mainEdge.L * 0.45, 12);
    let neg = 0, pos = 0;
    for (let s = 0.5; s <= scanMax; s += 0.5) {
      if (pipPts(cx - mux * s, cz - muz * s, pts)) neg = s; else break;
    }
    for (let s = 0.5; s <= scanMax; s += 0.5) {
      if (pipPts(cx + mux * s, cz + muz * s, pts)) pos = s; else break;
    }
    const span = neg + pos - 1.8;
    if (span >= 5.2) {
      hasPartition = true;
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
      doorCenters.push([(d0x + d1x) * 0.5, (d0z + d1z) * 0.5]);
      lintels.push({
        x0: d0x, z0: d0z, x1: d1x, z1: d1z,
        ix0: d0x + mnx * PART_T, iz0: d0z + mnz * PART_T,
        ix1: d1x + mnx * PART_T, iz1: d1z + mnz * PART_T,
        inx: mnx, inz: mnz, isInterior: true,
      });
      // Visible open wooden door leaf (pivoted ~65 deg into room, passable)
      const openAng = Math.atan2(pux, puz) + (((seed >>> 5) & 1) ? 1.15 : -1.15);
      doors.push({ x: d0x + mnx * (PART_T * 0.5), z: d0z + mnz * (PART_T * 0.5), yaw: openAng });
    }
  }

  // Room-type furniture & clutter (never blocks doorways or seals a room)
  const furniture = [];
  const spotOk = (fx, fz, rad = 1.3) => {
    if (!pipPts(fx, fz, pts)) return false;
    for (let a = 0; a < 6.28; a += 1.57) {
      if (!pipPts(fx + Math.cos(a) * rad, fz + Math.sin(a) * rad, pts)) return false;
    }
    for (const [dx, dz] of doorCenters) {
      if (Math.hypot(fx - dx, fz - dz) < 2.5) return false;
    }
    for (const f of furniture) {
      if (Math.hypot(fx - f.x, fz - f.z) < 2.1) return false;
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

  const roomKinds = ROOM_SETS[style.name] || ROOM_SETS.apartment;
  const offsets = [
    [-2.5, -2.5],
    [2.5, 2.5],
    [-2.5, 2.5],
    [2.5, -2.5],
    [0, 2.2],
  ];
  for (let i = 0; i < roomKinds.length && i < offsets.length; i++) {
    const [oxL, ozL] = offsets[i];
    const kind = roomKinds[i];
    const fx = cx + mux * oxL + mnx * ozL;
    const fz = cz + muz * oxL + mnz * ozL;
    if (!spotOk(fx, fz, kind === 'toilet' ? 1.15 : 1.45)) continue;
    furniture.push({ kind, x: fx, z: fz, yaw });
    if (kind === 'bed') addFootprint(fx, fz, 1.35, 2.05);
    else if (kind === 'table' || kind === 'desk') addFootprint(fx, fz, 1.45, 1.0);
    else if (kind === 'sofa' || kind === 'tvunit') addFootprint(fx, fz, 1.85, 0.9);
    else if (kind === 'kitchen' || kind === 'counter') addFootprint(fx, fz, 2.1, 0.85);
    else if (kind === 'toilet') addFootprint(fx, fz, 1.25, 0.9);
    else if (kind === 'wardrobe' || kind === 'shelf') addFootprint(fx, fz, 1.45, 0.65);
    else if (kind === 'crate') addFootprint(fx, fz, 1.1, 1.1);
  }

  // Non-blocking corner potted plant clutter
  const plantX = cx - mux * 1.4 - mnx * 1.4, plantZ = cz - muz * 1.4 - mnz * 1.4;
  if (pipPts(plantX, plantZ, pts) && doorCenters.every(([dx, dz]) => Math.hypot(plantX - dx, plantZ - dz) >= 2.2)) {
    furniture.push({ kind: 'plant', x: plantX, z: plantZ, yaw });
  }

  // Ceiling light positions
  const lights = hasPartition
    ? [{ x: cx + mnx * 2.2, z: cz + mnz * 2.2 }, { x: cx - mnx * 2.2, z: cz - mnz * 2.2 }]
    : [{ x: cx, z: cz }];

  return { wallSegs, lintels, windows, doors, wallDecor, collRings, style, furniture, lights, lightsOn, cx, cz };
}
