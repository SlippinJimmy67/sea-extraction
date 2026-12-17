/**
 * Gerstner wave set + shoaling. MUST match the ocean vertex shader (client/src/render/ocean.ts reads WAVES and the
 * shoal grid). Server and client use waveHeight() for buoyancy / swimming, so everything floats on the drawn surface.
 *
 * Shoaling: waves flatten over shallow water (beaches) so troughs don't expose the sand and crests don't flood the
 * beach. The factor is a pure function of the terrain (shared/world.ts), baked once into a world grid
 * (SHOAL_CELL m) and bilinearly interpolated — the ocean shader uploads the very same grid and reproduces the
 * bilinear lookup with texelFetch, so gameplay and visuals agree to float precision.
 */
import { terrainHeight } from './world';
import { caveCalm } from './cave'; // cave4: the lagoon and the sea channel past the arch are sheltered

export interface Wave { dirX: number; dirZ: number; steepness: number; wavelength: number; }
export const WAVES: Wave[] = [
  { dirX: 1.0, dirZ: 0.25, steepness: 0.16, wavelength: 62 },
  { dirX: 0.7, dirZ: 0.8, steepness: 0.12, wavelength: 34 },
  { dirX: -0.3, dirZ: 1.0, steepness: 0.10, wavelength: 21 },
  { dirX: 0.9, dirZ: -0.45, steepness: 0.07, wavelength: 13 },
];
export const GRAVITY = 9.81;
/** Global sea-state multiplier (0 calm .. 1.5 rough). */
export let seaState = 0.6;
export function setSeaState(v: number) { seaState = v; }

// ───────────────────────── events6: squall (a moving storm cell of rougher sea) ─────────────────────────
/**
 * A localized storm cell crossing the map. Pure function of (state, x, z, t): the server broadcasts the state
 * before t0 (shared/events.ts), the server sim, client prediction and the ocean shader (client/src/render/ocean.ts,
 * same formula in GLSL) all multiply the wave amplitude by squallFactor(), so everything floats on the drawn sea.
 * Centre at time t: (x0 + vx (t - t0), z0 + vz (t - t0)); strength ramps in over `ramp` s after t0 and out before t1.
 */
export interface SquallState { x0: number; z0: number; vx: number; vz: number; t0: number; t1: number; r: number; amp: number; ramp: number; }
export let squall: SquallState | null = null;
export function setSquall(s: SquallState | null): void { squall = s && [s.x0, s.z0, s.vx, s.vz, s.t0, s.t1, s.r, s.amp, s.ramp].every(Number.isFinite) && s.r > 0 && s.ramp > 0 ? { ...s } : null; }
const sstep = (a: number, b: number, v: number) => { const k = Math.min(1, Math.max(0, (v - a) / (b - a))); return k * k * (3 - 2 * k); };
/** Squall strength 0..1 at (x,z,t) (envelope × radial falloff). */
export function squallStrength(x: number, z: number, t: number, s: SquallState | null = squall): number {
  if (!s || t <= s.t0 || t >= s.t1) return 0;
  const env = sstep(s.t0, s.t0 + s.ramp, t) * (1 - sstep(s.t1 - s.ramp, s.t1, t));
  const dt = t - s.t0; const dx = x - (s.x0 + s.vx * dt), dz = z - (s.z0 + s.vz * dt);
  const d2 = dx * dx + dz * dz; if (d2 >= s.r * s.r) return 0;
  return env * (1 - sstep(0.45, 1, Math.sqrt(d2) / s.r));
}
/** Wave amplitude multiplier from the squall (exactly 1 outside the cell / without one). */
export function squallFactor(x: number, z: number, t: number): number { return squall ? 1 + squall.amp * squallStrength(x, z, t) : 1; }

// ───────────────────────── shoaling ─────────────────────────
/** Rest water depth (m) below which waves flatten; amplitude factor at/above the waterline. */
export const SHOAL_DEPTH = 5.0;
export const SHOAL_MIN = 0.2;
/** Shoal grid spacing (m), origin and node count per side (covers the world plus a margin). */
export const SHOAL_CELL = 4;
export const SHOAL_ORIGIN = -1304;
export const SHOAL_N = 653; // nodes per side: covers [-1304, 1304]

/** Shoal factor for a given rest depth (m of water above the terrain; negative on land). */
export function shoalCurve(restDepth: number): number {
  const t = Math.min(1, Math.max(0, (restDepth + 0.3) / (SHOAL_DEPTH + 0.3)));
  return SHOAL_MIN + (1 - SHOAL_MIN) * t * t * (3 - 2 * t);
}

