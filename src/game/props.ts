import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { Building } from '../world/building';
import { BAYS, ENTRY_BAY, PLACES, ROOF_Y, ROW_MAX, ROW_MIN, backInfo, bayIndexAt, hash, moduleFor, rowAt, rowY } from '../world/layout';
import { BACK_SHIFT, CORR_Z0, DEPTH, DOOR_H, DOOR_W, MOD, MODULES, type Solid } from '../world/modules';
import { mulberry } from '../world/noise';
import { BARRICADE, PILES, special } from './plan';
import { PROP, PROPS } from '../world/propdefs';
import { probe } from '../world/probe';
import { platformFrag, platformVert } from '../render/platform.glsl';
import type { Door, Doors } from './doors';

/* collision groups */
const G = { STATIC: 1, BIG: 2, SMALL: 4, PLAYER: 8, DOOR: 16, CREATURE: 32 };
const grp = (member: number, filter: number) => ((member << 16) | filter) >>> 0;
const ALL = 0xffff;

export interface Prop {
  id: number; type: number;
  p: THREE.Vector3; q: THREE.Quaternion;
  body: RAPIER.RigidBody | null;
  gone: boolean; held: boolean;
  slot: number;
  light: Float32Array;
  /** front room / back room / corridor or outdoors: decides visibility */
  zone: 0 | 1 | 2;
  tag?: string;
  airborne: number;
  /** time of its last knock, so a rolling thing does not machine-gun */
  hush: number;
  /** tossed by the player's bare hands; landing draws the monster at a trot within 20m */
  thrown?: boolean;
}

type Spec = [type: string, x: number, y: number, z: number, yaw: number, tilt?: number];

const _m = new THREE.Matrix4(), _s = new THREE.Vector3(1, 1, 1), _e = new THREE.Euler(), _v = new THREE.Vector3(), _q = new THREE.Quaternion();

export class Props {
  group = new THREE.Group();
  world!: RAPIER.World;
  private events!: RAPIER.EventQueue;
  list: Prop[] = [];
  private meshes: THREE.InstancedMesh[] = [];
  private attrs: THREE.InstancedBufferAttribute[][] = [];
  private drawn: Prop[][] = PROPS.map(() => []);
  private cells = new Map<number, { body: RAPIER.RigidBody; seen: number }>();
  private doorBodies = new Map<Door, RAPIER.RigidBody>();
  private cellDoors = new Map<number, Door[]>();
  private byCollider = new Map<number, Prop>();
  private capsule!: RAPIER.RigidBody;
  private shadow!: RAPIER.RigidBody;
  private acc = 0; private scan = 0; private clock = 0;
  private lastCam = new THREE.Vector3(1e9, 0, 0);
  private dirtyTypes = new Set<number>();
  onImpact: (p: Prop, strength: number) => void = () => {};
  onLost: (p: Prop) => void = () => {};
  onPop: (p: Prop) => void = () => {};
  material!: THREE.ShaderMaterial;
  /** draw distance factor, lowered by the quality presets */
  reach = 1;

  constructor(private uniforms: Record<string, THREE.IUniform>, private doors: Doors) {}

  static async load() { await RAPIER.init(); }

