/**
 * OWNER: gameplay worker (integration). Static structure collision for the deterministic sim: the POI layout's
 * oriented boxes / ramps / cylinders (shared/pois.ts) as walkable ground, walls, ceilings, boat obstacles and ray
 * blockers (bullets + camera boom via shared/sim/colliders.ts).
 *
 * Own spatial hash (8 m cells, stamp de-duplication, no allocation per query) so the per-tick cost stays tiny on
 * the server: a player query touches one to four cells.
 */
import { getStaticColliders, type StaticCollider, type SurfaceMat } from '../pois';
import { registerStaticBlocker, type HitSurface, type RayHit } from './colliders';
import { caveRoofTop, caveCeilingAt, rayCaveRoof, roofHit, CAVE_ROOF_COLLIDER } from './caveRoof'; // cave4

interface SC {
  box: boolean;
  x: number; z: number;
  /** cos / sin of the box yaw (box-local lx = dx*cs - dz*sn, lz = dx*sn + dz*cs). */
  cs: number; sn: number;
  hx: number; hz: number; r: number;
  y0: number; y1: number;
  /** Ramp top at local -hz (ya) and +hz (yb); slope k = (yb - ya) / (2 hz). */
  ramp: boolean; ya: number; k: number;
  walk: boolean;
  /** Footprint bounding radius. */
  br: number;
  surface: HitSurface;
  stamp: number;
  src: StaticCollider;
}

const CELL = 8;
const grid = new Map<number, SC[]>();
const key = (i: number, j: number) => (i + 2048) * 4096 + (j + 2048);
const ALL: SC[] = [];
let stampN = 0;

function matSurface(m: SurfaceMat): HitSurface { return m === 'stone' || m === 'rock' ? 'rock' : m === 'metal' ? 'metal' : m === 'sand' ? 'sand' : 'wood'; }

function makeSC(c: StaticCollider): SC {
  const box = c.shape === 'box';
  const s: SC = {
    box, x: c.x, z: c.z, cs: box ? Math.cos(c.rot) : 1, sn: box ? Math.sin(c.rot) : 0,
    hx: box ? c.hx : 0, hz: box ? c.hz : 0, r: box ? 0 : c.r, y0: c.y0, y1: c.y1,
    ramp: box && !!c.ramp, ya: box && c.ramp ? c.ramp[0] : 0, k: box && c.ramp ? (c.ramp[1] - c.ramp[0]) / (2 * c.hz) : 0,
    walk: c.walk, br: box ? Math.hypot(c.hx, c.hz) : c.r, surface: matSurface(c.mat), stamp: 0, src: c,
  };
  return s;
}
function cellsOf(s: SC, each: (k: number) => void): void {
  const i0 = Math.floor((s.x - s.br) / CELL), i1 = Math.floor((s.x + s.br) / CELL), j0 = Math.floor((s.z - s.br) / CELL), j1 = Math.floor((s.z + s.br) / CELL);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) each(key(i, j));
}
function insertSC(s: SC): void { cellsOf(s, (k) => { let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(s); }); }
function removeSC(s: SC): void { cellsOf(s, (k) => { const a = grid.get(k); if (!a) return; const i = a.indexOf(s); if (i >= 0) a.splice(i, 1); }); }
for (const c of getStaticColliders()) { const s = makeSC(c); ALL.push(s); insertSC(s); }

// ───────────────────────── dynamic structures (built base walls / gate) ─────────────────────────
/**
 * Runtime structures that join the static set (movement, boats, bullets, camera, LOS): one keyed group per id.
 * Idempotent: setting the same id + key again is a no-op, so a client and an in-browser server that share this module
 * (offline play) register each group once, and prediction sees exactly what the server simulates.
 */
