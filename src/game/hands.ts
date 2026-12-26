import * as THREE from 'three';
import type { HumanGeometry } from '../world/human';
import { probe } from '../world/probe';
import { SimpleAccum, type Look } from '../world/sculpt';
import type { GunModel } from './gravgun';
import { Props } from './props';

const VIEW = 0.35; // same trick as the gun: shrunk towards the eye, so nothing ever pokes through a wall
const ALU: Look = { color: [0.17, 0.18, 0.18], rough: 0.36, f0: 0.35, rust: 0.12 };
const RUBBER: Look = { color: [0.022, 0.023, 0.022], rough: 0.7, f0: 0.04 };

function torchBody() {
  const s = new SimpleAccum(), z = (r0: number, r1: number, a: number, b: number, l: Look, n = 26) => s.add(new THREE.CylinderGeometry(r0, r1, b - a, n).rotateX(-Math.PI / 2), l, new THREE.Matrix4().makeTranslation(0, 0, (a + b) / 2));
  z(0.0185, 0.0185, -0.07, 0.088, ALU); z(0.0165, 0.0195, 0.088, 0.1, RUBBER); for (let i = 0; i < 9; i++) z(0.0194, 0.0194, 0.05 - i * 0.0085, 0.054 - i * 0.0085, RUBBER);
  z(0.0185, 0.0305, -0.1, -0.07, ALU); z(0.0305, 0.0315, -0.122, -0.1, ALU); s.add(new THREE.TorusGeometry(0.029, 0.0035, 8, 30), RUBBER, new THREE.Matrix4().makeTranslation(0, 0, -0.122));
  s.box(-0.006, 0.006, 0.0165, 0.0225, -0.058, -0.036, { color: [0.35, 0.04, 0.025], rough: 0.5 });
  return s.build();
}
function torchLens() { const s = new SimpleAccum(); s.add(new THREE.CircleGeometry(0.0265, 28).rotateY(Math.PI), { color: [1, 0.96, 0.86], rough: 0.2, f0: 0.06 }, new THREE.Matrix4().makeTranslation(0, 0, -0.1195)); return s.build(); }

/** a torch, either in the first person hand or in the hand of the body */
export class Torch {
  group = new THREE.Group(); body: THREE.ShaderMaterial; lens: THREE.ShaderMaterial;
  constructor(props: Props, view: boolean) {
    this.body = props.looseMaterial(view ? { NOFLASH: '' } : {}); this.lens = props.looseMaterial({ NOFLASH: '' });
    for (const [g, m] of [[torchBody(), this.body], [torchLens(), this.lens]] as const) { const o = new THREE.Mesh(g, m); o.frustumCulled = false; this.group.add(o); }
  }
  set(on: number, l: Float32Array) { Props.lightUniforms(this.body, l); Props.lightUniforms(this.lens, l); const e = on * 26; this.lens.uniforms.uEmissive.value.set(e, e * 0.95, e * 0.82); }
}

/** the little yellow box in the fist, red eye flickering */
export class Alarm {
  group = new THREE.Group(); private m: THREE.ShaderMaterial; private eye: THREE.ShaderMaterial;
  constructor(props: Props) {
    this.m = props.looseMaterial({ NOFLASH: '' }); this.eye = props.looseMaterial({ NOFLASH: '' }); const s = new SimpleAccum(), y: Look = { color: [0.5, 0.33, 0.02], rough: 0.42, f0: 0.05, rust: 0.12 };
    s.box(-0.022, 0.024, -0.03, 0.026, -0.085, 0.045, y); s.box(-0.018, 0.02, 0.026, 0.03, -0.08, 0.04, y); s.add(new THREE.CylinderGeometry(0.015, 0.015, 0.004, 20), RUBBER, new THREE.Matrix4().makeTranslation(0.001, 0.031, -0.055)); s.add(new THREE.CylinderGeometry(0.009, 0.011, 0.01, 16), { color: [0.42, 0.02, 0.015], rough: 0.3 }, new THREE.Matrix4().makeTranslation(0.001, 0.034, 0.0));
    const e = new SimpleAccum(); e.add(new THREE.SphereGeometry(0.0065, 12, 9), { color: [1, 0.12, 0.06], rough: 0.4 }, new THREE.Matrix4().makeTranslation(0.013, 0.031, -0.027));
    for (const [g, q] of [[s.build(), this.m], [e.build(), this.eye]] as const) { const o = new THREE.Mesh(g, q); o.frustumCulled = false; this.group.add(o); }
  }
  set(t: number, l: Float32Array) { Props.lightUniforms(this.m, l); const k = t % 0.25 < 0.15 ? 34 : 1; this.eye.uniforms.uEmissive.value.set(k, k * 0.1, k * 0.05); }
}

export interface HandState { alarm: number; torch: boolean; lit: number; gun: boolean; moving: number; hidden: boolean }

/** what the left (and with the gun the right) hand is doing in first person */
export class ViewHands {
  group = new THREE.Group();
  private torch: Torch; private torchG = new THREE.Group(); private reach: THREE.Mesh; private onGun: THREE.Mesh; private onGrip: THREE.Mesh; private cloth: THREE.ShaderMaterial;
  readonly alarm: Alarm;
  private kT = 0; private kH = 0; private T = 0; private sway = new THREE.Vector2(); private last = new THREE.Vector2(); private light = new Float32Array(12);
  /** current reaching gesture */
  private go: { at: () => THREE.Vector3; t: number; dur: number } | null = null;
  /** world position the left hand is stretched to, for the body in third person */
  target: THREE.Vector3 | null = null;

