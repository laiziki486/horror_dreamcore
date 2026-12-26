import * as THREE from 'three';
import { rayBox } from './doors';
import { BAYS, ENTRY_BAY, ROW_MAX, ROW_MIN, hash, rowY } from '../world/layout';
import { BACK_SHIFT, DEPTH, type Solid } from '../world/modules';
import { probe } from '../world/probe';
import { SimpleAccum, type Look } from '../world/sculpt';
import { Props } from './props';

export interface Wardrobe {
  id: number;
  bay: number;
  row: number;
  side: 0 | 1;
  /** floor center inside the cabinet */
  inside: THREE.Vector3;
  /** safe floor spot directly in front of the door */
  front: THREE.Vector3;
  /** outward horizontal unit direction (+1 for +x, -1 for -x) */
  outX: 1 | -1;
  /** yaw facing straight out of the wardrobe (camera yaw convention: forward = (-sin yaw, 0, -cos yaw)) */
  faceYaw: number;
  /** closed bounding box for interaction picking & monster collision */
  box: Solid;
  /** solid side/back wall boxes always present around the cavity */
  shell: Solid[];
  door: THREE.Group;
  body: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  open: number;
  target: number;
  lightDone: boolean;
  /** hard mode: monster saw the player climb inside */
  compromised: boolean;
  yankT: number;
}

const STEEL: Look = { color: [0.16, 0.195, 0.175], rough: 0.46, f0: 0.08, rust: 0.65 };
const DARK: Look = { color: [0.055, 0.062, 0.058], rough: 0.72, f0: 0.04, rust: 0.3 };
const TRIM: Look = { color: [0.24, 0.255, 0.24], rough: 0.40, f0: 0.32, rust: 0.45 };
const HANDLE: Look = { color: [0.42, 0.38, 0.28], rough: 0.32, f0: 0.55, rust: 0.25 };

const W_HALF = 0.42; // z width = 0.84m
const D_HALF = 0.37; // x depth = 0.74m
const H = 2.16;      // height = 2.16m (plenty for 1.8m player)
const T = 0.032;     // wall thickness

function buildBodyGeo() {
  const s = new SimpleAccum();
  // plinth / bottom floor
  s.box(-D_HALF, D_HALF, 0, 0.04, -W_HALF, W_HALF, DARK);
  // back wall (-x in local, facing outward along +x)
  s.box(-D_HALF, -D_HALF + T, 0.04, H, -W_HALF, W_HALF, STEEL);
  s.box(-D_HALF + T, -D_HALF + T + 0.008, 0.04, H - 0.04, -W_HALF + T, W_HALF - T, DARK);
  // left & right side walls
  s.box(-D_HALF, D_HALF, 0.04, H, -W_HALF, -W_HALF + T, STEEL);
  s.box(-D_HALF, D_HALF, 0.04, H, W_HALF - T, W_HALF, STEEL);
  // top roof + overhanging crown lip
  s.box(-D_HALF - 0.01, D_HALF + 0.02, H - 0.04, H, -W_HALF - 0.015, W_HALF + 0.015, STEEL);
  s.box(-D_HALF, D_HALF + 0.028, H - 0.055, H - 0.035, -W_HALF - 0.02, W_HALF + 0.02, TRIM);
  // front jamb strips
  s.box(D_HALF - 0.025, D_HALF + 0.006, 0.04, H - 0.04, -W_HALF, -W_HALF + 0.035, TRIM);
  s.box(D_HALF - 0.025, D_HALF + 0.006, 0.04, H - 0.04, W_HALF - 0.035, W_HALF, TRIM);
  // interior coat rod & tiny dark shelf at top
  s.box(-D_HALF + T, D_HALF - 0.06, H - 0.28, H - 0.255, -W_HALF + T, W_HALF - T, DARK);
  s.rod(new THREE.Vector3(0.0, H - 0.34, -W_HALF + T), new THREE.Vector3(0.0, H - 0.34, W_HALF - T), 0.012, TRIM, 10);
  // corner feet
  for (const x of [-D_HALF + 0.04, D_HALF - 0.04]) for (const z of [-W_HALF + 0.04, W_HALF - 0.04])
    s.box(x - 0.03, x + 0.03, 0, 0.012, z - 0.03, z + 0.03, DARK);
  return s.build();
}

