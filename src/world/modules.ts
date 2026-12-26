/**
 * Architectural modules of the megastructure.
 *
 * Every module is described once, as a list of oriented quads ("patches"), and that
 * single description feeds three consumers:
 *   1. the runtime mesh builder            (building.ts)
 *   2. the offline C++ GI path tracer      (tools/bake)
 *   3. the first-person collision solver   (player.ts)
 *
 * Module-local axes:  +x along the facade, +y up (0 = finished floor), facade plane z = 0,
 * the interior extends towards -z.  x = 0 is the centre line of the window.
 */

export type V3 = [number, number, number];

export const MAT = {
  EXTERIOR: 0,
  PAINT: 1,
  CEILING: 2,
  SCREED: 3,
  DOOR: 4,
  METAL: 5,
  TUBE_ROOM: 6,
  TUBE_CORR: 7,
  FRAME: 8,
  REVEAL: 9,
  STAIR: 10,
  DADO: 11,
  DECAL: 12,
  TERRAZZO: 13,
  RUBBLE: 14,
  PIPE: 15,
} as const;

/** Grey albedo handed to the path tracer. */
export const MAT_ALBEDO: Record<number, number> = {
  0: 0.2, 1: 0.7, 2: 0.76, 3: 0.3, 4: 0.34, 5: 0.4, 6: 0.8, 7: 0.8,
  8: 0.5, 9: 0.62, 10: 0.36, 11: 0.3, 12: 0.6, 13: 0.36, 14: 0.35, 15: 0.42,
};

export interface Patch {
  o: V3;
  u: V3; // full edge vector
  v: V3; // full edge vector,  normal = u x v
  mat: number;
  /** only present in the high LOD */
  detail?: boolean;
  /** belongs to the corridor (dropped for far, closed rooms) */
  corr?: boolean;
  /** lightmap density multiplier, 0 = no lightmap (unlit / analytic) */
  lm: number;
  /** decal kind */
  tag?: number;
  /** occluder for the light baker only (closed door leaves); never rendered */
  bakeOnly?: boolean;
  /** reuse the packed lightmap rect of another patch (keeps baked atlases intact when closing backfaces) */
  copyLm?: number;
}

export interface Tube { a: V3; b: V3; r: number }
export interface Solid {
  min: V3;
  max: V3;
  /** belongs to the corridor: skipped when the module is mirrored to the back facade */
  c?: boolean;
  /** movable object behind this box (props, doors) */
  ref?: unknown;
}
export interface DoorSpec { hx: number; hz: number; open: boolean; openAngle: number }

export interface ModuleDef {
  name: string;
  x0: number;
  x1: number;
  fh: number;
  patches: Patch[];
  roomTubes: Tube[];
  corrTubes: Tube[];
  solids: Solid[];
  door?: DoorSpec;
}

/* ------------------------------------------------------------------ constants */

export const CELL_X0 = -1.37;
export const CELL_X1 = 2.68;
export const PITCH = CELL_X1 - CELL_X0; // 4.05
export const FLOOR_H = 3.0;
export const CEIL_H = 2.36;
export const WIN_HALF = 0.86;
export const SILL = 0.12;
export const HEAD = 2.1;
export const WALL_T = 0.4;
export const ROOM_Z = -2.85;
export const CORR_Z0 = -2.99;
export const CORR_Z1 = -4.89;
export const DEPTH = 7.88;
/** offset between the window axis of a front cell and the one of the rotated back cell */
export const BACK_SHIFT = 1.31;
const RX0 = CELL_X0 + 0.08;
const RX1 = CELL_X1 - 0.08;
const DADO_H = 1.15;
const TALL_EXTRA = 0.72;
/** plane of the closed door leaf (room side) */
export const DOOR_Z = ROOM_Z - 0.035;
export const DOOR_W = 0.852;
export const DOOR_H = 1.994;
export const TALL_FH = FLOOR_H + TALL_EXTRA;

/* ------------------------------------------------------------------ builder */

class Builder {
  patches: Patch[] = [];
  solids: Solid[] = [];
  private flags: Partial<Patch> = {};

  with(flags: Partial<Patch>, fn: () => void) {
    const prev = this.flags;
    this.flags = { ...prev, ...flags };
    fn();
    this.flags = prev;
  }
  quad(o: V3, u: V3, v: V3, mat: number, lm = 1, extra: Partial<Patch> = {}) {
    const lu = Math.hypot(...u), lv = Math.hypot(...v);
    if (lu < 1e-5 || lv < 1e-5) return;
    this.patches.push({ o, u, v, mat, lm, ...this.flags, ...extra });
  }
  /** plane z = const */
  z(x0: number, x1: number, y0: number, y1: number, z: number, dir: 1 | -1, mat: number, lm = 1, extra: Partial<Patch> = {}) {
    if (dir > 0) this.quad([x0, y0, z], [x1 - x0, 0, 0], [0, y1 - y0, 0], mat, lm, extra);
    else this.quad([x1, y0, z], [x0 - x1, 0, 0], [0, y1 - y0, 0], mat, lm, extra);
  }
  /** plane x = const */
  x(z0: number, z1: number, y0: number, y1: number, x: number, dir: 1 | -1, mat: number, lm = 1, extra: Partial<Patch> = {}) {
    if (dir > 0) this.quad([x, y0, z1], [0, 0, z0 - z1], [0, y1 - y0, 0], mat, lm, extra);
    else this.quad([x, y0, z0], [0, 0, z1 - z0], [0, y1 - y0, 0], mat, lm, extra);
  }
  /** plane y = const */
  y(x0: number, x1: number, z0: number, z1: number, y: number, dir: 1 | -1, mat: number, lm = 1, extra: Partial<Patch> = {}) {
    if (dir > 0) this.quad([x0, y, z0], [0, 0, z1 - z0], [x1 - x0, 0, 0], mat, lm, extra);
    else this.quad([x0, y, z0], [x1 - x0, 0, 0], [0, 0, z1 - z0], mat, lm, extra);
  }
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, mat: number, lm = 0.6, skip = '') {
    if (!skip.includes('x-')) this.x(z0, z1, y0, y1, x0, -1, mat, lm);
    if (!skip.includes('x+')) this.x(z0, z1, y0, y1, x1, 1, mat, lm);
    if (!skip.includes('y-')) this.y(x0, x1, z0, z1, y0, -1, mat, lm);
    if (!skip.includes('y+')) this.y(x0, x1, z0, z1, y1, 1, mat, lm);
    if (!skip.includes('z-')) this.z(x0, x1, y0, y1, z0, -1, mat, lm);
    if (!skip.includes('z+')) this.z(x0, x1, y0, y1, z1, 1, mat, lm);
  }
  /** z-plane wall with one rectangular hole */
  zHole(x0: number, x1: number, y0: number, y1: number, hx0: number, hx1: number, hy0: number, hy1: number, z: number, dir: 1 | -1, mat: number, lm = 1) {
    this.z(x0, hx0, y0, y1, z, dir, mat, lm);
    this.z(hx1, x1, y0, y1, z, dir, mat, lm);
    if (hy0 > y0) this.z(hx0, hx1, y0, hy0, z, dir, mat, lm);
    if (hy1 < y1) this.z(hx0, hx1, hy1, y1, z, dir, mat, lm);
  }
  /** prism with n sides along x / z axis or arbitrary segment */
  prism(a: V3, b: V3, r: number, n: number, mat: number, lm = 0.4, caps = false, extra: Partial<Patch> = {}) {
    const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const L = Math.hypot(...d);
    const w: V3 = [d[0] / L, d[1] / L, d[2] / L];
    const up: V3 = Math.abs(w[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const cross = (p: V3, q: V3): V3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
    let s = cross(up, w);
    const sl = Math.hypot(...s);
    s = [s[0] / sl, s[1] / sl, s[2] / sl];
    const t = cross(w, s);
    const P = (i: number, base: V3): V3 => {
      const an = (i / n) * Math.PI * 2;
      const c = Math.cos(an) * r, q = Math.sin(an) * r;
      return [base[0] + s[0] * c + t[0] * q, base[1] + s[1] * c + t[1] * q, base[2] + s[2] * c + t[2] * q];
    };
    for (let i = 0; i < n; i++) {
      const p0 = P(i, a), p1 = P(i + 1, a);
      // outward normal = (p1-p0) x axis
      this.quad(p0, [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], d, mat, lm, extra);
    }
    if (caps) {
      // Builder.quad emits parallelogram (o, o+u, o+u+v, o+v), so emit an exact oriented square end cap
      // (inscribed at r*cos(pi/n), normals verified: at `a` outward = -w via (v,u), at `b` outward = +w via (u,v))
      const rc = r * Math.cos(Math.PI / n);
      const uVec: V3 = [s[0] * rc * 2, s[1] * rc * 2, s[2] * rc * 2];
      const vVec: V3 = [t[0] * rc * 2, t[1] * rc * 2, t[2] * rc * 2];
      const oA: V3 = [a[0] - (s[0] + t[0]) * rc, a[1] - (s[1] + t[1]) * rc, a[2] - (s[2] + t[2]) * rc];
      const oB: V3 = [b[0] - (s[0] + t[0]) * rc, b[1] - (s[1] + t[1]) * rc, b[2] - (s[2] + t[2]) * rc];
      this.quad(oA, vVec, uVec, mat, lm, extra);
      this.quad(oB, uVec, vVec, mat, lm, extra);
    }
  }
  /** rotate every patch created inside fn about a vertical axis */
  rotY(px: number, pz: number, ang: number, fn: () => void) {
    const start = this.patches.length;
    fn();
    const c = Math.cos(ang), s = Math.sin(ang);
    const rv = (v: V3): V3 => [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
    for (let i = start; i < this.patches.length; i++) {
      const p = this.patches[i];
      const q = rv([p.o[0] - px, p.o[1], p.o[2] - pz]);
      p.o = [q[0] + px, q[1], q[2] + pz];
      p.u = rv(p.u);
      p.v = rv(p.v);
    }
  }
  solid(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, c = false) {
    this.solids.push({ c, min: [Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)], max: [Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)] });
  }
}

