import * as THREE from 'three';
import { BAYS, OVER, PLACES, ROOF_Y, hash, overKey } from '../world/layout';
import type { Solid } from '../world/modules';
import { PROPS } from '../world/propdefs';
import { SimpleAccum, type Look } from '../world/sculpt';
import type { Color } from './plan';
import type { Prop, Props } from './props';

/**
 * The paper for people who took the shortcut.  Three treadles on the roof, each asks for a thing in a riddle.
 * While the right thing lies on a treadle, a digit seven storeys high appears in the windows: on the front,
 * on the back, or on the other building.  It can only be read from out in the air.
 */
const RIDDLES: { is: string[]; text: string[] }[] = [
  { is: ['thermos'], text: ['外面凉，里面烫。', '肚子里有一面镜子，谁也没照过。'] },
  { is: ['chair'], text: ['四条腿，一辈子没走过一步。', '它的背从来不弯，只为别人撑着。'] },
  { is: ['tv'], text: ['从前每天晚上，一家人都看着它。', '它瞎了以后，也没有人看它了。'] },
  { is: ['mannequin', 'earman'], text: ['穿过很多人的衣服，', '没有一件是自己的。'] },
  { is: ['extinguisher'], text: ['红衣服，细脖子。', '它盼着出事，出了事才轮得到它。'] },
  { is: ['ball'], text: ['越是打它，它跳得越高。', '一肚子气，从来不说。'] },
  { is: ['tire'], text: ['走过最远的路，自己哪儿也没去过。', '现在躺着，中间是空的。'] },
  { is: ['plant'], text: ['这栋楼里，只有它真的活过。', '现在也没有了。'] },
  { is: ['suitcase'], text: ['它跟着人走过很多站。', '最后一次，那个人没有带上它。'] },
  { is: ['radio'], text: ['没有嘴，说过一屋子的话。', '你关了灯，它还在小声讲。'] },
  { is: ['cone'], text: ['站在危险前面，戴着尖帽子。', '其实它什么也拦不住。'] },
];
const FONT: Record<number, string> = {
  1: '0010001100001000010000100001000111', 2: '01110100010000100010001000100011111', 3: '11110000010000101110000010000111110', 4: '00010001100101010010111110001000010', 5: '11111100001111000001000011000101110',
  6: '00110010001000011110100011000101110', 7: '11111000010001000100010000100001000', 8: '01110100011000101110100011000101110', 9: '01110100011000101111000010001001100',
};
FONT[1] = '00100011000010000100001000010001110';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const STEEL: Look = { color: [0.20, 0.21, 0.2], rough: 0.42, f0: 0.3, rust: 0.6 };
const TREAD: Look = { color: [0.13, 0.135, 0.13], rough: 0.5, f0: 0.2, rust: 0.45 };
const PAINT: Record<Color, Look> = { 1: { color: [0.42, 0.03, 0.02], rough: 0.5 }, 2: { color: [0.55, 0.36, 0.02], rough: 0.5 }, 3: { color: [0.03, 0.10, 0.46], rough: 0.5 } };
const GLOW: Record<Color, [number, number, number]> = { 1: [9, 0.5, 0.3], 2: [8, 5, 0.3], 3: [0.4, 1.4, 10] };
const S = 0.66; // half size of a treadle

type Site = { bays: number[]; row: number; at: 'front' | 'back' | 'twin' };
/** stretches of seven rooms without a pier in between, far enough from the platform */
function sites(): Site[] {
  const run = (from: number) => { for (let i = from; i < BAYS.length - 7; i++) { let ok = true; for (let k = 0; k < 7; k++) if (BAYS[i + k].kind !== 'cell') ok = false; if (ok) return Array.from({ length: 7 }, (_, k) => i + k); } return []; };
  const find = (x: number) => run(BAYS.findIndex((b) => b.x0 >= x));
  return [{ bays: find(70), row: 4, at: 'front' }, { bays: find(14), row: 3, at: 'back' }, { bays: find(14), row: 4, at: 'twin' }];
}

export interface Treadle { color: Color; p: THREE.Vector3; riddle: (typeof RIDDLES)[number]; digit: number; site: Site; on: boolean; lamp: THREE.ShaderMaterial; group: THREE.Group; blame: Prop | null; sour: number }

export class Exam {
  group = new THREE.Group();
  treadles: Treadle[] = [];
  solids: Solid[] = [];
  active = false; private t = 0; private look = 0;
  /** windows have to be redrawn */
  onLights: () => void = () => {};
  onTwin: (bay: number, row: number, light: number | null) => void = () => {};
  onSolved: (t: Treadle, on: boolean) => void = () => {};
  onWrong: (t: Treadle) => void = () => {};
  private drop: (() => void)[] = [];

  constructor(private props: Props, private mesh: (s: SimpleAccum, p: THREE.Vector3, parent: THREE.Object3D) => THREE.ShaderMaterial) {}

