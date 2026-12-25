// Generates a small synthetic Overpass response (same shape as the real one) used by unit and e2e tests.
import { writeFileSync } from 'node:fs';
import { unproject } from '../src/geo.js';

let id = 1;
const elements = [];
const nodeIds = new Map();
const nid = (x, z) => {
  const k = x + ',' + z;
  if (!nodeIds.has(k)) nodeIds.set(k, id++);
  return nodeIds.get(k);
};
const way = (pts, tags) => {
  elements.push({
    type: 'way', id: id++, tags,
    nodes: pts.map(([x, z]) => nid(x, z)),
    geometry: pts.map(([x, z]) => { const [lat, lon] = unproject(x, z); return { lat, lon }; }),
  });
};
const rect = (x, z, w, d) => [[x, z], [x + w, z], [x + w, z + d], [x, z + d], [x, z]];

const S = 120; // block size
for (let i = -3; i <= 3; i++) {
  const line = [];
  for (let j = -3; j <= 3; j++) line.push([j * S, i * S]);
  way(line, { highway: i === 0 ? 'primary' : 'residential', name: `Strada Est-Vest ${i + 4}` });
  way(line.map(([x, z]) => [z, x]), { highway: 'residential', name: `Strada Nord-Sud ${i + 4}`, ...(i === 2 ? { oneway: 'yes' } : {}) });
}
for (let i = -3; i < 3; i++) {
  for (let j = -3; j < 3; j++) {
    const x = j * S + 14, z = i * S + 14;
    if (i === 0 && j === 0) { way(rect(x, z, S - 28, S - 28), { leisure: 'park', name: 'Parcul de test' }); continue; }
    if (i === -1 && j === -1) { way(rect(x, z, S - 28, S - 28), { highway: 'pedestrian', area: 'yes' }); continue; }
    way(rect(x, z, 40, 40), { building: 'yes', 'building:levels': String(2 + ((i + j + 12) % 5)) });
    way(rect(x + 50, z + 46, 40, 44), { building: 'apartments', height: '24' });
  }
}
way([[-500, 200], [-100, 230], [200, 215], [500, 240]], { waterway: 'river', name: 'Someșul Mic' });
way(rect(-340, -330, 60, 40), { natural: 'water' });
for (let k = 0; k < 12; k++) {
  const [lat, lon] = unproject(20 + k * 7, 30 + (k % 4) * 15);
  elements.push({ type: 'node', id: id++, lat, lon, tags: { natural: 'tree' } });
}
[['Cafenea Test', 130, -8], ['Muzeu Test', -230, 125], ['Hotel Test', 250, -245]].forEach(([name, x, z]) => {
  const [lat, lon] = unproject(x, z);
  elements.push({ type: 'node', id: id++, lat, lon, tags: { amenity: 'cafe', name } });
});

writeFileSync(new URL('./fixture.json', import.meta.url), JSON.stringify({ elements }));
console.log(elements.length, 'elements');
