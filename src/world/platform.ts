import * as THREE from 'three';
import { platformFrag, platformVert } from '../render/platform.glsl';
import { BAYS, ENTRY_BAY, ENTRY_X, PLATFORM as PF, ROOF_Y, ROW_MAX, ROW_MIN, BUILDING_X0, BUILDING_X1, WALL_BOTTOM, cellInfo, hash, moduleFor, rowY } from './layout';
import { CORR_Z0, DEPTH, MOD, ROOM_Z, type Solid } from './modules';
import { clamp, fbm3, mix, mulberry, noise3, smooth } from './noise';
import { MeshAccum, SimpleAccum, buildColumn, buildKerb, buildRock, type Look } from './sculpt';

type U = Record<string, THREE.IUniform>;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** lamp that lights the photographer's corner of the slab */
export const LAMP = { base: [-3.6, 0, 31.2] as const, pos: V(-3.35, 6.15, 30.85), target: V(1.0, 0, 23.4) };

const STEEL: Look = { color: [0.16, 0.165, 0.155], rough: 0.5, f0: 0.25, rust: 0.7 };
const GALV: Look = { color: [0.30, 0.315, 0.30], rough: 0.42, f0: 0.35, rust: 0.45 };
const PAINTED: Look = { color: [0.10, 0.15, 0.12], rough: 0.5, f0: 0.04, rust: 0.55 };
const TIMBER: Look = { color: [0.20, 0.135, 0.075], rough: 0.7, f0: 0.04, rust: 0 };
const CABLE: Look = { color: [0.012, 0.012, 0.012], rough: 0.55, f0: 0.04, rust: 0 };

export function endLine(x: number): number {
  return 60.4 + 1.9 * fbm3(x * 0.16, 3.3, 8, 4) + 0.5 * noise3(x * 1.3, 1, 4) + 0.16 * noise3(x * 5.1, 2, 9);
}

export class Platform {
  group = new THREE.Group();
  /** geometry that must not shadow the lamp */
  noShadow = new THREE.Group();
  roomProps = new THREE.Group();
  solids: Solid[] = [];
  lampHead!: THREE.Mesh;
  private mats: Record<string, THREE.ShaderMaterial> = {};

  constructor(private uniforms: U) {}

