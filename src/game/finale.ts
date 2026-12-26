import * as THREE from 'three';
import { BAYS, PLACES, ROOF_Y, TWIN_Z } from '../world/layout';
import { DOOR_HALF, type Dream } from '../world/dream';
import { probe } from '../world/probe';
import type { Soundscape, Mood } from './audio';
import type { GravGun } from './gravgun';
import type { Monster } from './monster';
import type { Diff } from './plan';
import type { Player } from './player';
import { Props } from './props';
import type { Story } from './story';

export type EndingId = 'quiet' | 'normal' | 'true';
export interface Shot { eye: THREE.Vector3; at: THREE.Vector3; fov: number }
type Phase = 'depart' | 'leap' | 'climb' | 'gun' | 'cast' | 'dark' | 'tease' | 'turn' | 'rock' | 'stomp' | 'below' | 'fall' | 'deep' | 'slump' | 'void' | 'field' | 'over';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const S01 = (a: number, b: number, x: number) => THREE.MathUtils.smoothstep(x, a, b);
const G = 13.5, CX = BAYS[PLACES.core].x0, UP = 2.4, LIFT = 1.22, HALF = 0.95;
/** when the boot comes down, and on which hand */
const STOMPS: [number, 0 | 1][] = [[0.7, 1], [1.2, 1], [1.62, 1], [2.35, 0], [2.8, 0], [3.2, 0], [3.62, 0]];

/**
 * The last ride, one per difficulty.
 *   easy    whatever happens, the building goes dark behind you
 *   normal  it could jump and does not, and across the void the next building lights up
 *   hard    you shake it off with your own two feet, and then there is a door
 */
export class Finale {
  active = false; id: EndingId = 'quiet'; phase: Phase = 'depart';
  /** external camera, or null while we see through the player's eyes */
  shot: Shot | null = null;
  /** point the player's head is drawn to in first person */
  aim: THREE.Vector3 | null = null; pull = 6;
  /** may the player walk around? */
  free = true; showPlayer = true;
  /** where he stands in the car while he may not */
  stand: [number, number] = [0, 0.3];
  fade = 1; white = 0; dawn = 0; blackout = 0; litTop = 999; fear = 0; hurt = 0; shake = 0; exposure: number | null = null; clear = 1; twin = 0; dream = 0; day = 0;
  /** body of the player */
  sit = 0; brace = 0; sway = 0; leg: { k: number; at: THREE.Vector3 } | null = null; eyeDrop = 0; roll = 0; zoom = 1;
  /** real world-space hand grip targets (e.g. gondola rails during rock/stomp) */
  leftGrip: THREE.Vector3 | null = null; rightGrip: THREE.Vector3 | null = null;
  /** nothing but white is left of the building */
  gone = false;
  /** true when launched from debug preview (never counts as a real clear) */
  preview = false;
  focus: { label: string; act: () => void; at: () => THREE.Vector3 } | null = null;
  t = 0; private s = 0; private dist = 0; private speed = 0; private halt = false; private sag = 0; private sagV = 0; private tilt = 0; private tiltV = 0; private lamp = 1; private darkT = -1;
  private vel = V(0, 0, 0); private p0 = V(0, 0, 0); private path: THREE.Vector3[] = []; private seen = new Set<string>(); private mood: Mood = 'mute'; private light = new Float32Array(12); private foe = false; private opening = false; private doorP = V(0, 0, 0);
  gentle = false; private wait = 1.15;

  constructor(private story: Story, private monster: Monster, private gun: GravGun, private player: Player, private audio: Soundscape, private dreamland: Dream, private done: (id: EndingId, preview: boolean) => void) {}

  /** walking on his own two feet in the epilogue */
  get walking() { return this.active && (this.phase === 'void' || this.phase === 'field'); }

