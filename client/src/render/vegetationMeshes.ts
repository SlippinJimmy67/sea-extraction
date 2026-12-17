/**
 * OWNER: terrain worker.
 * Procedural vegetation / rock / driftwood meshes (hi + lo LOD per variant) and their materials.
 * Foliage uses alpha-tested cards textured with leaf atlases baked from ambientCG CC0 leaf scans
 * (client/public/assets/nature/*.png). Every geometry carries `aWind` (x = sway weight, y = flutter).
 */
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mulberry32 } from '@shared/rng';
import { Noise2D } from '@shared/noise';
import type { ScatterKind } from '@shared/scatter';

const NATURE = './assets/nature/';
const TEX = './assets/textures/terrain/';
const UP = new THREE.Vector3(0, 1, 0);

export interface Part { geometry: THREE.BufferGeometry; material: THREE.Material; shadow: boolean; }
export interface ModelLods { hi: Part[]; lo: Part[]; /** very cheap far model (trees only) */ far?: Part[]; }

// ───────────────────────── geometry helpers ─────────────────────────
interface Build { pos: number[]; nor: number[]; uv: number[]; col: number[]; wind: number[]; idx: number[]; }
const newBuild = (): Build => ({ pos: [], nor: [], uv: [], col: [], wind: [], idx: [] });
function toGeo(b: Build): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
  g.setAttribute('aWind', new THREE.Float32BufferAttribute(b.wind, 2));
  g.setIndex(b.idx);
  return g;
}
function vtx(b: Build, p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, c: THREE.Color, w0: number, w1: number): number {
  b.pos.push(p.x, p.y, p.z); b.nor.push(n.x, n.y, n.z); b.uv.push(u, v); b.col.push(c.r, c.g, c.b); b.wind.push(w0, w1);
  return b.pos.length / 3 - 1;
}

/** Tapered tube along a polyline (parallel-transport frames). */
function tube(b: Build, pts: THREE.Vector3[], rad: number[], radial: number, vPerM: number, col: THREE.Color, wind: (p: THREE.Vector3, t: number) => [number, number], u0 = 0) {
  const T: THREE.Vector3[] = pts.map((_, i) => {
    const a = pts[Math.max(0, i - 1)], c = pts[Math.min(pts.length - 1, i + 1)];
    return c.clone().sub(a).normalize();
  });
  let N = new THREE.Vector3(1, 0, 0); if (Math.abs(T[0].x) > 0.9) N.set(0, 0, 1);
  N.sub(T[0].clone().multiplyScalar(N.dot(T[0]))).normalize();
  const base = b.pos.length / 3; let len = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) { len += pts[i].distanceTo(pts[i - 1]); N.sub(T[i].clone().multiplyScalar(N.dot(T[i]))).normalize(); }
    const B = new THREE.Vector3().crossVectors(T[i], N);
    const t = i / (pts.length - 1); const [w0, w1] = wind(pts[i], t);
    for (let k = 0; k <= radial; k++) {
      const a = (k / radial) * Math.PI * 2;
      const n = N.clone().multiplyScalar(Math.cos(a)).addScaledVector(B, Math.sin(a));
      vtx(b, pts[i].clone().addScaledVector(n, rad[i]), n, u0 + k / radial, len * vPerM, col, w0, w1);
    }
  }
  for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k < radial; k++) {
    const a = base + i * (radial + 1) + k, c = a + radial + 1;
    b.idx.push(a, a + 1, c, a + 1, c + 1, c); // CCW seen from outside
  }
}

/** Quadratic bezier sampled into n+1 points. */
function bez(a: THREE.Vector3, c: THREE.Vector3, e: THREE.Vector3, n: number): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) { const t = i / n; out.push(a.clone().multiplyScalar((1 - t) * (1 - t)).addScaledVector(c, 2 * t * (1 - t)).addScaledVector(e, t * t)); }
  return out;
}

/** Arched leaf strip (palm frond / fern): 3 verts across with a V fold. */
function frond(b: Build, origin: THREE.Vector3, yaw: number, elev: number, len: number, width: number, droop: number, segs: number, fold: number, col: THREE.Color, wBase: number, twist = 0) {
  const dir = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
  const base = b.pos.length / 3;
  const pt = (t: number) => origin.clone().addScaledVector(dir, Math.cos(elev) * len * t).addScaledVector(UP, Math.sin(elev) * len * t - droop * len * t * t);
  for (let i = 0; i <= segs; i++) {
    const t = i / segs; const p = pt(t); const tan = pt(Math.min(1, t + 0.02)).sub(pt(Math.max(0, t - 0.02))).normalize();
    let side = new THREE.Vector3().crossVectors(tan, UP).normalize();
    const nrm = new THREE.Vector3().crossVectors(side, tan).normalize();
    if (twist) side.applyAxisAngle(tan, twist * t);
    const w = width * (0.35 + 0.65 * Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.5 + 0.2));
    const f = fold * w;
    const l = p.clone().addScaledVector(side, -w * 0.5).addScaledVector(nrm, -f);
    const r = p.clone().addScaledVector(side, w * 0.5).addScaledVector(nrm, -f);
    const ln = nrm.clone().multiplyScalar(0.7).addScaledVector(UP, 0.5).normalize();
    const shade = col.clone().multiplyScalar(0.8 + 0.25 * t);
    vtx(b, l, ln, 0, t, shade, wBase, t);
    vtx(b, p, ln, 0.5, t, shade, wBase, t);
    vtx(b, r, ln, 1, t, shade, wBase, t);
  }
  for (let i = 0; i < segs; i++) {
    const a = base + i * 3;
    b.idx.push(a, a + 3, a + 1, a + 1, a + 3, a + 4, a + 1, a + 4, a + 2, a + 2, a + 4, a + 5);
  }
}

