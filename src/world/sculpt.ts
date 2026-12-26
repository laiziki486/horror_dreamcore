import * as THREE from 'three';
import { clamp, fbm3, mix, mulberry, noise3, ridged3, smooth } from './noise';

/* ================================================================== helpers */

export class MeshAccum {
  pos: number[] = [];
  mask: number[] = [];
  idx: number[] = [];
  vert(x: number, y: number, z: number, m: [number, number, number, number]) {
    this.pos.push(x, y, z);
    this.mask.push(...m);
    return this.pos.length / 3 - 1;
  }
  tri(a: number, b: number, c: number) { this.idx.push(a, b, c); }
  quad(a: number, b: number, c: number, d: number) { this.idx.push(a, b, c, a, c, d); }
  /** flat quad with its own vertices */
  face(p: [number, number, number][], m: [number, number, number, number] = [0, 0, 1, 0]) {
    const i = p.map((q) => this.vert(q[0], q[1], q[2], m));
    this.quad(i[0], i[1], i[2], i[3]);
  }
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, m: [number, number, number, number] = [0, 0, 1, 0], skip = '') {
    if (!skip.includes('z+')) this.face([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], m);
    if (!skip.includes('z-')) this.face([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], m);
    if (!skip.includes('x+')) this.face([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], m);
    if (!skip.includes('x-')) this.face([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], m);
    if (!skip.includes('y+')) this.face([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], m);
    if (!skip.includes('y-')) this.face([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], m);
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('aMask', new THREE.Float32BufferAttribute(this.mask, 4));
    g.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeVertexNormals();
    return g;
  }
}

/* ================================================================== broken kerb */

interface Chip { t: number; L: number; D: number; side: 1 | -1; tilt: number }
interface Joint { t: number; w: number; dh: number; dx: number }

export interface KerbSpec {
  /** outer edge line: position(t) = origin + dir * t ; outward normal n (xz) */
  origin: [number, number];
  dir: [number, number];
  out: [number, number];
  t0: number;
  t1: number;
  width: number;
  height: number;
  seed: number;
  /** longitudinal / profile step for a given t */
  step: (t: number) => number;
  profile: (t: number) => number;
  wander?: (t: number) => number;
  chips?: Chip[];
  joints?: Joint[];
  /** longitudinal cracks: range and lateral position */
  cracks?: { a: number; b: number; c: number; seed: number; depth: number }[];
  density?: number;
}

