/**
 * cave4 — OWNER: cave worker. Renders The Hollow's cave network (layout: shared/cave.ts).
 *  - rock: the surface-nets mesh from caveMesh.ts (built in caveWorker.ts), a triplanar wet-rock material lit by the
 *    baked lantern / sky / sun terms instead of the scene's sky light (no daylight leaks into enclosed tunnels);
 *  - the underground lagoon: calm dark water with lantern glints, stamped out of the ocean (stencil mask);
 *  - timber sets, mine rails, rope bridge / walkway / pontoon, carved steps, glow fungus and pools, the sinkhole's
 *    light shaft, dust motes and drips;
 *  - a small pool of real point lights that follow the lanterns nearest the camera (props and characters);
 *  - `caveFactor`: how deep underground the camera is (0 outside .. 1 deep), for the environment's light / exposure.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  CAVE_LIGHTS, CAVE_SPANS, CAVE_STEPS, CAVE_RAILS, CAVE_TIMBERS, CAVE_FUNGI, CAVE_GLOWPOOLS, CAVE_SHAFT, CAVE_X0, CAVE_X1, CAVE_Z0, CAVE_Z1,
  CAVE_LIP, caveDV, caveFloor, caveCeil, type CaveLight,
} from '@shared/cave';
import { caveCeilingAt } from '@shared/sim/caveRoof';
import { sampleTopHeight } from '@shared/world';
import { caveSkyDistance, type CaveMeshResult, type CaveChunk } from './caveMesh';
import { OCEAN_MASK_ORDER, OCEAN_MASK_REF } from './ocean';

export interface CaveSystem {
  group: THREE.Group;
  ready: Promise<void>;
  update(dt: number, camera: THREE.Camera): void;
  /** 0 = camera outside / under open sky .. 1 = deep underground (smoothed). */
  readonly caveFactor: number;
  /** Camera underground and more than ~45 m (plan distance) from every opening: nothing outdoors can be seen. */
  readonly deep: boolean;
  /** Use the exact distance-to-opening field (call once the height cache is warm: it samples the mountain surface). */
  enableSkyField(): void;
  /** Draw calls / triangles of the cave's own meshes (perf reports). */
  stats(): { draws: number; tris: number; lights: number };
}

const TEX = './assets/textures/';
const loader = new THREE.TextureLoader();
function tex(path: string, srgb: boolean): THREE.Texture {
  const t = loader.load(TEX + path); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.anisotropy = 4;
  return t;
}
const uTime = { value: 0 };

