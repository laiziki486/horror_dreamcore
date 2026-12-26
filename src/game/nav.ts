import * as THREE from 'three';
import { BAYS, ENTRY_BAY, ENTRY_X, FLOOR0_Y, PLATFORM as PF, ROOF_Y, ROW_MAX, ROW_MIN, backInfo, bayIndexAt, moduleFor, rowAt, rowY } from '../world/layout';
import { BACK_SHIFT, DEPTH, FLOOR_H, MOD, TALL_FH, type Solid } from '../world/modules';
import type { Doors } from './doors';

/** node kinds: corridor, core door, landings A/B, half landings H/h, room door D (+side), room R, room W, roof, platform cell, gangway */
type Kind = 'c' | 'k' | 'A' | 'B' | 'H' | 'h' | 'D' | 'R' | 'W' | 'r' | 'q' | 'p' | 'g' | 'e' | 'f' | 't';
/** f = a spot on the outside of the wall, t = on top of the parapet */
/** way point; `w` tells which wall it hangs on (+1 platform side, -1 far side, 0 = floor) */
export class WP extends THREE.Vector3 { constructor(x: number, y: number, z: number, public w: 0 | 1 | -1 = 0) { super(x, y, z); } }
interface Node { k: Kind; row: number; bay: number; s: 0 | 1; x: number; y: number; z: number; id: number }
export interface Zone { k: 'corr' | 'room' | 'stair' | 'plat' | 'gang' | 'roof' | 'wall' | 'none'; row: number; bay: number; s: 0 | 1 }

const KIDX: Record<Kind, number> = { c: 0, k: 1, A: 2, B: 3, H: 4, h: 5, D: 6, R: 7, W: 8, r: 9, q: 10, p: 11, g: 12, e: 13, f: 14, t: 15 };
const GX = 23, GZ = 56, GX0 = -21.4, GZ0 = 2.9;

/** p lies in the corridor between a and b */
function between(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3) {
  const x = b.x - a.x, y = b.y - a.y, z = b.z - a.z, L = x * x + y * y + z * z; if (L < 1e-6) return true;
  const t = ((p.x - a.x) * x + (p.y - a.y) * y + (p.z - a.z) * z) / L; if (t < 0.02 || t > 1) return false;
  return Math.hypot(p.x - a.x - x * t, (p.y - a.y - y * t) * 0.7, p.z - a.z - z * t) < 0.75;
}

export class Nav {
  private nodes = new Map<number, Node>();
  private grid = new Uint8Array(GX * GZ);
  gate: (row: number) => boolean = () => false; // true = shut
  /** hard mode: the outside of the building is just another floor */
  climb = false;

  constructor(private doors: Doors, platform: Solid[]) {
    for (let j = 0; j < GZ; j++) for (let i = 0; i < GX; i++) {
      const x = GX0 + i, z = GZ0 + j;
      this.grid[j * GX + i] = platform.some((s) => s.max[1] > 0.2 && s.min[1] < 1.6 && x > s.min[0] - 0.38 && x < s.max[0] + 0.38 && z > s.min[2] - 0.38 && z < s.max[2] + 0.38) || (x > PF.notchX0 - 0.3 && x < PF.notchX1 + 0.3 && z < 2.5) ? 1 : 0;
    }
  }