/* ------------------------------------------------------------------ shared pieces */

/** exterior concrete skin with pour joint, optional window hole, per storey */
function exterior(b: Builder, x0: number, x1: number, top0: number, hole?: { sill: number; head: number }) {
  const M = MAT.EXTERIOR;
  const top = top0 + 0.012; // laps over the storey above: no light through the seam
  const y0 = -0.64;
  // opaque core inside the wall thickness: hairline cracks between panels stay dark
  if (hole) b.zHole(x0 - 0.02, x1 + 0.02, y0 - 0.02, top + 0.02, -WIN_HALF, WIN_HALF, Math.max(hole.sill, y0), hole.head, -0.2, 1, M, 0);
  else b.z(x0 - 0.07, x1 + 0.07, y0 - 0.02, top + 0.02, -0.2, 1, M, 0);
  // pour joint: recessed 3 cm line at slab level
  const j0 = -0.125, j1 = -0.09, jd = -0.03;
  if (hole && hole.sill <= 0) {
    // walk-in opening: joint interrupted
    const c = 0.02;
    b.z(x0, x1, y0, -0.02, 0, 1, M, 0);
    b.z(x0, -WIN_HALF - c, -0.02, top, 0, 1, M, 0);
    b.z(WIN_HALF + c, x1, -0.02, top, 0, 1, M, 0);
    b.z(-WIN_HALF - c, WIN_HALF + c, hole.head + c, top, 0, 1, M, 0);
    chamfer(b, 0, hole.head, c);
    return;
  }
  b.z(x0, x1, y0, j0, 0, 1, M, 0);
  b.y(x0, x1, jd, 0, j0, 1, M, 0);
  b.z(x0, x1, j0, j1, jd, 1, M, 0);
  b.y(x0, x1, jd, 0, j1, -1, M, 0);
  if (!hole) {
    b.z(x0, x1, j1, top, 0, 1, M, 0);
    return;
  }
  const c = 0.02;
  b.zHole(x0, x1, j1, top, -WIN_HALF - c, WIN_HALF + c, hole.sill - c, hole.head + c, 0, 1, M, 0);
  chamfer(b, hole.sill, hole.head, c);
}

function chamfer(b: Builder, sill: number, head: number, c: number) {
  const M = MAT.REVEAL, h = head - sill, w = WIN_HALF * 2;
  // 45 degree bevel (4 slanted strips); slightly overlapping corners are hidden by the reveal
  b.quad([-WIN_HALF - c, sill, 0], [c, 0, -c], [0, h, 0], M, 0.6);
  b.quad([WIN_HALF, sill, -c], [c, 0, c], [0, h, 0], M, 0.6);
  b.quad([-WIN_HALF - c, sill - c, 0], [w + 2 * c, 0, 0], [0, c, -c], M, 0.6);
  b.quad([-WIN_HALF - c, head, -c], [w + 2 * c, 0, 0], [0, c, c], M, 0.6);
}

function reveal(b: Builder, sill: number, head: number, z1 = -WALL_T) {
  const M = MAT.REVEAL, z0 = -0.02;
  b.y(-WIN_HALF, WIN_HALF, z1, z0, sill, 1, M);
  b.y(-WIN_HALF, WIN_HALF, z1, z0, head, -1, M);
  b.x(z1, z0, sill, head, -WIN_HALF, 1, M);
  b.x(z1, z0, sill, head, WIN_HALF, -1, M);
}

/** surface mounted batten + bare fluorescent tube running along x */
function battenX(b: Builder, xa: number, xb: number, y: number, z: number, mat: number, lmDensity = 0.5) {
  b.box(xa - 0.03, xb + 0.03, y - 0.05, y, z - 0.028, z + 0.028, MAT.METAL, lmDensity, 'y+');
  const ty = y - 0.082;
  b.box(xa - 0.022, xa, ty - 0.02, y - 0.05, z - 0.016, z + 0.016, MAT.FRAME, 0.4);
  b.box(xb, xb + 0.022, ty - 0.02, y - 0.05, z - 0.016, z + 0.016, MAT.FRAME, 0.4);
  b.prism([xa, ty, z], [xb, ty, z], 0.0135, 8, mat, 0);
  return { a: [xa, ty, z] as V3, b: [xb, ty, z] as V3, r: 0.0135 };
}

