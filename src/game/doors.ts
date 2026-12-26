import * as THREE from 'three';
import { Batch, geometryFrom } from '../world/building';
import {
  BACK_SHIFT, CORR_Z0, CORR_Z1, DEPTH, DOOR_H, DOOR_W, MODULES, buildLeaf, type Solid,
} from '../world/modules';
import { BAYS, CELL_ORD, ROW_MAX, ROW_MIN, backInfo, bayIndexAt, cellInfo, rowAt, rowY, storeyOf, type CellInfo } from '../world/layout';

export interface Door {
  bay: number; row: number; side: 0 | 1;
  angle: number; target: number; vel: number;
  max: number;
  /** hinge in the world and the direction the leaf points to when shut */
  hx: number; hz: number; y: number; flip: 1 | -1;
  /** centre of the opening */
  cx: number;
  info: CellInfo;
  locked?: string;
  /** wedged from inside: kicks it still takes */
  jam?: number;
  /** kicked to pieces: no leaf, no collision */
  broken?: boolean;
  boxes: Solid[];
}

const SEG = 5;

/** Every leaf in the building.  A door only gets a state object once somebody comes near it. */
export class Doors {
  group = new THREE.Group();
  private map = new Map<number, Door>();
  private moving = new Set<Door>();
  private near: Batch; private far: Batch;
  private dirty = true;
  private lastCam = new THREE.Vector3(1e9, 0, 0);
  spill: THREE.Vector4[] = Array.from({ length: 12 }, () => new THREE.Vector4());
  spillB: THREE.Vector4[] = Array.from({ length: 12 }, () => new THREE.Vector4());
  onSound: (kind: 'open' | 'close' | 'latch' | 'locked' | 'bang', d: Door) => void = () => {};
  /** returns true while a living thing stands in the way of the leaf */
  blocked: (boxes: Solid[], d: Door, dir: number) => boolean = () => false;
  /** called with the pose of every leaf that moved (physics keeps kinematic copies) */
  onMoved: (d: Door) => void = () => {};

  constructor(base: THREE.ShaderMaterial, private uniforms: Record<string, THREE.IUniform>) {
    const mat = base.clone();
    mat.uniforms = base.uniforms;
    mat.defines = { LEAF: '' };
    const leaf = buildLeaf();
    this.near = new Batch(geometryFrom(leaf, null, () => true), mat, 1400, true);
    this.far = new Batch(geometryFrom(leaf, null, (p) => !p.detail), mat, 4200, true);
    this.group.add(this.near.mesh, this.far.mesh);
  }

  static key(bay: number, row: number, side: number) { return ((row - ROW_MIN) * 512 + bay) * 2 + side; }

  has(bay: number, row: number, side: 0 | 1) {
    if (bay < 0 || bay >= BAYS.length || row < ROW_MIN || row > ROW_MAX || BAYS[bay].kind !== 'cell') return false;
    return side === 1 || !!MODULES[cellInfo(bay, row).mod].door;
  }

  get(bay: number, row: number, side: 0 | 1): Door | null {
    const k = Doors.key(bay, row, side);
    const have = this.map.get(k);
    if (have) return have;
    if (!this.has(bay, row, side)) return null;
    const info = side ? backInfo(bay, row) : cellInfo(bay, row);
    const spec = MODULES[info.mod].door!;
    const ox = BAYS[bay].ox, y = rowY(row);
    const d: Door = side
      ? { bay, row, side, angle: 0, target: 0, vel: 0, max: 1.5, hx: ox + BACK_SHIFT - spec.hx, hz: -DEPTH - spec.hz, y, flip: -1, cx: ox + BACK_SHIFT - spec.hx + DOOR_W / 2, info, boxes: [] }
      : { bay, row, side, angle: 0, target: 0, vel: 0, max: 1.5, hx: ox + spec.hx, hz: spec.hz, y, flip: 1, cx: ox + spec.hx - DOOR_W / 2, info, boxes: [] };
    if (!side && spec.open) d.angle = d.target = spec.openAngle;
    d.boxes = this.boxesFor(d, d.angle);
    this.map.set(k, d);
    return d;
  }

  isOpen(bay: number, row: number, side: 0 | 1) { const d = this.get(bay, row, side); return !d || d.broken || d.angle > 0.75; }
  shatter(d: Door) { this.moving.delete(d); d.jam = 0; d.broken = true; d.angle = d.target = 1.5; d.vel = 0; d.boxes = []; this.dirty = true; this.onMoved(d); }
  /** the lamps behind some doors have changed */
  relight() { for (const d of this.map.values()) d.info = d.side ? backInfo(d.bay, d.row) : cellInfo(d.bay, d.row); this.dirty = true; }

