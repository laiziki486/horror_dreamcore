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
// far too even: one green, mown in one direction, with the shadows of the clouds wandering over it
vec3 lawn(vec2 p, float t){
  float px = max(t * 0.0016, 0.0006);
  float a = vn(p * 0.35) * 0.5 + vn(p * 1.7 + 9.0) * 0.3 + vn(p * 7.0) * 0.2, fine = mix(0.5, vn(p * 46.0), clamp(1.2 - px * 60.0, 0.0, 1.0)), tip = mix(0.5, vn(p * vec2(150.0, 95.0)), clamp(1.2 - px * 170.0, 0.0, 1.0));
  vec3 c = mix(vec3(0.085, 0.40, 0.018), vec3(0.165, 0.60, 0.030), 0.35 + 0.5 * (a - 0.5) + 0.42 * (fine - 0.5) + 0.35 * (tip - 0.5));
  float mow = smoothstep(-0.25, 0.25, sin(p.x * 1.25)); c *= mix(0.94, 1.05, mow);
  float sh = smoothstep(0.52, 0.74, vn(p * 0.011 + vec2(uTime2 * 0.006, 4.0)) * 0.7 + vn(p * 0.034 + 7.0) * 0.3); c *= mix(1.0, 0.74, sh);
  return c;
}
vec3 field(vec3 ro, vec3 rd){
  if (rd.y > -0.0012) return heaven(rd);
  float t = (uGround - ro.y) / rd.y; vec3 g = lawn(ro.xz + rd.xz * t, t);
  return mix(g, vec3(0.62, 0.86, 1.12), 0.92 * (1.0 - exp(-t * 0.0034)));
}`;

const VS = /* glsl */ `out vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const FS = /* glsl */ `precision highp float; in vec3 vW; out vec4 o; uniform float uGain; ${FIELD} void main(){ vec3 c = field(cameraPosition, normalize(vW - cameraPosition)); if (uGain > 1.01) { float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); c = max(mix(vec3(l), c, 1.55), 0.0); c *= c * 0.35 + 0.75; } o = vec4(c * uGain, 1.0); }`;
const GV = /* glsl */ `
in vec4 iS; out vec3 vC; out float vN; uniform vec3 uEye; uniform float uR;
${FIELD}
void main(){
  vec2 b = mod(iS.xy * uR * 2.0 - uEye.xz + uR, uR * 2.0) - uR + uEye.xz; float d = length(b - uEye.xz), k = 1.0 - smoothstep(uR * 0.45, uR * 0.98, d);
  float an = iS.z * 6.2831853, c = cos(an), s = sin(an), H = (0.045 + 0.05 * iS.w) * k; vec3 p = position; float y = p.y;
  float gust = vn(b * 0.5 + vec2(uTime2 * 0.7, 0.0)) - 0.4, bend = (0.35 + 0.5 * iS.w + gust * 0.5) * y * y;
  vec3 q = vec3(p.x * (1.0 + 0.4 * iS.w), y * H, p.z + bend * H); q.xz = mat2(c, -s, s, c) * q.xz;
  vec3 w = vec3(b.x + q.x, uGround + q.y - 0.002, b.y + q.z);
  vC = lawn(b, 0.4) * mix(0.42, 1.42, y) * (0.86 + 0.3 * iS.w); vC += vec3(0.10, 0.13, 0.0) * y * y; vC = mix(lawn(b, 3.0), vC, k); vN = k;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;
const GF = /* glsl */ `precision highp float; in vec3 vC; in float vN; out vec4 o; void main(){ if (vN < 0.02) discard; o = vec4(vC, 1.0); }`;

const PAINT: Look = { color: [0.74, 0.76, 0.70], rough: 0.4, f0: 0.05 };
const LEAF: Look = { color: [0.235, 0.36, 0.285], rough: 0.38, f0: 0.05 };
const BRASS: Look = { color: [0.52, 0.38, 0.14], rough: 0.25, f0: 0.55 };
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
export const DOOR_HALF = 0.48, DOOR_TOP = 2.42;

export class Dream {
  group = new THREE.Group();
  private door = new THREE.Group(); private leaf = new THREE.Group(); private portal: THREE.Mesh; private back: THREE.Mesh; private floor: THREE.Mesh; private dome: THREE.Mesh; private grass: THREE.InstancedMesh;
  private u: Record<string, THREE.IUniform>; private mats: THREE.ShaderMaterial[] = [];
  open = 0; private balloon: THREE.Mesh;

  constructor(sky: THREE.Texture, loose: () => THREE.ShaderMaterial) {
    sky.wrapS = THREE.RepeatWrapping; sky.wrapT = THREE.ClampToEdgeWrapping; sky.generateMipmaps = false; sky.minFilter = THREE.LinearFilter; sky.needsUpdate = true;
    this.u = { tSky: { value: sky }, uGround: { value: 0 }, uTime2: { value: 0 }, uEye: { value: V(0, 0, 0) }, uR: { value: 8.5 } };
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
    // tufts of three blades, wrapped around the visitor
    { const pos: number[] = [], ix: number[] = []; for (let b = 0; b < 3; b++) { const a = (b / 3) * 6.283 + 0.4, ca = Math.cos(a), sa = Math.sin(a), ox = 0.016 * Math.cos(a * 2.3), oz = 0.016 * Math.sin(a * 1.7), n = 3, at = pos.length / 3; for (let i = 0; i <= n; i++) { const y = i / n, w = 0.0042 * (1 - y * 0.85); for (const q of [-1, 1]) pos.push(ox + ca * q * w, y, oz + sa * q * w); if (i < n) { const k = at + i * 2; ix.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); } } }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(ix); const N = 60000, r = mulberry(5), a = new Float32Array(N * 4); for (let i = 0; i < a.length; i++) a[i] = r(); g.setAttribute('iS', new THREE.InstancedBufferAttribute(a, 4));
      this.grass = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: GV, fragmentShader: GF, uniforms: this.u, side: THREE.DoubleSide }), N); this.grass.frustumCulled = false; this.group.add(this.grass); }
    { const s = new SimpleAccum(), c: Look = { color: [0.55, 0.02, 0.015], rough: 0.2, f0: 0.05 }; s.add(new THREE.SphereGeometry(0.21, 34, 24).scale(0.92, 1.12, 0.92), c); s.add(new THREE.ConeGeometry(0.022, 0.036, 12), c, new THREE.Matrix4().makeTranslation(0, -0.25, 0)); s.wire([V(0, -0.265, 0), V(0.02, -0.62, 0.01), V(-0.015, -1.0, 0.015), V(0.03, -1.4, 0)], 0.0018, { color: [0.6, 0.6, 0.55], rough: 0.8 }, 30, 4); this.balloon = simple(s, this.group); }
    this.hide();
  }
  setDetail(k: number) { this.grass.count = Math.floor(60000 * k); }
  hide() { this.group.visible = false; this.open = 0; this.leaf.rotation.y = 0; }

  /** the white nothing: floor at y, a door at `at` that unfolds out of a line */
  void(at: THREE.Vector3, y: number, grow: number) {
    this.group.visible = true; this.floor.visible = true; this.dome.visible = this.grass.visible = this.balloon.visible = false; this.back.visible = false; this.portal.visible = this.open > 0;
    this.floor.position.set(at.x, y, at.z); this.door.position.copy(at).setY(y); this.door.visible = grow > 0.001; this.door.scale.set(Math.max(0.002, grow), Math.min(1, 0.4 + grow * 0.6) || 0.002, 1); this.u.uGround.value = y;
  }
  /** through the door */
  field(y: number, t: number) {
    this.group.visible = true; this.floor.visible = false; this.dome.visible = this.grass.visible = true; this.portal.visible = false; this.back.visible = true; this.door.visible = true; this.door.scale.set(1, 1, 1); this.u.uGround.value = y;
    this.balloon.visible = true; const d = this.door.position; this.balloon.position.set(d.x + 2.6 + Math.sin(t * 0.4) * 0.3, y + 1.44 + Math.max(0, t - 4) * 0.42, d.z - 6.5 - t * 0.12);
  }
  update(dt: number, eye: THREE.Vector3) { this.u.uTime2.value += dt; this.u.uEye.value.copy(eye); this.dome.position.copy(eye); this.leaf.rotation.y = -this.open * 1.75; }
  get doorAt() { return this.door.position; }
  knob(out: THREE.Vector3) { return this.leaf.localToWorld(out.set(-DOOR_HALF * 2 + 0.08, 1.02, 0.09)); }
}