/** Sculpts a cast kerb by projecting a profile grid onto a signed distance function. */
export function buildKerb(s: KerbSpec, acc: MeshAccum) {
  const rnd = mulberry(s.seed);
  const W = s.width, H = s.height;
  const chips: Chip[] = [...(s.chips ?? [])];
  const dens = s.density ?? 2.6;
  const n = Math.floor((s.t1 - s.t0) * dens);
  for (let i = 0; i < n; i++) {
    const big = rnd() < 0.12;
    chips.push({ t: mix(s.t0, s.t1, rnd()), L: big ? 0.08 + rnd() * 0.16 : 0.015 + rnd() * 0.05, D: big ? 0.025 + rnd() * 0.035 : 0.006 + rnd() * 0.016, side: rnd() < 0.6 ? 1 : -1, tilt: 0.45 + rnd() * 0.75 });
  }
  chips.sort((a, b) => a.t - b.t);
  const joints = s.joints ?? [];
  const cracks = s.cracks ?? [];
  const wander = s.wander ?? (() => 0);

  // rounded profile running outer-bottom -> outer top -> inner top -> inner bottom
  const R = 0.016, yb = -0.12, yi = -0.02;
  const pts: { a: number; y: number; na: number; ny: number; s: number }[] = [];
  const L1 = H - R - yb, L2 = (Math.PI / 2) * R, L3 = W - 2 * R, L5 = H - R - yi;
  const total = L1 + L2 + L3 + L2 + L5;
  const profileAt = (d: number) => {
    if (d < L1) return { a: 0, y: yb + d, na: -1, ny: 0 };
    d -= L1;
    if (d < L2) { const q = d / R; return { a: R - R * Math.cos(q), y: H - R + R * Math.sin(q), na: -Math.cos(q), ny: Math.sin(q) }; }
    d -= L2;
    if (d < L3) return { a: R + d, y: H, na: 0, ny: 1 };
    d -= L3;
    if (d < L2) { const q = d / R; return { a: W - R + R * Math.sin(q), y: H - R + R * Math.cos(q), na: Math.sin(q), ny: Math.cos(q) }; }
    d -= L2;
    return { a: W, y: H - R - d, na: 1, ny: 0 };
  };

  // profile resolution may change along the kerb: emit it in runs of constant resolution
  let t = s.t0;
  let c0 = 0;
  while (t < s.t1 - 1e-6) {
    const nv = Math.max(10, Math.round(total / s.profile(t)));
    const rows: number[][] = [];
    const ps = s.profile(t);
    pts.length = 0;
    for (let i = 0; i <= nv; i++) pts.push({ ...profileAt(Math.min(total - 1e-6, (i / nv) * total)), s: i });
    for (;;) {
      while (c0 < chips.length && chips[c0].t < t - 0.5) c0++;
      // segment state
      let dh = 0, dx = 0, gap = 1e9, gapW = 0;
      for (const j of joints) {
        if (t > j.t) { dh = j.dh; dx = j.dx; }
        const g = Math.abs(t - j.t);
        if (g < gap) { gap = g; gapW = j.w; }
      }
      let dO = 0.005 + 0.012 * Math.abs(fbm3(t * 5.1, s.seed, 1.3, 4)) + 0.0025 * noise3(t * 26, s.seed, 4) + 0.0012 * noise3(t * 75, s.seed, 6);
      let dI = 0.004 + 0.009 * Math.abs(fbm3(t * 4.3, s.seed, 7.7, 4)) + 0.002 * noise3(t * 23, s.seed, 9);
      let tO = 0.785, tI = 0.785;
      for (let k = c0; k < chips.length && chips[k].t < t + 0.5; k++) {
        const c = chips[k];
        const q = Math.abs(t - c.t) / c.L;
        if (q >= 1) continue;
        const v = c.D * Math.pow(1 - q * q, 0.85) * (0.86 + 0.34 * noise3(t * 21, k, 2.2) + 0.12 * noise3(t * 58, k, 5));
        if (c.side > 0) { if (v > dO) { dO = v; tO = c.tilt; } } else if (v > dI) { dI = v; tI = c.tilt; }
      }
      const cO = Math.cos(tO), sO = Math.sin(tO), cI = Math.cos(tI), sI = Math.sin(tI);
      const h = H + dh + 0.004 * fbm3(t * 1.7, s.seed, 3, 3);
      const wO = dx + 0.006 * fbm3(t * 1.1, s.seed, 11, 3), wI = dx + 0.007 * fbm3(t * 1.3, s.seed, 15, 3);
      const wd = wander(t);
      const row: number[] = [];
      for (const p of pts) {
        // sphere trace from just outside towards the core
        // (all rays converge on a convex core, so chipped surfaces never fold over themselves)
        let dist = 0;
        const ca = clamp(p.a, W * 0.36, W * 0.64), cy = clamp(p.y, -0.2, 0.022);
        const rl = Math.hypot(p.a - ca, p.y - cy) || 1;
        const ra = (p.a - ca) / rl, ry = (p.y - cy) / rl;
        const a0 = p.a + ra * 0.03, y0 = p.y + ry * 0.03;
        let frac = 0, a = a0, y = y0;
        for (let it = 0; it < 12; it++) {
          a = a0 - ra * dist; y = y0 - ry * dist;
          let d = Math.max(-(a - wO), a - (W + wI), y - h);
          const e1 = -(a - wO) * cO + (y - h) * sO + dO * 1.25;
          const e2 = (a - W - wI) * cI + (y - h) * sI + dI * 1.25;
          frac = Math.max(e1, e2) - d;
          d = Math.max(d, e1, e2);
          if (gap < gapW + 0.03) {
            const g = gapW + Math.min(0.012, gapW * 0.7) * noise3(a * 40, y * 40, s.seed) - gap;
            if (g > 0) { d = Math.max(d, Math.min(g + 0.02, y - 0.012 - 0.02 * noise3(a * 30, t * 30, 3))); frac = 1; }
          }
          if (d < 0.0004) break;
          dist += d * 0.98;
          if (dist > rl + 0.02) break;
        }
        // surface relief: coarse pitting everywhere, rough aggregate on fractures
        const fr = clamp(frac * 160, 0, 1);
        const wx = t * 1.0, rel =
          0.0030 * fbm3(wx * 11, a * 11, y * 11 + s.seed, 3) + fr * 0.0060 * noise3(wx * 27, a * 27, y * 27 + 4) +
          mix(0.0008, 0.0034, fr) * noise3(wx * 85, a * 85, y * 85) +
          (ps < 0.012 ? mix(0.0006, 0.0018, fr) * noise3(wx * 210, a * 210, y * 210) : 0);
        a += ra * rel; y += ry * rel;
        // cracks
        let ck = 0;
        for (const c of cracks) {
          if (t < c.a || t > c.b || p.ny < 0.25) continue;
          const path = c.c + 0.022 * fbm3(t * 4.2, c.seed, 2, 3) + 0.006 * noise3(t * 38, c.seed, 8);
          const wdt = 0.0036 * smooth(c.a, c.a + 0.18, t) * smooth(c.b, c.b - 0.22, t) + 0.0004;
          const q = (a - path) / wdt;
          const v = Math.exp(-q * q);
          if (v > ck) ck = v;
          y -= c.depth * v;
          if (a > path) y -= 0.0028 * smooth(c.a, c.a + 0.3, t) * smooth(c.b, c.b - 0.3, t) * smooth(path + 0.07, path, a);
        }
        if (gap < gapW + 0.004) ck = Math.max(ck, 0.35);
        const world = wd - 0; // lateral wander moves the whole section
        const px = s.origin[0] + s.dir[0] * t + s.out[0] * (world - a);
        const pz = s.origin[1] + s.dir[1] * t + s.out[1] * (world - a);
        const inner = p.na > 0.5 ? 1 : 0;
        const ao = clamp(0.66 + 0.34 * smooth(-0.01, 0.05, y) - ck * 0.5, 0.2, 1) * (p.na < -0.5 ? smooth(-0.14, 0.05, y) * 0.6 + 0.4 : 1);
        const dust = inner * smooth(0.05, 0.0, y) * 0.9 + (p.ny > 0.7 ? 0.35 * smooth(0.1, 0.5, noise3(t * 6, a * 9, 5)) : 0);
        row.push(acc.vert(px, y, pz, [fr, ck, ao, clamp(dust, 0, 1)]));
      }
      rows.push(row);
      if (t >= s.t1 - 1e-6) break;
      if (rows.length > 1 && Math.abs(s.profile(t) - ps) > 1e-6) break;
      t = Math.min(s.t1, t + s.step(t));
    }
    // winding depends on the handedness of (dir, out)
    const flip = s.dir[0] * s.out[1] - s.dir[1] * s.out[0] < 0;
    for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j < nv; j++) {
      const a = rows[i][j], b = rows[i + 1][j], c = rows[i + 1][j + 1], d = rows[i][j + 1];
      if (flip) acc.quad(a, d, c, b); else acc.quad(a, b, c, d);
    }
  }
}

