import type RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { BAYS, PLACES, ROW_MIN, rowAt } from '../world/layout';
import type { Solid } from '../world/modules';
import type { Mood } from './audio';
import { Creature } from '../world/creature';
import { probe } from '../world/probe';
import { Nav, WP } from './nav';
import type { Doors } from './doors';
import { Props } from './props';

export type MState = 'wander' | 'listen' | 'alert' | 'chase' | 'search' | 'investigate' | 'agony' | 'held' | 'air' | 'down' | 'rise' | 'scare' | 'script' | 'dead';

/** hearing radius per gait, metres of walking distance */
export const HEAR = { still: 0, crouch: 2.5, walk: 8, run: 20 } as const;
export const SPEED = { wander: 1.15, investigate: 2.1, chase: 4.7 };
/** on the outside of the building it is far quicker than on the stairs */
const CRAWL = { wander: 2.6, investigate: 5, chase: 8.2 };
const LOSE_AFTER = 3, AGONY = 5;
export const BUZZ_RANGE = 20;

export interface MonsterHooks {
  sound(kind: 'step' | 'thud', k: number): void;
  caught(): void;
  died(): void;
  collect(x: number, y: number, z: number, out: Solid[]): void;
}

const v0 = new THREE.Vector3();
/** maps "up" onto the wall normal: +z for the platform side, -z for the far side */
const WALL_Q = { 1: new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0)), [-1]: new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)) } as Record<number, THREE.Quaternion>;

export class Monster {
  body: Creature;
  state: MState = 'dead';
  t = 0;
  private path: WP[] = [];
  private repath = 0;
  private heardAt = new THREE.Vector3();
  private sinceHeard = 99;
  private audible = false;
  private stuck = 0; private lastP = new THREE.Vector3();
  private lane = 1; private laneT = 0;
  private rb: RAPIER.RigidBody | null = null;
  private quiet = 0;
  private light = new Float32Array(12);
  private solids: Solid[] = [];
  private qTmp = new THREE.Quaternion();
  /** which outside wall it hangs on, 0 = it stands on a floor */
  wall: 0 | 1 | -1 = 0; private wallYaw = Math.PI;
  /** a broken-in door: it has to have been there before it may lose interest */
  private must: THREE.Vector3 | null = null;
  /** set by the story: a loud place everybody can hear */
  lure: THREE.Vector3 | null = null;

  constructor(uniforms: Record<string, THREE.IUniform>, private nav: Nav, private doors: Doors, private props: Props, private hooks: MonsterHooks) {
    this.body = new Creature(uniforms);
    this.body.root.visible = false;
    this.body.ground = (x, y, z) => this.floor(x, y, z);
    this.body.onStep = (s) => this.hooks.sound('step', s);
  }
  get alive() { return this.state !== 'dead'; }
  get pos() { return this.body.pos; }
  get hunting() { return this.state === 'chase' || this.state === 'alert'; }
  get grabbable() { return this.alive && this.state !== 'scare' && this.state !== 'script'; }
  get center() { return this.rb ? new THREE.Vector3().copy(this.rb.translation() as THREE.Vector3) : this.wall ? new THREE.Vector3(this.pos.x, this.pos.y, this.pos.z + this.wall * 0.8) : new THREE.Vector3(this.pos.x, this.pos.y + 1, this.pos.z); }
  get rigid() { return this.rb; }

  /** one creature per run; it starts in a corridor well away from the stairs */
  spawn(rand: () => number) {
    this.remove();
    const rows = [-2, -1, 1, 2], row = rows[Math.floor(rand() * rows.length)], bay = PLACES.core + (rand() < 0.5 ? -1 : 1) * (6 + Math.floor(rand() * 4));
    this.body.place(this.nav.corridorSpot(row, Math.max(1, Math.min(BAYS.length - 2, bay))), Math.PI / 2);
    this.body.root.visible = true;
    this.set('wander');
    this.path = [];
  }
  private loose() { if (this.rb) { this.props.removeBody(this.rb); this.rb = null; this.props.extra = null; } this.props.creatureShadow(null); this.wall = 0; this.body.climb = null; this.body.free = null; this.path = []; this.lure = null; this.must = null; }
  remove() { this.loose(); this.state = 'dead'; this.body.root.visible = false; this.sinceHeard = 99; }
  /** hand the body over to a cutscene */
  script(): Creature { this.loose(); this.body.root.visible = true; this.set('script'); return this.body; }
  /** what it sounds like at the moment */
  get mood(): Mood {
    switch (this.state) {
      case 'wander': return 'calm'; case 'listen': case 'investigate': case 'down': case 'rise': return 'listen'; case 'alert': return 'alert'; case 'chase': return 'mad'; case 'search': return 'lost';
      case 'agony': return 'hurt'; case 'held': case 'air': return 'held'; default: return 'mute';
    }
  }
  private set(s: MState) { this.state = s; this.t = 0; }