const dynamic = new Map<string, { key: string; list: SC[] }>();
export function setDynamicColliders(id: string, key: string, cols: readonly StaticCollider[]): void {
  const cur = dynamic.get(id);
  if (cur && cur.key === key) return;
  if (cur) for (const s of cur.list) removeSC(s);
  if (!cols.length) { dynamic.delete(id); return; }
  const list = cols.map(makeSC); for (const s of list) insertSC(s);
  dynamic.set(id, { key, list });
}
/** Remove every dynamic group (or the ones whose id starts with `prefix`). */
export function clearDynamicColliders(prefix = ''): void {
  for (const [id, g] of [...dynamic]) if (id.startsWith(prefix)) { for (const s of g.list) removeSC(s); dynamic.delete(id); }
}
export function dynamicColliderCount(prefix = ''): number { let n = 0; for (const [id, g] of dynamic) if (id.startsWith(prefix)) n += g.list.length; return n; }

const q: SC[] = [];
/** Colliders whose cells touch the AABB [x0,x1]x[z0,z1] (appended to `out`, de-duplicated by stamp). */
function gather(x0: number, z0: number, x1: number, z1: number, out: SC[], fresh = true): SC[] {
  if (fresh) { out.length = 0; stampN++; }
  const i0 = Math.floor(x0 / CELL), i1 = Math.floor(x1 / CELL), j0 = Math.floor(z0 / CELL), j1 = Math.floor(z1 / CELL);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const a = grid.get(key(i, j)); if (!a) continue;
    for (const s of a) { if (s.stamp !== stampN) { s.stamp = stampN; out.push(s); } }
  }
  return out;
}

/** Top of the ramp / box at box-local z (clamped into the footprint). */
function topAtLocal(s: SC, lz: number): number {
  if (!s.ramp) return s.y1;
  const z = lz < -s.hz ? -s.hz : lz > s.hz ? s.hz : lz;
  return s.ya + s.k * (z + s.hz);
}

/** Distance from (x,z) to the collider's footprint (0 inside), and the top surface height at the closest point. */
let fpTop = 0;
function footprintDist(s: SC, x: number, z: number): number {
  const dx = x - s.x, dz = z - s.z;
  if (!s.box) { fpTop = s.y1; return Math.max(0, Math.hypot(dx, dz) - s.r); }
  const lx = dx * s.cs - dz * s.sn, lz = dx * s.sn + dz * s.cs;
  const ex = Math.abs(lx) - s.hx, ez = Math.abs(lz) - s.hz;
  fpTop = topAtLocal(s, lz);
  return Math.hypot(Math.max(ex, 0), Math.max(ez, 0));
}

/**
 * Highest walkable structure top under a foot disc of radius `footR` at (x, z) that is at most `stepUp` above
 * `yFeet` (docks, decks, boardwalks, wall walks, ramps / stairs). -Infinity if none.
 */
export function structureGround(x: number, z: number, yFeet: number, stepUp: number, footR = 0.2): number {
  let best = -Infinity;
  const lim = yFeet + stepUp;
  for (const s of gather(x - footR, z - footR, x + footR, z + footR, q)) {
    if (!s.walk || s.y1 < best || s.y0 > lim) continue;
    if (footprintDist(s, x, z) > footR) continue;
    if (fpTop <= lim && fpTop > best) best = fpTop;
  }
  const rt = caveRoofTop(x, z); if (rt > best && rt <= lim) best = rt; // cave4: the summit over the cave
  return best;
}

/** Lowest structure underside above the head: the bottom of anything overlapping (x, z, r) between yFrom and yTo. */
export function structureCeiling(x: number, z: number, r: number, yFrom: number, yTo: number): number {
  let best = Infinity;
  for (const s of gather(x - r, z - r, x + r, z + r, q)) {
    if (s.y0 <= yFrom || s.y0 > yTo || s.y0 >= best) continue;
    if (footprintDist(s, x, z) >= r) continue;
    best = s.y0;
  }
  const cc = caveCeilingAt(x, z); if (cc > yFrom && cc <= yTo && cc < best) best = cc; // cave4: cave ceiling
  return best;
}

/** Result of resolveBody: corrected position + the summed push direction (zero if nothing was hit). */
export const bodyOut = { x: 0, z: 0, nx: 0, nz: 0, hit: false };

/**
 * Push a vertical body (circle r, feet y0, head y1) out of solid structure. Anything whose top at the contact point
 * is at most `stepUp` above the feet is ground (walked onto), not a wall. Writes `bodyOut`.
 */
