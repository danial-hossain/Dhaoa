// Pure Node.js .osm.pbf reader (zero external/native dependencies).
// Implements the OpenStreetMap PBF wire format (BlobHeader + Blob + HeaderBlock + PrimitiveBlock).
import fs from 'node:fs';
import zlib from 'node:zlib';

function readVarint(buf, pos) {
  let res = 0n, shift = 0n;
  while (pos < buf.length) {
    const b = buf[pos++];
    res |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7n;
  }
  return [res, pos];
}

function unzigzag(n) {
  const v = (n >> 1n) ^ -(n & 1n);
  return Number(v);
}

function readPackedSint64(buf) {
  const out = [];
  let p = 0;
  while (p < buf.length) {
    const [v, np] = readVarint(buf, p);
    out.push(unzigzag(v));
    p = np;
  }
  return out;
}

function readPackedUint32(buf) {
  const out = [];
  let p = 0;
  while (p < buf.length) {
    const [v, np] = readVarint(buf, p);
    out.push(Number(v));
    p = np;
  }
  return out;
}

function iterFields(buf, fn) {
  let p = 0;
  while (p < buf.length) {
    const [tag, np] = readVarint(buf, p);
    p = np;
    const field = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (wire === 0) {
      const [val, vp] = readVarint(buf, p);
      p = vp;
      fn(field, wire, val);
    } else if (wire === 2) {
      const [len, lp] = readVarint(buf, p);
      const end = lp + Number(len);
      fn(field, wire, buf.subarray(lp, end));
      p = end;
    } else if (wire === 5) {
      fn(field, wire, buf.subarray(p, p + 4));
      p += 4;
    } else if (wire === 1) {
      fn(field, wire, buf.subarray(p, p + 8));
      p += 8;
    } else {
      throw new Error('Unsupported protobuf wire type: ' + wire);
    }
  }
}

function decodeBlobHeader(buf) {
  let type = '', datasize = 0;
  iterFields(buf, (f, _w, v) => {
    if (f === 1) type = v.toString('utf8');
    else if (f === 3) datasize = Number(v);
  });
  return { type, datasize };
}

function decodeBlob(buf) {
  let raw = null, zlibData = null;
  iterFields(buf, (f, _w, v) => {
    if (f === 1) raw = v;
    else if (f === 3) zlibData = v;
  });
  if (raw) return raw;
  if (zlibData) return zlib.inflateSync(zlibData);
  throw new Error('Unsupported OSM PBF Blob compression (only raw/zlib supported)');
}

function decodePrimitiveBlock(buf, { onNode, onWay }) {
  const strings = [];
  const groups = [];
  let granularity = 100, latOffset = 0, lonOffset = 0;

  iterFields(buf, (f, _w, v) => {
    if (f === 1) {
      iterFields(v, (sf, _sw, sv) => { if (sf === 1) strings.push(sv.toString('utf8')); });
    } else if (f === 2) {
      groups.push(v);
    } else if (f === 17) {
      granularity = Number(v);
    } else if (f === 19) {
      latOffset = Number(v);
    } else if (f === 20) {
      lonOffset = Number(v);
    }
  });

  const coord = (raw, off) => 1e-9 * (off + granularity * raw);

  for (const g of groups) {
    iterFields(g, (gf, _gw, gv) => {
      if (gf === 1 && onNode) {
        // single Node
        let id = 0, lat = 0, lon = 0;
        const keys = [], vals = [];
        iterFields(gv, (nf, _nw, nv) => {
          if (nf === 1) id = unzigzag(nv);
          else if (nf === 2) keys.push(...readPackedUint32(nv));
          else if (nf === 3) vals.push(...readPackedUint32(nv));
          else if (nf === 8) lat = coord(unzigzag(nv), latOffset);
          else if (nf === 9) lon = coord(unzigzag(nv), lonOffset);
        });
        const tags = {};
        for (let i = 0; i < keys.length; i++) tags[strings[keys[i]]] = strings[vals[i]];
        onNode(id, lat, lon, tags);
      } else if (gf === 2 && onNode) {
        // DenseNodes
        let ids = [], lats = [], lons = [], kvs = [];
        iterFields(gv, (df, _dw, dv) => {
          if (df === 1) ids = readPackedSint64(dv);
          else if (df === 8) lats = readPackedSint64(dv);
          else if (df === 9) lons = readPackedSint64(dv);
          else if (df === 10) kvs = readPackedUint32(dv);
        });
        let id = 0, latR = 0, lonR = 0, ki = 0;
        for (let i = 0; i < ids.length; i++) {
          id += ids[i];
          latR += lats[i];
          lonR += lons[i];
          const tags = {};
          while (ki < kvs.length) {
            const k = kvs[ki++];
            if (k === 0) break;
            const v = kvs[ki++];
            tags[strings[k]] = strings[v];
          }
          onNode(id, coord(latR, latOffset), coord(lonR, lonOffset), tags);
        }
      } else if (gf === 3 && onWay) {
        // Way
        let id = 0;
        const keys = [], vals = [];
        let refs = [];
        iterFields(gv, (wf, _ww, wv) => {
          if (wf === 1) id = Number(wv);
          else if (wf === 2) keys.push(...readPackedUint32(wv));
          else if (wf === 3) vals.push(...readPackedUint32(wv));
          else if (wf === 8) refs = readPackedSint64(wv);
        });
        const tags = {};
        for (let i = 0; i < keys.length; i++) tags[strings[keys[i]]] = strings[vals[i]];
        let ref = 0;
        const nodeRefs = refs.map(d => (ref += d));
        onWay(id, nodeRefs, tags);
      }
    });
  }
}

export function readOsmPbf(filePath, handlers) {
  const buf = fs.readFileSync(filePath);
  let pos = 0;
  while (pos + 4 <= buf.length) {
    const hdrLen = buf.readUInt32BE(pos);
    pos += 4;
    const hdr = decodeBlobHeader(buf.subarray(pos, pos + hdrLen));
    pos += hdrLen;
    const blob = decodeBlob(buf.subarray(pos, pos + hdr.datasize));
    pos += hdr.datasize;
    if (hdr.type === 'OSMData') {
      decodePrimitiveBlock(blob, handlers);
    }
  }
}
