/**
 * Gerstner wave set. MUST match the ocean vertex shader (client/src/render/ocean.ts reads WAVES).
 * Server uses waveHeight() for boat buoyancy so boats float identically everywhere.
 */
export interface Wave { dirX: number; dirZ: number; steepness: number; wavelength: number; }
export const WAVES: Wave[] = [
  { dirX: 1.0, dirZ: 0.25, steepness: 0.16, wavelength: 62 },
  { dirX: 0.7, dirZ: 0.8, steepness: 0.12, wavelength: 34 },
  { dirX: -0.3, dirZ: 1.0, steepness: 0.10, wavelength: 21 },
  { dirX: 0.9, dirZ: -0.45, steepness: 0.07, wavelength: 13 },
];
export const GRAVITY = 9.81;
/** Global sea-state multiplier (0 calm .. 1.5 rough). */
export let seaState = 1.0;
export function setSeaState(v: number) { seaState = v; }

function waveParams(w: Wave) {
  const len = Math.hypot(w.dirX, w.dirZ); const dx = w.dirX / len, dz = w.dirZ / len;
  const k = (2 * Math.PI) / w.wavelength; const c = Math.sqrt(GRAVITY / k); const a = (w.steepness * seaState) / k;
  return { dx, dz, k, c, a };
}
/** Displacement of a surface point that started at (x,z). */
export function gerstner(x: number, z: number, t: number): [number, number, number] {
  let ox = 0, oy = 0, oz = 0;
  for (const w of WAVES) {
    const { dx, dz, k, c, a } = waveParams(w);
    const f = k * (dx * x + dz * z - c * t);
    const cf = Math.cos(f);
    ox += dx * a * cf; oz += dz * a * cf; oy += a * Math.sin(f);
  }
  return [ox, oy, oz];
}
/** Approximate water surface height at world (x,z) (inverts horizontal displacement with 3 fixed-point steps). */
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