  private n(k: Kind, row: number, bay: number, s: 0 | 1 = 0): Node {
    const id = ((KIDX[k] * 32 + (row + 6)) * 2048 + bay) * 2 + s;
    const have = this.nodes.get(id);
    if (have) return have;
    let x = 0, y = 0, z = 0;
    const b = BAYS[bay];
    if (k === 'p') { x = GX0 + (bay % GX); z = GZ0 + Math.floor(bay / GX); }
    else if (k === 'g') { x = ENTRY_X; y = FLOOR0_Y; z = 0.7; }
    else if (k === 'e') { x = ENTRY_X; z = 2.75; }
    else {
      y = row > ROW_MAX ? ROOF_Y : rowY(row);
      const fh = row === ROW_MIN ? TALL_FH : FLOOR_H;
      if (k === 'c') { x = (b.x0 + b.x1) / 2; z = -3.94; }
      else if (k === 'k') { x = b.x0 + 0.52; z = -3.94; }
      else if (k === 'A') { x = b.x0 + 0.52; z = -2.28; }
      else if (k === 'B') { x = b.x0 + 0.52; z = -0.98; }
      else if (k === 'H') { x = b.x0 + 3.15; z = -2.28; y += fh / 2; }
      else if (k === 'h') { x = b.x0 + 3.15; z = -0.98; y += fh / 2; }
      else if (k === 'r') { x = (b.x0 + b.x1) / 2; z = -6.72; y = ROOF_Y; }
      else if (k === 'q') { x = b.x0 + 0.52; z = -4.0; y = ROOF_Y; }
      else if (k === 'f') { x = b.kind === 'cell' ? (s ? b.ox + BACK_SHIFT : b.ox) : (b.x0 + b.x1) / 2; y += 1.12; z = s ? -DEPTH - 0.03 : 0.03; }
      else if (k === 't') { x = (b.x0 + b.x1) / 2; y = ROOF_Y + 1.12; z = s ? -DEPTH + 0.13 : -0.13; }
      else {
        const dx = this.doorX(bay, row, s), f = s ? -1 : 1, oz = s ? -DEPTH : 0, ox = s ? b.ox + BACK_SHIFT : b.ox;
        if (k === 'D') { x = dx; z = s ? -4.55 : -3.33; } else if (k === 'R') { x = dx; z = oz - f * 2.3; } else { x = ox + f * 0.35; z = oz - f * 1.4; }
      }
    }
    const o: Node = { k, row, bay, s, x, y, z, id };
    this.nodes.set(id, o);
    return o;
  }

  doorX(bay: number, row: number, s: 0 | 1): number {
    const d = this.doors.get(bay, row, s);
    if (d) return d.cx;
    return BAYS[bay].ox + 1.98;
  }
  private passable(bay: number, row: number, s: 0 | 1) {
    return this.doors.isOpen(bay, row, s);
  }

