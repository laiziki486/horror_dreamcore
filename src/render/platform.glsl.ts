import { GLSL_ATMOS, GLSL_CONST, GLSL_LIGHT, GLSL_NOISE, GLSL_PLANAR, GLSL_POWER } from './common.glsl';

/** movable things carry the two nearest tubes with them: L = xyz + strength, F = ambient, seed, flicker, zone
 *  zone: -1 outdoors, 0..99 room, 100+storey corridor */
export const GLSL_DYN = /* glsl */ `
vec3 dynLight(vec3 P, vec3 N, vec3 V, vec3 alb, float rough, float f0, vec4 L0, vec4 L1, vec4 F, float wrap){
  bool corr = F.w > 99.5;
  vec3 cc = corr ? vec3(0.90, 1.0, 0.86) * 4.2 : vec3(0.855, 1.0, 0.875) * 8.6;
  #ifdef WARM
  cc = vec3(1.0, 0.60, 0.27) * 9.0;
  #endif
  float fl = corr ? 1.0 : flick(uTime, F.y, F.z);
  vec3 s = vec3(0.0); float ambP = 0.0;
  for (int k = 0; k < 2; k++) {
    vec4 L = k == 0 ? L0 : L1; if (L.w <= 0.0) continue;
    float pw = level(L.w) * (corr ? corridorPower(L.x, F.w - 100.0) : fl); if (!corr) cc *= gel(L.w); ambP = max(ambP, pw);
    for (int i = 0; i < 3; i++) {
      vec3 d = L.xyz + vec3((float(i) - 1.0) * 0.4, 0.0, 0.0) - P; float r2 = max(dot(d, d), 0.03); d /= sqrt(r2);
      float w = sqrt(max(0.0, 1.0 - d.x * d.x)) * 0.4 / r2 * pw;
      s += brdf(N, V, d, alb, rough, f0) * PI * w;
      s += alb * wrap * max(0.0, (dot(N, d) + 0.5) / 1.5) * w * vec3(0.9, 0.5, 0.4);
    }
  }
  return cc * (s + alb * F.x * ambP * (0.85 + 0.25 * N.y));
}
`;

/**
 * Platform materials.
 *   GROUND  : hero slab surface (world space, stains and puddles are authored here)
 *   (none)  : sculpted concrete, triplanar, aMask = fracture / crack / occlusion / dust
 *   SIMPLE  : painted or bare metal, timber and plastic parts driven by vertex colour
 */
