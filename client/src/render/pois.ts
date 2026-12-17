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
import { createWaterfall, createPond } from './caveFalls'; // cave4 (art6: pond)
import { buildRockGeos, unpackGeo, type PackedGeo } from './poiRocks';
import { applyWeathering } from './weathering';
import { POI_PIECES, type PlacedPiece } from '@shared/pois';
import { DRAPE_KEYS, drapeOffset } from '@shared/propGround'; // first15
import { caveRoofTop } from '@shared/sim/caveRoof';
import { Noise2D } from '@shared/noise';
import { mulberry32 } from '@shared/rng';
import { loadAsset } from '../assets/loader';
import { MANIFEST, isAssetKey, type AssetKey } from '../assets/manifest';
import { vegMaterials } from './vegetationMeshes';
import { currentSpec } from './perfQuality'; // play7: far proxies follow lodBias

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

// ───────────────────────── play7: far location proxies ─────────────────────────
/**
 * A big location (fort, Hollow, village, wrecks, rig) is one merged mesh per material: 20–44 draws each, all of them
 * drawn from across the map. Past PROXY_D (× lodBias) the whole location draws as one vertex-coloured mesh (vertex
 * clustered at 1.2 m, colour = material colour × its texture's mean), its per-material meshes hidden.
 */
const PROXY_D = 480;
const texMean = new WeakMap<THREE.Texture, THREE.Color>();
function meanColor(m: THREE.Material): THREE.Color {
  const sm = m as THREE.MeshStandardMaterial; const c = new THREE.Color(1, 1, 1);
  if (sm.color) c.copy(sm.color);
  const map = sm.map;
  if (map) {
    let mc = texMean.get(map);
    if (!mc) {
      mc = new THREE.Color(0.55, 0.52, 0.48);
      const img = map.image as CanvasImageSource & { width?: number; height?: number } | undefined;
      try {
        if (img && img.width && img.height) {
          const cv = document.createElement('canvas'); cv.width = cv.height = 8; const cx = cv.getContext('2d', { willReadFrequently: true })!;
          cx.drawImage(img, 0, 0, 8, 8); const d = cx.getImageData(0, 0, 8, 8).data; let r = 0, g = 0, b = 0;
          for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
          const n = (d.length / 4) * 255; mc.setRGB(r / n, g / n, b / n, map.colorSpace === THREE.SRGBColorSpace ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace);
        }
      } catch { /* tainted / compressed: keep the neutral guess */ }
      texMean.set(map, mc);
    }
    c.multiply(mc);
  }
  return c;
}
let proxyMat: THREE.MeshStandardMaterial | null = null;
function buildProxy(meshes: THREE.Mesh[], used: THREE.Mesh[]): THREE.Mesh | null {
  const parts: THREE.BufferGeometry[] = [];
  for (const m of meshes) {
    const g = m.geometry; const pos = g.attributes.position as THREE.BufferAttribute; const nor = g.attributes.normal as THREE.BufferAttribute | undefined;
    if (!pos || !nor) continue;
    const mat = Array.isArray(m.material) ? m.material[0] : m.material;
    if ((mat as THREE.Material).transparent) continue;
    // untextured shader-coloured surfaces (procedural rock, drift sand) keep their own single draw
    if (!(mat as THREE.MeshStandardMaterial).map) continue;
    const col = meanColor(mat); used.push(m);
    const idx = clusterIndexP(g, 1.2) ?? g.index;
    const tri = idx ? idx.count : pos.count;
    const remap = new Map<number, number>(); const P: number[] = [], N: number[] = [], I: number[] = [];
    for (let t = 0; t < tri; t++) {
      const v = idx ? idx.getX(t) : t; let k = remap.get(v);
      if (k === undefined) { k = remap.size; remap.set(v, k); P.push(pos.getX(v), pos.getY(v), pos.getZ(v)); N.push(nor.getX(v), nor.getY(v), nor.getZ(v)); }
      I.push(k);
    }
    if (!I.length) continue;
    const ng = new THREE.BufferGeometry();
    ng.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); ng.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    const C = new Float32Array(P.length); for (let i = 0; i < C.length; i += 3) { C[i] = col.r; C[i + 1] = col.g; C[i + 2] = col.b; }
    ng.setAttribute('color', new THREE.BufferAttribute(C, 3)); ng.setIndex(I); parts.push(ng);
  }
  if (!parts.length) return null;
  const merged = mergeGeometries(parts, false); parts.forEach((g) => g.dispose()); if (!merged) return null;
  merged.computeBoundingSphere();
  proxyMat ??= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, envMapIntensity: 0.6 });
  const mesh = new THREE.Mesh(merged, proxyMat); mesh.name = 'poi_far_proxy'; mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.visible = false;
  return mesh;
}
/** Vertex clustering (same as perfCull's clusterIndex; kept local so pois.ts stays independent of perf code). */
function clusterIndexP(geo: THREE.BufferGeometry, cell: number): THREE.BufferAttribute | null {
  const pos = geo.attributes.position as THREE.BufferAttribute; const n = pos.count; const idx = geo.index;
  const rep = new Int32Array(n); const map = new Map<number, number>(); const inv = 1 / cell; const K = 65536;
  for (let i = 0; i < n; i++) {
    const key = ((Math.floor(pos.getX(i) * inv) + K) * 131072 + Math.floor(pos.getY(i) * inv) + K) * 131072 + Math.floor(pos.getZ(i) * inv) + K;
    const r = map.get(key); if (r === undefined) { map.set(key, i); rep[i] = i; } else rep[i] = r;
  }
  const triCount = (idx ? idx.count : n) / 3; const out: number[] = [];
  for (let t = 0; t < triCount; t++) {
    const a = rep[idx ? idx.getX(t * 3) : t * 3], b = rep[idx ? idx.getX(t * 3 + 1) : t * 3 + 1], c = rep[idx ? idx.getX(t * 3 + 2) : t * 3 + 2];
    if (a !== b && b !== c && a !== c) out.push(a, b, c);
  }
  return new THREE.BufferAttribute(n > 65535 ? new Uint32Array(out) : new Uint16Array(out), 1);
}
interface FarProxy { mesh: THREE.Mesh; parts: THREE.Mesh[]; center: THREE.Vector3; radius: number; on: boolean }

