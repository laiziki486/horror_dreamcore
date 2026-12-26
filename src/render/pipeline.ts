import * as THREE from 'three';
import { GLSL_ATMOS, GLSL_CONST, GLSL_NOISE } from './common.glsl';

const VERT = /* glsl */ `out vec2 vUv; void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const DEPTH_FN = /* glsl */ `
uniform highp sampler2D tDepth; uniform vec2 uNF; uniform mat4 uInvProj, uInvView; uniform vec3 uEye;
float lin(float d){ return uNF.x * uNF.y / (uNF.y - d * (uNF.y - uNF.x)); }
vec3 viewPos(vec2 uv, float d){ vec4 p = uInvProj * vec4(vec3(uv, d) * 2.0 - 1.0, 1.0); return p.xyz / p.w; }
// half-res passes must read depth at exact texel centres, otherwise grazing planes show moire
vec2 snap(vec2 uv){ vec2 s = vec2(textureSize(tDepth, 0)); return (floor(uv * s) + 0.5) / s; }
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;

/* scalable ambient obscurance */
const AO = /* glsl */ `
precision highp float; in vec2 vUv; out vec4 o;
uniform vec2 uRes; uniform float uProjScale;
${DEPTH_FN}
vec3 vp(vec2 uv){ uv = snap(uv); return viewPos(uv, textureLod(tDepth, uv, 0.0).r); }
void main(){
  float d = textureLod(tDepth, snap(vUv), 0.0).r;
  float z = lin(d);
  if (z > 70.0) { o = vec4(1.0); return; }
  vec2 px = 1.0 / uRes;
  vec3 P = viewPos(snap(vUv), d);
  vec3 r = vp(vUv + vec2(px.x, 0.0)) - P, l = P - vp(vUv - vec2(px.x, 0.0)), u = vp(vUv + vec2(0.0, px.y)) - P, b = P - vp(vUv - vec2(0.0, px.y));
  vec3 dx = abs(r.z) < abs(l.z) ? r : l, dy = abs(u.z) < abs(b.z) ? u : b;
  vec3 N = normalize(cross(dx, dy));
  float R = mix(0.16, 0.55, clamp(z / 6.0, 0.0, 1.0));
  float sr = min(R * uProjScale / z, 90.0);
  if (sr < 1.0) { o = vec4(1.0); return; }
  float phi = ign(gl_FragCoord.xy) * 6.2831853, sum = 0.0;
  const int NS = 11;
  for (int i = 0; i < NS; i++) {
    float a = (float(i) + 0.5) / float(NS), an = a * 6.2831853 * 3.0 + phi;
    vec2 uv = vUv + vec2(cos(an), sin(an)) * a * sr * px;
    vec3 v = vp(uv) - P;
    float vv = dot(v, v), vn = dot(v, N) - 0.002 - z * 0.0009;
    float f = max(R * R - vv, 0.0);
    sum += f * f * f * max(vn / (0.0004 + vv), 0.0);
  }
  float R2 = R * R, R6 = R2 * R2 * R2;
  float A = max(0.0, 1.0 - sum * R * 4.2 / (R6 * float(NS)));
  o = vec4(mix(A, 1.0, smoothstep(40.0, 70.0, z)));
}`;

const AO_BLUR = /* glsl */ `
precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D tAO; uniform vec2 uPx;
${DEPTH_FN}
void main(){
  float z0 = lin(textureLod(tDepth, vUv, 0.0).r), s = 0.0, w = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    vec2 uv = vUv + vec2(x, y) * uPx; float z = lin(textureLod(tDepth, uv, 0.0).r);
    float k = exp(-abs(z - z0) / (0.02 * z0 + 0.01)) * exp(-float(x * x + y * y) * 0.16);
    s += texture(tAO, uv).r * k; w += k;
  }
  o = vec4(s / w);
}`;

