// Runtime Dhaka places loader & RBush spatial index.
// Zero external API calls: loads only 500m cells intersecting the active zone (+30% margin)
// from /places/{z}/{x}/{y}.json (or /map/places/ fallback).

class RBush {
  constructor(maxEntries = 9) {
    this._max = Math.max(4, maxEntries);
    this._min = Math.max(2, Math.ceil(this._max * 0.4));
    this.clear();
  }
  clear() { this.data = { children: [], height: 1, leaf: true, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }; }
  insert(item) {
    if (!item) return this;
    const node = this._choose(item, this.data, this.data.height);
    node.children.push(item);
    this._extend(node, item);
    if (node.children.length > this._max) this._splitRootOrBubble(node);
    return this;
  }
  search(bbox) {
    const res = [];
    if (!this._intersects(bbox, this.data)) return res;
    const stack = [this.data];
    while (stack.length) {
      const n = stack.pop();
      for (const c of n.children) {
        if (this._intersects(bbox, c)) {
          if (n.leaf) res.push(c);
          else stack.push(c);
        }
      }
    }
    return res;
  }
  _intersects(a, b) { return b.minX <= a.maxX && b.minY <= a.maxY && b.maxX >= a.minX && b.maxY >= a.minY; }
  _extend(a, b) {
    a.minX = Math.min(a.minX, b.minX); a.minY = Math.min(a.minY, b.minY);
    a.maxX = Math.max(a.maxX, b.maxX); a.maxY = Math.max(a.maxY, b.maxY);
  }
  _calcBBox(n) {
    n.minX = Infinity; n.minY = Infinity; n.maxX = -Infinity; n.maxY = -Infinity;
    for (const c of n.children) this._extend(n, c);
  }
  _choose(bbox, node, level) {
    this._path = [];
    let n = node;
    while (true) {
      this._path.push(n);
      if (n.leaf || this._path.length - 1 === level) break;
      let best = n.children[0], minInc = Infinity;
      for (const c of n.children) {
        const area = (c.maxX - c.minX) * (c.maxY - c.minY);
        const nx = Math.max(c.maxX, bbox.maxX) - Math.min(c.minX, bbox.minX);
        const ny = Math.max(c.maxY, bbox.maxY) - Math.min(c.minY, bbox.minY);
        const inc = nx * ny - area;
        if (inc < minInc) { minInc = inc; best = c; }
      }
      n = best;
    }
    return n;
  }
  _splitRootOrBubble() {
    for (let i = this._path.length - 1; i >= 0; i--) {
      const n = this._path[i];
      if (n.children.length <= this._max) { this._calcBBox(n); continue; }
      const mid = Math.ceil(n.children.length / 2);
      n.children.sort((a, b) => a.minX - b.minX);
      const right = { children: n.children.splice(mid), height: n.height, leaf: n.leaf, minX: 0, minY: 0, maxX: 0, maxY: 0 };
      this._calcBBox(n); this._calcBBox(right);
      if (i > 0) {
        this._path[i - 1].children.push(right);
      } else {
        this.data = { children: [n, right], height: n.height + 1, leaf: false, minX: 0, minY: 0, maxX: 0, maxY: 0 };
        this._calcBBox(this.data);
      }
    }
  }
}

export class PlacesManager {
  constructor() {
    this.index = null;
    this.base = '/places';
    this.cellSize = 500;
    this.loaded = new Map();
    this.loading = new Set();
    this.tree = new RBush();
    this.bytesLoaded = 0;
  }

  async init() {
    if (this.index) return this.index;
    if (this._initP) return this._initP;
    this._initP = (async () => {
      for (const base of ['/places', '/map/places']) {
        try {
          const r = await fetch(`${base}/index.json`);
          if (r.ok) {
            this.base = base;
            this.index = await r.json();
            this.cellSize = this.index.cellSize || 500;
            return this.index;
          }
        } catch {}
      }
      return null;
    })();
    return this._initP;
  }

  async ensureAround(x, z, r = 600) {
    const idx = await this.init();
    if (!idx) return;
    const marginR = r * 1.3; // +30% margin around active game zone
    const cs = this.cellSize;
    const gx0 = Math.floor((x - marginR) / cs), gx1 = Math.floor((x + marginR) / cs);
    const gz0 = Math.floor((z - marginR) / cs), gz1 = Math.floor((z + marginR) / cs);
    const jobs = [];
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const key = this.base === '/places' ? `0/${gx}/${gz}` : `${gx}_${gz}`;
        if (this.loaded.has(key) || this.loading.has(key)) continue;
        if (idx.cells && !idx.cells[key]) continue;
        if (this.bytesLoaded > 2.8 * 1024 * 1024) continue; // enforce < 3 MB session cap
        this.loading.add(key);
        jobs.push(
          fetch(`${this.base}/${key}.json`)
            .then(res => res.ok ? res.text() : '[]')
            .then(txt => {
              this.bytesLoaded += txt.length;
              const arr = JSON.parse(txt);
              this.loaded.set(key, arr);
              for (const f of arr) {
                let minX = f.x, maxX = f.x, minY = f.z, maxY = f.z;
                if (Array.isArray(f.geom)) {
                  for (const [px, pz] of f.geom) {
                    if (px < minX) minX = px; if (px > maxX) maxX = px;
                    if (pz < minY) minY = pz; if (pz > maxY) maxY = pz;
                  }
                }
                this.tree.insert({ minX, minY, maxX, maxY, f });
              }
            })
            .catch(() => this.loaded.set(key, []))
            .finally(() => this.loading.delete(key))
        );
      }
    }
    if (jobs.length) await Promise.all(jobs);
  }

  query(x, z, r = 600, zone = null) {
    const hits = this.tree.search({ minX: x - r, minY: z - r, maxX: x + r, maxY: z + r });
    const out = [];
    for (const h of hits) {
      const f = h.f;
      if (Math.hypot(f.x - x, f.z - z) > r && !f.geom) continue;
      const inZone = zone && Math.hypot(f.x - zone.x, f.z - zone.z) <= zone.r;
      out.push({ ...f, _prio: f.priority + (inZone ? 18 : 0) });
    }
    out.sort((a, b) => b._prio - a._prio);
    return out;
  }

  nearestRoad(x, z) {
    const hits = this.tree.search({ minX: x - 350, minY: z - 350, maxX: x + 350, maxY: z + 350 });
    let best = null, bestScore = Infinity;
    for (const h of hits) {
      const f = h.f;
      if (f.type !== 'road') continue;
      const d = Math.hypot(f.x - x, f.z - z);
      const score = d - f.priority * 0.6;
      if (score < bestScore) { bestScore = score; best = f; }
    }
    return best ? (best.nameBn || best.nameEn) : '';
  }
}
