"""Dhaka OSM PBF -> game chunks.

Usage: python3 -I build_chunks.py <input.osm.pbf> <out_dir>

Local coordinate system: metres, x = east, y = north, origin at (LON0, LAT0).
Chunks are CHUNK x CHUNK metres. Chunks are grouped into packs of PACK x PACK
chunks so the game fetches fewer files.

Per chunk (all coordinates are integers in decimetres, relative to the chunk's
south-west corner):
  b: buildings  [height_dm, type, outer_ring_flat, [hole_ring_flat, ...]]
  g: ground     [kind, outer_ring_flat, [hole_ring_flat, ...]]
  r: roads      [class, width_dm, elevated_dm, line_flat]
  l: rail       [kind, line_flat]          kind 0 = rail, 1 = metro
  n: labels     [name_en, name_bn, x, y]   named landmarks (buildings) in chunk
"""
import sys, os, json, math, collections, hashlib
import numpy as np
import osmium
import shapely
from shapely import wkb
from shapely.geometry import box, LineString, Polygon, MultiPolygon, GeometryCollection

SRC, OUT = sys.argv[1], sys.argv[2]
LON0, LAT0, LON1, LAT1 = 90.33, 23.70, 90.47, 23.88
LATC = (LAT0 + LAT1) / 2
KX = 111320 * math.cos(math.radians(LATC))
KY = 110574.0
CHUNK = 500
PACK = 4
W = (LON1 - LON0) * KX
H = (LAT1 - LAT0) * KY
NCX, NCY = math.ceil(W / CHUNK), math.ceil(H / CHUNK)


def proj(g):
    return shapely.transform(g, lambda c: np.column_stack(((c[:, 0] - LON0) * KX, (c[:, 1] - LAT0) * KY)))


ROAD_W = {  # metres, class code
    'motorway': (22, 0), 'trunk': (20, 1), 'primary': (16, 2), 'secondary': (12, 3), 'tertiary': (9, 4),
    'motorway_link': (8, 0), 'trunk_link': (8, 1), 'primary_link': (7, 2), 'secondary_link': (7, 3),
    'tertiary_link': (6, 4), 'unclassified': (6, 5), 'residential': (5, 5), 'living_street': (4, 5),
    'service': (4, 6), 'pedestrian': (5, 7), 'track': (3, 6), 'footway': (2, 7), 'path': (2, 7),
    'steps': (2, 7), 'cycleway': (2, 7),
}
BTYPE = {'house': 1, 'detached': 1, 'semidetached_house': 1, 'residential': 2, 'apartments': 2, 'dormitory': 2,
         'commercial': 3, 'retail': 3, 'office': 3, 'hotel': 3, 'supermarket': 3,
         'school': 4, 'university': 4, 'college': 4, 'kindergarten': 4,
         'mosque': 5, 'temple': 5, 'church': 5, 'religious': 5,
         'industrial': 6, 'shed': 6, 'warehouse': 6, 'garage': 6, 'garages': 6, 'roof': 6, 'hut': 6,
         'hospital': 7, 'construction': 8, 'stadium': 9, 'government': 3, 'public': 3, 'civic': 3}
# ground kinds: 0 water, 1 park/grass, 2 pitch/sports, 3 wood/trees, 4 wetland, 5 sand/bare, 6 plaza/paved
GREEN = {('leisure', 'park'): 1, ('leisure', 'garden'): 1, ('landuse', 'grass'): 1, ('landuse', 'recreation_ground'): 1,
         ('landuse', 'village_green'): 1, ('natural', 'grassland'): 1, ('landuse', 'meadow'): 1, ('landuse', 'cemetery'): 1,
         ('leisure', 'golf_course'): 1, ('landuse', 'farmland'): 1,
         ('leisure', 'pitch'): 2, ('leisure', 'playground'): 2, ('leisure', 'sports_centre'): 2, ('leisure', 'stadium'): 2,
         ('landuse', 'forest'): 3, ('natural', 'wood'): 3, ('natural', 'scrub'): 3, ('landuse', 'orchard'): 3,
         ('natural', 'wetland'): 4, ('natural', 'sand'): 5, ('natural', 'bare_rock'): 5, ('landuse', 'brownfield'): 5,
         ('amenity', 'parking'): 6, ('place', 'square'): 6, ('highway', 'pedestrian'): 6}


