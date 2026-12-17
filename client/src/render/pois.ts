/**
 * OWNER: world / level-design worker.
 * Renders the hand-authored location layouts from shared/pois.ts:
 *  - procedural (light) pieces are baked per location into one merged mesh per material ("big" cluster always
 *    drawn, "small" props cluster drawn within SMALL_RANGE), sharing one material per palette name;
 *  - scanned (heavy) props and the fort/dock kits are GPU-instanced per part, props refilled by distance;
 *  - `@` pieces (sea arch, tunnel, sea stacks, outcrops, rubble, waterfall) are generated here.
 * Work is sliced across frames (yields between locations) so startup never blocks for long.
 */
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { POI_PIECES, type PlacedPiece } from '@shared/pois';
import { Noise2D } from '@shared/noise';
import { mulberry32 } from '@shared/rng';
import { loadAsset } from '../assets/loader';
import { MANIFEST, isAssetKey, type AssetKey } from '../assets/manifest';
import { vegMaterials } from './vegetationMeshes';

const SMALL_RANGE = 230;
const PROP_RANGE = 170;
/** Merged "big" clusters (hulls, houses, rig) are culled past this; the map is ~1.8 km across, so this only drops the far side. */
const BIG_RANGE = 1100;

export interface PoiSystem {
  group: THREE.Group;
  ready: Promise<void>;
  update(dt: number, camera: THREE.Camera): void;
}

interface PartSrc { geometry: THREE.BufferGeometry; material: THREE.Material; }

// ───────────────────────── shared materials ─────────────────────────
const sharedMats = new Map<string, THREE.Material>();
function shareMaterial(m: THREE.Material, key: string): THREE.Material {
  const src = isAssetKey(key) ? MANIFEST[key].source : '';
  if (src !== 'saltwake-procedural' || !m.name) return m;
  const hit = sharedMats.get(m.name); if (hit) return hit;
  const sm = m as THREE.MeshStandardMaterial;
  // weathering: nothing in the world is factory-fresh — slightly rougher, less env gloss
  if (sm.isMeshStandardMaterial && !sm.transparent && !sm.emissiveMap) { sm.roughness = Math.max(sm.roughness, 0.55); sm.envMapIntensity = 0.75; }
  sharedMats.set(m.name, m); return m;
}

async function modelParts(key: string): Promise<PartSrc[]> {
  if (!isAssetKey(key)) return [];
  const m = await loadAsset(key as AssetKey);
  m.root.updateMatrixWorld(true);
  const out: PartSrc[] = [];
  m.root.traverse((o) => {
    const mesh = o as THREE.Mesh; if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const g = mesh.geometry.clone(); g.applyMatrix4(mesh.matrixWorld);
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    if (!g.index) { const idx = new Uint32Array(g.attributes.position.count); for (let i = 0; i < idx.length; i++) idx[i] = i; g.setIndex(new THREE.BufferAttribute(idx, 1)); }
    if (mats.length > 1 && g.groups.length) {
      for (const gr of g.groups) {
        const sub = g.clone(); sub.setIndex(new THREE.BufferAttribute((g.index!.array as Uint32Array).slice(gr.start, gr.start + gr.count), 1)); sub.clearGroups();
        out.push({ geometry: sub, material: shareMaterial(mats[gr.materialIndex ?? 0], key) });
      }
    } else { g.clearGroups(); out.push({ geometry: g, material: shareMaterial(mats[0], key) }); }
  });
  return out;
}

