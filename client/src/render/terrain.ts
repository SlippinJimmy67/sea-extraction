/**
 * OWNER: terrain worker.
 * Island terrain: tiled heightfield meshes (128 m tiles, 4 index LODs + skirts) built from the cached
 * height blocks in shared/world.ts, shaded by a splat material (wet sand, dry sand, grass, jungle floor,
 * dirt paths, triplanar rock) with macro variation and anti-tiling.
 */
import * as THREE from 'three';
import { terrainHeight, WORLD_SIZE, HOLLOW_ENTRANCES } from '@shared/world';
import { TILE, type TileData } from './terrainData';
import { currentSpec } from './perfQuality'; // play7: LOD distances follow the preset's lodBias

/** Seabed sheet heights: exact function (cheap far from islands; only 33k samples). */
const seabedApprox = (x: number, z: number) => terrainHeight(x, z);
import { Noise2D } from '@shared/noise';

const TEX = './assets/textures/terrain/';

export interface TerrainSystem {
  group: THREE.Group;
  material: THREE.MeshStandardMaterial;
  update(camera: THREE.Camera): void;
}

// ───────────────────────── textures ─────────────────────────
const loader = new THREE.TextureLoader();
function tex(name: string, srgb: boolean, aniso: number): THREE.Texture {
  const t = loader.load(TEX + name);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = aniso;
  return t;
}

