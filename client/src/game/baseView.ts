/**
 * OWNER: progression worker (round 3). 3D of the homestead bases (GDD §8) from the server's base states:
 *  - built parts at the shared/baseLayout.ts spots: palisade ring (L1 pointed logs, L2 planks + scrap sheets,
 *    L3 iron-clad panels), dock gate with an alarm horn, watchtower, vault shell around the stash chest
 *  - stations on every homestead: dockyard board on the dock, radio board by the shack (stencil signs)
 *  - fog dome over warded plots (owner offline / unclaimed), red beacon on a base under raid
 *  - sparks + hammer ticks at your bench while crafting
 * Procedural, merged per material per base (a handful of draw calls each).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { HOMESTEADS } from '@shared/pois';
import { baseLayout, WALL_H, type BaseLayout } from '@shared/baseLayout';
import { RAID, type BaseView } from '@shared/progression';
import { syncBaseColliders, clearBaseColliders } from '@shared/baseLayout';

const MAT = {
  wood: new THREE.MeshStandardMaterial({ color: 0x6f5236, roughness: 0.92, vertexColors: true }),
  dark: new THREE.MeshStandardMaterial({ color: 0x4a3626, roughness: 0.95, vertexColors: true }),
  rust: new THREE.MeshStandardMaterial({ color: 0x5c4a40, roughness: 0.85, metalness: 0.35, vertexColors: true }),
  iron: new THREE.MeshStandardMaterial({ color: 0x55605d, roughness: 0.62, metalness: 0.55, vertexColors: true }),
  brass: new THREE.MeshStandardMaterial({ color: 0xa8843f, roughness: 0.4, metalness: 0.8, vertexColors: true }),
  canvas: new THREE.MeshStandardMaterial({ color: 0xb9a888, roughness: 1, vertexColors: true }),
};
type MatKey = keyof typeof MAT;

/** Geometry bucket: pieces per material, merged into one mesh each. */
class Kit {
  private parts: Partial<Record<MatKey, THREE.BufferGeometry[]>> = {};
  private seed = 1;
  private rnd(): number { this.seed = (this.seed * 16807) % 2147483647; return this.seed / 2147483647; }
  constructor(seed: number) { this.seed = (seed % 2147483646) + 1; }
  add(mat: MatKey, g: THREE.BufferGeometry, m: THREE.Matrix4, tint = 0.12): void {
    g.applyMatrix4(m);
    const n = g.getAttribute('position').count; const c = new Float32Array(n * 3); const k = 1 - tint / 2 + this.rnd() * tint;
    c.fill(k); g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    if (g.index) { const ng = g.toNonIndexed(); g.dispose(); g = ng; }
    (this.parts[mat] ??= []).push(g);
  }
  box(mat: MatKey, w: number, h: number, d: number, m: THREE.Matrix4, tint?: number): void { this.add(mat, new THREE.BoxGeometry(w, h, d), m, tint); }
  cyl(mat: MatKey, r0: number, r1: number, h: number, m: THREE.Matrix4, seg = 6, tint?: number): void { this.add(mat, new THREE.CylinderGeometry(r1, r0, h, seg), m, tint); }
  build(): THREE.Group {
    const g = new THREE.Group();
    for (const [k, list] of Object.entries(this.parts) as [MatKey, THREE.BufferGeometry[]][]) {
      if (!list.length) continue;
      const geo = mergeGeometries(list, false); for (const x of list) x.dispose();
      if (!geo) continue; geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, MAT[k]); mesh.castShadow = true; mesh.receiveShadow = true; g.add(mesh);
    }
    return g;
  }
}

const M = new THREE.Matrix4(); const Q = new THREE.Quaternion(); const E = new THREE.Euler(); const S = new THREE.Vector3(1, 1, 1); const P = new THREE.Vector3();
/** World matrix: piece frame (x,y,z,yaw) then local offset (lx, ly, lz) + local rotation. */
function at(x: number, y: number, z: number, yaw: number, lx = 0, ly = 0, lz = 0, rx = 0, ry = 0, rz = 0): THREE.Matrix4 {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  P.set(x + lx * c + lz * s, y + ly, z - lx * s + lz * c);
  E.set(rx, yaw + ry, rz, 'YXZ'); Q.setFromEuler(E);
  return M.compose(P, Q, S).clone();
}