/** ceiling mounted tube running along z (into the room) */
function battenCeilZ(b: Builder, x: number, y: number, za: number, zb: number, mat: number) {
  b.box(x - 0.028, x + 0.028, y - 0.05, y, za - 0.03, zb + 0.03, MAT.METAL, 0.5, 'y+');
  const ty = y - 0.082;
  b.box(x - 0.016, x + 0.016, ty - 0.02, y - 0.05, za - 0.022, za, MAT.FRAME, 0.4);
  b.box(x - 0.016, x + 0.016, ty - 0.02, y - 0.05, zb, zb + 0.022, MAT.FRAME, 0.4);
  b.prism([x, ty, za], [x, ty, zb], 0.0135, 8, mat, 0);
  return { a: [x, ty, za] as V3, b: [x, ty, zb] as V3, r: 0.0135 };
}

/** wall mounted tube running along z on an x-plane (normal direction dir) */
function battenZ(b: Builder, x: number, dir: 1 | -1, y: number, za: number, zb: number, mat: number) {
  const x0 = Math.min(x, x + dir * 0.05), x1 = Math.max(x, x + dir * 0.05);
  b.box(x0, x1, y - 0.028, y + 0.028, za - 0.03, zb + 0.03, MAT.METAL, 0.5);
  const tx = x + dir * 0.082;
  b.box(Math.min(x1, tx) - 0.001, Math.max(x0, tx) + 0.02, y - 0.016, y + 0.016, za - 0.022, za, MAT.FRAME, 0.4);
  b.box(Math.min(x1, tx) - 0.001, Math.max(x0, tx) + 0.02, y - 0.016, y + 0.016, zb, zb + 0.022, MAT.FRAME, 0.4);
  b.prism([tx, y, za], [tx, y, zb], 0.0135, 8, mat, 0);
  return { a: [tx, y, za] as V3, b: [tx, y, zb] as V3, r: 0.0135 };
}

/** architrave around a door hole on plane z facing dir */
function architrave(b: Builder, x0: number, x1: number, h: number, z: number, dir: 1 | -1) {
  const w = 0.065, t = 0.02 * dir;
  const za = Math.min(z, z + t), zb = Math.max(z, z + t);
  const skip = dir > 0 ? 'z-' : 'z+';
  b.box(x0 - w, x0, 0, h + w, za, zb, MAT.FRAME, 0.6, skip + 'y-');
  b.box(x1, x1 + w, 0, h + w, za, zb, MAT.FRAME, 0.6, skip + 'y-');
  b.box(x0, x1, h, h + w, za, zb, MAT.FRAME, 0.6, skip + 'x-x+');
}

/** door leaf with louvre, kick plate, lever handles.  Leaf spans x0..x1 at z (thickness t towards -z) */
function doorLeaf(b: Builder, x0: number, x1: number, h: number, z: number, hingeRight: boolean) {
  const t = 0.042;
  b.box(x0, x1, 0.008, h, z - t, z, MAT.DOOR, 1);
  const hx = hingeRight ? x0 + 0.075 : x1 - 0.075;
  const inward = hingeRight ? 1 : -1;
  b.with({ detail: true }, () => {
    for (const s of [1, -1] as const) {
      const f = s > 0 ? z : z - t;
      const zz = (d: number): [number, number] => (s > 0 ? [f, f + d] : [f - d, f]);
      const sk = s > 0 ? 'z-' : 'z+';
      // raised panels: two stacked mouldings
      for (const [py0, py1] of [[1.12, h - 0.14], [0.52, 0.94]]) {
        const [a, c] = zz(0.007);
        const m = 0.016, px0 = x0 + 0.14, px1 = x1 - 0.14;
        b.box(px0, px1, py0, py0 + m, a, c, MAT.DOOR, 0.4, sk);
        b.box(px0, px1, py1 - m, py1, a, c, MAT.DOOR, 0.4, sk);
        b.box(px0, px0 + m, py0 + m, py1 - m, a, c, MAT.DOOR, 0.4, sk);
        b.box(px1 - m, px1, py0 + m, py1 - m, a, c, MAT.DOOR, 0.4, sk);
      }
      // ventilation louvre
      for (let i = 0; i < 6; i++) {
        const [a, c] = zz(0.012);
        const y = 0.2 + i * 0.038;
        b.box(x0 + 0.2, x1 - 0.2, y, y + 0.016, a, c, MAT.METAL, 0.3, sk);
      }
      // kick plate
      {
        const [a, c] = zz(0.003);
        b.box(x0 + 0.03, x1 - 0.03, 0.03, 0.16, a, c, MAT.METAL, 0.5, sk);
      }
      // escutcheon + lever
      const [a, c] = zz(0.008);
      b.box(hx - 0.022, hx + 0.022, 0.93, 1.13, a, c, MAT.METAL, 0.5, sk);
      const [p0, p1] = zz(0.052);
      b.box(hx - 0.009, hx + 0.009, 1.041, 1.059, p0, p1, MAT.METAL, 0.3);
      const lx = hx + inward * 0.115;
      const zl = s > 0 ? f + 0.044 : f - 0.044;
      b.box(Math.min(hx, lx), Math.max(hx, lx), 1.04, 1.06, zl - 0.008, zl + 0.008, MAT.METAL, 0.4);
    }
  });
}

/** corridor strip between x0 and x1; the +z side wall is supplied by the caller */
function corridorShell(b: Builder, x0: number, x1: number, light: boolean, oppositeDoor: number | null) {
  const z0 = CORR_Z1, z1 = CORR_Z0;
  let tube: Tube | null = null;
  b.with({ corr: true }, () => {
    b.y(x0, x1, z0, z1, 0, 1, MAT.TERRAZZO);
    b.y(x0, x1, z0, z1, CEIL_H, -1, MAT.CEILING);
    // far wall
    if (oppositeDoor !== null) {
      const d0 = oppositeDoor, d1 = oppositeDoor + 0.86, h = 2.0;
      b.z(x0, d0, 0, DADO_H, z0, 1, MAT.DADO);
      b.z(x0, d0, DADO_H, CEIL_H, z0, 1, MAT.PAINT);
      b.z(d1, x1, 0, DADO_H, z0, 1, MAT.DADO);
      b.z(d1, x1, DADO_H, CEIL_H, z0, 1, MAT.PAINT);
      b.z(d0, d1, h, CEIL_H, z0, 1, MAT.PAINT);
      // recess + closed leaf
      const rz = z0 - 0.06;
      b.x(rz, z0, 0, h, d0, 1, MAT.FRAME, 0.6);
      b.x(rz, z0, 0, h, d1, -1, MAT.FRAME, 0.6);
      b.y(d0, d1, rz, z0, h, -1, MAT.FRAME, 0.6);
      b.y(d0, d1, rz, z0, 0, 1, MAT.TERRAZZO, 0.6);
      architrave(b, d0, d1, h, z0, 1);
      b.with({ bakeOnly: true, lm: 0 }, () => b.box(d0 + 0.004, d1 - 0.004, 0.008, h - 0.006, rz - 0.042, rz, MAT.DOOR, 0));
    } else {
      b.z(x0, x1, 0, DADO_H, z0, 1, MAT.DADO);
      b.z(x0, x1, DADO_H, CEIL_H, z0, 1, MAT.PAINT);
    }
    if (light) {
      const cx = (x0 + x1) / 2;
      tube = battenX(b, cx - 0.6, cx + 0.6, CEIL_H, (z0 + z1) / 2, MAT.TUBE_CORR);
    }
    // services: two pipes and a cable conduit
    b.prism([x0, 2.2, z0 + 0.12], [x1, 2.2, z0 + 0.12], 0.052, 10, MAT.PIPE, 0.35);
    b.prism([x0, 2.24, z0 + 0.27], [x1, 2.24, z0 + 0.27], 0.03, 8, MAT.PIPE, 0.35);
    b.with({ detail: true }, () => {
      b.box(x0, x1, 2.28, 2.3, z1 - 0.05, z1 - 0.03, MAT.METAL, 0.3);
      const bx = x0 + 0.35;
      b.box(bx, bx + 0.03, 2.13, CEIL_H, z0 + 0.055, z0 + 0.06, MAT.METAL, 0.3);
      b.box(bx, bx + 0.03, 2.135, 2.146, z0, z0 + 0.32, MAT.METAL, 0.3);
      // skirting
      const sk = (a: number, c: number) => b.box(a, c, 0, 0.1, z0, z0 + 0.012, MAT.FRAME, 0.4, 'z-y-');
      if (oppositeDoor !== null) { sk(x0, oppositeDoor - 0.065); sk(oppositeDoor + 0.86 + 0.065, x1); } else sk(x0, x1);
    });
  });
  // collisions
  if (oppositeDoor !== null) {
    b.solid(x0, oppositeDoor, 0, CEIL_H, z0 - 0.14, z0, true);
    b.solid(oppositeDoor + 0.86, x1, 0, CEIL_H, z0 - 0.14, z0, true);
    b.solid(oppositeDoor, oppositeDoor + 0.86, 2.0, CEIL_H, z0 - 0.14, z0, true);
  } else b.solid(x0, x1, 0, CEIL_H, z0 - 0.14, z0, true);
  return tube as Tube | null;
}

