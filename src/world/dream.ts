import * as THREE from 'three';
import { SimpleAccum, type Look } from './sculpt';
import { mulberry } from './noise';

/**
 * The last door.  A white nothing with a door standing in it, and behind the door a lawn that is too flat
 * under a sky that is too blue.  Lawn and sky are one ray function, so the very same picture can be seen
 * through the open door before anybody has set foot in it.
 */
const FIELD = /* glsl */ `
uniform sampler2D tSky; uniform float uGround, uTime2;
float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
vec3 heaven(vec3 d){
  float el = degrees(asin(clamp(d.y, -1.0, 1.0)));
  vec2 uv = vec2(atan(d.x, -d.z) / 6.2831853 + 0.12, clamp((90.0 - max(el, 0.35)) / 91.4, 0.002, 0.995));
  vec3 c = textureLod(tSky, uv, 0.0).rgb; float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(l), c, 1.22), 0.0) * 1.42;
  return mix(c, vec3(0.62, 0.86, 1.12), 0.55 * exp(-max(el, 0.0) * 0.16)); // spotless horizon
}
// natural sunlit meadow: layered olive, clover, fresh green, and occasional warm dry wisps, with drifting cloud shadows
vec3 lawn(vec2 p, float t){
  float px = max(t * 0.0016, 0.0006);
  float macro = vn(p * 0.055 + 3.1) * 0.55 + vn(p * 0.14 + 17.3) * 0.45;
  float mid = vn(p * 0.52 + 9.0) * 0.55 + vn(p * 1.9 + 21.4) * 0.45;
  float clump = vn(p * 4.7 + 2.3) * 0.6 + vn(p * 11.3 + 5.7) * 0.4;
  float fine = mix(0.5, vn(p * 42.0 + vec2(3.0, 11.0)), clamp(1.2 - px * 55.0, 0.0, 1.0));
  float tip = mix(0.5, vn(p * vec2(128.0, 108.0)), clamp(1.2 - px * 160.0, 0.0, 1.0));
  // soil / shadow floor beneath the canopy
  vec3 moss = vec3(0.058, 0.165, 0.032);
  vec3 fresh = vec3(0.115, 0.345, 0.048);
  vec3 sunlit = vec3(0.245, 0.455, 0.068);
  vec3 straw = vec3(0.320, 0.340, 0.095);
  vec3 c = mix(moss, fresh, smoothstep(0.18, 0.82, mid * 0.6 + clump * 0.4));
  c = mix(c, sunlit, smoothstep(0.42, 0.88, macro * 0.55 + mid * 0.45) * (0.45 + 0.55 * fine));
  // dry golden meadow flecks
  float dry = smoothstep(0.66, 0.90, vn(p * 0.31 + 41.0) * 0.65 + clump * 0.35);
  c = mix(c, straw, dry * 0.36);
  // subtle dark soil depth between tufts
  c *= mix(0.68, 1.18, 0.35 + 0.4 * fine + 0.35 * tip);
  // travelling wind sheen waves
  vec2 wp = p * vec2(0.18, 0.12) + vec2(uTime2 * 0.42, uTime2 * 0.18);
  float gust = smoothstep(0.35, 0.85, vn(wp) * 0.65 + vn(wp * 2.3 + 11.0) * 0.35);
  c *= 0.92 + 0.18 * gust;
  // distant flower specks baked into mid-ground meadow so they don't pop at grass boundary
  float fl = smoothstep(0.955, 0.992, vn(p * 3.7 + 19.0)) * smoothstep(4.0, 12.0, t) * (1.0 - smoothstep(45.0, 95.0, t));
  float fc = h21(floor(p * 3.7));
  c = mix(c, fc > 0.4 ? vec3(0.86, 0.85, 0.78) : vec3(0.90, 0.74, 0.18), fl * 0.45);
  // wandering cloud shadows
  float sh = smoothstep(0.50, 0.76, vn(p * 0.010 + vec2(uTime2 * 0.008, 4.0)) * 0.7 + vn(p * 0.032 + 7.0) * 0.3);
  c *= mix(1.0, 0.68, sh);
  return c;
}
vec3 field(vec3 ro, vec3 rd){
  if (rd.y > -0.0012) return heaven(rd);
  float t = (uGround - ro.y) / rd.y; vec3 g = lawn(ro.xz + rd.xz * t, t);
  return mix(g, vec3(0.62, 0.86, 1.12), 0.94 * (1.0 - exp(-t * 0.0036)));
}`;

