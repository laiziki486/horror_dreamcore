import { CAPTION, CLIPS, VOICE_RATE, renderClip, type Clip } from './voice';

export type Mood = 'calm' | 'listen' | 'alert' | 'mad' | 'lost' | 'hurt' | 'held' | 'mute';
/** Fully procedural soundscape: void wind, mains hum of ten thousand tubes, footsteps in a concrete canyon. */
export class Soundscape {
  private ctx: BaseAudioContext | null = null;
  private master!: GainNode;
  private wind!: GainNode; private windF!: BiquadFilterNode;
  private hum!: GainNode; private buzz!: GainNode; private drone!: GainNode;
  private wet!: GainNode; private dry!: GainNode;
  private noise!: AudioBuffer; private white!: AudioBuffer;
  private vol = 0.8;
  private t = 0;

  /** `into` is only used by the offline level measurements */
  start(into?: BaseAudioContext) {
    if (this.ctx) { if ('resume' in this.ctx) void (this.ctx as AudioContext).resume(); return; }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC && !into) return;
    const c = (this.ctx = into ?? new AC());
    this.master = c.createGain(); this.master.gain.value = 0;
    const lim = c.createDynamicsCompressor(); lim.threshold.value = -9; lim.knee.value = 8; lim.ratio.value = 9; lim.attack.value = 0.003; lim.release.value = 0.22;
    this.master.connect(lim).connect(c.destination);
    this.master.gain.linearRampToValueAtTime(this.vol, c.currentTime + 4);
    // noise bed
    const n = c.sampleRate * 4, buf = (this.noise = c.createBuffer(2, n, c.sampleRate));
    for (let ch = 0; ch < 2; ch++) { const d = buf.getChannelData(ch); let b = 0; for (let i = 0; i < n; i++) { const w = Math.random() * 2 - 1; b = (b + 0.02 * w) / 1.02; d[i] = b * 3.2; } for (let i = 0; i < 2000; i++) { const k = i / 2000; d[i] = d[i] * k + d[n - 2000 + i] * (1 - k); } }
    { const w = (this.white = c.createBuffer(1, c.sampleRate * 2, c.sampleRate)).getChannelData(0); for (let i = 0; i < w.length; i++) w[i] = Math.random() * 2 - 1; }
    // convolution tail of an enormous courtyard
    const L = c.sampleRate * 4.2, ir = c.createBuffer(2, L, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); let lp = 0; for (let i = 0; i < L; i++) { const t = i / c.sampleRate; const a = Math.exp(-t * 1.7) * 0.5 + (Math.abs(t - 0.31) < 0.03 ? 0.5 : 0) + (Math.abs(t - 0.66) < 0.05 ? 0.25 : 0); const w = (Math.random() * 2 - 1) * a; const k = 0.12 + 0.5 * Math.exp(-t * 3); lp += (w - lp) * k; d[i] = lp; } }
    const conv = c.createConvolver(); conv.buffer = ir;
    this.wet = c.createGain(); this.wet.gain.value = 0.55; this.dry = c.createGain(); this.dry.gain.value = 1;
    conv.connect(this.wet).connect(this.master); this.dry.connect(this.master);
    this.conv = conv;
    const loop = () => { const s = c.createBufferSource(); s.buffer = buf; s.loop = true; s.start(0, Math.random() * 3); return s; };
    this.windF = c.createBiquadFilter(); this.windF.type = 'bandpass'; this.windF.frequency.value = 260; this.windF.Q.value = 0.7;
    this.wind = c.createGain(); this.wind.gain.value = 0.5; loop().connect(this.windF).connect(this.wind).connect(this.master);
    // subterranean drone
    this.drone = c.createGain(); this.drone.gain.value = 0.10; const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 130;
    for (const f of [36.7, 55.2, 73.9]) { const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; const lfo = c.createOscillator(); lfo.frequency.value = 0.03 + f * 0.0007; const lg = c.createGain(); lg.gain.value = 0.35; lfo.connect(lg).connect(o.frequency); lfo.start(); o.start(); o.connect(lp); }
    lp.connect(this.drone).connect(this.master); this.drone.connect(conv);
    // mains hum
    this.hum = c.createGain(); this.hum.gain.value = 0.004;
    for (const [f, g] of [[100, 1], [200, 0.45], [300, 0.22], [400, 0.10], [600, 0.05]]) { const o = c.createOscillator(); o.frequency.value = f; const k = c.createGain(); k.gain.value = g; o.connect(k).connect(this.hum); o.start(); }
    this.hum.connect(this.master);
    this.buzz = c.createGain(); this.buzz.gain.value = 0; const hp = c.createBiquadFilter(); hp.type = 'bandpass'; hp.frequency.value = 3100; hp.Q.value = 3; const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 100; o.connect(hp).connect(this.buzz).connect(this.master); o.start();
  }
  private conv: ConvolverNode | null = null;

  /* ------------------------------------------------------------------ the Listener */
  private clips = new Map<Clip, AudioBuffer>();
  private bus: { in: GainNode; body: GainNode; lp: BiquadFilterNode; pan: PannerNode; send: GainNode } | null = null;
  private voice: { g: GainNode; s: AudioBufferSourceNode; end: number } | null = null;
  private mood: Mood = 'mute'; private nextV = 0; private lastClip: Clip | null = null;
  onCaption: (clip: string, where: string) => void = () => {};
  /** the clips take about a second to synthesise, so this runs behind the loading screen, one at a time */
  private raw = new Map<Clip, Float32Array>();
  *prepare() { for (const k of CLIPS) { this.raw.set(k, renderClip(k)); yield k; } }
  private buffer(k: Clip) {
    let b = this.clips.get(k);
    if (!b && this.ctx) { const d = this.raw.get(k) ?? renderClip(k); b = this.ctx.createBuffer(1, d.length, VOICE_RATE); b.getChannelData(0).set(d); this.clips.set(k, b); this.raw.delete(k); }
    return b!;
  }
  private makeBus() {
    const c = this.ctx!, i = c.createGain(), body = c.createGain(), lp = c.createBiquadFilter(), pan = c.createPanner(), send = c.createGain();
    lp.type = 'lowpass'; lp.frequency.value = 16000; pan.panningModel = 'HRTF'; pan.distanceModel = 'linear'; pan.rolloffFactor = 0; i.gain.value = 0; send.gain.value = 0;
    i.connect(lp); body.connect(lp); lp.connect(pan).connect(this.dry); lp.connect(send); if (this.conv) send.connect(this.conv);
    return { in: i, body, lp, pan, send };
  }
  /** plays a clip on the creature's own channel, cutting off whatever it was uttering */
  say(k: Clip, gain = 1, rate = 1) {
    const c = this.ctx; if (!c) return 0;
    this.bus ??= this.makeBus();
    const t = c.currentTime;
    if (this.voice && this.voice.end > t) { this.voice.g.gain.cancelScheduledValues(t); this.voice.g.gain.setTargetAtTime(0, t, 0.025); this.voice.s.stop(t + 0.15); }
    const s = c.createBufferSource(), g = c.createGain(); s.buffer = this.buffer(k); s.playbackRate.value = rate; g.gain.value = gain; s.connect(g).connect(this.bus.in); s.start(t);
    const d = s.buffer!.duration / rate; this.voice = { g, s, end: t + d }; this.lastClip = k;
    const r = this.rel; if (r.d < 34) this.onCaption(CAPTION[k], `${Math.abs(r.y) > 1.8 ? (r.y > 0 ? '楼上' : '楼下') : r.x > 0.55 ? '右边' : r.x < -0.55 ? '左边' : r.z > 0 ? '身后' : '前方'}${r.d < 9 ? '，很近' : ''}`);
    return d;
  }
  private rel = { x: 0, y: 0, z: -1, d: 99 };
  /** called every frame: keeps the channel at the creature's mouth and decides what it utters next */
  beast(p: { x: number; y: number; z: number } | null, mood: Mood, muffled: number) {
    const c = this.ctx; if (!c) return;
    if (!p) { if (this.bus) this.bus.in.gain.setTargetAtTime(0, c.currentTime, 0.2); this.mood = 'mute'; return; }
    const B = (this.bus ??= this.makeBus()), e = this.ear, t = c.currentTime;
    const dx = p.x - e.x, dy = p.y - e.y, dz = p.z - e.z, d = Math.hypot(dx, dy, dz) || 0.01;
    // position in the frame of the head: right, up, back
    const rx = (dx * -e.fz + dz * e.fx) / d, rz = -(dx * e.fx + dz * e.fz) / d, floors = Math.max(0, Math.abs(dy) - 1.2) / 1.9;
    this.rel = { x: rx, y: dy, z: rz, d };
    const near = 1 / (1 + Math.pow(d / 6.5, 1.25)), wall = Math.pow(0.42, floors) * (1 - 0.42 * muffled);
    B.in.gain.setTargetAtTime(1.15 * near * wall, t, 0.05); B.body.gain.setTargetAtTime(near * near * wall * 1.5, t, 0.05);
    B.send.gain.setTargetAtTime(0.10 + 0.32 * (1 - near), t, 0.1);
    B.lp.frequency.setTargetAtTime(Math.max(320, 15000 * Math.exp(-d * 0.035 - floors * 0.8 - muffled * 2.1)), t, 0.08);
    for (const [k, v] of [['positionX', rx], ['positionY', dy / d], ['positionZ', rz]] as const) B.pan[k].setTargetAtTime(v, t, 0.03);
    const pick = (...o: Clip[]) => { const q = o.filter((k) => k !== this.lastClip); return q[Math.floor(Math.random() * q.length)] ?? o[0]; };
    if (mood !== this.mood) {
      const was = this.mood; this.mood = mood;
      if (mood === 'alert') { this.nextV = t + this.say('alert', 1.15, 0.96 + Math.random() * 0.1) * 0.5; return; }
      if (mood === 'hurt') { this.nextV = t + this.say('hurt', 1.0, 0.95 + Math.random() * 0.1) + 0.2; return; }
      if (mood === 'held') { this.nextV = t + this.say('gargle', 0.9) + 0.1; return; }
      if (mood === 'lost') { this.nextV = t + this.say('ask', 0.95) + 0.1; return; }
      if (mood === 'calm' && was === 'mute') this.nextV = t + 0.6; else if (mood !== 'mad') this.nextV = Math.max(this.nextV, (this.voice?.end ?? 0) + 0.8);
    }
    if (t < this.nextV) return;
    const R = Math.random();
    switch (mood) {
      case 'calm': this.nextV = t + (R < 0.24 ? this.say('hum', 0.62, 0.94 + Math.random() * 0.06) : R < 0.62 ? this.say(pick('moan1', 'moan2'), 0.6, 0.9 + Math.random() * 0.2) : R < 0.82 ? this.say('wheeze', 0.6) : this.say('click', 0.7)) + 0.9 + Math.random() * 2.6; break;
      case 'listen': this.nextV = t + this.say(R < 0.7 ? 'click' : 'wheeze', 0.85, 0.9 + Math.random() * 0.25) + 0.5 + Math.random(); break;
      case 'mad': this.nextV = t + this.say(pick('mad1', 'mad2', 'mad3', 'mad4'), 1.1, 0.86 + Math.random() * 0.3) * (0.7 + Math.random() * 0.25); break;
      case 'lost': this.nextV = t + this.say(R < 0.65 ? 'click' : 'ask', 0.9, 0.95 + Math.random() * 0.2) + 0.25; break;
      case 'hurt': this.nextV = t + this.say(R < 0.5 ? 'hurt' : 'wheeze', 0.85, 0.9 + Math.random() * 0.2) + 0.25; break;
      case 'held': this.nextV = t + this.say(pick('gargle', 'mad2', 'hurt'), 0.9, 0.9 + Math.random() * 0.3) + 0.12; break;
    }
  }

  setVolume(v: number) { this.vol = v; if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.1); }

  /** nearLight 0..1, indoor flag, altitude in metres, falling speed */
  update(dt: number, s: { nearLight: number; indoor: boolean; y: number; fall: number }) {
    if (!this.ctx) return;
    this.t += dt;
    const n = this.ctx.currentTime, gust = 0.5 + 0.3 * Math.sin(this.t * 0.21) + 0.2 * Math.sin(this.t * 0.53 + 2);
    const w = (s.indoor ? 0.13 : 0.42 + Math.max(0, s.y) * 0.006) * (0.6 + gust * 0.7) + Math.min(1.3, s.fall * 0.035);
    const hush = 1 - 0.94 * this.still; this.wind.gain.setTargetAtTime(w * hush, n, 0.35); this.drone.gain.setTargetAtTime(0.10 * hush, n, 0.5); this.birds();
    this.windF.frequency.setTargetAtTime(170 + 210 * gust + s.fall * 16 + Math.max(0, s.y) * 2, n, 0.4);
    this.hum.gain.setTargetAtTime((0.0035 + 0.022 * s.nearLight) * hush, n, 0.25);
    this.buzz.gain.setTargetAtTime(0.010 * s.nearLight * s.nearLight, n, 0.2);
    this.wet.gain.setTargetAtTime(s.indoor ? 0.34 : 0.6, n, 0.4);
  }

  /* ------------------------------------------------------------------ things that happen somewhere */
  private ear = { x: 0, y: 0, z: 0, fx: 0, fz: -1 };
  listener(x: number, y: number, z: number, fx: number, fz: number) { this.ear = { x, y, z, fx, fz }; }
  /** simple spatialiser: distance, pan and muffling through floors */
  private at(p: { x: number; y: number; z: number } | null, ref = 3, wet = 1): { out: GainNode; near: number } | null {
    const c = this.ctx; if (!c) return null;
    const g = c.createGain(), pan = c.createStereoPanner(), lp = c.createBiquadFilter(); lp.type = 'lowpass';
    let near = 1;
    if (p) {
      const e = this.ear, dx = p.x - e.x, dy = p.y - e.y, dz = p.z - e.z, d = Math.hypot(dx, dy, dz), hd = Math.hypot(dx, dz) || 1;
      near = ref / (ref + Math.max(0, d - 1)); const floors = Math.max(0, Math.abs(dy) - 1.6);
      pan.pan.value = Math.max(-0.9, Math.min(0.9, ((dx * -e.fz + dz * e.fx) / hd) * 0.85)); lp.frequency.value = Math.max(260, 14000 * Math.exp(-d * 0.05) * Math.exp(-floors * 0.45)); g.gain.value = near * near * 1.2 * Math.exp(-floors * 0.16);
    } else lp.frequency.value = 18000;
    g.connect(lp).connect(pan); pan.connect(this.dry); if (this.conv && wet > 0) { const w = c.createGain(); w.gain.value = wet; pan.connect(w).connect(this.conv); }
    return { out: g, near };
  }
  private hit(dst: AudioNode, type: BiquadFilterType, f: number, q: number, dur: number, gain: number, rate = 1, delay = 0) {
    // above a few hundred hertz the brown noise bed carries no energy: use white noise there
    const hi = f > 300, c = this.ctx!; if (hi) gain *= 0.42; const s = c.createBufferSource(); s.buffer = hi ? this.white : this.noise; s.playbackRate.value = hi ? 1 : rate; const b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q;
    const g = c.createGain(), t = c.currentTime + delay; g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(gain, t + Math.min(0.012, dur * 0.2)); g.gain.exponentialRampToValueAtTime(0.0003, t + dur); s.connect(b).connect(g).connect(dst); s.start(t, Math.random() * 1.6); s.stop(t + dur + 0.05);
  }
  private tone(dst: AudioNode, type: OscillatorType, f0: number, f1: number, dur: number, gain: number, delay = 0, vib = 0, vf = 30) {
    const c = this.ctx!; const o = c.createOscillator(); o.type = type; const g = c.createGain(), t = c.currentTime + delay; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(8, f1), t + dur);
    if (vib) { const l = c.createOscillator(), lg = c.createGain(); l.frequency.value = vf; lg.gain.value = vib; l.connect(lg).connect(o.frequency); l.start(t); l.stop(t + dur); }
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(gain, t + Math.min(0.03, dur * 0.2)); g.gain.exponentialRampToValueAtTime(0.0003, t + dur); o.connect(g).connect(dst); o.start(t); o.stop(t + dur + 0.05);
  }
  door(kind: 'open' | 'close' | 'latch' | 'locked' | 'bang', p: { x: number; y: number; z: number }) {
    const a = this.at(p); if (!a) return; const o = a.out;
    if (kind === 'open' || kind === 'close') { this.hit(o, 'bandpass', 1900, 4, 0.05, 3, 2.4); for (let i = 0; i < 7; i++) this.tone(o, 'sawtooth', 190 + Math.random() * 240, 150 + Math.random() * 260, 0.07 + Math.random() * 0.06, 0.045, 0.08 + i * 0.07 + Math.random() * 0.03, 60, 47); }
    else if (kind === 'latch') { this.hit(o, 'lowpass', 190, 1, 0.22, 3.4); this.hit(o, 'bandpass', 2300, 5, 0.04, 3, 2.6, 0.03); }
    else if (kind === 'bang') { this.hit(o, 'lowpass', 240, 1, 0.45, 7); this.hit(o, 'bandpass', 900, 1, 0.16, 4, 1.7); }
    else { this.hit(o, 'bandpass', 1500, 6, 0.05, 3, 2); this.hit(o, 'bandpass', 1300, 6, 0.05, 3, 2, 0.11); }
  }
  /** knocks and rattles.  The size of a thing decides pitch, loudness and how much of the hall answers. */
  impact(kind: string, p: { x: number; y: number; z: number }, k: number, mass: number) {
    const size = Math.max(0.12, Math.min(1.35, Math.sqrt(mass / 14))), a = this.at(p, 4, mass < 1 ? 0 : mass < 4 ? 0.12 : 0.3 + 0.35 * size); if (!a || a.near < 0.12) return;
    const o = a.out, g = Math.min(1.25, 0.25 + k * 0.6) * size, r = () => 0.93 + Math.random() * 0.14;
    switch (kind) {
      case 'tick': { const q = Math.min(1, 0.35 + k * 0.5); this.hit(o, 'bandpass', 1500 * r(), 2, 0.026, 1.5 * q); this.hit(o, 'bandpass', 560 * r(), 1.4, 0.04, 2.1 * q); break; }
      case 'tin': this.hit(o, 'bandpass', 1100 * r(), 1.8, 0.05, 5 * g); for (const f of [820, 1370, 2240]) this.tone(o, 'sine', f * r(), f * 0.99, 0.11 + Math.random() * 0.12, 0.09 * g); break;
      case 'metal': this.hit(o, 'lowpass', 260, 1, 0.16, 2.4 * g); this.hit(o, 'bandpass', 760 * r(), 1.2, 0.07, 1.6 * g); for (const f of [164, 287, 431, 702]) this.tone(o, 'sine', f * r() / Math.sqrt(size), (f * 0.985) / Math.sqrt(size), 0.22 + Math.random() * 0.3, 0.075 * g); break;
      case 'wood': this.hit(o, 'bandpass', (420 / Math.sqrt(size)) * r(), 2.4, 0.07, 6 * g); this.hit(o, 'lowpass', 170, 1, 0.12, 2.6 * g); break;
      case 'glass': this.hit(o, 'bandpass', 2300 * r(), 2.5, 0.03, 4 * g); for (const f of [1730, 2590, 3480]) this.tone(o, 'sine', f * r(), f, 0.13, 0.08 * g); break;
      case 'paper': this.hit(o, 'bandpass', 620 * r(), 0.8, 0.07, 2.2 * g); break;
      default: this.hit(o, 'lowpass', 280, 1.2, 0.13, 3 * g); this.hit(o, 'bandpass', 480 * r(), 1, 0.05, 1.3 * g);
    }
  }
  /** its body: hands and feet on terrazzo, joints, breath */
  creature(kind: 'step' | 'thud' | 'slap' | 'joint', k: number) {
    if (!this.ctx) return; const o = (this.bus ??= this.makeBus()).body;
    if (kind === 'step') { this.hit(o, 'lowpass', 150 + k * 16, 1.2, 0.12, 2.6 + k * 0.6); this.hit(o, 'bandpass', 900 + Math.random() * 500, 1.1, 0.055, 3 + k * 1.1); if (k > 2) this.hit(o, 'bandpass', 3000, 3, 0.025, 1.5, 1, 0.02); }
    else if (kind === 'joint') for (let i = 0; i < 4; i++) this.hit(o, 'bandpass', 1700 + Math.random() * 900, 5, 0.016, 3.2, 1, i * 0.07 + Math.random() * 0.03);
    else if (kind === 'slap') { this.hit(o, 'bandpass', 700, 0.9, 0.1, 5); this.hit(o, 'lowpass', 160, 1, 0.2, 5); }
    else { this.hit(o, 'lowpass', 110, 1, 0.34, 7); this.hit(o, 'bandpass', 700, 1.5, 0.14, 3); }
  }
  scare() {
    const a = this.at(null, 3, 0.2); if (!a) return; const c = this.ctx!, o = a.out, t = c.currentTime;
    for (const [k, r, g] of [['alert', 1.12, 0.9], ['mad3', 0.72, 1.1], ['mad4', 0.94, 0.8]] as const) { const s = c.createBufferSource(), v = c.createGain(); s.buffer = this.buffer(k); s.playbackRate.value = r; v.gain.value = g; s.connect(v).connect(o); s.start(t, k === 'alert' ? 0.25 : 0); }
    this.hit(o, 'lowpass', 90, 1, 0.9, 11); this.hit(o, 'bandpass', 1500, 0.6, 0.5, 3);
  }
  gun(kind: 'grab' | 'drop' | 'launch' | 'dry' | 'pull') {
    const a = this.at(null); if (!a) return; const o = a.out;
    if (kind === 'launch') { this.hit(o, 'lowpass', 170, 1.2, 0.4, 7); this.hit(o, 'bandpass', 1700, 0.8, 0.16, 4, 2); this.tone(o, 'sawtooth', 620, 58, 0.34, 0.15); this.tone(o, 'sine', 170, 38, 0.5, 0.5); }
    else if (kind === 'grab') { this.tone(o, 'triangle', 170, 470, 0.17, 0.16); this.hit(o, 'bandpass', 2100, 4, 0.06, 2.4, 2.4); } else if (kind === 'drop') { this.tone(o, 'triangle', 420, 130, 0.2, 0.13); }
    else if (kind === 'pull') this.tone(o, 'sawtooth', 90, 230, 0.4, 0.06, 0, 18, 60); else { this.hit(o, 'bandpass', 2700, 6, 0.03, 3, 2.6); this.tone(o, 'square', 120, 80, 0.07, 0.05); }
  }
  private humO: { o: OscillatorNode; g: GainNode } | null = null;
  gunHum(k: number) { const c = this.ctx; if (!c) return; if (!this.humO) { const o = c.createOscillator(), g = c.createGain(), f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 700; o.type = 'sawtooth'; o.frequency.value = 74; g.gain.value = 0; o.connect(f).connect(g).connect(this.dry); o.start(); this.humO = { o, g }; } this.humO.g.gain.setTargetAtTime(k * 0.055, c.currentTime, 0.06); this.humO.o.frequency.setTargetAtTime(74 + k * 34, c.currentTime, 0.1); }
  cue(kind: 'pickup' | 'paper' | 'fuse' | 'power' | 'gate' | 'digit' | 'wrong' | 'right' | 'siren' | 'cabin' | 'locked' | 'pop' | 'charge' | 'flight' | 'key' | 'grab' | 'creak' | 'torch' | 'dead' | 'chime' | 'shove' | 'kick' | 'smash' | 'stomp' | 'ignite' | 'ping' | 'buzz', p?: { x: number; y: number; z: number }) {
    const a = this.at(p ?? null, kind === 'siren' ? 26 : kind === 'smash' || kind === 'ping' ? 9 : kind === 'cabin' || kind === 'power' || kind === 'gate' ? 14 : 4); if (!a) return; const o = a.out;
    switch (kind) {
      case 'pickup': this.tone(o, 'triangle', 520, 780, 0.11, 0.12); this.tone(o, 'triangle', 780, 1040, 0.16, 0.10, 0.09); break;
      case 'charge': this.tone(o, 'triangle', 330, 660, 0.16, 0.12); this.hit(o, 'bandpass', 2400, 5, 0.05, 2.4, 2.4); break;
      case 'paper': this.hit(o, 'highpass', 2500, 0.7, 0.16, 0.5); this.hit(o, 'highpass', 3000, 0.7, 0.12, 0.4, 1, 0.14); break;
      case 'fuse': for (let i = 0; i < 3; i++) this.hit(o, 'bandpass', 1900, 5, 0.05, 4, 2.3, i * 0.12); break;
      case 'power': this.hit(o, 'lowpass', 120, 1, 0.8, 9, 1, 0.35); this.tone(o, 'sawtooth', 50, 100, 1.8, 0.16, 0.35); for (let i = 0; i < 9; i++) this.hit(o, 'bandpass', 2600, 7, 0.03, 2.6, 2.6, 0.5 + i * 0.09 + Math.random() * 0.05); break;
      case 'gate': for (let i = 0; i < 18; i++) this.hit(o, 'bandpass', 700 + Math.random() * 500, 4, 0.06, 2.6, 1.6, i * 0.13); this.hit(o, 'lowpass', 140, 1, 0.5, 7, 1, 2.45); break;
      case 'digit': this.tone(o, 'sine', 659, 659, 0.5, 0.10); this.tone(o, 'sine', 988, 988, 0.8, 0.08, 0.13); break;
      case 'wrong': this.tone(o, 'square', 150, 140, 0.18, 0.08); this.tone(o, 'square', 120, 110, 0.3, 0.08, 0.2); break;
      case 'right': for (let i = 0; i < 3; i++) this.tone(o, 'triangle', 523 * 1.26 ** i, 523 * 1.26 ** i, 0.24, 0.11, i * 0.12); break;
      case 'siren': this.tone(o, 'sawtooth', 300, 640, 1.2, 0.34); this.tone(o, 'sawtooth', 640, 300, 1.2, 0.34, 1.2); break;
      case 'cabin': this.hit(o, 'lowpass', 160, 1, 0.6, 7); this.tone(o, 'triangle', 196, 98, 1.3, 0.10, 0.1, 5, 7); this.tone(o, 'sine', 880, 880, 1.1, 0.07, 0.25); break;
      case 'locked': this.hit(o, 'bandpass', 1400, 6, 0.05, 3.2, 2); this.hit(o, 'bandpass', 1250, 6, 0.05, 3.2, 2, 0.12); break;
      case 'pop': this.hit(o, 'highpass', 900, 0.7, 0.05, 4.5); this.hit(o, 'lowpass', 500, 1, 0.09, 6); break;
      case 'flight': this.hit(o, 'bandpass', 520, 0.7, 0.5, 2.6, 1); this.tone(o, 'sine', 180, 330, 0.35, 0.07); break;
      case 'grab': this.hit(o, 'lowpass', 150, 1, 0.6, 12); this.hit(o, 'bandpass', 640, 1, 0.2, 5); for (const f of [137, 211, 318]) this.tone(o, 'sine', f, f * 0.96, 0.9, 0.16); break;
      case 'creak': for (let i = 0; i < 5; i++) this.tone(o, 'sawtooth', 150 + Math.random() * 130, 120 + Math.random() * 180, 0.16 + Math.random() * 0.2, 0.03, i * 0.13, 50, 31); break;
      case 'shove': this.hit(o, 'lowpass', 200, 1, 0.5, 9); this.hit(o, 'bandpass', 420, 0.8, 0.42, 5); for (let i = 0; i < 4; i++) this.tone(o, 'sawtooth', 210 + Math.random() * 160, 160 + Math.random() * 120, 0.12, 0.05, i * 0.08, 60, 43); break;
      case 'torch': this.hit(o, 'bandpass', 2100, 3, 0.02, 3.2); this.hit(o, 'bandpass', 900, 2, 0.03, 2, 1, 0.012); break;
      case 'dead': this.hit(o, 'bandpass', 1700, 3, 0.02, 2.6); this.hit(o, 'bandpass', 700, 2, 0.03, 1.6, 1, 0.015); break;
      case 'chime': for (const [i, f] of [392, 494, 587, 784].entries()) this.tone(o, 'sine', f, f, 2.4, 0.07, i * 0.22); break;
      case 'kick': this.hit(o, 'lowpass', 150, 1.1, 0.42, 11); this.hit(o, 'bandpass', 420, 1, 0.13, 7); this.hit(o, 'bandpass', 1300, 1.5, 0.05, 3); for (let i = 0; i < 4; i++) this.hit(o, 'bandpass', 900 + Math.random() * 900, 3, 0.03, 2, 1, 0.09 + i * 0.05); break;
      case 'smash': this.hit(o, 'lowpass', 120, 1, 0.7, 14); this.hit(o, 'bandpass', 500, 0.8, 0.26, 9); this.hit(o, 'bandpass', 1700, 0.8, 0.2, 5); for (let i = 0; i < 16; i++) this.hit(o, 'bandpass', 420 + Math.random() * 1700, 3, 0.05 + Math.random() * 0.05, 3.4 * (1 - i / 20), 1, 0.05 + i * 0.045 + Math.random() * 0.04); break;
      case 'stomp': this.hit(o, 'lowpass', 130, 1, 0.3, 12); this.hit(o, 'bandpass', 620, 1.4, 0.07, 6); this.hit(o, 'bandpass', 2300, 2, 0.03, 3.4, 1, 0.012); break;
      case 'ignite': for (let i = 0; i < 5; i++) this.hit(o, 'bandpass', 2300 + Math.random() * 900, 6, 0.02, 3.4, 1, i * 0.08 + Math.random() * 0.05); this.tone(o, 'sawtooth', 100, 100, 1.5, 0.05, 0.4); this.hit(o, 'lowpass', 150, 1, 0.4, 4, 1, 0.4); break;
      case 'ping': this.tone(o, 'sine', 523, 520, 1.5, 0.10); this.tone(o, 'sine', 784, 781, 1.9, 0.065, 0.05); this.tone(o, 'triangle', 131, 130, 1.1, 0.10); break;
      case 'buzz': { const c = this.ctx!, t = c.currentTime, q = c.createOscillator(), v = c.createGain(), f = c.createBiquadFilter(); q.type = 'square'; q.frequency.value = 2870; f.type = 'bandpass'; f.frequency.value = 2900; f.Q.value = 1.2; v.gain.setValueAtTime(0, t); for (let k = 0; k < 40; k++) { v.gain.setValueAtTime(0.16, t + k * 0.125); v.gain.setValueAtTime(0.0, t + k * 0.125 + 0.075); q.frequency.setValueAtTime(k % 4 === 3 ? 3400 : 2870, t + k * 0.125); } q.connect(f).connect(v).connect(o); q.start(t); q.stop(t + 5.05); break; }
      case 'key': this.tone(o, 'square', 940, 940, 0.05, 0.05); break;
    }
  }
  private beatT = 0;
  heart(dt: number, k: number) { if (!this.ctx || k <= 0.02) { this.beatT = 0; return; } this.beatT -= dt; if (this.beatT <= 0) { this.beatT = 1.05 - 0.55 * k; const a = this.at(null); if (a) { this.tone(a.out, 'sine', 62, 38, 0.16, 0.5 * k); this.tone(a.out, 'sine', 55, 34, 0.18, 0.36 * k, 0.17); } } }

  private burst(freq: number, q: number, dur: number, gain: number, rate = 1, type: BiquadFilterType = 'bandpass') {
    const c = this.ctx; if (!c) return;
    const hi = freq > 300; if (hi) gain *= 0.32; const s = c.createBufferSource(); s.buffer = hi ? this.white : this.noise; s.playbackRate.value = hi ? 1 : rate;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain(), t = c.currentTime;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0004, t + dur);
    s.connect(f).connect(g); g.connect(this.dry); if (this.conv) g.connect(this.conv);
    s.start(t, Math.random() * 1.6); s.stop(t + dur + 0.05);
  }
  step(kind: 'indoor' | 'outdoor', run: boolean) {
    const k = run ? 1.5 : 1, r = 0.85 + Math.random() * 0.35;
    this.burst(110 * r, 1.1, 0.13, 1.5 * k);
    if (kind === 'outdoor') { this.burst(2600 * r, 0.6, 0.09, 1.6 * k, 2.4); if (Math.random() < 0.4) this.burst(4200 * r, 1.2, 0.05, 1.4 * k, 3); }
    else this.burst(900 * r, 0.9, 0.06, 0.9 * k, 1.8);
  }
  /** 0..1: the building falls silent */
  still = 0; private lawn = 0; private pad: GainNode | null = null; private birdT = 0;
  /** the sound of a perfectly nice day */
  heaven(k: number) {
    if (k === this.lawn) return; this.lawn = k; if (k === 0) this.still = 0; const c = this.ctx; if (!c) return;
    if (!this.pad) { if (k === 0) return; const g = (this.pad = c.createGain()), lp = c.createBiquadFilter(); g.gain.value = 0; lp.type = 'lowpass'; lp.frequency.value = 900; for (const [f, a] of [[130.8, 1], [196, 0.8], [261.6, 0.7], [329.6, 0.6], [493.9, 0.28], [659.3, 0.16]]) { const o = c.createOscillator(), v = c.createGain(), l = c.createOscillator(), lg = c.createGain(); o.type = 'triangle'; o.frequency.value = f; l.frequency.value = 0.05 + f * 0.0002; lg.gain.value = 0.35 * a; v.gain.value = 0.6 * a; l.connect(lg).connect(v.gain); o.connect(v).connect(lp); o.start(); l.start(); } lp.connect(g).connect(this.dry); if (this.conv) g.connect(this.conv); }
    this.pad.gain.setTargetAtTime(k * 0.05, c.currentTime, 0.8);
  }
  private birds() {
    const c = this.ctx; if (!c || this.lawn < 0.3 || c.currentTime < this.birdT) return; this.birdT = c.currentTime + 0.35 + Math.random() * 1.9;
    const e = this.ear, a = Math.random() * 6.283, q = this.at({ x: e.x + Math.cos(a) * 9, y: e.y + 1, z: e.z + Math.sin(a) * 9 }, 9, 0.2); if (!q) return;
    const f = 2600 + Math.random() * 1900, n = 2 + Math.floor(Math.random() * 5); for (let i = 0; i < n; i++) this.tone(q.out, 'sine', f * (1 + 0.12 * Math.sin(i * 2.1)), f * (0.82 + 0.4 * Math.random()), 0.07 + Math.random() * 0.06, 0.045 * this.lawn, i * 0.11);
  }
  /** a hand on a handle, a pocket */
  touch() { this.burst(700, 0.8, 0.05, 0.8); }
  land(sp: number) { const k = Math.min(2.4, sp * 0.24); this.burst(80, 1, 0.26, 2.2 * k); this.burst(1500, 0.6, 0.12, 1.2 * k, 2); }
  jump() { this.burst(420, 0.8, 0.09, 0.7, 1.5); }
  click() { this.burst(3400, 3, 0.025, 2.4, 3); }
}
