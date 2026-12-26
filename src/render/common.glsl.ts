import { BUILDING_X0, BUILDING_X1, FLOOR0_Y, PARAPET_TOP, ROOF_Y, rowY, ROW_MAX, ROW_MIN } from '../world/layout';
import { DEPTH, FLOOR_H, HEAD, SILL } from '../world/modules';

const f = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n));

export const GLSL_CONST = /* glsl */ `
#define PI 3.14159265
const float FLOOR0 = ${f(FLOOR0_Y)};
const float FLOOR_H = ${f(FLOOR_H)};
const float ROOF_Y = ${f(ROOF_Y)};
const float PARAPET_TOP = ${f(PARAPET_TOP)};
const float LIT_BOTTOM = ${f(rowY(ROW_MIN) + SILL)};
const float LIT_TOP = ${f(rowY(ROW_MAX) + HEAD)};
const float BLD_X0 = ${f(BUILDING_X0)};
const float BLD_X1 = ${f(BUILDING_X1)};
const float BLD_Z = ${f(-DEPTH)};
const float SILL_H = ${f(SILL)};
const float HEAD_H = ${f(HEAD)};
`;

/** atmosphere model shared by surface ambient and the volumetric pass */
export const GLSL_ATMOS = /* glsl */ `
const float FOG_SIGMA = 0.0252;
// the bank thickens with altitude and swallows the roof line
float fogDensity(float y){ return FOG_SIGMA * (1.0 + 1.35 * smoothstep(8.0, 50.0, y)); }
// luminance of the fog as a function of altitude: pale above the roofs, black in the abyss
uniform float uDawn, uLitTop, uBlackout; // endings: the fog brightens / storeys go dark / the surrounding void turns pitch black
float skyLum(float y){
  float hi = 0.186 / (1.0 + exp(-(y - 29.0) / 9.0)) * smoothstep(-18.0, 6.0, y);
  float low = smoothstep(-10.0, 10.0, y);
  return hi + 0.0128 * exp(clamp(y, -60.0, 24.0) / 24.0) * low * low;
}
vec3 skyTint(float y){ return mix(vec3(0.855, 1.0, 0.915), vec3(0.925, 1.0, 0.965), smoothstep(-4.0, 34.0, y)); }
vec3 skyRad(float y){ return (skyTint(y) * skyLum(y) + vec3(1.0, 0.90, 0.74) * uDawn) * (1.0 - clamp(uBlackout, 0.0, 1.0) * 0.996); }
// fraction of the hemisphere filled by the glowing facade strip at distance d
float facadeFill(float y, float d){
  d = max(d, 0.35); float top = clamp(uLitTop, LIT_BOTTOM, LIT_TOP);
  float a = (top - y) / d, b = (LIT_BOTTOM - y) / d;
  return 0.5 * (a / sqrt(1.0 + a * a) - b / sqrt(1.0 + b * b));
}
const vec3 WINDOW_TINT = vec3(0.70, 1.0, 0.75);
`;

export const GLSL_NOISE = /* glsl */ `
uniform sampler2D uNoise;
vec4 n2(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return textureLod(uNoise, (i + f + 0.5) / 256.0, 0.0);
}
// band limited variant for minified surfaces
float n2f(vec2 p){
  vec2 w = fwidth(p);
  float k = clamp(1.6 - max(w.x, w.y) * 1.6, 0.0, 1.0);
  return mix(0.5, n2(p).r, k);
}
float fbm2(vec2 p){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++){ s += a * n2(p).r; p = mat2(0.8, 0.6, -0.6, 0.8) * p * 2.03 + 11.7; a *= 0.5; }
  return s / 0.9375;
}
float fbm2f(vec2 p){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++){ s += a * n2f(p); p = mat2(0.8, 0.6, -0.6, 0.8) * p * 2.03 + 11.7; a *= 0.5; }
  return s / 0.96875;
}
float hash12(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec2 hash22(vec2 p){ vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
float lum(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float flick(float t, float seed, float amt){
  if (amt <= 0.0) return 1.0;
  float a = t * (0.55 + seed * 0.4) + seed * 91.0;
  float slot = floor(a), ph = fract(a);
  float burst = step(0.62, hash12(vec2(slot, seed * 777.0)));
  float s = step(0.42, hash12(vec2(floor(t * 17.0), seed * 311.0 + slot)));
  float r = mix(1.0, mix(0.1, 1.05, s), burst * smoothstep(0.0, 0.05, ph) * (1.0 - smoothstep(0.55, 0.9, ph)));
  return mix(1.0, r, amt);
}
`;