  begin(diff: Diff, startPhase?: 'rock' | 'void' | 'field', isPreview = false) {
    this.stop(); this.active = true; this.preview = isPreview; this.t = this.s = 0; this.phase = 'depart'; this.free = true; this.showPlayer = true; this.fade = 1; this.dist = this.speed = this.sag = this.sagV = this.tilt = this.tiltV = 0; this.lamp = 1; this.blackout = 0; this.seen.clear(); this.mood = 'mute'; this.path = []; this.halt = false; this.darkT = -1; this.opening = false;
    this.id = diff === 'easy' ? 'quiet' : diff === 'hard' ? 'true' : 'normal'; this.foe = this.monster.alive || isPreview; this.gun.drop();
    if (isPreview || startPhase) {
      this.story.called = true; this.story.arrived = true; this.story.leaving = 1;
      this.story.cabin.visible = true;
    }
    if (startPhase) {
      this.dist = startPhase === 'rock' ? 8 : 26;
      this.story.placeCabin(this.dist, 0, 0, 0, startPhase === 'rock' ? 1 : 0);
      this.story.cabinDelta.set(0, 0, 0);
      const c = this.story.cabin.position;
      this.player.vel.set(0, 0, 0); this.player.keys.clear();
      this.player.pos.set(c.x, c.y + 0.02, c.z + 0.14);
      if (startPhase === 'rock') {
        const b = this.monster.script();
        b.root.visible = true; b.gripK = [1, 1];
        Object.assign(b.pose, { quad: 0, open: 0.7, shield: 0, flail: 0, tilt: 0, reach: 0, speed: 0, wall: 0, hang: 1 });
        this.foe = true; this.free = false;
        this.player.yaw = 0; this.player.pitch = -0.12;
        this.go('rock');
      } else if (startPhase === 'void') {
        this.foe = false; this.halt = true; this.gone = true; this.story.openFront = true;
        this.doorP.set(c.x, c.y - 0.09, c.z - 7.4);
        this.dreamland.void(this.doorP, c.y - 0.09, 1);
        this.player.pos.set(c.x, c.y - 0.09, c.z - 1.2); this.player.yaw = 0; this.player.pitch = 0;
        this.go('void');
      } else if (startPhase === 'field') {
        this.foe = false; this.halt = true; this.gone = true; this.story.openFront = true;
        this.doorP.set(c.x, c.y - 0.09, c.z - 7.4);
        this.dreamland.open = 1;
        this.dreamland.field(this.doorP.y, 0, this.doorP);
        this.player.pos.set(this.doorP.x, this.doorP.y + 0.02, this.doorP.z - 0.9); this.player.yaw = 0; this.player.pitch = 0.05;
        this.go('field');
      }
      return;
    }
    if (isPreview) {
      this.story.placeCabin(0, 0, 0, 0, 1);
      this.story.cabinDelta.set(0, 0, 0);
      const c = this.story.cabin.position;
      this.player.pos.set(c.x, c.y + 0.02, c.z + 0.16);
      this.player.vel.set(0, 0, 0); this.player.keys.clear();
      this.player.yaw = 0; this.player.pitch = -0.05;
    }
    if (this.foe) { // it takes the shortest way: out of the hut, or from wherever the siren has lured it on the roof
      const m = this.monster.pos, near = m.y > ROOF_Y - 0.5 && m.z < 0.6 && Math.abs(m.x - this.dock.x) < 26, b = this.monster.script(), D = this.dock;
      const start = near ? V(m.x, ROOF_Y, m.z) : V(CX + 0.52, ROOF_Y, -2.35), up = near && m.z > -3 && Math.abs(m.x - D.x) < 1, side = Math.sign(start.x - D.x) || 1;
      this.path = [...(near ? [] : [V(CX + 0.52, ROOF_Y, -3.85)]), ...(up ? [] : [V(near ? start.x : D.x - 0.4, ROOF_Y, -3.62), V(D.x + side * 0.3, ROOF_Y, -3.62), V(D.x, ROOF_Y, -3.05)]), V(D.x, ROOF_Y + 1.14, -0.12)];
      let len = 0, q = start; for (const w of this.path) { len += Math.hypot(w.x - q.x, w.z - q.z); q = w; } this.wait = Math.max(1.15, 3.2 - len / 6.9); // it always arrives when the gap has opened
      start.y = ROOF_Y + THREE.MathUtils.clamp((start.z + 3) / 1.5, 0, 1) * 1.14 * (up ? 1 : 0);
      b.place(start, near ? b.yaw : Math.PI); b.root.visible = near; b.gripK = [0, 0]; Object.assign(b.pose, { quad: 0, open: 0, shield: 0, flail: 0, tilt: 0, reach: 0, speed: 0, wall: 0, hang: 0 });
    }
  }
  stop() {
    this.active = false; this.preview = false; this.shot = null; this.aim = null; this.focus = null; this.leg = null; this.leftGrip = this.rightGrip = null; this.white = this.dawn = this.blackout = this.hurt = this.fear = this.shake = this.twin = this.dream = this.day = this.sit = this.brace = this.sway = this.eyeDrop = this.roll = 0; this.clear = this.zoom = 1; this.litTop = 999; this.exposure = null; this.gun.cine = null; this.lamp = 1; this.gone = false; this.stand = [0, 0.3];
    this.story.openFront = false; this.dreamland.hide(); this.audio.heaven(0); this.player.roll = 0; const b = this.monster.body; b.gripK = [0, 0]; b.pose.hang = 0;
  }
  skip() { if (this.active && this.t > 1) this.end(); }
  private end() { const id = this.id, pv = this.preview; this.phase = 'over'; this.active = false; this.gun.cine = null; this.done(id, pv); }
  private get dock() { return this.story.dockPoint; }
  private go(p: Phase) { this.phase = p; this.s = 0; }
  /** fires once per phase when the clock passes `at` */
  private once(k: string, at: number) { const q = this.phase + k; if (this.s < at || this.seen.has(q)) return false; this.seen.add(q); return true; }
  private edge() { const c = this.story.cabin.position; return V(c.x, c.y, c.z - HALF); }

