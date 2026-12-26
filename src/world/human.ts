import * as THREE from 'three';
import { dPrim, nets, smax, smin, type Prim } from './creature';
import { clamp, fbm3, mix, noise3, smooth } from './noise';

/**
 * The player: a maintenance worker in a hooded canvas jacket with two bands of reflective tape.
 * One skinned body (seen when looking down, in third person and in the endings) and a pair of
 * finer hands for the first person view.  Model space faces +z, left is +x.
 */
type P3 = [number, number, number];
interface Bone { n: string; p: number; at: P3 }
const BONES: Bone[] = [];
const B: Record<string, number> = {};
const bone = (n: string, parent: string | null, at: P3) => { B[n] = BONES.length; BONES.push({ n, p: parent ? B[parent] : -1, at }); };
bone('pelvis', null, [0, 0.97, 0]); bone('spine', 'pelvis', [0, 1.1, 0]); bone('chest', 'spine', [0, 1.28, -0.01]); bone('neck', 'chest', [0, 1.5, -0.02]); bone('head', 'neck', [0, 1.59, 0]);
for (const [s, k] of [['L', 1], ['R', -1]] as const) {
  bone('ua' + s, 'chest', [0.185 * k, 1.445, -0.015]); bone('fa' + s, 'ua' + s, [0.235 * k, 1.17, -0.02]); bone('ha' + s, 'fa' + s, [0.265 * k, 0.915, 0.01]);
  bone('th' + s, 'pelvis', [0.092 * k, 0.93, 0]); bone('sh' + s, 'th' + s, [0.1 * k, 0.51, 0.01]); bone('ft' + s, 'sh' + s, [0.105 * k, 0.095, -0.01]);
}

/* materials */
const JACKET = 0, TROUSERS = 1, SHOE = 2, SOLE = 3, SKIN = 4, LINING = 5, TAPE = 6;
const LOOK: { c: P3; rough: number; tape?: number; fold: number }[] = [
  { c: [0.285, 0.226, 0.112], rough: 0.86, fold: 0.0065 }, { c: [0.135, 0.148, 0.155], rough: 0.88, fold: 0.006 }, { c: [0.10, 0.145, 0.108], rough: 0.8, fold: 0.001 }, { c: [0.40, 0.39, 0.33], rough: 0.6, fold: 0 },
  { c: [0.47, 0.305, 0.228], rough: 0.52, fold: 0.0006 }, { c: [0.030, 0.028, 0.024], rough: 0.95, fold: 0 }, { c: [0.50, 0.53, 0.47], rough: 0.42, tape: 1, fold: 0.002 },
];

function set() {
  const list: Prim[] = [];
  return {
    list,
    cone: (bn: string, m: number, a: P3, b: P3, ra: number, rb: number, k = 0.03, tau = 0.03) => { list.push({ t: 0, a, b, ra, rb, bone: B[bn] ?? 0, k, tau, m }); },
    ell: (bn: string, m: number, a: P3, b: P3, k = 0.03, tau = 0.03) => { list.push({ t: 1, a, b, ra: 0, rb: 0, bone: B[bn] ?? 0, k, tau, m }); },
  };
}

interface Opt { st: number; lo: P3; hi: P3; carve?: Prim[]; tape?: (x: number, y: number, z: number, m: number) => boolean; skin?: boolean }

