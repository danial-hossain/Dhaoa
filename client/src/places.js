// Runtime tiled places loader (500m grid cells) + label collision & nearest-road lookup.
const BASE = 'map/places/';

export class PlacesManager {
  constructor() {
    this.index = null;
    this.cells = new Map();
    this.loading = new Set();
    this.ready = fetch(BASE + 'index.json').then(r => r.ok ? r.json() : null).then(j => { this.index = j; return j; }).catch(() => null);
  }

  async ensureAround(x, z, r = 600) {
    if (!this.index) await this.ready;
    if (!this.index || !this.index.cells) return;
    const C = this.index.cell || 500;
    const x0 = Math.floor((x - r) / C), x1 = Math.floor((x + r) / C);
    const z0 = Math.floor((z - r) / C), z1 = Math.floor((z + r) / C);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const k = `${cx}_${cz}`;
      if (!this.index.cells[k] || this.cells.has(k) || this.loading.has(k)) continue;
      this.loading.add(k);
      fetch(`${BASE}${k}.json`).then(res => res.ok ? res.json() : []).then(arr => {
        this.cells.set(k, Array.isArray(arr) ? arr : []);
        this.loading.delete(k);
      }).catch(() => { this.loading.delete(k); });
    }
  }

  query(x, z, r = 600, zone = null) {
    const C = this.index?.cell || 500;
    const x0 = Math.floor((x - r) / C), x1 = Math.floor((x + r) / C);
    const z0 = Math.floor((z - r) / C), z1 = Math.floor((z + r) / C);
    const out = [];
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const arr = this.cells.get(`${cx}_${cz}`);
      if (!arr) continue;
      for (const f of arr) {
        if (Math.hypot(f.x - x, f.z - z) > r) continue;
        const inZone = zone && Math.hypot(f.x - zone.x, f.z - zone.z) <= zone.r;
        out.push({ ...f, _prio: (f.priority || 40) + (inZone ? 20 : 0) });
      }
    }
    out.sort((a, b) => b._prio - a._prio);
    return out;
  }

  nearestRoad(x, z) {
    const near = this.query(x, z, 300);
    let best = null, bd = Infinity;
    for (const f of near) {
      if (f.type !== 'road') continue;
      const d = Math.hypot(f.x - x, f.z - z);
      if (d < bd) { bd = d; best = f.nameBn || f.nameEn; }
    }
    return best;
  }
}
