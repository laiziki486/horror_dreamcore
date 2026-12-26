import * as THREE from 'three';
import { GLSL_ATMOS, GLSL_CONST, GLSL_LIGHT, GLSL_NOISE, GLSL_POWER } from '../render/common.glsl';
import { GLSL_DYN } from '../render/platform.glsl';
import { clamp, fbm3, mix, noise3, smooth } from './noise';

/**
 * "The Listener".  Faceless; the whole front of the skull is one enormous ear whose canal is ringed
 * with teeth.  It walks bent over on two legs, drops on all fours to hunt, and unfolds the ear in
 * four fleshy flaps when it hears something.
 */

type P3 = [number, number, number];
interface Bone { n: string; p: number; at: P3 }
const BONES: Bone[] = [];
const B: Record<string, number> = {};
const bone = (n: string, parent: string | null, at: P3) => { B[n] = BONES.length; BONES.push({ n, p: parent ? B[parent] : -1, at }); };
bone('pelvis', null, [0, 1.06, 0]);
bone('spine1', 'pelvis', [0, 1.2, -0.01]);
bone('spine2', 'spine1', [0, 1.4, -0.03]);
bone('chest', 'spine2', [0, 1.6, -0.04]);
bone('neck1', 'chest', [0, 1.8, -0.03]);
bone('neck2', 'neck1', [0, 1.93, -0.005]);
bone('head', 'neck2', [0, 2.05, 0.01]);
const EC: P3 = [0, 2.075, 0.09]; // centre of the ear
bone('flapT', 'head', [0, 2.12, 0.07]); bone('flapB', 'head', [0, 2.03, 0.07]); bone('flapL', 'head', [0.03, 2.075, 0.07]); bone('flapR', 'head', [-0.03, 2.075, 0.07]);
const FZ = [-0.033, -0.011, 0.011, 0.033];
for (const [s, k] of [['L', 1], ['R', -1]] as const) {
  bone('clav' + s, 'chest', [0.05 * k, 1.74, -0.02]);
  bone('ua' + s, 'clav' + s, [0.185 * k, 1.72, -0.04]);
  bone('fa' + s, 'ua' + s, [0.255 * k, 1.29, -0.05]);
  bone('hand' + s, 'fa' + s, [0.3 * k, 0.84, -0.01]);
  FZ.forEach((z, i) => { const l = [0.92, 1, 0.98, 0.86][i]; bone(`f${s}${i}a`, 'hand' + s, [0.303 * k, 0.745, z]); bone(`f${s}${i}b`, `f${s}${i}a`, [0.307 * k, 0.745 - 0.13 * l, z * 1.35]); });
  bone('th' + s, 'pelvis', [0.095 * k, 1.02, 0]);
  bone('sh' + s, 'th' + s, [0.112 * k, 0.55, 0.03]);
  bone('ft' + s, 'sh' + s, [0.115 * k, 0.09, -0.02]);
}

/* ------------------------------------------------------------------ sculpt */
export interface Prim { t: 0 | 1; a: P3; b: P3; ra: number; rb: number; bone: number; k: number; tau: number; late?: boolean; m: number }
const PR: Prim[] = [];
const cone = (bn: string, a: P3, b: P3, ra: number, rb: number, k = 0.03, tau = 0.016, late = false, m = 0) => PR.push({ t: 0, a, b, ra, rb, bone: B[bn], k, tau, late, m });
const ell = (bn: string, c: P3, r: P3, k = 0.03, tau = 0.016, late = false, m = 0) => PR.push({ t: 1, a: c, b: r, ra: 0, rb: 0, bone: B[bn], k, tau, late, m });

