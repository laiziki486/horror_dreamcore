import * as THREE from 'three';
import { sculptCreature } from './creature';
import { clamp, mix, noise3 } from './noise';
import { SimpleAccum, type Look } from './sculpt';

/** Movable things.  Geometry is centred on the centre of mass; `rest` is the height of that centre above the floor. */
export type ColliderSpec =
  | { k: 'box'; h: [number, number, number]; at?: [number, number, number] }
  | { k: 'cyl'; r: number; hh: number; at?: [number, number, number]; axis?: 'y' | 'z' }
  | { k: 'ball'; r: number; at?: [number, number, number] };

export interface PropDef {
  name: string;
  label: string;
  mass: number;
  rest: number;
  cols: ColliderSpec[];
  geo: THREE.BufferGeometry;
  /** bounding radius */
  r: number;
  /** small things are only drawn and simulated close to the viewer and never block the player */
  small?: boolean;
  sound: 'wood' | 'metal' | 'tin' | 'tick' | 'glass' | 'soft' | 'paper';
  float?: boolean;
  cap: number;
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const T = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);
const WOOD: Look = { color: [0.215, 0.158, 0.098], rough: 0.58, f0: 0.04 };
const DARKWOOD: Look = { color: [0.115, 0.078, 0.05], rough: 0.5, f0: 0.04 };
const PINE: Look = { color: [0.30, 0.235, 0.15], rough: 0.78, f0: 0.04 };
const STEEL: Look = { color: [0.20, 0.21, 0.20], rough: 0.42, f0: 0.3, rust: 0.55 };
const GREEN: Look = { color: [0.075, 0.118, 0.095], rough: 0.45, f0: 0.05, rust: 0.6 };
const GREY: Look = { color: [0.24, 0.265, 0.245], rough: 0.48, f0: 0.06, rust: 0.6 };
const BLACK: Look = { color: [0.03, 0.031, 0.03], rough: 0.5, f0: 0.04 };
const ENAMEL: Look = { color: [0.62, 0.64, 0.58], rough: 0.2, f0: 0.05, rust: 0.2 };
const RED: Look = { color: [0.33, 0.032, 0.022], rough: 0.35, f0: 0.05, rust: 0.25 };

const cyl = (r0: number, r1: number, h: number, seg = 24, open = false) => new THREE.CylinderGeometry(r1, r0, h, seg, 1, open);
const make = (fn: (s: SimpleAccum) => void) => { const s = new SimpleAccum(); fn(s); return s.build(); };

/** the skull of the Listener in plaster, still raw inside */
function earHead(s: SimpleAccum) {
  const g = sculptCreature(true), p = g.attributes.position, n = g.attributes.normal, m = g.attributes.aMask, base = s.pos.length / 3, k = 0.86;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), inner = m.getX(i), tooth = m.getW(i), er = Math.hypot(x / 0.104, (y - 2.072) / 0.153), w = 0.85 + 0.3 * noise3(x * 40, y * 40, z * 40);
    const flesh = [mix(0.20, 0.42, clamp((er - 0.35) * 2, 0, 1)) * w, mix(0.030, 0.27, clamp((er - 0.35) * 2, 0, 1)) * w, mix(0.026, 0.21, clamp((er - 0.35) * 2, 0, 1)) * w], skin = [0.50 * w, 0.485 * w, 0.42 * w];
    s.pos.push(x * k, (y - 1.9) * k + 0.615, z * k + 0.004); s.nor.push(n.getX(i), n.getY(i), n.getZ(i));
    s.col.push(...(tooth > 0.5 ? [0.44, 0.39, 0.28] : flesh.map((f, q) => mix(skin[q], f, inner)))); s.mask.push(mix(0.55, 0.2, inner), 0.045, m.getZ(i), 0);
  }
  const ix = g.index!; for (let i = 0; i < ix.count; i++) s.idx.push(base + ix.getX(i)); g.dispose();
}

function boardBox(s: SimpleAccum, hx: number, hy: number, hz: number, look: Look) {
  // slatted crate: frame and planks with real gaps
  const t = 0.018, w = 0.045;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) s.box(sx * hx - (sx > 0 ? w : 0), sx * hx + (sx < 0 ? w : 0), -hy, hy, sz * hz - (sz > 0 ? w : 0), sz * hz + (sz < 0 ? w : 0), look);
  const n = 4, gap = 0.012, ph = (2 * hy - gap * (n - 1)) / n;
  for (let i = 0; i < n; i++) {
    const a = -hy + i * (ph + gap), k = 0.88 + ((i * 7) % 5) * 0.06, c: Look = { ...look, color: [look.color[0] * k, look.color[1] * k, look.color[2] * k] };
    s.box(-hx, hx, a, a + ph, hz, hz + t, c); s.box(-hx, hx, a, a + ph, -hz - t, -hz, c);
    s.box(hx, hx + t, a, a + ph, -hz, hz, c); s.box(-hx - t, -hx, a, a + ph, -hz, hz, c);
  }
  for (let i = 0; i < 4; i++) { const pw = (2 * hz) / 4 - 0.01, a = -hz + (i * 2 * hz) / 4 + 0.005; s.box(-hx - t, hx + t, hy, hy + t, a, a + pw, look); s.box(-hx - t, hx + t, -hy - t, -hy, a, a + pw, look); }
  const d = Math.atan2(hy, hx), L = Math.hypot(hx, hy) * 2 - 0.1;
  for (const z of [hz + t, -hz - t - 0.014]) s.box(-L / 2, L / 2, -0.03, 0.03, 0, 0.014, look, new THREE.Matrix4().makeRotationZ(d).setPosition(0, 0, z));
}