/** same-material parts melt together, different materials meet in a crease */
function sculpt(P: Prim[], o: Opt): THREE.BufferGeometry {
  const { st, lo, hi } = o, N = [0, 1, 2].map((i) => Math.ceil((hi[i] - lo[i]) / st) + 1), [NX, NY, NZ] = N, BL = 7;
  const F = new Float32Array(NX * NY * NZ).fill(1), R = st * BL * 0.87 + 0.012, mats = [...new Set(P.map((p) => p.m))];
  const field = (L: Prim[], x: number, y: number, z: number) => {
    let d = 1, m = 0;
    for (const q of mats) { let e = 1; for (const p of L) if (p.m === q) e = smin(e, dPrim(p, x, y, z), p.k); if (o.carve && (q === JACKET || q === LINING)) for (const c of o.carve) e = smax(e, -dPrim(c, x, y, z), 0.008); if (e < d) m = q; d = smin(d, e, 0.005); }
    return [d, m] as const;
  };
  const dress = (m: number, x: number, y: number, z: number) => { const f = LOOK[m].fold; return f ? f * (fbm3(x * 9 + m, y * 15, z * 9, 3) + 0.5 * noise3(x * 21, y * 34, z * 21)) : 0; };
  for (let bk = 0; bk < NZ; bk += BL) for (let bj = 0; bj < NY; bj += BL) for (let bi = 0; bi < NX; bi += BL) {
    const cx = lo[0] + (bi + BL / 2) * st, cy = lo[1] + (bj + BL / 2) * st, cz = lo[2] + (bk + BL / 2) * st, L = P.filter((p) => dPrim(p, cx, cy, cz) < R + p.k);
    if (!L.length) continue;
    const [d0] = field(L, cx, cy, cz);
    if (d0 < -R - 0.02 && !o.carve) { for (let k = bk; k < Math.min(NZ, bk + BL); k++) for (let j = bj; j < Math.min(NY, bj + BL); j++) for (let i = bi; i < Math.min(NX, bi + BL); i++) F[(k * NY + j) * NX + i] = -1; continue; }
    for (let k = bk; k < Math.min(NZ, bk + BL); k++) for (let j = bj; j < Math.min(NY, bj + BL); j++) for (let i = bi; i < Math.min(NX, bi + BL); i++) {
      const x = lo[0] + i * st, y = lo[1] + j * st, z = lo[2] + k * st, [d, m] = field(L, x, y, z);
      F[(k * NY + j) * NX + i] = Math.abs(d) < 0.03 ? d + dress(m, x, y, z) : d;
    }
  }
  const { pos, idx } = nets(F, NX, NY, NZ, lo[0], lo[1], lo[2], st), nv = pos.length / 3, g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(nv > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1)); g.computeVertexNormals();
  const nrm = g.attributes.normal, col = new Float32Array(nv * 3), mk = new Float32Array(nv * 4), si = new Uint16Array(nv * 4), sw = new Float32Array(nv * 4), W = new Float32Array(BONES.length);
  for (let i = 0; i < nv; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2], nx = nrm.getX(i), ny = nrm.getY(i), nz = nrm.getZ(i), near = P.filter((p) => dPrim(p, x, y, z) < 0.16);
    let m = field(near, x, y, z)[1];
    if (o.carve?.some((c) => dPrim(c, x, y, z) < 0.007) && m === JACKET) m = LINING;
    if (m === JACKET && o.tape?.(x, y, z, m)) m = TAPE;
    let ao = 1; for (const s of [0.015, 0.04, 0.08]) ao -= clamp(1 - field(near, x + nx * s, y + ny * s, z + nz * s)[0] / s, 0, 1) * 0.28;
    const l = LOOK[m], wear = 1 + 0.35 * fbm3(x * 6, y * 6, z * 6 + 3, 3) + (m === TROUSERS ? 0.4 * smooth(0.3, 0.05, y) : 0);
    col.set(l.c.map((v) => v * wear), i * 3); mk.set([l.rough, 0.04, clamp(ao, 0.2, 1), l.tape ?? 0], i * 4);
    if (o.skin) {
      W.fill(0); for (const p of near) W[p.bone] += Math.exp(-Math.max(dPrim(p, x, y, z), 0) / p.tau);
      const top = Array.from(W.keys()).sort((p, q) => W[q] - W[p]).slice(0, 4), sum = top.reduce((a, q) => a + W[q], 0) || 1;
      top.forEach((q, k) => { si[i * 4 + k] = q; sw[i * 4 + k] = W[q] / sum; });
    }
  }
  g.setAttribute('aColor', new THREE.BufferAttribute(col, 3)); g.setAttribute('aMask', new THREE.BufferAttribute(mk, 4));
  if (o.skin) { g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4)); }
  return g;
}

