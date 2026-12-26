import * as THREE from 'three';
import { BAYS, ENTRY_BAY, PLACES, ROOF_Y, TWIN_Z, moduleFor, overKey, roomLabel, rowAt, rowY } from '../world/layout';
import { CORR_Z1, MOD, ROOM_Z, type Solid } from '../world/modules';
import { probe } from '../world/probe';
import { PROPS } from '../world/propdefs';
import { SimpleAccum, type Look } from '../world/sculpt';
import { rayBox, type Door, type Doors } from './doors';
import { Exam } from './exam';
import { COLOR_NAME, RUN, makePlan, type Color, type Diff, type Plan } from './plan';
import { GunModel, type GravGun } from './gravgun';
import type { Monster } from './monster';
import { Props, type Prop } from './props';

export type Mode = 'story' | 'free';
/** `coords` are drawn big, each in its own ink */
export interface Note { title: string; body: string[]; coords?: { x: number; y: number; color: Color }[]; tail?: string[] }

export interface StoryHooks {
  sound(k: 'pickup' | 'paper' | 'fuse' | 'power' | 'gate' | 'digit' | 'wrong' | 'right' | 'siren' | 'cabin' | 'locked' | 'kick' | 'smash' | 'ping' | 'pop', at?: THREE.Vector3): void;
  message(t: string, long?: boolean): void;
  note(n: Note): void;
  keypad(): void;
  buzzer(): void;
  /** boot against a door; `last` = it gives way */
  kicked(d: Door, last: boolean): void;
  /** windows changed */
  relight(): void;
  twin(bay: number, row: number, light: number | null): void;
  wrongCode(at: THREE.Vector3): void;
  /** picking up the gun has to be confirmed in a story run */
  confirmGun(): void;
  /** the player stepped into the gondola */
  departed(): void;
  shove(at: THREE.Vector3): void;
  changed(): void;
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const STEEL: Look = { color: [0.20, 0.21, 0.2], rough: 0.42, f0: 0.3, rust: 0.6 };
const CASE: Look = { color: [0.16, 0.2, 0.175], rough: 0.45, f0: 0.06, rust: 0.55 };
const DARK: Look = { color: [0.028, 0.03, 0.029], rough: 0.5, f0: 0.04 };
const PAPER: Look = { color: [0.50, 0.385, 0.165], rough: 0.95 };
const INK: Look = { color: [0.05, 0.05, 0.06], rough: 0.95 };
const PAINTS: Record<Color, Look> = { 1: { color: [0.36, 0.030, 0.022], rough: 0.8 }, 2: { color: [0.56, 0.36, 0.015], rough: 0.8 }, 3: { color: [0.022, 0.085, 0.42], rough: 0.8 } };
const CREAM: Look = { color: [0.52, 0.47, 0.34], rough: 0.4, f0: 0.05, rust: 0.25 };
const CABRED: Look = { color: [0.34, 0.05, 0.035], rough: 0.35, f0: 0.05, rust: 0.35 };

const core = BAYS[PLACES.core], CX = core.x0;
const PANEL = V(CX + 2.35, rowY(0) + 1.3, CORR_Z1 + 0.07);
const DOCK_X = CX + 10.4, DOCK_Y = ROOF_Y + 1.14, DOCK_Z = 1.06;
const CONSOLE = V(CX + 8.6, ROOF_Y, -2.7);
const CRATE = V(-2.5, 0, 30.0);
/** painted beside the window: whoever comes through the door looks straight at it, nobody can read it from outside */
const DIGIT = (b: { bay: number; row: number }) => V(BAYS[b.bay].ox + 1.73, rowY(b.row) + 1.35, -0.4035);
const BALLOON = ['', 'balloonR', 'balloonY', 'balloonB'];
const W = 1.05, D = 0.95, H = 2.1; // cabin half width, half depth, height

export class Story {
  group = new THREE.Group();
  mode: Mode = 'free';
  gunTaken = false; fuses = 0; installed = 0;
  diff: Diff = 'normal'; plan: Plan | null = null; exam: Exam; openFront = false; private wait = 40; private lineT = 0; private pingT = 0;
  /** the boot is on its way */
  kick: { d: Door; t: number; hit: boolean } | null = null;
  called = false; timer = 0; arrived = false; leaving = 0; elapsed = 0;
  power = 1; gateOpen = 0; private gateTarget = 0;
  solids: Solid[] = [];
  /** `at` is where the hand goes */
  focus: { label: string; act: () => void; at: () => THREE.Vector3; foot?: boolean } | null = null;
  readonly dockPoint = V(DOCK_X, DOCK_Y, DOCK_Z);
  private shoveT = 0;
  notes: Note[] = [];
  checkpoint = { p: V(0, 0, 26), yaw: 0, start: true };
  cabin = new THREE.Group(); cabinDelta = new THREE.Vector3();
  private items: { p: THREE.Vector3; r: number; label: () => string | null; act: () => void }[] = [];
  private lit: { m: THREE.ShaderMaterial; p: THREE.Vector3 }[] = [];
  private panelStates: THREE.Mesh[] = []; private gate!: THREE.Mesh; private gateLamp!: THREE.ShaderMaterial; private gateLampMesh!: THREE.Mesh; private gunLying: GunModel; private digits: THREE.Mesh[] = []; private digitMats: THREE.ShaderMaterial[] = [];
  private papers: { o: THREE.Object3D; note: () => Note | null }[] = []; private crate!: THREE.Object3D; private consoleLamp!: THREE.ShaderMaterial; private dropGate: (() => void) | null = null; private cabinSolid: (() => void) | null = null; private pads: (() => void)[] = [];
  private light = new Float32Array(12); private T = 0; private sirenT = 0;

  constructor(private props: Props, private doors: Doors, private gun: GravGun, private uniforms: Record<string, THREE.IUniform>, private monster: () => Monster | null, private hooks: StoryHooks) {
    this.gunLying = new GunModel(props, false);
    this.exam = new Exam(props, (s, p, parent) => { const o = this.mesh(s, p); parent.add(o); return o.material; });
    this.exam.onLights = () => this.hooks.relight(); this.exam.onTwin = (b, r2, l) => this.hooks.twin(b, r2, l);
    this.exam.onSolved = (t, on) => { this.hooks.sound(on ? 'right' : 'locked', t.p); if (on) this.hooks.message({ front: '楼的正面，有一片窗户换了颜色。', back: '楼的背后亮了。', twin: '对面那栋楼回答了你。' }[t.site.at], true); };
    this.exam.onWrong = (t) => this.hooks.sound('wrong', t.p);
    this.group.add(this.exam.group);
    this.build();
  }

  private mesh(s: SimpleAccum, p: THREE.Vector3, defines: Record<string, string> = {}): THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> {
    const m = this.props.looseMaterial(defines), o = new THREE.Mesh(s.build(), m);
    o.position.copy(p); o.frustumCulled = false; this.group.add(o);
    probe(p.x, p.y, p.z, this.light); Props.lightUniforms(m, this.light); this.lit.push({ m, p: p.clone() });
    return o;
  }

