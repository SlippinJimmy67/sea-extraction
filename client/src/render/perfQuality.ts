/**
 * OWNER: perf6. Quality presets, GPU detection and the adaptive controller.
 *
 * Presets (low / medium / high / ultra) set every knob the renderer has: shadow map size + extent + filter, ocean
 * grid, wake texture, bloom resolution (off on low), anti-aliasing (FXAA on low, SMAA above), pixel-ratio cap,
 * vegetation draw range / shadow range / grass range, character draw range and static-LOD bias.
 *
 * Auto (the default setting):
 *  1. First launch: classify the GPU from WEBGL_debug_renderer_info (software / integrated / discrete, plus a rough
 *     tier inside each) and pick a preset: software → low, older integrated (Intel HD/UHD, Vega 3-8) → low, recent
 *     integrated (Iris Xe, Arc iGPU, Radeon 680M/780M/890M, Apple M) → medium, discrete → high. A 4K-class canvas
 *     drops one step. The pick is remembered (localStorage), together with any later downgrade.
 *  2. Dynamic resolution: render scale 0.6–1.0 in 0.1 steps toward holding the frame budget. Down a step after ~1.5 s
 *     over budget, up a step only after ~6 s with clear headroom (GPU timer when available, else vsync-bound frame
 *     intervals), with a growing hold time whenever a step up has to be undone (no thrashing).
 *  3. If fps stays under 45 for ~8 s with the scale already at its floor, drop one preset (Auto only) and remember it.
 */
import type * as THREE from 'three';
import { perf } from './perf';

export type Quality = 'low' | 'medium' | 'high' | 'ultra';
export const QUALITIES: Quality[] = ['low', 'medium', 'high', 'ultra'];

export interface PresetSpec {
  shadowMap: number; shadowExtent: number;
  ocean: { angular: number; rings: number }; wakeRes: number; wakeSize: number;
  /** Bloom resolution scale, 0 = bloom off. */
  bloom: number;
  aa: 'fxaa' | 'smaa-medium' | 'smaa-high' | 'smaa-ultra';
  /** devicePixelRatio cap. */
  dprCap: number;
  /** Vegetation: draw distance multiplier, shadow-casting range (m), grass radius (m), grass density 0..1. */
  vegRange: number; vegShadow: number; grassRange: number; grassDensity: number;
  /** Characters beyond this are not drawn (m). */
  charRange: number;
  /** Static far-LOD distance multiplier (smaller = coarser sooner). */
  lodBias: number;
}

export const PRESETS: Record<Quality, PresetSpec> = {
  low: { shadowMap: 1024, shadowExtent: 60, ocean: { angular: 160, rings: 170 }, wakeRes: 256, wakeSize: 256,
    bloom: 0, aa: 'fxaa', dprCap: 1, vegRange: 0.65, vegShadow: 30, grassRange: 36, grassDensity: 0.55, charRange: 170, lodBias: 0.6 },
  medium: { shadowMap: 2048, shadowExtent: 95, ocean: { angular: 256, rings: 270 }, wakeRes: 512, wakeSize: 320,
    bloom: 0.5, aa: 'smaa-medium', dprCap: 1.25, vegRange: 0.85, vegShadow: 60, grassRange: 50, grassDensity: 0.8, charRange: 240, lodBias: 0.8 },
  high: { shadowMap: 4096, shadowExtent: 130, ocean: { angular: 384, rings: 400 }, wakeRes: 1024, wakeSize: 400,
    bloom: 0.5, aa: 'smaa-high', dprCap: 1.5, vegRange: 1, vegShadow: 75, grassRange: 58, grassDensity: 1, charRange: 320, lodBias: 1 },
  ultra: { shadowMap: 4096, shadowExtent: 160, ocean: { angular: 512, rings: 520 }, wakeRes: 1024, wakeSize: 420,
    bloom: 0.75, aa: 'smaa-ultra', dprCap: 2, vegRange: 1.15, vegShadow: 110, grassRange: 70, grassDensity: 1, charRange: 450, lodBias: 1.4 },
};

// ───────────────────────── GPU detection ─────────────────────────
export interface GpuInfo { renderer: string; vendor: string; kind: 'software' | 'integrated' | 'discrete' | 'unknown'; tier: 0 | 1 | 2 | 3; suggested: Quality; timerQuery: boolean }

