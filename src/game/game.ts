import * as THREE from 'three';
import floorD from '../assets/tex/floor_d.webp';
import floorN from '../assets/tex/floor_n.jpg';
import wallD from '../assets/tex/wall_d.webp';
import wallN from '../assets/tex/wall_n.jpg';
import brokenD from '../assets/tex/broken_d.webp';
import brokenN from '../assets/tex/broken_n.jpg';
import paintD from '../assets/tex/paint_d.webp';
import paintN from '../assets/tex/paint_n.jpg';
import screedD from '../assets/tex/screed_d.webp';
import screedN from '../assets/tex/screed_n.jpg';
import skyJ from '../assets/tex/sky.webp';
import lightRGB from '../assets/bake/light_rgb.png';
import lightA from '../assets/bake/light_a.png';
import { Building, makeFacadeMap } from '../world/building';
import { LM_SIZE, MODULES, type Solid } from '../world/modules';
import { PLACES, PLATFORM, REF_CAMERA, ROOF_Y, storeyOf, backInfo, cellInfo, bayIndexAt, rowAt, rowY, BAYS } from '../world/layout';
import { mulberry } from '../world/noise';
import { LAMP, Platform } from '../world/platform';
import { Pipeline, renderLampShadow, type Quality } from '../render/pipeline';
import { Player } from './player';
import { Soundscape } from './audio';
import { Doors, type Door } from './doors';
import { Props, type Prop } from './props';
import { Wardrobes, type Wardrobe } from './wardrobes';
import { PROPS } from '../world/propdefs';
import { rayBox } from './doors';
import { Nav } from './nav';
import { Monster } from './monster';
import { GravGun, GunModel } from './gravgun';
import { Finale, type EndingId } from './finale';
import { Torch, ViewHands } from './hands';
import { Human, sculptHuman } from '../world/human';
import { probe } from '../world/probe';
import { Story, type Mode, type Note } from './story';
import { Dream } from '../world/dream';
import { Dust } from '../world/dust';
import type { Diff } from './plan';
import { BUZZ_RANGE } from './monster';

export type QualityName = 'low' | 'medium' | 'high' | 'ultra';
export const QUALITY: Record<QualityName, Quality & { dpr: number }> = {
  low: { samples: 0, fogSteps: 14, ao: false, scale: 0.7, dpr: 1 },
  medium: { samples: 4, fogSteps: 18, ao: true, scale: 0.85, dpr: 1.25 },
  high: { samples: 4, fogSteps: 26, ao: true, scale: 1, dpr: 1.5 },
  ultra: { samples: 4, fogSteps: 40, ao: true, scale: 1, dpr: 2 },
};

export type Overlay = { kind: 'note'; note: Note } | { kind: 'keypad' } | { kind: 'log' } | { kind: 'gun' } | { kind: 'respawn' } | { kind: 'console' } | { kind: 'debug' } | null;
export interface DebugInfo {
  player: { x: number; y: number; z: number; floor: number; row: number; bay: number; hidden: boolean; sneaking: boolean };
  monster: { alive: boolean; state: string; x: number; y: number; z: number; floor: number; dist: number; wall: number; vertical: boolean };
  diff: Diff;
  mode: Mode;
  installed: number;
  gateOpen: number;
}
export type DebugAction = 'end-quiet' | 'end-normal' | 'end-true' | 'jump-rock' | 'jump-void' | 'jump-field' | 'warp-roof' | 'warp-gate' | 'warp-entry' | 'give-fuses' | 'give-gun' | 'summon-monster' | 'relocate-monster';
export interface GameState {
  phase: 'loading' | 'menu' | 'play' | 'ended';
  /** a run is in progress behind the menu */
  running: boolean;
  mode: Mode;
  locked: boolean;
  photo: boolean;
  flash: boolean;
  floor: number;
  indoor: boolean;
  flying: boolean;
  hiding: boolean;
  overlay: Overlay;
  diff: Diff;
  gun: boolean;
  /** alarms in the pocket */
  buzzers: number;
  /** free to walk inside a cutscene (epilogue) */
  walk: boolean;
  result: { ending: EndingId; time: number; deaths: number; preview?: boolean } | null;
  /** the last ride is playing: no HUD */
  cine: boolean;
  view: 'fp' | 'tp';
}
/** values that change every frame go straight to the HUD, not through React state */
export interface RhythmState {
  active: boolean;
  cursor: number;
  zoneStart: number;
  zoneEnd: number;
  progress: number;
  timeLeft: number;
  flash: 'hit' | 'miss' | null;
}
export interface Frame {
  stamina: number; exhausted: boolean; noise: number; prompt: string | null;
  gun: 'none' | 'idle' | 'ready' | 'held';
  carrying: boolean;
  hiding: boolean;
  rhythm: RhythmState | null;
}

const wait = () => new Promise<void>((r) => setTimeout(r, 0));