function buildWalls(k: Kit, L: BaseLayout, lvl: number): void {
  const H = WALL_H[lvl];
  L.walls.forEach((w, i) => {
    const len = w.len ?? 4;
    if (lvl === 1) {
      const n = Math.max(3, Math.round(len / 0.34));
      for (let j = 0; j < n; j++) {
        const lx = -len / 2 + (j + 0.5) * (len / n); const h = H * (0.9 + ((i * 7 + j * 13) % 5) * 0.04);
        k.cyl('wood', 0.16, 0.15, h, at(w.x, w.y - 0.25, w.z, w.yaw, lx, h / 2, 0, (j % 3 - 1) * 0.03, 0, 0));
        k.add('wood', new THREE.ConeGeometry(0.15, 0.4, 6), at(w.x, w.y - 0.25, w.z, w.yaw, lx, h + 0.2, 0));
      }
      k.box('dark', len, 0.12, 0.1, at(w.x, w.y, w.z, w.yaw, 0, H * 0.7, 0.18));
      k.box('dark', len, 0.12, 0.1, at(w.x, w.y, w.z, w.yaw, 0, H * 0.25, 0.18));
    } else if (lvl === 2) {
      for (const lx of [-len / 2 + 0.1, len / 2 - 0.1]) k.box('dark', 0.24, H + 0.4, 0.24, at(w.x, w.y - 0.2, w.z, w.yaw, lx, (H + 0.4) / 2, 0));
      for (let r = 0; r < 6; r++) k.box('wood', len, H / 6 - 0.04, 0.09, at(w.x, w.y, w.z, w.yaw, 0, (r + 0.5) * (H / 6), 0, 0, 0, ((i + r) % 3 - 1) * 0.012));
      if (i % 2 === 0) k.box('rust', len * 0.45, H * 0.5, 0.04, at(w.x, w.y, w.z, w.yaw, (i % 4 ? 0.4 : -0.5), H * 0.45, 0.08, 0, 0, (i % 3 - 1) * 0.05));
    } else {
      for (const lx of [-len / 2 + 0.08, len / 2 - 0.08]) k.box('iron', 0.18, H + 0.3, 0.18, at(w.x, w.y - 0.2, w.z, w.yaw, lx, (H + 0.3) / 2, 0));
      const n = Math.max(4, Math.round(len / 0.25));
      for (let j = 0; j < n; j++) k.box(j % 2 ? 'iron' : 'rust', len / n + 0.01, H, 0.07 + (j % 2) * 0.05, at(w.x, w.y, w.z, w.yaw, -len / 2 + (j + 0.5) * (len / n), H / 2, 0), 0.2);
      k.box('iron', len, 0.12, 0.3, at(w.x, w.y, w.z, w.yaw, 0, H, 0));
    }
  });
}

function buildGate(k: Kit, L: BaseLayout, lvl: number): void {
  const g = L.gate; const H = WALL_H[lvl] + 0.8; const half = (g.len ?? 6.6) / 2;
  const post: MatKey = lvl >= 3 ? 'iron' : 'dark';
  for (const sx of [-1, 1]) {
    k.box(post, 0.4, H + 0.6, 0.4, at(g.x, g.y - 0.3, g.z, g.yaw, sx * half, (H + 0.6) / 2, 0));
    // Leaves swung half-open inward (the gate is a choke + cover).
    const lw = half - 0.25; const leafMat: MatKey = lvl >= 3 ? 'iron' : lvl === 2 ? 'wood' : 'wood';
    const hinge = sx * (half - 0.2);
    const ang = sx * 1.05;
    const cx = hinge - sx * Math.cos(ang) * lw / 2, cz = -Math.sin(Math.abs(ang)) * lw / 2;
    k.box(leafMat, lw, H - 0.5, 0.12, at(g.x, g.y, g.z, g.yaw, cx, (H - 0.5) / 2 + 0.1, cz, 0, -ang, 0));
    if (lvl >= 2) k.box('rust', lw * 0.9, 0.14, 0.16, at(g.x, g.y, g.z, g.yaw, cx, H * 0.35, cz, 0, -ang, 0));
  }
  k.box(post, half * 2 + 0.6, 0.35, 0.45, at(g.x, g.y, g.z, g.yaw, 0, H + 0.2, 0));
  // Alarm horn on the lintel.
  k.add('brass', new THREE.ConeGeometry(0.28, 0.8, 10, 1, true), at(g.x, g.y, g.z, g.yaw, 0.6, H + 0.75, 0, 0, 0, Math.PI / 2));
  k.cyl('iron', 0.08, 0.08, 0.5, at(g.x, g.y, g.z, g.yaw, 0.3, H + 0.55, 0));
}