// ───────────────────────── procedural rocks / arch / tunnel / waterfall ─────────────────────────
const nz = new Noise2D(9137);
function finishRock(g: THREE.BufferGeometry, tone: (p: THREE.Vector3, i: number) => [number, number, number]): THREE.BufferGeometry {
  g.computeVertexNormals();
  const p = g.attributes.position as THREE.BufferAttribute; const col = new Float32Array(p.count * 3); const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const [r, gg, b] = tone(v, i); col[i * 3] = r; col[i * 3 + 1] = gg; col[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'color'].includes(name)) g.deleteAttribute(name);
  return g;
}
/** Planar fracture cuts on a convex-ish blob (vertices pushed onto cut planes). */
function fracture(p: THREE.BufferAttribute, planes: [THREE.Vector3, number][], centre = new THREE.Vector3()): void {
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).sub(centre);
    for (const [n, off] of planes) { const t = v.dot(n); if (t > off) v.addScaledVector(n, (off - t) * 0.9); }
    v.add(centre); p.setXYZ(i, v.x, v.y, v.z);
  }
}
/** Sea stack: strata-ledged column, unit radius ~1, height 2 (y 0..2). */
function stackGeo(seed: number): THREE.BufferGeometry {
  const r = mulberry32(seed);
  let g: THREE.BufferGeometry = new THREE.CylinderGeometry(1, 1, 2, 16, 18, false); g.translate(0, 1, 0);
  g.deleteAttribute('uv'); g.deleteAttribute('normal'); g = mergeVertices(g);
  const p = g.attributes.position as THREE.BufferAttribute; const v = new THREE.Vector3();
  const lean = (r() - 0.5) * 0.25, ph = r() * 10;
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i); const y = v.y; const a = Math.atan2(v.z, v.x);
    const taper = 1 - 0.38 * Math.pow(y / 2, 1.6);
    const strata = Math.floor(y * 6 + nz.noise(a * 2, ph) * 0.6) / 6; const ledge = (y * 6 - Math.floor(y * 6)) < 0.25 ? -0.06 : 0;
    const n = nz.fbm(Math.cos(a) * 1.3 + ph, strata * 3 + Math.sin(a) * 1.3, 3) * 0.28 + nz.noise(a * 5 + ph, y * 4) * 0.06;
    let rad = taper * (1 + n + ledge);
    if (y > 1.98) rad *= 0.55 + r() * 0.2;
    const top = y > 1.98 ? 1.95 + nz.noise(v.x * 2 + ph, v.z * 2) * 0.12 : y;
    p.setXYZ(i, Math.cos(a) * rad * (Math.hypot(v.x, v.z) > 1e-3 ? 1 : 0) + lean * y, top, Math.sin(a) * rad * (Math.hypot(v.x, v.z) > 1e-3 ? 1 : 0));
  }
  fracture(p, Array.from({ length: 5 }, () => [new THREE.Vector3(r() - 0.5, 0, r() - 0.5).normalize(), 0.75 + r() * 0.2] as [THREE.Vector3, number]), new THREE.Vector3(0, 1, 0));
  return finishRock(g, (q) => [2.1 + (q.y / 2) * 0.2, q.y > 1.9 ? 0.6 : 0.15, 1]);
}
/** Outcrop: fractured blob, unit radius 1, y 0..1 (sunk at the base), grey basalt. */
function outcropGeo(seed: number, basalt: boolean): THREE.BufferGeometry {
  const r = mulberry32(seed);
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, 3); g.deleteAttribute('uv'); g.deleteAttribute('normal'); g = mergeVertices(g);
  const p = g.attributes.position as THREE.BufferAttribute; const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i); const d = 1 + nz.fbm(v.x * 1.4 + seed, v.y * 1.4 + v.z, 3) * 0.22;
    v.multiplyScalar(d); p.setXYZ(i, v.x, v.y * 0.6 + 0.45 + v.x * 0.15, v.z);
  }
  fracture(p, Array.from({ length: 8 }, () => [new THREE.Vector3(r() - 0.5, (r() - 0.2) * 0.9, r() - 0.5).normalize(), 0.55 + r() * 0.3] as [THREE.Vector3, number]), new THREE.Vector3(0, 0.45, 0));
  return finishRock(g, (q) => [basalt ? 2.15 : 0.95, q.y > 0.7 ? 1 : 0.3, 1]);
}
function rubbleGeo(seed: number): THREE.BufferGeometry {
  const r = mulberry32(seed); const parts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 7; k++) {
    const o = outcropGeo(seed * 13 + k, false); const s = 0.25 + r() * 0.35;
    o.scale(s * (1 + r() * 0.5), s * 0.9, s); o.rotateY(r() * 6.28); o.translate((r() - 0.5) * 1.4, -0.1 * s, (r() - 0.5) * 1.4); parts.push(o);
  }
  return finishRock(mergeGeometries(parts)!, () => [1.0, 0.2, 1]);
}
/** Sea arch: thick rock bridge spanning ~30 m along x, apex ~19 m, 10 m deep (z). */
function archGeo(): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 24; i++) { const t = i / 24; const a = Math.PI * (1 - t); pts.push(new THREE.Vector3(Math.cos(a) * 19, -4 + Math.sin(a) * 23, 0)); }
  const curve = new THREE.CatmullRomCurve3(pts);
  let g: THREE.BufferGeometry = new THREE.TubeGeometry(curve, 48, 4.6, 14, false);
  g.deleteAttribute('uv'); g.deleteAttribute('normal'); g = mergeVertices(g, 1e-3);
  const p = g.attributes.position as THREE.BufferAttribute; const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = nz.fbm(v.x * 0.12 + 3, v.y * 0.12 + v.z * 0.1, 4) * 2.2 + nz.noise(v.x * 0.5, v.y * 0.5 + v.z * 0.3) * 0.5;
    const thick = 1.0 + 0.5 * Math.max(0, 1 - v.y / 8); // fatter legs
    const zs = 1.5 + 0.3 * Math.sin(v.x * 0.2);
    p.setXYZ(i, v.x * (1 + 0.04 * Math.sign(v.x)) + n * 0.6, v.y + n * 0.5 + (v.y > 17 ? (v.y - 17) * 0.25 : 0), v.z * zs * thick + n * 0.8);
  }
  const legs = [-21, 21].map((x, k) => { const o = outcropGeo(500 + k, false); o.scale(7, 9, 9); o.translate(x, -6, 0); return o; });
  return finishRock(mergeGeometries([finishRock(g, () => [0, 0, 0]), ...legs])!, (q) => [q.y > 15 ? 1.05 : 0.9, q.y > 17 ? 1 : 0.25, q.y < 13 && Math.abs(q.x) < 13 && Math.abs(q.z) < 6 ? 0.55 : 1]);
}
/** Roofed channel: vault over x -12..12, along z (-21..21), dark inside. Water level 0. */
function tunnelGeo(): THREE.BufferGeometry {
  const prof: [number, number, boolean][] = []; // [x, y, inner]
  for (let i = 0; i <= 12; i++) { const a = Math.PI * (i / 12); prof.push([-Math.cos(a) * 9.6, 2 + Math.sin(a) * 10.5, true]); }
  const outer: [number, number][] = [[14, 0], [14.5, 12], [11, 19], [5, 22.5], [-5, 22.5], [-11, 19], [-14.5, 12], [-14, 0]];
  const ring: [number, number, boolean][] = [...prof, ...outer.map(([x, y]) => [x, y, false] as [number, number, boolean])];
  const N = 22; const pos: number[] = []; const idx: number[] = []; const dark: number[] = [];
  for (let k = 0; k <= N; k++) {
    const z = -21 + (42 * k) / N;
    for (const [x, y, inner] of ring) {
      const n = nz.fbm(x * 0.15 + z * 0.07, y * 0.15 - z * 0.05, 3) * (inner ? 0.9 : 1.8);
      pos.push(x * (1 + n * 0.04) + n * 0.4, y + n * 0.5, z + n * 0.6); dark.push(inner ? 0.12 + 0.5 * Math.max(0, (z - 8) / 13) * (1 - Math.abs(x) / 12) : 1);
    }
  }
  const R = ring.length;
  for (let k = 0; k < N; k++) for (let i = 0; i < R; i++) {
    const a = k * R + i, b = k * R + ((i + 1) % R), c = a + R, d = b + R;
    idx.push(a, b, c, b, d, c);
  }
  // back wall (north end) closes the vault in darkness
  const base = pos.length / 3; pos.push(0, 6, -21.5); dark.push(0.05);
  for (let i = 0; i < prof.length - 1; i++) idx.push(base, i, i + 1);
  let g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  g = g.toNonIndexed() as THREE.BufferGeometry; // faceted look + double the dark interior
  const dk = new Float32Array(g.attributes.position.count);
  { const src = new THREE.BufferGeometry(); src.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); src.setIndex(idx); const ni = src.index!.array; for (let i = 0; i < ni.length; i++) dk[i] = dark[ni[i]]; }
  const seq = new Uint32Array(g.attributes.position.count); for (let i = 0; i < seq.length; i++) seq[i] = i; g.setIndex(new THREE.BufferAttribute(seq, 1));
  return finishRock(g, (q, i) => [0.95, q.y > 20 ? 1 : 0.1, dk[i]]);
}

