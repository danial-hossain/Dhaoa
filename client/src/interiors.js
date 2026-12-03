// Shared enterable building plan (ground floor + walkable stairs + 2nd floor)
// for both server collision (server/world.js) and client geometry (client/src/chunkWorker.js).
// Deterministic per building so doorways, windows, stairs, 2nd-floor slabs, furniture,
// and collision match 1:1 between server and client.

export const GF_H = 3.2;     // ground-floor height (metres)
export const DOOR_W = 2.8;   // exterior doorway width (metres)
export const DOOR_H = 2.6;   // exterior doorway height (metres)
export const WIN_W = 1.8;    // exterior window opening width (metres)
export const WIN_Y0 = 1.05;  // window sill height (metres)
export const WIN_Y1 = 2.25;  // window top height (metres)
export const WALL_T = 0.45;  // exterior wall thickness (metres)
export const PART_T = 0.24;  // interior partition wall thickness (metres)
export const STAIR_L = 4.6;  // staircase horizontal length (metres)
export const STAIR_W = 1.6;  // staircase width (metres)

// floorSub: 1 = tile grid, 2 = wood planks, 3 = warehouse/concrete
export const INTERIOR_STYLES = [
  { name: 'apartment', floorSub: 2, inCol: [0.87, 0.84, 0.77], flCol: [0.60, 0.48, 0.36], ceilCol: [0.78, 0.76, 0.72], frameCol: [0.28, 0.20, 0.14], propCol: [0.55, 0.36, 0.20], bedCol: [0.22, 0.36, 0.52], rugCol: [0.62, 0.26, 0.22] },
  { name: 'vikendi',   floorSub: 1, inCol: [0.76, 0.85, 0.80], flCol: [0.66, 0.64, 0.58], ceilCol: [0.82, 0.84, 0.80], frameCol: [0.30, 0.24, 0.18], propCol: [0.46, 0.32, 0.20], bedCol: [0.20, 0.48, 0.44], rugCol: [0.28, 0.44, 0.56] },
  { name: 'office',    floorSub: 1, inCol: [0.78, 0.82, 0.88], flCol: [0.46, 0.49, 0.54], ceilCol: [0.80, 0.82, 0.85], frameCol: [0.20, 0.22, 0.26], propCol: [0.34, 0.38, 0.44], bedCol: [0.34, 0.36, 0.42], rugCol: [0.26, 0.32, 0.42] },
  { name: 'warehouse', floorSub: 3, inCol: [0.82, 0.75, 0.64], flCol: [0.44, 0.43, 0.41], ceilCol: [0.68, 0.66, 0.62], frameCol: [0.24, 0.22, 0.20], propCol: [0.58, 0.42, 0.24], bedCol: [0.54, 0.32, 0.22], rugCol: [0.52, 0.38, 0.22] },
  { name: 'shop',      floorSub: 1, inCol: [0.90, 0.79, 0.72], flCol: [0.64, 0.56, 0.48], ceilCol: [0.84, 0.78, 0.74], frameCol: [0.32, 0.20, 0.14], propCol: [0.48, 0.28, 0.18], bedCol: [0.62, 0.24, 0.26], rugCol: [0.72, 0.54, 0.24] },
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

function pipFlat(x, z, r) {
  let ins = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const xi = r[i], zi = r[i + 1], xj = r[j], zj = r[j + 1];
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
 * Evaluates walkable floor height (0, stair ramp, or 2nd floor 3.2m) at (x, z, curY).
 * Shared by both client (player.js / world.js) and server (room.js / world.js).
 */
export function evalFloorHeight(floors, x, z, curY = 0) {
  if (!floors || !floors.length) return 0;
  for (const f of floors) {
    if (x < f.x0 || x > f.x1 || z < f.z0 || z > f.z1) continue;
    if (f.stair) {
      const s = f.stair;
      const along = (x - s.x0) * s.ux + (z - s.z0) * s.uz;
      const across = Math.abs((x - s.x0) * s.nx + (z - s.z0) * s.nz);
      if (along >= -0.15 && along <= s.len + 0.15 && across <= s.w * 0.5 + 0.15) {
        const t = Math.max(0, Math.min(1, along / s.len));
        return t * GF_H;
      }
    }
    if (curY >= GF_H - 0.9 && f.ring && pipFlat(x, z, f.ring)) {
      if (f.hole && pipFlat(x, z, f.hole)) continue;
      return GF_H;
    }
  }
  return 0;
}

/**
 * Builds ground-floor + optional walkable 2nd-floor (with staircase & stairwell hole),
 * windows, doors, ceiling lights, room-type furniture & clutter, and Y-aware collision.
 */
export function buildInteriorPlan(ring, ox, oz, seed = 0, bHeight = 6.4) {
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
  const collBoxes = []; // { ring, yMin, yMax }
  const doorCenters = [];

  const pushColl = (cRing, yMin = 0, yMax = 99) => {
    collRings.push(cRing);
    collBoxes.push({ ring: cRing, yMin, yMax });
  };

  const pushWall = (wx0, wz0, wx1, wz1, inx, inz, thickness, isDoorJamb0, isDoorJamb1, isInterior = false, yMin = 0, yMax = null, floor2 = false) => {
    const ix0 = wx0 + inx * thickness, iz0 = wz0 + inz * thickness;
    const ix1 = wx1 + inx * thickness, iz1 = wz1 + inz * thickness;
    wallSegs.push({ x0: wx0, z0: wz0, x1: wx1, z1: wz1, ix0, iz0, ix1, iz1, inx, inz, isDoorJamb0, isDoorJamb1, isInterior, yMin, yMax, floor2 });
    if (yMin === 0 || floor2) {
      pushColl(new Float32Array([wx0, wz0, wx1, wz1, ix1, iz1, ix0, iz0]), floor2 ? GF_H : 0, floor2 ? GF_H * 2 : 99);
    }
  };

  const f2TopMax = bHeight >= GF_H * 2 ? GF_H * 2 : GF_H;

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
        inx: e.inx, inz: e.inz, isInterior: false, yBase: 0,
      });
      // Solid 2nd-floor exterior wall above the ground-floor doorway
      if (bHeight >= GF_H * 2) {
        pushWall(d0x, d0z, d1x, d1z, e.inx, e.inz, WALL_T, false, false, false, GF_H, f2TopMax, true);
      }
    } else if (e.L >= 5.0) {
      const side = (e.L - WIN_W) * 0.5;
      const w0x = e.ax + ux * side, w0z = e.az + uz * side;
      const w1x = e.ax + ux * (side + WIN_W), w1z = e.az + uz * (side + WIN_W);
      pushWall(e.ax, e.az, w0x, w0z, e.inx, e.inz, WALL_T, false, false);
      pushWall(w1x, w1z, e.bx, e.bz, e.inx, e.inz, WALL_T, false, false);
      pushWall(w0x, w0z, w1x, w1z, e.inx, e.inz, WALL_T, false, false, false, 0, WIN_Y0);
      pushWall(w0x, w0z, w1x, w1z, e.inx, e.inz, WALL_T, false, false, false, WIN_Y1, null);
      windows.push({
        x0: w0x, z0: w0z, x1: w1x, z1: w1z,
        ix0: w0x + e.inx * WALL_T, iz0: w0z + e.inz * WALL_T,
        ix1: w1x + e.inx * WALL_T, iz1: w1z + e.inz * WALL_T,
        inx: e.inx, inz: e.inz, y0: WIN_Y0, y1: WIN_Y1,
      });
    } else {
      pushWall(e.ax, e.az, e.bx, e.bz, e.inx, e.inz, WALL_T, false, false);
      if (e.L >= 3.2) {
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
  const lightsOn = ((seed >>> 3) % 4) !== 0 ? 0.85 : 0.12;
  const bw = x1 - x0, bd = z1 - z0;

  const mainEdge = candidates[0];
  const mux = mainEdge.dx / mainEdge.L, muz = mainEdge.dz / mainEdge.L;
  const mnx = mainEdge.inx, mnz = mainEdge.inz;
  const yaw = Math.atan2(mux, muz);

  // Staircase + 2nd floor for >= 2-storey buildings (>= 6.4m tall, >= 11m x 11m)
  let stair = null;
  let floorSurface = null;
  if (bHeight >= GF_H * 2 && bw >= 11 && bd >= 11 && mainEdge.L >= 9.0) {
    // Try placing staircase parallel to mainEdge at +/- 2.6m inward offset
    for (const sideSign of [-1, 1]) {
      const scx = cx + mnx * (2.5 * sideSign), scz = cz + mnz * (2.5 * sideSign);
      const sx0 = scx - mux * (STAIR_L * 0.5), sz0 = scz - muz * (STAIR_L * 0.5);
      const sx1 = scx + mux * (STAIR_L * 0.5), sz1 = scz + muz * (STAIR_L * 0.5);
      const hw = STAIR_W * 0.5 + 0.4;
      const corners = [
        [sx0 - mux * 1.1 + mnx * hw, sz0 - muz * 1.1 + mnz * hw],
        [sx0 - mux * 1.1 - mnx * hw, sz0 - muz * 1.1 - mnz * hw],
        [sx1 + mux * 1.1 + mnx * hw, sz1 + muz * 1.1 + mnz * hw],
        [sx1 + mux * 1.1 - mnx * hw, sz1 + muz * 1.1 - mnz * hw],
      ];
      if (!corners.every(([qx, qz]) => pipPts(qx, qz, pts))) continue;
      const tooCloseToDoor = doorCenters.some(([dx, dz]) => Math.hypot(scx - dx, scz - dz) < 2.2);
      if (tooCloseToDoor) continue;

      const hW = STAIR_W * 0.5 + 0.08;
      const hPts = [
        [sx0 + mnx * hW, sz0 + mnz * hW],
        [sx1 + mnx * hW, sz1 + mnz * hW],
        [sx1 - mnx * hW, sz1 - mnz * hW],
        [sx0 - mnx * hW, sz0 - mnz * hW],
      ];
      // Local 0.1m pack coords for flatPoly hole
      const holePack = [];
      const holeWorld = new Float32Array(8);
      for (let hi = 0; hi < 4; hi++) {
        holePack.push((hPts[hi][0] - ox) * 10, (hPts[hi][1] - oz) * 10);
        holeWorld[hi * 2] = hPts[hi][0];
        holeWorld[hi * 2 + 1] = hPts[hi][1];
      }
      const worldRing = new Float32Array(n * 2);
      for (let pi = 0; pi < n; pi++) { worldRing[pi * 2] = pts[pi][0]; worldRing[pi * 2 + 1] = pts[pi][1]; }

      stair = {
        x0: sx0, z0: sz0, x1: sx1, z1: sz1, cx: scx, cz: scz,
        ux: mux, uz: muz, nx: mnx, nz: mnz, len: STAIR_L, w: STAIR_W, yaw,
        holePack, holeWorld,
      };
      floorSurface = { x0, z0, x1, z1, ring: worldRing, hole: holeWorld, stair };
      break;
    }
  }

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
      pushWall(px0, pz0, d0x, d0z, mnx, mnz, PART_T, false, true, true, 0, GF_H);
      pushWall(d1x, d1z, px1, pz1, mnx, mnz, PART_T, true, false, true, 0, GF_H);
      doorCenters.push([(d0x + d1x) * 0.5, (d0z + d1z) * 0.5]);
      lintels.push({
        x0: d0x, z0: d0z, x1: d1x, z1: d1z,
        ix0: d0x + mnx * PART_T, iz0: d0z + mnz * PART_T,
        ix1: d1x + mnx * PART_T, iz1: d1z + mnz * PART_T,
        inx: mnx, inz: mnz, isInterior: true, yBase: 0,
      });
      const openAng = Math.atan2(pux, puz) + (((seed >>> 5) & 1) ? 1.15 : -1.15);
      doors.push({ x: d0x + mnx * (PART_T * 0.5), z: d0z + mnz * (PART_T * 0.5), yaw: openAng });
    }
  }

  // Room-type furniture & clutter (ground floor + optional 2nd floor)
  const furniture = [];
  const spotOk = (fx, fz, rad = 1.3, yLevel = 0) => {
    if (!pipPts(fx, fz, pts)) return false;
    for (let a = 0; a < 6.28; a += 1.57) {
      if (!pipPts(fx + Math.cos(a) * rad, fz + Math.sin(a) * rad, pts)) return false;
    }
    if (stair && Math.hypot(fx - stair.cx, fz - stair.cz) < 3.2) return false;
    if (yLevel === 0) {
      for (const [dx, dz] of doorCenters) {
        if (Math.hypot(fx - dx, fz - dz) < 2.5) return false;
      }
    }
    for (const f of furniture) {
      if (f.y === yLevel && Math.hypot(fx - f.x, fz - f.z) < 2.1) return false;
    }
    return true;
  };
  const addFootprint = (fx, fz, w, d, yMin, yMax) => {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const hw = w * 0.5, hd = d * 0.5;
    const P = (lx, lz) => [fx + lx * c + lz * s, fz - lx * s + lz * c];
    const [a0, a1] = P(-hw, -hd), [b0, b1] = P(hw, -hd), [c0, c1] = P(hw, hd), [d0, d1] = P(-hw, hd);
    pushColl(new Float32Array([a0, a1, b0, b1, c0, c1, d0, d1]), yMin, yMax);
  };

  const roomKinds = ROOM_SETS[style.name] || ROOM_SETS.apartment;
  const offsets = [[-2.5, -2.5], [2.5, 2.5], [-2.5, 2.5], [2.5, -2.5], [0, 2.2]];
  for (let i = 0; i < roomKinds.length && i < offsets.length; i++) {
    const [oxL, ozL] = offsets[i];
    const kind = roomKinds[i];
    const fx = cx + mux * oxL + mnx * ozL;
    const fz = cz + muz * oxL + mnz * ozL;
    if (!spotOk(fx, fz, kind === 'toilet' ? 1.15 : 1.45, 0)) continue;
    furniture.push({ kind, x: fx, z: fz, yaw, y: 0 });
    const yMax = GF_H - 0.4;
    if (kind === 'bed') addFootprint(fx, fz, 1.35, 2.05, 0, yMax);
    else if (kind === 'table' || kind === 'desk') addFootprint(fx, fz, 1.45, 1.0, 0, yMax);
    else if (kind === 'sofa' || kind === 'tvunit') addFootprint(fx, fz, 1.85, 0.9, 0, yMax);
    else if (kind === 'kitchen' || kind === 'counter') addFootprint(fx, fz, 2.1, 0.85, 0, yMax);
    else if (kind === 'toilet') addFootprint(fx, fz, 1.25, 0.9, 0, yMax);
    else if (kind === 'wardrobe' || kind === 'shelf') addFootprint(fx, fz, 1.45, 0.65, 0, yMax);
    else if (kind === 'crate') addFootprint(fx, fz, 1.1, 1.1, 0, yMax);
  }

  // 2nd-floor furniture if building has walkable 2nd floor
  if (stair) {
    const f2Kinds = ['bed', 'desk', 'sofa'];
    const f2Offsets = [[2.5, -2.2], [-2.5, 2.2], [2.5, 2.4]];
    for (let i = 0; i < f2Kinds.length; i++) {
      const [oxL, ozL] = f2Offsets[i];
      const fx = cx + mux * oxL + mnx * ozL;
      const fz = cz + muz * oxL + mnz * ozL;
      if (!spotOk(fx, fz, 1.45, GF_H)) continue;
      const kind = f2Kinds[i];
      furniture.push({ kind, x: fx, z: fz, yaw, y: GF_H });
      if (kind === 'bed') addFootprint(fx, fz, 1.35, 2.05, GF_H, GF_H * 2);
      else if (kind === 'desk') addFootprint(fx, fz, 1.45, 1.0, GF_H, GF_H * 2);
      else if (kind === 'sofa') addFootprint(fx, fz, 1.85, 0.9, GF_H, GF_H * 2);
    }
  }

  const plantX = cx - mux * 1.4 - mnx * 1.4, plantZ = cz - muz * 1.4 - mnz * 1.4;
  if (pipPts(plantX, plantZ, pts) && (!stair || Math.hypot(plantX - stair.cx, plantZ - stair.cz) >= 2.6) && doorCenters.every(([dx, dz]) => Math.hypot(plantX - dx, plantZ - dz) >= 2.2)) {
    furniture.push({ kind: 'plant', x: plantX, z: plantZ, yaw, y: 0 });
  }

  const lights = hasPartition
    ? [{ x: cx + mnx * 2.2, z: cz + mnz * 2.2, y: GF_H }, { x: cx - mnx * 2.2, z: cz - mnz * 2.2, y: GF_H }]
    : [{ x: cx, z: cz, y: GF_H }];
  if (stair) lights.push({ x: cx, z: cz, y: GF_H * 2 });

  return { wallSegs, lintels, windows, doors, wallDecor, collRings, collBoxes, style, furniture, lights, lightsOn, stair, floorSurface, cx, cz };
}
