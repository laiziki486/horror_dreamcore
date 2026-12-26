import { BAYS, ROOF_Y, ROW_MAX, ROW_MIN, backInfo, bayIndexAt, cellInfo, rowAt, rowY, storeyOf } from './layout';
import { BACK_SHIFT, DEPTH, MOD, MODULES } from './modules';

/** 12 floats: L0 (xyz, strength), L1, F (ambient, seed, flicker, zone) — see GLSL_DYN */
export type LightRec = Float32Array;

const tube = (mod: number) => {
  const t = MODULES[mod].roomTubes[0];
  return t ? [(t.a[0] + t.b[0]) / 2, (t.a[1] + t.b[1]) / 2, (t.a[2] + t.b[2]) / 2] : [0, 2.2, -1];
};

/** Which tubes light a point of the building?  Cheap enough to be called for every moving object. */
export function probe(x: number, y: number, z: number, out: LightRec, o = 0) {
  out.fill(0, o, o + 12);
  const outside = z > 0.02 || z < -DEPTH || y > ROOF_Y + 2.7 || y < rowY(ROW_MIN) - 0.6;
  const bi = bayIndexAt(x);
  if (outside || bi < 0 || bi >= BAYS.length) { out[o + 11] = -1; return; }
  const b = BAYS[bi];
  if (y > ROOF_Y - 0.2) {
    if (b.kind !== 'core' || z < -3.05) { out[o + 11] = -1; return; }
    const t = tube(MOD.ROOFHOUSE);
    out.set([b.ox + t[0], ROOF_Y + t[1], t[2], 0.45, 0, 0, 0, 0, 0.18, 0.5, 0, 23], o);
    return;
  }
  const row = Math.max(ROW_MIN, Math.min(ROW_MAX, rowAt(y + 0.05))), fy = rowY(row), st = storeyOf(row);
  if (z > -2.92 && b.kind !== 'pier1' && b.kind !== 'pier2') {
    const c = cellInfo(bi, row), t = tube(c.mod);
    out.set([b.ox + t[0], fy + t[1], t[2], c.light, 0, 0, 0, 0, 0.17, c.seed, c.flicker, st], o);
    return;
  }
  if (z < -4.95 && b.kind === 'cell') {
    const c = backInfo(bi, row), t = tube(c.mod);
    out.set([b.ox + BACK_SHIFT - t[0], fy + t[1], -DEPTH - t[2], c.light, 0, 0, 0, 0, 0.17, c.seed, c.flicker, st], o);
    return;
  }
  // corridor: the two nearest ceiling tubes
  let n = 0;
  const cand: [number, number][] = [];
  for (let i = Math.max(0, bi - 2); i <= Math.min(BAYS.length - 1, bi + 2); i++) {
    const q = BAYS[i];
    const tx = q.kind === 'cell' ? q.ox + 0.655 : q.kind === 'core' ? q.x0 + 1.825 : NaN;
    if (!Number.isNaN(tx)) cand.push([Math.abs(tx - x), tx]);
  }
  cand.sort((p, q) => p[0] - q[0]);
  for (const [, tx] of cand.slice(0, 2)) { out.set([tx, fy + 2.278, -3.94, 1], o + n * 4); n++; }
  out[o + 8] = 0.18; out[o + 11] = 100 + st;
}
