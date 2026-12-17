/**
 * OWNER: gameplay worker. Ray tracing for bullets (server-authoritative hits, client cosmetic tracers / impacts).
 *
 * Targets: player hitboxes (body capsule + head sphere), boat hulls (open-topped hull box + deck plane + cabins),
 * terrain (sampleHeight raymarch + bisection), scatter colliders (tree trunks, boulders), water (wave surface),
 * and any registered static blockers (shared/sim/colliders.ts).
 */
import { caveMarchStep } from '../cave'; // cave4
import { BOATS, hullHalfBeam } from '../boats';
import { sampleHeight, surfaceAt } from '../world';
import { waveHeight } from '../waves';
import { collidersNear, type Collider } from '../scatter';
import { SIT_DROP, PLAYER } from './player';
import { localToWorld, unrotate, rotate, clamp, type Vec3 } from './math';
import { rayBox, staticBlockers, type HitSurface } from './colliders';
import type { BoatState, PlayerState } from './types';

export interface Hitbox {
  /** Capsule segment (world) and radius. */
  ax: number; ay: number; az: number; bx: number; by: number; bz: number; r: number;
  /** Head sphere. */
  hx: number; hy: number; hz: number; hr: number;
}

export type HitKind = 'none' | 'player' | 'boat' | 'terrain' | 'scatter' | 'water' | 'static';
export interface TraceHit {
  kind: HitKind;
  t: number;
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
  surface: HitSurface;
  /** Player or boat id. */
  id: number;
  head: boolean;
}

export interface TraceTarget { id: number; box: Hitbox; }
export interface TraceWorld {
  players: readonly TraceTarget[];
  boats: readonly BoatState[];
  /** Wave clock for the water surface. */
  waveT: number;
}

const tmp: Vec3 = [0, 0, 0];

/** Body heights (feet-relative) by posture. */
/** play7: posture heights into a scratch object (no allocation per hitbox). */
const PS = { body0: 0, body1: 0, head: 0 };
function posture(p: PlayerState, boats: Map<number, BoatState>): { body0: number; body1: number; head: number } {
  if (p.mode === 'swim') { PS.body0 = 0.6; PS.body1 = 1.15; PS.head = 1.42; return PS; }
  if (p.mode === 'seat') {
    const b = boats.get(p.boat); const s = b ? BOATS[b.type].seats[p.seat] : undefined;
    if (s?.pose === 'sit') { PS.body0 = SIT_DROP + 0.1; PS.body1 = SIT_DROP + 0.55; PS.head = SIT_DROP + 0.85; return PS; }
  }
  if (p.crouch) { PS.body0 = 0.3; PS.body1 = 0.78; PS.head = 1.12; return PS; }
  PS.body0 = 0.35; PS.body1 = 1.24; PS.head = 1.6; return PS;
}

/** World-space hitbox for a player state. */
export function playerHitbox(p: PlayerState, boats: Map<number, BoatState>, out?: Hitbox): Hitbox {
  const o = out ?? { ax: 0, ay: 0, az: 0, bx: 0, by: 0, bz: 0, r: 0.28, hx: 0, hy: 0, hz: 0, hr: 0.17 };
  const ps = posture(p, boats);
  const b = p.boat ? boats.get(p.boat) : undefined;
  if (b) {
    localToWorld(b, p.x, p.y + ps.body0, p.z, tmp); o.ax = tmp[0]; o.ay = tmp[1]; o.az = tmp[2];
    localToWorld(b, p.x, p.y + ps.body1, p.z, tmp); o.bx = tmp[0]; o.by = tmp[1]; o.bz = tmp[2];
    localToWorld(b, p.x, p.y + ps.head, p.z, tmp); o.hx = tmp[0]; o.hy = tmp[1]; o.hz = tmp[2];
  } else {
    o.ax = p.x; o.ay = p.y + ps.body0; o.az = p.z; o.bx = p.x; o.by = p.y + ps.body1; o.bz = p.z; o.hx = p.x; o.hy = p.y + ps.head; o.hz = p.z;
  }
  o.r = 0.28; o.hr = 0.17;
  return o;
}