export class Game {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(REF_CAMERA.vfov, 1, 0.06, 620);
  player!: Player;
  audio = new Soundscape();
  pipeline!: Pipeline;
  building!: Building;
  platform!: Platform;
  state: GameState = { phase: 'loading', running: false, mode: 'story', locked: false, photo: false, flash: false, floor: 0, indoor: false, flying: false, hiding: false, overlay: null, diff: 'normal', gun: false, buzzers: 0, walk: false, result: null, cine: false, view: 'fp' };
  onCaption: (t: string) => void = () => {};
  finale!: Finale; human!: Human; hands!: ViewHands;
  private tpGun!: GunModel; private tpTorch!: Torch; private tpK = 0; private eyeP = new THREE.Vector3(); private eyeQ = new THREE.Quaternion(); private bodyLight = new Float32Array(12);
  private relock = false; private muffle = 0; private muffleT = 0; private earT = 0;
  onFrame: (f: Frame) => void = () => {};
  onMessage: (t: string, long: boolean) => void = () => {};
  doors!: Doors; props!: Props; wardrobes!: Wardrobes; nav!: Nav; monster!: Monster; gun!: GravGun; story!: Story;
  /** bare-hand held prop when the gravity gun isn't owned */
  private handProp: Prop | null = null;
  private handTarget: Prop | null = null;
  private handPrompt: string | null = null;
  /** currently entered hiding wardrobe */
  private hidingIn: Wardrobe | null = null;
  private hideFocus: Wardrobe | null = null;
  private hideDoorCloseT = 0;
  /** hard-mode 10s breath-hold rhythm mini-game while the monster waits outside the wardrobe */
  private rhythm: { active: boolean; cursor: number; dir: number; zoneStart: number; zoneEnd: number; progress: number; timeLeft: number; flash: 'hit' | 'miss' | null; flashT: number; speed: number } | null = null;
  /** debug mode stays locked until admin password is entered in the ~ console */
  private debugUnlocked = false;
  gentle = false; private dream!: Dream; private dust!: Dust; private alarmT = 0; private nod = 0; private hidden: [THREE.Object3D, boolean][] = []; private shake = 0;
  private deaths = 0; 
  private scareT = -1; private fear = 0; private hurt = 0; private expectUnlock = false; private met = false;
  private dragMoved = 0; private dragT = 0;
  onState: (s: GameState) => void = () => {};
  fov = 74;
  dynamicRes = true;
  private uniforms: Record<string, THREE.IUniform>;
  private quality: QualityName = 'high';
  private raf = 0;
  private lastT = 0;
  private time = 0;
  private fadeTo = 1;
  private fade = 0;
  private resScale = 1;
  private frameAvg = 16;
  private sinceScale = 0;
  private flashLag = new THREE.Vector3(0, 0, -1);
  private dead = false;
  private respawnAt = 0;
  private cleanup: (() => void)[] = [];
  private dragging = false;
  manual = false;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, depth: false, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.autoClear = false;
    this.renderer.setClearColor(0x000000, 1);
    const V3 = THREE.Vector3;
    this.uniforms = {
      uNoise: { value: null }, uTime: { value: 0 }, uFlash: { value: 0 }, uFlashPos: { value: new V3() }, uFlashDir: { value: new V3(0, 0, -1) },
      uLampPos: { value: LAMP.pos.clone() }, uLampDir: { value: LAMP.target.clone().sub(LAMP.pos).normalize() }, uLampCol: { value: new V3() },
      uShadow: { value: null }, uShadowMat: { value: new THREE.Matrix4() }, uFacadeMap: { value: null },
      tFloorD: { value: null }, tFloorN: { value: null }, tWallD: { value: null }, tWallN: { value: null }, tBrokenD: { value: null }, tBrokenN: { value: null },
      uPower: { value: 1 }, uSpill: { value: [] }, uSpillB: { value: [] }, uSpillN: { value: 0 }, uCabPos: { value: new V3(0, -900, 0) }, uCabCol: { value: new V3() }, uDawn: { value: 0 }, uBlackout: { value: 0 }, uLitTop: { value: 999 }, uClear: { value: 1 }, uBeam: { value: new THREE.Vector4() }, uTwin: { value: 0 }, uDay: { value: 0 }, uBeast: { value: new THREE.Vector4(0, -99, 0, 0) },
      tPaintD: { value: null }, tPaintN: { value: null }, tScreedD: { value: null }, tScreedN: { value: null }, tDigits: { value: null },
    };
  }

  /* ------------------------------------------------------------------ loading */
  private async image(url: string): Promise<HTMLImageElement> {
    const i = new Image();
    i.src = url;
    await i.decode();
    return i;
  }
  private async tex(url: string, srgb: boolean): Promise<THREE.Texture> {
    const t = new THREE.Texture(await this.image(url));
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.flipY = false;
    t.needsUpdate = true;
    return t;
  }
  private async lightmap(): Promise<THREE.DataArrayTexture> {
    const n = MODULES.length, S = LM_SIZE;
    const read = async (url: string) => {
      const img = await this.image(url);
      const c = document.createElement('canvas');
      c.width = S; c.height = S * n;
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, S, S * n).data;
      c.width = c.height = 1;
      return d;
    };
    const rgb = await read(lightRGB), a = await read(lightA);
    const out = new Uint8Array(S * S * n * 4);
    for (let i = 0; i < out.length; i += 4) { out[i] = rgb[i]; out[i + 1] = rgb[i + 1]; out[i + 2] = rgb[i + 2]; out[i + 3] = a[i]; }
    const t = new THREE.DataArrayTexture(out, S, S, n);
    t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }

  async init(progress: (p: number, label: string) => void) {
    const U = this.uniforms;
    progress(0.02, '展开雾气');
    // tiling white noise used by all shader noise
    { const r = mulberry(12), d = new Uint8Array(256 * 256 * 4); for (let i = 0; i < d.length; i++) d[i] = (r() * 256) | 0; const t = new THREE.DataTexture(d, 256, 256, THREE.RGBAFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; U.uNoise.value = t; }
    { // stencil digits
      const c = document.createElement('canvas'); c.width = 768; c.height = 96; const g = c.getContext('2d')!;
      g.fillStyle = '#000'; g.fillRect(0, 0, 768, 96); g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = 'bold 92px "Arial Narrow", Impact, "Liberation Sans Narrow", Arial, sans-serif';
      for (let i = 0; i < 12; i++) { g.save(); g.translate(i * 64 + 32, 51); g.scale(0.92, 0.98); g.fillText('0123456789AB'[i], 0, 0); g.restore(); g.fillStyle = '#000'; g.fillRect(i * 64 + 29, 0, 5, 96); g.fillStyle = '#fff'; }
      const t = new THREE.CanvasTexture(c); t.minFilter = THREE.LinearMipmapLinearFilter; t.colorSpace = THREE.NoColorSpace; U.tDigits.value = t;
    }
    U.uFacadeMap.value = makeFacadeMap();
    const list: [string, string, boolean][] = [['tFloorD', floorD, true], ['tFloorN', floorN, false], ['tWallD', wallD, true], ['tWallN', wallN, false], ['tBrokenD', brokenD, true], ['tBrokenN', brokenN, false], ['tPaintD', paintD, true], ['tPaintN', paintN, false], ['tScreedD', screedD, true], ['tScreedN', screedN, false]];
    for (let i = 0; i < list.length; i++) { const [k, u, s] = list[i]; U[k].value = await this.tex(u, s); progress(0.05 + 0.25 * ((i + 1) / list.length), '辨认材质'); await wait(); }
    progress(0.32, '接通灯管'); await wait();
    const lm = await this.lightmap();
    progress(0.42, '堆叠楼层'); await wait();
    this.building = new Building({ uniforms: U, lightmap: lm });
    this.scene.add(this.building.group);
    this.doors = new Doors(this.building.material, U);
    U.uSpill.value = this.doors.spill; U.uSpillB.value = this.doors.spillB;
    this.scene.add(this.doors.group);
    this.platform = new Platform(U);
    let k = 0;
    for (const label of this.platform.build()) { k++; progress(0.45 + 0.4 * (k / 9), label); await wait(); }
    this.scene.add(this.platform.group, this.platform.noShadow, this.platform.roomProps);
    progress(0.86, '摆放物品'); await wait();
    await Props.load();
    this.props = new Props(U, this.doors);
    this.wardrobes = new Wardrobes(this.props);
    this.wardrobes.populate(() => false, 1);
    this.props.skipCorner = (bay, row, side) => this.wardrobes.hasRoom(bay, row, side);
    this.props.init(this.platform.solids);
    this.scene.add(this.props.group, this.wardrobes.group);
    this.nav = new Nav(this.doors, this.platform.solids);
    progress(0.89, '它在长出耳朵'); await wait();
    this.monster = new Monster(U, this.nav, this.doors, this.props, {
      sound: (k, v) => this.audio.creature(k, v),
      caught: () => this.caught(),
      died: () => { this.onMessage('它掉下去了。很久都没有听见落地的声音。', true); },
      collect: (x, y, z, out) => this.solidsAt(x, y, z, out),
      yank: () => this.yankOut(),
      wardrobeArrive: (seen) => this.onWardrobeArrive(seen),
    });
    this.monster.gateClosed = () => this.story.mode === 'story' && this.story.gateOpen < 0.5;
    this.scene.add(this.monster.body.root);
    this.gun = new GravGun(this.props, this.doors, () => (this.monster.alive ? this.monster : null));
    this.gun.onSound = (k) => this.audio.gun(k);
    this.gun.onLaunch = (t) => { if (t?.kind === 'prop' && PROPS[t.p.type].float) this.pop(t.p); };
    this.scene.add(...this.gun.objects);
    this.story = new Story(this.props, this.doors, this.gun, U, () => (this.monster.alive ? this.monster : null), {
      sound: (k, at) => this.audio.cue(k, at),
      message: (t, l) => this.onMessage(t, !!l),
      note: (note) => this.set({ overlay: { kind: 'note', note } }),
      keypad: () => this.open({ kind: 'keypad' }),
      buzzer: () => { this.set({ buzzers: this.state.buzzers + 1 }); this.onMessage(this.state.buzzers === 1 ? '一只蜂鸣报警器。按 Q 拉响，二十米内有效。' : `蜂鸣报警器，手里有 ${this.state.buzzers} 只。`, this.state.buzzers === 1); },
      kicked: (d, last) => {
        const at = new THREE.Vector3(d.cx, d.y + 1, d.hz); this.shake = last ? 1 : 0.6; this.dust.puff(at, last ? 34 : 14, last ? 1 : 0.6, d.flip);
        // breaking in is heard everywhere: it knows the room and will not give up before it has been there
        if (last) this.monster.lockOn(new THREE.Vector3(d.cx, d.y, d.hz + d.flip * 1.1)); else this.monster.noise(at, 22);
      },
      relight: () => { this.doors.relight(); this.building.update(this.camera.position, true); this.props.refresh(); this.wardrobes.relight(); },
      twin: (b, r, l) => this.building.setTwin(b, r, l),
      wrongCode: () => { this.audio.cue('siren', new THREE.Vector3(this.player.pos.x, this.player.pos.y + 2, this.player.pos.z)); },
      changed: () => this.set({ gun: this.gun.owned, diff: this.story.diff }),
      confirmGun: () => this.open({ kind: 'gun' }),
      departed: () => this.depart(),
      shove: (at) => { this.audio.cue('shove', at); this.monster.noise(at, 24); this.hands.touch(() => at, 0.5); this.player.nudge(0, 0.12); },
    });
    this.scene.add(this.story.group);
    this.story.prepare('free', 'normal', Math.random); this.story.start(); this.gun.equip(false);
    this.dream = new Dream(await this.tex(skyJ, true), () => this.props.looseMaterial()); this.scene.add(this.dream.group); this.dust = new Dust(); this.scene.add(this.dust.mesh);
    this.nav.gate = (row) => this.story.mode === 'story' && row === PLACES.gateRow && this.story.gateOpen < 0.5;
    this.doors.onSound = (k, d) => this.audio.door(k, { x: d.cx, y: d.y + 1, z: d.hz });
    this.doors.onMoved = (d: Door) => this.props.poseDoor(d);
    this.doors.blocked = (boxes, d, dir) => {
      if (!boxes.some((s) => this.touches(s))) return false;
      // the leaf nudges the player aside instead of getting stuck on him
      const [x, z] = this.doors.sweep(d, dir); for (let i = 0; i < 4 && boxes.some((s) => this.touches(s, true)); i++) this.player.nudge(x * 0.022, z * 0.022);
      return boxes.some((s) => this.touches(s));
    };
    this.props.onImpact = (p, k) => {
      const d = PROPS[p.type]; if (k < 0.5 || d.float) return; this.audio.impact(d.sound, p.p, Math.min(1.6, k * 0.35), d.mass);
      if (p.thrown) {
        p.thrown = false;
        this.monster.investigateThrow(p.p, 20);
        return;
      }
      if (k > 2 && d.mass > 2) this.monster.noise(p.p, Math.min(18, 6 + d.mass * 0.7)); // small things do not carry
    };
    progress(0.91, '穿上外套'); await wait();
    { const it = sculptHuman(); let q = it.next(); while (!q.done) { await wait(); q = it.next(); }
      const geo = q.value; this.human = new Human(geo.body, this.props.looseMaterial({ CLOTH: '' })); this.human.root.visible = false;
      this.hands = new ViewHands(this.props, geo, this.gun.view); this.tpGun = new GunModel(this.props, false); this.tpTorch = new Torch(this.props, false);
      this.tpGun.group.visible = this.tpTorch.group.visible = false; this.scene.add(this.human.root, this.hands.group, this.tpGun.group, this.tpTorch.group); }
    progress(0.93, '它在练习发声'); await wait();
    { let n = 0; for (const k of this.audio.prepare()) { void k; if (++n % 3 === 0) await wait(); } }
    this.audio.onCaption = (c, w) => this.onCaption(`${w}：${c}`);
    progress(0.95, '投下影子'); await wait();
    const sh = renderLampShadow(this.renderer, this.platform.group, LAMP.pos, LAMP.target);
    U.uShadow.value = sh.texture; U.uShadowMat.value.copy(sh.matrix);
    for (const g of [this.building.group, this.platform.group, this.platform.noShadow, this.platform.roomProps]) g.traverse((o) => { o.matrixWorldAutoUpdate = false; o.updateMatrixWorld(true); });

    this.player = new Player((x, y, z, out) => this.solidsAt(x, y, z, out, true), {
      step: (a, b) => this.audio.step(a, b),
      land: (s) => this.audio.land(s),
      jump: () => this.audio.jump(),
      fell: () => this.fell(),
      push: (ref, dx, dz, dt) => { if (ref && typeof ref === 'object' && 'body' in ref) this.props.shove(ref as Parameters<Props['shove']>[0], dx, dz, dt); },
      flight: (on) => { this.audio.cue('flight'); this.set({ flying: on }); },
    });
    this.finale = new Finale(this.story, this.monster, this.gun, this.player, this.audio, this.dream, (id, pv) => this.finish(id, pv));
    this.pipeline = new Pipeline(this.renderer, U, { ...QUALITY[this.quality] });
    this.resize();
    this.player.apply(this.camera);
    this.building.update(this.camera.position, true);
    progress(0.97, '等待雾散'); await wait();
    this.tick(0, 0.016);
    progress(1, '');
    this.set({ phase: 'menu' });
    this.bind();
  }

  private solidsAt(x: number, y: number, z: number, out: Solid[], loose = false) {
    if (this.finale?.gone) { // nothing is left but a floor and a car
      const f = this.dream.doorAt.y; out.push({ min: [x - 9, f - 2, z - 9], max: [x + 9, f, z + 9] }); if (this.finale.phase !== 'field') this.story.collect(x, y, z, out); return;
    }
    for (const s of this.platform.solids) if (x > s.min[0] - 2 && x < s.max[0] + 2 && z > s.min[2] - 2 && z < s.max[2] + 2) out.push(s);
    Building.collect(x, y, z, out);
    this.doors.collect(x, y, z, out);
    this.story.collect(x, y, z, out);
    if (this.wardrobes) this.wardrobes.collect(x, y, z, out, this.hidingIn ? this.hidingIn.id : -1);
    if (loose) this.props.collect(x, y, z, 1.8, out);
  }
  private touches(s: Solid, onlyPlayer = false) {
    const hit = (p: THREE.Vector3, r: number, h: number) => p.x + r > s.min[0] && p.x - r < s.max[0] && p.z + r > s.min[2] && p.z - r < s.max[2] && p.y + h > s.min[1] && p.y < s.max[1];
    return hit(this.player.pos, 0.25, 1.8) || (!onlyPlayer && this.monster.alive && !this.monster.rigid && hit(this.monster.pos, 0.28, 1.7));
  }
  private pop(p: Parameters<Props['remove']>[0]) { this.audio.cue('pop', p.p); this.props.remove(p); this.monster.noise(p.p, 14); }

  private set(p: Partial<GameState>) { this.state = { ...this.state, ...p }; this.onState(this.state); }

  /* ------------------------------------------------------------------ settings */
  setQuality(q: QualityName) { this.quality = q; if (!this.pipeline) return; this.pipeline.q = { ...QUALITY[q] }; this.props.reach = q === 'low' ? 0.12 : q === 'medium' ? 0.45 : 1; this.props.refresh(); this.dream.setDetail(q === 'low' ? 0.3 : q === 'medium' ? 0.6 : 1); this.resScale = 1; this.resize(); }
  resize() {
    if (!this.pipeline) return;
    const q = QUALITY[this.quality], w = this.canvas.clientWidth || innerWidth, h = this.canvas.clientHeight || innerHeight;
    const pr = Math.min(devicePixelRatio || 1, q.dpr) * q.scale * this.resScale;
    const W = Math.max(2, Math.round(w * pr)), H = Math.max(2, Math.round(h * pr));
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(W, H, false);
    this.pipeline.setSize(W, H);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /* ------------------------------------------------------------------ input */
  private bind() {
    const on = <K extends string>(t: EventTarget, e: K, f: (ev: never) => void, o?: AddEventListenerOptions) => { t.addEventListener(e, f as unknown as EventListener, o); this.cleanup.push(() => t.removeEventListener(e, f as unknown as EventListener, o)); };
    on(window, 'resize', () => this.resize());
    on(document, 'pointerlockchange', () => {
      const l = document.pointerLockElement === this.canvas; this.dragging = false;
      const wanted = this.expectUnlock; this.expectUnlock = false;
      this.set({ locked: l });
      if (!l && !wanted && this.state.phase === 'play') this.pause(); // Esc
    });
    on(document, 'mousemove', (e: MouseEvent) => {
      if (this.state.phase !== 'play' || this.state.overlay) return;
      if (this.state.locked) this.player.look(Math.max(-160, Math.min(160, e.movementX)), Math.max(-160, Math.min(160, e.movementY)));
      else if (this.dragging) { this.dragMoved += Math.abs(e.movementX) + Math.abs(e.movementY); this.player.look(-e.movementX * 1.5, -e.movementY * 1.5); }
      if ((this.state.locked || this.dragging) && this.state.photo && Math.abs(e.movementX) + Math.abs(e.movementY) > 2) this.leavePhoto();
    });
    on(this.canvas, 'mousedown', (e: MouseEvent) => {
      if (this.state.phase !== 'play') return;
      if (this.state.overlay) { if (this.state.overlay.kind === 'note' || this.state.overlay.kind === 'log') this.closeOverlay(); return; }
      if (e.button === 2) {
        if (this.gun.owned) this.gun.attract(true);
        else if (this.handProp) this.dropHand();
        else if (this.handTarget) this.grabHand(this.handTarget);
        return;
      }
      if (e.button !== 0) return;
      if (this.state.locked) {
        if (this.rhythm?.active) this.tapRhythm();
        else if (this.gun.owned) this.fire();
        else if (this.handProp) this.throwHand();
        else if (this.handTarget) this.grabHand(this.handTarget);
      } else { this.dragging = true; this.dragMoved = 0; this.dragT = this.time; }
    });
    on(window, 'mouseup', (e: MouseEvent) => {
      if (e.button === 2 && this.gun.owned) this.gun.attract(false);
      if (e.button === 0 && this.dragging) {
        this.dragging = false;
        if (this.dragMoved < 6 && this.time - this.dragT < 0.35) {
          if (this.rhythm?.active) this.tapRhythm();
          else if (this.gun.owned) this.fire();
          else if (this.handProp) this.throwHand();
          else if (this.handTarget) this.grabHand(this.handTarget);
        }
      }
    });
    on(this.canvas, 'contextmenu', (e: MouseEvent) => e.preventDefault());
    on(window, 'keydown', (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');
      if (e.code === 'Backquote' && !e.repeat) {
        e.preventDefault();
        if (this.state.overlay?.kind === 'console' || this.state.overlay?.kind === 'debug') this.closeOverlay();
        else if (this.state.phase === 'play' || this.state.phase === 'menu') this.openConsole();
        return;
      }
      if (this.state.overlay?.kind === 'console') {
        if (e.code === 'Escape') { e.preventDefault(); this.closeOverlay(); }
        return;
      }
      if (typing) return;
      if (e.code === 'F9' && !e.repeat) {
        if (!this.debugUnlocked) return;
        e.preventDefault();
        if (this.state.overlay?.kind === 'debug') this.closeOverlay();
        else if (this.state.phase === 'play' || this.state.phase === 'menu') this.openDebug();
        return;
      }
      if (this.state.phase !== 'play') return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'Tab', 'F9'].includes(e.code) || (e.ctrlKey && ['KeyD', 'KeyS', 'KeyA', 'KeyF', 'KeyE', 'KeyG', 'KeyR', 'KeyP', 'KeyL'].includes(e.code))) e.preventDefault();
      if (e.repeat) return;
      if (this.state.overlay?.kind === 'gun') { if (['KeyE', 'Enter'].includes(e.code)) this.answerGun(true); else if (['KeyQ', 'Escape'].includes(e.code)) this.answerGun(false); return; }
      if (this.state.overlay?.kind === 'respawn') { if (e.code === 'Escape') this.closeOverlay(); else if (e.code === 'KeyR' || e.code === 'Enter') this.confirmRespawn('checkpoint'); return; }
      if (this.state.overlay?.kind === 'debug') { if (['Escape', 'F9'].includes(e.code)) this.closeOverlay(); return; }
      if (this.state.overlay) { if (this.state.overlay.kind !== 'keypad' ? ['KeyE', 'Escape', 'Space', 'KeyJ', 'Enter'].includes(e.code) : ['KeyE', 'Escape'].includes(e.code)) this.closeOverlay(); return; }
      if (e.code === 'Escape' && !this.state.locked) { this.pause(); return; }
      if (this.state.cine && e.code === 'Enter') { this.finale.skip(); return; }
      this.player.keys.add(e.code);
      if (e.code === 'Space') { if (this.rhythm?.active) this.tapRhythm(); else this.player.requestJump(); }
      if (e.code === 'KeyE') this.interact();
      if (e.code === 'KeyF') this.toggleFlash();
      if (e.code === 'KeyG') { if (this.gun.owned) this.gun.attract(true); else if (this.handProp) this.dropHand(); }
      if (e.code === 'KeyV') { if (this.gun.owned) this.fire(); else if (this.handProp) this.throwHand(); }
      if (e.code === 'KeyQ') this.buzz();
      if (e.code === 'KeyJ' && this.story.notes.length) this.set({ overlay: { kind: 'log' } });
      if (e.code === 'KeyB') this.toggleView();
      if (e.code === 'KeyL') this.toggleLock();
      if (e.code === 'KeyP') this.togglePhoto();
      if (e.code === 'KeyR' && !this.busy && !this.state.cine) this.open({ kind: 'respawn' });
      if (this.state.photo && ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space'].includes(e.code)) this.leavePhoto();
    });
    on(window, 'keyup', (e: KeyboardEvent) => { this.player.keys.delete(e.code); if (e.code === 'KeyG') this.gun.attract(false); });
    on(window, 'blur', () => this.player.keys.clear());
  }
  private get busy() { return this.dead || this.scareT >= 0 || this.story.leaving > 0; }
  fire() { if (this.busy || this.state.photo) return; if (this.gun.owned) { const c = this.camera; this.gun.launch(c.position.clone(), new THREE.Vector3(0, 0, -1).applyQuaternion(c.quaternion)); } else if (this.handProp) this.throwHand(); }
  pull(on: boolean) { if (!this.busy && this.gun.owned) this.gun.attract(on); }
  interact() {
    if (this.hidingIn && !this.busy) { this.exitWardrobe(); return; }
    const f = this.finale.active ? this.finale.focus : this.busy ? null : this.story.focus;
    if (f) { if (!('foot' in f && f.foot)) { this.hands.touch(f.at); this.audio.touch(); } f.act(); return; }
    if (this.busy || this.finale.active) return;
    if (this.handProp) { this.dropHand(); return; }
    if (this.hideFocus) { this.enterWardrobe(this.hideFocus); return; }
    if (this.handTarget && !this.gun.owned) { this.grabHand(this.handTarget); return; }
  }
  /** bare-hand pickup/drop/throw when the gravity gun isn't owned */
  private grabHand(p: Prop) {
    if (this.hidingIn || this.busy || this.gun.owned || p.gone || !p.body) return;
    const def = PROPS[p.type];
    if (def.mass > 14) { this.onMessage('太重了，徒手搬不动。', false); return; }
    this.handProp = p; p.held = true;
    const b = this.props.wake(p);
    b.setGravityScale(0, true);
    b.setLinearDamping(8.0);
    b.setAngularDamping(8.0);
    this.audio.cue('pickup', p.p);
  }
  private dropHand() {
    const p = this.handProp; if (!p) return;
    this.handProp = null; p.held = false;
    if (p.body && !p.gone) {
      p.body.setGravityScale(PROPS[p.type].float ? -0.05 : 1, true);
      p.body.setLinearDamping(PROPS[p.type].float ? 1.8 : 0.15);
      p.body.setAngularDamping(0.4);
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      p.body.setLinvel({ x: fwd.x * 0.55, y: 0.25, z: fwd.z * 0.55 }, true);
    }
  }
  private throwHand() {
    const p = this.handProp; if (!p) return;
    const def = PROPS[p.type];
    const spd = def.name === 'ball' ? 9.5 : def.mass <= 0.8 ? 8.0 : def.mass <= 3.0 ? 4.6 : def.mass <= 9.5 ? 2.6 : 1.7;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.handProp = null; p.held = false;
    if (p.body && !p.gone) {
      p.body.setGravityScale(def.float ? -0.05 : 1, true);
      p.body.setLinearDamping(def.float ? 1.8 : 0.1);
      p.body.setAngularDamping(0.35);
      p.body.setLinvel({ x: fwd.x * spd, y: Math.max(0.8, fwd.y * spd + 1.1), z: fwd.z * spd }, true);
      p.body.setAngvel({ x: (Math.random() - 0.5) * 4, y: (Math.random() - 0.5) * 4, z: (Math.random() - 0.5) * 4 }, true);
      // silent bare-hand throw (landing noise still draws the monster at a trot within 20m)
      p.thrown = true;
      this.hands.touch(() => this.camera.position.clone().addScaledVector(fwd, 0.8), 0.35);
    }
  }
  private enterWardrobe(w: Wardrobe) {
    if (this.hidingIn || this.busy) return;
    if (this.handProp) this.dropHand();
    if (this.gun.held) this.gun.drop();
    this.hidingIn = w;
    w.target = 0; w.open = 0.65; this.hideDoorCloseT = 0.35;
    this.player.pos.copy(w.inside);
    this.player.vel.set(0, 0, 0);
    this.player.yaw = w.faceYaw;
    this.player.pitch = 0;
    this.player.hideYaw = w.faceYaw;
    this.player.setFlight(false);
    this.audio.door('close', { x: w.inside.x, y: w.inside.y + 1, z: w.inside.z });
    const seen = this.monster.onPlayerHide(w.front, this.story.diff === 'hard');
    w.compromised = seen;
    if (seen) this.onMessage('它看见你钻进去了……！', true);
    else if (this.story.diff === 'hard' && this.monster.wardrobeCheck) this.onMessage('它朝这边跑来了……屏住呼吸。', true);
    this.set({ hiding: true, flying: false });
  }
  private onWardrobeArrive(seen: boolean) {
    const w = this.hidingIn;
    if (!w) return;
    if (seen) { this.yankOut(); return; }
    // early hide in hard mode: monster pauses 10s right outside for the breath-hold rhythm mini-game
    this.monster.holdAtWardrobe(w.inside);
    const zs = 0.30 + Math.random() * 0.16;
    this.rhythm = { active: true, cursor: 0.05, dir: 1, zoneStart: zs, zoneEnd: zs + 0.24, progress: 0, timeLeft: 10.0, flash: null, flashT: 0, speed: 1.15 };
    this.onMessage('它停在门外了！光标经过绿区时按【空格】或【左键】屏住呼吸！', true);
  }
  tapRhythm() {
    const r = this.rhythm; const w = this.hidingIn;
    if (!r || !r.active || !w) return;
    if (r.cursor >= r.zoneStart - 0.025 && r.cursor <= r.zoneEnd + 0.025) {
      r.progress = Math.min(1, r.progress + 0.24);
      r.flash = 'hit'; r.flashT = 0.22;
      this.audio.touch();
      // shift sweet spot slightly so each beat feels tense
      const zs = 0.18 + Math.random() * 0.40;
      r.zoneStart = zs; r.zoneEnd = zs + 0.23;
      r.speed = Math.min(1.65, r.speed + 0.08);
      if (r.progress >= 1) {
        this.rhythm = null;
        this.monster.wardrobeCleared(w.front);
        this.onMessage('它听不见动静，转身走远了。', true);
      }
    } else {
      r.progress = Math.max(0, r.progress - 0.14);
      r.flash = 'miss'; r.flashT = 0.25;
      this.audio.impact('wood', w.inside, 0.65, 5);
      this.shake = Math.max(this.shake, 0.35);
    }
  }
  private exitWardrobe() {
    const w = this.hidingIn; if (!w) return;
    const wasRhythm = !!this.rhythm?.active;
    this.rhythm = null;
    w.open = 0.9; w.target = 0; w.compromised = false;
    this.hidingIn = null;
    this.player.hideYaw = null;
    this.player.pos.copy(w.front);
    this.player.yaw = w.faceYaw;
    this.player.vel.set(0, 0, 0);
    this.monster.onPlayerUnhide();
    this.audio.door('open', { x: w.inside.x, y: w.inside.y + 1, z: w.inside.z });
    this.set({ hiding: false });
    if (wasRhythm && this.monster.alive) this.caught();
  }
  private yankOut() {
    this.rhythm = null;
    const w = this.hidingIn;
    if (w) {
      w.open = 1.0; w.target = 1.0; w.compromised = false;
      this.hidingIn = null;
      this.player.hideYaw = null;
      this.player.pos.copy(w.front);
      this.player.yaw = w.faceYaw;
      this.monster.onPlayerUnhide();
      this.set({ hiding: false });
      this.audio.door('open', { x: w.inside.x, y: w.inside.y + 1, z: w.inside.z });
      this.onMessage('门被猛地拉开了！', true);
    }
    this.caught();
  }
  /** the alarm: five seconds of peace */
  buzz() {
    if (this.busy || this.state.buzzers <= 0 || this.alarmT > 0) return; this.set({ buzzers: this.state.buzzers - 1 }); this.alarmT = 5; this.audio.cue('buzz');
    if (this.state.mode !== 'story') return; const hit = this.monster.buzz(this.camera.position); this.onMessage(hit ? '它蜷起来了。五秒。' : `${BUZZ_RANGE} 米内没有它。`, false);
  }
  toggleView() { if (!this.state.cine) this.set({ view: this.state.view === 'fp' ? 'tp' : 'fp' }); }
  /** panels with buttons need a cursor: let go of the mouse and take it back afterwards */
  private open(o: NonNullable<Overlay>) { this.player.keys.clear(); this.relock = this.state.locked; if (this.relock) { this.expectUnlock = true; document.exitPointerLock(); } this.set({ overlay: o }); }
  closeOverlay() { this.set({ overlay: null }); if (this.relock) { this.relock = false; this.lock(); } }
  answerGun(take: boolean) { if (this.state.overlay?.kind !== 'gun') return; this.closeOverlay(); if (take) { this.story.takeGun(Math.random); this.set({ diff: this.story.diff }); } }
  dial(d: number[]) { const ok = this.story.dial(d); if (ok) this.closeOverlay(); return ok; }
  toggleLock() { if (document.pointerLockElement) { this.expectUnlock = true; document.exitPointerLock(); } else this.lock(); }
  lock() { try { const p = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined; p?.catch?.(() => {}); } catch { /* unsupported */ } }
  toggleFlash() { if (this.state.cine) return; this.audio.click(); this.set({ flash: !this.state.flash }); }
  togglePhoto() { if (this.state.photo) this.leavePhoto(); else if (this.state.mode === 'free') { this.player.toReference(); this.set({ photo: true }); } else this.onMessage('原照机位只在自由探索里可用。', false); }
  leavePhoto() { this.set({ photo: false }); }

  /* ------------------------------------------------------------------ runs */
  private restoreHidden() {
    if (!this.hidden.length) return;
    for (const [o, v] of this.hidden) o.visible = v;
    this.hidden = [];
  }
  begin(mode: Mode, lock: boolean, expert = false) {
    this.audio.start(); this.player.keys.clear(); this.restoreHidden(); this.finale.stop(); this.player.rooted = false; this.exitWardrobeSilent(); this.dropHand();
    this.story.prepare(mode, expert && mode === 'story' ? 'hard' : 'normal', Math.random);
    // in ALL modes: strictly forbid wardrobes inside fuse rooms (prevent overlapping debris & hide-blockage)
    const fuseRooms = new Set((this.story.plan?.fuses ?? []).map((f) => `${f.bay}:${f.row}`));
    this.wardrobes.populate((bay, row) => fuseRooms.has(`${bay}:${row}`), Math.floor(Math.random() * 1000) + 1);
    this.doors.reset(); this.props.reset(); this.story.start(); this.nav.climb = this.story.diff === 'hard'; this.monster.vertical = this.story.diff === 'hard'; this.alarmT = 0; this.dust.clear();
    if (mode === 'story') this.monster.spawn(Math.random); else this.monster.remove();
    this.player.toReference(); this.player.stamina = 1; this.player.exhausted = false; this.player.endless = mode === 'free';
    this.deaths = 0; this.met = false; this.scareT = -1; this.dead = false; this.fear = this.hurt = 0; this.fade = 0; this.fadeTo = 1;
    this.set({ phase: 'play', running: true, mode, photo: false, flash: false, flying: false, hiding: false, overlay: null, result: null, cine: false, diff: this.story.diff, buzzers: 0, walk: false, gun: this.gun.owned });
    this.building.update(this.player.pos, true);
    if (lock) this.lock();
  }
  private exitWardrobeSilent() {
    this.rhythm = null;
    if (this.hidingIn) { this.hidingIn.open = 0; this.hidingIn.target = 0; this.hidingIn.compromised = false; this.hidingIn = null; }
    this.hideFocus = null;
    if (this.player) this.player.hideYaw = null;
    if (this.monster) this.monster.onPlayerUnhide();
  }
  resume(lock: boolean) { this.player.keys.clear(); this.set({ phase: 'play' }); if (lock) this.lock(); }
  pause() { this.player.keys.clear(); this.gun.attract(false); this.set({ phase: 'menu', photo: false, overlay: null }); if (document.pointerLockElement) document.exitPointerLock(); }
  toMenu() { this.pause(); }
  /** leave the run for good and go back to the title picture */
  quit() { this.restoreHidden(); this.finale.stop(); this.player.rooted = false; this.exitWardrobeSilent(); this.dropHand(); this.doors.reset(); this.monster.remove(); this.monster.vertical = false; this.gun.equip(false); this.story.prepare('free', 'normal', Math.random); this.props.reset(); this.story.start(); this.gun.equip(false); this.player.toReference(); this.dead = false; this.scareT = -1; this.fear = this.hurt = 0; this.set({ phase: 'menu', running: false, overlay: null, result: null, cine: false, flying: false, flash: false, hiding: false, walk: false, buzzers: 0, gun: false }); }
  private depart() {
    this.exitWardrobeSilent(); this.dropHand();
    this.finale.gentle = this.gentle; this.finale.begin(this.story.diff); this.player.setFlight(false); this.player.keys.clear();
    this.set({ cine: true, walk: false, flash: false, flying: false, hiding: false, photo: false });
  }
  private finish(ending: EndingId, preview = false) {
    this.restoreHidden(); this.finale.stop(); this.player.rooted = false; this.monster.remove(); this.audio.beast(null, 'mute', 0); this.fade = 0; this.fadeTo = 1;
    this.set({ phase: 'ended', running: false, flash: false, hiding: false, cine: false, walk: false, result: { ending, time: this.story.elapsed, deaths: this.deaths, preview } }); this.expectUnlock = true; if (document.pointerLockElement) document.exitPointerLock();
  }

  private fell() { if (this.busy) return; this.gun.drop(); this.dropHand(); this.exitWardrobeSilent(); this.dead = true; this.fadeTo = 0; this.respawnAt = this.time + 1.6; }
  private respawnMode: 'checkpoint' | 'start' = 'checkpoint';
  respawn() { if (this.busy) return; this.open({ kind: 'respawn' }); }
  confirmRespawn(where: 'checkpoint' | 'start') {
    this.respawnMode = where;
    this.closeOverlay();
    if (this.busy) return;
    this.gun.drop(); this.dropHand(); this.exitWardrobeSilent();
    this.dead = true; this.fadeTo = 0; this.respawnAt = this.time + 0.55;
    this.set({ hiding: false });
  }
  private caught() {
    if (this.busy) return;
    this.gun.drop(); this.dropHand(); this.exitWardrobeSilent(); this.scareT = 0; this.deaths++;
    this.set({ hiding: false });
    if (this.gentle) { this.fadeTo = 0; return; }
    this.audio.scare();
    // it is suddenly right there
    const p = this.player.pos, m = this.monster.body, d = new THREE.Vector3(m.pos.x - p.x, 0, m.pos.z - p.z); if (d.lengthSq() < 0.01) d.set(0, 0, 1); d.normalize();
    m.place(new THREE.Vector3(p.x, m.pos.y, p.z).addScaledVector(d, 1.02), Math.atan2(-d.x, -d.z));
  }
  private wakeUp() {
    const useStart = this.respawnMode === 'start';
    this.respawnMode = 'checkpoint';
    const c = useStart ? { p: new THREE.Vector3(0, 0, 26), yaw: 0, start: true } : this.story.checkpoint;
    if (this.scareT >= 0 || this.dead) { if (this.monster.alive) this.monster.relocate(c.p); if (this.scareT >= 0) this.onMessage('你又醒了过来。它走远了。', true); }
    if (c.start) { this.player.toReference(); this.player.stamina = 1; } else this.player.wake(c.p, c.yaw);
    this.scareT = -1; this.dead = false; this.fadeTo = 1; this.fear = this.hurt = 0; this.set({ flying: false, hiding: false });
  }
  /* ------------------------------------------------------------------ console & debug (~ / password) */
  openConsole() {
    if (this.debugUnlocked) { this.openDebug(); return; }
    this.audio.start();
    this.open({ kind: 'console' });
  }
  unlockDebug(pw: string): boolean {
    if (pw.trim() !== 'hajiminanbeilvdou') return false;
    this.debugUnlocked = true;
    this.openDebug();
    return true;
  }
  openDebug() {
    if (!this.debugUnlocked) { this.openConsole(); return; }
    this.audio.start();
    if (!this.state.running && this.state.phase === 'menu') {
      this.set({ phase: 'play', running: true, mode: 'free', overlay: { kind: 'debug' } });
    } else {
      this.open({ kind: 'debug' });
    }
  }
  debugInfo(): DebugInfo {
    const p = this.player.pos, m = this.monster, pr = rowAt(p.y + 0.5), mr = rowAt(m.pos.y + 0.2);
    return {
      player: { x: p.x, y: p.y, z: p.z, floor: storeyOf(pr), row: pr, bay: bayIndexAt(p.x), hidden: !!this.hidingIn, sneaking: this.player.sneaking },
      monster: { alive: m.alive, state: m.state, x: m.pos.x, y: m.pos.y, z: m.pos.z, floor: storeyOf(mr), dist: m.pos.distanceTo(p), wall: m.wall, vertical: m.vertical },
      diff: this.story.diff, mode: this.story.mode, installed: this.story.installed, gateOpen: this.story.gateOpen,
    };
  }
  debugAction(act: DebugAction) {
    const startPreview = (diff: Diff, phase?: 'rock' | 'void' | 'field') => {
      this.restoreHidden(); this.exitWardrobeSilent(); this.dropHand(); this.closeOverlay();
      this.story.diff = diff; this.finale.gentle = this.gentle;
      this.finale.begin(diff, phase, true);
      this.player.setFlight(false); this.player.keys.clear();
      this.player.apply(this.camera);
      this.set({ phase: 'play', running: true, cine: true, walk: phase === 'void' || phase === 'field', flash: false, flying: false, hiding: false, photo: false, diff });
    };
    switch (act) {
      case 'end-quiet': startPreview('easy'); break;
      case 'end-normal': startPreview('normal'); break;
      case 'end-true': startPreview('hard'); break;
      case 'jump-rock': startPreview('hard', 'rock'); break;
      case 'jump-void': startPreview('hard', 'void'); break;
      case 'jump-field': startPreview('hard', 'field'); break;
      case 'warp-roof': this.finale.stop(); this.restoreHidden(); this.exitWardrobeSilent(); this.player.wake(new THREE.Vector3(BAYS[PLACES.core].x0 + 10.4, ROOF_Y, -3.5), Math.PI); this.set({ cine: false, walk: false }); this.closeOverlay(); break;
      case 'warp-gate': this.finale.stop(); this.restoreHidden(); this.exitWardrobeSilent(); this.player.wake(new THREE.Vector3(BAYS[PLACES.core].x0 - 0.5, rowY(PLACES.gateRow), -2.24), -Math.PI / 2); this.set({ cine: false, walk: false }); this.closeOverlay(); break;
      case 'warp-entry': this.finale.stop(); this.restoreHidden(); this.exitWardrobeSilent(); this.player.toReference(); this.set({ cine: false, walk: false }); this.closeOverlay(); break;
      case 'give-fuses': this.story.openGateCheat(); this.onMessage('调试：保险丝已全部装上，铁闸已开启。', false); break;
      case 'give-gun': if (this.story.mode === 'story' && !this.story.gunTaken) { this.story.takeGun(Math.random); this.set({ gun: true, diff: this.story.diff }); this.onMessage('调试：已装备重力枪，楼顶已启用放置踏板机关。', false); } else { this.gun.equip(true); this.set({ gun: true }); this.onMessage('调试：已装备重力枪。', false); } break;
      case 'summon-monster': if (!this.monster.alive) this.monster.spawn(Math.random); this.monster.summon(this.player.pos.clone()); this.onMessage('调试：已召唤怪物。', false); break;
      case 'relocate-monster': if (this.monster.alive) this.monster.relocate(this.player.pos); this.onMessage('调试：怪物已送走。', false); break;
    }
  }

  /* ------------------------------------------------------------------ frame */
  start() { const f = (t: number) => { this.raf = requestAnimationFrame(f); if (this.manual) return; const raw = (t - (this.lastT || t)) / 1000; this.lastT = t; this.adapt(raw * 1000); this.tick(raw, Math.min(raw, 0.05)); }; this.raf = requestAnimationFrame(f); }

  private adapt(ms: number) {
    if (!this.dynamicRes || ms <= 0 || ms > 1500 || document.hidden) return;
    this.frameAvg += (ms - this.frameAvg) * 0.05;
    this.sinceScale += ms;
    if (this.sinceScale < 1400) return;
    if (this.frameAvg > 21.5 && this.resScale > 0.5) { this.resScale = Math.max(0.5, this.resScale * 0.86); this.sinceScale = 0; this.resize(); }
    else if (this.frameAvg < 12 && this.resScale < 1 && this.sinceScale > 5000) { this.resScale = Math.min(1, this.resScale * 1.1); this.sinceScale = 0; this.resize(); }
  }

  tick(_raw: number, dt: number) {
    this.time += dt;
    const U = this.uniforms, P = this.player, cam = this.camera;
    U.uTime.value = this.time;
    if (this.dead && this.time > this.respawnAt) this.wakeUp();
    this.fade += (this.fadeTo - this.fade) * Math.min(1, dt * (this.fadeTo > 0 ? 1.8 : 4.5));
    const live = this.state.phase === 'play' && !this.state.overlay;
    const F = this.finale, S0 = this.story;
    P.frozen = !live || (this.busy && !F.active); P.canFly = (this.state.mode === 'free' || S0.diff === 'easy') && !F.active; P.rooted = F.active && !F.free;
    if (live || !this.state.running) P.update(dt);
    P.apply(cam);
    this.nod += (0 - this.nod) * Math.min(1, dt * 7); if (this.story.kick && !this.story.kick.hit) this.nod = Math.max(this.nod, 0.2 * Math.min(1, this.story.kick.t * 6)); if (F.active && F.eyeDrop > 0) { cam.position.y -= F.eyeDrop; cam.updateMatrixWorld(); }
    if (this.nod > 0.002) { cam.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-this.nod, 0, 0))); cam.updateMatrixWorld(); }
    if (live && this.state.running) this.simulate(dt);
    else { if (this.state.running) this.audio.beast(null, 'mute', 0); this.doors.update(0, cam.position, this.building.showBack); this.props.update(0, P.pos, cam.position); this.gun.group.visible = false; }
    this.gun.group.visible = this.gun.group.visible && !this.state.photo;
    this.eyeP.copy(cam.position); this.eyeQ.copy(cam.quaternion);
    this.embody(dt, live && this.state.running);
    if (live && this.state.running) { this.viewpoint(dt); this.frame(); }
    const shot = F.active ? F.shot : null;
    const portrait = cam.aspect < 0.8;
    const tf = this.state.phase !== 'play' || this.state.photo || portrait ? REF_CAMERA.vfov : this.fov + (P.keys.has('ShiftLeft') && P.moving ? 4 : 0);
    if (F.active && !shot && F.zoom < 1) { cam.fov = tf * F.zoom; cam.updateProjectionMatrix(); }
    else if (shot) { cam.fov = portrait ? shot.fov * 1.35 : shot.fov; cam.updateProjectionMatrix(); }
    else if (Math.abs(cam.fov - tf) > 0.01) { cam.fov += (tf - cam.fov) * Math.min(1, dt * 7); cam.updateProjectionMatrix(); }

    // flashlight lags slightly behind the head
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(this.eyeQ);
    this.flashLag.lerp(f, 1 - Math.exp(-dt * 16)).normalize();
    U.uFlashDir.value.copy(this.flashLag);
    U.uFlashPos.value.copy(this.eyeP).add(new THREE.Vector3(-0.17, -0.17, 0.0).applyQuaternion(this.eyeQ));
    U.uFlash.value += ((this.state.flash && !F.active ? 1 : 0) - U.uFlash.value) * Math.min(1, dt * 22);
    U.uDawn.value = F.active ? F.dawn : 0; U.uBlackout.value = F.active ? F.blackout : 0; U.uLitTop.value = F.active ? F.litTop : 999; U.uClear.value = F.active ? F.clear : 1; U.uTwin.value = F.active ? F.twin : 0; U.uDay.value = F.active ? F.day : 0; this.pipeline.dream = F.active ? F.dream : 0;
    { const M = this.monster, B = U.uBeast.value as THREE.Vector4, on = M.alive && this.state.running && !F.active && M.pos.z < 0.2 && M.pos.y < ROOF_Y - 0.5; B.set(M.pos.x, on ? storeyOf(rowAt(M.pos.y + 0.2)) : -99, on ? (M.state === 'chase' || M.state === 'alert' ? 1 : 0.7) : 0, 0); }
    // sodium-tired lamp: tiny supply ripple, rare dip
    const t = this.time, dip = Math.sin(t * 0.37) * Math.sin(t * 1.13 + 1) > 0.93 ? 0.82 + 0.18 * Math.sin(t * 61) : 1;
    U.uLampCol.value.set(1.0, 0.962, 0.892).multiplyScalar(315 * dip * (0.985 + 0.015 * Math.sin(t * 9.7)));

    this.building.update(cam.position);
    // nothing of the platform can be seen from the corridors and the rooms behind them
    { const c = cam.position, deep = c.z < -2.95 && c.z > -7.5 && c.y < ROOF_Y; this.platform.group.visible = this.platform.noShadow.visible = !deep && !F.gone; for (const g of [this.building.group, this.doors.group, this.props.group, this.wardrobes.group, this.platform.roomProps, this.story.group]) g.visible = !F.gone; if (F.gone && F.phase !== 'field') { this.story.group.visible = true; if (!this.hidden.length) { for (const o of this.story.group.children) if (o !== this.story.cabin) { this.hidden.push([o, o.visible]); o.visible = false; } } } else this.restoreHidden(); const M = this.monster; if (M.alive && M.state !== 'script') M.body.root.visible = M.pos.distanceToSquared(c) < 2600; }
    if (F.active) { this.fear = F.fear; this.hurt = F.hurt; this.fade = F.fade; this.fadeTo = 1; }
    this.pipeline.fear = this.fear; this.pipeline.hurt = this.hurt; this.pipeline.white = F.active ? F.white : 0;
    // eyes adapt a little indoors and in the dark
    const inside = P.pos.z < -0.2 && P.pos.z > -7.7 && P.pos.y < ROOF_Y - 0.5;
    const row = rowAt(P.pos.y + 0.5);
    let near = 1 / (1 + Math.max(0, P.pos.z) * 0.32) * 0.5;
    if (inside) { const b = BAYS[Math.max(0, Math.min(BAYS.length - 1, bayIndexAt(P.pos.x)))]; near = P.pos.z > -2.9 ? Math.min(1, cellInfo(b.id, row).light) : 0.55; }
    if (P.pos.y > ROOF_Y - 1) near = 0.1;
    const te = this.targetExposure(inside);
    this.pipeline.exposure += (te - this.pipeline.exposure) * Math.min(1, dt * 2.6);
    if (F.active && F.exposure !== null) this.pipeline.exposure = F.exposure;
    this.pipeline.fade = this.fade;
    const fl = inside || P.pos.y > ROOF_Y - 1 ? row + 6 : 0;
    if (fl !== this.state.floor || inside !== this.state.indoor) this.set({ floor: fl, indoor: inside });
    { const e = shot ? cam.position : this.eyeP, g = shot ? new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion) : f; this.audio.listener(e.x, e.y, e.z, g.x, g.z); }
    this.audio.update(dt, { nearLight: near, indoor: inside, y: P.pos.y, fall: Math.max(0, -P.vel.y - 6) });
    this.dust.update(dt); if (F.active && F.gone) this.dream.update(dt, cam.position);
    this.pipeline.render(this.scene, cam);
  }

  /** everything that lives: doors, furniture, the creature, the story */
  private simulate(dt: number) {
    const P = this.player, cam = this.camera, S = this.story, M = this.monster;
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    this.doors.update(dt, cam.position, this.building.showBack);
    this.props.update(dt, P.pos, cam.position);
    this.wardrobes.update(dt, cam.position);
    if (this.hideDoorCloseT > 0) { this.hideDoorCloseT -= dt; if (this.hideDoorCloseT <= 0 && this.hidingIn) this.hidingIn.target = 0; }
    // tick hard-mode 10s wardrobe rhythm check
    if (this.rhythm?.active) {
      const r = this.rhythm;
      r.cursor += r.dir * r.speed * dt;
      if (r.cursor >= 1) { r.cursor = 1; r.dir = -1; }
      else if (r.cursor <= 0) { r.cursor = 0; r.dir = 1; }
      if (r.flashT > 0) { r.flashT -= dt; if (r.flashT <= 0) r.flash = null; }
      r.timeLeft -= dt;
      if (r.timeLeft <= 0) {
        this.rhythm = null;
        this.yankOut();
      }
    }
    // update bare-hand held prop spring follow
    if (this.handProp) {
      const hp = this.handProp;
      if (hp.gone || !hp.body || this.gun.owned || this.hidingIn) this.dropHand();
      else {
        const want = cam.position.clone().addScaledVector(dir, 0.85).add(new THREE.Vector3(0, -0.18, 0));
        const cur = hp.body.translation();
        const dx = want.x - cur.x, dy = want.y - cur.y, dz = want.z - cur.z;
        if (dx * dx + dy * dy + dz * dz > 6.5) this.dropHand();
        else hp.body.setLinvel({ x: dx * 12, y: dy * 12, z: dz * 12 }, true);
      }
    }
    // pick hiding wardrobe or liftable bare-hand prop when not busy
    this.hideFocus = null; this.handTarget = null; this.handPrompt = null;
    if (!this.busy && !this.finale.active && !this.hidingIn) {
      if (!this.story.focus && !this.handProp) {
        const w = this.wardrobes.pick(cam.position, dir, 2.35);
        if (w) this.hideFocus = w;
      }
      if (!this.gun.owned && !this.story.focus && !this.hideFocus && !this.handProp) {
        let bt = 2.4;
        for (const p of this.props.list) {
          if (p.gone || !p.body || p.tag === 'fuse' || p.tag === 'balloon') continue;
          if (p.p.distanceToSquared(cam.position) > 9) continue;
          const t = rayBox(cam.position, dir, this.props.bounds(p), 0.08);
          if (t !== null && t < bt) { bt = t; this.handTarget = p; }
        }
        if (this.handTarget) {
          const d = PROPS[this.handTarget.type];
          this.handPrompt = d.mass > 14 ? '太重（徒手搬不动）' : `拿起 / 左键捡起 · 右键放下`;
        }
      }
    }
    S.update(dt, P.pos, cam.position, dir);
    if (this.finale.active) this.ride(dt);
    this.watchDummy(dt);
    if (S.mode === 'story' && !this.finale.active) {
      if (M.alive) {
        if (!this.busy) {
          M.hear(P.pos, P.noise, dt, P.sneaking);
        }
        M.update(dt, P.pos, cam.position);
        this.muffleT -= dt; if (this.muffleT <= 0) { this.muffleT = 0.3; const d = M.pos.distanceTo(P.pos), q = d < 34 ? this.nav.path(M.pos, P.pos, 44, M.wall) : null; this.muffle = !q ? 1 : Math.min(0.6, Math.max(0, q.len - d) / 14); }
        this.audio.beast(M.alive ? M.body.headWorld : null, M.mood, this.muffle);
        if (!this.met && M.pos.distanceTo(P.pos) < 16 && Math.abs(M.pos.y - P.pos.y) < 1.5) { this.met = true; this.onMessage('有东西在附近。站着别动就不会发出声音，但别撞进它怀里。', true); }
      }
    }
    else if (!this.finale.active) this.audio.beast(null, 'mute', 0);
    if (this.scareT >= 0) this.scare(dt);
    const near = M.alive && !['held', 'air', 'down'].includes(M.state) ? Math.max(0, 1 - M.pos.distanceTo(P.pos) / 11) * (Math.abs(M.pos.y - P.pos.y) < 1.8 ? 1 : 0.2) : 0;
    this.fear += ((this.scareT >= 0 ? 1 : near * (M.state === 'chase' ? 1 : M.state === 'agony' ? 0.15 : 0.55)) - this.fear) * Math.min(1, dt * 4);
    this.audio.heart(dt, this.scareT >= 0 ? 0 : this.fear);
    const F = this.finale, walk = P.onGround ? Math.hypot(P.vel.x, P.vel.z) : 0, show = (!this.busy || (F.active && F.id === 'quiet' && !F.shot)) && this.tpK < 0.3;
    this.gun.update(this.busy && !F.active ? 0 : dt, cam, walk); this.gun.group.visible = this.gun.group.visible && show;
    this.audio.gunHum(this.gun.held ? 1 : this.gun.pulling ? 0.7 : 0);
    this.alarmT = Math.max(0, this.alarmT - dt); if (this.state.walk !== F.walking) this.set({ walk: F.walking });
    if (this.shake > 0.01) { this.shake *= Math.exp(-dt * 7); const q = this.shake * 0.02; cam.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler((Math.random() - 0.5) * q, (Math.random() - 0.5) * q, (Math.random() - 0.5) * q * 1.6))); cam.updateMatrixWorld(); }
  }

  /** the last ride: the car carries the player, the finale directs his head */
  private ride(dt: number) {
    const F = this.finale, P = this.player, cam = this.camera, c = this.story.cabin.position;
    F.update(dt); if (!F.active) return; P.pos.add(this.story.cabinDelta);
    if (!F.free) { P.pos.x += (c.x + F.stand[0] - P.pos.x) * Math.min(1, dt * 5); P.pos.z += (c.z + F.stand[1] - P.pos.z) * Math.min(1, dt * 5); } P.roll = F.roll * 0.8;
    if (F.aim && !F.shot) {
      const e = cam.position, a = F.aim, k = Math.min(1, dt * F.pull); let dy = Math.atan2(-(a.x - e.x), -(a.z - e.z)) - P.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      P.yaw += dy * k; P.pitch += (Math.atan2(a.y - e.y, Math.hypot(a.x - e.x, a.z - e.z)) - P.pitch) * k;
    }
    P.apply(cam); if (F.eyeDrop > 0) { cam.position.y -= F.eyeDrop; cam.updateMatrixWorld(); }
    if (F.shake > 0.01) { cam.position.x += (Math.random() - 0.5) * 0.05 * F.shake; cam.position.y += (Math.random() - 0.5) * 0.06 * F.shake; cam.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler((Math.random() - 0.5) * 0.04 * F.shake, (Math.random() - 0.5) * 0.04 * F.shake, (Math.random() - 0.5) * 0.05 * F.shake))); cam.updateMatrixWorld(); }
  }

  /** the mannequin at the corner turns towards you, but never while you are looking */
  private watchDummy(dt: number) {
    this.earT -= dt; if (this.earT > 0) return; this.earT = 0.4;
    const P = this.player.pos, cam = this.camera, look = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    for (const p of this.props.list) {
      if (PROPS[p.type].name !== 'earman' || p.gone || p.held || !p.body || !p.body.isSleeping()) continue;
      const v = p.p.clone().sub(cam.position), d = v.length(); if (d > 13 || d < 1.1 || Math.abs(p.p.y - P.y - 0.9) > 1.2 || v.dot(look) / d > 0.35) continue;
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(p.q); if (up.y < 0.95) continue;
      const e = new THREE.Euler().setFromQuaternion(p.q, 'YXZ'), want = Math.atan2(P.x - p.p.x, P.z - p.p.z); let a = want - e.y; a = Math.atan2(Math.sin(a), Math.cos(a)); if (Math.abs(a) < 0.3) continue;
      p.q.setFromEuler(new THREE.Euler(0, want, 0)); p.body.setRotation(p.q, true); this.audio.impact('tick', p.p, 1.2, 3); this.props.refresh();
    }
  }

  /** own body, hands, and what the body holds when it is seen from outside */
  private embody(dt: number, on: boolean) {
    const P = this.player, H = this.human, F = this.finale, shot = F.active ? F.shot : null, out = !!shot || this.tpK > 0.3, st = this.state;
    const torch = st.flash && !F.active, lit = this.uniforms.uFlash.value as number, gun = this.gun.owned && !this.busy || (F.active && F.id === 'quiet');
    this.hands.update(on ? dt : 0, this.camera, { alarm: this.alarmT, torch, lit, gun, moving: P.onGround ? Math.hypot(P.vel.x, P.vel.z) : 0, hidden: out || !on || st.photo || (this.busy && !F.active) });
    H.root.visible = on && !st.photo && (!shot || F.showPlayer) && (this.scareT < 0 || out); this.tpGun.group.visible = this.tpTorch.group.visible = false; this.gun.muzzle = null;
    if (!H.root.visible) return;
    const up = new THREE.Vector3(0, 1, 0), fwd = new THREE.Vector3(-Math.sin(P.yaw), 0, -Math.cos(P.yaw)), rt = new THREE.Vector3(-fwd.z, 0, fwd.x), lookD = new THREE.Vector3(0, 0, -1).applyQuaternion(this.eyeQ), low = P.crouched * 0.42;
    probe(P.pos.x, P.pos.y + 1, P.pos.z, this.bodyLight); Props.lightUniforms(H.material, this.bodyLight); if (F.active) { const c = this.story.cabin.position; Props.lightUniforms(H.material, new Float32Array([c.x, c.y + 1.9, c.z, 0.55, 0, 0, 0, 0, 0.1, 0.5, 0, 1])); }
    let left: THREE.Vector3 | null = null, right: THREE.Vector3 | null = null;
    if (out && gun) {
      const g = this.tpGun.group; g.visible = true; g.position.copy(P.pos).addScaledVector(up, 1.2 - low + lookD.y * 0.18).addScaledVector(fwd, 0.36).addScaledVector(rt, 0.13); g.quaternion.copy(this.eyeQ); g.updateMatrixWorld(true);
      Props.lightUniforms(this.tpGun.body, this.bodyLight); Props.lightUniforms(this.tpGun.core, this.bodyLight); this.tpGun.set(this.gun.held || this.gun.pulling ? 1 : 0.2, this.gun.held || this.gun.pulling ? 9 : 3);
      right = g.localToWorld(new THREE.Vector3(0.01, -0.07, 0.2)); left = g.localToWorld(new THREE.Vector3(-0.11, -0.05, 0.05)); this.gun.muzzle = g.localToWorld(new THREE.Vector3(0, 0, -0.3));
    }
    if (out && torch) {
      const g = this.tpTorch.group; g.visible = true; g.position.copy(P.pos).addScaledVector(up, 1.22 - low + lookD.y * 0.2).addScaledVector(fwd, 0.42).addScaledVector(rt, -0.2); g.quaternion.copy(this.eyeQ); this.tpTorch.set(lit, this.bodyLight); g.updateMatrixWorld(true); left = g.localToWorld(new THREE.Vector3(-0.03, -0.02, 0.09));
    }
    if (this.hands.target) left = this.hands.target;
    if (F.active && F.leftGrip) left = F.leftGrip;
    if (F.active && F.rightGrip) right = F.rightGrip;
    H.update(dt, P.pos, P.yaw, { fp: !out, pitch: P.pitch, vel: F.active ? new THREE.Vector3() : P.vel, ground: P.onGround, flying: P.flying, crouch: P.crouched, run: P.running, left: out ? left : null, right: out ? right : null, hideL: torch || this.alarmT > 0 || gun || this.hands.busy, hideR: gun, leg: F.active ? F.leg : this.story.boot, sit: F.active ? F.sit : 0, brace: F.active ? F.brace : 0, sway: F.active ? F.sway : 0 });
  }

  /** where the picture is taken from: the eyes, over the shoulder, or a camera of the finale */
  private viewpoint(dt: number) {
    const cam = this.camera, F = this.finale, shot = F.active ? F.shot : null;
    const want = this.state.view === 'tp' && !F.active && this.scareT < 0 && !this.dead && !this.state.photo ? 1 : 0; this.tpK += (want - this.tpK) * Math.min(1, dt * 9); if (Math.abs(want - this.tpK) < 0.002) this.tpK = want;
    if (shot) {
      this.gun.group.visible = false; cam.position.copy(shot.eye); if (F.shake > 0.01) cam.position.add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.05 * F.shake)); cam.up.set(0, 1, 0); cam.lookAt(shot.at);
    } else if (this.tpK > 0.001) {
      const d = new THREE.Vector3(0, 0, -1).applyQuaternion(this.eyeQ), side = new THREE.Vector3(1, 0, 0).applyQuaternion(this.eyeQ), pivot = this.eyeP.clone().addScaledVector(side, 0.36 * this.tpK), aim = this.eyeP.clone().addScaledVector(d, 7);
      const s = this.props.ray(this.eyeP, side, 0.5); if (s < 0.5) pivot.copy(this.eyeP).addScaledVector(side, Math.max(0, s - 0.14) * this.tpK);
      const back = d.clone().multiplyScalar(-1).addScaledVector(new THREE.Vector3(0, 1, 0), 0.1).normalize(), free = Math.min(2.15, this.props.ray(pivot, back, 2.4) - 0.2); cam.position.copy(pivot).addScaledVector(back, Math.max(0.02, free) * this.tpK); cam.up.set(0, 1, 0); cam.lookAt(aim);
    }
    cam.updateMatrixWorld();
  }
  private frame() {
    const P = this.player, g = this.gun, F = this.finale, f = F.active ? F.focus : this.busy ? null : this.story.focus;
    const prompt = this.hidingIn
      ? '走出衣柜'
      : f?.label ?? (this.handProp ? '放下（左键扔出）' : this.hideFocus ? '躲进衣柜' : this.handPrompt);
    this.onFrame({
      stamina: P.stamina,
      exhausted: P.exhausted,
      noise: P.noise,
      prompt,
      gun: !g.owned || F.active ? 'none' : g.held ? 'held' : g.target && g.target.kind !== 'door' ? 'ready' : 'idle',
      carrying: !!this.handProp,
      hiding: !!this.hidingIn,
      rhythm: this.rhythm?.active ? {
        active: true,
        cursor: this.rhythm.cursor,
        zoneStart: this.rhythm.zoneStart,
        zoneEnd: this.rhythm.zoneEnd,
        progress: this.rhythm.progress,
        timeLeft: Math.max(0, this.rhythm.timeLeft),
        flash: this.rhythm.flash,
      } : null,
    });
  }
  private scare(dt: number) {
    this.scareT += dt; const P = this.player, cam = this.camera, t = this.scareT;
    if (!this.gentle) {
      const h = this.monster.body.headWorld, w = Math.atan2(-(h.x - P.pos.x), -(h.z - P.pos.z)); let dy = w - P.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); P.yaw += dy * Math.min(1, dt * 22);
      if (this.state.view === 'tp') this.set({ view: 'fp' }); const e = cam.position; P.pitch += (Math.atan2(h.y - e.y, Math.hypot(h.x - e.x, h.z - e.z)) - P.pitch) * Math.min(1, dt * 22);
      const m = this.monster.body, to = new THREE.Vector3(P.pos.x - m.pos.x, 0, P.pos.z - m.pos.z), L = to.length(); if (L > 0.8) m.pos.addScaledVector(to, (dt * 2.2) / L);
      P.yaw += (Math.random() - 0.5) * 0.035; P.pitch += (Math.random() - 0.5) * 0.035; this.hurt = Math.min(1, t * 1.6);
    }
    if (t > (this.gentle ? 0 : 1.05)) this.fadeTo = 0;
    if (t > (this.gentle ? 1.1 : 1.75)) this.wakeUp();
  }

  /** slow iris: closes in the rooms and next to the glowing wall, fully open at the photographer's corner */
  private targetExposure(inside: boolean) {
    const p = this.player.pos;
    if (inside) { if (p.z > -2.9 || p.z < -4.95) { const b = bayIndexAt(p.x), rw = rowAt(p.y + 0.5), l = p.z > -2.9 ? cellInfo(b, rw).light : backInfo(b, rw).light; return l > 0.2 ? 0.21 : 0.9; } return 0.34; }
    if (p.y > ROOF_Y - 1) { const c = this.story.cabin; return c.visible ? 1 - 0.62 * (1 - THREE.MathUtils.smoothstep(c.position.distanceTo(p), 0.9, 3.2)) : 1; }
    const k = Math.max(0, Math.min(1, (p.z - 1) / 19));
    return 0.42 + 0.58 * k * k * (3 - 2 * k);
  }

  /** deterministic still used by the automated comparison renders */
  still(o: { pos?: [number, number, number]; yaw?: number; pitch?: number; fov?: number; flash?: boolean; time?: number; exact?: boolean }) {
    this.manual = true; this.fade = this.fadeTo = 1; this.dynamicRes = false;
    const P = this.player;
    P.toReference();
    if (o.pos) { P.pos.set(...o.pos); P.roll = 0; }
    if (o.yaw !== undefined) P.yaw = (o.yaw * Math.PI) / 180;
    if (o.pitch !== undefined) P.pitch = (o.pitch * Math.PI) / 180;
    this.state = { ...this.state, phase: 'menu', photo: false, flash: !!o.flash }; this.gun.equip(false);
    this.uniforms.uFlash.value = o.flash ? 1 : 0;
    this.time = o.time ?? 20;
    P.apply(this.camera);
    this.flashLag.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.camera.fov = o.fov ?? REF_CAMERA.vfov; this.fov = this.camera.fov;
    this.camera.updateProjectionMatrix();
    this.building.update(this.camera.position, true); this.props.refresh(); this.doors.invalidate();
    for (let i = 0; i < 3; i++) this.props.update(0, P.pos, this.camera.position);
    this.pipeline.exposure = this.targetExposure(P.pos.z < -0.2 && P.pos.y < ROOF_Y - 0.5);
    this.tick(0, 0);
  }

  dispose() { cancelAnimationFrame(this.raf); this.cleanup.forEach((f) => f()); this.pipeline?.dispose(); this.renderer.dispose(); }
}
export { PLATFORM };
export type { Solid };
