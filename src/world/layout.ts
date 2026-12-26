/**
 * World layout.  All numbers with a comment "(fit)" come from a least-squares camera
 * calibration against ~170 window corners measured in the reference photograph.
 *
 *  world axes : facade plane z = 0 (building towards -z), platform towards +z, y up,
 *               platform finished floor y = 0, x = 0 at the photographer.
 */
import { CELL_X0, CELL_X1, CORE_W, DEPTH, FLOOR_H, MOD, PIER1_W, PIER2_W, PITCH, TALL_FH } from './modules';

export const REF_CAMERA = {
  /** (fit) camera height above the platform */
  pos: [0, 1.72, 26.0] as [number, number, number],
  /** (fit) angle between view axis and facade direction, degrees */
  yawFromFacade: 37.698,
  pitch: -2.237, // (fit)
  roll: -0.187, // (fit)
  vfov: 84.866, // (fit)
  aspect: 768 / 1376,
};

/* ---------------------------------------------------------------- storeys */
/** row 0 is the storey whose window heads sit at eye level (fit: head = eye - 0.16) */
export const ROW_MIN = -5;
export const ROW_MAX = 16; // (fit) the roof line dissolves ~50 m above the eye
export const FLOOR0_Y = -0.54;
export const rowY = (r: number) => (r === ROW_MIN ? FLOOR0_Y + (ROW_MIN + 1) * FLOOR_H - TALL_FH : FLOOR0_Y + r * FLOOR_H);
export const ROOF_Y = rowY(ROW_MAX) + FLOOR_H;
export const PARAPET_TOP = ROOF_Y + 1.12;
export const WALL_BOTTOM = -170;

/* ---------------------------------------------------------------- bays */
export type BayKind = 'cell' | 'pier1' | 'pier2' | 'core';
export interface Bay {
  kind: BayKind;
  x0: number;
  x1: number;
  /** window axis (cells) or left border (piers) used as the module origin */
  ox: number;
  id: number;
}

/** bay sequence to the right of the first full window column of the photograph (fit) */
const RIGHT: BayKind[] = [];
const push = (k: BayKind, n = 1) => { for (let i = 0; i < n; i++) RIGHT.push(k); };
push('cell', 8); push('pier1'); push('cell'); push('pier2'); push('cell', 4); push('core');
push('cell', 8); push('pier1'); push('cell', 2); push('pier2'); push('cell', 5); push('core');
push('cell', 7); push('pier2'); push('cell', 4); push('pier1'); push('cell', 4); push('core');
push('cell', 3);

/** ... and to the left (towards and beyond the platform) */
const LEFT: BayKind[] = [];
const pushL = (k: BayKind, n = 1) => { for (let i = 0; i < n; i++) LEFT.push(k); };
pushL('cell', 5); // c0 .. c-4, the last one is the walk-in entry
pushL('core');
pushL('cell', 5); pushL('pier2'); pushL('cell'); pushL('pier1'); pushL('cell', 8); pushL('core');
pushL('cell', 6); pushL('pier1'); pushL('cell', 3); pushL('pier2'); pushL('cell', 6); pushL('core'); pushL('cell', 3);

const widthOf: Record<BayKind, number> = { cell: PITCH, pier1: PIER1_W, pier2: PIER2_W, core: CORE_W };

export const FIRST_COLUMN_X = 15.95; // (fit)
export const BAYS: Bay[] = (() => {
  const out: Bay[] = [];
  let x = FIRST_COLUMN_X + CELL_X0;
  const start = x;
  for (const k of RIGHT) {
    const w = widthOf[k];
    out.push({ kind: k, x0: x, x1: x + w, ox: k === 'cell' ? x - CELL_X0 : x, id: 0 });
    x += w;
  }
  x = start;
  for (const k of LEFT) {
    const w = widthOf[k];
    out.unshift({ kind: k, x0: x - w, x1: x, ox: k === 'cell' ? x - w - CELL_X0 : x - w, id: 0 });
    x -= w;
  }
  out.forEach((b, i) => (b.id = i));
  return out;
})();
export const BUILDING_X0 = BAYS[0].x0;
export const BUILDING_X1 = BAYS[BAYS.length - 1].x1;
export const BUILDING_Z1 = -DEPTH;

const firstRight = BAYS.findIndex((b) => Math.abs(b.x0 - (FIRST_COLUMN_X + CELL_X0)) < 1e-3);
export const ENTRY_BAY = firstRight - 5;
export const ENTRY_X = BAYS[ENTRY_BAY].ox;

export function bayIndexAt(x: number): number {
  let lo = 0, hi = BAYS.length - 1;
  if (x < BAYS[0].x0) return -1;
  if (x > BAYS[hi].x1) return BAYS.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (x >= BAYS[m].x1) lo = m + 1;
    else hi = m;
  }
  return lo;
}
export function rowAt(y: number): number {
  if (y < rowY(ROW_MIN + 1)) return y < rowY(ROW_MIN) ? ROW_MIN - 1 : ROW_MIN;
  return Math.floor((y - FLOOR0_Y) / FLOOR_H + 1e-6);
}