  private mat(name: string, defines: Record<string, string>, emissive = 0): THREE.ShaderMaterial {
    const k = name + emissive;
    if (!this.mats[k]) {
      this.mats[k] = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: platformVert, fragmentShader: platformFrag, defines,
        uniforms: { ...this.uniforms, uEmissive: { value: new THREE.Vector3(emissive, emissive * 0.93, emissive * 0.8) } },
      });
    }
    return this.mats[k];
  }
  get ground() { return this.mat('ground', { GROUND: '' }); }
  get concrete() { return this.mat('concrete', {}); }
  get wallish() { return this.mat('wallish', { WALLISH: '' }); }
  get rock() { return this.mat('rock', { ROCK: '' }); }
  get simple() { return this.mat('simple', { SIMPLE: '' }); }

  private add(g: THREE.BufferGeometry, m: THREE.Material, shadow = true) {
    const mesh = new THREE.Mesh(g, m);
    mesh.matrixAutoUpdate = false;
    (shadow ? this.group : this.noShadow).add(mesh);
    return mesh;
  }
  private solid(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) { this.solids.push({ min: [x0, y0, z0], max: [x1, y1, z1] }); }

  /** generator so the loading screen can breathe between the heavy steps */
  *build(): Generator<string> {
    this.slab(); yield '浇筑平台';
    this.kerbs(); yield '敲碎路缘';
    this.brokenEnd(); yield '折断末端';
    this.rubble(); yield '撒落碎石';
    this.columns(); yield '竖起残柱';
    this.lamp(); this.gangway(); this.hut(); this.furniture(); yield '点亮灯杆';
    this.roof(); yield '铺设楼顶';
    this.rooms(); yield '布置房间';
  }

  /* ---------------------------------------------------------------- slab */
  private slab() {
    const a = new MeshAccum();
    const hx0 = -2.2, hx1 = 1.87, hz0 = 20.6, hz1 = 28.4, st = 0.024;
    // sculpted hero patch in front of the camera
    const nx = Math.round((hx1 - hx0) / st), nz = Math.round((hz1 - hz0) / st);
    const base = a.pos.length / 3;
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const x = hx0 + ((hx1 - hx0) * i) / nx, z = hz0 + ((hz1 - hz0) * j) / nz;
      const win = smooth(hx0, hx0 + 0.6, x) * smooth(hz0, hz0 + 0.6, z) * smooth(hz1, hz1 - 0.6, z);
      const dk = 1.81 - x;
      let y = 0.0075 * fbm3(x * 1.3, 4, z * 1.3, 3) + 0.0022 * fbm3(x * 9, 1, z * 9, 3) + 0.0009 * noise3(x * 34, 2, z * 34);
      // dirt drifted into the corner of the kerb
      y += (0.014 + 0.013 * noise3(3, 1, z * 5.5)) * Math.exp(-Math.max(dk, 0) / 0.045) * (0.7 + 0.5 * noise3(x * 30, 7, z * 30));
      a.vert(x, y * win, z, [0, 0, 1, 0]);
    }
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const p = base + j * (nx + 1) + i;
      a.quad(p, p + nx + 1, p + nx + 2, p + 1);
    }
    const flat = (x0: number, x1: number, z0: number, z1: number) => a.face([[x0, 0, z1], [x1, 0, z1], [x1, 0, z0], [x0, 0, z0]]);
    const L = PF.x0 + 0.1, R = 1.87;
    flat(L, R, PF.notchZ, hz0);
    flat(L, hx0, hz0, hz1);
    flat(L, R, hz1, 57);
    flat(L, PF.notchX0, PF.z0 + 0.1, PF.notchZ);
    flat(PF.notchX1, R, PF.z0 + 0.1, PF.notchZ);
    this.add(a.build(), this.ground, false);

    // slab edge and the endless flanks of the wing underneath
    const w = new MeshAccum();
    const x0 = PF.x0, x1 = PF.x1, z0 = PF.z0, zE = 57.6, t = PF.slab, rec = 0.14;
    const seg = 24;
    for (let i = 0; i < seg; i++) {
      const za = mix(z0, 59.0, i / seg), zb = mix(z0, 59.0, (i + 1) / seg);
      w.face([[x1 - 0.004, -t, zb], [x1 - 0.004, -t, za], [x1 - 0.004, -0.1, za], [x1 - 0.004, -0.1, zb]]);
      w.face([[x0 + 0.004, -t, za], [x0 + 0.004, -t, zb], [x0 + 0.004, -0.1, zb], [x0 + 0.004, -0.1, za]]);
      w.face([[x0, -t, za], [x1, -t, za], [x1, -t, zb], [x0, -t, zb]], [0, 0, 0.35, 0]);
    }
    const front = (a0: number, a1: number, top: number) => w.face([[a1, -t, z0 + 0.004], [a0, -t, z0 + 0.004], [a0, top, z0 + 0.004], [a1, top, z0 + 0.004]]);
    front(x0, PF.notchX0, -0.1); front(PF.notchX1, x1, -0.1);
    const ys = [-t, -8, -24, -60, WALL_BOTTOM];
    for (let i = 0; i < ys.length - 1; i++) {
      const y1 = ys[i], y0 = ys[i + 1], ao: [number, number, number, number] = [0, 0, i === 0 ? 0.8 : 1, 0];
      const X0 = x0 + rec, X1 = x1 - rec, Z0 = z0 + rec, Z1 = zE;
      w.face([[X1, y0, Z1], [X1, y0, Z0], [X1, y1, Z0], [X1, y1, Z1]], ao);
      w.face([[X0, y0, Z0], [X0, y0, Z1], [X0, y1, Z1], [X0, y1, Z0]], ao);
      w.face([[X1, y0, Z0], [X0, y0, Z0], [X0, y1, Z0], [X1, y1, Z0]], ao);
      w.face([[X0, y0, Z1], [X1, y0, Z1], [X1, y1, Z1], [X0, y1, Z1]], ao);
    }
    this.add(w.build(), this.wallish);
    this.solid(x0, PF.notchX0, -t, 0, z0, 60);
    this.solid(PF.notchX1, x1, -t, 0, z0, 60);
    this.solid(PF.notchX0, PF.notchX1, -t, 0, PF.notchZ, 60);
    for (let x = x0; x < x1; x += 0.5) this.solid(x, x + 0.5, -t, 0, 59.9, Math.min(endLine(x), endLine(x + 0.5)) + 0.1);
    this.solid(x0 + rec, x1 - rec, -170, -t, z0 + rec, zE);
  }

  /* ---------------------------------------------------------------- kerbs */
  private kerbs() {
    const acc = new MeshAccum();
    const W = PF.kerbW, H = PF.kerbH;
    // the photographed kerb.  Positions along z come from the camera fit.
    const heroStep = (z: number) => (z > 21.6 && z < 25.9 ? 0.0065 : z > 19 && z < 29 ? 0.013 : 0.035);
    const heroProf = (z: number) => (z > 21.6 && z < 25.9 ? 0.0062 : z > 19 && z < 29 ? 0.012 : 0.026);
    buildKerb({
      origin: [PF.x1, 0], dir: [0, 1], out: [1, 0], t0: PF.z0, t1: 59.6, width: W, height: H, seed: 5,
      step: heroStep, profile: heroProf,
      wander: (z) => (0.029 * (z - 23.9)) * smooth(19.5, 22, z) * smooth(28, 25.8, z) + 0.012 * fbm3(z * 0.7, 1, 1, 3),
      joints: [
        { t: 6.2, w: 0.02, dh: -0.006, dx: 0.006 }, { t: 10.9, w: 0.05, dh: 0.004, dx: -0.008 }, { t: 15.4, w: 0.015, dh: -0.003, dx: 0 },
        { t: 19.1, w: 0.022, dh: 0.010, dx: 0.010 },
        { t: 22.36, w: 0.012, dh: -0.008, dx: -0.008 }, // the break near the left border of the photo
        { t: 25.34, w: 0.0022, dh: -0.006, dx: 0.004 }, // hairline break, lower right
        { t: 28.7, w: 0.03, dh: 0.004, dx: 0.006 }, { t: 33.2, w: 0.02, dh: -0.004, dx: 0 }, { t: 37.9, w: 0.42, dh: 0.002, dx: 0.004 },
        { t: 43.5, w: 0.02, dh: 0, dx: -0.006 }, { t: 49.2, w: 0.9, dh: 0.004, dx: 0 }, { t: 55, w: 0.03, dh: -0.01, dx: 0.01 },
      ],
      chips: [
        { t: 24.87, L: 0.11, D: 0.052, side: 1, tilt: 0.95 }, { t: 24.98, L: 0.06, D: 0.036, side: 1, tilt: 0.6 },
        { t: 24.66, L: 0.09, D: 0.026, side: 1, tilt: 1.1 }, { t: 22.42, L: 0.10, D: 0.045, side: 1, tilt: 0.7 },
        { t: 22.30, L: 0.08, D: 0.040, side: -1, tilt: 0.9 }, { t: 22.78, L: 0.13, D: 0.022, side: 1, tilt: 1.0 },
        { t: 23.35, L: 0.10, D: 0.020, side: 1, tilt: 1.15 }, { t: 23.95, L: 0.16, D: 0.028, side: -1, tilt: 1.0 },
        { t: 24.45, L: 0.22, D: 0.036, side: -1, tilt: 0.85 }, { t: 24.78, L: 0.10, D: 0.040, side: -1, tilt: 0.7 },
        { t: 25.33, L: 0.07, D: 0.045, side: -1, tilt: 0.8 }, { t: 25.10, L: 0.12, D: 0.024, side: 1, tilt: 1.1 },
        { t: 25.62, L: 0.12, D: 0.03, side: 1, tilt: 0.9 }, { t: 23.62, L: 0.07, D: 0.018, side: 1, tilt: 0.9 },
      ],
      cracks: [
        { a: 23.72, b: 25.05, c: 0.105, seed: 3, depth: 0.013 },
        { a: 24.35, b: 24.86, c: 0.150, seed: 8, depth: 0.010 },
        { a: 22.4, b: 23.3, c: 0.12, seed: 12, depth: 0.006 },
        { a: 26.1, b: 27.7, c: 0.09, seed: 21, depth: 0.012 }, { a: 16.2, b: 18.6, c: 0.11, seed: 31, depth: 0.012 },
      ],
    }, acc);
    this.add(acc.build(), this.concrete);

    const rest = new MeshAccum();
    const cs = () => 0.034, cp = () => 0.024;
    buildKerb({ origin: [PF.x0, 0], dir: [0, 1], out: [-1, 0], t0: PF.z0, t1: 58.8, width: W, height: H, seed: 17, step: cs, profile: cp, wander: (z) => 0.012 * fbm3(z * 0.6, 9, 1, 3), joints: [8, 13.6, 19, 27.1, 33.3, 41, 50.7].map((t, i) => ({ t, w: i === 3 ? 1.3 : 0.02 + 0.02 * (i % 3), dh: i % 2 ? 0.005 : -0.004, dx: 0.004 })) }, rest);
    const edgeStart = [[PF.x0, PF.notchX0], [PF.notchX1, PF.x1]];
    edgeStart.forEach(([a, b], i) => buildKerb({ origin: [0, PF.z0], dir: [1, 0], out: [0, -1], t0: a, t1: b, width: W, height: H, seed: 23 + i, step: cs, profile: cp, joints: i === 0 ? [{ t: -17.2, w: 0.03, dh: 0.004, dx: 0 }, { t: -11.5, w: 0.5, dh: -0.004, dx: 0 }] : [{ t: -0.6, w: 0.03, dh: 0.004, dx: 0 }] }, rest));
    this.add(rest.build(), this.concrete);
    this.solid(PF.x1 - W, PF.x1, 0, H - 0.01, PF.z0, 59.4);
    this.solid(PF.x0, PF.x0 + W, 0, H - 0.01, PF.z0, 59);
    this.solid(PF.x0, PF.notchX0, 0, H - 0.01, PF.z0, PF.z0 + W);
    this.solid(PF.notchX1, PF.x1, 0, H - 0.01, PF.z0, PF.z0 + W);
  }

  /* ---------------------------------------------------------------- broken cantilever */
  private brokenEnd() {
    const top = new MeshAccum(), f = new MeshAccum();
    const nx = 300, z0 = 57, t = PF.slab, x0 = PF.x0 + 0.1, x1 = PF.x1 - 0.13;
    const rings = 16;
    let pTop: number[] | null = null, pF: number[] | null = null;
    let pBack = -1, pBot = -1;
    let zBot0 = 59.0, zBot1 = 59.0, zTop0 = 59.0, zTop1 = 59.0;
    for (let i = 0; i <= nx; i++) {
      const x = mix(x0, x1, i / nx), ze = endLine(x);
      const col = [top.vert(x, 0, z0, [0, 0, 1, 0]), top.vert(x, 0, ze - 0.25, [0, 0, 1, 0]), top.vert(x, -0.008 - 0.012 * Math.abs(noise3(x * 9, 1, 1)), ze, [0, 0, 1, 0])];
      if (pTop) for (let k = 0; k < 2; k++) top.quad(pTop[k], pTop[k + 1], col[k + 1], col[k]);
      pTop = col;
      const fr: number[] = [];
      let zBot = ze;
      for (let k = 0; k <= rings; k++) {
        const q = k / rings, y = -0.01 - (t - 0.01) * q;
        const bulge = 0.10 * fbm3(x * 2.3, y * 5, 6, 4) + 0.035 * noise3(x * 11, y * 13, 2) + 0.012 * noise3(x * 34, y * 34, 3) - 0.10 * q * q + 0.05 * Math.sin(q * 3.1);
        const z = ze + bulge * smooth(0, 0.08, q);
        if (k === rings) zBot = z;
        fr.push(f.vert(x, y, z, [1, 0, 0.95 - 0.4 * q, 0.1]));
      }
      if (pF) for (let k = 0; k < rings; k++) f.quad(pF[k], pF[k + 1], fr[k + 1], fr[k]);
      pF = fr;
      // watertight underside strip from z=59.0 straight to the exact jagged fracture bottom edge (normal strictly down)
      const back = f.vert(x, -t, 59.0, [0, 0, 0.35, 0]);
      const bot = f.vert(x, -t, zBot, [0.4, 0, 0.35, 0]);
      if (pBack >= 0) f.quad(pBack, back, bot, pBot);
      pBack = back; pBot = bot;
      if (i === 0) { zTop0 = ze; zBot0 = zBot; }
      if (i === nx) { zTop1 = ze; zBot1 = zBot; }
    }
    // close side caps at x0 (-x) and x1 (+x) and the thin slab-to-fracture lip at z=59.0 (+z)
    f.face([[x0, -t, 59.0], [x0, -t, zBot0], [x0, -0.01, zTop0], [x0, -0.01, 59.0]], [0, 0, 0.6, 0]);
    f.face([[x1, -t, zBot1], [x1, -t, 59.0], [x1, -0.01, 59.0], [x1, -0.01, zTop1]], [0, 0, 0.6, 0]);
    f.face([[PF.x0, -t, 59.0], [x0, -t, 59.0], [x0, -0.1, 59.0], [PF.x0, -0.1, 59.0]], [0, 0, 0.6, 0]);
    f.face([[x1, -t, 59.0], [PF.x1, -t, 59.0], [PF.x1, -0.1, 59.0], [x1, -0.1, 59.0]], [0, 0, 0.6, 0]);
    this.add(top.build(), this.ground, false);
    this.add(f.build(), this.concrete);
    // starter bars torn out of the slab, two layers
    const s = new SimpleAccum(), r = mulberry(99);
    for (let x = PF.x0 + 0.3; x < PF.x1 - 0.2; x += 0.2) {
      for (const y of [-0.07, -0.34]) {
        if (r() < 0.13) continue;
        const ze = endLine(x) - 0.1, L = 0.25 + r() * r() * 1.5, sag = r() * 0.5, side = (r() - 0.5) * 0.5;
        const xx = x + (r() - 0.5) * 0.05;
        s.rebar([V(xx, y, ze - 0.2), V(xx, y, ze + 0.12), V(xx + side * 0.3, y - sag * 0.25 * L, ze + 0.12 + L * 0.5), V(xx + side, y - sag * L, ze + 0.1 + L)], 0.0085, r);
      }
      if (r() < 0.3) { const ze = endLine(x) + 0.12 + r() * 0.3; s.rebar([V(x - 0.7, -0.08, ze), V(x, -0.085 - r() * 0.06, ze + 0.03), V(x + 0.8, -0.08 - r() * 0.2, ze + (r() - 0.3) * 0.3)], 0.006, r); }
    }
    this.add(s.build(), this.simple);
  }

  /* ---------------------------------------------------------------- stones */
  private rubble() {
    const r = mulberry(2024);
    const pebbles = [0, 1, 2, 3, 4].map((i) => buildRock(100 + i, 1, 0.62 + 0.1 * i, 9, 0.6));
    const flatness = [0.8, 0.6, 0.35, 0.7, 0.28, 0.9];
    const chunks = flatness.map((f, i) => buildRock(200 + i, 2, f, 13, 0.72));
    const heroChunks = flatness.map((f, i) => buildRock(200 + i, 4, f, 12)); // the ones seen in the photograph
    type I = { p: THREE.Vector3; s: number; q: THREE.Quaternion };
    const P: I[][] = pebbles.map(() => []), C: I[][] = chunks.map(() => []), HC: I[][] = chunks.map(() => []);
    const e = new THREE.Euler();
    const put = (list: I[][], k: number, x: number, z: number, size: number, y = 0, tilt = 0.35, yaw = r() * 6.28) => {
      e.set((r() - 0.5) * tilt, yaw, (r() - 0.5) * tilt);
      list[k].push({ p: V(x, y + size * 0.34, z), s: size, q: new THREE.Quaternion().setFromEuler(e) });
    };
    const logn = (a: number, b: number) => a * Math.pow(b / a, Math.pow(r(), 2.6));
    const free = (x: number, z: number) => !(x > PF.notchX0 - 0.05 && x < PF.notchX1 + 0.05 && z < PF.notchZ + 0.05);
    // --- grit thickest at the foot of the kerb, thinning out over half a metre
    for (let i = 0; i < 2600; i++) {
      const hero = i < 1300;
      const z = hero ? mix(21.4, 27, r()) : mix(2, 58, r());
      const clump = 0.5 + 0.8 * fbm3(z * 1.4, 5, 5, 3);
      const d = -Math.log(1 - r() * 0.985) * 0.085 * (0.6 + clump);
      put(P, (r() * 5) | 0, 1.80 - 0.012 - d, z, logn(0.0022, 0.016), 0, 2);
    }
    for (let i = 0; i < 1500; i++) {
      const hero = i < 650;
      const x = hero ? mix(-1.2, 1.7, r()) : mix(PF.x0 + 0.3, 1.7, r()), z = hero ? mix(21.5, 26.4, r()) : mix(2, 59, r());
      if (free(x, z)) put(P, (r() * 5) | 0, x, z, logn(0.0018, 0.012), 0, 2);
    }
    for (let i = 0; i < 900; i++) { // other kerbs
      const side = r();
      const d = -Math.log(1 - r() * 0.98) * 0.1;
      if (side < 0.6) put(P, (r() * 5) | 0, PF.x0 + 0.21 + d, mix(2, 58, r()), logn(0.003, 0.02), 0, 2);
      else { const x = mix(PF.x0 + 0.3, 1.7, r()); if (free(x, 1.72 + d)) put(P, (r() * 5) | 0, x, 1.72 + d, logn(0.003, 0.02), 0, 2); }
    }
    // --- the fragments that can be recognised in the photograph (back-projected)
    const H: [number, number, number, number, number][] = [
      // x, z, size, shape, yaw
      [1.722, 24.174, 0.030, 0, 0.3], [1.785, 24.150, 0.026, 3, 1.1], [1.765, 24.213, 0.034, 1, 2.2], [1.700, 24.235, 0.020, 5, 0.9], [1.668, 24.268, 0.026, 1, 3.3],
      [1.738, 24.288, 0.018, 3, 0.1], [1.655, 24.182, 0.014, 0, 0.4], [1.692, 24.118, 0.013, 5, 2.0],
      [1.775, 24.985, 0.040, 4, 0.6], [1.763, 25.052, 0.036, 2, 2.4], [1.728, 25.085, 0.030, 4, 4.0], [1.700, 25.020, 0.014, 0, 1.2], [1.782, 25.105, 0.018, 3, 1.2],
      [1.241, 24.561, 0.0165, 5, 0.2],
      [1.744, 23.522, 0.021, 0, 2.6], [1.796, 22.790, 0.030, 1, 0.5], [1.770, 22.850, 0.017, 3, 1.5], [1.800, 22.555, 0.036, 0, 1.7], [1.735, 22.500, 0.020, 5, 1.1],
      [1.775, 24.664, 0.019, 3, 0.8], [1.768, 24.406, 0.017, 0, 2.9], [1.700, 24.520, 0.012, 5, 0.2], [1.60, 24.05, 0.012, 1, 0.5], [1.55, 23.60, 0.011, 0, 1.0],
      [1.36, 24.12, 0.010, 3, 0.7], [1.52, 24.72, 0.011, 5, 1.9], [1.66, 24.86, 0.013, 0, 0.7], [1.74, 23.10, 0.015, 5, 0.1], [1.69, 23.32, 0.012, 3, 0.2],
    ];
    for (const [x, z, s, k, yaw] of H) put(HC, k, x, z, s, 0, 0.25, yaw);
    // --- ordinary fragments along kerbs, breaks and across the slab
    for (let i = 0; i < 230; i++) {
      const z = mix(2, 58, r());
      if (z > 21.8 && z < 26) continue;
      put(C, (r() * 6) | 0, 1.76 - Math.abs(r() + r() - 1) * 0.5, z, logn(0.014, 0.07), 0, 0.5);
    }
    for (const [zc, n] of [[10.9, 14], [37.9, 34], [49.2, 60], [19.1, 8], [28.7, 12]]) for (let i = 0; i < n; i++) put(C, (r() * 6) | 0, 1.78 - Math.abs(r() + r() - 1) * 0.7, zc + (r() + r() - 1) * 0.8, logn(0.02, 0.11), 0, 0.6);
    for (let i = 0; i < 46; i++) put(C, (r() * 6) | 0, PF.x0 + 0.3 + Math.abs(r() + r() - 1) * 0.8, 27.1 + (r() + r() - 1) * 1.4, logn(0.02, 0.1), 0, 0.6);
    for (let i = 0; i < 170; i++) { const x = mix(PF.x0 + 0.4, 1.6, r()), z = 57.5 + r() * 2.2; if (z < endLine(x) - 0.2) put(C, (r() * 6) | 0, x, z, logn(0.02, 0.17), 0, 0.7); }
    for (let i = 0; i < 90; i++) { const x = mix(PF.x0 + 0.4, 0.2, r()), z = mix(3, 57, r()); if (z > 20 && z < 27 && x > -2) continue; if (free(x, z)) put(C, (r() * 6) | 0, x, z, logn(0.012, 0.05), 0, 0.6); }
    // rubble heap
    for (let i = 0; i < 240; i++) {
      const a = r() * 6.283, d = Math.sqrt(-Math.log(1 - r() * 0.96)) * 0.95, h = 0.62 * Math.exp(-d * d * 0.9);
      put(C, (r() * 6) | 0, -13.5 + Math.cos(a) * d * 1.25, 21.5 + Math.sin(a) * d, logn(0.035, 0.21), Math.max(0, h * (0.35 + 0.65 * r()) - 0.03), 1.6);
    }
    this.solid(-14.4, -12.6, 0, 0.3, 20.8, 22.2);
    this.solid(-14, -13, 0, 0.55, 21.1, 21.9);
    for (const c of COLUMNS) for (let i = 0; i < (c.h < 2.6 ? 16 : 5); i++) {
      const a = r() * 6.283, d = 0.28 + -Math.log(1 - r() * 0.9) * 0.22;
      put(C, (r() * 6) | 0, c.x + Math.cos(a) * d, c.z + Math.sin(a) * d, logn(0.015, 0.085), 0, 0.6);
    }
    const m = new THREE.Matrix4(), sc = new THREE.Vector3();
    const emit = (geos: THREE.BufferGeometry[], lists: I[][]) => geos.forEach((g, k) => {
      const L = lists[k];
      if (!L.length) return;
      const im = new THREE.InstancedMesh(g, this.rock, L.length);
      L.forEach((it, i) => im.setMatrixAt(i, m.compose(it.p, it.q, sc.setScalar(it.s))));
      im.frustumCulled = false;
      im.matrixAutoUpdate = false;
      this.group.add(im);
    });
    emit(pebbles, P);
    emit(chunks, C);
    emit(heroChunks, HC);
  }

  /* ---------------------------------------------------------------- column stubs of the unfinished storey */
  private columns() {
    const acc = new MeshAccum(), s = new SimpleAccum(), r = mulberry(31);
    for (const c of COLUMNS) {
      const w = 0.46;
      buildColumn(acc, c.x, c.z, w, c.h, c.seed);
      this.solid(c.x - w / 2, c.x + w / 2, 0, c.h * 0.86, c.z - w / 2, c.z + w / 2);
      const bars = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
      for (const [a, b] of bars) {
        const bx = c.x + a * w * 0.36, bz = c.z + b * w * 0.36, L = 0.35 + r() * 0.75;
        const lx = (r() - 0.5) * 0.7 * r(), lz = (r() - 0.5) * 0.7 * r();
        s.rebar([V(bx, c.h * 0.72, bz), V(bx, c.h, bz), V(bx + lx * 0.25, c.h + L * 0.5, bz + lz * 0.25), V(bx + lx, c.h + L * (1 - Math.abs(lx) * 0.6), bz + lz)], 0.0095, r);
      }
      // one surviving stirrup
      if (c.h > 0.6) {
        const y = c.h + 0.10 + r() * 0.1, q = w * 0.38;
        s.rebar([V(c.x - q, y, c.z - q), V(c.x + q, y + 0.01, c.z - q), V(c.x + q, y - 0.02, c.z + q), V(c.x - q, y + 0.015, c.z + q), V(c.x - q, y, c.z - q)], 0.005, r);
      }
    }
    this.add(acc.build(), this.concrete);
    this.add(s.build(), this.simple);
  }

  /* ---------------------------------------------------------------- lamp mast */
  private lamp() {
    const s = new SimpleAccum();
    const [bx, , bz] = LAMP.base;
    s.box(bx - 0.2, bx + 0.2, 0, 0.018, bz - 0.2, bz + 0.2, STEEL);
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      s.rod(V(bx + a * 0.15, 0, bz + b * 0.15), V(bx + a * 0.15, 0.05, bz + b * 0.15), 0.011, GALV, 6);
      s.rod(V(bx + a * 0.17, 0.018, bz + b * 0.17), V(bx + a * 0.03, 0.3, bz + b * 0.03), 0.008, STEEL, 5);
    }
    s.rod(V(bx, 0, bz), V(bx, 3.2, bz), 0.052, GALV, 16);
    s.rod(V(bx, 3.15, bz), V(bx, 6.25, bz), 0.038, GALV, 14);
    s.rod(V(bx, 3.1, bz), V(bx, 3.24, bz), 0.06, STEEL, 16);
    const p = LAMP.pos, d = LAMP.target.clone().sub(p).normalize();
    s.rod(V(bx, 6.2, bz), V(p.x, 6.24, p.z), 0.022, GALV, 10);
    // housing oriented along the beam
    const m = new THREE.Matrix4().lookAt(d, V(0, 0, 0), V(0, 1, 0)).setPosition(p); // +z of the matrix points along the beam
    s.box(-0.19, 0.19, -0.13, 0.13, -0.16, -0.02, STEEL, m);
    for (let i = -4; i <= 4; i++) s.box(i * 0.04 - 0.003, i * 0.04 + 0.003, -0.12, 0.12, -0.21, -0.16, STEEL, m);
    s.box(-0.2, 0.2, -0.14, -0.125, -0.03, 0.03, GALV, m); s.box(-0.2, 0.2, 0.125, 0.14, -0.03, 0.05, GALV, m);
    s.box(-0.2, -0.185, -0.14, 0.14, -0.03, 0.03, GALV, m); s.box(0.185, 0.2, -0.14, 0.14, -0.03, 0.03, GALV, m);
    // junction box and cable run
    s.box(bx - 0.08, bx + 0.08, 1.1, 1.36, bz + 0.05, bz + 0.14, { color: [0.24, 0.26, 0.24], rough: 0.5, f0: 0.04, rust: 0.4 });
    s.wire([V(p.x, p.y - 0.05, p.z + 0.1), V(bx + 0.06, 5.8, bz + 0.06), V(bx + 0.05, 4, bz + 0.05), V(bx + 0.055, 1.4, bz + 0.08)], 0.008, CABLE, 40, 6);
    s.wire([V(bx, 1.1, bz + 0.1), V(bx + 0.02, 0.3, bz + 0.12), V(bx - 0.1, 0.012, bz + 0.5), V(bx - 1.3, 0.012, bz + 1.4), V(bx - 3, 0.012, bz + 1.1), V(bx - 5.5, 0.012, bz + 3.2), V(bx - 8.6, 0.012, bz + 3.4), V(-15.1, 0.012, 35.2), V(-15.25, 0.3, 35.2)], 0.011, CABLE, 160, 6);
    this.add(s.build(), this.simple, false);
    const g = new SimpleAccum().box(-0.182, 0.182, -0.122, 0.122, -0.021, -0.012, { color: [1, 1, 1], rough: 1, f0: 0, rust: 0 }, m).build();
    this.lampHead = this.add(g, this.mat('glow', { SIMPLE: '' }, 26), false);
    this.solid(bx - 0.07, bx + 0.07, 0, 6.2, bz - 0.07, bz + 0.07);
  }

  /* ---------------------------------------------------------------- notch, steps and gangway to the facade */
  private gangway() {
    const c = new MeshAccum();
    const x0 = PF.notchX0, x1 = PF.notchX1, fy = -0.54;
    c.box(x0, x1, -0.42, -0.18, 1.8, 2.1, [0.1, 0, 0.85, 0.25], 'y-');
    c.box(x0, x1, -0.62, -0.36, 1.5, 1.8, [0.1, 0, 0.8, 0.25], 'y-');
    c.face([[x0, -0.18, PF.notchZ], [x1, -0.18, PF.notchZ], [x1, 0, PF.notchZ], [x0, 0, PF.notchZ]].map((p) => [x0 + x1 - p[0], p[1], p[2]]) as [number, number, number][], [0.2, 0, 0.8, 0.1]);
    c.face([[x0, -0.42, 2.1], [x0, -0.42, 1.5], [x0, 0, 1.5], [x0, 0, 2.1]], [0.1, 0, 0.7, 0.1]);
    c.face([[x1, -0.42, 1.5], [x1, -0.42, 2.1], [x1, 0, 2.1], [x1, 0, 1.5]], [0.1, 0, 0.7, 0.1]);
    this.add(c.build(), this.concrete);
    const w = new MeshAccum();
    w.box(x0 + 0.03, x1 - 0.03, fy - 0.22, fy, 0.0, 1.62, [0.05, 0, 0.95, 0.15]);
    this.add(w.build(), this.concrete);
    this.solid(x0, x1, -0.6, -0.18, 1.8, 2.12); this.solid(x0, x1, -0.7, -0.36, 1.5, 1.82); this.solid(x0, x1, fy - 0.22, fy, 0, 1.62);
    // one railing survived, the other one is only stubs
    const s = new SimpleAccum(), rx = x1 - 0.09;
    for (const z of [0.12, 0.72, 1.36]) s.rod(V(rx, fy - 0.02, z), V(rx, fy + 1.02, z), 0.017, STEEL, 9);
    s.rod(V(rx, fy + 1.02, 0.03), V(rx, fy + 1.02, 1.42), 0.021, STEEL, 10);
    s.rod(V(rx, fy + 0.52, 0.1), V(rx, fy + 0.52, 1.38), 0.012, STEEL, 8);
    s.wire([V(rx, fy + 1.02, 1.42), V(rx, fy + 1.08, 1.62), V(rx, fy + 1.4, 1.98), V(rx, fy + 1.48, 2.3), V(rx, fy + 1.3, 2.42), V(rx, 0, 2.42)], 0.021, STEEL, 26, 10);
    const lx = x0 + 0.09;
    s.rod(V(lx, fy - 0.02, 0.12), V(lx + 0.02, fy + 0.34, 0.13), 0.017, STEEL, 9);
    s.wire([V(lx, fy - 0.02, 0.9), V(lx, fy + 0.2, 0.9), V(lx - 0.12, fy + 0.42, 0.94), V(lx - 0.34, fy + 0.46, 0.98)], 0.017, STEEL, 16, 9);
    this.add(s.build(), this.simple);
    this.solid(rx - 0.02, rx + 0.02, fy, fy + 1.04, 0.03, 1.42);
  }

  /* ---------------------------------------------------------------- locked stair hut */
  private hut() {
    const x0 = -19.2, x1 = -15.4, z0 = 33, z1 = 38.4, h = 2.75;
    const w = new MeshAccum();
    const dz0 = 35.0, dz1 = 35.95, dh = 2.08;
    w.box(x0, x1, 0, h, z0, z1, [0.05, 0, 1, 0], 'y-x+');
    // east face with the door recess
    const fx = (za: number, zb: number, ya: number, yb: number, x: number, ao = 1) => w.face([[x, ya, zb], [x, ya, za], [x, yb, za], [x, yb, zb]], [0.05, 0, ao, 0]);
    // dark enclosed interior behind the walls and door recess so cracks never reveal the building behind
    const ix0 = x0 + 0.12, ix1 = x1 - 0.12, iz0 = z0 + 0.12, iz1 = z1 - 0.12, dark: [number, number, number, number] = [0.05, 0, 0.08, 0];
    w.face([[ix0, 0, iz0], [ix0, 0, iz1], [ix0, h, iz1], [ix0, h, iz0]], dark); // inner west wall (+x)
    w.face([[ix0, 0, iz1], [ix1, 0, iz1], [ix1, h, iz1], [ix0, h, iz1]], dark); // inner south wall (-z)
    w.face([[ix1, 0, iz0], [ix0, 0, iz0], [ix0, h, iz0], [ix1, h, iz0]], dark); // inner north wall (+z)
    w.face([[ix0, h - 0.02, iz0], [ix1, h - 0.02, iz0], [ix1, h - 0.02, iz1], [ix0, h - 0.02, iz1]], dark); // inner ceiling (-y)
    w.face([[ix0, 0.01, iz1], [ix1, 0.01, iz1], [ix1, 0.01, iz0], [ix0, 0.01, iz0]], dark); // inner floor (+y)
    // recessed interior backplate right behind the doorway opening (faces +x)
    fx(dz0 - 0.05, dz1 + 0.05, 0, dh + 0.05, x1 - 0.122, 0.06);
    fx(z0, dz0, 0, h, x1); fx(dz1, z1, 0, h, x1); fx(dz0, dz1, dh, h, x1);
    w.face([[x1 - 0.125, 0, dz0], [x1, 0, dz0], [x1, dh, dz0], [x1 - 0.125, dh, dz0]], [0.05, 0, 0.7, 0]);
    w.face([[x1, 0, dz1], [x1 - 0.125, 0, dz1], [x1 - 0.125, dh, dz1], [x1, dh, dz1]], [0.05, 0, 0.7, 0]);
    w.face([[x1 - 0.125, dh, dz0], [x1, dh, dz0], [x1, dh, dz1], [x1 - 0.125, dh, dz1]], [0.05, 0, 0.6, 0]);
    w.box(x0 - 0.22, x1 + 0.35, h, h + 0.14, z0 - 0.22, z1 + 0.22, [0.1, 0, 0.95, 0.1]);
    w.box(x1, x1 + 0.7, 0, 0.09, dz0 - 0.25, dz1 + 0.25, [0.25, 0, 0.9, 0.3], 'y-');
    this.add(w.build(), this.wallish);
    const s = new SimpleAccum(), X = x1 - 0.1;
    // steel door frame / stop strips sealing the perimeter cracks
    s.box(X - 0.025, X + 0.028, 0, dh, dz0, dz0 + 0.036, STEEL);
    s.box(X - 0.025, X + 0.028, 0, dh, dz1 - 0.036, dz1, STEEL);
    s.box(X - 0.025, X + 0.028, dh - 0.022, dh + 0.005, dz0, dz1, STEEL);
    s.box(X - 0.025, X + 0.03, 0, 0.022, dz0, dz1, STEEL);
    s.box(X - 0.02, X + 0.02, 0.015, dh - 0.01, dz0 + 0.03, dz1 - 0.03, PAINTED);
    for (const [a, b] of [[0.25, 0.95], [1.1, 1.85]]) {
      s.box(X + 0.02, X + 0.028, a, a + 0.02, dz0 + 0.14, dz1 - 0.14, PAINTED); s.box(X + 0.02, X + 0.028, b - 0.02, b, dz0 + 0.14, dz1 - 0.14, PAINTED);
      s.box(X + 0.02, X + 0.028, a, b, dz0 + 0.14, dz0 + 0.16, PAINTED); s.box(X + 0.02, X + 0.028, a, b, dz1 - 0.16, dz1 - 0.14, PAINTED);
    }
    for (const y of [0.25, 1.05, 1.8]) s.rod(V(X + 0.03, y, dz0 + 0.035), V(X + 0.03, y + 0.11, dz0 + 0.035), 0.012, STEEL, 8);
    // hasp, chain and padlock
    s.box(X + 0.02, X + 0.035, 1.02, 1.08, dz1 - 0.2, dz1 - 0.02, STEEL);
    s.box(X + 0.035, X + 0.06, 0.93, 0.99, dz1 - 0.14, dz1 - 0.09, { color: [0.3, 0.25, 0.12], rough: 0.4, f0: 0.3, rust: 0.4 });
    s.wire([V(X + 0.045, 0.98, dz1 - 0.135), V(X + 0.045, 1.03, dz1 - 0.13), V(X + 0.045, 1.03, dz1 - 0.1), V(X + 0.045, 0.98, dz1 - 0.095)], 0.004, GALV, 14, 6);
    // dead bulkhead fitting above the door
    s.box(x1, x1 + 0.05, 2.28, 2.42, 35.38, 35.58, STEEL);
    s.add(new THREE.SphereGeometry(0.06, 14, 10).scale(0.8, 1, 1.3).translate(x1 + 0.07, 2.35, 35.48) as THREE.BufferGeometry, { color: [0.2, 0.22, 0.2], rough: 0.15, f0: 0.05, rust: 0 });
    // rain pipe
    s.rod(V(x1 + 0.06, 0.05, z1 - 0.3), V(x1 + 0.06, h, z1 - 0.3), 0.045, PAINTED, 12);
    for (const y of [0.6, 1.6, 2.5]) s.box(x1, x1 + 0.11, y, y + 0.03, z1 - 0.355, z1 - 0.245, STEEL);
    this.add(s.build(), this.simple);
    this.solid(x0, x1, 0, h, z0, z1); this.solid(x0 - 0.22, x1 + 0.35, h, h + 0.14, z0 - 0.22, z1 + 0.22);
    this.solid(x1, x1 + 0.7, 0, 0.09, dz0 - 0.25, dz1 + 0.25);
    // two mushroom vents
    const v = new MeshAccum();
    for (const [vx, vz] of [[-9.5, 44], [-6.8, 44.6]]) {
      v.box(vx - 0.38, vx + 0.38, 0, 0.72, vz - 0.38, vz + 0.38, [0.12, 0, 0.9, 0.1], 'y-');
      v.box(vx - 0.52, vx + 0.52, 0.92, 1.02, vz - 0.52, vz + 0.52, [0.12, 0, 0.95, 0.1]);
      this.solid(vx - 0.52, vx + 0.52, 0, 1.02, vz - 0.52, vz + 0.52);
    }
    this.add(v.build(), this.concrete);
    const lv = new SimpleAccum();
    for (const [vx, vz] of [[-9.5, 44], [-6.8, 44.6]]) {
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) lv.box(vx + a * 0.33 - 0.03, vx + a * 0.33 + 0.03, 0.72, 0.92, vz + b * 0.33 - 0.03, vz + b * 0.33 + 0.03, STEEL);
      for (let i = 0; i < 4; i++) { const y = 0.745 + i * 0.045; lv.box(vx - 0.33, vx + 0.33, y, y + 0.012, vz - 0.33, vz - 0.31, GALV); lv.box(vx - 0.33, vx + 0.33, y, y + 0.012, vz + 0.31, vz + 0.33, GALV); lv.box(vx - 0.33, vx - 0.31, y, y + 0.012, vz - 0.33, vz + 0.33, GALV); lv.box(vx + 0.31, vx + 0.33, y, y + 0.012, vz - 0.33, vz + 0.33, GALV); }
    }
    this.add(lv.build(), this.simple);
  }

  /* ---------------------------------------------------------------- a chair facing the windows, stacked rebar */
  private furniture() {
    const s = new SimpleAccum(), r = mulberry(7);
    // scaffold left standing beside the tallest stub: the way up for people without a gun
    { const c = FUSE_COLUMN, T: Look = { color: [0.24, 0.2, 0.09], rough: 0.5, f0: 0.12, rust: 0.8 };
      const rack = (x0: number, x1: number, z0: number, z1: number, h: number) => {
        for (const x of [x0 + 0.04, x1 - 0.04]) for (const z of [z0 + 0.04, z1 - 0.04]) { s.rod(V(x, 0, z), V(x, h - 0.04, z), 0.021, T, 10); s.box(x - 0.055, x + 0.055, 0, 0.008, z - 0.055, z + 0.055, STEEL); }
        for (const z of [z0 + 0.04, z1 - 0.04]) { s.rod(V(x0, h - 0.06, z), V(x1, h - 0.06, z), 0.018, T, 9); s.rod(V(x0 + 0.04, 0.16, z), V(x1 - 0.04, h - 0.14, z), 0.013, T, 8); } for (const x of [x0 + 0.04, x1 - 0.04]) for (const y of [0.22, h - 0.1]) s.rod(V(x, y, z0), V(x, y, z1), 0.018, T, 9);
        const n = 3, w = (z1 - z0) / n; for (let i = 0; i < n; i++) s.box(x0 - 0.06, x1 + 0.06, h - 0.04, h, z0 + i * w + 0.008, z0 + (i + 1) * w - 0.008, TIMBER);
        this.solid(x0, x1, 0, h, z0, z1);
      };
      rack(c.x + 0.36, c.x + 1.3, c.z - 0.42, c.z + 0.42, 1.42); rack(c.x + 1.42, c.x + 2.2, c.z - 0.38, c.z + 0.38, 0.74); }
    // bundle of reinforcement and two scaffold planks
    for (let i = 0; i < 26; i++) {
      const x = -11.2 + (i % 9) * 0.024 + r() * 0.012, y = 0.09 + Math.floor(i / 9) * 0.021, a = (r() - 0.5) * 0.05;
      s.rebar([V(x - a, y, 47 + r() * 0.3), V(x, y + 0.004, 49.5), V(x + a, y - 0.004, 52.4 + r() * 0.5)], 0.0095, r);
    }
    for (const z of [47.7, 51.6]) s.box(-11.4, -10.8, 0, 0.08, z, z + 0.09, TIMBER);
    const pl = (x: number, z: number, a: number, y: number) => s.box(-0.115, 0.115, y, y + 0.038, -1.7, 1.7, TIMBER, new THREE.Matrix4().makeRotationY(a).setPosition(x, 0, z));
    pl(-14.6, 14.2, 0.5, 0); pl(-14.3, 14.6, 0.72, 0.038); pl(-16.2, 15.4, -0.3, 0);
    this.add(s.build(), this.simple);
  }

  /* ---------------------------------------------------------------- roof of the megastructure */
  private roof() {
    const c = new MeshAccum();
    const y = ROOF_Y, zi = -DEPTH + 0.28;
    for (const b of BAYS) {
      const z1 = b.kind === 'core' ? CORR_Z0 : -0.28;
      c.face([[b.x0, y, z1], [b.x1, y, z1], [b.x1, y, zi], [b.x0, y, zi]], [0.0, 0, 1, 0.25]);
      if (b.kind === 'core') c.face([[b.x0, y, -0.28], [b.x1, y, -0.28], [b.x1, y, -0.36], [b.x0, y, -0.36]], [0, 0, 0.7, 0.4]);
    }
    this.add(c.build(), this.concrete, false);
    // vents, tanks, dead antennas
    const s = new SimpleAccum(), t = new MeshAccum(), r = mulberry(404);
    for (const b of BAYS) {
      const cx = (b.x0 + b.x1) / 2, q = hash(b.id, 900);
      if (b.kind === 'core') {
        const tx = b.x1 + 1.4;
        for (const [a, d] of [[-0.6, -0.6], [0.6, -0.6], [0.6, 0.6], [-0.6, 0.6]]) t.box(tx + a - 0.1, tx + a + 0.1, y, y + 0.5, -5 + d - 0.1, -5 + d + 0.1, [0.1, 0, 0.9, 0.2]);
        s.add(new THREE.CylinderGeometry(0.95, 0.95, 1.5, 36, 1).translate(tx, y + 1.25, -5), { color: [0.26, 0.28, 0.265], rough: 0.5, f0: 0.12, rust: 0.8 });
        s.add(new THREE.ConeGeometry(1.0, 0.28, 36).translate(tx, y + 2.14, -5), { color: [0.24, 0.26, 0.245], rough: 0.5, f0: 0.12, rust: 0.8 });
        for (const h of [0.55, 1.25, 1.95]) s.add(new THREE.TorusGeometry(0.955, 0.016, 6, 40).rotateX(Math.PI / 2).translate(tx, y + h, -5), STEEL);
        s.wire([V(tx - 0.9, y + 0.7, -5), V(tx - 1.2, y + 0.6, -5), V(tx - 1.25, y + 0.07, -5), V(tx - 2, y + 0.07, -5.4), V(tx - 6, y + 0.07, -5.4)], 0.03, GALV, 40, 8);
      } else if (q < 0.35) {
        const vx = cx + (r() - 0.5), vz = -2 - r() * 4;
        s.rod(V(vx, y, vz), V(vx, y + 0.7, vz), 0.06, GALV, 14);
        s.add(new THREE.ConeGeometry(0.13, 0.1, 16).translate(vx, y + 0.78, vz), GALV);
      } else if (q < 0.45) {
        const ax = cx, az = -6.6;
        s.rod(V(ax, y, az), V(ax + 0.05, y + 3.4, az), 0.018, STEEL, 8);
        for (let i = 0; i < 6; i++) { const L = 0.75 - i * 0.07; s.rod(V(ax - 0.5 + i * 0.2, y + 3.2, az - L / 2), V(ax - 0.5 + i * 0.2, y + 3.2, az + L / 2), 0.005, GALV, 5); }
        s.rod(V(ax - 0.6, y + 3.2, az), V(ax + 0.6, y + 3.2, az), 0.009, GALV, 6);
      }
    }
    s.wire([V(BUILDING_X0 + 2, y + 0.05, -0.55), V(0, y + 0.05, -0.55), V(BUILDING_X1 - 2, y + 0.05, -0.55)], 0.022, GALV, 60, 8);
    this.add(s.build(), this.simple, false);
    this.add(t.build(), this.concrete, false);
    for (const b of BAYS) if (b.kind === 'core') this.solid(b.x1 + 0.6, b.x1 + 2.2, y, y + 2.2, -5.8, -4.2);
  }

  /* ---------------------------------------------------------------- things left behind in the rooms */
  private rooms() {
    const make = (fn: (s: SimpleAccum) => void) => { const s = new SimpleAccum(); fn(s); return s.build(); };
    const kinds = [
      make(basin),
      make((s) => { const r = mulberry(3); for (let i = 0; i < 22; i++) { const a = r() * 6.28, d = Math.sqrt(r()) * 0.42; const g = buildRock(300 + (i % 4), 1, 0.6); g.deleteAttribute('aMask'); s.add(g, { color: [0.36, 0.37, 0.33], rough: 0.95 }, new THREE.Matrix4().compose(V(Math.cos(a) * d, 0.012, Math.sin(a) * d), new THREE.Quaternion().setFromEuler(new THREE.Euler(r(), r() * 6, r())), new THREE.Vector3().setScalar(0.012 + r() * r() * 0.07))); } }),
    ];
    type It = { m: THREE.Matrix4; t: [number, number, number, number] };
    const lists: It[][] = kinds.map(() => []);
    for (const b of BAYS) {
      if (b.kind !== 'cell') continue;
      for (let row = ROW_MIN; row <= ROW_MAX; row++) {
        const ci = cellInfo(b.id, row), y = rowY(row), h = hash(b.id, row, 601), h2 = hash(b.id, row, 602);
        const mod = moduleFor(b.id, row);
        const ceil = mod === MOD.T ? 3.08 : 2.36;
        const t: [number, number, number, number] = mod === MOD.D ? [b.ox - 1.08, y + ceil - 0.09, -1.55, ci.light] : [b.ox - 0.1, y + ceil - 0.09, -0.86, ci.light];
        const put = (k: number, x: number, z: number, a: number) => lists[k].push({ m: new THREE.Matrix4().makeRotationY(a).setPosition(b.ox + x, y, z), t });
        if (b.id === ENTRY_BAY && row === 0) { put(1, 0.9, -0.8, 1); continue; }
        if (h < 0.13) put(0, 2.6, -1.1, -Math.PI / 2);
        else if (h < 0.24) put(1, 0.6 + h2 * 1.2, -0.75 - h2 * 0.4, h2 * 6);
      }
    }
    const mat = this.mat('roomprop', { SIMPLE: '', ROOMPROP: '' });
    kinds.forEach((g, k) => {
      const L = lists[k];
      if (!L.length) return;
      const im = new THREE.InstancedMesh(g, mat, L.length);
      const t = new Float32Array(L.length * 4);
      L.forEach((it, i) => { im.setMatrixAt(i, it.m); t.set(it.t, i * 4); });
      g.setAttribute('iTube', new THREE.InstancedBufferAttribute(t, 4));
      im.frustumCulled = false;
      im.matrixAutoUpdate = false;
      this.roomProps.add(im);
    });
  }
}

