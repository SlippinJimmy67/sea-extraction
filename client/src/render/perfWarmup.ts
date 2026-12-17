/**
 * OWNER: perf6. Shader warm-up, so the first look at water / the cave / gunfire doesn't hitch.
 *
 * three.js compiles a program the first time a material is drawn under a given light setup. The light setup changes
 * at runtime: the Hollow's cave group (with its pool of point lights) is only visible near the island, and the game
 * adds a muzzle-flash point light when a match starts; each change re-specialises every lit material. So during the
 * loading screen every material in the scene (hidden pools included: muzzle flashes, tracers, impact dust, cave
 * fx) is compiled for the four combinations {cave lights on / off} × {one extra point light / none}, into the same
 * kind of render target the scene pass uses (linear half-float output), with KHR_parallel_shader_compile where the
 * driver has it. The game's own objects (avatars, weapons, boats, fx pools) are compiled again right after it spawns.
 */
import * as THREE from 'three';

let rt: THREE.WebGLRenderTarget | null = null;

async function compileConfigs(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, configs: [boolean, boolean][], onStep?: (i: number, n: number) => void): Promise<number> {
  const cave = scene.getObjectByName('cave');
  const dummy = new THREE.PointLight(0xffffff, 0, 1); dummy.name = 'perf_warm_light';
  rt ??= new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
  const prevRT = renderer.getRenderTarget();
  const prevCave = cave?.visible ?? false;
  const t0 = performance.now();
  // compileAsync creates every program synchronously and only waits for the driver asynchronously: toggle the light
  // setup around each call (never across an await, so no rendered frame sees it), then wait for all of them
  const pending: Promise<unknown>[] = [];
  for (const [caveOn, extra] of configs) {
    if (cave) cave.visible = caveOn;
    if (extra) scene.add(dummy);
    renderer.setRenderTarget(rt); // linear output, as in the composer's scene pass
    try { pending.push(renderer.compileAsync(scene, camera).catch((e) => console.warn('[warm] compile failed', e))); } catch (e) { console.warn('[warm] compile failed', e); }
    if (extra) scene.remove(dummy);
  }
  if (cave) cave.visible = prevCave;
  renderer.setRenderTarget(prevRT);
  let i = 0;
  await Promise.all(pending.map((p) => p.then(() => onStep?.(++i, configs.length))));
  return performance.now() - t0;
}

/** Loading-screen warm-up (world built). */
export async function warmShaders(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, onProgress?: (f: number) => void): Promise<number> {
  const progs0 = renderer.info.programs?.length ?? 0;
  const ms = await compileConfigs(renderer, scene, camera, [[false, false], [true, false], [false, true], [true, true]], (i, n) => onProgress?.(i / n));
  console.info(`[warm] shaders: ${(renderer.info.programs?.length ?? 0) - progs0} programs in ${ms.toFixed(0)} ms`);
  return ms;
}

/** After the game spawned its avatars / fx pools: compile what is new (current light setup + cave variant). */
export async function warmGame(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): Promise<void> {
  const progs0 = renderer.info.programs?.length ?? 0;
  const cave = scene.getObjectByName('cave');
  const now = cave?.visible ?? false;
  const ms = await compileConfigs(renderer, scene, camera, [[now, false], [!now, false]]);
  console.info(`[warm] game: ${(renderer.info.programs?.length ?? 0) - progs0} programs in ${ms.toFixed(0)} ms`);
}