/** Leaf-cluster card around a clump centre; normals bent outward from the clump for soft canopy shading. */
function card(b: Build, center: THREE.Vector3, clump: THREE.Vector3, size: number, rng: () => number, col: THREE.Color, w0: number, upBias = 0.6) {
  const n = new THREE.Vector3(rng() - 0.5, upBias + rng() * 0.6, rng() - 0.5).normalize();
  const t = new THREE.Vector3().crossVectors(n, Math.abs(n.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : UP).normalize();
  t.applyAxisAngle(n, rng() * Math.PI * 2);
  const s = new THREE.Vector3().crossVectors(n, t).normalize();
  const h = size / 2; const base = b.pos.length / 3;
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const [cu, cv] of corners) {
    const p = center.clone().addScaledVector(t, cu * h).addScaledVector(s, cv * h);
    const nn = p.clone().sub(clump).normalize().multiplyScalar(0.75).addScaledVector(n, 0.25).add(new THREE.Vector3(0, 0.25, 0)).normalize();
    vtx(b, p, nn, (cu + 1) / 2, (cv + 1) / 2, col, w0, 1);
  }
  b.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

// ───────────────────────── textures & materials ─────────────────────────
const loader = new THREE.TextureLoader();
function natureTex(file: string): THREE.Texture {
  const t = loader.load(NATURE + file); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.Texture {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
function palmBarkTex(): THREE.Texture {
  const nz = new Noise2D(5);
  return canvasTex(128, 256, (g) => {
    const img = g.createImageData(128, 256);
    for (let y = 0; y < 256; y++) for (let x = 0; x < 128; x++) {
      const ring = ((y + nz.noise(x * 0.05, y * 0.02) * 6) % 32) / 32; // leaf-scar rings (wobbly, low contrast)
      const scar = Math.pow(Math.max(0, 1 - Math.abs(ring - 0.08) * 9), 2) * 0.55;
      const fib = nz.noise(x * 0.5, y * 0.04) * 0.5 + nz.noise(x * 0.12, y * 0.2) * 0.3;
      const v = 0.62 + fib * 0.18 - scar * 0.35 + (ring > 0.1 ? (ring - 0.1) * 0.12 : 0);
      const k = (y * 128 + x) * 4;
      img.data[k] = 150 * v + 18; img.data[k + 1] = 132 * v + 10; img.data[k + 2] = 104 * v; img.data[k + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  });
}
function treeBarkTex(): THREE.Texture {
  const nz = new Noise2D(8);
  return canvasTex(128, 256, (g) => {
    const img = g.createImageData(128, 256);
    for (let y = 0; y < 256; y++) for (let x = 0; x < 128; x++) {
      const v = 0.55 + nz.fbm(x * 0.09, y * 0.012, 3) * 0.35 + nz.noise(x * 0.4, y * 0.05) * 0.1;
      const lichen = Math.max(0, nz.fbm(x * 0.05 + 30, y * 0.05, 3) - 0.25) * 2.0;
      const k = (y * 128 + x) * 4;
      img.data[k] = (110 * v + 60 * lichen); img.data[k + 1] = (100 * v + 70 * lichen); img.data[k + 2] = (84 * v + 40 * lichen); img.data[k + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  });
}
function driftTex(): THREE.Texture {
  const nz = new Noise2D(12);
  return canvasTex(64, 256, (g) => {
    const img = g.createImageData(64, 256);
    for (let y = 0; y < 256; y++) for (let x = 0; x < 64; x++) {
      const grain = nz.fbm(x * 0.35, y * 0.015, 3) * 0.5 + nz.noise(x * 1.3, y * 0.03) * 0.2;
      const v = 0.72 + grain * 0.3;
      const k = (y * 64 + x) * 4;
      img.data[k] = 150 * v; img.data[k + 1] = 140 * v; img.data[k + 2] = 124 * v; img.data[k + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  });
}

export interface VegUniforms { uTime: { value: number }; uWind: { value: number }; }
export const vegUniforms: VegUniforms = { uTime: { value: 0 }, uWind: { value: 1 } };

/** Foliage keeps its authored (canopy-outward) normals on both faces: leaves read as lit from above, not flipped dark/bright. */
const NO_FLIP_NORMALS = THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', '');

/** Patch a standard material with instanced wind sway (uses aWind) and optional distance fade-out. */
function windify(m: THREE.MeshStandardMaterial, key: string, sway: number, flutter: number, fade?: [number, number]): THREE.MeshStandardMaterial {
  m.onBeforeCompile = (sh) => {
    if (m.side === THREE.DoubleSide) {
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <normal_fragment_begin>', NO_FLIP_NORMALS)
        // thin foliage: mostly diffuse; damp sky/sun-disc reflections that wash leaves out when back-lit
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          reflectedLight.indirectSpecular *= 0.2; reflectedLight.directSpecular *= 0.35;
          #if NUM_DIR_LIGHTS > 0
          { // thin-leaf light transmission: back-lit fronds glow warm green instead of reading as black cut-outs
            vec3 Lv = directionalLights[0].direction; vec3 Vv = normalize(vViewPosition);
            float through = pow(max(0.0, dot(-Vv, Lv)), 3.0);
            float backFace = max(0.0, -dot(normal, Lv));
            reflectedLight.indirectDiffuse += directionalLights[0].color * diffuseColor.rgb * vec3(1.05, 1.15, 0.55) * (0.32 * through + 0.16 * backFace);
          }
          #endif
          reflectedLight.indirectDiffuse += diffuseColor.rgb * 0.035;`);
    }
    sh.uniforms.uTime = vegUniforms.uTime; sh.uniforms.uWind = vegUniforms.uWind;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime; uniform float uWind; attribute vec2 aWind;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vec3 ip = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
      #else
        vec3 ip = vec3(0.0);
      #endif
      float ph = dot(ip.xz, vec2(0.071, 0.113));
      float gust = 0.65 + 0.35 * sin(uTime * 0.21 + ip.x * 0.004 + ip.z * 0.003);
      float sw = (sin(uTime * 0.95 + ph) * 0.65 + sin(uTime * 1.9 + ph * 1.7) * 0.25) * gust * uWind;
      transformed.x += sw * aWind.x * ${sway.toFixed(3)};
      transformed.z += sw * aWind.x * ${(sway * 0.55).toFixed(3)};
      float fl = sin(uTime * 5.3 + ph * 7.0 + position.x * 1.7 + position.z * 1.3 + position.y) * aWind.y * ${flutter.toFixed(3)} * uWind * gust;
      transformed += normal * fl;
      ${fade ? `float fd = 1.0 - smoothstep(${fade[0].toFixed(1)}, ${fade[1].toFixed(1)}, distance(cameraPosition.xz, ip.xz)); transformed *= fd;` : ''}
      `);
  };
  m.customProgramCacheKey = () => 'veg-' + key;
  return m;
}

/** World-space triplanar rock material (matches the terrain cliffs), moss on top, wet near the sea. */
export function rockMaterial(): THREE.MeshStandardMaterial {
  const d = loader.load(TEX + 'rock_diff.jpg'); d.wrapS = d.wrapT = THREE.RepeatWrapping; d.colorSpace = THREE.SRGBColorSpace;
  const nmap = loader.load(TEX + 'rock_nor.jpg'); nmap.wrapS = nmap.wrapT = THREE.RepeatWrapping;
  const g = loader.load(TEX + 'grass_diff.jpg'); g.wrapS = g.wrapT = THREE.RepeatWrapping; g.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, vertexColors: true });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.tRD = { value: d }; sh.uniforms.tRN = { value: nmap }; sh.uniforms.tMoss = { value: g };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRW; varying vec3 vRN;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        #ifdef USE_INSTANCING
          mat4 rIm = modelMatrix * instanceMatrix;
        #else
          mat4 rIm = modelMatrix;
        #endif
        vRW = (rIm * vec4(transformed, 1.0)).xyz; vRN = normalize(mat3(rIm) * objectNormal);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tRD, tRN, tMoss; varying vec3 vRW; varying vec3 vRN; vec3 gRockN;')
      .replace('#include <map_fragment>', `
        vec3 N = normalize(vRN); vec3 tw = pow(abs(N), vec3(4.0));
        // art6: overhangs and vault ceilings take the top projection: the side projections' horizontal strata turn
        // into concentric rings on a curved roof (the sea tunnel read as a ribbed tube)
        tw.y *= 1.0 + 6.0 * smoothstep(0.05, 0.5, -N.y); tw /= tw.x + tw.y + tw.z;
        float s = 1.0 / 3.5;
        // side projections are warped (bedding undulates, never a ruler-straight stripe) and broken by a low-frequency
        // brightness field, so tall rocks don't read as stacked tyres
        vec2 warp = vec2(0.0, sin(vRW.x * 0.21 + vRW.z * 0.17) * 0.35 + sin(vRW.y * 0.09 + vRW.x * 0.13 - vRW.z * 0.07) * 0.25);
        vec2 ux = vRW.zy * s + warp, uy = vRW.xz * s, uz = vRW.xy * s + warp;
        vec3 c = texture2D(tRD, ux).rgb * tw.x + texture2D(tRD, uy).rgb * tw.y + texture2D(tRD, uz).rgb * tw.z;
        // art6: a second, coarser and rotated octave so the bedding never repeats as regular bands on big faces
        vec2 rx = mat2(0.8, -0.6, 0.6, 0.8) * (ux * 0.37) + 0.31, rz = mat2(0.8, -0.6, 0.6, 0.8) * (uz * 0.37) + 0.17;
        vec3 c2 = texture2D(tRD, rx).rgb * tw.x + texture2D(tRD, uy * 0.37).rgb * tw.y + texture2D(tRD, rz).rgb * tw.z;
        c = mix(c, c2, 0.45);
        c *= 0.8 + 0.4 * texture2D(tRD, vRW.xz * 0.011 + vRW.y * 0.004).g;
        // vColor: r = tone (> 1.5 flags the cool grey basalt variant), g = moss allowance, b = ambient darkening
        float basalt = step(1.5, vColor.r); float tone = vColor.r - basalt * 1.25;
        float rl = dot(c, vec3(0.3, 0.59, 0.11));
        c = mix(vec3(rl), c, 0.42) * vec3(0.95, 0.92, 0.88);
        c = mix(c, vec3(rl) * vec3(0.66, 0.68, 0.7), basalt * 0.85);
        vec3 nx = texture2D(tRN, ux).xyz * 2.0 - 1.0, ny = texture2D(tRN, uy).xyz * 2.0 - 1.0, nz = texture2D(tRN, uz).xyz * 2.0 - 1.0;
        nx = vec3(nx.xy + N.zy, abs(nx.z) * N.x); ny = vec3(ny.xy + N.xz, abs(ny.z) * N.y); nz = vec3(nz.xy + N.xy, abs(nz.z) * N.z);
        gRockN = normalize(nx.zyx * tw.x + ny.xzy * tw.y + nz.xyz * tw.z);
        float moss = smoothstep(0.55, 0.85, N.y) * smoothstep(1.8, 3.5, vRW.y) * vColor.g;
        c = mix(c, texture2D(tMoss, vRW.xz / 3.0).rgb * 0.8, moss);
        float wet = 1.0 - smoothstep(0.1, 0.9, vRW.y);
        c *= mix(1.0, 0.55, wet);
        c *= mix(0.6, 1.0, smoothstep(-0.4, 0.6, vRW.y)) * (0.75 + 0.25 * tone) * clamp(vColor.b, 0.0, 1.2);
        diffuseColor.rgb = c;`)
      .replace('#include <color_fragment>', '')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(0.85, 0.35, 1.0 - smoothstep(0.1, 0.9, vRW.y));')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(gRockN, 0.0)).xyz);');
  };
  m.customProgramCacheKey = () => 'veg-rock';
  return m;
}

interface Mats {
  palmBark: THREE.MeshStandardMaterial; palmLeaf: THREE.MeshStandardMaterial;
  treeBark: THREE.MeshStandardMaterial; broadLeaf: THREE.MeshStandardMaterial; bushLeaf: THREE.MeshStandardMaterial;
  fern: THREE.MeshStandardMaterial; rock: THREE.MeshStandardMaterial; drift: THREE.MeshStandardMaterial; seaweed: THREE.MeshStandardMaterial;
  grass: THREE.MeshStandardMaterial;
}
let mats: Mats | null = null;
export function vegMaterials(): Mats {
  if (mats) return mats;
  const leaf = (file: string, color: string, key: string, sway: number, flutter: number) => windify(new THREE.MeshStandardMaterial({
    map: natureTex(file), color, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.8, metalness: 0, vertexColors: true, envMapIntensity: 0.4,
  }), key, sway, flutter);
  mats = {
    palmBark: windify(new THREE.MeshStandardMaterial({ map: palmBarkTex(), color: '#9c9184', roughness: 0.92, vertexColors: true, envMapIntensity: 0.7 }), 'palmbark', 0.5, 0),
    palmLeaf: leaf('palm_frond.png', '#76863e', 'palmleaf', 0.5, 0.12),
    treeBark: windify(new THREE.MeshStandardMaterial({ map: treeBarkTex(), color: '#968a78', roughness: 0.95, vertexColors: true, envMapIntensity: 0.6 }), 'treebark', 0.25, 0),
    broadLeaf: leaf('leaves_broad.png', '#5d7a40', 'broad', 0.25, 0.08),
    bushLeaf: leaf('leaves_bush.png', '#6f8a4e', 'bush', 0.12, 0.05),
    fern: leaf('fern_frond.png', '#86a05c', 'fern', 0.1, 0.05),
    rock: rockMaterial(),
    drift: new THREE.MeshStandardMaterial({ map: driftTex(), roughness: 0.95, vertexColors: true }),
    seaweed: windify(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, side: THREE.DoubleSide }), 'seaweed', 0.35, 0.05),
    grass: windify(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide, envMapIntensity: 0.5 }), 'grass', 0.18, 0.02, [44, 58]),
  };
  return mats;
}

// ───────────────────────── models ─────────────────────────
const WHITE = new THREE.Color(1, 1, 1);

function palm(seed: number, lo: boolean, far = false): Part[] {
  const r = mulberry32(seed); const m = vegMaterials();
  const H = 7 + r() * 5; const lean = 0.6 + r() * 3.4; const bend = 0.4 + r() * 1.2; const sCurve = r() < 0.4 ? 0.5 + r() * 0.7 : 0;
  const trunk = newBuild();
  const segs = far ? 3 : lo ? 5 : 12; const pts: THREE.Vector3[] = []; const rad: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    pts.push(new THREE.Vector3(lean * Math.pow(t, 1.3 + bend * 0.6) - sCurve * Math.sin(t * Math.PI) * 0.6, H * t, Math.sin(t * 3.1 + seed) * 0.22 * t));
    rad.push(0.15 + 0.1 * Math.pow(1 - t, 3) + 0.12 * Math.pow(1 - t, 14) - 0.025 * t);
  }
  const top = pts[pts.length - 1];
  tube(trunk, pts, rad, far ? 4 : lo ? 5 : 8, 1 / 2.2, WHITE, (p) => [Math.pow(p.y / H, 2), 0]);
  if (!lo) { // coconut cluster + frond bases
    const nut = new THREE.Color(0.32, 0.3, 0.16);
    for (let k = 0; k < 4; k++) {
      const a = k * 1.7 + r(); const c = top.clone().add(new THREE.Vector3(Math.cos(a) * 0.22, -0.3 - r() * 0.15, Math.sin(a) * 0.22));
      tube(trunk, [c.clone().add(new THREE.Vector3(0, 0.12, 0)), c, c.clone().add(new THREE.Vector3(0, -0.12, 0))], [0.04, 0.13, 0.04], 6, 1, nut, () => [1, 0]);
    }
  }
  const leaves = newBuild();
  const nF = far ? 6 : lo ? 7 : 11 + Math.floor(r() * 5); const green = new THREE.Color(1, 1, 1);
  for (let k = 0; k < nF; k++) {
    const yaw = (k / nF) * Math.PI * 2 + r() * 0.4;
    const ring = k % 3; const elev = ring === 0 ? 0.55 + r() * 0.2 : ring === 1 ? 0.15 + r() * 0.2 : -0.15 + r() * 0.15;
    const len = 3.1 + r() * 1.8; const shade = green.clone().multiplyScalar(ring === 2 ? 0.8 : 1).lerp(new THREE.Color(0.95, 0.85, 0.55), ring === 2 ? 0.3 * r() : 0);
    frond(leaves, top.clone().add(new THREE.Vector3(0, 0.1, 0)), yaw, elev, len, far ? 1.9 : lo ? 1.6 : 1.35, 0.55 + r() * 0.25, far ? 2 : lo ? 4 : 9, 0.22, shade, 1, (r() - 0.5) * 0.6);
  }
  return [
    { geometry: toGeo(trunk), material: m.palmBark, shadow: true },
    { geometry: toGeo(leaves), material: m.palmLeaf, shadow: true },
  ];
}

