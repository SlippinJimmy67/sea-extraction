/**
 * OWNER: rendering worker.
 * Post-processing chain (pmndrs/postprocessing):
 *   RenderPass -> [Atmosphere: height fog / horizon haze / underwater] -> [Bloom, ACES tone map, colour grade, vignette] -> [SMAA]
 * The atmosphere pass reconstructs world positions from depth and fogs toward the same hazeColor() the sky uses at the
 * horizon, so terrain, far ocean and sky blend seamlessly.
 */
import * as THREE from 'three';
import {
  EffectComposer, RenderPass, EffectPass, Effect, EffectAttribute, BlendFunction,
  BloomEffect, ToneMappingEffect, ToneMappingMode, VignetteEffect, SMAAEffect, SMAAPreset, FXAAEffect,
} from 'postprocessing';
import type { PresetSpec } from './perfQuality'; // perf6
import { SKY_GLSL, type AtmosphereUniforms } from './sky';
import { perf } from './perf'; // perf6

export type { Quality } from './perfQuality'; // perf6

class AtmosphereEffect extends Effect {
  constructor(atmo: AtmosphereUniforms) {
    const u = new Map<string, THREE.Uniform>();
    for (const [k, v] of Object.entries(atmo)) u.set(k, v as THREE.Uniform);
    u.set('uInvProj', new THREE.Uniform(new THREE.Matrix4()));
    u.set('uCamWorld', new THREE.Uniform(new THREE.Matrix4()));
    u.set('uCamPos', new THREE.Uniform(new THREE.Vector3()));
    u.set('uFogDensity', new THREE.Uniform(0.0003));
    u.set('uFogFalloff', new THREE.Uniform(1 / 120));
    u.set('uUnderwater', new THREE.Uniform(0));
    u.set('uWaterFog', new THREE.Uniform(new THREE.Color(0.01, 0.075, 0.08)));
    u.set('uExposure', new THREE.Uniform(0.92));
    u.set('uFarFade', new THREE.Uniform(new THREE.Vector2(3000, 5000)));
    u.set('uTimeU', new THREE.Uniform(0));
    u.set('uNanDebug', new THREE.Uniform(Number(new URLSearchParams(location.search).get('nandbg') ?? 0)));
    super('AtmosphereEffect', /* glsl */`
      ${SKY_GLSL}
      uniform mat4 uInvProj; uniform mat4 uCamWorld; uniform vec3 uCamPos;
      uniform float uFogDensity; uniform float uFogFalloff; uniform float uUnderwater; uniform vec3 uWaterFog;
      uniform float uExposure; uniform float uTimeU; uniform vec2 uFarFade; uniform float uNanDebug;
      void mainUv(inout vec2 uv){
        if(uUnderwater > 0.5){
          uv += vec2(sin(uv.y*22.0 + uTimeU*1.7), cos(uv.x*17.0 + uTimeU*1.3))*0.0025;
        }
      }
      // NaN/Inf test on the bit pattern: isnan() and NaN comparisons get folded away by fast-math GLSL compilers.
      float scrub1(float v){ return (floatBitsToUint(v) & 0x7f800000u) == 0x7f800000u ? 0.0 : clamp(v, 0.0, 512.0); }
      vec3 scrubHdr(vec3 c){ return vec3(scrub1(c.r), scrub1(c.g), scrub1(c.b)); }
      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor){
        vec4 clip = vec4(uv*2.0 - 1.0, depth*2.0 - 1.0, 1.0);
        vec4 vp = uInvProj * clip; vp /= vp.w;
        vec3 wp = (uCamWorld * vec4(vp.xyz, 1.0)).xyz;
        vec3 rd = wp - uCamPos; float dist = length(rd); rd /= max(dist, 1e-4);
        bool isSky = depth >= 0.999999;
        vec3 col = inputColor.rgb;
        if(uNanDebug > 0.5){
          bvec3 bad = bvec3((floatBitsToUint(col.r) & 0x7f800000u) == 0x7f800000u, (floatBitsToUint(col.g) & 0x7f800000u) == 0x7f800000u, (floatBitsToUint(col.b) & 0x7f800000u) == 0x7f800000u);
          if(any(bad)){ outputColor = vec4(400.0, 0.0, 400.0, 1.0); return; }
        }
        // Safety net only. The known source (ocean shallow-water absorption with a negative water column next to cliffs,
        // ~1e7 -> Inf in the half-float target, smeared to NaN by bloom) is fixed in ocean.ts. Any future Inf/NaN
        // shows magenta with ?nandbg=1 (above) instead of being hidden; here it is scrubbed so a frame never goes black.
        col = scrubHdr(col);
        if(uUnderwater > 0.5){
          float d = isSky ? 1e4 : dist;
          float camDepth = max(-uCamPos.y, 0.0);
          vec3 fogC = uWaterFog * (0.35 + 0.65*clamp(rd.y*0.5 + 0.6, 0.0, 1.0)) * exp(-camDepth*0.04) * (uSunColor.g*0.45 + 0.25);
          vec3 trans = exp(-vec3(0.35, 0.09, 0.07) * d * 0.35);
          col = col*trans + fogC*(1.0 - trans.g);
          // light shafts from above (cheap: modulate with view angle and time)
          float shafts = pow(max(rd.y, 0.0), 3.0) * (0.6 + 0.4*sin(rd.x*40.0 + uTimeU*0.6)*sin(rd.z*33.0 - uTimeU*0.4));
          col += uSunColor * shafts * 0.03;
          outputColor = vec4(col*uExposure, 1.0);
          return;
        }
        if(!isSky){
          // analytic exponential height fog along the ray
          float k = uFogFalloff;
          float h0 = max(uCamPos.y, -2.0), h1 = max(wp.y, -2.0);
          float dy = h1 - h0;
          float e0 = exp(-h0*k), e1 = exp(-h1*k);
          float integ = abs(dy) > 0.05 ? (e0 - e1)/(k*dy) : e0;
          float od = uFogDensity * dist * integ + 0.00004 * dist; // + thin global haze
          float fog = 1.0 - exp(-od);
          // guarantee full haze before the ocean disc ends, so its rim never shows at any altitude
          fog = max(fog, smoothstep(uFarFade.x, uFarFade.y, dist));
          vec3 fc = hazeColor(rd);
          // a touch of sunward inscatter so fog glows toward the sun
          float cs = max(dot(rd, uSunDir), 0.0);
          fc += uSkyGlow * pow(cs, 8.0) * 0.6;
          col = mix(col, fc, clamp(fog, 0.0, 1.0));
        }
        col *= uExposure;
        outputColor = vec4(scrubHdr(col), 1.0);
      }`, { attributes: EffectAttribute.DEPTH, uniforms: u, blendFunction: BlendFunction.SRC }); // SRC: a NaN input pixel must not leak through blending
  }
}