  /* ---------------------------------------------------------------- set pieces */
  private build() {
    // industrial distribution board, one mesh per fill state (properly hinged door + busbars + clips + wiring)
    for (let n = 0; n <= 3; n++) {
      const s = new SimpleAccum();
      const GASKET: Look = { color: [0.025, 0.028, 0.026], rough: 0.88, f0: 0.02, rust: 0 };
      const BRASS: Look = { color: [0.52, 0.37, 0.14], rough: 0.28, f0: 0.55, rust: 0.15 };
      const COPPER: Look = { color: [0.56, 0.26, 0.13], rough: 0.3, f0: 0.6, rust: 0.18 };
      const CERAMIC: Look = { color: [0.34, 0.31, 0.25], rough: 0.52, f0: 0.04, rust: 0 };
      const PAPER: Look = { color: [0.46, 0.44, 0.36], rough: 0.85, f0: 0.02, rust: 0 };
      const WIRE_C: Look[] = [
        { color: [0.48, 0.10, 0.08], rough: 0.55, f0: 0.04, rust: 0 },
        { color: [0.48, 0.38, 0.10], rough: 0.55, f0: 0.04, rust: 0 },
        { color: [0.10, 0.22, 0.42], rough: 0.55, f0: 0.04, rust: 0 },
      ];
      // main sheet-metal cabinet shell & recessed backplate
      s.box(-0.30, 0.30, -0.42, 0.42, -0.06, 0.048, CASE);
      s.box(-0.265, 0.265, -0.385, 0.385, 0.048, 0.054, DARK);
      // flanged front lip frame (outer painted rim + inner dark rubber gasket)
      for (const [a, b, c, d] of [[-0.30, 0.30, 0.38, 0.42], [-0.30, 0.30, -0.42, -0.38], [-0.30, -0.26, -0.38, 0.38], [0.26, 0.30, -0.38, 0.38]]) {
        s.box(a, b, c, d, 0.048, 0.088, CASE);
      }
      for (const [a, b, c, d] of [[-0.264, 0.264, 0.372, 0.382], [-0.264, 0.264, -0.382, -0.372], [-0.264, -0.254, -0.372, 0.372], [0.254, 0.264, -0.372, 0.372]]) {
        s.box(a, b, c, d, 0.082, 0.092, GASKET);
      }
      // 4 wall-mounting lugs & hex anchor bolts
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        s.box(sx > 0 ? 0.30 : -0.335, sx > 0 ? 0.335 : -0.30, sy * 0.34 - 0.032, sy * 0.34 + 0.032, -0.06, -0.04, STEEL);
        s.add(new THREE.CylinderGeometry(0.011, 0.011, 0.014, 6), STEEL, new THREE.Matrix4().makeRotationX(Math.PI / 2).setPosition(sx * 0.318, sy * 0.34, -0.034));
      }
      // strike plate / latch catch on right frame edge
      s.box(0.255, 0.275, -0.045, 0.045, 0.068, 0.095, STEEL);
      // conduits + threaded locknut glands entering the top of the box
      s.wire([V(-0.02, 0.42, -0.01), V(-0.02, 0.72, -0.01), V(0.0, 0.88, 0.01)], 0.021, STEEL, 12, 8);
      s.wire([V(0.11, 0.42, -0.01), V(0.11, 0.68, -0.01), V(0.15, 0.88, 0.01)], 0.014, DARK, 12, 7);
      s.add(new THREE.CylinderGeometry(0.032, 0.034, 0.028, 6), BRASS, new THREE.Matrix4().makeTranslation(-0.02, 0.434, -0.01));
      s.add(new THREE.CylinderGeometry(0.024, 0.026, 0.024, 6), STEEL, new THREE.Matrix4().makeTranslation(0.11, 0.432, -0.01));
      // inner DIN/busbar rails + copper main bar + neutral ground bar
      s.box(-0.23, 0.23, 0.205, 0.235, 0.054, 0.066, COPPER);
      s.box(-0.23, 0.23, -0.26, -0.23, 0.054, 0.066, BRASS);
      for (let k = 0; k < 5; k++) {
        const bx = -0.18 + k * 0.09;
        s.add(new THREE.CylinderGeometry(0.008, 0.008, 0.012, 6), STEEL, new THREE.Matrix4().makeRotationX(Math.PI / 2).setPosition(bx, -0.245, 0.072));
      }
      // insulated bottom mounting channel & warning plate under the busbar
      s.box(-0.235, 0.235, -0.34, -0.30, 0.054, 0.064, STEEL);
      s.box(-0.22, 0.22, -0.19, 0.19, 0.053, 0.056, { color: [0.06, 0.065, 0.062], rough: 0.75 });
      // properly hinged steel door pivoted directly on the cabinet's left front corner (-0.30, 0, 0.088)
      const hx = -0.302, hz = 0.088;
      const doorMat = new THREE.Matrix4().makeRotationY(-2.18).setPosition(hx, 0, hz);
      // 2 heavy steel barrel hinges mounted flush between the cabinet frame and the door edge
      for (const hy of [-0.26, 0.26]) {
        // cabinet-side welded strap bolted to left cabinet wall
        s.box(-0.314, -0.296, hy - 0.048, hy + 0.048, 0.025, 0.094, STEEL);
        s.add(new THREE.CylinderGeometry(0.006, 0.006, 0.01, 6), DARK, new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(-0.315, hy - 0.026, 0.05));
        s.add(new THREE.CylinderGeometry(0.006, 0.006, 0.01, 6), DARK, new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(-0.315, hy + 0.026, 0.05));
        // vertical steel hinge knuckle barrel + protruding hinge pin
        s.add(new THREE.CylinderGeometry(0.0115, 0.0115, 0.092, 12), STEEL, new THREE.Matrix4().makeTranslation(hx, hy, hz));
        s.add(new THREE.CylinderGeometry(0.006, 0.006, 0.114, 10), BRASS, new THREE.Matrix4().makeTranslation(hx, hy, hz));
        // door-side hinge strap wrapped around the barrel
        s.box(-0.004, 0.062, hy - 0.024, hy + 0.024, -0.004, 0.024, STEEL, doorMat);
      }
      // door leaf: outer painted skin, folded edge return flange, inner stiffener rim
      const DW = 0.596;
      s.box(0.004, DW, -0.415, 0.415, 0.002, 0.020, CASE, doorMat);
      for (const [a, b, c, d] of [[0.004, DW, 0.395, 0.415], [0.004, DW, -0.415, -0.395], [0.004, 0.024, -0.395, 0.395], [DW - 0.020, DW, -0.395, 0.395]]) {
        s.box(a, b, c, d, -0.016, 0.002, CASE, doorMat);
      }
      // inner wiring diagram card + mounting clip strips
      s.box(0.14, 0.46, -0.18, 0.24, -0.002, 0.002, PAPER, doorMat);
      s.box(0.14, 0.46, -0.19, -0.175, -0.004, 0.002, STEEL, doorMat);
      s.box(0.14, 0.46, 0.235, 0.25, -0.004, 0.002, STEEL, doorMat);
      // exterior stamped stiffening ribs & turn-latch handle on free edge
      s.box(0.06, DW - 0.06, 0.33, 0.35, 0.020, 0.026, CASE, doorMat);
      s.box(0.06, DW - 0.06, -0.35, -0.33, 0.020, 0.026, CASE, doorMat);
      s.box(DW - 0.068, DW - 0.032, -0.065, 0.065, 0.020, 0.036, STEEL, doorMat);
      s.box(DW - 0.056, DW - 0.044, -0.048, 0.016, 0.036, 0.054, BRASS, doorMat);
      // 3 detailed ceramic fuse carriers, dual brass clip jaws, wiring leads & bezeled indicator lamps
      for (let i = 0; i < 3; i++) {
        const x = -0.16 + i * 0.16;
        // top feeder wire from conduit down to busbar + bottom feeder wire from clip to neutral bar
        s.wire([V(x * 0.22 - 0.02, 0.38, 0.062), V(x, 0.35, 0.062), V(x, 0.22, 0.062)], 0.007, WIRE_C[i], 8, 6);
        s.wire([V(x, -0.145, 0.068), V(x, -0.245, 0.064)], 0.007, WIRE_C[i], 6, 6);
        // stepped ceramic/bakelite fuse base with mounting ears
        s.box(x - 0.052, x + 0.052, -0.175, 0.195, 0.054, 0.068, CERAMIC);
        s.box(x - 0.042, x + 0.042, -0.155, 0.175, 0.068, 0.075, CERAMIC);
        for (const sy of [-0.155, 0.175]) {
          s.add(new THREE.CylinderGeometry(0.007, 0.007, 0.01, 6), STEEL, new THREE.Matrix4().makeRotationX(Math.PI / 2).setPosition(x - 0.038, sy, 0.07));
          s.add(new THREE.CylinderGeometry(0.007, 0.007, 0.01, 6), STEEL, new THREE.Matrix4().makeRotationX(Math.PI / 2).setPosition(x + 0.038, sy, 0.07));
        }
        // upper & lower dual brass spring-clip jaws
        for (const y of [-0.125, 0.125]) {
          s.box(x - 0.028, x + 0.028, y - 0.022, y + 0.022, 0.075, 0.088, BRASS);
          s.box(x - 0.031, x - 0.020, y - 0.018, y + 0.018, 0.088, 0.124, BRASS);
          s.box(x + 0.020, x + 0.031, y - 0.018, y + 0.018, 0.088, 0.124, BRASS);
        }
        if (i < n) {
          // glowing cartridge fuse seated cleanly inside the brass jaws
          s.add(new THREE.CylinderGeometry(0.021, 0.021, 0.24, 16), { color: [0.95, 0.62, 0.22], rough: -1.6 }, new THREE.Matrix4().makeTranslation(x, 0.0, 0.104));
          for (const y of [-0.118, 0.118]) s.add(new THREE.CylinderGeometry(0.026, 0.026, 0.044, 16), BRASS, new THREE.Matrix4().makeTranslation(x, y, 0.104));
          s.add(new THREE.CylinderGeometry(0.023, 0.023, 0.016, 14), STEEL, new THREE.Matrix4().makeTranslation(x, 0.0, 0.104));
        }
        // beveled steel bezel ring + domed indicator lens
        s.add(new THREE.CylinderGeometry(0.025, 0.027, 0.016, 14), STEEL, new THREE.Matrix4().makeRotationX(Math.PI / 2).setPosition(x, 0.295, 0.058));
        s.add(new THREE.SphereGeometry(0.017, 12, 8), i < n ? { color: [0.2, 1, 0.35], rough: -4 } : { color: [1, 0.08, 0.04], rough: -2.2 }, new THREE.Matrix4().makeTranslation(x, 0.295, 0.068));
      }
      const m = this.mesh(s, PANEL); m.visible = false; this.panelStates.push(m);
    }
    this.items.push({ p: PANEL, r: 0.55, label: () => (this.installed >= 3 ? null : this.fuses > 0 ? `装上保险丝（手里 ${this.fuses} 根）` : '查看配电箱'), act: () => this.usePanel() });

