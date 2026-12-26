import * as THREE from 'three';
import { buildingFrag, buildingVert } from '../render/building.glsl';
import {
  BACK_SHIFT, CEIL_H, CORR_Z0, CORR_Z1, DEPTH, LM_SIZE, MAT, MOD, MODULES, ROOM_Z, WALL_T, WIN_HALF, packLightmap,
  type LmRect, type Patch, type Solid, type V3,
} from './modules';
import {
  BAYS, BUILDING_X0, BUILDING_X1, PARAPET_TOP, ROOF_Y, ROW_MAX, ROW_MIN, TWIN_Z, WALL_BOTTOM,
  backInfo, bayIndexAt, cellInfo, hash, moduleFor, rowAt, rowY,
} from './layout';

/* ------------------------------------------------------------------ geometry */

export function geometryFrom(patches: Patch[], rects: (LmRect | null)[] | null, keep: (p: Patch) => boolean): THREE.BufferGeometry {
  const idx = patches.map((_, i) => i).filter((i) => !patches[i].bakeOnly && keep(patches[i]));
  const n = idx.length;
  const pos = new Float32Array(n * 12), nor = new Float32Array(n * 12), lm = new Float32Array(n * 8), mat = new Float32Array(n * 8);
  const index = new Uint32Array(n * 6);
  idx.forEach((pi, k) => {
    const p = patches[pi];
    const r = rects ? (rects[pi] ?? (p.copyLm !== undefined ? rects[p.copyLm] : null)) : null;
    const nx = p.u[1] * p.v[2] - p.u[2] * p.v[1], ny = p.u[2] * p.v[0] - p.u[0] * p.v[2], nz = p.u[0] * p.v[1] - p.u[1] * p.v[0];
    const L = Math.hypot(nx, ny, nz);
    for (let c = 0; c < 4; c++) {
      const s = c === 1 || c === 2 ? 1 : 0, t = c >= 2 ? 1 : 0;
      const o = (k * 4 + c) * 3;
      for (let a = 0; a < 3; a++) pos[o + a] = p.o[a] + p.u[a] * s + p.v[a] * t;
      nor[o] = nx / L; nor[o + 1] = ny / L; nor[o + 2] = nz / L;
      const q = (k * 4 + c) * 2;
      if (r) { lm[q] = (r.x + s * r.w) / LM_SIZE; lm[q + 1] = (r.y + t * r.h) / LM_SIZE; }
      else if (p.tag === 3) { lm[q] = s; lm[q + 1] = t; } // plates carry their own uv
      mat[q] = p.mat; mat[q + 1] = p.tag ?? 0;
    }
    index.set([k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3], k * 6);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('aLm', new THREE.BufferAttribute(lm, 2));
  g.setAttribute('aMat', new THREE.BufferAttribute(mat, 2));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  return g;
}

export class Batch {
  mesh: THREE.InstancedMesh;
  a: THREE.InstancedBufferAttribute;
  b: THREE.InstancedBufferAttribute;
  c: THREE.InstancedBufferAttribute | null = null;
  n = 0;
  constructor(geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, extra = false) {
    this.mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, cap));
    this.a = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, cap) * 4), 4);
    this.b = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, cap) * 4), 4);
    geo.setAttribute('iA', this.a);
    geo.setAttribute('iB', this.b);
    if (extra) { this.c = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, cap) * 4), 4); geo.setAttribute('iC', this.c); }
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.matrixAutoUpdate = false;
  }
  reset() { this.n = 0; }
  push(x: number, y: number, z: number, flip: boolean, A: [number, number, number, number], B: [number, number, number, number]) {
    const m = this.mesh.instanceMatrix.array as Float32Array;
    const o = this.n * 16, s = flip ? -1 : 1;
    m.fill(0, o, o + 16);
    m[o] = s; m[o + 5] = 1; m[o + 10] = s; m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
    (this.a.array as Float32Array).set(A, this.n * 4);
    (this.b.array as Float32Array).set(B, this.n * 4);
    this.n++;
  }
  pushRot(x: number, y: number, z: number, ang: number, A: number[], B: number[], C: number[]) {
    if (this.n >= this.a.count) return;
    const m = this.mesh.instanceMatrix.array as Float32Array, o = this.n * 16, c = Math.cos(ang), s = Math.sin(ang);
    m.fill(0, o, o + 16);
    m[o] = c; m[o + 2] = -s; m[o + 5] = 1; m[o + 8] = s; m[o + 10] = c; m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
    (this.a.array as Float32Array).set(A, this.n * 4);
    (this.b.array as Float32Array).set(B, this.n * 4);
    (this.c!.array as Float32Array).set(C, this.n * 4);
    this.n++;
  }
  commit() {
    this.mesh.count = this.n;
    this.mesh.visible = this.n > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.a.needsUpdate = true;
    this.b.needsUpdate = true;
    if (this.c) this.c.needsUpdate = true;
  }
}

