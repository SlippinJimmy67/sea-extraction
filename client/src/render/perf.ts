/**
 * OWNER: perf6. Frame / GPU profiling core, shared by the ?perf=1 overlay, the ?bench=1 run, the auto-quality
 * controller and the playtest telemetry.
 *
 *  - Frame timing: rAF interval (what the player feels) and main-thread CPU time of the frame loop, kept in a ring
 *    buffer for percentiles.
 *  - Whole-frame renderer.info (draw calls / triangles summed over every render() call of the frame, post passes too).
 *  - GPU timings per pass via EXT_disjoint_timer_query_webgl2 where the driver has it. Timer queries cannot nest, so
 *    one probe is active per frame, rotating over FRAME / shadow / scene / post / ocean / wakes; each pass is therefore
 *    sampled every 6th frame (plenty for averages). `?perf=sync` (or no timer extension in a bench) falls back to
 *    pixel-readback fences around the probe: stalls the pipeline, but gives per-pass costs in headless SwiftShader too.
 *  - JS heap (Chromium performance.memory): used size, an allocation-rate estimate (sum of increases) and GC count
 *    (drops), to catch per-frame garbage.
 *
 * Every hook is a cheap no-op until `perf.enable()` (overlay, bench, telemetry needs only `frame()`).
 */
import type * as THREE from 'three';

export type Probe = 'frame' | 'shadow' | 'scene' | 'post' | 'ocean' | 'wakes';
export const PROBES: Probe[] = ['frame', 'shadow', 'scene', 'post', 'ocean', 'wakes'];
const N = 600; // ring buffer: 10 s at 60 fps

interface TimerExt { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number; }
interface PendingQuery { q: WebGLQuery; probe: Probe; }

/** Percentile of the first `n` values of `a` (copies; call at most a few times a second). */
export function percentile(a: Float32Array | number[], n: number, p: number): number {
  if (n <= 0) return 0;
  const s = Array.from(a.slice(0, n)).sort((x, y) => x - y);
  return s[Math.min(n - 1, Math.max(0, Math.round((n - 1) * p)))];
}

class Perf {
  enabled = false;
  /** pixel-readback fences around probes (bench in software GL); frames with a probe then carry the stall. */
  sync = false;
  readonly interval = new Float32Array(N); // ms between frames
  readonly cpu = new Float32Array(N); // ms main-thread frame loop
  count = 0; private head = 0;
  /** Last frame interval (ms). */
  lastInterval = 16.7;
  private lastNow = 0; private cpuT0 = 0;
  /** Averaged GPU (or fenced) ms per probe, exponential moving average. */
  readonly gpu: Record<Probe, number> = { frame: 0, shadow: 0, scene: 0, post: 0, ocean: 0, wakes: 0 };
  readonly gpuSeen: Record<Probe, number> = { frame: 0, shadow: 0, scene: 0, post: 0, ocean: 0, wakes: 0 };
  gpuTimer = false;
  calls = 0; tris = 0; points = 0; lines = 0;
  private renderer: THREE.WebGLRenderer | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private ext: TimerExt | null = null;
  private pool: WebGLQuery[] = [];
  private pending: PendingQuery[] = [];
  private active: { probe: Probe; q: WebGLQuery | null; t0: number } | null = null;
  private frameNo = 0;
  probe: Probe | null = null; // probe of the current frame
  // heap
  heapUsed = 0; heapLimit = 0; gcCount = 0; allocMBs = 0; private lastHeap = 0; private allocAcc = 0; private allocT0 = 0;
  /** Longest frame interval since the last read (hitch detector). */
  worst = 0;

  attach(renderer: THREE.WebGLRenderer): void {
    this.renderer = renderer;
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    renderer.info.autoReset = false; // whole-frame counts: reset in frameStart()
  }

  enable(sync = false): void {
    if (this.enabled) return;
    this.enabled = true;
    const gl = this.gl;
    this.ext = gl ? (gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null) : null;
    this.gpuTimer = !!this.ext && !sync;
    this.sync = sync || !this.ext;
    const r = this.renderer;
    if (r) {
      // shadow map pass: WebGLShadowMap.render is an instance function, wrap it
      const sm = r.shadowMap as unknown as { render: (...a: unknown[]) => void };
      const orig = sm.render.bind(sm);
      sm.render = (...a: unknown[]) => { this.begin('shadow'); orig(...a); this.end('shadow'); };
    }
  }

  /** Call first thing in the rAF callback. */
  frameStart(now: number): void {
    const dt = this.lastNow ? now - this.lastNow : 16.7;
    this.lastNow = now;
    this.interval[this.head] = dt; this.lastInterval = dt;
    if (dt > this.worst) this.worst = dt;
    this.cpuT0 = performance.now();
    this.renderer?.info.reset();
    if (!this.enabled) return;
    this.frameNo++;
    this.probe = PROBES[this.frameNo % PROBES.length];
    this.poll();
    if (this.probe === 'frame') this.begin('frame');
  }

  /** Call last thing in the rAF callback. */
  frameEnd(): void {
    if (this.enabled && this.probe === 'frame') this.end('frame');
    this.cpu[this.head] = performance.now() - this.cpuT0;
    this.head = (this.head + 1) % N; if (this.count < N) this.count++;
    const ri = this.renderer?.info.render;
    if (ri) { this.calls = ri.calls; this.tris = ri.triangles; this.points = ri.points; this.lines = ri.lines; }
    this.sampleHeap();
  }