/* ---------------------------------------------------------------- per room seeds */
export function hash(a: number, b: number, c = 0): number {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  h = Math.imul(h, 2246822519);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

export interface CellInfo { mod: number; light: number; flicker: number; seed: number; tint: number }

/** running number of every room along the corridor: 01 at the far left */
export const CELL_ORD: number[] = (() => { let n = 0; return BAYS.map((b) => (b.kind === 'cell' ? ++n : 0)); })();
/** plate on a door, e.g. 0636B: storey 06, room 36, B = away from the platform */
export const roomLabel = (bay: number, row: number, side: 0 | 1) =>
  `${String(row - ROW_MIN + 1).padStart(2, '0')}${String(CELL_ORD[bay]).padStart(2, '0')}${side ? 'B' : 'A'}`;
export const storeyOf = (row: number) => row - ROW_MIN + 1;

export const PLACES = { core: ENTRY_BAY - 1, gateRow: 2 };
/** windows that currently say something: light level and coloured gel (1 red, 2 yellow, 3 blue).  `light` = level + 10 * gel */
export const OVER = new Map<number, number>();
export const overKey = (bay: number, row: number, side: number) => ((row - ROW_MIN) * 512 + bay) * 2 + side;


export function moduleFor(bay: number, row: number): number {
  const b = BAYS[bay];
  const last = row === ROW_MIN;
  switch (b.kind) {
    case 'pier1': return MOD.F1;
    case 'pier2': return MOD.F2;
    case 'core': return last ? MOD.CORET : MOD.CORE;
    default: {
      if (last) return MOD.T;
      if (bay === ENTRY_BAY && row === 0) return MOD.E;
      const h = hash(bay, row, 5);
      if (h < 0.5) return MOD.A;
      if (h < 0.68) return MOD.B;
      if (h < 0.8) return MOD.C;
      return MOD.D;
    }
  }
}

/** lighting state of a room. Rooms inside the photograph's frame are all lit, as in the reference. */
export function cellInfo(bay: number, row: number): CellInfo {
  const b = BAYS[bay];
  const seed = hash(bay, row, 11);
  const inFrame = b.x0 > 9;
  let light = 0.86 + 0.28 * hash(bay, row, 21);
  let flicker = 0;
  const h = hash(bay, row, 31);
  if (b.kind === 'cell') {
    if (!inFrame) {
      if (h < 0.05) light *= 0.02;
      else if (h < 0.09) flicker = 1;
      else if (h < 0.13) light *= 0.35;
    } else if (h > 0.992 && b.x0 > 40) flicker = 0.6;
    if (bay === ENTRY_BAY && row === 0) { light = 1.0; flicker = 0.35; }
  } else {
    light = 0.4 + 0.3 * hash(bay, row, 41);
    if (h < 0.12) flicker = 1;
    else if (h < 0.24) light *= 0.05;
  }
  const o = OVER.size ? OVER.get(overKey(bay, row, 0)) : undefined; if (o !== undefined) { light = o; flicker = 0; }
  return { mod: moduleFor(bay, row), light, flicker, seed, tint: hash(bay, row, 51) };
}

/** the mirrored rooms on the other side of the corridor */
export function backInfo(bay: number, row: number): CellInfo {
  const mod = row === ROW_MIN ? MOD.T : hash(bay, row, 101) < 0.7 ? MOD.A : MOD.D;
  const h = hash(bay, row, 102);
  let light = h < 0.13 ? 0.02 : 0.8 + 0.3 * hash(bay, row, 103);
  let flicker = h > 0.93 ? 1 : 0;
  const o = OVER.size ? OVER.get(overKey(bay, row, 1)) : undefined; if (o !== undefined) { light = o; flicker = 0; }
  return { mod, light, flicker, seed: hash(bay, row, 104), tint: hash(bay, row, 105) };
}

/* ---------------------------------------------------------------- platform (wing roof) */
export const PLATFORM = {
  x0: -22,
  x1: 2.0, // (fit) outer edge of the broken kerb, perpendicular to the facade
  z0: 1.5, // gap to the facade
  z1: 62, // broken end
  slab: 0.42,
  kerbW: 0.2, // (fit)
  kerbH: 0.12, // (fit)
  notchX0: ENTRY_X - 0.92,
  notchX1: ENTRY_X + 0.92,
  notchZ: 2.1,
};
export const TWIN_Z = 128; // the dark twin across the void
export const SPAWN = { pos: [0, 0, 26.0] as [number, number, number] };
export { CELL_X0, CELL_X1 };