/** corridor-side face of the room back wall, with optional door hole */
function corridorNearWall(b: Builder, x0: number, x1: number, door: [number, number] | null, h = 2.0) {
  const z = CORR_Z0;
  b.with({ corr: true }, () => {
    const seg = (a: number, c: number) => {
      b.z(a, c, 0, DADO_H, z, -1, MAT.DADO);
      b.z(a, c, DADO_H, CEIL_H, z, -1, MAT.PAINT);
      b.with({ detail: true }, () => b.box(a, c, 0, 0.1, z - 0.012, z, MAT.FRAME, 0.4, 'z+y-'));
    };
    if (door) {
      seg(x0, door[0] - 0.0);
      seg(door[1] + 0.0, x1);
      b.z(door[0], door[1], h, CEIL_H, z, -1, MAT.PAINT);
      architrave(b, door[0], door[1], h, z, -1);
    } else seg(x0, x1);
  });
}

/* ------------------------------------------------------------------ rooms */

interface CellOpts {
  name: string;
  /** closed | open | none */
  door: 'closed' | 'open' | 'none';
  doorX: number;
  openAngle?: number;
  tube: 'ceiling' | 'hidden';
  tall?: boolean;
  entry?: boolean;
  corridor?: boolean;
  shelf?: boolean;
}

function buildCell(o: CellOpts): ModuleDef {
  const b = new Builder();
  const ex = o.tall ? TALL_EXTRA : 0;
  const ceil = CEIL_H + ex;
  const head = HEAD + ex;
  const sill = o.entry ? 0 : SILL;
  const { doorX: dx } = o;
  const dw = 0.86, dh = 2.0, d1 = dx + dw;

  exterior(b, CELL_X0 - 0.006, CELL_X1 + 0.006, ceil, { sill, head });
  reveal(b, sill, head);

  // --- shell
  b.zHole(RX0, RX1, 0, ceil, -WIN_HALF, WIN_HALF, sill, head, -WALL_T, -1, MAT.PAINT);
  b.y(RX0, RX1, ROOM_Z, -WALL_T, 0, 1, MAT.SCREED);
  b.y(RX0, RX1, ROOM_Z, -WALL_T, ceil, -1, MAT.CEILING);
  b.x(ROOM_Z, -WALL_T, 0, ceil, RX0, 1, MAT.PAINT);
  b.x(ROOM_Z, -WALL_T, 0, ceil, RX1, -1, MAT.PAINT);
  b.zHole(RX0, RX1, 0, ceil, dx, d1, 0, dh, ROOM_Z, 1, MAT.PAINT);
  architrave(b, dx, d1, dh, ROOM_Z, 1);
  // door lining through the wall; the corridor half is supplied by the corridor when mirrored
  const lin = (za: number, zb: number) => {
    b.x(za, zb, 0, dh, dx, 1, MAT.FRAME, 0.7);
    b.x(za, zb, 0, dh, d1, -1, MAT.FRAME, 0.7);
    b.y(dx, d1, za, zb, dh, -1, MAT.FRAME, 0.7);
    b.y(dx, d1, za, zb, 0, 1, MAT.SCREED, 0.7);
  };
  lin(ROOM_Z - 0.08, ROOM_Z);
  b.with({ corr: true }, () => lin(CORR_Z0, ROOM_Z - 0.08));

  // the leaf itself is a dynamic object (doors.ts); the baker only needs to know it is shut
  const door: DoorSpec | undefined = o.door === 'none' ? undefined : { hx: d1 - 0.004, hz: DOOR_Z, open: o.door === 'open', openAngle: o.openAngle ?? 1.5 };
  if (door) b.with({ bakeOnly: true, lm: 0 }, () => b.box(dx + 0.004, d1 - 0.004, 0.008, dh - 0.006, DOOR_Z - 0.042, DOOR_Z, MAT.DOOR, 0));

  // --- light
  const roomTubes: Tube[] = [];
  if (o.tube === 'ceiling') roomTubes.push(battenX(b, -0.7, 0.5, ceil, -0.86, MAT.TUBE_ROOM));
  else roomTubes.push(battenCeilZ(b, -1.08, ceil, -2.15, -0.95, MAT.TUBE_ROOM)); // hidden from outside by the jamb

  // --- detail
  b.with({ detail: true }, () => {
    const sk = MAT.FRAME;
    // skirting boards
    b.box(RX0, dx - 0.065, 0, 0.09, ROOM_Z, ROOM_Z + 0.012, sk, 0.4, 'z-y-');
    if (RX1 - d1 > 0.08) b.box(d1 + 0.065, RX1, 0, 0.09, ROOM_Z, ROOM_Z + 0.012, sk, 0.4, 'z-y-');
    b.box(RX0, RX0 + 0.012, 0, 0.09, ROOM_Z + 0.012, -WALL_T, sk, 0.4, 'x-y-');
    b.box(RX1 - 0.012, RX1, 0, 0.09, ROOM_Z + 0.012, -WALL_T, sk, 0.4, 'x+y-');
    // vent grille high on the back wall
    const vx = -0.55, vy = ceil - 0.42;
    b.box(vx, vx + 0.42, vy, vy + 0.24, ROOM_Z, ROOM_Z + 0.012, MAT.METAL, 0.6, 'z-');
    for (let i = 0; i < 7; i++) b.box(vx + 0.025, vx + 0.395, vy + 0.024 + i * 0.029, vy + 0.036 + i * 0.029, ROOM_Z + 0.012, ROOM_Z + 0.022, MAT.FRAME, 0.3, 'z-');
    // conduit: batten -> back wall -> switch
    const cz = o.tube === 'ceiling' ? -0.86 : -2.15;
    const cx = o.tube === 'ceiling' ? 0.2 : -1.08;
    const swx = dx - 0.24;
    b.box(cx - 0.009, cx + 0.009, ceil - 0.018, ceil, ROOM_Z, cz - 0.028, MAT.FRAME, 0.4, 'y+');
    b.box(Math.min(cx, swx) - 0.009, Math.max(cx, swx) + 0.009, ceil - 0.018, ceil, ROOM_Z, ROOM_Z + 0.018, MAT.FRAME, 0.4, 'y+z-');
    b.box(swx - 0.009, swx + 0.009, 1.38, ceil - 0.018, ROOM_Z, ROOM_Z + 0.018, MAT.FRAME, 0.4, 'z-');
    b.box(swx - 0.043, swx + 0.043, 1.294, 1.38, ROOM_Z, ROOM_Z + 0.022, MAT.FRAME, 0.7, 'z-');
    b.box(swx - 0.012, swx + 0.012, 1.315, 1.359, ROOM_Z + 0.022, ROOM_Z + 0.03, MAT.CEILING, 0.5, 'z-');
    // socket
    b.box(RX1 - 0.018, RX1, 0.3, 0.386, -1.6, -1.514, MAT.FRAME, 0.7, 'x+');
    // junction box
    b.box(RX0, RX0 + 0.03, 1.9, 2.02, -1.72, -1.6, MAT.METAL, 0.7, 'x-');
  });

  if (o.shelf) {
    // built-in concrete bench / bed plinth along the left wall
    b.box(RX0, RX0 + 0.62, 0.34, 0.42, ROOM_Z, -0.75, MAT.REVEAL, 0.8, 'x-z-');
    b.box(RX0, RX0 + 0.54, 0, 0.34, ROOM_Z, -0.83, MAT.PAINT, 0.8, 'x-z-y-y+');
    b.solid(RX0, RX0 + 0.62, 0, 0.42, ROOM_Z, -0.75);
  }

  // --- corridor
  const corrTubes: Tube[] = [];
  if (o.corridor !== false) {
    corridorNearWall(b, CELL_X0, CELL_X1, [dx, d1], dh);
    const back = BACK_SHIFT - 1.6 - 0.86;
    const t = corridorShell(b, CELL_X0, CELL_X1, true, back);
    if (t) corrTubes.push(t);
    if (o.tall) {
      // the corridor keeps its ceiling height, close the gap above it from the room side only
    }
  }

  // --- collision of the shell
  const zc = CORR_Z1 - 0.14;
  b.solid(CELL_X0, CELL_X1, -0.64, 0, zc, 0);
  b.solid(CELL_X0, CELL_X1, ceil, ceil + 0.64, zc, 0);
  if (o.tall) b.solid(CELL_X0, CELL_X1, CEIL_H, ceil, zc, CORR_Z0, true);
  b.solid(CELL_X0, -WIN_HALF, 0, ceil, -WALL_T, 0);
  b.solid(WIN_HALF, CELL_X1, 0, ceil, -WALL_T, 0);
  if (sill > 0) b.solid(-WIN_HALF, WIN_HALF, 0, sill, -WALL_T, 0);
  b.solid(-WIN_HALF, WIN_HALF, head, ceil, -WALL_T, 0);
  b.solid(CELL_X0, RX0, 0, ceil, CORR_Z0, -WALL_T);
  b.solid(RX1, CELL_X1, 0, ceil, CORR_Z0, -WALL_T);
  b.solid(CELL_X0, dx, 0, ceil, CORR_Z0, ROOM_Z);
  b.solid(d1, CELL_X1, 0, ceil, CORR_Z0, ROOM_Z);
  b.solid(dx, d1, dh, ceil, CORR_Z0, ROOM_Z);

  return { name: o.name, x0: CELL_X0, x1: CELL_X1, fh: o.tall ? TALL_FH : FLOOR_H, patches: b.patches, roomTubes, corrTubes, solids: b.solids, door };
}

