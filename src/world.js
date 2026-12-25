// Turns parsed map features into a handful of merged three.js meshes (few draw calls, phone friendly).
import * as THREE from 'three';
import { pointInPoly } from './geo.js';

const COLORS = {
  sky: '#9fcbef', fog: '#bcd8ec', ground: '#a8a496', green: '#6c984b', water: '#4a82a6',
  asphalt: '#48484d', paving: '#c6bfae', plaza: '#d0c9b8', line: '#e6e6dc',
};
const WALLS = ['#e8dcc0', '#d9c9a3', '#e3d5d0', '#cfd4d6', '#e9e3d3', '#d8b98f', '#c9c2b4', '#ead9b0', '#bfc7c9'];
const ROOF_TILE = ['#a8553a', '#9a4a35', '#b0603f', '#8f4a3a'];
const ROOF_FLAT = ['#77787c', '#8a8a86', '#6d7075'];
const Y = { green: 0.04, water: 0.08, plaza: 0.12, paving: 0.14, asphalt: 0.18, line: 0.23 };

function unit(dx, dz) {
  const l = Math.hypot(dx, dz);
  return l ? [dx / l, dz / l] : [0, 0];
}

/** Appends a mitred strip of the given width following a polyline. */
function ribbon(pts, width, y, P, I) {
  const n = pts.length;
  const half = width / 2;
  const base = P.length / 3;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    let d1 = i > 0 ? unit(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : null;
    let d2 = i < n - 1 ? unit(pts[i + 1][0] - p[0], pts[i + 1][1] - p[1]) : null;
    d1 = d1 || d2;
    d2 = d2 || d1;
    const [tx, tz] = unit(d1[0] + d2[0], d1[1] + d2[1]);
    const k = half / Math.max(0.5, d1[0] * tx + d1[1] * tz);
    P.push(p[0] - tz * k, y, p[1] + tx * k, p[0] + tz * k, y, p[1] - tx * k);
    if (i < n - 1) {
      const o = base + i * 2;
      I.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
    }
  }
}

function triangulate(pts) {
  try {
    return THREE.ShapeUtils.triangulateShape(pts.map((p) => new THREE.Vector2(p[0], p[1])), []);
  } catch {
    return [];
  }
}

function fill(pts, y, P, I) {
  const base = P.length / 3;
  for (const p of pts) P.push(p[0], y, p[1]);
  for (const f of triangulate(pts)) I.push(base + f[0], base + f[1], base + f[2]);
}

function flatMesh(P, I, color) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setIndex(I);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
  m.matrixAutoUpdate = false;
  return m;
}

function windowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#dcdcdc';
  g.fillRect(0, 60, 64, 4);
  g.fillStyle = '#46586a';
  g.fillRect(19, 12, 26, 34);
  g.fillStyle = '#6d8196';
  g.fillRect(19, 12, 26, 9);
  g.strokeStyle = '#f4f4f4';
  g.lineWidth = 2;
  g.strokeRect(19, 12, 26, 34);
  g.beginPath();
  g.moveTo(32, 12);
  g.lineTo(32, 46);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function buildBuildings(buildings) {
  const WP = [], WU = [], WC = [], RP = [], RC = [], RI = [];
  const col = new THREE.Color();
  buildings.forEach((b, bi) => {
    const { pts, h } = b;
    col.set(WALLS[bi % WALLS.length]);
    let u = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const c = pts[(i + 1) % pts.length];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const u0 = u / 3.4, u1 = (u + len) / 3.4, v1 = h / 3.2;
      u += len;
      WP.push(a[0], 0, a[1], c[0], 0, c[1], c[0], h, c[1], a[0], 0, a[1], c[0], h, c[1], a[0], h, a[1]);
      WU.push(u0, 0, u1, 0, u1, v1, u0, 0, u1, v1, u0, v1);
      for (let k = 0; k < 6; k++) WC.push(col.r, col.g, col.b);
    }
    col.set(h < 17 ? ROOF_TILE[bi % ROOF_TILE.length] : ROOF_FLAT[bi % ROOF_FLAT.length]);
    const base = RP.length / 3;
    for (const p of pts) {
      RP.push(p[0], h, p[1]);
      RC.push(col.r, col.g, col.b);
    }
    for (const f of triangulate(pts)) RI.push(base + f[0], base + f[1], base + f[2]);
  });
  const wg = new THREE.BufferGeometry();
  wg.setAttribute('position', new THREE.Float32BufferAttribute(WP, 3));
  wg.setAttribute('uv', new THREE.Float32BufferAttribute(WU, 2));
  wg.setAttribute('color', new THREE.Float32BufferAttribute(WC, 3));
  wg.computeVertexNormals();
  const walls = new THREE.Mesh(wg, new THREE.MeshLambertMaterial({ map: windowTexture(), vertexColors: true, side: THREE.DoubleSide }));
  const rg = new THREE.BufferGeometry();
  rg.setAttribute('position', new THREE.Float32BufferAttribute(RP, 3));
  rg.setAttribute('color', new THREE.Float32BufferAttribute(RC, 3));
  rg.setIndex(RI);
  const roofs = new THREE.Mesh(rg, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  walls.matrixAutoUpdate = roofs.matrixAutoUpdate = false;
  return [walls, roofs];
}