  private boxesFor(d: Door, a: number): Solid[] {
    const f = d.flip, c = Math.cos(a), s = Math.sin(a), y1 = d.y + DOOR_H;
    if (a < 0.02) {
      const x2 = d.hx - f * DOOR_W, z2 = d.hz - f * 0.042;
      return [{ min: [Math.min(d.hx, x2), d.y, Math.min(d.hz, z2)], max: [Math.max(d.hx, x2), y1, Math.max(d.hz, z2)], ref: d }];
    }
    const out: Solid[] = [];
    for (let i = 0; i < SEG; i++) {
      const r0 = (i / SEG) * DOOR_W, r1 = ((i + 1) / SEG) * DOOR_W;
      const xs: number[] = [], zs: number[] = [];
      for (const r of [r0, r1]) for (const t of [0, 0.042]) { xs.push(d.hx + f * (-r * c - t * s)); zs.push(d.hz + f * (r * s - t * c)); }
      out.push({ min: [Math.min(...xs), d.y, Math.min(...zs)], max: [Math.max(...xs), y1, Math.max(...zs)], ref: d });
    }
    return out;
  }

  toggle(d: Door, force?: boolean, violent = false) {
    if (d.broken) return;
    if (d.locked || d.jam) { this.onSound('locked', d); return; }
    const open = force ?? d.target < 0.1;
    if (open === d.target > 0.1) return;
    d.target = open ? d.max : 0;
    d.vel = violent ? (open ? 9 : -9) : 0;
    this.moving.add(d);
    this.onSound(violent ? 'bang' : open ? 'open' : 'close', d);
  }

  update(dt: number, cam: THREE.Vector3, showBack: boolean) {
    for (const d of this.moving) {
      const dir = Math.sign(d.target - d.angle), left = Math.abs(d.target - d.angle);
      const want = dir * Math.min(3.1, 0.7 + left * 4.2);
      d.vel += (want - d.vel) * Math.min(1, dt * (Math.abs(d.vel) > 5 ? 2.5 : 9));
      let a = d.angle + d.vel * dt;
      if ((d.target - a) * dir <= 0) a = d.target;
      const boxes = this.boxesFor(d, a);
      if (this.blocked(boxes, d, dir)) { d.vel = 0; continue; }
      d.angle = a; d.boxes = boxes; this.dirty = true;
      this.onMoved(d);
      if (a === d.target) { this.moving.delete(d); d.vel = 0; if (a === 0) this.onSound('latch', d); }
    }
    if (this.dirty || this.lastCam.distanceToSquared(cam) > 2.2) { this.rebuild(cam, showBack); this.lastCam.copy(cam); this.dirty = false; }
  }
  invalidate() { this.dirty = true; }

  private rebuild(cam: THREE.Vector3, showBack: boolean) {
    this.near.reset(); this.far.reset();
    const inside = cam.z < 0.3 && cam.z > -DEPTH - 0.3, row = rowAt(cam.y - 1);
    const spill: { d: Door; k: number }[] = [];
    const cz = cam.z;
    for (const b of BAYS) {
      if (b.kind !== 'cell') continue;
      const dx = b.ox - cam.x;
      for (let r = ROW_MIN; r <= ROW_MAX; r++) {
        const dy = rowY(r) + 1.2 - cam.y;
        for (const side of [0, 1] as const) {
          const plane = side ? -DEPTH + 2.9 : -2.9;
          const d2 = dx * dx + dy * dy + (cz - plane) * (cz - plane);
          const same = inside && r === row && Math.abs(dx) < 70;
          if (side === 1 && !(d2 < 280 || same || showBack)) continue;
          if (side === 0 && showBack && !(d2 < 280 || same)) continue;
          if (!this.has(b.id, r, side)) continue;
          const st = this.map.get(Doors.key(b.id, r, side)) ?? (d2 < 900 ? this.get(b.id, r, side)! : null);
          const info = st?.info ?? (side ? backInfo(b.id, r) : cellInfo(b.id, r));
          const spec = MODULES[info.mod].door!;
          const ang = st ? st.angle : !side && spec.open ? spec.openAngle : 0;
          const f = side ? -1 : 1, ox = side ? b.ox + BACK_SHIFT : b.ox, oz = side ? -DEPTH : 0, y = rowY(r);
          const t = (d2 < 220 || (same && Math.abs(dx) < 34)) && this.near.n < 1390 ? this.near : this.far;
          if (!st?.broken) t.pushRot(ox + f * spec.hx, y, oz + f * spec.hz, ang + (side ? Math.PI : 0), [info.mod, info.light, info.flicker, info.seed], [info.tint, storeyOf(r), CELL_ORD[b.id], side], [ox, y, oz, f]);
          if (st && ang > 0.06 && Math.abs(dy) < 5 && Math.abs(dx) < 40) spill.push({ d: st, k: Math.abs(dx) + Math.abs(dy) * 6 });
        }
      }
    }
    this.near.commit(); this.far.commit();
    spill.sort((a, b) => a.k - b.k);
    const n = Math.min(12, spill.length);
    for (let i = 0; i < n; i++) {
      const d = spill[i].d, o = Math.min(1, d.angle / 1.05);
      this.spill[i].set(d.cx, d.y, d.side ? CORR_Z1 : CORR_Z0, 2.5 * (d.info.light % 10) * o * o * (3 - 2 * o));
      this.spillB[i].set(d.info.seed, d.info.flicker, Math.floor(d.info.light / 10), 0);
    }
    this.uniforms.uSpillN.value = n;
  }

