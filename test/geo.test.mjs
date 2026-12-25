import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ORIGIN, project, unproject, parseOSM, stitchRings, buildingHeight, pointInPoly, distToSeg, Grid, buildGraph,
  overpassQuery, worldBounds,
} from '../src/geo.js';

const fixture = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url)));

test('project puts Piața Unirii at the origin, east = +x, north = -z', () => {
  assert.deepEqual(project(ORIGIN.lat, ORIGIN.lon), [0, -0]);
  assert.ok(project(ORIGIN.lat, ORIGIN.lon + 0.01)[0] > 700);
  assert.ok(project(ORIGIN.lat + 0.01, ORIGIN.lon)[1] < -1000);
});

test('unproject is the inverse of project', () => {
  const [lat, lon] = unproject(...project(46.77, 23.6));
  assert.ok(Math.abs(lat - 46.77) < 1e-9 && Math.abs(lon - 23.6) < 1e-9);
});

test('world bounds cover roughly 2 km x 1.7 km', () => {
  const b = worldBounds();
  assert.ok(b.maxX - b.minX > 1800 && b.maxX - b.minX < 2200);
  assert.ok(b.maxZ - b.minZ > 1500 && b.maxZ - b.minZ < 1800);
});

test('overpass query asks for roads, buildings, parks, water and trees inside the bbox', () => {
  const q = overpassQuery();
  for (const s of ['way[highway]', 'way[building]', 'park', 'natural=water', 'node[natural=tree]', '46.7625,23.577']) {
    assert.ok(q.includes(s), s);
  }
});

test('parseOSM classifies every feature type', () => {
  const d = parseOSM(fixture);
  assert.equal(d.roads.length, 14);
  assert.equal(d.buildings.length, 68);
  assert.equal(d.greens.length, 1);
  assert.equal(d.plazas.length, 1);
  assert.equal(d.waters.length, 1);
  assert.equal(d.rivers.length, 1);
  assert.equal(d.trees.length, 12);
  assert.equal(d.pois.length, 3);
  assert.equal(d.buildings[0].pts.length, 4, 'closing point removed');
  assert.equal(d.rivers[0].width, 24);
  const primary = d.roads.find((r) => r.kind === 'primary');
  assert.ok(primary.drivable && primary.width === 12 && primary.name);
});

test('parseOSM handles multipolygon relations and reversed one-ways', () => {
  const g = (pts) => pts.map(([x, z]) => { const [lat, lon] = unproject(x, z); return { lat, lon }; });
  const d = parseOSM({ elements: [
    { type: 'relation', id: 5, tags: { building: 'yes', height: '10' }, members: [
      { type: 'way', role: 'outer', geometry: g([[0, 0], [10, 0], [10, 10]]) },
      { type: 'way', role: 'outer', geometry: g([[0, 0], [0, 10], [10, 10]]) },
      { type: 'way', role: 'inner', geometry: g([[2, 2], [4, 2], [4, 4], [2, 2]]) },
    ] },
    { type: 'way', id: 6, nodes: [1, 2], tags: { highway: 'residential', oneway: '-1' }, geometry: g([[0, 0], [50, 0]]) },
    { type: 'way', id: 7, nodes: [3, 4], tags: { highway: 'proposed' }, geometry: g([[0, 0], [50, 0]]) },
  ] });
  assert.equal(d.buildings.length, 1);
  assert.equal(d.buildings[0].pts.length, 4);
  assert.equal(d.buildings[0].h, 10);
  assert.equal(d.roads.length, 1);
  assert.deepEqual(d.roads[0].nodes, [2, 1]);
  assert.ok(d.roads[0].oneway);
});

test('stitchRings joins fragments in any direction and drops open ones', () => {
  const rings = stitchRings([[[0, 0], [1, 0]], [[1, 1], [1, 0]], [[1, 1], [0, 1], [0, 0]], [[5, 5], [6, 6]]]);
  assert.equal(rings.length, 1);
  assert.equal(rings[0].length, 4);
});

test('buildingHeight prefers height, then levels, then a stable fallback', () => {
  assert.equal(buildingHeight({ height: '18 m' }), 18);
  assert.equal(buildingHeight({ 'building:levels': '4' }), 13.8);
  assert.equal(buildingHeight({ building: 'church' }), 22);
  assert.equal(buildingHeight({ building: 'yes' }, 7), buildingHeight({ building: 'yes' }, 7));
});

test('pointInPoly and distToSeg', () => {
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.ok(pointInPoly(5, 5, sq));
  assert.ok(!pointInPoly(15, 5, sq));
  assert.equal(distToSeg(5, 3, 0, 0, 10, 0), 3);
  assert.equal(distToSeg(-4, 0, 0, 0, 10, 0), 4);
});

test('Grid returns only values whose bbox touches the cell', () => {
  const g = new Grid(10);
  g.insertPoly([[1, 1], [25, 1], [25, 5]], 'a');
  assert.deepEqual(g.query(22, 3), ['a']);
  assert.deepEqual(g.query(22, 30), []);
});

test('buildGraph connects crossings and respects one-way streets', () => {
  const d = parseOSM(fixture);
  const graph = buildGraph(d.roads);
  assert.equal(graph.size, 49);
  const centre = [...graph.values()].find((n) => n.x === 0 && n.z === 0);
  assert.equal(centre.out.length, 4);
  const oneWay = d.roads.find((r) => r.oneway);
  const first = graph.get(oneWay.nodes[0]);
  const second = graph.get(oneWay.nodes[1]);
  assert.ok(first.out.includes(second.id));
  assert.ok(!second.out.includes(first.id));
});
