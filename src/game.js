import * as THREE from 'three';
import { parseOSM, overpassQuery, worldBounds, Grid, pointInPoly, distToSeg, buildGraph } from './geo.js';
import { buildWorld, makeCar, makeWheels, makePerson, makeBeacon, makePickup } from './world.js';

const JACKETS = ['#8f2d2d', '#2f6b45', '#6b4a8f', '#b0872b', '#3a3f4a', '#c9c4b8', '#1f6f7a', '#a34a7a'];

const $ = (id) => document.getElementById(id);
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const CACHE_NAME = 'cluj-drive-osm-v1';
const TOUCH = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const lerpAngle = (a, b, t) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

/** Map data: bundled file first, then browser cache, then live OpenStreetMap (Overpass). */
async function loadMap(setMsg) {
  const custom = new URLSearchParams(location.search).get('data');
  try {
    const r = await fetch(custom || 'data/cluj.json');
    if (r.ok) return await r.json();
  } catch { /* fall through to the live map */ }
  let cache = null;
  try {
    cache = await caches.open(CACHE_NAME);
    const hit = await cache.match('osm.json');
    if (hit) return await hit.json();
  } catch { /* cache storage unavailable */ }
  setMsg('Se descarcă harta Clujului din OpenStreetMap…');
  for (const url of OVERPASS) {
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: overpassQuery() }) });
      if (!r.ok) continue;
      const text = await r.text();
      const json = JSON.parse(text);
      if (!json.elements || json.elements.length < 50) continue;
      try {
        await cache?.put('osm.json', new Response(text, { headers: { 'content-type': 'application/json' } }));
      } catch { /* too big for the cache: just play without it */ }
      return json;
    } catch { /* try the next mirror */ }
  }
  throw new Error('Harta nu a putut fi descărcată. Verifică internetul și încearcă din nou.');
}