function buildTower(k: Kit, L: BaseLayout, lvl: number): void {
  const t = L.tower; const H = [0, 3.6, 5.4, 6.2][lvl];
  const leg: MatKey = lvl >= 3 ? 'iron' : 'dark'; const s = 1.1;
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) k.cyl(leg, 0.13, 0.11, H + 0.4, at(t.x, t.y - 0.3, t.z, t.yaw, sx * s * 1.12, (H + 0.4) / 2, sz * s * 1.12, sz * 0.04, 0, -sx * 0.04));
  for (const y of [H * 0.35, H * 0.7]) for (const r of [0, 1, 2, 3]) k.box('wood', 2.3, 0.1, 0.1, at(t.x, t.y, t.z, t.yaw + (r * Math.PI) / 2, 0, y, s * 1.12, 0, 0, (r % 2 ? 1 : -1) * 0.5));
  k.box('wood', 2.8, 0.14, 2.8, at(t.x, t.y, t.z, t.yaw, 0, H, 0));
  for (const r of [0, 1, 2, 3]) k.box(lvl >= 2 ? 'wood' : 'dark', 2.8, 0.9, 0.08, at(t.x, t.y, t.z, t.yaw + (r * Math.PI) / 2, 0, H + 0.5, 1.36), 0.18);
  // Ladder.
  for (const sx of [-0.22, 0.22]) k.box('dark', 0.06, H, 0.06, at(t.x, t.y, t.z, t.yaw, sx, H / 2, -1.55));
  for (let y = 0.4; y < H; y += 0.42) k.box('dark', 0.5, 0.05, 0.05, at(t.x, t.y, t.z, t.yaw, 0, y, -1.55));
  if (lvl >= 2) {
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) k.cyl('dark', 0.06, 0.06, 1.7, at(t.x, t.y, t.z, t.yaw, sx * 1.3, H + 0.85, sz * 1.3));
    k.add('canvas', new THREE.ConeGeometry(2.3, 1.1, 4), at(t.x, t.y, t.z, t.yaw + Math.PI / 4, 0, H + 2.2, 0));
  }
  if (lvl >= 3) {
    k.cyl('iron', 0.03, 0.03, 3.2, at(t.x, t.y, t.z, t.yaw, 1.1, H + 3.2, 1.1));
    k.box('brass', 0.5, 0.4, 0.5, at(t.x, t.y, t.z, t.yaw, -0.9, H + 1.2, 0.9));
  }
}