export const platformVert = /* glsl */ `
in vec4 aMask;
#ifdef SIMPLE
in vec3 aColor;
flat out vec3 vCol;
#endif
#ifdef ROOMPROP
in vec4 iTube;
flat out vec4 vTube;
#endif
#ifdef DYNPROP
  #ifdef USE_INSTANCING
  in vec4 iL0; in vec4 iL1; in vec4 iF;
  #else
  uniform vec4 iL0, iL1, iF;
  #endif
flat out vec4 vL0; flat out vec4 vL1; flat out vec4 vF;
#endif
out vec3 vW; out vec3 vN; out vec4 vMask; out vec3 vP; flat out float vSeed;
#include <skinning_pars_vertex>
void main(){
  #ifdef ROOMPROP
  vTube = iTube;
  #endif
  #ifdef DYNPROP
  vL0 = iL0; vL1 = iL1; vF = iF;
  #endif
  vec4 w = vec4(position, 1.0); vec3 n = normal; vSeed = 0.0; vP = position;
  #ifdef USE_INSTANCING
    w = instanceMatrix * w; mat3 R = mat3(instanceMatrix);
    vec3 sc = vec3(dot(R[0], R[0]), dot(R[1], R[1]), dot(R[2], R[2]));
    n = R * (n / sc);
    vSeed = fract(instanceMatrix[3].x * 7.13 + instanceMatrix[3].z * 3.71);
    vP = position * sqrt(sc.x) + vSeed * 9.0;
  #elif defined(USE_SKINNING)
    vec3 transformed = position, objectNormal = normal;
    #include <skinbase_vertex>
    #include <skinnormal_vertex>
    #include <skinning_vertex>
    w = modelMatrix * vec4(transformed, 1.0); n = mat3(modelMatrix) * objectNormal;
  #else
    w = modelMatrix * w; n = mat3(modelMatrix) * n;
  #endif
  vW = w.xyz; vN = n; vMask = aMask;
  #ifdef SIMPLE
  vCol = aColor;
  #endif
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

export const platformFrag = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2DShadow;
in vec3 vW; in vec3 vN; in vec4 vMask; in vec3 vP; flat in float vSeed;
#ifdef SIMPLE
flat in vec3 vCol;
#endif
#ifdef ROOMPROP
flat in vec4 vTube;
#endif
#ifdef DYNPROP
flat in vec4 vL0; flat in vec4 vL1; flat in vec4 vF;
#endif
out vec4 outColor;
uniform sampler2D tFloorD, tFloorN, tBrokenD, tBrokenN, tWallD, tWallN;
uniform vec3 uEmissive; uniform float uDay;
${GLSL_CONST}
${GLSL_ATMOS}
${GLSL_NOISE}
${GLSL_LIGHT}
${GLSL_POWER}
${GLSL_DYN}
${GLSL_PLANAR}

float blob(vec2 p, vec2 c, vec2 r, float a){
  vec2 d = p - c; float s = sin(a), k = cos(a); d = vec2(k * d.x + s * d.y, -s * d.x + k * d.y) / r;
  return exp(-dot(d, d));
}

#ifndef SIMPLE
void tri(sampler2D D, sampler2D Nm, vec3 p, vec3 N, float scale, out vec3 alb, out vec3 nrm, out float rough){
  vec3 w = pow(abs(N), vec3(5.0)); w /= w.x + w.y + w.z;
  vec2 a = p.zy * scale, b = p.xz * scale, c = p.xy * scale;
  vec3 dx = texture(D, a).rgb, dy = texture(D, b).rgb, dz = texture(D, c).rgb;
  vec3 nx = texture(Nm, a).rgb, ny = texture(Nm, b).rgb, nz = texture(Nm, c).rgb;
  alb = dx * w.x + dy * w.y + dz * w.z;
  rough = nx.b * w.x + ny.b * w.y + nz.b * w.z;
  vec2 tx = nx.xy * 2.0 - 1.0, ty = ny.xy * 2.0 - 1.0, tz = nz.xy * 2.0 - 1.0;
  nrm = vec3(0.0, tx.y, tx.x) * w.x + vec3(ty.x, 0.0, ty.y) * w.y + vec3(tz.x, tz.y, 0.0) * w.z;
}
#endif

void main(){
  vec3 N = normalize(vN), V = normalize(cameraPosition - vW);
  if (!gl_FrontFacing) N = -N;
  vec3 alb; float rough = 0.85, f0 = 0.035, ao = 1.0; vec3 Nn = N; float wet = 0.0;

#ifdef GROUND
  vec2 p = vW.xz;
  float fw = max(fwidth(p.x), fwidth(p.y));
  // hero area gets the untouched scan; far away two rotated scales break the repeat
  vec2 u1 = p.yx * vec2(1.0, 1.0) / 2.45 + vec2(0.13, 0.52);
  vec2 u2 = mat2(0.829, 0.559, -0.559, 0.829) * p / 3.9 + 0.71;
  vec3 a1 = texture(tFloorD, u1).rgb, a2 = texture(tFloorD, u2).rgb;
  vec3 n1 = texture(tFloorN, u1).rgb, n2_ = texture(tFloorN, u2).rgb;
  float bm = smoothstep(0.38, 0.62, fbm2f(p * 0.33 + 4.0));
  vec3 t = mix(a1, a2, bm * 0.75);
  vec2 nm = mix(n1.xy, n2_.xy, bm * 0.75) * 2.0 - 1.0;
  float ro = mix(n1.b, n2_.b, bm * 0.75);
  float l = lum(t) / 0.128; l = max(pow(l, 1.55), 0.60);
  // second, finer octave of the same scan keeps the surface crisp underfoot
  float lf = lum(texture(tFloorD, p.yx / 0.83 + 0.37).rgb) / 0.128; l *= mix(1.0, lf * lf, 0.45 * clamp(1.5 - fw * 90.0, 0.0, 1.0));
  vec2 nf = texture(tFloorN, p.yx / 0.83 + 0.37).rg * 2.0 - 1.0;
  // neutralise the brown scan towards the grey-umber of the reference
  vec3 base = mix(vec3(1.0), t / lum(t), 0.26) * l;
  float big = fbm2f(p * 0.42 + 9.0), med = fbm2f(p * 1.35 + 21.0), sml = fbm2f(p * 5.3 + 2.0);

  float tone = 0.60 + 0.42 * big + 0.36 * (med - 0.5);
  // pale cement laitance: large ragged islands
  float pale = smoothstep(0.52, 0.70, 0.52 * med + 0.30 * sml + 0.13 * n2f(p * 19.0) + 0.12 * (l - 0.7));
  // authored marks (positions back-projected from the photograph)
  float w1 = blob(p, vec2(1.500, 24.12), vec2(0.20, 0.105), 0.55) * 0.95 + blob(p, vec2(1.60, 23.93), vec2(0.10, 0.06), 0.3) * 0.7;
  float w2 = blob(p, vec2(1.40, 24.80), vec2(0.05, 0.20), -0.62) + blob(p, vec2(1.27, 24.93), vec2(0.04, 0.24), -0.5) * 0.9;
  float w3 = blob(p, vec2(1.02, 23.98), vec2(0.045, 0.40), 0.95) * 0.7 + blob(p, vec2(1.16, 23.55), vec2(0.04, 0.33), 1.05) * 0.7;
  float w4 = blob(p, vec2(1.62, 25.15), vec2(0.13, 0.07), 0.2) * 0.5;
  float rag = smoothstep(0.40, 0.66, sml * 0.45 + 0.30 * n2f(p * 19.0) + 0.16 * n2f(p * 57.0) + 0.16 * (l - 0.8));
  float hero = clamp((w1 + w2 * 0.8 + w3 + w4) * (0.12 + 1.15 * rag), 0.0, 1.0);
  float d1 = blob(p, vec2(1.30, 23.0), vec2(0.42, 0.55), 0.4) * 0.55 + blob(p, vec2(0.72, 24.35), vec2(0.30, 0.42), 0.1) * 0.35;
  tone *= 1.0 - 0.45 * d1;

  float heroZone = smoothstep(-0.9, 0.2, p.x) * smoothstep(21.2, 22.2, p.y) * (1.0 - smoothstep(25.6, 26.6, p.y));
  // darker, trodden dirt towards the photographer's feet and the left border
  float d2 = blob(p, vec2(0.98, 24.62), vec2(0.36, 0.52), 0.6) * 0.72 + blob(p, vec2(1.05, 25.35), vec2(0.42, 0.26), 0.0) * 0.45;
  d2 += blob(p, vec2(1.35, 25.05), vec2(0.55, 0.30), -0.9) * 0.6;
  tone *= 1.0 - 0.62 * clamp(d2, 0.0, 1.0);
  alb = vec3(0.0850, 0.0808, 0.0722) * base * tone;
  alb = mix(alb, vec3(0.200, 0.195, 0.179) * (0.70 + 0.40 * l), clamp((pale * mix(0.42, 0.20, heroZone) + hero * 0.66) * (1.0 - 0.75 * clamp(d2, 0.0, 1.0)), 0.0, 0.86));
  // dark damp maps and old spills
  float spill = smoothstep(0.60, 0.70, fbm2f(p * 0.85 + 53.0)); alb *= 1.0 - 0.36 * spill;
  float ring = abs(fbm2f(p * 0.85 + 53.0) - 0.60); alb *= 1.0 + 0.22 * (1.0 - smoothstep(0.0, 0.012, ring));
  // trowel arcs
  float arc = n2f(vec2(length(p - vec2(3.4, 21.6)) * 10.0, atan(p.y - 21.6, p.x - 3.4) * 2.0));
  alb *= 0.93 + 0.14 * arc;

  // dirt drifted against the kerb / perimeter
  float edge = min(1.80 - p.x + 0.05 * (sml - 0.5), min(p.x + 21.7, p.y - 1.75));
  float drift = exp(-max(edge, 0.0) * 7.0) * (0.45 + 0.9 * med);
  drift = max(drift, exp(-max(edge, 0.0) * 28.0));
  alb = mix(alb, vec3(0.074, 0.068, 0.057) * (0.65 + 0.7 * n2f(p * 60.0)), clamp(drift, 0.0, 0.85));
  // fine grit: dark and pale specks
  float vis = clamp(1.4 - fw * 220.0, 0.0, 1.0);
  vec2 gp = p * 150.0; float g1 = n2(gp).g, g2 = n2(gp * 0.53 + 31.0).b;
  float gd = 0.35 + drift + 0.6 * med;
  alb *= 1.0 - 0.5 * smoothstep(0.78, 0.9, g1) * vis * gd;
  alb = mix(alb, vec3(0.27, 0.26, 0.23), smoothstep(0.86, 0.95, g2) * vis * gd * 0.6);

  // construction joints of the pour (6 m bays) and shrinkage cracks
  vec2 jq = abs(fract((p - vec2(-4.0, 8.7)) / 6.0 + 0.5) - 0.5) * 6.0;
  float jl = 1.0 - smoothstep(0.004, 0.010 + fw, min(jq.x, jq.y) + 0.004 * (sml - 0.5));
  float ck = abs(fbm2f(p * 0.62 + 71.0) - 0.5) / (0.62 + fw * 30.0);
  float crack = (1.0 - smoothstep(0.0016, 0.0042 + fw * 0.6, ck)) * smoothstep(0.45, 0.62, n2f(p * 0.31 + 3.0));
  crack *= smoothstep(0.40, 0.72, max(-p.x, 22.0 - p.y) * 0.4);
  float dk = max(jl, crack);
  alb *= 1.0 - 0.72 * dk;
  vec3 T = vec3(1,0,0), B = vec3(0,0,1);
  // u1 is swizzled (u=z, v=x)
  vec2 nw = mix(nm.yx, vec2(0.829 * nm.x + 0.559 * nm.y, -0.559 * nm.x + 0.829 * nm.y), bm * 0.75);
  float gx = n2(gp + vec2(0.7, 0.0)).g - g1, gz = n2(gp + vec2(0.0, 0.7)).g - g1;
  Nn = normalize(N + T * (nw.x * 2.1 + nf.y * 0.8 - gx * 0.45 * vis * gd) + B * (nw.y * 2.1 + nf.x * 0.8 - gz * 0.45 * vis * gd));
  rough = clamp(ro * 0.95 + 0.12, 0.35, 1.0);

  // rain water pools in the sagging part of the slab, never inside the photograph
  float away = max(1.0 - smoothstep(-3.4, -0.8, p.x), max(1.0 - smoothstep(18.5, 21.5, p.y), smoothstep(29.5, 32.0, p.y)));
  float sag = fbm2f(p * 0.19 + 14.0) + 0.09 * (sml - 0.5);
  float pool = smoothstep(0.575, 0.600, sag) * away * smoothstep(0.25, 0.9, edge);
  float damp = smoothstep(0.52, 0.585, sag) * away;
  alb *= mix(1.0, 0.52, damp); rough = mix(rough, 0.42, damp * 0.8); wet = damp * 0.25;
  if (pool > 0.0) {
    vec2 rp = p * 3.1 + uTime * vec2(0.05, 0.03);
    vec2 rip = vec2(n2(rp).r - 0.5, n2(rp + 19.0).r - 0.5) * 0.010;
    Nn = normalize(mix(Nn, normalize(vec3(rip.x, 1.0, rip.y)), pool));
    alb *= mix(1.0, 0.5, pool); rough = mix(rough, 0.045, pool); f0 = mix(f0, 0.022, pool); wet = max(wet, pool);
  }
  ao = 1.0 - 0.30 * exp(-max(1.80 - p.x, 0.0) * 26.0) * step(p.x, 1.85);
  // fine scratches left by dragged rubble
  { float s1 = n2f(vec2(dot(p, vec2(0.83, 0.56)) * 3.0, dot(p, vec2(-0.56, 0.83)) * 95.0)), s2 = n2f(vec2(dot(p, vec2(0.31, -0.95)) * 2.4, dot(p, vec2(0.95, 0.31)) * 120.0));
    alb *= 1.0 + 0.30 * (smoothstep(0.80, 0.92, s1) + smoothstep(0.84, 0.94, s2)) * smoothstep(0.42, 0.62, med); }
#elif defined(SIMPLE)
  alb = vCol; rough = max(vMask.x, 0.03); f0 = vMask.y; ao = vMask.z;
  vec3 q = vP * 1.0;
  float a = fbm2f(q.xy * 9.0 + q.z * 5.0), b = fbm2f(q.zy * 23.0 + q.x * 7.0);
  alb *= 0.72 + 0.5 * a;
  #ifdef CLOTH
  // canvas: twill, worn seams, and reflective tape that throws light back at its source
  float tape = vMask.w; float tw = sin((q.x + q.y * 1.7 + q.z) * 900.0) * clamp(1.0 - fwidth(q.y) * 500.0, 0.0, 1.0);
  alb *= 1.0 + 0.10 * tw * (1.0 - tape); alb = mix(alb, vCol * (0.92 + 0.1 * b), tape);
  float rust = 0.0;
  #else
  float rust = smoothstep(0.56, 0.68, a * 0.6 + b * 0.4) * vMask.w;
  #endif
  alb = mix(alb, vec3(0.135, 0.062, 0.032) * (0.6 + 0.9 * b), rust);
  rough = mix(rough, 0.9, rust); f0 = mix(f0, 0.04, rust);
  Nn = normalize(N + (vec3(a, b, fract(a + b)) - 0.5) * 0.10);
#else
  vec3 d1, m1, d2, m2; float r1, r2;
  float grit = n2f(vP.xz * 170.0 + vP.y * 91.0);
  #ifdef WALLISH
    tri(tWallD, tWallN, vP, N, 1.0 / 2.9, d1, m1, r1);
    d1 = mix(vec3(lum(d1)), d1, 0.35) * 1.55;
  #else
    tri(tFloorD, tFloorN, vP, N, 1.0 / 1.25, d1, m1, r1);
    d1 = mix(vec3(lum(d1)), d1, 0.22);
  #endif
  tri(tBrokenD, tBrokenN, vP, N, 1.0 / 0.62, d2, m2, r2);
  d2 = mix(vec3(lum(d2)), d2, 0.30) * vec3(1.0, 0.965, 0.89);
  float frac_ = clamp(vMask.x, 0.0, 1.0), crk = vMask.y, dust = vMask.w;
  float m = fbm2f(vP.xz * 1.9 + vP.y * 2.3), s = fbm2f(vP.zy * 7.0 + vP.x * 5.0);
  frac_ = smoothstep(0.25, 0.65, frac_ + (s - 0.5) * 0.35);
  vec3 skin = d1 / 0.128 * vec3(0.182, 0.176, 0.161) * (0.62 + 0.72 * m);
  // weathered top: lichen-grey bloom and soot
  skin = mix(skin, vec3(0.285, 0.279, 0.258), smoothstep(0.50, 0.72, s * 0.6 + m * 0.4) * 0.45 * smoothstep(0.2, 0.8, N.y));
  skin *= 1.0 - 0.34 * smoothstep(0.56, 0.74, fbm2f(vP.zx * 3.3 + 17.0));
  vec3 brk = d2 / 0.235 * vec3(0.212, 0.205, 0.186) * (0.72 + 0.5 * s);
  alb = mix(skin, brk, frac_);
  alb *= 0.80 + 0.42 * grit;
  alb = mix(alb, vec3(0.088, 0.081, 0.068), dust * (0.4 + 0.5 * s));
  alb *= 1.0 - 0.85 * crk;
  #ifdef ROCK
    alb *= 0.95 + 0.75 * vSeed;
    alb = mix(alb, vec3(lum(alb)) * vec3(1.06, 1.0, 0.9), 0.5);
  #endif
  #ifdef WALLISH
    // rain streaks and formwork lines on the tall faces of the wing
    if (abs(N.y) < 0.5) {
      vec2 q = vec2(vW.x + vW.z, vW.y);
      float run = n2f(vec2(q.x * 2.1, q.y * 0.06)) * 0.6 + n2f(vec2(q.x * 8.0, q.y * 0.12)) * 0.4;
      alb *= 0.55 + 0.8 * run;
      float fy = abs(fract(q.y / 1.5 + 0.28) - 0.5) * 1.5, fx = abs(fract(q.x / 2.7) - 0.5) * 2.7; float w = fwidth(q.y) + fwidth(q.x);
      alb *= 1.0 - 0.38 * max(smoothstep(0.735, 0.746, fy), smoothstep(1.338, 1.346, fx)) * clamp(1.4 - w * 14.0, 0.0, 1.0);
    }
  #endif
  Nn = normalize(N + mix(m1 * 1.3, m2 * 1.35, frac_) * 1.5);
  rough = clamp(mix(r1, r2, frac_) + 0.1, 0.4, 1.0);
  ao = vMask.z;
#endif

  vec3 amb = outdoorAmbient(vW, Nn);
  // the slab itself hides the pale sky from its own flanks
  vec3 col = alb * amb * ao * 2.8;
  #ifdef ROOMPROP
  {
    float I = vTube.w * flick(uTime, fract(vTube.x * 3.17), 0.0);
    vec3 cR = vec3(0.855, 1.0, 0.875) * 7.4 * I; vec3 e = vec3(0.0);
    for (int i = 0; i < 4; i++) {
      vec3 dl = vTube.xyz + vec3((float(i) - 1.5) * 0.3, 0.0, 0.0) - vW; float r2 = dot(dl, dl); vec3 L = dl / sqrt(r2);
      e += brdf(Nn, V, L, alb, rough, f0) * PI * 0.3 * sqrt(max(0.0, 1.0 - L.x * L.x)) / max(r2, 0.02);
    }
    col = cR * (e + alb * (0.30 + 0.10 * Nn.y)) * ao;
  }
  #elif defined(DYNPROP)
  if (vF.w > -0.5) col = dynLight(vW, Nn, V, alb, rough, f0, vL0, vL1, vF, 0.0) * ao + alb * 0.0012 * (1.0 - uBlackout);
  else col += lampLight(vW, Nn, V, alb, rough, f0) * mix(1.0, ao, 0.6);
  #else
  col += lampLight(vW, Nn, V, alb, rough, f0) * mix(1.0, ao, 0.6);
  #endif
  #ifdef CLOTH
  // people stay readable: wider ambient, and the bounce of their own torch on hands and sleeves
  if (vF.w > -0.5) col += alb * vF.x * 1.5 * max(vL0.w, 0.35) * (vF.w > 99.5 ? vec3(0.90, 1.0, 0.86) * 4.2 * max(uPower, 0.5) : vec3(0.855, 1.0, 0.875) * 6.0) * (0.7 + 0.3 * Nn.y) * ao;
  #ifdef NOFLASH
  col += alb * vec3(1.0, 0.95, 0.86) * uFlash * 0.10 * ao;
  #endif
  #endif
  #if defined(WARM)
  col += alb * outdoorAmbient(vW, Nn) * 2.8;
  #else
  col += cabLight(vW, Nn, V, alb, rough, f0) * ao;
  #endif
  #ifndef NOFLASH
  col += flashlight(vW, Nn, V, alb, rough, f0) * ao;
  #endif
  #ifdef CLOTH
  { vec3 dl = uFlashPos - vW; float r2 = dot(dl, dl); col += vec3(0.9, 1.0, 0.92) * tape * uFlash * flashCone(normalize(dl)) * 3.0 / (r2 + 0.6); col += alb * pow(1.0 - max(dot(Nn, V), 0.0), 3.0) * lum(col) * 0.8; }
  #endif
  #ifdef SIMPLE
  if (vMask.x < 0.0) col = vCol * -vMask.x; // self-lit parts
  #endif
#ifndef SIMPLE
  if (wet > 0.01)
#endif
  {
    vec3 R = reflect(-V, Nn);
    float fr = fres(f0, max(dot(Nn, V), 0.0)) ;
    #ifdef SIMPLE
      float k = (1.0 - rough) * ao;
    #else
      float k = wet;
    #endif
    if (R.y < 0.02 && N.y > 0.5) R.y = 0.02;
    col += facadeMirror(vW, normalize(R), rough * rough) * fr * k * 1.35;
  }
  if (uDay > 0.0) { // the other side of the last door
    vec3 sun = normalize(vec3(-0.45, 0.72, 0.35)); col = alb * uDay * (mix(vec3(0.42, 0.62, 0.30), vec3(0.62, 0.82, 1.15), 0.5 + 0.5 * Nn.y) * ao + vec3(1.25, 1.16, 0.98) * 1.5 * max(dot(Nn, sun), 0.0)); }
  col += uEmissive * alb;
  outColor = vec4(col, 1.0);
}`;