/**
 * Broadleaf trees: distinct archetypes per variant (not one mesh re-seeded), so a forest canopy has varied
 * silhouettes: 0 umbrella emergent (tall bare trunk, flat wide crown), 1 round dense, 2 twin trunk leaning,
 * 3 tall columnar, 4 young sapling, 5 broken/stag-headed old tree with a sparse crown.
 */
function jungleTree(seed: number, lo: boolean, far = false, arch = 1): Part[] {
  const r = mulberry32(seed); const m = vegMaterials();
  const A = [
    { H: 13 + r() * 3, crown: 0.78, nB: 6, reach: [4.2, 3.0], rise: [0.3, 0.9], R: [3.2, 1.2], flat: 0.45, trunks: 1, lean: 0.8, tone: 1.0 },
    { H: 9.5 + r() * 2.5, crown: 0.52, nB: 5, reach: [2.6, 2.0], rise: [1.2, 2.0], R: [3.0, 1.4], flat: 0.85, trunks: 1, lean: 1.2, tone: 0.92 },
    { H: 9 + r() * 2.5, crown: 0.58, nB: 3, reach: [2.4, 1.6], rise: [1.0, 1.6], R: [2.6, 1.0], flat: 0.75, trunks: 2, lean: 2.6, tone: 1.06 },
    { H: 12 + r() * 3, crown: 0.42, nB: 6, reach: [1.4, 0.9], rise: [1.8, 2.8], R: [2.1, 0.8], flat: 1.15, trunks: 1, lean: 0.6, tone: 0.86 },
    { H: 5.5 + r() * 2, crown: 0.45, nB: 3, reach: [1.4, 1.0], rise: [0.8, 1.2], R: [1.9, 0.6], flat: 0.9, trunks: 1, lean: 1.0, tone: 1.12 },
    { H: 10 + r() * 2, crown: 0.62, nB: 4, reach: [3.2, 1.8], rise: [0.6, 1.8], R: [2.0, 0.9], flat: 0.7, trunks: 1, lean: 1.6, tone: 0.98 },
  ][arch % 6];
  const H = A.H; const crown = H * A.crown;
  const bark = newBuild(); const leaves = newBuild();
  const wind = (p: THREE.Vector3) => [Math.pow(Math.max(0, p.y) / H, 2), 0] as [number, number];
  const clumps: [THREE.Vector3, number][] = [];
  for (let tk = 0; tk < A.trunks; tk++) {
    const ta = r() * Math.PI * 2; const L = A.lean * (A.trunks > 1 ? 1 : r());
    const lx = Math.cos(ta) * L, lz = Math.sin(ta) * L; const th = crown * (tk ? 0.85 : 1); const tw = tk ? 0.7 : 1;
    const tp: THREE.Vector3[] = [], tr: number[] = []; const ts = far ? 2 : lo ? 4 : 9;
    for (let i = 0; i <= ts; i++) { const t = i / ts; tp.push(new THREE.Vector3(lx * t * t + Math.sin(t * 4 + seed + tk) * 0.25 * t, th * t - 0.3, lz * t * t + Math.cos(t * 3 + seed) * 0.15 * t)); tr.push((0.3 + 0.45 * Math.pow(1 - t, 6) - 0.1 * t) * tw * (A.H < 8 ? 0.55 : 1)); }
    tube(bark, tp, tr, far ? 4 : lo ? 5 : 9, 1 / 3, WHITE, wind);
    if (!lo && tk === 0 && A.H >= 8) for (let k = 0; k < 4; k++) { // buttress roots
      const a = k * Math.PI / 2 + r() * 0.6; const d = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      tube(bark, bez(new THREE.Vector3(0, 1.6, 0).addScaledVector(d, 0.2), new THREE.Vector3(0, 0.4, 0).addScaledVector(d, 0.7), new THREE.Vector3(0, -0.3, 0).addScaledVector(d, 1.6), 4), [0.2, 0.18, 0.13, 0.1, 0.06], 5, 1 / 3, WHITE, () => [0, 0]);
    }
    const top = tp[tp.length - 1];
    if (arch % 6 !== 5) clumps.push([top.clone().add(new THREE.Vector3(0, A.R[0] * 0.4, 0)), 1]);
    else if (!lo) { // dead snag at the top of the old tree
      tube(bark, [top, top.clone().add(new THREE.Vector3(0.4, 2.2, -0.3)), top.clone().add(new THREE.Vector3(0.9, 3.6, -0.2))], [0.16, 0.09, 0.03], 5, 1 / 3, WHITE, wind);
    }
    const nB = A.nB + Math.floor(r() * 2);
    for (let k = 0; k < nB; k++) {
      const a = (k / nB) * Math.PI * 2 + r() * 0.9; const f = arch % 6 === 3 ? 0.35 + (k / nB) * 0.6 : 0.65 + r() * 0.35; const y0 = th * f;
      const st = new THREE.Vector3(lx * f * f, y0, lz * f * f);
      const reach = A.reach[0] + r() * A.reach[1]; const rise = A.rise[0] + r() * A.rise[1];
      const end = st.clone().add(new THREE.Vector3(Math.cos(a) * reach, rise, Math.sin(a) * reach));
      const mid = st.clone().lerp(end, 0.5).add(new THREE.Vector3(0, arch % 6 === 0 ? 0.2 : 0.8, 0));
      if (!lo) tube(bark, bez(st, mid, end, 4), [0.2, 0.15, 0.11, 0.08, 0.05].map((v) => v * (A.H < 8 ? 0.6 : 1)), 5, 1 / 3, WHITE, wind);
      clumps.push([end, arch % 6 === 5 && r() < 0.35 ? 0 : 1]);
    }
  }
  const leafCol = new THREE.Color(1, 1, 1).multiplyScalar(A.tone);
  for (const [c, keep] of clumps) {
    if (!keep) continue;
    const R = A.R[0] + r() * A.R[1]; const nC = far ? 3 : lo ? 6 : 16;
    for (let k = 0; k < nC; k++) {
      const a = r() * Math.PI * 2, rr = Math.sqrt(r()) * R;
      const off = new THREE.Vector3(Math.cos(a) * rr, ((r() - 0.4) * R * 0.55 - (rr / R) * R * 0.25) * A.flat, Math.sin(a) * rr);
      const shade = leafCol.clone().multiplyScalar(0.55 + 0.45 * Math.min(1, Math.max(0, off.y / R + 0.55)));
      card(leaves, c.clone().add(off), c.clone().add(new THREE.Vector3(0, -R * 0.6, 0)), (far ? 6.2 : lo ? 4.8 : 3.3) * (0.7 + 0.3 * R / 3) + r() * 1.0, r, shade, Math.pow(c.y / H, 2), 1.4);
    }
  }
  return [
    { geometry: toGeo(bark), material: m.treeBark, shadow: true },
    { geometry: toGeo(leaves), material: m.broadLeaf, shadow: true },
  ];
}

