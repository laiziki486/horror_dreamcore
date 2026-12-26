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
export const HEAR = { still: 0, crouch: 1.5, walk: 8, run: 20 } as const;
export const SPEED = { wander: 1.15, investigate: 2.1, chase: 4.7 };
/** on the outside of the building it is far quicker than on the stairs */
const CRAWL = { wander: 2.6, investigate: 5, chase: 8.2 };
const LOSE_AFTER = 3, AGONY = 5, LINGER_MAX = 30;
export const BUZZ_RANGE = 20;

export interface MonsterHooks {
  sound(kind: 'step' | 'thud', k: number): void;
  caught(): void;
  died(): void;
  collect(x: number, y: number, z: number, out: Solid[]): void;
  /** hard mode: monster reached a compromised hiding wardrobe */
  yank?(): void;
  /** hard mode: monster arrived at the wardrobe the player hid in (`seen` = saw them enter) */
  wardrobeArrive?(seen: boolean): void;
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
  /** hard mode: sound propagates vertically through floors at half range (sneaking never goes upward) */
  vertical = false;
  /** whether the player is currently hidden inside a wardrobe */
  playerHidden = false;
  /** hard mode: front of a wardrobe the monster saw the player enter */
  yankTarget: THREE.Vector3 | null = null;
  /** hard mode: wardrobe check target (whether seen entering or hiding early while chased) */
  wardrobeCheck: { front: THREE.Vector3; seen: boolean } | null = null;
  /** true when jogging (not panicking) to check a tossed item within 20m */
  private trot = false;
  /** face the wardrobe while waiting for the hard-mode rhythm check */
  private stareAt: THREE.Vector3 | null = null;
  /** tracks time spent lingering around a sound source (capped at 30s, then departs far away) */
  private lingerAt: THREE.Vector3 | null = null;
  private lingerT = 0;
  private departing = false;
  /** whether the 8th-floor stair gate is currently shut */
  gateClosed: () => boolean = () => true;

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