// ───────────────────────── rock material ─────────────────────────
/** Lantern light gain (baked units -> outgoing radiance multiplier). */
const LAMP_K = 1.0;
function rockMaterial(): THREE.MeshStandardMaterial {
  const rd = tex('terrain/rock_diff.jpg', true), rn = tex('terrain/rock_nor.jpg', false), dd = tex('terrain/dirt_diff.jpg', true), gd = tex('terrain/jungle_diff.jpg', true);
  const m = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0 });
  const U = {
    tRD: { value: rd }, tRN: { value: rn }, tDirt: { value: dd }, tMoss: { value: gd }, uTime,
    uShaftL: { value: new THREE.Vector4(CAVE_SHAFT.x, CAVE_SHAFT.z, CAVE_SHAFT.r, sampleTopHeight(CAVE_SHAFT.x, CAVE_SHAFT.z + CAVE_SHAFT.r + 1.2)) }, // vis7
    uSkyIrr: { value: new THREE.Color(1.15, 1.3, 1.6) }, uFill: { value: new THREE.Color(0.1, 0.125, 0.165) }, uLagoon: { value: new THREE.Color(0.05, 0.15, 0.16) }, uLampK: { value: LAMP_K }, uPointK: { value: 0.45 },
  };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aLamp; attribute vec4 aAux; varying vec3 vRW; varying vec3 vRN; varying vec3 vLamp; varying vec4 vAux;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRW = (modelMatrix * vec4(position, 1.0)).xyz; vRN = normalize(mat3(modelMatrix) * normal); vLamp = aLamp; vAux = aAux;');
    const lightsBegin = THREE.ShaderChunk.lights_fragment_begin
      .replace('getDirectionalLightInfo( directionalLight, directLight );', 'getDirectionalLightInfo( directionalLight, directLight ); directLight.color *= vAux.z;')
      .replace('getPointLightInfo( pointLight, geometryPosition, directLight );', 'getPointLightInfo( pointLight, geometryPosition, directLight ); directLight.color *= uPointK;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D tRD, tRN, tDirt, tMoss; uniform float uTime; uniform vec3 uSkyIrr, uFill, uLagoon; uniform float uLampK, uPointK; uniform vec4 uShaftL;
        varying vec3 vRW; varying vec3 vRN; varying vec3 vLamp; varying vec4 vAux; vec3 gRockN; float gWet;`)
      .replace('#include <map_fragment>', `
        vec3 N = normalize(vRN); vec3 tw = pow(abs(N), vec3(4.0)); tw /= tw.x + tw.y + tw.z;
        float s = 1.0 / 3.2;
        vec2 warp = vec2(0.0, sin(vRW.x * 0.07 + vRW.z * 0.05) * 0.5 + sin(vRW.y * 0.05 + vRW.x * 0.04 - vRW.z * 0.03) * 0.4);
        vec2 ux = vRW.zy * s + warp, uy = vRW.xz * s, uz = vRW.xy * s + warp;
        vec3 c = texture2D(tRD, ux).rgb * tw.x + texture2D(tRD, uy).rgb * tw.y + texture2D(tRD, uz).rgb * tw.z;
        // a second, coarser octave (rotated) so the strata don't tile into regular waves on the big walls
        vec2 rx = mat2(0.8, -0.6, 0.6, 0.8) * (ux * 0.29), rz = mat2(0.8, -0.6, 0.6, 0.8) * (uz * 0.29);
        vec3 c2 = texture2D(tRD, rx).rgb * tw.x + texture2D(tRD, uy * 0.29).rgb * tw.y + texture2D(tRD, rz).rgb * tw.z;
        c = mix(c, c2, 0.5);
        float big = texture2D(tRD, vRW.xz * 0.013 + vRW.y * 0.006).g;
        c *= 0.75 + 0.5 * big;
        float rl = dot(c, vec3(0.3, 0.59, 0.11));
        // cave limestone / basalt: desaturated, cool, a little ochre in the low-frequency field
        c = mix(vec3(rl), c, 0.35) * mix(vec3(0.78, 0.8, 0.84), vec3(0.95, 0.86, 0.72), smoothstep(0.35, 0.75, big)) * 1.45;
        // near the mouths (open to the sky) match the terrain's cliff rock (terrain.ts): coarser, warmer, not lifted
        float openK = smoothstep(0.3, 0.85, vAux.y);
        if (openK > 0.0) {
          vec2 tx = vRW.zy / 7.0, ty = vRW.xz / 7.0, tz = vRW.xy / 7.0;
          vec3 cT = texture2D(tRD, tx).rgb * tw.x + texture2D(tRD, ty).rgb * tw.y + texture2D(tRD, tz).rgb * tw.z;
          vec3 cT2 = texture2D(tRD, tx * 0.31).rgb * tw.x + texture2D(tRD, ty * 0.31).rgb * tw.y + texture2D(tRD, tz * 0.31).rgb * tw.z;
          cT = mix(cT, cT2, 0.45); float lt = dot(cT, vec3(0.3, 0.59, 0.11));
          cT = mix(vec3(lt), cT, 0.44) * vec3(0.92, 0.87, 0.8) * 0.72;
          c = mix(c, cT, openK);
        }
        vec3 nx = texture2D(tRN, ux).xyz * 2.0 - 1.0, ny = texture2D(tRN, uy).xyz * 2.0 - 1.0, nz = texture2D(tRN, uz).xyz * 2.0 - 1.0;
        nx = vec3(nx.xy + N.zy, abs(nx.z) * N.x); ny = vec3(ny.xy + N.xz, abs(ny.z) * N.y); nz = vec3(nz.xy + N.xy, abs(nz.z) * N.z);
        gRockN = normalize(nx.zyx * tw.x + ny.xzy * tw.y + nz.xyz * tw.z);
        float cap = vAux.w;
        // floors: packed silt and gravel in the hollows, wet toward the lagoon
        float floorW = smoothstep(0.62, 0.86, N.y) * (1.0 - cap);
        vec3 dirt = texture2D(tDirt, vRW.xz / 2.6).rgb * vec3(0.62, 0.58, 0.54);
        c = mix(c, dirt, floorW * smoothstep(0.35, 0.6, texture2D(tRD, vRW.xz * 0.05).r + 0.15));
        // mountain-surface rim around openings: moss / jungle litter like the terrain
        c = mix(c, texture2D(tMoss, vRW.xz / 3.0).rgb * 0.85, cap * smoothstep(0.5, 0.85, N.y));
        // wet: waterline band, seeps running down the walls, drips under high ceilings
        float seep = smoothstep(0.55, 0.9, texture2D(tRD, vec2(vRW.x * 0.07 + vRW.z * 0.05, vRW.y * 0.012)).b) * (1.0 - abs(N.y));
        gWet = clamp(max(1.0 - smoothstep(-0.2, 1.4, vRW.y), seep * 0.85) + floorW * 0.25, 0.0, 1.0) * (1.0 - cap);
        c *= mix(1.0, 0.5, gWet);
        diffuseColor.rgb = c;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(0.86, 0.28, gWet);')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(gRockN, 0.0)).xyz);')
      .replace('#include <lights_fragment_begin>', lightsBegin)
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        // baked: lanterns + sky through the openings (+ a faint fill so nothing is pure black); env limited to the sky seen
        // out in the open (the mouth rims, fully sky-lit rock) use the scene's own sky light, like the terrain around it
        float outK = max(vAux.w, smoothstep(0.75, 1.0, vAux.y));
        // art6: a cool fill (was a warm grey that made every stretch the same orange-brown) and a blue-green bounce off
        // the lagoon on the low walls and the underside of the rock (faces turned down / sideways near the water)
        vec3 lagoonB = uLagoon * smoothstep(9.0, 0.4, vRW.y) * (0.7 - 0.45 * N.y) * (0.75 + 0.25 * sin(vRW.x * 0.7 + uTime * 0.6) * sin(vRW.z * 0.6 - uTime * 0.45));
        vec3 bakedIrr = (vLamp * uLampK * PI + uSkyIrr * vAux.y * (0.55 + 0.45 * N.y * 0.5 + 0.225) + (uFill + lagoonB) * PI) * mix(1.0, vAux.x, 0.6);
        // vis7: daylight pouring down the sinkhole shaft: the walls brighten toward the opening (grazing sky light,
        // strongest on faces turned to the shaft's axis), and the pool floor under it catches a soft disc of light
        { vec2 toAx = uShaftL.xy - vRW.xz; float dS = length(toAx);
          float inS = smoothstep(uShaftL.z + 5.0, uShaftL.z + 0.6, dS);
          float hS = clamp(vRW.y / uShaftL.w, 0.0, 1.0);
          float facing = 0.45 + 0.55 * clamp(dot(normalize(N.xz + 1e-4), toAx / max(dS, 1e-3)), 0.0, 1.0);
          float fall = 0.06 + 0.55 * hS * hS + 0.5 * pow(hS, 8.0);
          bakedIrr += vec3(1.0, 1.04, 1.1) * uSkyIrr * inS * facing * fall * PI * 0.32;
          bakedIrr += vec3(1.0, 0.97, 0.9) * smoothstep(uShaftL.z * 1.4, uShaftL.z * 0.4, dS) * smoothstep(0.3, 0.9, N.y) * PI * 0.12; }
        irradiance = mix(bakedIrr, irradiance + vLamp * uLampK * PI, outK);
        #if defined( USE_ENVMAP )
        iblIrradiance *= mix(vAux.y, 1.0, outK); radiance *= mix(vAux.y * vAux.y, 1.0, outK);
        #endif`);
  };
  m.customProgramCacheKey = () => 'cave-rock-v2'; // vis7: shaft light
  return m;
}