/** Tileable macro-noise texture: R large blotches, G medium, B fine, A ridged. */
function macroTexture(): THREE.DataTexture {
  const N = 256; const n = new Noise2D(9001); const data = new Uint8Array(N * N * 4);
  // tileable by sampling noise on a torus-like blend of 4 shifted copies
  const tileable = (f: (x: number, y: number) => number, x: number, y: number) => {
    const u = x / N, v = y / N;
    return f(x, y) * (1 - u) * (1 - v) + f(x - N, y) * u * (1 - v) + f(x, y - N) * (1 - u) * v + f(x - N, y - N) * u * v;
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const r = tileable((a, b) => n.fbm(a / 64, b / 64, 4), x, y);
    const g = tileable((a, b) => n.fbm(a / 22 + 40, b / 22, 3), x, y);
    const b2 = tileable((a, b) => n.fbm(a / 7 - 20, b / 7, 2), x, y);
    const a2 = tileable((a, b) => n.ridged(a / 40 + 7, b / 40, 3), x, y);
    const k = (y * N + x) * 4;
    data[k] = Math.max(0, Math.min(255, (r * 0.5 + 0.5) * 255));
    data[k + 1] = Math.max(0, Math.min(255, (g * 0.5 + 0.5) * 255));
    data[k + 2] = Math.max(0, Math.min(255, (b2 * 0.5 + 0.5) * 255));
    data[k + 3] = Math.max(0, Math.min(255, a2 * 255));
  }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

// ───────────────────────── shader ─────────────────────────
const SPLAT_PARS = /* glsl */`
uniform sampler2D tSandD, tSandN, tWetD, tGrassD, tGrassN, tJungD, tJungN, tRockD, tRockN, tDirtD, tMacro; uniform float uDebug; uniform vec4 uSink;
varying vec3 vWPos; varying vec3 vWNrm; varying vec4 vSplat;
const mat2 ROT = mat2(0.8, -0.6, 0.6, 0.8);
vec3 nrm(vec4 t) { return t.xyz * 2.0 - 1.0; }
// anti-tiling: blend a second, rotated & rescaled lookup by a macro mask
vec4 atD(sampler2D t, vec2 uv, float m) { return mix(texture2D(t, uv), texture2D(t, ROT * uv * 0.41 + 0.37), m); }
vec2 atN(sampler2D t, vec2 uv, float m) {
  vec3 a = nrm(texture2D(t, uv)); vec3 b = nrm(texture2D(t, ROT * uv * 0.41 + 0.37));
  vec2 bxy = b.xy * ROT; // rotate back into world frame
  return mix(a.xy, bxy, m);
}
float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
`;

const SPLAT_FRAG = /* glsl */`
  vec3 N = normalize(vWNrm);
  vec3 P = vWPos;
  float h = P.y;
  float slope = 1.0 - N.y;
  vec4 mac = texture2D(tMacro, P.xz / 420.0);
  vec4 mac2 = texture2D(tMacro, P.xz / 61.0 + 0.5);
  float atm = smoothstep(0.35, 0.65, mac2.g);

  // ---- layer samples (top projection)
  vec2 uvS = P.xz / 5.5, uvG = P.xz / 4.0, uvJ = P.xz / 3.2, uvD = P.xz / 3.0;
  vec3 cSand = atD(tSandD, uvS, atm).rgb * vec3(1.5, 1.2, 0.68);
  vec3 cWet = atD(tWetD, uvS * 0.9, atm).rgb * vec3(1.15, 1.0, 0.78);
  vec3 cGrass = atD(tGrassD, uvG, atm).rgb;
  vec3 cJung = atD(tJungD, uvJ, atm).rgb * vec3(0.8, 0.72, 0.58);
  vec3 cDirt = mix(atD(tDirtD, uvD, atm).rgb * vec3(1.05, 0.95, 0.85), cJung, 0.25 * vSplat.x);
  vec2 nSand = atN(tSandN, uvS, atm), nGrass = atN(tGrassN, uvG, atm), nJung = atN(tJungN, uvJ, atm);

  // ---- triplanar rock (two scales). Blend weights come mostly from the true face normal: on tall cliff triangles the
  // interpolated vertex normal disagrees with the face and the wrong projection smeared the texture down the wall.
  vec3 Ng = normalize(cross(dFdx(P), dFdy(P))); Ng *= sign(dot(Ng, N) + 1e-4);
  // art6: less face normal (0.75 -> 0.45) and a softer power: per-triangle projection flips read as a diamond
  // patchwork on steep faceted slopes (the sinkhole crater); a little of it still keeps tall cliffs from smearing
  vec3 tw = pow(abs(normalize(mix(N, Ng, 0.45))), vec3(5.0)); tw /= (tw.x + tw.y + tw.z);
  float rs = 1.0 / 7.0;
  vec2 uvX = P.zy * rs, uvY = P.xz * rs, uvZ = P.xy * rs;
  vec3 cRock = texture2D(tRockD, uvX).rgb * tw.x + texture2D(tRockD, uvY).rgb * tw.y + texture2D(tRockD, uvZ).rgb * tw.z;
  vec3 cRock2 = texture2D(tRockD, uvX * 0.31).rgb * tw.x + texture2D(tRockD, uvY * 0.31).rgb * tw.y + texture2D(tRockD, uvZ * 0.31).rgb * tw.z;
  cRock = mix(cRock, cRock2, 0.45);
  vec3 tnX = nrm(texture2D(tRockN, uvX)), tnY = nrm(texture2D(tRockN, uvY)), tnZ = nrm(texture2D(tRockN, uvZ));
  tnX = vec3(tnX.xy + N.zy, abs(tnX.z) * N.x);
  tnY = vec3(tnY.xy + N.xz, abs(tnY.z) * N.y);
  tnZ = vec3(tnZ.xy + N.xy, abs(tnZ.z) * N.z);
  vec3 nRock = normalize(tnX.zyx * tw.x + tnY.xzy * tw.y + tnZ.xyz * tw.z);
  // weathered warm-grey rock (desaturate the sandstone a bit, darker low down)
  cRock = mix(vec3(lum(cRock)), cRock, 0.44) * vec3(0.92, 0.87, 0.8) * mix(0.75, 1.05, mac2.r);
  // second rock tone: cool grey basalt in macro patches and on the high crags (breaks the single red band)
  float basalt = max(smoothstep(0.52, 0.74, mac.a + (mac2.g - 0.5) * 0.35), smoothstep(28.0, 60.0, h) * 0.75);
  cRock = mix(cRock, vec3(lum(cRock)) * vec3(0.78, 0.8, 0.84) * 1.08, basalt * 0.8);

  // ---- weights
  float sandLine = 1.55 + (mac.g - 0.5) * 1.6 + (mac2.b - 0.5) * 0.5 + vSplat.y * 0.3;
  float wSand = 1.0 - smoothstep(sandLine - 0.35, sandLine + 0.35, h);
  float wetLine = 0.45 + (mac2.r - 0.5) * 0.35;
  float wWet = (1.0 - smoothstep(wetLine - 0.3, wetLine + 0.15, h)) * wSand;
  wSand -= wWet;
  float veg = 1.0 - wSand - wWet;
  float jung = smoothstep(0.3, 0.7, vSplat.x + (mac.r - 0.5) * 0.4 + (mac2.g - 0.5) * 0.2);
  float wJung = veg * jung;
  float wGrass = veg * (1.0 - jung);
  float wDirt = veg * vSplat.y;
  wJung *= (1.0 - vSplat.y); wGrass *= (1.0 - vSplat.y);
  float rockSlope = 0.30 + vSplat.x * 0.14 - vSplat.z * 0.16 + (mac2.g - 0.5) * 0.12 - smoothstep(-1.0, -6.0, h) * 0.1;
  // art6: per-pixel noise on the rock / moss threshold, so the edge wanders through each triangle instead of
  // following the vertex splat (no per-triangle diamonds on steep ground)
  float pn = texture2D(tMacro, P.xz / 6.3 + vec2(P.y * 0.031, -P.y * 0.02)).g * 0.6 + texture2D(tMacro, P.xz / 1.9 + vec2(-P.y * 0.05, P.y * 0.04)).b * 0.4;
  rockSlope += (pn - 0.5) * 0.3;
  float wRock = smoothstep(rockSlope, rockSlope + 0.16, slope) + vSplat.z * smoothstep(0.05, 0.15, slope + (pn - 0.5) * 0.1) * 0.5 * veg;
  wRock = clamp(wRock, 0.0, 1.0);
  // sharpen using texture "height" (luminance)
  float hS = lum(cSand), hW = lum(cWet), hG = lum(cGrass) + 0.1, hJ = lum(cJung), hD = lum(cDirt), hR = lum(cRock) + 0.15;
  vec4 w1 = vec4(wSand, wWet, wGrass, wJung) * (vec4(hS, hW, hG, hJ) + 0.5);
  float wD = wDirt * (hD + 0.5);
  float mx = max(max(max(w1.x, w1.y), max(w1.z, w1.w)), wD);
  w1 = max(w1 - mx + 0.22, 0.0); wD = max(wD - mx + 0.22, 0.0);
  float tot = w1.x + w1.y + w1.z + w1.w + wD + 1e-4;
  w1 /= tot; wD /= tot;
  vec3 base = cSand * w1.x + cWet * w1.y + cGrass * w1.z + cJung * w1.w + cDirt * wD;
  vec2 nb = nSand * (w1.x + w1.y) * 0.22 + nGrass * w1.z + nJung * (w1.w + wD);
  float rbase = 0.92 * w1.x + 0.42 * w1.y + 0.95 * w1.z + 0.9 * w1.w + 0.96 * wD;
  // rock over everything with a height-aware edge
  float rEdge = smoothstep(0.0, 0.35, wRock + (hR - 0.45) * 0.6 * wRock - 0.25);
  vec3 col = mix(base, cRock, rEdge);
  vec3 nW = normalize(vec3(nb.x, 0.0, nb.y) * 0.9 + N);
  nW = normalize(mix(nW, nRock, rEdge));
  float rough = mix(rbase, 0.82, rEdge);

  // marsh mud: dark, wet, glossy
  float marsh = vSplat.w * veg * (1.0 - rEdge);
  col = mix(col, cJung * vec3(0.55, 0.52, 0.42), marsh * 0.75);
  rough = mix(rough, 0.5, marsh);

  // canopy shade on the jungle floor (ambient occlusion from trees we can't see here)
  col *= mix(1.0, 0.72, clamp(vSplat.x, 0.0, 1.0) * veg * (1.0 - rEdge));
  // macro colour variation (sun-bleached vs. lush patches)
  col *= mix(0.86, 1.1, mac.r) * mix(0.94, 1.05, mac2.b);
  col = mix(col, col * vec3(1.08, 1.02, 0.86), (1.0 - mac.b) * 0.35 * (w1.z + w1.w));

  // the Hollow's summit sinkhole: walls fall away into darkness, so the hole reads from the air and from the rim
  float sinkD = length(P.xz - uSink.xy);
  float pit = (1.0 - smoothstep(uSink.z * 0.45, uSink.z * 1.05, sinkD)) * smoothstep(1.0, 14.0, uSink.w - h);
  col *= mix(1.0, 0.16, pit);

  // wetness band just above the waterline + everything underwater
  float wet = 1.0 - smoothstep(0.05, 0.7 + mac2.r * 0.4, h);
  col *= mix(1.0, 0.62, wet);
  rough = mix(rough, 0.32, wet * (1.0 - smoothstep(-0.1, -0.5, h)));
  // underwater: sand ripples + darker rock + slight green algae tint deeper
  float under = smoothstep(0.0, -1.0, h);
  if (under > 0.0) {
    vec2 rd = normalize(vec2(0.8, 0.6) + (mac.rg - 0.5) * 1.2);
    float ph = dot(P.xz, rd) * 1.6 + mac2.g * 9.0;
    float rip = cos(ph) * 0.22 * (1.0 - rEdge) * under * smoothstep(-25.0, -2.0, h);
    rip *= 1.0 - smoothstep(0.4, 1.2, fwidth(ph)); // fade before it aliases
    nW = normalize(nW + vec3(rd.x, 0.0, rd.y) * rip);
    col = mix(col, col * vec3(0.72, 0.82, 0.74), smoothstep(-2.0, -14.0, h) * 0.6);
    col *= mix(1.0, 0.78, rEdge * under);
  }
  diffuseColor.rgb = col;
  if (uDebug > 0.5) diffuseColor.rgb = uDebug > 1.5 ? vec3(w1.z, w1.w, wD) : vSplat.rgb;
`;

/** Sinkhole centre (world xz), radius and rim height, for the pit darkening. */
function sinkUniform(): THREE.Vector4 {
  const e = HOLLOW_ENTRANCES.find((q) => q.id === 'sinkhole');
  if (!e) return new THREE.Vector4(0, 0, 0, -999);
  let rim = 0; for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; rim += terrainHeight(e.x + Math.cos(a) * 24, e.z + Math.sin(a) * 24); }
  return new THREE.Vector4(e.x, e.z, 22, rim / 12);
}