let shoalGrid: Float32Array | null = null;
/** The baked shoal factor grid (SHOAL_N², row-major z then x). Built on first use (~0.3-0.6 s, deterministic). */
export function getShoalGrid(): Float32Array {
  if (shoalGrid) return shoalGrid;
  const N = SHOAL_N; const g = new Float32Array(N * N).fill(1);
  // coarse pre-pass (every 4 nodes = 16 m): skip cells that are deep everywhere
  const C = 4; const NC = Math.ceil((N - 1) / C) + 1;
  const coarse = new Float32Array(NC * NC);
  for (let j = 0; j < NC; j++) for (let i = 0; i < NC; i++) coarse[j * NC + i] = terrainHeight(SHOAL_ORIGIN + Math.min(N - 1, i * C) * SHOAL_CELL, SHOAL_ORIGIN + Math.min(N - 1, j * C) * SHOAL_CELL);
  const DEEP = -(SHOAL_DEPTH + 7);
  for (let cj = 0; cj < NC - 1; cj++) for (let ci = 0; ci < NC - 1; ci++) {
    const mx = Math.max(coarse[cj * NC + ci], coarse[cj * NC + ci + 1], coarse[(cj + 1) * NC + ci], coarse[(cj + 1) * NC + ci + 1]);
    if (mx < DEEP) continue;
    for (let j = cj * C; j <= Math.min(N - 1, cj * C + C); j++) for (let i = ci * C; i <= Math.min(N - 1, ci * C + C); i++) {
      const k = j * N + i; if (g[k] !== 1) continue;
      const sx = SHOAL_ORIGIN + i * SHOAL_CELL, sz = SHOAL_ORIGIN + j * SHOAL_CELL;
      g[k] = shoalCurve(-terrainHeight(sx, sz)) * caveCalm(sx, sz); // cave4
    }
  }
  shoalGrid = g; return g;
}

/** Wave amplitude factor at world (x,z) (bilinear over the shoal grid; 1 in open water). */
export function shoalAt(x: number, z: number): number {
  const g = shoalGrid ?? getShoalGrid();
  const fx = (x - SHOAL_ORIGIN) / SHOAL_CELL, fz = (z - SHOAL_ORIGIN) / SHOAL_CELL;
  if (!(fx >= 0 && fz >= 0 && fx < SHOAL_N - 1 && fz < SHOAL_N - 1)) return 1;
  const i = Math.floor(fx), j = Math.floor(fz); const tx = fx - i, tz = fz - j;
  const k = j * SHOAL_N + i;
  const a = g[k], b = g[k + 1], c = g[k + SHOAL_N], d = g[k + SHOAL_N + 1];
  return (a + (b - a) * tx) + ((c + (d - c) * tx) - (a + (b - a) * tx)) * tz;
}

// ───────────────────────── Gerstner ─────────────────────────
interface WaveP { dx: number; dz: number; k: number; c: number; a: number; }
let paramsFor = -1; const WP: WaveP[] = WAVES.map(() => ({ dx: 0, dz: 0, k: 0, c: 0, a: 0 }));
function params(): WaveP[] {
  if (paramsFor === seaState) return WP;
  WAVES.forEach((w, i) => {
    const len = Math.hypot(w.dirX, w.dirZ); const p = WP[i];
    p.dx = w.dirX / len; p.dz = w.dirZ / len; p.k = (2 * Math.PI) / w.wavelength; p.c = Math.sqrt(GRAVITY / p.k); p.a = (w.steepness * seaState) / p.k;
  });
  paramsFor = seaState; return WP;
}

const disp: [number, number, number] = [0, 0, 0];
/** Displacement of a surface point that started at (x,z). Returned array is reused unless `out` is given. */
export function gerstner(x: number, z: number, t: number, out: [number, number, number] = disp): [number, number, number] {
  let ox = 0, oy = 0, oz = 0;
  const s = shoalAt(x, z) * (squall ? squallFactor(x, z, t) : 1); // events6: squall cell
  for (const { dx, dz, k, c, a } of params()) {
    const f = k * (dx * x + dz * z - c * t);
    const cf = Math.cos(f); const as = a * s;
    ox += dx * as * cf; oz += dz * as * cf; oy += as * Math.sin(f);
  }
  out[0] = ox; out[1] = oy; out[2] = oz; return out;
}
/** Water surface height at world (x,z) (inverts horizontal displacement with 3 fixed-point steps). */
export function waveHeight(x: number, z: number, t: number): number {
  let px = x, pz = z;
  for (let i = 0; i < 3; i++) { const d = gerstner(px, pz, t); px = x - d[0]; pz = z - d[2]; }
  return gerstner(px, pz, t)[1];
}
/** Surface normal via finite differences. */
export function waveNormal(x: number, z: number, t: number): [number, number, number] {
  const e = 0.6; const hL = waveHeight(x - e, z, t), hR = waveHeight(x + e, z, t);
  const hD = waveHeight(x, z - e, t), hU = waveHeight(x, z + e, t);
  const nx = hL - hR, ny = 2 * e, nz = hD - hU; const l = Math.hypot(nx, ny, nz);
  return [nx / l, ny / l, nz / l];
}