/** Lerp two hitboxes (lag compensation between history ticks). */
export function lerpHitbox(a: Hitbox, b: Hitbox, f: number): Hitbox {
  const l = (x: number, y: number) => x + (y - x) * f;
  return { ax: l(a.ax, b.ax), ay: l(a.ay, b.ay), az: l(a.az, b.az), bx: l(a.bx, b.bx), by: l(a.by, b.by), bz: l(a.bz, b.bz), r: a.r,
    hx: l(a.hx, b.hx), hy: l(a.hy, b.hy), hz: l(a.hz, b.hz), hr: a.hr };
}

function raySphere(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, cx: number, cy: number, cz: number, r: number): number {
  const mx = ox - cx, my = oy - cy, mz = oz - cz;
  const b = mx * dx + my * dy + mz * dz; const c = mx * mx + my * my + mz * mz - r * r;
  if (c > 0 && b > 0) return -1;
  const disc = b * b - c; if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc); return t < 0 ? 0 : t;
}

/** Ray vs capsule (segment a-b, radius r). Returns t or -1. */
export function rayCapsule(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, h: Hitbox): number {
  // Closest approach between the ray and the segment, then a sphere test at the clamped segment point (2 iterations).
  const ux = h.bx - h.ax, uy = h.by - h.ay, uz = h.bz - h.az;
  const wx = ox - h.ax, wy = oy - h.ay, wz = oz - h.az;
  const a = dx * dx + dy * dy + dz * dz, b = dx * ux + dy * uy + dz * uz, c = ux * ux + uy * uy + uz * uz;
  const d = dx * wx + dy * wy + dz * wz, e = ux * wx + uy * wy + uz * wz;
  const den = a * c - b * b;
  let s = den > 1e-9 ? (a * e - b * d) / den : 0;
  s = clamp(s, 0, 1);
  let best = -1;
  for (let i = 0; i < 2; i++) {
    const t = raySphere(ox, oy, oz, dx, dy, dz, h.ax + ux * s, h.ay + uy * s, h.az + uz * s, h.r);
    if (t >= 0 && (best < 0 || t < best)) best = t;
    // refine: segment parameter nearest to the hit / closest ray point
    const tt = Math.max(0, t >= 0 ? t : -d / a);
    const px = ox + dx * tt - h.ax, py = oy + dy * tt - h.ay, pz = oz + dz * tt - h.az;
    s = clamp((px * ux + py * uy + pz * uz) / (c || 1), 0, 1);
  }
  return best;
}