export function detectGpu(renderer: THREE.WebGLRenderer): GpuInfo {
  const gl = renderer.getContext();
  let name = '', vendor = '';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
    vendor = String(gl.getParameter(ext ? ext.UNMASKED_VENDOR_WEBGL : gl.VENDOR) ?? '');
  } catch { /* ignore */ }
  const timerQuery = !!gl.getExtension('EXT_disjoint_timer_query_webgl2');
  return { ...classifyGpu(name, vendor), renderer: name, vendor, timerQuery };
}

/** Pure classifier (unit-testable). Names look like "ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)". */
export function classifyGpu(name: string, vendor = ''): { kind: GpuInfo['kind']; tier: GpuInfo['tier']; suggested: Quality } {
  const s = `${vendor} ${name}`.toLowerCase();
  if (/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic|mesa offscreen/.test(s)) return { kind: 'software', tier: 0, suggested: 'low' };
  // discrete first (an "Intel Arc A770" is discrete, "Arc(TM) Graphics" in a Core Ultra is integrated)
  if (/geforce|nvidia|quadro|rtx|gtx|tesla/.test(s)) {
    const m = s.match(/(?:rtx|gtx)\s*(\d{3,4})/); const num = m ? +m[1] : 0;
    // MX parts, GT, GTX below 1060: medium; GTX 1060+ / 16xx / RTX: high
    if (/\bmx\s?\d/.test(s) || (num && num < 1060) || /\bgt\s?\d{3,4}\b/.test(s)) return { kind: 'discrete', tier: 1, suggested: 'medium' };
    return { kind: 'discrete', tier: num >= 2000 || /rtx/.test(s) ? 3 : 2, suggested: 'high' };
  }
  if (/radeon/.test(s) && /\b(rx|pro|r9|r7|vii|hd \d{4})/.test(s) && !/radeon\(tm\) graphics|vega \d\b/.test(s)) return { kind: 'discrete', tier: 2, suggested: 'high' };
  if (/intel.*arc.*a\d{3}|arc\(tm\) a\d{3}/.test(s)) return { kind: 'discrete', tier: 2, suggested: 'high' };
  // integrated
  if (/iris(\(r\))?\s*xe|arc\(tm\)\s*graphics|arc graphics|radeon\s*(\(tm\)\s*)?(680m|780m|880m|890m|8\d0m|7\d0m)|apple m\d|apple gpu/.test(s)) return { kind: 'integrated', tier: 2, suggested: 'medium' };
  if (/intel|uhd|hd graphics|iris|radeon\(tm\) graphics|radeon graphics|vega|adreno|mali|powervr/.test(s)) return { kind: 'integrated', tier: 1, suggested: 'low' };
  return { kind: 'unknown', tier: 1, suggested: 'medium' };
}

// ───────────────────────── stored auto state ─────────────────────────
const AUTO_KEY = 'saltwake.autoQuality';
interface AutoState { gpu: string; preset: Quality; drops: number }
export function loadAuto(gpuName: string): AutoState | null {
  try { const s = JSON.parse(localStorage.getItem(AUTO_KEY) ?? 'null') as AutoState | null; return s && s.gpu === gpuName && QUALITIES.includes(s.preset) ? s : null; } catch { return null; }
}
export function saveAuto(s: AutoState): void { try { localStorage.setItem(AUTO_KEY, JSON.stringify(s)); } catch { /* ignore */ } }

/** First-launch pick for this GPU (then remembered, including later auto drops). */
export function autoPreset(gpu: GpuInfo, pixels: number): Quality {
  const stored = loadAuto(gpu.renderer);
  if (stored) return stored.preset;
  let q = gpu.suggested;
  if (pixels > 2560 * 1600 && q !== 'low') q = QUALITIES[QUALITIES.indexOf(q) - 1];
  saveAuto({ gpu: gpu.renderer, preset: q, drops: 0 });
  return q;
}

// ───────────────────────── adaptive controller ─────────────────────────
export const SCALE_MIN = 0.6, SCALE_STEP = 0.1;

export interface AdaptOpts {
  /** Target frame rate the controller defends (60 / 120; "unlimited" defends 60). */
  targetFps: () => number;
  /** Dynamic resolution allowed (Auto quality, or the user's "dynamic resolution" toggle). */
  dynamic: () => boolean;
  /** Preset drops allowed (Auto quality only). */
  autoDrop: () => boolean;
  onScale: (s: number) => void;
  onDrop: () => boolean;
}

/**
 * Feed `frame(dt)` every rendered frame. Only acts while `active` (in game, window visible), and ignores the first
 * seconds after any change (shader compiles / re-allocations make those frames slow).
 */
