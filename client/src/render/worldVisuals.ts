/**
 * OWNER: terrain/vegetation worker.
 * Builds island terrain meshes, materials, vegetation, rocks. Heavy generation (height cache, scatter,
 * terrain tile data) runs in a Web Worker; `ready` resolves when everything is in the scene.
 */
import * as THREE from 'three';
import { createTerrain } from './terrain';
import { createVegetation, type VegetationSystem } from './vegetation';
import { buildAllTiles } from './terrainData';
import { createPois } from './pois';
import { createCave } from './cave'; // cave4
import { applyWeathering } from './weathering';
import { getColliders, setScatter, type Collider, type ScatterItem } from '@shared/scatter';
import { importHeightCache, warmHeightCache, ISLANDS } from '@shared/world';
import type { WorldJob, HeightsResult, BuildResult } from './worldWorker';

export interface WorldVisuals {
  update(dt: number, camera: THREE.Camera): void;
  /** Solid collider cylinders (tree trunks, boulders) — same list the server uses. Filled once `ready` resolves. */
  colliders: Collider[];
  /** cave4: 0 = outdoors .. 1 = deep in the Hollow's caves (for the environment's light / exposure). */
  readonly caveFactor: number;
  /** cave4: the cave's own draw calls / triangles / active point lights. */
  caveStats(): { draws: number; tris: number; lights: number };
  /** Resolves when terrain + vegetation are built (worker finished). */
  ready: Promise<void>;
}

const STATS = typeof location !== 'undefined' && new URLSearchParams(location.search).has('worldStats');
let statT = 0;
/** Draw calls / triangles submitted by terrain + vegetation (approximate, ignores frustum culling). */
export function worldStats(scene: THREE.Scene): { draws: number; tris: number; instances: number; terrain: number; vegetation: number; pois: number } {
  let draws = 0, tris = 0, instances = 0; const by = { terrain: 0, vegetation: 0, pois: 0 };
  scene.traverseVisible((o) => {
    const m = o as THREE.Mesh; if (!m.isMesh) return;
    if (!(m.name === 'terrainTile' || (o.parent && (o.parent.name === 'vegetation' || o.parent.name === 'pois')))) return;
    const g = m.geometry; const t = (g.index ? g.index.count : g.attributes.position.count) / 3;
    const im = o as THREE.InstancedMesh; const n = im.isInstancedMesh ? im.count : 1;
    draws++; tris += t * n; instances += im.isInstancedMesh ? n : 0;
    by[m.name === 'terrainTile' ? 'terrain' : (o.parent!.name as 'vegetation' | 'pois')]++;
  });
  return { draws, tris: Math.round(tris), instances, ...by };
}

export function createWorldVisuals(scene: THREE.Scene, renderer?: THREE.WebGLRenderer): WorldVisuals {
  const t0 = performance.now();
  const terrain = createTerrain(renderer);
  scene.add(terrain.group);
  let veg: VegetationSystem | null = null;
  const pois = createPois(); scene.add(pois.group);
  const cave = createCave(); scene.add(cave.group); // cave4
  let boatScan = 0; const weathered = new WeakSet<THREE.Object3D>();
  const out: WorldVisuals = {
    colliders: [],
    ready: Promise.resolve(),
    get caveFactor() { return cave.caveFactor; }, // cave4
    caveStats: () => cave.stats(), // cave4
    update(dt, camera) {
      terrain.update(camera); pois.update(dt, camera); cave.update(dt, camera); // cave4
      // cave4: deep underground (> 45 m from any opening) no plant can be seen: skip the vegetation pass entirely
      if (veg) { veg.group.visible = !cave.deep; if (veg.group.visible) veg.update(dt, camera); }
      // boats join the shared weathering (waterline grime, streaks, chipped paint): docs/STYLE.md §5
      boatScan -= dt;
      if (boatScan <= 0) {
        boatScan = 1.5;
        for (const o of scene.children) {
          if (o.name === 'pois' || o.name === 'vegetation' || o.name === 'ocean' || o.name === 'cave') continue;
          o.traverse((b) => {
            if (!/^boat_/.test(b.name) || weathered.has(b)) return;
            weathered.add(b);
            b.traverse((m) => { const mesh = m as THREE.Mesh; if (!mesh.isMesh) return; for (const mt of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (!/glass|glow|lamp/i.test(mt.name)) applyWeathering(mt, { moss: 0.2, streaks: 1.2, grime: 0.8 }); });
          });
        }
      }
      if (STATS && veg && performance.now() - statT > 1500) { statT = performance.now(); console.info('[world stats]', JSON.stringify(worldStats(scene)), 'cave', JSON.stringify(cave.stats())); }
    },
  };
  const finish = (tiles: Parameters<typeof terrain.addTiles>[0]) => {
    const f0 = performance.now();
    terrain.addTiles(tiles);
    const f1 = performance.now();
    veg = createVegetation(); scene.add(veg.group);
    console.info(`[world] main thread: terrain meshes ${(f1 - f0).toFixed(0)} ms, vegetation ${(performance.now() - f1).toFixed(0)} ms`);
    out.colliders = getColliders();
    console.info(`[world] terrain + vegetation ready in ${(performance.now() - t0).toFixed(0)} ms`);
  };
  const built = (async () => {
    const parts = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
    let workers: Worker[] = [];
    try {
      for (let i = 0; i < parts; i++) workers.push(new Worker(new URL('./worldWorker.ts', import.meta.url), { type: 'module' }));
    } catch { workers.forEach((w) => w.terminate()); workers = []; }
    const run = <T>(w: Worker, job: WorldJob) => new Promise<T>((res, rej) => {
      w.onmessage = (ev: MessageEvent<T>) => res(ev.data);
      w.onerror = (e) => rej(new Error(e.message));
      w.postMessage(job);
    });
    try {
      if (!workers.length) throw new Error('no workers');
      const hs = await Promise.all(workers.map((w, part) => run<HeightsResult>(w, { phase: 'heights', part, parts })));
      const snaps = hs.map((h) => h.heights);
      for (const s of snaps) importHeightCache(s);
      const bs = await Promise.all(workers.map((w, part) => run<BuildResult>(w, { phase: 'build', part, parts, heights: snaps })));
      const scatter: ScatterItem[] = [];
      for (const isl of ISLANDS) for (const b of bs) if (b.scatter[isl.id]) scatter.push(...b.scatter[isl.id]);
      setScatter(scatter);
      finish(bs.flatMap((b) => b.tiles));
      console.info(`[world] workers x${parts}: heights ${Math.max(...hs.map((h) => h.ms)).toFixed(0)} ms, build ${Math.max(...bs.map((b) => b.ms)).toFixed(0)} ms`);
    } catch (e) {
      console.warn('[world] worker build failed, building on main thread:', (e as Error).message);
      warmHeightCache(); finish(buildAllTiles());
    } finally { workers.forEach((w) => w.terminate()); }
  })();
  out.ready = Promise.all([built, pois.ready.catch((e) => console.warn('[pois] build failed', e)), cave.ready.catch((e) => console.warn('[cave] build failed', e))]).then(() => {
    (window as unknown as { __worldReady?: boolean }).__worldReady = true;
    cave.enableSkyField(); // cave4: height cache is warm now
    console.info(`[world] ready (with locations) in ${(performance.now() - t0).toFixed(0)} ms`);
  });
  return out;
}