/** Boat hull: sides of an open-topped box following the hull outline, the deck plane, and tall cabins. */
export function rayBoat(b: BoatState, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number): { t: number; nx: number; ny: number; nz: number; deck: boolean } | null {
  const def = BOATS[b.type];
  const R = Math.hypot(def.length / 2, def.beam / 2) + 3;
  const cx = b.x - ox, cy = b.y - oy, cz = b.z - oz; const tc = cx * dx + cy * dy + cz * dz;
  if (tc < -R || tc > maxT + R || cx * cx + cy * cy + cz * cz - tc * tc > R * R) return null;
  const lo = unrotate(b, ox - b.x, oy - b.y, oz - b.z, [0, 0, 0]);
  const ld = unrotate(b, dx, dy, dz, [0, 0, 0]);
  const top = def.deckY + Math.max(def.rail, 0.15);
  const bot = -def.draft - 0.1;
  const hl = def.length / 2;
  const hw = def.beam / 2;
  let best: { t: number; nx: number; ny: number; nz: number; deck: boolean } | null = null;
  const consider = (t: number, ln: Vec3, deck: boolean) => {
    if (t < 0 || t > maxT || (best && t >= best.t)) return;
    const wn = rotate(b, ln[0], ln[1], ln[2], [0, 0, 0]);
    best = { t, nx: wn[0], ny: wn[1], nz: wn[2], deck };
  };
  // Hull box (local, axis aligned): entry through a side/end face counts if within the hull's tapered outline.
  const h = rayBox(lo[0], lo[1] - (top + bot) / 2, lo[2], ld[0], ld[1], ld[2], hw, (top - bot) / 2, hl, 0);
  if (h) {
    if (h.ny > 0.5) {
      // Entered through the open top: the deck floor (or the far side's inner wall) stops it.
      if (Math.abs(ld[1]) > 1e-6) {
        const td = (def.deckY - lo[1]) / ld[1];
        const px = lo[0] + ld[0] * td, pz = lo[2] + ld[2] * td;
        if (td > 0 && Math.abs(pz) <= hl && Math.abs(px) <= hullHalfBeam(def, clamp(pz, -hl, hl))) consider(td, [0, 1, 0], true);
      }
    } else {
      // Side entry: march a little to find the tapered outline.
      for (let k = 0; k < 12; k++) {
        const t = h.t + k * 0.12;
        const px = lo[0] + ld[0] * t, py = lo[1] + ld[1] * t, pz = lo[2] + ld[2] * t;
        if (py > top || py < bot || Math.abs(pz) > hl + 0.01) break;
        if (Math.abs(px) <= hullHalfBeam(def, clamp(pz, -hl, hl)) + 0.02) { consider(t, [h.nx, h.ny, h.nz], false); break; }
      }
    }
  }
  // Cabins (deck obstacles taller than a crate).
  for (const o of def.obstacles) {
    if (o.hx < 0.5 || o.hz < 0.5) continue;
    const ch = 1.1;
    const hb = rayBox(lo[0] - o.x, lo[1] - (def.deckY + ch), lo[2] - o.z, ld[0], ld[1], ld[2], o.hx, ch, o.hz, 0);
    if (hb) consider(hb.t, [hb.nx, hb.ny, hb.nz], false);
  }
  return best;
}

const near: Collider[] = [];
const seen = new Set<Collider>();
/** Ray vs vertical cylinder. */
function rayCylinder(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, c: Collider): number {
  const mx = ox - c.x, mz = oz - c.z;
  const a = dx * dx + dz * dz; if (a < 1e-9) return -1;
  const b = mx * dx + mz * dz, cc = mx * mx + mz * mz - c.r * c.r;
  const disc = b * b - a * cc; if (disc < 0) return -1;
  let t = (-b - Math.sqrt(disc)) / a;
  if (t < 0) { if (cc < 0) t = 0; else return -1; }
  const y = oy + dy * t; if (y < c.y0 || y > c.y1) return -1;
  return t;
}

function terrainSurface(x: number, z: number): HitSurface { return surfaceAt(x, z).rocky > 0.45 ? 'rock' : 'sand'; }

export interface TraceOpts {
  /** Player id to ignore (the shooter). */
  ignore?: number;
  /** Boat id whose hull is ignored (the shooter's own deck when firing over the rail). */
  ignoreBoat?: number;
  /** Skip players entirely (e.g. camera / LOS checks). */
  noPlayers?: boolean;
}

/**
 * Trace a normalised ray (o, d) up to maxT. Returns the nearest hit (kind 'none' with t = maxT if nothing).
 * Water stops bullets at the surface (impact splash).
 */
