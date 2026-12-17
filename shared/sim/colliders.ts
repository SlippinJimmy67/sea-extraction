/**
 * OWNER: gameplay worker. Pluggable static ray blockers (buildings, docks, walls, rig decks...).
 *
 * Bullets (shared/sim/hitscan.ts) and the camera boom (client cameraRig) both ask every registered blocker. Terrain
 * and scatter (trees / rocks) are handled directly by the tracer; this registry is for authored structures, e.g. the
 * POI worker's `getStaticColliders()` can be adapted with `registerStaticBlocker(aabbBlocker(list))`.
 */
export type HitSurface = 'sand' | 'rock' | 'wood' | 'metal' | 'water' | 'flesh';

export interface RayHit { t: number; surface: HitSurface; nx: number; ny: number; nz: number; }

export interface StaticBlocker {
  /** Nearest hit along the (normalised) ray within [0, maxT], or null. */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number): RayHit | null;
}

const blockers: StaticBlocker[] = [];
export function registerStaticBlocker(b: StaticBlocker): () => void {
  blockers.push(b);
  return () => { const i = blockers.indexOf(b); if (i >= 0) blockers.splice(i, 1); };
}
export function staticBlockers(): readonly StaticBlocker[] { return blockers; }

/** Axis-aligned box (optionally yaw-rotated) collider description. */
export interface BoxCollider { x: number; y: number; z: number; hx: number; hy: number; hz: number; yaw?: number; surface?: HitSurface; }

/** Ray vs a set of (yawed) boxes, brute force over a coarse bounding-circle reject. Good for a few hundred boxes. */
export function boxBlocker(boxes: readonly BoxCollider[]): StaticBlocker {
  return {
    raycast(ox, oy, oz, dx, dy, dz, maxT) {
      let best: RayHit | null = null;
      for (const b of boxes) {
        // Bounding sphere reject.
        const r = Math.hypot(b.hx, b.hy, b.hz);
        const cx = b.x - ox, cy = b.y - oy, cz = b.z - oz;
        const tc = cx * dx + cy * dy + cz * dz;
        if (tc < -r || tc > maxT + r) continue;
        const d2 = cx * cx + cy * cy + cz * cz - tc * tc; if (d2 > r * r) continue;
        const h = rayBox(ox - b.x, oy - b.y, oz - b.z, dx, dy, dz, b.hx, b.hy, b.hz, b.yaw ?? 0);
        if (h && h.t <= maxT && (!best || h.t < best.t)) { best = { ...h, surface: b.surface ?? 'wood' }; }
      }
      return best;
    },
  };
}

/** Ray (relative to the box centre) vs box with half extents and yaw. Returns entry t and world normal. */
export function rayBox(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, hx: number, hy: number, hz: number, yaw: number): { t: number; nx: number; ny: number; nz: number } | null {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  // world → box local (inverse yaw rotation; forward (sin,cos) convention)
  const lox = ox * c - oz * s, loz = ox * s + oz * c;
  const ldx = dx * c - dz * s, ldz = dx * s + dz * c;
  let t0 = -Infinity, t1 = Infinity, axis = -1, sign = 0;
  const o = [lox, oy, loz], d = [ldx, dy, ldz], h = [hx, hy, hz];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) { if (o[i] < -h[i] || o[i] > h[i]) return null; continue; }
    let ta = (-h[i] - o[i]) / d[i], tb = (h[i] - o[i]) / d[i];
    let sg = -1;
    if (ta > tb) { const tt = ta; ta = tb; tb = tt; sg = 1; }
    if (ta > t0) { t0 = ta; axis = i; sign = sg; }
    if (tb < t1) t1 = tb;
    if (t0 > t1) return null;
  }
  if (t1 < 0) return null;
  if (t0 < 0) return { t: 0, nx: -dx, ny: -dy, nz: -dz }; // started inside
  let nx = 0, ny = 0, nz = 0;
  if (axis === 0) nx = sign; else if (axis === 1) ny = sign; else nz = sign;
  // local → world normal
  const wx = nx * c + nz * s, wz = -nx * s + nz * c;
  return { t: t0, nx: wx, ny, nz: wz };
}