export class AdaptiveQuality {
  scale = 1;
  active = false;
  private acc = 0; private n = 0; private over = 0; private under = 0; private low45 = 0;
  private settle = 3; private hold = 6; private lastUpT = -1e9; private clock = 0;
  readonly log: string[] = [];
  constructor(private o: AdaptOpts) {}

  /** Hold off decisions for `s` seconds (after preset / scene / resolution changes). */
  pause(s = 3): void { this.settle = Math.max(this.settle, s); this.over = this.under = this.low45 = 0; this.acc = this.n = 0; }

  frame(dt: number): void {
    this.clock += dt;
    if (!this.active || (typeof document !== 'undefined' && document.hidden)) return;
    if (this.settle > 0) { this.settle -= dt; return; }
    if (dt > 0.25) return; // hitch (load, alt-tab): not a steady-state signal
    this.acc += dt; this.n++;
    if (this.acc < 0.5) return; // decide on half-second windows
    const ms = (this.acc / this.n) * 1000; this.acc = 0; this.n = 0;
    const target = this.o.targetFps(); const budget = 1000 / target;
    const gpuMs = perf.gpuTimer && perf.gpuSeen.frame > 4 ? perf.gpu.frame : 0;
    // over budget: slower than ~0.9 × target fps
    if (ms > budget * 1.12) { this.over += 0.5; this.under = 0; } else { this.over = 0; }
    // headroom: GPU timer says < 65 % of budget, or (no timer) we are pinned at the refresh rate
    const headroom = gpuMs ? gpuMs < budget * 0.65 && ms < budget * 1.05 : ms < budget * 1.03;
    if (headroom) this.under += 0.5; else this.under = 0;
    if (1000 / ms < 45) this.low45 += 0.5; else this.low45 = Math.max(0, this.low45 - 0.5);

    if (this.o.dynamic()) {
      if (this.over >= 1.5 && this.scale > SCALE_MIN + 1e-3) {
        // a step up that had to be undone soon after: back off longer before trying again
        if (this.clock - this.lastUpT < 8) this.hold = Math.min(60, this.hold * 2);
        this.set(Math.max(SCALE_MIN, this.scale - SCALE_STEP), `down (${ms.toFixed(1)} ms)`);
        this.over = 0; return;
      }
      if (this.under >= this.hold && this.scale < 1 - 1e-3) {
        this.lastUpT = this.clock;
        this.set(Math.min(1, this.scale + SCALE_STEP), `up (${ms.toFixed(1)} ms${gpuMs ? `, gpu ${gpuMs.toFixed(1)}` : ''})`);
        this.under = 0; return;
      }
      if (this.under >= 30) this.hold = Math.max(6, this.hold * 0.75); // long stable stretch: relax the back-off
    }
    if (this.o.autoDrop() && this.low45 >= 8 && (this.scale <= SCALE_MIN + 1e-3 || !this.o.dynamic())) {
      this.low45 = 0;
      if (this.o.onDrop()) { this.note(`preset drop (${(1000 / ms).toFixed(0)} fps)`); this.set(1, 'reset after drop'); this.pause(5); }
    }
  }

  setScale(s: number): void { this.scale = Math.min(1, Math.max(SCALE_MIN, s)); }

  private set(s: number, why: string): void {
    s = Math.round(s * 10) / 10;
    if (Math.abs(s - this.scale) < 1e-3) return;
    this.scale = s; this.note(`scale ${s.toFixed(1)} ${why}`); this.o.onScale(s); this.pause(1.5);
  }
  private note(s: string): void { this.log.push(`${this.clock.toFixed(0)}s ${s}`); if (this.log.length > 50) this.log.shift(); console.info(`[quality] ${s}`); }
}

// ───────────────────────── current preset (read by vegetation / culling each refill) ─────────────────────────
let current: Quality = 'medium';
const subs: ((q: Quality, p: PresetSpec) => void)[] = [];
export function currentQuality(): Quality { return current; }
export function currentSpec(): PresetSpec { return PRESETS[current]; }
export function setCurrentQuality(q: Quality): void { if (q === current) return; current = q; for (const f of subs) f(q, PRESETS[q]); }
export function onQualityChange(f: (q: Quality, p: PresetSpec) => void): void { subs.push(f); }

/** What Auto resolves to on this machine (settings screen readout). */
export const autoInfo = { preset: 'medium' as Quality, gpu: '', kind: 'unknown' as GpuInfo['kind'] };