  begin(p: Probe): void {
    if (!this.enabled || this.probe !== p || this.active) return;
    const gl = this.gl!;
    if (this.gpuTimer && this.ext) {
      const q = this.pool.pop() ?? gl.createQuery();
      if (!q) return;
      gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
      this.active = { probe: p, q, t0: 0 };
    } else {
      this.fence();
      this.active = { probe: p, q: null, t0: performance.now() };
    }
  }

  end(p: Probe): void {
    const a = this.active;
    if (!a || a.probe !== p) return;
    this.active = null;
    const gl = this.gl!;
    if (a.q && this.ext) { gl.endQuery(this.ext.TIME_ELAPSED_EXT); this.pending.push({ q: a.q, probe: p }); }
    else { this.fence(); this.record(p, performance.now() - a.t0); }
  }

  private fenceFb: WebGLFramebuffer | null = null; private fencePx = new Uint8Array(4);
  /**
   * Wait until the GPU has executed everything issued so far. gl.finish() is only a flush in Chromium's WebGL, so read
   * one pixel back from a private 1x1 framebuffer (a synchronous round trip that drains the command queue).
   */
  private fence(): void {
    const gl = this.gl!;
    if (!this.fenceFb) {
      const tex = gl.createTexture(); const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
      gl.bindTexture(gl.TEXTURE_2D, tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindTexture(gl.TEXTURE_2D, prevTex);
      this.fenceFb = gl.createFramebuffer();
      const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fenceFb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prev);
    }
    const prevRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const prevPack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING) as WebGLBuffer | null;
    if (prevPack) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fenceFb);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.fencePx);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevRead);
    if (prevPack) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPack);
  }

  /** Plain sums since resetAcc() (bench segments). */
  readonly gpuSum: Record<Probe, number> = { frame: 0, shadow: 0, scene: 0, post: 0, ocean: 0, wakes: 0 };
  readonly gpuN: Record<Probe, number> = { frame: 0, shadow: 0, scene: 0, post: 0, ocean: 0, wakes: 0 };
  resetAcc(): void { for (const p of PROBES) { this.gpuSum[p] = 0; this.gpuN[p] = 0; } }
  gpuAvg(p: Probe): number { return this.gpuN[p] ? this.gpuSum[p] / this.gpuN[p] : 0; }

  private record(p: Probe, ms: number): void {
    this.gpuSum[p] += ms; this.gpuN[p]++;
    const k = this.gpuSeen[p] < 8 ? 0.35 : 0.08;
    this.gpu[p] = this.gpuSeen[p] ? this.gpu[p] + (ms - this.gpu[p]) * k : ms;
    this.gpuSeen[p]++;
  }

  private poll(): void {
    const gl = this.gl; const ext = this.ext;
    if (!gl || !ext || !this.pending.length) return;
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    while (this.pending.length) {
      const pq = this.pending[0];
      if (!gl.getQueryParameter(pq.q, gl.QUERY_RESULT_AVAILABLE)) break;
      this.pending.shift();
      if (!disjoint) this.record(pq.probe, (gl.getQueryParameter(pq.q, gl.QUERY_RESULT) as number) / 1e6);
      this.pool.push(pq.q);
    }
    if (this.pending.length > 30) { for (const pq of this.pending.splice(0, this.pending.length - 30)) gl.deleteQuery(pq.q); }
  }

  private sampleHeap(): void {
    const m = (performance as unknown as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
    if (!m) return;
    const u = m.usedJSHeapSize;
    // Chromium quantises this value (and only refreshes it every ~50 ms): good enough for trends and GC drops
    if (this.lastHeap) {
      if (u < this.lastHeap - 256 * 1024) this.gcCount++;
      else if (u > this.lastHeap) this.allocAcc += u - this.lastHeap;
    }
    this.lastHeap = u; this.heapUsed = u; this.heapLimit = m.jsHeapSizeLimit;
    const now = performance.now();
    if (!this.allocT0) this.allocT0 = now;
    if (now - this.allocT0 > 2000) { this.allocMBs = this.allocAcc / 1048576 / ((now - this.allocT0) / 1000); this.allocAcc = 0; this.allocT0 = now; }
  }

  /** Snapshot of the last `frames` frames (default: whole buffer). */
  stats(frames = N): FrameStats {
    const n = Math.min(this.count, frames);
    const pick = (src: Float32Array) => { const out = new Float32Array(n); for (let i = 0; i < n; i++) out[i] = src[(this.head - 1 - i + N) % N]; return out; };
    const iv = pick(this.interval), cp = pick(this.cpu);
    let sum = 0; for (let i = 0; i < n; i++) sum += iv[i];
    const mean = n ? sum / n : 0;
    return {
      frames: n, fps: mean > 0 ? 1000 / mean : 0, ms: mean,
      p50: percentile(iv, n, 0.5), p95: percentile(iv, n, 0.95), p99: percentile(iv, n, 0.99), max: n ? Math.max(...iv) : 0,
      cpu50: percentile(cp, n, 0.5), cpu95: percentile(cp, n, 0.95),
      calls: this.calls, tris: this.tris,
    };
  }

  reset(): void { this.count = 0; this.head = 0; this.worst = 0; this.lastNow = 0; }
  takeWorst(): number { const w = this.worst; this.worst = 0; return w; }
}

export interface FrameStats {
  frames: number; fps: number; ms: number; p50: number; p95: number; p99: number; max: number;
  cpu50: number; cpu95: number; calls: number; tris: number;
}

export const perf = new Perf();
