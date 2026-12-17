/**
 * OWNER: environment-art worker.
 * One shared weathering treatment for built things (docs/STYLE.md §Weathering), patched into their materials:
 *  - ground contact: grime + darkening in the first ~1-2 m above the terrain/sea (contact AO, splash line), read from
 *    the same baked terrain-height texture the ocean uses, so every prop/building sits *in* the ground;
 *  - vertical rain / rust streaks on walls, bleached + mossy upward faces, broken by world-space noise;
 *  - paint chips / edge wear: small patches where the paint is gone (darker, desaturated, rougher).
 * Everything is world-space, so it works on merged / instanced geometry without UVs or per-piece data.
 */
import * as THREE from 'three';

export const weatherUniforms = {
  uGroundTex: { value: null as THREE.Texture | null },
  uGroundOrigin: { value: new THREE.Vector2(-1300, -1300) },
  uGroundSize: { value: 2600 },
  uWNoise: { value: null as THREE.Texture | null },
};

/** Binds the baked terrain-height texture (R = height m) shared with the ocean. */
export function setWeatherGround(tex: THREE.Texture, origin: THREE.Vector2, size: number): void {
  weatherUniforms.uGroundTex.value = tex; weatherUniforms.uGroundOrigin.value.copy(origin); weatherUniforms.uGroundSize.value = size;
}

function noiseTex(): THREE.DataTexture {
  const N = 128; const d = new Uint8Array(N * N * 4);
  // tileable value noise (4 octaves) per channel with different seeds
  const lat = (seed: number, L: number) => { const a = new Float32Array(L * L); let s = seed; for (let i = 0; i < a.length; i++) { s = (s * 1664525 + 1013904223) >>> 0; a[i] = s / 4294967296; } return a; };
  const tabs = [0, 1, 2, 3].map((c) => [4, 8, 16, 32].map((L) => ({ L, t: lat(97 + c * 31 + L, L) })));
  const sm = (t: number) => t * t * (3 - 2 * t);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) for (let c = 0; c < 4; c++) {
    let v = 0, w = 0, amp = 1;
    for (const { L, t } of tabs[c]) {
      const fx = (x / N) * L, fy = (y / N) * L; const ix = Math.floor(fx), iy = Math.floor(fy); const ux = sm(fx - ix), uy = sm(fy - iy);
      const g = (i: number, j: number) => t[((j % L + L) % L) * L + ((i % L + L) % L)];
      v += amp * ((g(ix, iy) * (1 - ux) + g(ix + 1, iy) * ux) * (1 - uy) + (g(ix, iy + 1) * (1 - ux) + g(ix + 1, iy + 1) * ux) * uy); w += amp; amp *= 0.55;
    }
    d[(y * N + x) * 4 + c] = Math.round((v / w) * 255);
  }
  const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

export interface WeatherOpts { grime?: number; streaks?: number; moss?: number; chips?: number }
const patched = new WeakSet<THREE.Material>();

/** Patch a standard material (keeps any existing onBeforeCompile). Idempotent. */
export function applyWeathering(m: THREE.Material, o: WeatherOpts = {}): void {
  const sm = m as THREE.MeshStandardMaterial;
  if (!sm.isMeshStandardMaterial || patched.has(m) || sm.transparent) return;
  patched.add(m);
  weatherUniforms.uWNoise.value ??= noiseTex();
  const k = { grime: o.grime ?? 1, streaks: o.streaks ?? 1, moss: o.moss ?? 1, chips: o.chips ?? 1 };
  const prev = sm.onBeforeCompile; const prevKey = sm.customProgramCacheKey?.bind(sm);
  sm.onBeforeCompile = (sh, r) => {
    prev?.call(sm, sh, r);
    Object.assign(sh.uniforms, weatherUniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWthPos; varying vec3 vWthNrm;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        #ifdef USE_INSTANCING
          mat4 wthM = modelMatrix * instanceMatrix;
        #else
          mat4 wthM = modelMatrix;
        #endif
        vWthPos = (wthM * vec4(transformed, 1.0)).xyz; vWthNrm = normalize(mat3(wthM) * objectNormal);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWthPos; varying vec3 vWthNrm;
        uniform sampler2D uGroundTex, uWNoise; uniform vec2 uGroundOrigin; uniform float uGroundSize; float gWthRough;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec3 wp = vWthPos; vec3 wn = normalize(vWthNrm);
          float gH = texture2D(uGroundTex, (wp.xz - uGroundOrigin) / uGroundSize).r;
          float above = wp.y - max(gH, 0.0);
          vec4 nA = texture2D(uWNoise, wp.xz * 0.09 + wp.y * 0.05);
          vec4 nB = texture2D(uWNoise, vec2((wp.x + wp.z) * 0.31, wp.y * 0.035));   // vertically stretched (streaks)
          vec4 nC = texture2D(uWNoise, (wp.xz + wp.yy * vec2(0.7, -0.6)) * 0.55);   // fine (chips)
          vec3 col = diffuseColor.rgb; float l = dot(col, vec3(0.3, 0.59, 0.11));
          // ground contact: damp grime band + occlusion, ragged top edge
          float grime = (1.0 - smoothstep(0.0, 0.5 + nA.r * 1.6, above)) * ${k.grime.toFixed(2)};
          col = mix(col, mix(vec3(l), col, 0.6) * vec3(0.62, 0.58, 0.48), grime * 0.75);
          // rain / rust streaks down vertical faces
          float vert = 1.0 - abs(wn.y);
          float streak = smoothstep(0.58, 0.85, nB.g) * vert * ${k.streaks.toFixed(2)};
          col *= 1.0 - streak * 0.28;
          // sun-bleached, mossy upward faces
          float up = smoothstep(0.55, 0.95, wn.y);
          col = mix(col, mix(col, vec3(l) * 1.08, 0.35), up * 0.5);
          col = mix(col, col * vec3(0.72, 0.86, 0.55), up * smoothstep(0.55, 0.8, nA.g) * 0.6 * ${k.moss.toFixed(2)});
          // paint chips / worn patches
          float chip = smoothstep(0.7, 0.74, nC.b * 0.7 + nA.a * 0.3) * ${k.chips.toFixed(2)};
          col = mix(col, mix(vec3(l), col, 0.4) * 0.72, chip * 0.6);
          diffuseColor.rgb = col;
          gWthRough = grime * 0.15 + chip * 0.15;
        }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = min(1.0, roughnessFactor + gWthRough);');
  };
  sm.customProgramCacheKey = () => (prevKey ? prevKey() : '') + `|wth${k.grime}${k.streaks}${k.moss}${k.chips}`;
  sm.needsUpdate = true;
}