function bodyGeometry() {
  const { list, cone, ell } = set();
  // jacket
  ell('chest', JACKET, [0, 1.345, -0.008], [0.178, 0.185, 0.118], 0.05); ell('spine', JACKET, [0, 1.14, 0], [0.158, 0.16, 0.112], 0.06); ell('pelvis', JACKET, [0, 0.985, 0], [0.17, 0.085, 0.122], 0.05);
  cone('chest', JACKET, [-0.13, 1.45, -0.015], [0.13, 1.45, -0.015], 0.062, 0.062, 0.05);
  // hood, up
  ell('head', JACKET, [0, 1.7, -0.024], [0.116, 0.14, 0.132], 0.03, 0.02); cone('head', JACKET, [0, 1.78, -0.07], [0, 1.74, -0.12], 0.05, 0.03, 0.05, 0.02); ell('neck', JACKET, [0, 1.55, -0.024], [0.132, 0.068, 0.116], 0.055); ell('neck', JACKET, [0, 1.545, 0.065], [0.066, 0.05, 0.035], 0.03);
  // face, mostly in shadow
  ell('head', SKIN, [0, 1.7, -0.005], [0.072, 0.1, 0.086], 0.02, 0.02); ell('head', SKIN, [0, 1.632, 0.026], [0.05, 0.05, 0.05], 0.025, 0.02); cone('head', SKIN, [0, 1.715, 0.078], [0, 1.678, 0.098], 0.009, 0.014, 0.012, 0.02); cone('head', SKIN, [-0.035, 1.73, 0.071], [0.035, 1.73, 0.071], 0.011, 0.011, 0.012, 0.02);
  ell('head', LINING, [0, 1.77, 0.01], [0.074, 0.05, 0.08], 0.01, 0.02);
  for (const k of [1, -1]) {
    const s = k > 0 ? 'L' : 'R';
    ell('ua' + s, JACKET, [0.182 * k, 1.44, -0.015], [0.066, 0.064, 0.066], 0.05); cone('ua' + s, JACKET, [0.19 * k, 1.42, -0.015], [0.235 * k, 1.17, -0.02], 0.058, 0.05, 0.035); cone('fa' + s, JACKET, [0.235 * k, 1.17, -0.02], [0.263 * k, 0.94, 0.008], 0.05, 0.04, 0.03); cone('fa' + s, JACKET, [0.262 * k, 0.955, 0.006], [0.264 * k, 0.935, 0.009], 0.042, 0.043, 0.008);
    ell('ha' + s, SKIN, [0.27 * k, 0.86, 0.018], [0.019, 0.05, 0.036], 0.015, 0.012); cone('ha' + s, SKIN, [0.266 * k, 0.93, 0.01], [0.269 * k, 0.88, 0.016], 0.022, 0.022, 0.015, 0.012);
    for (let i = 0; i < 4; i++) { const z = -0.008 + i * 0.017; cone('ha' + s, SKIN, [0.27 * k, 0.83, z], [0.264 * k, 0.785 + Math.abs(i - 2) * 0.004, z + 0.006], 0.0095, 0.0085, 0.006, 0.012); cone('ha' + s, SKIN, [0.264 * k, 0.785 + Math.abs(i - 2) * 0.004, z + 0.006], [0.25 * k, 0.755 + Math.abs(i - 2) * 0.006, z + 0.008], 0.0085, 0.007, 0.005, 0.012); }
    cone('ha' + s, SKIN, [0.264 * k, 0.885, 0.04], [0.252 * k, 0.83, 0.062], 0.0115, 0.0085, 0.012, 0.012);
    // trousers
    ell('pelvis', TROUSERS, [0.05 * k, 0.925, 0], [0.105, 0.085, 0.108], 0.04); cone('th' + s, TROUSERS, [0.09 * k, 0.9, 0], [0.1 * k, 0.51, 0.012], 0.083, 0.06, 0.04); cone('sh' + s, TROUSERS, [0.1 * k, 0.51, 0.012], [0.105 * k, 0.12, -0.01], 0.06, 0.05, 0.03); cone('sh' + s, TROUSERS, [0.105 * k, 0.13, -0.008], [0.105 * k, 0.105, -0.004], 0.056, 0.06, 0.012);
    // canvas shoes
    ell('ft' + s, SHOE, [0.106 * k, 0.07, -0.02], [0.043, 0.05, 0.062], 0.03); cone('ft' + s, SHOE, [0.106 * k, 0.05, 0.0], [0.112 * k, 0.04, 0.13], 0.04, 0.033, 0.03);
    for (const [z0, z1, w] of [[-0.06, 0.03, 0.034], [0.03, 0.14, 0.039]]) for (const q of [-0.4, 0.4]) cone('ft' + s, SOLE, [(0.106 + q * w) * k, 0.012, z0], [(0.111 + q * w) * k, 0.012, z1], 0.019, 0.019, 0.02);
  }
  const carve: Prim[] = [{ t: 1, a: [0, 1.695, 0.118], b: [0.068, 0.098, 0.076], ra: 0, rb: 0, bone: 0, k: 0, tau: 0, m: 0 }];
  // the carve only opens the hood, the face inside stays whole
  return sculpt(list, { st: 0.0092, lo: [-0.36, -0.02, -0.2], hi: [0.36, 1.87, 0.22], carve, skin: true,
    tape: (x, y) => (y > 1.215 && y < 1.262 && Math.abs(x) < 0.17) || (y > 1.055 && y < 1.1 && Math.abs(x) < 0.17) || (Math.abs(x) > 0.195 && y > 1.265 && y < 1.305 && y < 1.4) });
}