  private floor(x: number, y: number, z: number): number {
    this.solids.length = 0;
    this.hooks.collect(x, y, z, this.solids);
    let best = -1e9;
    for (const s of this.solids) if (x > s.min[0] - 0.06 && x < s.max[0] + 0.06 && z > s.min[2] - 0.06 && z < s.max[2] + 0.06 && s.max[1] <= y + 0.45 && s.max[1] > best) best = s.max[1];
    return best < y - 3 ? y : best;
  }

  /* ---------------------------------------------------------------- senses */
  /** walking distance the sound has to travel; closed doors and gates stop it entirely */
  private soundDistance(p: THREE.Vector3, max: number): number {
    const d = this.pos.distanceTo(p);
    if (d > max) return Infinity;
    if (this.nav.direct(this.pos, p, this.wall)) return d;
    const r = this.nav.path(this.pos, p, max + 4, this.wall);
    return r ? r.len : Infinity;
  }
  private get deaf() { return ['held', 'air', 'down', 'rise', 'scare', 'script', 'agony', 'dead'].includes(this.state); }
  /** called every frame with the noise the player makes (0 when standing still) */
  hear(p: THREE.Vector3, radius: number, dt: number) {
    this.sinceHeard += dt; this.audible = false;
    if (radius <= 0 || this.deaf) return;
    this.hearT -= dt;
    if (this.hearT > 0 && this.wasAudible) this.audible = true;
    else if (this.hearT <= 0) { this.hearT = 0.12; this.audible = this.wasAudible = this.soundDistance(p, radius) <= radius; }
    if (!this.audible) return;
    this.heardAt.copy(p); this.sinceHeard = 0;
    if (this.state === 'wander' || this.state === 'listen' || this.state === 'investigate') this.set('alert');
    else if (this.state === 'search') this.set('chase');
  }
  private hearT = 0; private wasAudible = false;
  /** crashing furniture draws it to a place, never to the player */
  noise(p: THREE.Vector3, radius: number) {
    if (this.state !== 'wander' && this.state !== 'listen') return;
    if (this.soundDistance(p, radius) > radius) return;
    const r = this.nav.path(this.pos, p, 260, this.wall); if (!r) return;
    this.path = r.pts; this.set('investigate');
  }
  /** a door went to pieces: it knows exactly where, however far away it is */
  lockOn(p: THREE.Vector3) {
    if (!this.alive || this.state === 'scare' || this.state === 'script') return;
    this.must = p.clone(); this.heardAt.copy(p); this.sinceHeard = 0;
    if (!this.deaf && this.state !== 'chase' && this.state !== 'alert') this.set('alert');
  }
  /** the alarm: five seconds in which it can do nothing but hold its head */
  buzz(from: THREE.Vector3): boolean {
    if (!this.alive || ['held', 'air', 'scare', 'script'].includes(this.state) || this.center.distanceTo(from) > BUZZ_RANGE) return false;
    this.path = []; this.set('agony'); return true;
  }

  /* ---------------------------------------------------------------- locomotion */
  private go(to: THREE.Vector3): boolean { const r = this.nav.path(this.pos, to, 260, this.wall); this.path = r ? r.pts : []; return !!r; }

  /** hand over hand along the outside, through windows and across the gap to the platform */
  private crawl(w: WP, speed: number, dt: number): boolean {
    const p = this.pos, d = v0.copy(w).sub(p), L = d.length();
    if (L < 0.1 + speed * 0.02) {
      this.path.shift(); this.wall = w.w;
      if (!w.w) { this.body.climb = null; this.body.yaw = Math.atan2(d.x, d.z) || this.body.yaw; }
      return !this.path.length;
    }
    if (w.w) this.wall = w.w; // from the moment it lets go of the floor
    d.divideScalar(L); p.addScaledVector(d, Math.min(L, speed * dt));
    // which surface is under its hands right now?
    const on = (this.wall && w.w) || (this.wall ? (L < 0.9 ? 0 : this.wall) : w.w);
    if (on) {
      if (Math.hypot(d.x, d.y) > 0.35) { const want = Math.atan2(d.x, on > 0 ? -d.y : d.y); let a = want - this.wallYaw; a = Math.atan2(Math.sin(a), Math.cos(a)); this.wallYaw += a * Math.min(1, dt * 10); }
      (this.body.climb ??= new THREE.Quaternion()).copy(WALL_Q[on]).multiply(this.qTmp.setFromEuler(new THREE.Euler(0, this.wallYaw, 0)));
    } else { this.body.climb = null; if (Math.hypot(d.x, d.z) > 0.2) this.body.yaw = Math.atan2(d.x, d.z); }
    return false;
  }

