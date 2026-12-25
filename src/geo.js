// Pure geometry + OpenStreetMap parsing helpers (no DOM, no three.js) so they can be unit-tested in Node.

/** Area of Cluj-Napoca city centre that the game covers. */
export const BBOX = { s: 46.7625, w: 23.577, n: 46.7775, e: 23.603 };
/** World origin: Piața Unirii. */
export const ORIGIN = { lat: 46.7694, lon: 23.5899 };

const M_PER_DEG_LAT = 110540;
const M_PER_DEG_LON = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);

/** lat/lon -> local metres [x (east), z (south)]. */
export function project(lat, lon) {
  return [(lon - ORIGIN.lon) * M_PER_DEG_LON, -(lat - ORIGIN.lat) * M_PER_DEG_LAT];
}

/** Inverse of project(). */
export function unproject(x, z) {
  return [ORIGIN.lat - z / M_PER_DEG_LAT, ORIGIN.lon + x / M_PER_DEG_LON];
}

export function worldBounds(margin = 0) {
  const [minX, maxZ] = project(BBOX.s, BBOX.w);
  const [maxX, minZ] = project(BBOX.n, BBOX.e);
  return { minX: minX - margin, maxX: maxX + margin, minZ: minZ - margin, maxZ: maxZ + margin };
}

export function overpassQuery(b = BBOX) {
  return `[out:json][timeout:90][bbox:${b.s},${b.w},${b.n},${b.e}];
(
  way[highway];
  way[building];
  relation[building];
  way[leisure~"^(park|garden|playground|pitch)$"];
  relation[leisure~"^(park|garden)$"];
  way[landuse~"^(grass|forest|meadow|cemetery|village_green)$"];
  way[natural~"^(water|wood)$"];
  relation[natural=water];
  way[waterway~"^(river|stream|canal)$"];
  node[natural=tree];
  node[amenity][name];
  node[tourism][name];
  node[historic][name];
);
out geom;`;
}

/** Road widths in metres, by highway=* value. Anything not listed is ignored. */
export const ROAD_WIDTH = {
  motorway: 13, trunk: 13, primary: 12, secondary: 10, tertiary: 9,
  motorway_link: 7, trunk_link: 7, primary_link: 7, secondary_link: 7, tertiary_link: 7,
  residential: 7, unclassified: 7, living_street: 6, service: 4.5,
  pedestrian: 6, footway: 2.2, path: 2, cycleway: 2.2, steps: 2.2, track: 3,
};
const NOT_DRIVABLE = new Set(['pedestrian', 'footway', 'path', 'cycleway', 'steps', 'track']);
const WATERWAY_WIDTH = { river: 24, canal: 8, stream: 4 };
const GREEN_LEISURE = new Set(['park', 'garden', 'playground', 'pitch']);
const GREEN_LANDUSE = new Set(['grass', 'forest', 'meadow', 'cemetery', 'village_green']);

const near = (a, b) => Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;