export function createTerrainMaterial(renderer?: THREE.WebGLRenderer): THREE.MeshStandardMaterial {
  const aniso = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 4;
  const uniforms = {
    tSandD: { value: tex('sand_dry_diff.jpg', true, aniso) }, tSandN: { value: tex('sand_dry_nor.jpg', false, aniso) },
    tWetD: { value: tex('sand_wet_diff.jpg', true, aniso) },
    tGrassD: { value: tex('grass_diff.jpg', true, aniso) }, tGrassN: { value: tex('grass_nor.jpg', false, aniso) },
    tJungD: { value: tex('jungle_diff.jpg', true, aniso) }, tJungN: { value: tex('jungle_nor.jpg', false, aniso) },
    tRockD: { value: tex('rock_diff.jpg', true, aniso) }, tRockN: { value: tex('rock_nor.jpg', false, aniso) },
    tDirtD: { value: tex('dirt_diff.jpg', true, aniso) },
    tMacro: { value: macroTexture() },
    uDebug: { value: Number(new URLSearchParams(location.search).get('terrainDebug') ?? 0) },
    uSink: { value: sinkUniform() },
  };
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aSplat;\nvarying vec3 vWPos; varying vec3 vWNrm; varying vec4 vSplat;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSplat = aSplat;\nvWPos = (modelMatrix * vec4(position, 1.0)).xyz;\nvWNrm = normalize(mat3(modelMatrix) * normal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + SPLAT_PARS + '\nvec3 gSplatN; float gSplatRough;')
      .replace('#include <map_fragment>', SPLAT_FRAG + '\n gSplatN = nW; gSplatRough = rough;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gSplatRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(gSplatN, 0.0)).xyz);')
      // dry ground is matte: damp sky/sun-disc reflections except on wet sand and underwater
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n reflectedLight.indirectSpecular *= mix(0.3, 0.6, wet);');
  };
  mat.customProgramCacheKey = () => 'saltwake-terrain-v2';
  return mat;
}