// ───────────────────────── lagoon water ─────────────────────────
const MAX_GLINT = 10;
function lagoonWater(): { mesh: THREE.Mesh; mask: THREE.Mesh; glints: THREE.Vector4[]; glintCol: THREE.Color[] } {
  // 1 m grid over the cave's water (inside the void, floor below the sea, north of the rock lip)
  const pos: number[] = []; const depth: number[] = []; const idx: number[] = [];
  const vid = new Map<number, number>();
  const W = CAVE_X1 - CAVE_X0;
  const vert = (i: number, j: number): number => {
    const k = j * (W + 1) + i; let v = vid.get(k);
    if (v === undefined) { const x = CAVE_X0 + i, z = CAVE_Z0 + j; v = pos.length / 3; pos.push(x, 0, z); depth.push(Math.max(0, -caveFloor(x, z))); vid.set(k, v); }
    return v;
  };
  for (let j = 0; j < CAVE_Z1 - CAVE_Z0 - 1; j++) for (let i = 0; i < W - 1; i++) {
    const x = CAVE_X0 + i + 0.5, z = CAVE_Z0 + j + 0.5;
    if (z > CAVE_LIP.z - 1) continue;
    if (caveDV(x, z) > 1.0 || caveFloor(x, z) > 0.25) continue;
    let anyWet = false; for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) if (caveFloor(x - 0.5 + a, z - 0.5 + b) < 0.15) anyWet = true;
    if (!anyWet) continue;
    const a = vert(i, j), b = vert(i + 1, j), c = vert(i, j + 1), d = vert(i + 1, j + 1);
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aDepth', new THREE.Float32BufferAttribute(depth, 1)); g.setIndex(idx);
  g.computeBoundingSphere();
  const glints = Array.from({ length: MAX_GLINT }, () => new THREE.Vector4(0, -100, 0, 0)); const glintCol = Array.from({ length: MAX_GLINT }, () => new THREE.Color());
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: true, side: THREE.DoubleSide,
    uniforms: { uTime, uGlint: { value: glints }, uGlintCol: { value: glintCol }, uShaft: { value: new THREE.Vector3(CAVE_SHAFT.x, CAVE_SHAFT.z, CAVE_SHAFT.r) } },
    vertexShader: /* glsl */`
      attribute float aDepth; varying float vDepth; varying vec3 vW;
      void main(){ vDepth = aDepth; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */`
      uniform float uTime; uniform vec4 uGlint[${MAX_GLINT}]; uniform vec3 uGlintCol[${MAX_GLINT}]; uniform vec3 uShaft;
      varying float vDepth; varying vec3 vW;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
      void main(){
        vec2 p = vW.xz;
        // slow ripples (drips and the draught from the sea arch)
        float e = 0.15;
        float a0 = n(p*0.9 + uTime*vec2(0.05, 0.03)) + 0.5*n(p*2.3 - uTime*vec2(0.04, -0.06));
        float ax = n((p+vec2(e,0.0))*0.9 + uTime*vec2(0.05, 0.03)) + 0.5*n((p+vec2(e,0.0))*2.3 - uTime*vec2(0.04, -0.06));
        float az = n((p+vec2(0.0,e))*0.9 + uTime*vec2(0.05, 0.03)) + 0.5*n((p+vec2(0.0,e))*2.3 - uTime*vec2(0.04, -0.06));
        vec3 N = normalize(vec3(-(ax-a0)/e*0.06, 1.0, -(az-a0)/e*0.06));
        vec3 V = normalize(cameraPosition - vW);
        bool below = cameraPosition.y < vW.y;
        if (below) N = -N;
        float ndv = max(dot(N, V), 0.0);
        float F = 0.02 + 0.98*pow(1.0 - ndv, 5.0);
        vec3 R = reflect(-V, N);
        // body: near-black green-blue, lifted by lantern light falling on it
        vec3 body = vec3(0.004, 0.014, 0.017);
        vec3 lit = vec3(0.0); vec3 spec = vec3(0.0);
        for (int i = 0; i < ${MAX_GLINT}; i++){
          vec4 g = uGlint[i]; if (g.w <= 0.0) continue;
          vec3 L = g.xyz - vW; float d = length(L); L /= d;
          float att = g.w / (d*d*0.6 + 1.0);
          lit += uGlintCol[i] * att * 0.05;
          spec += uGlintCol[i] * g.w * pow(max(dot(R, L), 0.0), 420.0) * 6.0 / (1.0 + d*0.08);
          spec += uGlintCol[i] * g.w * pow(max(dot(R, L), 0.0), 40.0) * 0.12 / (1.0 + d*0.15);
        }
        // the sinkhole's sky light on the pool
        float sd = length(vW.xz - uShaft.xy);
        vec3 shaft = vec3(0.55, 0.62, 0.7) * smoothstep(uShaft.z + 3.0, uShaft.z * 0.4, sd) * 0.5;
        vec3 col = body + lit + shaft * 0.6;
        col = mix(col, vec3(0.01, 0.012, 0.014) + shaft * 0.4, F * 0.6) + spec * (below ? 0.2 : 1.0);
        // shallows: let the bed (cave rock, drawn underneath) show through
        float alpha = clamp(1.0 - exp(-vDepth * 0.9), 0.35, 0.97);
        alpha = max(alpha, F);
        gl_FragColor = vec4(col, below ? 0.92 : alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(g, mat); mesh.name = 'cave_lagoon'; mesh.renderOrder = 3;
  const mask = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
    colorWrite: false, depthWrite: false, depthTest: true, side: THREE.DoubleSide,
    stencilWrite: true, stencilRef: OCEAN_MASK_REF, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
  }));
  mask.renderOrder = OCEAN_MASK_ORDER; mask.name = 'cave_lagoon_mask'; mask.position.y = 0.6; // above the calmed swell
  return { mesh, mask, glints, glintCol };
}

/**
 * art6: the slot under the rock lip looks out over the roofed sea channel, which the open-sea shader lights like open
 * water (sky reflection, white bank foam from its coarse depth texture). A one-sided multiply veil just past the lip,
 * facing the lagoon, puts that channel in the shade the roof would cast; seen from the tunnel side it is back-facing.
 */
function lipVeil(): THREE.Mesh {
  const w = CAVE_LIP.x1 - CAVE_LIP.x0 + 4, y0 = -1.2, y1 = CAVE_LIP.y0 + 0.6;
  const g = new THREE.PlaneGeometry(w, y1 - y0, 12, 6); g.rotateY(Math.PI); // faces -Z (the lagoon)
  const pos = g.attributes.position as THREE.BufferAttribute; const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const ex = Math.abs(pos.getX(i)) / (w / 2), y = pos.getY(i) + (y1 - y0) / 2 + y0;
    const k = 0.3 + 0.7 * THREE.MathUtils.smoothstep(ex, 0.85, 1.0) + 0.25 * THREE.MathUtils.smoothstep(y, 1.2, y1);
    const c = Math.min(1, k); col[i * 3] = c; col[i * 3 + 1] = c * 1.02; col[i * 3 + 2] = Math.min(1, c * 1.06);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, blending: THREE.MultiplyBlending, transparent: true, premultipliedAlpha: true, depthWrite: false, toneMapped: false, fog: false, side: THREE.FrontSide }));
  m.position.set((CAVE_LIP.x0 + CAVE_LIP.x1) / 2, (y0 + y1) / 2, CAVE_LIP.z + 1.6); m.renderOrder = 4; m.name = 'cave_lip_veil';
  return m;
}

// ───────────────────────── timber, rails, spans, steps ─────────────────────────
function woodMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ map: tex('rough_wood_diff.jpg', true), normalMap: tex('rough_wood_nor.jpg', false), roughness: 0.85, color: new THREE.Color(0.62, 0.56, 0.5) });
  m.name = 'cave_wood'; return m;
}
function ironMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ map: tex('rusty_metal_02_diff.jpg', true), roughness: 0.55, metalness: 0.6, color: new THREE.Color(0.55, 0.5, 0.46) });
  m.name = 'cave_iron'; return m;
}
function stoneMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ map: tex('terrain/rock_diff.jpg', true), roughness: 0.8, color: new THREE.Color(0.55, 0.55, 0.56) });
  m.name = 'cave_stone'; return m;
}
function ropeMaterial(): THREE.MeshStandardMaterial { const m = new THREE.MeshStandardMaterial({ color: 0x4e4130, roughness: 0.95 }); m.name = 'cave_rope'; return m; }