/** corridor supply shared by architecture, props and the creature; plus analytic area lights */
export const GLSL_POWER = /* glsl */ `
uniform float uPower;
vec3 gel(float code){ float c = floor(code / 10.0 + 0.001); return c < 0.5 ? vec3(1.0) : c < 1.5 ? vec3(1.15, 0.045, 0.02) : c < 2.5 ? vec3(1.15, 0.66, 0.02) : vec3(0.03, 0.15, 1.25); }
float level(float code){ return code - 10.0 * floor(code / 10.0 + 0.001); }
uniform vec4 uBeast; // x, storey, restlessness 0..1
// long lazily varying stretches, some of them dead, some stuttering
float corridorPower(float x, float storey){
  float n = n2(vec2(x * 0.045 + storey * 7.31, storey * 3.7)).g;
  float p = smoothstep(0.20, 0.46, n) * 0.90 + 0.05;
  p = max(p, 0.62 * exp(-pow((x + 7.0) / 9.0, 2.0)) * step(abs(storey - 6.0), 0.5));
  float s = n2(vec2(x * 0.09 + 40.0, storey * 5.1 + 9.0)).b;
  p *= uPower * flick(uTime, fract(storey * 0.371), smoothstep(0.62, 0.7, s));
  // tubes stutter and sink wherever the creature is
  float nb = uBeast.z * step(abs(storey - uBeast.y), 0.5) * (1.0 - smoothstep(3.0, 13.0, abs(x - uBeast.x)));
  float cx = x / 4.05, cell = floor(cx), tk = floor(uTime * 13.0);
  float on = mix(step(0.38, hash12(vec2(tk + cell * 7.0, cell))), step(0.38, hash12(vec2(tk + cell * 7.0 + 7.0, cell + 1.0))), smoothstep(0.1, 0.9, fract(cx)));
  return p * mix(1.0, 0.16 + 0.95 * on, nb);
}
// irradiance of a bare tube, same unit as the baked lightmaps
float lineE(vec3 P, vec3 N, vec3 A, vec3 B){
  vec3 e = B - A; float l = length(e), s = 0.0;
  for (int i = 0; i < 4; i++) {
    vec3 d = A + e * ((float(i) + 0.5) * 0.25) - P; float r2 = max(dot(d, d), 0.02); d /= sqrt(r2);
    float ca = dot(d, e) / l;
    s += sqrt(max(0.0, 1.0 - ca * ca)) * max(dot(N, d), 0.0) / r2;
  }
  return s * l * 0.25;
}
// form factor of an upright rectangle (an open doorway) seen from P
vec3 edgeF(vec3 a, vec3 b){
  float x = dot(a, b), y = abs(x);
  float v = (0.8543985 + (0.4965155 + 0.0145206 * y) * y) / (3.4175940 + (4.1616724 + y) * y);
  float k = x > 0.0 ? v : 0.5 * inversesqrt(max(1.0 - x * x, 1e-3)) - v;
  return cross(a, b) * k;
}
float doorway(vec3 P, vec3 N, float cx, float y0, float z){
  vec3 p0 = vec3(cx - 0.43, y0, z) - P, p1 = vec3(cx + 0.43, y0, z) - P;
  vec3 p2 = vec3(cx + 0.43, y0 + 2.0, z) - P, p3 = vec3(cx - 0.43, y0 + 2.0, z) - P;
  if (min(min(dot(p0, p0), dot(p1, p1)), min(dot(p2, p2), dot(p3, p3))) < 1e-4) return 0.0;
  vec3 a = normalize(p0), b = normalize(p1), c = normalize(p2), d = normalize(p3);
  float ff = dot(edgeF(a, b) + edgeF(b, c) + edgeF(c, d) + edgeF(d, a), N);
  return clamp(abs(ff), 0.0, 1.0);
}
`;

