/**
 * OWNER: perf6. Glue between main.ts' frame loop and the perf systems:
 *  - frame timing + the ?perf=1 / F3 overlay + the ?bench=1 run (perf.ts, perfOverlay.ts, perfBench.ts)
 *  - graphics settings: Auto / preset quality, pixel-ratio cap, dynamic resolution, preset drops, frame cap, AA
 *    (perfQuality.ts)
 *  - scene culling / far LODs (perfCull.ts)
 * main.ts calls `skipFrame` / `frameStart` / `beforeEnv` / `frameEnd` once per animation frame and
 * `applyGraphics(settings)` when settings change.
 */
import * as THREE from 'three';
import { perf } from './perf';
import { PerfOverlay } from './perfOverlay';
import { Bench } from './perfBench';
import { SkinnedCuller, StaticLod } from './perfCull';
import { warmShaders, warmGame } from './perfWarmup';
import { AdaptiveQuality, PRESETS, QUALITIES, autoInfo, autoPreset, detectGpu, loadAuto, saveAuto, onQualityChange, currentSpec, type GpuInfo, type Quality } from './perfQuality';
import type { Environment } from './environment';
import type { WorldVisuals } from './worldVisuals';
import type { Game } from '../game/game';
import type { Settings } from '../ui/settings';
import { getOfflineServer } from '../net/offline';
import { ISLANDS } from '@shared/world';
import { telemetry, setAreaResolver } from '../telemetry';

const q = new URLSearchParams(location.search);
export const BENCH = q.get('bench') === '1';
/** &hide=vegetation,pois,...: hide scene objects by name (cost breakdown experiments). */
const HIDE = (q.get('hide') ?? '').split(',').filter(Boolean);
/** ?quality= pins a preset (tests, screenshots): no auto picks, no dynamic resolution. */
const PINNED = QUALITIES.find((x) => x === q.get('quality')) ?? null;
/**
 * Automation (headless screenshots, autotests): Auto means the old default (medium) and nothing adapts, so every
 * worker's screenshots keep one look whatever SwiftShader's frame rate. `?autoq=1` opts back in (testing Auto).
 */
const AUTOMATED = !!navigator.webdriver && q.get('autoq') !== '1';
/** Playtest telemetry only for real play sessions (not automation, autotests, benches). */
const TELEMETRY = q.get('telemetry') === '1' || (!BENCH && !q.has('autotest') && !q.has('lab') && !navigator.webdriver && q.get('telemetry') !== '0');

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
}

export class PerfHost {
  readonly overlay: PerfOverlay;
  readonly bench: Bench | null = null;
  readonly gpu: GpuInfo;
  readonly adaptive: AdaptiveQuality;
  private skinned: SkinnedCuller;
  private lod: StaticLod;
  private areaName = 'menu';
  private settings: Settings | null = null;
  private autoQ: Quality;
  private nextFrame = 0;
  private lastSetting = '';
  private lastGame: Game | null = null;