/* ray marched, vertically stratified fog with facade glow and lamp halo */
const FOG = /* glsl */ `
precision highp float; in vec2 vUv; out vec4 o;
uniform float uTime, uClear; uniform vec4 uBeam; uniform int uSteps; uniform vec3 uLampPos, uLampDir, uLampCol, uCabPos, uCabCol; uniform float uFlash; uniform vec3 uFlashDir;
${GLSL_CONST}
${GLSL_ATMOS}
${GLSL_NOISE}
${DEPTH_FN}
float bank(vec3 p){
  vec2 w = vec2(uTime * 0.35, uTime * 0.12);
  float a = n2((p.xz + w) * 0.031 + p.y * 0.017).r, b = n2((vec2(p.x, p.y * 1.7) - w.yx * 1.6) * 0.047 + p.z * 0.03).g;
  float c = n2((p.zy + w) * 0.12 + p.x * 0.07).b;
  return a * 0.45 + b * 0.38 + c * 0.17;
}
void main(){
  vec2 suv = snap(vUv); float d = textureLod(tDepth, suv, 0.0).r;
  vec3 V = viewPos(suv, min(d, 0.99999)); vec3 dir = normalize((uInvView * vec4(normalize(V), 0.0)).xyz);
  float tm = d >= 0.999999 ? 340.0 : min(length(viewPos(suv, d)), 340.0);
  float j = ign(gl_FragCoord.xy);
  vec3 S = vec3(0.0); float T = 1.0, t0 = 0.0; int N = uSteps;
  for (int i = 0; i < N; i++) {
    float f = (float(i) + 1.0) / float(N); float t1 = tm * f * (0.35 + 0.65 * f);
    float dt = t1 - t0, t = t0 + dt * mix(0.25, 0.75, j);
    vec3 p = uEye + dir * t;
    float inside = step(p.z, 0.0) * step(BLD_Z, p.z) * step(p.y, ROOF_Y) * step(LIT_BOTTOM - 1.0, p.y);
    float sg = uClear * fogDensity(p.y) * (0.62 + 0.76 * bank(p)) * mix(1.0, 0.12, inside);
    // thin clear pocket around the platform keeps the foreground crisp
    vec3 L = skyRad(p.y);
    float df = abs(p.z);
    L += WINDOW_TINT * facadeFill(p.y, df) * 0.0105 * exp(-df * 0.012) * step(0.0, p.z);
    L = mix(L, vec3(0.020, 0.026, 0.021) * (1.0 - clamp(uBlackout, 0.0, 1.0) * 0.98), inside);
    if (uFlash > 0.01) { float c = max(dot(dir, uFlashDir), 0.0); L += vec3(1.0, 0.95, 0.85) * uFlash * pow(c, 70.0) * 0.30 / (1.0 + t * t * 0.30); }
    float a = 1.0 - exp(-sg * dt);
    S += T * a * L; T *= 1.0 - a; t0 = t1;
  }
  // analytic airlight of the lamp
  { vec3 q = uLampPos - uEye; float tc = dot(q, dir); float h = sqrt(max(dot(q, q) - tc * tc, 0.0004)); float te = min(tm, 60.0);
    float I = (atan((te - tc) / h) + atan(tc / h)) / h;
    vec3 pc = uEye + dir * clamp(tc, 0.0, te); float c = dot(normalize(pc - uLampPos + uLampDir * 0.02), uLampDir);
    S += uLampCol * I * FOG_SIGMA * 0.0065 * (0.10 + 0.9 * smoothstep(0.1, 0.8, c)) * exp(-max(tc, 0.0) * FOG_SIGMA); }
  // the pillar of green light over the crate, an upright line seen through the fog
  if (uBeam.w > 0.0) { vec2 a = uEye.xz - uBeam.xz; float hl = max(length(dir.xz), 1e-4); vec2 e = dir.xz / hl; float tc = -dot(a, e);
    if (tc > 0.0 && tc / hl < tm) { float h = length(a + e * tc), y = uEye.y + dir.y * tc / hl - uBeam.y; S += vec3(0.10, 1.0, 0.27) * uBeam.w * (exp(-h * h * 30.0) * 0.8 + exp(-h * h * 260.0)) * smoothstep(0.0, 0.12, y) * exp(-max(y, 0.0) * 0.42) * exp(-tc * FOG_SIGMA * 0.7); } }
  if (uCabCol.x > 0.0) { vec3 q = uCabPos - uEye; float tc = dot(q, dir); float h = sqrt(max(dot(q, q) - tc * tc, 0.35)); float te = min(tm, 160.0);
    float I = (atan((te - tc) / h) + atan(tc / h)) / h; S += uCabCol * I * FOG_SIGMA * mix(0.035, 0.42, smoothstep(2.0, 9.0, length(q))) * exp(-max(tc, 0.0) * FOG_SIGMA * 0.55); }
  o = vec4(S, T);
}`;