function buildTrees(trees, greens, bounds, maxTrees) {
  const spots = trees.filter(([x, z]) => x > bounds.minX && x < bounds.maxX && z > bounds.minZ && z < bounds.maxZ);
  let seed = 1337;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (const g of greens) {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const [x, z] of g.pts) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const tries = Math.min(400, ((maxX - minX) * (maxZ - minZ)) / 160);
    for (let i = 0; i < tries && spots.length < maxTrees; i++) {
      const x = minX + rnd() * (maxX - minX);
      const z = minZ + rnd() * (maxZ - minZ);
      if (pointInPoly(x, z, g.pts)) spots.push([x, z]);
    }
  }
  const n = Math.min(spots.length, maxTrees);
  const trunk = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.22, 0.34, 3.2, 6).translate(0, 1.6, 0),
    new THREE.MeshLambertMaterial({ color: '#5b4632' }), n);
  const crown = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(2.6, 0).translate(0, 5, 0),
    new THREE.MeshLambertMaterial({ color: '#4f8a3c', flatShading: true }), n);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const tint = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const k = 0.75 + rnd() * 0.7;
    p.set(spots[i][0], 0, spots[i][1]);
    q.setFromAxisAngle(up, rnd() * 6.28);
    s.set(k, k, k);
    m.compose(p, q, s);
    trunk.setMatrixAt(i, m);
    crown.setMatrixAt(i, m);
    crown.setColorAt(i, tint.setHSL(0.27 + rnd() * 0.06, 0.42, 0.3 + rnd() * 0.1));
  }
  return [trunk, crown];
}

/** Builds the static city and adds it to the scene. */
export function buildWorld(scene, data, bounds, { mobile = false } = {}) {
  scene.background = new THREE.Color(COLORS.sky);
  scene.fog = new THREE.Fog(COLORS.fog, mobile ? 220 : 320, mobile ? 900 : 1500);
  scene.add(new THREE.HemisphereLight('#ffffff', '#8d8a7a', 1.5));
  const sun = new THREE.DirectionalLight('#fff3d6', 2.2);
  sun.position.set(-0.6, 1, 0.45);
  scene.add(sun);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: COLORS.ground }));
  scene.add(ground);

  const layers = { green: [[], []], water: [[], []], plaza: [[], []], paving: [[], []], asphalt: [[], []], line: [[], []] };
  for (const g of data.greens) fill(g.pts, Y.green, ...layers.green);
  for (const w of data.waters) fill(w.pts, Y.water, ...layers.water);
  for (const r of data.rivers) ribbon(r.pts, r.width, Y.water, ...layers.water);
  for (const p of data.plazas) fill(p.pts, Y.plaza, ...layers.plaza);
  for (const r of data.roads) {
    ribbon(r.pts, r.width, r.drivable ? Y.asphalt : Y.paving, ...(r.drivable ? layers.asphalt : layers.paving));
    if (r.drivable && r.width >= 9 && !r.oneway) ribbon(r.pts, 0.22, Y.line, ...layers.line);
  }
  for (const [name, [P, I]] of Object.entries(layers)) if (I.length) scene.add(flatMesh(P, I, COLORS[name]));

  for (const m of buildBuildings(data.buildings)) scene.add(m);
  for (const m of buildTrees(data.trees, data.greens, bounds, mobile ? 1500 : 4000)) scene.add(m);
}