ell('pelvis', [0, 1.045, -0.005], [0.125, 0.085, 0.08]);
cone('spine1', [0, 1.1, 0], [0, 1.42, -0.035], 0.078, 0.066, 0.045);
ell('chest', [0, 1.62, -0.02], [0.142, 0.185, 0.098], 0.04);
cone('spine2', [0, 1.38, -0.03], [0, 1.52, -0.03], 0.068, 0.09, 0.04);
for (let i = 0; i < 21; i++) { // knobbed spine
  const y = 1.0 + i * 0.045, bn = y < 1.13 ? 'pelvis' : y < 1.3 ? 'spine1' : y < 1.5 ? 'spine2' : y < 1.77 ? 'chest' : 'neck1';
  const z = y < 1.12 ? -0.082 : y < 1.45 ? mix(-0.076, -0.098, (y - 1.12) / 0.33) : y < 1.72 ? mix(-0.098, -0.112, (y - 1.45) / 0.27) : mix(-0.112, -0.05, (y - 1.72) / 0.2);
  ell(bn, [0, y, z], [0.012, 0.017, 0.02], 0.014, 0.02);
}
for (const k of [1, -1]) {
  for (let i = 0; i < 8; i++) { // ribs
    const y = 1.755 - i * 0.043, w = 0.142 * Math.sqrt(Math.max(0.08, 1 - ((y - 1.62) / 0.2) ** 2)) + 0.003, d = 0.1 * Math.sqrt(Math.max(0.08, 1 - ((y - 1.62) / 0.2) ** 2)) + 0.003;
    let prev: P3 | null = null;
    for (let j = 0; j <= 6; j++) { const a = -1.35 + (j / 6) * (2.6 - i * 0.07), q: P3 = [k * Math.cos(a) * w, y + 0.03 - j * 0.0115, -0.02 + Math.sin(a) * d]; if (prev) cone('chest', prev, q, 0.0085, 0.0085, 0.009, 0.02); prev = q; }
  }
  cone('chest', [0.015 * k, 1.765, 0.055], [0.16 * k, 1.765, -0.01], 0.0125, 0.014, 0.014);
  ell('chest', [0.085 * k, 1.64, -0.108], [0.05, 0.085, 0.014], 0.018);
  ell('pelvis', [0.098 * k, 1.095, 0.03], [0.024, 0.034, 0.04], 0.022);
  cone('neck1', [0.05 * k, 1.75, 0.035], [0.024 * k, 1.97, 0.012], 0.0095, 0.0085, 0.012);
  const s = k > 0 ? 'L' : 'R';
  // arms
  ell('clav' + s, [0.17 * k, 1.725, -0.035], [0.043, 0.042, 0.042], 0.035);
  cone('ua' + s, [0.185 * k, 1.72, -0.04], [0.255 * k, 1.29, -0.05], 0.034, 0.022, 0.026);
  cone('ua' + s, [0.197 * k, 1.62, -0.032], [0.225 * k, 1.45, -0.038], 0.03, 0.026, 0.02);
  ell('fa' + s, [0.256 * k, 1.29, -0.055], [0.028, 0.034, 0.03], 0.02);
  cone('fa' + s, [0.255 * k, 1.28, -0.05], [0.3 * k, 0.84, -0.01], 0.024, 0.0145, 0.02);
  cone('fa' + s, [0.264 * k, 1.22, -0.04], [0.28 * k, 1.05, -0.03], 0.024, 0.02, 0.02);
  ell('hand' + s, [0.302 * k, 0.79, 0], [0.018, 0.058, 0.04], 0.016, 0.01);
  FZ.forEach((z, i) => {
    const l = [0.92, 1, 0.98, 0.86][i], y0 = 0.755, y1 = 0.745 - 0.13 * l, y2 = y1 - 0.15 * l;
    cone('hand' + s, [0.302 * k, 0.83, z * 0.5], [0.303 * k, 0.75, z], 0.007, 0.0095, 0.007, 0.006);
    cone(`f${s}${i}a`, [0.303 * k, y0, z], [0.307 * k, y1, z * 1.35], 0.0095, 0.0075, 0.007, 0.005, false, 1);
    ell(`f${s}${i}a`, [0.307 * k, y1, z * 1.35], [0.0105, 0.012, 0.0105], 0.006, 0.005, false, 1);
    cone(`f${s}${i}b`, [0.307 * k, y1, z * 1.35], [0.302 * k, y2, z * 1.55], 0.0078, 0.0022, 0.006, 0.005, false, 1);
  });
  cone('hand' + s, [0.302 * k, 0.81, 0.032], [0.296 * k, 0.735, 0.072], 0.011, 0.008, 0.01, 0.008); cone('hand' + s, [0.296 * k, 0.735, 0.072], [0.29 * k, 0.65, 0.078], 0.0078, 0.003, 0.006, 0.008, false, 1);
  // legs
  cone('th' + s, [0.095 * k, 1.01, 0], [0.112 * k, 0.55, 0.03], 0.062, 0.034, 0.035);
  ell('sh' + s, [0.112 * k, 0.55, 0.038], [0.038, 0.047, 0.036], 0.022);
  cone('sh' + s, [0.112 * k, 0.53, 0.025], [0.115 * k, 0.09, -0.02], 0.034, 0.02, 0.022);
  ell('sh' + s, [0.115 * k, 0.4, -0.008], [0.032, 0.1, 0.034], 0.022);
  ell('ft' + s, [0.115 * k, 0.085, -0.02], [0.027, 0.028, 0.03], 0.016);
  cone('ft' + s, [0.115 * k, 0.045, -0.045], [0.122 * k, 0.03, 0.1], 0.03, 0.02, 0.02);
  for (let i = 0; i < 4; i++) cone('ft' + s, [(0.1 + i * 0.016) * k, 0.026, 0.09], [(0.092 + i * 0.024) * k, 0.012, 0.185 - Math.abs(i - 1) * 0.013], 0.012, 0.005, 0.008, 0.01, false, 1);
}
cone('neck1', [0, 1.74, -0.03], [0, 1.95, -0.008], 0.043, 0.033, 0.03);
cone('neck2', [0, 1.92, -0.01], [0, 2.03, 0], 0.033, 0.04, 0.02);
ell('head', [0, 2.095, -0.018], [0.076, 0.112, 0.088], 0.022);
ell('head', [0, 2.075, 0.055], [0.118, 0.172, 0.052], 0.02); // back of the conch
/* everything below is added after the bowl and the canal have been carved */
{
  const rim: P3[] = [];
  for (let i = 0; i <= 26; i++) { const a = (i / 26) * 6.2832, w = 1 + 0.045 * Math.sin(a * 3 + 1) + 0.03 * Math.sin(a * 7); rim.push([Math.cos(a) * 0.119 * w, EC[1] + Math.sin(a) * 0.17 * w, 0.098 + 0.014 * Math.sin(a * 2 + 0.6)]); }
  for (let i = 0; i < 26; i++) cone('head', rim[i], rim[i + 1], 0.0135 + 0.003 * Math.sin(i * 1.7), 0.0135 + 0.003 * Math.sin((i + 1) * 1.7), 0.007, 0.01, true, 2);
  // whorls: a spiral ridge sinking into the canal
  let prev: P3 | null = null;
  for (let i = 0; i <= 54; i++) { const f = i / 54, a = 1.9 - f * 11.6, r = mix(0.096, 0.03, Math.pow(f, 0.8)); const q: P3 = [Math.cos(a) * r * 0.92, EC[1] - 0.004 + Math.sin(a) * r * 1.36 * mix(1, 0.8, f), mix(0.092, 0.052, Math.pow(f, 0.7))]; if (prev) cone('head', prev, q, mix(0.0125, 0.0062, f), mix(0.0125, 0.0062, f), 0.005, 0.01, true, 2); prev = q; }
  for (let i = 0; i < 17; i++) { const a = (i / 17) * 6.2832 + 0.2, l = 0.7 + 0.5 * Math.abs(Math.sin(i * 5.3)); cone('head', [Math.cos(a) * 0.027, EC[1] - 0.01 + Math.sin(a) * 0.033, 0.048], [Math.cos(a) * 0.027 * (1 - 0.62 * l), EC[1] - 0.01 + Math.sin(a) * 0.033 * (1 - 0.62 * l), 0.056 + 0.022 * l], 0.0042, 0.0009, 0.002, 0.01, true, 3); }
}