/* ------------------------------------------------------------------ layout of the column stubs */
export const COLUMNS: { x: number; z: number; h: number; seed: number }[] = (() => {
  const out: { x: number; z: number; h: number; seed: number }[] = [];
  const r = mulberry(88);
  for (const x of [-19, -13, -7]) for (const z of [6, 12, 18, 24, 30, 42, 48, 54]) {
    if ((x === -19 && z > 29 && z < 42) || r() < 0.16) continue;
    const q = r();
    out.push({ x, z, h: q < 0.45 ? 0.25 + r() * 0.5 : q < 0.8 ? 1 + r() * 1.3 : 2.7 + r() * 0.7, seed: 10 + out.length });
  }
  for (const z of [36, 42, 48, 54]) out.push({ x: -1, z, h: 0.3 + clamp(r() * 1.6, 0, 1.4), seed: 60 + z });
  return out;
})();

/** the stub that carries the third fuse: the tallest one on the way to the gangway */
export const FUSE_COLUMN = COLUMNS.filter((c) => c.z < 32 && c.h > 1.5).sort((a, b) => b.h - a.h)[0] ?? COLUMNS[0];

/* ------------------------------------------------------------------ props */

function basin(s: SimpleAccum) {
  const c: Look = { color: [0.62, 0.65, 0.60], rough: 0.18, f0: 0.05, rust: 0.25 };
  const p = 0.24;
  s.box(-p, p, 0.72, 0.735, 0, 0.4, c);
  s.box(-p, p, 0.735, 0.86, 0, 0.05, c); s.box(-p, p, 0.735, 0.86, 0.375, 0.4, c);
  s.box(-p, -p + 0.025, 0.735, 0.86, 0.05, 0.375, c); s.box(p - 0.025, p, 0.735, 0.86, 0.05, 0.375, c);
  s.rod(V(0, 0, 0.13), V(0, 0.72, 0.13), 0.02, GALV, 10);
  s.rod(V(0, 0.86, 0.03), V(0, 1.0, 0.03), 0.011, GALV, 8); s.rod(V(0, 1.0, 0.03), V(0, 0.98, 0.16), 0.009, GALV, 8);
  s.box(-0.2, 0.2, 1.25, 1.75, 0, 0.008, { color: [0.20, 0.235, 0.215], rough: 0.08, f0: 0.4, rust: 0.12 });
}
export { ENTRY_X, ROOM_Z };
