/**
 * OWNER: rendering worker.
 * Ocean surface.
 *  - Geometry: camera-centred polar grid whose ring spacing grows exponentially with distance, reaching close to the
 *    camera far plane, so there is never a visible plane edge. Vertices are displaced with EXACTLY the Gerstner sum in
 *    shared/waves.ts (same WAVES, GRAVITY, seaState, time). A wave is only faded out where the local vertex spacing is
 *    too coarse to represent it (>~130 m from the camera for the 13 m wave), which removes far-field aliasing; near the
 *    camera (where boats/players are) the surface is the shared surface.
 *  - Shading (per pixel): analytic Gerstner normals + two scrolling procedural ripple normal layers, fresnel sky
 *    reflection (sky cube), subsurface scatter on crests, crest foam from the Gerstner Jacobian, sun glitter, water depth
 *    from a baked terrain-height texture (turquoise translucent shallows, caustics on the seabed, shore foam lines),
 *    boat wakes (foam accumulation target + analytic Kelvin arms), underside shading with Snell's window.
 */
import * as THREE from 'three';
import { WAVES, GRAVITY, seaState, getShoalGrid, SHOAL_N, SHOAL_CELL, SHOAL_ORIGIN, squall } from '@shared/waves'; // events6: squall
import type { AtmosphereUniforms } from './sky';
import { SKY_GLSL } from './sky';
import type { WaterDepthMap } from './waterDepth';
import { MAX_WAKE_BOATS, WAKE_FRESH_TAU, type WakeSystem } from './waterWakes';

const NW = WAVES.length;
export { SHOAL_DEPTH } from '@shared/waves';

/** The shared shoal grid (shared/waves.ts) as an exact float texture; sampled with texelFetch + manual bilinear. */
function shoalTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(getShoalGrid(), SHOAL_N, SHOAL_N, THREE.RedFormat, THREE.FloatType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.generateMipmaps = false;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.colorSpace = THREE.NoColorSpace; tex.needsUpdate = true;
  return tex;
}

/**
 * Stencil value written by "water excluder" meshes (boat hull openings, drawn before the ocean with colorWrite off).
 * The ocean is not drawn where the stencil holds this value, so waves never show inside a hull.
 */
export const OCEAN_MASK_REF = 1;
/** renderOrder for excluder meshes (the ocean draws at -10). */
export const OCEAN_MASK_ORDER = -20;

export interface OceanQuality { angular: number; rings: number }