export function dPrim(p: Prim, x: number, y: number, z: number): number {
  if (p.t === 1) {
    const qx = (x - p.a[0]) / p.b[0], qy = (y - p.a[1]) / p.b[1], qz = (z - p.a[2]) / p.b[2], k0 = Math.sqrt(qx * qx + qy * qy + qz * qz);
    const gx = qx / p.b[0], gy = qy / p.b[1], gz = qz / p.b[2], k1 = Math.sqrt(gx * gx + gy * gy + gz * gz);
    return k1 < 1e-9 ? -Math.min(...p.b) : (k0 * (k0 - 1)) / k1;
  }
  const bx = p.b[0] - p.a[0], by = p.b[1] - p.a[1], bz = p.b[2] - p.a[2], ax = x - p.a[0], ay = y - p.a[1], az = z - p.a[2];
  const h = clamp((ax * bx + ay * by + az * bz) / (bx * bx + by * by + bz * bz), 0, 1);
  return Math.hypot(ax - bx * h, ay - by * h, az - bz * h) - (p.ra + (p.rb - p.ra) * h);
}
export const smin = (a: number, b: number, k: number) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
export const smax = (a: number, b: number, k: number) => -smin(-a, -b, k);
const BOWL: Prim = { t: 1, a: [0, EC[1], 0.142], b: [0.104, 0.153, 0.088], ra: 0, rb: 0, bone: 0, k: 0, tau: 0, m: 0 };
const CANAL: Prim = { t: 0, a: [0, EC[1] - 0.01, 0.12], b: [0, EC[1] - 0.012, -0.04], ra: 0.031, rb: 0.017, bone: 0, k: 0, tau: 0, m: 0 };
const EARLY = PR.filter((p) => !p.late), LATE = PR.filter((p) => p.late);
function field(e: Prim[], l: Prim[], x: number, y: number, z: number): number {
  let d = 1;
  for (const p of e) d = smin(d, dPrim(p, x, y, z), p.k);
  if (y > 1.85 && z > -0.08) { d = smax(d, -dPrim(BOWL, x, y, z), 0.008); d = smax(d, -dPrim(CANAL, x, y, z), 0.008); }
  for (const p of l) d = smin(d, dPrim(p, x, y, z), p.k);
  return d;
}

/** naive surface nets over a dense grid */
export function nets(F: Float32Array, NX: number, NY: number, NZ: number, x0: number, y0: number, z0: number, st: number) {
  const id = (i: number, j: number, k: number) => (k * NY + j) * NX + i;
  const vid = new Int32Array(NX * NY * NZ).fill(-1), pos: number[] = [], idx: number[] = [];
  const C = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const E = [[0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3], [2, 6], [3, 7], [4, 5], [4, 6], [5, 7], [6, 7]];
  for (let k = 0; k < NZ - 1; k++) for (let j = 0; j < NY - 1; j++) for (let i = 0; i < NX - 1; i++) {
    const v = C.map((c) => F[id(i + c[0], j + c[1], k + c[2])]);
    let m = 0; for (let q = 0; q < 8; q++) if (v[q] < 0) m |= 1 << q;
    if (m === 0 || m === 255) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [a, b] of E) if (v[a] < 0 !== v[b] < 0) { const t = v[a] / (v[a] - v[b]); sx += C[a][0] + (C[b][0] - C[a][0]) * t; sy += C[a][1] + (C[b][1] - C[a][1]) * t; sz += C[a][2] + (C[b][2] - C[a][2]) * t; n++; }
    vid[id(i, j, k)] = pos.length / 3; pos.push(x0 + (i + sx / n) * st, y0 + (j + sy / n) * st, z0 + (k + sz / n) * st);
  }
  for (let k = 1; k < NZ - 1; k++) for (let j = 1; j < NY - 1; j++) for (let i = 1; i < NX - 1; i++) {
    const a = F[id(i, j, k)] < 0;
    const face = (b: boolean, p: number, q: number, r: number, s: number) => { if (p < 0 || q < 0 || r < 0 || s < 0) return; if (b) idx.push(p, q, r, p, r, s); else idx.push(p, r, q, p, s, r); };
    if (a !== F[id(i + 1, j, k)] < 0) face(a, vid[id(i, j - 1, k - 1)], vid[id(i, j, k - 1)], vid[id(i, j, k)], vid[id(i, j - 1, k)]);
    if (a !== F[id(i, j + 1, k)] < 0) face(a, vid[id(i - 1, j, k - 1)], vid[id(i - 1, j, k)], vid[id(i, j, k)], vid[id(i, j, k - 1)]);
    if (a !== F[id(i, j, k + 1)] < 0) face(a, vid[id(i - 1, j - 1, k)], vid[id(i, j - 1, k)], vid[id(i, j, k)], vid[id(i - 1, j, k)]);
  }
  return { pos, idx };
}