  /** one creature per run; starts strictly on fuse floors (2F..8F, never on locked 9F+) */
  spawn(rand: () => number) {
    this.remove();
    // fuse floors: row -4 (2F) .. row 2 (8F); never exceed gateRow (row 2 = 8F)
    const rows = [-4, -3, -2, -1, 0, 1, 2];
    const row = rows[Math.floor(rand() * rows.length)];
    const minOff = row === 0 ? 6 : 5;
    const off = minOff + Math.floor(rand() * 7);
    const bay = Math.max(1, Math.min(BAYS.length - 2, PLACES.core + (rand() < 0.5 ? -1 : 1) * off));
    this.body.place(this.nav.corridorSpot(row, bay), Math.PI / 2);
    this.body.root.visible = true;
    this.set('wander');
    this.path = [];
  }
  private loose() { if (this.rb) { this.props.removeBody(this.rb); this.rb = null; this.props.extra = null; } this.props.creatureShadow(null); this.wall = 0; this.body.climb = null; this.body.free = null; this.path = []; this.lure = null; this.must = null; this.yankTarget = null; this.wardrobeCheck = null; this.trot = false; this.stareAt = null; this.lingerAt = null; this.lingerT = 0; this.departing = false; }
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
  /** walking distance the sound has to travel; in hard mode sound also propagates vertically at 1/2 distance (crouch never travels up) */
  private soundDistance(p: THREE.Vector3, max: number, isCrouch = false): number {
    const d3 = this.pos.distanceTo(p);
    let best = Infinity;
    if (d3 <= max) {
      if (this.nav.direct(this.pos, p, this.wall)) best = d3;
      else {
        const r = this.nav.path(this.pos, p, max + 4, this.wall);
        if (r) best = r.len;
      }
    }
    if (this.vertical && Math.abs(p.y - this.pos.y) >= 1.6) {
      // sneaking never propagates upward to upper floors
      if (!(isCrouch && this.pos.y > p.y + 1.4)) {
        const eff = d3 * 2; // attenuated to 1/2 effective range
        if (eff <= max && eff < best) best = eff;
      }
    }
    return best;
  }
  private get deaf() { return ['held', 'air', 'down', 'rise', 'scare', 'script', 'agony', 'dead'].includes(this.state); }
  /** called every frame with the noise the player makes (0 when standing still) */
  hear(p: THREE.Vector3, radius: number, dt: number, isCrouch = false) {
    this.sinceHeard += dt; this.audible = false;
    if (radius <= 0 || this.deaf || this.playerHidden) return;
    this.hearT -= dt;
    if (this.hearT > 0 && this.wasAudible) this.audible = true;
    else if (this.hearT <= 0) { this.hearT = 0.12; this.audible = this.wasAudible = this.soundDistance(p, radius, isCrouch) <= radius; }
    if (!this.audible) return;
    this.heardAt.copy(p); this.sinceHeard = 0; this.departing = false;
    if (!this.lingerAt || this.lingerAt.distanceTo(p) > 10) { this.lingerAt = p.clone(); this.lingerT = 0; }
    if (this.state === 'wander' || this.state === 'listen' || this.state === 'investigate') this.set('alert');
    else if (this.state === 'search') this.set('chase');
  }
  private hearT = 0; private wasAudible = false;
  /** crashing furniture draws it to a place, never to the player */
  noise(p: THREE.Vector3, radius: number) {
    if (this.state !== 'wander' && this.state !== 'listen') return;
    if (this.soundDistance(p, radius) > radius) return;
    const r = this.nav.path(this.pos, p, 260, this.wall); if (!r) return;
    this.lingerAt = p.clone(); this.lingerT = 0; this.departing = false; this.trot = false;
    this.path = r.pts; this.set('investigate');
  }
  /** thrown item landing within 20m: monster jogs calmly to check without alerting/panicking */
  investigateThrow(p: THREE.Vector3, radius = 20) {
    if (!this.alive || !['wander', 'listen', 'investigate', 'search'].includes(this.state)) return;
    if (this.soundDistance(p, radius) > radius) return;
    const r = this.nav.path(this.pos, p, 260, this.wall); if (!r) return;
    this.lingerAt = p.clone(); this.lingerT = 0; this.departing = false; this.trot = true;
    this.path = r.pts; this.set('investigate');
  }
  /** a door went to pieces: it knows exactly where, however far away it is */
  lockOn(p: THREE.Vector3) {
    if (!this.alive || this.state === 'scare' || this.state === 'script') return;
    this.must = p.clone(); this.heardAt.copy(p); this.sinceHeard = 0;
    this.lingerAt = p.clone(); this.lingerT = 0; this.departing = false; this.trot = false;
    if (!this.deaf && this.state !== 'chase' && this.state !== 'alert') this.set('alert');
  }
  /**
   * player climbed into a hiding wardrobe.
   * - normal/easy: loses track immediately (safe hide).
   * - hard: monster NEVER immediately drops aggro; it runs to the sound spot / wardrobe front to check.
   *   - if player hid in sight (`seen`), monster yanks them straight out on arrival.
   *   - if player hid early, monster pauses 10s in front of the wardrobe for the breath-holding rhythm check.
   */
  onPlayerHide(front: THREE.Vector3, hard: boolean): boolean {
    const dist = this.pos.distanceTo(front);
    const sameFloor = Math.abs(this.pos.y - front.y) < 1.8;
    const hasLOS = this.nav.direct(this.pos, front, this.wall);
    const seen = hard && sameFloor && hasLOS && (
      ((this.state === 'chase' || this.state === 'alert') && dist < 9.5) ||
      dist < 4.5
    );
    this.playerHidden = true;
    this.audible = false; this.wasAudible = false; this.stareAt = null;
    if (hard && (seen || this.state === 'chase' || this.state === 'alert' || this.state === 'search' || (sameFloor && dist < 24))) {
      this.wardrobeCheck = { front: front.clone(), seen };
      this.yankTarget = seen ? front.clone() : null;
      this.must = front.clone();
      this.heardAt.copy(front);
      this.sinceHeard = 0;
      this.departing = false;
      this.trot = false;
      if (!this.deaf && this.state !== 'chase') this.set('chase');
      return seen;
    }
    // normal/easy or far away: monster does NOT know player is inside
    this.yankTarget = null;
    this.wardrobeCheck = null;
    if (this.state === 'chase' || this.state === 'alert') {
      this.must = null;
      this.sinceHeard = 99;
      this.lingerAt = front.clone();
      this.set('search');
    }
    return false;
  }
  /** called by Game when player clears the 10s hard-mode rhythm check inside the wardrobe */
  wardrobeCleared(front: THREE.Vector3) {
    this.wardrobeCheck = null; this.yankTarget = null; this.stareAt = null; this.must = null;
    this.departFrom(front);
  }
  /** hold the monster right outside the wardrobe for the 10s breath-hold rhythm game */
  holdAtWardrobe(target: THREE.Vector3) {
    this.path = []; this.wardrobeCheck = null; this.yankTarget = null; this.must = null;
    this.stareAt = target.clone(); this.quiet = 11.5;
    this.set('listen');
  }
  onPlayerUnhide() { this.playerHidden = false; this.yankTarget = null; this.wardrobeCheck = null; this.stareAt = null; }
  /** loud story event (cable car siren): reliably summon the monster so it arrives quickly */
  summon(to: THREE.Vector3) {
    if (!this.alive || this.state === 'scare' || this.state === 'script') return;
    this.lure = to.clone(); this.lingerAt = null; this.lingerT = 0; this.departing = false;
    // if stranded very far away on the huge building, relocate it closer to the upper stairwell so it arrives on time
    if (this.pos.distanceTo(to) > 85) {
      const startRow = Math.max(PLACES.gateRow + 1, 10 + Math.floor(Math.random() * 5));
      const off = (Math.random() < 0.5 ? -1 : 1) * (2 + Math.floor(Math.random() * 3));
      const bay = Math.max(1, Math.min(BAYS.length - 2, PLACES.core + off));
      this.body.place(this.nav.corridorSpot(startRow, bay), Math.PI / 2);
      this.wall = 0; this.body.climb = null;
    }
    const r = this.nav.path(this.pos, to, 420, this.wall);
    this.path = r ? r.pts : [];
    if (!this.deaf && !this.hunting) this.set('investigate');
  }
  /** force the monster to leave a sound spot far behind after lingering 30 seconds */
  private departFrom(at: THREE.Vector3) {
    this.lingerAt = null; this.lingerT = 0; this.must = null; this.lure = null; this.departing = true;
    const locked = this.gateClosed();
    const goal = this.nav.scout(this.pos, 65, (x, y, _z, kind, d) => {
      if (locked && !this.vertical && rowAt(y + 0.2) > PLACES.gateRow) return -1e6;
      if (d < 14) return -20;
      const far = Math.hypot(x - at.x, (y - at.y) * 2.2);
      return far * 2.0 + (kind === 'c' ? 6 : 0) + Math.random() * 10;
    }, this.wall);
    if (goal) this.go(goal, 400);
    else this.path = [];
    this.set('wander');
  }
  /** the alarm: five seconds in which it can do nothing but hold its head */
  buzz(from: THREE.Vector3): boolean {
    if (!this.alive || ['held', 'air', 'scare', 'script'].includes(this.state) || this.center.distanceTo(from) > BUZZ_RANGE) return false;
    this.path = []; this.yankTarget = null; this.set('agony'); return true;
  }

