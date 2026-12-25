// Turns parsed map features into a handful of merged three.js meshes (few draw calls, phone friendly).
import * as THREE from 'three';
import { pointInPoly } from './geo.js';

const WALLS = ['#e6d3a8', '#d9bd85', '#e2c4b6', '#c3ced3', '#ebe0c4', '#d6a871', '#c7bba4', '#ecd08f', '#b4c2c8', '#dfb192'];
const ROOF_TILE = ['#a5523a', '#964834', '#b05d3e', '#8c4838'];
const ROOF_FLAT = ['#7b7c80', '#8d8d89', '#6f7277'];
const Y = { green: 0.04, water: 0.08, plaza: 0.12, paving: 0.14, asphalt: 0.18, line: 0.23 };
const BLOCKS = ['#cfd3d2', '#d8d2c2', '#c9cfd6', '#d9cbb6', '#c4c9c4'];
const GROUND_FLOOR = 3.6;

// ---- procedural textures ----------------------------------------------------
function canvasTexture(w, h, paint, { srgb = true, anisotropy = 8 } = {}) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  paint(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = anisotropy;
  return t;
}

function speckle(g, w, h, [r, gr, b], amp, grain = 1) {
  const img = g.createImageData(w, h);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let y = 0; y < h; y += grain) {
    for (let x = 0; x < w; x += grain) {
      const n = (rnd() - 0.5) * amp;
      for (let dy = 0; dy < grain; dy++) {
        for (let dx = 0; dx < grain; dx++) {
          const i = ((y + dy) * w + x + dx) * 4;
          img.data[i] = r + n;
          img.data[i + 1] = gr + n;
          img.data[i + 2] = b + n;
          img.data[i + 3] = 255;
        }
      }
    }
  }
  g.putImageData(img, 0, 0);
}

const asphaltTexture = () => canvasTexture(256, 256, (g, w, h) => {
  speckle(g, w, h, [70, 70, 74], 26);
  g.globalAlpha = 0.12;
  g.fillStyle = '#000';
  for (let i = 0; i < 14; i++) g.fillRect((i * 97) % w, (i * 53) % h, 30 + (i * 13) % 40, 2);
});
const pavingTexture = () => canvasTexture(256, 256, (g, w, h) => {
  speckle(g, w, h, [186, 180, 166], 16);
  g.strokeStyle = 'rgba(60,55,45,.38)';
  g.lineWidth = 2;
  for (let row = 0; row < 8; row++) {
    const y = row * 32;
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(w, y);
    for (let x = row % 2 ? 0 : 32; x <= w; x += 64) {
      g.moveTo(x, y);
      g.lineTo(x, y + 32);
    }
    g.stroke();
  }
});
const grassTexture = () => canvasTexture(256, 256, (g, w, h) => {
  speckle(g, w, h, [92, 136, 62], 46);
  g.globalAlpha = 0.2;
  for (let i = 0; i < 60; i++) {
    g.fillStyle = i % 2 ? '#3f6f2b' : '#9fc46a';
    g.beginPath();
    g.arc((i * 71) % w, (i * 113) % h, 8 + (i * 7) % 18, 0, 7);
    g.fill();
  }
});
const groundTexture = () => canvasTexture(256, 256, (g, w, h) => speckle(g, w, h, [158, 153, 140], 14, 2));

