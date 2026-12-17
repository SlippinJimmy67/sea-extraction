/**
 * OWNER: perf6. Glue between main.ts' frame loop and the perf tooling: frame timing, the ?perf=1 / F3 overlay, the
 * ?bench=1 run, auto quality (perfQuality.ts) and playtest telemetry samples. main.ts calls frameStart / beforeEnv /
 * frameEnd once per frame.
 */
import * as THREE from 'three';
import { perf } from './perf';
import { PerfOverlay } from './perfOverlay';
import { Bench } from './perfBench';
import type { Environment } from './environment';
import type { WorldVisuals } from './worldVisuals';
import type { Game } from '../game/game';
import { getOfflineServer } from '../net/offline';
import { ISLANDS } from '@shared/world';

const q = new URLSearchParams(location.search);
export const BENCH = q.get('bench') === '1';
/** &hide=vegetation,pois,...: hide scene objects by name (cost breakdown experiments). */
const HIDE = (q.get('hide') ?? '').split(',').filter(Boolean);

/** Coarse area name for a world position (telemetry, overlay). */
export function areaAt(x: number, z: number, caveK: number): string {
  if (caveK > 0.5) return 'cave';
  let best = 'open_sea'; let bd = Infinity;
  for (const isl of ISLANDS) {
    const r = isl.kind === 'rig' ? 90 : isl.radius * Math.max(1, isl.stretch) * 1.15 + 40;
    const d = Math.hypot(isl.x - x, isl.z - z);
    if (d < r && d < bd) { bd = d; best = isl.kind === 'homestead' ? 'homestead' : isl.id; }
  }
  return best;
}

export interface PerfHostOpts {
  renderer: THREE.WebGLRenderer; scene: THREE.Scene; env: Environment; world: WorldVisuals; camera: THREE.PerspectiveCamera;
  game: () => Game | null;
  /** Quality / render scale readouts for the overlay and the bench report. */
  preset: () => string; scale: () => number; gpuName: () => string;
}

export class PerfHost {
  readonly overlay: PerfOverlay;
  readonly bench: Bench | null = null;
  private areaName = 'menu';
  constructor(private o: PerfHostOpts) {
    perf.attach(o.renderer);
    this.overlay = new PerfOverlay(o.renderer, { preset: o.preset, scale: o.scale, gpuName: o.gpuName, area: () => this.areaName });
    if (q.get('perf') === '1' || q.get('perf') === 'sync') this.overlay.show(true);
    if (BENCH) {
      this.bench = new Bench({
        myPos: () => { const g = o.game(); return g && g.myPos.lengthSq() > 0 ? g.myPos : null; },
        gatherPatrols: (x, z, n) => {
          const srv = getOfflineServer(); const pats = srv.pirates?.patrols ?? [];
          let k = 0;
          for (const pb of pats) {
            if (k >= n) break;
            const b = srv.world.boats.get(pb.boatId); if (!b) continue;
            const a = (k / n) * Math.PI * 2 + 0.4; b.x = x + Math.cos(a) * (70 + k * 20); b.z = z + Math.sin(a) * (70 + k * 20); b.vx = b.vz = 0;
            k++;
          }
          console.info(`[bench] pulled ${k} patrol boats alongside`);
          return k;
        },
        info: () => ({ preset: o.preset(), scale: o.scale(), gpu: o.gpuName(), size: [innerWidth, innerHeight], dpr: o.renderer.getPixelRatio() }),
      });
    }
  }

  get area(): string { return this.areaName; }

  /** Start the bench once the game has its first snapshot and the world is built. */
  startBench(): void { this.bench?.start(); }

  frameStart(now: number): void { perf.frameStart(now); }

  /** After the game update, before env.update: the bench drives the camera. */
  beforeEnv(dt: number): void {
    this.bench?.update(dt, this.o.camera);
    if (HIDE.length) for (const n of HIDE) { const ob = this.o.scene.getObjectByName(n); if (ob) ob.visible = false; }
  }

  frameEnd(dt: number): void {
    perf.frameEnd();
    const c = this.o.camera.position;
    this.areaName = this.o.game() ? areaAt(c.x, c.z, this.o.world.caveFactor) : 'menu';
    this.overlay.update(dt);
  }
}