// ───────────────────────── geometry ─────────────────────────
interface Tile { meshes: THREE.Mesh[]; cx: number; cz: number; maxH: number; x0: number; z0: number; merged?: boolean; }

/** cave4: any fine cell of the coarse quad is a cave opening. */
function cutCell(hole: Uint8Array, m: number, i: number, j: number, step: number): boolean {
  for (let q = j; q < Math.min(m, j + step); q++) for (let p = i; p < Math.min(m, i + step); p++) if (hole[q * m + p]) return true;
  return false;
}
/** Meshes for one tile: shared vertex buffers, 4 index LODs (step 1,2,4,8) each with its own skirt ring. */
function tileMeshes(d: TileData, mat: THREE.Material): Tile {
  const { n, edge } = d;
  const pos = new THREE.BufferAttribute(d.pos, 3), nor = new THREE.BufferAttribute(d.nor, 4, true), spl = new THREE.BufferAttribute(d.spl, 4, true);
  const meshes: THREE.Mesh[] = [];
  for (const step of [1, 2, 4, 8]) {
    if ((n - 1) % step !== 0) continue;
    const idx: number[] = [];
    for (let j = 0; j < n - 1; j += step) for (let i = 0; i < n - 1; i += step) {
      const a = j * n + i, b = a + step, c = a + step * n, e = c + step;
      if (d.hole && cutCell(d.hole, n - 1, i, j, step)) continue; // cave4
      if (((i / step) + (j / step)) % 2 === 0) idx.push(a, c, b, b, c, e); else idx.push(a, c, e, a, e, b);
    }
    for (let k = 0; k < edge.length; k += step) {
      const k2 = (k + step) % edge.length;
      const a = edge[k], b = edge[k2], sa = n * n + k, sb = n * n + k2;
      idx.push(a, sa, b, b, sa, sb);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', pos); g.setAttribute('normal', nor); g.setAttribute('aSplat', spl);
    g.setIndex(idx); g.computeBoundingSphere(); g.computeBoundingBox();
    const m = new THREE.Mesh(g, mat);
    m.position.set(d.x0, 0, d.z0); m.receiveShadow = true; m.castShadow = d.maxH > 2;
    m.matrixAutoUpdate = false; m.updateMatrix(); m.visible = false; m.name = 'terrainTile';
    meshes.push(m);
  }
  return { meshes, cx: d.x0 + TILE / 2, cz: d.z0 + TILE / 2, maxH: d.maxH, x0: d.x0, z0: d.z0 };
}

// ───────────────────────── play7: merged far chunks ─────────────────────────
/** Tiles per side of a merged far chunk (4 x 128 m = 512 m). */
const CHUNK = 4;
interface Chunk { tiles: Tile[]; x0: number; z0: number; x1: number; z1: number; maxH: number; far: THREE.Mesh[]; cur: number }
/**
 * One mesh for a chunk's tiles at a coarse LOD (step 4 / 8 index sets): only the vertices those indices use are
 * copied (world-space positions), so a far island costs one draw instead of up to 16.
 */
function mergeLod(tiles: Tile[], lod: number, mat: THREE.Material): THREE.Mesh | null {
  const parts: { t: Tile; g: THREE.BufferGeometry }[] = [];
  let nv = 0, ni = 0; const remaps: Map<number, number>[] = [];
  for (const t of tiles) {
    const m = t.meshes[Math.min(lod, t.meshes.length - 1)]; const g = m.geometry; const idx = g.index!;
    const rm = new Map<number, number>();
    for (let i = 0; i < idx.count; i++) { const v = idx.getX(i); if (!rm.has(v)) rm.set(v, nv + rm.size); }
    parts.push({ t, g }); remaps.push(rm); nv += rm.size; ni += idx.count;
  }
  if (!ni) return null;
  const pos = new Float32Array(nv * 3), nor = new Int8Array(nv * 4), spl = new Uint8Array(nv * 4);
  const index = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni); let k = 0;
  parts.forEach(({ t, g }, pi) => {
    const rm = remaps[pi]; const P = g.attributes.position.array as Float32Array; const N = g.attributes.normal.array as Int8Array; const S = (g.attributes.aSplat as THREE.BufferAttribute).array as Uint8Array;
    for (const [src, dst] of rm) {
      pos[dst * 3] = P[src * 3] + t.x0; pos[dst * 3 + 1] = P[src * 3 + 1]; pos[dst * 3 + 2] = P[src * 3 + 2] + t.z0;
      for (let q = 0; q < 4; q++) { nor[dst * 4 + q] = N[src * 4 + q]; spl[dst * 4 + q] = S[src * 4 + q]; }
    }
    const idx = g.index!; for (let i = 0; i < idx.count; i++) index[k++] = rm.get(idx.getX(i))!;
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true)); g.setAttribute('aSplat', new THREE.BufferAttribute(spl, 4, true));
  g.setIndex(new THREE.BufferAttribute(index, 1)); g.computeBoundingSphere(); g.computeBoundingBox();
  const m = new THREE.Mesh(g, mat); m.name = 'terrainFar'; m.receiveShadow = true; m.castShadow = false;
  m.matrixAutoUpdate = false; m.visible = false;
  return m;
}