function waterNormals() {
  const N = 128;
  const waves = [[1, 2, 0.3], [3, -1, 1.7], [-2, 3, 4.1], [5, 2, 2.2], [-4, -5, 0.9], [7, 1, 3.3]];
  const height = (x, y) => waves.reduce((s, [kx, ky, p], i) => s + Math.sin((2 * Math.PI * (kx * x + ky * y)) / N + p) / (1 + i * 0.6), 0);
  return canvasTexture(N, N, (g) => {
    const img = g.createImageData(N, N);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const dx = height(x + 1, y) - height(x - 1, y), dy = height(x, y + 1) - height(x, y - 1);
        const i = (y * N + x) * 4;
        img.data[i] = 128 + dx * 170;
        img.data[i + 1] = 128 + dy * 170;
        img.data[i + 2] = 255;
        img.data[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
  }, { srgb: false });
}

// ---- facades ------------------------------------------------------------------
/**
 * Facade tiles: 'old' (historic centre windows), 'block' (apartment blocks with balconies), 'shop' (ground floor).
 * Returns a colour map, a roughness(G)/metalness(B) map so the glass reflects the sky, and a map of lit windows for the night.
 */
function facadeTextures(kind) {
  const W = 512, H = kind === 'shop' ? 256 : 512;
  const glass = [];
  const color = canvasTexture(W, H, (g) => {
    speckle(g, W, H, kind === 'block' ? [226, 224, 218] : [244, 242, 236], 12, 2);
    const pane = (x, y, w, h, tint, lit) => {
      g.fillStyle = 'rgba(0,0,0,.22)';
      g.fillRect(x - 9, y - 9, w + 18, h + 20);
      g.fillStyle = '#f7f5ef';
      g.fillRect(x - 7, y - 7, w + 14, h + 14);
      const grad = g.createLinearGradient(x, y, x + w * 0.4, y + h);
      grad.addColorStop(0, tint[0]);
      grad.addColorStop(1, tint[1]);
      g.fillStyle = grad;
      g.fillRect(x, y, w, h);
      glass.push([x, y, w, h, lit]);
    };
    if (kind === 'shop') {
      g.fillStyle = '#5a5650';
      g.fillRect(0, H - 26, W, 26);
      g.fillStyle = '#3b3f45';
      g.fillRect(24, 14, 300, 26);
      pane(34, 58, 280, 150, ['#3b4f63', '#1b2530'], true);
      g.fillStyle = '#f7f5ef';
      g.fillRect(170, 58, 6, 150);
      g.fillStyle = '#4a3423';
      g.fillRect(372, 52, 92, H - 52);
      g.fillStyle = '#35241a';
      g.fillRect(380, 62, 34, H - 72);
      g.fillRect(422, 62, 34, H - 72);
      g.fillStyle = '#d9b24a';
      g.fillRect(414, 150, 6, 14);
      return;
    }
    for (let j = 0; j < 2; j++) {
      for (let i = 0; i < 2; i++) {
        const k = i + j * 2;
        if (kind === 'block') {
          const x = i * 256 + 36, y = j * 256 + 66, balcony = k === 0 || k === 3;
          pane(x, y, 184, balcony ? 84 : 124, ['#4a6178', '#1c2733'], k === 0 || k === 2);
          g.fillStyle = '#f7f5ef';
          g.fillRect(x + 59, y, 5, 124);
          g.fillRect(x + 121, y, 5, 124);
          if (balcony) {
            g.fillStyle = 'rgba(0,0,0,.25)';
            g.fillRect(x - 16, y + 150, 216, 10);
            g.fillStyle = '#aab6bd';
            g.fillRect(x - 16, y + 84, 216, 66);
            g.fillStyle = '#7d8a92';
            g.fillRect(x - 16, y + 80, 216, 7);
          }
          g.strokeStyle = 'rgba(0,0,0,.16)';
          g.lineWidth = 3;
          g.strokeRect(i * 256, j * 256, 256, 256);
          continue;
        }
        const x = i * 256 + 80, y = j * 256 + 52;
        pane(x, y, 96, 150, k === 1 ? ['#55708a', '#2a3a4a'] : ['#3d5269', '#18222c'], k === 1 || k === 2);
        g.fillStyle = '#f7f5ef';
        g.fillRect(x + 45, y, 6, 150);
        g.fillRect(x, y + 46, 96, 5);
        if (k === 2) {
          g.fillStyle = 'rgba(236,226,204,.85)';
          g.fillRect(x, y + 51, 45, 99);
        }
        g.fillStyle = '#cfcabd';
        g.fillRect(x - 14, y + 158, 124, 9);
        if (k === 3) {
          g.strokeStyle = '#2c2c30';
          g.lineWidth = 4;
          g.strokeRect(x - 18, y + 96, 132, 62);
          for (let b = 0; b < 9; b++) g.fillRect(x - 18 + b * 16.5, y + 96, 3, 62);
        }
      }
      if (kind === 'old') {
        g.fillStyle = 'rgba(0,0,0,.1)';
        g.fillRect(0, j * 256 + 250, W, 6);
      }
    }
  });
  const surface = canvasTexture(W, H, (g) => {
    g.fillStyle = 'rgb(0,235,0)';
    g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgb(0,18,215)';
    for (const [x, y, w, h] of glass) g.fillRect(x, y, w, h);
  }, { srgb: false });
  const lights = canvasTexture(W, H, (g) => {
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    for (const [x, y, w, h, lit] of glass) {
      if (!lit) continue;
      const grad = g.createLinearGradient(x, y, x, y + h);
      grad.addColorStop(0, '#ffe6b4');
      grad.addColorStop(1, '#ffb45e');
      g.fillStyle = grad;
      g.fillRect(x, y, w, h);
    }
  });
  return { map: color, roughnessMap: surface, metalnessMap: surface, emissiveMap: lights };
}

const tileTexture = () => canvasTexture(128, 128, (g, w, h) => {
  speckle(g, w, h, [238, 228, 220], 20);
  for (let row = 0; row < 4; row++) {
    const y = row * 32;
    const shade = g.createLinearGradient(0, y, 0, y + 32);
    shade.addColorStop(0, 'rgba(0,0,0,.34)');
    shade.addColorStop(0.35, 'rgba(0,0,0,0)');
    shade.addColorStop(1, 'rgba(255,255,255,.1)');
    g.fillStyle = shade;
    g.fillRect(0, y, w, 32);
    g.fillStyle = 'rgba(40,15,5,.4)';
    for (let x = row % 2 ? 0 : 16; x < w; x += 32) g.fillRect(x, y, 2, 32);
  }
});

const glowTexture = () => canvasTexture(64, 64, (g) => {
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.25, 'rgba(255,255,255,.45)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
});

// ---- geometry helpers -------------------------------------------------------
function unit(dx, dz) {
  const l = Math.hypot(dx, dz);
  return l ? [dx / l, dz / l] : [0, 0];
}

/** Adds a triangle so that it always faces up, whatever the winding of the source polygon. */
function tri(P, I, a, b, c) {
  const ax = P[a * 3], az = P[a * 3 + 2];
  const up = (P[b * 3 + 2] - az) * (P[c * 3] - ax) - (P[b * 3] - ax) * (P[c * 3 + 2] - az);
  if (up >= 0) I.push(a, b, c);
  else I.push(a, c, b);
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
  }
  for (let i = 0; i < n - 1; i++) {
    const o = base + i * 2;
    tri(P, I, o, o + 1, o + 2);
    tri(P, I, o + 1, o + 3, o + 2);
  }
}