// ───────────────────────── shared materials ─────────────────────────
const sharedMats = new Map<string, THREE.Material>();
function shareMaterial(m: THREE.Material, key: string): THREE.Material {
  const src = isAssetKey(key) ? MANIFEST[key].source : '';
  // scanned (photogrammetry) props get only the ground-contact grime: their albedo already carries real wear
  if (src === 'polyhaven') { applyWeathering(m, { streaks: 0.3, moss: 0.4, chips: 0 }); return m; }
  if (src !== 'saltwake-procedural' || !m.name) return m;
  const hit = sharedMats.get(m.name); if (hit) return hit;
  const sm = m as THREE.MeshStandardMaterial;
  // weathering: nothing in the world is factory-fresh — slightly rougher, less env gloss
  if (sm.isMeshStandardMaterial && !sm.transparent && !sm.emissiveMap) { sm.roughness = Math.max(sm.roughness, 0.55); sm.envMapIntensity = 0.75; }
  if (!/glass|glow|lamp/i.test(m.name)) applyWeathering(m, /stone|plaster|concrete/i.test(m.name) ? { moss: 1.3 } : /rust|metal|plate|paint|corrugated|grate/i.test(m.name) ? { moss: 0.3, streaks: 1.4 } : {});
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

// cave4: the waterfall lives in caveFalls.ts

export const poiUniforms = { uTime: { value: 0 } };

/** Runs buildRockGeos() in a worker (falls back to the main thread). */
function buildRocksOffThread(): Promise<Record<string, THREE.BufferGeometry[]>> {
  return new Promise((resolve) => {
    let w: Worker | null = null;
    const fallback = (why: string) => { w?.terminate(); console.warn('[pois] rock worker unavailable, building on the main thread:', why); resolve(buildRockGeos()); };
    try { w = new Worker(new URL('./poiRocksWorker.ts', import.meta.url), { type: 'module' }); } catch (e) { fallback((e as Error).message); return; }
    w.onerror = (e) => fallback(e.message);
    w.onmessage = (ev: MessageEvent<{ out: Record<string, PackedGeo[]>; ms: number }>) => {
      w!.terminate();
      const res: Record<string, THREE.BufferGeometry[]> = {};
      for (const [k, list] of Object.entries(ev.data.out)) res[k] = list.map(unpackGeo);
      console.info(`[pois] rock forms built in worker: ${ev.data.ms.toFixed(0)} ms`);
      resolve(res);
    };
    w.postMessage('build');
  });
}

let sandM: THREE.MeshStandardMaterial | null = null;
/** Sand for drifts piled against wrecks/buildings: same scan as the beach, tinted to match the terrain's sand grade. */
function sandMat(): THREE.MeshStandardMaterial {
  if (sandM) return sandM;
  const t = new THREE.TextureLoader().load('./assets/textures/terrain/sand_dry_diff.jpg'); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  return (sandM = new THREE.MeshStandardMaterial({ name: 'sand_drift_proc', map: t, color: new THREE.Color(1.5, 1.2, 0.68).multiplyScalar(0.92), vertexColors: true, roughness: 0.95 }));
}
let lampM: { glow: THREE.MeshStandardMaterial; iron: THREE.MeshStandardMaterial; rope: THREE.MeshStandardMaterial } | null = null;
/**
 * art6: rope length for a hanging lamp: distance up to the first POI rock face overhead (arch / tunnel / stacks),
 * pushed 0.15 m into it; otherwise the authored length plus a little (cave ceilings come from the cave SDF and the
 * rendered surface can sit up to ~0.5 m above it).
 */
const lampRay = new THREE.Raycaster(); const lampProbe = new THREE.Mesh(undefined, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })); lampProbe.matrixAutoUpdate = false;
function lampRope(p: PlacedPiece, rockGeos: Record<string, THREE.BufferGeometry[]>): number {
  const top = new THREE.Vector3(p.x, p.y + 0.25, p.z); let best = Infinity;
  lampRay.set(top, new THREE.Vector3(0, 1, 0)); lampRay.far = 30;
  for (const q of POI_PIECES) {
    if (q.key !== '@arch' && q.key !== '@tunnel' && q.key !== '@stack') continue;
    if (Math.hypot(q.x - p.x, q.z - p.z) > 60) continue;
    const vs = rockGeos[q.key]; if (!vs) continue;
    lampProbe.geometry = vs[q.seed % vs.length]; pieceMatrix(q, lampProbe.matrixWorld);
    const hit = lampRay.intersectObject(lampProbe, false)[0]; if (hit && hit.distance < best) best = hit.distance;
  }
  return best < 30 ? best + 0.15 : (p.sy ?? 3) + 0.5;
}
/**
 * art6: the water under the tunnel roof was lit like open sea. A multiply overlay just above the calm water darkens
 * it toward the back of the vault (about 0.5), most at the rock lip into the lagoon (where the open-sea crest and
 * foam showed bright), and fades out at the mouth and inside the lagoon (which has its own dark water).
 */