function start(data) {
  const bounds = worldBounds(120);
  const canvas = $('c');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !TOUCH, powerPreference: 'high-performance' });
  const MAX_RATIO = Math.min(devicePixelRatio || 1, 2);
  const quality = { ratio: Math.min(MAX_RATIO, 1.25), shadows: true };
  renderer.setPixelRatio(quality.ratio);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.82;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, 1, 0.8, 2400);
  const resize = () => {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', resize);
  resize();

  const world = buildWorld(scene, data, bounds, { mobile: TOUCH, renderer });

  // ---- spatial indexes -------------------------------------------------
  const buildingGrid = new Grid(32);
  data.buildings.forEach((b, i) => buildingGrid.insertPoly(b.pts, i));
  const insideBuilding = (x, z) => {
    for (const i of buildingGrid.query(x, z)) if (pointInPoly(x, z, data.buildings[i].pts)) return true;
    return false;
  };
  const outOfWorld = (x, z) => x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ;
  const blocked = (x, z) => outOfWorld(x, z) || insideBuilding(x, z);

  const roadGrid = new Grid(48);
  data.roads.forEach((r, ri) => {
    if (!r.name) return;
    for (let i = 0; i < r.pts.length - 1; i++) roadGrid.insertPoly([r.pts[i], r.pts[i + 1]], [ri, i]);
  });
  const streetAt = (x, z) => {
    let best = 40, name = '';
    for (const [ri, i] of roadGrid.query(x, z)) {
      const r = data.roads[ri];
      const d = distToSeg(x, z, r.pts[i][0], r.pts[i][1], r.pts[i + 1][0], r.pts[i + 1][1]);
      if (d < best) { best = d; name = r.name; }
    }
    return name;
  };

  const graph = buildGraph(data.roads);
  const inBounds = (n) => !outOfWorld(n.x, n.z);
  const nodes = [...graph.values()].filter((n) => n.out.length && inBounds(n));
  if (!nodes.length) throw new Error('Harta nu conține străzi.');

  // ---- player ----------------------------------------------------------
  const spawn = nodes.reduce((a, n) => (Math.hypot(n.x, n.z) < Math.hypot(a.x, a.z) ? n : a));
  const person = makePerson();
  scene.add(person.group);
  const player = { x: spawn.x + 2.5, z: spawn.z + 2.5, yaw: 0, car: null, step: 0, money: 0, picked: 0, delivered: 0 };
  let camYaw = 0, camPitch = 0.42, camDist = 7;

  // ---- cars --------------------------------------------------------------
  const cars = [];
  const addCar = (props) => {
    const mesh = makeCar(cars.length);
    scene.add(mesh);
    const car = { x: 0, z: 0, h: 0, speed: 0, spin: 0, steer: 0, ai: null, mesh, ...props };
    cars.push(car);
    return car;
  };
  const routeFrom = (n) => ({ a: n.id, b: pick(n.out), t: 0, cruise: 7 + Math.random() * 5 });
  for (let i = 0; i < (TOUCH ? 28 : 55); i++) {
    const n = pick(nodes);
    addCar({ x: n.x, z: n.z, ai: routeFrom(n) });
  }
  const parkable = data.roads.filter((r) => r.drivable && /^(residential|tertiary|unclassified|living_street)$/.test(r.kind));
  for (let i = 0; i < (TOUCH ? 22 : 45) && parkable.length; i++) {
    const r = pick(parkable);
    const k = Math.floor(Math.random() * (r.pts.length - 1));
    const [ax, az] = r.pts[k], [bx, bz] = r.pts[k + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 12) continue;
    const ux = (bx - ax) / len, uz = (bz - az) / len, t = 0.3 + Math.random() * 0.4, off = r.width / 2 - 1.1;
    const x = ax + (bx - ax) * t - uz * off, z = az + (bz - az) * t + ux * off;
    if (!blocked(x, z)) addCar({ x, z, h: Math.atan2(ux, uz) });
  }
  addCar({ x: spawn.x - 2, z: spawn.z - 3, h: 0.4 });
  const wheels = makeWheels(cars.length);
  scene.add(wheels.mesh);

  function driveAI(car, dt) {
    const r = car.ai;
    const A = graph.get(r.a), B = graph.get(r.b);
    const dx = B.x - A.x, dz = B.z - A.z, len = Math.hypot(dx, dz) || 1, ux = dx / len, uz = dz / len;
    const tx = (player.car ? player.car.x : player.x) - car.x, tz = (player.car ? player.car.z : player.z) - car.z;
    const ahead = tx * ux + tz * uz;
    const wait = ahead > 0 && ahead < 10 && Math.abs(tx * uz - tz * ux) < 2.6;
    car.speed += ((wait ? 0 : r.cruise) - car.speed) * Math.min(1, 3 * dt);
    r.t += car.speed * dt;
    if (r.t >= len) {
      const onward = B.out.filter((id) => id !== r.a && inBounds(graph.get(id)));
      const next = onward.length ? pick(onward) : B.out.includes(r.a) ? r.a : null;
      if (next === null) Object.assign(r, routeFrom(pick(nodes)));
      else Object.assign(r, { a: r.b, b: next, t: 0 });
      return;
    }
    car.x = A.x + ux * r.t - uz * 1.6;
    car.z = A.z + uz * r.t + ux * 1.6;
    car.h = lerpAngle(car.h, Math.atan2(ux, uz), Math.min(1, 6 * dt));
  }

  // Headlights of the car the player drives, switched on after dusk.
  const headlight = new THREE.SpotLight('#fff0d0', 0, 80, 0.6, 0.6, 1.5);
  scene.add(headlight, headlight.target);

  // ---- pedestrians -----------------------------------------------------------
  const walkers = [];
  for (let i = 0; i < (TOUCH ? 12 : 26); i++) {
    const n = pick(nodes);
    const body = makePerson(pick(JACKETS), i % 3 ? '#25262d' : '#4a5568');
    scene.add(body.group);
    walkers.push({ body, route: routeFrom(n), side: i % 2 ? 1 : -1, step: Math.random() * 6 });
  }
  function walkAI(w, dt) {
    const r = w.route;
    const A = graph.get(r.a), B = graph.get(r.b);
    const dx = B.x - A.x, dz = B.z - A.z, len = Math.hypot(dx, dz) || 1, ux = dx / len, uz = dz / len;
    r.t += 1.35 * dt;
    if (r.t >= len) {
      const onward = B.out.filter((id) => inBounds(graph.get(id)));
      if (onward.length) Object.assign(r, { a: r.b, b: pick(onward), t: 0 });
      else Object.assign(r, routeFrom(pick(nodes)));
      return;
    }
    const x = A.x + ux * r.t - uz * 5 * w.side, z = A.z + uz * r.t + ux * 5 * w.side;
    const g = w.body.group;
    const far = Math.hypot(x - player.x, z - player.z);
    if (far > 170) {
      // Keep the streets around the player alive: move walkers that drifted far away to a nearby street.
      for (let i = 0; i < 12; i++) {
        const n = pick(nodes), d = Math.hypot(n.x - player.x, n.z - player.z);
        if (d > 45 && d < 150) { Object.assign(r, routeFrom(n)); break; }
      }
      g.visible = false;
      return;
    }
    g.visible = !insideBuilding(x, z);
    if (!g.visible) return;
    g.position.set(x, 0, z);
    g.rotation.y = lerpAngle(g.rotation.y, Math.atan2(ux, uz), Math.min(1, 5 * dt));
    w.step += dt * 5.2;
    const swing = Math.sin(w.step) * 0.55;
    w.body.legs[0].rotation.x = swing;
    w.body.legs[1].rotation.x = -swing;
    w.body.arms[0].rotation.x = -swing * 0.7;
    w.body.arms[1].rotation.x = swing * 0.7;
  }

  // ---- pickups + delivery missions ------------------------------------------
  const pickups = [];
  for (let i = 0; i < 60; i++) {
    const n = pick(nodes);
    const m = makePickup();
    m.position.set(n.x + 3, 1.1, n.z + 3);
    scene.add(m);
    pickups.push(m);
  }
  const places = data.pois.filter((p) => !outOfWorld(p.x, p.z));
  const beacon = makeBeacon();
  scene.add(beacon);
  let mission = null;
  const newMission = () => {
    let p = null;
    for (let i = 0; i < 20 && places.length; i++) {
      p = pick(places);
      if (Math.hypot(p.x - player.x, p.z - player.z) > 250) break;
    }
    if (!p) { const n = pick(nodes); p = { name: 'Punct de livrare', x: n.x, z: n.z }; }
    mission = p;
    beacon.position.set(p.x, 0, p.z);
  };
  newMission();

  // ---- input ---------------------------------------------------------------
  const keys = new Set();
  const joy = { x: 0, y: 0 };
  let braking = false;
  addEventListener('keydown', (e) => {
    if (e.repeat) return;
    keys.add(e.code);
    if (e.code === 'KeyF' || e.code === 'Enter') toggleCar();
    if (e.code === 'KeyT') world.skip(3);
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
  const axes = () => {
    let x = joy.x, y = joy.y;
    if (keys.has('KeyW') || keys.has('ArrowUp')) y += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) y -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) x += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) x -= 1;
    return [clamp(x, -1, 1), clamp(y, -1, 1)];
  };

  let drag = null, lastLook = 0;
  canvas.addEventListener('pointerdown', (e) => { drag = { id: e.pointerId, x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    camYaw -= (e.clientX - drag.x) * 0.006;
    camPitch = clamp(camPitch + (e.clientY - drag.y) * 0.004, 0.08, 1.25);
    drag.x = e.clientX;
    drag.y = e.clientY;
    lastLook = performance.now();
  });
  const endDrag = (e) => { if (drag && drag.id === e.pointerId) drag = null; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', (e) => { camDist = clamp(camDist + Math.sign(e.deltaY), 4, 22); }, { passive: true });

  const joyEl = $('joy'), knob = joyEl.firstElementChild;
  const moveJoy = (e) => {
    const r = joyEl.getBoundingClientRect();
    let x = (e.clientX - r.left - r.width / 2) / 46, y = (e.clientY - r.top - r.height / 2) / 46;
    const m = Math.hypot(x, y);
    if (m > 1) { x /= m; y /= m; }
    joy.x = x;
    joy.y = -y;
    knob.style.transform = `translate(${x * 38}px, ${y * 38}px)`;
  };
  const endJoy = () => { joy.x = joy.y = 0; knob.style.transform = ''; };
  joyEl.addEventListener('pointerdown', (e) => { joyEl.setPointerCapture(e.pointerId); moveJoy(e); });
  joyEl.addEventListener('pointermove', (e) => { if (joyEl.hasPointerCapture(e.pointerId)) moveJoy(e); });
  joyEl.addEventListener('pointerup', endJoy);
  joyEl.addEventListener('pointercancel', endJoy);
  $('btnAct').addEventListener('pointerdown', (e) => { e.preventDefault(); toggleCar(); });
  const brakeBtn = $('btnBrake');
  brakeBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); braking = true; });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) brakeBtn.addEventListener(ev, () => { braking = false; });
  addEventListener('contextmenu', (e) => e.preventDefault());

  // ---- getting in and out of cars -------------------------------------------
  const nearestCar = () => {
    let best = null, bd = 5.5;
    for (const c of cars) {
      const d = Math.hypot(c.x - player.x, c.z - player.z);
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  };
  function toggleCar() {
    if (player.car) {
      const c = player.car;
      if (Math.abs(c.speed) > 3) return toast('Oprește mașina înainte să cobori');
      for (const side of [1, -1]) {
        const x = c.x + Math.cos(c.h) * 2.1 * side, z = c.z - Math.sin(c.h) * 2.1 * side;
        if (blocked(x, z)) continue;
        Object.assign(player, { x, z, yaw: c.h, car: null });
        c.speed = 0;
        person.group.visible = true;
        return;
      }
      return toast('Nu e loc să cobori aici');
    }
    const c = nearestCar();
    if (!c) return;
    c.ai = null;
    c.speed = 0;
    player.car = c;
    person.group.visible = false;
  }

  function carBlocked(x, z, h) {
    const fx = Math.sin(h) * 2.1, fz = Math.cos(h) * 2.1;
    return blocked(x, z) || blocked(x + fx, z + fz) || blocked(x - fx, z - fz);
  }

  function drive(car, dt) {
    const [ix, iy] = axes();
    if (iy > 0) car.speed += (car.speed < 0 ? 20 : 9) * iy * dt;
    else if (iy < 0) car.speed += (car.speed > 0 ? 20 : 6) * iy * dt;
    else car.speed -= Math.sign(car.speed) * Math.min(Math.abs(car.speed), 2.5 * dt);
    if (braking || keys.has('Space')) car.speed -= Math.sign(car.speed) * Math.min(Math.abs(car.speed), 26 * dt);
    car.speed = clamp(car.speed, -8, 30);
    car.steer += (-ix * 0.5 - car.steer) * Math.min(1, 10 * dt);
    const v = Math.abs(car.speed);
    car.h -= ix * Math.min(1, v / 4) * (2 / (1 + v / 13)) * dt * Math.sign(car.speed || 1);
    const nx = car.x + Math.sin(car.h) * car.speed * dt, nz = car.z + Math.cos(car.h) * car.speed * dt;
    if (carBlocked(nx, nz, car.h)) {
      car.speed *= -0.3;
    } else {
      car.x = nx;
      car.z = nz;
    }
    for (const o of cars) {
      if (o === car) continue;
      const dx = car.x - o.x, dz = car.z - o.z, d = Math.hypot(dx, dz);
      if (d < 2.7 && d > 0.01) {
        const px = car.x + (dx / d) * (2.7 - d), pz = car.z + (dz / d) * (2.7 - d);
        if (!carBlocked(px, pz, car.h)) { car.x = px; car.z = pz; }
        car.speed *= 0.6;
      }
    }
    player.x = car.x;
    player.z = car.z;
    if (performance.now() - lastLook > 1500 && !drag) camYaw = lerpAngle(camYaw, car.h + Math.PI, Math.min(1, 2.5 * dt));
  }

  function walk(dt) {
    const [ix, iy] = axes();
    const m = Math.hypot(ix, iy);
    if (m < 0.08) { player.step *= 0.8; return; }
    const fx = -Math.sin(camYaw), fz = -Math.cos(camYaw), rx = Math.cos(camYaw), rz = -Math.sin(camYaw);
    const k = Math.min(m, 1) / m;
    const dx = (fx * iy + rx * ix) * k, dz = (fz * iy + rz * ix) * k;
    const speed = keys.has('ShiftLeft') || keys.has('ShiftRight') || TOUCH ? 6.5 : 3.4;
    const nx = player.x + dx * speed * dt, nz = player.z + dz * speed * dt;
    if (!blocked(nx, nz)) { player.x = nx; player.z = nz; }
    else if (!blocked(nx, player.z)) player.x = nx;
    else if (!blocked(player.x, nz)) player.z = nz;
    player.yaw = lerpAngle(player.yaw, Math.atan2(dx, dz), Math.min(1, 12 * dt));
    player.step += speed * dt * 2.1 * Math.min(m, 1);
  }

  // ---- HUD -----------------------------------------------------------------
  const hud = { clock: $('clock'), money: $('money'), street: $('street'), mission: $('mission'), speed: $('speed'), hint: $('hint'), toast: $('toast'), act: $('btnAct') };
  hud.clock.addEventListener('pointerdown', (e) => { e.preventDefault(); world.skip(3); });
  let toastTimer = 0;
  function toast(text) {
    hud.toast.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { hud.toast.textContent = ''; }, 2200);
  }

  const MAP_SCALE = 0.5;
  const mapW = Math.ceil((bounds.maxX - bounds.minX) * MAP_SCALE), mapH = Math.ceil((bounds.maxZ - bounds.minZ) * MAP_SCALE);
  const atlas = document.createElement('canvas');
  atlas.width = mapW;
  atlas.height = mapH;
  {
    const g = atlas.getContext('2d');
    const path = (pts, close) => {
      g.beginPath();
      pts.forEach(([x, z], i) => g[i ? 'lineTo' : 'moveTo']((x - bounds.minX) * MAP_SCALE, (z - bounds.minZ) * MAP_SCALE));
      if (close) g.closePath();
    };
    g.fillStyle = '#e9e5d9';
    g.fillRect(0, 0, mapW, mapH);
    g.fillStyle = '#b5d59a';
    for (const p of data.greens) { path(p.pts, true); g.fill(); }
    g.fillStyle = '#8ab8d8';
    for (const p of data.waters) { path(p.pts, true); g.fill(); }
    g.lineCap = g.lineJoin = 'round';
    g.strokeStyle = '#8ab8d8';
    for (const r of data.rivers) { path(r.pts); g.lineWidth = r.width * MAP_SCALE; g.stroke(); }
    g.fillStyle = '#cfc6b4';
    for (const b of data.buildings) { path(b.pts, true); g.fill(); }
    for (const r of data.roads) {
      path(r.pts);
      g.strokeStyle = r.drivable ? '#ffffff' : '#f3efe6';
      g.lineWidth = Math.max(1.2, r.width * MAP_SCALE);
      g.stroke();
    }
  }
  const mapEl = $('map'), mg = mapEl.getContext('2d'), MS = mapEl.width;
  function drawMap() {
    const half = MS / 2, view = 150;
    const px = (player.x - bounds.minX) * MAP_SCALE, pz = (player.z - bounds.minZ) * MAP_SCALE;
    mg.fillStyle = '#e9e5d9';
    mg.fillRect(0, 0, MS, MS);
    mg.drawImage(atlas, px - view / 2, pz - view / 2, view, view, 0, 0, MS, MS);
    const k = (MS / view) * MAP_SCALE;
    mg.fillStyle = '#e0a800';
    for (const p of pickups) {
      if (!p.visible) continue;
      const x = half + (p.position.x - player.x) * k, y = half + (p.position.z - player.z) * k;
      if (x > 0 && x < MS && y > 0 && y < MS) mg.fillRect(x - 3, y - 3, 6, 6);
    }
    if (mission) {
      let dx = (mission.x - player.x) * k, dy = (mission.z - player.z) * k;
      const d = Math.hypot(dx, dy), lim = half - 14;
      if (d > lim) { dx *= lim / d; dy *= lim / d; }
      mg.beginPath();
      mg.arc(half + dx, half + dy, 10, 0, 7);
      mg.fillStyle = '#ff3b30';
      mg.fill();
      mg.lineWidth = 3;
      mg.strokeStyle = '#fff';
      mg.stroke();
    }
    const heading = player.car ? player.car.h : player.yaw;
    mg.save();
    mg.translate(half, half);
    mg.rotate(Math.PI - heading);
    mg.beginPath();
    mg.moveTo(0, -13);
    mg.lineTo(9, 10);
    mg.lineTo(0, 5);
    mg.lineTo(-9, 10);
    mg.closePath();
    mg.fillStyle = '#1565c0';
    mg.fill();
    mg.lineWidth = 2.5;
    mg.strokeStyle = '#fff';
    mg.stroke();
    mg.restore();
  }

  let hudClock = 0;
  function updateHud(dt) {
    hudClock -= dt;
    if (hudClock > 0) return;
    hudClock = 0.12;
    hud.money.textContent = player.money.toLocaleString('ro-RO') + ' lei';
    hud.street.textContent = streetAt(player.x, player.z);
    const h = world.state.hour;
    hud.clock.textContent = `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;
    const d = Math.round(Math.hypot(mission.x - player.x, mission.z - player.z));
    hud.mission.innerHTML = '';
    hud.mission.append('Livrare: ', Object.assign(document.createElement('b'), { textContent: mission.name }), ` · ${d} m`);
    hud.speed.hidden = !player.car;
    brakeBtn.hidden = !player.car;
    if (player.car) hud.speed.firstElementChild.textContent = Math.round(Math.abs(player.car.speed) * 3.6);
    hud.act.textContent = player.car ? 'Coboară' : 'Urcă';
    hud.hint.textContent = player.car ? 'F — coboară · Space — frână · T — ora' : nearestCar() ? 'F — urcă în mașină' : '';
    drawMap();
  }

  // ---- main loop -------------------------------------------------------------
  const clock = new THREE.Clock();
  let time = 0;
  function update(dt) {
    time += dt;
    if (player.car) drive(player.car, dt);
    else walk(dt);
    cars.forEach((c, i) => {
      if (c.ai) driveAI(c, dt);
      c.mesh.position.set(c.x, 0, c.z);
      c.mesh.rotation.y = c.h;
      c.spin += (c.speed * dt) / c.mesh.userData.spec.r;
      wheels.place(i, c);
    });
    for (const w of walkers) walkAI(w, dt);
    const lights = player.car ? Math.min(1, world.state.night * 3) : 0;
    headlight.intensity = 1400 * lights;
    if (lights) {
      const c = player.car, fx = Math.sin(c.h), fz = Math.cos(c.h);
      headlight.position.set(c.x + fx * 1.9, 0.9, c.z + fz * 1.9);
      headlight.target.position.set(c.x + fx * 30, 0, c.z + fz * 30);
    }
    person.group.position.set(player.x, 0, player.z);
    person.group.rotation.y = player.yaw;
    const swing = Math.sin(player.step) * 0.7;
    person.legs[0].rotation.x = swing;
    person.legs[1].rotation.x = -swing;
    person.arms[0].rotation.x = -swing * 0.8;
    person.arms[1].rotation.x = swing * 0.8;

    for (const p of pickups) {
      if (!p.visible) continue;
      p.rotation.y = time * 2;
      p.position.y = 1.1 + Math.sin(time * 3 + p.position.x) * 0.15;
      if (Math.hypot(p.position.x - player.x, p.position.z - player.z) < (player.car ? 3 : 1.6)) {
        p.visible = false;
        player.money += 100;
        player.picked++;
        toast('+100 lei');
      }
    }
    if (Math.hypot(mission.x - player.x, mission.z - player.z) < 18) {
      player.money += 500;
      player.delivered++;
      toast(`Livrat la ${mission.name} · +500 lei`);
      newMission();
    }
    beacon.material.opacity = 0.3 + Math.sin(time * 4) * 0.1;

    const dist = player.car ? camDist + 3.5 : camDist, cp = Math.cos(camPitch);
    camera.position.set(player.x + Math.sin(camYaw) * dist * cp, 1.5 + Math.sin(camPitch) * dist, player.z + Math.cos(camYaw) * dist * cp);
    camera.lookAt(player.x, 1.5, player.z);
    world.update(dt, camera, player.x, player.z);
    updateHud(dt);
  }
  // Keeps the game smooth on any GPU: lowers the render resolution (then shadows) when frames get slow,
  // and raises it again when there is headroom.
  const governor = { time: 0, frames: 0, calm: 0 };
  function govern(raw) {
    if (document.hidden || raw > 0.5) { governor.time = governor.frames = 0; return; }
    governor.time += raw;
    governor.frames++;
    if (governor.time < 1) return;
    const fps = governor.frames / governor.time;
    governor.time = governor.frames = 0;
    if (fps < 42 && quality.ratio > 0.6) {
      quality.ratio = Math.max(0.6, quality.ratio * (fps < 25 ? 0.7 : 0.85));
      governor.calm = 0;
    } else if (fps < 30 && quality.shadows) {
      quality.shadows = false;
      world.setShadows(false);
    } else if (fps > 57 && quality.ratio < MAX_RATIO && ++governor.calm >= 4) {
      quality.ratio = Math.min(MAX_RATIO, quality.ratio * 1.12);
      governor.calm = 0;
    } else return;
    renderer.setPixelRatio(quality.ratio);
    resize();
  }
  function frame() {
    const raw = clock.getDelta();
    govern(raw);
    update(Math.min(raw, 0.05));
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }

  // Small read-only/debug surface used by the automated end-to-end test.
  window.clujDrive = {
    player, cars, pickups, keys, blocked, toggleCar, quality, govern, world, walkers, memory: renderer.info.memory, counts: {
      buildings: data.buildings.length, roads: data.roads.length, trees: data.trees.length, nodes: nodes.length,
    },
    get mission() { return mission; },
    step(seconds) { for (let t = 0; t < seconds; t += 1 / 60) update(1 / 60); renderer.render(scene, camera); },
  };
  // If the GPU resets (driver crash, laptop switching graphics cards) offer a clean restart instead of a frozen picture.
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    $('hud').hidden = true;
    $('loading').hidden = false;
    $('play').hidden = true;
    $('msg').textContent = 'Placa video s-a resetat. Reîncarcă jocul.';
    $('retry').hidden = false;
    $('retry').onclick = () => location.reload();
  });
  renderer.render(scene, camera);
  return () => { clock.getDelta(); frame(); };
}

async function boot() {
  const msg = $('msg'), loading = $('loading'), play = $('play'), retry = $('retry');
  const setMsg = (t) => { msg.textContent = t; };
  retry.hidden = true;
  loading.classList.remove('done');
  try {
    const json = await loadMap(setMsg);
    setMsg('Se construiește orașul…');
    await new Promise((r) => setTimeout(r, 40));
    const run = start(parseOSM(json));
    loading.classList.add('done');
    setMsg('Gata. Bun venit în Cluj!');
    play.hidden = false;
    play.onclick = () => {
      loading.hidden = true;
      $('hud').hidden = false;
      document.body.classList.toggle('touch', TOUCH);
      run();
    };
  } catch (err) {
    console.error(err);
    loading.classList.add('done');
    setMsg(err.message || 'A apărut o eroare.');
    retry.hidden = false;
    retry.onclick = boot;
  }
}
boot();