    // sliding iron shutter gate across the 8th-floor stair flight (with fixed frame, guide tracks, lintel housing, sill & status box)
    const gy = rowY(PLACES.gateRow);
    const frame = new SimpleAccum();
    // floor sill track (bolt-down U-channel)
    frame.box(-0.045, 0.045, 0, 0.022, -0.66, 0.66, STEEL);
    frame.box(-0.024, 0.024, 0.022, 0.026, -0.64, 0.64, DARK);
    // left & right vertical U-channel side guide rails
    for (const sz of [-0.635, 0.635]) {
      frame.box(-0.055, 0.055, 0, 2.34, sz - 0.03, sz + 0.03, STEEL);
      frame.box(-0.055, -0.022, 0, 2.34, sz - 0.048, sz + 0.048, CASE);
      frame.box(0.022, 0.055, 0, 2.34, sz - 0.048, sz + 0.048, CASE);
      // anchor bolts along the guide flanges
      for (const by of [0.3, 0.9, 1.5, 2.1]) {
        frame.box(-0.064, -0.055, by - 0.015, by + 0.015, sz - 0.015, sz + 0.015, DARK);
        frame.box(0.055, 0.064, by - 0.015, by + 0.015, sz - 0.015, sz + 0.015, DARK);
      }
    }
    // overhead rolled-gate shutter housing & mounting lintel
    frame.box(-0.095, 0.095, 2.28, 2.50, -0.68, 0.68, CASE);
    frame.box(-0.105, 0.105, 2.26, 2.295, -0.69, 0.69, STEEL);
    frame.box(-0.085, 0.085, 2.50, 2.52, -0.66, 0.66, STEEL);
    // side mounting endplates & underside slot recess
    frame.box(-0.052, 0.052, 2.255, 2.262, -0.64, 0.64, DARK);
    for (const sz of [-0.675, 0.675]) frame.box(-0.105, 0.105, 2.275, 2.51, sz - 0.015, sz + 0.015, STEEL);
    // subtle warning stripes on underside edge of housing facing corridor
    for (let i = 0; i < 6; i++) frame.box(-0.106, -0.102, 2.295, 2.325, -0.58 + i * 0.2, -0.49 + i * 0.2, { color: [0.46, 0.34, 0.04], rough: 0.72 });
    this.mesh(frame, V(CX + 0.93, gy, -2.24));

    // moving grille leaf (reinforced bars, cross-rails, bottom bar & center lock box)
    const g = new SimpleAccum();
    for (let i = 0; i <= 10; i++) g.rod(V(0, 0.02, -0.6 + i * 0.12), V(0, 2.28, -0.6 + i * 0.12), 0.011, STEEL, 8);
    for (const y of [0.04, 0.78, 1.52, 2.26]) {
      g.box(-0.022, 0.022, y - 0.022, y + 0.022, -0.62, 0.62, STEEL);
      g.box(-0.025, 0.025, y - 0.008, y + 0.008, -0.62, 0.62, CASE);
    }
    // vertical side stiles riding inside the U-channels
    for (const sz of [-0.612, 0.612]) g.box(-0.022, 0.022, 0.02, 2.28, sz - 0.016, sz + 0.016, STEEL);
    // center lockplate & latch bar
    g.box(-0.032, 0.032, 1.02, 1.24, -0.11, 0.11, CASE);
    g.box(-0.036, 0.036, 1.11, 1.15, -0.05, 0.05, DARK);
    this.gate = this.mesh(g, V(CX + 0.93, gy, -2.24));

    // flush-mounted status box on the shutter header (darkens & hides green glow once fully open)
    const gb = new SimpleAccum();
    gb.box(-0.028, 0.012, -0.055, 0.055, -0.055, 0.055, CASE);
    gb.box(-0.034, -0.026, -0.04, 0.04, -0.04, 0.04, DARK);
    this.mesh(gb, V(CX + 0.825, gy + 2.39, -2.24));
    const gl = new SimpleAccum();
    gl.add(new THREE.CylinderGeometry(0.022, 0.022, 0.016, 14), { color: [1, 1, 1], rough: 0.3 }, new THREE.Matrix4().makeRotationZ(Math.PI / 2));
    this.gateLampMesh = this.mesh(gl, V(CX + 0.79, gy + 2.39, -2.24));
    this.gateLamp = this.gateLampMesh.material as THREE.ShaderMaterial;
    this.items.push({ p: V(CX + 0.93, gy + 1.2, -2.24), r: 0.6, label: () => (this.gateTarget ? null : '闸门没有电'), act: () => { this.hooks.sound('locked'); this.hooks.message('闸门锁死了，没有电。'); } });

