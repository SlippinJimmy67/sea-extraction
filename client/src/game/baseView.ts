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
import { terrainHeight } from '@shared/world';
import { getTexture } from '../assets/loader';
import { isAssetKey, type AssetKey } from '../assets/manifest';
import { applyWeathering } from '../render/weathering';

/**
 * Base materials share the world's CC0 scans (STYLE.md §3): weathered timber, horizontal plank cladding, vertical
 * board leaves, dark iron with rust, rope lashings. UVs are generated per piece in metres (grain along the piece's
 * long axis), so posts, rails and boards read at real texel density; every material gets the shared weathering.
 */
interface BaseMatDef { tex: string; color: number; rough: number; metal?: number; repeat: number; grain: 'u' | 'v'; weather?: { grime?: number; streaks?: number; moss?: number; chips?: number } }
const MAT_DEF = {
  log: { tex: 'rough_wood', color: 0xa39a8c, rough: 0.92, repeat: 1.4, grain: 'v', weather: { moss: 0.8 } },
  plank: { tex: 'weathered_brown_planks', color: 0xb3aaa0, rough: 0.9, repeat: 2.0, grain: 'u' },
  board: { tex: 'weathered_planks', color: 0xb5ab9e, rough: 0.9, repeat: 1.6, grain: 'v' },
  dark: { tex: 'dark_planks', color: 0x8f877c, rough: 0.92, repeat: 1.6, grain: 'u' },
  iron: { tex: 'rusty_metal_sheet', color: 0x8a857e, rough: 0.78, metal: 0.3, repeat: 1.2, grain: 'u', weather: { moss: 0.2, streaks: 1.4 } },
  rust: { tex: 'rusty_corrugated_iron', color: 0x9a8a80, rough: 0.78, metal: 0.35, repeat: 1.5, grain: 'v', weather: { moss: 0.2, streaks: 1.4 } },
  rope: { tex: 'hessian_230', color: 0x9c8a6a, rough: 1, repeat: 0.25, grain: 'u', weather: { chips: 0 } },
  brass: { tex: '', color: 0x8d7240, rough: 0.5, metal: 0.8, repeat: 1, grain: 'u', weather: { chips: 0.4 } },
  canvas: { tex: 'hessian_230', color: 0xb7a888, rough: 1, repeat: 1.2, grain: 'u', weather: { chips: 0 } },
} satisfies Record<string, BaseMatDef>;
type MatKey = keyof typeof MAT_DEF;
const MAT = {} as Record<MatKey, THREE.MeshStandardMaterial>;
for (const [k, d] of Object.entries(MAT_DEF) as [MatKey, BaseMatDef][]) {
  const m = new THREE.MeshStandardMaterial({ color: d.color, roughness: d.rough, metalness: d.metal ?? 0, vertexColors: true, envMapIntensity: 0.7 });
  m.name = `base_${k}`;
  if (d.tex) {
    const diff = `tex_${d.tex}_diff` as AssetKey, nor = `tex_${d.tex}_nor` as AssetKey, arm = `tex_${d.tex}_arm` as AssetKey;
    if (isAssetKey(diff)) getTexture(diff).then((t) => { m.map = t; m.needsUpdate = true; }).catch(() => {});
    if (isAssetKey(nor)) getTexture(nor).then((t) => { m.normalMap = t; m.normalScale.set(0.8, 0.8); m.needsUpdate = true; }).catch(() => {});
    if (isAssetKey(arm)) getTexture(arm).then((t) => { m.roughnessMap = t; if (d.metal) m.metalnessMap = t; m.needsUpdate = true; }).catch(() => {});
  }
  applyWeathering(m, d.weather ?? {});
  MAT[k] = m;
}

const _n = new THREE.Vector3();
/**
 * Box-projected UVs in metres, in the piece's own frame: each face projects along its dominant normal axis, and the
 * piece's longest axis runs along the texture's grain (or `grainAxis` when given: 0 x, 1 y, 2 z).
 */