/* ------------------------------------------------------------------ solid piers */

function verticalGroove(b: Builder, x: number, y0: number, y1: number, w = 0.05, d = 0.09) {
  const M = MAT.EXTERIOR;
  b.z(x, x + w, y0, y1, -d, 1, M, 0);
  b.x(-d, 0, y0, y1, x, 1, M, 0);
  b.x(-d, 0, y0, y1, x + w, -1, M, 0);
}

function pierSkin(b: Builder, w: number, top: number) {
  const g = 0.05;
  verticalGroove(b, 0, -0.64, top, g);
  verticalGroove(b, w - g, -0.64, top, g);
  exterior(b, g, w - g, top);
}

function buildPier(name: string, w: number, tall = false): ModuleDef {
  const b = new Builder();
  const ceil = CEIL_H + (tall ? TALL_EXTRA : 0);
  pierSkin(b, w, ceil);
  corridorNearWall(b, 0, w, null);
  corridorShell(b, 0, w, false, null);
  b.solid(0, w, -0.64, 0, CORR_Z1 - 0.14, 0);
  b.solid(0, w, CEIL_H, ceil + 0.64, CORR_Z1 - 0.14, 0);
  b.solid(0, w, 0, ceil, CORR_Z0, 0);
  // fire hose cabinet
  b.with({ corr: true, detail: true }, () => {
    const c = w / 2;
    b.box(c - 0.3, c + 0.3, 0.75, 1.55, CORR_Z0 - 0.07, CORR_Z0, MAT.METAL, 0.7, 'z+');
    b.box(c - 0.26, c + 0.26, 0.79, 1.51, CORR_Z0 - 0.076, CORR_Z0 - 0.07, MAT.DOOR, 0.7, 'z+');
    b.box(c + 0.2, c + 0.215, 1.1, 1.2, CORR_Z0 - 0.095, CORR_Z0 - 0.076, MAT.METAL, 0.4, 'z+');
  });
  return { name, x0: 0, x1: w, fh: tall ? TALL_FH : FLOOR_H, patches: b.patches, roomTubes: [], corrTubes: [], solids: b.solids };
}

/* ------------------------------------------------------------------ stair core */

export const CORE_W = 3.65;