const VS = /* glsl */ `out vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const FS = /* glsl */ `precision highp float; in vec3 vW; out vec4 o; uniform float uGain; ${FIELD} void main(){ vec3 c = field(cameraPosition, normalize(vW - cameraPosition)); if (uGain > 1.01) { float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); c = max(mix(vec3(l), c, 1.48), 0.0); c *= c * 0.32 + 0.78; } o = vec4(c * uGain, 1.0); }`;
const GV = /* glsl */ `
in vec4 iS; in float aBlade; out vec3 vC; out float vN; uniform vec3 uEye; uniform float uR;
${FIELD}
void main(){
  vec2 cell = mod(iS.xy * uR * 2.0 - uEye.xz + uR, uR * 2.0) - uR + uEye.xz;
  // gentle organic clumping shift per tuft
  vec2 jit = vec2(h21(floor(iS.xy * 113.0) + 1.7), h21(floor(iS.xy * 113.0) + 9.3)) - 0.5;
  vec2 b = cell + jit * 0.14;
  float d = length(b - uEye.xz), k = 1.0 - smoothstep(uR * 0.48, uR * 0.99, d);
  float patchH = 0.72 + 0.68 * vn(b * 0.42 + 7.1) + 0.25 * vn(b * 1.9 + 3.4);
  float dry = smoothstep(0.66, 0.92, vn(b * 0.31 + 41.0) * 0.65 + h21(b + 5.2) * 0.35);
  float an = iS.z * 6.2831853, c = cos(an), s = sin(an);
  // tall varied wild meadow grass (0.14m to 0.42m)
  float bladeSeed = fract(iS.w * 7.31 + aBlade * 1.618);
  float H = (0.14 + 0.21 * iS.w + 0.08 * bladeSeed) * patchH * k;
  vec3 p = position; float y = p.y;
  // rolling diagonal wind waves across the meadow
  vec2 wp = b * vec2(0.18, 0.12) + vec2(uTime2 * 0.42, uTime2 * 0.18);
  float wave = vn(wp) * 0.65 + vn(wp * 2.3 + 11.0) * 0.35;
  float gust = (wave - 0.32) * 0.95 + sin(uTime2 * 1.7 + b.x * 0.6 + b.y * 0.4 + bladeSeed * 4.0) * 0.12;
  float droop = 0.22 + 0.46 * bladeSeed;
  float bend = droop * y * y;
  float wid = mix(1.0, 1.38, bladeSeed);
  vec3 q = vec3(p.x * wid, y * H, p.z + bend * H);
  q.xz = mat2(c, -s, s, c) * q.xz;
  // push along wind direction after tuft rotation so grass bends cohesively in gusts
  vec2 wdir = normalize(vec2(0.88, 0.47));
  q.xz += wdir * gust * H * y * y * 0.55;
  q.y -= (gust * gust * 0.06 + droop * 0.14) * H * y * y;
  vec3 w = vec3(b.x + q.x, uGround + q.y - 0.008, b.y + q.z);
  // base AO -> fresh sunlit mid-blade -> warm translucent tip
  vec3 groundCol = lawn(b, d);
  vec3 tipCol = mix(vec3(0.28, 0.56, 0.085), vec3(0.42, 0.40, 0.12), dry * 0.72 + step(0.82, bladeSeed) * 0.35);
  vec3 baseCol = groundCol * vec3(0.32, 0.38, 0.26);
  vec3 col = mix(baseCol, mix(groundCol * 1.28, tipCol, smoothstep(0.25, 0.95, y)), smoothstep(0.0, 0.68, y));
  // directional sunlight & backlit subsurface glow toward sun (-0.45, 0.72, 0.35)
  vec3 sun = normalize(vec3(-0.45, 0.72, 0.35));
  vec3 view = normalize(uEye - w);
  float sss = pow(max(0.0, dot(-view, sun)), 3.0) * y * y;
  col += vec3(0.34, 0.42, 0.08) * sss * 0.65;
  // wind wave highlight
  col *= 0.90 + 0.24 * wave * y;
  vC = mix(lawn(b, max(d, 2.0)), col, k);
  vN = k;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;
const GF = /* glsl */ `precision highp float; in vec3 vC; in float vN; out vec4 o; void main(){ if (vN < 0.02) discard; o = vec4(vC, 1.0); }`;
const GVF = /* glsl */ `
in vec4 iS; in float aBlade; out vec3 vC; out float vN; uniform vec3 uEye; uniform float uRFar;
${FIELD}
void main(){
  vec2 cell = mod(iS.xy * uRFar * 2.0 - uEye.xz + uRFar, uRFar * 2.0) - uRFar + uEye.xz;
  vec2 jit = vec2(h21(floor(iS.xy * 73.0) + 4.1), h21(floor(iS.xy * 73.0) + 7.9)) - 0.5;
  vec2 b = cell + jit * 0.55;
  float d = length(b - uEye.xz);
  // seamlessly pick up where the near ring starts to fade (18m..31m) and extend out to 115m
  float kIn = smoothstep(18.0, 31.0, d);
  float kOut = 1.0 - smoothstep(uRFar * 0.55, uRFar * 0.99, d);
  float k = kIn * kOut;
  float patchH = 0.78 + 0.72 * vn(b * 0.34 + 7.1) + 0.24 * vn(b * 1.4 + 3.4);
  float dry = smoothstep(0.64, 0.90, vn(b * 0.31 + 41.0) * 0.65 + h21(b + 5.2) * 0.35);
  float an = iS.z * 6.2831853, c = cos(an), s = sin(an);
  float bladeSeed = fract(iS.w * 7.31 + aBlade * 1.618);
  float H = (0.22 + 0.26 * iS.w + 0.10 * bladeSeed) * patchH * k;
  vec3 p = position; float y = p.y;
  vec2 wp = b * vec2(0.18, 0.12) + vec2(uTime2 * 0.42, uTime2 * 0.18);
  float wave = vn(wp) * 0.65 + vn(wp * 2.3 + 11.0) * 0.35;
  float gust = (wave - 0.32) * 0.9;
  vec3 q = vec3(p.x * 2.8, y * H, p.z + 0.32 * y * y * H);
  q.xz = mat2(c, -s, s, c) * q.xz;
  vec2 wdir = normalize(vec2(0.88, 0.47));
  q.xz += wdir * gust * H * y * y * 0.65;
  vec3 w = vec3(b.x + q.x, uGround + q.y - 0.012, b.y + q.z);
  vec3 groundCol = lawn(b, d);
  vec3 tipCol = mix(vec3(0.28, 0.56, 0.085), vec3(0.42, 0.40, 0.12), dry * 0.72);
  vec3 col = mix(groundCol * 0.68, mix(groundCol * 1.18, tipCol, smoothstep(0.25, 0.95, y)), smoothstep(0.0, 0.7, y));
  col *= 0.90 + 0.22 * wave * y;
  // match horizon fog of field()
  float fog = 0.94 * (1.0 - exp(-d * 0.0036));
  vC = mix(mix(groundCol, col, k), vec3(0.62, 0.86, 1.12), fog);
  vN = k;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;
const FV = /* glsl */ `
in vec4 iS; out vec3 vC; out float vN; uniform vec3 uEye; uniform float uRFl;
${FIELD}
void main(){
  vec2 b = mod(iS.xy * uRFl * 2.0 - uEye.xz + uRFl, uRFl * 2.0) - uRFl + uEye.xz;
  float d = length(b - uEye.xz), k = 1.0 - smoothstep(uRFl * 0.55, uRFl * 0.98, d);
  vec2 wp = b * vec2(0.18, 0.12) + vec2(uTime2 * 0.42, uTime2 * 0.18);
  float gust = (vn(wp) * 0.65 + vn(wp * 2.3 + 11.0) * 0.35 - 0.32) * 0.75;
  float H = (0.18 + 0.20 * iS.w) * k;
  vec3 p = position;
  float sway = p.y * p.y;
  vec2 wdir = normalize(vec2(0.88, 0.47));
  vec3 w = vec3(b.x + p.x * k + wdir.x * gust * H * sway * 0.55, uGround + p.y * H, b.y + p.z * k + wdir.y * gust * H * sway * 0.55);
  bool white = iS.z > 0.38;
  vC = p.y < 0.85 ? vec3(0.14, 0.34, 0.06) : (white ? vec3(0.95, 0.94, 0.86) : vec3(0.96, 0.78, 0.18));
  float sh = smoothstep(0.50, 0.76, vn(b * 0.010 + vec2(uTime2 * 0.008, 4.0)) * 0.7 + vn(b * 0.032 + 7.0) * 0.3);
  vC *= mix(1.0, 0.72, sh);
  vN = k;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;

const PAINT: Look = { color: [0.74, 0.76, 0.70], rough: 0.4, f0: 0.05 };
const LEAF: Look = { color: [0.235, 0.36, 0.285], rough: 0.38, f0: 0.05 };
const BRASS: Look = { color: [0.52, 0.38, 0.14], rough: 0.25, f0: 0.55 };
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
export const DOOR_HALF = 0.48, DOOR_TOP = 2.42;

export class Dream {
  group = new THREE.Group();
  private door = new THREE.Group(); private leaf = new THREE.Group(); private portal: THREE.Mesh; private back: THREE.Mesh; private floor: THREE.Mesh; private dome: THREE.Mesh; private grass: THREE.InstancedMesh; private grassFar: THREE.InstancedMesh; private flowers: THREE.InstancedMesh;
  private u: Record<string, THREE.IUniform>; private mats: THREE.ShaderMaterial[] = [];
  open = 0; private balloon: THREE.Mesh;

  constructor(sky: THREE.Texture, loose: () => THREE.ShaderMaterial) {
    sky.wrapS = THREE.RepeatWrapping; sky.wrapT = THREE.ClampToEdgeWrapping; sky.generateMipmaps = false; sky.minFilter = THREE.LinearFilter; sky.needsUpdate = true;
    this.u = { tSky: { value: sky }, uGround: { value: 0 }, uTime2: { value: 0 }, uEye: { value: V(0, 0, 0) }, uR: { value: 32.0 }, uRFar: { value: 115.0 }, uRFl: { value: 64.0 } };
    const mk = (gain: number, side: THREE.Side) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, uniforms: { ...this.u, uGain: { value: gain } }, side });
    const simple = (s: SimpleAccum, p: THREE.Object3D) => { const m = loose(), o = new THREE.Mesh(s.build(), m); o.frustumCulled = false; p.add(o); this.mats.push(m); return o; };
    // frame
    { const s = new SimpleAccum(), h = DOOR_TOP, w = DOOR_HALF; for (const q of [-1, 1]) { s.box(q * w - (q < 0 ? 0.085 : 0), q * w + (q > 0 ? 0.085 : 0), 0, h + 0.085, -0.075, 0.075, PAINT); s.box(q * (w + 0.012) - (q < 0 ? 0.09 : 0), q * (w + 0.012) + (q > 0 ? 0.09 : 0), 0, h + 0.1, 0.06, 0.09, PAINT); } s.box(-w - 0.085, w + 0.085, h, h + 0.085, -0.075, 0.075, PAINT); s.box(-w - 0.1, w + 0.1, h + 0.012, h + 0.1, 0.06, 0.09, PAINT); s.box(-w, w, 0, 0.018, -0.075, 0.075, PAINT); simple(s, this.door); }
    // leaf, hinged on the right hand side, opens towards the visitor
    { const s = new SimpleAccum(), W = DOOR_HALF * 2 - 0.008, h = DOOR_TOP - 0.012; s.box(-W, 0, 0.022, h, -0.022, 0.022, LEAF); for (const f of [1, -1]) for (const [a, b] of [[1.12, h - 0.16], [0.24, 0.9]]) { const z0 = f > 0 ? 0.022 : -0.031, z1 = z0 + 0.009; s.box(-W + 0.13, -0.13, a, a + 0.018, z0, z1, LEAF); s.box(-W + 0.13, -0.13, b - 0.018, b, z0, z1, LEAF); s.box(-W + 0.13, -W + 0.148, a, b, z0, z1, LEAF); s.box(-0.148, -0.13, a, b, z0, z1, LEAF); }
      for (const f of [1, -1]) { s.add(new THREE.SphereGeometry(0.031, 22, 16), BRASS, new THREE.Matrix4().makeTranslation(-W + 0.07, 1.02, f * 0.072)); s.rod(V(-W + 0.07, 1.02, f * 0.02), V(-W + 0.07, 1.02, f * 0.06), 0.011, BRASS, 12); s.add(new THREE.CylinderGeometry(0.027, 0.027, 0.006, 20).rotateX(Math.PI / 2), BRASS, new THREE.Matrix4().makeTranslation(-W + 0.07, 1.02, f * 0.025)); }
      simple(s, this.leaf); this.leaf.position.set(DOOR_HALF - 0.004, 0, 0.045); this.door.add(this.leaf); }
    this.portal = new THREE.Mesh(new THREE.PlaneGeometry(DOOR_HALF * 2, DOOR_TOP - 0.018), mk(1.9, THREE.FrontSide)); this.portal.position.set(0, DOOR_TOP / 2 + 0.009, -0.03); this.portal.frustumCulled = false; this.door.add(this.portal);
    // seen from the lawn the opening is plain white
    this.back = new THREE.Mesh(new THREE.PlaneGeometry(DOOR_HALF * 2, DOOR_TOP - 0.018), new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: 'precision highp float; in vec3 vW; out vec4 o; void main(){ o = vec4(vec3(1.7, 1.68, 1.6), 1.0); }' })); this.back.rotation.y = Math.PI; this.back.position.set(0, DOOR_TOP / 2 + 0.009, -0.034); this.back.frustumCulled = false; this.door.add(this.back);
    this.group.add(this.door);
    { const s = new SimpleAccum(); s.box(-60, 60, -0.02, 0, -60, 60, { color: [0.62, 0.62, 0.60], rough: 0.9 }); this.floor = simple(s, this.group); }
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(320, 48, 32), mk(1, THREE.BackSide)); this.dome.frustumCulled = false; this.group.add(this.dome);
    // lush tufts of 7 curved, tapering multi-segment blades wrapped smoothly around the visitor
    { const pos: number[] = [], blade: number[] = [], ix: number[] = [], BL = 7, SEG = 4;
      for (let b = 0; b < BL; b++) {
        const a = (b / BL) * 6.2832 + Math.sin(b * 2.1) * 0.25, ca = Math.cos(a), sa = Math.sin(a);
        const rad = 0.015 + (b % 3) * 0.018, ox = rad * Math.cos(a * 1.9 + 0.3), oz = rad * Math.sin(a * 1.7 + 0.8);
        const lean = 0.02 + (b % 4) * 0.026, at = pos.length / 3, bs = b / BL;
        for (let i = 0; i <= SEG; i++) {
          const y = i / SEG, w = (0.0085 - (b % 2) * 0.0018) * (1 - y * y * 0.96);
          const off = lean * y * y;
          for (const q of [-1, 1]) {
            pos.push(ox + ca * q * w + sa * off, y, oz + sa * q * w - ca * off);
            blade.push(bs);
          }
          if (i < SEG) { const k = at + i * 2; ix.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
        }
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aBlade', new THREE.Float32BufferAttribute(blade, 1)); g.setIndex(ix);
      const N = 60000, r = mulberry(5), a = new Float32Array(N * 4); for (let i = 0; i < a.length; i++) a[i] = r(); g.setAttribute('iS', new THREE.InstancedBufferAttribute(a, 4));
      this.grass = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: GV, fragmentShader: GF, uniforms: this.u, side: THREE.DoubleSide }), N); this.grass.frustumCulled = false; this.group.add(this.grass); }
    // outer meadow ring (18m..115m, 230m diameter) seamlessly extending grass to the hazy horizon
    { const pos: number[] = [], blade: number[] = [], ix: number[] = [], BL = 3, SEG = 2;
      for (let b = 0; b < BL; b++) {
        const a = (b / BL) * 6.2832, ca = Math.cos(a), sa = Math.sin(a);
        const rad = 0.04, ox = rad * Math.cos(a + 0.5), oz = rad * Math.sin(a + 0.5);
        const at = pos.length / 3, bs = b / BL;
        for (let i = 0; i <= SEG; i++) {
          const y = i / SEG, w = 0.016 * (1 - y * y * 0.9);
          for (const q of [-1, 1]) { pos.push(ox + ca * q * w, y, oz + sa * q * w); blade.push(bs); }
          if (i < SEG) { const k = at + i * 2; ix.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
        }
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aBlade', new THREE.Float32BufferAttribute(blade, 1)); g.setIndex(ix);
      const N = 48000, r = mulberry(37), a = new Float32Array(N * 4); for (let i = 0; i < a.length; i++) a[i] = r(); g.setAttribute('iS', new THREE.InstancedBufferAttribute(a, 4));
      this.grassFar = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: GVF, fragmentShader: GF, uniforms: this.u, side: THREE.DoubleSide }), N); this.grassFar.frustumCulled = false; this.group.add(this.grassFar); }
    // sparse meadow wildflowers (daisies & buttercups)
    { const pos: number[] = [], ix: number[] = [];
      // tiny stem quad
      pos.push(-0.003, 0, 0, 0.003, 0, 0, -0.003, 0.9, 0, 0.003, 0.9, 0);
      ix.push(0, 1, 2, 1, 3, 2);
      // tilted flower head (5 tiny overlapping petals / star disc)
      const cAt = pos.length / 3; pos.push(0, 1.0, 0);
      const P = 6; for (let i = 0; i < P; i++) { const a = (i / P) * Math.PI * 2; pos.push(Math.cos(a) * 0.024, 1.015, Math.sin(a) * 0.024); }
      for (let i = 0; i < P; i++) ix.push(cAt, cAt + 1 + i, cAt + 1 + ((i + 1) % P));
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(ix);
      const N = 3200, r = mulberry(19), a = new Float32Array(N * 4); for (let i = 0; i < a.length; i++) a[i] = r(); g.setAttribute('iS', new THREE.InstancedBufferAttribute(a, 4));
      this.flowers = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: FV, fragmentShader: GF, uniforms: this.u, side: THREE.DoubleSide }), N); this.flowers.frustumCulled = false; this.group.add(this.flowers); }
    { const s = new SimpleAccum(), c: Look = { color: [0.55, 0.02, 0.015], rough: 0.2, f0: 0.05 }; s.add(new THREE.SphereGeometry(0.21, 34, 24).scale(0.92, 1.12, 0.92), c); s.add(new THREE.ConeGeometry(0.022, 0.036, 12), c, new THREE.Matrix4().makeTranslation(0, -0.25, 0)); s.wire([V(0, -0.265, 0), V(0.02, -0.62, 0.01), V(-0.015, -1.0, 0.015), V(0.03, -1.4, 0)], 0.0018, { color: [0.6, 0.6, 0.55], rough: 0.8 }, 30, 4); this.balloon = simple(s, this.group); }
    this.hide();
  }
  setDetail(k: number) { this.grass.count = Math.floor(60000 * k); this.grassFar.count = Math.floor(48000 * k); this.flowers.count = Math.floor(3200 * k); }
  hide() { this.group.visible = false; this.open = 0; this.leaf.rotation.y = 0; }

  /** the white nothing: floor at y, a door at `at` that unfolds out of a line */
  void(at: THREE.Vector3, y: number, grow: number) {
    this.group.visible = true; this.floor.visible = true; this.dome.visible = this.grass.visible = this.grassFar.visible = this.flowers.visible = this.balloon.visible = false; this.back.visible = false; this.portal.visible = this.open > 0;
    this.floor.position.set(at.x, y, at.z); this.door.position.copy(at).setY(y); this.door.visible = grow > 0.001; this.door.scale.set(Math.max(0.002, grow), Math.min(1, 0.4 + grow * 0.6) || 0.002, 1); this.u.uGround.value = y;
  }
  /** through the door */
  field(y: number, t: number, at?: THREE.Vector3) {
    this.group.visible = true; this.floor.visible = false; this.dome.visible = this.grass.visible = this.grassFar.visible = this.flowers.visible = true; this.portal.visible = false; this.back.visible = true; this.door.visible = true; this.door.scale.set(1, 1, 1);
    if (at) this.door.position.copy(at).setY(y); else this.door.position.y = y;
    this.u.uGround.value = y;
    this.balloon.visible = true; const d = this.door.position; this.balloon.position.set(d.x + 2.6 + Math.sin(t * 0.4) * 0.3, y + 1.44 + Math.max(0, t - 4) * 0.42, d.z - 6.5 - t * 0.12);
  }
  update(dt: number, eye: THREE.Vector3) { this.u.uTime2.value += dt; this.u.uEye.value.copy(eye); this.dome.position.copy(eye); this.leaf.rotation.y = -this.open * 1.75; }
  get doorAt() { return this.door.position; }
  knob(out: THREE.Vector3) { return this.leaf.localToWorld(out.set(-DOOR_HALF * 2 + 0.08, 1.02, 0.09)); }
}