const COMP = /* glsl */ `
precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D tScene, tAO, tFog; uniform vec2 uHalfPx; uniform float uAO, uDream;
${DEPTH_FN}
void main(){
  vec3 c = textureLod(tScene, vUv, 0.0).rgb;
  float d = textureLod(tDepth, vUv, 0.0).r, z = lin(d);
  vec4 F = vec4(0.0); float A = 0.0, w = 0.0;
  for (int y = -2; y <= 1; y++) for (int x = -2; x <= 1; x++) {
    vec2 uv = (floor(vUv / uHalfPx + 0.5) + vec2(x, y) + 0.5) * uHalfPx;
    float zz = lin(textureLod(tDepth, uv, 0.0).r);
    float k = 1.0 / (0.02 + abs(zz - z) / (z * 0.06 + 0.02));
    F += textureLod(tFog, uv, 0.0) * k; w += k;
  }
  F /= w; w = 0.0; F = mix(F, vec4(0.0, 0.0, 0.0, 1.0), uDream);
  for (int y = 0; y <= 1; y++) for (int x = 0; x <= 1; x++) {
    vec2 b = vUv / uHalfPx - 0.5, fb = fract(b); vec2 uv = (floor(b) + vec2(x, y) + 0.5) * uHalfPx;
    float zz = lin(textureLod(tDepth, uv, 0.0).r);
    float k = (x == 0 ? 1.0 - fb.x : fb.x) * (y == 0 ? 1.0 - fb.y : fb.y) / (0.02 + abs(zz - z) / (z * 0.04 + 0.01)) + 1e-5;
    A += textureLod(tAO, uv, 0.0).r * k; w += k;
  }
  A /= w; A = mix(1.0, A, uAO * (1.0 - smoothstep(0.6, 2.0, max(c.g, c.r))));
  o = vec4(c * A * F.a + F.rgb, 1.0);
}`;

const DOWN = /* glsl */ `
precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D tSrc; uniform vec2 uPx; uniform float uFirst;
vec3 s(vec2 k){ return min(textureLod(tSrc, vUv + k * uPx, 0.0).rgb, vec3(40.0)); }
float kw(vec3 c){ return uFirst > 0.5 ? 1.0 / (1.0 + max(c.r, max(c.g, c.b)) * 0.35) : 1.0; }
void main(){
  vec3 a = s(vec2(-2,2)), b = s(vec2(0,2)), c = s(vec2(2,2)), d = s(vec2(-2,0)), e = s(vec2(0)), f = s(vec2(2,0)), g = s(vec2(-2,-2)), h = s(vec2(0,-2)), i = s(vec2(2,-2));
  vec3 j = s(vec2(-1,1)), k = s(vec2(1,1)), l = s(vec2(-1,-1)), m = s(vec2(1,-1));
  vec3 q0 = (j + k + l + m) * 0.25, q1 = (a + b + d + e) * 0.25, q2 = (b + c + e + f) * 0.25, q3 = (d + e + g + h) * 0.25, q4 = (e + f + h + i) * 0.25;
  float w0 = 0.5 * kw(q0), w1 = 0.125 * kw(q1), w2 = 0.125 * kw(q2), w3 = 0.125 * kw(q3), w4 = 0.125 * kw(q4);
  o = vec4((q0 * w0 + q1 * w1 + q2 * w2 + q3 * w3 + q4 * w4) / (w0 + w1 + w2 + w3 + w4), 1.0);
}`;
const UP = /* glsl */ `
precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D tSrc, tBase; uniform vec2 uPx; uniform float uMix;
vec3 s(vec2 k){ return textureLod(tSrc, vUv + k * uPx, 0.0).rgb; }
void main(){
  vec3 c = s(vec2(0)) * 4.0 + (s(vec2(1,0)) + s(vec2(-1,0)) + s(vec2(0,1)) + s(vec2(0,-1))) * 2.0 + s(vec2(1,1)) + s(vec2(-1,1)) + s(vec2(1,-1)) + s(vec2(-1,-1));
  o = vec4(mix(textureLod(tBase, vUv, 0.0).rgb, c / 16.0, uMix), 1.0);
}`;