/* ------------------------------------------------------------------ static skin (blank wall, parapets, gables) */

function staticSkin(): Patch[] {
  const P: Patch[] = [];
  const M = MAT.EXTERIOR;
  const q = (o: V3, u: V3, v: V3) => { if (Math.hypot(...u) > 1e-5 && Math.hypot(...v) > 1e-5) P.push({ o, u, v, mat: M, lm: 0 }); };
  const zf = (x0: number, x1: number, y0: number, y1: number, z: number, dir: number) =>
    dir > 0 ? q([x0, y0, z], [x1 - x0, 0, 0], [0, y1 - y0, 0]) : q([x1, y0, z], [x0 - x1, 0, 0], [0, y1 - y0, 0]);
  const xf = (z0: number, z1: number, y0: number, y1: number, x: number, dir: number) =>
    dir > 0 ? q([x, y0, z1], [0, 0, z0 - z1], [0, y1 - y0, 0]) : q([x, y0, z0], [0, 0, z1 - z0], [0, y1 - y0, 0]);
  const yf = (x0: number, x1: number, z0: number, z1: number, y: number, dir: number) =>
    dir > 0 ? q([x0, y, z0], [0, 0, z1 - z0], [x1 - x0, 0, 0]) : q([x0, y, z0], [x1 - x0, 0, 0], [0, 0, z1 - z0]);
  const skin = (x0: number, x1: number, y0: number, y1: number, pier: boolean, side: 1 | -1) => {
    const z = side > 0 ? 0 : -DEPTH;
    if (!pier) { zf(x0, x1, y0, y1, z, side); return; }
    const g = 0.05, d = 0.09 * side;
    for (const gx of [x0, x1 - g]) {
      zf(gx, gx + g, y0, y1, z - d, side);
      xf(Math.min(z, z - d), Math.max(z, z - d), y0, y1, gx, 1);
      xf(Math.min(z, z - d), Math.max(z, z - d), y0, y1, gx + g, -1);
    }
    zf(x0 + g, x1 - g, y0, y1, z, side);
  };
  const yLow = rowY(ROW_MIN) - 0.64;
  // split the tall blank wall so interpolation keeps precision
  const cuts = [WALL_BOTTOM, -110, -70, -40, yLow];
  for (const b of BAYS) {
    const pier = b.kind !== 'cell';
    for (const side of [1, -1] as const) {
      for (let i = 0; i < cuts.length - 1; i++) skin(b.x0, b.x1, cuts[i], cuts[i + 1], pier, side);
      skin(b.x0, b.x1, ROOF_Y - 0.64, PARAPET_TOP - 0.07, pier, side);
    }
    if (b.kind === 'pier1' || b.kind === 'pier2') skin(b.x0, b.x1, rowY(ROW_MIN) + CEIL_H, rowY(ROW_MIN + 1) - 0.64, true, 1);
    if (pier) skin(b.x0, b.x1, yLow, ROOF_Y - 0.64, true, -1);
  }
  // opaque strips inside the wall behind every joint between two bays: no pinholes of light
  for (const b of BAYS) for (const x of [b.x0, b.x1]) { zf(x - 0.42, x + 0.42, rowY(ROW_MIN) - 0.64, ROOF_Y, -0.102, 1); zf(x - 0.42, x + 0.42, rowY(ROW_MIN) - 0.64, ROOF_Y, -DEPTH + 0.102, -1); }
  // parapets: inner faces and overhanging coping
  const X0 = BUILDING_X0 - 0.3, X1 = BUILDING_X1 + 0.3;
  const cop = (x0: number, x1: number, z0: number, z1: number) => {
    const a = PARAPET_TOP - 0.07, c = PARAPET_TOP;
    zf(x0, x1, a, c, z1, 1); zf(x0, x1, a, c, z0, -1); xf(z0, z1, a, c, x0, -1); xf(z0, z1, a, c, x1, 1);
    yf(x0, x1, z0, z1, c, 1); yf(x0, x1, z0, z1, a, -1);
  };
  zf(X0, X1, ROOF_Y, PARAPET_TOP - 0.07, -0.28, -1);
  zf(X0, X1, ROOF_Y, PARAPET_TOP - 0.07, -DEPTH + 0.28, 1);
  cop(X0 - 0.04, X1 + 0.04, -0.33, 0.045);
  cop(X0 - 0.04, X1 + 0.04, -DEPTH - 0.045, -DEPTH + 0.33);
  cop(X0 - 0.045, X0 + 0.33, -DEPTH + 0.33, -0.33);
  cop(X1 - 0.33, X1 + 0.045, -DEPTH + 0.33, -0.33);
  xf(-DEPTH, 0, ROOF_Y, PARAPET_TOP - 0.07, X0 + 0.28, 1);
  xf(-DEPTH, 0, ROOF_Y, PARAPET_TOP - 0.07, X1 - 0.28, -1);
  // gable walls, outside and at the corridor ends
  for (let i = 0; i < cuts.length; i++) {
    const a = cuts[i], c = i + 1 < cuts.length ? cuts[i + 1] : PARAPET_TOP - 0.07;
    xf(-DEPTH, 0, a, c, X0, -1);
    xf(-DEPTH, 0, a, c, X1, 1);
    for (const side of [1, -1]) {
      const z = side > 0 ? 0 : -DEPTH;
      zf(X0, BUILDING_X0, a, c, z, side);
      zf(BUILDING_X1, X1, a, c, z, side);
    }
  }
  xf(CORR_Z1, CORR_Z0, yLow, ROOF_Y, BUILDING_X0 + 0.002, 1);
  xf(CORR_Z1, CORR_Z0, yLow, ROOF_Y, BUILDING_X1 - 0.002, -1);
  return P;
}