function buildVault(k: Kit, L: BaseLayout, lvl: number): void {
  const v = L.vault; const w = 1.6 + lvl * 0.15, d = 1.1 + lvl * 0.1, h = 1.1 + lvl * 0.2;
  const m: MatKey = lvl >= 3 ? 'brass' : 'iron';
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) k.box(m, 0.1, h, 0.1, at(v.x, v.y, v.z, v.yaw, sx * w / 2, h / 2, sz * d / 2));
  for (const y of lvl >= 2 ? [0.08, h / 2, h] : [0.08, h]) {
    k.box('iron', w, 0.07, 0.07, at(v.x, v.y, v.z, v.yaw, 0, y, d / 2)); k.box('iron', w, 0.07, 0.07, at(v.x, v.y, v.z, v.yaw, 0, y, -d / 2));
    k.box('iron', 0.07, 0.07, d, at(v.x, v.y, v.z, v.yaw, w / 2, y, 0)); k.box('iron', 0.07, 0.07, d, at(v.x, v.y, v.z, v.yaw, -w / 2, y, 0));
  }
  if (lvl >= 2) for (let i = 1; i < 6; i++) k.box('iron', 0.035, h, 0.035, at(v.x, v.y, v.z, v.yaw, -w / 2 + (i * w) / 6, h / 2, -d / 2)); // bars at the back
  k.box(lvl >= 2 ? 'iron' : 'rust', w + 0.1, 0.08, d + 0.1, at(v.x, v.y, v.z, v.yaw, 0, h + 0.04, 0));
  if (lvl >= 3) k.box('brass', w + 0.16, 0.05, 0.05, at(v.x, v.y, v.z, v.yaw, 0, h + 0.1, d / 2 + 0.03));
}

/** Stencilled plank sign (canvas texture). */
function signMesh(text: string, sub: string): THREE.Mesh {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 192;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#5c4532'; g.fillRect(0, 0, 512, 192);
  for (let i = 0; i < 4; i++) { g.fillStyle = `rgba(0,0,0,${0.08 + (i % 2) * 0.06})`; g.fillRect(0, i * 48, 512, 3); }
  g.fillStyle = '#e8e0cc'; g.font = '700 92px "Barlow Condensed", "Arial Narrow", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 256, 82);
  g.fillStyle = '#c8693c'; g.font = '600 34px "Barlow Condensed", "Arial Narrow", sans-serif'; g.fillText(sub, 256, 152);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 });
  const m = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.56, 0.05), [MAT.dark, MAT.dark, MAT.dark, MAT.dark, mat, MAT.dark]);
  m.castShadow = true;
  return m;
}

function buildStations(L: BaseLayout): THREE.Group {
  const k = new Kit(7);
  const d = L.dockyard, r = L.radio;
  for (const sx of [-0.62, 0.62]) k.box('dark', 0.12, 1.9, 0.12, at(d.x, d.y, d.z, d.yaw, sx, 0.95, -0.05));
  k.box('wood', 0.7, 0.08, 0.35, at(d.x, d.y, d.z, d.yaw, 0.3, 0.85, 0.2)); // little shelf with a wrench box
  k.box('rust', 0.34, 0.16, 0.2, at(d.x, d.y, d.z, d.yaw, 0.35, 0.97, 0.2));
  k.cyl('dark', 0.09, 0.09, 1.6, at(r.x, r.y, r.z, r.yaw, 0, 0.8, 0));
  k.box('iron', 0.6, 0.42, 0.34, at(r.x, r.y, r.z, r.yaw, 0, 1.25, 0.12));
  k.box('brass', 0.12, 0.12, 0.04, at(r.x, r.y, r.z, r.yaw, -0.15, 1.28, 0.3));
  k.box('canvas', 0.3, 0.2, 0.02, at(r.x, r.y, r.z, r.yaw, 0.12, 1.28, 0.3));
  k.cyl('iron', 0.012, 0.012, 1.6, at(r.x, r.y, r.z, r.yaw, 0.24, 2.2, 0.05));
  k.box('wood', 1.2, 0.8, 0.05, at(r.x, r.y, r.z, r.yaw, 0, 1.0, -0.12)); // notice board behind
  const g = k.build();
  const s1 = signMesh('DOCKYARD', 'boats · upgrades'); s1.position.set(0, 1.55, 0); placeChild(s1, d, 0, 1.55, 0); g.add(s1);
  const s2 = signMesh('RADIO', 'contracts · raid log'); s2.scale.setScalar(0.7); placeChild(s2, r, 0, 1.85, 0.02); g.add(s2);
  return g;
}
function placeChild(o: THREE.Object3D, st: { x: number; y: number; z: number; yaw: number }, lx: number, ly: number, lz: number): void {
  const c = Math.cos(st.yaw), s = Math.sin(st.yaw);
  o.position.set(st.x + lx * c + lz * s, st.y + ly, st.z - lx * s + lz * c); o.rotation.y = st.yaw;
}

