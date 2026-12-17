/**
 * OWNER: rendering worker (ocean/sky/lighting/post).
 * Sets up renderer settings, sky, sun, fog, ocean, wakes, post-processing.
 * main.ts calls createEnvironment once, then env.update(dt, t, camera) and env.render(camera) every frame.
 *
 * URL params: ?tod=0..1 (0.25 sunrise, 0.5 noon, 0.75 sunset; default GOLDEN_TOD = locked golden afternoon, sun ~12.5°),
 *             ?quality=low|medium|high (default medium), ?wakedemo=1 (fake boat circling to show wakes).
 */
import * as THREE from 'three';
import { waveHeight, gerstner } from '@shared/waves';
import { setWeatherGround } from './weathering';
import { createAtmosphereUniforms, setAtmosphereForSun, createSkyMesh } from './sky';
import { createOcean } from './ocean';
import { bakeWaterDepth } from './waterDepth';
import { createWakeSystem } from './waterWakes';
import { makeFoamTexture, makeRippleNormalTexture } from './waterTextures';
import { createPostFx } from './postFx';
import { PRESETS, QUALITIES, setCurrentQuality, type Quality } from './perfQuality'; // perf6
import { perf } from './perf'; // perf6

export type { Quality } from './perfQuality'; // perf6: low / medium / high / ultra

export interface Environment {
  /** Normalised direction TOWARD the sun (updated in place when time of day changes). */
  sunDir: THREE.Vector3;
  update(dt: number, t: number, camera: THREE.Camera): void;
  render(camera: THREE.Camera): void;
  /**
   * Skip drawing until `p` settles (the loading screen covers the canvas meanwhile). Drawing half-built frames while
   * the world streams in only stole main-thread time from the build (in software GL a frame costs ~1 s).
   */
  holdRender(p: Promise<unknown>): void;
  resize(w: number, h: number): void;
  /**
   * Register a moving boat for this frame (call every frame per boat). (x,z) = the water particle under the bow
   * (Lagrangian, i.e. horizontal Gerstner displacement removed), dir need not be normalised, width ≈ 0.75 × beam (m),
   * length = hull length (m; default ≈ 3.9 × width). The stern wash is laid down where the stern is.
   */
  addWake(x: number, z: number, dirX: number, dirZ: number, speed: number, width: number, length?: number): void;
  setQuality(q: Quality): void;
  readonly quality: Quality;
  /** perf6: anti-aliasing override ('auto' = the preset's choice). */
  setAntialias(mode: 'auto' | 'fxaa' | 'smaa' | 'off'): void;
  /** 0..1 fraction of the day (0.25 sunrise, 0.5 noon, 0.75 sunset). */
  setTimeOfDay(tod: number): void;
  readonly timeOfDay: number;
  /** True when the last update() found the camera below the wave surface. */
  readonly underwater: boolean;
  /** The key light, in case gameplay wants to tweak it. */
  sun: THREE.DirectionalLight;
  /** cave4: 0 = outdoors .. 1 = deep in the Hollow's caves: dims sky fill / sun / sky reflections, lifts exposure, thins the haze. */
  setCave(k: number): void;
  /** True while the WebGL context is lost (driver reset, GPU switch, TDR). Rendering is skipped meanwhile. */
  readonly contextLost: boolean;
}

/**
 * WebGL context loss (driver crash/TDR, GPU switch on laptops, too many contexts). We preventDefault() so the browser
 * may restore it; three.js re-creates its GL state on restore and re-uploads textures/geometry lazily, and the
 * environment regenerates what only lived on the GPU (sky reflection cube / PMREM, wake history). A clear overlay
 * tells the player what is happening, and what to do if the context never comes back.
 */