  collect(px: number, py: number, pz: number, out: Solid[], reach = 1) {
    if (pz > 1.5 || pz < -DEPTH - 1.5) return;
    const i = bayIndexAt(px), r0 = rowAt(py + 0.3);
    for (let b = i - reach; b <= i + reach; b++) for (let r = r0 - 1; r <= r0 + 1; r++) for (const s of [0, 1] as const) {
      const d = this.get(b, r, s);
      if (d) for (const q of d.boxes) out.push(q);
    }
  }

  /** nearest leaf hit by a ray */
  pick(o: THREE.Vector3, dir: THREE.Vector3, max: number): { d: Door; t: number } | null {
    const s: Solid[] = [];
    this.collect(o.x, o.y - 1, o.z, s, 2);
    let best: { d: Door; t: number } | null = null;
    for (const q of s) {
      const t = rayBox(o, dir, q, 0.05);
      if (t !== null && t < max && (!best || t < best.t)) best = { d: q.ref as Door, t };
    }
    return best;
  }

  /** where the lever is right now, on the side of the leaf that faces `from` */
  handle(d: Door, from: THREE.Vector3): THREE.Vector3 {
    const c = Math.cos(d.angle), s = Math.sin(d.angle), f = d.flip, r = DOOR_W - 0.09, at = (t: number) => new THREE.Vector3(d.hx + f * (-r * c - t * s), d.y + 1.05, d.hz + f * (r * s - t * c));
    const a = at(-0.05), b = at(0.092); return a.distanceToSquared(from) < b.distanceToSquared(from) ? a : b;
  }
  /** direction in which the free edge of a moving leaf travels */
  sweep(d: Door, dir: number): [number, number] { const f = d.flip * dir; return [Math.sin(d.angle) * f, Math.cos(d.angle) * f]; }

  /** an open door can also be operated by looking at the empty doorway, or by standing right next to it */
  pickOpening(o: THREE.Vector3, dir: THREE.Vector3, max: number, close: number): { d: Door; t: number } | null {
    const i = bayIndexAt(o.x), r = rowAt(o.y - 1);
    let best: { d: Door; t: number } | null = null, near: { d: Door; t: number } | null = null;
    for (let b = i - 1; b <= i + 1; b++) for (const s of [0, 1] as const) {
      const d = this.get(b, r, s); if (!d || d.broken || d.angle < 0.3) continue;
      const z = d.hz - d.flip * 0.02, t = rayBox(o, dir, { min: [d.cx - 0.43, d.y, z - 0.05], max: [d.cx + 0.43, d.y + 2, z + 0.05] });
      if (t !== null && t < max && (!best || t < best.t)) best = { d, t };
      const n = Math.hypot(o.x - d.cx, o.z - z); if (n < close && (!near || n < near.t)) near = { d, t: n };
    }
    return best ?? near;
  }

  reset() { this.map.clear(); this.moving.clear(); this.dirty = true; }
}

/** slab test; returns entry distance or null */
export function rayBox(o: THREE.Vector3, d: THREE.Vector3, s: Solid, pad = 0): number | null {
  let t0 = 0, t1 = 1e9;
  const O = [o.x, o.y, o.z], D = [d.x, d.y, d.z];
  for (let a = 0; a < 3; a++) {
    const lo = s.min[a] - pad, hi = s.max[a] + pad;
    if (Math.abs(D[a]) < 1e-8) { if (O[a] < lo || O[a] > hi) return null; continue; }
    let x = (lo - O[a]) / D[a], y = (hi - O[a]) / D[a];
    if (x > y) [x, y] = [y, x];
    t0 = Math.max(t0, x); t1 = Math.min(t1, y);
    if (t0 > t1) return null;
  }
  return t0;
}