/** Dashed centre line along a polyline. */
function dashes(pts, y, P, I, dash = 3, gap = 6) {
  let carry = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    const [ux, uz] = unit(bx - ax, bz - az);
    for (let s = carry; s + dash <= len; s += dash + gap) {
      ribbon([[ax + ux * s, az + uz * s], [ax + ux * (s + dash), az + uz * (s + dash)]], 0.2, y, P, I);
      carry = s + dash + gap - len;
    }
    if (carry < 0 || carry > dash + gap) carry = 0;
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
  for (const f of triangulate(pts)) tri(P, I, base + f[0], base + f[1], base + f[2]);
}

function flatGeometry(P, I, uvScale) {
  const g = new THREE.BufferGeometry();
  const n = P.length / 3;
  const N = new Float32Array(P.length);
  const U = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    N[i * 3 + 1] = 1;
    U[i * 2] = P[i * 3] * uvScale;
    U[i * 2 + 1] = P[i * 3 + 2] * uvScale;
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(U, 2));
  g.setIndex(I);
  return g;
}

function merge(geometries) {
  const P = [], N = [];
  for (const src of geometries) {
    const g = src.index ? src.toNonIndexed() : src;
    P.push(...g.attributes.position.array);
    N.push(...g.attributes.normal.array);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  return g;
}

// ---- sky ----------------------------------------------------------------------
function makeSky(radius, uniforms) {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false, uniforms,
    vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      varying vec3 vDir; uniform vec3 sunDir; uniform vec3 horizon; uniform vec3 zenith; uniform float time, night, sunset;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
      float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++){ v += a * noise(p); p = p * 2.03 + 7.1; a *= 0.5; } return v; }
      void main(){
        vec3 d = normalize(vDir);
        float h = max(d.y, 0.0);
        vec3 col = mix(horizon, zenith, pow(h, 0.55));
        float az = max(dot(normalize(d.xz + 1e-5), normalize(sunDir.xz)), 0.0);
        col += vec3(1.0, 0.42, 0.12) * sunset * pow(az, 3.0) * pow(1.0 - h, 4.0);
        float s = max(dot(d, sunDir), 0.0);
        col += vec3(1.0, 0.82, 0.55) * (pow(s, 6.0) * 0.22 + pow(s, 600.0) * 6.0) * smoothstep(-0.08, 0.02, sunDir.y);
        float m = max(dot(d, -sunDir), 0.0);
        col += vec3(0.8, 0.86, 1.0) * (pow(m, 2500.0) * 3.0 + pow(m, 30.0) * 0.04) * night;
        vec3 cell = floor(d * 380.0);
        col += vec3(step(0.9972, hash(cell.xy + cell.z * 17.3))) * night * smoothstep(0.02, 0.25, d.y);
        vec2 p = d.xz / (d.y + 0.15) * 1.4 + time * 0.006;
        float c = smoothstep(0.48, 0.78, fbm(p)) * smoothstep(0.0, 0.22, d.y);
        vec3 cloud = mix(vec3(0.72, 0.76, 0.82), vec3(1.0, 0.98, 0.94), smoothstep(0.5, 0.9, fbm(p + 0.35)));
        cloud = mix(cloud, cloud * vec3(1.0, 0.66, 0.46), sunset) * mix(1.0, 0.07, night);
        col = mix(col, cloud, c * 0.9);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  return new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 16), material);
}

// ---- buildings ------------------------------------------------------------------
function wallMesh(A, textures, glowing) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(A.P, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(A.U, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(A.C, 3));
  g.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({
    ...textures, roughness: 1, metalness: 1, vertexColors: true, side: THREE.DoubleSide, emissive: '#ffffff', emissiveIntensity: 0,
  });
  if (!textures.emissiveMap) material.emissive.set('#000000');
  else glowing.push(material);
  const m = new THREE.Mesh(g, material);
  m.castShadow = m.receiveShadow = true;
  m.matrixAutoUpdate = false;
  return m;
}