  private walk(kind: 'wander' | 'investigate' | 'chase', dt: number, player: THREE.Vector3, boost = 1): boolean {
    if (!this.path.length) return true;
    const p = this.pos, w = this.path[0], speed = SPEED[kind] * boost;
    if (w.w || this.wall) return this.crawl(w, CRAWL[kind], dt);
    const z = this.nav.zone(p); let tx = w.x, tz = w.z;
    if (z.k === 'none') { // something threw it off the map: step back onto it first
      const r = this.nav.rescue(p); tx = r.x; tz = r.z; if (p.distanceTo(r) > 6) { p.copy(r); this.body.place(p, this.body.yaw); return false; }
    } else if (z.k === 'corr' && kind === 'wander' && this.path.length === 1) tz = -3.94 + this.lane * 0.33;
    let dx = tx - p.x, dz = tz - p.z; const d = Math.hypot(dx, dz);
    if (d < 0.16 + speed * 0.03) { this.path.shift(); return !this.path.length; }
    dx /= d; dz /= d;
    // a door that was shut in the meantime ends the path in front of it
    const o = new THREE.Vector3(p.x, p.y + 1, p.z), hit = this.doors.pick(o, new THREE.Vector3(dx, 0, dz), Math.min(d, 0.75));
    if (hit && hit.d.angle < 0.75) { this.path = []; return true; }
    // brush past somebody who stands still instead of walking through his eyes
    const ax = player.x - p.x, az = player.z - p.z, pd = Math.hypot(ax, az);
    if (kind !== 'chase' && pd < 1.15 && Math.abs(player.y - p.y) < 1.5) {
      const k = (1.15 - pd) / 1.15;
      if (z.k === 'corr') { dz += (Math.sign(-3.94 - player.z) || 1) * k * 1.5; if (p.z > -3.3 || p.z < -4.55) dz = -Math.sign(p.z + 3.94) * 0.2; }
      else if (z.k !== 'gang') { dx += (-az / (pd + 0.01)) * k; dz += (ax / (pd + 0.01)) * k; } // no room for politeness on the gangway
    }
    const want = Math.atan2(dx, dz); let dy = want - this.body.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.body.yaw += dy * Math.min(1, dt * (speed > 3 ? 9 : 5));
    const slow = Math.max(0.25, Math.cos(Math.min(1.5, Math.abs(dy))));
    p.x += dx * speed * slow * dt; p.z += dz * speed * slow * dt;
    const f = this.floor(p.x, p.y, p.z); p.y += (f - p.y) * Math.min(1, dt * 12);
    // give up on an unexpected obstacle
    this.stuck += dt; if (this.lastP.distanceToSquared(p) > 0.09) { this.lastP.copy(p); this.stuck = 0; }
    if (this.stuck > 1.6) { this.stuck = 0; this.path = []; return true; }
    return false;
  }
  private roam(player: THREE.Vector3, avoid?: THREE.Vector3) {
    const row = rowAt(this.pos.y + 0.2), pr = rowAt(player.y + 0.2), drift = Math.random();
    const goal = this.nav.scout(this.pos, 34, (x, y, _z, kind, d) => {
      if (d < 4) return -10;
      let s = Math.random() * 14 + (kind === 'c' ? 7 : kind === 'W' ? 4 : kind === 'p' ? 3 : 0);
      if (drift < 0.35 && Math.abs(rowAt(y + 0.2) - pr) < Math.abs(row - pr)) s += 14; // slowly haunts the storey you are on
      if (rowAt(y + 0.2) !== row) s -= 5;
      if (avoid) s += Math.min(18, Math.hypot(x - avoid.x, y - avoid.y)) * 1.6;
      return s;
    }, this.wall);
    if (goal) this.go(goal);
    else if (!this.wall && this.nav.zone(this.pos).k === 'none') { const r = this.nav.rescue(this.pos); this.path = [new WP(r.x, r.y, r.z)]; }
  }