export function resolveBody(x: number, z: number, r: number, y0: number, y1: number, stepUp: number): typeof bodyOut {
  const ox = x, oz = z;
  let hit = false;
  for (let iter = 0; iter < 3; iter++) {
    let moved = false;
    for (const s of gather(x - r - 0.1, z - r - 0.1, x + r + 0.1, z + r + 0.1, q)) {
      if (s.y0 >= y1) continue;
      if (!s.box) {
        if (s.y1 <= y0 + stepUp) continue;
        const dx = x - s.x, dz = z - s.z; const d = Math.hypot(dx, dz); const m = s.r + r;
        if (d >= m) continue;
        const ux = d > 1e-6 ? dx / d : 1, uz = d > 1e-6 ? dz / d : 0;
        x = s.x + ux * m; z = s.z + uz * m; moved = true;
        continue;
      }
      const dx = x - s.x, dz = z - s.z;
      const lx = dx * s.cs - dz * s.sn, lz = dx * s.sn + dz * s.cs;
      if (Math.abs(lx) >= s.hx + r || Math.abs(lz) >= s.hz + r) continue;
      const qx = lx < -s.hx ? -s.hx : lx > s.hx ? s.hx : lx, qz = lz < -s.hz ? -s.hz : lz > s.hz ? s.hz : lz;
      if (topAtLocal(s, qz) <= y0 + stepUp) continue;
      let ex = lx - qx, ez = lz - qz; const d = Math.hypot(ex, ez);
      if (d >= r) continue;
      let nlx: number, nlz: number;
      if (d < 1e-6) { // centre inside the footprint: leave through the nearest side
        const px = s.hx - Math.abs(lx), pz = s.hz - Math.abs(lz);
        if (px < pz) { nlx = (lx >= 0 ? 1 : -1) * (s.hx + r); nlz = lz; } else { nlx = lx; nlz = (lz >= 0 ? 1 : -1) * (s.hz + r); }
      } else { ex /= d; ez /= d; nlx = qx + ex * r; nlz = qz + ez * r; }
      // local -> world: wx = lx*cs + lz*sn, wz = -lx*sn + lz*cs
      x = s.x + nlx * s.cs + nlz * s.sn; z = s.z - nlx * s.sn + nlz * s.cs; moved = true;
    }
    if (!moved) break;
    hit = true;
  }
  bodyOut.x = x; bodyOut.z = z; bodyOut.hit = hit;
  const px = x - ox, pz = z - oz; const pl = Math.hypot(px, pz);
  bodyOut.nx = pl > 1e-9 ? px / pl : 0; bodyOut.nz = pl > 1e-9 ? pz / pl : 0;
  return bodyOut;
}

/** True if a vertical body at (x, z) overlaps any solid structure (same rules as resolveBody). */
export function bodyBlocked(x: number, z: number, r: number, y0: number, y1: number, stepUp: number): boolean {
  const o = resolveBody(x, z, r, y0, y1, stepUp);
  return o.hit;
}

// ───────────────────────── boats ─────────────────────────
/**
 * Boat hull circles vs structure: anything reaching into the band from the keel to well above the gunwale blocks
 * (docks and landings block even though they have no modelled piles; high rig decks and the arch roof do not).
 * Returns the push (x, z) to apply and the unit normal; `null` if clear.
 */
