/**
 * OWNER: perf6. `?bench=1` scripted benchmark. main.ts starts an offline game (pirates on, you at the helm of a skiff
 * at sea with a patrol hunting you) with a detached camera; once the world is ready this flies a fixed path through
 * five areas and measures each:
 *   homestead (orbit of your base island) · open sea (your boat with three pirate patrols pulled alongside) ·
 *   Saltmarsh Village (street-level fly-through) · Rig 7 (orbit) · the Hollow's great cavern (cave hub).
 * Per area: fps, frame-interval p50/p95/p99/max, CPU frame-loop ms, draw calls, triangles, GPU ms per pass
 * (timer query, or readback fences in software GL / ?perf=sync), JS allocation rate and GC count.
 * Report: console (`[bench] {...}` lines), window.__bench (JSON), an on-screen table and, in the desktop app, a JSON
 * file in %APPDATA%/Saltwake/playtest/ (window.saltwake.writePlaytestFile).
 *
 * Params: &benchSec=6 (measured seconds per area), &benchWarm=2 (settle seconds before measuring), &benchMinFrames=30.
 * SwiftShader numbers are only relative: use them to compare before / after and to rank hot spots.
 */
import * as THREE from 'three';
import { ISLANDS, sampleTopHeight } from '@shared/world';
import { perf, PROBES, type Probe } from './perf';

interface Segment { name: string; cam: (t: number, cam: THREE.PerspectiveCamera) => void; setup?: () => void }
export interface BenchArea {
  name: string; frames: number; seconds: number; fps: number; p50: number; p95: number; p99: number; max: number;
  cpu50: number; cpu95: number; draws: number; tris: number; gpu: Record<Probe, number>; allocMBs: number; gcs: number;
}
export interface BenchHooks {
  /** Local player's render position (null before the first snapshot). */
  myPos: () => THREE.Vector3 | null;
  /** Pull up to n pirate patrol boats to within ~100 m of (x, z) (offline server only). */
  gatherPatrols: (x: number, z: number, n: number) => number;
  info: () => Record<string, unknown>;
}

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => { const v = Number(q.get(k)); return q.has(k) && Number.isFinite(v) ? v : d; };
const ground = (x: number, z: number) => Math.max(0, sampleTopHeight(x, z));
const look = new THREE.Vector3();

export class Bench {
  private segs: Segment[];
  private i = -1; private t = 0; private phase: 'idle' | 'warm' | 'measure' | 'done' = 'idle';
  private frames = 0; private sumCalls = 0; private sumTris = 0; private gc0 = 0; private alloc: number[] = [];
  readonly results: BenchArea[] = [];
  private readonly warm = num('benchWarm', 2); private readonly sec = num('benchSec', 6); private readonly minFrames = num('benchMinFrames', 30);
  private t0 = 0;
  private home = new THREE.Vector3();
  private sea = new THREE.Vector3();

  constructor(private hooks: BenchHooks) {
    this.segs = [
      { name: 'homestead', setup: () => {
        const p = hooks.myPos() ?? new THREE.Vector3(830, 0, 344);
        let best = ISLANDS[0]; let bd = Infinity;
        for (const isl of ISLANDS) { if (isl.kind !== 'homestead') continue; const d = Math.hypot(isl.x - p.x, isl.z - p.z); if (d < bd) { bd = d; best = isl; } }
        this.home.set(best.x, ground(best.x, best.z), best.z);
      }, cam: (t, c) => {
        const a = 0.6 + t * 0.12; c.position.set(this.home.x + Math.cos(a) * 42, this.home.y + 13, this.home.z + Math.sin(a) * 42);
        c.lookAt(look.set(this.home.x, this.home.y + 2, this.home.z));
      } },
      { name: 'open_sea', setup: () => {
        const p = hooks.myPos() ?? new THREE.Vector3(800, 0, 300);
        this.sea.copy(p); hooks.gatherPatrols(p.x, p.z, 3);
      }, cam: (t, c) => {
        const p = hooks.myPos() ?? this.sea; this.sea.lerp(p, 0.05);
        const a = 2.2 + t * 0.1; c.position.set(this.sea.x + Math.cos(a) * 55, 16, this.sea.z + Math.sin(a) * 55);
        c.lookAt(look.set(this.sea.x, 1, this.sea.z));
      } },
      { name: 'village', cam: (t, c) => {
        // street-level fly-through along the village's long axis
        const k = Math.min(1, t / Math.max(1, this.sec + this.warm));
        const x = -350 + (-510 + 350) * k, z = -245 + (-355 + 245) * k;
        c.position.set(x, ground(x, z) + 3.2, z);
        c.lookAt(look.set(x - 16, ground(x - 16, z - 11) + 2.4, z - 11));
      } },
      { name: 'rig7', cam: (t, c) => {
        const a = -0.8 + t * 0.12; c.position.set(40 + Math.cos(a) * 70, 24, -560 + Math.sin(a) * 70);
        c.lookAt(look.set(40, 12, -560));
      } },
      { name: 'cave_hub', cam: (t, c) => {
        const a = 1.2 + t * 0.15; c.position.set(8 + Math.cos(a) * 24, 9, -6 + Math.sin(a) * 18);
        c.lookAt(look.set(8, 5, -6));
      } },
    ];
    const only = (q.get('benchOnly') ?? '').split(',').filter(Boolean);
    if (only.length) this.segs = this.segs.filter((sg) => only.includes(sg.name));
  }

