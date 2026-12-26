/**
 * The riddle of one run.  Everything is drawn anew each time:
 *   normal  three balloons in the primary colours, a coordinate in each colour, one fuse per coordinate
 *   hard    three red balloons, three red coordinates, nobody says which belongs to which
 * All candidate rooms are checked beforehand, so no coordinate ever leaves the building or hits another one.
 */
import { BAYS, CELL_ORD, ENTRY_BAY, cellInfo, hash, moduleFor, rowY } from '../world/layout';
import { MOD } from '../world/modules';

export type Diff = 'easy' | 'normal' | 'hard';
export interface Cell { bay: number; row: number }
/** 1 red, 2 yellow, 3 blue */
export type Color = 1 | 2 | 3;
export const COLOR_NAME = ['', '红', '黄', '蓝'];
export interface FuseRoom extends Cell { jam: boolean; n: number }
export interface Plan {
  diff: Diff;
  balloons: (Cell & { color: Color })[];
  coords: { dx: number; dy: number; color: Color }[];
  fuses: FuseRoom[];
  /** painted in the balloon rooms (normal only), i-th belongs to the i-th balloon */
  digits: { v: number; color: Color }[];
  /** what the console wants, slot by slot */
  slots: Color[];
  code: number[];
}

const KEY = (bay: number, row: number) => (row + 8) * 512 + bay;
/** special rooms of the running game, consulted while the furniture is set up */
export const RUN: { rooms: Map<number, { balloon: true } | { fuse: FuseRoom; hard: boolean }> } = { rooms: new Map() };
export const special = (bay: number, row: number) => RUN.rooms.get(KEY(bay, row));

const BY_ORD: number[] = []; BAYS.forEach((b) => { if (CELL_ORD[b.id]) BY_ORD[CELL_ORD[b.id]] = b.id; });
/** fuses must be reachable before the gate on the 8th floor opens */
const FUSE_LO = -4, FUSE_HI = 2;

/** a balloon hangs just inside the window; from how many places of the platform can it really be made out? */
export const BALLOON_AT = { y: 1.42, z: -0.62 };
const EYES: [number, number][] = []; for (const x of [-18, -13, -8, -3, 1.4]) for (const z of [7, 12, 17, 22, 27, 33, 40, 48]) EYES.push([x, z]);
export function sight(bay: number, row: number, reach = 33): number {
  const X = BAYS[bay].ox, Y = rowY(row) + BALLOON_AT.y, Z = BALLOON_AT.z; let n = 0;
  for (const [ex, ez] of EYES) {
    const dx = X - ex, dy = Y - 1.72, dz = Z - ez; if (Math.hypot(dx, dy, dz) > reach) continue;
    let ok = true;
    for (const p of [0, -0.4]) { const t = (p - ez) / dz, x = ex + dx * t, y = 1.72 + dy * t - rowY(row); if (Math.abs(x - X) > 0.72 || y < 0.25 || y > 1.98) ok = false; }
    if (dy < -1.4) { const t = (0.1 - 1.72) / dy, x = ex + dx * t, z = ez + dz * t; if (x < 2.05 && z > 1.4) ok = false; } // the slab is in the way
    if (ok) n++;
  }
  return n;
}