  update(dt: number) {
    if (!this.active) return;
    this.t += dt; this.s += dt;
    const M = this.monster.body, P = M.pose, s = this.s, calm = !this.foe || ['dark', 'turn', 'deep', 'slump', 'void', 'field'].includes(this.phase);
    /* the car on its rope */
    const cruise = this.halt ? 0 : this.phase === 'tease' ? 0.42 : this.phase === 'dark' ? 2.4 : this.phase === 'turn' || this.phase === 'slump' ? 1.9 : 1.2;
    if (this.t > 0.5) this.speed += (cruise - this.speed) * Math.min(1, dt * (this.halt ? 2.4 : 0.55)); if (this.halt && this.speed < 0.004) this.speed = 0;
    this.dist += this.speed * dt;
    this.sagV += (-this.sag * 46 - this.sagV * 2.6) * dt; this.sag += this.sagV * dt; this.tiltV += (-this.tilt * 30 - this.tiltV * 1.9) * dt; this.tilt += this.tiltV * dt; this.shake *= Math.exp(-dt * 3.2);
    this.story.placeCabin(this.dist, this.halt && this.speed === 0 ? 0 : this.sag, this.halt && this.speed === 0 ? 0 : this.tilt, this.walking ? 0 : Math.sin(this.t * 0.9) * 0.012 + this.roll, this.lamp);
    this.fear += ((calm ? 0 : 0.7) * S01(1.2, 3, this.t) - this.fear) * Math.min(1, dt * 3);

    switch (this.phase) {
      case 'depart': if (this.foe) this.depart(dt); else if (this.id === 'quiet' ? s > 0.4 : s > 3.4) this.go(this.id === 'quiet' ? 'dark' : this.id === 'normal' ? 'turn' : 'slump'); break;
      case 'leap': {
        const u = Math.min(1, s / 0.55), e = this.edge(), to = V(e.x, e.y - UP, e.z - 0.2);
        M.pos.lerpVectors(this.p0, to, u); M.pos.y += Math.sin(u * Math.PI) * 0.55; M.yaw = 0; P.quad = 0; P.flail = 0.35; P.open = 1; P.hang = u > 0.45 ? 1 : 0; this.hold(0.3, 0.02, 0.02); M.gripK = [S01(0.5, 1, u), S01(0.5, 1, u)]; this.aim = M.pos.clone().setY(M.pos.y + 1.6); this.pull = 8;
        if (u >= 1) { this.audio.cue('grab', e); this.audio.creature('slap', 2); this.sagV = -2.6; this.tiltV = -0.85; this.shake = 1; this.mood = 'mad'; this.go('climb'); }
        break;
      }
      case 'climb': {
        const up = S01(0.45, 1.75, s), e = this.edge(); P.flail = 0; P.hang = 1; P.open = 0.35 + 0.65 * S01(1.1, 1.5, s); this.mood = 'mad';
        this.hang(UP - LIFT * up - 0.05 * Math.sin(s * 9) * (1 - up)); this.hold(0.3, s > 1.6 ? 0.3 : 0.02, s > 1.15 ? 0.34 : 0.02); M.gripK = [s > 1.42 && s < 1.6 ? 0.25 : 1, s > 0.95 && s < 1.15 ? 0.25 : 1];
        if (this.once('slap', 1.17) || this.once('slap2', 1.62)) { this.audio.creature('slap', 2); this.shake = Math.max(this.shake, 0.55); this.sagV -= 0.7; } if (this.once('creak', 0.5)) this.audio.cue('creak', e);
        this.aim = V(e.x, e.y + 0.1 + 0.6 * up, e.z - 0.2); this.pull = 9;
        if (s > 2.05) this.go(this.id === 'quiet' ? 'gun' : 'rock');
        break;
      }
      case 'gun': case 'cast': this.gunFight(dt); break;
      case 'dark': this.dark(dt); break;
      case 'tease': this.tease(dt); break;
      case 'turn': this.turn(dt); break;
      case 'rock': this.rock(); break;
      case 'stomp': this.stomp(); break;
      case 'below': case 'fall': case 'deep': this.falling(dt); break;
      case 'slump': this.slump(dt); break;
      case 'void': case 'field': this.epilogue(dt); break;
    }
    if (this.foe && M.root.visible) { const h = M.free ? M.pos.clone().add(V(0, 0.95, 0).applyQuaternion(M.free)) : V(M.pos.x, M.pos.y + 1, M.pos.z); probe(h.x, h.y, h.z, this.light); Props.lightUniforms(M.material, this.light); M.update(dt); }
    this.audio.beast(!this.foe || !M.root.visible ? null : M.headWorld, this.mood, 0);
  }