  get running(): boolean { return this.phase === 'warm' || this.phase === 'measure'; }
  get done(): boolean { return this.phase === 'done'; }

  start(): void {
    perf.enable(q.get('perf') === 'sync');
    this.t0 = performance.now();
    console.info(`[bench] start: gpu timer ${perf.gpuTimer ? 'query' : 'readback fences'}, warm ${this.warm}s, measure ${this.sec}s / area`);
    this.next();
  }

  private next(): void {
    this.i++;
    if (this.i >= this.segs.length) { this.finish(); return; }
    this.segs[this.i].setup?.();
    this.phase = 'warm'; this.t = 0;
  }

  /** Per frame, before the environment update: drive the camera and the measurement windows. */
  update(dt: number, cam: THREE.PerspectiveCamera): void {
    if (!this.running) return;
    const s = this.segs[this.i];
    this.t += dt;
    s.cam(this.t, cam); cam.updateMatrixWorld();
    if (this.phase === 'warm') {
      if (this.t >= this.warm) {
        this.phase = 'measure'; this.frames = 0; this.sumCalls = 0; this.sumTris = 0; this.measureT = 0;
        perf.reset(); perf.resetAcc(); this.gc0 = perf.gcCount; this.alloc = [];
      }
      return;
    }
    // counts of the previous frame (renderer.info is per frame)
    this.frames++; this.sumCalls += perf.calls; this.sumTris += perf.tris; this.measureT += dt;
    if (perf.allocMBs) this.alloc.push(perf.allocMBs);
    if ((this.measureT >= this.sec && this.frames >= this.minFrames) || this.frames >= 5000) this.record(s.name);
  }
  private measureT = 0;

  private record(name: string): void {
    const st = perf.stats(this.frames);
    const gpu = {} as Record<Probe, number>;
    for (const p of PROBES) gpu[p] = +perf.gpuAvg(p).toFixed(3);
    gpu.scene = +Math.max(0, gpu.scene - gpu.shadow).toFixed(3); // the scene probe includes the shadow pass
    const r: BenchArea = {
      name, frames: st.frames, seconds: +this.measureT.toFixed(2), fps: +st.fps.toFixed(2), p50: +st.p50.toFixed(2), p95: +st.p95.toFixed(2), p99: +st.p99.toFixed(2), max: +st.max.toFixed(1),
      cpu50: +st.cpu50.toFixed(2), cpu95: +st.cpu95.toFixed(2), draws: Math.round(this.sumCalls / Math.max(1, this.frames)), tris: Math.round(this.sumTris / Math.max(1, this.frames)),
      gpu, allocMBs: +(this.alloc.reduce((a, b) => a + b, 0) / Math.max(1, this.alloc.length)).toFixed(2), gcs: perf.gcCount - this.gc0,
    };
    this.results.push(r);
    console.info('[bench] ' + JSON.stringify(r));
    this.next();
  }

  private finish(): void {
    this.phase = 'done';
    const out = { when: new Date().toISOString(), ua: navigator.userAgent, ...this.hooks.info(), totalSec: +((performance.now() - this.t0) / 1000).toFixed(1), areas: this.results };
    const json = JSON.stringify(out, null, 1);
    (window as unknown as { __bench?: unknown }).__bench = out;
    console.info('[bench] done ' + JSON.stringify(out));
    const br = (window as unknown as { saltwake?: { writePlaytestFile?: (n: string, t: string) => Promise<string> } }).saltwake;
    if (br?.writePlaytestFile) void br.writePlaytestFile(`bench-${out.when.replace(/[:.]/g, '-')}.json`, json).then((f) => console.info(`[bench] saved ${f}`), () => {});
    this.showTable();
  }

  private showTable(): void {
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;right:10px;bottom:10px;z-index:9999;font:12px/1.4 ui-monospace,Consolas,monospace;color:#e8f0e0;'
      + 'background:rgba(6,10,14,0.85);padding:8px 10px;border-radius:4px;white-space:pre;pointer-events:none;';
    const h = 'area        fps   p50   p95   p99  draws   ktris  gpu-frame';
    el.textContent = 'BENCH\n' + h + '\n' + this.results.map((r) => `${r.name.padEnd(10)}${r.fps.toFixed(1).padStart(6)}${r.p50.toFixed(1).padStart(6)}${r.p95.toFixed(1).padStart(6)}${r.p99.toFixed(1).padStart(6)}${String(r.draws).padStart(7)}${(r.tris / 1000).toFixed(0).padStart(8)}${r.gpu.frame.toFixed(2).padStart(10)}`).join('\n');
    document.body.appendChild(el);
  }
}