function tunnelShade(p: PlacedPiece): THREE.Mesh {
  const g = new THREE.PlaneGeometry(26, 66, 13, 33); g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position as THREE.BufferAttribute; const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i), lz = pos.getZ(i) - 12; pos.setZ(i, lz); // local z: +21 mouth .. -21 back, the lip ~-34
    const ss = THREE.MathUtils.smoothstep;
    const along = 1 - ss(lz, 9, 21); // 0 at the mouth -> 1 inside
    const lip = Math.exp(-(((lz + 33) / 6) ** 2));
    const out = 1 - ss(lz, -46, -40); // into the lagoon: its own water shader
    const side = 1 - ss(Math.abs(lx), 7.5, 10);
    const k = 1 - side * (along * 0.5 + lip * 0.25) * (1 - out);
    col[i * 3] = k; col[i * 3 + 1] = k * 1.01; col[i * 3 + 2] = k * 1.03;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, blending: THREE.MultiplyBlending, transparent: true, premultipliedAlpha: true, depthWrite: false, toneMapped: false, fog: false }));
  m.position.set(p.x, 2.6, p.z); m.rotation.y = p.rotY; m.renderOrder = 2; m.name = 'tunnel_shade'; // above the tallest swell in the channel (crests poked through at 1.1 m); only seen from above
  return m;
}
function lampMats() {
  return lampM ??= {
    glow: new THREE.MeshStandardMaterial({ name: 'lamp_glow_proc', color: 0xffd9a0, emissive: 0xffa24a, emissiveIntensity: 2.2, roughness: 0.4 }),
    iron: new THREE.MeshStandardMaterial({ name: 'lamp_iron_proc', color: 0x2a2622, roughness: 0.7, metalness: 0.6 }),
    rope: new THREE.MeshStandardMaterial({ name: 'lamp_rope_proc', color: 0x5a4a34, roughness: 0.95 }),
  };
}
/**
 * Warm halo sprites on every lantern (one draw call). Kept ≥ ~2.5 px at any distance so lit entrances read from a
 * boat several hundred metres out ("lanterns = cave"), soft flicker per lamp.
 */
