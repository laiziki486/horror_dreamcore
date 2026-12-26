/** Small deterministic CPU noise toolkit used by the sculpting code. */
export function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const P = new Uint8Array(512);
{
  const r = mulberry(90210);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  for (let i = 0; i < 512; i++) P[i] = p[i & 255];
}
const V = new Float32Array(256);
{
  const r = mulberry(4711);
  for (let i = 0; i < 256; i++) V[i] = r() * 2 - 1;
}

/** value noise in [-1,1], quintic interpolation */
export function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
  const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
  const w = zf * zf * zf * (zf * (zf * 6 - 15) + 10);
  const X = xi & 255, Y = yi & 255, Z = zi & 255;
  const A = P[X] + Y, B = P[X + 1] + Y;
  const AA = P[A & 511 & 255] + Z, AB = P[(A + 1) & 255] + Z, BA = P[B & 255] + Z, BB = P[(B + 1) & 255] + Z;
  const g = (i: number) => V[P[i & 255]];
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  return l(
    l(l(g(AA), g(BA), u), l(g(AB), g(BB), u), v),
    l(l(g(AA + 1), g(BA + 1), u), l(g(AB + 1), g(BB + 1), u), v),
    w,
  );
}
export function fbm3(x: number, y: number, z: number, oct = 4, gain = 0.5, lac = 2.07): number {
  let a = 1, s = 0, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * noise3(x, y, z);
    n += a;
    a *= gain;
    x = x * lac + 17.3; y = y * lac + 5.1; z = z * lac + 9.7;
  }
  return s / n;
}
export function ridged3(x: number, y: number, z: number, oct = 3): number {
  let a = 1, s = 0, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * (1 - Math.abs(noise3(x, y, z)) * 2);
    n += a;
    a *= 0.5;
    x = x * 2.1 + 3.3; y = y * 2.1 + 7.9; z = z * 2.1 + 1.7;
  }
  return s / n;
}
export const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
export const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
