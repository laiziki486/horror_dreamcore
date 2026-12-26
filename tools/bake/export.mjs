// Serialises the runtime module definitions for the path tracer.
import { build } from 'esbuild';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const out = process.argv[2] ?? '/tmp/scene.bin';
await build({ entryPoints: ['src/world/modules.ts'], bundle: true, format: 'esm', platform: 'node', outfile: '/tmp/modules.mjs', logLevel: 'error' });
const M = await import(pathToFileURL('/tmp/modules.mjs').href);
const { MODULES, MOD, MAT, MAT_ALBEDO, packLightmap, LM_SIZE, PITCH, CELL_X0, CELL_X1 } = M;
const only = process.argv[3]; // optional: bake a single module by name
const LIST = only ? MODULES.filter((m) => m.name === only) : MODULES;
const chunks = [];
const f32 = (a) => chunks.push(Buffer.from(new Float32Array(a).buffer));
const i32 = (a) => chunks.push(Buffer.from(new Int32Array(a).buffer));
i32([LIST.length, LM_SIZE]);
let total = 0;
for (const m of LIST) {
  const copies = [];
  const name = m.name;
  const isCell = 'ABCDTE'.includes(name) && name.length === 1;
  const nb = name === 'T' || name === 'CORET' ? MOD.T : MOD.A;
  if (isCell) for (const k of [-3, -2, -1, 1, 2, 3]) copies.push([nb, k * PITCH, 0]);
  else if (name !== 'ROOFHOUSE') {
    for (let k = 0; k < 3; k++) { copies.push([nb, -CELL_X1 - k * PITCH, 0]); copies.push([nb, m.x1 - CELL_X0 + k * PITCH, 0]); }
  }
  const vert = [];
  if (name === 'CORE') vert.push([MOD.CORE, 0, -3], [MOD.CORE, 0, 3], [MOD.CORE, 0, 6]);
  if (name === 'CORET') vert.push([MOD.CORE, 0, m.fh], [MOD.CORE, 0, m.fh + 3]);
  if (name === 'ROOFHOUSE') vert.push([MOD.CORE, 0, -3], [MOD.CORE, 0, -6]);
  const quads = [], room = [], corr = [];
  const add = (mod, dx, dy, own, vertical) => {
    for (const p of mod.patches) {
      if (p.mat === MAT.TUBE_ROOM || p.mat === MAT.TUBE_CORR) continue;
      if (!own && p.detail) continue;
      if (vertical && p.corr) continue;
      quads.push([p.o[0] + dx, p.o[1] + dy, p.o[2], ...p.u, ...p.v, MAT_ALBEDO[p.mat]]);
    }
    if (own || vertical) for (const t of mod.roomTubes) room.push([t.a[0] + dx, t.a[1] + dy, t.a[2], t.b[0] + dx, t.b[1] + dy, t.b[2]]);
    if (!vertical) for (const t of mod.corrTubes) corr.push([t.a[0] + dx, t.a[1] + dy, t.a[2], t.b[0] + dx, t.b[1] + dy, t.b[2]]);
  };
  add(m, 0, 0, true, false);
  for (const [k, dx, dy] of copies) add(MODULES[k], dx, dy, false, false);
  for (const [k, dx, dy] of vert) add(MODULES[k], dx, dy, false, true);
  const rects = packLightmap(m);
  const live = m.patches.map((p, i) => [p, rects[i]]).filter((t) => t[1]);
  i32([quads.length, room.length, corr.length, live.length, 1]);
  f32([m.x0, m.x1]);
  for (const q of quads) f32(q);
  for (const l of room) f32(l);
  for (const l of corr) f32(l);
  for (const [p, r] of live) { f32([...p.o, ...p.u, ...p.v]); i32([r.x, r.y, r.w, r.h, p.corr ? 1 : 0]); }
  const lo = m.patches.filter((p) => !p.detail).length;
  const wall = live.reduce((a, [p, r]) => { const d = r.w / Math.hypot(...p.u); return p.lm === 1 && d > a ? d : a; }, 0);
  console.log(name, 'patches', m.patches.length, 'lod1', lo, 'texel/m', wall.toFixed(1), 'occluders', quads.length);
  total += m.patches.length;
}
fs.writeFileSync(out, Buffer.concat(chunks));
console.log('total patches', total);