/** Joins open way fragments (multipolygon outer members) into closed rings. Unclosable fragments are dropped. */
export function stitchRings(segments) {
  const pool = segments.filter((s) => s.length >= 2).map((s) => s.slice());
  const rings = [];
  while (pool.length) {
    let cur = pool.pop();
    let grew = true;
    while (!near(cur[0], cur[cur.length - 1]) && grew) {
      grew = false;
      const end = cur[cur.length - 1];
      for (let i = 0; i < pool.length; i++) {
        const s = pool[i];
        if (near(s[0], end)) cur = cur.concat(s.slice(1));
        else if (near(s[s.length - 1], end)) cur = cur.concat(s.slice(0, -1).reverse());
        else continue;
        pool.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (cur.length >= 4 && near(cur[0], cur[cur.length - 1])) rings.push(cur.slice(0, -1));
  }
  return rings;
}

/** Building height in metres from OSM tags, with a stable per-building fallback. */
export function buildingHeight(tags, id = 0) {
  const h = parseFloat(tags.height);
  if (h > 0) return Math.min(h, 120);
  const levels = parseFloat(tags['building:levels']);
  if (levels > 0) return Math.min(levels * 3.2 + 1, 120);
  if (/^(church|cathedral|chapel)$/.test(tags.building)) return 22;
  if (/^(garage|garages|shed|roof|hut|kiosk)$/.test(tags.building)) return 3;
  return (2 + (Math.abs(id) % 3)) * 3.2;
}

function ringOf(pts) {
  const r = near(pts[0], pts[pts.length - 1]) ? pts.slice(0, -1) : pts;
  return r.length >= 3 ? r : null;
}

/** Overpass JSON (out geom) -> game-ready feature lists in local metres. */
export function parseOSM(json) {
  const out = { roads: [], plazas: [], buildings: [], greens: [], waters: [], rivers: [], trees: [], pois: [] };
  for (const el of json.elements || []) {
    const t = el.tags || {};
    if (el.type === 'node') {
      const [x, z] = project(el.lat, el.lon);
      if (t.natural === 'tree') out.trees.push([x, z]);
      else if (t.name) out.pois.push({ name: t.name, x, z });
      continue;
    }
    if (el.type === 'relation') {
      const outers = (el.members || [])
        .filter((m) => m.type === 'way' && m.role !== 'inner' && m.geometry)
        .map((m) => m.geometry.filter(Boolean).map((g) => project(g.lat, g.lon)));
      const target = t.building ? 'buildings' : t.natural === 'water' ? 'waters' : t.leisure ? 'greens' : null;
      if (!target) continue;
      for (const pts of stitchRings(outers)) {
        out[target].push(target === 'buildings' ? { pts, h: buildingHeight(t, el.id), name: t.name } : { pts });
      }
      continue;
    }
    if (el.type !== 'way' || !el.geometry) continue;
    const pts = el.geometry.filter(Boolean).map((g) => project(g.lat, g.lon));
    if (pts.length < 2) continue;
    const closed = pts.length >= 4 && near(pts[0], pts[pts.length - 1]);

    if (t.building) {
      const ring = closed && ringOf(pts);
      if (ring) out.buildings.push({ pts: ring, h: buildingHeight(t, el.id), name: t.name });
    } else if (t.highway) {
      const width = ROAD_WIDTH[t.highway];
      if (!width) continue;
      if (closed && t.area === 'yes') {
        out.plazas.push({ pts: ringOf(pts) });
        continue;
      }
      const drivable = !NOT_DRIVABLE.has(t.highway) && t.access !== 'private' && t.access !== 'no';
      const reversed = t.oneway === '-1';
      const nodes = el.nodes && el.nodes.length === pts.length ? el.nodes.slice() : null;
      if (reversed) {
        pts.reverse();
        if (nodes) nodes.reverse();
      }
      out.roads.push({
        pts, nodes, kind: t.highway, name: t.name || '', width, drivable,
        oneway: t.oneway === 'yes' || reversed || t.junction === 'roundabout',
      });
    } else if (t.waterway) {
      const width = WATERWAY_WIDTH[t.waterway];
      if (width) out.rivers.push({ pts, width, name: t.name || '' });
    } else if (closed && t.natural === 'water') {
      out.waters.push({ pts: ringOf(pts) });
    } else if (closed && (t.natural === 'wood' || GREEN_LEISURE.has(t.leisure) || GREEN_LANDUSE.has(t.landuse))) {
      out.greens.push({ pts: ringOf(pts), name: t.name || '' });
    }
  }
  return out;
}

export function pointInPoly(x, z, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i];
    const [xj, zj] = pts[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function distToSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2)) : 0;
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

const EMPTY = [];
/** Uniform spatial hash for fast "what is around this point" lookups. */
export class Grid {
  constructor(cell = 32) {
    this.cell = cell;
    this.map = new Map();
  }
  insert(minX, minZ, maxX, maxZ, value) {
    const c = this.cell;
    for (let i = Math.floor(minX / c); i <= Math.floor(maxX / c); i++) {
      for (let j = Math.floor(minZ / c); j <= Math.floor(maxZ / c); j++) {
        const k = i + ',' + j;
        const list = this.map.get(k);
        if (list) list.push(value);
        else this.map.set(k, [value]);
      }
    }
  }
  insertPoly(pts, value) {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const [x, z] of pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    this.insert(minX, minZ, maxX, maxZ, value);
  }
  query(x, z) {
    return this.map.get(Math.floor(x / this.cell) + ',' + Math.floor(z / this.cell)) || EMPTY;
  }
}

/** Directed driving graph keyed by OSM node id: id -> { x, z, out: [ids] }. */
export function buildGraph(roads) {
  const graph = new Map();
  const node = (id, p) => {
    let n = graph.get(id);
    if (!n) graph.set(id, (n = { id, x: p[0], z: p[1], out: [] }));
    return n;
  };
  for (const r of roads) {
    if (!r.drivable || !r.nodes) continue;
    for (let i = 0; i < r.pts.length - 1; i++) {
      const a = node(r.nodes[i], r.pts[i]);
      const b = node(r.nodes[i + 1], r.pts[i + 1]);
      if (a === b) continue;
      if (!a.out.includes(b.id)) a.out.push(b.id);
      if (!r.oneway && !b.out.includes(a.id)) b.out.push(a.id);
    }
  }
  return graph;
}