const FINAL = /* glsl */ `
precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D tHdr, tBloom; uniform float uTime, uExposure, uFade, uGrain, uAspect, uFear, uHurt, uWhite, uDream; uniform vec2 uPx;
float h13(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 film(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main(){
  vec2 q = vUv - 0.5; float r2 = dot(q, q);
  vec2 ca = q * r2 * (0.0035 + 0.022 * uFear + 0.05 * uHurt);
  vec3 c = vec3(textureLod(tHdr, vUv - ca, 0.0).r, textureLod(tHdr, vUv, 0.0).g, textureLod(tHdr, vUv + ca, 0.0).b);
  // very mild unsharp: undoes the MSAA resolve softness like in-camera sharpening
  vec3 nb = (textureLod(tHdr, vUv + vec2(uPx.x, 0.0), 0.0).rgb + textureLod(tHdr, vUv - vec2(uPx.x, 0.0), 0.0).rgb + textureLod(tHdr, vUv + vec2(0.0, uPx.y), 0.0).rgb + textureLod(tHdr, vUv - vec2(0.0, uPx.y), 0.0).rgb) * 0.25;
  c = max(c + clamp((c - nb) * 0.28, -0.25 * c, 0.25 * c), 0.0);
  c = mix(c, textureLod(tBloom, vUv, 0.0).rgb, 0.085);
  // lens falloff measured on the slab of the reference
  vec2 vq = q * vec2(min(uAspect, 1.35), 1.0);
  c *= mix(1.0, mix(0.60, 0.93, uDream), smoothstep(0.12, 0.95, dot(vq, vq) * 1.75));
  vec3 raw = c;
  c = film(c * uExposure * (1.0 - 0.35 * uFear * smoothstep(0.05, 0.5, r2)));
  // grade: green-cyan shadows, slightly drained highlights
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, 0.94);
  c += vec3(-0.0003, 0.0004, 0.0001) * (1.0 - smoothstep(0.0, 0.2, l));
  c = mix(c, vec3(l) * vec3(1.12, 0.42, 0.36), uHurt * smoothstep(0.0, 0.42, r2 + 0.12 * uHurt));
  c = max(c, 0.0);
  // past the last door nothing is graded: colours arrive exactly as saturated as they were painted
  c = mix(c, 1.0 - exp(-raw * 1.02 - raw * raw * 0.55), uDream);
  vec3 s = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  // luminance dependent photographic grain
  vec2 gp = floor(vUv / uPx / uGrain);
  float t = floor(uTime * 24.0);
  float g = h13(vec3(gp, t)) + h13(vec3(gp + 91.7, t)) - 1.0, g2 = h13(vec3(gp + 13.1, t + 7.0)) - 0.5;
  float ls = dot(s, vec3(0.333));
  s += (1.0 - 0.8 * uDream) * (g * vec3(1.0) + g2 * vec3(0.35, -0.1, 0.3)) * mix(0.013, 0.036, smoothstep(0.02, 0.35, ls)) * (1.0 - 0.75 * smoothstep(0.55, 0.95, ls));
  s += (h13(vec3(gl_FragCoord.xy, t + 3.0)) - 0.5) / 255.0;
  o = vec4(mix(s * uFade, vec3(0.965, 0.955, 0.93), uWhite), 1.0);
}`;

type RT = THREE.WebGLRenderTarget;

export interface Quality { samples: number; fogSteps: number; ao: boolean; scale: number }

export class Pipeline {
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private tri: THREE.Mesh;
  private m: Record<string, THREE.ShaderMaterial> = {};
  private main!: RT; private ao!: RT; private ao2!: RT; private fog!: RT; private comp!: RT;
  private mips: RT[] = []; private ups: RT[] = [];
  width = 1; height = 1;
  exposure = 1; fade = 1; fear = 0; hurt = 0; white = 0; dream = 0;

