// End-to-end smoke test: boots the real page in headless Chrome against the synthetic fixture map
// and plays it (walk, hit a wall, enter a car, drive, pick up, deliver). Usage: npm run e2e
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

const ROOT = new URL('..', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = createServer(async (req, res) => {
  try {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const body = await readFile(join(ROOT, path === '/' ? 'index.html' : path));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'text/html' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(0);
const base = `http://localhost:${server.address().port}/`;
const data = process.env.MAP || 'test/fixture.json';

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const errors = [];
await mkdir(join(ROOT, 'test/shots'), { recursive: true });

async function open(viewport) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`${base}?data=${data}`);
  await page.waitForSelector('#play:not([hidden])', { timeout: 60000 });
  return page;
}

try {
  // --- desktop -------------------------------------------------------------
  const page = await open({ width: 1280, height: 720 });
  await page.screenshot({ path: join(ROOT, 'test/shots/1-loading.png') });
  await page.click('#play');
  await page.evaluate(() => window.clujDrive.step(0.2));
  const counts = await page.evaluate(() => window.clujDrive.counts);
  console.log('map', counts);
  assert.ok(counts.buildings > 20 && counts.roads > 5 && counts.nodes > 10);
  assert.equal(await page.$eval('#hud', (e) => e.hidden), false);
  await page.screenshot({ path: join(ROOT, 'test/shots/2-on-foot.png') });

  // walking with W moves the player north (camera looks north at start)
  const walked = await page.evaluate(() => {
    const g = window.clujDrive, z0 = g.player.z;
    g.keys.add('KeyW');
    g.step(2);
    g.keys.delete('KeyW');
    return z0 - g.player.z;
  });
  assert.ok(walked > 4 && walked < 8, `walked ${walked} m`);

  // buildings are solid: walking for a long time never ends up inside one
  const insideWall = await page.evaluate(() => {
    const g = window.clujDrive;
    g.keys.add('KeyW'); g.keys.add('KeyD'); g.keys.add('ShiftLeft');
    let bad = false;
    for (let i = 0; i < 40; i++) { g.step(0.5); bad ||= g.blocked(g.player.x, g.player.z); }
    g.keys.clear();
    return bad;
  });
  assert.equal(insideWall, false);

  // get into the nearest car with F, drive it, get out again
  const driven = await page.evaluate(() => {
    const g = window.clujDrive, car = g.cars[g.cars.length - 1];
    Object.assign(g.player, { x: car.x + 2, z: car.z });
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF' }));
    const entered = g.player.car === car;
    const x0 = car.x, z0 = car.z;
    g.keys.add('KeyW');
    g.step(3);
    g.keys.delete('KeyW');
    const top = car.speed;
    const moved = Math.hypot(car.x - x0, car.z - z0);
    return { entered, moved, top };
  });
  assert.ok(driven.entered, 'entered car');
  assert.ok(driven.moved > 5, `drove ${driven.moved} m`);
  // wheels turn with the distance driven and the front ones steer
  const wheels = await page.evaluate(() => {
    const g = window.clujDrive, car = g.player.car, spin = car.spin;
    g.keys.add('KeyD'); g.step(0.5); g.keys.delete('KeyD');
    return { spin, steer: car.steer };
  });
  assert.ok(wheels.spin > 10 && wheels.steer < -0.3, `spin ${wheels.spin}, steer ${wheels.steer}`);
  await page.evaluate(() => window.clujDrive.step(0.1));
  assert.equal(await page.$eval('#speed', (e) => e.hidden), false);
  await page.screenshot({ path: join(ROOT, 'test/shots/3-driving.png') });
  const left = await page.evaluate(() => {
    const g = window.clujDrive;
    g.keys.add('Space'); g.step(3); g.keys.delete('Space');
    g.toggleCar();
    return g.player.car === null && !g.blocked(g.player.x, g.player.z);
  });
  assert.ok(left, 'left car onto free ground');

  // traffic moves by itself and stays on the map
  const traffic = await page.evaluate(() => {
    const g = window.clujDrive, ai = g.cars.filter((c) => c.ai), before = ai.map((c) => [c.x, c.z]);
    g.step(4);
    return { n: ai.length, moved: ai.filter((c, i) => Math.hypot(c.x - before[i][0], c.z - before[i][1]) > 3).length };
  });
  assert.ok(traffic.moved > traffic.n * 0.7, `traffic moved ${traffic.moved}/${traffic.n}`);

  // pickups and deliveries pay out
  const paid = await page.evaluate(() => {
    const g = window.clujDrive, p = g.pickups.find((m) => m.visible), before = g.player.money;
    Object.assign(g.player, { x: p.position.x, z: p.position.z });
    g.step(0.1);
    const afterPickup = g.player.money - before;
    const first = g.mission;
    Object.assign(g.player, { x: first.x + 5, z: first.z + 5 });
    g.step(0.3);
    return { afterPickup, total: g.player.money - before, changed: g.mission !== first, hidden: !p.visible };
  });
  assert.ok(paid.afterPickup >= 100 && paid.hidden, 'pickup paid');
  assert.ok(paid.total >= 600 && paid.changed, 'delivery paid and a new one started');
  assert.match(await page.$eval('#money', (e) => e.textContent), /lei/);
  assert.match(await page.$eval('#mission', (e) => e.textContent), /Livrare: .+ m/);

  // day/night: T jumps three hours; at night the windows and lamps glow and people walk the streets
  const cycle = await page.evaluate(() => {
    const g = window.clujDrive, day = g.world.state.night;
    for (let i = 0; i < 3; i++) window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT' }));
    g.step(0.2);
    return { day, night: g.world.state.night, hour: g.world.state.hour, walkers: g.walkers.filter((w) => w.body.group.visible).length };
  });
  assert.ok(cycle.day < 0.1 && cycle.night > 0.9, `night factor ${cycle.day} -> ${cycle.night}`);
  assert.ok(cycle.walkers > 0, 'pedestrians visible');
  const nearby = await page.evaluate(() => {
    const g = window.clujDrive;
    Object.assign(g.player, { x: 300, z: -300 });
    g.step(3);
    return g.walkers.filter((w) => w.body.group.visible && Math.hypot(w.body.group.position.x - g.player.x, w.body.group.position.z - g.player.z) < 170).length;
  });
  assert.ok(nearby >= 5, `pedestrians follow the player: ${nearby}`);
  assert.match(await page.$eval('#clock', (e) => e.textContent), /^\d\d:\d\d$/);
  await page.screenshot({ path: join(ROOT, 'test/shots/5-night.png') });
  // refreshing the sky reflections over and over must not leak GPU memory
  const leak = await page.evaluate(() => {
    const g = window.clujDrive;
    const run = () => { for (let i = 0; i < 20; i++) { g.world.skip(24); g.step(0.05); } return g.memory.textures + g.memory.geometries; };
    return [run(), run()];
  });
  assert.equal(leak[0], leak[1], 'GPU resources stay constant');
  await page.evaluate(() => { window.clujDrive.world.skip(15); window.clujDrive.step(0.2); });
  await page.screenshot({ path: join(ROOT, 'test/shots/6-day.png') });

  // slow frames lower the render resolution first, then switch shadows off; it never drops below 0.6
  const adapted = await page.evaluate(() => {
    const g = window.clujDrive, start = (g.quality.ratio = 1);
    g.quality.shadows = true;
    for (let i = 0; i < 60 * 12; i++) g.govern(1 / 20);
    return { start, ratio: g.quality.ratio, shadows: g.quality.shadows, width: document.getElementById('c').width };
  });
  assert.ok(adapted.ratio < adapted.start && adapted.ratio >= 0.6, `ratio ${adapted.start} -> ${adapted.ratio}`);
  assert.equal(adapted.shadows, false);
  assert.ok(adapted.width <= 1280 * 0.61);
  await page.close();

  // --- phone ---------------------------------------------------------------
  const phone = await browser.newPage();
  await phone.emulate({ viewport: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' });
  phone.on('pageerror', (e) => errors.push(e.message));
  await phone.goto(`${base}?data=${data}`);
  await phone.waitForSelector('#play:not([hidden])', { timeout: 60000 });
  await phone.tap('#play');
  await phone.evaluate(() => window.clujDrive.step(0.2));
  const controls = await phone.evaluate(() => ['joy', 'btnAct'].map((id) => {
    const r = document.getElementById(id).getBoundingClientRect();
    return r.width > 40 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  }));
  assert.deepEqual(controls, [true, true], 'touch controls visible and on screen');
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  assert.equal(overflow, false);
  // drag the joystick up: the player walks
  const box = await (await phone.$('#joy')).boundingBox();
  const z0 = await phone.evaluate(() => window.clujDrive.player.z);
  await phone.touchscreen.touchStart(box.x + box.width / 2, box.y + box.height / 2);
  await phone.touchscreen.touchMove(box.x + box.width / 2, box.y + 6);
  await phone.evaluate(() => window.clujDrive.step(1));
  await phone.touchscreen.touchEnd();
  const z1 = await phone.evaluate(() => window.clujDrive.player.z);
  assert.ok(z0 - z1 > 3, `joystick walked ${z0 - z1} m`);
  await phone.screenshot({ path: join(ROOT, 'test/shots/4-phone.png') });

  assert.deepEqual(errors, [], 'no page errors');
  console.log('e2e ok');
} finally {
  await browser.close();
  server.close();
}