function mangrove(seed: number, lo: boolean): Part[] {
  const r = mulberry32(seed); const m = vegMaterials();
  const bark = newBuild(); const leaves = newBuild(); const dark = new THREE.Color(0.5, 0.45, 0.38);
  const nR = lo ? 5 : 11;
  for (let k = 0; k < nR; k++) {
    const a = (k / nR) * Math.PI * 2 + r() * 0.5; const R = 1.4 + r() * 0.9; const d = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    tube(bark, bez(new THREE.Vector3(0, 1.8 + r() * 0.5, 0).addScaledVector(d, 0.15), new THREE.Vector3(0, 1.9, 0).addScaledVector(d, R * 0.8), new THREE.Vector3(0, -0.6, 0).addScaledVector(d, R), lo ? 3 : 6), [0.09, 0.08, 0.075, 0.07, 0.07, 0.06, 0.06], 4, 1 / 2, dark, () => [0, 0]);
  }
  for (let k = 0; k < 2; k++) {
    const st = new THREE.Vector3((r() - 0.5) * 0.3, 1.7, (r() - 0.5) * 0.3); const end = new THREE.Vector3((r() - 0.5) * 2.8, 3.0 + r() * 0.7, (r() - 0.5) * 2.8);
    tube(bark, bez(st, st.clone().lerp(end, 0.5).add(new THREE.Vector3(0, 0.5, 0)), end, 4), [0.16, 0.13, 0.1, 0.07, 0.05], 5, 1 / 2, dark, (p) => [p.y / 6, 0]);
  }
  for (let c = 0; c < 5; c++) {
    // low, dark, spreading canopy (mangroves are shrubby, not lollipop trees)
    const cc = new THREE.Vector3((r() - 0.5) * 4.2, 2.9 + r() * 0.9, (r() - 0.5) * 4.2);
    for (let k = 0; k < (lo ? 4 : 12); k++) {
      const off = new THREE.Vector3(r() - 0.5, (r() - 0.5) * 0.45, r() - 0.5).multiplyScalar(2.4);
      card(leaves, cc.clone().add(off), cc.clone().add(new THREE.Vector3(0, -1.2, 0)), lo ? 2.8 : 2.0, r, new THREE.Color(0.42, 0.5, 0.36).multiplyScalar(0.8 + off.y * 0.25), 0.6, 1.2);
    }
  }
  return [
    { geometry: toGeo(bark), material: m.treeBark, shadow: true },
    { geometry: toGeo(leaves), material: m.bushLeaf, shadow: true },
  ];
}