/** `headOnly` cuts the skull off at the neck (used for the odd mannequin) */
export function sculptCreature(headOnly = false): THREE.BufferGeometry {
  const st = 0.0082, x0 = headOnly ? -0.172 : -0.4, y0 = headOnly ? 1.9 : -0.02, z0 = headOnly ? -0.14 : -0.2, NX = headOnly ? 43 : 98, NY = headOnly ? 50 : 285, NZ = headOnly ? 42 : 56, BL = 7;
  const F = new Float32Array(NX * NY * NZ).fill(1);
  const id = (i: number, j: number, k: number) => (k * NY + j) * NX + i;
  const R = st * BL * 0.87 + 0.004;
  for (let bk = 0; bk < NZ; bk += BL) for (let bj = 0; bj < NY; bj += BL) for (let bi = 0; bi < NX; bi += BL) {
    const cx = x0 + (bi + BL / 2) * st, cy = y0 + (bj + BL / 2) * st, cz = z0 + (bk + BL / 2) * st;
    const near = (L: Prim[], m: number) => L.filter((p) => dPrim(p, cx, cy, cz) < R + p.k + m);
    const e = near(EARLY, 0.02), l = near(LATE, 0.006);
    if (!e.length && !l.length) continue;
    if (Math.abs(field(e, l, cx, cy, cz)) > R + 0.05) { const s = Math.sign(field(e, l, cx, cy, cz)); if (s < 0) for (let k = bk; k < Math.min(NZ, bk + BL); k++) for (let j = bj; j < Math.min(NY, bj + BL); j++) for (let i = bi; i < Math.min(NX, bi + BL); i++) F[id(i, j, k)] = -1; continue; }
    for (let k = bk; k < Math.min(NZ, bk + BL); k++) for (let j = bj; j < Math.min(NY, bj + BL); j++) for (let i = bi; i < Math.min(NX, bi + BL); i++) {
      const x = x0 + i * st, y = y0 + j * st, z = z0 + k * st;
      let d = field(e, l, x, y, z);
      if (Math.abs(d) < 0.03 && y < 1.88) d += 0.0032 * fbm3(x * 26, y * 17, z * 26, 3) + 0.0014 * noise3(x * 75, y * 40, z * 75);
      F[id(i, j, k)] = d;
    }
  }
  const { pos, idx } = nets(F, NX, NY, NZ, x0, y0, z0, st);
  const nv = pos.length / 3, g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(nv > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  g.computeVertexNormals();
  const N = g.attributes.normal, si = new Uint16Array(nv * 4), sw = new Float32Array(nv * 4), ma = new Float32Array(nv * 4);
  const W = new Float32Array(BONES.length);
  for (let i = 0; i < nv; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    W.fill(0);
    let mat = 0, best = 1;
    for (const p of PR) { const d = dPrim(p, x, y, z); if (d < 0.1) W[p.bone] += Math.exp(-Math.max(d, 0) / p.tau); if (d < best) { best = d; mat = p.m; } }
    // ear flaps
    const ex = x / 0.119, ey = (y - EC[1]) / 0.17, er = Math.hypot(ex, ey);
    if (y > 1.86 && z > 0.02 && er < 1.4) {
      const t = smooth(0.34, 0.8, er) * smooth(0.025, 0.06, z), a = Math.atan2(ey, ex), hw = W.reduce((s, w) => s + w, 0) || 1;
      if (t > 0) { const f = [Math.max(0, Math.sin(a)), Math.max(0, -Math.sin(a)), Math.max(0, Math.cos(a)), Math.max(0, -Math.cos(a))].map((v) => v ** 7), s = f.reduce((p, q) => p + q, 1e-6); for (let q = 0; q < W.length; q++) W[q] *= 1 - t; for (let q = 0; q < 4; q++) W[B.flapT + q] += (hw * t * f[q]) / s; }
    }
    const top = Array.from(W.keys()).sort((p, q) => W[q] - W[p]).slice(0, 4), sum = top.reduce((s, q) => s + W[q], 0) || 1;
    top.forEach((q, k) => { si[i * 4 + k] = q; sw[i * 4 + k] = W[q] / sum; });
    const nx = N.getX(i), ny = N.getY(i), nz = N.getZ(i);
    let ao = 1; for (const s of [0.012, 0.03, 0.06]) { const d = field(EARLY, y > 1.85 ? LATE : [], x + nx * s, y + ny * s, z + nz * s); ao -= clamp(1 - d / s, 0, 1) * 0.3; }
    const inner = y > 1.86 && er < 1.02 && z > -0.02 ? smooth(1.02, 0.72, er) * smooth(-0.2, 0.2, nz + 0.3) : 0;
    const ext = mat === 1 ? 1 : Math.max(smooth(0.98, 0.72, y) * (Math.abs(x) > 0.24 ? 1 : 0), smooth(0.25, 0.02, y));
    ma.set([inner, ext, clamp(ao, 0.12, 1), mat === 3 ? 1 : 0], i * 4);
  }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4)); g.setAttribute('aMask', new THREE.BufferAttribute(ma, 4));
  return g;
}