/** Box instances (unit cube scaled) as one InstancedMesh. */
class Boxes {
  mats: THREE.Matrix4[] = [];
  private q = new THREE.Quaternion(); private e = new THREE.Euler();
  add(x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number, pitch = 0, roll = 0): void {
    this.e.set(pitch, yaw, roll, 'YXZ'); this.q.setFromEuler(this.e);
    this.mats.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), this.q, new THREE.Vector3(sx, sy, sz)));
  }
  mesh(mat: THREE.Material, name: string, geo?: THREE.BufferGeometry): THREE.InstancedMesh | null {
    if (!this.mats.length) return null;
    const g = geo ?? new THREE.BoxGeometry(1, 1, 1);
    const m = new THREE.InstancedMesh(g, mat, this.mats.length);
    this.mats.forEach((mm, i) => m.setMatrixAt(i, mm)); m.computeBoundingSphere(); m.castShadow = true; m.receiveShadow = true; m.name = name;
    return m;
  }
}
function rnd(seed: number): () => number { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function buildStructures(group: THREE.Group): void {
  const wood = new Boxes(), iron = new Boxes(), stone = new Boxes(), drums = new Boxes(); const R = rnd(91);
  const ropeGeos: THREE.BufferGeometry[] = [];
  // timber sets: two posts + a cap beam (heights clamp under the rock)
  for (const [x, y, z, yaw, hw] of CAVE_TIMBERS) {
    const cs = Math.cos(yaw), sn = Math.sin(yaw); // yaw: across the tunnel (+X axis rotated)
    const top = Math.min(y + 3.3, caveCeil(x, z) - 0.15);
    const h = top - y; if (h < 1.9) continue;
    const lean = (R() - 0.5) * 0.05;
    for (const sd of [-1, 1]) { const px = x + sn * hw * sd, pz = z + cs * hw * sd; wood.add(px, y + h / 2 - 0.1, pz, 0.24, h + 0.2, 0.24, yaw, 0, lean * sd); }
    if (R() < 0.12) { // a fallen brace in a few sets
      wood.add(x + sn * hw * 0.5, y + 1.0, z + cs * hw * 0.5, 0.2, 0.2, hw * 2.1, yaw, 0.75, 0); // one end on the floor, one on a post
    } else wood.add(x, top - 0.12, z, 0.3, 0.26, hw * 2 + 0.5, yaw, (R() - 0.5) * 0.04, 0);
  }
  // rails: two iron rails on sleepers
  for (const line of CAVE_RAILS) {
    for (let i = 1; i < line.length; i++) {
      const [ax, ay, az] = line[i - 1], [bx, by, bz] = line[i];
      const L = Math.hypot(bx - ax, bz - az); const yaw = Math.atan2(bx - ax, bz - az); const pitch = -Math.atan2(by - ay, L);
      const cs = Math.cos(yaw), sn = Math.sin(yaw);
      for (const sd of [-0.5, 0.5]) iron.add((ax + bx) / 2 + cs * sd, (ay + by) / 2 + 0.11, (az + bz) / 2 - sn * sd, 0.07, 0.09, L + 0.04, yaw, pitch);
      const n = Math.max(1, Math.round(L / 0.85));
      for (let k = 0; k < n; k++) { const t = (k + 0.5) / n; if (R() < 0.08) continue; wood.add(ax + (bx - ax) * t, ay + (by - ay) * t + 0.03, az + (bz - az) * t, 1.5, 0.1, 0.22, yaw + (R() - 0.5) * 0.12); }
    }
  }
  // spans: deck planks (+ ropes / posts / handrails)
  for (const sp of CAVE_SPANS) {
    const handA: THREE.Vector3[] = [], handB: THREE.Vector3[] = [];
    for (let i = 1; i < sp.pts.length; i++) {
      const [ax, ay, az] = sp.pts[i - 1], [bx, by, bz] = sp.pts[i];
      const L = Math.hypot(bx - ax, bz - az); const yaw = Math.atan2(bx - ax, bz - az); const cs = Math.cos(yaw), sn = Math.sin(yaw);
      const step = sp.kind === 'rope' ? 0.34 : 0.27; const n = Math.max(1, Math.round(L / step));
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n; if (sp.kind === 'rope' && R() < 0.05) continue; // a missing board
        const x = ax + (bx - ax) * t, y = ay + (by - ay) * t, z = az + (bz - az) * t;
        wood.add(x, y - 0.05, z, sp.w * (0.92 + R() * 0.08), 0.06, step * 0.82, yaw + (R() - 0.5) * 0.05, 0, (R() - 0.5) * 0.04);
      }
      if (sp.kind === 'walkway') {
        // stringers + posts down to the rock every ~2.6 m
        for (const sd of [-1, 1]) wood.add((ax + bx) / 2 + cs * sp.w * 0.45 * sd, (ay + by) / 2 - 0.2, (az + bz) / 2 - sn * sp.w * 0.45 * sd, 0.12, 0.22, L, yaw, -Math.atan2(by - ay, L));
        const m = Math.max(1, Math.round(L / 2.6));
        for (let k = 0; k <= m; k++) {
          const t = k / m; const x = ax + (bx - ax) * t, y = ay + (by - ay) * t, z = az + (bz - az) * t;
          for (const sd of [-1, 1]) {
            const px = x + cs * sp.w * 0.5 * sd, pz = z - sn * sp.w * 0.5 * sd; const fl = caveFloor(px, pz);
            if (y - fl > 0.3 && caveDV(px, pz) < 0) wood.add(px, (y + fl) / 2, pz, 0.2, y - fl + 0.1, 0.2, yaw);
            if (sp.rails) wood.add(px, y + 0.55, pz, 0.1, 1.1, 0.1, yaw);
          }
        }
        if (sp.rails) for (const sd of [-1, 1]) wood.add((ax + bx) / 2 + cs * sp.w * 0.5 * sd, (ay + by) / 2 + 1.05, (az + bz) / 2 - sn * sp.w * 0.5 * sd, 0.08, 0.08, L, yaw, -Math.atan2(by - ay, L));
      }
      if (sp.kind === 'pontoon') {
        const m = Math.max(1, Math.round(L / 1.6));
        // first15: floats are old oil drums lashed under the deck: lying along it, half sunk, each a little
        // different in size, spacing, bob and roll (no row of identical cubes)
        for (let k = 0; k <= m; k++) {
          const t = Math.min(1, Math.max(0, (k + (R() - 0.5) * 0.35) / m)); const x = ax + (bx - ax) * t, z = az + (bz - az) * t;
          for (const sd of [-1, 1]) {
            if (R() < 0.08) continue; // one gone
            const r = 0.27 + R() * 0.06, len = 0.82 + R() * 0.12;
            drums.add(x + cs * sp.w * (0.3 + R() * 0.05) * sd, ay - 0.5 + (R() - 0.5) * 0.08, z - sn * sp.w * 0.3 * sd, r * 2, len, r * 2, yaw + (R() - 0.5) * 0.25, Math.PI / 2, (R() - 0.5) * 0.12);
          }
        }
      }
      if (sp.kind === 'rope') {
        for (const [arr, sd] of [[handA, -1], [handB, 1]] as [THREE.Vector3[], number][]) {
          const pts = i === 1 ? [0, 0.5, 1] : [0.5, 1];
          for (const t of pts) arr.push(new THREE.Vector3(ax + (bx - ax) * t + cs * sp.w * 0.52 * sd, ay + (by - ay) * t + 1.0 + Math.sin(t * Math.PI) * 0.03, az + (bz - az) * t - sn * sp.w * 0.52 * sd));
        }
      }
    }
    if (sp.kind === 'rope' && handA.length > 2) {
      for (const arr of [handA, handB]) {
        ropeGeos.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(arr), arr.length * 3, 0.03, 5, false));
        // foot ropes and the suspenders tying the planks to the hand rope
        const foot = arr.map((v) => v.clone().setY(v.y - 1.04));
        ropeGeos.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(foot), foot.length * 3, 0.025, 4, false));
        for (let k = 0; k < arr.length; k += 1) { const a = arr[k], b = foot[k]; const g = new THREE.CylinderGeometry(0.012, 0.012, a.y - b.y, 3); g.translate(a.x, (a.y + b.y) / 2, a.z); ropeGeos.push(g); }
      }
      // anchor posts at both ends
      for (const end of [sp.pts[0], sp.pts[sp.pts.length - 1]]) {
        const [x, y, z] = end; const [nx, , nz] = end === sp.pts[0] ? sp.pts[1] : sp.pts[sp.pts.length - 2]; const yaw = Math.atan2(nx - x, nz - z); const cs = Math.cos(yaw), sn = Math.sin(yaw);
        for (const sd of [-1, 1]) wood.add(x + cs * sp.w * 0.55 * sd, y + 0.55, z - sn * sp.w * 0.55 * sd, 0.2, 1.5, 0.2, yaw);
      }
    }
  }
  // carved steps over the stair ramp
  for (const st of CAVE_STEPS) stone.add(st.x, st.y - 0.16, st.z, st.w, 0.34, 0.55, st.yaw + (R() - 0.5) * 0.06, 0, (R() - 0.5) * 0.04);
  { const dm = ironMaterial(); dm.color.setRGB(0.32, 0.3, 0.28); dm.name = 'cave_drums'; const g = new THREE.CylinderGeometry(0.5, 0.5, 1, 14); const mm = drums.mesh(dm, 'cave_drums', g); if (mm) group.add(mm); }
  for (const [b, mat, name] of [[wood, woodMaterial(), 'cave_timber'], [iron, ironMaterial(), 'cave_iron'], [stone, stoneMaterial(), 'cave_steps']] as [Boxes, THREE.Material, string][]) {
    const m = b.mesh(mat, name); if (m) group.add(m);
  }
  if (ropeGeos.length) {
    const merged = mergeGeos(ropeGeos);
    const m = new THREE.Mesh(merged, ropeMaterial()); m.name = 'cave_ropes'; m.castShadow = true; group.add(m);
  }
}
function mergeGeos(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let nv = 0, ni = 0; for (const g of list) { nv += g.attributes.position.count; ni += g.index ? g.index.count : g.attributes.position.count; }
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), idx = new Uint32Array(ni); let ov = 0, oi = 0;
  for (const g of list) {
    const p = g.attributes.position.array as Float32Array, n = g.attributes.normal.array as Float32Array; pos.set(p, ov * 3); nor.set(n, ov * 3);
    if (g.index) { const s = g.index.array; for (let k = 0; k < s.length; k++) idx[oi + k] = s[k] + ov; oi += s.length; } else { for (let k = 0; k < g.attributes.position.count; k++) idx[oi + k] = ov + k; oi += g.attributes.position.count; }
    ov += g.attributes.position.count; g.dispose();
  }
  const out = new THREE.BufferGeometry(); out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingSphere(); return out;
}

