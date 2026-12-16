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
import { WAVES, GRAVITY, seaState, getShoalGrid, SHOAL_N, SHOAL_CELL, SHOAL_ORIGIN } from '@shared/waves';
import type { AtmosphereUniforms } from './sky';
import { SKY_GLSL } from './sky';
import type { WaterDepthMap } from './waterDepth';
import { MAX_WAKE_BOATS, type WakeSystem } from './waterWakes';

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
    uRadius: { value: 5000 }, uAngStep: { value: (Math.PI * 2) / quality.angular }, uCenter: { value: new THREE.Vector2() },
    uEnv: { value: opts.envMap },
    uRipple: { value: opts.rippleNormal }, uFoamTex: { value: opts.foam },
    uDepthTex: { value: opts.depth.texture }, uDepthOrigin: { value: opts.depth.origin }, uDepthSize: { value: opts.depth.size },
    uWakeTex: { value: opts.wakes.texture() }, uWakeOrigin: { value: opts.wakes.origin }, uWakeSize: { value: opts.wakes.worldSize },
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
        vShoal = shoal;
        vec3 o = gerstnerDisp(base, spacing, shoal);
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
      uniform sampler2D uWakeTex; uniform vec2 uWakeOrigin; uniform float uWakeSize;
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
          float st = w.z*uSeaState*fade*shoal;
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
        n = normalize(n - vec3(sl.x, 0.0, sl.y));
      }
      vec3 rippleN(vec2 uv){ vec3 t = texture2D(uRipple, uv).xyz*2.0 - 1.0; return t; }

      void main(){
        vec3 toCam = cameraPosition - vWorld; float dist = length(toCam); vec3 V = toCam/dist;
        float foot = max(fwidth(vBase.x) + fwidth(vBase.y), 0.01);
        vec3 Nm; float jac;
        gerstnerShade(vBase, foot, vShoal, Nm, jac);

        // --- water depth / shore ---
        vec2 duv = (vWorld.xz - uDepthOrigin)/uDepthSize;
        vec2 dt = texture2D(uDepthTex, duv).rg;
        float terrainH = dt.r; float shoreDist = dt.g;
        float depth = vWorld.y - terrainH;               // vertical water column
        float shallow = 1.0 - smoothstep(0.0, 9.0, depth);

        // --- detail ripples (two scrolling layers), fade with distance ---
        float dfade = 1.0 - smoothstep(40.0, 600.0, dist);
        vec2 p = vBase;
        vec3 r1 = rippleN(p*0.045 + vec2(0.021, 0.008)*uTime);
        vec3 r2 = rippleN(p*0.11 + vec2(-0.013, 0.027)*uTime);
        vec3 r3 = rippleN(p*0.31 + vec2(0.035, -0.02)*uTime);
        vec2 rip = (r1.xy*0.55 + r2.xy*0.45 + r3.xy*0.3*(1.0 - smoothstep(20.0, 120.0, dist)));
        // wind patches ("cat's paws"): large-scale variation between glassy and ruffled water
        float wpatch = texture2D(uFoamTex, vBase*0.0021 + vec2(0.0011, 0.0004)*uTime).g;
        wpatch = smoothstep(0.25, 0.75, wpatch*0.7 + texture2D(uFoamTex, vBase*0.0007 - vec2(0.0003, 0.0002)*uTime).g*0.6 - 0.05);
        float ripStrength = mix(0.16, 0.42, dfade) * (0.65 + 0.35*uSeaState) * (1.0 - shallow*0.4) * mix(0.45, 1.25, wpatch);

        // --- wakes ---
        vec2 wuv = (vBase - uWakeOrigin)/uWakeSize;
        float wedge = smoothstep(0.0, 0.08, wuv.x)*smoothstep(1.0, 0.92, wuv.x)*smoothstep(0.0, 0.08, wuv.y)*smoothstep(1.0, 0.92, wuv.y);
        vec4 wk = texture2D(uWakeTex, wuv) * wedge;
        float wTex = 1.0/512.0;
        float wgx = texture2D(uWakeTex, wuv + vec2(wTex, 0.0)).g - texture2D(uWakeTex, wuv - vec2(wTex, 0.0)).g;
        float wgz = texture2D(uWakeTex, wuv + vec2(0.0, wTex)).g - texture2D(uWakeTex, wuv - vec2(0.0, wTex)).g;
        float wakeFoam = wk.r;
        float wakeRough = wk.g;
        float kelvin = 0.0; vec2 kelvinSlope = vec2(0.0);
        for(int i=0;i<${MAX_WAKE_BOATS};i++){
          if(i >= uBoatCount) break;
          vec4 b = uBoats[i]; vec4 b2 = uBoats2[i];
          vec2 rel = vBase - b.xy; vec2 dir = b.zw; vec2 perp = vec2(-dir.y, dir.x);
          float behind = -dot(rel, dir); float lat = dot(rel, perp);
          float spd = clamp(b2.x/8.0, 0.0, 1.4); float wdt = b2.y;
          float L = wdt*10.0 + b2.x*3.5;
          if(behind > -wdt*0.6 && behind < L){
            float armX = abs(lat) - wdt*0.45 - max(behind, 0.0)*0.36;
            float spread = 0.3 + max(behind,0.0)*0.045;
            float arm = exp(-armX*armX/(spread*spread));
            float fadeL = 1.0 - smoothstep(L*0.15, L, behind);
            float k = arm*fadeL*spd*(1.0 - smoothstep(0.0, L, behind)*0.6);
            // ripples trailing inside the arms
            float inner = smoothstep(0.0, -2.0, armX) * fadeL * spd;
            float chev = sin(behind*1.6 - abs(lat)*1.1) * 0.5 + 0.5;
            kelvin += k*0.55 + inner*chev*0.035;
            kelvinSlope += perp*sign(lat)*(-armX/spread)*arm*fadeL*spd*0.35;
            // bow spray
            float bow = exp(-pow(behind/(wdt*0.5), 2.0)) * smoothstep(wdt*0.9, wdt*0.4, abs(lat));
            kelvin += bow*spd*0.6;
          }
        }

        // --- combined normal ---
        vec3 N = normalize(Nm + vec3(rip.x, 0.0, rip.y)*ripStrength + vec3(wgx, 0.0, wgz)*-3.0 + vec3(kelvinSlope.x, 0.0, kelvinSlope.y));
        N = normalize(N + vec3(rip.x, 0.0, rip.y)*wakeRough*0.6);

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

        // Far away a pixel covers many facets: use a flattened normal for fresnel/reflection so swell lines don't
        // turn into high-contrast stripes from altitude.
        vec3 Nr = normalize(mix(N, vec3(0.0, 1.0, 0.0), smoothstep(120.0, 1400.0, dist)*0.65));
        float NdV = max(dot(Nr, V), 0.0);
        float F = 0.02 + 0.98*pow(1.0 - NdV, 5.0);
        F = mix(F, min(F, 0.6), smoothstep(400.0, 2500.0, dist) * 0.0);
        // reflection
        vec3 R = reflect(-V, Nr); R.y = abs(R.y) + 0.01; R = normalize(R);
        vec3 refl = textureCube(uEnv, R).rgb * 0.88;
        // soften reflection towards the far field to avoid aliasing sparkle in the reflected clouds
        refl = mix(refl, hazeColor(R), smoothstep(300.0, 2500.0, dist)*0.6);

        // --- body colour: deep scatter ---
        vec3 L = uSunDir;
        float sunUp = clamp(L.y*1.5 + 0.15, 0.0, 1.0);
        float crest = clamp((vWorld.y + 0.4) * 0.45, 0.0, 1.6);
        // light passing through the backs of waves toward the viewer
        vec3 Lh = normalize(vec3(-L.x, 0.0, -L.z));
        float back = pow(max(dot(V, Lh)*0.5 + 0.5, 0.0), 3.0);
        float sss = crest * (back*1.4 + 0.25) * (0.6 + 0.4*max(dot(N, -Lh), 0.0)) ;
        vec3 ambientWater = uSkyZenith*0.06 + uSkyHorizon*0.04;
        vec3 body = uDeep*(0.6 + 0.4*sunUp) + ambientWater + uScatter * sss * (uSunColor.g*0.09 + 0.03);

        // --- shallow water: look through to a sandy seabed ---
        if(depth < 14.0){
          float pathLen = depth / max(NdV, 0.25) + 0.15;
          vec3 trans = exp(-uAbsorb * pathLen);
          vec2 bedUV = vWorld.xz - N.xz*min(depth, 3.0)*0.6;
          float c1 = texture2D(uFoamTex, bedUV*0.09 + vec2(0.017, 0.011)*uTime).b;
          float c2 = texture2D(uFoamTex, bedUV*0.071 - vec2(0.012, 0.019)*uTime).b;
          float caustic = (min(c1, c2)*2.0 + c1*c2*1.2) * (1.0 - smoothstep(30.0, 160.0, dist));
          caustic *= smoothstep(0.0, 0.8, depth) * (1.0 - smoothstep(4.0, 12.0, depth));
          float nl = clamp(uSunDir.y*1.2 + 0.2, 0.0, 1.0);
          vec3 bed = uSand * (uSunColor*nl*0.26 + uSkyZenith*0.35 + uSkyHorizon*0.12) * (1.0 + caustic*uSunColor.g*0.3);
          vec3 inscatter = uShallowTint * (uSunColor*0.06 + uSkyZenith*0.25 + uSkyHorizon*0.08);
          vec3 shallowCol = bed*trans + inscatter*(1.0 - trans.g);
          float w = 1.0 - smoothstep(4.0, 14.0, depth);
          body = mix(body, shallowCol, w);
        }

        vec3 col = mix(body, refl, F);

        // --- sun glitter ---
        vec3 H = normalize(L + V);
        float NdH = max(dot(N, H), 0.0);
        float rough = 0.06 + smoothstep(50.0, 1500.0, dist)*0.08;
        float a2 = rough*rough; float dd = NdH*NdH*(a2 - 1.0) + 1.0;
        float D = a2 / (3.14159*dd*dd);
        float spec = D * F * max(dot(N, L), 0.0) * 0.25;
        float sparkle = pow(NdH, 1800.0) * 14.0 * dfade;
        vec3 specCol = uSunColor * (spec + sparkle) * (1.0 - uNight);

        // --- foam ---
        vec2 fuv = vBase*0.11 + vec2(0.008, 0.004)*uTime;
        vec4 ft = texture2D(uFoamTex, fuv);
        vec4 ft2 = texture2D(uFoamTex, vBase*0.043 - vec2(0.006, 0.01)*uTime);
        float pattern = ft.r*0.65 + ft2.r*0.55;
        vec2 wd = uWaves[0].xy; vec2 wp = vec2(dot(vBase, wd), dot(vBase, vec2(-wd.y, wd.x)));
        float streak = texture2D(uFoamTex, vec2(wp.x*0.03, wp.y*0.12) + vec2(0.0, 0.01)*uTime).r;
        float crestFoam = smoothstep(0.72 - 0.1*(1.0 - uSeaState), 0.52, jac + (ft2.g - 0.5)*0.22) * (0.35 + 0.65*uSeaState);
        // shoreline: solid edge foam + lines that roll in towards the beach
        float sd = shoreDist;
        float edgeFoam = (1.0 - smoothstep(0.0, 0.55 + ft2.g*0.9, depth)) ;
        float phase = sd/7.0 + uTime*0.16 + ft2.g*0.6;
        float line = pow(abs(sin(phase*3.14159)), 18.0) * (1.0 - smoothstep(2.0, 22.0, sd)) * smoothstep(-0.5, 1.5, sd);
        line *= smoothstep(0.35, 0.65, ft2.g + 0.25);
        float shoreFoam = clamp(edgeFoam + line*0.9, 0.0, 1.0);
        // solid foam: shore break + fresh wake core; lacy foam: crests, ageing wake, kelvin arms
        float solidAmt = clamp(shoreFoam + max(wakeFoam - 0.35, 0.0)*1.6, 0.0, 1.5);
        float foam = smoothstep(0.15, 0.8, solidAmt * (pattern*0.9 + 0.35));
        foam = max(foam, smoothstep(0.85, 1.3, solidAmt)*0.85);
        float lacyAmt = clamp(crestFoam*0.7*smoothstep(0.3, 0.8, streak) + wakeFoam*0.9 + kelvin, 0.0, 1.2);
        float lace = smoothstep(0.35, 0.95, pattern) * lacyAmt;
        lace = max(lace, smoothstep(0.55, 1.0, lacyAmt*(0.5 + pattern*0.6)));
        foam = max(foam, clamp(lace, 0.0, 0.95));
        foam *= 1.0 - smoothstep(600.0, 2000.0, dist)*0.7;
        vec3 foamLit = uFoamColor * (uSunColor*max(dot(N, L), 0.0)*0.28 + uSkyZenith*0.5 + uSkyHorizon*0.4);
        // a faint "aerated" lightening around foam
        col += uScatter * (wakeRough*0.4 + crestFoam*0.2) * (uSunColor.g*0.2 + 0.05);
        col = mix(col + specCol, foamLit, foam);

        if(uDebug == 1.0) col = vec3(foam);
        if(uDebug == 2.0) col = refl*F;
        if(uDebug == 3.0) col = body;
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
  return {
    mesh, material,
    update(t, camera) {
      uniforms.uTime.value = t; uniforms.uSeaState.value = seaState;
      uniforms.uCenter.value.set(camera.position.x, camera.position.z);
      const far = (camera as THREE.PerspectiveCamera).far ?? 6000;
      uniforms.uRadius.value = Math.min(far * 0.92, 20000);
      uniforms.uAngStep.value = (Math.PI * 2) / angular;
      uniforms.uWakeTex.value = opts.wakes.texture(); uniforms.uWakeSize.value = opts.wakes.worldSize;
    },
    setQuality(q) {
      geo.dispose(); geo = buildPolarGrid(q.angular, q.rings); mesh.geometry = geo; angular = q.angular;
    },
    setEnvMap(tex) { uniforms.uEnv.value = tex; },
  };
}