  private hold(half: number, zl: number, zr: number) { const e = this.edge(), b = this.monster.body; b.grip[0].set(e.x + half, e.y + 0.05, e.z + zl); b.grip[1].set(e.x - half, e.y + 0.05, e.z + zr); }
  private hang(drop: number) { const e = this.edge(), b = this.monster.body; b.yaw = 0; b.pos.set(e.x + 0.03 * Math.sin(this.t * 2.3), e.y - drop, e.z - 0.2 + 0.05 * Math.sin(this.t * 1.9)); }
  private look(p: THREE.Vector3, s: number) { this.free = false; this.aim = V(p.x, p.y + 0.8, p.z); this.pull = 2 + S01(1.75, 2.8, s) * 5; }
  private stepY(z: number) { return ROOF_Y + (Math.abs(this.monster.body.pos.x - this.dock.x) < 0.8 ? THREE.MathUtils.clamp((z + 3) / 1.5, 0, 1) * 1.14 : 0); }

  /* ---------------------------------------------------------------- the race to the edge */
  private depart(dt: number) {
    const M = this.monster.body, P = M.pose, s = this.s;
    if (this.once('cry', 0.75)) { M.root.visible = true; this.mood = 'alert'; }
    if (s < this.wait) { P.open = s > 0.75 ? 1 : 0.2; P.tilt = 0; const c = this.story.cabin.position, w = Math.atan2(c.x - M.pos.x, c.z - M.pos.z); let a = w - M.yaw; a = Math.atan2(Math.sin(a), Math.cos(a)); if (s > 0.6) M.yaw += a * Math.min(1, dt * 6); if (s > 1.75) this.look(M.pos, s); return; }
    P.quad = 1; P.open = 0.8; P.speed = 6.6; if (s > 1.9) this.mood = 'mad';
    let left = 6.9 * dt; while (left > 0 && this.path.length) { const w = this.path[0], d = V(w.x - M.pos.x, 0, w.z - M.pos.z), L = d.length(); if (L <= left) { M.pos.x = w.x; M.pos.z = w.z; left -= L; this.path.shift(); } else { M.pos.addScaledVector(d, left / L); const want = Math.atan2(d.x, d.z); let a = want - M.yaw; a = Math.atan2(Math.sin(a), Math.cos(a)); M.yaw += a * Math.min(1, dt * 13); left = 0; } }
    M.pos.y = this.stepY(M.pos.z); if (s > 1.75) this.look(M.pos, s);
    if (!this.path.length) { this.p0.copy(M.pos); this.audio.creature('slap', 2); this.go(this.id === 'normal' ? 'tease' : 'leap'); }
  }

