/**
 * cave4 — the rock over The Hollow's cave as a static structure for the deterministic sim.
 *
 * Inside the cave void the terrain is carved down to the cave floor (shared/cave.ts, shared/world.ts). The rock between
 * the cave ceiling C and the mountain surface T (uncarved terrain) is handled here:
 *  - its top is walkable ground (players and bots walk over the summit above the cavern),
 *  - its underside is a ceiling (jump head bumps),
 *  - it is solid for rays (bullets, AI line of sight, camera boom) via staticWorld.raycastStructures.
 * Where C reaches above T the void is open to the sky (sinkhole shaft, the ravine slot, entrance mouths): no roof.
 */
import { caveDV, caveCeil, CAVE_X0, CAVE_X1, CAVE_Z0, CAVE_Z1 } from '../cave';
import { sampleTopHeight } from '../world';
import type { StaticCollider } from '../pois';

/** The roof covers the void plus the wall band (the carve reaches the mountain surface at dV = +0.3). */
const ROOF_DV = 0.4;
/** Thinner than this and the void counts as open to the sky. */
const MIN_THICK = 0.5;
/** Collider stand-in reported for roof ray hits. */
export const CAVE_ROOF_COLLIDER: StaticCollider = { shape: 'box', x: 0, z: 0, rot: 0, hx: 0, hz: 0, y0: 0, y1: 0, walk: true, mat: 'rock', poi: 'hollow_cave' };

/** Walkable roof top at (x, z) (the mountain surface over the cave), or -Infinity where there is no roof. */
export function caveRoofTop(x: number, z: number): number {
  if (caveDV(x, z) >= ROOF_DV) return -Infinity;
  const T = sampleTopHeight(x, z);
  return caveCeil(x, z) < T - MIN_THICK ? T : -Infinity;
}
/** The cave is open to the sky at (x, z) (entrance mouths, the ravine slot, the sinkhole shaft). */
export function caveSkyOpen(x: number, z: number): boolean {
  return caveDV(x, z) < ROOF_DV && caveCeil(x, z) >= sampleTopHeight(x, z) - MIN_THICK;
}
/** Open to the sky within about r metres of (x, z) (centre + 8 points on the circle). */
export function caveSkyOpenNear(x: number, z: number, r: number): boolean {
  if (caveSkyOpen(x, z)) return true;
  for (let k = 0; k < 8; k++) { const a = k * 0.785398; if (caveSkyOpen(x + Math.cos(a) * r, z + Math.sin(a) * r)) return true; }
  return false;
}
/** Rock underside over (x, z), or Infinity where there is none. */
export function caveCeilingAt(x: number, z: number): number {
  if (caveDV(x, z) >= ROOF_DV) return Infinity;
  const C = caveCeil(x, z);
  return C < sampleTopHeight(x, z) - MIN_THICK ? C : Infinity;
}
/** 0 = air, 1 = inside the roof rock. */
function solid(x: number, y: number, z: number): boolean {
  if (caveDV(x, z) >= ROOF_DV) return false;
  const C = caveCeil(x, z); if (y <= C) return false;
  const T = sampleTopHeight(x, z);
  return y < T && C < T - MIN_THICK;
}

export const roofHit = { t: 0, nx: 0, ny: 0, nz: 0 };
const STEP = 0.35;
/**
 * Ray (o + d t, t in [0, maxT], d need not be unit) vs the cave roof. Marches in 0.35 m steps inside the cave bounds
 * and refines by bisection. Writes roofHit and returns true on a hit.
 */
let CT0 = 0, CT1 = 0;
function clipAxis(o: number, d: number, lo: number, hi: number): boolean {
  if (Math.abs(d) < 1e-12) return o >= lo && o <= hi;
  let a = (lo - o) / d, b = (hi - o) / d; if (a > b) { const q = a; a = b; b = q; }
  if (a > CT0) CT0 = a; if (b < CT1) CT1 = b; return CT0 <= CT1;
}
export function rayCaveRoof(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number): boolean {
  // clip to the cave box (x, z) and the height band the roof can occupy
  CT0 = 0; CT1 = maxT; // play7: module-level clip state (the closure allocated a context on every bullet / LOS ray)
  if (!clipAxis(ox, dx, CAVE_X0, CAVE_X1 - 1) || !clipAxis(oz, dz, CAVE_Z0, CAVE_Z1 - 1) || !clipAxis(oy, dy, -8, 130)) return false;
  const t0 = CT0, t1 = CT1;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz); if (len < 1e-12) return false;
  const dt = STEP / len;
  let prev = t0; let prevY = oy + dy * t0;
  if (solid(ox + dx * t0, prevY, oz + dz * t0)) {
    roofHit.t = t0; roofHit.nx = -dx / len; roofHit.ny = -dy / len; roofHit.nz = -dz / len; return true;
  }
  for (let t = t0 + dt; ; t += dt) {
    const tt = t > t1 ? t1 : t;
    const x = ox + dx * tt, y = oy + dy * tt, z = oz + dz * tt;
    if (solid(x, y, z)) {
      let lo = prev, hi = tt;
      for (let i = 0; i < 10; i++) { const m = (lo + hi) / 2; if (solid(ox + dx * m, oy + dy * m, oz + dz * m)) hi = m; else lo = m; }
      roofHit.t = hi;
      const hx = ox + dx * lo, hz = oz + dz * lo, hy = oy + dy * lo;
      // came up from the cave: ceiling normal points down; from above: up; else against the ray
      if (hy <= caveCeil(hx, hz) + 0.05) { roofHit.nx = 0; roofHit.ny = -1; roofHit.nz = 0; }
      else if (hy >= sampleTopHeight(hx, hz) - 0.05) { roofHit.nx = 0; roofHit.ny = 1; roofHit.nz = 0; }
      else { roofHit.nx = -dx / len; roofHit.ny = -dy / len; roofHit.nz = -dz / len; }
      return true;
    }
    prev = tt; prevY = y;
    if (tt >= t1) break;
  }
  void prevY;
  return false;
}