  /* ---------------------------------------------------------------- locomotion */
  private go(to: THREE.Vector3, limit = 260): boolean { const r = this.nav.path(this.pos, to, limit, this.wall); this.path = r ? r.pts : []; return !!r; }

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
    const locked = this.gateClosed();
    const goal = this.nav.scout(this.pos, 38, (x, y, _z, kind, d) => {
      if (locked && !this.vertical && rowAt(y + 0.2) > PLACES.gateRow) return -1e6;
      if (d < 4) return -10;
      let s = Math.random() * 14 + (kind === 'c' ? 7 : kind === 'W' ? 4 : kind === 'p' ? 3 : 0);
      if (avoid) {
        s += Math.min(28, Math.hypot(x - avoid.x, (y - avoid.y) * 1.8)) * 1.8;
      } else {
        // softly keep patrol from drifting to the empty extreme ends of the 200m building
        const pd = Math.hypot(x - player.x, (y - player.y) * 1.5);
        if (pd > 42) s -= (pd - 42) * 0.45;
        if (drift < 0.42 && Math.abs(rowAt(y + 0.2) - pr) < Math.abs(row - pr)) s += 16; // occasionally haunts player's storey
      }
      if (rowAt(y + 0.2) !== row) s -= 4;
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

    // 30s linger cap after reaching/hearing a sound source: force monster to leave far away
    if (this.lingerAt && !this.deaf && !this.lure && !this.yankTarget && this.state !== 'chase' && this.state !== 'alert') {
      const dl = Math.hypot(this.pos.x - this.lingerAt.x, this.pos.z - this.lingerAt.z);
      if (dl < 10 && Math.abs(this.pos.y - this.lingerAt.y) < 2.8) {
        this.lingerT += dt;
        if (this.lingerT >= LINGER_MAX) this.departFrom(this.lingerAt);
      } else if (this.departing) {
        this.lingerAt = null; this.lingerT = 0;
      }
    }

    switch (this.state) {
      case 'wander': {
        P.tilt = 0; this.laneT -= dt; if (this.laneT < 0) { this.laneT = 6 + Math.random() * 6; this.lane = Math.random() < 0.5 ? -1 : 1; }
        if (this.must) { this.set('chase'); break; }
        if (this.lure) { this.go(this.lure, 420); this.set('investigate'); break; }
        if (!this.path.length) { this.departing = false; this.roam(player); }
        if (!this.wall && this.nav.zone(this.pos).k === 'corr') P.wall = -Math.sin(b.yaw) * this.lane > 0 ? 1 : -1;
        if (this.path.length && (this.path[0].w || this.wall)) P.quad = 1;
        if (this.walk('wander', dt, player)) { this.set('listen'); this.quiet = 1.8 + Math.random() * 2.6; }
        // face-to-face jumpscare even if player is standing completely still
        if (this.canCatch(player, eye, true)) { this.set('scare'); this.path = []; this.hooks.caught(); break; }
        break;
      }
      case 'listen': {
        P.tilt = Math.sin(this.t * 1.3) > 0 ? 1 : -0.8; P.open = this.stareAt ? 0.55 : 0.25;
        if (this.stareAt && !this.wall) this.face(this.stareAt, dt, 6);
        if (this.canCatch(player, eye, true)) { this.set('scare'); this.path = []; this.hooks.caught(); break; }
        if (this.must) this.set('chase'); else if (this.t > this.quiet) { this.stareAt = null; this.set('wander'); }
        break;
      }
      case 'investigate': {
        P.open = this.trot ? 0.2 : 0.3; if (this.path.length && (this.path[0].w || this.wall)) P.quad = 1;
        const spdBoost = this.lure ? 1.85 : this.trot ? 1.45 : 1;
        if (this.walk('investigate', dt, player, spdBoost)) {
          if (this.lure && this.pos.distanceTo(this.lure) < 3) this.lure = null;
          else if (this.lure) { this.go(this.lure, 420); break; }
          if (!this.lingerAt) { this.lingerAt = this.pos.clone(); this.lingerT = 0; }
          this.trot = false;
          this.set('listen'); this.quiet = 3.0;
        }
        if (this.canCatch(player, eye, true)) { this.set('scare'); this.path = []; this.hooks.caught(); break; }
        break;
      }
      case 'alert': { // the shock before the hunt
        P.open = 1; P.tilt = 0; if (!this.wall) this.face(this.heardAt, dt, 8);
        if (this.canCatch(player, eye, true)) { this.set('scare'); this.path = []; this.hooks.caught(); break; }
        if (this.t > 0.85) { this.set('chase'); this.repath = 0; }
        break;
      }
      case 'chase': {
        P.quad = 1; P.open = 0.72 + 0.28 * Math.sin(this.t * 9); P.speed = SPEED.chase;
        const wc = this.wardrobeCheck;
        const aim = wc ? wc.front : this.yankTarget ? this.yankTarget : (this.must && this.sinceHeard > 0.7 ? this.must : this.heardAt);
        this.repath -= dt; let lost = false;
        // (hanging between two holds it finishes the move before it thinks again)
        if (this.repath <= 0) { this.repath = this.wall ? 0.4 : 0.22; if (!this.go(aim)) { this.path = []; lost = true; } }
        const done = this.walk('chase', dt, player);
        if (wc) {
          const yd = Math.hypot(this.pos.x - wc.front.x, this.pos.z - wc.front.z);
          if (yd < 1.95 && Math.abs(this.pos.y - wc.front.y) < 1.5 && !this.wall) {
            const wasSeen = wc.seen;
            this.wardrobeCheck = null; this.yankTarget = null; this.must = null; this.path = [];
            if (this.hooks.wardrobeArrive) this.hooks.wardrobeArrive(wasSeen);
            else if (wasSeen && this.hooks.yank) { this.set('scare'); this.hooks.yank(); }
            else this.set('listen');
            break;
          }
          if (lost && this.t > 6.5) { this.wardrobeCheck = null; this.yankTarget = null; this.must = null; this.set('search'); }
          break;
        }
        if (this.yankTarget) {
          const yd = Math.hypot(this.pos.x - this.yankTarget.x, this.pos.z - this.yankTarget.z);
          if (yd < 1.85 && Math.abs(this.pos.y - this.yankTarget.y) < 1.5 && !this.wall) {
            this.yankTarget = null; this.must = null; this.set('scare'); this.path = [];
            if (this.hooks.yank) this.hooks.yank(); else this.hooks.caught();
            break;
          }
          if (lost && this.t > 4.5) { this.yankTarget = null; this.must = null; this.set('search'); }
          break;
        }
        if (this.canCatch(player, eye, false)) { this.set('scare'); this.path = []; this.hooks.caught(); break; }
        if (this.must) { if (this.pos.distanceTo(this.must) < 1.5 && !this.wall) { this.must = null; this.lingerAt = this.pos.clone(); } else if (lost && this.t > 5) { this.must = null; this.set('search'); } }
        else if ((done && this.sinceHeard > 0.35) || this.sinceHeard > LOSE_AFTER + 1.5) { this.lingerAt ??= this.heardAt.clone(); this.set('search'); }
        break;
      }
      case 'search': { // lost: three seconds of listening, then it leaves
        P.open = 0.55; P.tilt = Math.sin(this.t * 2.2); if (!this.wall) P.quad = Math.max(0, 0.5 - this.t);
        if (this.canCatch(player, eye, true)) { this.set('scare'); this.path = []; this.hooks.caught(); break; }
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

  /** arm's length, face-to-face contact (even when standing completely still!), and nothing solid in between */
  private canCatch(player: THREE.Vector3, eye: THREE.Vector3, contact = false): boolean {
    if (this.wall || this.playerHidden) return false;
    const dx = player.x - this.pos.x, dz = player.z - this.pos.z, d = Math.hypot(dx, dz);
    const reach = contact ? 0.86 : 0.96;
    if (d > reach || Math.abs(player.y - this.pos.y) > 1.1) return false;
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

  /** put it out of reach after it caught somebody or after a safe respawn */
  relocate(from: THREE.Vector3) {
    const locked = this.gateClosed();
    const g = this.nav.scout(this.pos, 60, (x, y, _z, k) => {
      if (locked && !this.vertical && rowAt(y + 0.2) > PLACES.gateRow) return -1e6;
      return (k === 'c' ? 6 : 0) + Math.min(46, Math.hypot(x - from.x, (y - from.y) * 2, _z - from.z));
    }, this.wall);
    this.loose();
    const fallback = this.nav.corridorSpot(locked ? Math.min(PLACES.gateRow, ROW_MIN + 4) : ROW_MIN + 4, PLACES.core + 8);
    this.body.place(g ?? fallback, 0);
    this.sinceHeard = 99; this.set('wander');
  }
}