function installContextLossHandling(renderer: THREE.WebGLRenderer, onLost: () => void, onRestored: () => void) {
  const canvas = renderer.domElement;
  let overlay: HTMLDivElement | null = null;
  let giveUpTimer = 0;
  const show = (title: string, body: string) => {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.setAttribute('role', 'alert');
      overlay.style.cssText = 'position:fixed;inset:0;z-index:10000;display:flex;flex-direction:column;align-items:center;'
        + 'justify-content:center;gap:10px;background:rgba(8,12,16,0.82);color:#ece6da;font-family:inherit;text-align:center;'
        + 'letter-spacing:0.06em;pointer-events:auto;';
      document.body.appendChild(overlay);
    }
    overlay.innerHTML = '';
    const h = document.createElement('div'); h.textContent = title; h.style.cssText = 'font-size:22px;font-weight:700;text-transform:uppercase;';
    const b = document.createElement('div'); b.textContent = body; b.style.cssText = 'font-size:14px;opacity:0.8;max-width:520px;line-height:1.5;';
    overlay.append(h, b);
  };
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault(); // allow the browser to restore the context
    console.warn('[env] WebGL context lost');
    onLost();
    show('Graphics device reset', 'Restoring the renderer…');
    clearTimeout(giveUpTimer);
    giveUpTimer = window.setTimeout(() => show('Graphics device lost',
      'The GPU did not come back. Please restart Saltwake. If this keeps happening, update your graphics driver or lower the quality setting.'), 6000);
  }, false);
  canvas.addEventListener('webglcontextrestored', () => {
    console.info('[env] WebGL context restored');
    clearTimeout(giveUpTimer);
    onRestored();
    overlay?.remove(); overlay = null;
  }, false);
}

// perf6: presets live in perfQuality.ts (every knob: shadows, ocean, wakes, post, vegetation, characters)

/**
 * The game's one art-directed lighting state (GDD §2: late-afternoon golden key). Sun ≈ 12.5° above the horizon (raised from 9.5°: the lower sun threw 100 m shadow slabs across the beaches),
 * azimuth ≈ 230° (toward -x/-z), so long warm shadows and a sun-glitter path on the sea. Everything (sky, fog, water,
 * fill lights, grade) is tuned for this; ?tod= still overrides it for debugging.
 */
export const GOLDEN_TOD = 0.718;

function sunFromTod(tod: number, out: THREE.Vector3) {
  const dayT = (tod - 0.25) / 0.5; // 0 sunrise .. 1 sunset
  const elev = THREE.MathUtils.degToRad(62) * Math.sin(Math.PI * dayT);
  const az = THREE.MathUtils.degToRad(40 + 200 * dayT);
  return out.setFromSphericalCoords(1, Math.PI / 2 - elev, az).normalize();
}

