// Street props for one map chunk: parked vehicles (cars, CNG auto-rickshaws, rickshaws, buses,
// trucks) and electric poles with sagging wires, plus street trees (rain-tree / coconut palm),
// footpath tea stalls (tong shops), dustbins, cross-street cables and cloth banners.
// Pure and deterministic: the browser (to draw them) and the server (for collision) call the
// same function on the same chunk data and get exactly the same props, so nobody can walk
// through a parked bus on either side.
//
// Coordinates are world metres (x east, z north). Chunk data is the pack format from
// tools/build_chunks.py: roads r = [class, width_dm, elevated_dm, flat line in dm].

export const PROP = { car: 0, cng: 1, rickshaw: 2, bus: 3, truck: 4, pole: 5, tree: 6, coconut: 7, stall: 8, bin: 9 };
// length, width, height (metres)
export const DIMS = [[4.3, 1.8, 1.5], [2.7, 1.4, 1.75], [2.1, 1.05, 1.95], [10.5, 2.5, 3.2], [7.5, 2.4, 3.0], [0.3, 0.3, 9],
  [0.9, 0.9, 8], [0.7, 0.7, 12], [3.2, 2.4, 2.8], [0.7, 0.7, 1.1]];
// trunk collision half-size (m) per tree kind: 0 rain-tree, 1 coconut palm
export const TRUNK = [0.45, 0.35];

function mulberry(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// small integer hash -> [0,1): the same one the chunk worker used for park trees,
// so the green-area trees land in exactly the same places as before.
function hash01(s) { s = Math.imul(s ^ 0x9e3779b9, 0x85ebca6b); s ^= s >>> 13; s = Math.imul(s, 0xc2b2ae35); s ^= s >>> 16; return (s >>> 0) / 4294967296; }

function pip(x, z, r) {
  let ins = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const xi = r[i], zi = r[i + 1], xj = r[j], zj = r[j + 1];
    if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / (zj - zi) + xi)) ins = !ins;
  }
  return ins;
}

// vehicle mix per road class: [car, cng, rickshaw, bus, truck] weights, placement chance, step (m)
const MIX = {
  2: [[35, 25, 15, 15, 10], 0.32, 11], 3: [[35, 25, 15, 15, 10], 0.32, 11], 4: [[35, 25, 30, 0, 10], 0.3, 10],
  5: [[25, 20, 50, 0, 5], 0.26, 9], 6: [[30, 20, 45, 0, 5], 0.14, 10],
};

function pick(w, r) {
  let s = 0; for (const v of w) s += v;
  let x = r * s; for (let i = 0; i < w.length; i++) { x -= w[i]; if (x < 0) return i; }
  return 0;
}