  constructor(props: Props, geo: HumanGeometry, gun: GunModel) {
    this.cloth = props.looseMaterial({ NOFLASH: '', CLOTH: '' });
    const mesh = (g: THREE.BufferGeometry, p: THREE.Object3D) => { const o = new THREE.Mesh(g, this.cloth); o.frustumCulled = false; p.add(o); return o; };
    this.torch = new Torch(props, true); this.torchG.add(this.torch.group); this.alarm = new Alarm(props); this.alarm.group.position.set(0.008, 0.012, -0.015); this.torchG.add(this.alarm.group); mesh(geo.grip, this.torchG);
    this.reach = mesh(geo.reach, this.group); this.group.add(this.torchG);
    this.onGun = mesh(geo.grip, gun.group); this.onGun.position.set(-0.075, -0.035, -0.02); this.onGun.scale.setScalar(0.86); this.onGun.rotation.set(0.1, 0.12, 0.15);
    this.onGrip = mesh(geo.gripR, gun.group); this.onGrip.position.set(0, -0.088, 0.12); this.onGrip.rotation.set(1.02, 0, 0);
  }
  /** stretch the hand out to something; `at` may keep moving (a door handle) */
  touch(at: () => THREE.Vector3, dur = 0.62) { this.go = { at, t: 0, dur }; }
  get busy() { return !!this.go; }

  update(dt: number, cam: THREE.Camera, s: HandState) {
    this.T += dt;
    const e = new THREE.Euler().setFromQuaternion(cam.quaternion, 'YXZ'); let dy = e.y - this.last.x; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.sway.x += (THREE.MathUtils.clamp(dy, -0.07, 0.07) - this.sway.x) * Math.min(1, dt * 9); this.sway.y += (THREE.MathUtils.clamp(e.x - this.last.y, -0.06, 0.06) - this.sway.y) * Math.min(1, dt * 9); this.last.set(e.y, e.x);
    const go = this.go; if (go) { go.t += dt / go.dur; if (go.t >= 1) this.go = null; }
    const box = s.alarm > 0; this.torch.group.visible = !box; this.alarm.group.visible = box; if (box) this.alarm.set(s.alarm, this.light);
    const want = (s.torch || box) && !this.go ? 1 : 0; this.kT += (want - this.kT) * (1 - Math.exp(-dt * (want ? 9 : 14)));
    const hold = s.gun && !s.torch && !box && !this.go ? 1 : 0; this.kH += (hold - this.kH) * (1 - Math.exp(-dt * 12));
    probe(cam.position.x, cam.position.y, cam.position.z, this.light); Props.lightUniforms(this.cloth, this.light); this.torch.set(s.lit, this.light);
    const bob = Math.min(1, s.moving / 3), E = cam.position;
    /* torch */
    this.torchG.visible = !s.hidden && this.kT > 0.02;
    if (this.torchG.visible) {
      const d = 1 - this.kT, p = new THREE.Vector3(-0.205 + this.sway.x * 0.6 + Math.cos(this.T * 6) * 0.004 * bob, -0.165 + this.sway.y * 0.5 - d * 0.32 + Math.abs(Math.sin(this.T * 6)) * 0.006 * bob + Math.sin(this.T * 1.3) * 0.002, -0.42 + d * 0.1);
      this.torchG.scale.setScalar(VIEW); this.torchG.position.copy(p).multiplyScalar(VIEW).applyQuaternion(cam.quaternion).add(E);
      this.torchG.quaternion.copy(cam.quaternion).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.09 - d * 0.7 + this.sway.y, -0.13 + this.sway.x * 1.4, 0.1)));
    }
    /* hand on the side handle of the gun slides away when it is needed elsewhere */
    this.onGun.visible = this.kH > 0.03; this.onGun.position.set(-0.075 - (1 - this.kH) * 0.16, -0.035 - (1 - this.kH) * 0.22, -0.02 + (1 - this.kH) * 0.1);
    /* reaching */
    this.target = null; this.reach.visible = false;
    if (this.go) {
      const t = this.go.t, k = t < 0.32 ? THREE.MathUtils.smootherstep(t, 0, 0.32) : 1 - THREE.MathUtils.smootherstep(t, 0.58, 1), at = this.go.at(); this.target = at.clone();
      const home = new THREE.Vector3(-0.3, -0.5, -0.12).applyQuaternion(cam.quaternion).add(E), v = at.clone().sub(E), L = v.length(); if (L > 0.66) v.multiplyScalar(0.66 / L);
      const tip = home.clone().lerp(v.add(E), k), shoulder = new THREE.Vector3(-0.26, -0.42, 0.18).applyQuaternion(cam.quaternion).add(E);
      const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(shoulder, tip, new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion))).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0.35 - 0.35 * k)));
      const h = tip.sub(new THREE.Vector3(0, -0.018, -0.112).applyQuaternion(q));
      this.reach.visible = !s.hidden; this.reach.scale.setScalar(VIEW); this.reach.quaternion.copy(q); this.reach.position.copy(h.sub(E).multiplyScalar(VIEW).add(E));
    }
  }
}