// ───────────────────────── glow: fungus, pools, the light shaft, motes ─────────────────────────
function buildGlow(group: THREE.Group): void {
  // fungus: clusters of small caps on the damp wall feet (emissive, one instanced draw)
  const cap = new THREE.SphereGeometry(1, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({ color: 0x1a2a28, emissive: 0x22b89a, emissiveIntensity: 0.75, roughness: 0.6 });
  const R = rnd(7); const mats: THREE.Matrix4[] = [];
  for (const [x, y, z, s] of CAVE_FUNGI) {
    const n = 10 + Math.floor(R() * 12); // a tight colony, small caps crowding the wall foot
    for (let k = 0; k < n; k++) {
      const a = R() * Math.PI * 2, r = Math.pow(R(), 1.6) * s * 0.6; const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      const sc = 0.025 + R() * R() * 0.07; const py = Math.max(caveFloor(px, pz), y) + R() * 0.08;
      mats.push(new THREE.Matrix4().compose(new THREE.Vector3(px, py, pz), new THREE.Quaternion().setFromEuler(new THREE.Euler((R() - 0.5) * 0.6, R() * 6, (R() - 0.5) * 0.6)), new THREE.Vector3(sc, sc * 0.6, sc)));
    }
  }
  if (mats.length) { const im = new THREE.InstancedMesh(cap, mat, mats.length); mats.forEach((m, i) => im.setMatrixAt(i, m)); im.computeBoundingSphere(); im.name = 'cave_fungus'; group.add(im); }
  // glow pools: soft additive discs on the floor
  const pg = new THREE.CircleGeometry(1, 24); pg.rotateX(-Math.PI / 2);
  const pm = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime },
    vertexShader: /* glsl */`varying vec2 vUv; varying vec3 vW; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */`uniform float uTime; varying vec2 vUv; varying vec3 vW;
      void main(){ float r = length(vUv - 0.5) * 2.0; float a = exp(-r*r*3.5) * (0.75 + 0.25*sin(uTime*0.7 + vW.x*0.9 + vW.z*0.7));
        gl_FragColor = vec4(vec3(0.12, 0.62, 0.52) * a * 0.9, 1.0); }`,
  });
  for (const [x, y, z, r] of CAVE_GLOWPOOLS) { const m = new THREE.Mesh(pg, pm); m.position.set(x, y + 0.02, z); m.scale.setScalar(r * 1.6); m.renderOrder = 2; m.name = 'cave_glowpool'; group.add(m); }
  buildShaft(group);
}

/**
 * art6: the sinkhole drop as a moment. From the pool, looking up: shafts of daylight fanning down from the opening
 * (camera-facing beams, brightest at the top, broken by streaks), the old glow column, mist on the pool lit from
 * above, and vines + a frayed rope hanging from the rim, so the eye runs up the shaft to the sky.
 */
function buildShaft(group: THREE.Group): void {
  const top = sampleTopHeight(CAVE_SHAFT.x, CAVE_SHAFT.z + CAVE_SHAFT.r + 1.2);
  const H = top - 0.2;
  // soft column (kept faint: it gives the volume its body)
  const sg = new THREE.CylinderGeometry(CAVE_SHAFT.r * 0.9, CAVE_SHAFT.r * 1.5, H, 24, 8, true); sg.translate(0, H / 2, 0);
  const sm = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uTime, uH: { value: H } },
    vertexShader: /* glsl */`varying vec3 vL; varying vec3 vN; varying vec3 vW; void main(){ vL = position; vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */`uniform float uTime; uniform float uH; varying vec3 vL; varying vec3 vN; varying vec3 vW;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
      void main(){
        float y = vL.y / uH; float ang = atan(vL.z, vL.x);
        float streak = n(vec2(ang * 5.0, y * 2.0 - uTime * 0.05)) * 0.6 + n(vec2(ang * 13.0, y * 5.0 + uTime * 0.03)) * 0.4;
        vec3 V = normalize(cameraPosition - vW); float edge = pow(1.0 - abs(dot(normalize(vN), V)), 1.5);
        float a = (0.35 + 0.65 * streak) * smoothstep(0.0, 0.3, y) * (0.25 + 0.75 * (1.0 - edge));
        gl_FragColor = vec4(vec3(0.95, 0.92, 0.82) * a * a * 0.11, 1.0); }`, // vis7: 0.05 -> 0.11, reads from the floor
  });
  const col = new THREE.Mesh(sg, sm); col.position.set(CAVE_SHAFT.x, 0, CAVE_SHAFT.z); col.renderOrder = 5; col.name = 'cave_lightshaft'; group.add(col);
  // vis7: god rays as soft volumetric tubes (open cones with a view-dependent thickness term) hanging from the
  // opening. Camera-facing billboards went edge-on, and faded out, exactly when the player looked up the shaft; a
  // tube has width from every angle and, seen from below, its streaks converge on the opening in perspective.
  const R = rnd(4242); const BEAMS = 7;
  const tubes: THREE.BufferGeometry[] = [];
  for (let b = 0; b < BEAMS; b++) {
    const a = R() * Math.PI * 2, rr = Math.sqrt(R()) * CAVE_SHAFT.r * 0.55;
    const w = 0.5 + R() * 1.1, len = H * (0.7 + R() * 0.3), k = 0.45 + R() * 0.55, seed = R() * 10;
    const g = new THREE.CylinderGeometry(w * 1.15, w * 0.8, len, 14, 6, true); g.translate(0, top - 0.5 - len / 2, 0);
    // a slight lean outward-and-down from the opening (the sky is brighter off-zenith on the sun side)
    const lean = new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(-Math.sin(a), 0, Math.cos(a)), (R() - 0.5) * 0.05);
    g.applyMatrix4(lean); g.translate(Math.cos(a) * rr, 0, Math.sin(a) * rr);
    const n = g.attributes.position.count; const at = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) { at[i * 4] = k; at[i * 4 + 1] = seed; at[i * 4 + 2] = top - 0.5; at[i * 4 + 3] = len; }
    g.setAttribute('aBeam', new THREE.BufferAttribute(at, 4)); g.deleteAttribute('uv');
    tubes.push(g);
  }
  const bg = mergeGeometries(tubes, false)!; for (const g of tubes) g.dispose();
  const bm = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uTime },
    vertexShader: /* glsl */`attribute vec4 aBeam; varying vec3 vW; varying vec3 vN; varying vec4 vB;
      void main(){ vB = aBeam; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */`uniform float uTime; varying vec3 vW; varying vec3 vN; varying vec4 vB;
      float h(float p){ return fract(sin(p * 127.1) * 43758.5453); }
      float n(float p){ float i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(h(i), h(i + 1.0), f); }
      void main(){
        vec3 V = normalize(cameraPosition - vW);
        // thickness: the middle of the tube (normal facing the eye) is the longest path through the beam
        float core = abs(dot(normalize(vN), V)); core = core * core * (3.0 - 2.0 * core);
        float t = clamp((vB.z - vW.y) / vB.w, 0.0, 1.0); // 0 at the opening .. 1 at the beam's foot
        float along = pow(1.0 - t, 1.2) * smoothstep(0.0, 0.2, t) * smoothstep(1.0, 0.75, t); // fades in below the lip: the hole itself stays sky
        float ang = atan(vN.z, vN.x);
        float st = 0.55 + 0.45 * n(ang * 3.0 + vB.y * 7.0 + uTime * 0.05) * n(vW.y * 0.08 + vB.y - uTime * 0.03);
        // light seen down the beam's length reads stronger (looking up the shaft)
        float upView = 0.6 + 0.8 * smoothstep(0.3, 0.95, -V.y);
        float a = core * along * st * vB.x * upView;
        gl_FragColor = vec4(vec3(1.0, 0.95, 0.84) * a * 0.16, 1.0);
      }`,
  });
  const beams = new THREE.Mesh(bg, bm); beams.position.set(CAVE_SHAFT.x, 0, CAVE_SHAFT.z); beams.frustumCulled = false; beams.renderOrder = 5; beams.name = 'cave_godrays'; group.add(beams);
  // vis7: the opening glows: a camera-facing halo just under the rim, HDR at the edge of the hole so the bloom
  // spills daylight over the lip and the sky inside reads as a bright, graded window rather than a flat blue disc.
  // Only drawn from below the rim (it would float in the air seen from the summit).
  const hm = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, uniforms: { uTime, uTop: { value: top } },
    vertexShader: /* glsl */`uniform float uTop; varying vec2 vUv; varying float vVis;
      void main(){
        vUv = uv - 0.5;
        vec4 c = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vVis = smoothstep(uTop - 1.0, uTop - 6.0, cameraPosition.y) * smoothstep(${(CAVE_SHAFT.r + 40).toFixed(1)}, ${(CAVE_SHAFT.r + 10).toFixed(1)}, length(cameraPosition.xz - c.xz));
        vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]); vec3 camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 w = c.xyz + (camR * position.x + camU * position.y);
        gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        // pull toward the eye in depth a little so the rim rock does not clip the glow's soft edge
      }`,
    fragmentShader: /* glsl */`uniform float uTime; varying vec2 vUv; varying float vVis;
      void main(){
        float r = length(vUv) * 2.0;
        float ring = exp(-pow((r - 0.5) / 0.12, 2.0));           // bright annulus on the rim of the hole (light bleed)
        float core = exp(-r * r * 5.0) * 0.07;                    // a touch of haze: the sky stays a graded blue
        float wide = exp(-r * r * 2.2) * 0.12;                    // soft spill into the shaft
        float a = (ring * 0.4 + core + wide) * (1.0 - smoothstep(0.8, 1.0, r)) * vVis;
        gl_FragColor = vec4(vec3(1.0, 0.96, 0.88) * a, 1.0);
      }`,
  });
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(CAVE_SHAFT.r * 4.2, CAVE_SHAFT.r * 4.2), hm);
  halo.position.set(CAVE_SHAFT.x, top - 3.5, CAVE_SHAFT.z); halo.frustumCulled = false; halo.renderOrder = 6; halo.name = 'cave_sky_halo'; group.add(halo);
  // mist on the pool: two soft drifting layers, lit from the shaft above (normal blend, never a white sheet)
  const mg = new THREE.PlaneGeometry(1, 1, 1, 1); mg.rotateX(-Math.PI / 2);
  const mm = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { uTime, uR: { value: CAVE_SHAFT.r } },
    vertexShader: /* glsl */`varying vec3 vW; varying vec2 vUv; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */`uniform float uTime; uniform float uR; varying vec3 vW; varying vec2 vUv;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
      void main(){
        vec2 c = vUv - 0.5; float r = length(c) * 2.0;
        float f = n(vW.xz * 0.35 + uTime * vec2(0.05, 0.02)) * 0.6 + n(vW.xz * 0.9 - uTime * vec2(0.03, 0.06)) * 0.4;
        float lit = smoothstep(uR * 2.2, uR * 0.3, length(vW.xz - vec2(${CAVE_SHAFT.x.toFixed(2)}, ${CAVE_SHAFT.z.toFixed(2)})));
        float a = (1.0 - smoothstep(0.55, 1.0, r)) * smoothstep(0.35, 0.85, f) * 0.14;
        // seen from inside / just under a layer it would wash the screen: fade it out near the camera's height
        a *= smoothstep(0.4, 1.6, abs(cameraPosition.y - vW.y));
        vec3 col = mix(vec3(0.05, 0.07, 0.08), vec3(0.62, 0.66, 0.68), lit);
        gl_FragColor = vec4(col, a * (0.35 + 0.65 * lit));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  for (const [y, s] of [[0.45, 18], [1.2, 13], [2.2, 9]] as const) {
    const m = new THREE.Mesh(mg, mm); m.position.set(CAVE_SHAFT.x, y, CAVE_SHAFT.z); m.scale.setScalar(s); m.renderOrder = 4; m.name = 'cave_mist'; group.add(m);
  }
  // vines and a rope hanging from the rim (ribbon tubes, slight curl), leaf tufts along the vines
  const vineG: THREE.BufferGeometry[] = []; const ropeG: THREE.BufferGeometry[] = []; const leafM: THREE.Matrix4[] = [];
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2 + R() * 0.3; const rr = CAVE_SHAFT.r * (0.9 + R() * 0.12);
    const x0 = CAVE_SHAFT.x + Math.cos(a) * rr, z0 = CAVE_SHAFT.z + Math.sin(a) * rr;
    const len = 12 + R() * 30; const pts: THREE.Vector3[] = []; const ph = R() * 10;
    for (let i = 0; i <= 10; i++) {
      const t = i / 10; const y = top + 0.4 - t * len;
      const inward = 0.15 + t * 0.6; // vines hang away from the wall a little as they fall
      pts.push(new THREE.Vector3(x0 - Math.cos(a) * inward + Math.sin(t * 5 + ph) * 0.12, y, z0 - Math.sin(a) * inward + Math.cos(t * 4 + ph) * 0.12));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    vineG.push(new THREE.TubeGeometry(curve, 24, 0.022 + R() * 0.02, 4, false));
    for (let i = 0; i < 18; i++) {
      const t = 0.03 + R() * 0.95; const p = curve.getPointAt(t); const s = 0.12 + R() * 0.18;
      leafM.push(new THREE.Matrix4().compose(p, new THREE.Quaternion().setFromEuler(new THREE.Euler(R() * 3, R() * 6, R() * 3)), new THREE.Vector3(s, s * 0.6, s)));
    }
  }
  { // the hoist rope: from the rim down to just above the pool, frayed end
    const x0 = CAVE_SHAFT.x + 1.1, z0 = CAVE_SHAFT.z + CAVE_SHAFT.r * 0.45; const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 14; i++) { const t = i / 14; pts.push(new THREE.Vector3(x0 + Math.sin(t * 3.1) * 0.15, top + 1.2 - t * (top - 2.4), z0 + Math.sin(t * 2.3) * 0.1)); }
    ropeG.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 60, 0.035, 5, false));
  }
  const vines = new THREE.Mesh(mergeGeos(vineG), new THREE.MeshStandardMaterial({ color: 0x2a3320, roughness: 0.9 }));
  vines.name = 'cave_vines'; group.add(vines);
  const rope = new THREE.Mesh(mergeGeos(ropeG), ropeMaterial()); rope.name = 'cave_hoist_rope'; group.add(rope);
  const leafGeo = new THREE.PlaneGeometry(1, 1); leafGeo.translate(0.45, 0, 0);
  const leaves = new THREE.InstancedMesh(leafGeo, new THREE.MeshStandardMaterial({ color: 0x3a4a26, roughness: 0.85, side: THREE.DoubleSide }), leafM.length);
  leafM.forEach((m, i) => leaves.setMatrixAt(i, m)); leaves.computeBoundingSphere(); leaves.name = 'cave_vine_leaves'; group.add(leaves);
}

/** Dust motes drifting in the shaft and near lanterns + falling drips, around the camera. */
function motes(): { points: THREE.Points; update(cam: THREE.Vector3): void } {
  const N = 420; const pos = new Float32Array(N * 3); const seed = new Float32Array(N);
  const R = rnd(3); for (let i = 0; i < N; i++) { pos[i * 3] = (R() - 0.5) * 40; pos[i * 3 + 1] = R() * 24; pos[i * 3 + 2] = (R() - 0.5) * 40; seed[i] = R(); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime, uCam: { value: new THREE.Vector3() }, uShaft: { value: new THREE.Vector2(CAVE_SHAFT.x, CAVE_SHAFT.z) } },
    vertexShader: /* glsl */`attribute float aSeed; uniform float uTime; uniform vec3 uCam; uniform vec2 uShaft; varying float vA; varying float vDrip;
      void main(){
        vec3 p = position; bool drip = aSeed < 0.18; vDrip = drip ? 1.0 : 0.0;
        if (drip) { p.y = 24.0 - mod(uTime * (6.0 + aSeed * 20.0) + aSeed * 97.0, 24.0); }
        else { p += vec3(sin(uTime*0.13 + aSeed*40.0), sin(uTime*0.07 + aSeed*17.0)*0.6, cos(uTime*0.11 + aSeed*23.0)) * 1.5; }
        // wrap around the camera
        vec3 w = vec3(uCam.x + mod(p.x - uCam.x + 20.0, 40.0) - 20.0, uCam.y - 6.0 + p.y, uCam.z + mod(p.z - uCam.z + 20.0, 40.0) - 20.0);
        float inShaft = smoothstep(9.0, 3.0, length(w.xz - uShaft));
        vA = drip ? 0.35 : (0.05 + inShaft * 0.8);
        vec4 mv = viewMatrix * vec4(w, 1.0);
        gl_PointSize = clamp((drip ? 1.5 : 2.0) * 60.0 / max(-mv.z, 1.0), 1.0, drip ? 3.0 : 5.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`varying float vA; varying float vDrip;
      void main(){ vec2 c = gl_PointCoord - 0.5; if (vDrip > 0.5) c.x *= 3.0; float a = exp(-dot(c, c) * 14.0) * vA; if (a < 0.01) discard;
        gl_FragColor = vec4(mix(vec3(1.0, 0.86, 0.66), vec3(0.7, 0.85, 0.9), vDrip) * a * 0.35, 1.0); }`,
  });
  const points = new THREE.Points(g, m); points.frustumCulled = false; points.name = 'cave_motes'; points.renderOrder = 6;
  return { points, update(cam) { (m.uniforms.uCam.value as THREE.Vector3).copy(cam); } };
}

