# Dhaka Places Pipeline Schema & OSM Tags

## Output File Layout
- `client/public/places/index.json`: `{ cellSize: 500, z: 0, origin: [lon0, lat0], kx, ky, total, cells: { "0/gx/gz": { bbox: [minX, minZ, maxX, maxZ], count, bytes } } }`
- `client/public/places/{z}/{x}/{y}.json` (plus `.json.gz`): array of normalized features sorted descending by `priority`.

## Feature Schema
```json
{
  "id": "osm:w12345",
  "nameBn": "মিরপুর রোড",
  "nameEn": "Mirpur Road",
  "type": "road",
  "subtype": "primary",
  "lat": 23.7521,
  "lon": 90.3765,
  "x": 4737,
  "z": 5761,
  "geom": [[4700, 5600], [4737, 5761], [4780, 5920]],
  "priority": 95,
  "transliterated": true
}
```
- `geom`: simplified `[x, z]` polyline (`Douglas-Peucker`, tolerance `3 m`) for merged road segments; `null` for point features.

## OSM Tags Filtered
- **Roads (`w/highway`)**: `motorway`, `trunk`, `primary`, `secondary`, `tertiary`, `unclassified`, `residential`, `living_street`, `service` (unnamed roads dropped from label layer and counted in coverage report).
- **Places (`n/place`)**: `suburb`, `neighbourhood`, `quarter`, `village`, `locality`.
- **Amenities (`nw/amenity`)**: `place_of_worship` + `religion=muslim` (`mosque`), `school`, `college`, `university`, `hospital`, `clinic`, `pharmacy`, `bank`, `atm`, `police`, `fire_station`, `marketplace`, `restaurant`, `cafe`, `fuel`, `bus_station`, `post_office`.
- **Others**: `shop=*`, `leisure=park|playground|stadium|pitch`, `railway=station|subway_entrance|halt`, `public_transport=stop_position|platform`, `man_made=bridge` / `bridge=yes`, `building=*` (named), `landuse=residential|commercial|industrial` (named).

## Attribution
`© OpenStreetMap contributors (via BBBike extract), ODbL`
