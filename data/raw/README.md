# Raw OSM PBF Input

Place one or more Dhaka `.osm.pbf` extracts from https://extract.bbbike.org/ (e.g. `Dhaka.osm.pbf`, or north/central/south parts) in this folder (`data/raw/*.osm.pbf`), then run:

```bash
npm run build:places
```

If multiple `.osm.pbf` files are present, `scripts/build-places-pbf.mjs` merges and deduplicates them (using `osmium merge` + `osmium tags-filter` if `osmium` is installed, or the built-in pure-Node PBF reader otherwise) and outputs 500 m tiled JSON cells under `client/public/places/{z}/{x}/{y}.json`.