/* ------------------------------------------------------------------ building */

export interface BuildingOptions { uniforms: Record<string, THREE.IUniform>; lightmap: THREE.DataArrayTexture }

export class Building {
  group = new THREE.Group();
  material: THREE.ShaderMaterial;
  private near: Batch[] = [];
  private far: Batch[] = [];
  private back: Record<number, Batch> = {};
  private backNear: Record<number, Batch> = {};
  showBack = false;
  private twin: Batch; private twinAt = new Map<number, number>(); private twinLight = new Map<number, number>();
  /** light one window of the dark twin (null: back to what it was) */
  setTwin(bay: number, row: number, light: number | null) {
    const i = this.twinAt.get(row * 512 + bay); if (i === undefined) return; const a = this.twin.a.array as Float32Array;
    if (!this.twinLight.has(i)) this.twinLight.set(i, a[i * 4 + 1]); a[i * 4 + 1] = light ?? this.twinLight.get(i)!; this.twin.a.needsUpdate = true;
  }
  private last = new THREE.Vector3(1e9, 0, 0);
  private lastBack = false;
  nearRadius = 17;

  constructor(opt: BuildingOptions) {
    const tubeA: THREE.Vector3[] = [], tubeB: THREE.Vector3[] = [];
    for (const m of MODULES) {
      const t = m.roomTubes[0];
      tubeA.push(t ? new THREE.Vector3(...t.a) : new THREE.Vector3(0, 100, 0));
      tubeB.push(t ? new THREE.Vector3(...t.b) : new THREE.Vector3(1, 100, 0));
    }
    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: buildingVert,
      fragmentShader: buildingFrag,
      uniforms: { ...opt.uniforms, uLightmap: { value: opt.lightmap }, uTubeA: { value: tubeA }, uTubeB: { value: tubeB } },
    });

    const cells = BAYS.length * (ROW_MAX - ROW_MIN + 1);
    MODULES.forEach((m) => {
      const rects = packLightmap(m);
      const closed = ['A', 'D', 'T'].includes(m.name);
      const g0 = geometryFrom(m.patches, rects, () => true);
      const g1 = geometryFrom(m.patches, rects, (p) => !p.detail && !(closed && p.corr) && !(m.name[0] === 'F' && p.corr));
      const n = new Batch(g0, this.material, m.name[0] === 'R' ? 12 : 900);
      const f = new Batch(g1, this.material, cells);
      this.near.push(n); this.far.push(f);
      this.group.add(n.mesh, f.mesh);
      if (closed) {
        const b = new Batch(geometryFrom(m.patches, rects, (p) => !p.detail && !p.corr), this.material, cells);
        this.back[MOD[m.name]] = b;
        const bn = new Batch(geometryFrom(m.patches, rects, (p) => !p.corr), this.material, 500);
        this.backNear[MOD[m.name]] = bn;
        this.group.add(b.mesh, bn.mesh);
      }
    });

    // blank wall, parapets, gables
    const skin = new Batch(geometryFrom(staticSkin(), null, () => true), this.material, 1);
    skin.push(0, 0, 0, false, [9, 0, 0, 0.5], [0.5, 0, 0, 0]);
    skin.commit();
    this.group.add(skin.mesh);

    // roof houses
    const rh = this.near[MOD.ROOFHOUSE];
    BAYS.forEach((b) => {
      if (b.kind === 'core') rh.push(b.ox, ROOF_Y, 0, false, [MOD.ROOFHOUSE, 0.45, hash(b.id, 77) < 0.4 ? 1 : 0, hash(b.id, 78)], [0.5, 22, 0, 0]);
    });
    rh.commit();

    // the dark twin on the far side of the void
    const twinGeo = geometryFrom(MODULES[MOD.A].patches, packLightmap(MODULES[MOD.A]), (p) => !p.detail && !p.corr);
    this.twin = new Batch(twinGeo, this.material, 2600);
    for (const b of BAYS) {
      if (b.x0 < -110 || b.x0 > 150) continue;
      if (b.kind !== 'cell') continue;
      for (let r = ROW_MIN + 1; r <= ROW_MAX; r++) {
        const h = hash(b.id, r, 201);
        const lit = h < 0.018 ? 0.9 : h < 0.03 ? 0.25 : 0;
        this.twinAt.set(r * 512 + b.id, this.twin.n);
        this.twin.push(b.ox, rowY(r), TWIN_Z, true, [MOD.A, lit, h < 0.006 ? 1 : 0, hash(b.id, r, 202)], [0.5, 0, 0, 0]);
      }
    }
    this.twin.commit();
    this.twin.mesh.frustumCulled = true;
    this.twin.mesh.computeBoundingSphere();
    this.group.add(this.twin.mesh);
    // its blank masonry
    const tp: Patch[] = [];
    const tq = (x0: number, x1: number, y0: number, y1: number) => tp.push({ o: [x1, y0, TWIN_Z], u: [x0 - x1, 0, 0], v: [0, y1 - y0, 0], mat: MAT.EXTERIOR, lm: 0 });
    for (const b of BAYS) {
      if (b.x0 < -110 || b.x0 > 150) continue;
      const a = b.kind === 'cell' ? b.ox - 2.68 : b.x0, c = b.kind === 'cell' ? b.ox + 1.37 : b.x1;
      tq(a, c, WALL_BOTTOM, rowY(ROW_MIN + 1) - 0.64);
      tq(a, c, ROOF_Y - 0.64, PARAPET_TOP);
    }
    const covered = BAYS.filter((b) => b.x0 >= -110 && b.x0 <= 150);
    // piers and the slivers left by the mirrored cells
    let cur = covered[0].kind === 'cell' ? covered[0].ox - 2.68 : covered[0].x0;
    for (const b of covered) {
      if (b.kind !== 'cell') continue;
      const a = b.ox - 2.68;
      if (a > cur + 1e-3) tq(cur, a, rowY(ROW_MIN + 1) - 0.64, ROOF_Y - 0.64);
      cur = b.ox + 1.37;
    }
    const ts = new Batch(geometryFrom(tp, null, () => true), this.material, 1);
    ts.push(0, 0, 0, false, [9, 0, 0, 0.5], [0.5, 0, 0, 0]);
    ts.commit();
    this.group.add(ts.mesh);
  }

  /** re-evaluates the LOD split when the viewer has moved noticeably */
  update(cam: THREE.Vector3, force = false) {
    const wantBack = cam.y > ROOF_Y - 1.5 || cam.z < CORR_Z1 - 0.2;
    if (wantBack !== this.lastBack) { this.lastBack = wantBack; force = true; }
    this.showBack = wantBack;
    if (!force && this.last.distanceToSquared(cam) < 2.2) return;
    this.last.copy(cam);
    for (const b of this.near) if (b !== this.near[MOD.ROOFHOUSE]) b.reset();
    for (const b of this.far) b.reset();
    for (const b of [...Object.values(this.back), ...Object.values(this.backNear)]) b.reset();
    const inside = cam.z < 0.3 && cam.z > -DEPTH && cam.y < ROOF_Y + 3;
    const row = rowAt(cam.y - 1);
    const R2 = this.nearRadius * this.nearRadius;
    for (const b of BAYS) {
      const cx = (b.x0 + b.x1) / 2;
      for (let r = ROW_MIN; r <= ROW_MAX; r++) {
        const ci = cellInfo(b.id, r);
        const y = rowY(r);
        const dx = cx - cam.x, dy = y + 1.2 - cam.y, dz = Math.max(0, cam.z);
        const d2 = dx * dx + dy * dy + dz * dz;
        const sameFloor = inside && Math.abs(r - row) <= (b.kind === 'core' ? 2 : 0) && Math.abs(dx) < 90;
        const t = d2 < R2 || sameFloor ? this.near[ci.mod] : this.far[ci.mod];
        if (t.n >= t.mesh.instanceMatrix.count) continue;
        // For stairwell cores, pass neighbour storeys' light intensities in vB.z / vB.w so light flows
        // continuously across storey boundaries in the open vertical shaft (zero black horizontal seam).
        const nL = (rb: number) => { const n = cellInfo(b.id, rb); return n.flicker > 0 ? n.light * 0.72 : n.light; };
        const belowL = b.kind === 'core' && r > ROW_MIN ? nL(r - 1) : 0;
        const aboveL = b.kind === 'core' && r < ROW_MAX ? nL(r + 1) : 0;
        t.push(b.ox, y, 0, false, [ci.mod, ci.light, ci.flicker, ci.seed], [ci.tint, r - ROW_MIN + 1, belowL, aboveL]);
        if (b.kind !== 'cell') continue;
        // the mirrored rooms: real ones around the viewer, the whole facade only when it can be seen
        const bz = cam.z + DEPTH - 2.5, b2 = dx * dx + dy * dy + bz * bz;
        const nearB = b2 < 230 || (inside && r === row && Math.abs(dx) < 26);
        if (!nearB && !wantBack) continue;
        const bi = backInfo(b.id, r);
        const bt = nearB ? this.backNear[bi.mod] : this.back[bi.mod];
        if (bt.n < bt.mesh.instanceMatrix.count) bt.push(b.ox + BACK_SHIFT, y, -DEPTH, true, [bi.mod, bi.light, bi.flicker, bi.seed], [bi.tint, 0, 0, 0]);
      }
    }
    this.near.forEach((b, i) => i !== MOD.ROOFHOUSE && b.commit());
    this.far.forEach((b) => b.commit());
    for (const b of [...Object.values(this.back), ...Object.values(this.backNear)]) b.commit();
  }

  /** static collision of one bay on one storey, both sides of the corridor (world space) */
  static cellSolids(bi: number, r: number, out: Solid[]) {
    const b = BAYS[bi], y = rowY(r);
    for (const s of MODULES[moduleFor(bi, r)].solids) out.push({ min: [s.min[0] + b.ox, s.min[1] + y, s.min[2]], max: [s.max[0] + b.ox, s.max[1] + y, s.max[2]] });
    if (b.kind === 'cell') {
      const ox = b.ox + BACK_SHIFT;
      for (const s of MODULES[backInfo(bi, r).mod].solids) {
        if (s.c) continue;
        out.push({ min: [ox - s.max[0], s.min[1] + y, -DEPTH - s.max[2]], max: [ox - s.min[0], s.max[1] + y, -DEPTH - s.min[2]] });
      }
    } else out.push({ min: [b.x0, y - 0.64, -DEPTH], max: [b.x1, y + (r === ROW_MIN ? 3.72 : 3), CORR_Z1 - 0.12] });
  }
  /** roof slab, stair bulkheads */
  static roofSolids(bi: number, out: Solid[]) {
    const b = BAYS[bi];
    if (b.kind === 'core') {
      for (const s of MODULES[MOD.ROOFHOUSE].solids) out.push({ min: [s.min[0] + b.ox, s.min[1] + ROOF_Y, s.min[2]], max: [s.max[0] + b.ox, s.max[1] + ROOF_Y, s.max[2]] });
      out.push({ min: [b.x0, ROOF_Y - 0.6, -DEPTH], max: [b.x1, ROOF_Y, CORR_Z0] });
      out.push({ min: [b.x0, ROOF_Y - 0.6, -0.4], max: [b.x1, ROOF_Y, 0] });
    } else out.push({ min: [b.x0, ROOF_Y - 0.6, -DEPTH], max: [b.x1, ROOF_Y, 0] });
  }
  /** parapets, gables, blank base */
  static shellSolids(): Solid[] {
    const X0 = BUILDING_X0 - 1, X1 = BUILDING_X1 + 1;
    return [
      { min: [X0, WALL_BOTTOM, -DEPTH], max: [X1, rowY(ROW_MIN) - 0.64, 0] },
      { min: [X0, ROOF_Y - 0.3, -0.3], max: [X1, PARAPET_TOP, 0.04] },
      { min: [X0, ROOF_Y - 0.3, -DEPTH - 0.04], max: [X1, PARAPET_TOP, -DEPTH + 0.3] },
      { min: [X0, WALL_BOTTOM, -DEPTH], max: [BUILDING_X0, PARAPET_TOP, 0] },
      { min: [BUILDING_X1, WALL_BOTTOM, -DEPTH], max: [X1, PARAPET_TOP, 0] },
    ];
  }
  private static shell: Solid[] | null = null;
  /** collision boxes around a position (world space) */
  static collect(px: number, py: number, pz: number, out: Solid[]) {
    if (pz > 1.2 || pz < -DEPTH - 1.2 || px < BUILDING_X0 - 2 || px > BUILDING_X1 + 2) return;
    const i = Math.max(0, Math.min(BAYS.length - 1, bayIndexAt(px)));
    const r0 = rowAt(py);
    for (let bi = Math.max(0, i - 1); bi <= Math.min(BAYS.length - 1, i + 1); bi++) {
      for (let r = Math.max(ROW_MIN, r0 - 1); r <= Math.min(ROW_MAX, r0 + 1); r++) Building.cellSolids(bi, r, out);
      if (py > ROOF_Y - 4) Building.roofSolids(bi, out);
    }
    Building.shell ??= Building.shellSolids();
    for (const s of Building.shell) out.push(s);
  }
}

/** 1-D map of window columns, sampled by the analytic mirror */
export function makeFacadeMap(): THREE.DataTexture {
  const W = 4096;
  const d = new Uint8Array(W);
  for (let i = 0; i < W; i++) {
    const x = BUILDING_X0 + ((i + 0.5) / W) * (BUILDING_X1 - BUILDING_X0);
    const b = BAYS[Math.max(0, Math.min(BAYS.length - 1, bayIndexAt(x)))];
    if (b.kind === 'cell' && Math.abs(x - b.ox) < WIN_HALF) d[i] = 235;
  }
  const t = new THREE.DataTexture(d, W, 1, THREE.RedFormat, THREE.UnsignedByteType);
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
export { ROOM_Z, WALL_T };