function buildDoorGeo() {
  // hinged at (0, 0, 0), extends toward +z by doorW, faces +x
  const s = new SimpleAccum();
  const dw = W_HALF * 2 - 0.04, dh = H - 0.11;
  // outer frame with a real slotted louver window at eye height (1.36..1.76)
  s.box(-0.028, 0, 0.04, 1.36, 0, dw, STEEL);          // lower panel
  s.box(-0.028, 0, 1.76, dh + 0.04, 0, dw, STEEL);     // upper header
  s.box(-0.028, 0, 1.36, 1.76, 0, 0.10, STEEL);        // left stile
  s.box(-0.028, 0, 1.36, 1.76, dw - 0.10, dw, STEEL);  // right stile
  // horizontal slanted louver slats across the eye opening
  for (let i = 0; i < 8; i++) {
    const y = 1.385 + i * 0.047;
    s.box(-0.026, 0.002, y, y + 0.016, 0.095, dw - 0.095, DARK);
  }
  // bottom ventilation slits
  for (let i = 0; i < 4; i++) {
    const y = 0.16 + i * 0.038;
    s.box(-0.004, 0.006, y, y + 0.012, 0.16, dw - 0.16, DARK);
  }
  // raised border moulding
  s.box(0, 0.008, 0.09, 1.28, 0.08, 0.098, TRIM);
  s.box(0, 0.008, 0.09, 1.28, dw - 0.098, dw - 0.08, TRIM);
  s.box(0, 0.008, 0.09, 0.108, 0.08, dw - 0.08, TRIM);
  s.box(0, 0.008, 1.262, 1.28, 0.08, dw - 0.08, TRIM);
  // brass/steel handle & lock plate
  s.box(0, 0.012, 0.94, 1.14, dw - 0.11, dw - 0.06, TRIM);
  s.box(0.012, 0.044, 0.98, 1.10, dw - 0.092, dw - 0.078, HANDLE);
  s.box(0.012, 0.028, 0.97, 0.99, dw - 0.092, dw - 0.078, HANDLE);
  s.box(0.012, 0.028, 1.09, 1.11, dw - 0.092, dw - 0.078, HANDLE);
  // hinges
  for (const y of [0.30, 1.05, 1.82]) s.rod(new THREE.Vector3(0.008, y - 0.04, 0.005), new THREE.Vector3(0.008, y + 0.04, 0.005), 0.011, TRIM, 8);
  // interior pull handle so exiting feels grounded
  s.box(-0.056, -0.028, 0.99, 1.11, dw - 0.095, dw - 0.08, HANDLE);
  return s.build();
}

export class Wardrobes {
  group = new THREE.Group();
  list: Wardrobe[] = [];
  private roomSet = new Set<number>();
  private bodyGeo: THREE.BufferGeometry;
  private doorGeo: THREE.BufferGeometry;
  private lastCam = new THREE.Vector3(1e9, 0, 0);

  constructor(private props: Props) {
    this.bodyGeo = buildBodyGeo();
    this.doorGeo = buildDoorGeo();
  }

  private key(bay: number, row: number, side: 0 | 1) { return ((row - ROW_MIN) * 512 + bay) * 2 + side; }

  hasRoom(bay: number, row: number, side: 0 | 1) { return this.roomSet.has(this.key(bay, row, side)); }

  clear() {
    while (this.group.children.length) this.group.remove(this.group.children[0]);
    for (const w of this.list) w.mat.dispose();
    this.list = [];
    this.roomSet.clear();
    this.lastCam.set(1e9, 0, 0);
  }