// ───────────────────────── system ─────────────────────────
const POOL = 3;
export function createCave(): CaveSystem {
  const group = new THREE.Group(); group.name = 'cave';
  const rock = rockMaterial();
  const rockMeshes: THREE.Mesh[] = [];
  const water = lagoonWater(); group.add(water.mesh); group.add(water.mask);
  group.add(lipVeil()); // art6
  buildStructures(group);
  buildGlow(group);
  const mo = motes(); group.add(mo.points);
  // real lights: follow the lanterns nearest the camera
  const pool: THREE.PointLight[] = [];
  for (let i = 0; i < POOL; i++) { const l = new THREE.PointLight(0xffa24a, 0, 15, 2); l.castShadow = false; group.add(l); pool.push(l); }
  const assigned: (CaveLight | null)[] = new Array(POOL).fill(null);
  const cam = new THREE.Vector3(); let factor = 0; let pick = 0; let deep = false; let skyField = false;

  const ready = new Promise<void>((resolve) => {
    const finish = (r: CaveMeshResult) => {
      for (const c of r.chunks) {
        const m = new THREE.Mesh(chunkGeometry(c), rock); m.name = 'cave_rock'; m.receiveShadow = true; m.castShadow = false;
        m.matrixAutoUpdate = false; group.add(m); rockMeshes.push(m);
      }
      console.info(`[cave] rock: ${r.chunks.length} chunks, ${r.tris} tris, ${r.verts} verts, built in ${r.ms} ms`);
      resolve();
    };
    let w: Worker | null = null;
    const fallback = async (why: string) => {
      w?.terminate(); console.warn('[cave] worker unavailable, building on the main thread:', why);
      const { buildCaveMesh } = await import('./caveMesh'); finish(buildCaveMesh());
    };
    try { w = new Worker(new URL('./caveWorker.ts', import.meta.url), { type: 'module' }); } catch (e) { void fallback((e as Error).message); return; }
    w.onerror = (e) => { void fallback(e.message); };
    w.onmessage = (ev: MessageEvent<CaveMeshResult>) => { w!.terminate(); finish(ev.data); };
    w.postMessage('build');
  });

  function lightColor(k: CaveLight['kind']): number { return k === 'bio' ? 0x46d8bf : k === 'fire' || k === 'torch' ? 0xff8a3a : 0xffa24a; }
  return {
    group, ready,
    get caveFactor() { return factor; },
    get deep() { return deep; },
    enableSkyField() { setTimeout(() => { caveSkyDistance(0, 0); skyField = true; }, 1500); }, // ~1 s of grid work, after the first frames
    stats() {
      let draws = 0, tris = 0;
      group.traverseVisible((o) => { const m = o as THREE.Mesh; if (!m.isMesh && !(o as THREE.Points).isPoints) return; draws++; const g = m.geometry; const t = (g.index ? g.index.count : g.attributes.position.count) / 3; tris += t * ((o as THREE.InstancedMesh).isInstancedMesh ? (o as THREE.InstancedMesh).count : 1); });
      return { draws, tris: Math.round(tris), lights: pool.filter((l) => l.intensity > 0).length };
    },
    update(dt, camera) {
      uTime.value += dt;
      camera.getWorldPosition(cam);
      mo.update(cam);
      // how deep underground: under the rock, far from the openings
      const dv = caveDV(cam.x, cam.z); const C = caveCeilingAt(cam.x, cam.z);
      let target = 0;
      if (dv < 0.5 && C < Infinity && cam.y < C) {
        // distance to daylight ~ plan distance to the nearest column open to the sky
        let open = 40;
        if (skyField) open = caveSkyDistance(cam.x, cam.z);
        else for (let r = 4; r <= 40 && open === 40; r += 6) for (let a = 0; a < 8; a++) { const x = cam.x + Math.cos(a * 0.785) * r, z = cam.z + Math.sin(a * 0.785) * r; if (caveCeilingAt(x, z) === Infinity && caveDV(x, z) < 0.4) { open = r; break; } }
        target = THREE.MathUtils.smoothstep(open, 5, 26);
        deep = skyField && open > 45;
      } else deep = false;
      factor += (target - factor) * Math.min(1, dt * 1.5);
      const boxD = Math.hypot(Math.max(0, Math.abs(cam.x - (CAVE_X0 + CAVE_X1) / 2) - (CAVE_X1 - CAVE_X0) / 2), Math.max(0, Math.abs(cam.z - (CAVE_Z0 + CAVE_Z1) / 2) - (CAVE_Z1 - CAVE_Z0) / 2));
      const near = boxD < 60;
      // play7: was `near || cam.y < 120` (the whole cave drawn from anywhere at sea level: ~45 draws / 180k tris at
      // the homestead). Only the openings (sea arch, adit, sinkhole) show the cave from outside, and only up close.
      group.visible = near || (cam.y < 120 && boxD < 200);
      // light pool + water glints: the nearest lanterns (re-picked a few times a second)
      pick -= dt;
      if (pick <= 0) {
        pick = 0.3;
        const byD = CAVE_LIGHTS.map((l) => ({ l, d: Math.hypot(l.x - cam.x, (l.y - cam.y) * 1.5, l.z - cam.z) })).sort((a, b) => a.d - b.d);
        for (let i = 0; i < POOL; i++) { const c = byD[i]; assigned[i] = c && c.d < 45 && c.l.kind !== 'bio' ? c.l : null; }
        let g = 0;
        for (const c of byD) {
          if (g >= MAX_GLINT) break; if (c.d > 70) break; if (c.l.y > 30 || c.l.kind === 'bio') continue;
          water.glints[g].set(c.l.x, c.l.y, c.l.z, c.l.power); water.glintCol[g].set(lightColor(c.l.kind)); g++;
        }
        for (; g < MAX_GLINT; g++) water.glints[g].w = 0;
      }
      const t = uTime.value;
      for (let i = 0; i < POOL; i++) {
        const L = assigned[i], l = pool[i];
        if (!L || !near) { l.intensity = 0; continue; }
        l.position.set(L.x, L.y, L.z); l.color.set(lightColor(L.kind));
        const ph = L.x * 1.7 + L.z * 2.3; const fl = L.kind === 'fire' ? 0.75 + 0.25 * Math.sin(t * 11 + ph) * Math.sin(t * 5.3 + ph * 0.7) : 0.9 + 0.1 * Math.sin(t * 7 + ph) * Math.sin(t * 3.1 + ph * 0.7);
        l.intensity = 9 * L.power * fl; l.distance = L.range;
      }
    },
  };
}

function chunkGeometry(c: CaveChunk): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(c.pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(c.nor, 4, true));
  g.setAttribute('aLamp', new THREE.BufferAttribute(c.lamp, 3));
  g.setAttribute('aAux', new THREE.BufferAttribute(c.aux, 4, true));
  g.setIndex(new THREE.BufferAttribute(c.idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(c.bs[0], c.bs[1], c.bs[2]), c.bs[3]);
  return g;
}