function waterfallMesh(): THREE.Mesh {
  // a curved sheet: unit width (x), unit height (y 0..1), bulging toward +z at the bottom
  const g = new THREE.PlaneGeometry(1, 1, 6, 16); g.translate(0, 0.5, 0);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) { const y = p.getY(i), x = p.getX(i); p.setZ(i, Math.pow(1 - y, 2) * 0.18 + Math.cos(x * 3) * 0.02); p.setX(i, x * (1 + (1 - y) * 0.35)); }
  g.computeVertexNormals();
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uTime: poiUniforms.uTime },
    vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform float uTime; varying vec2 vUv;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
      void main(){
        vec2 q = vec2(vUv.x * 7.0, vUv.y * 3.0 + uTime * 2.2);
        float s = n(q) * 0.6 + n(q * 2.3 + 4.0) * 0.4;
        float streak = smoothstep(0.35, 0.85, s);
        float edge = smoothstep(0.0, 0.18, vUv.x) * smoothstep(1.0, 0.82, vUv.x);
        float a = (0.35 + 0.55 * streak) * edge * smoothstep(1.0, 0.92, vUv.y);
        vec3 c = mix(vec3(0.55, 0.7, 0.72), vec3(0.95, 0.97, 0.95), streak);
        c += (1.0 - vUv.y) * 0.15;
        gl_FragColor = vec4(c, a);
      }`,
  });
  const m = new THREE.Mesh(g, mat); m.renderOrder = 2; m.name = 'waterfall';
  // churning foam at the base
  const fg = new THREE.CircleGeometry(1, 24); fg.rotateX(-Math.PI / 2);
  const fm = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uTime: poiUniforms.uTime },
    vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`uniform float uTime; varying vec2 vUv;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main(){ vec2 c = vUv - 0.5; float r = length(c) * 2.0; float a = atan(c.y, c.x);
        float ring = fract(r * 3.0 - uTime * 0.8 + h(floor(vec2(a * 6.0, r * 3.0 - uTime * 0.8))) * 0.3);
        float f = smoothstep(1.0, 0.3, r) * (0.45 + 0.4 * smoothstep(0.6, 0.9, ring));
        gl_FragColor = vec4(vec3(0.93, 0.96, 0.95), f * 0.8); }`,
  });
  const foam = new THREE.Mesh(fg, fm); foam.position.set(0, 0.05, 0.25); foam.scale.set(0.9, 1, 0.6); foam.renderOrder = 2; m.add(foam);
  return m;
}

export const poiUniforms = { uTime: { value: 0 } };

// ───────────────────────── system ─────────────────────────
interface InstGroup { key: string; meshes: THREE.InstancedMesh[]; mats: THREE.Matrix4[]; pos: THREE.Vector3[]; range: number; }

function pieceMatrix(p: PlacedPiece, out = new THREE.Matrix4()): THREE.Matrix4 {
  const e = new THREE.Euler(p.rotX ?? 0, p.rotY, p.rotZ ?? 0, 'YXZ');
  return out.compose(new THREE.Vector3(p.x, p.y, p.z), new THREE.Quaternion().setFromEuler(e), new THREE.Vector3(p.scale, p.scale * (p.sy ?? 1), p.scale));
}

/** Yield to the browser only when this slice has run for a while (keeps frames flowing without stalling the build). */
let sliceStart = 0;
const yieldFrame = async () => { if (performance.now() - sliceStart > 12) { await new Promise<void>((res) => setTimeout(res, 0)); sliceStart = performance.now(); } };

export function createPois(): PoiSystem {
  const group = new THREE.Group(); group.name = 'pois';
  const small: THREE.Object3D[] = []; const big: THREE.Object3D[] = []; const inst: InstGroup[] = []; const waterfalls: THREE.Object3D[] = [];
  const t0 = performance.now();
  const cam = new THREE.Vector3(); const lastFill = new THREE.Vector3(1e9, 0, 0); let timer = 0;
  const ready = (async () => {
    // 1) load every model used (in parallel)
    const keys = [...new Set(POI_PIECES.map((p) => p.key))].filter((k) => !k.startsWith('@'));
    const parts = new Map<string, PartSrc[]>();
    await Promise.all(keys.map(async (k) => { try { parts.set(k, await modelParts(k)); } catch (e) { console.warn('[pois] failed to load', k, (e as Error).message); } }));
    const tLoad = performance.now(); sliceStart = tLoad;
    // 2) procedural rock variants
    const rockMat = vegMaterials().rock;
    const rockGeos: Record<string, THREE.BufferGeometry[]> = {
      '@stack': [0, 1, 2].map((i) => stackGeo(31 + i)), '@outcrop': [0, 1, 2, 3].map((i) => outcropGeo(71 + i, i !== 3)),
      '@rubble': [0, 1].map((i) => rubbleGeo(91 + i)), '@arch': [archGeo()], '@tunnel': [tunnelGeo()],
    };
    // 3) instanced heavy pieces (scanned props + kit buildings), all locations at once
    const byKey = new Map<string, PlacedPiece[]>();
    for (const p of POI_PIECES) { const a = byKey.get(p.key) ?? []; a.push(p); byKey.set(p.key, a); }
    for (const [key, list] of byKey) {
      if (key.startsWith('@') || !isAssetKey(key) || MANIFEST[key].source !== 'polyhaven') continue;
      const ps = parts.get(key); if (!ps) continue;
      const range = MANIFEST[key].category === 'buildings' ? Infinity : PROP_RANGE;
      const mats = list.map((p) => pieceMatrix(p)); const pos = list.map((p) => new THREE.Vector3(p.x, p.y, p.z));
      const meshes = ps.map((part) => {
        const m = new THREE.InstancedMesh(part.geometry, part.material, list.length);
        m.castShadow = true; m.receiveShadow = true; m.name = 'poi_' + key;
        mats.forEach((mm, i) => m.setMatrixAt(i, mm)); m.count = range === Infinity ? list.length : 0; m.computeBoundingSphere();
        group.add(m); return m;
      });
      inst.push({ key, meshes, mats, pos, range });
    }
    // 4) merged clusters per location: big (always) + small props (near only)
    const byPoi = new Map<string, PlacedPiece[]>();
    for (const p of POI_PIECES) { const a = byPoi.get(p.poi) ?? []; a.push(p); byPoi.set(p.poi, a); }
    const m4 = new THREE.Matrix4();
    for (const [poi, list] of byPoi) {
      const buckets = { big: new Map<THREE.Material, THREE.BufferGeometry[]>(), small: new Map<THREE.Material, THREE.BufferGeometry[]>() };
      for (const p of list) {
        if (p.key === '@waterfall') {
          const w = waterfallMesh(); w.position.set(p.x, p.y, p.z); w.rotation.y = p.rotY; w.scale.set(3.6, 10.5 * (p.sy ?? 1), 3.6); group.add(w); waterfalls.push(w); continue;
        }
        let src: PartSrc[];
        if (p.key.startsWith('@')) { const vs = rockGeos[p.key]; if (!vs) continue; src = [{ geometry: vs[p.seed % vs.length], material: rockMat }]; }
        else { if (isAssetKey(p.key) && MANIFEST[p.key].source === 'polyhaven') continue; src = parts.get(p.key) ?? []; }
        const size = isAssetKey(p.key) ? Math.max(...(MANIFEST[p.key].size ?? [1, 1, 1])) * p.scale : 99;
        const bucket = size >= 3.4 ? buckets.big : buckets.small;
        pieceMatrix(p, m4);
        for (const part of src) {
          const g = part.geometry.clone(); g.applyMatrix4(m4);
          const a = bucket.get(part.material) ?? []; a.push(g); bucket.set(part.material, a);
        }
      }
      for (const [kind, map] of Object.entries(buckets)) {
        for (const [mat, geos] of map) {
          const merged = mergeGeometries(geos, false); geos.forEach((g) => g.dispose());
          if (!merged) continue;
          merged.computeBoundingSphere();
          const mesh = new THREE.Mesh(merged, mat); mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = `poi_${poi}_${kind}`;
          mesh.matrixAutoUpdate = false; group.add(mesh);
          (kind === 'small' ? small : big).push(mesh);
        }
      }
      await yieldFrame();
    }
    console.info(`[pois] ${POI_PIECES.length} pieces: load ${(tLoad - t0).toFixed(0)} ms, build ${(performance.now() - tLoad).toFixed(0)} ms, ${group.children.length} meshes`);
    lastFill.set(1e9, 0, 0);
  })();

  function refill() {
    for (const g of inst) {
      if (g.range === Infinity) continue;
      const r2 = g.range * g.range; let n = 0;
      for (let i = 0; i < g.mats.length; i++) {
        if (g.pos[i].distanceToSquared(cam) > r2) continue;
        for (const m of g.meshes) m.setMatrixAt(n, g.mats[i]);
        n++;
      }
      for (const m of g.meshes) { m.count = n; m.visible = n > 0; m.instanceMatrix.needsUpdate = true; if (n) m.computeBoundingSphere(); }
    }
    for (const m of small) { const s = (m as THREE.Mesh).geometry.boundingSphere!; m.visible = s.center.distanceTo(cam) - s.radius < SMALL_RANGE; }
    for (const m of big) { const s = (m as THREE.Mesh).geometry.boundingSphere!; m.visible = s.center.distanceTo(cam) - s.radius < BIG_RANGE; }
  }
  return {
    group, ready,
    update(dt, camera) {
      poiUniforms.uTime.value += dt;
      camera.getWorldPosition(cam); timer += dt;
      if (cam.distanceToSquared(lastFill) > 25 || timer > 1.5) { refill(); lastFill.copy(cam); timer = 0; }
    },
  };
}
