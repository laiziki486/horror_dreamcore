/**
 * The voice of the Listener.
 *
 * A small vocal tract synthesiser: a jittering glottal pulse train with period doubling (that is what makes a
 * throat sound torn), breath noise, and five moving formants.  Every clip is rendered once into a buffer.
 */
export const VOICE_RATE = 32000;

type Curve = [t: number, v: number][];
interface Spec {
  dur: number;
  /** pitch in Hz */
  f0: Curve;
  /** vowel over time: [t, f1, f2, f3, f4] */
  mouth: [t: number, f1: number, f2: number, f3: number, f4: number][];
  amp: Curve;
  /** 0..1 aspiration */
  breath: Curve;
  /** 0..1 period doubling: the second, lower voice inside the first one */
  sub: Curve;
  /** 0..1 fast irregular amplitude (fry, tearing) */
  rough: Curve;
  /** vibrato depth (relative) and rate */
  vib?: [number, number];
  jitter?: number;
  drive?: number;
  /** random pitch leaps per second and their size in octaves */
  leaps?: [number, number];
  /** a second throat, tuned at this ratio */
  chorus?: number;
  gain?: number;
  /** train of throat clicks instead of a voice: rate curve in Hz */
  clicks?: Curve;
}

const at = (c: Curve, t: number) => {
  if (t <= c[0][0]) return c[0][1];
  for (let i = 1; i < c.length; i++) if (t < c[i][0]) { const k = (t - c[i - 1][0]) / (c[i][0] - c[i - 1][0]), s = k * k * (3 - 2 * k); return c[i - 1][1] + (c[i][1] - c[i - 1][1]) * s; }
  return c[c.length - 1][1];
};

function throat(s: Spec, ratio: number, rnd: () => number): Float32Array {
  const R = VOICE_RATE, n = Math.floor(s.dur * R), out = new Float32Array(n);
  const y1 = new Float64Array(5), y2 = new Float64Array(5), a1 = new Float64Array(5), a2 = new Float64Array(5), g = new Float64Array(5);
  const GAIN = [1, 0.72, 0.42, 0.26, 0.12];
  let ph = 0, odd = 0, jit = 0, slow = 0, tear = 1, tearT = 1, leap = 0, leapT = 0, last = 0, hp = 0, hx = 0;
  let f0 = 100, amp = 0, br = 0, sub = 0, ro = 0, cl = 0, clickE = 0, pulseGain = 1;
  for (let i = 0; i < n; i++) {
    const t = i / R;
    if (i % 32 === 0) {
      const f = s.mouth; let m = f[f.length - 1] as number[];
      if (t <= f[0][0]) m = f[0]; else for (let k = 1; k < f.length; k++) if (t < f[k][0]) { const q = (t - f[k - 1][0]) / (f[k][0] - f[k - 1][0]); m = f[k].map((v, j) => f[k - 1][j] + (v - f[k - 1][j]) * q); break; }
      for (let k = 0; k < 5; k++) {
        const F = k < 4 ? m[k + 1] : 5200, bw = [70, 95, 150, 230, 420][k] * (1 + ro * 0.6), r = Math.exp((-Math.PI * bw) / R), w = (2 * Math.PI * Math.min(F, R * 0.46)) / R;
        a1[k] = 2 * r * Math.cos(w); a2[k] = -r * r; g[k] = GAIN[k] * (1 - r) * Math.sqrt(1 - 2 * r * Math.cos(2 * w) + r * r);
      }
      slow += (rnd() * 2 - 1 - slow) * 0.02;
      if (s.leaps) { leapT -= 32 / R; if (leapT <= 0) { leapT = (0.3 + rnd() * 1.4) / s.leaps[0]; leap = (rnd() * 2 - 1) * s.leaps[1]; } }
      f0 = at(s.f0, t) * ratio * Math.pow(2, leap) * (1 + slow * 0.25) * (1 + (s.vib ? s.vib[0] * Math.sin(6.2832 * s.vib[1] * t + 0.7) : 0));
      amp = at(s.amp, t); br = at(s.breath, t); sub = at(s.sub, t); ro = at(s.rough, t); cl = s.clicks ? at(s.clicks, t) : 0;
      tearT -= 32 / R; if (tearT <= 0) { tearT = 0.006 + rnd() * 0.022; tear = 1 - ro * rnd() * 0.95; }
    }
    let src: number;
    if (s.clicks) {
      ph += cl / R; if (ph >= 1) { ph -= 1; ph -= rnd() * 0.35; clickE = 0.6 + rnd() * 0.4; }
      clickE *= 0.985; src = (rnd() * 2 - 1) * clickE * clickE * 5;
    } else {
      ph += (f0 * (1 + jit)) / R;
      if (ph >= 1) { ph -= 1; odd ^= 1; jit = (rnd() * 2 - 1) * (s.jitter ?? 0.012) * (1 + 6 * ro); pulseGain = (odd ? 1 - sub * 0.85 : 1) * (1 - ro * 0.4 * rnd()); }
      const open = 0.62, p = ph < open ? Math.sin((Math.PI * ph) / open) ** 2 : 0, flow = p * pulseGain;
      src = (flow - last) * 9 + (rnd() * 2 - 1) * br * (0.22 + 0.5 * p); last = flow;
      src *= tear;
    }
    let v = 0;
    for (let k = 0; k < 5; k++) { const y = src * g[k] + a1[k] * y1[k] + a2[k] * y2[k]; y2[k] = y1[k]; y1[k] = y; v += k & 1 ? -y : y; }
    v = Math.tanh(v * (s.drive ?? 1.5) * 9);
    hp = 0.992 * (hp + v - hx); hx = v; // dc and rumble
    out[i] = hp * amp;
  }
  return out;
}