  constructor(private o: PerfHostOpts) {
    perf.attach(o.renderer);
    this.gpu = detectGpu(o.renderer);
    this.autoQ = AUTOMATED ? 'medium' : autoPreset(this.gpu, innerWidth * innerHeight * devicePixelRatio * devicePixelRatio);
    Object.assign(autoInfo, { preset: this.autoQ, gpu: this.gpu.renderer.replace(/^ANGLE \((.*)\)$/, '$1'), kind: this.gpu.kind });
    console.info(`[quality] GPU "${this.gpu.renderer}" (${this.gpu.kind}, tier ${this.gpu.tier}) → auto preset ${this.autoQ}${this.gpu.timerQuery ? ', GPU timer available' : ''}`);
    if (BENCH || q.has('perf')) Object.assign(window, { __perfScene: o.scene, __perfCam: o.camera, __perfRenderer: o.renderer });
    this.overlay = new PerfOverlay(o.renderer, {
      preset: () => `${o.env.quality}${this.settings?.quality === 'auto' && !PINNED ? ' (auto)' : ''}`, scale: () => this.adaptive.scale,
      gpuName: () => this.gpu.renderer.replace(/^ANGLE \(|\)$/g, ''), area: () => this.areaName,
    });
    if (q.get('perf') === '1' || q.get('perf') === 'sync') this.overlay.show(true);
    if (TELEMETRY) {
      setAreaResolver((x, z) => areaAt(x, z, 0));
      telemetry.start({ gpu: this.gpu.renderer, gpuKind: this.gpu.kind, gpuTier: this.gpu.tier, autoPreset: this.autoQ, timerQuery: this.gpu.timerQuery });
      o.renderer.domElement.addEventListener('webglcontextlost', () => telemetry.warn('contextlost', 'WebGL context lost'));
    }

    const spec = currentSpec();
    this.skinned = new SkinnedCuller(o.scene, { charRange: spec.charRange, lodBias: spec.lodBias });
    this.lod = new StaticLod({ charRange: spec.charRange, lodBias: spec.lodBias });
    onQualityChange((_q, p) => { this.skinned.settings.charRange = p.charRange; this.lod.settings.lodBias = p.lodBias; });
    void o.world.ready.then(() => {
      for (const n of ['pois', 'cave']) { const g = o.scene.getObjectByName(n); if (g) this.lod.add(g); }
    });

    this.adaptive = new AdaptiveQuality({
      targetFps: () => (this.settings?.fpsCap === 120 ? 120 : 60),
      dynamic: () => !PINNED && !AUTOMATED && !!this.settings?.dynamicRes,
      autoDrop: () => !PINNED && !AUTOMATED && this.settings?.quality === 'auto',
      onScale: (sc) => { this.applyPixelRatio(); if (TELEMETRY) telemetry.quality({ scale: sc, preset: o.env.quality, why: 'dynamic' }); },
      onDrop: () => {
        const i = QUALITIES.indexOf(o.env.quality); if (i <= 0) return false;
        this.autoQ = QUALITIES[i - 1]; autoInfo.preset = this.autoQ;
        const st = loadAuto(this.gpu.renderer); saveAuto({ gpu: this.gpu.renderer, preset: this.autoQ, drops: (st?.drops ?? 0) + 1 });
        o.env.setQuality(this.autoQ); this.applyPixelRatio();
        if (TELEMETRY) telemetry.quality({ preset: this.autoQ, why: 'auto_drop', area: this.areaName });
        return true;
      },
    });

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
        info: () => ({ preset: o.env.quality, scale: this.adaptive.scale, gpu: this.gpu.renderer, size: [innerWidth, innerHeight], dpr: o.renderer.getPixelRatio() }),
      });
    }
    addEventListener('resize', () => this.adaptive.pause(2));
    document.addEventListener('visibilitychange', () => this.adaptive.pause(3));
  }

  get area(): string { return this.areaName; }
  /** The preset Auto resolves to right now (detected, minus any drops). */
  get autoQuality(): Quality { return this.autoQ; }

  /** Apply the graphics part of the settings (quality / Auto, AA, pixel ratio). */
  applyGraphics(s: Settings): void {
    const prevQ = this.o.env.quality;
    this.settings = s;
    if (!PINNED) {
      const want = s.quality === 'auto' ? this.autoQ : s.quality;
      if (this.o.env.quality !== want) this.o.env.setQuality(want);
    }
    this.o.env.setAntialias(s.aa);
    if (this.o.env.quality !== prevQ) this.adaptive.pause(4);
    if (TELEMETRY && (this.o.env.quality !== prevQ || s.quality !== this.lastSetting)) telemetry.quality({ preset: this.o.env.quality, setting: s.quality, fpsCap: s.fpsCap, dynamicRes: s.dynamicRes, aa: s.aa, resScale: s.resScale, why: 'settings' });
    this.lastSetting = s.quality;
    if (!s.dynamicRes && this.adaptive.scale !== 1) this.adaptive.setScale(1);
    this.applyPixelRatio();
  }

  /** Pixel ratio = min(devicePixelRatio, preset cap) × resolution-scale setting × dynamic scale. */
  applyPixelRatio(): void {
    const r = this.o.renderer; const s = this.settings;
    const cap = PRESETS[this.o.env.quality].dprCap;
    const pr = Math.min(devicePixelRatio, cap) * (s?.resScale ?? 1) * (s?.dynamicRes && !PINNED && !AUTOMATED ? this.adaptive.scale : 1);
    if (Math.abs(r.getPixelRatio() - pr) > 1e-3) {
      r.setPixelRatio(pr); r.setSize(innerWidth, innerHeight); this.o.env.resize(innerWidth, innerHeight);
    }
  }

  /** Loading screen: world build time to expect (this machine's last boot, else a guess from the core count). */
  expectedWorldMs(): number {
    try { const v = Number(localStorage.getItem('saltwake.bootWorldMs')); if (v > 500) return v * 1.05; } catch { /* ignore */ }
    return (navigator.hardwareConcurrency || 4) >= 8 ? 6000 : 12000;
  }

  /** Loading screen, after the world and critical assets: far LODs, then the shader warm-up. */
  async prepare(onProgress: (f: number) => void): Promise<void> {
    await this.lod.idle; onProgress(0.25);
    await warmShaders(this.o.renderer, this.o.scene, this.o.camera, (f) => onProgress(0.25 + 0.75 * f));
  }

  bootDone(t: { worldMs: number; assetsMs: number; shadersMs: number }): void {
    try { localStorage.setItem('saltwake.bootWorldMs', String(Math.round(t.worldMs))); } catch { /* ignore */ }
    const r = { worldMs: Math.round(t.worldMs), assetsMs: Math.round(t.assetsMs), shadersMs: Math.round(t.shadersMs), toMenuMs: Math.round(performance.now()), programs: this.o.renderer.info.programs?.length ?? 0, lodTrisMeshes: this.lod.entryCount, chunked: this.lod.chunked };
    console.info('[perf] boot ' + JSON.stringify(r));
    if (TELEMETRY) telemetry.log('boot', r);
  }

  /** Start the bench once the game has its first snapshot and the world is built. */
  startBench(): void { this.bench?.start(); }

  /** Frame cap (60 / 120): true = skip this animation frame entirely. */
  skipFrame(now: number): boolean {
    const cap = this.settings?.fpsCap ?? 0;
    if (!cap || BENCH) return false;
    const iv = 1000 / cap;
    if (now < this.nextFrame - 2) return true;
    this.nextFrame = Math.max(this.nextFrame + iv, now - iv);
    return false;
  }

  frameStart(now: number): void { perf.frameStart(now); }

  /** After the game update, before env.update: the bench drives the camera; culling for this frame's camera. */
  beforeEnv(dt: number): void {
    this.bench?.update(dt, this.o.camera);
    if (HIDE.length) for (const n of HIDE) {
      if (n === 'shadows') { this.o.renderer.shadowMap.enabled = false; continue; }
      const ob = this.o.scene.getObjectByName(n); if (ob) ob.visible = false;
    }
    this.skinned.update(dt, this.o.camera);
    this.lod.update(dt, this.o.camera);
  }

  frameEnd(dt: number): void {
    perf.frameEnd();
    const c = this.o.camera.position;
    const g = this.o.game();
    this.areaName = g ? areaAt(c.x, c.z, this.o.world.caveFactor) : 'menu';
    this.adaptive.active = !!g && !BENCH;
    this.adaptive.frame(dt);
    this.overlay.update(dt);
    if (g !== this.lastGame) { // a match started: compile its avatars / weapons / fx pools once they're in
      this.lastGame = g;
      if (g) setTimeout(() => { if (this.o.game() === g) void warmGame(this.o.renderer, this.o.scene, this.o.camera); }, 2500);
    }
    if (TELEMETRY) {
      telemetry.watch(g, g ? g.net.transport.kind : '');
      telemetry.frame(perf.lastInterval, this.areaName, dt);
    }
  }
}