def ground_kind(t):
    if t.get('natural') == 'water' or t.get('waterway') == 'riverbank' or t.get('landuse') in ('reservoir', 'basin'):
        return 0
    for k, v in t.items():
        if (k, v) in GREEN:
            return GREEN[(k, v)]
    return None


def parse_float(s):
    try:
        return float(str(s).replace('m', '').replace(',', '.').strip().split(';')[0])
    except Exception:
        return None


class Handler(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.f = osmium.geom.WKBFactory()
        self.buildings, self.ground, self.roads, self.rail, self.places = [], [], [], [], []

    def area(self, a):
        t = dict(a.tags)
        isb = 'building' in t and t.get('building') != 'no'
        gk = None if isb else ground_kind(t)
        if not isb and gk is None:
            return
        try:
            g = proj(wkb.loads(self.f.create_multipolygon(a), hex=True))
        except Exception:
            return
        if not g.is_valid:
            g = g.buffer(0)
        if isb:
            self.buildings.append((t, g))
        else:
            self.ground.append((gk, g))

    def way(self, w):
        t = w.tags
        hw, rw, ae = t.get('highway'), t.get('railway'), t.get('aeroway')
        if not (hw in ROAD_W or rw in ('rail', 'subway', 'light_rail') or ae in ('runway', 'taxiway')):
            return
        if t.get('area') == 'yes' or t.get('tunnel') in ('yes', 'building_passage') or t.get('railway') == 'abandoned':
            return
        try:
            line = proj(LineString([(n.lon, n.lat) for n in w.nodes]))
        except Exception:
            return
        if rw:
            if t.get('tunnel'):
                return
            self.rail.append((1 if rw in ('subway', 'light_rail') else 0, line, t.get('bridge') is not None))
            return
        if ae:
            self.roads.append((8, 45 if ae == 'runway' else 20, 0, line))
            return
        wdt, cls = ROAD_W[hw]
        lanes = parse_float(t.get('lanes'))
        if lanes and hw not in ('footway', 'path', 'steps'):
            wdt = max(wdt * 0.6, min(lanes * 3.4 + 1, 26))
        width = parse_float(t.get('width'))
        if width and 1 < width < 40:
            wdt = width
        elev = 0
        if t.get('bridge') and t.get('bridge') != 'no':
            layer = parse_float(t.get('layer')) or 1
            elev = max(1, int(layer)) * 6 if layer > 0 else 0
        self.roads.append((cls, wdt, elev, line))

    def node(self, n):
        t = n.tags
        if t.get('place') in ('suburb', 'neighbourhood', 'quarter') and 'name' in t:
            x, y = (n.location.lon - LON0) * KX, (n.location.lat - LAT0) * KY
            self.places.append((t.get('place'), t.get('name:en', t.get('name')), t.get('name'), x, y))


print('reading PBF...')
h = Handler()
h.apply_file(SRC, locations=True)
print(f'buildings {len(h.buildings)} ground {len(h.ground)} roads {len(h.roads)} rail {len(h.rail)} places {len(h.places)}')

# ---------- building heights ----------
# 1) known floor counts -> 250 m grid median (for footprints of a typical size)
LV = 3.2
known = collections.defaultdict(list)
infos = []
for t, g in h.buildings:
    c = g.representative_point()
    area = g.area
    lv = parse_float(t.get('building:levels'))
    ht = parse_float(t.get('height'))
    infos.append((c.x, c.y, area, lv, ht))
    if lv and 0 < lv < 60 and 40 < area < 600:
        known[(int(c.x // 250), int(c.y // 250))].append(lv)


def local_median(cx, cy):
    vals = []
    for r in (0, 1):
        vals = []
        for dx in range(-r, r + 1):
            for dy in range(-r, r + 1):
                vals += known.get((cx + dx, cy + dy), [])
        if len(vals) >= 5:
            return float(np.median(vals))
    return None


def hrand(i, n):
    return int(hashlib.md5(str(i).encode()).hexdigest()[:6], 16) % n


def estimate(i, t, x, y, area, lv, ht):
    if ht and 2 < ht < 300:
        return ht
    if lv and 0 < lv < 80:
        return lv * LV + 0.8
    b = t.get('building')
    typ = BTYPE.get(b, 0)
    if b in ('shed', 'hut', 'roof', 'garage', 'garages', 'kiosk'):
        return 3.2
    if b == 'construction':
        return 2 * LV + hrand(i, 3) * LV
    if typ == 5:
        return 9 + hrand(i, 3) * 2
    if typ == 6:
        return 7 + hrand(i, 3) * 2
    if typ == 9:
        return 25
    if area < 25:
        base = 1
    elif area < 45:
        base = 2 + hrand(i, 2)
    else:
        m = local_median(int(x // 250), int(y // 250))
        if m is None:
            m = 5 if area < 400 else 4
        base = m
        if area > 1500:
            base = min(base, 4)
    lvls = max(1, round(base + (hrand(i, 5) - 2) * 0.6))
    return lvls * LV + 0.8


# ---------- chunk containers ----------
chunks = collections.defaultdict(lambda: {'b': [], 'g': [], 'r': [], 'l': [], 'n': []})


def q(v):
    return int(round(v * 10))


def ring_flat(coords, ox, oy):
    pts = list(coords)[:-1]
    out = []
    for x, y in pts:
        out += [q(x - ox), q(y - oy)]
    return out


def polys_of(g):
    if isinstance(g, Polygon):
        return [g]
    if isinstance(g, (MultiPolygon, GeometryCollection)):
        return [p for p in g.geoms if isinstance(p, Polygon)]
    return []


def lines_of(g):
    if isinstance(g, LineString):
        return [g]
    if hasattr(g, 'geoms'):
        return [x for x in g.geoms if isinstance(x, LineString)]
    return []


def in_range(cx, cy):
    return 0 <= cx < NCX and 0 <= cy < NCY


print('buildings -> chunks')
for i, ((t, g), (x, y, area, lv, ht)) in enumerate(zip(h.buildings, infos)):
    cx, cy = int(x // CHUNK), int(y // CHUNK)
    if not in_range(cx, cy):
        continue
    hgt = estimate(i, t, x, y, area, lv, ht)
    g = g.simplify(0.25)
    ox, oy = cx * CHUNK, cy * CHUNK
    typ = BTYPE.get(t.get('building'), 0)
    for p in polys_of(g):
        if p.area < 4:
            continue
        p = shapely.geometry.polygon.orient(p, 1.0)
        rec = [q(hgt), typ, ring_flat(p.exterior.coords, ox, oy)]
        holes = [ring_flat(r.coords, ox, oy) for r in p.interiors if Polygon(r).area > 4]
        if holes:
            rec.append(holes)
        chunks[(cx, cy)]['b'].append(rec)
    nm = t.get('name:en') or t.get('name')
    if nm and area > 150:
        chunks[(cx, cy)]['n'].append([t.get('name:en', ''), t.get('name', ''), q(x - ox), q(y - oy)])


def cells_for(bounds):
    x0, y0, x1, y1 = bounds
    for cx in range(max(0, int(x0 // CHUNK)), min(NCX - 1, int(x1 // CHUNK)) + 1):
        for cy in range(max(0, int(y0 // CHUNK)), min(NCY - 1, int(y1 // CHUNK)) + 1):
            yield cx, cy


print('ground -> chunks')
for kind, g in h.ground:
    g = g.simplify(0.5)
    for cx, cy in cells_for(g.bounds):
        ox, oy = cx * CHUNK, cy * CHUNK
        try:
            part = g.intersection(box(ox, oy, ox + CHUNK, oy + CHUNK))
        except Exception:
            continue
        for p in polys_of(part):
            if p.area < 3:
                continue
            p = shapely.geometry.polygon.orient(p, 1.0)
            rec = [kind, ring_flat(p.exterior.coords, ox, oy)]
            holes = [ring_flat(r.coords, ox, oy) for r in p.interiors]
            if holes:
                rec.append(holes)
            chunks[(cx, cy)]['g'].append(rec)

print('roads -> chunks')
for cls, wdt, elev, line in h.roads:
    line = line.simplify(0.3)
    for cx, cy in cells_for(line.bounds):
        ox, oy = cx * CHUNK, cy * CHUNK
        part = line.intersection(box(ox, oy, ox + CHUNK, oy + CHUNK))
        for ln in lines_of(part):
            flat = []
            for x, y in ln.coords:
                flat += [q(x - ox), q(y - oy)]
            if len(flat) >= 4:
                chunks[(cx, cy)]['r'].append([cls, q(wdt), q(elev), flat])

for kind, line, br in h.rail:
    for cx, cy in cells_for(line.bounds):
        ox, oy = cx * CHUNK, cy * CHUNK
        part = line.intersection(box(ox, oy, ox + CHUNK, oy + CHUNK))
        for ln in lines_of(part):
            flat = []
            for x, y in ln.coords:
                flat += [q(x - ox), q(y - oy)]
            if len(flat) >= 4:
                chunks[(cx, cy)]['l'].append([kind, 1 if (kind == 1 and br) else 0, flat])

# ---------- write packs ----------
os.makedirs(os.path.join(OUT, 'packs'), exist_ok=True)
packs = collections.defaultdict(dict)
for (cx, cy), c in chunks.items():
    packs[(cx // PACK, cy // PACK)][f'{cx}_{cy}'] = {k: v for k, v in c.items() if v}
total = 0
for (px, py), d in packs.items():
    s = json.dumps(d, separators=(',', ':'), ensure_ascii=False)
    total += len(s)
    with open(os.path.join(OUT, 'packs', f'p_{px}_{py}.json'), 'w') as f:
        f.write(s)
print(f'packs {len(packs)} chunks {len(chunks)} total {total/1e6:.1f} MB')

# ---------- overview (minimap / full map), metres ----------
ov = {'w': round(W), 'h': round(H), 'chunk': CHUNK, 'pack': PACK, 'ncx': NCX, 'ncy': NCY,
      'origin': [LON0, LAT0], 'kx': KX, 'ky': KY, 'roads': [], 'water': [], 'rail': [], 'places': [], 'green': []}
for cls, wdt, elev, line in h.roads:
    if cls <= 4 or cls == 8:
        ln = line.simplify(4)
        ov['roads'].append([cls, [round(v) for xy in ln.coords for v in xy]])
for kind, g in h.ground:
    if kind in (0, 1, 2, 3) and g.area > (1500 if kind == 0 else 6000):
        for p in polys_of(g.simplify(6)):
            if len(p.exterior.coords) >= 4:
                ov['water' if kind == 0 else 'green'].append([round(v) for xy in list(p.exterior.coords)[:-1] for v in xy])
for kind, line, br in h.rail:
    ov['rail'].append([kind, [round(v) for xy in line.simplify(4).coords for v in xy]])
for pl, en, bn, x, y in h.places:
    if 0 <= x <= W and 0 <= y <= H:
        ov['places'].append([{'suburb': 0, 'quarter': 1, 'neighbourhood': 2}[pl], en, bn, round(x), round(y)])
s = json.dumps(ov, separators=(',', ':'), ensure_ascii=False)
open(os.path.join(OUT, 'overview.json'), 'w').write(s)
print(f'overview {len(s)/1e6:.1f} MB')