/**
 * Lantern halos. first15: half the old size, and scaled with darkness: full under the cave rock (aDark = 1), faint in
 * the open by daylight (uDay from the sun height), so lamps read as lamps at dusk and in the Hollow, not as glowing
 * balls in the afternoon.
 */
const lampDay = { value: 0.6 };
function lampGlows(xyz: number[]): THREE.Points {
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  const dark = new Float32Array(xyz.length / 3);
  for (let i = 0; i < dark.length; i++) dark[i] = caveRoofTop(xyz[i * 3], xyz[i * 3 + 2]) > xyz[i * 3 + 1] ? 1 : 0;
  g.setAttribute('aDark', new THREE.BufferAttribute(dark, 1));
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: poiUniforms.uTime, uDay: lampDay },
    vertexShader: /* glsl */`
      uniform float uTime; uniform float uDay; attribute float aDark; varying float vF;
      void main(){
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float ph = dot(position.xz, vec2(1.7, 2.3));
        float night = mix(0.12 + 0.88 * (1.0 - uDay) * (1.0 - uDay), 1.0, aDark);
        vF = (0.85 + 0.15*sin(uTime*7.0 + ph) * sin(uTime*3.1 + ph*0.7)) * night;
        gl_PointSize = max(0.58 * (0.55 + 0.45 * night) * 700.0 / max(-mv.z, 1.0), 1.5);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      varying float vF;
      void main(){ float r = length(gl_PointCoord - 0.5)*2.0; float a = exp(-r*r*6.0) * vF; if(a < 0.01) discard; gl_FragColor = vec4(vec3(1.0, 0.62, 0.28)*a*1.2, 1.0); }`,
  });
  const pts = new THREE.Points(g, m); pts.frustumCulled = false; pts.name = 'lampGlows'; pts.renderOrder = 4; return pts;
}
let sunLight: THREE.DirectionalLight | null = null;
/** Daylight 0..1 from the scene's sun (the first directional light), for the lantern halos. */
function updateDaylight(scene: THREE.Object3D | null): void {
  if (!scene) return;
  if (!sunLight?.parent) { sunLight = null; scene.traverse((o) => { if (!sunLight && (o as THREE.DirectionalLight).isDirectionalLight) sunLight = o as THREE.DirectionalLight; }); }
  if (!sunLight) return;
  const s = sunLight as THREE.DirectionalLight; const d = s.position.clone().sub(s.target.position).normalize();
  lampDay.value = THREE.MathUtils.smoothstep(d.y, -0.05, 0.3);
}