/** Decides whether a footprint gets a pitched tile roof and where its ridge runs. */
function roofPlan(pts, h) {
  if (h < 5 || h >= 17 || pts.length > 6) return null;
  let best = 0, ux = 1, uz = 0, area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    area += a[0] * b[1] - b[0] * a[1];
    if (len > best) { best = len; ux = (b[0] - a[0]) / len; uz = (b[1] - a[1]) / len; }
  }
  let minS = Infinity, maxS = -Infinity, minT = Infinity, maxT = -Infinity;
  for (const [x, z] of pts) {
    const s = x * ux + z * uz, t = -x * uz + z * ux;
    minS = Math.min(minS, s); maxS = Math.max(maxS, s); minT = Math.min(minT, t); maxT = Math.max(maxT, t);
  }
  const L = maxS - minS, W = maxT - minT;
  if (Math.abs(area) / 2 < 0.82 * L * W) return null;
  const cs = (minS + maxS) / 2, ct = (minT + maxT) / 2;
  const cx = cs * ux - ct * uz, cz = cs * uz + ct * ux;
  const [len, wid, ax, az] = L >= W ? [L, W, ux, uz] : [W, L, -uz, ux];
  if (wid < 4 || wid > 20) return null;
  return { cx, cz, ax, az, r: Math.max(0, len / 2 - wid * 0.42), top: h + Math.min(wid * 0.33, 5) };
}

function buildBuildings(buildings, glowing) {
  const A = () => ({ P: [], U: [], C: [] });
  const old = A(), block = A(), street = A(), tiles = A();
  const RP = [], RC = [], RI = [];
  const col = new THREE.Color();
  const quad = (T, a, c, y0, y1, u0, u1, v0, v1) => {
    T.P.push(a[0], y0, a[1], c[0], y0, c[1], c[0], y1, c[1], a[0], y0, a[1], c[0], y1, c[1], a[0], y1, a[1]);
    T.U.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1);
    for (let k = 0; k < 6; k++) T.C.push(col.r, col.g, col.b);
  };
  buildings.forEach((b, bi) => {
    const { pts, h } = b;
    const shop = h > 5 ? GROUND_FLOOR : 0;
    const upper = h >= 17 ? block : old;
    col.set(h >= 17 ? BLOCKS[bi % BLOCKS.length] : WALLS[bi % WALLS.length]);
    let u = (bi * 1.7) % 6.8;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const c = pts[(i + 1) % pts.length];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const u0 = u / 6.8, u1 = (u + len) / 6.8;
      u += len;
      if (shop) quad(street, a, c, 0, shop, u0, u1, 0, 1);
      quad(upper, a, c, shop, h, u0, u1, 0, (h - shop) / 6.4);
    }
    const plan = roofPlan(pts, h);
    if (plan) {
      col.set(ROOF_TILE[bi % ROOF_TILE.length]);
      const ridge = (p) => {
        const s = Math.max(-plan.r, Math.min(plan.r, (p[0] - plan.cx) * plan.ax + (p[1] - plan.cz) * plan.az));
        return [plan.cx + plan.ax * s, plan.top, plan.cz + plan.az * s];
      };
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], c = pts[(i + 1) % pts.length];
        const [ex, ez] = unit(c[0] - a[0], c[1] - a[1]);
        const corners = [[a[0], h, a[1]], [c[0], h, c[1]], ridge(c), ridge(a)];
        const uv = ([x, y, z]) => {
          const along = (x - a[0]) * ex + (z - a[1]) * ez;
          const across = -(x - a[0]) * ez + (z - a[1]) * ex;
          return [along / 2.6, Math.hypot(across, y - h) / 1.5];
        };
        for (const k of [0, 1, 2, 0, 2, 3]) {
          tiles.P.push(...corners[k]);
          tiles.U.push(...uv(corners[k]));
          tiles.C.push(col.r, col.g, col.b);
        }
      }
      return;
    }
    col.set(h < 17 ? ROOF_TILE[bi % ROOF_TILE.length] : ROOF_FLAT[bi % ROOF_FLAT.length]);
    const base = RP.length / 3;
    for (const p of pts) {
      RP.push(p[0], h, p[1]);
      RC.push(col.r, col.g, col.b);
    }
    for (const f of triangulate(pts)) tri(RP, RI, base + f[0], base + f[1], base + f[2]);
  });
  const rg = flatGeometry(RP, RI, 0.2);
  rg.setAttribute('color', new THREE.Float32BufferAttribute(RC, 3));
  const roofs = new THREE.Mesh(rg, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 }));
  roofs.castShadow = roofs.receiveShadow = true;
  roofs.matrixAutoUpdate = false;
  const out = [roofs];
  if (old.P.length) out.push(wallMesh(old, facadeTextures('old'), glowing));
  if (block.P.length) out.push(wallMesh(block, facadeTextures('block'), glowing));
  if (street.P.length) out.push(wallMesh(street, facadeTextures('shop'), glowing));
  if (tiles.P.length) out.push(wallMesh(tiles, { map: tileTexture() }, glowing));
  const pitched = out[out.length - 1].material;
  if (tiles.P.length) Object.assign(pitched, { roughness: 0.85, metalness: 0 });
  return out;
}