function buildCore(name: string, fh: number, bottom: boolean): ModuleDef {
  const b = new Builder();
  const w = CORE_W;
  const xi0 = 0.08, xi1 = w - 0.08;
  const zi0 = ROOM_Z, zi1 = -WALL_T;
  const top = fh - 0.64;
  pierSkin(b, w, top);

  const n = 18, rise = fh / n, run = 0.225;
  const sx0 = 0.95, sx1 = sx0 + run * 8; // 2.75
  const zMid0 = -1.70, zMid1 = -1.55;
  const slab = 0.16;
  const TH = 0.22;
  const M = MAT.STAIR;

  // floor landing
  const lx1 = sx0;
  if (bottom) {
    b.y(xi0, xi1, zi0, zi1, 0, 1, MAT.TERRAZZO);
  } else {
    b.y(xi0, lx1, zi0, zi1, 0, 1, MAT.TERRAZZO);
    const landBotIdx = b.patches.length;
    b.y(xi0, lx1, zi0, zi1, -slab, -1, MAT.CEILING, 1, { bakeOnly: true });
    const landEdgeIdx = b.patches.length;
    b.x(zMid0, zi1, -slab, 0, lx1, 1, M, 0.8, { bakeOnly: true });
    // rendered landing underside & edge flush with flight soffit (-TH = -0.22), zero 6cm step
    b.y(xi0, lx1, zi0, zi1, -TH, -1, MAT.CEILING, 0, { copyLm: landBotIdx });
    b.x(zMid0, zi1, -TH, 0, lx1, 1, M, 0, { copyLm: landEdgeIdx });
  }
  // half landing
  const hy = rise * 9;
  b.y(sx1, xi1, zi0, zi1, hy, 1, MAT.TERRAZZO);
  const halfBotIdx = b.patches.length;
  b.y(sx1, xi1, zi0, zi1, hy - slab, -1, MAT.CEILING, 1, { bakeOnly: true });
  const halfEdgeIdx = b.patches.length;
  b.x(zi0, zi1, hy - slab, hy, sx1, -1, M, 0.8, { bakeOnly: true });
  // rendered half-landing underside & edge flush with flights (hy - TH), split past Flight A riser 8 (no overlap!)
  b.y(sx1, xi1, zi0, zi1, hy - TH, -1, MAT.CEILING, 0, { copyLm: halfBotIdx });
  b.x(zi0, zMid0, hy - TH, hy - rise, sx1, -1, M, 0, { copyLm: halfEdgeIdx });
  b.x(zMid0, zi1, hy - TH, hy, sx1, -1, M, 0, { copyLm: halfEdgeIdx });

  // walls, split into dado / paint relative to the landings
  const dado = 1.15;
  const wallX = (x: number, dir: 1 | -1, y0: number, y1: number, m: number) => b.x(zi0, zi1, y0, y1, x, dir, m);
  wallX(xi0, 1, 0, dado, MAT.DADO);
  wallX(xi0, 1, dado, fh, MAT.PAINT);
  wallX(xi1, -1, 0, hy, MAT.PAINT);
  wallX(xi1, -1, hy, hy + dado, MAT.DADO);
  wallX(xi1, -1, hy + dado, fh, MAT.PAINT);
  b.z(xi0, xi1, 0, fh, zi1, -1, MAT.PAINT);
  // back wall with doorway onto the corridor
  const d0 = 0.12, d1 = 0.92, dh = 2.05;
  b.zHole(xi0, xi1, 0, fh, d0, d1, 0, dh, zi0, 1, MAT.PAINT);
  b.x(CORR_Z0, zi0, 0, dh, d0, 1, MAT.FRAME, 0.7);
  b.x(CORR_Z0, zi0, 0, dh, d1, -1, MAT.FRAME, 0.7);
  b.y(d0, d1, CORR_Z0, zi0, dh, -1, MAT.FRAME, 0.7);
  b.y(d0, d1, CORR_Z0, zi0, 0, 1, MAT.TERRAZZO, 0.7);

  // flights: strip A (back, going +x) and strip B (front, going -x)
  const flight = (z0: number, z1: number, y0: number, dirX: 1 | -1) => {
    for (let i = 0; i < 9; i++) {
      const rx = dirX > 0 ? sx0 + run * i : sx1 - run * i;
      const ya = y0 + rise * i, yb = ya + rise;
      b.x(z0, z1, ya, yb, rx, dirX > 0 ? -1 : 1, M, 0.8);
      if (i < 8) {
        const xa = dirX > 0 ? rx : rx - run;
        b.y(xa, xa + run, z0, z1, yb, 1, M, 0.8);
        // anti slip nosing
        const nx = dirX > 0 ? rx + 0.012 : rx - 0.042;
        b.with({ detail: true }, () => b.box(nx, nx + 0.03, yb, yb + 0.004, z0 + 0.06, z1 - 0.06, MAT.METAL, 0.3, 'y-'));
        b.solid(xa, xa + run, yb - rise - 0.14, yb, z0, z1);
      }
    }
    // keep the original soffit & step cheeks as bakeOnly placeholders so packLightmap() matches baked lightmaps 100% identically
    const ax = dirX > 0 ? sx0 : sx1, bx = dirX > 0 ? sx1 : sx0;
    const ay = y0 - slab * 0.2, by = y0 + rise * 9 - slab;
    const soffitIdx = b.patches.length;
    if (dirX > 0) b.quad([ax, ay, z0], [bx - ax, by - ay, 0], [0, 0, z1 - z0], MAT.CEILING, 1, { bakeOnly: true });
    else b.quad([ax, ay, z1], [bx - ax, by - ay, 0], [0, 0, z0 - z1], MAT.CEILING, 1, { bakeOnly: true });
    // original cheeks towards the well (exact original dims, bakeOnly so no hanging jagged rectangles render)
    const well = dirX > 0 ? z1 : z0;
    const cheekIdx = b.patches.length;
    for (let i = 0; i < 8; i++) {
      const xa = dirX > 0 ? sx0 + run * i : sx1 - run * (i + 1);
      const yTop = y0 + rise * (i + 1);
      const yBot = y0 + rise * (i + 1) - rise * 1.5 - 0.1;
      b.z(xa, xa + run, yBot, yTop, well, dirX > 0 ? 1 : -1, M, 0.5, { bakeOnly: true });
    }

    // --- rendered cast-concrete flight (lm=0, copyLm preserves baked GI cleanly) ---
    // thick continuous concrete slab soffit (0.22m deep), single outward-facing underside (zero Z-fighting!)
    const sA = y0 - TH, sB = y0 + rise * 9 - TH;
    if (dirX > 0) {
      b.quad([ax, sA, z0], [bx - ax, sB - sA, 0], [0, 0, z1 - z0], MAT.CEILING, 0, { copyLm: soffitIdx });
    } else {
      b.quad([ax, sA, z1], [bx - ax, sB - sA, 0], [0, 0, z0 - z1], MAT.CEILING, 0, { copyLm: soffitIdx });
    }
    // close bottom toe strictly BELOW the first riser (sA .. y0) — zero overlap with riser 0!
    b.x(z0, z1, sA, y0, ax, dirX > 0 ? -1 : 1, M, 0, { copyLm: cheekIdx });

    // smooth continuous slanted concrete stringer curb along the stairwell edge
    // top edge runs strictly at y0 + rise + 0.025 -> y0 + rise*9 + 0.025: 2.5cm proud of every step corner
    // so every single tread/riser seals cleanly inside the curb with ZERO sawtooth overhang and ZERO Z-fighting!
    const SW = 0.085;
    const zIn = dirX > 0 ? well - SW : well + SW;
    const CURB = 0.025;
    const tA = y0 + rise + CURB;
    const tB = y0 + rise * 9 + CURB;
    // outer well face (normal pointing into the stairwell gap)
    b.quad([ax, sA, well], [bx - ax, sB - sA, 0], [0, tA - sA, 0], M, 0, { copyLm: cheekIdx });
    // inner stringer face facing treads
    b.quad([bx, sB, zIn], [ax - bx, sA - sB, 0], [0, tB - sB, 0], M, 0, { copyLm: cheekIdx });
    // sloped top bevel along stringer (winding verified so normal points strictly UP for BOTH flights!)
    if (dirX > 0) {
      b.quad([ax, tA, zIn], [0, 0, well - zIn], [bx - ax, tB - tA, 0], M, 0, { copyLm: soffitIdx });
    } else {
      b.quad([ax, tA, well], [bx - ax, tB - tA, 0], [0, 0, zIn - well], M, 0, { copyLm: soffitIdx });
    }
    // cap only the proud 2.5cm vertical ends of the curb above the riser/landing (zero overlap!)
    b.x(Math.min(well, zIn), Math.max(well, zIn), y0 + rise, tA, ax, dirX > 0 ? -1 : 1, M, 0, { copyLm: cheekIdx });
    b.x(Math.min(well, zIn), Math.max(well, zIn), y0 + rise * 9, tB, bx, dirX > 0 ? 1 : -1, M, 0, { copyLm: cheekIdx });
  };
  flight(zi0, zMid0, 0, 1);
  flight(zMid1, zi1, hy, -1);

  // railings anchored solidly onto each flight's concrete edge stringer (no longer floating in the open well!)
  const rzA = zMid0 - 0.042;
  const rzB = zMid1 + 0.042;
  let topRailIdx = 0;
  let midRailIdx = 0;
  let postIdx = 0;
  const rail = (xa: number, ya: number, xb: number, yb: number, rz: number) => {
    topRailIdx = b.patches.length;
    b.prism([xa, ya + 0.95, rz], [xb, yb + 0.95, rz], 0.021, 8, MAT.PIPE, 0.4);
    midRailIdx = b.patches.length;
    b.prism([xa, ya + 0.5, rz], [xb, yb + 0.5, rz], 0.012, 6, MAT.PIPE, 0.3);
    for (let i = 0; i <= 3; i++) {
      const f = 0.04 + (i / 3) * 0.92;
      const px = xa + (xb - xa) * f, py = ya + (yb - ya) * f;
      postIdx = b.patches.length;
      // keep original deeper post as bakeOnly so packLightmap() matches baked lightmaps 100% identically
      b.prism([px, py - 0.12, rz], [px, py + 0.95, rz], 0.013, 6, MAT.PIPE, 0.3, false, { bakeOnly: true });
      // rendered post starts at `py` (embedded 2.5cm inside the concrete curb top `py + 0.025`, zero protrusion!)
      b.prism([px, py, rz], [px, py + 0.95, rz], 0.013, 6, MAT.PIPE, 0, true, { copyLm: postIdx });
    }
    // close open handrail ends at xa/xb using tiny copyLm caps (u=[0,0,+2h], v=[0,2h,0] -> u×v = -x)
    const dir = xb > xa ? 1 : -1;
    const cap = (ex: number, ey: number, r: number, negX: boolean, lmIdx: number) => {
      const h = r * 0.85;
      const u: V3 = [0, 0, negX ? h * 2 : -h * 2];
      const v: V3 = [0, h * 2, 0];
      b.quad([ex, ey - h, rz + (negX ? -h : h)], u, v, MAT.PIPE, 0, { copyLm: lmIdx });
    };
    cap(xa, ya + 0.95, 0.021, dir > 0, topRailIdx);
    cap(xb, yb + 0.95, 0.021, dir < 0, topRailIdx);
    cap(xa, ya + 0.5, 0.012, dir > 0, midRailIdx);
    cap(xb, yb + 0.5, 0.012, dir < 0, midRailIdx);
  };
  rail(sx0, rise, sx1, hy, rzA);
  rail(sx1, hy + rise, sx0, fh, rzB);
  // sloped connecting rails & corner posts joining Flight A top directly to Flight B bottom (with copyLm so never black!)
  b.prism([sx1, hy + 0.95, rzA], [sx1, hy + rise + 0.95, rzB], 0.021, 8, MAT.PIPE, 0, true, { copyLm: topRailIdx });
  b.prism([sx1, hy + 0.5, rzA], [sx1, hy + rise + 0.5, rzB], 0.012, 6, MAT.PIPE, 0, true, { copyLm: midRailIdx });
  b.prism([sx1, hy, rzA], [sx1, hy + 0.95, rzA], 0.013, 6, MAT.PIPE, 0, true, { copyLm: postIdx });
  b.prism([sx1, hy, rzB], [sx1, hy + rise + 0.95, rzB], 0.013, 6, MAT.PIPE, 0, true, { copyLm: postIdx });
  // matching sloped connecting rails & corner posts on the floor-landing side (sx0 = 0.95) across the well
  if (!bottom) {
    // connects arriving Flight B top from the storey below ([sx0, 0.95, rzB]) to departing Flight A bottom ([sx0, rise + 0.95, rzA])
    b.prism([sx0, 0.95, rzB], [sx0, rise + 0.95, rzA], 0.021, 8, MAT.PIPE, 0, true, { copyLm: topRailIdx });
    b.prism([sx0, 0.5, rzB], [sx0, rise + 0.5, rzA], 0.012, 6, MAT.PIPE, 0, true, { copyLm: midRailIdx });
    b.prism([sx0, 0, rzB], [sx0, 0.95, rzB], 0.013, 6, MAT.PIPE, 0, true, { copyLm: postIdx });
    b.prism([sx0, 0, rzA], [sx0, rise + 0.95, rzA], 0.013, 6, MAT.PIPE, 0, true, { copyLm: postIdx });
    b.solid(sx0 - 0.03, sx0 + 0.03, 0, 1.0, rzA, rzB);
  } else {
    // ground-floor stairwell has no flight arriving from below — anchor a clean end post onto the floor landing
    b.prism([sx0, 0, rzA], [sx0, rise + 0.95, rzA], 0.013, 6, MAT.PIPE, 0, true, { copyLm: postIdx });
  }
  b.solid(sx0, sx1, -0.1, hy + 1.0, rzA - 0.03, rzA + 0.03);
  b.solid(sx0, sx1, hy, fh + 0.2, rzB - 0.03, rzB + 0.03);

  // stencilled storey number on the wall facing the last flight
  b.z(1.18, 1.9, 1.32, 2.04, zi0 + 0.0015, 1, MAT.DECAL, 0.7, { tag: 1 });

  const roomTubes = [battenZ(b, xi1, -1, hy + 1.98 > fh ? fh - 0.12 : hy + 1.2, -2.2, -1.0, MAT.TUBE_ROOM)];

  corridorNearWall(b, 0, w, [d0, d1], dh);
  const ct = corridorShell(b, 0, w, true, null);

  // collisions
  const zc = CORR_Z1 - 0.14;
  b.solid(0, w, -0.64, 0, zc, CORR_Z0);
  b.solid(d0, d1, -0.64, 0, CORR_Z0, zi0);
  b.solid(0, w, CEIL_H, fh, zc, CORR_Z0);
  if (bottom) b.solid(0, w, -0.64, 0, zi0, 0);
  else b.solid(0, lx1, -TH, 0, zi0, zi1);
  b.solid(sx1, w, hy - TH, hy, zi0, zi1);
  b.solid(0, w, bottom ? -0.64 : 0, fh, -WALL_T, 0);
  b.solid(0, xi0, 0, fh, CORR_Z0, -WALL_T);
  b.solid(xi1, w, 0, fh, CORR_Z0, -WALL_T);
  b.solid(0, d0, 0, fh, CORR_Z0, zi0);
  b.solid(d1, w, 0, fh, CORR_Z0, zi0);
  b.solid(d0, d1, dh, fh, CORR_Z0, zi0);

  return { name, x0: 0, x1: w, fh, patches: b.patches, roomTubes, corrTubes: ct ? [ct] : [], solids: b.solids };
}