// ───────────────────────── system ─────────────────────────
interface InstGroup { key: string; meshes: THREE.InstancedMesh[]; mats: THREE.Matrix4[]; pos: THREE.Vector3[]; range: number; }

function pieceMatrix(p: PlacedPiece, out = new THREE.Matrix4()): THREE.Matrix4 {
  const e = new THREE.Euler(p.rotX ?? 0, p.rotY, p.rotZ ?? 0, 'YXZ');
  return out.compose(new THREE.Vector3(p.x, p.y, p.z), new THREE.Quaternion().setFromEuler(e), new THREE.Vector3(p.scale, p.scale * (p.sy ?? 1), p.scale));
}

/** first15: conform a long, low prop to the ground / deck under each vertex (every bag and stake sits on its support). */
const drapeCache = new Map<number, number>();
function drapeGeometry(g: THREE.BufferGeometry, p: PlacedPiece): void {
  const pos = g.getAttribute('position') as THREE.BufferAttribute; drapeCache.clear();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i); const k = Math.round(x * 10) * 100003 + Math.round(z * 10);
    let d = drapeCache.get(k); if (d === undefined) { d = drapeOffset(x, z, p.x, p.z, p.y); drapeCache.set(k, d); }
    pos.setY(i, pos.getY(i) + d);
  }
  pos.needsUpdate = true; g.computeBoundingSphere();
}

/** Yield to the browser only when this slice has run for a while (keeps frames flowing without stalling the build). */
let sliceStart = 0;
const yieldFrame = async () => { if (performance.now() - sliceStart > 12) { await new Promise<void>((res) => setTimeout(res, 0)); sliceStart = performance.now(); } };