function render(s: Spec, seed: number): Float32Array {
  let a = seed >>> 0;
  const rnd = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const o = throat(s, 1, rnd);
  if (s.chorus) { const b = throat(s, s.chorus, rnd), d = Math.floor(VOICE_RATE * 0.013); for (let i = d; i < o.length; i++) o[i] += b[i - d] * 0.6; }
  let pk = 1e-6; for (const v of o) pk = Math.max(pk, Math.abs(v));
  const k = (0.92 * (s.gain ?? 1)) / pk, n = o.length, e = Math.floor(VOICE_RATE * 0.012);
  for (let i = 0; i < n; i++) o[i] *= k * Math.min(1, i / e, (n - 1 - i) / e);
  return o;
}

const OO = [310, 720, 2250, 3300], MM = [250, 1050, 2150, 3200], AH = [690, 1120, 2450, 3500], EH = [560, 1750, 2500, 3600], SCREAM = [930, 1620, 2950, 4100], EE = [330, 2250, 3000, 3900];
const m = (t: number, v: number[]) => [t, v[0], v[1], v[2], v[3]] as [number, number, number, number, number];

const SPECS = {
  /* calm: it is only passing the time */
  moan1: { dur: 3.8, f0: [[0, 88], [0.9, 121], [2.2, 104], [3.8, 74]], mouth: [m(0, MM), m(1, OO), m(1.9, AH), m(3.4, OO)], amp: [[0, 0], [0.7, 0.8], [2, 1], [3.1, 0.6], [3.8, 0]], breath: [[0, 0.5], [1, 0.2], [3, 0.6]], sub: [[0, 0.1], [2, 0.35], [3.4, 0.7]], rough: [[0, 0.05], [2.4, 0.1], [3.6, 0.55]], vib: [0.022, 4.4], chorus: 0.749 },
  moan2: { dur: 4.6, f0: [[0, 156], [0.5, 164], [2.4, 98], [4.6, 62]], mouth: [m(0, OO), m(1.4, AH), m(4.4, OO)], amp: [[0, 0], [0.4, 0.8], [2, 1], [3.6, 0.7], [4.6, 0]], breath: [[0, 0.35], [3, 0.5]], sub: [[0, 0], [2, 0.3], [4, 0.85]], rough: [[0, 0.04], [2.6, 0.2], [4.4, 0.7]], vib: [0.018, 5.1], chorus: 1.498 },
  /* a lullaby with one wrong note */
  hum: { dur: 6.2, f0: [[0, 147], [1.0, 147], [1.18, 175], [2.1, 175], [2.3, 165], [2.9, 165], [3.1, 139], [4.6, 139], [4.9, 131], [6.2, 128]], mouth: [m(0, MM), m(3, [290, 980, 2200, 3300]), m(6.2, MM)], amp: [[0, 0], [0.25, 1], [0.95, 0.75], [1.2, 1], [2.05, 0.7], [2.35, 0.95], [2.85, 0.65], [3.15, 1], [5, 0.7], [6.2, 0]], breath: [[0, 0.18], [6, 0.35]], sub: [[0, 0.05], [3.2, 0.15], [5.5, 0.6]], rough: [[0, 0.02], [4.6, 0.05], [6, 0.35]], vib: [0.014, 5.4], chorus: 1.006, gain: 0.85 },
  wheeze: { dur: 2.3, f0: [[0, 70], [2.3, 92]], mouth: [m(0, [420, 1300, 2500, 3600]), m(1.1, [620, 1700, 2700, 3700]), m(1.25, OO), m(2.3, MM)], amp: [[0, 0], [0.9, 0.9], [1.12, 0.05], [1.35, 1], [2.3, 0]], breath: [[0, 2.6], [2.3, 2.2]], sub: [[0, 0.6], [2, 0.8]], rough: [[0, 0.4], [2, 0.5]], gain: 0.6 },
  /* it is taking a sounding of the corridor */
  click: { dur: 1.5, f0: [[0, 100]], clicks: [[0, 7], [0.7, 15], [1.2, 27], [1.5, 34]], mouth: [m(0, [1150, 2300, 3700, 5000]), m(1.5, [1500, 2700, 4100, 5400])], amp: [[0, 0.8], [1.2, 1], [1.5, 0]], breath: [[0, 0]], sub: [[0, 0]], rough: [[0, 0]], gain: 0.8 },
  /* heard you */
  alert: { dur: 2.1, f0: [[0, 210], [0.12, 260], [0.38, 1180], [0.7, 940], [1.05, 1480], [1.5, 760], [2.1, 230]], mouth: [m(0, OO), m(0.3, SCREAM), m(1.5, SCREAM), m(2.1, AH)], amp: [[0, 0], [0.1, 0.5], [0.35, 1], [1.5, 0.95], [2.1, 0]], breath: [[0, 1], [0.4, 0.5], [2, 1.4]], sub: [[0, 0.3], [0.5, 0.75], [2, 0.9]], rough: [[0, 0.2], [0.4, 0.55], [1.2, 0.8], [2, 0.9]], jitter: 0.01, drive: 4, chorus: 0.707 },
  /* hunting: nothing is left of the tune */
  mad1: { dur: 1.05, f0: [[0, 520], [0.25, 1050], [0.6, 700], [1.05, 380]], mouth: [m(0, EH), m(0.4, SCREAM), m(1, AH)], amp: [[0, 0], [0.06, 1], [0.8, 0.9], [1.05, 0]], breath: [[0, 0.8]], sub: [[0, 0.8]], rough: [[0, 0.5], [1, 0.7]], leaps: [16, 0.42], jitter: 0.012, drive: 5, chorus: 0.667 },
  mad2: { dur: 0.8, f0: [[0, 1300], [0.3, 760], [0.8, 1100]], mouth: [m(0, SCREAM), m(0.5, EE), m(0.8, SCREAM)], amp: [[0, 0], [0.04, 1], [0.6, 1], [0.8, 0]], breath: [[0, 0.7]], sub: [[0, 0.65]], rough: [[0, 0.55]], leaps: [24, 0.6], jitter: 0.014, drive: 6, chorus: 0.53 },
  mad3: { dur: 1.25, f0: [[0, 88], [0.3, 150], [0.9, 120], [1.25, 66]], mouth: [m(0, OO), m(0.35, AH), m(1.2, OO)], amp: [[0, 0], [0.12, 1], [0.9, 1], [1.25, 0]], breath: [[0, 1.3]], sub: [[0, 0.9]], rough: [[0, 0.7]], leaps: [9, 0.25], jitter: 0.02, drive: 6, chorus: 0.749 },
  mad4: { dur: 1.35, f0: [[0, 640], [0.16, 1250], [0.32, 620], [0.5, 1400], [0.68, 700], [0.9, 1500], [1.35, 420]], mouth: [m(0, EH), m(0.2, SCREAM), m(0.6, EE), m(1.2, SCREAM)], amp: [[0, 0], [0.05, 1], [0.28, 0.35], [0.42, 1], [0.62, 0.3], [0.8, 1], [1.35, 0]], breath: [[0, 0.8]], sub: [[0, 0.7]], rough: [[0, 0.5]], leaps: [10, 0.3], jitter: 0.012, drive: 5, chorus: 0.707 },
  /* lost you: a question */
  ask: { dur: 1.5, f0: [[0, 112], [0.6, 104], [1.1, 210], [1.5, 268]], mouth: [m(0, MM), m(0.8, OO), m(1.4, EH)], amp: [[0, 0], [0.2, 0.9], [1.1, 1], [1.5, 0]], breath: [[0, 0.4], [1.4, 0.8]], sub: [[0, 0.5], [1, 0.2]], rough: [[0, 0.4], [1, 0.12]], chorus: 0.749 },
  hurt: { dur: 1.9, f0: [[0, 1050], [0.3, 820], [0.7, 940], [1.2, 610], [1.9, 380]], mouth: [m(0, EE), m(0.8, EH), m(1.8, OO)], amp: [[0, 0], [0.05, 1], [0.36, 0.45], [0.55, 1], [0.95, 0.4], [1.2, 0.8], [1.9, 0]], breath: [[0, 0.9]], sub: [[0, 0.25], [1.2, 0.6]], rough: [[0, 0.3], [1.4, 0.55]], vib: [0.07, 8.5], jitter: 0.03, drive: 2.5, chorus: 1.02 },
  gargle: { dur: 1.1, f0: [[0, 190], [0.5, 340], [1.1, 150]], mouth: [m(0, AH), m(0.4, EH), m(1, OO)], amp: [[0, 0], [0.08, 1], [0.8, 0.9], [1.1, 0]], breath: [[0, 1]], sub: [[0, 0.85]], rough: [[0, 0.9]], leaps: [18, 0.5], jitter: 0.02, drive: 4, chorus: 0.8 },
  /* the long way down */
  fall: { dur: 5.4, f0: [[0, 900], [0.3, 1450], [1.6, 1180], [3.2, 760], [5.4, 300]], mouth: [m(0, EH), m(0.3, SCREAM), m(3.6, SCREAM), m(5.4, AH)], amp: [[0, 0], [0.1, 1], [2.4, 0.8], [4, 0.36], [5.4, 0]], breath: [[0, 0.6], [5, 1.4]], sub: [[0, 0.6], [4, 0.9]], rough: [[0, 0.5], [3, 0.8]], vib: [0.05, 9], jitter: 0.012, drive: 4.5, chorus: 0.707 },
} satisfies Record<string, Spec>;

export type Clip = keyof typeof SPECS;
export const CLIPS = Object.keys(SPECS) as Clip[];
export const renderClip = (c: Clip) => render(SPECS[c] as Spec, 97 + CLIPS.indexOf(c) * 131);

/** subtitles for players who cannot or do not want to rely on sound */
export const CAPTION: Record<Clip, string> = {
  moan1: '低沉的呻吟', moan2: '低沉的呻吟', hum: '有人在哼一支曲子', wheeze: '湿漉漉的喘息', click: '喉咙里的咔嗒声',
  alert: '尖叫', mad1: '疯狂的嘶叫', mad2: '疯狂的嘶叫', mad3: '低吼', mad4: '疯狂的嘶叫', ask: '疑惑的低哼', hurt: '哀鸣', gargle: '挣扎声', fall: '坠落的惨叫',
};