export function traceRay(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number, world: TraceWorld, opts: TraceOpts = {}): TraceHit {
  const hit: TraceHit = { kind: 'none', t: maxT, x: ox + dx * maxT, y: oy + dy * maxT, z: oz + dz * maxT, nx: -dx, ny: -dy, nz: -dz, surface: 'sand', id: 0, head: false };
  const set = (kind: HitKind, t: number, nx: number, ny: number, nz: number, surface: HitSurface, id = 0, head = false) => {
    if (t >= hit.t) return;
    hit.kind = kind; hit.t = t; hit.nx = nx; hit.ny = ny; hit.nz = nz; hit.surface = surface; hit.id = id; hit.head = head;
  };

  // 1. Terrain + water: march with an adaptive step, refine by bisection.
  {
    let kind: 'terrain' | 'water' = 'terrain';
    /** Signed clearance above the nearer of ground / water; sets `kind` to what is in the way when negative. */
    const above = (tt: number): number => {
      const x = ox + dx * tt, y = oy + dy * tt, z = oz + dz * tt;
      const g = sampleHeight(x, z); const w = waveHeight(x, z, world.waveT);
      if (g >= w) { kind = 'terrain'; return y - g; }
      if (y - g < 0) { kind = 'terrain'; return y - g; }
      kind = 'water'; return y - w;
    };
    let t = 0; let c = above(0);
    if (c >= 0) {
      let prevT = 0;
      while (t < maxT) {
        prevT = t;
        t = Math.min(maxT, t + Math.min(clamp(c * 0.6, 0.3, 6), caveMarchStep(ox + dx * t, oz + dz * t))); // cave4: thin rock between cave voids
        c = above(t);
        if (c < 0) break;
        if (t >= maxT) break;
      }
      if (c < 0) {
        let lo = prevT, hi = t;
        for (let i = 0; i < 14; i++) { const mid = (lo + hi) / 2; if (above(mid) < 0) hi = mid; else lo = mid; }
        above(hi);
        const x = ox + dx * hi, z = oz + dz * hi;
        if (kind === 'terrain') {
          const e = 0.4; const gx = (sampleHeight(x + e, z) - sampleHeight(x - e, z)) / (2 * e), gz = (sampleHeight(x, z + e) - sampleHeight(x, z - e)) / (2 * e);
          const nl = Math.hypot(gx, 1, gz);
          set('terrain', hi, -gx / nl, 1 / nl, -gz / nl, terrainSurface(x, z));
        } else set('water', hi, 0, 1, 0, 'water');
      }
    }
  }

  // 2. Scatter colliders along the ray (query every 24 m with a 14 m radius).
  seen.clear();
  for (let s = 0; s < hit.t + 12; s += 24) {
    const qx = ox + dx * s, qz = oz + dz * s;
    collidersNear(qx, qz, 14, near);
    for (const c of near) {
      if (seen.has(c)) continue; seen.add(c);
      const t = rayCylinder(ox, oy, oz, dx, dy, dz, c);
      if (t >= 0 && t < hit.t) {
        const x = ox + dx * t, z = oz + dz * t; const nl = Math.hypot(x - c.x, z - c.z) || 1;
        set('scatter', t, (x - c.x) / nl, 0, (z - c.z) / nl, c.kind === 'boulder' || c.kind === 'beach_rock' ? 'rock' : 'wood');
      }
    }
  }

  // 3. Static structures.
  for (const sb of staticBlockers()) {
    const h = sb.raycast(ox, oy, oz, dx, dy, dz, hit.t);
    if (h && h.t < hit.t) set('static', h.t, h.nx, h.ny, h.nz, h.surface);
  }

  // 4. Boats.
  for (const b of world.boats) {
    if (b.id === opts.ignoreBoat) continue;
    const h = rayBoat(b, ox, oy, oz, dx, dy, dz, hit.t);
    if (h) set('boat', h.t, h.nx, h.ny, h.nz, b.type === 'tug' && !h.deck ? 'metal' : 'wood', b.id);
  }

  // 5. Players (head first so a head behind the shoulder line still counts as the nearer).
  if (!opts.noPlayers) {
    for (const p of world.players) {
      if (p.id === opts.ignore) continue;
      const h = p.box;
      const th = raySphere(ox, oy, oz, dx, dy, dz, h.hx, h.hy, h.hz, h.hr);
      const tb = rayCapsule(ox, oy, oz, dx, dy, dz, h);
      let t = -1, head = false;
      if (th >= 0 && (tb < 0 || th <= tb + 0.05)) { t = th; head = true; } else if (tb >= 0) t = tb;
      if (t >= 0 && t < hit.t) {
        const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
        set('player', t, -dx, -dy, -dz, 'flesh', p.id, head);
        hit.x = x; hit.y = y; hit.z = z;
      }
    }
  }
  hit.x = ox + dx * hit.t; hit.y = oy + dy * hit.t; hit.z = oz + dz * hit.t;
  return hit;
}

/** Height of the player's eyes above their feet for a standing pose (for LOS checks). */
export const EYE = PLAYER.eye;