export function createPois(): PoiSystem {
  const group = new THREE.Group(); group.name = 'pois';
  const glows: number[] = [];
  const small: THREE.Object3D[] = []; const big: THREE.Object3D[] = []; const inst: InstGroup[] = []; const waterfalls: THREE.Object3D[] = [];
  const proxies: FarProxy[] = []; // play7
  const t0 = performance.now();
  const cam = new THREE.Vector3(); const lastFill = new THREE.Vector3(1e9, 0, 0); let timer = 0;
  // procedural rock forms (marching cubes etc.) are built in a worker while the models load
  const rocksPromise = buildRocksOffThread();
  const ready = (async () => {
    // 1) load every model used (in parallel)
    const keys = [...new Set(POI_PIECES.map((p) => p.key))].filter((k) => !k.startsWith('@'));
    const parts = new Map<string, PartSrc[]>();
    await Promise.all(keys.map(async (k) => { try { parts.set(k, await modelParts(k)); } catch (e) { console.warn('[pois] failed to load', k, (e as Error).message); } }));
    const tLoad = performance.now(); sliceStart = tLoad;
    // 2) procedural rock variants
    const rockMat = vegMaterials().rock;
    const rockGeos = await rocksPromise;
    const tRocks = performance.now();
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
    const tInst = performance.now();
    // 4) merged clusters per location: big (always) + small props (near only)
    const byPoi = new Map<string, PlacedPiece[]>();
    for (const p of POI_PIECES) { const a = byPoi.get(p.poi) ?? []; a.push(p); byPoi.set(p.poi, a); }
    const m4 = new THREE.Matrix4();
    // Merge groups: each big location is its own group; the 8 homesteads and the cays (small, identical-ish layouts
    // far apart) share one "outer ring" group, so their ~12 materials each don't multiply into ~130 draw calls.
    type Buckets = { big: Map<THREE.Material, THREE.BufferGeometry[]>; small: Map<THREE.Material, THREE.BufferGeometry[]> };
    const groups = new Map<string, Buckets>();
    const groupOf = (poi: string) => (/^home_|^cay/.test(poi) ? 'outer' : poi);
    let busy = 0;
    for (const [poi, list] of byPoi) {
      const tb = performance.now();
      const gk = groupOf(poi);
      const buckets = groups.get(gk) ?? { big: new Map(), small: new Map() }; groups.set(gk, buckets);
      for (const p of list) {
        if (p.key === '@waterfall') {
          const w = createWaterfall(3.6 * p.scale, 10.5 * (p.sy ?? 1), poiUniforms.uTime); w.position.set(p.x, p.y, p.z); w.rotation.y = p.rotY; group.add(w); waterfalls.push(w);
          // art6: still water over the Smugglers' Stair plunge pool (HOLLOW_POOL in shared/world.ts), hides the sea's surf lip there
          if (Math.hypot(p.x + 178.4, p.z - 36) < 1) { const pond = createPond(5.2, 4.6, poiUniforms.uTime); pond.position.set(-185, 0.14, 37.5); group.add(pond); }
          continue; // cave4: layered falling water
        }
        if (p.key === '@lamp') {
          // hanging lantern: glass body + cap on a rope running `sy` metres up to whatever it hangs from
          // art6: the rope is measured up to the rock actually overhead (sea arch / tunnel vault) and ends in an iron
          // ring bolt on a plate set into the rock, so no lantern floats under a ceiling it doesn't reach
          const ropeLen = lampRope(p, rockGeos);
          const rope = new THREE.CylinderGeometry(0.012, 0.012, ropeLen, 4); rope.translate(0, 0.25 + ropeLen / 2, 0);
          const body = new THREE.CylinderGeometry(0.11, 0.13, 0.3, 8); body.translate(0, 0, 0);
          const cap = new THREE.ConeGeometry(0.17, 0.14, 8); cap.translate(0, 0.22, 0);
          const bail = new THREE.TorusGeometry(0.06, 0.012, 4, 10); bail.translate(0, 0.32, 0);
          const bolt = new THREE.TorusGeometry(0.05, 0.014, 4, 10); bolt.translate(0, 0.2 + ropeLen, 0);
          const plate = new THREE.CylinderGeometry(0.13, 0.15, 0.06, 6); plate.translate(0, 0.27 + ropeLen + 0.04, 0);
          for (const [g, mat] of [[rope, lampMats().rope], [cap, lampMats().iron], [bail, lampMats().iron], [bolt, lampMats().iron], [plate, lampMats().iron], [body, lampMats().glow]] as [THREE.BufferGeometry, THREE.Material][]) {
            g.deleteAttribute('uv'); g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
            g.translate(p.x, p.y, p.z); const a = buckets.small.get(mat) ?? []; a.push(g); buckets.small.set(mat, a);
          }
          glows.push(p.x, p.y, p.z); continue;
        }
        if (p.key === '@tunnel') group.add(tunnelShade(p)); // art6
        if (p.key === 'water_tower') { const v = new THREE.Vector3(0.68, 21.0, 0.4).applyMatrix4(pieceMatrix(p)); glows.push(v.x, v.y, v.z); }
        if (p.key === 'lantern_post') { const v = new THREE.Vector3(0, 2.0, 0.42).applyMatrix4(pieceMatrix(p)); glows.push(v.x, v.y, v.z); }
        let src: PartSrc[];
        if (p.key.startsWith('@')) { const vs = rockGeos[p.key]; if (!vs) continue; src = [{ geometry: vs[p.seed % vs.length], material: p.key === '@drift' ? sandMat() : rockMat }]; }
        else { if (isAssetKey(p.key) && MANIFEST[p.key].source === 'polyhaven') continue; src = parts.get(p.key) ?? []; }
        const size = isAssetKey(p.key) ? Math.max(...(MANIFEST[p.key].size ?? [1, 1, 1])) * p.scale : 99;
        const bucket = size >= 3.4 ? buckets.big : buckets.small;
        // first15: sandbag walls face either way (seeded), so neighbouring walls don't repeat
        if (p.key === 'sandbag_wall' && p.seed % 2) pieceMatrix({ ...p, rotY: p.rotY + Math.PI }, m4); else pieceMatrix(p, m4);
        const drape = DRAPE_KEYS.has(p.key);
        for (const part of src) {
          const g = part.geometry.clone(); g.applyMatrix4(m4);
          if (drape) drapeGeometry(g, p);
          const a = bucket.get(part.material) ?? []; a.push(g); bucket.set(part.material, a);
        }
      }
      busy += performance.now() - tb;
      await yieldFrame();
    }
    for (const [gk, buckets] of groups) {
      const tb = performance.now();
      const bigHere: THREE.Mesh[] = []; // play7
      for (const [kind0, map] of Object.entries(buckets)) {
        const kind = gk === 'outer' ? 'big' : kind0; // a ring-wide mesh can't be range-culled as "small"
        for (const [mat, geos] of map) {
          const merged = mergeGeometries(geos, false); geos.forEach((g) => g.dispose());
          if (!merged) continue;
          merged.computeBoundingSphere();
          const mesh = new THREE.Mesh(merged, mat); mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = `poi_${gk}_${kind0}`;
          mesh.matrixAutoUpdate = false; group.add(mesh);
          (kind === 'small' ? small : big).push(mesh);
          if (kind0 === 'big' && gk !== 'outer') bigHere.push(mesh);
        }
      }
      if (bigHere.length >= 4) { // play7: one-draw far proxy for this location
        const used: THREE.Mesh[] = []; const px = buildProxy(bigHere, used);
        if (px && used.length >= 3) {
          const bb = new THREE.Box3(); for (const m of bigHere) { m.geometry.computeBoundingBox(); bb.union(m.geometry.boundingBox!); }
          const sp = bb.getBoundingSphere(new THREE.Sphere()); group.add(px);
          proxies.push({ mesh: px, parts: used, center: sp.center, radius: sp.radius, on: false });
        }
      }
      busy += performance.now() - tb;
      await yieldFrame();
    }
    if (glows.length) group.add(lampGlows(glows));
    console.info(`[pois] ${POI_PIECES.length} pieces: load ${(tLoad - t0).toFixed(0)} ms, build ${(performance.now() - tLoad).toFixed(0)} ms (rocks wait ${(tRocks - tLoad).toFixed(0)}, instanced ${(tInst - tRocks).toFixed(0)}, merge ${(performance.now() - tInst).toFixed(0)}, of which main-thread busy ${busy.toFixed(0)}), ${group.children.length} meshes (${inst.reduce((a, g) => a + g.meshes.length, 0)} instanced, ${big.length} big, ${small.length} small)`);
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
    // play7: far locations draw their one-mesh proxy instead (hysteresis 30 m)
    const pd = PROXY_D * Math.min(1, currentSpec().lodBias);
    for (const p of proxies) {
      const d = p.center.distanceTo(cam) - p.radius; const on = p.on ? d > pd - 30 : d > pd;
      p.on = on && d < BIG_RANGE; p.mesh.visible = p.on;
      if (p.on) for (const m of p.parts) m.visible = false;
    }
  }
  return {
    group, ready,
    update(dt, camera) {
      poiUniforms.uTime.value += dt;
      camera.getWorldPosition(cam); timer += dt;
      if (cam.distanceToSquared(lastFill) > 25 || timer > 1.5) { refill(); lastFill.copy(cam); timer = 0; let root: THREE.Object3D = group; while (root.parent) root = root.parent; updateDaylight(root); }
    },
  };
}