  private next(a: Node): Node[] {
    const o: Node[] = [], { k, row, bay, s } = a, b = BAYS[bay];
    switch (k) {
      case 'c':
        if (bay > 0) o.push(this.n('c', row, bay - 1));
        if (bay < BAYS.length - 1) o.push(this.n('c', row, bay + 1));
        if (b.kind === 'core') o.push(this.n('k', row, bay));
        for (const i of [bay - 1, bay]) for (const q of [0, 1] as const) if (i >= 0 && BAYS[i].kind === 'cell') o.push(this.n('D', row, i, q));
        break;
      case 'k': o.push(this.n('c', row, bay), this.n('A', row, bay)); if (bay > 0) o.push(this.n('c', row, bay - 1)); break;
      case 'A':
        o.push(row > ROW_MAX ? this.n('q', row, bay) : this.n('k', row, bay), this.n('B', row, bay));
        if (row <= ROW_MAX && !this.gate(row)) o.push(this.n('H', row, bay));
        break;
      case 'H': o.push(this.n('h', row, bay)); if (!this.gate(row)) o.push(this.n('A', row, bay)); break;
      case 'h': o.push(this.n('H', row, bay), this.n('B', row + 1, bay)); break;
      case 'B': o.push(this.n('A', row, bay)); if (row > ROW_MIN) o.push(this.n('h', row - 1, bay)); break;
      case 'D': o.push(this.n('c', row, bay)); if (bay + 1 < BAYS.length) o.push(this.n('c', row, bay + 1)); if (this.passable(bay, row, s)) o.push(this.n('R', row, bay, s)); break;
      case 'R': o.push(this.n('W', row, bay, s)); if (this.passable(bay, row, s)) o.push(this.n('D', row, bay, s)); break;
      case 'W': o.push(this.n('R', row, bay, s)); if (this.climb) o.push(this.n('f', row, bay, s)); if (bay === ENTRY_BAY && row === 0 && s === 0) o.push(this.n('g', 0, 0)); break;
      case 'g': o.push(this.n('W', 0, ENTRY_BAY, 0), this.n('e', 0, 0)); break;
      case 'e': { o.push(this.n('g', 0, 0)); const i = Math.round(ENTRY_X - GX0); for (const d of [-1, 0, 1]) { const q = GX + i + d; if (!this.grid[q]) o.push(this.n('p', 0, q)); } break; }
      case 'p': {
        const i = bay % GX, j = Math.floor(bay / GX);
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const u = i + di, v = j + dj;
          if ((!di && !dj) || u < 0 || v < 0 || u >= GX || v >= GZ || this.grid[v * GX + u]) continue;
          if (di && dj && (this.grid[j * GX + u] || this.grid[v * GX + i])) continue;
          o.push(this.n('p', 0, v * GX + u));
        }
        if (j <= 1 && Math.abs(a.x - ENTRY_X) < 1.6) o.push(this.n('e', 0, 0));
        if (this.climb && j === 0) o.push(this.n('f', 0, bayIndexAt(a.x)));
        break;
      }
      case 'q': o.push(this.n('A', ROW_MAX + 1, bay), this.n('r', ROW_MAX + 1, bay)); if (bay > 0) o.push(this.n('r', ROW_MAX + 1, bay - 1)); break;
      case 'r': if (bay > 0) o.push(this.n('r', row, bay - 1)); if (bay < BAYS.length - 1) o.push(this.n('r', row, bay + 1)); if (b.kind === 'core') o.push(this.n('q', row, bay)); if (this.climb && b.kind !== 'core') o.push(this.n('t', row, bay, 0), this.n('t', row, bay, 1)); break;
      case 't': o.push(this.n('r', row, bay), this.n('f', ROW_MAX, bay, s)); break;
      case 'f':
        if (bay > 0) o.push(this.n('f', row, bay - 1, s)); if (bay < BAYS.length - 1) o.push(this.n('f', row, bay + 1, s));
        if (row > ROW_MIN) o.push(this.n('f', row - 1, bay, s)); if (row < ROW_MAX) o.push(this.n('f', row + 1, bay, s)); else if (b.kind !== 'core') o.push(this.n('t', ROW_MAX + 1, bay, s));
        if (b.kind === 'cell') o.push(this.n('W', row, bay, s));
        if (s === 0 && row === 0) { const u = Math.round(a.x - GX0); if (u >= 0 && u < GX && !this.grid[u]) o.push(this.n('p', 0, u)); }
        break;
    }
    return o;
  }

  zone(p: THREE.Vector3, wall: 0 | 1 | -1 = 0): Zone {
    const none: Zone = { k: 'none', row: 0, bay: 0, s: 0 };
    if (wall) { const bay = Math.max(0, Math.min(BAYS.length - 1, bayIndexAt(p.x))); return { k: 'wall', row: Math.max(ROW_MIN, Math.min(ROW_MAX, rowAt(p.y - 0.1))), bay, s: wall < 0 ? 1 : 0 }; }
    if (p.z > 0.02) {
      if (p.y < -1.2 || p.y > 3 || p.x < PF.x0 || p.x > PF.x1) return none;
      // the strip along the kerb belongs to the platform as well
      if (p.z < 2.1 && Math.abs(p.x - ENTRY_X) < 1.2) return { k: 'gang', row: 0, bay: 0, s: 0 };
      return p.z < 1.25 || (p.z < 2.1 && p.y < -0.3) ? none : p.z < 62 ? { k: 'plat', row: 0, bay: 0, s: 0 } : none;
    }
    if (p.z < -DEPTH) return none;
    const bay = bayIndexAt(p.x);
    if (bay < 0 || bay >= BAYS.length) return none;
    const kind = BAYS[bay].kind;
    if (p.y > ROOF_Y - 0.25) return kind === 'core' && p.z > -2.95 ? { k: 'stair', row: ROW_MAX + 1, bay, s: 0 } : { k: 'roof', row: ROW_MAX + 1, bay, s: 0 };
    const row = Math.max(ROW_MIN, Math.min(ROW_MAX, rowAt(p.y + 0.15)));
    if (p.z > -2.92) return kind === 'cell' ? { k: 'room', row, bay, s: 0 } : kind === 'core' ? { k: 'stair', row, bay, s: 0 } : none;
    if (p.z > -4.95) return { k: 'corr', row, bay, s: 0 };
    return kind === 'cell' ? { k: 'room', row, bay, s: 1 } : none;
  }

  private around(z: Zone, p: THREE.Vector3): Node[] {
    const o: Node[] = [];
    if (z.k === 'corr') {
      for (let b = Math.max(0, z.bay - 1); b <= Math.min(BAYS.length - 1, z.bay + 1); b++) {
        o.push(this.n('c', z.row, b));
        if (BAYS[b].kind === 'core') o.push(this.n('k', z.row, b));
        if (BAYS[b].kind === 'cell') o.push(this.n('D', z.row, b, 0), this.n('D', z.row, b, 1));
      }
    } else if (z.k === 'room') o.push(this.n('R', z.row, z.bay, z.s), this.n('W', z.row, z.bay, z.s));
    else if (z.k === 'stair') {
      const c: Node[] = [this.n('A', z.row, z.bay), this.n('B', z.row, z.bay)];
      if (z.row <= ROW_MAX) c.push(this.n('H', z.row, z.bay), this.n('h', z.row, z.bay), this.n('B', z.row + 1, z.bay));
      if (z.row > ROW_MIN) c.push(this.n('h', z.row - 1, z.bay));
      c.sort((a, b) => Math.hypot(a.x - p.x, (a.y - p.y) * 2, a.z - p.z) - Math.hypot(b.x - p.x, (b.y - p.y) * 2, b.z - p.z));
      const rear = p.z < -1.62;
      for (const q of c) if (o.length < 2 && (q.z < -1.62) === rear && Math.abs(q.y - p.y) < 1.7) o.push(q);
      if (!o.length) o.push(c[0]);
    } else if (z.k === 'plat') {
      const i = Math.round(p.x - GX0), j = Math.round(p.z - GZ0);
      let best: Node | null = null, bd = 1e9;
      for (let v = j - 2; v <= j + 2; v++) for (let u = i - 2; u <= i + 2; u++) if (u >= 0 && v >= 0 && u < GX && v < GZ && !this.grid[v * GX + u]) { const q = this.n('p', 0, v * GX + u), d = Math.hypot(q.x - p.x, q.z - p.z); if (d < bd) { bd = d; best = q; } }
      if (best) o.push(best);
      if (Math.hypot(p.x - ENTRY_X, p.z - 2.75) < 1.5) o.push(this.n('e', 0, 0));
      if (o.length === 0) o.push(this.n('e', 0, 0));
    } else if (z.k === 'wall') { o.push(this.n('f', z.row, z.bay, z.s)); if (z.bay > 0) o.push(this.n('f', z.row, z.bay - 1, z.s)); if (z.bay < BAYS.length - 1) o.push(this.n('f', z.row, z.bay + 1, z.s)); if (z.row > ROW_MIN) o.push(this.n('f', z.row - 1, z.bay, z.s)); if (z.row < ROW_MAX) o.push(this.n('f', z.row + 1, z.bay, z.s));
    } else if (z.k === 'gang') o.push(this.n('g', 0, 0), this.n('e', 0, 0));
    else if (z.k === 'roof') { o.push(this.n('r', ROW_MAX + 1, z.bay)); if (BAYS[z.bay].kind === 'core') o.push(this.n('q', ROW_MAX + 1, z.bay)); }
    return o;
  }

  static same(a: Zone, b: Zone) { return a.k === b.k && a.k !== 'none' && a.row === b.row && (a.k === 'corr' || (a.k === 'gang') || (a.k === 'room' && a.bay === b.bay && a.s === b.s)); }
  private clearOnPlatform(a: THREE.Vector3, b: THREE.Vector3) {
    const L = Math.hypot(b.x - a.x, b.z - a.z), n = Math.ceil(L / 0.4);
    for (let i = 0; i <= n; i++) { const f = i / Math.max(1, n), u = Math.round(a.x + (b.x - a.x) * f - GX0), v = Math.round(a.z + (b.z - a.z) * f - GZ0); if (u >= 0 && v >= 0 && u < GX && v < GZ && this.grid[v * GX + u]) return false; }
    return true;
  }

  /** straight walk possible without consulting the graph */
  direct(a: THREE.Vector3, b: THREE.Vector3, wall: 0 | 1 | -1 = 0) {
    if (wall) return false;
    const za = this.zone(a), zb = this.zone(b);
    if (Nav.same(za, zb)) return true;
    if (za.k === 'plat' && zb.k === 'plat') return this.clearOnPlatform(a, b);
    if (za.k === 'roof' && zb.k === 'roof') return Math.hypot(a.x - b.x, a.z - b.z) < 3.2;
    if (za.k === 'stair' && zb.k === 'stair' && za.bay === zb.bay) return Math.abs(a.y - b.y) < 0.4 && Math.hypot(a.x - b.x, a.z - b.z) < 1.8;
    return false;
  }

  /** A*; returns way points and length, or null when a closed door or gate is in the way */
  path(from: THREE.Vector3, to: THREE.Vector3, limit = 260, wall: 0 | 1 | -1 = 0): { pts: WP[]; len: number } | null {
    if (this.direct(from, to, wall)) return { pts: [new WP(to.x, to.y, to.z)], len: from.distanceTo(to) };
    const zs = this.zone(from, wall), zg = this.zone(to);
    if (zs.k === 'none' || zg.k === 'none') return null;
    const goals = new Map(this.around(zg, to).map((n) => [n.id, Math.hypot(n.x - to.x, n.y - to.y, n.z - to.z)]));
    const g = new Map<number, number>(), came = new Map<number, Node>();
    const heap: { f: number; n: Node }[] = [];
    const push = (f: number, n: Node) => { let i = heap.length; heap.push({ f, n }); while (i > 0) { const p = (i - 1) >> 1; if (heap[p].f <= heap[i].f) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const r = heap[0], e = heap.pop()!; if (heap.length) { heap[0] = e; let i = 0; for (;;) { const l = 2 * i + 1; let m = i; if (l < heap.length && heap[l].f < heap[m].f) m = l; if (l + 1 < heap.length && heap[l + 1].f < heap[m].f) m = l + 1; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return r; };
    const H = (n: Node) => Math.hypot(n.x - to.x, (n.y - to.y) * 1.6, n.z - to.z);
    for (const n of this.around(zs, from)) { const c = Math.hypot(n.x - from.x, n.y - from.y, n.z - from.z); g.set(n.id, c); push(c + H(n), n); }
    let count = 0;
    while (heap.length && count++ < 9000) {
      const { f, n } = pop(), c = g.get(n.id)!;
      if (f > c + H(n) + 1e-6) continue;
      if (c > limit) return null;
      const ge = goals.get(n.id);
      if (ge !== undefined) {
        const pts: WP[] = [new WP(to.x, to.y, to.z)];
        let q: Node | undefined = n;
        while (q) { pts.push(new WP(q.x, q.y, q.z, q.k === 'f' ? (q.s ? -1 : 1) : 0)); q = came.get(q.id); }
        pts.reverse();
        // already past the first way point: going back to it would make him shuttle on the spot
        while (pts.length > 1 && !(pts[0].w && !wall) && between(from, pts[0], pts[1])) pts.shift();
        // drop way points that can be skipped
        while (pts.length > 1 && !pts[0].w && !pts[1].w && this.direct(from, pts[1], wall)) pts.shift();
        while (pts.length > 2 && !pts[pts.length - 2].w && !pts[pts.length - 3].w && this.direct(pts[pts.length - 3], pts[pts.length - 1])) pts.splice(pts.length - 2, 1);
        let len = from.distanceTo(pts[0]); for (let i = 1; i < pts.length; i++) len += pts[i].distanceTo(pts[i - 1]);
        return { pts, len };
      }
      for (const m of this.next(n)) {
        const nc = c + Math.hypot(m.x - n.x, m.y - n.y, m.z - n.z) * (m.k === 'f' && n.k === 'f' ? 0.5 : 1);
        if (nc < (g.get(m.id) ?? Infinity) - 1e-6) { g.set(m.id, nc); came.set(m.id, n); push(nc + H(m), m); }
      }
    }
    return null;
  }

  /** reachable spot within `radius` of walking that scores best */
  scout(from: THREE.Vector3, radius: number, score: (x: number, y: number, z: number, kind: string, d: number) => number, wall: 0 | 1 | -1 = 0): THREE.Vector3 | null {
    const g = new Map<number, number>(); let open: Node[] = this.around(this.zone(from, wall), from), best: Node | null = null, bs = -Infinity;
    for (const n of open) g.set(n.id, Math.hypot(n.x - from.x, n.z - from.z));
    for (let it = 0; open.length && it < 200; it++) {
      const nx: Node[] = [];
      for (const n of open) {
        const c = g.get(n.id)!, s = n.k === 'f' || n.k === 't' ? -Infinity : score(n.x, n.y, n.z, n.k, c);
        if (s > bs) { bs = s; best = n; }
        for (const m of this.next(n)) { const d = c + Math.hypot(m.x - n.x, m.y - n.y, m.z - n.z); if (d < radius && d < (g.get(m.id) ?? Infinity) - 1e-6) { g.set(m.id, d); nx.push(m); } }
      }
      open = nx;
    }
    return best ? new THREE.Vector3(best.x, best.y, best.z) : null;
  }

  /** nearest place he can stand on, for the case that something pushed him off the map */
  rescue(p: THREE.Vector3): THREE.Vector3 {
    const c: Node[] = [this.n('g', 0, 0), this.n('e', 0, 0)], b = Math.max(0, Math.min(BAYS.length - 1, bayIndexAt(p.x)));
    if (p.z > 1) { const i = Math.round(p.x - GX0), j = Math.round(p.z - GZ0); for (let v = j - 3; v <= j + 3; v++) for (let u = i - 3; u <= i + 3; u++) if (u >= 0 && v >= 0 && u < GX && v < GZ && !this.grid[v * GX + u]) c.push(this.n('p', 0, v * GX + u)); }
    else if (p.y > ROOF_Y - 1) c.push(this.n('r', ROW_MAX + 1, b)); else { const r = Math.max(ROW_MIN, Math.min(ROW_MAX, rowAt(p.y + 0.3))); c.push(this.n('c', r, b)); if (BAYS[b].kind === 'cell') c.push(this.n('W', r, b)); }
    c.sort((m, n) => Math.hypot(m.x - p.x, (m.y - p.y) * 2, m.z - p.z) - Math.hypot(n.x - p.x, (n.y - p.y) * 2, n.z - p.z));
    return new THREE.Vector3(c[0].x, c[0].y, c[0].z);
  }
  /** safe spot next to an arbitrary position, used when it scrambles back to its feet */
  snap(p: THREE.Vector3): THREE.Vector3 | null {
    const z = this.zone(p);
    if (z.k !== 'none') return p.clone();
    return null;
  }
  corridorSpot(row: number, bay: number) { const n = this.n('c', row, bay); return new THREE.Vector3(n.x, n.y, n.z); }
}
export const isDoorless = (bay: number, row: number) => moduleFor(bay, row) === MOD.C;
export { backInfo };
