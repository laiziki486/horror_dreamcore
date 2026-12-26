import * as THREE from 'three';
import { REF_CAMERA } from '../world/layout';
import type { Solid } from '../world/modules';
import { HEAR } from './monster';

const HALF = 0.25, HEIGHT = 1.8, EYE = REF_CAMERA.pos[1], STEP = 0.36;
const GRAV = 15.5, JUMP = 5.35;
const WALK = 2.5, RUN = 5.6, CROUCH_H = 1.15;
const FLY = 6.5, FLY_FAST = 17, DOUBLE_TAP = 0.3;

export interface PlayerEvents {
  step(kind: 'indoor' | 'outdoor', run: boolean): void;
  land(speed: number, indoor: boolean): void;
  jump(): void;
  fell(): void;
  /** the player leans against something movable */
  push(ref: unknown, dx: number, dz: number, dt: number): void;
  flight(on: boolean): void;
}

export class Player {
  /** feet position */
  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  yaw = 0; pitch = 0; roll = 0;
  onGround = true;
  keys = new Set<string>();
  touch = { x: 0, y: 0, run: false };
  sensitivity = 1;
  bob = true;
  frozen = false;
  /** may look around but not walk (the last ride) */
  rooted = false;
  indoor = false;
  private crouch = 0;
  private eyeLag = 0;
  private phase = 0;
  private stepDist = 0;
  private dip = 0; private dipV = 0;
  private coyote = 0; private jumpBuf = 0;
  private solids: Solid[] = [];
  private smoothSpeed = 0;
  moving = false;
  /** creative style flight, toggled with a double tap on space */
  flying = false; canFly = true;
  stamina = 1; exhausted = false; endless = false;
  running = false;
  /** hearing radius of the noise made right now */
  noise = 0; private burst = 0;
  /** true when crouch-moving silently (used for hard-mode upward sound block) */
  sneaking = false;
  /** non-null while hiding inside a wardrobe: yaw center to peek around */
  hideYaw: number | null = null;
  private lastTap = 9; private rest = 0;
  invert = false;

  constructor(private collect: (x: number, y: number, z: number, out: Solid[]) => void, private ev: PlayerEvents) { this.toReference(); }

  /** the exact pose recovered from the photograph */
  toReference() {
    this.pos.set(REF_CAMERA.pos[0], 0, REF_CAMERA.pos[2]);
    this.vel.set(0, 0, 0);
    this.yaw = ((REF_CAMERA.yawFromFacade - 90) * Math.PI) / 180;
    this.pitch = (REF_CAMERA.pitch * Math.PI) / 180;
    this.roll = (REF_CAMERA.roll * Math.PI) / 180;
    this.dip = this.dipV = this.eyeLag = this.phase = this.smoothSpeed = 0;
    this.crouch = 0;
    this.onGround = true;
    this.flying = false; this.noise = 0; this.burst = 0; this.sneaking = false; this.hideYaw = null;
  }
  /** wake up somewhere else */
  wake(p: THREE.Vector3, yaw: number) { this.toReference(); this.pos.copy(p); this.yaw = yaw; this.pitch = 0; this.roll = 0; this.stamina = 1; this.exhausted = false; }
  setFlight(on: boolean) { if (on === this.flying || (on && !this.canFly)) return; this.flying = on; this.vel.y = on ? 1.2 : 0; this.ev.flight(on); }

  look(dx: number, dy: number) {
    if (this.frozen) return;
    const k = 0.0021 * this.sensitivity;
    this.yaw -= dx * k;
    if (this.hideYaw !== null) {
      let d = this.yaw - this.hideYaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      d = Math.max(-0.78, Math.min(0.78, d));
      this.yaw = this.hideYaw + d;
      this.pitch = Math.max(-0.58, Math.min(0.58, this.pitch - dy * k));
    } else {
      this.pitch = Math.max(-1.54, Math.min(1.54, this.pitch - dy * k));
    }
  }
  /** a key press of space: jump, or the second half of a double tap */
  requestJump() {
    if (this.rooted) return;
    if (this.lastTap < DOUBLE_TAP && this.canFly) { this.setFlight(!this.flying); this.lastTap = 9; this.jumpBuf = 0; return; }
    this.lastTap = 0;
    if (!this.flying) this.jumpBuf = 0.13;
  }