// ───────────────────────── fog dome (warded) ─────────────────────────
/**
 * Raid ward: a thin fresnel shell, nearly clear face-on, a faint shimmer at the silhouette and a soft band where it
 * meets the ground. `uFade` hides it beyond ~80 m from its edge (110 m by boat), so the homesteads of others never
 * hang milky domes on the horizon.
 */
const domeMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, side: THREE.DoubleSide,
  uniforms: { uT: { value: 0 }, uFade: { value: 0 }, uCol: { value: new THREE.Color(0xb8ccd0) } },
  vertexShader: `varying vec3 vN; varying vec3 vW; varying vec3 vV;
    void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - w.xyz); gl_Position = projectionMatrix * viewMatrix * w; }`,
  fragmentShader: `uniform float uT; uniform float uFade; uniform vec3 uCol; varying vec3 vN; varying vec3 vW; varying vec3 vV;
    float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
    void main() {
      float fres = pow(1.0 - abs(dot(normalize(vN), vV)), 3.0);
      vec2 q = vec2(atan(vN.z, vN.x) * 6.0, vW.y * 0.12);
      float swirl = n(q * 1.6 + vec2(uT * 0.05, -uT * 0.11)) * 0.6 + n(q * 4.0 - uT * 0.07) * 0.4;
      float foot = (1.0 - smoothstep(0.0, 2.5, vW.y)) * smoothstep(-1.5, 0.0, vW.y);
      float a = (0.025 + fres * (0.28 + swirl * 0.18) + foot * 0.12) * uFade;
      gl_FragColor = vec4(uCol * (0.9 + swirl * 0.2), clamp(a, 0.0, 0.4));
    }`,
});
/** Ward opacity seen from `d` metres away from the dome's edge. */
export function wardFade(edgeDist: number, onBoat: boolean): number {
  const far = onBoat ? 110 : 80, near = 20;
  const t = Math.min(1, Math.max(0, (far - edgeDist) / (far - near)));
  return t * t * (3 - 2 * t);
}

interface HomeView { L: BaseLayout; parts: THREE.Group | null; key: string; dome: THREE.Mesh | null; beacon: THREE.PointLight | null; beaconMesh: THREE.Mesh | null; }

export class BaseWorldView {
  readonly root = new THREE.Group();
  private homes = new Map<string, HomeView>();
  private sparks: THREE.Points;
  private sparkV: Float32Array; private sparkLife: Float32Array;
  private t = 0;

  constructor() {
    this.root.name = 'bases';
    for (const h of HOMESTEADS) {
      const L = baseLayout(h.islandId); if (!L) continue;
      this.root.add(buildStations(L));
      this.homes.set(h.islandId, { L, parts: null, key: '', dome: null, beacon: null, beaconMesh: null });
    }
    // Bench sparks (pool of 60).
    const n = 60; const pos = new Float32Array(n * 3).fill(-9999);
    this.sparkV = new Float32Array(n * 3); this.sparkLife = new Float32Array(n);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.sparks = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffc46a, size: 0.07, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.sparks.frustumCulled = false; this.root.add(this.sparks);
  }