export function boatStaticPush(cx: number, cz: number, r: number, yKeel: number, yTop: number): { px: number; pz: number; nx: number; nz: number } | null {
  let x = cx, z = cz;
  let any = false;
  for (const s of gather(x - r - 0.1, z - r - 0.1, x + r + 0.1, z + r + 0.1, q)) {
    if (s.y1 <= yKeel || s.y0 >= yTop) continue;
    if (!s.box) {
      const dx = x - s.x, dz = z - s.z; const d = Math.hypot(dx, dz); const m = s.r + r;
      if (d >= m) continue;
      const ux = d > 1e-6 ? dx / d : 1, uz = d > 1e-6 ? dz / d : 0; x = s.x + ux * m; z = s.z + uz * m; any = true; continue;
    }
    const dx = x - s.x, dz = z - s.z;
    const lx = dx * s.cs - dz * s.sn, lz = dx * s.sn + dz * s.cs;
    if (Math.abs(lx) >= s.hx + r || Math.abs(lz) >= s.hz + r) continue;
    const qx = lx < -s.hx ? -s.hx : lx > s.hx ? s.hx : lx, qz = lz < -s.hz ? -s.hz : lz > s.hz ? s.hz : lz;
    let ex = lx - qx, ez = lz - qz; const d = Math.hypot(ex, ez);
    if (d >= r) continue;
    let nlx: number, nlz: number;
    if (d < 1e-6) {
      const px = s.hx - Math.abs(lx), pz = s.hz - Math.abs(lz);
      if (px < pz) { nlx = (lx >= 0 ? 1 : -1) * (s.hx + r); nlz = lz; } else { nlx = lx; nlz = (lz >= 0 ? 1 : -1) * (s.hz + r); }
    } else { ex /= d; ez /= d; nlx = qx + ex * r; nlz = qz + ez * r; }
    x = s.x + nlx * s.cs + nlz * s.sn; z = s.z - nlx * s.sn + nlz * s.cs; any = true;
  }
  if (!any) return null;
  const px = x - cx, pz = z - cz; const pl = Math.hypot(px, pz) || 1;
  return { px, pz, nx: px / pl, nz: pz / pl };
}

// ───────────────────────── rays ─────────────────────────
const rayHit = { t: 0, nx: 0, ny: 0, nz: 0 };
/** Ray (unit or not) vs one collider: entry t (in units of |d|) and world normal into rayHit, or false. */
function rayOne(s: SC, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number): boolean {
  if (!s.box) {
    const fx = ox - s.x, fz = oz - s.z; const a = dx * dx + dz * dz;
    let t0 = -Infinity, t1 = Infinity, axis = 0; // 0 side, 1 y
    if (a < 1e-12) { if (fx * fx + fz * fz > s.r * s.r) return false; }
    else {
      const b = fx * dx + fz * dz, c = fx * fx + fz * fz - s.r * s.r; const disc = b * b - a * c;
      if (disc < 0) return false; const sq = Math.sqrt(disc); t0 = (-b - sq) / a; t1 = (-b + sq) / a;
    }
    let ny = 0;
    if (Math.abs(dy) < 1e-12) { if (oy < s.y0 || oy > s.y1) return false; }
    else {
      let a2 = (s.y0 - oy) / dy, b2 = (s.y1 - oy) / dy; let sg = -1;
      if (a2 > b2) { const tt = a2; a2 = b2; b2 = tt; sg = 1; }
      if (a2 > t0) { t0 = a2; axis = 1; ny = sg; }
      if (b2 < t1) t1 = b2;
    }
    if (t0 > t1 || t1 < 0 || t0 > maxT) return false;
    if (t0 < 0) { rayHit.t = 0; rayHit.nx = -dx; rayHit.ny = -dy; rayHit.nz = -dz; return true; }
    rayHit.t = t0;
    if (axis === 1) { rayHit.nx = 0; rayHit.ny = ny; rayHit.nz = 0; }
    else { const hx = fx + dx * t0, hz = fz + dz * t0; const l = Math.hypot(hx, hz) || 1; rayHit.nx = hx / l; rayHit.ny = 0; rayHit.nz = hz / l; }
    return true;
  }
  const rx = ox - s.x, rz = oz - s.z;
  const lx = rx * s.cs - rz * s.sn, lz = rx * s.sn + rz * s.cs;
  const ldx = dx * s.cs - dz * s.sn, ldz = dx * s.sn + dz * s.cs;
  let t0 = -Infinity, t1 = Infinity;
  let nlx = 0, nly = 0, nlz = 0;
  // x slab
  if (Math.abs(ldx) < 1e-12) { if (lx < -s.hx || lx > s.hx) return false; }
  else { let a = (-s.hx - lx) / ldx, b = (s.hx - lx) / ldx; let sg = -1; if (a > b) { const t = a; a = b; b = t; sg = 1; } if (a > t0) { t0 = a; nlx = sg; nly = 0; nlz = 0; } if (b < t1) t1 = b; }
  // y slab
  if (Math.abs(dy) < 1e-12) { if (oy < s.y0 || oy > s.y1) return false; }
  else { let a = (s.y0 - oy) / dy, b = (s.y1 - oy) / dy; let sg = -1; if (a > b) { const t = a; a = b; b = t; sg = 1; } if (a > t0) { t0 = a; nlx = 0; nly = sg; nlz = 0; } if (b < t1) t1 = b; }
  // z slab
  if (Math.abs(ldz) < 1e-12) { if (lz < -s.hz || lz > s.hz) return false; }
  else { let a = (-s.hz - lz) / ldz, b = (s.hz - lz) / ldz; let sg = -1; if (a > b) { const t = a; a = b; b = t; sg = 1; } if (a > t0) { t0 = a; nlx = 0; nly = 0; nlz = sg; } if (b < t1) t1 = b; }
  if (s.ramp) { // below the sloped top: (y - ya) - k (z + hz) <= 0
    const f0 = (oy - s.ya) - s.k * (lz + s.hz), f1 = dy - s.k * ldz;
    if (Math.abs(f1) < 1e-12) { if (f0 > 0) return false; }
    else {
      const tp = -f0 / f1;
      if (f1 > 0) { if (tp < t1) t1 = tp; }
      else if (tp > t0) { t0 = tp; const l = Math.hypot(1, s.k); nlx = 0; nly = 1 / l; nlz = -s.k / l; }
    }
  }
  if (t0 > t1 || t1 < 0 || t0 > maxT) return false;
  if (t0 < 0) { rayHit.t = 0; rayHit.nx = -dx; rayHit.ny = -dy; rayHit.nz = -dz; return true; }
  rayHit.t = t0;
  rayHit.nx = nlx * s.cs + nlz * s.sn; rayHit.ny = nly; rayHit.nz = -nlx * s.sn + nlz * s.cs;
  return true;
}