  /** solids the body is already inside of (something rolled into him, a leaf brushed him).  They never push sideways:
   *  resolving against a slab he has sunk into by a millimetre would throw him to the far end of it. */
  private sunk: Solid[] = [];
  private settle(h: number) {
    const p = this.pos; this.sunk.length = 0; let roof = Infinity;
    for (const s of this.solids) {
      if (!(p.x + HALF > s.min[0] && p.x - HALF < s.max[0] && p.z + HALF > s.min[2] && p.z - HALF < s.max[2] && p.y + h > s.min[1] + 1e-4 && p.y < s.max[1] - 1e-4)) continue;
      const rise = s.max[1] - p.y;
      if (s.min[1] > p.y + 0.95) { roof = Math.min(roof, s.min[1]); continue; } // overhead: the head gives way, below
      if (rise < 0.12 && !this.solids.some((o) => o !== s && p.x + HALF > o.min[0] && p.x - HALF < o.max[0] && p.z + HALF > o.min[2] && p.z - HALF < o.max[2] && s.max[1] + h > o.min[1] && s.max[1] < o.max[1] - 0.12)) p.y = s.max[1] + 1e-4;
      else this.sunk.push(s);
    }
    if (p.y + h > roof) { p.y = roof - h - 1e-3; if (this.vel.y > 0) this.vel.y = 0; }
  }
  private hits(x: number, y: number, z: number, h: number): Solid | null {
    for (const s of this.solids) {
      if (this.sunk.length && this.sunk.includes(s)) continue;
      if (x + HALF > s.min[0] && x - HALF < s.max[0] && z + HALF > s.min[2] && z - HALF < s.max[2] && y + h > s.min[1] + 1e-4 && y < s.max[1] - 1e-4) return s;
    }
    return null;
  }

  /** step aside for something that moves (a door leaf), respecting walls */
  nudge(dx: number, dz: number) {
    this.solids.length = 0; this.collect(this.pos.x, this.pos.y, this.pos.z, this.solids);
    const h = this.crouch > 0.5 ? CROUCH_H : HEIGHT; this.settle(h); this.moveAxis('x', dx, h, 0); this.moveAxis('z', dz, h, 0);
  }
  get crouched() { return this.crouch; }

  private moveAxis(axis: 'x' | 'z', d: number, h: number, dt: number) {
    if (d === 0) return;
    const p = this.pos, from = p[axis];
    p[axis] += d;
    for (let it = 0; it < 6; it++) {
      const s = this.hits(p.x, p.y, p.z, h);
      if (!s) return;
      const rise = s.max[1] - p.y;
      if (s.ref) this.ev.push(s.ref, axis === 'x' ? Math.sign(d) : 0, axis === 'z' ? Math.sign(d) : 0, dt);
      if (this.onGround && !this.flying && rise > 0 && rise <= STEP && !this.hits(p.x, s.max[1] + 1e-3, p.z, h)) {
        this.eyeLag -= rise;
        p.y = s.max[1] + 1e-3;
        continue;
      }
      const a = axis === 'x' ? 0 : 2;
      p[axis] = d > 0 ? s.min[a] - HALF - 1e-4 : s.max[a] + HALF + 1e-4;
      this.vel[axis] = 0;
    }
    if (Math.abs(p[axis] - from) > Math.abs(d) + 0.02) p[axis] = from; // never further than he meant to go
  }