/** left hand; `grip` closes around a bar along z through the origin, `reach` is open with the fingers along -z */
function handGeometry(kind: 'grip' | 'reach') {
  const { list, cone, ell } = set(), f = (a: P3, b: P3, ra: number, rb: number, k = 0.007) => cone('', SKIN, a, b, ra, rb, k);
  let wrist: P3, dir: P3;
  if (kind === 'grip') {
    ell('', SKIN, [-0.03, -0.012, 0.002], [0.017, 0.034, 0.041], 0.018);
    for (let i = 0; i < 4; i++) { const z = -0.031 + i * 0.0205, l = [0.94, 1, 0.97, 0.86][i]; f([-0.025, -0.036, z], [0.004, -0.034 * l, z], 0.0105, 0.0098); f([0.004, -0.034 * l, z], [0.028 * l, -0.013, z], 0.0098, 0.009); f([0.028 * l, -0.013, z], [0.022 * l, 0.012, z], 0.0088, 0.0075); }
    f([-0.034, 0.008, 0.026], [-0.016, 0.03, 0.004], 0.0135, 0.0108, 0.014); f([-0.016, 0.03, 0.004], [0.002, 0.0285, -0.026], 0.0105, 0.0082);
    wrist = [-0.037, -0.03, 0.052]; dir = [-0.2, -0.38, 1];
  } else {
    ell('', SKIN, [0, 0, 0.002], [0.04, 0.0155, 0.046], 0.018);
    for (let i = 0; i < 4; i++) { const x = -0.031 + i * 0.0205, l = [0.8, 0.96, 1, 0.92][i], sp = (i - 1.5) * 0.004; f([x, 0.003, -0.036], [x + sp, 0.001, -0.036 - 0.042 * l], 0.0102, 0.0092); f([x + sp, 0.001, -0.036 - 0.042 * l], [x + sp * 1.7, -0.011, -0.036 - 0.068 * l], 0.0092, 0.0082); f([x + sp * 1.7, -0.011, -0.036 - 0.068 * l], [x + sp * 2, -0.026, -0.036 - 0.084 * l], 0.0082, 0.0068); }
    f([0.03, -0.004, 0.026], [0.056, -0.013, -0.006], 0.0145, 0.0108, 0.016); f([0.056, -0.013, -0.006], [0.062, -0.02, -0.036], 0.0105, 0.0082);
    wrist = [0, -0.002, 0.054]; dir = [-0.1, -0.22, 1];
  }
  const L = Math.hypot(...dir), d = dir.map((v) => v / L) as P3, on = (t: number): P3 => [wrist[0] + d[0] * t, wrist[1] + d[1] * t, wrist[2] + d[2] * t];
  f(on(-0.03), on(0.05), 0.0235, 0.024, 0.02);
  cone('', JACKET, on(0.028), on(0.05), 0.036, 0.036, 0.006); cone('', JACKET, on(0.045), on(0.33), 0.034, 0.052, 0.02);
  const e = on(0.36), p = 0.07, lo = [0, 1, 2].map((i) => Math.min(-0.08, wrist[i], e[i]) - (i === 2 ? 0.07 : p)) as P3, hi = [0, 1, 2].map((i) => Math.max(0.075, wrist[i], e[i]) + (i === 2 ? -0.02 : p * 0.6)) as P3;
  return sculpt(list, { st: 0.0046, lo, hi, tape: (_x, _y, z) => z > 0.165 && z < 0.2 });
}
function mirrored(g: THREE.BufferGeometry) {
  const o = g.clone(), p = o.attributes.position, n = o.attributes.normal, ix = o.index!;
  for (let i = 0; i < p.count; i++) { p.setX(i, -p.getX(i)); n.setX(i, -n.getX(i)); }
  for (let i = 0; i < ix.count; i += 3) { const a = ix.getX(i); ix.setX(i, ix.getX(i + 1)); ix.setX(i + 1, a); }
  return o;
}

