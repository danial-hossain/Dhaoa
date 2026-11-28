// Street props for one map chunk: parked vehicles (cars, CNG auto-rickshaws, rickshaws, buses,
// trucks) and electric poles with sagging wires. Pure and deterministic: the browser (to draw
// them) and the server (for collision) call the same function on the same chunk data and get
// exactly the same props, so nobody can walk through a parked bus on either side.
//
// Coordinates are world metres (x east, z north). Chunk data is the pack format from
// tools/build_chunks.py: roads r = [class, width_dm, elevated_dm, flat line in dm].

export const PROP = { car: 0, cng: 1, rickshaw: 2, bus: 3, truck: 4, pole: 5 };
// length, width, height (metres)
export const DIMS = [[4.3, 1.8, 1.5], [2.7, 1.4, 1.75], [2.1, 1.05, 1.95], [10.5, 2.5, 3.2], [7.5, 2.4, 3.0], [0.3, 0.3, 9]];

function mulberry(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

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

// returns { props: [{t, x, z, yaw, c}], wires: [[x0,y0,z0,x1,y1,z1], ...] }
export function genProps(d, cx, cy, C) {
  const out = { props: [], wires: [] };
  if (!d || !d.r) return out;
  const ox = cx * C, oz = cy * C;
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