function bush(seed: number, lo: boolean): Part[] {
  const r = mulberry32(seed); const m = vegMaterials(); const b = newBuild();
  const c = new THREE.Vector3(0, 0.55, 0); const n = lo ? 6 : 16;
  for (let k = 0; k < n; k++) {
    const off = new THREE.Vector3(r() - 0.5, r() * 0.6, r() - 0.5).multiplyScalar(1.4);
    card(b, c.clone().add(off), new THREE.Vector3(0, 0, 0), (lo ? 1.7 : 1.3) + r() * 0.4, r, new THREE.Color(1, 1, 1).multiplyScalar(0.7 + off.y * 0.4), 0.3 + off.y * 0.4, 0.7);
  }
  return [{ geometry: toGeo(b), material: m.bushLeaf, shadow: !lo }];
}

function fern(seed: number, lo: boolean): Part[] {
  const r = mulberry32(seed); const m = vegMaterials(); const b = newBuild();
  const n = lo ? 4 : 9;
  for (let k = 0; k < n; k++) {
    frond(b, new THREE.Vector3(0, 0.05, 0), (k / n) * Math.PI * 2 + r() * 0.5, 0.75 + r() * 0.45, 1.1 + r() * 0.5, 0.42, 0.75, lo ? 3 : 6, 0.12, new THREE.Color(1, 1, 1).multiplyScalar(0.8 + r() * 0.3), 0.2, (r() - 0.5) * 0.5);
  }
  return [{ geometry: toGeo(b), material: m.fern, shadow: false }];
}