  /** Apply the latest base states (rebuild changed bases). */
  sync(bases: BaseView[]): void {
    for (const b of bases) {
      const hv = this.homes.get(b.home); if (!hv) continue;
      const key = `${b.parts.walls}${b.parts.gate}${b.parts.tower}${b.parts.vault}`;
      if (key !== hv.key) {
        hv.key = key;
        if (hv.parts) { hv.parts.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); hv.parts.removeFromParent(); }
        const k = new Kit(b.home.length * 31 + key.charCodeAt(0));
        if (b.parts.walls) buildWalls(k, hv.L, b.parts.walls);
        if (b.parts.gate) buildGate(k, hv.L, b.parts.gate);
        if (b.parts.tower) buildTower(k, hv.L, b.parts.tower);
        if (b.parts.vault) buildVault(k, hv.L, b.parts.vault);
        hv.parts = k.build(); this.root.add(hv.parts);
        // Same solid walls as the server (movement prediction + bullets); idempotent, so offline play registers once.
        syncBaseColliders(b.home, b.parts);
      }
      const warded = !b.online;
      if (warded && !hv.dome) {
        const geo = new THREE.SphereGeometry(RAID.WARD_R, 48, 20, 0, Math.PI * 2, 0, Math.PI / 2);
        hv.dome = new THREE.Mesh(geo, domeMat.clone()); hv.dome.position.set(hv.L.cx, -2, hv.L.cz); hv.dome.renderOrder = 5; hv.dome.visible = false; this.root.add(hv.dome);
      } else if (!warded && hv.dome) { hv.dome.geometry.dispose(); (hv.dome.material as THREE.Material).dispose(); hv.dome.removeFromParent(); hv.dome = null; }
      const raided = !!b.raid;
      if (raided && !hv.beacon) {
        hv.beacon = new THREE.PointLight(0xff3a1a, 0, 40, 1.6); hv.beacon.position.set(hv.L.horn[0], hv.L.horn[1] + 0.6, hv.L.horn[2]); this.root.add(hv.beacon);
        hv.beaconMesh = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff5a30 })); hv.beaconMesh.position.copy(hv.beacon.position); this.root.add(hv.beaconMesh);
      } else if (!raided && hv.beacon) { hv.beacon.removeFromParent(); hv.beaconMesh?.removeFromParent(); hv.beacon = null; hv.beaconMesh = null; }
    }
  }

  /** Per frame: dome swirl + distance fade (`viewer` = the local player), raid beacons, bench sparks (`craftingAt` = your bench while a job runs). */
  update(dt: number, craftingAt: { x: number; y: number; z: number } | null, viewer?: { x: number; z: number }, onBoat = false): void {
    this.t += dt;
    for (const hv of this.homes.values()) {
      if (!hv.dome) continue;
      const edge = viewer ? Math.hypot(viewer.x - hv.L.cx, viewer.z - hv.L.cz) - RAID.WARD_R : 1e9;
      const f = wardFade(edge, onBoat); const u = (hv.dome.material as THREE.ShaderMaterial).uniforms;
      u.uT.value = this.t; u.uFade.value = f; hv.dome.visible = f > 0.01;
    }
    for (const hv of this.homes.values()) if (hv.beacon) { const on = Math.sin(this.t * 7) > 0; hv.beacon.intensity = on ? 60 : 6; (hv.beaconMesh!.material as THREE.MeshBasicMaterial).color.setHex(on ? 0xff5a30 : 0x401008); }
    const pos = this.sparks.geometry.getAttribute('position') as THREE.BufferAttribute; const a = pos.array as Float32Array;
    const n = this.sparkLife.length;
    for (let i = 0; i < n; i++) {
      if (this.sparkLife[i] > 0) {
        this.sparkLife[i] -= dt;
        this.sparkV[i * 3 + 1] -= 9 * dt;
        for (let k = 0; k < 3; k++) a[i * 3 + k] += this.sparkV[i * 3 + k] * dt;
        if (this.sparkLife[i] <= 0) a[i * 3 + 1] = -9999;
      } else if (craftingAt && Math.random() < dt * 9) {
        this.sparkLife[i] = 0.35 + Math.random() * 0.4;
        a[i * 3] = craftingAt.x + (Math.random() - 0.5) * 0.3; a[i * 3 + 1] = craftingAt.y + 1.0; a[i * 3 + 2] = craftingAt.z + (Math.random() - 0.5) * 0.3;
        const ang = Math.random() * Math.PI * 2, sp = 1 + Math.random() * 2.2;
        this.sparkV[i * 3] = Math.cos(ang) * sp; this.sparkV[i * 3 + 1] = 1.5 + Math.random() * 2.5; this.sparkV[i * 3 + 2] = Math.sin(ang) * sp;
      }
    }
    pos.needsUpdate = true;
  }

  dispose(): void {
    clearBaseColliders();
    this.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.root.removeFromParent();
  }
}