// ---- trees and street lamps -------------------------------------------------------
function instanced(geometry, material, items, tint) {
  const mesh = new THREE.InstancedMesh(geometry, material, items.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
  items.forEach(([x, z, angle, scale, hue], i) => {
    p.set(x, 0, z);
    q.setFromAxisAngle(up, angle);
    s.set(scale, scale, scale);
    mesh.setMatrixAt(i, m.compose(p, q, s));
    if (tint) mesh.setColorAt(i, c.setHSL(0.26 + hue * 0.07, 0.62, 0.13 + hue * 0.09));
  });
  mesh.castShadow = true;
  return mesh;
}

function buildTrees(trees, greens, bounds, maxTrees) {
  const inside = ([x, z]) => x > bounds.minX && x < bounds.maxX && z > bounds.minZ && z < bounds.maxZ;
  let seed = 1337;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const spots = trees.filter(inside);
  for (const g of greens) {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const [x, z] of g.pts) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const tries = Math.min(400, ((maxX - minX) * (maxZ - minZ)) / 150);
    for (let i = 0; i < tries && spots.length < maxTrees; i++) {
      const p = [minX + rnd() * (maxX - minX), minZ + rnd() * (maxZ - minZ)];
      if (inside(p) && pointInPoly(p[0], p[1], g.pts)) spots.push(p);
    }
  }
  const items = spots.slice(0, maxTrees).map(([x, z]) => [x, z, rnd() * 6.28, 0.8 + rnd() * 0.7, rnd()]);
  const blob = (r, x, y, z) => new THREE.IcosahedronGeometry(r, 0).translate(x, y, z);
  const crown = merge([blob(2.3, 0, 5.2, 0), blob(1.7, 1.3, 4.4, 0.5), blob(1.6, -1.1, 4.6, -0.7), blob(1.5, 0.2, 6.6, 0.3), blob(1.4, -0.3, 4.3, 1.2)]);
  const trunk = new THREE.CylinderGeometry(0.2, 0.34, 4, 7).translate(0, 2, 0);
  return [
    instanced(trunk, new THREE.MeshStandardMaterial({ color: '#4f3c2b', roughness: 1 }), items),
    instanced(crown, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.95, flatShading: true }), items, true),
  ];
}

