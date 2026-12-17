/**
 * OWNER: bots worker (round 3). Cheap line-of-sight for AI perception (server side; deterministic, no allocation in
 * the hot path). Blockers: terrain (sampled every ~1.5 m), solid scatter (tree trunks, boulders) and static POI
 * structures (walls, decks, roofs). Water and bushes do not block sight.
 *
 * Bullets use shared/sim/hitscan.ts traceRay; this is the same world minus players/boats/water, tuned for many
 * queries per second (perception runs ~5 Hz per awake bot).
 */
import { sampleHeight } from '../world';
import { collidersNear, type Collider } from '../scatter';
import { raycastStructures } from '../sim/staticWorld';

const near: Collider[] = [];
/** Stats for perf tests. */
export const losStats = { calls: 0 };

/** True if nothing solid lies on the segment a → b (endpoints excluded by a small margin). */
export function losClear(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  losStats.calls++;
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const len = Math.hypot(dx, dy, dz);
  if (len < 0.3) return true;
  const ux = dx / len, uy = dy / len, uz = dz / len;
  // 1. Static structures (exact ray vs boxes / ramps / cylinders).
  const sh = raycastStructures(ax, ay, az, ux, uy, uz, len - 0.2);
  if (sh && sh.t > 0.15) return false;
  if (sh && sh.t <= 0.15) {
    // Starting inside / touching a collider (e.g. eye at a parapet): re-test from a little further along.
    const s2 = raycastStructures(ax + ux * 0.3, ay + uy * 0.3, az + uz * 0.3, ux, uy, uz, Math.max(0, len - 0.5));
    if (s2) return false;
  }
  // 2. Terrain: sample along the segment (skip the first / last 0.4 m: feet / eyes near the ground).
  const steps = Math.max(2, Math.ceil(len / 1.5));
  for (let i = 1; i < steps; i++) {
    const t = (i / steps) * len; if (t < 0.4 || t > len - 0.4) continue;
    const x = ax + ux * t, y = ay + uy * t, z = az + uz * t;
    if (sampleHeight(x, z) > y + 0.05) return false;
  }
  // 3. Scatter trunks / boulders (query every 20 m along the segment).
  const hlen = Math.hypot(dx, dz);
  for (let s = 0; s <= hlen + 10; s += 20) {
    const f = hlen > 1e-6 ? Math.min(1, s / hlen) : 0;
    collidersNear(ax + dx * f, az + dz * f, 12, near);
    for (const c of near) if (segHitsCyl(ax, ay, az, dx, dy, dz, c)) return false;
  }
  return true;
}

/** Segment a + d·t (t in [0.02, 0.98]) vs a vertical cylinder. */
function segHitsCyl(ax: number, ay: number, az: number, dx: number, dy: number, dz: number, c: Collider): boolean {
  const fx = ax - c.x, fz = az - c.z;
  const A = dx * dx + dz * dz; if (A < 1e-9) return false;
  const B = 2 * (fx * dx + fz * dz), C = fx * fx + fz * fz - c.r * c.r;
  const disc = B * B - 4 * A * C; if (disc < 0) return false;
  const q = Math.sqrt(disc);
  let t0 = (-B - q) / (2 * A), t1 = (-B + q) / (2 * A);
  t0 = Math.max(t0, 0.02); t1 = Math.min(t1, 0.98);
  if (t0 > t1) return false;
  // Vertical overlap of the clipped piece with [y0, y1].
  const ya = ay + dy * t0, yb = ay + dy * t1;
  return Math.max(ya, yb) >= c.y0 && Math.min(ya, yb) <= c.y1;
}