function boxUv(g: THREE.BufferGeometry, def: BaseMatDef, grainAxis: number | undefined, off: [number, number]): void {
  g.computeBoundingBox(); const bb = g.boundingBox!; const size = [bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z];
  const long = grainAxis ?? size.indexOf(Math.max(...size));
  const pos = g.getAttribute('position'); const nor = g.getAttribute('normal');
  const uv = new Float32Array(pos.count * 2); const r = 1 / def.repeat;
  for (let i = 0; i < pos.count; i++) {
    _n.fromBufferAttribute(nor, i); const a = [Math.abs(_n.x), Math.abs(_n.y), Math.abs(_n.z)];
    const dom = a[0] > a[1] && a[0] > a[2] ? 0 : a[1] > a[2] ? 1 : 2;
    const p = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    // along = grain axis (or, on faces whose normal IS the grain axis, the next axis); across = the remaining one
    const along = dom === long ? (long + 1) % 3 : long;
    const across = [0, 1, 2].find((k) => k !== dom && k !== along)!;
    const ga = p[along] * r + off[0], gc = p[across] * r + off[1];
    if (def.grain === 'v') { uv[i * 2] = gc; uv[i * 2 + 1] = ga; } else { uv[i * 2] = ga; uv[i * 2 + 1] = gc; }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/** Geometry bucket: pieces per material, merged into one mesh each. */
class Kit {
  private parts: Partial<Record<MatKey, THREE.BufferGeometry[]>> = {};
  private seed = 1;
  rnd(): number { this.seed = (this.seed * 16807) % 2147483647; return this.seed / 2147483647; }
  /** Symmetric jitter in [-a, a]. */
  j(a: number): number { return (this.rnd() * 2 - 1) * a; }
  constructor(seed: number) { this.seed = (seed % 2147483646) + 1; }
  add(mat: MatKey, g: THREE.BufferGeometry, m: THREE.Matrix4, tint = 0.14, grainAxis?: number): void {
    if (g.index) { const ng = g.toNonIndexed(); g.dispose(); g = ng; }
    g.deleteAttribute('uv'); g.computeVertexNormals();
    boxUv(g, MAT_DEF[mat], grainAxis, [this.rnd() * 7, this.rnd() * 7]);
    g.applyMatrix4(m);
    const n = g.getAttribute('position').count; const c = new Float32Array(n * 3); const k = 1 - tint / 2 + this.rnd() * tint;
    c.fill(k); g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    (this.parts[mat] ??= []).push(g);
  }
  box(mat: MatKey, w: number, h: number, d: number, m: THREE.Matrix4, tint?: number, grainAxis?: number): void { this.add(mat, new THREE.BoxGeometry(w, h, d), m, tint, grainAxis); }
  cyl(mat: MatKey, r0: number, r1: number, h: number, m: THREE.Matrix4, seg = 8, tint?: number): void { this.add(mat, new THREE.CylinderGeometry(r1, r0, h, seg), m, tint, 1); }
  /** A rope lashing: a few wraps of rope around a post at local height (flattened torus stack). */
  lash(r: number, m: THREE.Matrix4): void {
    for (let i = 0; i < 3; i++) this.add('rope', new THREE.TorusGeometry(r + 0.018, 0.02, 5, 12).rotateX(Math.PI / 2).translate(0, (i - 1) * 0.04, 0), m, 0.1);
  }
  build(): THREE.Group {
    const g = new THREE.Group();
    for (const [k, list] of Object.entries(this.parts) as [MatKey, THREE.BufferGeometry[]][]) {
      if (!list.length) continue;
      const geo = mergeGeometries(list, false); for (const x of list) x.dispose();
      if (!geo) continue;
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
/** Ground under a point in a piece frame (local lx, lz). */
function groundAt(x: number, z: number, yaw: number, lx: number, lz: number): number {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return terrainHeight(x + lx * c + lz * s, z - lx * s + lz * c);
}

/**
 * Palisade per level (GDD §8):
 *  L1 sharpened logs of uneven height and lean, two lashed rails behind;
 *  L2 squared posts, horizontal plank cladding with a cap rail and a diagonal brace, odd scrap-tin patches;
 *  L3 the same timber frame clad in riveted iron sheets with iron straps and a walkway lip.
 * Every post / log is set into the ground under it (not on the segment's lowest point).
 */
function buildWalls(k: Kit, L: BaseLayout, lvl: number): void {
  const H = WALL_H[lvl];
  L.walls.forEach((w, i) => {
    const len = w.len ?? 4; const top = w.y + H;
    if (lvl === 1) {
      const n = Math.max(3, Math.round(len / 0.3));
      for (let j = 0; j < n; j++) {
        const lx = -len / 2 + (j + 0.5) * (len / n) + k.j(0.03); const r = 0.13 + k.rnd() * 0.05;
        const g = groundAt(w.x, w.z, w.yaw, lx, 0) - 0.35; const h = top - g + k.j(0.22);
        k.cyl('log', r * 1.05, r * 0.92, h, at(w.x, g, w.z, w.yaw, lx, h / 2, 0, k.j(0.035), k.rnd() * 6, k.j(0.035)), 7);
        k.add('log', new THREE.ConeGeometry(r * 0.92, 0.32 + k.rnd() * 0.18, 7), at(w.x, g, w.z, w.yaw, lx, h + 0.15, 0, k.j(0.05), k.rnd() * 6, k.j(0.05)), 0.14, 1);
      }
      for (const fy of [0.3, 0.72]) {
        const y = w.y + H * fy;
        k.cyl('log', 0.075, 0.07, len + 0.1, at(w.x, y, w.z, w.yaw, 0, 0, -0.24, k.j(0.02), 0, Math.PI / 2 + k.j(0.02)), 6);
        for (let j = 0; j < 3; j++) k.lash(0.08, at(w.x, y, w.z, w.yaw, -len / 2 + (j + 0.5) * (len / 3), 0, -0.24, 0, 0, Math.PI / 2));
      }
    } else if (lvl === 2) {
      for (const sx of [-1, 1]) {
        const lx = sx * (len / 2 - 0.1); const g = groundAt(w.x, w.z, w.yaw, lx, 0) - 0.3; const h = top + 0.25 - g;
        k.box('log', 0.22, h, 0.22, at(w.x, g, w.z, w.yaw, lx, h / 2, -0.06, k.j(0.015), 0, k.j(0.015)), 0.12, 1);
      }
      // cladding: one plank panel per course band (the scan carries the boards and seams)
      const g0 = Math.min(groundAt(w.x, w.z, w.yaw, -len / 2, 0), groundAt(w.x, w.z, w.yaw, len / 2, 0), w.y) - 0.15;
      k.box('plank', len - 0.04, top - g0, 0.07, at(w.x, g0, w.z, w.yaw, 0, (top - g0) / 2, 0.06, 0, 0, k.j(0.006)), 0.1, 0);
      k.box('log', len + 0.05, 0.12, 0.2, at(w.x, top, w.z, w.yaw, 0, 0.04, 0, 0, 0, k.j(0.01)), 0.1, 0); // cap rail
      k.box('log', 0.12, 0.12, len - 0.3, at(w.x, w.y, w.z, w.yaw, 0, H * 0.5, -0.12, (i % 2 ? 1 : -1) * Math.atan2(H * 0.8, len - 0.3), Math.PI / 2, 0), 0.1, 2); // diagonal brace
      if ((i * 7) % 5 === 1) { // a patched hole: corrugated tin, nailed on crooked
        const pw = 0.7 + k.rnd() * 0.5, ph = 0.6 + k.rnd() * 0.4;
        k.box('rust', pw, ph, 0.02, at(w.x, w.y, w.z, w.yaw, k.j(len / 2 - pw), H * (0.3 + k.rnd() * 0.3), 0.11, 0, 0, k.j(0.12)), 0.16, 1);
      }
    } else { // art6: mirrored, iron outside
      for (const sx of [-1, 1]) {
        const lx = sx * (len / 2 - 0.08); const g = groundAt(w.x, w.z, w.yaw, lx, 0) - 0.3; const h = top + 0.3 - g;
        k.box('log', 0.24, h, 0.24, at(w.x, g, w.z, w.yaw, lx, h / 2, 0.08), 0.1, 1);
      }
      const g0 = Math.min(groundAt(w.x, w.z, w.yaw, -len / 2, 0), groundAt(w.x, w.z, w.yaw, len / 2, 0), w.y) - 0.15;
      k.box('plank', len - 0.04, top - g0, 0.08, at(w.x, g0, w.z, w.yaw, 0, (top - g0) / 2, 0.02), 0.1, 0);
      const n = Math.max(2, Math.round(len / 1.3));
      for (let j = 0; j < n; j++) { // riveted iron sheets, each a little off-square
        const sw = len / n; k.box('iron', sw + 0.03, H - 0.25, 0.03, at(w.x, w.y, w.z, w.yaw, -len / 2 + (j + 0.5) * sw, H / 2 + 0.05, -0.06, 0, 0, k.j(0.01)), 0.22, 1);
      }
      for (const fy of [0.18, 0.82]) k.box('iron', len, 0.09, 0.05, at(w.x, w.y, w.z, w.yaw, 0, H * fy, -0.09), 0.1, 0); // straps
      k.box('log', len + 0.05, 0.12, 0.34, at(w.x, top, w.z, w.yaw, 0, 0.04, 0.05), 0.1, 0); // walkway lip
      // art6: local +Z faces the yard (baseLayout), so the iron goes on the -Z (attack) face and the yard side is the frame the iron hangs on, not a flat board: studs behind every sheet seam, two
      // girts, a raking brace, bolt heads + tie plates where the iron is bolted through, a dark tarred kick board.
      const sw = len / n;
      for (let j = 1; j < n; j++) {
        const lx = -len / 2 + j * sw; const gs = groundAt(w.x, w.z, w.yaw, lx, 0) - 0.1;
        k.box('log', 0.12, top - gs, 0.09, at(w.x, gs, w.z, w.yaw, lx + k.j(0.02), (top - gs) / 2, 0.105, 0, 0, k.j(0.008)), 0.12, 1);
      }
      for (const fy of [0.24, 0.7]) {
        k.box('log', len - 0.3, 0.15, 0.1, at(w.x, w.y, w.z, w.yaw, 0, H * fy, 0.2, 0, 0, k.j(0.006)), 0.1, 0);
        for (let j = 1; j < n * 2; j++) { // plates on the studs, a single bolt mid-bay
          const lx = -len / 2 + j * sw / 2; const seam = j % 2 === 0;
          if (seam) k.box('iron', 0.16, 0.2, 0.012, at(w.x, w.y, w.z, w.yaw, lx, H * fy, 0.256), 0.12, 0);
          k.cyl('iron', 0.028, 0.028, 0.035, at(w.x, w.y, w.z, w.yaw, lx, H * fy + (seam ? 0.045 : 0), 0.27, Math.PI / 2), 6);
          if (seam) k.cyl('iron', 0.028, 0.028, 0.035, at(w.x, w.y, w.z, w.yaw, lx, H * fy - 0.045, 0.27, Math.PI / 2), 6);
        }
      }
      const br = Math.hypot(len - 0.5, H * 0.46);
      k.box('log', 0.11, br, 0.09, at(w.x, w.y, w.z, w.yaw, 0, H * 0.47, 0.3, 0, 0, (i % 2 ? 1 : -1) * Math.atan2(len - 0.5, H * 0.46)), 0.1, 1);
      k.box('dark', len - 0.1, 0.32, 0.04, at(w.x, g0 + 0.1, w.z, w.yaw, 0, 0.16, 0.17), 0.18, 0); // kick board
    }
  });
}

function buildGate(k: Kit, L: BaseLayout, lvl: number): void {
  const g = L.gate; const H = WALL_H[lvl] + 0.8; const half = (g.len ?? 6.6) / 2;
  for (const sx of [-1, 1]) {
    // heavy gate posts set deep in the ground
    const gy = groundAt(g.x, g.z, g.yaw, sx * half, 0) - 0.5; const ph = g.y + H + 0.6 - gy;
    if (lvl >= 3) k.box('iron', 0.42, ph, 0.42, at(g.x, gy, g.z, g.yaw, sx * half, ph / 2, 0), 0.1, 1);
    else k.cyl('log', 0.25, 0.22, ph, at(g.x, gy, g.z, g.yaw, sx * half, ph / 2, 0, 0, k.rnd() * 6, 0), 9);
    // Leaves swung half-open inward (the gate is a choke + cover): vertical boards, ledges + a Z brace, iron hinge straps.
    const lw = half - 0.25; const hinge = sx * (half - 0.2); const ang = sx * 1.05; const lh = H - 0.5;
    const cx = hinge - sx * Math.cos(ang) * lw / 2, cz = -Math.sin(Math.abs(ang)) * lw / 2;
    const leaf = (lx: number, ly: number, lz: number) => at(g.x, g.y, g.z, g.yaw, cx, 0.1, cz, 0, -ang, 0).multiply(new THREE.Matrix4().makeTranslation(lx, ly, lz));
    k.box(lvl >= 3 ? 'iron' : 'board', lw, lh, 0.09, leaf(0, lh / 2, 0), 0.1, 1);
    for (const fy of [0.16, 0.84]) k.box('log', lw - 0.1, 0.16, 0.07, leaf(0, lh * fy, -0.08), 0.1, 0); // ledges
    const dl = Math.hypot(lw - 0.3, lh * 0.68);
    k.box('log', dl, 0.14, 0.06, leaf(0, lh / 2, -0.08).multiply(new THREE.Matrix4().makeRotationZ(sx * Math.atan2(lh * 0.68, lw - 0.3))), 0.1, 0); // Z brace
    const hx = sx * (lw / 2); // hinge edge in the leaf frame
    for (const fy of [0.16, 0.84]) {
      k.box('iron', lw * 0.55, 0.09, 0.02, leaf(hx * 0.45, lh * fy, 0.055), 0.12, 0); // strap hinge
      k.cyl('iron', 0.045, 0.045, 0.22, leaf(hx - sx * 0.02, lh * fy, 0), 8); // knuckle
    }
  }
  // Lintel beam over the opening, lashed to the posts; alarm horn on top.
  k.cyl('log', 0.2, 0.19, half * 2 + 0.7, at(g.x, g.y, g.z, g.yaw, 0, H + 0.25, 0, 0, 0, Math.PI / 2), 9);
  for (const sx of [-1, 1]) k.lash(0.22, at(g.x, g.y, g.z, g.yaw, sx * half, H + 0.25, 0));
  if (lvl >= 3) k.box('iron', half * 2 + 0.7, 0.08, 0.44, at(g.x, g.y, g.z, g.yaw, 0, H + 0.47, 0), 0.1, 0);
  k.add('brass', new THREE.ConeGeometry(0.28, 0.8, 10, 1, true), at(g.x, g.y, g.z, g.yaw, 0.6, H + 0.75, 0, 0, 0, Math.PI / 2));
  k.cyl('iron', 0.08, 0.08, 0.5, at(g.x, g.y, g.z, g.yaw, 0.3, H + 0.55, 0));
}

function buildTower(k: Kit, L: BaseLayout, lvl: number): void {
  const t = L.tower; const H = [0, 3.6, 5.4, 6.2][lvl];
  const s = 1.1;
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const g = groundAt(t.x, t.z, t.yaw, sx * s * 1.12, sz * s * 1.12) - 0.35; const h = t.y + H + 0.1 - g;
    if (lvl >= 3) k.box('iron', 0.2, h, 0.2, at(t.x, g, t.z, t.yaw, sx * s * 1.12, h / 2, sz * s * 1.12, sz * 0.04, 0, -sx * 0.04), 0.1, 1);
    else k.cyl('log', 0.14, 0.12, h, at(t.x, g, t.z, t.yaw, sx * s * 1.12, h / 2, sz * s * 1.12, sz * 0.04, k.rnd() * 6, -sx * 0.04));
  }
  for (const y of [H * 0.35, H * 0.7]) for (const r of [0, 1, 2, 3]) k.box('log', 2.5, 0.1, 0.1, at(t.x, t.y, t.z, t.yaw + (r * Math.PI) / 2, 0, y, s * 1.12, 0, 0, (r % 2 ? 1 : -1) * 0.5), 0.12, 0);
  k.box('dark', 2.8, 0.14, 2.8, at(t.x, t.y, t.z, t.yaw, 0, H, 0), 0.1, 0);
  for (const r of [0, 1, 2, 3]) k.box(lvl >= 2 ? 'plank' : 'board', 2.8, 0.9, 0.08, at(t.x, t.y, t.z, t.yaw + (r * Math.PI) / 2, 0, H + 0.5, 1.36), 0.16, 0);
  // Ladder.
  for (const sx of [-0.22, 0.22]) k.box('log', 0.06, H, 0.06, at(t.x, t.y, t.z, t.yaw, sx, H / 2, -1.55), 0.1, 1);
  for (let y = 0.4; y < H; y += 0.42) k.box('log', 0.5, 0.05, 0.05, at(t.x, t.y, t.z, t.yaw, 0, y, -1.55), 0.12, 0);
  if (lvl >= 2) {
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) k.cyl('log', 0.06, 0.06, 1.7, at(t.x, t.y, t.z, t.yaw, sx * 1.3, H + 0.85, sz * 1.3));
    k.add('canvas', new THREE.ConeGeometry(2.3, 1.1, 4), at(t.x, t.y, t.z, t.yaw + Math.PI / 4, 0, H + 2.2, 0));
  }
  if (lvl >= 3) {
    k.cyl('iron', 0.03, 0.03, 3.2, at(t.x, t.y, t.z, t.yaw, 1.1, H + 3.2, 1.1));
    k.box('brass', 0.5, 0.4, 0.5, at(t.x, t.y, t.z, t.yaw, -0.9, H + 1.2, 0.9));
  }
}

/**
 * Vault: an iron-bound strongroom around the stash chest. Thick timber walls on three sides on a plank floor,
 * a heavy plank roof under iron bands, corner brackets, and a barred iron door swung open on its hinges with a
 * padlock hanging off the hasp (the chest stays in view and in reach). L2: doubled bands and studs;
 * L3: walls clad in riveted iron sheet, brass lock plate.
 */
function buildVault(k: Kit, L: BaseLayout, lvl: number): void {
  const v = L.vault; const w = 1.7 + lvl * 0.12, d = 1.35 + lvl * 0.08, h = 1.35 + lvl * 0.12, t = 0.12;
  const A = (lx: number, ly: number, lz: number, rx = 0, ry = 0, rz = 0) => at(v.x, v.y, v.z, v.yaw, lx, ly, lz, rx, ry, rz);
  const wallM: MatKey = lvl >= 3 ? 'iron' : 'dark';
  k.box('dark', w + 0.16, 0.12, d + 0.16, A(0, -0.02, 0), 0.08, 0); // floor / skids
  for (const sz of [-1, 1]) k.box('log', w + 0.3, 0.14, 0.16, A(0, -0.05, sz * (d / 2 - 0.05)), 0.1, 0);
  k.box(wallM, w, h, t, A(0, h / 2, -d / 2 + t / 2), 0.1, 0); // back
  for (const sx of [-1, 1]) k.box(wallM, t, h, d - t, A(sx * (w / 2 - t / 2), h / 2, t / 2), 0.1, 2); // sides
  k.box('plank', w + 0.22, 0.14, d + 0.24, A(0, h + 0.07, 0.02, 0.04, 0, 0), 0.1, 0); // roof, slight fall to the back
  // iron bands over the roof and down the sides; corner brackets; studs on L2+
  const bands = lvl >= 2 ? [-0.36, -0.12, 0.12, 0.36] : [-0.3, 0.3];
  for (const f of bands) {
    const lx = f * w;
    k.box('iron', 0.08, 0.025, d + 0.26, A(lx, h + 0.155, 0.02, 0.04, 0, 0), 0.1, 2);
    k.box('iron', 0.08, h + 0.12, 0.025, A(lx, h / 2 + 0.02, -d / 2 - 0.0125), 0.1, 1);
  }
  for (const sz of [-0.25, 0.25]) for (const sx of [-1, 1]) k.box('iron', 0.025, h + 0.1, 0.08, A(sx * (w / 2 + 0.0125), h / 2 + 0.02, sz * d), 0.1, 1);
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) for (const y of [0.06, h - 0.06]) {
    k.box('iron', 0.2, 0.16, 0.03, A(sx * (w / 2 - 0.1), y, sz * (d / 2) + sz * 0.015), 0.1, 0);
    k.box('iron', 0.03, 0.16, 0.2, A(sx * (w / 2 + 0.015), y, sz * (d / 2 - 0.1)), 0.1, 2);
  }
  if (lvl >= 2) for (let i = 0; i < 10; i++) k.add('iron', new THREE.SphereGeometry(0.022, 5, 4), A(-w / 2 + 0.12 + (i % 5) * ((w - 0.24) / 4), i < 5 ? 0.25 : h - 0.25, -d / 2 - 0.02));
  // Front: a lintel, the jamb posts, and the barred door swung open ~110° on two hinges (on the right jamb).
  for (const sx of [-1, 1]) k.box('log', 0.16, h + 0.08, 0.16, A(sx * (w / 2 - 0.08), (h + 0.08) / 2, d / 2 - 0.06), 0.1, 1);
  k.box('log', w, 0.16, 0.16, A(0, h - 0.06, d / 2 - 0.06), 0.1, 0);
  const dw = w - 0.3, dh = h - 0.22; const hx = w / 2 - 0.12, hz = d / 2 + 0.02; const open = 1.9;
  const door = (lx: number, ly: number, lz: number) => A(hx, 0.08, hz, 0, open, 0).multiply(new THREE.Matrix4().makeTranslation(lx, ly, lz));
  for (const fy of [0.06, 0.5, 0.94]) k.box('iron', dw, 0.07, 0.035, door(-dw / 2, dh * fy, 0), 0.12, 0);
  for (const fx of [0.04, 0.27, 0.5, 0.73, 0.96]) k.box('iron', 0.045, dh, 0.03, door(-dw * fx, dh / 2, 0.01), 0.12, 1);
  k.box('iron', 0.06, Math.hypot(dw, dh) * 0.92, 0.03, door(-dw / 2, dh / 2, -0.01).multiply(new THREE.Matrix4().makeRotationZ(Math.atan2(dw, dh))), 0.12, 1);
  for (const fy of [0.14, 0.86]) k.cyl('iron', 0.04, 0.04, 0.18, A(hx + 0.03, 0.08 + dh * fy, hz), 8); // hinge knuckles
  // hasp + hanging padlock on the left jamb
  k.box('iron', 0.05, 0.16, 0.03, A(-w / 2 + 0.08, h * 0.55, d / 2 + 0.035), 0.1, 1);
  k.box(lvl >= 3 ? 'brass' : 'iron', 0.12, 0.14, 0.06, A(-w / 2 + 0.08, h * 0.55 - 0.16, d / 2 + 0.06, 0, 0, 0.15), 0.1);
  k.add('iron', new THREE.TorusGeometry(0.04, 0.012, 5, 10, Math.PI), A(-w / 2 + 0.08, h * 0.55 - 0.09, d / 2 + 0.06, 0, 0, 0.15), 0.1);
  if (lvl >= 3) k.box('brass', 0.26, 0.3, 0.02, A(-w / 2 + 0.08, h * 0.55, d / 2 + 0.06), 0.1, 1);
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
  k.box('board', 0.7, 0.08, 0.35, at(d.x, d.y, d.z, d.yaw, 0.3, 0.85, 0.2)); // little shelf with a wrench box
  k.box('rust', 0.34, 0.16, 0.2, at(d.x, d.y, d.z, d.yaw, 0.35, 0.97, 0.2));
  k.cyl('dark', 0.09, 0.09, 1.6, at(r.x, r.y, r.z, r.yaw, 0, 0.8, 0));
  k.box('iron', 0.6, 0.42, 0.34, at(r.x, r.y, r.z, r.yaw, 0, 1.25, 0.12));
  k.box('brass', 0.12, 0.12, 0.04, at(r.x, r.y, r.z, r.yaw, -0.15, 1.28, 0.3));
  k.box('canvas', 0.3, 0.2, 0.02, at(r.x, r.y, r.z, r.yaw, 0.12, 1.28, 0.3));
  k.cyl('iron', 0.012, 0.012, 1.6, at(r.x, r.y, r.z, r.yaw, 0.24, 2.2, 0.05));
  k.box('board', 1.2, 0.8, 0.05, at(r.x, r.y, r.z, r.yaw, 0, 1.0, -0.12)); // notice board behind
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

interface HomeView { L: BaseLayout; st: THREE.Group; parts: THREE.Group | null; key: string; dome: THREE.Mesh | null; beacon: THREE.PointLight | null; beaconMesh: THREE.Mesh | null; }

export class BaseWorldView {
  readonly root = new THREE.Group();
  private homes = new Map<string, HomeView>();
  private sparks: THREE.Points;
  private sparkV: Float32Array; private sparkLife: Float32Array;
  private t = 0;
  private cullN = 0; // play7

  constructor() {
    this.root.name = 'bases';
    for (const h of HOMESTEADS) {
      const L = baseLayout(h.islandId); if (!L) continue;
      const st = buildStations(L); this.root.add(st);
      this.homes.set(h.islandId, { L, st, parts: null, key: '', dome: null, beacon: null, beaconMesh: null });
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
  update(dt: number, craftingAt: { x: number; y: number; z: number } | null, viewer?: { x: number; z: number }, onBoat = false, cam?: THREE.Vector3): void {
    this.t += dt;
    // play7: distance cull — every homestead's stations + walls were drawn world-wide (≈10–30 tiny draws per home,
    // ~200 at a homestead with neighbours in view). Stations go at 220 m, walls / tower / vault at 650 m.
    if (cam && (this.cullN += 1) % 8 === 1) for (const hv of this.homes.values()) {
      const d2 = (hv.L.cx - cam.x) ** 2 + (hv.L.cz - cam.z) ** 2;
      hv.st.visible = d2 < 220 * 220;
      if (hv.parts) { hv.parts.visible = d2 < 650 * 650; for (const c of hv.parts.children) c.castShadow = d2 < 160 * 160; }
    }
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