/** Split-tone grade: warm highlights, cool shadows, gentle contrast & saturation. Runs after tone mapping. */
class GradeEffect extends Effect {
  constructor() {
    super('GradeEffect', /* glsl */`
      uniform vec3 uShadowTint; uniform vec3 uHighTint; uniform float uSat; uniform float uContrast;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor){
        vec3 c = clamp(inputColor.rgb, 0.0, 1.0);
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(l), c, uSat);
        c *= mix(uShadowTint, vec3(1.0), smoothstep(0.0, 0.45, l));
        c *= mix(vec3(1.0), uHighTint, smoothstep(0.45, 1.0, l));
        // one locked late-afternoon look in every view: a warm cast over everything and tamed saturated blues (so a
        // frame looking away from the sun doesn't read as a different, midday time of day)
        c *= vec3(1.03, 1.0, 0.95);
        float blue = clamp((c.b - max(c.r, c.g)) * 4.0, 0.0, 1.0);
        c = mix(c, vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))) * vec3(0.92, 0.98, 1.08), blue * 0.22);
        // shadow fill: daylight shade never goes pitch black (enclosed courtyards, under decks)
        c = c + vec3(0.010, 0.011, 0.013) * (1.0 - smoothstep(0.0, 0.12, l));
        // soft S-curve in perceptual-ish space
        vec3 g = pow(c, vec3(1.0/2.2));
        g = mix(g, g*g*(3.0 - 2.0*g), uContrast);
        c = pow(g, vec3(2.2));
        outputColor = vec4(c, inputColor.a);
      }`, {
      uniforms: new Map<string, THREE.Uniform>([
        ['uShadowTint', new THREE.Uniform(new THREE.Vector3(0.95, 0.99, 1.04))],
        ['uHighTint', new THREE.Uniform(new THREE.Vector3(1.1, 1.0, 0.84))],
        ['uSat', new THREE.Uniform(1.14)],
        ['uContrast', new THREE.Uniform(0.3)],
      ]),
    });
  }
}