  /* ---------------------------------------------------------------- frame */
  update(dt: number, player: THREE.Vector3, eye: THREE.Vector3) {
    if (!this.alive || this.state === 'script') return;
    const b = this.body, P = b.pose; this.t += dt;
    P.shield = 0; P.flail = 0; P.reach = 0; P.wall = 0; P.quad = this.wall ? 1 : 0; P.open = 0.06; P.speed = 0;
    switch (this.state) {
      case 'wander': {
        P.tilt = 0; this.laneT -= dt; if (this.laneT < 0) { this.laneT = 6 + Math.random() * 6; this.lane = Math.random() < 0.5 ? -1 : 1; }
        if (this.must) { this.set('chase'); break; }
        if (this.lure) { this.go(this.lure); this.set('investigate'); break; }
        if (!this.path.length) this.roam(player);
        if (!this.wall && this.nav.zone(this.pos).k === 'corr') P.wall = -Math.sin(b.yaw) * this.lane > 0 ? 1 : -1;
        if (this.path.length && (this.path[0].w || this.wall)) P.quad = 1;
        if (this.walk('wander', dt, player)) { this.set('listen'); this.quiet = 1.8 + Math.random() * 2.6; }
        break;
      }
      case 'listen': P.tilt = Math.sin(this.t * 1.3) > 0 ? 1 : -0.8; P.open = 0.25; if (this.must) this.set('chase'); else if (this.t > this.quiet) this.set('wander'); break;
      case 'investigate': {
        P.open = 0.3; if (this.path.length && (this.path[0].w || this.wall)) P.quad = 1;
        if (this.walk('investigate', dt, player, this.lure ? 1.7 : 1)) { this.set('listen'); this.quiet = 3.5; if (this.lure && this.pos.distanceTo(this.lure) < 3) this.lure = null; }
        break;
      }
      case 'alert': { // the shock before the hunt
        P.open = 1; P.tilt = 0; if (!this.wall) this.face(this.heardAt, dt, 8);
        if (this.t > 0.85) { this.set('chase'); this.repath = 0; }
        break;
      }
      case 'chase': {
        P.quad = 1; P.open = 0.72 + 0.28 * Math.sin(this.t * 9); P.speed = SPEED.chase;
        const aim = this.must && this.sinceHeard > 0.7 ? this.must : this.heardAt;
        this.repath -= dt; let lost = false;
        // (hanging between two holds it finishes the move before it thinks again)
        if (this.repath <= 0) { this.repath = this.wall ? 0.4 : 0.22; if (!this.go(aim)) { this.path = []; lost = true; } }
        const done = this.walk('chase', dt, player);
        if (this.canCatch(player, eye)) { this.set('scare'); this.path = []; this.hooks.caught(); break; }
        if (this.must) { if (this.pos.distanceTo(this.must) < 1.5 && !this.wall) this.must = null; else if (lost && this.t > 5) { this.must = null; this.set('search'); } }
        else if ((done && this.sinceHeard > 0.35) || this.sinceHeard > LOSE_AFTER + 1.5) this.set('search');
        break;
      }
      case 'search': { // lost: three seconds of listening, then it leaves
        P.open = 0.55; P.tilt = Math.sin(this.t * 2.2); if (!this.wall) P.quad = Math.max(0, 0.5 - this.t);
        if (this.must) this.set('chase'); else if (this.t > LOSE_AFTER) { this.roam(player, this.heardAt); this.set('wander'); }
        break;
      }
      case 'agony': {
        P.shield = this.wall ? 0.25 : 1; P.flail = 0.26 + 0.1 * Math.sin(this.t * 17); P.open = 0.5 + 0.5 * Math.sin(this.t * 27); P.tilt = Math.sin(this.t * 9); P.quad = this.wall ? 1 : 0.32 + 0.08 * Math.sin(this.t * 3);
        if (!this.wall) this.body.yaw += Math.sin(this.t * 6.1) * dt * 1.6;
        if (this.t > AGONY) { this.sinceHeard = 99; if (this.must) this.set('chase'); else { this.set('listen'); this.quiet = 1.4; } }
        break;
      }
      case 'held': case 'air': this.fly(dt); return;
      case 'down': P.flail = 0.25; if (this.t > 1.6) this.set('rise'); break;
      case 'rise': {
        P.open = 0.3; P.flail = Math.max(0, 0.25 - this.t);
        if (b.free) { b.free.slerp(this.qTmp.setFromEuler(new THREE.Euler(0, b.yaw, 0)), Math.min(1, dt * 5)); this.pos.y += (this.floor(this.pos.x, this.pos.y + 0.3, this.pos.z) - this.pos.y) * Math.min(1, dt * 8); }
        if (this.t > 1.1) { b.free = null; b.place(this.pos, b.yaw); this.path = []; this.set('wander'); }
        break;
      }
      case 'scare': P.open = 1; P.reach = 1; P.quad = 0.2; break;
    }
    if (this.wall) this.props.creatureShadow(null); else this.props.creatureShadow(this.pos); // shoves furniture out of the way
    const c = this.center; probe(c.x, c.y, c.z, this.light); Props.lightUniforms(b.material, this.light);
    b.update(dt);
  }
  private face(p: THREE.Vector3, dt: number, r: number) { const w = Math.atan2(p.x - this.pos.x, p.z - this.pos.z); let d = w - this.body.yaw; d = Math.atan2(Math.sin(d), Math.cos(d)); this.body.yaw += d * Math.min(1, dt * r); }