  begin(rand: () => number, dockX: number): number[] {
    this.end(); this.active = true;
    const pick = <T,>(a: T[]) => a.splice(Math.floor(rand() * a.length), 1)[0], rs = [...RIDDLES], ss = sites(), ds = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    // free roof next to the landing stage
    const free = BAYS.filter((b) => b.kind === 'cell' && hash(b.id, 900) >= 0.45 && b.id !== PLACES.core + 1 && Math.abs(b.ox + 0.65 - dockX) > 4.4).sort((a, b) => Math.abs(a.ox - dockX) - Math.abs(b.ox - dockX)).slice(0, 3).sort((a, b) => a.ox - b.ox);
    ([1, 2, 3] as Color[]).forEach((color, i) => {
      const p = V(free[i].ox + 0.65, ROOF_Y, -4.6), g = new THREE.Group(); this.group.add(g);
      const s = new SimpleAccum(); s.box(-S, S, 0, 0.06, -S, S, STEEL); s.box(-S + 0.05, S - 0.05, 0.06, 0.085, -S + 0.05, S - 0.05, TREAD); for (let k = 0; k < 8; k++) s.box(-S + 0.09, S - 0.09, 0.085, 0.09, -0.52 + k * 0.145, -0.49 + k * 0.145, STEEL);
      for (const [x0, x1, z0, z1] of [[-S, S, -S, -S + 0.05], [-S, S, S - 0.05, S], [-S, -S + 0.05, -S, S], [S - 0.05, S, -S, S]]) s.box(x0, x1, 0.06, 0.092, z0, z1, PAINT[color]);
      s.rod(V(S + 0.12, 0, -S), V(S + 0.12, 1.5, -S), 0.022, STEEL, 10); s.box(S - 0.06, S + 0.3, 0.98, 1.3, -S + 0.02, -S + 0.035, PAINT[color]); s.box(S - 0.02, S + 0.26, 1.02, 1.26, -S + 0.035, -S + 0.038, { color: [0.52, 0.42, 0.2], rough: 0.95 });
      for (let k = 0; k < 4; k++) s.box(S + 0.01, S + 0.15 + (k % 2) * 0.07, 1.2 - k * 0.045, 1.205 - k * 0.045, -S + 0.038, -S + 0.039, { color: [0.06, 0.05, 0.05], rough: 0.9 });
      this.mesh(s, p, g); const l = new SimpleAccum(); l.add(new THREE.SphereGeometry(0.07, 18, 12), { color: [1, 1, 1], rough: 0.3 }); const lamp = this.mesh(l, V(p.x + S + 0.12, ROOF_Y + 1.56, p.z - S), g);
      const box: Solid = { min: [p.x - S, ROOF_Y, p.z - S], max: [p.x + S, ROOF_Y + 0.088, p.z + S] }; this.solids.push(box); this.drop.push(this.props.addStatic([box]));
      this.treadles.push({ color, p, riddle: pick(rs), digit: pick(ds), site: pick(ss), on: false, lamp, group: g, blame: null, sour: 0 });
    });
    return this.treadles.map((t) => t.digit);
  }
  end() {
    this.active = false; for (const f of this.drop) f(); this.drop = []; this.solids = [];
    for (const t of this.treadles) { if (t.on) this.write(t, false); this.group.remove(t.group); } this.treadles = [];
    if (OVER.size) { OVER.clear(); this.onLights(); }
  }
  signOf(t: Treadle) { return V(t.p.x + S + 0.12, ROOF_Y + 1.14, t.p.z - S + 0.04); }

  /** five windows wide, seven high, with a dark margin; mirrored where one looks from the other side */
  private write(t: Treadle, on: boolean) {
    const { bays, row, at } = t.site, f = FONT[t.digit];
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 5; c++) {
      const bay = bays[at === 'front' ? c + 1 : 5 - c], y = row + 6 - r, lit = r >= 0 && r < 7 && c >= 0 && c < 5 && f[r * 5 + c] === '1', v = on ? (lit ? 10 * t.color + 1.15 : 0.0) : null;
      if (at === 'twin') { this.onTwin(bay, y, v); continue; }
      const k = overKey(bay, y, at === 'front' ? 0 : 1); if (v === null) OVER.delete(k); else OVER.set(k, v);
    }
    if (at !== 'twin') this.onLights();
  }

  update(dt: number) {
    if (!this.active) return; this.t += dt; this.look -= dt; const now = this.look <= 0; if (now) this.look = 0.2;
    for (const t of this.treadles) {
      let right = t.on, wrong: Prop | null = t.blame;
      if (now) { right = false; wrong = null; for (const p of this.props.list) {
        if (p.gone || p.held || Math.abs(p.p.x - t.p.x) > S || Math.abs(p.p.z - t.p.z) > S || p.p.y < ROOF_Y || p.p.y > ROOF_Y + 1.5) continue;
        const v = p.body?.linvel(); if (v && v.x * v.x + v.y * v.y + v.z * v.z > 0.4) continue;
        if (t.riddle.is.includes(PROPS[p.type].name)) right = true; else if (PROPS[p.type].mass > 0.3) wrong = p;
      } }
      if (right !== t.on) { t.on = right; this.write(t, right); this.onSolved(t, right); }
      if (!right && wrong && wrong !== t.blame) { t.blame = wrong; t.sour = 1.4; this.onWrong(t); } if (!wrong) t.blame = null; t.sour = Math.max(0, t.sour - dt);
      const g = GLOW[t.color], k = t.on ? 1 : t.sour > 0 ? 0 : 0.10 + 0.08 * Math.sin(this.t * 1.7 + t.color); t.lamp.uniforms.uEmissive.value.set(g[0] * k + (t.sour > 0 && Math.sin(t.sour * 26) > 0 ? 6 : 0), g[1] * k, g[2] * k);
    }
  }
}