// returns { props: [{t, x, z, yaw, c}], wires: [[x0,y0,z0,x1,y1,z1], ...],
//           trees: [{x, z, s, yaw, k}], banners: [{x, z, yaw, w, c}] }
// props: vehicles, poles, tea stalls, dustbins — all have collision via propRing.
// trees: rain-trees (k 0) and coconut palms (k 1), in parks and along streets;
//   trunk collision via treeRing. banners: across-street cloth banners (visual only).
// decor (0..1) scales non-collision decoration only (banners, cross-street cables):
//   the server always uses the full set, so collision never differs by quality.
export function genProps(d, cx, cy, C, decor = 1) {
  const out = { props: [], wires: [], trees: [], banners: [] };
  if (!d) return out;
  const ox = cx * C, oz = cy * C;
  // park / green-area trees (rain-tree and coconut palm). Same placement the chunk
  // worker used to compute inline, so the look does not change.
  for (const gr of d.g || []) {
    const k = gr[0];
    if (k !== 1 && k !== 3) continue;
    const ring = gr[1];
    let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
    for (let i = 0; i < ring.length; i += 2) { x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]); z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]); }
    const sp = (k === 3 ? 70 : 110);
    let sd = (cx * 131 + cy * 977 + ring.length) | 0;
    for (let x = x0; x < x1; x += sp) for (let z = z0; z < z1; z += sp) {
      if (out.trees.length > 4800) break;
      sd++;
      const jx = x + (hash01(sd) - .5) * sp, jz = z + (hash01(sd * 3) - .5) * sp;
      if (pip(jx, jz, ring)) out.trees.push({ x: ox + jx / 10, z: oz + jz / 10, s: .75 + hash01(sd * 7) * .6, yaw: hash01(sd * 11) * 6.28, k: hash01(sd * 13) < 0.25 ? 1 : 0 });
    }
  }
  if (!d.r) return out;
  const rnd = mulberry(cx * 73856093 ^ cy * 19349663 ^ 0x5bd1e995);
  // building footprints of this chunk (local dm) for "not inside a building" checks
  const blds = (d.b || []).map(b => {
    const r = b[2]; let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
    for (let i = 0; i < r.length; i += 2) { x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]); z0 = Math.min(z0, r[i + 1]); z1 = Math.max(z1, r[i + 1]); }
    return { r, x0, z0, x1, z1 };
  });
  const inBuilding = (x, z) => {
    const lx = (x - ox) * 10, lz = (z - oz) * 10;
    for (const b of blds) if (lx >= b.x0 && lx <= b.x1 && lz >= b.z0 && lz <= b.z1 && pip(lx, lz, b.r)) return true;
    return false;
  };
  const placed = [];
  const free = (x, z, rad) => { for (const p of placed) if (Math.hypot(p[0] - x, p[1] - z) < rad + p[2]) return false; return true; };

  for (const road of d.r) {
    const cls = road[0], hw = road[1] / 20, elev = road[2];
    if (elev > 0 || !MIX[cls]) continue;
    const [mix, chance, step] = MIX[cls];
    const line = road[3];
    const P = [];
    for (let i = 0; i < line.length; i += 2) P.push([ox + line[i] / 10, oz + line[i + 1] / 10]);
    let lastPole = null, poleSide = rnd() < 0.5 ? 1 : -1, poleAcc = 6 + rnd() * 10;
    for (let s = 0; s < P.length - 1; s++) {
      const [ax, az] = P[s], [bx, bz] = P[s + 1];
      const L = Math.hypot(bx - ax, bz - az);
      if (L < 6) { poleAcc += L; continue; }
      const dx = (bx - ax) / L, dz = (bz - az) / L, nx = dz, nz = -dx; // left normal
      const yaw = Math.atan2(dx, dz);
      // parked vehicles along both kerbs, away from junction ends
      for (let t = 6; t < L - 6; t += step) {
        if (rnd() > chance) continue;
        const side = rnd() < 0.5 ? 1 : -1;
        let type = pick(mix, rnd());
        let [len, wid] = DIMS[type];
        if (hw < 3.2 && (type === 3 || type === 4)) { type = 0; [len, wid] = DIMS[0]; } // no buses in lanes
        if (t + len / 2 > L - 4) continue;
        const off = Math.max(0.2, hw - wid / 2 - 0.25) * side;
        const x = ax + dx * (t + len / 2) + nx * off, z = az + dz * (t + len / 2) + nz * off;
        const rad = len / 2 + 0.6;
        if (!free(x, z, rad) || inBuilding(x, z)) continue;
        placed.push([x, z, rad]);
        out.props.push({ t: type, x, z, yaw: yaw + (side < 0 ? Math.PI : 0) + (rnd() - 0.5) * 0.08, c: Math.floor(rnd() * 1e6) });
        t += len;
      }
      // electric poles just outside the road edge, every ~30 m, wires between them
      if (cls >= 3 && cls <= 6) {
        let t = poleAcc;
        while (t < L) {
          const off = (hw + 0.55) * poleSide;
          const x = ax + dx * t + nx * off, z = az + dz * t + nz * off;
          if (!inBuilding(x, z) && free(x, z, 0.6)) {
            placed.push([x, z, 0.4]);
            out.props.push({ t: PROP.pole, x, z, yaw, c: Math.floor(rnd() * 1e6) });
            if (lastPole && Math.hypot(lastPole[0] - x, lastPole[1] - z) < 45) {
              for (const h of [8.3, 7.9, 7.5]) out.wires.push([lastPole[0], h, lastPole[1], x, h, z]);
            }
            lastPole = [x, z];
          }
          t += 28 + rnd() * 8;
        }
        poleAcc = t - L;
      }
    }
  }
  // --- street detail, second pass (own random stream, so the parked vehicles
  // and poles above are bit-identical to before) ---
  const rnd2 = mulberry(cx * 40503 ^ cy * 89653 ^ 0x7e57);
  for (const road of d.r) {
    const cls = road[0], hw = road[1] / 20, elev = road[2];
    if (elev > 0 || !MIX[cls]) continue;
    const line = road[3];
    const P = [];
    for (let i = 0; i < line.length; i += 2) P.push([ox + line[i] / 10, oz + line[i + 1] / 10]);
    for (let s = 0; s < P.length - 1; s++) {
      const [ax, az] = P[s], [bx, bz] = P[s + 1];
      const L = Math.hypot(bx - ax, bz - az);
      if (L < 12) continue;
      const dx = (bx - ax) / L, dz = (bz - az) / L, nx = dz, nz = -dx;
      const yaw = Math.atan2(dx, dz);
      // street trees on the footpath, every ~30 m
      for (let t = 10; t < L - 8; t += 26 + rnd2() * 12) {
        if (rnd2() > 0.5) continue;
        const side = rnd2() < 0.5 ? 1 : -1;
        const off = (hw + 1.7) * side;
        const x = ax + dx * t + nx * off, z = az + dz * t + nz * off;
        if (!free(x, z, 1.0) || inBuilding(x, z)) continue;
        const coconut = rnd2() < 0.38;
        placed.push([x, z, 0.9]);
        out.trees.push({ x, z, s: coconut ? 0.9 + rnd2() * 0.35 : 0.85 + rnd2() * 0.45, yaw: rnd2() * 6.28, k: coconut ? 1 : 0 });
      }
      // tea stall / tong shop on wider roads, front facing the road
      if (cls >= 3 && cls <= 6 && L > 40 && rnd2() < 0.4) {
        const side = rnd2() < 0.5 ? 1 : -1;
        const t = 14 + rnd2() * (L - 28);
        const off = (hw + 2.6) * side;
        const x = ax + dx * t + nx * off, z = az + dz * t + nz * off;
        if (free(x, z, 2.4) && !inBuilding(x, z)) {
          placed.push([x, z, 2.2]);
          out.props.push({ t: PROP.stall, x, z, yaw: yaw + (side < 0 ? Math.PI : 0), c: Math.floor(rnd2() * 1e6) });
          // a dustbin next to the stall
          if (rnd2() < 0.6) {
            const bx2 = x + dx * 2.4, bz2 = z + dz * 2.4;
            if (free(bx2, bz2, 0.8) && !inBuilding(bx2, bz2)) {
              placed.push([bx2, bz2, 0.6]);
              out.props.push({ t: PROP.bin, x: bx2, z: bz2, yaw: rnd2() * 6.28, c: Math.floor(rnd2() * 1e6) });
            }
          }
        }
      }
      // dustbins along the kerb
      for (let t = 12; t < L - 8; t += 40 + rnd2() * 15) {
        if (rnd2() > 0.3) continue;
        const side = rnd2() < 0.5 ? 1 : -1;
        const x = ax + dx * t + nx * (hw + 0.55) * side, z = az + dz * t + nz * (hw + 0.55) * side;
        if (!free(x, z, 0.8) || inBuilding(x, z)) continue;
        placed.push([x, z, 0.6]);
        out.props.push({ t: PROP.bin, x, z, yaw: rnd2() * 6.28, c: Math.floor(rnd2() * 1e6) });
      }
      // cross-street cable (+ cloth banner) on bigger roads — decoration only.
      // Rolls use hash01 (pure, no stream state) so the rnd2 stream — and therefore
      // every collision prop — is identical at every decor level.
      if (cls >= 3 && cls <= 5 && L > 30 && hash01(cx * 977 + cy * 131 + s * 7 + 3) < 0.45 * decor) {
        const t = 10 + hash01(cx * 977 + cy * 131 + s * 7 + 5) * (L - 20);
        const x0 = ax + dx * t + nx * (hw + 0.55), z0 = az + dz * t + nz * (hw + 0.55);
        const x1 = ax + dx * t - nx * (hw + 0.55), z1 = az + dz * t - nz * (hw + 0.55);
        out.wires.push([x0, 8.3, z0, x1, 6.6, z1]);
        if (hash01(cx * 977 + cy * 131 + s * 7 + 11) < 0.5) out.banners.push({ x: (x0 + x1) / 2, z: (z0 + z1) / 2, yaw, w: 2.2 + hash01(cx * 977 + cy * 131 + s * 7 + 13) * 1.4, c: Math.floor(hash01(cx * 977 + cy * 131 + s * 7 + 17) * 1e6) });
      }
    }
  }
  return out;
}

// collision footprint of a prop as a closed ring [x0,z0, x1,z1, ...] (counter-clockwise)
export function propRing(p) {
  const [len, wid] = DIMS[p.t];
  const hl = len / 2, hw = wid / 2, s = Math.sin(p.yaw), c = Math.cos(p.yaw);
  const pts = [[-hw, -hl], [hw, -hl], [hw, hl], [-hw, hl]];
  const ring = [];
  for (const [lx, lz] of pts) ring.push(p.x + lx * c + lz * s, p.z - lx * s + lz * c);
  return ring;
}

// collision footprint of a tree trunk: small axis-aligned square around (x, z)
export function treeRing(t) {
  const h = TRUNK[t.k] || 0.45;
  return [t.x - h, t.z - h, t.x + h, t.z - h, t.x + h, t.z + h, t.x - h, t.z + h];
}