  update(dt: number) {
    const k = this.keys, p = this.pos, v = this.vel;
    if (this.hideYaw !== null) {
      v.set(0, 0, 0);
      this.moving = false; this.running = false; this.sneaking = false; this.noise = 0; this.burst = 0;
      this.crouch += (0 - this.crouch) * Math.min(1, dt * 10);
      this.smoothSpeed = 0;
      this.rest -= dt; if (this.rest <= 0) this.stamina = Math.min(1, this.stamina + dt / 5.5);
      if (this.exhausted && this.stamina > 0.3) this.exhausted = false;
      this.indoor = true;
      return;
    }
    let ix = 0, iz = 0;
    if (!this.frozen && !this.rooted) {
      ix = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0) + this.touch.x;
      iz = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0) + this.touch.y;
    }
    const L = Math.hypot(ix, iz);
    if (L > 1) { ix /= L; iz /= L; }
    // crouch uses C only (ControlLeft excluded so Ctrl+W never closes browser tab)
    const wantCrouch = !this.frozen && !this.rooted && k.has('KeyC');
    const shift = k.has('ShiftLeft') || k.has('ShiftRight') || this.touch.run;
    this.lastTap += dt;
    // stamina: sprint drains dt/7.5; sneak-moving while crouched drains half as fast (dt/15)
    if (this.exhausted && this.stamina > 0.3) this.exhausted = false;
    const sneak = wantCrouch && !this.flying && (this.endless || !this.exhausted);
    const run = shift && !(sneak && !this.flying) && (this.flying || this.endless || !this.exhausted);
    this.running = run && !this.flying && L > 0.05 && this.onGround;
    this.sneaking = sneak && !run && !this.flying && L > 0.05 && this.onGround;
    if (this.running && !this.endless) { this.stamina = Math.max(0, this.stamina - dt / 7.5); this.rest = 0.7; if (this.stamina === 0) this.exhausted = true; }
    else if (this.sneaking && !this.endless) { this.stamina = Math.max(0, this.stamina - dt / 15.0); this.rest = 0.6; if (this.stamina === 0) this.exhausted = true; }
    else { this.rest -= dt; if (this.rest <= 0) this.stamina = Math.min(1, this.stamina + dt / (this.moving ? 9 : 5.5)); }
    this.solids.length = 0;
    this.collect(p.x, p.y, p.z, this.solids);
    // crouching
    const tc = (sneak && !this.flying) || (this.crouch > 0.5 && this.hits(p.x, p.y, p.z, HEIGHT)) ? 1 : 0;
    this.crouch += (tc - this.crouch) * Math.min(1, dt * 12);
    const h = this.crouch > 0.5 ? CROUCH_H : HEIGHT;

    const sp = this.flying ? (run ? FLY_FAST : FLY) : sneak ? 1.2 : run ? RUN : WALK;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const wx = (ix * c - iz * s) * sp, wz = (-ix * s - iz * c) * sp;
    const acc = this.flying ? (L > 0.01 ? 4.2 : 5.5) : this.onGround ? (L > 0.01 ? 11 : 13) : 2.6;
    v.x += (wx - v.x) * Math.min(1, acc * dt);
    v.z += (wz - v.z) * Math.min(1, acc * dt);
    this.moving = L > 0.05;

    this.coyote = this.onGround ? 0.1 : this.coyote - dt;
    this.jumpBuf -= dt;
    if (k.has('Space') && !this.frozen && !this.flying) this.jumpBuf = Math.max(this.jumpBuf, 0.02);
    if (this.flying) {
      const up = this.frozen ? 0 : (k.has('Space') ? 1 : 0) - (wantCrouch ? 1 : 0);
      v.y += (up * (run ? 11 : 5.2) - v.y) * Math.min(1, dt * 6); this.onGround = false; this.jumpBuf = 0; this.coyote = 0;
    }
    if (this.jumpBuf > 0 && this.coyote > 0 && v.y <= 0.01) {
      v.y = JUMP; this.onGround = false; this.coyote = 0; this.jumpBuf = 0; this.ev.jump();
    }

    // sub-stepped, axis separated sweep
    const n = Math.max(1, Math.ceil((Math.max(Math.abs(v.x), Math.abs(v.z), Math.abs(v.y)) * dt) / 0.12)), q = dt / n;
    for (let i = 0; i < n; i++) {
      this.settle(h);
      this.moveAxis('x', v.x * q, h, q);
      this.moveAxis('z', v.z * q, h, q);
      const was = this.onGround;
      if (!this.flying) v.y -= GRAV * q;
      if (v.y < -46) v.y = -46;
      const y0 = p.y;
      p.y += v.y * q;
      const hit = this.hits(p.x, p.y, p.z, h);
      if (hit) {
        if (v.y <= 0) {
          let top = hit.max[1];
          for (const o of this.solids) if (o.max[1] > top && o.max[1] <= y0 + 0.02 && p.x + HALF > o.min[0] && p.x - HALF < o.max[0] && p.z + HALF > o.min[2] && p.z - HALF < o.max[2]) top = o.max[1];
          p.y = Math.min(top, y0 + 0.06) + 1e-4;
          if (!was) { const imp = -v.y; this.dipV -= Math.min(2.6, imp * 0.24); if (imp > 1.6) { this.ev.land(imp, this.indoor); this.burst = imp > 4 ? HEAR.walk : HEAR.crouch; } }
          v.y = 0; this.onGround = true;
          if (this.flying) this.setFlight(false); // touching down ends the flight
        } else { p.y = hit.min[1] - h - 1e-3; v.y = 0; }
      } else {
        this.onGround = false;
        // stick to descending stairs
        if (was && v.y <= 0 && !this.flying) {
          for (const o of this.solids) {
            const drop = y0 - o.max[1];
            if (drop > -0.01 && drop < STEP && p.x + HALF > o.min[0] && p.x - HALF < o.max[0] && p.z + HALF > o.min[2] && p.z - HALF < o.max[2] && !this.hits(p.x, o.max[1] + 1e-3, p.z, h)) {
              this.eyeLag += y0 - o.max[1]; p.y = o.max[1] + 1e-4; v.y = 0; this.onGround = true; break;
            }
          }
        }
      }
    }
    if (this.flying) { p.x = Math.max(-190, Math.min(230, p.x)); p.y = Math.max(-46, Math.min(96, p.y)); p.z = Math.max(-62, Math.min(104, p.z)); }
    else if (p.y < -62) this.ev.fell();
    this.burst = Math.max(0, this.burst - dt * 30);
    const hv = Math.hypot(v.x, v.z), loud = this.flying || !this.onGround || hv < 0.35 || L < 0.05 ? 0 : sneak ? HEAR.crouch : this.running ? HEAR.run : HEAR.walk;
    this.noise = Math.max(loud, this.burst);

    this.indoor = p.z < 0.05 && p.z > -7.9;
    // gait
    const hs = Math.hypot(v.x, v.z);
    this.smoothSpeed += ((this.onGround ? hs : 0) - this.smoothSpeed) * Math.min(1, dt * 9);
    this.stepDist += this.onGround ? hs * dt : 0;
    const stride = run ? 1.55 : 0.92;
    this.phase += (this.onGround ? hs * dt : 0) * (Math.PI / stride);
    if (this.stepDist > stride) { this.stepDist = 0; this.ev.step(this.indoor ? 'indoor' : 'outdoor', run); }
    if (this.moving) this.roll *= Math.exp(-dt * 2);
    this.eyeLag *= Math.exp(-dt * 13);
    this.dipV += (-this.dip * 130 - this.dipV * 15) * dt;
    this.dip += this.dipV * dt;
  }

  apply(cam: THREE.PerspectiveCamera) {
    const a = this.bob ? Math.min(1, this.smoothSpeed / WALK) * (this.smoothSpeed > 3.4 ? 1.55 : 1) : 0;
    const by = -Math.abs(Math.sin(this.phase)) * 0.030 * a + 0.015 * a, bx = Math.sin(this.phase) * 0.018 * a;
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const eye = EYE - this.crouch * 0.68;
    cam.position.set(this.pos.x + bx * c, this.pos.y + eye + this.eyeLag + this.dip + by, this.pos.z - bx * s);
    cam.rotation.set(this.pitch, this.yaw, this.roll + Math.sin(this.phase) * 0.0026 * a, 'YXZ');
    cam.updateMatrixWorld();
  }
}