/* ------------------------------------------------------------------ material */
const VERT = /* glsl */ `
in vec4 aMask;
out vec3 vW; out vec3 vN; out vec3 vR; out vec4 vMask; out vec3 vRN;
#include <skinning_pars_vertex>
void main(){
  vec3 transformed = position, objectNormal = normal;
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <skinning_vertex>
  vec4 w = modelMatrix * vec4(transformed, 1.0);
  vW = w.xyz; vN = mat3(modelMatrix) * objectNormal; vR = position; vRN = normal; vMask = aMask;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const FRAG = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2DShadow;
in vec3 vW; in vec3 vN; in vec3 vR; in vec4 vMask; in vec3 vRN;
out vec4 outColor;
uniform sampler2D tBrokenN, tPaintD, tPaintN;
uniform vec4 iL0, iL1, iF; uniform float uRage;
${GLSL_CONST}
${GLSL_ATMOS}
${GLSL_NOISE}
${GLSL_LIGHT}
${GLSL_POWER}
${GLSL_DYN}
void main(){
  vec3 N = normalize(vN), V = normalize(cameraPosition - vW), n0 = normalize(vRN);
  vec3 w = pow(abs(n0), vec3(4.0)); w /= w.x + w.y + w.z;
  vec3 p = vR;
  vec3 a = texture(tBrokenN, p.zy * 2.6).rgb, b = texture(tBrokenN, p.xz * 2.6).rgb, c = texture(tBrokenN, p.xy * 2.6).rgb;
  vec3 d = vec3(0.0, a.y - 0.5, a.x - 0.5) * w.x + vec3(b.x - 0.5, 0.0, b.y - 0.5) * w.y + vec3(c.x - 0.5, c.y - 0.5, 0.0) * w.z;
  float m1 = fbm2(p.xy * 5.0 + p.z * 3.0), m2 = fbm2(p.zy * 13.0 + p.x * 9.0), m3 = fbm2(vec2(p.x * 40.0 + p.z * 31.0, p.y * 11.0));
  float inner = vMask.x, ext = vMask.y, ao = vMask.z, tooth = vMask.w;
  Nn_: ;
  vec3 Nn = normalize(N + d * mix(1.5, 0.5, inner));
  // skin the colour of old distemper; it flakes like the walls do
  vec3 skin = mix(vec3(0.315, 0.325, 0.272), vec3(0.205, 0.215, 0.185), smoothstep(0.35, 0.7, m1));
  float flake = smoothstep(0.60, 0.615, m1 * 0.6 + m2 * 0.4 + 0.04 * ext);
  skin = mix(skin, vec3(0.105, 0.085, 0.07), flake);
  skin *= 0.78 + 0.45 * m3;
  float vein = 1.0 - smoothstep(0.0, 0.035, abs(fbm2(p.xy * 9.0 + p.z * 7.0 + 31.0) - 0.5)); skin = mix(skin, vec3(0.10, 0.105, 0.125), vein * 0.45 * (1.0 - flake));
  skin = mix(skin, vec3(0.046, 0.040, 0.035) * (0.7 + 0.7 * m2), ext * 0.86);
  float er = length((p.xy - vec2(0.0, 2.072)) / vec2(0.104, 0.153));
  vec3 flesh = mix(vec3(0.225, 0.040, 0.032), vec3(0.075, 0.010, 0.010), smoothstep(0.3, 0.75, m2)) * (0.75 + 0.5 * m3);
  // cartilage: raw and pale at the rim, bleeding towards the canal
  vec3 cart = mix(vec3(0.40, 0.235, 0.185), vec3(0.24, 0.085, 0.07), smoothstep(0.35, 0.7, m2)) * (0.7 + 0.5 * m3);
  flesh = mix(flesh, cart, smoothstep(0.38, 0.80, er + 0.18 * (m1 - 0.5)));
  float depth = 1.0 - smoothstep(0.0, 0.055, length((p.xy - vec2(0.0, 2.065)) * vec2(1.0, 0.85)) - 0.004);
  flesh = mix(flesh, vec3(0.006, 0.002, 0.002), depth * (1.0 - smoothstep(0.03, 0.05, p.z)));
  vec3 alb = mix(skin, flesh, inner); alb = mix(alb, vec3(0.42, 0.37, 0.26), tooth);
  float rough = mix(mix(0.62, 0.34, smoothstep(0.45, 0.75, m2)), 0.17, inner); rough = mix(rough, 0.3, tooth);
  float f0 = 0.045;
  vec3 col;
  if (iF.w > -0.5) col = dynLight(vW, Nn, V, alb, rough, f0, iL0, iL1, iF, 0.18) * ao + alb * 0.002;
  else col = alb * outdoorAmbient(vW, Nn) * ao * 2.8 + lampLight(vW, Nn, V, alb, rough, f0) * mix(1.0, ao, 0.7);
  col += flashlight(vW, Nn, V, alb, rough, f0) * mix(ao, 1.0, 0.25) + cabLight(vW, Nn, V, alb, rough, f0) * ao;
  col += vec3(0.30, 0.02, 0.012) * inner * uRage * (0.02 + 0.10 * depth);
  outColor = vec4(col, 1.0);
}`.replace('  Nn_: ;\n', '');

/* ------------------------------------------------------------------ rig */
export interface Pose {
  /** 0 upright .. 1 on all fours */
  quad: number;
  /** ear flaps 0..1 */
  open: number;
  /** arms raised against the light */
  shield: number;
  /** dangling / thrashing in mid air */
  flail: number;
  /** head tilt while listening */
  tilt: number;
  /** reaching for the camera */
  reach: number;
  speed: number;
  /** wall the trailing hand touches: -1, 0, 1 */
  wall: number;
  /** hanging by the hands from `grip` */
  hang: number;
}