/** Street lamps along drivable streets, with glowing heads, halos and light pools for the night. */
function buildLamps(roads, bounds, max) {
  const items = [];
  let side = 1;
  for (const r of roads) {
    if (!r.drivable || r.kind === 'service') continue;
    let next = 20;
    for (let i = 0; i < r.pts.length - 1 && items.length < max; i++) {
      const [ax, az] = r.pts[i], [bx, bz] = r.pts[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      const [ux, uz] = unit(bx - ax, bz - az);
      for (; next < len && items.length < max; next += 42) {
        const off = (r.width / 2 + 1.3) * side;
        const x = ax + ux * next - uz * off, z = az + uz * next + ux * off;
        if (x > bounds.minX && x < bounds.maxX && z > bounds.minZ && z < bounds.maxZ) items.push([x, z, Math.atan2(uz * side, -ux * side), 1]);
        side = -side;
      }
      next -= len;
    }
  }
  const pole = merge([
    new THREE.CylinderGeometry(0.06, 0.1, 6.4, 6).translate(0, 3.2, 0),
    new THREE.BoxGeometry(0.08, 0.08, 1.5).translate(0, 6.35, 0.7),
    new THREE.BoxGeometry(0.34, 0.12, 0.7).translate(0, 6.28, 1.4),
  ]);
  const glow = glowTexture();
  const bulbs = new THREE.MeshBasicMaterial({ color: '#3a3a36' });
  const halos = new THREE.PointsMaterial({
    map: glow, color: '#ffd08a', size: 7, sizeAttenuation: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const pools = new THREE.MeshBasicMaterial({ map: glow, color: '#ffc77a', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
  const heads = [];
  for (const [x, z, a] of items) heads.push(x + Math.sin(a) * 1.4, 6.18, z + Math.cos(a) * 1.4);
  const points = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(heads, 3)), halos);
  points.frustumCulled = false;
  const poolMesh = instanced(new THREE.PlaneGeometry(20, 20).rotateX(-Math.PI / 2).translate(0, 0.3, 1.4), pools, items);
  poolMesh.castShadow = false;
  const meshes = [
    instanced(pole, new THREE.MeshStandardMaterial({ color: '#2e3236', roughness: 0.6, metalness: 0.6 }), items),
    instanced(new THREE.BoxGeometry(0.28, 0.04, 0.6).translate(0, 6.2, 1.4), bulbs, items),
    points, poolMesh,
  ];
  meshes[1].castShadow = false;
  const lit = new THREE.Color('#ffe2b0'), off = new THREE.Color('#3a3a36');
  return {
    meshes,
    setNight(n) {
      const on = Math.min(1, n * 2.5);
      bulbs.color.lerpColors(off, lit, on);
      halos.opacity = on * 0.9;
      pools.opacity = on * 0.34;
      points.visible = poolMesh.visible = on > 0.01;
    },
  };
}

const smooth = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const mix3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/**
 * Builds the static city. Returns the animated parts: update(dt, camera, x, z) advances the sky, water, sun and
 * the day/night cycle; state = { hour, night }; skip(hours) fast-forwards the clock.
 */
export function buildWorld(scene, data, bounds, { mobile = false, renderer, hour = 16.5 } = {}) {
  const sunDir = new THREE.Vector3();
  const uniforms = {
    sunDir: { value: sunDir }, time: { value: 0 }, night: { value: 0 }, sunset: { value: 0 },
    horizon: { value: new THREE.Vector3() }, zenith: { value: new THREE.Vector3() },
  };
  const sky = makeSky(1700, uniforms);
  scene.add(sky);
  const fogColor = new THREE.Color();
  scene.fog = new THREE.Fog(fogColor, mobile ? 260 : 380, mobile ? 1000 : 1600);
  scene.background = fogColor;
  const pmrem = renderer ? new THREE.PMREMGenerator(renderer) : null;
  const envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), sky.material));
  let envTarget = null;
  const refreshEnvironment = () => {
    if (!pmrem) return;
    const next = pmrem.fromScene(envScene, 0, 1, 200);
    scene.environment = next.texture;
    envTarget?.dispose();
    envTarget = next;
  };

  const hemi = new THREE.HemisphereLight('#dfeaff', '#8a826f', 0.3);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#ffe2b5', 3);
  sun.castShadow = true;
  const range = mobile ? 90 : 150;
  Object.assign(sun.shadow.camera, { left: -range, right: range, top: range, bottom: -range, near: 1, far: 700 });
  sun.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.06;
  scene.add(sun, sun.target);

  const surface = (texture, props = {}) => new THREE.MeshStandardMaterial({ map: texture, roughness: 0.95, metalness: 0, ...props });
  const flat = (P, I, material, uvScale) => {
    if (!I.length) return null;
    const m = new THREE.Mesh(flatGeometry(P, I, uvScale), material);
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    scene.add(m);
    return m;
  };

  const groundTex = groundTexture();
  groundTex.repeat.set(1500, 1500);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2), surface(groundTex));
  ground.receiveShadow = true;
  scene.add(ground);

  const L = () => [[], []];
  const layers = { green: L(), water: L(), plaza: L(), walk: L(), paving: L(), curb: L(), asphalt: L(), line: L() };
  for (const g of data.greens) fill(g.pts, Y.green, ...layers.green);
  for (const w of data.waters) fill(w.pts, Y.water, ...layers.water);
  for (const r of data.rivers) ribbon(r.pts, r.width, Y.water, ...layers.water);
  for (const p of data.plazas) fill(p.pts, Y.plaza, ...layers.plaza);
  for (const r of data.roads) {
    if (!r.drivable) {
      ribbon(r.pts, r.width, Y.paving, ...layers.paving);
      continue;
    }
    if (r.kind !== 'service') {
      ribbon(r.pts, r.width + 5, Y.plaza + 0.01, ...layers.walk);
      ribbon(r.pts, r.width + 0.56, Y.asphalt - 0.02, ...layers.curb);
    }
    ribbon(r.pts, r.width, Y.asphalt, ...layers.asphalt);
    if (r.width >= 9 && !r.oneway) dashes(r.pts, Y.line, ...layers.line);
  }
  const paving = pavingTexture();
  flat(...layers.green, surface(grassTexture()), 1 / 9);
  flat(...layers.plaza, surface(paving, { color: '#efe6d6' }), 1 / 5);
  flat(...layers.walk, surface(paving, { color: '#d9d4c8' }), 1 / 4);
  flat(...layers.paving, surface(paving), 1 / 3);
  flat(...layers.curb, new THREE.MeshStandardMaterial({ color: '#b4b1a8', roughness: 0.9 }), 1);
  flat(...layers.asphalt, surface(asphaltTexture(), { roughness: 0.82 }), 1 / 7);
  flat(...layers.line, new THREE.MeshStandardMaterial({ color: '#f2f2ea', roughness: 0.7 }), 1);
  const ripples = waterNormals();
  flat(...layers.water, new THREE.MeshStandardMaterial({
    color: '#2f6f8f', roughness: 0.08, metalness: 0.85, normalMap: ripples, normalScale: new THREE.Vector2(0.55, 0.55),
  }), 1 / 14);

  const glowing = [];
  for (const m of buildBuildings(data.buildings, glowing)) scene.add(m);
  for (const m of buildTrees(data.trees, data.greens, bounds, mobile ? 1500 : 4000)) scene.add(m);
  const lamps = buildLamps(data.roads, bounds, mobile ? 500 : 1500);
  scene.add(...lamps.meshes);

  // Shadows are the most expensive pass: redraw the shadow map every other frame only.
  if (renderer) renderer.shadowMap.autoUpdate = false;
  const state = { hour, night: 0 };
  const warm = new THREE.Color('#ff8f4a'), white = new THREE.Color('#ffe6bf'), moon = new THREE.Color('#8fa6ff');
  let time = 0, tick = 0, envAge = Infinity, shadows = true;

  function applyClock() {
    const a = ((state.hour - 6) / 24) * Math.PI * 2;
    sunDir.set(Math.cos(a) * 0.8, Math.sin(a), 0.45).normalize();
    const y = sunDir.y;
    const day = smooth(-0.1, 0.25, y);
    const night = (state.night = 1 - smooth(-0.22, 0.04, y));
    const sunset = smooth(-0.15, 0.02, y) * (1 - smooth(0.05, 0.4, y));
    const horizon = mix3(mix3([0.03, 0.04, 0.075], [0.8, 0.86, 0.92], day), [0.95, 0.6, 0.38], sunset * 0.5);
    uniforms.horizon.value.set(...horizon);
    uniforms.zenith.value.set(...mix3([0.006, 0.01, 0.03], [0.16, 0.4, 0.82], day));
    uniforms.night.value = night;
    uniforms.sunset.value = sunset;
    fogColor.setRGB(...horizon);
    hemi.intensity = 0.24 + 0.06 * day;
    if (y > -0.02) {
      sun.color.lerpColors(warm, white, smooth(0, 0.4, y));
      sun.intensity = 3 * smooth(-0.02, 0.2, y);
    } else {
      sun.color.copy(moon);
      sun.intensity = 0.9 * smooth(0.02, 0.25, -y);
    }
    sun.castShadow = shadows && sun.intensity > 0.05;
    for (const m of glowing) m.emissiveIntensity = night * 1.6;
    lamps.setNight(night);
  }
  applyClock();
  refreshEnvironment();

  return {
    state,
    setShadows(on) {
      shadows = on;
      if (renderer) renderer.shadowMap.needsUpdate = true;
    },
    skip(hours) {
      state.hour = (state.hour + hours) % 24;
      envAge = Infinity;
    },
    update(dt, camera, x, z) {
      time += dt;
      // One full day takes about 12 minutes; the night passes three times faster than the day.
      state.hour = (state.hour + (dt / 30) * (state.night > 0.9 ? 3 : 1)) % 24;
      applyClock();
      if ((envAge += dt) > 6) {
        envAge = 0;
        refreshEnvironment();
      }
      uniforms.time.value = time;
      sky.position.copy(camera.position);
      ripples.offset.set(time * 0.012, time * 0.02);
      const k = sunDir.y > -0.02 ? 300 : -300;
      sun.target.position.set(x, 0, z);
      sun.position.set(x + sunDir.x * k, sunDir.y * k, z + sunDir.z * k);
      if (renderer && tick++ % 2 === 0) renderer.shadowMap.needsUpdate = true;
    },
  };
}