const rq: SC[] = [];
/** Nearest structure hit along o + d t, t in [0, maxT]. Walks the ray in 16 m chunks (early out on the first hit). */
export function raycastStructures(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number): (RayHit & { src: StaticCollider }) | null {
  const len = Math.hypot(dx, dz);
  const CH = 16;
  const chunkT = len > 1e-9 ? CH / len : maxT;
  let bestT = Infinity; let best: SC | null = null; let bnx = 0, bny = 0, bnz = 0;
  stampN++;
  for (let ta = 0; ta <= maxT; ta += chunkT) {
    if (bestT < ta) break;
    const tb = Math.min(maxT, ta + chunkT);
    const xa = ox + dx * ta, za = oz + dz * ta, xb = ox + dx * tb, zb = oz + dz * tb;
    rq.length = 0;
    gather(Math.min(xa, xb) - 0.5, Math.min(za, zb) - 0.5, Math.max(xa, xb) + 0.5, Math.max(za, zb) + 0.5, rq, false);
    for (const s of rq) {
      if (rayOne(s, ox, oy, oz, dx, dy, dz, Math.min(maxT, bestT)) && rayHit.t < bestT) { bestT = rayHit.t; best = s; bnx = rayHit.nx; bny = rayHit.ny; bnz = rayHit.nz; }
    }
    if (tb >= maxT) break;
  }
  // cave4: the rock over The Hollow's cave
  if (rayCaveRoof(ox, oy, oz, dx, dy, dz, Math.min(maxT, bestT)) && roofHit.t < bestT) {
    return { t: roofHit.t, surface: 'rock', nx: roofHit.nx, ny: roofHit.ny, nz: roofHit.nz, src: CAVE_ROOF_COLLIDER };
  }
  if (!best) return null;
  return { t: bestT, surface: best.surface, nx: bnx, ny: bny, nz: bnz, src: best.src };
}

/** Bullets (shared/sim/hitscan.ts) and the client camera boom both see structures through the blocker registry. */
registerStaticBlocker({ raycast: (ox, oy, oz, dx, dy, dz, maxT) => raycastStructures(ox, oy, oz, dx, dy, dz, maxT) });

export const STATIC_COLLIDER_COUNT = ALL.length;