/** Faceted rock: sphere with random planar cuts (fractured look) + mild noise. vColor.g = moss allowance. */
function rock(seed: number, lo: boolean, kind: 'beach_rock' | 'boulder'): Part[] {
  const r = mulberry32(seed); const nz = new Noise2D(seed);
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, lo ? 1 : 3);
  g.deleteAttribute('uv'); g.deleteAttribute('normal'); g = mergeVertices(g);
  const planes: [THREE.Vector3, number][] = [];
  const nCuts = kind === 'boulder' ? 9 : 6;
  for (let k = 0; k < nCuts; k++) planes.push([new THREE.Vector3(r() - 0.5, (r() - 0.3) * 0.8, r() - 0.5).normalize(), 0.62 + r() * 0.3]);
  planes.push([new THREE.Vector3(0, -1, 0), 0.25]); // flat-ish base
  const sx = 1 + r() * 0.5, sy = kind === 'boulder' ? 0.75 + r() * 0.4 : 0.5 + r() * 0.3, sz = 0.8 + r() * 0.4;
  const p = g.attributes.position as THREE.BufferAttribute; const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const dn = v.clone().normalize();
    let d = 1 + nz.fbm(dn.x * 1.6 + dn.z, dn.y * 1.6 - dn.z * 0.7, 3) * 0.18;
    v.copy(dn).multiplyScalar(d);
    for (const [n, off] of planes) { const t = v.dot(n); if (t > off) v.addScaledVector(n, (off - t) * 0.92); }
    v.set(v.x * sx, v.y * sy + 0.25 * sy, v.z * sz);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  const col = new Float32Array(p.count * 3); const wind = new Float32Array(p.count * 2);
  const tone = 0.85 + r() * 0.3;
  for (let i = 0; i < p.count; i++) { col[i * 3] = tone; col[i * 3 + 1] = kind === 'boulder' ? 1 : 0.3; col[i * 3 + 2] = 1; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('aWind', new THREE.BufferAttribute(wind, 2));
  return [{ geometry: g, material: vegMaterials().rock, shadow: kind === 'boulder' || !lo }];
}