export interface HumanGeometry { body: THREE.BufferGeometry; grip: THREE.BufferGeometry; gripR: THREE.BufferGeometry; reach: THREE.BufferGeometry }
export function* sculptHuman(): Generator<void, HumanGeometry> {
  const body = bodyGeometry(); yield;
  const grip = handGeometry('grip'); yield;
  return { body, grip, gripR: mirrored(grip), reach: handGeometry('reach') };
}

/* ------------------------------------------------------------------ rig */
const v0 = new THREE.Vector3(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), e0 = new THREE.Euler(), m0 = new THREE.Matrix4();

export interface HumanState {
  /** first person: no head, busy arms retracted, body slightly behind the eye */
  fp: boolean;
  pitch: number; vel: THREE.Vector3; ground: boolean; flying: boolean; crouch: number; run: boolean;
  /** world targets for the hands, null = let them swing */
  left: THREE.Vector3 | null; right: THREE.Vector3 | null;
  hideL: boolean; hideR: boolean;
  /** 0..1 sitting on the bench of the gondola */
  sit?: number;
  /** the right leg goes for something: weight and place of the sole */
  leg?: { k: number; at: THREE.Vector3 } | null;
  /** 0..1 bracing stance (wide feet, bent knees, leaning forward, hands forward/out) */
  brace?: number;
  /** -1..1 lateral weight shift / roll counter-balance while bracing in a rocking gondola */
  sway?: number;
}

export class Human {
  root = new THREE.Group();
  bones: THREE.Bone[];
  private cyc = 0; private w = 0; private run = 0; private air = 0; private fly = 0; private dir = new THREE.Vector2(0, 1); private t = 0;

  constructor(geo: THREE.BufferGeometry, public material: THREE.ShaderMaterial) {
    this.bones = BONES.map((b) => { const o = new THREE.Bone(); o.name = b.n; return o; });
    BONES.forEach((b, i) => { const o = this.bones[i]; if (b.p >= 0) { const q = BONES[b.p].at; o.position.set(b.at[0] - q[0], b.at[1] - q[1], b.at[2] - q[2]); this.bones[b.p].add(o); } else o.position.set(...b.at); });
    const mesh = new THREE.SkinnedMesh(geo, material); mesh.add(this.bones[0]); mesh.bind(new THREE.Skeleton(this.bones)); mesh.frustumCulled = false; this.root.add(mesh);
  }
  private rot(n: string, x: number, y = 0, z = 0) { this.bones[B[n]].quaternion.setFromEuler(e0.set(x, y, z)); }