interface Foot { w: THREE.Vector3; from: THREE.Vector3; to: THREE.Vector3; t: number; dur: number }

const v0 = new THREE.Vector3(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), q0 = new THREE.Quaternion(), q1 = new THREE.Quaternion(), e0 = new THREE.Euler(), m0 = new THREE.Matrix4();

export class Creature {
  root = new THREE.Group();
  mesh: THREE.SkinnedMesh;
  material: THREE.ShaderMaterial;
  bones: THREE.Bone[];
  pos = new THREE.Vector3(); yaw = 0;
  pose: Pose = { quad: 0, open: 0, shield: 0, flail: 0, tilt: 0, reach: 0, speed: 0, wall: 0, hang: 0 };
  private cur: Pose = { ...this.pose };
  private feet: Foot[] = [];
  private t = 0; private gait = 0;
  private vel = new THREE.Vector3(); private prev = new THREE.Vector3();
  /** height of the floor below a point */
  ground: (x: number, y: number, z: number) => number = (_x, y) => y;
  headWorld = new THREE.Vector3();
  onStep: (speed: number) => void = () => {};
  /** world positions the hands hold on to (left, right) and how firmly */
  grip = [new THREE.Vector3(), new THREE.Vector3()]; gripK = [0, 0];
  /** orientation override while a physics body drives it */
  free: THREE.Quaternion | null = null;
  /** crawling on a wall: full orientation of the body (its up = wall normal) */
  climb: THREE.Quaternion | null = null; private rootQ = new THREE.Quaternion(); private clK = 0;