  /* ---------------------------------------------------------------- easy: thrown where it belongs */
  private gunFight(dt: number) {
    const M = this.monster.body, P = M.pose, s = this.s, e = this.edge(), eyeY = this.player.pos.y + 1.6;
    if (this.phase === 'gun') {
      if (this.once('grab', 0.12)) { this.audio.gun('grab'); this.p0.copy(M.pos); this.mood = 'held'; M.free = new THREE.Quaternion(); }
      if (s < 0.12) { this.hang(UP - LIFT); this.hold(0.3, 0.3, 0.34); return; }
      const u = S01(0.12, 0.95, s), to = V(e.x + 0.02, eyeY - 1.75, e.z - 1.05); M.gripK = [1 - S01(0.12, 0.4, s), 1 - S01(0.22, 0.55, s)]; P.hang = 1 - S01(0.1, 0.4, s); P.flail = u; P.open = 0.55 + 0.45 * Math.sin(s * 21); this.hold(0.3, 0.3, 0.34);
      M.pos.lerpVectors(this.p0, to, u); M.pos.x += Math.sin(s * 5) * 0.06 * u; M.pos.y += Math.sin(s * 4.1) * 0.05 * u; M.free!.setFromEuler(new THREE.Euler(Math.sin(s * 6) * 0.22 * u, Math.sin(s * 3.4) * 0.3 * u, Math.sin(s * 4.7) * 0.25 * u));
      this.gun.cine = { at: M.pos.clone().add(V(0, 1.05, 0)), on: true }; this.aim = M.pos.clone().add(V(0, 1.15, 0)); this.shake = Math.max(this.shake, 0.12);
      // not back onto the roof this time: sideways, out over the edge of everything
      if (s > 1.6) { this.gun.cine = { at: null, on: false }; this.gun.recoil(); this.audio.gun('launch'); this.audio.say('fall', 1.3); this.mood = 'mute'; this.shake = 1; this.tiltV = 0.6; this.vel.set(4.6, 3.6, 0.5); this.go('cast'); }
      return;
    }
    P.flail = 1; P.hang = 0; P.open = 0.6 + 0.4 * Math.sin(s * 17); this.vel.y -= G * dt; M.pos.addScaledVector(this.vel, dt); M.free!.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-3.1 * dt, 1.1 * dt, 1.6 * dt)));
    this.aim = M.pos.clone().add(V(0, 0.9, 0).applyQuaternion(M.free!)); this.pull = 10; if (s > 1.6) this.pull = 3;
    if (s > 0.5 && s < 3.2) { const m = M.pos.clone().add(V(0, 1, 0).applyQuaternion(M.free!)), k = s - 0.5; this.shot = { eye: V(m.x - 1.7 - k * 0.3, m.y + 2.0 + k * k * 1.5, m.z + 2.3 + k * 0.5), at: m, fov: 58 }; this.exposure = 0.75; this.clear = 0.6; }
    if (s > 3.2) { M.free = null; M.root.visible = false; this.shot = null; this.exposure = null; this.clear = 1; this.go('dark'); }
  }
  /** nobody left: the lamps go out from the top, then the whole sky, fog and gondola bulb die into pitch black */
  private dark(dt: number) {
    const s = this.s, from = 1.8; this.darkT += dt; this.litTop = s < from ? 999 : 58 - (s - from) * 9.2;
    if (this.once('tell', from - 0.25)) this.audio.cue('dead', V(0, ROOF_Y, 0)); for (let i = 0; i < 8; i++) if (this.once('k' + i, from + 0.1 + i * 1.02)) this.audio.cue('dead', V(this.dock.x, 48 - i * 9, 0));
    this.blackout = S01(3.8, 12.2, s);
    this.lamp = Math.max(0, 1 - S01(4.2, 11.4, s));
    this.audio.still = S01(3.0, 11.5, s);
    this.aim = s > 0.5 && s < 4.6 ? V(this.dock.x + 1.5, 45 - Math.max(0, s - 2.5) * 5, 0) : null; this.pull = 2.6 * S01(0.5, 1.6, s); if (s > 4.6) this.free = true;
    this.fade = 1 - S01(11.6, 13.8, s); if (s > 14.2) this.end();
  }

  /* ---------------------------------------------------------------- normal: it could, and it does not */
  private tease(dt: number) {
    const M = this.monster.body, P = M.pose, s = this.s; let z = this.p0.z, x = this.p0.x;
    if (s < 3.4) { // crouched on the last step, weight going from hand to hand; once it almost goes
      P.quad = 0.78 - 0.12 * Math.sin(s * 2.6); P.open = 0.85 + 0.15 * Math.sin(s * 14); P.speed = 0; this.mood = s < 2.5 ? 'mad' : 'listen'; const feint = Math.sin(S01(1.75, 2.35, s) * Math.PI);
      x += 0.09 * Math.sin(s * 3.4); z += -0.12 + 0.12 * Math.sin(s * 5.2) + 0.46 * feint; M.yaw = 0.16 * Math.sin(s * 2.1); if (this.once('feint', 1.9)) { this.audio.creature('slap', 2); this.shake = 0.35; }
      M.pos.set(x, this.stepY(Math.min(z, -0.12)), z);
    } else if (s < 5.7) { // something else has its attention
      this.mood = 'mute'; P.quad = 0.7 * (1 - S01(3.4, 4.5, s)); P.open = 0.75 * (1 - S01(3.5, 4.4, s)) + 0.05; P.tilt = S01(4.3, 4.8, s) - 1.8 * S01(5.0, 5.3, s); M.yaw *= Math.exp(-dt * 3); M.pos.set(this.p0.x, this.stepY(this.p0.z - 0.1), this.p0.z - 0.1); if (this.once('j', 4.0)) this.audio.creature('joint', 1);
    } else { // and it leaves, humming, without hurry
      P.quad = 0; P.open = 0.05; P.tilt = 0; this.mood = 'mute'; if (this.once('hum', 6.0)) this.audio.say('hum', 1.0, 0.92); this.away(dt);
    }
    this.clear = 1 - 0.62 * S01(0, 1.2, s); this.aim = V(M.pos.x, M.pos.y + 1.2, M.pos.z); this.pull = 5; this.zoom = 1 - 0.36 * S01(0.3, 2.2, s); if (s > 9.6) this.go('turn');
  }
  private away(dt: number) {
    const M = this.monster.body, to = M.pos.z > -3.5 ? V(this.dock.x, 0, -3.7) : V(this.dock.x + 14, 0, -5.2), d = V(to.x - M.pos.x, 0, to.z - M.pos.z).normalize(); let a = Math.atan2(d.x, d.z) - M.yaw; a = Math.atan2(Math.sin(a), Math.cos(a));
    M.yaw += a * Math.min(1, dt * 2.4); M.pos.addScaledVector(d, 1.25 * dt * Math.max(0, Math.cos(a))); M.pos.y = this.stepY(M.pos.z);
  }
  private turn(dt: number) {
    const s = this.s, c = this.story.cabin.position, M = this.monster.body; this.free = false; this.zoom = 0.64 + 0.36 * S01(0, 2, s); if (this.foe && s < 6) { M.pose.quad = 0; this.away(dt); } else M.root.visible = false;
    this.aim = V(c.x + 3, 24 + 8 * S01(2, 7, s), TWIN_Z); this.pull = 0.6 + 1.6 * S01(0, 2.5, s); this.stand = [0, 0.05];
    this.clear = 0.38 - 0.24 * S01(0.6, 6.0, s) - 0.075 * S01(10.4, 10.7, s); this.twin = 1.05 * S01(2.4, 9.6, s) * (0.25 + 0.75 * S01(2.4, 7.5, s));
    if (this.once('clunk', 2.3)) this.audio.cue('power', V(c.x, c.y, c.z + 14)); for (let i = 0; i < 9; i++) if (this.once('i' + i, 3.0 + i * 0.72)) this.audio.cue('ignite', V(c.x + (i % 3 - 1) * 9, c.y + (i % 2) * 6, c.z + 12));
    this.exposure = this.shot ? 0.92 : null;
    if (s > 10.6) { const k = s - 10.6; this.shot = { eye: V(c.x - 3.4 - k * 0.12, c.y + 2.5 + k * 0.1, c.z - 10.5 - k * 0.2), at: V(c.x + 2.5, c.y - 5, TWIN_Z), fov: 52 }; this.showPlayer = true; }
    this.fade = 1 - S01(15.4, 17.2, s); if (s > 17.6) this.end();
  }

  /* ---------------------------------------------------------------- hard: with your own weight */
  private rock() {
    const M = this.monster.body, P = M.pose, s = this.s, cab = this.story.cabin, c = cab.position, amp = 0.05 + 0.2 * S01(0, 2.6, s), w = s * 4.5, sw = Math.sin(w);
    this.free = false;
    this.roll = amp * sw; this.sway = sw * S01(0, 0.8, s); this.stand = [0.42 * Math.sin(w + 0.5) * S01(0, 1, s), 0.14]; this.brace = 1;
    // real two-handed grip on the gondola's steel waist rails (left/right sides in cabin local space)
    cab.updateMatrixWorld(true);
    this.leftGrip = (this.leftGrip ?? V(0, 0, 0)).set(-0.74, 0.92, -0.32).applyMatrix4(cab.matrixWorld);
    this.rightGrip = (this.rightGrip ?? V(0, 0, 0)).set(0.74, 0.92, -0.32).applyMatrix4(cab.matrixWorld);
    P.hang = 1; P.flail = 0; P.open = 0.6 + 0.4 * Math.sin(s * 11); this.mood = 'mad'; M.gripK = [1, 1];
    this.hang(UP - LIFT + 0.1); M.pos.x -= sw * amp * 2.3; M.free = (M.free ?? new THREE.Quaternion()).setFromEuler(new THREE.Euler(0, 0, -this.roll * 2.0)); this.hold(0.3, 0.3, 0.34);
    if (Math.floor(w / Math.PI) !== Math.floor((w - 4.5 / 60) / Math.PI)) { this.audio.cue('creak', c); this.shake = Math.max(this.shake, 0.3); if (s > 1) this.audio.cue('shove', c); }
    if (s > 1.0 && s < 3.0) this.shot = { eye: V(c.x + 4.4, c.y + 0.35, c.z - 4.7), at: V(c.x - 0.1, c.y + 0.4, c.z - 0.5), fov: 45 }; else this.shot = null;
    this.exposure = this.shot ? 0.95 : null; this.aim = V(c.x, c.y + 0.75, c.z - HALF - 0.2); this.pull = 8;
    if (s > 4.0) { M.free = null; this.go('stomp'); }
  }
  private stomp() {
    const M = this.monster.body, P = M.pose, s = this.s, e = this.edge(), cab = this.story.cabin, last = STOMPS[STOMPS.length - 1][0]; this.shot = null; this.exposure = null; this.roll *= 0.94; this.sway *= 0.92; this.brace = 0.75; P.hang = 1; P.flail = 0;
    cab.updateMatrixWorld(true);
    this.leftGrip = (this.leftGrip ?? V(0, 0, 0)).set(-0.78, 0.92, -0.58).applyMatrix4(cab.matrixWorld);
    this.rightGrip = null;
    const left = [S01(1.62, 1.72, s), 0]; // [right hand gone, left hand gone]
    this.hang(UP - LIFT + 0.1 + 0.34 * left[0]); M.pos.x += 0.22 * left[0]; this.hold(0.3, 0.3, 0.34); M.gripK = [1, 1 - left[0]];
    let k = 0, h: 0 | 1 = 1, up = 0; for (const [at, hand] of STOMPS) { const u = s - at; if (u > -0.36 && u < 0.16) { h = hand; k = S01(-0.36, -0.2, u) * (1 - S01(0.08, 0.16, u)); up = u < 0 ? S01(-0.36, -0.16, u) * (1 - S01(-0.1, 0, u)) * 0.52 : 0; } if (this.once('h' + at, at)) { this.audio.cue('stomp', e); this.audio.say(at === last ? 'mad2' : at > 2 ? 'gargle' : 'hurt', 1.1, 0.95 + Math.random() * 0.3); this.shake = 1.1; this.sagV -= 0.8; this.tiltV -= 0.12; } }
    const next = STOMPS.find(([at]) => s < at + 0.16), hand = next ? next[1] : 0; if (k === 0) h = hand; const g = M.grip[h]; this.leg = { k, at: V(g.x, g.y + 0.06 + up, g.z + 0.02) };
    this.stand = [h ? -0.34 : 0.22, -0.4]; this.aim = V(e.x + (h ? -0.24 : 0.24), e.y + 0.05, e.z + 0.02); this.pull = 7; P.open = 0.9; this.mood = 'mute';
    if (s > last + 0.1) { this.leg = null; this.leftGrip = this.rightGrip = null; this.p0.copy(M.pos); this.vel.set(0.5, -0.4, -0.35); this.audio.say('fall', 1.35); this.sagV = 1.6; this.tiltV = 0.5; this.go('below'); }
  }
  private falling(dt: number) {
    const M = this.monster.body, P = M.pose, s = this.s, c = this.story.cabin.position; P.hang = 0; P.shield = 0; P.flail = 1; P.open = this.phase === 'below' ? 0.7 : 0.75 + 0.25 * Math.sin(this.t * 13); M.gripK = [0, 0]; const q = M.free ?? (M.free = new THREE.Quaternion()); this.roll *= 0.95; this.brace *= 0.95;
    const slow = this.phase === 'below' ? 0.2 + 0.25 * S01(1.0, 2.1, s) : 1, h = dt * slow;
    this.vel.y = Math.max(-27, this.vel.y - 9.5 * h); if (this.phase !== 'below') { this.vel.x += ((5.6 - M.pos.x) * 1.6 - this.vel.x) * Math.min(1, dt * 1.5); this.vel.z += ((7.2 - M.pos.z) * 1.2 - this.vel.z) * Math.min(1, dt * 1.5); }
    M.pos.addScaledVector(this.vel, h); q.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.75 * h, 0.5 * h, 0.35 * h)));
    const mid = M.pos.clone().add(V(0, 1.15, 0).applyQuaternion(q));
    if (this.phase === 'below') { // under the car, looking up past it into the lamp
      this.shot = { eye: V(c.x + 1.75, this.p0.y - 1.35, this.p0.z - 1.5), at: mid.clone().lerp(V(c.x, c.y, c.z), 0.12), fov: 62 }; this.exposure = 0.95; this.stand = [0.1, -0.3];
      if (s > 2.3) { M.pos.set(4.6, 45, 6.6); this.vel.set(0.4, -13, 0.2); this.go('fall'); }
    } else if (this.phase === 'fall') { // side by side, the storeys streaking past
      const a = 0.35 + s * 0.2, r = 2.15 + 0.25 * Math.sin(s * 2);
      this.shot = { eye: V(mid.x + Math.sin(a) * r * 0.9, mid.y + 0.55 - s * 0.12, mid.z + Math.cos(a) * r), at: mid.clone().add(V(0, 0.12, 0)), fov: 56 }; this.exposure = 0.5 + 0.9 * (1 - S01(-12, 6, M.pos.y)); this.shake = 0.16;
      if (M.pos.y < -13) { this.p0.copy(this.shot.eye); this.go('deep'); }
    } else { // the camera stays behind
      const e = V(this.p0.x, this.p0.y - 6 * (1 - Math.exp(-s * 2.2)), this.p0.z); this.shot = { eye: e, at: mid, fov: 56 - 16 * S01(0, 1.2, s) }; this.exposure = 1.4; this.shake = 0.1 * Math.max(0, 1 - s); this.fade = 1 - S01(1.5, 2.5, s);
      if (s > 3.1) { M.free = null; M.root.visible = false; this.shot = null; this.go('slump'); }
    }
  }

  /** he sits down.  After a while it gets light, and the car stops in the middle of nothing */
  private slump(dt: number) {
    const s = this.s, c = this.story.cabin.position, P = this.player; this.free = false; this.roll = this.brace = 0; this.monster.body.root.visible = false; this.mood = 'mute'; this.stand = [0, 0.5]; this.showPlayer = true;
    this.sit = 1 - S01(12.4, 13.6, s); this.fade = S01(0.1, 1.3, s); this.eyeDrop = 0.6 * this.sit;
    if (s < 4.6) { this.shot = { eye: V(c.x + 1.55 - s * 0.05, c.y + 1.3, c.z - 2.75), at: V(c.x - 0.05, c.y + 0.82, c.z + 0.45), fov: 40 }; this.exposure = 0.62; this.aim = null; P.yaw *= Math.exp(-dt * 6); P.pitch += (-0.62 - P.pitch) * Math.min(1, dt * 3); }
    else { this.shot = null; this.exposure = 0.62 - 0.1 * S01(5, 9, s); this.aim = V(c.x, c.y + 1.1 - 0.5 * (1 - S01(5, 8.5, s)), c.z - 6); this.pull = 1.6; }
    this.dawn = 1.75 * S01(3.4, 9.6, s) ** 1.4; this.clear = 1 + 2.2 * S01(5.5, 9.4, s) - 2.55 * S01(9.8, 12, s); this.lamp = 1 - S01(6, 9, s); this.audio.still = S01(4, 9, s);
    if (this.once('halt', 8.6)) { this.halt = true; this.audio.cue('cabin', c); this.tiltV = 0.35; this.shake = 0.3; }
    if (s > 9.7) { this.gone = true; this.doorP.set(c.x, c.y - 0.09, c.z - 7.4); this.dreamland.void(this.doorP, c.y - 0.09, S01(10.6, 11.7, s)); }
    if (this.once('door', 10.6)) this.audio.cue('chime', this.doorP);
    if (s > 13.8) { this.sit = this.eyeDrop = 0; this.free = true; this.aim = null; this.story.openFront = true; this.go('void'); }
  }

  /** from here on nobody holds his hand: he walks, he opens the door, he walks on */
  private epilogue(dt: number) {
    const P = this.player, D = this.dreamland, s = this.s, d = this.doorP; this.free = true; this.aim = null; this.shot = null; this.gone = true; this.focus = null; this.fear = 0; this.audio.still = 1;
    if (this.phase === 'void') {
      this.dawn = 1.75; this.clear = 0.65; this.exposure = 0.52; if (this.opening) D.open = Math.min(1, D.open + dt * 0.62 * (0.4 + 1.2 * Math.sin(Math.min(1, D.open + 0.12) * 3))); D.void(d, d.y, 1); this.audio.heaven(0.55 * D.open);
      const dx = P.pos.x - d.x, dz = P.pos.z - d.z;
      if (!this.opening && dz > 0 && Math.hypot(dx, dz) < 2.3 && Math.cos(P.yaw) > 0.5) this.focus = { label: '开门', act: () => { this.opening = true; this.audio.door('open', D.doorAt); this.audio.cue('chime', D.doorAt); }, at: () => D.knob(V(0, 0, 0)) };
      if (this.opening && D.open > 0.45 && dz < 0.05 && dz > -0.7 && Math.abs(dx) < DOOR_HALF + 0.05) { this.white = 1; this.go('field'); }
      if (P.pos.distanceTo(d) > 40) P.pos.set(d.x, d.y, d.z + 6); // the nothing leads back to the door
      return;
    }
    this.dream = 1; this.day = 1; this.dawn = 0; this.clear = 0.02; this.exposure = 1; this.lamp = 0; D.open = 1; D.field(d.y, s); this.audio.heaven(1);
    this.white = Math.max(1 - S01(0.1, 1.5, s), S01(31, 35, s)); if (s > 35.6) this.end();
  }
}
