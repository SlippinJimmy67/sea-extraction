/**
 * OWNER: gameplay worker. Boat visuals behind the `BoatView` interface, keyed by boat type.
 * `createBoatView()` is the single swap point for real models (manifest keys boat_raft, boat_skiff, ...).
 * Placeholders are lofted hulls generated from the same hull profile the physics uses (shared/boats.ts).
 */
import * as THREE from 'three';
import { loadAsset } from '../assets/loader';
import type { AssetKey } from '../assets/manifest';
import { OCEAN_MASK_ORDER, OCEAN_MASK_REF } from '../render/ocean';
import { gunwaleY, BOATS, deckHalfLength, deckHalfWidth, hullHalfBeam, type BoatDef, type BoatType } from '@shared/boats';

export interface BoatViewState { throttle: number; steer: number; speed: number; }
export interface BoatView {
  readonly object3d: THREE.Object3D;
  readonly type: BoatType;
  update(dt: number, s: BoatViewState): void;
  dispose(): void;
}

/** The single swap point for boat models: the real `boat_*` model, with the lofted placeholder until it loads. */
export function createBoatView(type: BoatType): BoatView {
  return new ModelBoat(type);
}

const maskMat = new THREE.MeshBasicMaterial({
  colorWrite: false, depthWrite: false, depthTest: true, side: THREE.DoubleSide,
  stencilWrite: true, stencilRef: OCEAN_MASK_REF, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
});
const maskGeos = new Map<BoatType, THREE.BufferGeometry>();
/**
 * Invisible cap over the hull opening at gunwale height (shared hull lines, 2 cm inside the planking). Drawn before
 * the ocean, it stamps the stencil so the sea is not drawn through the boat: decks below a passing crest stay dry.
 */
function waterMask(def: BoatDef): THREE.Mesh | null {
  if (!def.lines) return null; // log raft: open to the sea by design
  let g = maskGeos.get(def.type);
  if (!g) {
    const N = 40; const pos: number[] = []; const idx: number[] = [];
    for (let i = 0; i <= N; i++) {
      const z = -def.length / 2 + (def.length * i) / N * 0.999;
      const hb = Math.max(0, hullHalfBeam(def, z) - 0.02), y = gunwaleY(def, z);
      pos.push(-hb, y, z, hb, y, z);
      if (i < N) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    }
    g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
    maskGeos.set(def.type, g);
  }
  const m = new THREE.Mesh(g, maskMat); m.renderOrder = OCEAN_MASK_ORDER; m.frustumCulled = false; m.name = 'waterMask';
  return m;
}

/**
 * boat_* models are authored with the origin on the design waterline and +Z bow, from the same hull lines as
 * shared/boats.ts, so they go in unscaled at the sim pose.
 */
class ModelBoat implements BoatView {
  readonly object3d = new THREE.Group();
  private placeholder: ProceduralBoat | null;
  private disposed = false;
  private model: THREE.Object3D | null = null;
  constructor(readonly type: BoatType) {
    this.placeholder = new ProceduralBoat(BOATS[type]);
    this.object3d.add(this.placeholder.object3d);
    const mask = waterMask(BOATS[type]); if (mask) this.object3d.add(mask);
    loadAsset(`boat_${type}` as AssetKey).then((m) => {
      if (this.disposed) return;
      this.placeholder?.dispose(); this.placeholder = null;
      this.model = m.root; this.object3d.add(m.root);
    }, (e) => console.warn('[boat] model load failed', type, e));
  }
  update(dt: number, s: BoatViewState): void { this.placeholder?.update(dt, s); }
  dispose(): void { this.disposed = true; this.placeholder?.dispose(); this.object3d.removeFromParent(); void this.model; }
}