export const GLSL_LIGHT = /* glsl */ `
uniform vec3 uFlashPos, uFlashDir;
uniform float uFlash;
uniform vec3 uLampPos, uLampDir, uLampCol;
uniform mat4 uShadowMat;
uniform highp sampler2DShadow uShadow;
uniform sampler2D uFacadeMap;
uniform float uTime;

float D_GGX(float nh, float a){ float a2 = a * a; float d = nh * nh * (a2 - 1.0) + 1.0; return a2 / (PI * d * d); }
float V_Smith(float nv, float nl, float a){ float k = a * 0.5 + 1e-4; return 0.25 / ((nv * (1.0 - k) + k) * (nl * (1.0 - k) + k)); }
float fres(float f0, float vh){ float x = 1.0 - vh; float x2 = x * x; return f0 + (1.0 - f0) * x2 * x2 * x; }
// returns diffuse + specular response multiplied by N.L (light colour not included)
vec3 brdf(vec3 N, vec3 V, vec3 L, vec3 alb, float rough, float f0){
  float nl = dot(N, L);
  if (nl <= 0.0) return vec3(0.0);
  vec3 H = normalize(L + V);
  float nv = max(dot(N, V), 0.04), nh = max(dot(N, H), 0.0), vh = max(dot(V, H), 0.0);
  float a = max(rough * rough, 0.004);
  float sp = D_GGX(nh, a) * V_Smith(nv, nl, a) * fres(f0, vh);
  return (alb / PI + sp) * nl;
}

float flashCone(vec3 L){
  float c = dot(-L, uFlashDir);
  float core = smoothstep(0.905, 0.992, c);
  float ring = smoothstep(0.80, 0.93, c) * 0.22;
  return core + ring;
}
vec3 flashlight(vec3 P, vec3 N, vec3 V, vec3 alb, float rough, float f0){
  if (uFlash <= 0.001) return vec3(0.0);
  vec3 d = uFlashPos - P; float r2 = dot(d, d); vec3 L = d / sqrt(r2);
  return brdf(N, V, L, alb, rough, f0) * vec3(1.0, 0.95, 0.86) * (uFlash * flashCone(L) * 11.0 / (r2 + 0.35)) * exp(-sqrt(r2) * 0.03);
}

const vec2 POIS[12] = vec2[12](vec2(-0.326,-0.406),vec2(-0.840,-0.074),vec2(-0.696,0.457),vec2(-0.203,0.621),vec2(0.962,-0.195),vec2(0.473,-0.480),vec2(0.519,0.767),vec2(0.185,-0.893),vec2(0.507,0.064),vec2(0.896,0.412),vec2(-0.322,-0.933),vec2(-0.792,-0.598));
float lampShadow(vec3 P, vec3 N){
  vec4 q = uShadowMat * vec4(P + N * 0.012, 1.0);
  vec3 s = q.xyz / q.w;
  float edge = max(abs(s.x - 0.5), abs(s.y - 0.5));
  if (q.w <= 0.0 || edge > 0.499) return 1.0;
  float fade = 1.0 - smoothstep(0.45, 0.499, edge);
  float an = hash12(gl_FragCoord.xy) * 6.283;
  mat2 R = mat2(cos(an), sin(an), -sin(an), cos(an));
  float o = 0.0;
  float rad = 2.6 / 4096.0;
  for (int i = 0; i < 12; i++) o += texture(uShadow, vec3(s.xy + R * POIS[i] * rad, s.z - 0.00006));
  return mix(1.0, o / 12.0, fade);
}
vec3 lampLight(vec3 P, vec3 N, vec3 V, vec3 alb, float rough, float f0){
  vec3 d = uLampPos - P; float r2 = dot(d, d); vec3 L = d / sqrt(r2);
  float c = dot(-L, uLampDir);
  float cone = smoothstep(0.30, 0.86, c);
  if (cone <= 0.0 || dot(N, L) <= -0.1) return vec3(0.0);
  vec3 b = brdf(N, V, L, alb, rough, f0);
  if (b.x + b.y + b.z <= 0.0) return vec3(0.0);
  return b * uLampCol * (cone * lampShadow(P, N) / r2);
}

/** warm lamp of the arriving gondola */
uniform vec3 uCabPos, uCabCol;
vec3 cabLight(vec3 P, vec3 N, vec3 V, vec3 alb, float rough, float f0){
  if (uCabCol.x <= 0.0) return vec3(0.0);
  vec3 d = uCabPos - P; float r2 = dot(d, d) + 0.25; if (r2 > 900.0) return vec3(0.0);
  return brdf(N, V, d / sqrt(r2), alb, rough, f0) * uCabCol * 2.6 / r2;
}

/** outdoor ambient: vertically graded fog + the soft glow of the lit facade */
vec3 outdoorAmbient(vec3 P, vec3 N){
  vec3 e = skyRad(P.y + 5.0 + N.y * 17.0) * mix(0.55, 1.0, 0.5 + 0.5 * N.y);
  float d = max(P.z, 0.0);
  float toward = pow(clamp(0.5 - 0.5 * N.z + 0.12 * N.y, 0.0, 1.0), 1.4);
  e += WINDOW_TINT * facadeFill(P.y, d) * toward * 0.045 * exp(-d * FOG_SIGMA) * step(0.0, P.z) * (1.0 - clamp(uBlackout, 0.0, 1.0));
  return e;
}

/** analytic mirror of the facade (puddles, wet floor, glossy paint) */
vec3 facadeMirror(vec3 P, vec3 R, float blur){
  float tFog = 90.0;
  vec3 col = skyRad(P.y + clamp(R.y, -1.0, 1.0) * 46.0 + 3.0);
  if (R.z < -0.02 && P.z > 0.0) {
    float t = -P.z / R.z;
    vec3 H = P + R * t;
    if (H.y < PARAPET_TOP && H.x > BLD_X0 && H.x < BLD_X1) {
      float T = exp(-t * FOG_SIGMA);
      float u = (H.x - BLD_X0) / (BLD_X1 - BLD_X0);
      float col1 = textureLod(uFacadeMap, vec2(u, 0.5), clamp(log2(1.0 + blur * t * 5.0), 0.0, 6.0)).r;
      float fy = (H.y - FLOOR0) / FLOOR_H; float yy = fract(fy) * FLOOR_H;
      float w = 0.03 + blur * t;
      float rowm = smoothstep(SILL_H - w, SILL_H + w, yy) * (1.0 - smoothstep(HEAD_H - w, HEAD_H + w, yy));
      rowm = mix(rowm, 0.66, clamp(w * 0.8 - 0.3, 0.0, 1.0));
      rowm *= step(LIT_BOTTOM, H.y) * step(H.y, min(LIT_TOP, uLitTop));
      vec3 wall = vec3(0.004, 0.005, 0.0045) + WINDOW_TINT * 0.42 * col1 * rowm;
      col = mix(skyRad(P.y + R.y * min(t, 45.0) * 0.6), wall, T);
    }
  }
  return col;
}
`;

/** planar projection helper for (mostly) axis aligned architecture */
export const GLSL_PLANAR = /* glsl */ `
void planar(vec3 p, vec3 n, out vec2 uv, out vec3 T, out vec3 B){
  vec3 a = abs(n);
  if (a.y > 0.707) { uv = p.xz; T = vec3(1,0,0); B = vec3(0,0,1); }
  else if (a.x > 0.707) { uv = p.zy; T = vec3(0,0,1); B = vec3(0,1,0); }
  else { uv = p.xy; T = vec3(1,0,0); B = vec3(0,1,0); }
}
vec3 bend(vec3 N, vec3 T, vec3 B, vec2 nm, float k){ return normalize(N + (T * nm.x + B * nm.y) * k); }
`;
