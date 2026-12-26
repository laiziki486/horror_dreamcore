import * as THREE from 'three';
import { SimpleAccum, type Look } from '../world/sculpt';
import { PROPS } from '../world/propdefs';
import { probe } from '../world/probe';
import type { Door, Doors } from './doors';
import type { Monster } from './monster';
import { Props, type Prop } from './props';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const RANGE = 11, HOLD = 2.7, PUNT = 7;
const VIEW = 0.35; // the view model is shrunk towards the eye: same picture, never pokes through walls

const PAINT: Look = { color: [0.12, 0.165, 0.14], rough: 0.42, f0: 0.05, rust: 0.45 };
const STEEL: Look = { color: [0.26, 0.27, 0.26], rough: 0.32, f0: 0.4, rust: 0.3 };
const DARK: Look = { color: [0.03, 0.032, 0.031], rough: 0.55, f0: 0.04 };
const COPPER: Look = { color: [0.42, 0.19, 0.09], rough: 0.3, f0: 0.5 };
const TAPE: Look = { color: [0.235, 0.185, 0.05], rough: 0.65 };

function gunBody(): THREE.BufferGeometry {
  const s = new SimpleAccum(), M = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)).setPosition(x, y, z);
  const tubeZ = (r0: number, r1: number, z0: number, z1: number, look: Look, seg = 28) => s.add(new THREE.CylinderGeometry(r0, r1, z1 - z0, seg).rotateX(-Math.PI / 2), look, M(0, 0, (z0 + z1) / 2));
  // motor housing of an old drill, turned and vented
  tubeZ(0.04, 0.04, 0.0, 0.15, PAINT); tubeZ(0.034, 0.04, 0.15, 0.178, PAINT); tubeZ(0.04, 0.031, -0.03, 0.0, PAINT);
  for (const z of [0.012, 0.075, 0.14]) s.add(new THREE.TorusGeometry(0.0405, 0.0032, 8, 32), STEEL, M(0, 0, z));
  for (let i = 0; i < 12; i++) { const a = (i / 12) * 6.283; s.box(-0.0022, 0.0022, 0.0385, 0.0412, 0.088, 0.128, DARK, M(0, 0, 0, 0, 0, a)); }
  // round gauge at the back, facing the holder
  tubeZ(0.024, 0.024, 0.178, 0.188, STEEL); s.add(new THREE.CircleGeometry(0.02, 24), { color: [0.5, 0.52, 0.42], rough: 0.4 }, M(0, 0, 0.1885)); s.box(-0.0008, 0.0008, 0, 0.016, 0.189, 0.1895, { color: [0.4, 0.03, 0.02], rough: 0.5 }, M(0, 0, 0, 0, 0, -0.7)); for (let i = 0; i < 7; i++) s.box(-0.0005, 0.0005, 0.0145, 0.0185, 0.1887, 0.189, DARK, M(0, 0, 0, 0, 0, 1.4 - i * 0.46));
  // ballast from a lamp, strapped along the top
  s.box(-0.015, 0.015, 0.042, 0.068, 0.018, 0.135, { color: [0.34, 0.36, 0.32], rough: 0.4, f0: 0.06, rust: 0.45 }); s.add(new THREE.CylinderGeometry(0.0085, 0.0085, 0.1, 14).rotateX(Math.PI / 2), { color: [0.2, 0.21, 0.19], rough: 0.4, f0: 0.2 }, M(0.026, 0.045, 0.075)); for (const z of [0.045, 0.108]) s.add(new THREE.TorusGeometry(0.0435, 0.0036, 6, 32).scale(1, 1.32, 2.2), TAPE, M(0, 0.0135, z));
  // pistol grip, guard, trigger
  s.add(new THREE.CylinderGeometry(0.0165, 0.02, 0.115, 16).scale(0.86, 1, 1.25), DARK, M(0, -0.085, 0.118, 0.26)); s.wire([V(0, -0.038, 0.06), V(0, -0.07, 0.055), V(0, -0.085, 0.078), V(0, -0.082, 0.1)], 0.0035, STEEL, 18, 6); s.box(-0.004, 0.004, -0.068, -0.04, 0.078, 0.084, STEEL);
  // side handle
  s.rod(V(-0.036, -0.012, -0.012), V(-0.075, -0.035, -0.012), 0.0065, STEEL, 10); s.rod(V(-0.075, -0.035, 0.03), V(-0.075, -0.035, -0.068), 0.0165, DARK, 16);
  // barrel, coil, collar
  tubeZ(0.021, 0.021, -0.17, -0.03, STEEL, 22); for (let i = 0; i < 11; i++) s.add(new THREE.TorusGeometry(0.0265, 0.0044, 8, 28), COPPER, M(0, 0, -0.046 - i * 0.0095));
  tubeZ(0.04, 0.046, -0.186, -0.162, PAINT); s.add(new THREE.TorusGeometry(0.045, 0.004, 8, 32), STEEL, M(0, 0, -0.187));
  for (let i = 0; i < 3; i++) { const a = (i / 3) * 6.283 + 0.5; s.rod(V(Math.cos(a) * 0.034, Math.sin(a) * 0.034, -0.02), V(Math.cos(a) * 0.034, Math.sin(a) * 0.034, -0.165), 0.0032, STEEL, 6); }
  // cables
  s.wire([V(0.012, 0.062, 0.13), V(0.034, 0.075, 0.09), V(0.043, 0.045, -0.03), V(0.036, 0.02, -0.158)], 0.0036, DARK, 30, 7); s.wire([V(-0.01, 0.062, 0.03), V(-0.02, 0.06, -0.03), V(-0.026, 0.03, -0.158)], 0.003, { color: [0.26, 0.028, 0.02], rough: 0.5 }, 24, 7); s.wire([V(0.01, -0.02, 0.176), V(0.03, -0.04, 0.215), V(0.06, -0.12, 0.25), V(0.09, -0.26, 0.26)], 0.0055, DARK, 26, 8);
  return s.build();
}
function clawGeo() {
  const s = new SimpleAccum();
  s.box(-0.009, 0.009, 0, 0.055, -0.012, 0.004, STEEL, new THREE.Matrix4().makeRotationX(-0.5)); s.box(-0.007, 0.007, 0, 0.075, -0.008, 0.004, PAINT, new THREE.Matrix4().makeRotationX(-1.35).setPosition(0, 0.046, -0.026)); s.box(-0.006, 0.006, 0, 0.035, -0.006, 0.003, STEEL, new THREE.Matrix4().makeRotationX(-2.15).setPosition(0, 0.062, -0.098));
  s.add(new THREE.SphereGeometry(0.0085, 12, 8), { color: [0.62, 1, 0.72], rough: -5 }, new THREE.Matrix4().makeTranslation(0, 0.045, -0.13));
  return s.build();
}
function coreGeo() { const s = new SimpleAccum(); s.add(new THREE.TorusGeometry(0.027, 0.0055, 10, 30), { color: [0.7, 1, 0.78], rough: 0.4 }, new THREE.Matrix4().makeTranslation(0, 0, -0.205)); s.add(new THREE.SphereGeometry(0.014, 16, 12), { color: [0.7, 1, 0.78], rough: 0.4 }, new THREE.Matrix4().makeTranslation(0, 0, -0.205)); return s.build(); }