function driftwood(seed: number, lo: boolean): Part[] {
  const r = mulberry32(seed); const b = newBuild();
  const L = 2.4 + r() * 2.4; const pts: THREE.Vector3[] = []; const rad: number[] = []; const n = lo ? 3 : 8;
  for (let i = 0; i <= n; i++) {
    const t = i / n; pts.push(new THREE.Vector3(L * (t - 0.5), 0.14 + Math.sin(t * 3 + seed) * 0.06, Math.sin(t * 2.3 + seed * 1.3) * 0.35));
    rad.push(0.12 + 0.06 * (1 - t) + (t < 0.12 ? (0.12 - t) * 2.2 : 0));
  }
  tube(b, pts, rad, lo ? 4 : 7, 1 / 1.5, WHITE, () => [0, 0]);
  if (!lo) for (let k = 0; k < 2; k++) {
    const at = pts[2 + k * 3]; const end = at.clone().add(new THREE.Vector3((r() - 0.5) * 0.8, 0.25 + r() * 0.4, (r() - 0.2) * 1.0));
    tube(b, [at, at.clone().lerp(end, 0.5), end], [0.07, 0.05, 0.02], 5, 1 / 1.5, WHITE, () => [0, 0]);
  }
  return [{ geometry: toGeo(b), material: vegMaterials().drift, shadow: !lo }];
}