// ---------- shared materials / textures ----------
const matCache = new Map<string, THREE.MeshStandardMaterial>();
function mat(color: string, rough = 0.8, metal = 0, extra: Partial<THREE.MeshStandardMaterialParameters> = {}): THREE.MeshStandardMaterial {
  const key = `${color}|${rough}|${metal}|${JSON.stringify(extra)}`;
  let m = matCache.get(key);
  if (!m) { m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra }); matCache.set(key, m); }
  return m;
}
let plankTex: THREE.Texture | null = null;
function plankTexture(): THREE.Texture {
  if (plankTex) return plankTex;
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  const g = c.getContext('2d')!;
  const tones = ['#8a6a48', '#7d5f40', '#94724e', '#735637', '#86664a'];
  const n = 8; const w = 256 / n;
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < n; i++) {
    g.fillStyle = tones[i % tones.length]; g.fillRect(i * w, 0, w, 256);
    for (let k = 0; k < 14; k++) { g.fillStyle = `rgba(40,25,15,${0.05 + rnd() * 0.08})`; g.fillRect(i * w + rnd() * w, rnd() * 256, 1 + rnd() * 2, 20 + rnd() * 80); }
    g.fillStyle = 'rgba(30,20,12,0.65)'; g.fillRect(i * w, 0, 2, 256);
    const seam = rnd() * 256; g.fillRect(i * w, seam, w, 2);
  }
  plankTex = new THREE.CanvasTexture(c);
  plankTex.wrapS = plankTex.wrapT = THREE.RepeatWrapping; plankTex.colorSpace = THREE.SRGBColorSpace;
  plankTex.anisotropy = 4;
  return plankTex;
}
function deckMat(): THREE.MeshStandardMaterial {
  let m = matCache.get('deck');
  if (!m) { m = new THREE.MeshStandardMaterial({ map: plankTexture(), roughness: 0.9, side: THREE.DoubleSide }); matCache.set('deck', m); }
  return m;
}

interface Paint { top: string; stripe: string; bottom: string; sheerRise: number; n: number; plank: boolean; }
const PAINT: Record<BoatType, Paint> = {
  raft: { top: '#7a5c3e', stripe: '#7a5c3e', bottom: '#5a4430', sheerRise: 0, n: 3, plank: true },
  skiff: { top: '#4f8784', stripe: '#d8d0bc', bottom: '#7b3a2a', sheerRise: 0.22, n: 2.6, plank: true },
  trawler: { top: '#2f5f6a', stripe: '#dcd4c0', bottom: '#7a3426', sheerRise: 0.45, n: 3.2, plank: true },
  runner: { top: '#d9d2c2', stripe: '#a3442c', bottom: '#33383d', sheerRise: 0.12, n: 2.2, plank: false },
  tug: { top: '#3a3f3c', stripe: '#b8562e', bottom: '#5d2a20', sheerRise: 0.55, n: 3.6, plank: false },
};