  constructor(uniforms: Record<string, THREE.IUniform>) {
    this.material = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, uniforms: { ...uniforms, iL0: { value: new THREE.Vector4() }, iL1: { value: new THREE.Vector4() }, iF: { value: new THREE.Vector4(0, 0, 0, -1) }, uRage: { value: 0 } } });
    this.bones = BONES.map((b) => { const o = new THREE.Bone(); o.name = b.n; return o; });
    BONES.forEach((b, i) => { const o = this.bones[i]; if (b.p >= 0) { const q = BONES[b.p].at; o.position.set(b.at[0] - q[0], b.at[1] - q[1], b.at[2] - q[2]); this.bones[b.p].add(o); } else o.position.set(...b.at); });
    this.mesh = new THREE.SkinnedMesh(sculptCreature(), this.material);
    this.mesh.add(this.bones[0]);
    this.mesh.bind(new THREE.Skeleton(this.bones));
    this.mesh.frustumCulled = false;
    this.root.add(this.mesh);
    for (let i = 0; i < 4; i++) this.feet.push({ w: new THREE.Vector3(), from: new THREE.Vector3(), to: new THREE.Vector3(), t: 1, dur: 0.3 });
  }

  place(p: THREE.Vector3, yaw: number) { this.pos.copy(p); this.prev.copy(p); this.yaw = yaw; this.climb = null; this.clK = 0; this.rootQ.setFromEuler(e0.set(0, yaw, 0)); this.vel.set(0, 0, 0); this.feet.forEach((f, i) => { this.ideal(i, f.w); f.t = 1; }); }

  private ideal(i: number, out: THREE.Vector3) {
    const side = i % 2 ? -1 : 1, front = i >= 2, q = this.cur.quad;
    const lx = side * (front ? 0.2 : mix(0.105, 0.17, q)), lz = front ? 0.62 : mix(0.02, -0.18, q);
    return out.set(lx, 0, lz).applyQuaternion(this.rootQ).add(this.pos);
  }

  update(dt: number) {
    this.t += dt;
    const c = this.cur, p = this.pose, k = (r: number) => 1 - Math.exp(-dt * r);
    c.quad += (p.quad - c.quad) * k(7); c.open += (p.open - c.open) * k(p.open > c.open ? 16 : 5); c.shield += (p.shield - c.shield) * k(9); c.flail += (p.flail - c.flail) * k(8); c.tilt += (p.tilt - c.tilt) * k(4); c.reach += (p.reach - c.reach) * k(18); c.speed += (p.speed - c.speed) * k(8); c.wall += (p.wall - c.wall) * k(3); c.hang += (p.hang - c.hang) * k(9);
    if (dt > 0) { v0.copy(this.pos).sub(this.prev).divideScalar(dt); this.vel.lerp(v0, k(12)); this.prev.copy(this.pos); }
    const t = this.t, bones = this.bones, sp = Math.min(6, this.vel.length()), quad = c.quad;
    this.root.position.copy(this.pos);
    if (this.free) this.root.quaternion.copy(this.free); else {
      this.clK += ((this.climb ? 1 : 0) - this.clK) * k(6); q0.setFromEuler(e0.set(0, this.yaw, 0)); if (this.climb) q0.copy(this.climb);
      if (this.climb || this.clK > 0.04) this.rootQ.slerp(q0, k(11)); else this.rootQ.copy(q0);
      this.root.quaternion.copy(this.rootQ);
    }

    /* stepping */
    const dur = clamp(0.40 - sp * 0.052, 0.13, 0.4), stride = clamp(0.13 + sp * 0.115, 0.13, 0.62);
    const pairs = quad > 0.5 ? [[0, 3], [1, 2]] : [[0], [1]];
    if (c.flail < 0.5 && c.hang < 0.5) {
      const swinging = this.feet.some((f, i) => f.t < 0.72 && (quad > 0.5 || i < 2));
      if (!swinging) {
        for (let a = 0; a < 2; a++) {
          const g = pairs[(this.gait + a) % 2];
          if (g.some((i) => this.ideal(i, v0).distanceTo(this.feet[i].w) > stride)) {
            for (const i of g) { const f = this.feet[i]; f.from.copy(f.w); this.ideal(i, f.to).addScaledVector(this.vel, dur * 1.25); if (!this.climb && this.clK < 0.3) { f.to.y = this.ground(f.to.x, this.pos.y + 0.35, f.to.z); if (Math.abs(f.to.y - this.pos.y) > 0.7) f.to.y = this.pos.y; } f.t = 0; f.dur = dur; }
            this.gait = (this.gait + a + 1) % 2; this.onStep(sp); break;
          }
        }
      }
      for (const [i, f] of this.feet.entries()) {
        if (f.t < 1) { f.t = Math.min(1, f.t + dt / f.dur); const e = f.t * f.t * (3 - 2 * f.t); f.w.lerpVectors(f.from, f.to, e); f.w.addScaledVector(v1.set(0, 1, 0).applyQuaternion(this.rootQ), Math.sin(f.t * Math.PI) * (0.07 + sp * 0.03)); }
        else if (this.ideal(i, v0).distanceTo(f.w) > 1.3) f.w.copy(v0);
      }
    }

    /* torso */
    const br = Math.sin(t * 1.6) * 0.018, nz = (s: number, f = 1) => noise3(t * f, s, 0.5), jit = c.shield * 0.05 + c.flail * 0.2 + c.open * 0.02;
    const bobP = Math.sin(this.feet[0].t * Math.PI) - Math.sin(this.feet[1].t * Math.PI);
    const pel = bones[B.pelvis];
    pel.position.set(bobP * 0.02 * (1 - quad), mix(0.93, 0.74, quad) - c.shield * 0.12 + 0.02 * Math.abs(bobP) - quad * Math.min(0.05, sp * 0.01), mix(-0.06, -0.12, quad));
    const hg = c.hang, un = 1 - hg * 0.82;
    const lean = mix(mix(0.30, 1.12, quad) + c.shield * 0.12 - c.reach * 0.2, -0.05 + 0.08 * Math.sin(t * 2.6), hg);
    e0.set(lean + br, nz(1, 7) * jit, bobP * 0.05 * (1 - quad) + nz(2, 8) * jit); pel.quaternion.setFromEuler(e0);
    const rot = (n: string, x: number, y = 0, z = 0) => bones[B[n]].quaternion.setFromEuler(e0.set(x, y, z));
    rot('spine1', mix(0.12, 0.06, quad) * un + br, nz(3, 6) * jit * 1.4, 0);
    rot('spine2', mix(0.24, 0.1, quad) * un - br, 0.05 * Math.sin(t * 0.7) + nz(4, 7) * jit * 1.4, 0);
    rot('chest', mix(0.30, 0.02, quad) * un + c.shield * 0.2, 0.06 * Math.sin(t * 0.53 + 1) + nz(5, 6) * jit * 1.6, nz(6, 7) * jit);
    const tw = nz(9, 0.7) * 0.35 * (1 - quad) + (nz(10, 9) > 0.72 ? 0.25 : 0);
    rot('neck1', mix(-0.34, -0.55, quad) * un + c.shield * 0.5 - c.reach * 0.3, tw * 0.5, c.tilt * 0.35);
    rot('neck2', mix(-0.30, -0.42, quad) * un + c.shield * 0.35, tw * 0.5, c.tilt * 0.45);
    rot('head', mix(-0.28, -0.36, quad) * un + c.shield * 0.45 + nz(12, 3) * 0.08, tw + nz(13, 8) * jit * 2, c.tilt * 0.5 + nz(14, 1.1) * 0.12);
    const o = c.open * (0.95 + 0.14 * Math.sin(t * 31) * c.open), pulse = 0.04 * Math.sin(t * 2.3);
    rot('flapT', -o * 0.95 - pulse); rot('flapB', o * 0.95 + pulse); rot('flapL', 0, o * 0.95 + pulse); rot('flapR', 0, -o * 0.95 - pulse);

    pel.updateMatrixWorld(true); // bones live under root -> mesh
    this.root.updateMatrixWorld(true);
    const inv = m0.copy(this.root.matrixWorld).invert();
    const M = (n: string) => bones[B[n]].matrixWorld;
    const model = (n: string, out: THREE.Vector3) => out.setFromMatrixPosition(M(n)).applyMatrix4(inv);
    const iq = q1.copy(this.root.quaternion).invert().clone();
    const quatOf = (n: string, out: THREE.Quaternion) => { M(n).decompose(v2, out, new THREE.Vector3()); return out.premultiply(iq); };

    const limb = (up: string, lo: string, end: string, target: THREE.Vector3, pole: THREE.Vector3) => {
      const bu = BONES[B[up]], bl = BONES[B[lo]], be = BONES[B[end]];
      const r1 = new THREE.Vector3(bl.at[0] - bu.at[0], bl.at[1] - bu.at[1], bl.at[2] - bu.at[2]), r2 = new THREE.Vector3(be.at[0] - bl.at[0], be.at[1] - bl.at[1], be.at[2] - bl.at[2]);
      const L1 = r1.length(), L2 = r2.length(), S = model(up, new THREE.Vector3()), D = target.clone().sub(S);
      const d = clamp(D.length(), Math.abs(L1 - L2) + 0.02, L1 + L2 - 0.004); D.normalize();
      const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
      const pp = pole.clone().addScaledVector(D, -pole.dot(D)).normalize(), E = S.clone().addScaledVector(D, a).addScaledVector(pp, h), T = S.clone().addScaledVector(D, d);
      const Qp = quatOf(BONES[bu.p].n, new THREE.Quaternion());
      const w1 = new THREE.Quaternion().setFromUnitVectors(r1.clone().normalize().applyQuaternion(Qp), E.clone().sub(S).normalize()).multiply(Qp);
      bones[B[up]].quaternion.copy(Qp.clone().invert().multiply(w1));
      const w2 = new THREE.Quaternion().setFromUnitVectors(r2.clone().normalize().applyQuaternion(w1), T.clone().sub(E).normalize()).multiply(w1);
      bones[B[lo]].quaternion.copy(w1.clone().invert().multiply(w2));
      return w2;
    };

    /* legs */
    for (const [i, s, sd] of [[0, 'L', 1], [1, 'R', -1]] as const) {
      const tg = this.feet[i].w.clone().applyMatrix4(inv); tg.y += 0.09;
      if (c.flail > 0.01) tg.lerp(v0.set(sd * 0.14 + 0.18 * nz(20 + i, 2.7), 0.22 + 0.28 * nz(22 + i, 3.1), 0.05 + 0.35 * nz(24 + i, 2.9)), c.flail);
      if (hg > 0.01) tg.lerp(v0.set(sd * 0.12 + 0.07 * nz(70 + i, 2.1), 0.16 + 0.2 * Math.max(0, nz(72 + i, 1.7)), -0.02 + 0.2 * nz(74 + i, 1.9)), hg * (1 - c.flail));
      const w = limb('th' + s, 'sh' + s, 'ft' + s, tg, v1.set(sd * mix(0.15, 0.55, quad), 0.1, 1));
      const lift = this.feet[i].t < 1 ? Math.sin(this.feet[i].t * Math.PI) * 0.5 : 0;
      bones[B['ft' + s]].quaternion.copy(w.clone().invert()).multiply(q0.setFromEuler(e0.set(mix(lift, 0.8, c.flail), sd * 0.12, 0)));
    }
    /* arms */
    const head = model('head', new THREE.Vector3());
    for (const [i, s, sd] of [[2, 'L', 1], [3, 'R', -1]] as const) {
      const sway = Math.sin(t * 1.1 + i) * 0.03, wal = Math.max(0, c.wall * sd);
      const tg = new THREE.Vector3(sd * mix(0.34, 0.72, wal), mix(0.66, 1.12, wal) + sway + bobP * sd * -0.02, mix(0.30, 0.42, wal) + sway - bobP * sd * 0.13 * Math.min(1, sp));
      if (quad > 0.01) { v0.copy(this.feet[i].w).applyMatrix4(inv); v0.y += 0.30; tg.lerp(v0, quad); }
      if (c.shield > 0.01) tg.lerp(v0.set(sd * 0.075 + nz(30 + i, 11) * 0.02, head.y + 0.03 + nz(32 + i, 12) * 0.03, head.z + 0.27), c.shield);
      if (c.reach > 0.01) tg.lerp(v0.set(sd * 0.24, head.y - 0.12, head.z + 0.62), c.reach);
      if (c.flail > 0.01) tg.lerp(v0.set(sd * 0.45 + 0.45 * nz(40 + i, 2.6), 1.35 + 0.65 * nz(42 + i, 3.0), 0.25 + 0.6 * nz(44 + i, 2.8)), c.flail);
      const gk = this.gripK[i - 2]; if (gk > 0.01) tg.lerp(v0.copy(this.grip[i - 2]).applyMatrix4(inv), gk);
      const w = limb('ua' + s, 'fa' + s, 'hand' + s, tg, v1.set(sd * mix(0.75, 1, c.shield), mix(-0.2, 0.55, quad) - c.shield * 0.6, mix(-1, -0.5, quad)));
      const flat = quad * (1 - c.flail);
      const hx = mix(0.1, -1.25, flat) + c.shield * 0.3 - c.reach * 0.9;
      bones[B['hand' + s]].quaternion.setFromEuler(e0.set(hx, sd * mix(0.2, 0, flat), sd * (0.1 - 0.5 * wal)));
      if (c.shield > 0.4) { const want = q0.setFromUnitVectors(v0.set(0, -1, 0), v1.set(-sd * 0.16, 0.95, 0.16).normalize()); bones[B['hand' + s]].quaternion.slerp(w.clone().invert().multiply(want), c.shield); }
      if (gk > 0.3) { const want = q0.setFromUnitVectors(v0.set(0, -1, 0), v1.set(sd * 0.04, -0.22, 1).normalize()); bones[B['hand' + s]].quaternion.slerp(w.clone().invert().multiply(want), gk); }
      for (let f = 0; f < 4; f++) {
        const cu = gk > 0.3 ? 0.42 + 0.1 * nz(80 + f + i * 3, 3) : mix(0.18 + 0.12 * nz(50 + f + i * 7, 1.3), -0.25, Math.max(c.shield, wal)) + c.reach * 0.45 + c.flail * (0.5 + 0.7 * nz(60 + f + i * 5, 5)), spd = (f - 1.5) * mix(0.05, 0.2, Math.max(c.shield, c.reach, flat));
        rot(`f${s}${f}a`, 0, 0, 0); bones[B[`f${s}${f}a`]].quaternion.setFromEuler(e0.set(-spd, 0, -sd * cu)); bones[B[`f${s}${f}b`]].quaternion.setFromEuler(e0.set(0, 0, -sd * (cu * 1.4 + 0.1)));
      }
    }
    this.root.updateMatrixWorld(true);
    this.headWorld.setFromMatrixPosition(M('head'));
    this.material.uniforms.uRage.value = c.open;
  }
}