// ---- vehicles and people -------------------------------------------------------------
const CAR_PAINT = ['#a81f25', '#e8e8e4', '#17181c', '#22529a', '#8b9096', '#d49a12', '#275f3d', '#5a1f6b', '#c8cdd2'];
let carParts = null;

function profile(points, depth, bevel) {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2 });
  return g.translate(0, 0, -depth / 2).rotateY(-Math.PI / 2);
}

/** Merges geometries into one, painting each with its own vertex colour. */
function mergeColored(parts) {
  const g = merge(parts.map(([geometry]) => geometry));
  const C = [], col = new THREE.Color();
  for (const [geometry, color] of parts) {
    col.set(color);
    const n = (geometry.index ? geometry.index.count : geometry.attributes.position.count);
    for (let i = 0; i < n; i++) C.push(col.r, col.g, col.b);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  return g;
}

function buildCarParts() {
  const disc = (r, w, x, z) => new THREE.CylinderGeometry(r, r, w, 16).rotateZ(Math.PI / 2).translate(x, 0.34, z);
  const box = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
  const detail = [];
  for (const x of [-0.88, 0.88]) {
    for (const z of [1.36, -1.36]) {
      detail.push([disc(0.34, 0.24, x, z), '#101010'], [disc(0.2, 0.26, x, z), '#b9bcc0'], [disc(0.07, 0.28, x, z), '#2a2a2a']);
    }
  }
  detail.push(
    [box(1.84, 0.2, 0.16, 0, 0.44, 2.14), '#1a1a1c'], [box(1.84, 0.2, 0.16, 0, 0.44, -2.14), '#1a1a1c'],
    [box(0.9, 0.16, 0.05, 0, 0.72, 2.2), '#0c0c0d'], [box(1.78, 0.08, 4.0, 0, 0.36, 0), '#1a1a1c'],
    [box(0.52, 0.12, 0.03, 0, 0.5, 2.23), '#f4f4f4'], [box(0.52, 0.12, 0.03, 0, 0.5, -2.23), '#f4f4f4'],
    [box(0.07, 0.5, 0.07, -0.74, 1.17, 0.66), '#141414'], [box(0.07, 0.5, 0.07, 0.74, 1.17, 0.66), '#141414'],
    [box(0.05, 0.46, 0.07, -0.78, 1.17, -0.3), '#141414'], [box(0.05, 0.46, 0.07, 0.78, 1.17, -0.3), '#141414'],
  );
  return {
    body: merge([
      profile([[-2.12, 0.34], [2.1, 0.34], [2.14, 0.7], [1.95, 0.85], [0.95, 0.96], [-1.6, 0.99], [-2.08, 0.93], [-2.14, 0.6]], 1.66, 0.07),
      box(1.5, 0.05, 1.42, 0, 1.44, -0.29),
      box(0.16, 0.1, 0.2, -0.98, 1.0, 0.8), box(0.16, 0.1, 0.2, 0.98, 1.0, 0.8),
    ]),
    glass: profile([[1.0, 0.92], [0.42, 1.4], [-1.0, 1.4], [-1.62, 0.95]], 1.5, 0.05),
    detail: mergeColored(detail),
    lights: mergeColored([
      [box(0.44, 0.13, 0.05, -0.6, 0.74, 2.2), '#fff4c4'], [box(0.44, 0.13, 0.05, 0.6, 0.74, 2.2), '#fff4c4'],
      [box(0.44, 0.13, 0.05, -0.6, 0.74, -2.2), '#e0141a'], [box(0.44, 0.13, 0.05, 0.6, 0.74, -2.2), '#e0141a'],
    ]),
    paint: CAR_PAINT.map((color) => new THREE.MeshStandardMaterial({ color, roughness: 0.28, metalness: 0.75 })),
    glassMat: new THREE.MeshStandardMaterial({ color: '#10161d', roughness: 0.05, metalness: 0.95 }),
    detailMat: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.4 }),
    lightMat: new THREE.MeshBasicMaterial({ vertexColors: true }),
  };
}