/** Polar grid in normalised radius (0..1). Inner ring spacing is ~0.012% of radius ≈ 0.35 m at 5.5 km. */
function buildPolarGrid(angular: number, rings: number): THREE.BufferGeometry {
  const step = (Math.PI * 2) / angular;
  // r_i = r0 * (g^i - 1), r_rings = 1, cells roughly square: ln g ≈ step
  const g = Math.exp(step);
  const r0 = 1 / (Math.pow(g, rings) - 1);
  const pos = new Float32Array((angular * rings + 1) * 3);
  pos[0] = 0; pos[1] = 0; pos[2] = 0;
  let k = 3;
  for (let i = 1; i <= rings; i++) {
    const r = r0 * (Math.pow(g, i) - 1);
    const off = (i % 2) * 0.5; // stagger alternate rings for nicer triangles
    for (let j = 0; j < angular; j++) {
      const a = (j + off) * step;
      pos[k++] = Math.cos(a) * r; pos[k++] = 0; pos[k++] = Math.sin(a) * r;
    }
  }
  const idx: number[] = [];
  for (let j = 0; j < angular; j++) idx.push(0, 1 + ((j + 1) % angular), 1 + j);
  for (let i = 1; i < rings; i++) {
    const a0 = 1 + (i - 1) * angular, a1 = 1 + i * angular;
    for (let j = 0; j < angular; j++) {
      const j1 = (j + 1) % angular;
      idx.push(a0 + j, a0 + j1, a1 + j);
      idx.push(a0 + j1, a1 + j1, a1 + j);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
  return geo;
}

export interface Ocean {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  update(t: number, camera: THREE.Camera): void;
  /** Sample this light's shadow map on the water (darkens and kills the sun glitter in island / boat shadows). */
  setShadowLight(light: THREE.DirectionalLight | null): void;
  setQuality(q: OceanQuality): void;
  setEnvMap(tex: THREE.CubeTexture | THREE.Texture): void;
}

export interface OceanOptions {
  atmosphere: AtmosphereUniforms;
  depth: WaterDepthMap;
  wakes: WakeSystem;
  rippleNormal: THREE.Texture;
  foam: THREE.Texture;
  envMap: THREE.Texture;
}

const GERSTNER_GLSL = /* glsl */`
  uniform vec4 uWaves[${NW}]; uniform float uSeaState; uniform float uTime;
  const float G = ${GRAVITY.toFixed(4)};
  // waveFade: per-wave amplitude multiplier for LOD (1 = exact shared/waves.ts)
  vec3 gerstnerDisp(vec2 base, float spacing, float shoal){
    vec3 o = vec3(0.0);
    for(int i=0;i<${NW};i++){
      vec4 w = uWaves[i]; vec2 d = w.xy; float k = 6.28318530718/w.w; float c = sqrt(G/k);
      float fade = 1.0 - smoothstep(w.w*0.2, w.w*0.33, spacing);
      float a = w.z*uSeaState/k * fade * shoal;
      float f = k*(dot(d, base) - c*uTime);
      o.x += d.x*a*cos(f); o.z += d.y*a*cos(f); o.y += a*sin(f);
    }
    return o;
  }
`;

export function createOcean(opts: OceanOptions, quality: OceanQuality): Ocean {
  const waveVec = WAVES.map((w) => {
    const l = Math.hypot(w.dirX, w.dirZ);
    return new THREE.Vector4(w.dirX / l, w.dirZ / l, w.steepness, w.wavelength);
  });
  let geo = buildPolarGrid(quality.angular, quality.rings);
  const atmo = opts.atmosphere;
  const uniforms: Record<string, THREE.IUniform> = {
    ...(atmo as unknown as Record<string, THREE.IUniform>),
    uTime: { value: 0 }, uWaves: { value: waveVec }, uSeaState: { value: 1 },
    uShoalTex: { value: shoalTexture() },
    uSq0: { value: new THREE.Vector4() }, uSq1: { value: new THREE.Vector4() }, uSqRamp: { value: 1 }, // events6
    uRadius: { value: 5000 }, uAngStep: { value: (Math.PI * 2) / quality.angular }, uCenter: { value: new THREE.Vector2() },
    uEnv: { value: opts.envMap },
    uRipple: { value: opts.rippleNormal }, uFoamTex: { value: opts.foam },
    uDepthTex: { value: opts.depth.texture }, uDepthOrigin: { value: opts.depth.origin }, uDepthSize: { value: opts.depth.size },
    uWakeTex: { value: opts.wakes.texture() }, uWakeOrigin: { value: opts.wakes.origin }, uWakeSize: { value: opts.wakes.worldSize },
    uWakeRes: { value: opts.wakes.resolution }, uWakeDir: { value: opts.wakes.dirTexture() },
    uSunShadow: { value: null as THREE.Texture | null }, uShadowMatrix: { value: new THREE.Matrix4() },
    uShadowTexel: { value: new THREE.Vector2(1 / 2048, 1 / 2048) }, uShadowOn: { value: 0 },
    uBoats: { value: opts.wakes.boats }, uBoats2: { value: opts.wakes.boats2 }, uBoatCount: opts.wakes.boatCount,
    uDeep: { value: new THREE.Color(0.006, 0.032, 0.062) },
    uScatter: { value: new THREE.Color(0.02, 0.17, 0.17) },
    uShallowTint: { value: new THREE.Color(0.06, 0.40, 0.36) },
    uSand: { value: new THREE.Color(0.62, 0.52, 0.36) },
    uAbsorb: { value: new THREE.Vector3(0.42, 0.11, 0.075) },
    uFoamColor: { value: new THREE.Color(0.92, 0.94, 0.92) },
    uDebug: { value: Number(new URLSearchParams(location.search).get('ocdbg') ?? 0) },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */`
      ${GERSTNER_GLSL}
      uniform float uRadius; uniform float uAngStep; uniform vec2 uCenter;
      uniform sampler2D uShoalTex;
      uniform vec4 uSq0; uniform vec4 uSq1; uniform float uSqRamp; // events6: squall x0 z0 vx vz | t0 t1 r amp
      float sqStep(float a, float b, float v){ float k = clamp((v - a)/(b - a), 0.0, 1.0); return k*k*(3.0 - 2.0*k); }
      float squallAt(vec2 p){
        if(uSq1.w <= 0.0 || uTime <= uSq1.x || uTime >= uSq1.y) return 1.0;
        float env = sqStep(uSq1.x, uSq1.x + uSqRamp, uTime) * (1.0 - sqStep(uSq1.y - uSqRamp, uSq1.y, uTime));
        float dt = uTime - uSq1.x; vec2 c = uSq0.xy + uSq0.zw*dt; float d = length(p - c);
        if(d >= uSq1.z) return 1.0;
        return 1.0 + uSq1.w * env * (1.0 - sqStep(0.45, 1.0, d/uSq1.z));
      }
      varying vec3 vWorld; varying vec2 vBase; varying float vSpacing; varying float vShoal;
      // Exactly shared/waves.ts shoalAt(): bilinear over the baked shoal grid, 1 outside it.
      float shoalAt(vec2 p){
        vec2 f = (p - vec2(${SHOAL_ORIGIN.toFixed(1)})) / ${SHOAL_CELL.toFixed(1)};
        if(f.x < 0.0 || f.y < 0.0 || f.x >= ${(SHOAL_N - 1).toFixed(1)} || f.y >= ${(SHOAL_N - 1).toFixed(1)}) return 1.0;
        ivec2 i = ivec2(floor(f)); vec2 t = f - vec2(i);
        float a = texelFetch(uShoalTex, i, 0).r, b = texelFetch(uShoalTex, i + ivec2(1, 0), 0).r;
        float c = texelFetch(uShoalTex, i + ivec2(0, 1), 0).r, d = texelFetch(uShoalTex, i + ivec2(1, 1), 0).r;
        float ab = a + (b - a)*t.x; return ab + ((c + (d - c)*t.x) - ab)*t.y;
      }
      void main(){
        vec2 base = uCenter + position.xz * uRadius;
        float r = length(position.xz) * uRadius;
        float spacing = max(r * uAngStep, 0.2);
        // Shoaling (waves flatten over beaches) comes from the shared grid, so gameplay floats on this surface.
        float shoal = shoalAt(base);
        vShoal = shoal * squallAt(base); // events6: squall cell (shared/waves.ts squallFactor)
        vec3 o = gerstnerDisp(base, spacing, vShoal);
        vec3 p = vec3(base.x, 0.0, base.y) + o;
        vWorld = p; vBase = base; vSpacing = spacing;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */`
      ${SKY_GLSL}
      uniform vec4 uWaves[${NW}]; uniform float uSeaState; uniform float uTime;
      const float G = ${GRAVITY.toFixed(4)};
      uniform samplerCube uEnv; uniform sampler2D uRipple; uniform sampler2D uFoamTex;
      uniform sampler2D uDepthTex; uniform vec2 uDepthOrigin; uniform float uDepthSize;
      uniform sampler2D uWakeTex; uniform vec2 uWakeOrigin; uniform float uWakeSize; uniform float uWakeRes; uniform sampler2D uWakeDir;
      uniform sampler2DShadow uSunShadow; uniform mat4 uShadowMatrix; uniform vec2 uShadowTexel; uniform float uShadowOn;
      uniform vec4 uBoats[${MAX_WAKE_BOATS}]; uniform vec4 uBoats2[${MAX_WAKE_BOATS}]; uniform int uBoatCount;
      uniform vec3 uDeep, uScatter, uShallowTint, uSand, uFoamColor; uniform vec3 uAbsorb; uniform float uDebug;
      varying vec3 vWorld; varying vec2 vBase; varying float vSpacing; varying float vShoal;

      // Analytic Gerstner normal, height above rest and horizontal Jacobian, per pixel, with footprint-based LOD.
      void gerstnerShade(vec2 base, float foot, float shoal, out vec3 n, out float jac){
        vec3 T = vec3(1.0, 0.0, 0.0), B = vec3(0.0, 0.0, 1.0);
        float jxx = 1.0, jzz = 1.0, jxz = 0.0;
        for(int i=0;i<${NW};i++){
          vec4 w = uWaves[i]; vec2 d = w.xy; float k = 6.28318530718/w.w; float c = sqrt(G/k);
          float fade = 1.0 - smoothstep(w.w*0.25, w.w*0.6, foot);
          // macro variation (shading only, far field): each swell train waxes and wanes over a few hundred metres
          float mk = texture2D(uFoamTex, base*0.0009 + vec2(0.37*float(i), 0.19*float(i))).g;
          float macro = mix(1.0, 0.35 + 1.3*smoothstep(0.25, 0.75, mk), smoothstep(0.12, 1.2, foot));
          float st = w.z*uSeaState*fade*shoal*macro;
          float f = k*(dot(d, base) - c*uTime); float s = sin(f), co = cos(f);
          T += vec3(-d.x*d.x*st*s, d.x*st*co, -d.x*d.y*st*s);
          B += vec3(-d.x*d.y*st*s, d.y*st*co, -d.y*d.y*st*s);
          jxx -= d.x*d.x*st*s; jzz -= d.y*d.y*st*s; jxz -= d.x*d.y*st*s;
        }
        n = normalize(cross(B, T));
        jac = jxx*jzz - jxz*jxz;
        // Normal-only secondary swell (does NOT move geometry, so buoyancy consistency is unaffected): breaks up the
        // regular stripe pattern of the 4 shared waves when seen from altitude.
        vec2 sl = vec2(0.0);
        for(int i=0;i<6;i++){
          float fi = float(i);
          float ang = fi*2.39996 + 0.7;
          vec2 d = vec2(cos(ang), sin(ang));
          float wl = 7.0 + fi*4.3;
          float k = 6.28318530718/wl; float c = sqrt(G/k);
          float fade = 1.0 - smoothstep(wl*0.25, wl*0.6, foot);
          float amp = 0.085 * fade * shoal * uSeaState;
          sl += d * amp * cos(k*(dot(d, base) - c*uTime) + fi*1.7);
        }
        // Second, longer normal-only set (25-90 m): resolved from altitude / far away, where the 4 shared waves alone
        // read as long parallel stripes. Cross-directions + per-wave macro amplitude mask = no single dominant direction.
        float farK = smoothstep(0.08, 0.9, foot);
        for(int i=0;i<5;i++){
          float fi = float(i);
          float ang = fi*1.9 + 2.2;
          vec2 d = vec2(cos(ang), sin(ang));
          float wl = 26.0 + fi*15.0;
          float k = 6.28318530718/wl; float c = sqrt(G/k);
          float fade = 1.0 - smoothstep(wl*0.3, wl*0.7, foot);
          float m = texture2D(uFoamTex, base*0.0011 + vec2(0.23*fi, 0.41*fi)).g;
          float amp = (0.03 + 0.06*farK) * fade * shoal * uSeaState * smoothstep(0.2, 0.8, m)*1.6;
          sl += d * amp * cos(k*(dot(d, base) - c*uTime) + fi*2.3);
        }
        n = normalize(n - vec3(sl.x, 0.0, sl.y));
      }
      vec3 rippleN(vec2 uv){ vec3 t = texture2D(uRipple, uv).xyz*2.0 - 1.0; return t; }
      float fbmT(vec2 uv){ return texture2D(uFoamTex, uv).g; }

      // Sun shadow on the water (islands, boats): 5-tap PCF on the directional light's depth map. 1 = lit.
      float sunShadow(vec3 wp, float dist){
        if(uShadowOn < 0.5) return 1.0;
        vec4 sc = uShadowMatrix * vec4(wp, 1.0);
        vec3 c = sc.xyz / sc.w;
        if(c.x <= 0.0 || c.y <= 0.0 || c.x >= 1.0 || c.y >= 1.0 || c.z >= 1.0) return 1.0;
        float z = c.z - 0.0015;
        vec2 tx = uShadowTexel * 1.6;
        float s = texture(uSunShadow, vec3(c.xy, z))*0.36
          + texture(uSunShadow, vec3(c.xy + vec2(tx.x, tx.y), z))*0.16 + texture(uSunShadow, vec3(c.xy + vec2(-tx.x, tx.y), z))*0.16
          + texture(uSunShadow, vec3(c.xy + vec2(tx.x, -tx.y), z))*0.16 + texture(uSunShadow, vec3(c.xy - tx, z))*0.16;
        // fade out at the shadow frustum border so its edge never shows on the sea
        vec2 e = min(c.xy, 1.0 - c.xy);
        float edge = smoothstep(0.0, 0.08, min(e.x, e.y));
        return mix(1.0, s, edge);
      }

      void main(){
        vec3 toCam = cameraPosition - vWorld; float dist = length(toCam); vec3 V = toCam/dist;
        float foot = max(fwidth(vBase.x) + fwidth(vBase.y), 0.01);   // metres of water per pixel
        vec3 Nm; float jac;
        gerstnerShade(vBase, foot, vShoal, Nm, jac);

        // --- water depth / shore ---
        vec2 duv = (vWorld.xz - uDepthOrigin)/uDepthSize;
        vec2 dt = texture2D(uDepthTex, duv).rg;
        float terrainH = dt.r; float shoreDist = dt.g;
        // Vertical water column. Clamped at 0: next to steep cliffs the bilinear 2.5 m depth texture overshoots above
        // the surface, and a negative column made exp(-absorb*path) explode (~1e7) -> Inf in the half-float scene
        // target -> NaN in bloom (the black pixel at Gull Rock / Hollow cliffs that postFx used to scrub).
        float depth = max(vWorld.y - terrainH, 0.0);
        float shallow = 1.0 - smoothstep(0.0, 9.0, depth);
        // large-scale breakup noise in world space (static): shallows, surf and reef patches
        float nBig = fbmT(vWorld.xz*0.0031 + vec2(0.31, 0.77));
        float nMid = fbmT(vWorld.xz*0.013 + vec2(0.53, 0.11));

        // --- detail ripples: three scrolling layers, each faded by its own pixel footprint (no sub-pixel streaks) ---
        float dfade = 1.0 - smoothstep(40.0, 600.0, dist);
        vec2 p = vBase;
        float f1 = 1.0 - smoothstep(0.7, 2.6, foot);
        float f2 = 1.0 - smoothstep(0.22, 0.8, foot);
        float f3 = 1.0 - smoothstep(0.06, 0.22, foot);
        vec3 r1 = rippleN(p*0.045 + vec2(0.021, 0.008)*uTime);
        vec3 r2 = rippleN(p*0.11 + vec2(-0.013, 0.027)*uTime);
        vec3 r3 = rippleN(p*0.31 + vec2(0.035, -0.02)*uTime);
        vec2 rip = r1.xy*0.55*f1 + r2.xy*0.42*f2 + r3.xy*0.22*f3;
        // slope variance the faded layers would have added -> widens the sun lobe instead (Toksvig-style)
        float lostVar = 0.55*0.55*(1.0 - f1) + 0.42*0.42*(1.0 - f2) + 0.22*0.22*(1.0 - f3);
        // wind patches ("cat's paws"): large-scale variation between glassy and ruffled water
        float wpatch = texture2D(uFoamTex, vBase*0.0021 + vec2(0.0011, 0.0004)*uTime).g;
        wpatch = smoothstep(0.25, 0.75, wpatch*0.7 + texture2D(uFoamTex, vBase*0.0007 - vec2(0.0003, 0.0002)*uTime).g*0.6 - 0.05);
        // grazing view: ripples reflect wildly different sky directions per pixel -> calm them
        float grazeK = mix(0.4, 1.0, smoothstep(0.04, 0.3, V.y));
        float ripStrength = mix(0.13, 0.26, dfade) * (0.7 + 0.3*uSeaState) * (1.0 - shallow*0.45) * mix(0.55, 1.15, wpatch) * grazeK;

        // --- wakes: accumulated trail (stern wash) ---
        // vis7: domain-warp the trail lookup by ~1 m of noise so the stamped strip never shows straight, hard sides
        vec2 wwarp = (vec2(texture2D(uFoamTex, vBase*0.085 + vec2(0.13, 0.71)).g, texture2D(uFoamTex, vBase*0.085 + vec2(0.57, 0.29)).g) - 0.5) * 2.4
                   + (vec2(texture2D(uFoamTex, vBase*0.31 + vec2(0.41, 0.07)).g, texture2D(uFoamTex, vBase*0.31 + vec2(0.83, 0.52)).g) - 0.5) * 0.7;
        vec2 wuv = (vBase + wwarp - uWakeOrigin)/uWakeSize;
        float wedge = smoothstep(0.0, 0.06, wuv.x)*smoothstep(1.0, 0.94, wuv.x)*smoothstep(0.0, 0.06, wuv.y)*smoothstep(1.0, 0.94, wuv.y);
        vec4 wk = texture2D(uWakeTex, wuv) * wedge;
        float wTex = 1.5/uWakeRes;
        float wakeFoam = wk.r, wakeRough = wk.g, wakeFresh = wk.b;
        vec2 wGrad = vec2(0.0); float wakeVis = 0.0; float wakeAge = 99.0;
        if(wakeFresh > 0.0005 || wakeRough > 0.004){
          vec4 wx1 = texture2D(uWakeTex, wuv + vec2(wTex, 0.0)), wx0 = texture2D(uWakeTex, wuv - vec2(wTex, 0.0));
          vec4 wz1 = texture2D(uWakeTex, wuv + vec2(0.0, wTex)), wz0 = texture2D(uWakeTex, wuv - vec2(0.0, wTex));
          wGrad = vec2(wx1.g - wx0.g, wz1.g - wz0.g);
          // trail direction (heading of the boat when it laid this foam down)
          vec2 td = texture2D(uWakeDir, wuv).xy*2.0 - 1.0;
          vec2 tdir = dot(td, td) > 0.04 ? normalize(td) : vec2(1.0, 0.0);
          wakeAge = -log(max(wakeFresh, 1e-4)) * ${WAKE_FRESH_TAU.toFixed(2)};
          // streaks: noise stretched along the trail, sampled in 4 fixed orientations and blended by the trail
          // direction (a per-pixel rotated frame would swirl wherever the direction field bends)
          vec2 q = vBase;
          float sAcc = 0.0, wAcc = 0.0;
          for(int k=0;k<4;k++){
            float ang = float(k)*0.785398;
            vec2 ax = vec2(cos(ang), sin(ang)); vec2 ay = vec2(-ax.y, ax.x);
            float al = dot(tdir, ax); float wgt = pow(al*al, 12.0) + 1e-4;
            vec2 qq = vec2(dot(q, ax), dot(q, ay));
            float s = fbmT(vec2(qq.x*0.006, qq.y*0.21) + float(k)*0.29)*0.62 + fbmT(vec2(qq.x*0.02, qq.y*0.6) + float(k)*0.17)*0.38;
            sAcc += s*wgt; wAcc += wgt;
          }
          float streak = clamp((sAcc/wAcc - 0.3)/0.38, 0.0, 1.0);
          // second, finer streak octave along the trail (instead of isotropic bubbles, which read as a cell texture)
          vec2 qa = vec2(dot(q, tdir), dot(q, vec2(-tdir.y, tdir.x)));
          float bubbles = fbmT(vec2(qa.x*0.045, qa.y*0.9) + vec2(0.37, 0.11));
          // young foam is a solid churned mass; with age it tears into streaks and lace, then dissolves
          float cover = clamp(wakeFoam*1.2, 0.0, 1.0) * (1.0 - smoothstep(3.0, 7.0, wakeAge)); // vis7: dissolves sooner (was 5..9 s)
          // solid for the first ~1 s behind the transom, then torn by the streak noise
          float solid = 1.0 - smoothstep(0.1, 0.5, wakeAge);
          float thr = 1.0 - pow(cover, 0.75)*mix(0.74, 1.1, solid);
          float n = streak*0.8 + bubbles*0.2;
          // vis7: a soft threshold (lace with feathered edges, not cut-out white) and a faded rim where cover is thin
          wakeVis = smoothstep(thr - 0.1, thr + 0.16, n) * smoothstep(0.04, 0.38, cover);
          // churned texture inside the white: brighter boils, darker bubbly gaps
          float churn = fbmT(vBase*0.31 + vec2(uTime*0.02, 0.0));
          wakeVis *= mix(0.35, 1.0, smoothstep(0.3, 0.7, churn*0.5 + streak*0.5));
          // fine grain stretched along the trail (no isotropic cells -> no visible tiling)
          wakeVis *= mix(0.55, 1.0, fbmT(vec2(qa.x*0.11, qa.y*2.1) + vec2(0.61, 0.27)));
          // aerated water between the streaks: torn by the same streak field, so the trail has ragged, feathered
          // edges instead of reading as a pale slab with straight sides
          wakeRough *= (1.0 - smoothstep(6.0, 10.0, wakeAge)*0.6) * mix(0.25, 1.0, smoothstep(0.15, 0.7, streak*0.7 + bubbles*0.3));
        }

        // --- wakes: hull-attached parts (bow wave along the hull, stem spray, thin Kelvin arms) ---
        float kelvin = 0.0; vec2 kelvinSlope = vec2(0.0); float bowFoam = 0.0;
        for(int i=0;i<${MAX_WAKE_BOATS};i++){
          if(i >= uBoatCount) break;
          vec4 b = uBoats[i]; vec4 b2 = uBoats2[i];
          vec2 rel = vBase - b.xy; vec2 dir = b.zw; vec2 perp = vec2(-dir.y, dir.x);
          float behind = -dot(rel, dir); float lat = dot(rel, perp); float alat = abs(lat);
          float spd = clamp(b2.x/7.0, 0.0, 1.3); float hb = b2.y/1.5; float Lh = b2.z;
          float L = hb*14.0 + b2.x*4.5;   // ~4-5 s of travel
          if(behind > -hb*1.5 && behind < L && alat < hb*2.0 + behind*0.5){
            // bow wave: water pushed off the stem, curling along the hull sides and peeling away from them
            float hw = hb*sqrt(clamp(behind/(0.35*Lh), 0.0, 1.0));
            float bowD = alat - hw - 0.12 - max(behind, 0.0)*0.08;
            float bowRidge = exp(-bowD*bowD/(0.05 + behind*0.02)) * smoothstep(-hb*0.6, 0.0, behind) * (1.0 - smoothstep(Lh*0.25, Lh*1.15, behind));
            float stem = exp(-pow(behind/(hb*0.7), 2.0)) * exp(-alat*alat/(hb*hb*0.8));
            float bn = texture2D(uFoamTex, vec2(behind*0.21, alat*0.6) + b.xy*0.01 - vec2(uTime*0.35, 0.0)).g;
            bowFoam = max(bowFoam, (bowRidge*smoothstep(0.25, 0.6, bn + 0.15) + stem*0.8) * smoothstep(0.1, 0.6, spd));
            // Kelvin arms: two thin cusp lines at ~19.5 deg, starting at the bow shoulders
            float armX = alat - hb*0.9 - max(behind, 0.0)*0.354;
            float spread = 0.2 + max(behind, 0.0)*0.012;
            float arm = exp(-armX*armX/(spread*spread));
            float fadeL = 1.0 - smoothstep(L*0.2, L, behind);
            // the arm crest is made of short feathered wavelets (echelon), not a continuous line
            // thin lacy whitecap line on the young part of each arm, broken up by fine noise (no solid blades)
            float an = fbmT(vec2(behind*0.07, alat*0.35) + b.xy*0.003 + float(i)*0.13);
            float af = fbmT(vBase*0.55 + vec2(0.21, 0.63));
            float young = 1.0 - smoothstep(Lh*0.6, Lh*1.2 + b2.x*2.2, behind);
            float armAmt = arm * min(spd, 1.0) * young * smoothstep(Lh*0.2, Lh*0.7, behind);
            // vis7: echelon breakup: short feathered wavelets along the arm (was one continuous solid blade)
            float ech = smoothstep(0.35, 0.8, fbmT(vec2(behind*0.32, armX*1.3 + behind*0.12) + b.xy*0.007 + float(i)*0.21));
            float armFoam = smoothstep(0.45, 0.85, armAmt * an * mix(0.6, 1.0, af) * 2.4) * 0.6 * mix(0.15, 1.0, ech);
            kelvin = max(kelvin, armFoam);
            // the arms' wave (normal only) and the transverse waves trailing inside them
            // the arm's wave as a broad soft ridge (a thin steep one mirrors the sky as a ski-track line)
            float rs = 0.7 + max(behind, 0.0)*0.05;
            float ridge = exp(-armX*armX/(rs*rs));
            kelvinSlope += perp*sign(lat)*(-armX/rs)*ridge*fadeL*min(spd, 1.0)*0.07 * mix(0.4, 1.0, ech); // vis7: 0.12 -> 0.07, broken (read as a sky-lit ski track)
            float inner = smoothstep(0.0, -2.0, armX) * fadeL * spd * smoothstep(0.0, Lh, behind);
            kelvinSlope += dir * cos(behind*1.25) * inner * 0.06;
          }
        }

        // --- combined normal ---
        vec3 N = normalize(Nm + vec3(rip.x, 0.0, rip.y)*ripStrength + vec3(kelvinSlope.x, 0.0, kelvinSlope.y));
        // churned water in the trail: small chaotic facets (not a smooth glossy bump)
        vec2 turb = (r3.xy*f3 + r2.yx*f2*vec2(1.0, -1.0) + r1.xy*0.4) * wakeRough;
        N = normalize(N + vec3(turb.x, 0.0, turb.y)*0.35);

        // --- underside (camera underwater) ---
        if(!gl_FrontFacing){
          vec3 Nu = -N;
          float cosI = dot(V, Nu);
          vec3 refr = refract(-V, Nu, 1.33);
          vec3 col = uDeep*0.6 + uScatter*0.7;
          // Snell's window, softened (pure TIR edge looks like hard cut-outs)
          float win = smoothstep(0.6, 0.8, cosI);
          vec3 rd = dot(refr, refr) > 0.0 ? refr : normalize(vec3(-V.x, abs(V.y), -V.z));
          vec3 sky = textureCube(uEnv, rd).rgb;
          col = mix(col, sky*0.85 + uScatter*0.35, win);
          col += uSunColor * pow(max(dot(refract(-uSunDir, vec3(0,-1,0), 1.0/1.33), -V), 0.0), 40.0) * 0.6;
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          return;
        }

        float shadow = sunShadow(vWorld, dist);

        // Far away a pixel covers many facets: use a flattened normal for fresnel/reflection so swell lines don't
        // turn into high-contrast stripes from altitude.
        vec3 Nr = normalize(mix(N, vec3(0.0, 1.0, 0.0), smoothstep(120.0, 1400.0, dist)*0.65));
        float NdV = max(dot(Nr, V), 0.0);
        float F = 0.02 + 0.98*pow(1.0 - NdV, 5.0);
        // a rough near-field surface never reaches mirror fresnel at grazing (less lacquered)
        F = min(F, 0.75);
        // reflection
        vec3 R = reflect(-V, Nr); R.y = abs(R.y) + 0.01; R = normalize(R);
        vec3 refl = textureCube(uEnv, R).rgb * 0.86;
        // soften reflection towards the far field to avoid aliasing sparkle in the reflected clouds
        refl = mix(refl, hazeColor(R), smoothstep(300.0, 2500.0, dist)*0.6);

        // --- body colour: deep scatter ---
        vec3 L = uSunDir;
        float sunUp = clamp(L.y*1.5 + 0.15, 0.0, 1.0);
        float crest = clamp((vWorld.y + 0.4) * 0.45, 0.0, 1.6);
        // light passing through the backs of waves toward the viewer
        vec3 Lh = normalize(vec3(-L.x, 0.0, -L.z));
        float back = pow(max(dot(V, Lh)*0.5 + 0.5, 0.0), 3.0);
        float sss = crest * (back*1.4 + 0.25) * (0.6 + 0.4*max(dot(N, -Lh), 0.0)) * (0.35 + 0.65*shadow);
        vec3 ambientWater = uSkyZenith*0.06 + uSkyHorizon*0.04;
        vec3 body = uDeep*(0.6 + 0.4*sunUp) + ambientWater + uScatter * sss * (uSunColor.g*0.09 + 0.03);

        // --- shallow water: look through to the seabed ---
        if(depth < 16.0){
          // the colour follows a noise-perturbed depth (sand bars, channels) and reef/weed patches, so the shallows
          // read as bathymetry rather than perfect contour rings
          float dC = max(depth + (nBig - 0.5)*3.2*smoothstep(0.6, 3.0, depth) + (nMid - 0.5)*0.9*smoothstep(0.3, 1.5, depth), 0.02);
          float pathLen = dC / max(NdV, 0.25) + 0.2;
          vec3 trans = exp(-uAbsorb * pathLen);
          vec2 bedUV = vWorld.xz - N.xz*min(depth, 3.0)*0.6;
          float c1 = texture2D(uFoamTex, bedUV*0.09 + vec2(0.017, 0.011)*uTime).b;
          float c2 = texture2D(uFoamTex, bedUV*0.071 - vec2(0.012, 0.019)*uTime).b;
          float caustic = (min(c1, c2)*2.0 + c1*c2*1.2) * (1.0 - smoothstep(25.0, 120.0, dist)) * 0.4;
          caustic *= smoothstep(0.2, 1.2, depth) * (1.0 - smoothstep(4.0, 10.0, depth)) * shadow;
          float nl = clamp(uSunDir.y*1.2 + 0.2, 0.0, 1.0);
          // seabed albedo: sand (capped at 0.8 x beach sand), darker weed/reef patches in deeper water
          float reef = smoothstep(0.56, 0.68, fbmT(vWorld.xz*0.0095 + vec2(0.71, 0.29))) * smoothstep(1.2, 3.5, depth);
          float ripple = fbmT(vWorld.xz*0.07)*0.25 + 0.875;
          vec3 bedAlb = mix(uSand*0.8*ripple, vec3(0.10, 0.13, 0.07), reef*0.75);
          vec3 bed = bedAlb * (uSunColor*nl*0.26*(0.3 + 0.7*shadow) + uSkyZenith*0.35 + uSkyHorizon*0.12) * (1.0 + caustic*uSunColor.g*0.3);
          vec3 inscatter = uShallowTint * (uSunColor*0.05*(0.4 + 0.6*shadow) + uSkyZenith*0.25 + uSkyHorizon*0.08);
          vec3 shallowCol = bed*trans + inscatter*(1.0 - trans.g);
          float w = 1.0 - smoothstep(5.0, 16.0, dC);
          body = mix(body, shallowCol, w);
        }

        vec3 col = mix(body, refl, F);

        // --- sun glitter ---
        vec3 H = normalize(L + V);
        float NdH = max(dot(N, H), 0.0);
        float rough = 0.065 + smoothstep(50.0, 1500.0, dist)*0.07 + lostVar*0.06;
        float a2 = rough*rough; float dd = NdH*NdH*(a2 - 1.0) + 1.0;
        float D = a2 / (3.14159*dd*dd);
        float spec = D * F * max(dot(N, L), 0.0) * 0.22;
        // sparkle only where the fine ripples are actually resolved (else it is sub-pixel aliasing)
        float sparkle = pow(NdH, 1800.0) * 13.0 * dfade * (0.55 + 0.45*f2);
        vec3 specCol = uSunColor * (spec + sparkle) * (1.0 - uNight) * shadow;

        // --- foam ---
        vec2 fuv = vBase*0.11 + vec2(0.008, 0.004)*uTime;
        vec4 ft = texture2D(uFoamTex, fuv);
        vec4 ft2 = texture2D(uFoamTex, vBase*0.043 - vec2(0.006, 0.01)*uTime);
        float pattern = ft.r*0.65 + ft2.r*0.55;
        vec2 wd = uWaves[0].xy; vec2 wp = vec2(dot(vBase, wd), dot(vBase, vec2(-wd.y, wd.x)));
        float streakW = texture2D(uFoamTex, vec2(wp.x*0.03, wp.y*0.12) + vec2(0.0, 0.01)*uTime).r;
        float crestFoam = smoothstep(0.72 - 0.1*(1.0 - uSeaState), 0.52, jac + (ft2.g - 0.5)*0.22) * (0.35 + 0.65*uSeaState);
        float crestVis = smoothstep(0.35, 0.95, pattern) * crestFoam*0.7*smoothstep(0.3, 0.8, streakW);

        // shoreline surf: foam lines that roll in toward the beach (sharp breaking front, a dissolving tail behind
        // it), a thin swash lip right at the waterline and lacy residue between, all broken up along the shore.
        float sd = shoreDist;
        // ONE band of surf right at the waterline (run-up), never a set of rings following the depth contours: the zone is
        // limited to the first few metres / the last ~0.6 m of depth, its width wanders with world-space noise, and the
        // breaking phase is offset along the shore so neighbouring stretches never line up into isolines.
        float zoneW = 2.5 + nBig*4.0 + nMid*1.5;
        float surfZone = smoothstep(-0.5, 0.6, sd) * (1.0 - smoothstep(zoneW*0.5, zoneW, sd)) * (1.0 - smoothstep(0.35, 0.75 + nMid*0.3, depth));
        float sPhase = sd/9.0 + uTime*0.12 + nBig*4.0 + nMid*1.6;
        float sx = fract(sPhase);
        float sFront = smoothstep(0.0, 0.02, sx) * exp(-sx*16.0);
        float sTail = smoothstep(0.0, 0.04, sx) * exp(-sx*5.0);
        // which stretch of coast is breaking right now varies along the shore and from wave to wave
        float setN = smoothstep(0.3, 0.7, fbmT(vWorld.xz*0.008 + vec2(uTime*0.004, floor(sPhase)*0.37)));
        float lace = fbmT(vWorld.xz*0.11 + vec2(floor(sPhase)*0.21, 0.0));
        float laceF = fbmT(vWorld.xz*0.37 + vec2(0.0, floor(sPhase)*0.13));
        float laceN = lace*0.6 + laceF*0.4;
        // the front is a mostly continuous breaking line; the tail behind it tears into lace and holes
        float surf = sFront * smoothstep(0.3, 0.5, laceN + 0.12) + sTail * smoothstep(0.56, 0.72, laceN) * 0.8;
        surf *= surfZone * (0.35 + 0.65*setN);
        // swash lip: the foamy edge where the water meets the sand (moves with the shoaled waves)
        float lipW = 0.04 + nMid*0.1;
        // (tied to the shoreline distance too: on near-flat sand flats a shallow film would otherwise foam everywhere)
        float lip = (1.0 - smoothstep(0.0, lipW, depth)) * smoothstep(0.35, 0.55, laceN + 0.1) * (1.0 - smoothstep(1.5, 4.0, sd));
        float residue = smoothstep(0.68, 0.84, laceN) * (1.0 - smoothstep(0.0, 0.3, depth)) * (1.0 - smoothstep(1.5, 4.0 + nBig*3.0, sd)) * 0.3;
        float shoreVis = clamp(max(max(surf, lip), residue), 0.0, 1.0);

        float foam = max(max(crestVis, shoreVis), max(wakeVis, max(kelvin, bowFoam)));
        foam = clamp(foam, 0.0, 0.97);
        foam *= 1.0 - smoothstep(600.0, 2000.0, dist)*0.7;
        vec3 foamLit = uFoamColor * (uSunColor*max(dot(N, L), 0.0)*0.28*shadow + uSkyZenith*0.5 + uSkyHorizon*0.4);
        // aerated water: lighter, greener body around foam (trail, crests, surf)
        col += uScatter * (wakeRough*0.25 + crestFoam*0.2 + surfZone*0.12) * (uSunColor.g*0.2 + 0.05);
        col = mix(col + specCol, foamLit, foam);

        if(uDebug == 1.0) col = vec3(foam);
        if(uDebug == 2.0) col = refl*F;
        if(uDebug == 3.0) col = body;
        if(uDebug == 4.0) col = vec3(wk.rgb);
        if(uDebug == 5.0) col = vec3(shadow);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  material.stencilWrite = true; material.stencilRef = OCEAN_MASK_REF; material.stencilFunc = THREE.NotEqualStencilFunc;
  material.stencilFail = material.stencilZFail = material.stencilZPass = THREE.KeepStencilOp;
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false; mesh.name = 'ocean';
  mesh.renderOrder = -10;
  let angular = quality.angular;
  let shadowLight: THREE.DirectionalLight | null = null;
  return {
    mesh, material,
    update(t, camera) {
      uniforms.uTime.value = t; uniforms.uSeaState.value = seaState;
      { const q = squall; (uniforms.uSq0.value as THREE.Vector4).set(q?.x0 ?? 0, q?.z0 ?? 0, q?.vx ?? 0, q?.vz ?? 0); (uniforms.uSq1.value as THREE.Vector4).set(q?.t0 ?? 0, q?.t1 ?? 0, q?.r ?? 1, q?.amp ?? 0); uniforms.uSqRamp.value = q?.ramp ?? 1; } // events6
      uniforms.uCenter.value.set(camera.position.x, camera.position.z);
      const far = (camera as THREE.PerspectiveCamera).far ?? 6000;
      uniforms.uRadius.value = Math.min(far * 0.92, 20000);
      uniforms.uAngStep.value = (Math.PI * 2) / angular;
      uniforms.uWakeTex.value = opts.wakes.texture(); uniforms.uWakeSize.value = opts.wakes.worldSize;
      uniforms.uWakeRes.value = opts.wakes.resolution; uniforms.uWakeDir.value = opts.wakes.dirTexture();
      // the shadow map texture is (re)created by the renderer; bind whatever it currently is (matrix updated by three
      // during the shadow pass of this very frame, which runs before the ocean draws)
      const sh = shadowLight?.castShadow ? shadowLight.shadow : null;
      const depthTex = sh?.map?.depthTexture ?? null;
      uniforms.uShadowOn.value = depthTex ? 1 : 0;
      if (sh && depthTex) {
        uniforms.uSunShadow.value = depthTex; uniforms.uShadowMatrix.value = sh.matrix;
        uniforms.uShadowTexel.value.set(1 / sh.mapSize.x, 1 / sh.mapSize.y);
      }
    },
    setShadowLight(l) { shadowLight = l; },
    setQuality(q) {
      geo.dispose(); geo = buildPolarGrid(q.angular, q.rings); mesh.geometry = geo; angular = q.angular;
    },
    setEnvMap(tex) { uniforms.uEnv.value = tex; },
  };
}