  /** non-instanced variant of the prop material (gates, consoles, the cabin, the view model) */
  looseMaterial(defines: Record<string, string> = {}) {
    return new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: platformVert, fragmentShader: platformFrag, defines: { SIMPLE: '', DYNPROP: '', ...defines },
      uniforms: { ...this.uniforms, uEmissive: { value: new THREE.Vector3() }, iL0: { value: new THREE.Vector4() }, iL1: { value: new THREE.Vector4() }, iF: { value: new THREE.Vector4(0, 0, 0, -1) } },
    });
  }
  static lightUniforms(m: THREE.ShaderMaterial, l: Float32Array) {
    m.uniforms.iL0.value.fromArray(l, 0); m.uniforms.iL1.value.fromArray(l, 4); m.uniforms.iF.value.fromArray(l, 8);
  }

  init(platformSolids: Solid[]) {
    this.world = new RAPIER.World({ x: 0, y: -13.5, z: 0 });
    this.world.timestep = 1 / 60;
    this.events = new RAPIER.EventQueue(true);
    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: platformVert, fragmentShader: platformFrag, defines: { SIMPLE: '', DYNPROP: '' },
      uniforms: { ...this.uniforms, uEmissive: { value: new THREE.Vector3() } },
    });
    PROPS.forEach((d) => {
      const im = new THREE.InstancedMesh(d.geo, this.material, d.cap);
      const at = ['iL0', 'iL1', 'iF'].map((n) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(d.cap * 4), 4); d.geo.setAttribute(n, a); return a; });
      im.count = 0; im.frustumCulled = false; im.matrixAutoUpdate = false;
      this.meshes.push(im); this.attrs.push(at); this.group.add(im);
    });
    const fixed = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    for (const s of [...platformSolids, ...Building.shellSolids()]) this.box(fixed, s);
    this.capsule = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 1, 26));
    this.world.createCollider(RAPIER.ColliderDesc.capsule(0.62, 0.27).setCollisionGroups(grp(G.PLAYER, G.SMALL)), this.capsule);
    this.shadow = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -400, 0));
    this.world.createCollider(RAPIER.ColliderDesc.capsule(0.55, 0.26).setCollisionGroups(grp(G.CREATURE, G.SMALL | G.BIG)), this.shadow);
    this.populate();
  }
  /** kinematic stand-in of the walking creature */
  creatureShadow(p: THREE.Vector3 | null) {
    if (!p) { this.shadow.setTranslation({ x: 0, y: -400, z: 0 }, false); return; }
    const t = this.shadow.translation();
    if (Math.abs(t.y - p.y) > 20 || Math.abs(t.x - p.x) > 5) this.shadow.setTranslation({ x: p.x, y: p.y + 0.85, z: p.z }, true);
    else this.shadow.setNextKinematicTranslation({ x: p.x, y: p.y + 0.85, z: p.z });
  }
  /** extra static collider (gate, dock); returns a disposer */
  addStatic(list: Solid[]): () => void { const b = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed()); for (const s of list) this.box(b, s); return () => this.world.removeRigidBody(b); }

  private box(body: RAPIER.RigidBody, s: Solid) {
    const h = [(s.max[0] - s.min[0]) / 2, (s.max[1] - s.min[1]) / 2, (s.max[2] - s.min[2]) / 2];
    if (Math.min(...h) < 1e-4) return;
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(h[0], h[1], h[2]).setTranslation(s.min[0] + h[0], s.min[1] + h[1], s.min[2] + h[2]).setFriction(0.8).setCollisionGroups(grp(G.STATIC, ALL)), body);
  }

  /* ---------------------------------------------------------------- streaming of the static world */
  private cellKey(b: number, r: number) { return (r - ROW_MIN + 2) * 512 + b; }
  private ensure(b: number, r: number) {
    if (b < 0 || b >= BAYS.length || r < ROW_MIN || r > ROW_MAX + 1) return;
    const k = this.cellKey(b, r), c = this.cells.get(k);
    if (c) { c.seen = this.clock; return; }
    const s: Solid[] = [];
    if (r > ROW_MAX) Building.roofSolids(b, s); else Building.cellSolids(b, r, s);
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    for (const q of s) this.box(body, q);
    this.cells.set(k, { body, seen: this.clock });
    if (r <= ROW_MAX) {
      const ds: Door[] = [];
      for (const side of [0, 1] as const) {
        const d = this.doors.get(b, r, side);
        if (!d || d.broken) continue;
        const db = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
        this.world.createCollider(RAPIER.ColliderDesc.cuboid(DOOR_W / 2, DOOR_H / 2, 0.021).setTranslation(-DOOR_W / 2, DOOR_H / 2, -0.021).setCollisionGroups(grp(G.DOOR, G.BIG | G.SMALL | G.CREATURE)), db);
        this.doorBodies.set(d, db); this.poseDoor(d, true); ds.push(d);
      }
      this.cellDoors.set(k, ds);
    }
  }
  poseDoor(d: Door, now = false) {
    const b = this.doorBodies.get(d); if (!b) return;
    if (d.broken) { b.setTranslation({ x: d.hx, y: -500, z: d.hz }, false); return; }
    const a = (d.angle + (d.side ? Math.PI : 0)) / 2, q = { x: 0, y: Math.sin(a), z: 0, w: Math.cos(a) }, t = { x: d.hx, y: d.y, z: d.hz };
    if (now) { b.setTranslation(t, true); b.setRotation(q, true); } else { b.setNextKinematicTranslation(t); b.setNextKinematicRotation(q); }
  }
  private around(p: THREE.Vector3, reach = 1) {
    if (p.z > 3 || p.z < -DEPTH - 3) return;
    const b = Math.max(0, Math.min(BAYS.length - 1, bayIndexAt(p.x))), r = p.y > ROOF_Y - 1 ? ROW_MAX + 1 : rowAt(p.y + 0.1);
    for (let i = b - reach; i <= b + reach; i++) for (let j = r - 1; j <= r + 1; j++) this.ensure(i, j);
  }
  private prune() {
    for (const [k, c] of this.cells) if (this.clock - c.seen > 4) {
      this.world.removeRigidBody(c.body); this.cells.delete(k);
      for (const d of this.cellDoors.get(k) ?? []) { const b = this.doorBodies.get(d); if (b) this.world.removeRigidBody(b); this.doorBodies.delete(d); }
      this.cellDoors.delete(k);
    }
  }

  /* ---------------------------------------------------------------- bodies */
  wake(p: Prop): RAPIER.RigidBody {
    if (p.body) return p.body;
    const d = PROPS[p.type];
    this.around(p.p);
    const desc = RAPIER.RigidBodyDesc.dynamic().setTranslation(p.p.x, p.p.y, p.p.z).setRotation(p.q).setLinearDamping(d.float ? 1.6 : 0.06).setAngularDamping(d.float ? 2 : 0.35).setCcdEnabled(!!d.small || d.mass < 6);
    if (d.float) desc.setGravityScale(0);
    const b = this.world.createRigidBody(desc);
    let vol = 0;
    const vols = d.cols.map((c) => { const v = c.k === 'box' ? 8 * c.h[0] * c.h[1] * c.h[2] : c.k === 'cyl' ? 6.283 * c.r * c.r * c.hh : 4.19 * c.r ** 3; vol += v; return v; });
    d.cols.forEach((c, i) => {
      const cd = c.k === 'box' ? RAPIER.ColliderDesc.cuboid(...c.h) : c.k === 'cyl' ? RAPIER.ColliderDesc.cylinder(c.hh, c.r) : RAPIER.ColliderDesc.ball(c.r);
      if (c.at) cd.setTranslation(...c.at);
      if (c.k === 'cyl' && c.axis === 'z') cd.setRotation({ x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 });
      cd.setMass((d.mass * vols[i]) / vol).setFriction(d.sound === 'soft' ? 0.8 : 0.6).setRestitution(d.name === 'ball' ? 0.72 : d.name === 'balloon' ? 0.5 : d.sound === 'metal' ? 0.18 : 0.1);
      cd.setCollisionGroups(grp(d.small ? G.SMALL : G.BIG, ALL)).setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(d.mass * 130);
      this.byCollider.set(this.world.createCollider(cd, b).handle, p);
    });
    if (!d.float) b.sleep();
    p.body = b;
    return b;
  }
  private sleepAway(p: Prop) {
    const b = p.body; if (!b) return;
    for (let i = 0; i < b.numColliders(); i++) this.byCollider.delete(b.collider(i).handle);
    this.world.removeRigidBody(b); p.body = null;
  }
  setHeld(p: Prop, on: boolean) {
    p.held = on;
    const b = this.wake(p), d = PROPS[p.type];
    b.setGravityScale(on || d.float ? 0 : 1, true); b.setLinearDamping(on ? 2 : d.float ? 1.6 : 0.06); b.setAngularDamping(on ? 6 : d.float ? 2 : 0.35);
    for (let i = 0; i < b.numColliders(); i++) b.collider(i).setCollisionGroups(grp(d.small ? G.SMALL : G.BIG, on ? ALL & ~G.PLAYER : ALL));
  }
  remove(p: Prop) { p.gone = true; p.held = false; this.sleepAway(p); if (p.slot >= 0) { const i = p.slot, t = p.type; p.slot = -1; _m.makeScale(0, 0, 0).setPosition(0, -500, 0); this.meshes[t].setMatrixAt(i, _m); this.dirtyTypes.add(t); } }

  /** creature body used while it is held or flying */
  makeCreatureBody(p: THREE.Vector3) {
    this.around(p, 2);
    const b = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(p.x, p.y + 0.95, p.z).setLinearDamping(0.1).setAngularDamping(0.9).setCcdEnabled(true));
    this.world.createCollider(RAPIER.ColliderDesc.capsule(0.5, 0.26).setMass(52).setFriction(0.9).setCollisionGroups(grp(G.CREATURE, G.STATIC | G.BIG | G.SMALL | G.DOOR)), b);
    return b;
  }
  removeBody(b: RAPIER.RigidBody) { this.world.removeRigidBody(b); }

  /** distance to architecture and doors along a ray (Infinity when free) */
  ray(o: THREE.Vector3, d: THREE.Vector3, max: number): number {
    const h = this.world.castRay(new RAPIER.Ray(o, d), max, true, undefined, grp(ALL, G.STATIC | G.DOOR));
    return h ? h.timeOfImpact : Infinity;
  }

  /* ---------------------------------------------------------------- frame */
  extra: { body: RAPIER.RigidBody } | null = null;
  update(dt: number, player: THREE.Vector3, cam: THREE.Vector3) {
    this.clock += dt; this.scan -= dt;
    if (this.scan <= 0) {
      this.scan = 0.25;
      this.around(player, 2);
      for (const p of this.list) {
        if (p.gone) continue;
        const dx = p.p.x - player.x, dy = p.p.y - player.y, dz = p.p.z - player.z, d2 = dx * dx + dz * dz;
        if (!p.body) { if (d2 < 170 && Math.abs(dy) < 4.6) this.wake(p); }
        else if ((d2 > 420 || Math.abs(dy) > 9) && !p.held && (p.body.isSleeping() || PROPS[p.type].float)) this.sleepAway(p);
      }
      for (const p of this.list) if (p.body) this.around(p.p, p.body.isSleeping() ? 0 : 1);
      if (this.extra) { const t = this.extra.body.translation(); this.around(_v.set(t.x, t.y, t.z), 2); }
      this.prune();
    }
    this.capsule.setNextKinematicTranslation({ x: player.x, y: player.y + 0.93, z: player.z });
    this.acc = Math.min(this.acc + dt, 0.05);
    let n = 0;
    while (this.acc >= 1 / 60 && n < 3) {
      // fast movers must never outrun the loaded collision cells
      for (const p of this.active()) { const v = p.body!.linvel(); if (v.x * v.x + v.y * v.y + v.z * v.z > 30) { const t = p.body!.translation(); this.around(_v.set(t.x + v.x * 0.08, t.y + v.y * 0.08, t.z + v.z * 0.08)); } }
      this.world.step(this.events);
      this.events.drainContactForceEvents((e) => {
        const p = this.byCollider.get(e.collider1()) ?? this.byCollider.get(e.collider2());
        if (p && !p.held && this.clock - p.hush > (PROPS[p.type].mass < 2 ? 0.16 : 0.08)) { p.hush = this.clock; this.onImpact(p, e.totalForceMagnitude() / (PROPS[p.type].mass * 60)); }
      });
      this.acc -= 1 / 60; n++;
    }
    for (const p of this.active()) {
      const b = p.body!, t = b.translation(), q = b.rotation();
      p.p.set(t.x, t.y, t.z); p.q.set(q.x, q.y, q.z, q.w);
      if (t.y < -75) { this.remove(p); this.onLost(p); continue; }
      p.zone = p.p.z > 0.1 || p.p.y > ROOF_Y ? 2 : p.p.z > -2.95 ? 0 : p.p.z < -4.93 ? 1 : 2;
      probe(p.p.x, p.p.y, p.p.z, p.light);
      if (p.slot >= 0) this.write(p, p.slot);
      else if (this.drawn[p.type].length < PROPS[p.type].cap) { p.slot = this.drawn[p.type].length; this.drawn[p.type].push(p); this.meshes[p.type].count = this.drawn[p.type].length; this.meshes[p.type].visible = true; this.write(p, p.slot); }
    }
    if (this.lastCam.distanceToSquared(cam) > 4) { this.lastCam.copy(cam); this.select(cam); }
    for (const t of this.dirtyTypes) { this.meshes[t].instanceMatrix.needsUpdate = true; for (const a of this.attrs[t]) a.needsUpdate = true; }
    this.dirtyTypes.clear();
  }
  private *active(): Generator<Prop> { for (const p of this.list) if (p.body && !p.gone && !p.body.isSleeping()) yield p; }

  private write(p: Prop, i: number) {
    this.meshes[p.type].setMatrixAt(i, _m.compose(p.p, p.q, _s));
    const a = this.attrs[p.type];
    for (let k = 0; k < 3; k++) (a[k].array as Float32Array).set(p.light.subarray(k * 4, k * 4 + 4), i * 4);
    this.dirtyTypes.add(p.type);
  }

  /** choose what is worth drawing from here */
  private select(cam: THREE.Vector3) {
    const inside = cam.z < 0.4 && cam.z > -DEPTH - 0.4 && cam.y < ROOF_Y, row = rowAt(cam.y - 1.2), behind = cam.z < -DEPTH + 3;
    for (const l of this.drawn) l.length = 0;
    const far: Prop[] = [];
    for (const p of this.list) {
      p.slot = -1;
      if (p.gone) continue;
      const d = PROPS[p.type], dx = p.p.x - cam.x, dy = p.p.y - cam.y, dz = p.p.z - cam.z, d2 = dx * dx + dy * dy + dz * dz;
      const story = d.float || d.name === 'fuse';
      let ok = d2 < (d.small && !story ? 420 : 700);
      if (ok && inside && p.zone !== 2 && Math.abs(dy) > 4.5) ok = false;
      if (!ok) {
        if (p.zone === 0 && !behind) ok = story ? d2 < 12000 : !d.small && d2 < (inside ? (rowAt(p.p.y) === row ? 1600 : 0) : 6400 * this.reach);
        else if (p.zone === 1) ok = !d.small && (behind ? d2 < 3600 : inside && rowAt(p.p.y) === row && d2 < 900);
        else if (p.zone === 2) ok = d2 < 6400 * this.reach && (!d.small || story);
        if (!ok) continue;
        far.push(p); continue;
      }
      this.place(p);
    }
    for (const p of far) this.place(p);
    this.drawn.forEach((l, t) => { this.meshes[t].count = l.length; this.meshes[t].visible = l.length > 0; this.dirtyTypes.add(t); });
  }
  private place(p: Prop) { const l = this.drawn[p.type]; if (l.length >= PROPS[p.type].cap) return; p.slot = l.length; l.push(p); this.write(p, p.slot); }
  refresh() { this.lastCam.set(1e9, 0, 0); }

  /* ---------------------------------------------------------------- queries for player and gun */
  /** boxes the player bumps into; anything already overlapping him is ignored so nothing can trap him */
  collect(px: number, py: number, pz: number, h: number, out: Solid[]) {
    for (const p of this.list) {
      if (!p.body || p.held || p.gone) continue;
      const d = PROPS[p.type];
      if (d.small || d.float || Math.abs(p.p.x - px) > 2.2 || Math.abs(p.p.z - pz) > 2.2 || Math.abs(p.p.y - py) > 3) continue;
      const v = p.body.linvel(); if (v.x * v.x + v.y * v.y + v.z * v.z > 16) continue;
      for (const c of d.cols) {
        const e = c.k === 'box' ? c.h : c.k === 'cyl' ? [c.r * 0.92, c.hh, c.r * 0.92] : [c.r, c.r, c.r];
        _m.makeRotationFromQuaternion(p.q); const k = _m.elements;
        _v.set(...(c.at ?? [0, 0, 0])).applyQuaternion(p.q).add(p.p);
        const hx = Math.abs(k[0]) * e[0] + Math.abs(k[4]) * e[1] + Math.abs(k[8]) * e[2], hy = Math.abs(k[1]) * e[0] + Math.abs(k[5]) * e[1] + Math.abs(k[9]) * e[2], hz = Math.abs(k[2]) * e[0] + Math.abs(k[6]) * e[1] + Math.abs(k[10]) * e[2];
        const s: Solid = { min: [_v.x - hx, _v.y - hy, _v.z - hz], max: [_v.x + hx, _v.y + hy, _v.z + hz], ref: p };
        if (px + 0.25 > s.min[0] + 0.004 && px - 0.25 < s.max[0] - 0.004 && pz + 0.25 > s.min[2] + 0.004 && pz - 0.25 < s.max[2] - 0.004 && py + h > s.min[1] && py < s.max[1] - 0.02) continue;
        out.push(s);
      }
    }
  }
  /** world bounds of a thing in its present pose */
  bounds(p: Prop): Solid {
    const s: Solid = { min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9] }; _m.makeRotationFromQuaternion(p.q); const k = _m.elements;
    for (const c of PROPS[p.type].cols) {
      const e = c.k === 'box' ? c.h : c.k === 'cyl' ? [c.r, c.hh, c.r] : [c.r, c.r, c.r]; _v.set(...(c.at ?? [0, 0, 0])).applyQuaternion(p.q).add(p.p); const o = [_v.x, _v.y, _v.z];
      for (let a = 0; a < 3; a++) { const h = Math.abs(k[a]) * e[0] + Math.abs(k[a + 4]) * e[1] + Math.abs(k[a + 8]) * e[2]; s.min[a] = Math.min(s.min[a], o[a] - h); s.max[a] = Math.max(s.max[a], o[a] + h); }
    }
    return s;
  }
  /** returns true for rooms containing a hiding wardrobe so corner decor doesn't clip into it */
  skipCorner: (bay: number, row: number, side: 0 | 1) => boolean = () => false;

  /** shoulder push */
  shove(p: Prop, dx: number, dz: number, dt: number) {
    if (!p.body) return;
    // light things slide, mannequins/crates move steadily, heavy wardrobes and beds need the gun
    const m = PROPS[p.type].mass, f = m * (m < 5 ? 18 : m <= 12 ? 15 : 4.5) * dt;
    p.body.applyImpulse({ x: dx * f, y: 0, z: dz * f }, true);
  }

  /* ---------------------------------------------------------------- population */
  spawn(type: string, x: number, y: number, z: number, yaw = 0, tilt = 0, tag?: string): Prop {
    const t = PROP[type];
    const p: Prop = { id: this.list.length, type: t, p: new THREE.Vector3(x, y, z), q: new THREE.Quaternion().setFromEuler(_e.set(tilt, yaw, 0, 'YXZ')), body: null, gone: false, held: false, slot: -1, light: new Float32Array(12), hush: -1, zone: z > 0.1 || y > ROOF_Y ? 2 : z > -2.95 ? 0 : z < -4.93 ? 1 : 2, tag, airborne: 0 };
    probe(x, y, z, p.light);
    this.list.push(p);
    return p;
  }
  reset() {
    for (const p of this.list) this.sleepAway(p);
    this.list = []; this.drawn.forEach((l) => (l.length = 0)); this.meshes.forEach((m) => (m.count = 0));
    this.byCollider.clear();
    for (const c of this.cells.values()) this.world.removeRigidBody(c.body);
    for (const b of this.doorBodies.values()) this.world.removeRigidBody(b);
    this.cells.clear(); this.doorBodies.clear(); this.cellDoors.clear();
    this.populate(); this.refresh();
  }

  private populate() {
    for (const b of BAYS) if (b.kind === 'cell') for (let r = ROW_MIN; r <= ROW_MAX; r++) for (const side of [0, 1] as const) {
      const f = side ? -1 : 1, ox = side ? b.ox + BACK_SHIFT : b.ox, oz = side ? -DEPTH : 0, y = rowY(r);
      const hasW = this.skipCorner(b.id, r, side);
      for (const [t, x, dy, z, yaw, tilt] of furnish(b.id, r, side)) {
        if (hasW && x > 1.72 && z > -1.78) continue;
        this.spawn(t, ox + f * x, y + dy + PROPS[PROP[t]].rest + 0.002, oz + f * z, yaw + (side ? Math.PI : 0), tilt ?? 0);
      }
    }
    // helper: avoid spawning bulky litter directly in front of any doorway
    const blocksDoor = (bIdx: number, x: number, r: number, z: number): boolean => {
      const b = BAYS[bIdx];
      if (b.kind === 'core' && z > -3.7 && Math.abs(x - (b.x0 + 0.52)) < 0.95) return true;
      if (b.kind === 'cell') {
        const mod0 = moduleFor(bIdx, r), mod1 = backInfo(bIdx, r).mod;
        const dx0 = MODULES[mod0].door ? b.ox + MODULES[mod0].door!.hx - 0.43 : -1e9;
        const dx1 = MODULES[mod1].door ? b.ox + BACK_SHIFT - MODULES[mod1].door!.hx + 0.43 : -1e9;
        if (z > -3.75 && Math.abs(x - dx0) < 0.95) return true;
        if (z < -4.10 && Math.abs(x - dx1) < 0.95) return true;
      }
      return false;
    };
    // corridor litter and the odd alarm
    for (const b of BAYS) for (let r = ROW_MIN; r <= ROW_MAX; r++) {
      const h = hash(b.id, r, 821), x = b.x0 + 0.5 + hash(b.id, r, 822) * (b.x1 - b.x0 - 1), y = rowY(r), s = h < 0.5 ? -3.25 : -4.45, yaw = h * 60;
      const put = (t: string, dx = 0) => {
        const px = x + dx;
        if (t !== 'earman' && !PROPS[PROP[t]].small && blocksDoor(b.id, px, r, s)) return;
        const eb = BAYS[ENTRY_BAY];
        const ed = MODULES[moduleFor(ENTRY_BAY, 0)].door;
        const doorX = ed ? eb.ox + ed.hx - DOOR_W / 2 : (eb.x0 + eb.x1) / 2;
        const rot = t === 'earman' ? Math.atan2(doorX - px, CORR_Z0 - s) : yaw;
        this.spawn(t, px, y + PROPS[PROP[t]].rest + 0.002, s, rot);
      };
      if (b.kind === 'pier1' || b.kind === 'pier2') { if (hash(b.id, r, 823) < 0.7) this.spawn('extinguisher', (b.x0 + b.x1) / 2 + 0.42 * ((b.x1 - b.x0) / 1.9), y + 0.262, -3.14, 0.3); }
      else if (h < 0.03) put('chair'); else if (h < 0.055) put('carton'); else if (h < 0.075) put('bucket'); else if (h < 0.09) put(r === 0 && Math.abs(x - BAYS[ENTRY_BAY].ox - 2) < 6 ? 'earman' : 'mannequin'); else if (h < 0.115) put('bottle'); else if (h < 0.13) put('cone'); else if (h > 0.985) put('buzzer');
    }
    this.platformProps();
    // two alarms somewhere on the platform, two on the first floors around the stairs: never at the same place twice
    const spots: [number, number, number][] = [[-5.6, 0.54, 32.0], [-13.6, 0, 35.6], [-9.4, 1.02, 43.4], [-8.2, 0, 7.9], [-16.2, 0, 13.6], [0.9, 0, 12.5], [-1.4, 0, 47.2], [-20.6, 0, 26.4], [-11.6, 0, 18.4]], cor: [number, number, number][] = [];
    for (let r = -1; r <= 2; r++) for (const k of [-3, -2, 1, 2, 3]) { const b = BAYS[PLACES.core + k]; cor.push([(b.x0 + b.x1) / 2, rowY(r), k % 2 ? -3.3 : -4.45]); }
    for (const L of [spots, cor]) for (let k = 0; k < 2; k++) { const [x, y, z] = L.splice(Math.floor(Math.random() * L.length), 1)[0]; this.spawn('buzzer', x, y + 0.03, z, Math.random() * 6); }
  }

  private platformProps() {
    const P = (t: string, x: number, z: number, yaw = 0, y = 0, tilt = 0, tag?: string) => this.spawn(t, x, y + PROPS[PROP[t]].rest + 0.002, z, yaw, tilt, tag);
    P('chair', -8.6, 7.4, Math.PI + 0.12);
    P('drum', -17.6, 11.8); P('drum', -16.9, 12.3, 1); P('drum', -17.4, 12.9, 2);
    P('crate', -5.6, 32.6, 0.3); P('crate', -5.75, 32.55, 0.75, 0.54); P('crate', -6.4, 32.3, -0.2); P('crate', -5.9, 33.5, 1.0);
    P('tire', -7.4, 31.2, 0.4); P('tire', -7.42, 31.22, 1.4, 0.182); P('tire', -8.3, 30.4, 0);
    P('cone', -1.6, 34.8); P('cone', 0.4, 35.6); P('cone', -10.6, 28.4); P('cone', -3.2, 4.2); P('cone', -5.9, 4.3);
    P('ball', -9.4, 9.2); P('bucket', -4.9, 30.5, 0.6); P('suitcase', -12.2, 8.1, 0.7); P('mannequin', -10.2, 4.3, Math.PI);
    P('carton', -15.0, 24.6, 0.2); P('carton', -15.3, 25.2, 1.1); P('locker', -21.3, 20, Math.PI / 2);
    // roof
    const c = BAYS[PLACES.core].x0;
    for (const [t, x, z, yw] of [['chair', c - 3, -6.4, 0.6], ['crate', c + 7.2, -3.2, 0.2], ['drum', c - 5, -3, 0], ['mannequin', c - 8.5, -1.0, 0], ['ball', c + 10.4, -5, 0]] as const) P(t, x, z, yw, ROOF_Y);
  }
}