    // sheets of paper; what is written on them depends on the run
    const sheet = (p: THREE.Vector3, rot: THREE.Euler, k: number, note: () => Note | null) => {
      const s = new SimpleAccum(), pale = k > 1 ? { color: [0.66, 0.63, 0.52] as [number, number, number], rough: 0.95 } : PAPER; s.box(-0.105 * k, 0.105 * k, -0.15 * k, 0.15 * k, 0, 0.0015, pale); for (let i = 0; i < 9; i++) s.box(-0.085 * k, (-0.085 + 0.1 + ((i * 37) % 7) * 0.01) * k, (0.11 - i * 0.027) * k, (0.1135 - i * 0.027) * k, 0.0015, 0.0019, INK); if (k === 1) s.box(-0.02, 0.02, 0.138, 0.162, 0.0015, 0.0025, { color: [0.36, 0.03, 0.02], rough: 0.4 });
      const o = this.mesh(s, p); o.rotation.copy(rot); this.papers.push({ o, note });
      this.items.push({ p, r: 0.28 * k, label: () => { const n = note(); return n ? `读「${n.title}」` : null; }, act: () => { const n = note(); if (n) this.read(n); } });
    };
    const wall = (bay: number, row: number, lx: number, y: number) => V(BAYS[bay].ox + lx, rowY(row) + y, ROOM_Z + 0.003), flat = new THREE.Euler(-Math.PI / 2, 0, -0.62, 'YXZ'), on = (f: () => Note | null) => () => (this.mode === 'story' && this.plan ? f() : null);
    // the first one lies at his feet, held down by a lump of concrete
    sheet(V(1.18, 0.012, 23.5), flat, 1.75, on(() => this.first)); { const g = new THREE.IcosahedronGeometry(0.052, 1), s = new SimpleAccum(); s.add(g, { color: [0.22, 0.21, 0.19], rough: 0.95 }, new THREE.Matrix4().makeScale(1.3, 0.62, 1)); const o = this.mesh(s, V(1.05, 0.036, 23.34)); this.papers.push({ o, note: on(() => this.first) }); }
    sheet(wall(ENTRY_BAY, 0, 0.62, 1.48), new THREE.Euler(), 1, on(() => this.rules));
    sheet(V(CX + 0.083, gy + 1.5, -1.2), new THREE.Euler(0, Math.PI / 2, 0), 1, on(() => (this.diff === 'easy' ? null : this.gateNote)));
    sheet(V(CRATE.x + 0.02, 0.502, CRATE.z), new THREE.Euler(-Math.PI / 2, 0, 0.3, 'YXZ'), 1, on(() => (this.diff === 'hard' ? this.crateNote : null)));

    // roof: boarding stairs, pylon, cables, call console
    const s = new SimpleAccum(), y0 = 0, st: Solid[] = [];
    for (let i = 1; i <= 6; i++) { const z = -3.0 + (i - 1) * 0.3, z1 = i === 6 ? 0.07 : z + 0.3, y = 0.19 * i; s.box(-0.8, 0.8, y - 0.03, y, z, z1, STEEL); for (let k = 0; k < 7; k++) s.box(-0.78 + k * 0.23, -0.72 + k * 0.23, y, y + 0.004, z + 0.02, z1 - 0.02, DARK); s.box(-0.8, 0.8, y - 0.19, y - 0.03, z, z + 0.012, STEEL); st.push({ min: [DOCK_X - 0.8, ROOF_Y, z], max: [DOCK_X + 0.8, ROOF_Y + y, z1] }); }
    for (const x of [-0.78, 0.78]) { s.box(x - 0.015, x + 0.015, 0, 1.1, -1.5, -0.32, STEEL); for (const z of [-2.9, -1.45, -0.1]) { const b = z < -2 ? 0.19 : 1.14; s.rod(V(x, b, z), V(x, b + 1.0, z), 0.019, STEEL, 9); } s.rod(V(x, 1.19, -2.9), V(x, 2.14, -1.45), 0.021, STEEL, 9); s.rod(V(x, 2.14, -1.45), V(x, 2.14, -0.1), 0.021, STEEL, 9); st.push({ min: [DOCK_X + x - 0.03, ROOF_Y + 1.1, -1.5], max: [DOCK_X + x + 0.03, ROOF_Y + 2.15, 0.02] }); }
    for (const x of [-1.5, 1.5]) { s.rod(V(x, y0, -1.9), V(x * 0.72, 6.3, -1.0), 0.07, STEEL, 12); s.rod(V(x, y0, -3.6), V(x * 0.72, 6.3, -1.0), 0.05, STEEL, 12); s.rod(V(x * 0.93, 1.9, -1.65), V(x * 0.9, 2.2, -2.7), 0.03, STEEL, 8); }
    s.box(-1.2, 1.2, 6.2, 6.4, -1.1, -0.9, STEEL); s.add(new THREE.TorusGeometry(0.42, 0.04, 10, 40).rotateX(Math.PI / 2), CABRED, new THREE.Matrix4().makeTranslation(0, 6.0, -1.0)); s.add(new THREE.CylinderGeometry(0.4, 0.4, 0.03, 30), STEEL, new THREE.Matrix4().makeTranslation(0, 6.0, -1.0)); s.rod(V(0, 6, -1), V(0, 6.3, -1), 0.05, STEEL, 12);
    for (const x of [-0.42, 0.42]) s.rod(V(x, 6.0, -1.0), V(x, 6.0 + (TWIN_Z + 1) * 0.03, TWIN_Z), 0.013, DARK, 5);
    this.mesh(s, V(DOCK_X, ROOF_Y, 0));
    const c = new SimpleAccum(); c.box(-0.28, 0.28, 0, 0.86, -0.16, 0.16, CASE); c.box(-0.32, 0.32, -0.02, 0.02, -0.24, 0.22, CASE, new THREE.Matrix4().makeRotationX(-0.42).setPosition(0, 0.95, 0)); const tilt = (x: number, y: number, z: number) => new THREE.Matrix4().makeRotationX(-0.42).setPosition(0, 0.95, 0).multiply(new THREE.Matrix4().makeTranslation(x, y, z));
    for (let i = 0; i < 9; i++) c.box(-0.019, 0.019, 0, 0.018, -0.017, 0.017, { color: [0.5, 0.5, 0.44], rough: 0.5 }, tilt(0.08 + (i % 3) * 0.055, 0.02, -0.08 + Math.floor(i / 3) * 0.052)); c.box(-0.09, 0.09, 0, 0.006, -0.05, 0.05, { color: [0.1, 0.55, 0.25], rough: -1.1 }, tilt(-0.14, 0.02, -0.07)); c.box(-0.09, 0.09, 0, 0.012, -0.028, 0.028, DARK, tilt(-0.14, 0.02, 0.08)); c.rod(V(-0.24, 0.9, -0.12), V(-0.24, 2.5, -0.12), 0.022, STEEL, 10);
    this.mesh(c, CONSOLE).rotation.y = Math.PI; st.push({ min: [CONSOLE.x - 0.3, ROOF_Y, CONSOLE.z - 0.25], max: [CONSOLE.x + 0.3, ROOF_Y + 1.05, CONSOLE.z + 0.25] });
    const bl = new SimpleAccum(); bl.add(new THREE.SphereGeometry(0.075, 18, 12), { color: [1, 1, 1], rough: 0.3 }); this.consoleLamp = this.mesh(bl, V(CONSOLE.x + 0.24, ROOF_Y + 2.56, CONSOLE.z + 0.12)).material;
    this.items.push({ p: V(CONSOLE.x, ROOF_Y + 1.0, CONSOLE.z), r: 0.5, label: () => (this.mode === 'story' && !this.called ? (this.lineT > 0 ? '线路占线' : '输入呼叫码') : null), act: () => (this.lineT > 0 ? this.hooks.sound('locked') : this.hooks.keypad()) });
    sheet(V(CONSOLE.x, ROOF_Y + 0.55, CONSOLE.z - 0.164), new THREE.Euler(0, Math.PI, 0), 1, on(() => this.ropeNote));
    this.dockSolids = st; this.props.addStatic(st);