  /** arm's length, audible right now, and nothing solid in between */
  private canCatch(player: THREE.Vector3, eye: THREE.Vector3): boolean {
    if (this.sinceHeard > 0.2 || this.wall) return false;
    const dx = player.x - this.pos.x, dz = player.z - this.pos.z, d = Math.hypot(dx, dz);
    if (d > 0.95 || Math.abs(player.y - this.pos.y) > 1.1) return false;
    for (const h of [0.6, 1.15]) {
      const o = new THREE.Vector3(this.pos.x, this.pos.y + h, this.pos.z), v = new THREE.Vector3(eye.x - o.x, player.y + h + 0.1 - o.y, eye.z - o.z), L = v.length();
      if (L > 0.05 && this.props.ray(o, v.divideScalar(L), L) < L - 0.02) return false;
    }
    return this.nav.direct(this.pos, player) || this.soundDistance(player, 3) < 2.2;
  }

  /* ---------------------------------------------------------------- gravity gun */
  grab() {
    this.props.creatureShadow(null); this.wall = 0; this.body.climb = null;
    if (!this.rb) {
      this.rb = this.props.makeCreatureBody(this.pos);
      const a = this.body.yaw / 2; this.rb.setRotation({ x: 0, y: Math.sin(a), z: 0, w: Math.cos(a) }, true);
      this.props.extra = { body: this.rb };
    }
    this.rb.setGravityScale(0, true); this.rb.setLinearDamping(2.5); this.rb.setAngularDamping(3);
    this.path = []; this.set('held');
  }
  release(v?: THREE.Vector3) {
    if (!this.rb) return;
    this.rb.setGravityScale(1, true); this.rb.setLinearDamping(0.05); this.rb.setAngularDamping(0.6);
    if (v) { this.rb.setLinvel(v, true); this.rb.setAngvel({ x: v.z * 0.25 + 1, y: 2, z: -v.x * 0.25 }, true); }
    this.quiet = 0; this.set('air');
  }
  private fly(dt: number) {
    const rb = this.rb; if (!rb) { this.set('wander'); return; }
    const t = rb.translation(), q = rb.rotation(), v = rb.linvel(), b = this.body;
    b.free ??= new THREE.Quaternion(); b.free.set(q.x, q.y, q.z, q.w);
    this.pos.set(0, -0.95, 0).applyQuaternion(b.free).add(new THREE.Vector3(t.x, t.y, t.z));
    b.pose.flail = 1; b.pose.open = 0.5 + 0.5 * Math.sin(this.t * 7); b.pose.quad = 0; b.pose.shield = 0; b.pose.reach = 0;
    probe(t.x, t.y, t.z, this.light); Props.lightUniforms(b.material, this.light);
    b.update(dt);
    if (this.state === 'held') return;
    if (t.y < -70) { this.remove(); this.hooks.died(); return; }
    this.quiet = Math.hypot(v.x, v.y, v.z) < 0.7 ? this.quiet + dt : 0;
    if (this.quiet > 0.5) {
      const c = new THREE.Vector3(t.x, t.y - 0.25, t.z), s = this.nav.snap(c);
      if (!s) return;
      const e = new THREE.Vector3(0, 0, 1).applyQuaternion(b.free);
      this.props.removeBody(rb); this.rb = null; this.props.extra = null;
      b.yaw = Math.atan2(e.x, e.z); this.pos.set(c.x, this.floor(c.x, c.y + 0.2, c.z), c.z);
      this.hooks.sound('thud', 1); this.set('down');
    }
  }

  /** put it out of reach after it caught somebody */
  relocate(from: THREE.Vector3) {
    const g = this.nav.scout(this.pos, 60, (x, y, z, k) => (k === 'c' ? 6 : 0) + Math.min(46, Math.hypot(x - from.x, (y - from.y) * 2, z - from.z)), this.wall);
    this.loose(); this.body.place(g ?? this.nav.corridorSpot(ROW_MIN + 4, PLACES.core + 8), 0);
    this.sinceHeard = 99; this.set('wander');
  }
}