/** bulkhead on the roof that receives the last flight */
function buildRoofHouse(): ModuleDef {
  const b = new Builder();
  const w = CORE_W, xi0 = 0.08, xi1 = w - 0.08, zi0 = ROOM_Z, zi1 = -WALL_T;
  const h = 2.55, lx1 = 0.95;
  // y = 0 is the finished roof level
  b.y(xi0, lx1, zi0, zi1, 0, 1, MAT.TERRAZZO);
  b.y(xi0, lx1, zi0, zi1, -0.16, -1, MAT.CEILING);
  b.x(-1.70, zi1, -0.16, 0, lx1, 1, MAT.STAIR, 0.8);
  b.y(xi0, xi1, zi0, zi1, h, -1, MAT.CEILING);
  b.x(zi0, zi1, 0, h, xi0, 1, MAT.PAINT);
  b.x(zi0, zi1, 0, h, xi1, -1, MAT.PAINT);
  b.z(xi0, xi1, 0, h, zi1, -1, MAT.PAINT);
  const d0 = 0.12, d1 = 0.92, dh = 2.05;
  b.zHole(xi0, xi1, 0, h, d0, d1, 0, dh, zi0, 1, MAT.PAINT);
  b.x(CORR_Z0, zi0, 0, dh, d0, 1, MAT.FRAME, 0.7);
  b.x(CORR_Z0, zi0, 0, dh, d1, -1, MAT.FRAME, 0.7);
  b.y(d0, d1, CORR_Z0, zi0, dh, -1, MAT.FRAME, 0.7);
  b.y(d0, d1, CORR_Z0, zi0, 0, 1, MAT.STAIR, 0.7);
  // guard rail across the landing edge above the open half of the well
  const gx = lx1 - 0.04, gz0 = zi0 + 0.04, gz1 = -1.66;
  b.prism([gx, 0.95, gz0], [gx, 0.95, gz1], 0.021, 8, MAT.PIPE, 0.4);
  b.prism([gx, 0.5, gz0], [gx, 0.5, gz1], 0.012, 6, MAT.PIPE, 0.4);
  for (let i = 0; i < 4; i++) {
    const z = gz0 + 0.02 + (i * (gz1 - gz0 - 0.04)) / 3;
    b.prism([gx, 0, z], [gx, 0.95, z], 0.013, 6, MAT.PIPE, 0.3);
  }
  const roomTubes = [battenX(b, 1.2, 2.4, h, -1.62, MAT.TUBE_ROOM)];
  // exterior envelope of the hut (analytic lighting)
  const E = MAT.EXTERIOR, hh = h + 0.18;
  b.z(0, w, 0, hh, -0.3, 1, E, 0);
  b.zHole(0, w, 0, hh, d0, d1, 0, dh, CORR_Z0, -1, E, 0);
  b.x(CORR_Z0, -0.3, 0, hh, 0, -1, E, 0);
  b.x(CORR_Z0, -0.3, 0, hh, w, 1, E, 0);
  b.box(-0.12, w + 0.12, hh, hh + 0.12, CORR_Z0 - 0.35, -0.18, E, 0);
  b.solid(xi0, lx1, -0.16, 0, zi0, zi1);
  b.solid(d0, d1, -0.3, 0, CORR_Z0, zi0);
  b.solid(0, w, 0, hh, -WALL_T, -0.3);
  b.solid(0, xi0, 0, hh, CORR_Z0, -0.3);
  b.solid(xi1, w, 0, hh, CORR_Z0, -0.3);
  b.solid(0, d0, 0, hh, CORR_Z0, zi0);
  b.solid(d1, w, 0, hh, CORR_Z0, zi0);
  b.solid(d0, d1, dh, hh, CORR_Z0, zi0);
  b.solid(-0.12, w + 0.12, h, hh + 0.12, CORR_Z0 - 0.35, -0.18);
  b.solid(gx - 0.02, gx + 0.02, 0, 1.0, gz0, gz1);
  return { name: 'ROOFHOUSE', x0: 0, x1: w, fh: FLOOR_H, patches: b.patches, roomTubes, corrTubes: [], solids: b.solids };
}