export interface PostFx {
  composer: EffectComposer;
  atmosphere: AtmosphereEffect;
  setQuality(p: PresetSpec): void;
  /** perf6: anti-aliasing override ('auto' = the preset's). */
  setAntialias(mode: 'auto' | 'fxaa' | 'smaa' | 'off'): void;
  setCamera(camera: THREE.Camera): void;
  update(camera: THREE.Camera, t: number, underwater: boolean): void;
  render(dt: number): void;
  resize(w: number, h: number): void;
}

export function createPostFx(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, atmo: AtmosphereUniforms, quality: PresetSpec): PostFx {
  // stencil: boat hulls mask the ocean out of their interiors (see OCEAN_MASK_REF in ocean.ts)
  const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 0, stencilBuffer: true });
  const renderPass = new RenderPass(scene, camera);
  renderPass.clearPass.stencil = true; // the hull water masks must not accumulate across frames
  { // perf6: GPU probes: scene pass (includes the shadow map render), then everything after it counts as post
    const orig = renderPass.render.bind(renderPass);
    renderPass.render = (...a: Parameters<typeof orig>) => { perf.begin('scene'); orig(...a); perf.end('scene'); perf.begin('post'); };
  }
  const atmosphere = new AtmosphereEffect(atmo);
  const atmoPass = new EffectPass(camera, atmosphere);
  const bloom = new BloomEffect({ mipmapBlur: true, luminanceThreshold: 1.1, luminanceSmoothing: 0.35, intensity: 0.55, radius: 0.72, levels: 7 });
  const tone = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
  const grade = new GradeEffect();
  const vignette = new VignetteEffect({ offset: 0.32, darkness: 0.42, blendFunction: BlendFunction.NORMAL });
  const smaa = new SMAAEffect({ preset: SMAAPreset.HIGH });
  const finalHigh = new EffectPass(camera, bloom, tone, grade, vignette);
  const finalLow = new EffectPass(camera, tone, grade, vignette);
  const smaaPass = new EffectPass(camera, smaa);
  // perf6: FXAA (one cheap pass) on low; SMAA is three passes (edges, weights, blend)
  const fxaaPass = new EffectPass(camera, new FXAAEffect());
  composer.addPass(renderPass); composer.addPass(atmoPass);
  composer.addPass(finalHigh); composer.addPass(finalLow); composer.addPass(smaaPass); composer.addPass(fxaaPass);

  let spec = quality; let aaMode: 'auto' | 'fxaa' | 'smaa' | 'off' = 'auto'; // perf6
  const fx: PostFx = {
    composer, atmosphere,
    setAntialias(mode) { aaMode = mode; fx.setQuality(spec); },
    setQuality(p) { // perf6: driven by the preset spec (bloom resolution, 0 = off; FXAA / SMAA level)
      spec = p;
      finalHigh.enabled = p.bloom > 0; finalLow.enabled = p.bloom <= 0;
      if (p.bloom > 0) bloom.resolution.scale = p.bloom;
      const aa = aaMode === 'auto' ? p.aa : aaMode === 'smaa' ? (p.aa === 'fxaa' ? 'smaa-medium' : p.aa) : aaMode;
      smaaPass.enabled = aa.startsWith('smaa'); fxaaPass.enabled = aa === 'fxaa';
      if (smaaPass.enabled) smaa.applyPreset(aa === 'smaa-ultra' ? SMAAPreset.ULTRA : aa === 'smaa-high' ? SMAAPreset.HIGH : SMAAPreset.MEDIUM);
      // the last enabled pass must render to screen
      for (const p of composer.passes) p.renderToScreen = false;
      const enabled = composer.passes.filter((p) => p.enabled);
      enabled[enabled.length - 1].renderToScreen = true;
    },
    setCamera(cam) { composer.setMainCamera(cam); },
    update(cam, t, underwater) {
      const pc = cam as THREE.PerspectiveCamera;
      const U = atmosphere.uniforms;
      (U.get('uInvProj')!.value as THREE.Matrix4).copy(pc.projectionMatrixInverse);
      (U.get('uCamWorld')!.value as THREE.Matrix4).copy(pc.matrixWorld);
      (U.get('uCamPos')!.value as THREE.Vector3).setFromMatrixPosition(pc.matrixWorld);
      U.get('uUnderwater')!.value = underwater ? 1 : 0;
      U.get('uTimeU')!.value = t;
      const far = pc.far ?? 6000; const rim = Math.min(far * 0.92, 20000);
      (U.get('uFarFade')!.value as THREE.Vector2).set(rim * 0.45, rim * 0.97);
    },
    render(dt) { composer.render(dt); perf.end('post'); }, // perf6
    resize(w, h) { composer.setSize(w, h); },
  };
  fx.setQuality(quality);
  return fx;
}