/** view model + the same object lying in the world before it is picked up */
export class GunModel {
  group = new THREE.Group();
  claws: THREE.Object3D[] = [];
  body: THREE.ShaderMaterial; core: THREE.ShaderMaterial;
  constructor(props: Props, view: boolean) {
    this.body = props.looseMaterial(view ? { NOFLASH: '' } : {}); this.core = props.looseMaterial(view ? { NOFLASH: '' } : {});
    const add = (g: THREE.BufferGeometry, m: THREE.Material, p: THREE.Object3D) => { const o = new THREE.Mesh(g, m); o.frustumCulled = false; p.add(o); return o; };
    add(gunBody(), this.body, this.group); add(coreGeo(), this.core, this.group);
    const cg = clawGeo();
    for (let i = 0; i < 3; i++) { const h = new THREE.Group(); h.rotation.z = (i / 3) * Math.PI * 2; const c = new THREE.Group(); c.position.set(0, 0.041, -0.18); add(cg, this.body, c); h.add(c); this.group.add(h); this.claws.push(c); }
  }
  set(open: number, glow: number) { for (const c of this.claws) c.rotation.x = 0.1 + open * 0.55; this.core.uniforms.uEmissive.value.set(glow, glow, glow); }
}

export type Target = { kind: 'prop'; p: Prop } | { kind: 'monster' } | { kind: 'door'; d: Door } | null;