  constructor(private r: THREE.WebGLRenderer, shared: Record<string, THREE.IUniform>, public q: Quality) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.tri = new THREE.Mesh(g);
    this.tri.frustumCulled = false;
    this.scene.add(this.tri);
    const depthU = { tDepth: { value: null }, uNF: { value: new THREE.Vector2() }, uInvProj: { value: new THREE.Matrix4() }, uInvView: { value: new THREE.Matrix4() }, uEye: { value: new THREE.Vector3() } };
    const mk = (f: string, u: Record<string, THREE.IUniform>) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: f, uniforms: u, depthTest: false, depthWrite: false });
    this.m.ao = mk(AO, { ...depthU, uRes: { value: new THREE.Vector2() }, uProjScale: { value: 1 } });
    this.m.aob = mk(AO_BLUR, { ...depthU, tAO: { value: null }, uPx: { value: new THREE.Vector2() } });
    this.m.fog = mk(FOG, { ...depthU, uSteps: { value: 24 }, uNoise: shared.uNoise, uTime: shared.uTime, uLampPos: shared.uLampPos, uLampDir: shared.uLampDir, uLampCol: shared.uLampCol, uFlash: shared.uFlash, uFlashDir: shared.uFlashDir, uCabPos: shared.uCabPos, uCabCol: shared.uCabCol, uDawn: shared.uDawn, uClear: shared.uClear, uBeam: shared.uBeam, uLitTop: shared.uLitTop, uBlackout: shared.uBlackout });
    this.m.comp = mk(COMP, { ...depthU, tScene: { value: null }, tAO: { value: null }, tFog: { value: null }, uHalfPx: { value: new THREE.Vector2() }, uAO: { value: 1 }, uDream: { value: 0 } });
    this.m.down = mk(DOWN, { tSrc: { value: null }, uPx: { value: new THREE.Vector2() }, uFirst: { value: 0 } });
    this.m.up = mk(UP, { tSrc: { value: null }, tBase: { value: null }, uPx: { value: new THREE.Vector2() }, uMix: { value: 0.6 } });
    this.m.final = mk(FINAL, { tHdr: { value: null }, tBloom: { value: null }, uTime: shared.uTime, uExposure: { value: 1 }, uFade: { value: 1 }, uGrain: { value: 1 }, uAspect: { value: 1 }, uFear: { value: 0 }, uHurt: { value: 0 }, uWhite: { value: 0 }, uDream: { value: 0 }, uPx: { value: new THREE.Vector2() } });
  }

  private rt(w: number, h: number, type: THREE.TextureDataType = THREE.HalfFloatType, extra: THREE.RenderTargetOptions = {}): RT {
    const t = new THREE.WebGLRenderTarget(Math.max(1, w | 0), Math.max(1, h | 0), { type, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, generateMipmaps: false, ...extra });
    t.texture.wrapS = t.texture.wrapT = THREE.ClampToEdgeWrapping;
    return t;
  }

  setSize(w: number, h: number) {
    this.dispose();
    this.width = w; this.height = h;
    const dt = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    dt.minFilter = dt.magFilter = THREE.NearestFilter;
    this.main = this.rt(w, h, THREE.HalfFloatType, { depthBuffer: true, depthTexture: dt, samples: this.q.samples });
    this.comp = this.rt(w, h);
    const hw = Math.ceil(w / 2), hh = Math.ceil(h / 2);
    this.ao = this.rt(hw, hh, THREE.UnsignedByteType); this.ao2 = this.rt(hw, hh, THREE.UnsignedByteType);
    this.fog = this.rt(hw, hh, THREE.HalfFloatType, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    let mw = hw, mh = hh;
    for (let i = 0; i < 7 && mw > 4 && mh > 4; i++) { this.mips.push(this.rt(mw, mh)); this.ups.push(this.rt(mw, mh)); mw = Math.ceil(mw / 2); mh = Math.ceil(mh / 2); }
  }

  dispose() {
    if (!this.main) return;
    this.main.depthTexture?.dispose();
    [this.main, this.comp, this.ao, this.ao2, this.fog, ...this.mips, ...this.ups].forEach((t) => t.dispose());
    this.mips = []; this.ups = [];
  }

  private blit(mat: THREE.ShaderMaterial, target: RT | null) {
    this.tri.material = mat;
    this.r.setRenderTarget(target);
    this.r.render(this.scene, this.cam);
  }

  render(scene: THREE.Scene, cam: THREE.PerspectiveCamera) {
    const r = this.r, { m } = this;
    r.setRenderTarget(this.main);
    r.clear();
    r.render(scene, cam);
    const d = m.fog.uniforms;
    d.tDepth.value = this.main.depthTexture;
    d.uNF.value.set(cam.near, cam.far);
    d.uInvProj.value.copy(cam.projectionMatrixInverse);
    d.uInvView.value.copy(cam.matrixWorld);
    d.uEye.value.setFromMatrixPosition(cam.matrixWorld);
    const hw = this.ao.width, hh = this.ao.height;
    if (this.q.ao) {
      m.ao.uniforms.uRes.value.set(hw, hh);
      m.ao.uniforms.uProjScale.value = (hh * 0.5) / Math.tan((cam.fov * Math.PI) / 360);
      this.blit(m.ao, this.ao);
      m.aob.uniforms.tAO.value = this.ao.texture; m.aob.uniforms.uPx.value.set(1 / hw, 1 / hh);
      this.blit(m.aob, this.ao2);
    }
    m.fog.uniforms.uSteps.value = this.q.fogSteps;
    this.blit(m.fog, this.fog);
    m.comp.uniforms.tScene.value = this.main.texture; m.comp.uniforms.tAO.value = this.ao2.texture; m.comp.uniforms.tFog.value = this.fog.texture;
    m.comp.uniforms.uHalfPx.value.set(1 / hw, 1 / hh); m.comp.uniforms.uAO.value = (this.q.ao ? 0.9 : 0) * (1 - this.dream); m.comp.uniforms.uDream.value = this.dream;
    this.blit(m.comp, this.comp);
    // bloom pyramid
    let src: RT = this.comp;
    this.mips.forEach((t, i) => {
      m.down.uniforms.tSrc.value = src.texture; m.down.uniforms.uPx.value.set(1 / src.width, 1 / src.height); m.down.uniforms.uFirst.value = i === 0 ? 1 : 0;
      this.blit(m.down, t); src = t;
    });
    let up: RT = this.mips[this.mips.length - 1];
    for (let i = this.mips.length - 2; i >= 0; i--) {
      m.up.uniforms.tSrc.value = up.texture; m.up.uniforms.tBase.value = this.mips[i].texture; m.up.uniforms.uPx.value.set(1 / up.width, 1 / up.height); m.up.uniforms.uMix.value = 0.62;
      this.blit(m.up, this.ups[i]); up = this.ups[i];
    }
    const f = m.final.uniforms;
    f.tHdr.value = this.comp.texture; f.tBloom.value = up.texture; f.uExposure.value = this.exposure; f.uFade.value = this.fade; f.uFear.value = this.fear; f.uHurt.value = this.hurt; f.uWhite.value = this.white; f.uDream.value = this.dream;
    f.uPx.value.set(1 / this.width, 1 / this.height); f.uGrain.value = Math.max(1, Math.round(this.height / 1100)); f.uAspect.value = this.width / this.height;
    this.blit(m.final, null);
  }
}

/** one-off depth render of the static platform from the lamp */
export function renderLampShadow(r: THREE.WebGLRenderer, casters: THREE.Object3D, pos: THREE.Vector3, target: THREE.Vector3, size = 4096) {
  const dt = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
  dt.compareFunction = THREE.LessEqualCompare;
  dt.minFilter = dt.magFilter = THREE.LinearFilter;
  const rt = new THREE.WebGLRenderTarget(size, size, { format: THREE.RedFormat, type: THREE.UnsignedByteType, depthTexture: dt, depthBuffer: true, generateMipmaps: false });
  const cam = new THREE.PerspectiveCamera(104, 1, 0.6, 46);
  cam.position.copy(pos); cam.lookAt(target); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const s = new THREE.Scene();
  const parent = casters.parent;
  s.add(casters);
  s.overrideMaterial = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
  r.setRenderTarget(rt); r.clear(); r.render(s, cam); r.setRenderTarget(null);
  s.overrideMaterial.dispose();
  if (parent) parent.add(casters);
  const m = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
  return { texture: dt, matrix: m };
}