    // gondola
    const k = new SimpleAccum();
    k.box(-W, W, -0.09, 0, -D, D, STEEL); k.box(-W + 0.04, W - 0.04, 0, 0.012, -D + 0.04, D - 0.04, { color: [0.13, 0.085, 0.05], rough: 0.7 });
    for (const x of [-W, W]) for (const z of [-D, D]) k.box(x - 0.035, x + 0.035, 0, H, z - 0.035, z + 0.035, CREAM);
    for (const x of [-W, W]) { k.box(x - 0.02, x + 0.02, 0, 0.9, -D, D, CABRED); k.box(x - 0.028, x + 0.028, 0.88, 0.94, -D, D, CREAM); k.box(x - 0.028, x + 0.028, H - 0.12, H, -D, D, CREAM); k.box(x - 0.02, x + 0.02, 0.94, H - 0.12, -0.02, 0.02, CREAM); }
    k.box(-W, W, 0, 0.9, D - 0.02, D + 0.02, CABRED); k.box(-W, W, 0.88, 0.94, D - 0.028, D + 0.028, CREAM); k.box(-W, W, H - 0.12, H, D - 0.028, D + 0.028, CREAM); k.box(-W, W, H - 0.12, H, -D - 0.028, -D + 0.028, CREAM); for (const x of [-0.35, 0.35]) k.box(x - 0.018, x + 0.018, 0.94, H - 0.12, D - 0.02, D + 0.02, CREAM);
    for (const q of [-1, 1]) { k.box(q * W - (q > 0 ? 0.42 : 0), q * W + (q < 0 ? 0.42 : 0), 0, 0.9, -D - 0.02, -D + 0.02, CABRED); k.box(q * W - (q > 0 ? 0.42 : 0), q * W + (q < 0 ? 0.42 : 0), 0.88, 0.94, -D - 0.028, -D + 0.028, CREAM); }
    k.box(-W - 0.05, W + 0.05, H, H + 0.05, -D - 0.05, D + 0.05, CREAM); k.add(new THREE.SphereGeometry(1, 30, 10, 0, 6.2832, 0, Math.PI / 2).scale(W * 1.0, 0.16, D * 1.0), CREAM, new THREE.Matrix4().makeTranslation(0, H + 0.05, 0));
    k.box(-0.8, 0.8, 0.4, 0.45, D - 0.42, D - 0.03, { color: [0.2, 0.13, 0.07], rough: 0.5 }); for (const x of [-0.7, 0.7]) k.box(x - 0.02, x + 0.02, 0, 0.4, D - 0.4, D - 0.1, STEEL);
    k.rod(V(0, H - 0.1, 0), V(0, H, 0), 0.02, STEEL, 8);
    k.rod(V(0, H + 0.18, 0), V(0, 4.5, 0), 0.045, STEEL, 12); k.rod(V(0, 4.5, 0), V(0.42, 4.8, 0), 0.045, STEEL, 12); for (const z of [-0.2, 0.2]) k.add(new THREE.CylinderGeometry(0.1, 0.1, 0.06, 20).rotateZ(Math.PI / 2), CABRED, new THREE.Matrix4().makeTranslation(0.42, 4.93, z)); k.box(0.39, 0.45, 4.74, 4.9, -0.26, 0.26, STEEL);
    const km = this.props.looseMaterial({ WARM: '' }), ko = new THREE.Mesh(k.build(), km); ko.frustumCulled = false; this.cabin.add(ko); this.cabinMat = km;
    { const b = new SimpleAccum(); b.add(new THREE.SphereGeometry(0.075, 18, 12), { color: [1, 1, 1], rough: 0.4 }, new THREE.Matrix4().makeTranslation(0, H - 0.17, 0)); this.bulb = this.props.looseMaterial({ WARM: '' }); this.bulb.uniforms.uEmissive.value.set(13, 8.6, 3.9); const o = new THREE.Mesh(b.build(), this.bulb); o.frustumCulled = false; this.cabin.add(o); } this.cabin.visible = false; this.group.add(this.cabin);

    // the gun waits on a crate behind the photographer
    const cr = new SimpleAccum(); cr.box(-0.36, 0.36, 0, 0.5, -0.28, 0.28, { color: [0.24, 0.185, 0.115], rough: 0.8 }); for (const y of [0.03, 0.42]) cr.box(-0.375, 0.375, y, y + 0.06, -0.295, 0.295, { color: [0.19, 0.145, 0.09], rough: 0.8 }); this.crate = this.mesh(cr, CRATE);
    this.crateSolid = { min: [CRATE.x - 0.37, 0, CRATE.z - 0.29], max: [CRATE.x + 0.37, 0.5, CRATE.z + 0.29] }; this.props.addStatic([this.crateSolid]);
    this.gunLying.group.position.set(CRATE.x, 0.575, CRATE.z); this.gunLying.group.rotation.set(0.12, 1.15, Math.PI / 2 - 0.12, 'YXZ'); this.group.add(this.gunLying.group); this.gunLying.group.traverse((o) => { o.frustumCulled = false; });
    probe(CRATE.x, 0.6, CRATE.z, this.light); Props.lightUniforms(this.gunLying.body, this.light); Props.lightUniforms(this.gunLying.core, this.light);
    this.items.push({ p: V(CRATE.x, 0.6, CRATE.z), r: 0.4, label: () => (this.gunTaken || !this.gunLying.group.visible ? null : '拿起牵引器'), act: () => this.hooks.confirmGun() });
  }
  private cabinMat!: THREE.ShaderMaterial; private bulb!: THREE.ShaderMaterial; private dockSolids: Solid[] = []; private crateSolid!: Solid;

  /* ---------------------------------------------------------------- run control */
  /** draws the riddle; has to happen before the furniture is set up */
  prepare(mode: Mode, diff: Diff, rand: () => number) {
    this.exam.end(); this.mode = mode; this.diff = diff; this.plan = makePlan(diff, rand);
    if (mode === 'free') for (const [k, v] of RUN.rooms) if ('fuse' in v) RUN.rooms.delete(k);
    if (mode === 'free') this.plan.balloons = this.plan.balloons.filter((b) => BAYS[b.bay].x0 < 9); // the photograph stays as it was taken
  }
  start() {
    const st = this.mode === 'story', plan = this.plan!; this.kick = null; this.lineT = 0; this.openFront = false;
    this.gunTaken = !st; this.fuses = 0; this.installed = st ? 0 : 3; this.called = false; this.timer = 0; this.arrived = false; this.leaving = 0; this.elapsed = 0; this.notes = []; this.wait = this.diff === 'hard' ? 32 : 40;
    this.power = st ? 0.58 : 1; this.gateTarget = this.gateOpen = st ? 0 : 1; this.checkpoint = { p: V(0, 0, 26), yaw: 0, start: true };
    this.gun.equip(!st); this.gunLying.group.visible = st && this.diff !== 'hard'; this.crate.visible = true;
    this.dropGate?.(); this.dropGate = null; this.cabinSolid?.(); this.cabinSolid = null; for (const p of this.pads) p(); this.pads = [];
    this.gateSolid = { min: [CX + 0.9, rowY(PLACES.gateRow), -2.86], max: [CX + 0.96, rowY(PLACES.gateRow) + 2.36, -1.6] };
    if (st) this.dropGate = this.props.addStatic([this.gateSolid]);
    this.cabin.visible = false; this.uniforms.uCabCol.value.set(0, 0, 0); this.uniforms.uBeam.value.w = 0;
    for (const b of plan.balloons) this.props.spawn(BALLOON[b.color], BAYS[b.bay].ox, rowY(b.row) + 1.42, -0.62, 0, 0, 'balloon');
    if (st) for (const f of plan.fuses) {
      const x = BAYS[f.bay].ox, y = rowY(f.row), hard = this.diff === 'hard';
      this.props.spawn('fuse', x - 0.98, y + (hard ? 0.032 : moduleFor(f.bay, f.row) === MOD.D ? 0.453 : 0.578), hard ? -2.42 : -2.56, 0.6 + f.bay, 0, 'fuse');
      // nothing may roll out of the window: every single piece counts
      this.pads.push(this.props.addStatic([{ min: [x - 0.9, y + 0.05, -0.44], max: [x + 0.9, y + 2.15, -0.38] }]));
      if (!f.jam) continue;
      const d = this.doors.get(f.bay, f.row, 0); if (d) { d.jam = 2; d.angle = d.target = 0; }
      for (const p of this.props.list) if (p.tag !== 'fuse' && Math.abs(p.p.y - y - 1.3) < 1.45 && p.p.x > x + 0.75 && p.p.x < x + 2.7 && p.p.z > -2.95 && p.p.z < -0.4) p.tag = 'block';
    }
    this.buildDigits(); this.syncPanel(); this.syncPapers(); this.hooks.changed();
  }
  private gateSolid!: Solid;
  private syncPapers() { for (const p of this.papers) p.o.visible = !!p.note(); }