/**
 * Terrain system. Tiles are added via `addTiles` (from the world worker, or synchronously via buildAllTiles()).
 * The seabed sheet is built immediately from the (possibly still cold) height cache at 15 m spacing.
 */
export function createTerrain(renderer?: THREE.WebGLRenderer, tileData?: TileData[]): TerrainSystem & { addTiles(t: TileData[]): void } {
  const group = new THREE.Group(); group.name = 'terrain';
  const mat = createTerrainMaterial(renderer);
  const tiles: Tile[] = [];
  const chunks = new Map<number, Chunk>();
  const addTiles = (list: TileData[]) => {
    for (const d of list) {
      const t = tileMeshes(d, mat); tiles.push(t); for (const m of t.meshes) group.add(m);
      // play7: group tiles into 512 m chunks; far chunks draw one merged mesh (LOD 2 past 260 m, LOD 3 past 600 m)
      const ci = Math.floor(d.x0 / (TILE * CHUNK)), cj = Math.floor(d.z0 / (TILE * CHUNK)); const key = (ci + 64) * 256 + cj + 64;
      let c = chunks.get(key);
      if (!c) chunks.set(key, (c = { tiles: [], x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity, maxH: -Infinity, far: [], cur: -1 }));
      c.tiles.push(t); c.x0 = Math.min(c.x0, d.x0); c.z0 = Math.min(c.z0, d.z0); c.x1 = Math.max(c.x1, d.x0 + TILE); c.z1 = Math.max(c.z1, d.z0 + TILE); c.maxH = Math.max(c.maxH, d.maxH);
      for (const m of c.far) { m.removeFromParent(); m.geometry.dispose(); } c.far = []; c.cur = -1;
    }
    for (const c of chunks.values()) {
      if (c.far.length || c.tiles.length < 2) continue;
      for (const lod of [2, 3]) { const m = mergeLod(c.tiles, lod, mat); if (m) { group.add(m); c.far.push(m); } }
    }
  };
  if (tileData) addTiles(tileData);
  {
    const size = WORLD_SIZE + 600, seg = 180; const g = new THREE.PlaneGeometry(size, size, seg, seg); g.rotateX(-Math.PI / 2);
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i); p.setY(i, Math.min(seabedApprox(x, z) - 1.5, -7)); }
    g.computeVertexNormals();
    g.setAttribute('aSplat', new THREE.BufferAttribute(new Uint8Array(p.count * 4), 4, true));
    const m = new THREE.Mesh(g, mat); m.receiveShadow = false; m.name = 'seabed'; group.add(m);
  }
  const tmp = new THREE.Vector3();
  return {
    group, material: mat, addTiles,
    update(camera) {
      camera.getWorldPosition(tmp);
      const lb = Math.min(1, currentSpec().lodBias); const L0 = 90 * lb, L1 = 260 * lb, L2 = 600 * lb; // play7
      for (const c of chunks.values()) {
        const dx = Math.max(0, c.x0 - tmp.x, tmp.x - c.x1), dz = Math.max(0, c.z0 - tmp.z, tmp.z - c.z1);
        const d = Math.sqrt(dx * dx + dz * dz + (Math.max(0, tmp.y - c.maxH) * 0.5) ** 2);
        const sel = c.far.length === 2 ? (d >= L2 ? 1 : d >= L1 ? 0 : -1) : -1;
        if (sel !== c.cur) { c.cur = sel; for (let i = 0; i < c.far.length; i++) c.far[i].visible = i === sel; }
        for (const t of c.tiles) { t.merged = sel >= 0; if (t.merged) for (const m of t.meshes) m.visible = false; }
      }
      for (const t of tiles) {
        const dx = Math.max(0, Math.abs(tmp.x - t.cx) - TILE / 2), dz = Math.max(0, Math.abs(tmp.z - t.cz) - TILE / 2);
        const d = Math.hypot(dx, dz, Math.max(0, tmp.y - t.maxH) * 0.5);
        const lod = d < L0 ? 0 : d < L1 ? 1 : d < L2 ? 2 : 3;
        const sel = Math.min(lod, t.meshes.length - 1);
        if (t.merged) continue; // play7: drawn by its chunk's merged mesh
        for (let i = 0; i < t.meshes.length; i++) t.meshes[i].visible = i === sel;
      }
    },
  };
}