function hash(i: number): number { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

/** Loft a hull from the shared half-beam profile. Returns hull geometry with weathered vertex colors. */
function hullGeometry(def: BoatDef, paint: Paint): THREE.BufferGeometry {
  const N = 40, K = 9;
  const L = def.length;
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const cTop = new THREE.Color(paint.top), cStripe = new THREE.Color(paint.stripe), cBot = new THREE.Color(paint.bottom);
  const c = new THREE.Color();
  const sheerAt = (s: number) => def.freeboard + paint.sheerRise * s * s;
  const keelAt = (s: number) => { const u = Math.max(0, (s - 0.55) / 0.45); return -def.draft + u * u * (def.draft + def.freeboard * 0.5); };
  const ring = (s: number, side: number, out: number[][]) => {
    const z = (s - 0.5) * L; const hb = hullHalfBeam(def, Math.min(z, L / 2 - 1e-4));
    const keel = keelAt(s), sheer = sheerAt(s);
    for (let j = 0; j <= K; j++) {
      const th = (j / K) * Math.PI / 2;
      const x = hb * Math.pow(Math.sin(th), 2 / paint.n);
      const y = sheer - (sheer - keel) * Math.pow(Math.cos(th), 2 / paint.n);
      out.push([side * x, y, z]);
    }
  };
  const colorFor = (y: number, i: number) => {
    if (y < -0.04) c.copy(cBot); else if (y < 0.09) c.copy(cStripe); else c.copy(cTop);
    if (paint.plank && y > 0.09) { const band = Math.floor((y - 0.09) / 0.17); if (band % 2) c.multiplyScalar(0.9); }
    c.multiplyScalar(0.88 + hash(i) * 0.16);
    return c;
  };
  for (const side of [1, -1]) {
    const base = pos.length / 3;
    for (let i = 0; i <= N; i++) {
      const s = i / N; const r: number[][] = []; ring(s, side, r);
      r.forEach((p, j) => { pos.push(p[0], p[1], p[2]); const cc = colorFor(p[1], i * 31 + j + (side > 0 ? 0 : 7)); col.push(cc.r, cc.g, cc.b); });
    }
    for (let i = 0; i < N; i++) for (let j = 0; j < K; j++) {
      const a = base + i * (K + 1) + j, b = a + K + 1;
      if (side > 0) idx.push(a, b, a + 1, b, b + 1, a + 1); else idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  // Transom (stern plate): fan between the two stern rings.
  {
    const r1: number[][] = [], r2: number[][] = []; ring(0, 1, r1); ring(0, -1, r2);
    const center = pos.length / 3; const cy = (keelAt(0) + sheerAt(0)) / 2;
    pos.push(0, cy, -L / 2); const cc = new THREE.Color(paint.top).multiplyScalar(0.8); col.push(cc.r, cc.g, cc.b);
    const start = pos.length / 3;
    for (const p of [...r1.slice().reverse(), ...r2]) { pos.push(p[0], p[1], p[2]); const k = colorFor(p[1], 999).multiplyScalar(0.85); col.push(k.r, k.g, k.b); }
    const cnt = r1.length + r2.length;
    for (let i = 0; i < cnt - 1; i++) idx.push(center, start + i + 1, start + i);
    idx.push(center, start, start + cnt - 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

function deckGeometry(def: BoatDef, y: number, inset = 0): THREE.BufferGeometry {
  const hl = deckHalfLength(def) - inset; const pts: THREE.Vector2[] = [];
  const M = 24;
  for (let i = 0; i <= M; i++) { const z = -hl + (2 * hl * i) / M; pts.push(new THREE.Vector2(Math.max(0.02, deckHalfWidth(def, z) - inset), -z)); }
  for (let i = M; i >= 0; i--) { const z = -hl + (2 * hl * i) / M; pts.push(new THREE.Vector2(-Math.max(0.02, deckHalfWidth(def, z) - inset), -z)); }
  const g = new THREE.ShapeGeometry(new THREE.Shape(pts));
  g.rotateX(-Math.PI / 2); g.translate(0, y, 0);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 1.4, uv.getY(i) / 2.2);
  return g;
}

function railCurve(def: BoatDef, paint: Paint, yOff = 0): THREE.CatmullRomCurve3 {
  const pts: THREE.Vector3[] = []; const L = def.length; const M = 18;
  const sheer = (s: number) => def.freeboard + paint.sheerRise * s * s + yOff;
  for (let i = 0; i <= M; i++) { const s = i / M; const z = (s - 0.5) * L * 0.995; pts.push(new THREE.Vector3(hullHalfBeam(def, z), sheer(s), z)); }
  for (let i = M - 1; i >= 0; i--) { const s = i / M; const z = (s - 0.5) * L * 0.995; pts.push(new THREE.Vector3(-hullHalfBeam(def, z), sheer(s), z)); }
  return new THREE.CatmullRomCurve3(pts, false, 'centripetal');
}

class ProceduralBoat implements BoatView {
  readonly object3d = new THREE.Group();
  readonly type: BoatType;
  private geos: THREE.BufferGeometry[] = [];
  private motor: THREE.Object3D | null = null;
  private wheel: THREE.Object3D | null = null;
  private sail: THREE.Mesh | null = null;
  private sailBase: Float32Array | null = null;
  private t = 0;

  constructor(private def: BoatDef) {
    this.type = def.type;
    if (def.type === 'raft') this.buildRaft(); else this.buildHull();
    this.object3d.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  }

  private add(g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = this.object3d): THREE.Mesh {
    this.geos.push(g); const o = new THREE.Mesh(g, m); o.position.set(x, y, z); parent.add(o); return o;
  }
  private box(w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number, parent?: THREE.Object3D) { return this.add(new THREE.BoxGeometry(w, h, d), m, x, y, z, parent); }
  private cyl(rt: number, rb: number, h: number, m: THREE.Material, x: number, y: number, z: number, parent?: THREE.Object3D, seg = 12) { return this.add(new THREE.CylinderGeometry(rt, rb, h, seg), m, x, y, z, parent); }

  private buildRaft(): void {
    const d = this.def; const n = 7; const r = d.beam / n / 2;
    const logMats = ['#7d6045', '#6f5440', '#86684a', '#745a3f'].map((c) => mat(c, 0.95));
    for (let i = 0; i < n; i++) {
      const x = -d.beam / 2 + r + i * 2 * r; const len = d.length * (0.9 + hash(i) * 0.1);
      const log = this.cyl(r * 1.02, r * 0.95, len, logMats[i % logMats.length], x, d.deckY - r, (hash(i + 3) - 0.5) * 0.15, undefined, 9);
      log.rotation.x = Math.PI / 2; log.rotation.y = (hash(i + 9) - 0.5) * 0.04;
    }
    const lash = mat('#5b4a35', 1);
    for (const z of [-d.length * 0.36, 0, d.length * 0.36]) {
      this.box(d.beam * 1.04, 0.07, 0.16, mat('#6a4e35', 0.95), 0, d.deckY + 0.02, z);
      for (const x of [-d.beam * 0.42, d.beam * 0.42]) this.box(0.05, 0.12, 0.2, lash, x, d.deckY - 0.02, z);
    }
    // Mast + patched sail
    const mast = this.cyl(0.05, 0.065, 2.6, mat('#6b4f37', 0.9), 0, d.deckY + 1.3, 0.55);
    void mast;
    for (const y of [0.62, 2.47]) this.cyl(0.035, 0.035, 1.6, mat('#6b4f37', 0.9), 0, d.deckY + y, 0.55).rotation.z = Math.PI / 2;
    const sg = new THREE.PlaneGeometry(1.5, 1.8, 8, 8);
    sg.translate(0, d.deckY + 1.55, 0.6);
    const sc = new Float32Array(sg.attributes.position.count * 3);
    const cA = new THREE.Color('#d6cab0'), cB = new THREE.Color('#b9a888'), cP = new THREE.Color('#9b5a3c');
    for (let i = 0; i < sg.attributes.position.count; i++) {
      const x = sg.attributes.position.getX(i), y = sg.attributes.position.getY(i);
      const patch = x > 0.15 && x < 0.6 && y > d.deckY + 1.7 && y < d.deckY + 2.2;
      const cc = patch ? cP : ((Math.floor((y - d.deckY) / 0.45) % 2) ? cA : cB);
      sc.set([cc.r, cc.g, cc.b], i * 3);
    }
    sg.setAttribute('color', new THREE.BufferAttribute(sc, 3));
    this.sail = this.add(sg, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide }));
    this.sailBase = (sg.attributes.position.array as Float32Array).slice();
    // Steering oar at the stern + a crate and a coil of rope
    const oar = this.cyl(0.03, 0.03, 2.2, mat('#7a5a3c', 0.9), 0.3, d.deckY + 0.15, -d.length / 2 - 0.3);
    oar.rotation.x = Math.PI / 2 - 0.35; this.motor = oar;
    this.box(0.45, 0.35, 0.45, mat('#8a6c46', 0.9), -0.7, d.deckY + 0.18, -0.9);
    const rope = this.add(new THREE.TorusGeometry(0.18, 0.045, 6, 14), mat('#b09a6c', 1), 0.75, d.deckY + 0.05, -0.2);
    rope.rotation.x = Math.PI / 2;
  }

  private buildHull(): void {
    const d = this.def; const p = PAINT[d.type];
    this.add(hullGeometry(d, p), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: d.type === 'runner' ? 0.45 : 0.75, side: THREE.DoubleSide }));
    // Deck / floorboards
    this.add(deckGeometry(d, d.deckY), deckMat());
    // Gunwale rail
    const railMat = mat(d.type === 'tug' ? '#2a2d2b' : d.type === 'runner' ? '#c9c2b2' : '#6e5136', 0.7, d.type === 'tug' ? 0.3 : 0);
    this.add(new THREE.TubeGeometry(railCurve(d, p, 0.02), 80, d.type === 'tug' ? 0.09 : 0.045, 6, false), railMat);
    const L = d.length;
    switch (d.type) {
      case 'skiff': {
        // thwart (bench), outboard motor w/ tiller, bow cleat
        this.box(d.beam * 0.86, 0.06, 0.32, mat('#86684a', 0.9), 0, 0.34, 0.25);
        this.box(d.beam * 0.7, 0.06, 0.3, mat('#86684a', 0.9), 0, 0.34, -1.75);
        const motor = new THREE.Group(); motor.position.set(0, d.freeboard + 0.05, -L / 2 - 0.05); this.object3d.add(motor);
        this.box(0.32, 0.38, 0.42, mat('#3d4143', 0.55, 0.3), 0, 0.2, -0.12, motor);
        this.box(0.34, 0.08, 0.44, mat('#a24a2c', 0.6, 0.1), 0, 0.42, -0.12, motor);
        this.cyl(0.05, 0.05, 0.9, mat('#2f3133', 0.5, 0.4), 0, -0.4, -0.2, motor);
        const tiller = this.cyl(0.025, 0.025, 0.7, mat('#2f3133', 0.5, 0.4), 0, 0.25, 0.25, motor); tiller.rotation.x = Math.PI / 2 - 0.2;
        this.motor = motor;
        this.box(0.6, 0.25, 0.5, mat('#6a5a41', 0.95), -0.25, d.deckY + 0.12, 1.2); // gear sack / crate
        break;
      }
      case 'trawler': {
        const o = d.obstacles[0];
        const cab = new THREE.Group(); cab.position.set(o.x, d.deckY, o.z); this.object3d.add(cab);
        const wall = mat('#d8cfbb', 0.8), trim = mat('#2f5f6a', 0.7), glass = mat('#1d2a30', 0.15, 0.4);
        this.box(o.hx * 2, 1.7, o.hz * 2, wall, 0, 0.85, 0, cab);
        this.box(o.hx * 2 + 0.3, 0.1, o.hz * 2 + 0.4, trim, 0, 1.75, 0, cab);
        this.box(o.hx * 2 + 0.02, 0.45, o.hz * 1.3, glass, 0, 1.25, 0.05, cab);
        this.box(o.hx * 1.5, 0.45, o.hz * 2 + 0.02, glass, 0, 1.25, 0, cab);
        // wheel on the aft wall
        const wh = new THREE.Group(); wh.position.set(0, d.deckY + 1.15, o.z - o.hz - 0.08); this.object3d.add(wh);
        this.add(new THREE.TorusGeometry(0.28, 0.03, 6, 16), mat('#5a3e28', 0.8), 0, 0, 0, wh);
        for (let k = 0; k < 4; k++) { const sp = this.box(0.03, 0.62, 0.03, mat('#5a3e28', 0.8), 0, 0, 0, wh); sp.rotation.z = (k * Math.PI) / 4; }
        this.wheel = wh;
        // mast + boom, stern gantry, net pile, life ring
        this.cyl(0.07, 0.09, 4.2, mat('#5b4634', 0.85), 0, d.deckY + 2.1 + 1.7, o.z + 0.2);
        const boom = this.cyl(0.05, 0.05, 3.2, mat('#5b4634', 0.85), 0, d.deckY + 2.4, -1.2); boom.rotation.x = Math.PI / 2 - 0.25;
        for (const x of [-1.2, 1.2]) this.cyl(0.06, 0.06, 2.2, mat('#7a3a2a', 0.6, 0.4), x, d.deckY + 1.1, -L / 2 + 0.5);
        this.cyl(0.05, 0.05, 2.5, mat('#7a3a2a', 0.6, 0.4), 0, d.deckY + 2.2, -L / 2 + 0.5).rotation.z = Math.PI / 2;
        const net = this.add(new THREE.SphereGeometry(0.7, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), mat('#4f6b5c', 1), 0.6, d.deckY, -2.0); net.scale.set(1.2, 0.5, 0.9);
        const ring = this.add(new THREE.TorusGeometry(0.3, 0.07, 8, 16), mat('#b8502e', 0.7), o.hx + 0.01, d.deckY + 1.1, o.z); ring.rotation.y = Math.PI / 2;
        break;
      }
      case 'runner': {
        const con = mat('#e2dccd', 0.5);
        this.box(1.6, 0.75, 0.7, con, 0, d.deckY + 0.38, 0.2);
        const ws = this.box(1.7, 0.45, 0.05, mat('#26343b', 0.1, 0.2, { transparent: true, opacity: 0.55 }), 0, d.deckY + 0.95, 0.5); ws.rotation.x = -0.5;
        for (const x of [-0.45, 0.45]) { this.box(0.5, 0.18, 0.5, mat('#3b3633', 0.8), x, d.deckY + 0.4, -0.6); this.box(0.5, 0.5, 0.1, mat('#3b3633', 0.8), x, d.deckY + 0.65, -0.88); }
        const wh = new THREE.Group(); wh.position.set(0.45, d.deckY + 0.85, 0.15); wh.rotation.x = -0.9; this.object3d.add(wh);
        this.add(new THREE.TorusGeometry(0.17, 0.025, 6, 16), mat('#222', 0.6), 0, 0, 0, wh); this.wheel = wh;
        const motor = new THREE.Group(); motor.position.set(0, d.freeboard, -L / 2 - 0.05); this.object3d.add(motor);
        for (const x of [-0.35, 0.35]) { this.box(0.34, 0.5, 0.45, mat('#1f2224', 0.4, 0.3), x, 0.15, -0.15, motor); this.cyl(0.05, 0.05, 0.8, mat('#1f2224', 0.4, 0.4), x, -0.45, -0.22, motor); }
        this.motor = motor;
        break;
      }
      case 'tug': {
        const o = d.obstacles[0];
        const steel = mat('#4b5650', 0.6, 0.45), dark = mat('#262a28', 0.6, 0.4), glass = mat('#1b252a', 0.15, 0.5), rust = mat('#8a4a2c', 0.8, 0.2);
        const wh = new THREE.Group(); wh.position.set(o.x, d.deckY, o.z); this.object3d.add(wh);
        this.box(o.hx * 2, 2.1, o.hz * 2, steel, 0, 1.05, 0, wh);
        this.box(o.hx * 2 + 0.25, 0.14, o.hz * 2 + 0.25, dark, 0, 2.15, 0, wh);
        this.box(o.hx * 2 + 0.02, 0.5, o.hz * 1.4, glass, 0, 1.55, 0.05, wh);
        this.box(o.hx * 1.6, 0.5, o.hz * 2 + 0.02, glass, 0, 1.55, 0, wh);
        this.box(o.hx * 2 + 0.03, 0.12, o.hz * 2 + 0.03, rust, 0, 0.12, 0, wh);
        const fun = this.cyl(0.38, 0.45, 1.6, dark, 0, d.deckY + 2.2 + 0.8, o.z - o.hz * 0.4); void fun;
        this.cyl(0.4, 0.4, 0.3, rust, 0, d.deckY + 3.4, o.z - o.hz * 0.4);
        // tire fenders along both sides
        for (const side of [1, -1]) for (let k = 0; k < 5; k++) {
          const z = -L / 2 + 1.4 + k * (L - 3) / 4; const t = this.add(new THREE.TorusGeometry(0.28, 0.11, 8, 14), mat('#1b1b1b', 0.95), side * (hullHalfBeam(d, z) + 0.06), d.freeboard * 0.55, z);
          t.rotation.y = Math.PI / 2;
        }
        for (const z of [-L / 2 + 0.9, L / 2 - 1.6]) for (const x of [-0.8, 0.8]) this.cyl(0.09, 0.11, 0.35, dark, x, d.deckY + 0.17, z);
        const whl = new THREE.Group(); whl.position.set(0, d.deckY + 1.3, o.z - o.hz - 0.08); this.object3d.add(whl);
        this.add(new THREE.TorusGeometry(0.3, 0.035, 6, 16), mat('#5a3e28', 0.8), 0, 0, 0, whl); this.wheel = whl;
        break;
      }
    }
  }

  update(dt: number, s: BoatViewState): void {
    this.t += dt;
    if (this.motor) {
      if (this.def.type === 'raft') this.motor.rotation.z = s.steer * 0.5;
      else this.motor.rotation.y = s.steer * 0.45;
    }
    if (this.wheel) this.wheel.rotation.z = -s.steer * 2.2;
    if (this.sail && this.sailBase) {
      const pos = this.sail.geometry.attributes.position as THREE.BufferAttribute; const a = pos.array as Float32Array; const b = this.sailBase;
      const billow = 0.15 + Math.min(1, s.speed / 4) * 0.2;
      for (let i = 0; i < pos.count; i++) {
        const x = b[i * 3], y = b[i * 3 + 1];
        const u = (x + 0.75) / 1.5; const prof = Math.sin(u * Math.PI);
        a[i * 3 + 2] = b[i * 3 + 2] + prof * billow + Math.sin(this.t * 3 + x * 3 + y * 2) * 0.025 * prof;
      }
      pos.needsUpdate = true;
    }
  }

  dispose(): void { for (const g of this.geos) g.dispose(); this.object3d.removeFromParent(); }
}