  /* ---------------------------------------------------------------- what is written where */
  private read(n: Note) { this.hooks.sound('paper'); if (!this.notes.some((m) => m.title === n.title)) this.notes.push(n); this.hooks.note(n); }
  private get first(): Note {
    if (this.diff === 'easy') return this.examNote;
    const coords = this.plan!.coords.map((c) => ({ x: c.dx, y: c.dy, color: c.color })), head = '又是找保险丝的无聊把戏，对吧？';
    return this.diff === 'hard'
      ? { title: '石头下面的纸', body: [head], coords, tail: ['站在平台上看，从气球那扇窗数起：往右是正，往上是正，墙不算。', '三只气球都是红的，三个坐标也都是红的。哪个配哪个，没人记得了。', '有保险丝的门全都顶死了。留意门后的杂物数量，有用。碎门板不算。', '保险丝插回六楼，楼梯口对面。'] }
      : { title: '石头下面的纸', body: [head], coords, tail: ['站在平台上看，从同色的气球那扇窗数起：往右是正，往上是正，墙不算。', '保险丝插回六楼，楼梯口对面，上楼的铁闸才会开。', '气球房里都写着一个数。楼顶认的是数字的颜色，不是气球的。'] };
  }
  private get rules(): Note {
    const hard = this.diff === 'hard';
    return { title: '写给下一个人', body: ['它没有眼睛，整张脸是一只耳朵。', '站着不动不会发出声音——但别撞进它怀里。', '蹲着走，一米五内会被听见（也会消耗体力）。走路八米，跑起来二十米。', hard ? '它不会开门，但是它会爬墙、听得见楼上楼下的声音。别当着它面钻衣柜。' : '它不会开门。躲进房间关上门，或钻进带百叶门的衣柜屏住呼吸。', '踹门的动静，整栋楼都听得见。它会来，而且要到门口才肯死心。', '看见亮红灯的小盒子就捡起来。二十米内按响，够它疼五秒。'] };
  }
  private get gateNote(): Note { return { title: '贴在闸门边的纸', body: this.diff === 'hard' ? ['没电，它就不升。', '楼顶要三个数。顺序我忘了，你慢慢试。每错一次，铃都会响。'] : ['没电，它就不升。', '楼顶的呼叫台有三个格子，红、黄、蓝。'] }; }
  private get ropeNote(): Note { return { title: '缆车须知', body: [`号码对了，警报会响${this.diff === 'hard' ? '三十二' : '四十'}秒，整栋楼都听得见。`, '车靠站就上去。', '抓稳。'] }; }
  private get crateNote(): Note { return { title: '空箱子', body: ['这里本来有一样东西。', '是你自己说，你是高手。'] }; }
  private get examNote(): Note { return { title: '换卷通知', body: ['你拿了不该拿的东西，所以原来那张卷子作废。', '楼顶有三块踏板。每块想要一样东西，只肯打哑谜。', '放对了，整栋楼会用窗户写一个数给你看。站在地上是看不清的。', '红、黄、蓝，三个数，拨给缆车。', '你会飞，你什么都搬得动。应该很简单吧？'] }; }

  private buildDigits() {
    for (const d of this.digits) { this.group.remove(d); d.geometry.dispose(); } this.digits = []; this.lit = this.lit.filter((l) => !this.digitMats.includes(l.m)); this.digitMats = [];
    if (this.mode !== 'story' || !this.plan) return;
    const SEG = ['1110111', '0010010', '1011101', '1011011', '0111010', '1101011', '1101111', '1010010', '1111111', '1111011']; // a b c d e f g : top, tl, tr, mid, bl, br, bottom
    this.plan.digits.forEach((q, i) => {
      const s = new SimpleAccum(), on = SEG[q.v], ink = PAINTS[q.color], w = 0.24, h = 0.43, t = 0.08, g = 0.013;
      const bar = (x0: number, x1: number, y0: number, y1: number) => s.box(x0, x1, y0, y1, 0, 0.0016, ink);
      if (on[0] === '1') bar(-w + g, w - g, h - t, h); if (on[1] === '1') bar(-w, -w + t, g + t / 2, h - t - g); if (on[2] === '1') bar(w - t, w, g + t / 2, h - t - g); if (on[3] === '1') bar(-w + g, w - g, -t / 2, t / 2); if (on[4] === '1') bar(-w, -w + t, -h + t + g, -g - t / 2); if (on[5] === '1') bar(w - t, w, -h + t + g, -g - t / 2); if (on[6] === '1') bar(-w + g, w - g, -h, -h + t);
      for (let k = 0; k < 7; k++) { const x = -w + 0.04 + ((k * 61) % 40) / 100, l = 0.05 + ((k * 17) % 9) * 0.02; if (Math.abs(x) < w) s.box(x, x + 0.006, -h - l, -h + 0.01, 0, 0.0012, ink); } // runs
      const o = this.mesh(s, DIGIT(this.plan!.balloons[i])); o.rotation.y = Math.PI; this.digits.push(o); this.digitMats.push(o.material);
    });
  }
  /** debug helper: install all 3 fuses, open the 8th-floor iron gate and remove its collider */
  openGateCheat() {
    this.fuses = 0; this.installed = 3; this.gateTarget = 1; this.gateOpen = 1;
    this.dropGate?.(); this.dropGate = null;
    this.syncPanel();
    this.hooks.changed();
  }
  private syncPanel() { this.panelStates.forEach((m, i) => (m.visible = i === this.installed)); }

  /* ---------------------------------------------------------------- actions */
  /** he takes it: the paper he was working on is void, he gets another one */
  takeGun(rand: () => number) {
    this.gunTaken = true; this.gunLying.group.visible = false; this.gun.equip(true); this.hooks.sound('pickup');
    if (this.mode !== 'story' || !this.plan) return;
    this.diff = 'easy'; this.kick = null;
    for (const p of this.props.list) { if (p.gone) continue; if (p.tag === 'balloon') { this.props.remove(p); this.hooks.sound('pop', p.p); } else if (p.tag === 'fuse') this.props.remove(p); else if (p.tag === 'block') p.tag = undefined; }
    for (const f of this.plan.fuses) { const d = this.doors.get(f.bay, f.row, 0); if (d?.jam) d.jam = 0; }
    for (const p of this.pads) p(); this.pads = []; RUN.rooms.clear();
    this.fuses = 0; this.installed = 3; this.gateTarget = 1; this.dropGate?.(); this.dropGate = null; this.syncPanel();
    this.plan = { ...this.plan, diff: 'easy', digits: [], coords: [], fuses: [], balloons: [], slots: [1, 2, 3], code: this.exam.begin(rand, DOCK_X) };
    this.buildDigits(); this.notes = []; this.syncPapers(); this.hooks.changed(); this.read(this.examNote);
  }
  private pocket(p: Prop) {
    if (this.gun.held?.kind === 'prop' && this.gun.held.p === p) this.gun.drop();
    this.props.remove(p); this.hooks.sound('pickup');
    if (p.tag === 'fuse') { this.fuses++; this.hooks.message(['', '一根保险丝。', '第二根。', '第三根。'][Math.min(3, this.fuses + this.installed)]); this.checkpoint = { p: V(p.p.x + 0.9, rowY(rowAt(p.p.y + 0.1)), -1.4), yaw: Math.PI, start: false }; this.hooks.changed(); }
    else this.hooks.buzzer();
  }
  private usePanel() {
    if (!this.fuses) { this.hooks.sound('locked'); this.hooks.message(`空着 ${3 - this.installed} 个插槽。`); return; }
    this.installed += this.fuses; this.fuses = 0; this.syncPanel(); this.hooks.sound('fuse', PANEL);
    if (this.installed >= 3) { this.gateTarget = 1; this.dropGate?.(); this.dropGate = null; this.hooks.sound('power', PANEL); this.hooks.message('灯全亮了。楼上传来铁闸升起的声音。', true); this.checkpoint = { p: V(CX + 1.9, rowY(0), -3.94), yaw: Math.PI / 2, start: false }; }
    this.hooks.changed();
  }