const plain = (bay: number, row: number) => bay !== undefined && BAYS[bay]?.kind === 'cell' && !(bay === ENTRY_BAY && row === 0) && row >= FUSE_LO;
const tidy = (bay: number, row: number) => hash(bay, row, 601) >= 0.24; // no built-in basin or rubble
const isA = (bay: number, row: number) => moduleFor(bay, row) === MOD.A;
let balloonCells: Cell[] | null = null;
function visibleCells(): Cell[] {
  if (balloonCells) return balloonCells;
  const out: Cell[] = [];
  for (const b of BAYS) for (let r = -3; r <= 6; r++) {
    if (!plain(b.id, r) || !isA(b.id, r) || !tidy(b.id, r)) continue;
    const c = cellInfo(b.id, r); if (c.light < 0.8 || c.flicker > 0) continue;
    if (sight(b.id, r) >= 2) out.push({ bay: b.id, row: r });
  }
  return (balloonCells = out);
}
const shuffle = <T,>(a: T[], rand: () => number) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const int = (rand: () => number, a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
const target = (c: Cell, dx: number, dy: number): Cell | null => { const bay = BY_ORD[CELL_ORD[c.bay] + dx], row = c.row + dy; return bay !== undefined && row <= FUSE_HI && plain(bay, row) ? { bay, row } : null; };

function threeBalloons(rand: () => number, lo: number, hi: number): Cell[] | null {
  const pool = visibleCells().filter((c) => c.row >= lo && c.row <= hi), out: Cell[] = [];
  for (let k = 0; k < 60 && out.length < 3; k++) { const c = pool[Math.floor(rand() * pool.length)]; if (out.every((o) => Math.abs(CELL_ORD[o.bay] - CELL_ORD[c.bay]) + Math.abs(o.row - c.row) >= 3)) out.push(c); }
  return out.length === 3 ? out : null;
}

function normal(rand: () => number): Plan {
  for (;;) {
    const bs = threeBalloons(rand, -3, 6); if (!bs) continue;
    const used = new Set(bs.map((b) => KEY(b.bay, b.row))), jam = rand() < 0.75 ? Math.floor(rand() * 3) : -1;
    const coords: Plan['coords'] = [], fuses: FuseRoom[] = [], colors = shuffle<Color>([1, 2, 3], rand);
    for (let i = 0; i < 3; i++) for (let k = 0; k < 200; k++) {
      const dx = int(rand, -4, 4), dy = int(rand, -4, 3); if (Math.abs(dx) + Math.abs(dy) < 2) continue;
      const t = target(bs[i], dx, dy); if (!t || used.has(KEY(t.bay, t.row)) || !tidy(t.bay, t.row)) continue;
      const m = moduleFor(t.bay, t.row); if (i === jam ? m !== MOD.A : m !== MOD.A && m !== MOD.D) continue;
      used.add(KEY(t.bay, t.row)); coords.push({ dx, dy, color: colors[i] }); fuses.push({ ...t, jam: i === jam, n: 0 }); break;
    }
    if (fuses.length < 3) continue;
    const step = rand() < 0.5 ? 1 : 2, vs = shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9], rand); // the digit never wears the colour of its balloon
    const digits = colors.map((c, i) => ({ v: vs[i], color: (((c - 1 + step) % 3) + 1) as Color })), slots: Color[] = [1, 2, 3];
    return { diff: 'normal', balloons: bs.map((b, i) => ({ ...b, color: colors[i] })), coords, fuses, digits, slots, code: slots.map((s) => digits.find((d) => d.color === s)!.v) };
  }
}

function hard(rand: () => number): Plan {
  for (;;) {
    const bs = threeBalloons(rand, -3, 4); if (!bs) continue;
    for (let k = 0; k < 400; k++) {
      const cs = [0, 1, 2].map(() => ({ dx: int(rand, -4, 4), dy: int(rand, -3, 3) }));
      if (cs.some((c) => Math.abs(c.dx) + Math.abs(c.dy) < 2)) continue;
      const used = new Set(bs.map((b) => KEY(b.bay, b.row))); let ok = true; const grid: Cell[][] = [];
      for (const b of bs) { const line: Cell[] = []; for (const c of cs) { const t = target(b, c.dx, c.dy); if (!t || used.has(KEY(t.bay, t.row))) { ok = false; break; } used.add(KEY(t.bay, t.row)); line.push(t); } if (!ok) break; grid.push(line); }
      if (!ok) continue;
      const perm = shuffle([0, 1, 2], rand), real = perm.map((c, b) => grid[b][c]);
      if (real.some((t) => !isA(t.bay, t.row) || !tidy(t.bay, t.row))) continue;
      const ns = shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9], rand).slice(0, 3);
      return { diff: 'hard', balloons: bs.map((b) => ({ ...b, color: 1 as Color })), coords: cs.map((c) => ({ ...c, color: 1 as Color })), fuses: real.map((t, i) => ({ ...t, jam: true, n: ns[i] })), digits: [], slots: [1, 1, 1], code: shuffle([...ns], rand) };
    }
  }
}