/* ------------------------------------------------------------------ door leaf (hinge at the origin, closed leaf towards -x) */

export function buildLeaf(): Patch[] {
  const b = new Builder();
  doorLeaf(b, -DOOR_W, 0, DOOR_H, 0, true);
  // number plate on the corridor face
  const z = -0.042, cx = -DOOR_W / 2;
  b.with({ detail: true }, () => b.box(cx - 0.125, cx + 0.125, 1.6, 1.69, z - 0.004, z, MAT.FRAME, 0, 'z+'));
  b.z(cx - 0.119, cx + 0.119, 1.606, 1.684, z - 0.0046, -1, MAT.DECAL, 0, { tag: 3, detail: true });
  return b.patches.map((p) => ({ ...p, lm: 0 }));
}

/* ------------------------------------------------------------------ registry */

export const PIER1_W = 1.2;
export const PIER2_W = 1.9;

/** order == lightmap array layer */
export const MODULES: ModuleDef[] = [
  buildCell({ name: 'A', door: 'closed', doorX: 1.6, tube: 'ceiling' }),
  buildCell({ name: 'B', door: 'open', doorX: 1.42, openAngle: 1.05, tube: 'ceiling' }),
  buildCell({ name: 'C', door: 'none', doorX: 1.55, tube: 'ceiling' }),
  buildCell({ name: 'D', door: 'closed', doorX: 1.6, tube: 'hidden', shelf: true }),
  buildCell({ name: 'T', door: 'closed', doorX: 1.6, tube: 'ceiling', tall: true }),
  buildCell({ name: 'E', door: 'open', doorX: 1.42, openAngle: 1.5, tube: 'ceiling', entry: true }),
  buildCore('CORE', FLOOR_H, false),
  buildCore('CORET', TALL_FH, true),
  buildPier('F1', PIER1_W),
  buildPier('F2', PIER2_W),
  buildRoofHouse(),
];
export const MOD: Record<string, number> = Object.fromEntries(MODULES.map((m, i) => [m.name, i]));

/* ------------------------------------------------------------------ lightmap packing */

export const LM_SIZE = 512;
export interface LmRect { x: number; y: number; w: number; h: number }

/** shelf packer; deterministic so runtime and bake agree. Density is found per module by bisection. */
export function packLightmap(m: ModuleDef): (LmRect | null)[] {
  const lens = m.patches.map((p) => [Math.hypot(...p.u), Math.hypot(...p.v)]);
  const attempt = (d: number): (LmRect | null)[] | null => {
    const items = m.patches
      .map((p, i) => ({ i, lm: p.lm, w: Math.max(2, Math.round(lens[i][0] * d * p.lm)), h: Math.max(2, Math.round(lens[i][1] * d * p.lm)) }))
      .filter((t) => t.lm > 0);
    const out: (LmRect | null)[] = m.patches.map(() => null);
    for (const t of items) if (t.w > LM_SIZE - 2 || t.h > LM_SIZE - 2) return null;
    items.sort((a, b) => b.h - a.h || b.w - a.w || a.i - b.i);
    let x = 0, y = 0, sh = 0;
    for (const t of items) {
      if (x + t.w + 2 > LM_SIZE) { x = 0; y += sh; sh = 0; }
      if (sh === 0) sh = t.h + 2;
      if (y + sh > LM_SIZE) return null;
      out[t.i] = { x: x + 1, y: y + 1, w: t.w, h: t.h };
      x += t.w + 2;
    }
    return out;
  };
  let lo = 8, hi = 90, best = attempt(lo);
  for (let k = 0; k < 14; k++) {
    const mid = (lo + hi) / 2;
    const r = attempt(mid);
    if (r) { best = r; lo = mid; } else hi = mid;
  }
  if (!best) throw new Error('lightmap overflow ' + m.name);
  return best;
}