  /** boot against a wedged door */
  private strike(d: Door) { if (this.kick) return; this.kick = { d, t: 0, hit: false }; }
  /** weight and place of the sole while kicking */
  get boot(): { k: number; at: THREE.Vector3 } | null {
    const q = this.kick; if (!q) return null; const S = THREE.MathUtils.smoothstep, u = q.t, k = S(u, 0, 0.14) * (1 - S(u, 0.42, 0.68)), ext = S(u, 0.15, 0.26) * (1 - S(u, 0.36, 0.55));
    return { k, at: V(q.d.cx + 0.05, q.d.y + 0.62 + 0.32 * ext, q.d.hz - 0.62 + 0.5 * ext) };
  }
  private impact(d: Door) {
    d.jam = Math.max(0, (d.jam ?? 1) - 1); const last = d.jam === 0; this.hooks.sound(last ? 'smash' : 'kick', V(d.cx, d.y + 1, d.hz)); this.hooks.kicked(d, last);
    const pile = this.props.list.filter((p) => p.tag === 'block' && !p.gone && Math.abs(p.p.x - d.cx) < 1.2 && Math.abs(p.p.y - d.y - 1.2) < 1.5 && p.p.z > d.hz);
    if (!last) { for (const p of pile) this.props.wake(p).applyImpulse({ x: 0, y: 0.1 * PROPS[p.type].mass, z: 0.35 * PROPS[p.type].mass }, true); return; }
    this.doors.shatter(d);
    // everything behind it goes flying, away from the doorway
    pile.sort((a, b) => a.p.z - b.p.z); for (const [i, p] of pile.entries()) { const m = PROPS[p.type].mass, b = this.props.wake(p), k = m > 20 ? 0.92 : m > 8 ? 1 : 1.1; b.setLinvel({ x: (p.p.x - d.cx) * 0.9 + (Math.random() - 0.5) * 0.5, y: 1.1 + Math.random() * 0.6, z: (3.9 + Math.random() * 1.1) * k }, true); b.setAngvel({ x: 1.1 * k, y: (i % 2 ? 1 : -1) * 1.3, z: 0.4 }, true); }
    const at = (t: string, x: number, y: number) => { const p = this.props.spawn(t, d.cx + x, d.y + y, d.hz - 0.03, Math.random() * 0.6 - 0.3, 0), b = this.props.wake(p); b.setLinvel({ x: x * 3 + (Math.random() - 0.5) * 2, y: 0.6 + Math.random() * 2.4, z: 2.4 + Math.random() * 4.2 }, true); b.setAngvel({ x: (Math.random() - 0.5) * 16, y: (Math.random() - 0.5) * 14, z: (Math.random() - 0.5) * 12 }, true); };
    at('shardA', -0.18, 1.5); at('shardA', 0.2, 0.55); at('shardB', 0.3, 1.45); at('shardB', -0.32, 0.6); at('shardB', 0.02, 1.05); at('shardB', -0.1, 1.75); at('shardC', 0.25, 1.05); at('shardC', -0.3, 1.1); at('shardC', 0.1, 0.25); at('shardC', -0.15, 0.3); at('shardC', 0.3, 1.8);
  }

  /** without the gun the heavy pieces can be shouldered from any side, away from the player */
  private heave(p: Prop, dir: THREE.Vector3, eye: THREE.Vector3) {
    if (this.shoveT > 0 || !p.body) return; this.shoveT = 0.7;
    const d = V(dir.x, 0, dir.z).normalize(), near = this.props.list.filter((q) => q.tag === 'block' && !q.gone && q.body && (q === p || (q.p.distanceTo(p.p) < 0.9 && V(q.p.x - eye.x, 0, q.p.z - eye.z).dot(d) > 0.2)));
    for (const q of near) { q.body!.setLinvel({ x: d.x * 3.4, y: 0.9, z: d.z * 3.4 }, true); q.body!.setAngvel({ x: d.z * 0.7, y: 0.6, z: -d.x * 0.7 }, true); }
    this.hooks.shove(p.p.clone());
  }
  /** returns true when the code was right */
  dial(d: number[]): boolean {
    const code = this.plan!.code;
    if (d.length !== 3 || d.some((v, i) => v !== code[i])) { this.hooks.sound('wrong'); this.lineT = this.diff === 'hard' ? 4.5 : 2; this.hooks.wrongCode(CONSOLE.clone()); const m = this.monster(); if (m?.alive && !m.lure) m.lure = V(CONSOLE.x, ROOF_Y, CONSOLE.z - 1.3); return false; }
    this.called = true; this.timer = this.wait; this.hooks.sound('right'); this.hooks.message('警报响了。它一定也听见了。', true);
    this.checkpoint = { p: V(CONSOLE.x, ROOF_Y, CONSOLE.z - 0.8), yaw: Math.PI, start: false };
    const m = this.monster(); if (m?.alive) m.summon(V(DOCK_X, ROOF_Y, -3.6));
    this.cabin.visible = true; this.hooks.changed();
    return true;
  }

  /* ---------------------------------------------------------------- frame */
  collect(px: number, py: number, pz: number, out: Solid[]) {
    if (!this.gateTarget && Math.abs(px - CX) < 3) out.push(this.gateSolid);
    if (py > ROOF_Y - 2) { for (const s of this.dockSolids) out.push(s); for (const s of this.exam.solids) out.push(s); }
    if (pz > 28 && pz < 32) out.push(this.crateSolid);
    if (this.cabin.visible && Math.abs(pz - this.cabin.position.z) < 4 && py > ROOF_Y - 1) for (const s of this.cabinBoxes()) out.push(s);
  }
  private cabinBoxes(): Solid[] { const c = this.cabin.position, b = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Solid => ({ min: [c.x + x0, c.y + y0, c.z + z0], max: [c.x + x1, c.y + y1, c.z + z1] }); return [b(-W, W, -0.09, 0.012, -D, D), b(-W - 0.02, -W + 0.03, 0, H, -D, D), b(W - 0.03, W + 0.02, 0, H, -D, D), b(-W, W, 0, H, D - 0.03, D + 0.02), b(-W, W, H, H + 0.2, -D, D), b(-W, -W + 0.42, 0, H, -D - 0.02, -D + 0.02), b(W - 0.42, W, 0, H, -D - 0.02, -D + 0.02), ...(this.leaving > 0 && !this.openFront ? [b(-W, W, 0, H, -D - 0.02, -D + 0.02)] : [])]; }

