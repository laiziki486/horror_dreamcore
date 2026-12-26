import { GLSL_ATMOS, GLSL_CONST, GLSL_LIGHT, GLSL_NOISE, GLSL_PLANAR, GLSL_POWER } from './common.glsl';
import { MOD, MODULES } from '../world/modules';

/** Shader for every instanced building module: exterior skin, rooms, corridors and stairs. */
export const buildingVert = /* glsl */ `
in vec2 aLm;
in vec2 aMat;            // material id, tag
in vec4 iA;              // layer, light, flicker, seed
in vec4 iB;              // tint, storey number, room number, side
#ifdef LEAF
in vec4 iC;              // origin of the owning room, orientation (+1 front, -1 mirrored)
out vec3 vT; out vec3 vTN;
#endif
out vec3 vW; out vec3 vL; out vec3 vCamL; out vec3 vNL; out vec3 vN; centroid out vec2 vLm;
flat out vec2 vMat; flat out vec4 vA; flat out vec4 vB;
void main(){
  mat3 R = mat3(instanceMatrix);
  vec4 w = instanceMatrix * vec4(position, 1.0);
  vW = w.xyz; vL = position; vNL = normal; vN = R * normal;
  vCamL = transpose(R) * (cameraPosition - instanceMatrix[3].xyz);
  #ifdef LEAF
    vT = position; vTN = normal;
    vec3 fl = vec3(iC.w, 1.0, iC.w);
    vL = fl * (w.xyz - iC.xyz); vNL = fl * vN; vCamL = fl * (cameraPosition - iC.xyz);
  #endif
  vLm = aLm; vMat = aMat; vA = iA; vB = iB;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

export const buildingFrag = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2DArray; precision highp sampler2DShadow;
in vec3 vW; in vec3 vL; in vec3 vCamL; in vec3 vNL; in vec3 vN; centroid in vec2 vLm;
flat in vec2 vMat; flat in vec4 vA; flat in vec4 vB;
out vec4 outColor;
uniform sampler2DArray uLightmap;
uniform sampler2D tWallD, tWallN, tPaintD, tPaintN, tScreedD, tScreedN, tDigits;
uniform vec3 uTubeA[${MODULES.length}], uTubeB[${MODULES.length}];
${GLSL_CONST}
${GLSL_ATMOS}
${GLSL_NOISE}
${GLSL_LIGHT}
${GLSL_POWER}
${GLSL_PLANAR}
#ifdef LEAF
in vec3 vT; in vec3 vTN;
#define TL vT
#define TNL normalize(vTN)
#else
#define TL vL
#define TNL NL
uniform float uTwin; uniform vec4 uSpill[12]; uniform vec4 uSpillB[12]; uniform int uSpillN;
#endif

// soft analytic irradiance for stairwell fluorescent tubes (zero lightmap seams or hard shadow edges)
float stairTubeE(vec3 P, vec3 N, vec3 A, vec3 B){
  vec3 e = B - A; float l = length(e), s = 0.0;
  vec3 ax = l > 1e-4 ? e / l : vec3(0.0, 0.0, 1.0);
  for (int i = 0; i < 6; i++) {
    vec3 d = A + e * ((float(i) + 0.5) / 6.0) - P;
    float r2 = dot(d, d) + 0.42;
    vec3 L = d * inversesqrt(r2);
    float nl = clamp((dot(N, L) + 0.55) / 1.55, 0.0, 1.0);
    float la = dot(L, ax);
    float cyl = sqrt(max(0.18, 1.0 - la * la));
    s += nl * cyl / r2;
  }
  float raw = s * l / 6.0;
  return raw / (1.0 + raw * 0.45);
}

// specular reflection of a bare tube (closest point on the segment to the reflected ray)
float tubeSpec(vec3 P, vec3 N, vec3 V, vec3 A, vec3 B, float rough, float f0){
  vec3 R = reflect(-V, N);
  vec3 L0 = A - P, L1 = B - P, Ld = L1 - L0;
  float a = dot(R, Ld), t = clamp((dot(R, L0) * a - dot(L0, Ld)) / max(dot(Ld, Ld) - a * a, 1e-4), 0.0, 1.0);
  vec3 L = L0 + Ld * t; float d = length(L); L /= d;
  float nl = dot(N, L); if (nl <= 0.0) return 0.0;
  float al = max(rough * rough, 0.003);
  float a2 = clamp(al + 0.02 / d, 0.0, 1.0);
  vec3 H = normalize(L + V);
  float nv = max(dot(N, V), 0.05);
  return D_GGX(max(dot(N, H), 0.0), a2) * (al / a2) * V_Smith(nv, nl, al) * fres(f0, max(dot(V, H), 0.0)) * nl * 1.25 / d;
}

float digit(vec2 uv, float d){
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
  return texture(tDigits, vec2((d + uv.x) / 12.0, uv.y)).r;
}

vec3 terrazzo(vec2 p, float w){
  vec3 base = vec3(0.36, 0.375, 0.345);
  vec3 mean = vec3(0.37, 0.38, 0.345);
  float k = clamp(1.5 - w * 90.0, 0.0, 1.0);
  if (k <= 0.0) return mean;
  vec3 c = base;
  for (int s = 0; s < 2; s++){
    vec2 q = p * (s == 0 ? 62.0 : 118.0) + float(s) * 17.0;
    vec2 g = floor(q), fr = fract(q); float md = 9.0; vec2 id = g;
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
      vec2 o = vec2(i, j); vec2 r = o + hash22(g + o) * 0.8 - fr; float d = dot(r, r) * (0.7 + 0.9 * hash12(g + o + 3.1));
      if (d < md) { md = d; id = g + o; }
    }
    float h = hash12(id + 9.7);
    float m = 1.0 - smoothstep(0.10, 0.16, md);
    vec3 cc = h < 0.42 ? vec3(0.62, 0.62, 0.56) : h < 0.62 ? vec3(0.13, 0.17, 0.15) : h < 0.78 ? vec3(0.23, 0.31, 0.25) : h < 0.88 ? vec3(0.33, 0.19, 0.13) : base;
    c = mix(c, cc, m * (s == 0 ? 0.85 : 0.7));
  }
  return mix(mean, c, k);
}

void main(){
  int mat = int(vMat.x + 0.5);
  vec3 N = normalize(vN), NL = normalize(vNL);
  vec3 V = normalize(cameraPosition - vW);
  float layer = vA.x, seed = vA.w, storey = vB.y;
  float roomI = level(vA.y) * flick(uTime, seed, vA.z) * step(vW.y - vL.y, uLitTop); vec3 gl = gel(vA.y);
  #ifndef LEAF
  // the building across the void wakes up, window by window
  if (vW.z > 100.0 && uTwin > 0.0) {
    vec2 c = vec2(vW.x + vL.x, vW.y - vL.y); float th = 0.10 + 0.34 * seed + 0.52 * clamp(length((c - vec2(4.0, 26.0)) * vec2(0.012, 0.03)), 0.0, 1.0), on = step(th, uTwin);
    roomI = max(roomI, (0.82 + 0.3 * fract(seed * 7.7)) * on * mix(1.0, step(0.45, hash12(vec2(floor(uTime * 15.0), seed * 97.0))), 1.0 - smoothstep(th, th + 0.05, uTwin)));
  }
  #endif

  if (mat == 6) { outColor = vec4(vec3(0.84, 1.0, 0.88) * gl * (22.0 * roomI + 0.05 * (1.0 - uBlackout)), 1.0); return; }
  float corrI = corridorPower(vW.x, storey) * step(vW.y - vL.y, uLitTop);
  if (mat == 7) { outColor = vec4(vec3(0.86, 1.0, 0.86) * (15.0 * corrI + 0.04 * (1.0 - uBlackout)), 1.0); return; }

  vec2 uv; vec3 T, B; planar(vW, N, uv, T, B);

  /* -------------------------------------------------- exterior concrete */
  if (mat == 0) {
    vec2 tu = uv / 2.9 + vec2(0.0, 0.31);
    vec3 a1 = texture(tWallD, tu).rgb;
    vec3 nr = texture(tWallN, tu).rgb;
    vec2 tu2 = uv.yx * vec2(1.0, -1.0) / 6.7 + 0.37;
    vec3 a2 = texture(tWallD, tu2).rgb;
    float m = fbm2f(uv * 0.21 + 3.7);
    float l = mix(lum(a1), lum(a2), 0.32 + 0.3 * m) / 0.079;
    // broad cloudy tone, vertical run-off, per lift colour change
    float cloud = fbm2f(uv * vec2(0.34, 0.22) + 40.0);
    float lift = n2f(vec2(floor((vW.y - FLOOR0 + 0.1) / FLOOR_H) * 3.7, floor(uv.x / 8.1) * 5.3)) - 0.5;
    float run = n2f(vec2(uv.x * 2.3, vW.y * 0.05 + 7.0)) * 0.6 + n2f(vec2(uv.x * 7.1 + 9.0, vW.y * 0.11)) * 0.4;
    float alb = 0.092 * mix(1.0, l, 1.0) * (0.66 + 0.72 * cloud) * (1.0 + 0.3 * lift) * (0.70 + 0.62 * run);
    vec3 tint = mix(vec3(0.93, 1.0, 0.935), vec3(1.03, 1.0, 0.90), smoothstep(0.45, 0.8, cloud) * 0.5);
    float rough = clamp(nr.b * 1.05, 0.45, 1.0);
    float ao = 1.0;
    // formwork panel seams between pour joints (1.35 m panels, staggered)
    float px = abs(fract(uv.x / 1.35 + 0.5) - 0.5) * 1.35, fw = fwidth(uv.x);
    float seam = (1.0 - smoothstep(0.004, 0.012 + fw, px)) * clamp(1.2 - fw * 14.0, 0.0, 1.0);
    alb *= 1.0 - 0.35 * seam;
    bool isCell = layer < 5.5;
    float glow = 0.0;
    if (isCell && abs(NL.z) > 0.5) {
      float yy = vL.y > HEAD_H + 0.03 ? vL.y - FLOOR_H : vL.y;
      // dirty water leaving the sill corners
      float dx = abs(abs(vL.x) - 0.86);
      float st = n2f(vec2(vW.x * 17.0, vW.y * 0.35)) ;
      float drip = smoothstep(-0.95, 0.14, yy) * (1.0 - smoothstep(0.10, 0.16, yy));
      float under = (1.0 - smoothstep(0.80, 0.92, abs(vL.x))) * smoothstep(0.42, 0.72, st);
      float corner = exp(-dx * 9.0) * (0.5 + st);
      alb *= 1.0 - 0.52 * clamp(drip * (under + corner), 0.0, 1.0);
      // lime bloom beside the opening
      alb *= 1.0 + 0.28 * exp(-dx * 14.0) * step(0.1, vL.y) * step(vL.y, HEAD_H) * n2f(vec2(vW.x * 9.0, vW.y * 1.1));
      vec2 q = max(abs(vec2(vL.x, vL.y - 1.11)) - vec2(0.86, 0.99), 0.0);
      glow = exp(-length(q) * 4.2) * roomI;
    }
    // pour joints collect soot
    float jy = mod(vW.y - FLOOR0 + 0.108 + 1.5, FLOOR_H) - 1.5;
    if (vW.y > -17.2) alb *= 1.0 - 0.4 * exp(-abs(jy) * 16.0) * (0.4 + run);
    else alb *= 0.9;
    if (vL.z < -0.012 && vL.z > -0.2 && layer < 9.5) ao *= 0.42;
    vec3 Nn = bend(N, T, B, nr.xy * 2.0 - 1.0, 0.85);
    vec3 amb = (outdoorAmbient(vW, Nn) + WINDOW_TINT * 0.0030 * smoothstep(-26.0, -8.0, vW.y) * (1.0 - uBlackout)) * ao;
    // grazing skylight picks out relief
    amb *= 1.0 + 0.55 * dot(Nn - N, vec3(0.35, 0.9, 0.1));
    vec3 c = alb * tint * amb * 6.2;
    c += alb * tint * WINDOW_TINT * glow * 0.12;
    c += flashlight(vW, Nn, V, alb * tint, rough, 0.035) + cabLight(vW, Nn, V, alb * tint, rough, 0.035);
    outColor = vec4(c, 1.0);
    return;
  }

  /* -------------------------------------------------- baked interiors */
  #ifdef LEAF
  float dD = 0.0, dI = 0.0, dC = 0.0, aoB = mix(0.72, 1.0, smoothstep(0.0, 0.3, vL.y));
  if (vL.z > -2.906) { dD = lineE(vL, NL, uTubeA[int(layer)], uTubeB[int(layer)]); dI = 0.15; }
  else dC = lineE(vL, NL, vec3(0.055, 2.278, -3.94), vec3(1.255, 2.278, -3.94)) + 0.17;
  #else
  vec4 lm = texture(uLightmap, vec3(vLm, layer)); lm *= lm;
  float dD = lm.r * 4.0, dI = lm.g * 2.0, dC = lm.b * 3.0, aoB = lm.a;
  // measured seam ratios of the baked corridor segments (piers are further from the next tube)
  dC *= layer > 9.5 ? 1.0 : layer > 8.5 ? 1.57 : layer > 7.5 ? 1.385 : layer > 5.5 ? 0.97 : 1.0;
  #endif
  bool isCoreMod = abs(layer - ${MOD.CORE.toFixed(1)}) < 0.5 || abs(layer - ${MOD.CORET.toFixed(1)}) < 0.5;
  // On corridor walls/ceilings/pipes (not doors or plates), use world-continuous horizontal coordinates
  // and shared seed/tint so stains, rust, plaster, and wall hue never jump abruptly at bay seams.
  // On stairwell cores, also use world-continuous Y so textures never jump at y = 3.00 storey seams.
  bool isCorrTex = vL.z < -2.93 && layer < 9.5 && mat != 4 && mat != 12;
  bool isShaftTex = isCoreMod && vL.z > -2.93 && mat != 4 && mat != 12;
  #ifdef LEAF
  isCorrTex = false;
  isShaftTex = false;
  #endif
  bool contTex = isCorrTex || isShaftTex;
  vec2 so = contTex ? vec2(0.0) : vec2(seed * 37.3, fract(seed * 91.7) * 23.1);
  vec2 luv; { vec3 T2, B2; planar(isShaftTex ? vW : isCorrTex ? vec3(vW.x, TL.y, vW.z) : TL, TNL, luv, T2, B2); }
  vec2 su = luv + so;
  float fw = max(fwidth(luv.x), fwidth(luv.y));

  vec3 alb = vec3(0.5); float rough = 0.7, f0 = 0.04; vec2 nm = vec2(0.0); float nk = 0.6;
  float grime = 1.0 - aoB; // corners, skirtings, behind pipes

  if (mat == 1 || mat == 2 || mat == 9 || mat == 12) {
    vec3 t = texture(tPaintD, su / 2.1).rgb;
    vec3 n = texture(tPaintN, su / 2.1).rgb;
    float d = lum(t) / 0.215;
    alb = (mat == 2 ? vec3(0.75, 0.80, 0.735) : mat == 9 ? vec3(0.60, 0.655, 0.585) : vec3(0.665, 0.745, 0.655)) * mix(1.0, d, 0.42);
    alb = mix(alb, alb * vec3(1.05, 0.99, 0.90), (contTex ? 0.25 : vB.x) * 0.5);
    nm = n.xy * 2.0 - 1.0; rough = 0.62 + 0.25 * n.b; nk = 0.7;
    float f1 = fbm2f(su * 0.9), f2 = fbm2f(su * 2.7 + 31.0);
    // damp stains creeping from ceiling and corners
    float damp = smoothstep(0.58, 0.86, f1 + 0.20 * grime + 0.10 * (contTex ? 0.25 : vB.x));
    alb *= mix(vec3(1.0), vec3(0.80, 0.80, 0.69), damp * 0.75);
    if (mat == 2) {
      float r = fbm2f(su * 0.55 + 8.0); float ring = smoothstep(0.60, 0.66, r) * (1.0 - smoothstep(0.66, 0.73, r));
      alb *= 1.0 - vec3(0.16, 0.22, 0.34) * (ring + 0.35 * smoothstep(0.66, 0.7, r));
    }
    // peeling paint exposes screed
    float pe = fbm2f(su * 1.35 + 77.0) + 0.16 * (f2 - 0.5) + 0.10 * grime;
    float pq = contTex ? 0.45 : fract(seed * 13.7); float th = 0.93 - 0.20 * pq * pq * pq;
    float peel = smoothstep(th, th + 0.012, pe) * (mat == 9 ? 0.6 : 1.0);
    vec3 sc = texture(tScreedD, su / 1.4).rgb;
    alb = mix(alb, vec3(lum(sc)) * vec3(2.3, 2.3, 2.1), peel);
    alb *= 1.0 - 0.25 * smoothstep(th - 0.03, th, pe) * (1.0 - peel);
    // vertical run marks
    if (abs(NL.y) < 0.5) {
      float wx = su.x * 5.3 + 2.6 * n2f(su * vec2(1.7, 0.25)) + 0.35 * f2;
      float rn = n2f(vec2(wx, luv.y * 0.45 + so.y)) * 0.6 + n2f(vec2(wx * 3.7 + 5.0, luv.y * 0.7)) * 0.4;
      alb *= 1.0 - 0.15 * smoothstep(0.58, 0.88, rn) * smoothstep(0.42, 0.62, f1) * smoothstep(0.2, 2.2, luv.y);
      float low = exp(-max(luv.y, 0.0) * 5.0);
      alb *= mix(vec3(1.0), vec3(0.66, 0.66, 0.58), low * (0.35 + 0.65 * f2) * step(vL.y, 1.4));
    }
    if (mat == 9) {
      // sill dust, chipped arrises
      float ed = vL.z > -0.45 ? min(abs(vL.z), abs(vL.z + 0.4)) : 1.0;
      float chip = smoothstep(0.86, 0.92, n2f(su * 17.0) * 0.62 + n2f(su * 41.0) * 0.3 + 0.42 * exp(-ed * 55.0));
      alb = mix(alb, vec3(0.34, 0.345, 0.31), chip * 0.8);
      if (NL.y > 0.5) alb *= mix(0.62, 1.0, smoothstep(0.2, 0.75, f2));
    }
    alb *= mix(vec3(1.0), vec3(0.72, 0.72, 0.63), grime * grime * 0.9);
    if (mat == 12) {
      vec2 e; float inkA;
      if (vMat.y < 1.5) {
        e = vec2((vL.x - 1.18) / 0.72, (vL.y - 1.32) / 0.72);
        float t1 = floor(storey / 10.0), t0 = mod(storey, 10.0);
        inkA = max(digit(vec2(e.x * 2.0, e.y), t1), digit(vec2(e.x * 2.0 - 1.0, e.y), t0));
        inkA *= smoothstep(0.30, 0.46, f2 + 0.12);
        alb = mix(alb, vec3(0.30, 0.055, 0.04), inkA * 0.86);
      } else {
        // enamel plate: storey, room, side
        float g[5] = float[5](floor(storey / 10.0), mod(storey, 10.0), floor(vB.z / 10.0), mod(vB.z, 10.0), 10.0 + vB.w), k = 0.0;
        for (int i = 0; i < 5; i++) k = max(k, digit(vec2(vLm.x * 5.6 - 0.3 - float(i), vLm.y * 1.24 - 0.12), g[i]));
        alb = mix(vec3(0.55, 0.57, 0.5), vec3(0.05, 0.10, 0.09), k);
        rough = 0.4;
      }
    }
  } else if (mat == 3 || mat == 10) {
    vec3 t = texture(tScreedD, su / 1.9).rgb; vec3 n = texture(tScreedN, su / 1.9).rgb;
    float l = lum(t) / 0.135;
    float cl = fbm2f(su * 1.1 + 5.0), c2 = fbm2f(su * 4.2);
    alb = vec3(0.30, 0.318, 0.285) * mix(1.0, l, 0.75) * (0.62 + 0.76 * cl);
    nm = n.xy * 2.0 - 1.0; nk = 1.0; rough = 0.82;
    // swept dust along the walls and grit
    alb = mix(alb, vec3(0.40, 0.41, 0.36), smoothstep(0.35, 0.95, grime + c2 * 0.5) * 0.5);
    float grit = step(0.83, n2f(su * 55.0)) * clamp(1.3 - fw * 90.0, 0.0, 1.0);
    alb *= 1.0 - 0.35 * grit * smoothstep(0.35, 0.7, cl);
    if (mat == 10) { alb *= 0.92; if (NL.y > 0.5) alb *= 1.0 + 0.25 * n2f(su * vec2(3.0, 3.0)); }
  } else if (mat == 4) {
    vec3 t = texture(tPaintD, su / 1.3).rgb; vec3 n = texture(tPaintN, su / 1.3).rgb;
    vec3 dc = seed < 0.62 ? vec3(0.205, 0.262, 0.222) : seed < 0.9 ? vec3(0.255, 0.275, 0.24) : vec3(0.165, 0.175, 0.15);
    alb = dc * mix(1.0, lum(t) / 0.215, 0.5);
    nm = n.xy * 2.0 - 1.0; nk = 0.4; rough = 0.46;
    float w = fbm2f(su * vec2(5.0, 1.6));
    alb = mix(alb, vec3(0.34, 0.33, 0.29), smoothstep(0.70, 0.76, w + 0.1 * exp(-vL.y * 3.0)));
    // hand grime round the handle
    alb *= 1.0 - 0.35 * exp(-abs(vL.y - 1.05) * 4.0) * smoothstep(0.3, 0.7, w);
  } else if (mat == 5 || mat == 15) {
    float r = fbm2f(su * 6.0), r2 = n2f(su * 40.0);
    vec3 base = mat == 5 ? vec3(0.42, 0.45, 0.41) : vec3(0.37, 0.42, 0.36);
    alb = base * (0.75 + 0.5 * r);
    float rust = smoothstep(0.58, 0.70, r + 0.12 * r2 + (mat == 15 ? 0.05 : -0.04));
    alb = mix(alb, vec3(0.17, 0.085, 0.045) * (0.7 + 0.8 * r2), rust);
    rough = mix(0.38, 0.85, rust); f0 = mix(0.22, 0.04, rust);
  } else if (mat == 8) {
    float r = fbm2f(su * vec2(7.0, 2.4));
    alb = vec3(0.50, 0.565, 0.485) * (0.8 + 0.35 * r);
    alb = mix(alb, vec3(0.30, 0.27, 0.21), smoothstep(0.68, 0.74, r));
    alb *= mix(1.0, 0.7, exp(-max(vL.y, 0.0) * 5.0));
    rough = 0.45;
  } else if (mat == 11) {
    vec3 t = texture(tPaintD, su / 1.7).rgb; vec3 n = texture(tPaintN, su / 1.7).rgb;
    float r = fbm2f(su * 1.7), r2 = fbm2f(su * 6.0 + 9.0);
    alb = vec3(0.105, 0.215, 0.150) * mix(1.0, lum(t) / 0.215, 0.55) * (0.75 + 0.5 * r);
    nm = n.xy * 2.0 - 1.0; nk = 0.5; rough = 0.30 + 0.25 * r2;
    float pe = r * 0.75 + r2 * 0.25 + 0.14 * exp(-max(luv.y, 0.0) * 3.5) + 0.05 * grime;
    float peel = smoothstep(0.665, 0.675, pe);
    alb = mix(alb, vec3(0.40, 0.42, 0.37), peel); rough = mix(rough, 0.85, peel);
    // scuffs at trolley height
    float sc = n2f(vec2(su.x * 1.2, luv.y * 38.0));
    alb = mix(alb, vec3(0.05), smoothstep(0.8, 0.95, sc) * exp(-abs(luv.y - 0.55) * 6.0) * 0.4);
    float yl = layer > 5.5 && layer < 7.5 ? fract(vL.y / 1.5) * 1.5 : vL.y;
    alb = mix(alb, vec3(0.05, 0.09, 0.07), smoothstep(1.115, 1.12, yl));
  } else if (mat == 13) {
    float fp = max(fwidth(vW.x), fwidth(vW.z));
    alb = terrazzo(vW.xz, fp);
    vec2 g = abs(fract(vW.xz + 0.5) - 0.5);
    float strip = 1.0 - smoothstep(0.003, 0.005 + fp, min(g.x, g.y));
    alb = mix(alb, vec3(0.20, 0.17, 0.09), strip * 0.8);
    float wear = fbm2f(vW.xz * 1.1), w2 = fbm2f(vW.xz * 5.0 + 3.0);
    alb *= 0.68 + 0.5 * wear;
    alb = mix(alb, vec3(0.17, 0.165, 0.14), smoothstep(0.25, 0.9, grime + 0.55 * w2 - 0.1) * 0.75);
    // hairline cracks
    float cr = abs(n2f(vW.xz * 1.6 + 60.0) - 0.5); alb *= 1.0 - 0.6 * (1.0 - smoothstep(0.0, 0.012 + fp * 2.0, cr)) * step(0.52, wear);
    rough = mix(0.20, 0.62, smoothstep(0.35, 0.7, w2 + grime * 0.6)); f0 = 0.045;
  } else {
    alb = vec3(0.3);
  }

  vec3 NnL; { vec2 q; vec3 T2, B2; planar(vL, NL, q, T2, B2); NnL = bend(NL, T2, B2, nm, nk); }
  vec3 Nn = bend(N, T, B, nm, nk);

  // light colours: slightly green phosphor
  vec3 cBase = vec3(0.855, 1.0, 0.875) * gl * 8.6;
  vec3 cR = cBase * roomI;
  vec3 cC = vec3(0.90, 1.0, 0.86) * 4.2 * corrI;
  vec3 bounce = vec3(0.90, 1.0, 0.88);
  // recover directionality of the baked direct term for the normal map
  // Fade baked room irradiance (dD, dI) out inside the corridor (vL.z <= -2.99) because C, CORE, and CORET
  // carry baked room bleed onto their corridor floor/walls/ceiling while A/B/D/T/E do not (sharp bay seams).
  // Real-time doorway spill (uSpill) handles open-door corridor light continuously across bay seams.
  float corrRoomFade = layer < 9.5 ? smoothstep(-3.00, -2.85, vL.z) : 1.0;
  // Smoothly confine stairwell analytic lighting strictly inside CORE/CORET (vL.z > -2.95), NEVER onto the corridor.
  float stairMask = isCoreMod ? smoothstep(-2.95, -2.84, vL.z) : 0.0;
  float dDe = dD * corrRoomFade;
  float dIe = dI * corrRoomFade;
  float dCe = dC * mix(1.0, 1.0 - smoothstep(-2.85, -0.7, vL.z), stairMask);
  vec3 Lc = normalize(mix(uTubeA[int(layer)], uTubeB[int(layer)], 0.5) - vL);
  float nl0 = max(dot(NL, Lc), 0.12), nl1 = max(dot(NnL, Lc), 0.0);
  float dirMod = clamp(mix(1.0, nl1 / nl0, 0.75), 0.4, 1.7);
  // softly compress extreme near-tube hotspots so adjacent walls don't clip to a hard white rectangle
  float dDs = dDe / (1.0 + dDe * 0.10);
  // Sum the stairwell's own fluorescent tube PLUS the tubes one floor below and one floor above
  // (passed in vB.z / vB.w by building.ts) so light flows seamlessly across y = 3.00 storey seams
  // even when one storey's tube is dead or flickering.
  float stairOwnE = 0.0, stairE = 0.0;
  vec3 stairLight = vec3(0.0);
  if (stairMask > 0.001) {
    float stairFh = abs(layer - ${MOD.CORET.toFixed(1)}) < 0.5 ? 3.72 : 3.0;
    vec3 tA = uTubeA[int(layer)], tB = uTubeB[int(layer)], tOff = vec3(0.0, 3.0, 0.0);
    float iBelow = level(vB.z) * step(vW.y - vL.y - 3.0, uLitTop);
    float iAbove = level(vB.w) * step(vW.y - vL.y + 3.0, uLitTop);
    #ifdef LEAF
    iBelow = 0.0; iAbove = 0.0;
    #endif
    stairOwnE = stairTubeE(vL, NnL, tA, tB) * (1.0 - smoothstep(1.8, 3.0, abs(vL.y - tA.y)));
    float eBelow = iBelow > 0.001 ? stairTubeE(vL, NnL, tA - tOff, tB - tOff) * iBelow * (1.0 - smoothstep(1.8, 3.0, abs(vL.y - (tA.y - 3.0)))) : 0.0;
    float eAbove = iAbove > 0.001 ? stairTubeE(vL, NnL, tA + tOff, tB + tOff) * iAbove * (1.0 - smoothstep(1.8, 3.0, abs(vL.y - (tA.y + 3.0)))) : 0.0;
    stairE = (stairOwnE * roomI + eBelow + eAbove) * 1.05 * mix(0.58, 1.0, aoB);
    float ty = clamp(vL.y / stairFh, 0.0, 1.0);
    float wB = 0.5 * (1.0 - ty) * (1.0 - ty);
    float wA = 0.5 * ty * ty;
    float bounceI = iBelow * wB + roomI * (1.0 - wB - wA) + iAbove * wA;
    stairLight = cBase * (stairE + 0.18 * (0.72 + 0.28 * NnL.y) * bounceI * mix(0.50, 1.0, aoB));
  }
  vec3 roomLight = mix(cR * (dDs * dirMod + dIe * bounce), stairLight, stairMask);
  vec3 E = roomLight + cC * dCe;
  #ifndef LEAF
  // light falling out of opened doors into the corridor (same storey only, smooth fade at doorway seam to prevent floor flicker)
  if (vL.z < -2.93 && layer < 9.5) {
    for (int i = 0; i < uSpillN; i++) {
      vec4 sp = uSpill[i];
      if (vW.y < sp.y - 0.15 || vW.y > sp.y + 2.75 || abs(sp.x - vW.x) > 11.0) continue;
      float seamFade = abs(NL.y) > 0.5 ? smoothstep(0.0, 0.09, abs(vW.z - sp.z)) : 1.0;
      float f = doorway(vW + N * 0.025, N, sp.x, sp.y, sp.z) * seamFade;
      float fl = clamp(flick(uTime, uSpillB[i].x, uSpillB[i].y), 0.0, 1.05);
      E += vec3(0.86, 1.0, 0.875) * gel(uSpillB[i].z * 10.0) * sp.w * fl * (f * 1.55 + 0.018 * exp(-abs(sp.x - vW.x) * 0.55) * seamFade) * mix(0.7, 1.0, aoB);
    }
  }
  #endif
  E += outdoorAmbient(vW, Nn) * aoB * (vW.z > -0.45 || vW.z < BLD_Z + 0.45 ? 0.7 : 0.05);
  E += vec3(0.0011, 0.0013, 0.0012) * (1.0 - uBlackout);
  vec3 col = alb * E;

  // glossy highlights (smoothly gated & soft-capped so glossy terrazzo never flares into a hard white blotch)
  vec3 VL = normalize(vCamL - vL);
  float specGate = mix(dDe, stairOwnE * roomI, stairMask);
  if (specGate > 0.002) {
    float ts = tubeSpec(vL, NnL, VL, uTubeA[int(layer)], uTubeB[int(layer)], rough, f0);
    ts = ts / (1.0 + ts * mix(0.7, 2.2, stairMask));
    col += cR * ts * smoothstep(0.06, 0.55, specGate) * mix(0.28, 1.0, aoB);
  }
  if (dCe > 0.004 && layer < 7.5) {
    float cx = layer < 5.5 ? 0.055 : 1.225;
    vec3 a = vec3(cx, 2.278, -3.94), b = vec3(cx + 1.2, 2.278, -3.94);
    float s = tubeSpec(vL, NnL, VL, a, b, rough, f0);
    if (rough < 0.5 && vL.z < -2.9) { vec3 o = vec3(4.05, 0.0, 0.0); s += tubeSpec(vL, NnL, VL, a + o, b + o, rough, f0) + tubeSpec(vL, NnL, VL, a - o, b - o, rough, f0); }
    s = s / (1.0 + s * 0.7);
    col += cC * s * smoothstep(0.05, 0.45, dCe) * mix(0.3, 1.0, aoB);
  }
  col += flashlight(vW, Nn, V, alb, rough, f0) * mix(1.0, aoB, 0.5);
  outColor = vec4(col, 1.0);
}`;