export function createEnvironment(renderer: THREE.WebGLRenderer, scene: THREE.Scene): Environment {
  const params = new URLSearchParams(location.search);
  let quality: Quality = QUALITIES.find((q) => q === params.get('quality')) ?? 'medium';
  setCurrentQuality(quality); // perf6
  let tod = params.has('tod') ? THREE.MathUtils.clamp(Number(params.get('tod')), 0, 1) : GOLDEN_TOD;
  const preset = () => PRESETS[quality];

  renderer.toneMapping = THREE.NoToneMapping; // tone mapping happens in post
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; // perf6: PCFSoft was removed in r18x (three fell back to PCF with a warning)

  // --- atmosphere / sky ---
  const atmo = createAtmosphereUniforms();
  const sunDir = new THREE.Vector3();
  const sky = createSkyMesh(atmo); scene.add(sky);
  scene.background = null;

  // sky-only scene for reflection cube + PMREM environment lighting
  const skyScene = new THREE.Scene(); const skyForCube = createSkyMesh(atmo); skyScene.add(skyForCube);
  const cubeRT = new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const cubeCam = new THREE.CubeCamera(0.1, 10, cubeRT);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT: THREE.WebGLRenderTarget | null = null;
  const lastEnvSun = new THREE.Vector3();

  // --- lights ---
  const sun = new THREE.DirectionalLight(0xffffff, 3);
  sun.castShadow = true; scene.add(sun); scene.add(sun.target);
  sun.shadow.camera.layers.enable(1); // perf6: layer 1 = shadow-only proxies (near vegetation casters)
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.04; sun.shadow.radius = 2.5;
  // sky/ground fill: keeps shade (jungle floor, cliff faces away from the sun) readable instead of near-black
  const hemi = new THREE.HemisphereLight(0xbcd6ea, 0x4a3f2a, 0.9); scene.add(hemi);

  // --- water ---
  const depth = bakeWaterDepth(1024, 2600);
  setWeatherGround(depth.texture, depth.origin, depth.size);
  const wakes = createWakeSystem(preset().wakeRes, preset().wakeSize);
  const ocean = createOcean({
    atmosphere: atmo, depth, wakes,
    rippleNormal: makeRippleNormalTexture(renderer), foam: makeFoamTexture(renderer), envMap: cubeRT.texture,
  }, preset().ocean);
  scene.add(ocean.mesh); scene.add(wakes.spray);
  ocean.setShadowLight(sun);
  ocean.mesh.onBeforeRender = () => perf.begin('ocean'); ocean.mesh.onAfterRender = () => perf.end('ocean'); // perf6

  let currentCam: THREE.Camera | null = null;
  const post = createPostFx(renderer, scene, new THREE.PerspectiveCamera(), atmo, PRESETS[quality]);

  // cave4: underground light (setCave)
  let caveK = 0; const caveBase = { sun: 0, hemi: 0, env: 0.9 };
  function applyTimeOfDay() {
    sunFromTod(tod, sunDir);
    setAtmosphereForSun(atmo, sunDir);
    sun.color.copy(atmo.uSunColor.value).multiplyScalar(1 / Math.max(1e-3, Math.max(atmo.uSunColor.value.r, atmo.uSunColor.value.g, atmo.uSunColor.value.b)));
    const day = 1 - atmo.uNight.value;
    sun.intensity = 3.4 * day * THREE.MathUtils.smoothstep(sunDir.y, -0.02, 0.1) + 0.0;
    // sky fill: zenith/horizon mix, normalised so the fill brightness doesn't swing with the sky palette
    hemi.color.copy(atmo.uSkyZenith.value).lerp(atmo.uSkyHorizon.value, 0.45);
    hemi.color.multiplyScalar(0.95 / Math.max(1e-3, Math.max(hemi.color.r, hemi.color.g, hemi.color.b)));
    // warm ground bounce (sunlit sand / foliage), the main thing lifting jungle shade
    hemi.groundColor.setRGB(0.48, 0.38, 0.24).multiplyScalar(0.35 + 0.65 * day);
    // stronger sky/bounce fill (STYLE.md §1): sun-shadowed courtyards and jungle floor stay readable, not near-black
    hemi.intensity = 0.5 + 1.6 * day;
    caveBase.sun = sun.intensity; caveBase.hemi = hemi.intensity; applyCave(); // cave4
    // reflection cube + PMREM: only rebuilt when the sun moved noticeably (setTimeOfDay may be called every frame)
    if (envRT && lastEnvSun.angleTo(sunDir) < 0.008) return;
    lastEnvSun.copy(sunDir);
    cubeCam.update(renderer, skyScene);
    if (envRT) envRT.dispose();
    envRT = pmrem.fromCubemap(cubeRT.texture);
    scene.environment = envRT.texture;
    scene.environmentIntensity = caveBase.env = 0.6 + 0.3 * day; // cave4
    applyCave();
  }
  function applyCave() {
    sun.intensity = caveBase.sun * (1 - 0.6 * caveK);
    hemi.intensity = caveBase.hemi * (1 - 0.8 * caveK);
    scene.environmentIntensity = caveBase.env * (1 - 0.85 * caveK);
    const U = post.atmosphere.uniforms;
    U.get('uExposure')!.value = 0.92 * (1 + 0.8 * caveK);
    U.get('uFogDensity')!.value = 0.0003 * (1 - caveK);
    // deep underground the sun only reaches the rock through baked visibility: stop re-rendering the sun's shadow map
    // (it is most of the frame's triangles there); it resumes, and refreshes, on the way out
    const freeze = caveK > 0.85;
    if (freeze !== !renderer.shadowMap.autoUpdate) { renderer.shadowMap.autoUpdate = !freeze; renderer.shadowMap.needsUpdate = true; }
  }

  function applyQuality() {
    const p = preset();
    if (sun.shadow.mapSize.x !== p.shadowMap) {
      sun.shadow.mapSize.set(p.shadowMap, p.shadowMap);
      sun.shadow.map?.dispose(); sun.shadow.map = null;
    }
    const sc = sun.shadow.camera;
    sc.left = -p.shadowExtent; sc.right = p.shadowExtent; sc.top = p.shadowExtent; sc.bottom = -p.shadowExtent;
    sc.near = 1; sc.far = 900; sc.updateProjectionMatrix();
    ocean.setQuality(p.ocean);
    wakes.setResolution(p.wakeRes, p.wakeSize);
    post.setQuality(p);
    setCurrentQuality(quality); // perf6
  }

  applyTimeOfDay();
  applyQuality();

  // --- shadow frustum follows the view, snapped to shadow texels to avoid shimmering ---
  const fwd = new THREE.Vector3(), ctr = new THREE.Vector3(), R = new THREE.Vector3(), U = new THREE.Vector3(), Fd = new THREE.Vector3();
  function updateShadowFrustum(camera: THREE.Camera) {
    const p = preset();
    camera.getWorldDirection(fwd);
    const fl = Math.hypot(fwd.x, fwd.z) || 1;
    const lift = THREE.MathUtils.clamp(camera.position.y, 0, 200);
    ctr.set(camera.position.x + (fwd.x / fl) * p.shadowExtent * 0.55, Math.max(0, lift * 0.3), camera.position.z + (fwd.z / fl) * p.shadowExtent * 0.55);
    Fd.copy(sunDir).negate(); R.crossVectors(Fd, THREE.Object3D.DEFAULT_UP).normalize(); U.crossVectors(R, Fd).normalize();
    const texel = (2 * p.shadowExtent) / p.shadowMap;
    const cr = Math.round(ctr.dot(R) / texel) * texel, cu = Math.round(ctr.dot(U) / texel) * texel, cf = ctr.dot(Fd);
    ctr.copy(R).multiplyScalar(cr).addScaledVector(U, cu).addScaledVector(Fd, cf);
    sun.target.position.copy(ctr);
    sun.position.copy(ctr).addScaledVector(sunDir, 450);
    sun.target.updateMatrixWorld();
  }

  // --- wake demo: a fake boat circling ---
  const wakeDemo = params.get('wakedemo') === '1';
  let demoHull: THREE.Mesh | null = null;
  const demo = { cx: Number(params.get('wdx') ?? 300), cz: Number(params.get('wdz') ?? 60), r: 50, speed: 9, width: 3.2 };
  let demoPrewarmed = false;
  if (wakeDemo) {
    const g = new THREE.BoxGeometry(3.0, 1.2, 8); g.translate(0, 0.2, 0);
    demoHull = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x6b4a33, roughness: 0.8 }));
    demoHull.castShadow = true; scene.add(demoHull);
  }
  function demoBoat(t: number) {
    const a = (t * demo.speed) / demo.r;
    const x = demo.cx + Math.cos(a) * demo.r, z = demo.cz + Math.sin(a) * demo.r;
    const dx = -Math.sin(a), dz = Math.cos(a);
    return { x, z, dx, dz };
  }

  let underwater = false;
  let held = false; let holds = 0; // perf6
  let lastT = 0;
  let contextLost = false;
  installContextLossHandling(renderer, () => { contextLost = true; }, () => {
    contextLost = false;
    // GPU-only content is gone (three re-creates the GL objects lazily; the old ones died with the context, so no
    // dispose() here): re-render the sky reflection cube + PMREM and re-apply sizes. Wake history restarts empty.
    envRT = null;
    applyTimeOfDay();
    const size = renderer.getSize(new THREE.Vector2());
    post.resize(size.x, size.y);
  });

  // Boats are registered during the game update, before env.update() knows this frame's wave time: queue them, then
  // find the stern's water particle (re-displace the bow, step back one hull length, invert the displacement there).
  type PendingWake = { x: number; z: number; dx: number; dz: number; speed: number; width: number; length: number };
  const pending: PendingWake[] = [];
  const gd: [number, number, number] = [0, 0, 0];
  function flushWakes(t: number) {
    for (const w of pending) {
      const l = Math.hypot(w.dx, w.dz) || 1; const dx = w.dx / l, dz = w.dz / l;
      gerstner(w.x, w.z, t, gd);
      const swx = w.x + gd[0] - dx * w.length, swz = w.z + gd[2] - dz * w.length;
      let sx = swx, sz = swz;
      for (let i = 0; i < 3; i++) { gerstner(sx, sz, t, gd); sx = swx - gd[0]; sz = swz - gd[2]; }
      gerstner(w.x, w.z, t, gd);
      wakes.add(w.x, w.z, dx, dz, w.speed, w.width, w.length, sx, sz, gd[1]);
    }
    pending.length = 0;
  }

  const env: Environment = {
    sunDir, sun,
    get quality() { return quality; },
    get timeOfDay() { return tod; },
    get underwater() { return underwater; },
    get contextLost() { return contextLost; },
    update(dt, t, camera) {
      if (contextLost) return;
      // main.ts clamps dt; for wake trails use the real elapsed time so low frame rates don't leave gaps
      const realDt = lastT > 0 ? THREE.MathUtils.clamp(t - lastT, 0, 0.5) : dt;
      lastT = t;
      atmo.uSkyTime.value = t;
      if (wakeDemo && demoHull) {
        if (!demoPrewarmed) {
          demoPrewarmed = true;
          const steps = 360; const h = 1 / 30;
          for (let i = steps; i > 0; i--) {
            const b = demoBoat(t - i * h);
            wakes.add(b.x + b.dx * 4, b.z + b.dz * 4, b.dx, b.dz, demo.speed, demo.width, 8, b.x - b.dx * 4, b.z - b.dz * 4); wakes.update(h, renderer, camera); wakes.endFrame();
          }
        }
        const b = demoBoat(t);
        const y = waveHeight(b.x, b.z, t);
        demoHull.position.set(b.x, y, b.z); demoHull.rotation.set(0, Math.atan2(b.dx, b.dz), 0);
        env.addWake(b.x + b.dx * 4, b.z + b.dz * 4, b.dx, b.dz, demo.speed, demo.width, 8);
      }
      flushWakes(t);
      perf.begin('wakes'); wakes.update(realDt, renderer, camera); perf.end('wakes'); // perf6
      ocean.update(t, camera);
      updateShadowFrustum(camera);
      underwater = camera.position.y < waveHeight(camera.position.x, camera.position.z, t) + 0.05;
    },
    holdRender(p) { holds++; held = true; const done = () => { held = --holds > 0; }; p.then(done, done); }, // perf6: nested holds
    render(camera) {
      if (contextLost || held) { wakes.endFrame(); return; }
      if (camera !== currentCam) { post.setCamera(camera); currentCam = camera; }
      camera.updateMatrixWorld();
      post.update(camera, lastT, underwater);
      post.render(1 / 60);
      wakes.endFrame();
    },
    resize(w, h) { post.resize(w, h); },
    addWake(x, z, dirX, dirZ, speed, width, length) {
      if (pending.length < 16) pending.push({ x, z, dx: dirX, dz: dirZ, speed, width, length: length ?? width * 3.9 });
    },
    setQuality(q) { if (q !== quality) { quality = q; applyQuality(); } },
    setAntialias(mode) { post.setAntialias(mode); }, // perf6
    setTimeOfDay(v) { tod = THREE.MathUtils.clamp(v, 0, 1); applyTimeOfDay(); },
    setCave(k) { // cave4
      k = THREE.MathUtils.clamp(k, 0, 1); if (Math.abs(k - caveK) < 0.002) return;
      caveK = k; applyCave();
    },
  };
  return env;
}