  update(dt: number, player: THREE.Vector3, eye: THREE.Vector3, dir: THREE.Vector3) {
    this.T += dt; this.shoveT -= dt; this.elapsed += this.leaving ? 0 : dt;
    const want = this.mode === 'free' || this.installed >= 3 ? 1 : 0.58; this.power += (want - this.power) * Math.min(1, dt * 0.9); this.uniforms.uPower.value = this.power;
    if (this.gateOpen < this.gateTarget) { if (this.gateOpen === 0) this.hooks.sound('gate', this.gate.position); this.gateOpen = Math.min(1, this.gateOpen + dt * 0.4); }
    this.gate.position.y = rowY(PLACES.gateRow) + this.gateOpen * 2.28; this.gate.visible = this.gateOpen < 0.999; this.gate.scale.y = Math.max(0.02, 1 - this.gateOpen * 0.985);
    const gateDone = this.gateOpen >= 0.999;
    this.gateLampMesh.visible = !gateDone;
    if (gateDone) this.gateLamp.uniforms.uEmissive.value.set(0, 0, 0);
    else this.gateLamp.uniforms.uEmissive.value.set(this.gateTarget ? 0.1 : 5, this.gateTarget ? 4 : 0.2, this.gateTarget ? 0.6 : 0.1);
    const bl = Math.sin(this.T * (this.called ? 9 : 2.4)) > 0.2 ? 9 : 0.4; this.consoleLamp.uniforms.uEmissive.value.set(this.arrived ? 0.4 : bl, this.arrived ? 6 : 0.04, this.arrived ? 1 : 0.02);
    this.lineT -= dt; this.exam.update(dt);
    if (this.kick) { const q = this.kick; q.t += dt; if (!q.hit && q.t > 0.25) { q.hit = true; this.impact(q.d); } if (q.t > 0.7) this.kick = null; }
    const glow = this.gunLying.group.visible && !this.called; if (!glow) this.uniforms.uBeam.value.w = 0;
    if (glow) { // it wants to be found
      const k = 0.78 + 0.22 * Math.sin(this.T * 2.1), near = eye.distanceTo(CRATE); this.gunLying.set(0.4 + 0.25 * Math.sin(this.T * 1.3), 15 * k); this.uniforms.uBeam.value.set(CRATE.x, 0.6, CRATE.z, 0.42 * k);
      this.uniforms.uCabPos.value.set(CRATE.x, 1.0, CRATE.z); this.uniforms.uCabCol.value.set(0.13, 1.0, 0.30).multiplyScalar(6.8 * k); this.pingT -= dt; if (this.pingT <= 0 && near < 26) { this.pingT = 3.1; this.hooks.sound('ping', CRATE); }
    }
    /* cable car */
    this.cabinDelta.set(0, 0, 0);
    if (this.called) {
      if (!this.arrived) { this.timer = Math.max(0, this.timer - dt); const f = this.timer / this.wait, z = DOCK_Z + 92 * (f * f * 0.35 + f * 0.65); this.cabin.position.set(DOCK_X, DOCK_Y + (z - DOCK_Z) * 0.03, z); this.sirenT -= dt; if (this.sirenT <= 0) { this.sirenT = 2.6; this.hooks.sound('siren', CONSOLE); } if (this.timer <= 0) { this.arrived = true; this.hooks.sound('cabin', this.cabin.position); this.cabinSolid = this.props.addStatic(this.cabinBoxes()); this.hooks.message('缆车到了。'); this.hooks.changed(); } }
      else if (this.leaving > 0) { /* driven by the finale */ }
      else { const c = this.cabin.position; if (Math.abs(player.x - c.x) < W - 0.2 && Math.abs(player.z - c.z) < D - 0.12 && player.y > c.y - 0.2) { this.leaving = 1; this.cabinSolid?.(); this.cabinSolid = null; this.hooks.sound('cabin', c); this.hooks.changed(); this.hooks.departed(); } }
      if (!this.leaving) { this.cabin.rotation.set(0, 0, 0); this.cabin.rotation.z = Math.sin(this.T * 0.9) * (this.arrived && !this.leaving ? 0.002 : 0.012); const c = this.cabin.position; this.cabinMat.uniforms.iL0.value.set(c.x, c.y + H - 0.2, c.z, 0.55); this.cabinMat.uniforms.iF.value.set(0.10, 0.5, 0, 1); this.uniforms.uCabPos.value.set(c.x, c.y + H - 0.2, c.z); this.uniforms.uCabCol.value.set(1, 0.62, 0.27).multiplyScalar(5.5); }
    } else if (!glow) this.uniforms.uCabCol.value.set(0, 0, 0);
    this.pick(eye, dir);
  }

  /** the moving gondola: distance from the dock, vertical sag, tilt towards the building, roll, lamp */
  placeCabin(dist: number, sag: number, tilt: number, roll: number, lamp: number) {
    const c = this.cabin.position, x = c.x, y = c.y, z = c.z;
    c.set(DOCK_X, DOCK_Y + dist * 0.03 + sag, DOCK_Z + dist); this.cabinDelta.set(c.x - x, c.y - y, c.z - z); this.cabin.rotation.set(-tilt, 0, roll);
    this.cabinMat.uniforms.iL0.value.set(c.x, c.y + H - 0.2, c.z, 0.55 * lamp); this.cabinMat.uniforms.iF.value.set(0.10, 0.5, 0, 1); this.uniforms.uCabPos.value.set(c.x, c.y + H - 0.2, c.z); this.uniforms.uCabCol.value.set(1, 0.62, 0.27).multiplyScalar(5.5 * lamp);
    this.bulb.uniforms.uEmissive.value.set(13 * lamp, 8.6 * lamp, 3.9 * lamp);
  }
  /** what does E do right now? */
  private pick(eye: THREE.Vector3, dir: THREE.Vector3) {
    let best = 1e9; this.focus = null;
    const consider = (p: THREE.Vector3, r: number, label: () => string | null, act: () => void, reach = 2.5) => {
      const v = p.clone().sub(eye), L = v.length(); if (L > reach + r) return; const a = v.dot(dir) / L; const off = Math.sqrt(Math.max(0, 1 - a * a)) * L; if (a < 0.4 || off > r + 0.12) return;
      const s = off + L * 0.15; if (s >= best) return; const t = label(); if (!t) return;
      if (this.props.ray(eye, v.divideScalar(L), L) < L - 0.35) return;
      best = s; const q = p.clone(); this.focus = { label: t, act, at: () => q };
    };
    for (const p of this.props.list) { if (p.gone || (p.tag !== 'fuse' && PROPS[p.type].name !== 'buzzer')) continue; if (p.p.distanceToSquared(eye) > 14) continue; consider(p.p, 0.32, () => (p.tag === 'fuse' ? '收起保险丝' : '捡起蜂鸣报警器'), () => this.pocket(p)); }
    for (const i of this.items) consider(i.p, i.r, i.label, i.act);
    for (const t of this.exam.treadles) consider(this.exam.signOf(t), 0.3, () => `读${COLOR_NAME[t.color]}色踏板上的字条`, () => this.read({ title: `${COLOR_NAME[t.color]}色踏板`, body: t.riddle.text }));
    if (this.mode === 'story' && !this.gun.owned && !this.focus) for (const p of this.props.list) {
      if (p.tag !== 'block' || p.gone || !p.body || PROPS[p.type].mass < 12 || p.p.distanceToSquared(eye) > 6.5) continue;
      const t = rayBox(eye, dir, this.props.bounds(p), 0.12); if (t === null || t > 2.1 || t >= best) continue; best = t; const at = eye.clone().addScaledVector(dir, t); this.focus = { label: '用力推开', act: () => this.heave(p, dir, eye), at: () => at };
    }
    const h = this.doors.pick(eye, dir, 2.5);
    if (h?.d.jam && h.t < 1.9 && !this.kick) { const d = h.d; this.focus = { label: `踹开 ${roomLabel(d.bay, d.row, d.side)}`, act: () => this.strike(d), at: () => V(d.cx, d.y + 0.9, d.hz), foot: true }; }
    else if (h && !h.d.jam && h.t * 0.15 + 0.12 < best) { const d: Door = h.d; this.focus = { label: `${d.target > 0.1 ? '关上' : '打开'} ${roomLabel(d.bay, d.row, d.side)}`, act: () => this.doors.toggle(d), at: () => this.doors.handle(d, eye) }; }
    if (!this.focus) { const o = this.doors.pickOpening(eye, dir, 3.2, 1.7); if (o) this.focus = { label: `${o.d.target > 0.1 ? '关上' : '打开'} ${roomLabel(o.d.bay, o.d.row, o.d.side)}`, act: () => this.doors.toggle(o.d), at: () => this.doors.handle(o.d, eye) }; }
  }
}
export { overKey };