function boxes(list) {
  const P = [], N = [], C = [];
  const col = new THREE.Color();
  for (const [w, h, d, x, y, z, c] of list) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z);
    P.push(...g.attributes.position.array);
    N.push(...g.attributes.normal.array);
    col.set(c);
    for (let i = 0; i < g.attributes.position.count; i++) C.push(col.r, col.g, col.b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  return g;
}

const CAR_PAINT = ['#b3272c', '#e9e9e6', '#1f1f23', '#2c5fa8', '#8d9196', '#d6a419', '#2f6b45'];
const carGeo = new Map();
const vertexMat = new THREE.MeshLambertMaterial({ vertexColors: true });

/** One-mesh car, 4.3 m long, front towards +z. */
export function makeCar(i) {
  const paint = CAR_PAINT[i % CAR_PAINT.length];
  if (!carGeo.has(paint)) {
    const wheels = [[-0.9, 1.35], [0.9, 1.35], [-0.9, -1.35], [0.9, -1.35]].map(([x, z]) => [0.26, 0.66, 0.66, x, 0.33, z, '#141414']);
    carGeo.set(paint, boxes([
      [1.85, 0.55, 4.3, 0, 0.62, 0, paint],
      [1.62, 0.5, 2.1, 0, 1.14, -0.25, '#1c2630'],
      [1.5, 0.06, 1.9, 0, 1.41, -0.25, paint],
      ...wheels,
      [0.42, 0.14, 0.06, -0.6, 0.72, 2.16, '#fff6c2'], [0.42, 0.14, 0.06, 0.6, 0.72, 2.16, '#fff6c2'],
      [0.42, 0.14, 0.06, -0.6, 0.72, -2.16, '#c0181c'], [0.42, 0.14, 0.06, 0.6, 0.72, -2.16, '#c0181c'],
    ]));
  }
  return new THREE.Mesh(carGeo.get(paint), vertexMat);
}

/** Simple articulated pedestrian, 1.8 m tall, facing +z. */
export function makePerson() {
  const group = new THREE.Group();
  const part = (w, h, d, color, x, y, pivotTop) => {
    const g = new THREE.BoxGeometry(w, h, d);
    if (pivotTop) g.translate(0, -h / 2, 0);
    const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color }));
    m.position.set(x, y, 0);
    group.add(m);
    return m;
  };
  part(0.5, 0.62, 0.28, '#2d5d9f', 0, 1.2);
  part(0.26, 0.26, 0.26, '#e0b28c', 0, 1.66);
  part(0.28, 0.08, 0.28, '#3a2a1c', 0, 1.82);
  const legs = [part(0.2, 0.88, 0.22, '#2b2b33', -0.14, 0.89, true), part(0.2, 0.88, 0.22, '#2b2b33', 0.14, 0.89, true)];
  const arms = [part(0.14, 0.62, 0.16, '#2d5d9f', -0.34, 1.5, true), part(0.14, 0.62, 0.16, '#2d5d9f', 0.34, 1.5, true)];
  return { group, legs, arms };
}

export function makeBeacon() {
  const m = new THREE.Mesh(
    new THREE.CylinderGeometry(4, 4, 90, 20, 1, true).translate(0, 45, 0),
    new THREE.MeshBasicMaterial({ color: '#ffd23a', transparent: true, opacity: 0.38, side: THREE.DoubleSide, depthWrite: false, fog: false }));
  return m;
}

export function makePickup() {
  return new THREE.Mesh(new THREE.OctahedronGeometry(0.55), new THREE.MeshLambertMaterial({ color: '#ffcf33', emissive: '#7a5a00' }));
}