export class GravGun {
  owned = false;
  target: Target = null;
  held: Target = null;
  pulling = false;
  group = new THREE.Group();
  private model: GunModel;
  private open = 0; private glow = 2; private kick = 0; private cool = 0; private lostT = 0; private draw = 0;
  private relQ = new THREE.Quaternion();
  private light = new Float32Array(12);
  private sway = new THREE.Vector2(); private lastYaw = 0; private lastPitch = 0;
  private beam: THREE.Mesh; private beamPos: Float32Array; private beamMat: THREE.ShaderMaterial;
  private T = 0;
  /** cutscene override: beam on a given point, no aiming */
  cine: { at: THREE.Vector3 | null; on: boolean } | null = null;
  /** muzzle of the gun in the hands of the body (third person) */
  muzzle: THREE.Vector3 | null = null;
  recoil() { this.kick = 1; }
  get view() { return this.model; }
  onSound: (k: 'grab' | 'drop' | 'launch' | 'dry' | 'pull', x?: number) => void = () => {};
  onLaunch: (t: Target) => void = () => {};
  private static STR = 3; private static SEG = 44;

  constructor(private props: Props, private doors: Doors, private monster: () => Monster | null) {
    this.model = new GunModel(props, true);
    this.group.add(this.model.group); this.group.visible = false;
    const n = GravGun.STR * (GravGun.SEG + 1) * 2, g = new THREE.BufferGeometry(); this.beamPos = new Float32Array(n * 3);
    const uv = new Float32Array(n * 2), ix: number[] = [];
    for (let s = 0; s < GravGun.STR; s++) for (let i = 0; i <= GravGun.SEG; i++) { const b = (s * (GravGun.SEG + 1) + i) * 2; uv.set([i / GravGun.SEG, 0, i / GravGun.SEG, 1], b * 2); if (i < GravGun.SEG) ix.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
    g.setAttribute('position', new THREE.BufferAttribute(this.beamPos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(ix);
    this.beamMat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uK: { value: 0 }, uT: { value: 0 } },
      vertexShader: 'out vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'precision highp float; in vec2 vU; out vec4 o; uniform float uK, uT; void main(){ float e = 1.0 - abs(vU.y * 2.0 - 1.0); float c = smoothstep(0.0, 1.0, e); float p = 0.55 + 0.45 * sin(vU.x * 26.0 - uT * 22.0); o = vec4(vec3(0.42, 1.0, 0.62) * c * c * p * uK * 2.4, 1.0); }' });
    this.beam = new THREE.Mesh(g, this.beamMat); this.beam.frustumCulled = false; this.beam.visible = false;
  }
  get objects() { return [this.group, this.beam]; }
  equip(on: boolean) { this.owned = on; this.draw = 0; if (!on) { this.held = null; this.target = null; } this.group.visible = on; }

  private posOf(t: Target): THREE.Vector3 | null { return !t ? null : t.kind === 'prop' ? t.p.p : t.kind === 'monster' ? this.monster()?.center ?? null : null; }
  private radius(t: Target) { return t?.kind === 'prop' ? PROPS[t.p.type].r : 0.7; }

  private seek(eye: THREE.Vector3, dir: THREE.Vector3): Target {
    let best: Target = null, bs = 1e9;
    const test = (c: THREE.Vector3, r: number, t: Target, slack = 0) => {
      const v = c.clone().sub(eye), d = v.dot(dir); if (d < 0.2 || d > RANGE + r) return;
      const off = Math.sqrt(Math.max(0, v.lengthSq() - d * d)); if (off > Math.min(r, 0.75) * 0.85 + 0.05 + d * 0.035) return;
      const s = off / (0.2 + r) + d * 0.09; if (s >= bs) return;
      const L = v.length(); if (this.props.ray(eye, v.divideScalar(L), L) < L - Math.max(0.12, r * 0.8, slack)) return;
      bs = s; best = t;
    };
    for (const p of this.props.list) if (p.body && !p.gone && p.p.distanceToSquared(eye) < 200) test(p.p, PROPS[p.type].r, { kind: 'prop', p }, p.tag === 'fuse' ? 0.55 : 0);
    const m = this.monster(); if (m?.grabbable) test(m.center, 0.75, { kind: 'monster' });
    if (!best) { const h = this.doors.pick(eye, dir, 5); if (h && this.props.ray(eye, dir, 5) > h.t - 0.2) best = { kind: 'door', d: h.d }; }
    return best;
  }

  /** right button / G */
  attract(on: boolean) {
    if (!this.owned) return;
    if (!on) { this.pulling = false; return; }
    if (this.held) { this.drop(); return; }
    this.pulling = true;
    if (this.target && this.target.kind !== 'door') this.onSound('pull'); else this.onSound('dry');
  }
  drop() {
    const h = this.held; this.held = null; this.pulling = false; if (!h) return;
    if (h.kind === 'prop') { this.props.setHeld(h.p, false); const v = h.p.body!.linvel(); h.p.body!.setLinvel({ x: v.x * 0.4, y: v.y * 0.4, z: v.z * 0.4 }, true); }
    else if (h.kind === 'monster') this.monster()?.release();
    this.onSound('drop');
  }
  private take(t: Target, camQ: THREE.Quaternion) {
    if (!t || t.kind === 'door') return;
    this.held = t; this.pulling = false; this.lostT = 0;
    if (t.kind === 'prop') { this.props.setHeld(t.p, true); this.relQ.copy(yawOnly(camQ)).invert().multiply(t.p.q); }
    else { this.monster()!.grab(); }
    this.onSound('grab');
  }
  /** left button */
  launch(eye: THREE.Vector3, dir: THREE.Vector3) {
    if (!this.owned || this.cool > 0) return;
    this.cool = 0.38;
    const t = this.held ?? this.target;
    const c = this.posOf(t);
    if (!t || (!this.held && t.kind !== 'door' && (!c || c.distanceTo(eye) > PUNT + this.radius(t)))) { this.onSound('dry'); this.kick = 0.25; return; }
    this.held = null; this.pulling = false; this.kick = 1; this.onSound('launch');
    if (t.kind === 'door') this.doors.toggle(t.d, undefined, true);
    else if (t.kind === 'monster') { const m = this.monster()!; if (!m.rigid) m.grab(); m.release(dir.clone().multiplyScalar(21).add(V(0, 2.2, 0))); }
    else {
      const p = t.p, d = PROPS[p.type]; this.props.setHeld(p, false);
      const sp = d.mass > 20 ? 14.5 : d.mass > 8 ? 19 : 25, b = p.body!;
      b.setLinvel({ x: dir.x * sp, y: dir.y * sp + 0.8, z: dir.z * sp }, true); b.setAngvel({ x: (Math.random() - 0.5) * 9, y: (Math.random() - 0.5) * 9, z: (Math.random() - 0.5) * 9 }, true); p.airborne = 1.4;
    }
    this.onLaunch(t);
  }

  update(dt: number, cam: THREE.PerspectiveCamera, moving: number) {
    if (!this.owned) { this.group.visible = false; this.beam.visible = false; return; }
    this.T += dt; this.cool -= dt; this.kick *= Math.exp(-dt * 9); this.draw = Math.min(1, this.draw + dt * 2.6);
    const eye = cam.position, dir = V(0, 0, -1).applyQuaternion(cam.quaternion);
    const h = this.held;
    if (h && ((h.kind === 'prop' && h.p.gone) || (h.kind === 'monster' && !this.monster()?.alive))) this.held = null;
    if (!this.held && !this.cine) this.target = this.seek(eye, dir); else this.target = null;
    if (this.pulling && this.target && this.target.kind !== 'door') {
      const c = this.posOf(this.target)!, d = c.distanceTo(eye);
      if (d < HOLD + this.radius(this.target)) this.take(this.target, cam.quaternion);
      else if (this.target.kind === 'prop') { const b = this.target.p.body!, m = PROPS[this.target.p.type].mass, v = eye.clone().sub(c).normalize().multiplyScalar(m > 20 ? 5 : 9.5); v.y += 1.2; const o = b.linvel(), k = 1 - Math.exp(-dt * 7); b.setLinvel({ x: o.x + (v.x - o.x) * k, y: o.y + (v.y - o.y) * k, z: o.z + (v.z - o.z) * k }, true); }
      else this.take(this.target, cam.quaternion); // the creature is snatched from any distance
    }
    if (this.held) {
      const r = this.radius(this.held), c = this.posOf(this.held)!;
      let dist = this.held.kind === 'monster' ? 2.1 : 0.95 + r * 1.05;
      const wall = this.props.ray(eye, dir, dist + r); if (wall < dist + r * 0.7) dist = Math.max(0.6, wall - r * 0.7);
      const goal = eye.clone().addScaledVector(dir, dist); goal.y -= this.held.kind === 'monster' ? 0.25 : 0.12;
      const e = goal.sub(c), body = this.held.kind === 'prop' ? this.held.p.body! : this.monster()!.rigid!;
      const v = e.clone().multiplyScalar(13); if (v.length() > 15) v.setLength(15);
      body.setLinvel(v, true);
      if (this.held.kind === 'prop') turnTo(body, yawOnly(cam.quaternion).multiply(this.relQ)); else turnTo(body, new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.sin(this.T * 3) * 0.25, Math.atan2(dir.x, dir.z) + Math.PI + Math.sin(this.T * 2.1) * 0.5, Math.sin(this.T * 4.3) * 0.2, 'YXZ')));
      this.lostT = e.length() > 1.9 ? this.lostT + dt : 0; if (this.lostT > 0.7) this.drop();
    }
    /* view model */
    const active = !!this.held || this.pulling || !!this.cine?.on, ready = !!this.target && this.target.kind !== 'door';
    this.open += ((active ? 1 : ready ? 0.55 : 0) - this.open) * Math.min(1, dt * 12); this.glow += ((active ? 9 + Math.sin(this.T * 40) * 1.2 : ready ? 5 : 2.2) + this.kick * 26 - this.glow) * Math.min(1, dt * 18);
    this.model.set(this.open, this.glow);
    const e = new THREE.Euler().setFromQuaternion(cam.quaternion, 'YXZ'); let dy = e.y - this.lastYaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); this.sway.x += (THREE.MathUtils.clamp(dy * 1.1, -0.06, 0.06) - this.sway.x) * Math.min(1, dt * 9); this.sway.y += (THREE.MathUtils.clamp((e.x - this.lastPitch) * 1.1, -0.05, 0.05) - this.sway.y) * Math.min(1, dt * 9); this.lastYaw = e.y; this.lastPitch = e.x;
    const bob = Math.min(1, moving / 3), jig = active ? 0.0016 : 0, up = 1 - (1 - this.draw) * (1 - this.draw);
    const off = V(0.19 + this.sway.x * 0.7 + Math.sin(this.T * 6) * 0.004 * bob + (Math.random() - 0.5) * jig, -0.158 + this.sway.y * 0.5 - (1 - up) * 0.3 + Math.abs(Math.cos(this.T * 6)) * 0.006 * bob + Math.sin(this.T * 1.4) * 0.0018 + (Math.random() - 0.5) * jig, -0.44 + this.kick * 0.085);
    const mg = this.model.group; mg.scale.setScalar(VIEW); mg.position.copy(off).multiplyScalar(VIEW).applyQuaternion(cam.quaternion).add(eye);
    mg.quaternion.copy(cam.quaternion).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.045 + this.kick * 0.2 + this.sway.y * 1.4 - (1 - up) * 0.8, 0.085 + this.sway.x * 1.6, 0.03 - this.sway.x)));
    this.group.visible = true; this.group.updateMatrixWorld(true);
    probe(eye.x, eye.y, eye.z, this.light); Props.lightUniforms(this.model.body, this.light); Props.lightUniforms(this.model.core, this.light);
    /* beam */
    const bt = this.held ?? (this.pulling && ready ? this.target : null), bc = this.cine?.at ?? this.posOf(bt);
    this.beam.visible = !!bc;
    if (bc) {
      const a = this.muzzle?.clone() ?? V(0, 0, -0.3).applyMatrix4(mg.matrixWorld), n = GravGun.SEG, L = a.distanceTo(bc), mid = a.clone().addScaledVector(dir, L * 0.55), side = V(1, 0, 0).applyQuaternion(cam.quaternion), upv = V(0, 1, 0).applyQuaternion(cam.quaternion);
      for (let s = 0; s < GravGun.STR; s++) for (let i = 0; i <= n; i++) {
        const f = i / n, g = Math.sin(f * Math.PI), p = a.clone().multiplyScalar((1 - f) * (1 - f)).addScaledVector(mid, 2 * f * (1 - f)).addScaledVector(bc, f * f), w = 0.045 * g * (0.35 + 0.65 * f);
        const ph = f * (5.5 + s * 1.7) - this.T * (10 + s * 3) + s * 2.1; p.addScaledVector(side, (Math.sin(ph) + 0.35 * Math.sin(ph * 2.3 + 1)) * w).addScaledVector(upv, (Math.cos(ph * 1.07) + 0.35 * Math.sin(ph * 1.9)) * w);
        const t = p.clone().sub(eye).cross(i < n ? bc.clone().sub(a) : bc.clone().sub(a)).normalize().multiplyScalar((0.0016 + 0.009 * f) * (1 + s * 0.5)), o = (s * (n + 1) + i) * 6;
        this.beamPos[o] = p.x + t.x; this.beamPos[o + 1] = p.y + t.y; this.beamPos[o + 2] = p.z + t.z; this.beamPos[o + 3] = p.x - t.x; this.beamPos[o + 4] = p.y - t.y; this.beamPos[o + 5] = p.z - t.z;
      }
      this.beam.geometry.attributes.position.needsUpdate = true; this.beamMat.uniforms.uK.value = this.held ? 0.8 : 1.3; this.beamMat.uniforms.uT.value = this.T;
    }
  }
}
function yawOnly(q: THREE.Quaternion) { const e = new THREE.Euler().setFromQuaternion(q, 'YXZ'); return new THREE.Quaternion().setFromEuler(new THREE.Euler(0, e.y, 0)); }
function turnTo(b: { rotation(): { x: number; y: number; z: number; w: number }; setAngvel(v: { x: number; y: number; z: number }, w: boolean): void }, want: THREE.Quaternion) {
  const r = b.rotation(), d = want.clone().multiply(new THREE.Quaternion(r.x, r.y, r.z, r.w).invert()); if (d.w < 0) d.set(-d.x, -d.y, -d.z, -d.w);
  const a = 2 * Math.acos(Math.min(1, d.w)), s = Math.sqrt(Math.max(1e-9, 1 - d.w * d.w)), k = Math.min(9, a * 9) / s;
  b.setAngvel({ x: d.x * k, y: d.y * k, z: d.z * k }, true);
}