/* ------------------------------------------------------------------ interiors */
function furnish(bay: number, row: number, side: 0 | 1): Spec[] {
  const mod = side ? backInfo(bay, row).mod : moduleFor(bay, row);
  const r = mulberry(((bay * 73856093) ^ (row * 19349663) ^ (side * 83492791)) >>> 0);
  const o: Spec[] = [];
  const at = (t: string, x: number, z: number, yaw = 0, y = 0, tilt = 0) => o.push([t, x, y, z, yaw, tilt]);
  const TOP = 0.545, pi = Math.PI;
  if (side === 0 && bay === ENTRY_BAY && row === 0) { at('cabinet', -0.98, -2.6); at('mug', -1.05, -2.6, 1, TOP); at('book', -0.88, -2.56, 0.4, TOP); at('stool', -0.4, -2.45); at('carton', 2.3, -0.75, 0.3); return o; }
  const sp = side === 0 ? special(bay, row) : undefined;
  if (sp) {
    if ('balloon' in sp) { at('stool', 0.55, -2.35); return o; }
    // hard: nothing but the things behind the door may stand here, they are the number
    for (const [t, x, on, z, yaw] of sp.fuse.jam ? (sp.hard ? PILES[sp.fuse.n] : BARRICADE) : []) at(t, x, z, yaw, on);
    if (!sp.hard && mod === MOD.D) { at('stool', 0.7, -1.7); return o; } // the concrete bench serves as a table
    if (!sp.hard) { at('cabinet', -0.98, -2.6); if (!sp.fuse.jam) { at('chair', 0.4, -1.7, r() * 6); if (r() < 0.6) at('carton', 0.35, -2.58, 0.2); } }
    return o;
  }
  if (mod === MOD.D) { // concrete bench along the wall
    const h = r();
    if (h < 0.35) { at('suitcase', -0.98, -1.5, pi / 2 + 0.1, 0.42); at('book', -0.95, -2.3, r() * 6, 0.42); }
    else if (h < 0.6) { at('bucket', -0.98, -2.5, 0, 0.42); at('basin', -0.98, -1.8, 0, 0.42); at('stool', 0.4, -1.4 - r() * 0.8); }
    else if (h < 0.75) { at('radio', -0.98, -2.2, pi / 2, 0.42); at('chair', 0.2, -2.1, -pi / 2 + 0.2); }
    if (r() < 0.06) at('buzzer', -0.95, -1.1, r() * 6, 0.42);
    return o;
  }
  const h = r();
  if (h < 0.2) { if (r() < 0.4) at('chair', -0.4 + r() * 1.4, -1.6 - r() * 0.6, r() * 6.28); }
  else if (h < 0.4) { // bedroom
    at('bed', -0.82, -1.72); at('cabinet', -0.04, -2.6, 0);
    if (r() < 0.6) at('thermos', -0.16, -2.63, r(), TOP); if (r() < 0.6) at('mug', 0.06, -2.55, r() * 6, TOP); if (r() < 0.35) at('radio', 0.0, -2.64, 0.1, TOP);
    if (r() < 0.5) at('basin', -0.5, -0.62, 0); if (r() < 0.25) at('suitcase', 0.75, -2.5, 0.2); if (r() < 0.3) at('plant', 2.2, -0.75, 0);
  } else if (h < 0.55) { // study
    at('desk', 0.55, -2.55); at('chair', 0.55, -2.05, pi + (r() - 0.5) * 0.7);
    const n = 1 + Math.floor(r() * 4); for (let i = 0; i < n; i++) at('book', 0.36 + r() * 0.03, -2.54 + r() * 0.03, r() * 0.6, 0.757 + i * 0.046);
    if (r() < 0.5) at('mug', 0.72, -2.5, r() * 6, 0.757); if (r() < 0.3) at('bottle', 0.78, -2.6, 0, 0.757); if (r() < 0.35) at('locker', -1.05, -2.5, pi / 2);
  } else if (h < 0.68) { // storage
    at('crate', -0.96, -2.52, (r() - 0.5) * 0.2); if (r() < 0.6) at('crate', -0.94, -2.5, (r() - 0.5) * 0.6, 0.54); at('carton', -0.35, -2.58, (r() - 0.5) * 0.3); if (r() < 0.5) at('carton', -0.36, -2.57, (r() - 0.5) * 0.6, 0.322);
    if (r() < 0.45) at('drum', -0.95, -1.8); if (r() < 0.5) at('bucket', 0.2, -2.5, 0); if (r() < 0.2) at('tire', 0.7, -2.4, 0);
  } else if (h < 0.76) { // somebody was watching
    at('cabinet', -0.98, -2.6, 0); at('tv', -0.98, -2.6, (r() - 0.5) * 0.2, TOP); at('chair', -0.85 + r() * 0.2, -1.05, pi); if (r() < 0.5) at('bottle', -0.45, -1.1, 0);
  } else if (h < 0.86) { // lockers
    const n = 1 + Math.floor(r() * 3); for (let i = 0; i < n; i++) at('locker', -1.05, -2.55 + i * 0.52, pi / 2); if (r() < 0.6) at('stool', 0.3, -1.6 - r() * 0.7); if (r() < 0.4) at('extinguisher', 0.1, -2.68, 0);
  } else if (h < 0.93) { // class dismissed
    for (let i = 0; i < 3; i++) at('chair', -0.8 + i * 0.85, -1.45 - (i % 2) * 0.55, pi + (r() - 0.5) * 0.8); if (r() < 0.6) at('ball', 0.9, -2.6);
  } else if (h < 0.965) at('mannequin', -0.2 + r() * 0.5, -0.85, r() < 0.5 ? 0 : pi);
  else { at('stool', 0, -1.9); at('plant', -0.9, -0.7); at('radio', 0.0, -1.9, r() * 6, 0.462); }
  if (r() < 0.04) at('buzzer', 0.3 + r() * 0.8, -1.2 - r(), r() * 6);
  return o;
}
export { _q };