/** Sedan, 4.3 m long, front towards +z. */
export function makeCar(i) {
  const c = (carParts ||= buildCarParts());
  const group = new THREE.Group();
  const body = new THREE.Mesh(c.body, c.paint[i % c.paint.length]);
  body.castShadow = true;
  group.add(body, new THREE.Mesh(c.glass, c.glassMat), new THREE.Mesh(c.detail, c.detailMat), new THREE.Mesh(c.lights, c.lightMat));
  return group;
}

/** Articulated pedestrian, 1.8 m tall, facing +z. */
export function makePerson(jacketColor = '#27528f', trouserColor = '#25262d') {
  const group = new THREE.Group();
  const mat = (color, roughness = 0.85) => new THREE.MeshStandardMaterial({ color, roughness });
  const add = (geometry, material, x, y) => {
    const m = new THREE.Mesh(geometry, material);
    m.position.set(x, y, 0);
    m.castShadow = true;
    group.add(m);
    return m;
  };
  const jacket = mat(jacketColor), skin = mat('#d9a886'), trousers = mat(trouserColor);
  add(new THREE.CapsuleGeometry(0.2, 0.34, 4, 10).scale(1.15, 1, 0.8), jacket, 0, 1.22);
  add(new THREE.SphereGeometry(0.135, 14, 12), skin, 0, 1.68);
  add(new THREE.SphereGeometry(0.142, 14, 8, 0, 6.3, 0, 1.5).translate(0, 0.012, -0.012), mat('#2f2218'), 0, 1.68);
  const limb = (r, len) => new THREE.CapsuleGeometry(r, len, 4, 8).translate(0, -(len / 2 + r), 0);
  const legs = [add(limb(0.085, 0.7), trousers, -0.12, 0.9), add(limb(0.085, 0.7), trousers, 0.12, 0.9)];
  const arms = [add(limb(0.06, 0.5), jacket, -0.31, 1.5), add(limb(0.06, 0.5), jacket, 0.31, 1.5)];
  return { group, legs, arms };
}

export function makeBeacon() {
  return new THREE.Mesh(
    new THREE.CylinderGeometry(4, 4, 90, 24, 1, true).translate(0, 45, 0),
    new THREE.MeshBasicMaterial({ color: '#ffd23a', transparent: true, opacity: 0.38, side: THREE.DoubleSide, depthWrite: false, fog: false }));
}

export function makePickup() {
  return new THREE.Mesh(new THREE.OctahedronGeometry(0.55), new THREE.MeshStandardMaterial({ color: '#ffcf33', emissive: '#b07a00', roughness: 0.25, metalness: 0.9 }));
}