function seaweed(seed: number): Part[] {
  const r = mulberry32(seed); const b = newBuild();
  const n = 7;
  for (let k = 0; k < n; k++) {
    const H = 0.8 + r() * 1.8; const base = new THREE.Vector3((r() - 0.5) * 0.8, 0, (r() - 0.5) * 0.8); const yaw = r() * Math.PI * 2;
    const side = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw)); const segs = 6; const i0 = b.pos.length / 3;
    const c = new THREE.Color(0.28 + r() * 0.1, 0.3 + r() * 0.08, 0.12);
    for (let i = 0; i <= segs; i++) {
      const t = i / segs; const p = base.clone().add(new THREE.Vector3(Math.sin(t * 5 + k) * 0.15, H * t, Math.cos(t * 4 + k) * 0.15));
      const w = 0.09 * (1 - t * 0.6); const nn = new THREE.Vector3(-side.z, 0, side.x);
      vtx(b, p.clone().addScaledVector(side, -w), nn, 0, t, c.clone().multiplyScalar(0.7 + t * 0.5), t * t, t);
      vtx(b, p.clone().addScaledVector(side, w), nn, 1, t, c.clone().multiplyScalar(0.7 + t * 0.5), t * t, t);
    }
    for (let i = 0; i < segs; i++) { const a = i0 + i * 2; b.idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  }
  return [{ geometry: toGeo(b), material: vegMaterials().seaweed, shadow: false }];
}

/** Grass tuft: many thin curved blades, vertex coloured dark base -> sunlit tip; normals face up (matches ground light). */
export function grassTuft(seed: number): THREE.BufferGeometry {
  const r = mulberry32(seed); const b = newBuild(); const n = 26;
  for (let k = 0; k < n; k++) {
    const a = r() * Math.PI * 2; const d = Math.sqrt(r()) * 0.32; const base = new THREE.Vector3(Math.cos(a) * d, 0, Math.sin(a) * d);
    const H = 0.22 + r() * 0.38; const yaw = a + (r() - 0.5) * 1.2; const lean = 0.25 + r() * 0.45;
    const dir = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw)); const side = new THREE.Vector3(-dir.z, 0, dir.x);
    const w = 0.012 + r() * 0.012; const i0 = b.pos.length / 3; const segs = 3;
    const dry = r() < 0.25;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs; const p = base.clone().addScaledVector(dir, lean * H * t * t).add(new THREE.Vector3(0, H * t * (1 - 0.15 * t), 0));
      const ww = w * (1 - t * 0.85);
      const cb = new THREE.Color(0.07, 0.08, 0.035).lerp(dry ? new THREE.Color(0.47, 0.41, 0.22) : new THREE.Color(0.27, 0.31, 0.13), Math.pow(t, 0.8));
      const nn = new THREE.Vector3(0, 1, 0).addScaledVector(dir, 0.25).normalize();
      vtx(b, p.clone().addScaledVector(side, -ww), nn, 0, t, cb, t * t, 0);
      vtx(b, p.clone().addScaledVector(side, ww), nn, 1, t, cb, t * t, 0);
    }
    for (let i = 0; i < segs; i++) { const a2 = i0 + i * 2; b.idx.push(a2, a2 + 2, a2 + 1, a2 + 1, a2 + 2, a2 + 3); }
  }
  return toGeo(b);
}

/** Merge parts that share a material (fewer draw calls). */
function compact(parts: Part[]): Part[] {
  const by = new Map<THREE.Material, Part[]>();
  for (const p of parts) { const a = by.get(p.material) ?? []; a.push(p); by.set(p.material, a); }
  return [...by.entries()].map(([mat, ps]) => ({ material: mat, shadow: ps.some((q) => q.shadow), geometry: ps.length === 1 ? ps[0].geometry : mergeGeometries(ps.map((q) => q.geometry))! }));
}

/** Build hi/lo meshes for a kind+variant. */
export function buildModel(kind: ScatterKind, variant: number): ModelLods {
  const seed = 1000 + variant * 77 + kind.length * 13;
  const mk = (lo: boolean): Part[] => {
    switch (kind) {
      case 'palm': return palm(seed, lo);
      case 'jungle_tree': return jungleTree(seed, lo, false, variant);
      case 'mangrove': return mangrove(seed, lo);
      case 'bush': return bush(seed, lo);
      case 'fern': return fern(seed, lo);
      case 'beach_rock': return rock(seed, lo, 'beach_rock');
      case 'boulder': return rock(seed + 5, lo, 'boulder');
      case 'driftwood': return driftwood(seed, lo);
      case 'seaweed': return seaweed(seed);
    }
  };
  const far = kind === 'palm' ? palm(seed, true, true) : kind === 'jungle_tree' ? jungleTree(seed, true, true, variant) : undefined;
  return { hi: compact(mk(false)), lo: compact(mk(true)), far: far && compact(far) };
}