export function makePlan(diff: Diff, rand: () => number): Plan {
  const p = diff === 'hard' ? hard(rand) : normal(rand);
  RUN.rooms.clear();
  for (const b of p.balloons) RUN.rooms.set(KEY(b.bay, b.row), { balloon: true });
  for (const f of p.fuses) RUN.rooms.set(KEY(f.bay, f.row), { fuse: f, hard: diff === 'hard' });
  return p;
}

/** What is wedged behind a door.  x, z in the room, `on` = height of the pile below.  Big numbers use small things. */
export type Piece = [type: string, x: number, on: number, z: number, yaw: number];
const L = 1.76, R = 2.3, Z = -2.58, Z2 = -2.02;
const CRATE = 0.54, CARTON = 0.322, DRUM = 0.862, CAB = 0.548;
export const PILES: Record<number, Piece[]> = {
  1: [['locker', 2.03, 0, -2.6, 0]],
  2: [['locker', 1.78, 0, -2.6, 0], ['locker', 2.28, 0, -2.6, 0]],
  3: [['locker', 1.78, 0, -2.6, 0], ['locker', 2.28, 0, -2.6, 0], ['drum', 2.03, 0, -2.0, 0]],
  4: [['drum', L, 0, Z, 0], ['crate', R, 0, Z, 0], ['crate', R, CRATE, Z, 0.06], ['cabinet', 2.0, 0, Z2, 0]],
  5: [['crate', L, 0, Z, 0], ['crate', L, CRATE, Z, 0.05], ['crate', R, 0, Z, 0], ['carton', R, CRATE, Z, 0.1], ['stool', 2.0, 0, Z2, 0]],
  6: [['crate', L, 0, Z, 0], ['carton', L, CRATE, Z, 0.1], ['bucket', L, CRATE + CARTON, Z, 0], ['crate', R, 0, Z, 0], ['carton', R, CRATE, Z, -0.1], ['stool', 2.0, 0, Z2, 0]],
  7: [['crate', L, 0, Z, 0], ['carton', L, CRATE, Z, 0.1], ['bucket', L, CRATE + CARTON, Z, 0], ['carton', R, 0, Z, 0], ['carton', R, CARTON, Z, 0.08], ['thermos', R, CARTON * 2, Z, 0], ['stool', 2.0, 0, Z2, 0]],
  8: [['carton', L, 0, Z, 0], ['carton', L, CARTON, Z, 0.08], ['bucket', L, CARTON * 2, Z, 0], ['carton', R, 0, Z, 0], ['carton', R, CARTON, Z, -0.08], ['thermos', R, CARTON * 2, Z, 0], ['stool', 1.8, 0, Z2, 0], ['extinguisher', 2.3, 0, Z2, 0]],
  9: [['carton', L, 0, Z, 0], ['carton', L, CARTON, Z, 0.08], ['bucket', L, CARTON * 2, Z, 0], ['carton', R, 0, Z, 0], ['carton', R, CARTON, Z, -0.08], ['thermos', R, CARTON * 2, Z, 0], ['stool', 1.72, 0, Z2, 0], ['plant', 2.05, 0, -1.86, 0], ['extinguisher', 2.4, 0, Z2, 0]],
};
/** the one blocked room of the normal run */
export const BARRICADE: Piece[] = [['locker', 1.78, 0, -2.6, 0], ['locker', 2.28, 0, -2.6, 0], ['desk', 1.95, 0, -2.05, 0.06], ['chair', 1.86, 0.757, -2.0, 0.5], ['drum', 1.1, 0, -2.4, 0]];
void DRUM; void CAB;