  private limb(up: string, lo: string, end: string, target: THREE.Vector3, pole: THREE.Vector3, inv: THREE.Matrix4, iq: THREE.Quaternion) {
    const at = (n: string) => new THREE.Vector3(...BONES[B[n]].at), r1 = at(lo).sub(at(up)), r2 = at(end).sub(at(lo)), L1 = r1.length(), L2 = r2.length();
    const S = v2.setFromMatrixPosition(this.bones[B[up]].matrixWorld).applyMatrix4(inv).clone(), D = target.clone().sub(S), d = clamp(D.length(), Math.abs(L1 - L2) + 0.03, L1 + L2 - 0.003); D.normalize();
    const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, L1 * L1 - a * a)), pp = pole.clone().addScaledVector(D, -pole.dot(D)).normalize(), E = S.clone().addScaledVector(D, a).addScaledVector(pp, h), T = S.clone().addScaledVector(D, d);
    const Qp = new THREE.Quaternion(); this.bones[BONES[B[up]].p].matrixWorld.decompose(new THREE.Vector3(), Qp, new THREE.Vector3()); Qp.premultiply(iq);
    const w1 = new THREE.Quaternion().setFromUnitVectors(r1.normalize().applyQuaternion(Qp), E.clone().sub(S).normalize()).multiply(Qp); this.bones[B[up]].quaternion.copy(Qp.clone().invert().multiply(w1));
    const w2 = new THREE.Quaternion().setFromUnitVectors(r2.normalize().applyQuaternion(w1), T.sub(E).normalize()).multiply(w1); this.bones[B[lo]].quaternion.copy(w1.clone().invert().multiply(w2));
    return w2;
  }

  /** yaw is the camera yaw of the player */
  update(dt: number, pos: THREE.Vector3, yaw: number, s: HumanState) {
    this.t += dt; const k = (r: number) => 1 - Math.exp(-dt * r), sit = s.sit ?? 0;
    const hs = Math.hypot(s.vel.x, s.vel.z), fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    this.w += ((s.ground ? Math.min(1, hs / 1.3) : 0) - this.w) * k(10); this.run += ((s.run ? 1 : 0) - this.run) * k(6); this.air += ((s.ground || s.flying ? 0 : 1) - this.air) * k(8); this.fly += ((s.flying ? 1 : 0) - this.fly) * k(5);
    if (hs > 0.2) { v0.set((s.vel.x * fx + s.vel.z * fz) / hs, 0, (s.vel.x * fz - s.vel.z * fx) / hs); this.dir.x += (v0.z - this.dir.x) * k(9); this.dir.y += (v0.x - this.dir.y) * k(9); }
    const stride = mix(0.74, 1.3, this.run) * mix(1, 0.7, s.crouch); this.cyc = (this.cyc + (s.ground ? hs * dt : 0) / (2 * stride)) % 1;
    const back = s.fp ? 0.15 + 0.05 * Math.max(0, -s.pitch) : 0;
    const br = s.brace ?? 0, sway = s.sway ?? 0;
    this.root.position.set(pos.x - fx * back, pos.y, pos.z - fz * back); this.root.quaternion.setFromEuler(e0.set(0, yaw + Math.PI, 0));
    const sw = Math.sin(this.cyc * 6.2832), W = this.w, cr = s.crouch, pel = this.bones[B.pelvis], fpK = s.fp ? 0.25 : 1;
    pel.position.set(sway * 0.075 * br, 0.965 - cr * 0.46 - 0.018 * W * Math.abs(sw) - this.run * W * 0.035 - sit * 0.5 - br * 0.11, -cr * 0.12 * (s.fp ? 1.6 : 1) - sit * 0.02 - br * 0.04);
    this.rot('pelvis', cr * 0.15 + this.fly * 0.25 * fpK + br * 0.12, sw * 0.08 * W + sway * 0.06 * br, -sway * 0.07 * br);
    this.rot('spine', (0.03 + cr * 0.3 + this.run * W * 0.12 + br * 0.18) * fpK + Math.sin(this.t * 1.5) * 0.006, -sw * 0.08 * W - sway * 0.05 * br, -sway * 0.09 * br);
    this.rot('chest', (0.02 + cr * 0.22 + this.run * W * 0.08 + br * 0.10) * fpK, -sw * 0.07 * W, -sway * 0.06 * br);
    this.rot('neck', (-cr * 0.35 - this.run * W * 0.1 - br * 0.16) * fpK - s.pitch * 0.35, 0, sway * 0.08 * br);
    this.rot('head', (-cr * 0.25 - br * 0.1) * fpK - s.pitch * 0.55);
    for (const n of ['head', 'uaL', 'uaR']) this.bones[B[n]].scale.setScalar(1);
    if (s.fp) { this.bones[B.head].scale.setScalar(0.001); if (s.hideL) this.bones[B.uaL].scale.setScalar(0.001); if (s.hideR) this.bones[B.uaR].scale.setScalar(0.001); }
    this.root.updateMatrixWorld(true);
    const inv = m0.copy(this.root.matrixWorld).invert().clone(), iq = this.root.quaternion.clone().invert();
    /* legs */
    const duty = mix(0.56, 0.36, this.run), A = stride * duty * 0.98, lift = mix(0.085, 0.24, this.run);
    for (const [i, n, sd] of [[0, 'L', 1], [1, 'R', -1]] as const) {
      const ph = (this.cyc + i * 0.5) % 1; let z: number, y = 0, pit = 0;
      if (ph < duty) { const u = ph / duty; z = A * (1 - 2 * u); pit = smooth(0.7, 1, u) * 0.5; y = smooth(0.75, 1, u) * 0.04; } else { const u = (ph - duty) / (1 - duty), e = u * u * (3 - 2 * u); z = A * (2 * e - 1); y = Math.sin(u * Math.PI) * lift + 0.04 * (1 - u); pit = mix(0.7, -0.25, e); }
      const tg = v0.set(sd * 0.1 + this.dir.x * -z * W, 0.095 + y * W, (i ? -0.03 : 0.05) * (1 - W) + this.dir.y * z * W + cr * 0.03).clone();
      if (this.air > 0.01) tg.lerp(v1.set(sd * 0.11, 0.26 + (i ? 0.1 : 0), i ? -0.12 : 0.1), this.air); if (this.fly > 0.01) tg.lerp(v1.set(sd * 0.09, 0.17 + 0.03 * Math.sin(this.t * 2 + i), -0.3 - 0.05 * i), this.fly); if (sit > 0) tg.lerp(v1.set(sd * 0.12, 0.095, 0.4), sit);
      if (br > 0.01 && sit < 0.1) tg.lerp(v1.set(sd * 0.24, 0.095, i ? -0.14 : 0.14), br);
      if (i && s.leg && s.leg.k > 0.01) tg.lerp(v1.copy(s.leg.at).applyMatrix4(inv), s.leg.k);
      const w = this.limb('th' + n, 'sh' + n, 'ft' + n, tg, v1.set(sd * 0.18, 0, 1), inv, iq);
      this.bones[B['ft' + n]].quaternion.copy(w.invert()).multiply(new THREE.Quaternion().setFromEuler(e0.set(pit * W + this.air * 0.4 + this.fly * 0.9 - (i && s.leg ? s.leg.k * 0.9 : 0), sd * 0.16, 0)));
    }
    /* arms */
    for (const [i, n, sd] of [[0, 'L', 1], [1, 'R', -1]] as const) {
      const goal = i ? s.right : s.left, arm = -sw * sd * W;
      const tg = goal ? goal.clone().applyMatrix4(inv) : v0.set(sd * mix(0.27, 0.24, this.run), mix(0.92, 1.1, this.run * W) - cr * 0.33 + Math.abs(arm) * 0.03 - sit * 0.3, 0.05 + arm * mix(0.17, 0.27, this.run) + this.run * W * 0.12 + cr * 0.16 + sit * 0.28).clone();
      if (!goal && this.air + this.fly > 0.01) tg.lerp(v1.set(sd * 0.42, 1.08 + 0.02 * Math.sin(this.t * 2.2 + i), 0.02), Math.min(0.8, this.air + this.fly * 0.7));
      if (!goal && br > 0.01) tg.lerp(v1.set(sd * (0.42 - sway * 0.05 * sd), 0.94 + sway * 0.06 * sd, 0.32 + Math.sin(this.t * 3.1 + i * 1.4) * 0.025), br);
      const w = this.limb('ua' + n, 'fa' + n, 'ha' + n, tg, v1.set(sd * 0.55, -0.45, -0.7), inv, iq);
      this.bones[B['ha' + n]].quaternion.setFromEuler(e0.set(goal ? -0.35 : -0.25 * br, 0, 0)); void w;
    }
    this.root.updateMatrixWorld(true);
  }
  hand(side: 'L' | 'R', out: THREE.Vector3) { return out.setFromMatrixPosition(this.bones[B['ha' + side]].matrixWorld); }
}
