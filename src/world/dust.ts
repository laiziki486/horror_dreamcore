import * as THREE from 'three';

const N = 160;
/** plaster dust shaken out of a door frame: soft grey sprites that slow down in the air */
export class Dust {
  mesh: THREE.Points;
  private p = new Float32Array(N * 3); private v = new Float32Array(N * 3); private a = new Float32Array(N * 2); private life = new Float32Array(N); private next = 0; private live = false;
  constructor() {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(this.p, 3)); g.setAttribute('aA', new THREE.BufferAttribute(this.a, 2));
    this.mesh = new THREE.Points(g, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, transparent: true, depthWrite: false, uniforms: {},
      vertexShader: 'in vec2 aA; out float vA; void main(){ vA = aA.x; vec4 q = viewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * q; gl_PointSize = min(420.0, aA.y * projectionMatrix[1][1] * 520.0 / max(0.1, -q.z)); }',
      fragmentShader: 'precision highp float; in float vA; out vec4 o; void main(){ vec2 q = gl_PointCoord * 2.0 - 1.0; float d = max(0.0, 1.0 - dot(q, q)); o = vec4(vec3(0.74, 0.77, 0.70), d * d * vA); }' }));
    this.mesh.frustumCulled = false; this.mesh.visible = false;
  }
  clear() { this.life.fill(0); this.a.fill(0); this.live = false; this.mesh.visible = false; }
  puff(at: THREE.Vector3, n: number, k: number, dir: number) {
    for (let i = 0; i < n; i++) { const j = this.next++ % N, e = Math.random() * 4; const x = e < 1 ? -0.45 : e < 2 ? 0.45 : (Math.random() - 0.5) * 0.9, y = e < 2 ? (Math.random() - 0.5) * 2 : e < 3 ? 1.0 : (Math.random() - 0.5) * 1.6;
      this.p.set([at.x + x, at.y + y, at.z + (Math.random() - 0.5) * 0.15], j * 3); this.v.set([(Math.random() - 0.5) * 0.9 * k, (Math.random() - 0.62) * 0.8 * k, (dir * (0.2 + Math.random()) + (Math.random() - 0.7) * 0.9) * k], j * 3); this.life[j] = 1; this.a[j * 2 + 1] = 0.12 + Math.random() * 0.3 * k; }
    this.live = true; this.mesh.visible = true;
  }
  update(dt: number) {
    if (!this.live || dt <= 0) return; let any = false; const d = Math.exp(-dt * 2.6);
    for (let i = 0; i < N; i++) { if (this.life[i] <= 0) continue; this.life[i] -= dt * 0.55; any = true; for (let c = 0; c < 3; c++) { this.v[i * 3 + c] *= d; this.p[i * 3 + c] += this.v[i * 3 + c] * dt; } this.v[i * 3 + 1] -= 0.12 * dt; const l = Math.max(0, this.life[i]); this.a[i * 2] = 0.24 * Math.min(1, (1 - l) * 9) * l; this.a[i * 2 + 1] += dt * 0.16; }
    this.mesh.geometry.attributes.position.needsUpdate = this.mesh.geometry.attributes.aA.needsUpdate = true; if (!any) { this.live = false; this.mesh.visible = false; }
  }
}
