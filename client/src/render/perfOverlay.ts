/**
 * OWNER: perf6. `?perf=1` overlay (top-left): fps, frame ms p50/p95/p99, CPU frame-loop ms, draw calls, triangles,
 * GPU memory objects (textures / geometries / programs), JS heap + allocation rate + GC count, GPU ms per pass
 * (EXT_disjoint_timer_query_webgl2, or readback fences with ?perf=sync), render scale and quality preset.
 * Toggle with F3 at any time (also without ?perf).
 */
import type * as THREE from 'three';
import { perf } from './perf';

export interface OverlayInfo { preset: () => string; scale: () => number; gpuName: () => string; area: () => string }

export class PerfOverlay {
  private el: HTMLDivElement;
  private t = 0;
  visible = false;
  constructor(private renderer: THREE.WebGLRenderer, private info: OverlayInfo) {
    this.el = document.createElement('div');
    this.el.style.cssText = 'position:fixed;left:8px;top:8px;z-index:9999;pointer-events:none;font:11px/1.35 ui-monospace,Consolas,monospace;'
      + 'color:#e8f0e0;background:rgba(6,10,14,0.72);padding:6px 8px;border-radius:4px;white-space:pre;display:none;min-width:250px;';
    document.body.appendChild(this.el);
    addEventListener('keydown', (e) => { if (e.code === 'F3') { e.preventDefault(); this.show(!this.visible); } });
  }

  show(v: boolean): void {
    this.visible = v; this.el.style.display = v ? 'block' : 'none';
    if (v) perf.enable(new URLSearchParams(location.search).get('perf') === 'sync');
  }

  update(dt: number): void {
    if (!this.visible) return;
    this.t -= dt; if (this.t > 0) return; this.t = 0.25;
    const s = perf.stats(240);
    const mem = this.renderer.info.memory; const progs = this.renderer.info.programs?.length ?? 0;
    const f = (v: number, d = 1) => v.toFixed(d).padStart(6);
    const gp = perf.gpu;
    const sceneOnly = Math.max(0, gp.scene - gp.shadow);
    const lines = [
      `FPS ${f(s.fps, 0)}   ${this.info.preset()}  scale ${(this.info.scale() * 100).toFixed(0)}%`,
      `frame ms  p50 ${s.p50.toFixed(1)}  p95 ${s.p95.toFixed(1)}  p99 ${s.p99.toFixed(1)}`,
      `cpu loop  p50 ${s.cpu50.toFixed(1)}  p95 ${s.cpu95.toFixed(1)}`,
      `draws ${String(s.calls).padStart(5)}  tris ${(s.tris / 1000).toFixed(0).padStart(6)}k`,
      `tex ${mem.textures}  geo ${mem.geometries}  progs ${progs}`,
      perf.heapUsed ? `heap ${(perf.heapUsed / 1048576).toFixed(0)} MB  alloc ${perf.allocMBs.toFixed(1)} MB/s  gc ${perf.gcCount}` : 'heap n/a',
      `${perf.gpuTimer ? 'GPU ms (timer query)' : 'GPU ms (readback fences)'}`,
      `  frame ${f(gp.frame, 2)}  shadow ${f(gp.shadow, 2)}`,
      `  scene ${f(sceneOnly, 2)}  ocean  ${f(gp.ocean, 2)}`,
      `  post  ${f(gp.post, 2)}  wakes  ${f(gp.wakes, 2)}`,
      `${this.info.area()}  ${this.info.gpuName().slice(0, 40)}`,
    ];
    this.el.textContent = lines.join('\n');
  }
}