  /** deterministically populate random rooms with hiding wardrobes (denser on fuse floors -4..2) */
  populate(exclude: (bay: number, row: number, side: 0 | 1) => boolean, seed = 1) {
    this.clear();
    let id = 0;
    for (const b of BAYS) {
      if (b.kind !== 'cell') continue;
      for (let row = ROW_MIN + 1; row <= ROW_MAX; row++) {
        for (const side of [0, 1] as const) {
          if (side === 0 && b.id === ENTRY_BAY && row === 0) continue;
          // avoid the built-in porcelain basin placed by platform.ts on side 0
          if (side === 0 && hash(b.id, row, 601) < 0.13) continue;
          if (exclude(b.id, row, side)) continue;
          const h = hash(b.id + seed * 17, row * 3 + side, 887);
          const chance = row >= -4 && row <= 2 ? 0.30 : 0.18;
          if (h > chance) continue;

          const y = rowY(row);
          const outX: 1 | -1 = side === 0 ? -1 : 1;
          const cx = side === 0 ? b.ox + 2.21 : b.ox + BACK_SHIFT - 2.21;
          const cz = side === 0 ? -1.10 : -DEPTH + 1.10;
          const yaw = outX < 0 ? -Math.PI / 2 : Math.PI / 2; // local +x -> world outX
          const rotY = outX < 0 ? Math.PI : 0;

          const mat = this.props.looseMaterial();
          const holder = new THREE.Group();
          holder.position.set(cx, y, cz);
          holder.rotation.y = rotY;
          const body = new THREE.Mesh(this.bodyGeo, mat);
          body.frustumCulled = false;
          holder.add(body);

          const door = new THREE.Group();
          door.position.set(D_HALF, 0, -W_HALF + 0.02);
          const dMesh = new THREE.Mesh(this.doorGeo, mat);
          dMesh.frustumCulled = false;
          door.add(dMesh);
          holder.add(door);
          holder.visible = false;
          this.group.add(holder);

          const box: Solid = {
            min: [cx - D_HALF - 0.02, y, cz - W_HALF - 0.02],
            max: [cx + D_HALF + 0.02, y + H, cz + W_HALF + 0.02],
          };
          const shell: Solid[] = [
            // back
            outX < 0
              ? { min: [cx + D_HALF - T - 0.02, y, cz - W_HALF], max: [cx + D_HALF + 0.02, y + H, cz + W_HALF] }
              : { min: [cx - D_HALF - 0.02, y, cz - W_HALF], max: [cx - D_HALF + T + 0.02, y + H, cz + W_HALF] },
            // sides
            { min: [cx - D_HALF, y, cz - W_HALF - 0.02], max: [cx + D_HALF, y + H, cz - W_HALF + T + 0.02] },
            { min: [cx - D_HALF, y, cz + W_HALF - T - 0.02], max: [cx + D_HALF, y + H, cz + W_HALF + 0.02] },
          ];
          this.list.push({
            id: id++,
            bay: b.id,
            row,
            side,
            inside: new THREE.Vector3(cx - outX * 0.04, y, cz),
            front: new THREE.Vector3(cx + outX * 0.88, y, cz),
            outX,
            faceYaw: outX < 0 ? Math.PI / 2 : -Math.PI / 2,
            box,
            shell,
            door,
            body,
            mat,
            open: 0,
            target: 0,
            lightDone: false,
            compromised: false,
            yankT: 0,
          });
          this.roomSet.add(this.key(b.id, row, side));
          void yaw;
        }
      }
    }
  }

  /** pick a wardrobe under the player's crosshair within max metres */
  pick(o: THREE.Vector3, dir: THREE.Vector3, max: number): Wardrobe | null {
    let best: Wardrobe | null = null, bt = max;
    for (const w of this.list) {
      if (Math.abs(w.inside.y + 1.0 - o.y) > 2.2) continue;
      if (Math.hypot(w.inside.x - o.x, w.inside.z - o.z) > max + 1.2) continue;
      const t = rayBox(o, dir, w.box, 0.08);
      if (t !== null && t < bt) { bt = t; best = w; }
    }
    return best;
  }

  collect(px: number, py: number, pz: number, out: Solid[], skipId = -1) {
    for (const w of this.list) {
      if (w.id === skipId) continue;
      if (Math.abs(w.inside.y - py) > 2.4) continue;
      if (Math.hypot(w.inside.x - px, w.inside.z - pz) > 4.0) continue;
      if (w.open < 0.35) out.push(w.box);
      else for (const s of w.shell) out.push(s);
    }
  }

  update(dt: number, cam: THREE.Vector3) {
    const refresh = this.lastCam.distanceToSquared(cam) > 4.0;
    if (refresh) this.lastCam.copy(cam);
    const l = new Float32Array(12);
    for (const w of this.list) {
      if (Math.abs(w.target - w.open) > 0.001) {
        w.open += (w.target - w.open) * (1 - Math.exp(-dt * (w.target > w.open ? 12 : 9)));
        if (Math.abs(w.target - w.open) < 0.005) w.open = w.target;
        w.door.rotation.y = w.open * 1.85;
      }
      if (refresh) {
        const dx = w.inside.x - cam.x, dy = w.inside.y + 1 - cam.y, dz = w.inside.z - cam.z;
        const vis = dx * dx + dz * dz < 36 * 36 && Math.abs(dy) < 9.5;
        w.door.parent!.visible = vis;
        if (vis && !w.lightDone) {
          probe(w.inside.x + w.outX * 0.6, w.inside.y + 1.2, w.inside.z, l);
          Props.lightUniforms(w.mat, l);
          w.lightDone = true;
        }
      }
    }
  }

  relight() {
    for (const w of this.list) w.lightDone = false;
    this.lastCam.set(1e9, 0, 0);
  }
}