function build(): PropDef[] {
  const D: PropDef[] = [];
  const add = (d: Omit<PropDef, 'r' | 'cap'> & { r?: number; cap?: number }) => { d.geo.computeBoundingSphere(); D.push({ ...d, r: d.r ?? d.geo.boundingSphere!.radius, cap: d.cap ?? 260 }); };

  /* seating */
  add({ name: 'chair', label: '木椅', mass: 4.5, rest: 0.43, sound: 'wood', cols: [{ k: 'box', h: [0.2, 0.225, 0.2], at: [0, -0.205, 0] }, { k: 'box', h: [0.2, 0.2, 0.014], at: [0, 0.23, -0.185] }], cap: 700, geo: make((s) => {
    const m = T(0, -0.43, 0), q = 0.012;
    for (const x of [-0.185, 0.185]) {
      s.box(x - q, x + q, 0.018, 0.44, 0.17, 0.194, GREEN, m); s.box(x - q, x + q, 0.018, 0.86, -0.2, -0.176, GREEN, m);
      s.box(x - q - 0.002, x + q + 0.002, 0, 0.018, 0.168, 0.196, BLACK, m); s.box(x - q - 0.002, x + q + 0.002, 0, 0.018, -0.202, -0.174, BLACK, m);
      s.box(x - q, x + q, 0.14, 0.158, -0.18, 0.18, GREEN, m); s.box(x - q, x + q, 0.415, 0.437, -0.18, 0.18, GREEN, m);
    }
    s.box(-0.185, 0.185, 0.415, 0.437, 0.17, 0.194, GREEN, m); s.box(-0.185, 0.185, 0.415, 0.437, -0.2, -0.176, GREEN, m);
    s.box(-0.185, 0.185, 0.14, 0.156, -0.196, -0.18, GREEN, m);
    // seat with rounded front bullnose and slatted plywood backrest
    s.box(-0.208, 0.208, 0.437, 0.459, -0.192, 0.208, WOOD, m);
    s.add(cyl(0.011, 0.011, 0.416, 12).rotateZ(Math.PI / 2), WOOD, T(0, 0.018, 0.208));
    s.box(-0.202, 0.202, 0.66, 0.745, -0.178, -0.162, WOOD, m); s.box(-0.202, 0.202, 0.775, 0.86, -0.178, -0.162, WOOD, m);
    for (const x of [-0.185, 0.185]) for (const y of [0.7, 0.82]) s.add(cyl(0.004, 0.004, 0.006, 8).rotateX(Math.PI / 2), STEEL, T(x, y - 0.43, -0.159));
  }) });
  add({ name: 'stool', label: '圆凳', mass: 3, rest: 0.24, sound: 'wood', cols: [{ k: 'cyl', r: 0.17, hh: 0.23, at: [0, -0.01, 0] }], geo: make((s) => {
    s.add(cyl(0.165, 0.165, 0.032, 28), { color: [0.12, 0.225, 0.2], rough: 0.35, f0: 0.05 }, T(0, 0.205, 0));
    for (let i = 0; i < 4; i++) { const a = (i / 4) * 6.283 + 0.785; s.rod(V(Math.cos(a) * 0.11, 0.19, Math.sin(a) * 0.11), V(Math.cos(a) * 0.16, -0.24, Math.sin(a) * 0.16), 0.012, STEEL, 8); }
    s.add(new THREE.TorusGeometry(0.137, 0.007, 6, 28).rotateX(Math.PI / 2), STEEL, T(0, -0.09, 0));
  }) });
  /* furniture */
  add({ name: 'desk', label: '课桌', mass: 16, rest: 0.4, sound: 'wood', cols: [{ k: 'box', h: [0.33, 0.055, 0.22], at: [0, 0.3, 0] }, { k: 'box', h: [0.02, 0.2, 0.2], at: [-0.29, -0.15, 0] }, { k: 'box', h: [0.02, 0.2, 0.2], at: [0.29, -0.15, 0] }], cap: 300, geo: make((s) => {
    s.box(-0.33, 0.33, 0.33, 0.355, -0.22, 0.22, WOOD); s.box(-0.3, 0.3, 0.25, 0.26, -0.2, 0.2, DARKWOOD); s.box(-0.3, 0.3, 0.25, 0.33, -0.2, -0.19, DARKWOOD); s.box(-0.3, -0.29, 0.25, 0.33, -0.2, 0.2, DARKWOOD); s.box(0.29, 0.3, 0.25, 0.33, -0.2, 0.2, DARKWOOD);
    for (const x of [-0.29, 0.29]) { for (const z of [-0.18, 0.18]) s.box(x - 0.014, x + 0.014, -0.4, 0.33, z - 0.014, z + 0.014, GREEN); s.box(x - 0.014, x + 0.014, -0.39, -0.365, -0.2, 0.2, GREEN); s.box(x - 0.01, x + 0.01, -0.1, -0.08, -0.18, 0.18, GREEN); }
  }) });
  add({ name: 'cabinet', label: '床头柜', mass: 13, rest: 0.27, sound: 'wood', cols: [{ k: 'box', h: [0.23, 0.27, 0.19] }], cap: 360, geo: make((s) => {
    s.box(-0.23, 0.23, -0.27, 0.27, -0.19, 0.185, WOOD); s.box(-0.245, 0.245, 0.255, 0.275, -0.2, 0.205, DARKWOOD);
    s.box(-0.215, 0.215, 0.09, 0.24, 0.185, 0.197, DARKWOOD); s.box(-0.215, 0.215, -0.25, 0.075, 0.185, 0.197, { ...WOOD, color: [0.25, 0.185, 0.115] });
    s.box(-0.04, 0.04, 0.16, 0.172, 0.197, 0.212, STEEL); s.box(0.17, 0.182, -0.1, 0, 0.197, 0.212, STEEL);
  }) });
  add({ name: 'locker', label: '铁皮柜', mass: 34, rest: 0.89, sound: 'metal', cols: [{ k: 'box', h: [0.22, 0.89, 0.225] }], cap: 200, geo: make((s) => {
    s.box(-0.22, 0.22, -0.89, 0.89, -0.225, 0.215, GREY); s.box(-0.205, 0.205, -0.8, -0.01, 0.215, 0.227, GREY); s.box(-0.205, 0.205, 0.01, 0.86, 0.215, 0.227, GREY);
    for (const y0 of [0.72, -0.13]) for (let i = 0; i < 5; i++) s.box(-0.1, 0.1, y0 - i * 0.026, y0 - i * 0.026 + 0.009, 0.227, 0.231, BLACK);
    for (const y of [0.4, -0.42]) { s.box(0.14, 0.165, y - 0.055, y + 0.055, 0.227, 0.245, STEEL); s.box(-0.09, 0.01, y + 0.02, y + 0.06, 0.227, 0.23, ENAMEL); }
  }) });
  add({ name: 'bed', label: '铁架床', mass: 30, rest: 0.4, sound: 'metal', cols: [{ k: 'box', h: [0.42, 0.045, 0.92], at: [0, -0.02, 0] }, { k: 'box', h: [0.42, 0.44, 0.02], at: [0, 0.04, -0.92] }, { k: 'box', h: [0.42, 0.34, 0.02], at: [0, -0.06, 0.92] }], cap: 260, geo: make((s) => {
    const L: Look = { color: [0.23, 0.27, 0.24], rough: 0.45, f0: 0.06, rust: 0.8 }, w = 0.4, l = 0.92, y0 = -0.4;
    for (const z of [-l, l]) { const h = z < 0 ? 0.88 : 0.68; for (const x of [-w, w]) s.rod(V(x, y0, z), V(x, y0 + h, z), 0.018, L, 10); s.rod(V(-w, y0 + h, z), V(w, y0 + h, z), 0.016, L, 10); s.rod(V(-w, y0 + 0.42, z), V(w, y0 + 0.42, z), 0.012, L, 8); for (let i = 1; i < 6; i++) s.rod(V(-w + (i * 2 * w) / 6, y0 + 0.42, z), V(-w + (i * 2 * w) / 6, y0 + h, z), 0.007, L, 6); }
    for (const x of [-w, w]) s.box(x - 0.014, x + 0.014, y0 + 0.34, y0 + 0.38, -l, l, L);
    for (let i = 0; i < 13; i++) s.box(-w, w, y0 + 0.355, y0 + 0.363, -l + 0.06 + i * 0.144, -l + 0.085 + i * 0.144, L);
    // thin striped mattress, sagging
    const m = new THREE.BoxGeometry(0.78, 0.075, 1.78, 10, 2, 18), p = m.attributes.position;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i); p.setY(i, p.getY(i) - 0.018 * Math.cos(x * 3) * Math.cos(z * 1.4) + 0.006 * Math.sin(z * 9 + x * 4)); }
    m.computeVertexNormals(); s.add(m, { color: [0.37, 0.38, 0.33], rough: 0.95 }, T(0, 0.012, 0));
    for (let i = 0; i < 5; i++) s.box(-0.33 + i * 0.165, -0.315 + i * 0.165, 0.03, 0.0535, -0.885, 0.885, { color: [0.11, 0.17, 0.2], rough: 0.95 });
    const pw = new THREE.SphereGeometry(1, 20, 12).scale(0.25, 0.055, 0.16); s.add(pw, { color: [0.48, 0.49, 0.43], rough: 0.95 }, T(0.02, 0.095, -0.7));
  }) });
  /* electronics */
  add({ name: 'tv', label: '老电视', mass: 15, rest: 0.22, sound: 'wood', cols: [{ k: 'box', h: [0.27, 0.215, 0.2], at: [0, 0, -0.03] }], cap: 120, geo: make((s) => {
    const k: Look = { color: [0.05, 0.048, 0.044], rough: 0.42, f0: 0.04 }, wd: Look = { color: [0.16, 0.10, 0.055], rough: 0.42, f0: 0.04 };
    s.box(-0.27, 0.27, -0.215, 0.215, -0.11, 0.17, wd); s.box(-0.19, 0.19, -0.18, 0.17, -0.235, -0.11, k); s.box(-0.25, 0.25, -0.195, 0.195, 0.17, 0.176, k);
    const sc = new THREE.SphereGeometry(0.62, 18, 14, Math.PI * 1.5 - 0.3, 0.6, Math.PI / 2 - 0.26, 0.52); sc.rotateY(Math.PI); s.add(sc, { color: [0.028, 0.036, 0.032], rough: 0.06, f0: 0.06 }, T(-0.05, 0, -0.418));
    for (const y of [0.11, 0.04]) s.add(cyl(0.021, 0.019, 0.022, 16).rotateX(Math.PI / 2), STEEL, T(0.205, y, 0.187));
    for (let i = 0; i < 7; i++) s.box(0.172, 0.238, -0.16 + i * 0.018, -0.152 + i * 0.018, 0.176, 0.179, BLACK);
    s.rod(V(-0.02, 0.215, -0.05), V(-0.27, 0.62, -0.12), 0.003, STEEL, 5); s.rod(V(0.02, 0.215, -0.05), V(0.23, 0.66, -0.12), 0.003, STEEL, 5);
  }) });
  add({ name: 'radio', label: '收音机', mass: 1.8, rest: 0.09, small: true, sound: 'wood', cols: [{ k: 'box', h: [0.15, 0.09, 0.05] }], geo: make((s) => {
    s.box(-0.15, 0.15, -0.09, 0.09, -0.05, 0.045, { color: [0.2, 0.04, 0.03], rough: 0.35, f0: 0.05 }); s.box(-0.135, 0.02, -0.075, 0.075, 0.045, 0.05, { color: [0.32, 0.29, 0.2], rough: 0.7 });
    for (let i = 0; i < 9; i++) s.box(-0.13, 0.015, -0.07 + i * 0.016, -0.064 + i * 0.016, 0.05, 0.053, BLACK); s.box(0.035, 0.135, 0.02, 0.07, 0.045, 0.05, ENAMEL);
    for (const x of [0.06, 0.11]) s.add(cyl(0.017, 0.015, 0.016, 14).rotateX(Math.PI / 2), STEEL, T(x, -0.035, 0.053)); s.rod(V(0.12, 0.09, -0.03), V(0.2, 0.42, -0.03), 0.0025, STEEL, 5);
  }) });
  /* storage */
  add({ name: 'crate', label: '木箱', mass: 11, rest: 0.268, sound: 'wood', cols: [{ k: 'box', h: [0.268, 0.268, 0.268] }], cap: 320, geo: make((s) => boardBox(s, 0.25, 0.25, 0.25, PINE)) });
  add({ name: 'carton', label: '纸箱', mass: 2.6, rest: 0.16, sound: 'paper', cols: [{ k: 'box', h: [0.21, 0.16, 0.17] }], cap: 420, geo: make((s) => {
    const c: Look = { color: [0.27, 0.195, 0.115], rough: 0.92 };
    s.box(-0.21, 0.21, -0.16, 0.155, -0.17, 0.17, c); s.box(-0.21, -0.004, 0.155, 0.16, -0.17, 0.17, { ...c, color: [0.29, 0.21, 0.125] }); s.box(0.004, 0.21, 0.155, 0.16, -0.17, 0.17, { ...c, color: [0.255, 0.185, 0.11] });
    s.box(-0.025, 0.025, 0.16, 0.1615, -0.171, 0.171, { color: [0.34, 0.29, 0.17], rough: 0.4 }); s.box(-0.025, 0.025, 0.08, 0.16, 0.17, 0.1712, { color: [0.34, 0.29, 0.17], rough: 0.4 }); s.box(-0.17, -0.06, -0.1, -0.02, 0.17, 0.1708, { color: [0.14, 0.1, 0.07], rough: 0.9 });
  }) });
  add({ name: 'suitcase', label: '旧皮箱', mass: 5, rest: 0.09, sound: 'soft', cols: [{ k: 'box', h: [0.3, 0.09, 0.2] }], geo: make((s) => {
    const c: Look = { color: [0.125, 0.07, 0.042], rough: 0.55, f0: 0.04 }; s.box(-0.3, 0.3, -0.09, 0.09, -0.2, 0.2, c); s.box(-0.303, 0.303, -0.006, 0.006, -0.203, 0.203, STEEL);
    for (const x of [-0.29, 0.25]) for (const z of [-0.202, 0.162]) s.box(x, x + 0.045, -0.092, 0.092, z, z + 0.04, { color: [0.07, 0.04, 0.025], rough: 0.5 });
    for (const x of [-0.17, 0.13]) s.box(x, x + 0.04, -0.02, 0.03, 0.2, 0.21, STEEL); s.wire([V(-0.07, 0, 0.2), V(-0.05, 0, 0.245), V(0.05, 0, 0.245), V(0.07, 0, 0.2)], 0.009, DARKWOOD, 16, 6);
  }) });
  add({ name: 'drum', label: '油桶', mass: 26, rest: 0.43, sound: 'metal', cols: [{ k: 'cyl', r: 0.292, hh: 0.43 }], cap: 80, geo: make((s) => {
    const c: Look = { color: [0.105, 0.15, 0.135], rough: 0.5, f0: 0.1, rust: 1 };
    const band: Look = { color: [0.32, 0.25, 0.10], rough: 0.6, f0: 0.06, rust: 0.85 };
    s.add(cyl(0.288, 0.288, 0.86, 36, true), c);
    s.add(cyl(0.290, 0.290, 0.26, 36, true), band);
    for (const y of [-0.42, 0.41]) s.add(cyl(0.283, 0.283, 0.012, 36), { ...c, color: [0.09, 0.115, 0.105] }, T(0, y, 0));
    for (const y of [-0.425, -0.145, 0.145, 0.425]) s.add(new THREE.TorusGeometry(0.290, 0.011, 8, 38).rotateX(Math.PI / 2), STEEL, T(0, y, 0));
    s.add(cyl(0.032, 0.032, 0.024, 14), STEEL, T(0.17, 0.422, 0)); s.add(cyl(0.026, 0.026, 0.03, 10), BLACK, T(0.17, 0.426, 0));
    s.add(cyl(0.016, 0.016, 0.02, 12), STEEL, T(-0.19, 0.42, 0));
  }) });
  /* household */
  add({ name: 'bucket', label: '铁桶', mass: 1.6, rest: 0.13, small: true, sound: 'tin', cols: [{ k: 'cyl', r: 0.135, hh: 0.13 }], geo: make((s) => {
    const g = cyl(0.1, 0.14, 0.26, 26, true), g2 = cyl(0.098, 0.137, 0.255, 26, true); g2.scale(1, 1, -1); const ix = g2.index!; for (let i = 0; i < ix.count; i += 3) { const a = ix.getX(i); ix.setX(i, ix.getX(i + 1)); ix.setX(i + 1, a); }
    const n = g2.attributes.normal; for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
    s.add(g, STEEL); for (let i = 0; i < ix.count; i += 3) { const a = ix.getX(i); ix.setX(i, ix.getX(i + 1)); ix.setX(i + 1, a); } s.add(g2, { ...STEEL, color: [0.1, 0.105, 0.1] });
    s.add(cyl(0.1, 0.1, 0.006, 24), STEEL, T(0, -0.125, 0)); s.add(new THREE.TorusGeometry(0.14, 0.006, 6, 28).rotateX(Math.PI / 2), STEEL, T(0, 0.13, 0)); s.wire([V(-0.14, 0.12, 0), V(-0.12, 0.2, 0.06), V(0, 0.235, 0.09), V(0.12, 0.2, 0.06), V(0.14, 0.12, 0)], 0.0035, STEEL, 20, 5);
  }) });
  add({ name: 'thermos', label: '暖水瓶', mass: 1.7, rest: 0.185, small: true, sound: 'glass', cols: [{ k: 'cyl', r: 0.075, hh: 0.185 }], geo: make((s) => {
    s.add(cyl(0.072, 0.072, 0.23, 26), RED, T(0, -0.06, 0)); s.add(cyl(0.075, 0.075, 0.018, 26), STEEL, T(0, -0.176, 0)); s.add(cyl(0.074, 0.05, 0.06, 26), STEEL, T(0, 0.085, 0)); s.add(cyl(0.05, 0.046, 0.05, 22), STEEL, T(0, 0.14, 0)); s.add(cyl(0.03, 0.026, 0.02, 16), WOOD, T(0, 0.175, 0));
    s.wire([V(0.07, 0.09, 0), V(0.125, 0.075, 0), V(0.128, -0.02, 0), V(0.07, -0.05, 0)], 0.007, STEEL, 18, 6); s.add(new THREE.CircleGeometry(0.03, 20), { color: [0.55, 0.42, 0.13], rough: 0.5 }, T(0, -0.05, 0.0725));
  }) });
  add({ name: 'basin', label: '搪瓷脸盆', mass: 0.9, rest: 0.055, small: true, sound: 'tin', cols: [{ k: 'cyl', r: 0.18, hh: 0.05 }], geo: make((s) => {
    const pts = [V(0.11, -0.05, 0), V(0.13, -0.045, 0), V(0.172, 0.035, 0), V(0.193, 0.05, 0), V(0.194, 0.054, 0), V(0.17, 0.041, 0), V(0.126, -0.038, 0), V(0.0, -0.042, 0)].map((p) => new THREE.Vector2(p.x, p.y));
    s.add(new THREE.LatheGeometry(pts, 34), { ...ENAMEL }); s.add(cyl(0.11, 0.11, 0.004, 24), ENAMEL, T(0, -0.05, 0)); s.add(new THREE.TorusGeometry(0.194, 0.004, 6, 34).rotateX(Math.PI / 2), { color: [0.03, 0.05, 0.14], rough: 0.3 }, T(0, 0.052, 0));
    for (let i = 0; i < 5; i++) { const a = (i / 5) * 6.283; s.add(new THREE.CircleGeometry(0.026, 14).rotateX(-Math.PI / 2), RED, T(Math.cos(a) * 0.036, -0.036, Math.sin(a) * 0.036)); }
  }) });
  add({ name: 'mug', label: '搪瓷缸', mass: 0.35, rest: 0.05, small: true, sound: 'tin', cols: [{ k: 'cyl', r: 0.045, hh: 0.05 }], geo: make((s) => {
    const pts = [[0, -0.05], [0.043, -0.05], [0.045, 0.05], [0.042, 0.05], [0.04, -0.044], [0, -0.044]].map((p) => new THREE.Vector2(p[0], p[1])); s.add(new THREE.LatheGeometry(pts, 24), ENAMEL);
    s.add(new THREE.TorusGeometry(0.0445, 0.0022, 5, 24).rotateX(Math.PI / 2), { color: [0.03, 0.05, 0.14], rough: 0.3 }, T(0, 0.05, 0)); s.wire([V(0.044, 0.03, 0), V(0.075, 0.022, 0), V(0.075, -0.02, 0), V(0.044, -0.03, 0)], 0.004, ENAMEL, 14, 6);
  }) });
  add({ name: 'bottle', label: '玻璃瓶', mass: 0.6, rest: 0.13, small: true, sound: 'glass', cols: [{ k: 'cyl', r: 0.034, hh: 0.125 }], geo: make((s) => {
    const pts = [[0, -0.128], [0.031, -0.128], [0.034, -0.12], [0.034, 0.01], [0.03, 0.045], [0.014, 0.08], [0.012, 0.118], [0.015, 0.12], [0.015, 0.128], [0, 0.128]].map((p) => new THREE.Vector2(p[0], p[1])); s.add(new THREE.LatheGeometry(pts, 20), { color: [0.018, 0.065, 0.035], rough: 0.06, f0: 0.06 }); s.add(cyl(0.0345, 0.0345, 0.06, 20, true), { color: [0.4, 0.37, 0.26], rough: 0.8 }, T(0, -0.05, 0));
  }) });
  add({ name: 'book', label: '旧书', mass: 0.7, rest: 0.022, small: true, sound: 'paper', cols: [{ k: 'box', h: [0.075, 0.022, 0.105] }], cap: 500, geo: make((s) => {
    s.box(-0.072, 0.075, -0.018, 0.018, -0.102, 0.102, { color: [0.44, 0.41, 0.31], rough: 0.95 }); const c: Look = { color: [0.15, 0.045, 0.04], rough: 0.7 }; s.box(-0.075, 0.077, 0.018, 0.022, -0.105, 0.105, c); s.box(-0.075, 0.077, -0.022, -0.018, -0.105, 0.105, c); s.box(-0.077, -0.072, -0.022, 0.022, -0.105, 0.105, c); s.box(-0.04, 0.045, 0.022, 0.0225, 0.03, 0.05, { color: [0.5, 0.4, 0.16], rough: 0.5 });
  }) });
  add({ name: 'ball', label: '皮球', mass: 0.45, rest: 0.115, small: true, sound: 'soft', cols: [{ k: 'ball', r: 0.115 }], geo: make((s) => {
    for (let i = 0; i < 8; i++) s.add(new THREE.SphereGeometry(0.115, 6, 20, (i / 8) * 6.2832, 0.7855), { color: i % 2 ? [0.55, 0.55, 0.48] : i % 4 ? [0.03, 0.10, 0.24] : [0.36, 0.03, 0.022], rough: 0.4, f0: 0.05 });
  }) });
  add({ name: 'extinguisher', label: '灭火器', mass: 7, rest: 0.26, small: true, sound: 'tin', cols: [{ k: 'cyl', r: 0.08, hh: 0.25 }], geo: make((s) => {
    s.add(cyl(0.078, 0.078, 0.4, 26), RED, T(0, -0.06, 0)); s.add(new THREE.SphereGeometry(0.078, 24, 10, 0, 6.2832, 0, Math.PI / 2).scale(1, 0.7, 1), RED, T(0, 0.14, 0)); s.add(cyl(0.02, 0.02, 0.06, 12), STEEL, T(0, 0.2, 0)); s.box(-0.012, 0.012, 0.215, 0.23, -0.05, 0.1, BLACK); s.box(-0.01, 0.01, 0.24, 0.25, -0.03, 0.1, BLACK);
    s.wire([V(0.02, 0.2, 0), V(0.1, 0.17, 0.02), V(0.115, 0, 0.03), V(0.09, -0.16, 0.03)], 0.009, BLACK, 24, 6); s.box(-0.05, 0.05, -0.1, 0.03, 0.0735, 0.0795, ENAMEL);
  }) });
  add({ name: 'plant', label: '枯盆栽', mass: 6, rest: 0.13, sound: 'glass', cols: [{ k: 'cyl', r: 0.13, hh: 0.125 }], geo: make((s) => {
    s.add(cyl(0.095, 0.135, 0.24, 24), { color: [0.24, 0.105, 0.06], rough: 0.85 }); s.add(new THREE.TorusGeometry(0.135, 0.012, 7, 26).rotateX(Math.PI / 2), { color: [0.26, 0.115, 0.066], rough: 0.85 }, T(0, 0.115, 0)); s.add(cyl(0.125, 0.125, 0.01, 22), { color: [0.05, 0.04, 0.03], rough: 1 }, T(0, 0.1, 0));
    const tw: Look = { color: [0.12, 0.09, 0.055], rough: 0.95 }; for (let i = 0; i < 7; i++) { const a = i * 2.4, h = 0.35 + ((i * 37) % 10) * 0.045, l = 0.1 + ((i * 13) % 7) * 0.025; s.wire([V(Math.cos(a) * 0.03, 0.1, Math.sin(a) * 0.03), V(Math.cos(a) * l * 0.4, 0.1 + h * 0.5, Math.sin(a) * l * 0.4), V(Math.cos(a + 0.5) * l, 0.1 + h, Math.sin(a + 0.5) * l), V(Math.cos(a + 0.9) * l * 1.6, 0.05 + h, Math.sin(a + 0.9) * l * 1.6)], 0.004, tw, 14, 5); }
  }) });
  const dummy = (s: SimpleAccum, ear = false) => {
    const c: Look = { color: [0.50, 0.485, 0.42], rough: 0.55, f0: 0.04 }, e = (x: number, y: number, z: number, a: number, b: number, d: number, n = 24) => s.add(new THREE.SphereGeometry(1, n, Math.round(n * 0.7)).scale(a, b, d), c, T(x, y, z));
    if (ear) earHead(s); else e(0, 0.77, 0.01, 0.078, 0.108, 0.092); s.add(cyl(0.042, 0.036, 0.13, 18), c, T(0, 0.63, 0)); e(0, 0.42, 0, 0.165, 0.2, 0.105, 28); e(0, 0.17, 0, 0.125, 0.18, 0.09, 26); e(0, -0.03, 0, 0.158, 0.13, 0.11, 26);
    for (const q of [-1, 1]) { e(q * 0.165, 0.51, 0, 0.055, 0.062, 0.055, 18); s.add(cyl(0.032, 0.04, 0.27, 14), c, T(q * 0.19, 0.36, 0)); s.add(cyl(0.024, 0.031, 0.25, 14), c, T(q * 0.198, 0.1, 0.01)); e(q * 0.2, -0.06, 0.015, 0.02, 0.058, 0.032, 12); s.add(cyl(0.052, 0.078, 0.38, 16), c, T(q * 0.08, -0.26, 0)); s.add(cyl(0.034, 0.05, 0.36, 16), c, T(q * 0.08, -0.62, 0)); }
    s.add(cyl(0.2, 0.19, 0.022, 30), BLACK, T(0, -0.849, 0)); s.rod(V(0, -0.84, -0.03), V(0, -0.35, -0.03), 0.012, STEEL, 8);
  };
  add({ name: 'mannequin', label: '人台', mass: 9, rest: 0.86, sound: 'soft', cols: [{ k: 'box', h: [0.17, 0.42, 0.11], at: [0, 0.34, 0] }, { k: 'cyl', r: 0.17, hh: 0.42, at: [0, -0.44, 0] }], cap: 120, geo: make((s) => dummy(s)) });
  add({ name: 'earman', label: '人台', mass: 9, rest: 0.86, sound: 'soft', cols: [{ k: 'box', h: [0.17, 0.42, 0.11], at: [0, 0.34, 0] }, { k: 'cyl', r: 0.17, hh: 0.42, at: [0, -0.44, 0] }], cap: 4, geo: make((s) => dummy(s, true)) });
  add({ name: 'tire', label: '旧轮胎', mass: 9, rest: 0.09, sound: 'soft', cols: [{ k: 'cyl', r: 0.31, hh: 0.09 }], cap: 60, geo: make((s) => {
    const rubber: Look = { color: [0.028, 0.029, 0.027], rough: 0.86, f0: 0.04 };
    const side: Look = { color: [0.036, 0.035, 0.032], rough: 0.88, f0: 0.035 };
    const tread: Look = { color: [0.019, 0.020, 0.019], rough: 0.92, f0: 0.03 };
    // profiled radial tire carcass via LatheGeometry (bead lip -> bulged sidewall -> shoulder -> flat crown with 3 rain grooves)
    const prof: [number, number][] = [
      [0.168, -0.068], [0.164, -0.062], [0.176, -0.058], [0.184, -0.068],
      [0.215, -0.082], [0.252, -0.092], [0.278, -0.090], [0.296, -0.080], [0.306, -0.065],
      [0.309, -0.046], [0.309, -0.030], [0.297, -0.027], [0.297, -0.019], [0.311, -0.016],
      [0.311, -0.004], [0.297, -0.002], [0.297, 0.002], [0.311, 0.004],
      [0.311, 0.016], [0.297, 0.019], [0.297, 0.027], [0.309, 0.030], [0.309, 0.046],
      [0.306, 0.065], [0.296, 0.080], [0.278, 0.090], [0.252, 0.092], [0.215, 0.082],
      [0.184, 0.068], [0.176, 0.058], [0.164, 0.062], [0.168, 0.068],
      [0.168, 0.060], [0.178, 0.048], [0.228, 0.062], [0.272, 0.056],
      [0.276, 0.0], [0.272, -0.056], [0.228, -0.062], [0.178, -0.048], [0.168, -0.060], [0.168, -0.068],
    ];
    s.add(new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 48), rubber);
    // raised rim protector ridge & dusty sidewall wear band on both sides
    for (const q of [-1, 1]) {
      s.add(new THREE.TorusGeometry(0.188, 0.006, 8, 40).rotateX(Math.PI / 2), side, T(0, q * 0.070, 0));
      s.add(new THREE.TorusGeometry(0.242, 0.0035, 6, 44).rotateX(Math.PI / 2), side, T(0, q * 0.091, 0));
    }
    // angled herringbone shoulder lugs and center tread blocks
    const N = 34;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2, m = new THREE.Matrix4().makeRotationY(a);
      for (const q of [-1, 1]) {
        const lm = m.clone().multiply(new THREE.Matrix4().makeTranslation(0, q * 0.053, 0.304).multiply(new THREE.Matrix4().makeRotationY(q * 0.32)));
        s.box(-0.017, 0.017, -0.016, 0.016, -0.003, 0.008, tread, lm);
        const cm = m.clone().multiply(new THREE.Matrix4().makeTranslation(0, q * 0.022, 0.307).multiply(new THREE.Matrix4().makeRotationY(-q * 0.24)));
        s.box(-0.014, 0.014, -0.009, 0.009, -0.002, 0.006, tread, cm);
      }
      // alternating slight sidewall buttress ribs
      if (i % 2 === 0) for (const q of [-1, 1]) {
        const bm = m.clone().multiply(new THREE.Matrix4().makeTranslation(0, q * 0.080, 0.289).multiply(new THREE.Matrix4().makeRotationX(q * 0.72)));
        s.box(-0.010, 0.010, -0.010, 0.010, -0.003, 0.004, side, bm);
      }
    }
  }) });
  add({ name: 'cone', label: '路锥', mass: 2.4, rest: 0.2, sound: 'soft', cols: [{ k: 'cyl', r: 0.11, hh: 0.22 }], cap: 60, geo: make((s) => {
    const o: Look = { color: [0.42, 0.085, 0.018], rough: 0.55, f0: 0.04 };
    s.box(-0.165, 0.165, -0.2, -0.178, -0.165, 0.165, { color: [0.04, 0.04, 0.04], rough: 0.85 });
    s.box(-0.145, 0.145, -0.178, -0.168, -0.145, 0.145, o);
    s.add(cyl(0.116, 0.026, 0.45, 30), o, T(0, 0.055, 0));
    s.add(new THREE.TorusGeometry(0.026, 0.005, 8, 20).rotateX(Math.PI / 2), o, T(0, 0.278, 0));
    // dual reflective collars
    s.add(cyl(0.088, 0.072, 0.078, 30), ENAMEL, T(0, 0.01, 0));
    s.add(cyl(0.064, 0.052, 0.056, 30), ENAMEL, T(0, 0.135, 0));
  }) });
  /* story */
  for (const [name, label, c] of [['balloonR', '红气球', [0.46, 0.018, 0.014]], ['balloonY', '黄气球', [0.62, 0.40, 0.012]], ['balloonB', '蓝气球', [0.016, 0.060, 0.46]]] as const)
    add({ name, label, mass: 0.12, rest: 1.42, small: true, sound: 'soft', float: true, r: 0.26, cols: [{ k: 'ball', r: 0.21 }], cap: 8, geo: make((s) => {
      s.add(new THREE.SphereGeometry(0.215, 34, 24).scale(0.92, 1.12, 0.92), { color: [c[0], c[1], c[2]], rough: 0.2, f0: 0.05 }); s.add(new THREE.ConeGeometry(0.022, 0.036, 12), { color: [c[0] * 0.8, c[1] * 0.8, c[2] * 0.8], rough: 0.3 }, T(0, -0.25, 0)); s.wire([V(0, -0.265, 0), V(0.02, -0.62, 0.01), V(-0.015, -1.0, 0.015), V(0.03, -1.4, 0)], 0.0018, { color: [0.5, 0.5, 0.45], rough: 0.8 }, 30, 4);
    }) });
  add({ name: 'buzzer', label: '蜂鸣报警器', mass: 0.35, rest: 0.026, small: true, sound: 'tick', cols: [{ k: 'box', h: [0.058, 0.025, 0.038] }], cap: 90, geo: make((s) => {
    const y: Look = { color: [0.50, 0.33, 0.02], rough: 0.42, f0: 0.05, rust: 0.15 }; s.box(-0.058, 0.058, -0.025, 0.02, -0.038, 0.038, y); s.box(-0.052, 0.052, 0.02, 0.0235, -0.032, 0.032, y); s.add(cyl(0.021, 0.021, 0.003, 22), BLACK, T(-0.022, 0.0245, 0)); for (let i = 0; i < 5; i++) s.box(-0.04, -0.004, 0.0258, 0.0268, -0.0135 + i * 0.006, -0.011 + i * 0.006, STEEL);
    s.add(cyl(0.013, 0.011, 0.01, 18), { color: [0.42, 0.02, 0.015], rough: 0.3 }, T(0.03, 0.028, 0.008)); s.add(new THREE.SphereGeometry(0.0055, 10, 8), { color: [1, 0.09, 0.04], rough: -9 }, T(0.03, 0.026, -0.02)); s.wire([V(-0.058, 0, -0.03), V(-0.085, 0.004, -0.01), V(-0.085, 0.004, 0.012), V(-0.058, 0, 0.03)], 0.0018, STEEL, 14, 5);
  }) });
  // what is left of a door
  { const DOORC: Look = { color: [0.19, 0.245, 0.205], rough: 0.5, f0: 0.04 }, RAW: Look = { color: [0.34, 0.25, 0.15], rough: 0.9 };
    const slab = (pts: [number, number][]) => make((s) => { const sh = new THREE.Shape(pts.map((p) => new THREE.Vector2(p[0], p[1]))), g = new THREE.ExtrudeGeometry(sh, { depth: 0.034, bevelEnabled: false }).translate(0, 0, -0.017); s.add(g.clone(), DOORC); s.add(g.scale(1.012, 1.006, 0.55), RAW); });
    add({ name: 'shardA', label: '碎门板', mass: 5, rest: 0.03, small: true, sound: 'wood', cols: [{ k: 'box', h: [0.17, 0.33, 0.018] }], cap: 24, geo: slab([[-0.2, -0.38], [0.05, -0.33], [0.19, -0.4], [0.16, 0.05], [0.21, 0.31], [0.08, 0.26], [0.02, 0.4], [-0.12, 0.3], [-0.19, 0.36]]) });
    add({ name: 'shardB', label: '碎门板', mass: 1.4, rest: 0.03, small: true, sound: 'wood', cols: [{ k: 'box', h: [0.05, 0.36, 0.018] }], cap: 40, geo: slab([[-0.05, -0.42], [0.03, -0.3], [0.06, -0.05], [0.045, 0.22], [0.0, 0.44], [-0.03, 0.2], [-0.06, 0.02]]) });
    add({ name: 'shardC', label: '碎门板', mass: 0.8, rest: 0.03, small: true, sound: 'wood', cols: [{ k: 'box', h: [0.11, 0.1, 0.018] }], cap: 40, geo: slab([[-0.14, -0.08], [0.02, -0.13], [0.13, -0.05], [0.09, 0.1], [-0.02, 0.06], [-0.1, 0.13]]) }); }
  add({ name: 'fuse', label: '保险丝', mass: 0.6, rest: 0.03, small: true, sound: 'tick', cols: [{ k: 'cyl', r: 0.03, hh: 0.1, axis: 'z' }], cap: 6, geo: make((s) => {
    s.add(cyl(0.024, 0.024, 0.13, 20).rotateX(Math.PI / 2), { color: [1, 0.6, 0.2], rough: -5 }); for (const z of [-0.08, 0.08]) { s.add(cyl(0.03, 0.03, 0.042, 20).rotateX(Math.PI / 2), { color: [0.5, 0.36, 0.13], rough: 0.25, f0: 0.5 }, T(0, 0, z)); s.box(-0.004, 0.004, -0.013, 0.013, z > 0 ? 0.1 : -0.128, z > 0 ? 0.128 : -0.1, { color: [0.5, 0.36, 0.13], rough: 0.25, f0: 0.5 }); }
  }) });
  return D;
}
export const PROPS: PropDef[] = build();
export const PROP: Record<string, number> = Object.fromEntries(PROPS.map((p, i) => [p.name, i]));