/* ================================================================== rocks */

/** angular fragment: intersection of random half spaces sampled on an icosphere */
export function buildRock(seed: number, detail: number, flat: number, planes = 11, facet = 0): THREE.BufferGeometry {
  const r = mulberry(seed * 7919 + 13);
  const ico = new THREE.IcosahedronGeometry(1, detail);
  const src = ico.attributes.position;
  const key = new Map<string, number>();
  const verts: THREE.Vector3[] = [];
  const index: number[] = [];
  for (let i = 0; i < src.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(src, i).normalize();
    const k = `${v.x.toFixed(4)},${v.y.toFixed(4)},${v.z.toFixed(4)}`;
    let id = key.get(k);
    if (id === undefined) { id = verts.length; verts.push(v); key.set(k, id); }
    index.push(id);
  }
  const N: { n: THREE.Vector3; d: number }[] = [];
  for (let i = 0; i < planes; i++) {
    const z = r() * 2 - 1, a = r() * Math.PI * 2, q = Math.sqrt(1 - z * z);
    N.push({ n: new THREE.Vector3(q * Math.cos(a), z, q * Math.sin(a)), d: 0.42 + r() * 0.42 });
  }
  N.push({ n: new THREE.Vector3(0, 1, 0).applyAxisAngle(new THREE.Vector3(1, 0, 0), (r() - 0.5) * 0.3), d: 0.62 });
  N.push({ n: new THREE.Vector3(0, -1, 0), d: 0.6 });
  const sx = 0.8 + r() * 0.5, sz = 0.65 + r() * 0.4;
  const pos: number[] = [], mask: number[] = [];
  for (const v of verts) {
    let d = 1.05;
    // soft minimum keeps worn arrises
    for (const p of N) { const c = v.dot(p.n); if (c > 0.05) { const q = p.d / c; const k = 0.035; const h = clamp(0.5 + (0.5 * (d - q)) / k, 0, 1); d = mix(d, q, h) - k * h * (1 - h); } }
    d *= 1 + 0.035 * fbm3(v.x * 4 + seed, v.y * 4, v.z * 4, 3) + 0.018 * noise3(v.x * 13, v.y * 13 + seed, v.z * 13);
    const y = v.y * d * flat;
    pos.push(v.x * d * sx, y, v.z * d * sz);
    mask.push(0.85, 0, clamp(0.72 + 0.45 * (y / flat), 0.35, 1), clamp(-y / flat - 0.2, 0, 1) * 0.4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aMask', new THREE.Float32BufferAttribute(mask, 4));
  g.setIndex(index);
  g.computeVertexNormals();
  ico.dispose();
  if (facet <= 0) return g;
  // broken faces: lean the smooth normals towards the face normals
  const h = g.toNonIndexed();
  const sn = (h.attributes.normal.array as Float32Array).slice();
  h.computeVertexNormals();
  const fn = h.attributes.normal.array as Float32Array;
  for (let i = 0; i < fn.length; i += 3) {
    const x = mix(sn[i], fn[i], facet), y = mix(sn[i + 1], fn[i + 1], facet), z = mix(sn[i + 2], fn[i + 2], facet), l = Math.hypot(x, y, z) || 1;
    fn[i] = x / l; fn[i + 1] = y / l; fn[i + 2] = z / l;
  }
  return h;
}

/* ================================================================== broken column */

/** square column whose head has been torn off; returns the top centre height */
export function buildColumn(acc: MeshAccum, cx: number, cz: number, w: number, h: number, seed: number) {
  const per = 44, rowsN = Math.max(6, Math.round(h / 0.06));
  const ring = (k: number) => {
    const q = (k / per) * 4, e = Math.floor(q) % 4, f = (q % 1) * 2 - 1;
    const c: [number, number][] = [[f, -1], [1, f], [-f, 1], [-1, -f]];
    return c[e];
  };
  const topAt = (a: number, b: number) => h - 0.16 * h * clamp(0.5 + fbm3(a * 1.4 + seed, b * 1.4, seed, 3), 0, 1) - 0.06 * ridged3(a * 5, b * 5, seed, 3);
  const grid: number[][] = [];
  for (let j = 0; j <= rowsN; j++) {
    const row: number[] = [];
    for (let k = 0; k < per; k++) {
      const [a, b] = ring(k);
      const top = topAt(a, b);
      const f = j / rowsN, y = f * top;
      const near = smooth(0.22, 0.0, top - y);
      const corner = Math.min(1, Math.abs(a) * Math.abs(b));
      let ins = near * (0.05 + 0.10 * clamp(fbm3(a * 3 + seed, y * 9, b * 3, 3) + 0.4, 0, 1));
      const chip = smooth(0.35, 0.75, noise3(k * 0.0 + a * 1.2 + seed, y * 4.5, b * 1.2)) * corner * 0.05;
      ins = Math.max(ins, chip) + 0.004 * corner;
      const rg = 0.004 * noise3(a * 11, y * 28, b * 11 + seed);
      const r = 1 - (ins + rg) / (w / 2);
      row.push(acc.vert(cx + a * r * w * 0.5, y, cz + b * r * w * 0.5, [clamp(ins * 26, 0, 1), 0, mix(0.55, 1, smooth(0, 0.3, y)), smooth(0.25, 0, y) * 0.7]));
    }
    grid.push(row);
  }
  for (let j = 0; j < rowsN; j++) for (let k = 0; k < per; k++) {
    const k2 = (k + 1) % per;
    acc.quad(grid[j][k], grid[j + 1][k], grid[j + 1][k2], grid[j][k2]);
  }
  // torn cap
  let prev = grid[rowsN];
  const caps = 7;
  for (let c = 1; c <= caps; c++) {
    const f = 1 - c / caps, row: number[] = [];
    for (let k = 0; k < per; k++) {
      const [a0, b0] = ring(k);
      const a = a0 * f * 0.86, b = b0 * f * 0.86;
      const y = topAt(a, b) + 0.05 * (1 - f) + 0.035 * noise3(a * 7 + seed, b * 7, 2);
      row.push(acc.vert(cx + a * w * 0.5, y, cz + b * w * 0.5, [1, 0, 0.85, 0.1]));
    }
    for (let k = 0; k < per; k++) { const k2 = (k + 1) % per; acc.quad(prev[k], row[k], row[k2], prev[k2]); }
    prev = row;
  }
}

/* ================================================================== simple (metal / timber) parts */

export interface Look { color: [number, number, number]; rough: number; f0?: number; rust?: number }
export class SimpleAccum {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  mask: number[] = [];
  idx: number[] = [];
  /** a negative roughness marks a self-lit part, |rough| being its radiance */
  add(g: THREE.BufferGeometry, look: Look, m?: THREE.Matrix4, ao = 1) {
    if (m) g.applyMatrix4(m);
    const base = this.pos.length / 3;
    const p = g.attributes.position, n = g.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      this.pos.push(p.getX(i), p.getY(i), p.getZ(i));
      this.nor.push(n.getX(i), n.getY(i), n.getZ(i));
      this.col.push(...look.color);
      this.mask.push(look.rough, look.f0 ?? 0.04, ao, look.rust ?? 0);
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) this.idx.push(base + g.index.getX(i));
    else for (let i = 0; i < p.count; i++) this.idx.push(base + i);
    g.dispose();
    return this;
  }
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, look: Look, m?: THREE.Matrix4) {
    const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0);
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    return this.add(g, look, m);
  }
  rod(a: THREE.Vector3, b: THREE.Vector3, r: number, look: Look, seg = 10) {
    const d = b.clone().sub(a);
    const g = new THREE.CylinderGeometry(r, r, d.length(), seg, 1);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
    g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    return this.add(g, look);
  }
  wire(pts: THREE.Vector3[], r: number, look: Look, seg = 24, rad = 7) {
    return this.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), seg, r, rad, false), look);
  }
  /** deformed reinforcement bar with ribs */
  rebar(pts: THREE.Vector3[], r: number, rnd: () => number) {
    const c = 0.8 + rnd() * 0.5;
    return this.wire(pts, r, { color: [0.17 * c, 0.092 * c, 0.055 * c], rough: 0.82, rust: 0.8 }, 18, 7);
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aColor', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aMask', new THREE.Float32BufferAttribute(this.mask, 4));
    g.setIndex(this.idx);
    return g;
  }
}
