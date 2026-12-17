/**
 * cave4 — THE HOLLOW underground (GDD §4). OWNER: cave worker.
 *
 * A cave network under The Hollow: five entrances (Sea Arch channel, Summit Sinkhole shaft, Mine Adit, Ravine Crack,
 * Smugglers' Stair) converging on a ~130 m cavern with an underground lagoon, a smugglers' dock, rock shelves joined
 * by a rope bridge and a timber walkway, a marksman ledge and the Quartermaster's fortified den.
 *
 * The cave is 2.5D, which keeps every gameplay system exact and cheap:
 *  - a void footprint (2D signed distance `dV`, negative inside), a floor heightfield `F` and a ceiling heightfield
 *    `C`, baked once on a 1 m grid (pure function of this file, no world import: shared/world.ts imports it);
 *  - shared/world.ts carves the terrain with `caveCarve()`: inside the void the terrain IS the cave floor, so players,
 *    bots, nav, boats, swimming, bullets (terrain march) and loot all see the floor with no special cases;
 *  - the rock above the cave (from C up to the original mountain surface, `terrainTopHeight`) is the "roof":
 *    shared/sim/caveRoof.ts makes it walkable on top, a ceiling below, and solid for rays;
 *  - the client renders the void boundary as a surface-nets mesh (client/src/render/caveMesh.ts) and cuts the
 *    terrain mesh where the void reaches the surface (entrances, the sinkhole shaft).
 *
 * Walls: the terrain blends from the floor up to the mountain between dV WALL_IN and WALL_OUT, so bodies stop at
 * about dV -0.4; the rendered wall (client caveMesh) sits at dV ≥ -0.05 (its noise only pushes rock outward), so the
 * camera never sees past it.
 */
import { Noise2D } from './noise';
import type { BotRole, LootKind, SurfaceMat } from './pois';

// ───────────────────────── grid ─────────────────────────
export const CAVE_X0 = -190, CAVE_Z0 = -120, CAVE_X1 = 170, CAVE_Z1 = 104;
export const CAVE_RES = 1;
const NX = Math.round((CAVE_X1 - CAVE_X0) / CAVE_RES) + 1, NZ = Math.round((CAVE_Z1 - CAVE_Z0) / CAVE_RES) + 1;
export const CAVE_NX = NX, CAVE_NZ = NZ;
/** Physical wall: terrain goes from the floor (dV <= WALL_IN) to the mountain (dV >= WALL_OUT). */
export const WALL_IN = -0.2, WALL_OUT = 0.35;

const nz = new Noise2D(4404);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const sstep = (a: number, b: number, v: number) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
function smin(a: number, b: number, k: number): number { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; }
function smax(a: number, b: number, k: number): number { return -smin(-a, -b, k); }

// ───────────────────────── authored layout (world metres; The Hollow sits at the origin, rot 0) ─────────────────────────
/** Void primitive params: floor reference, wall height (hMin) rising to hMax over w metres in from the wall, floor bank at the walls. */
interface Params { hMin: number; hMax: number; w: number; bank: number; }
interface Hall extends Params { x: number; z: number; rx: number; rz: number; rot: number; floor: number; }
/** Tunnel polyline: [x, z, floor y, radius (m, void half width)]. */
interface Tunnel extends Params { id: string; pts: [number, number, number, number][]; }

const HALL: Params = { hMin: 15, hMax: 40, w: 20, bank: 2.2 };
export const CAVE_HALLS: Hall[] = [
  { x: 8, z: -6, rx: 60, rz: 45, rot: 0.18, floor: 3, ...HALL },           // the great cavern
  { x: 44, z: -42, rx: 27, rz: 19, rot: -0.45, floor: 4, ...HALL, hMax: 26 }, // NE bay: the Quartermaster's den
  { x: -40, z: 18, rx: 24, rz: 21, rot: 0.3, floor: 3, ...HALL, hMax: 28 },  // SW bay: smugglers' camp
  { x: -28, z: -40, rx: 21, rz: 15, rot: -0.5, floor: 3, ...HALL, hMax: 24 }, // NW bay: under the ravine crack
  { x: -57, z: 1, rx: 10, rz: 17, rot: 0.1, floor: 12, hMin: 9, hMax: 22, w: 8, bank: 1.2 },   // west gallery: balcony + marksman ledge
  { x: 65, z: -9, rx: 9, rz: 25, rot: 0.15, floor: 11, hMin: 8, hMax: 20, w: 7, bank: 1.2 },    // east gallery: the shelf where the adit arrives
  { x: -131, z: 46, rx: 7.5, rz: 5, rot: 0.35, floor: 1.0, hMin: 3.6, hMax: 5.6, w: 2, bank: 0.3 }, // smugglers' store room off the stair tunnel
];

const ADIT: Params = { hMin: 3.3, hMax: 4.4, w: 1.0, bank: 0.25 };
const ROCKT: Params = { hMin: 3.2, hMax: 5.6, w: 1.6, bank: 0.5 };
export const CAVE_TUNNELS: Tunnel[] = [
  // Sea Arch channel: continues the roofed tunnel (shared/pois.ts '@tunnel', open end at z 87) north into the lagoon
  { id: 'sea', pts: [[30, 94, -5, 10.4], [30, 80, -5, 10.2], [29, 66, -5, 11], [24, 46, -5, 13]], hMin: 7.5, hMax: 17.5, w: 3, bank: 2 },
  // Mine Adit (east ledge, y 3): rail tunnel with a bend and a collapse, plus a parallel side gallery (loop)
  { id: 'adit', pts: [[157, 18, 3, 3.0], [140, 18, 3.2, 3.0], [124, 14, 4.2, 3.2], [110, 6, 5.4, 3.0], [100, 1, 6.6, 3.0], [88, -6, 8.2, 3.2], [77, -14, 10, 3.3], [69, -17, 11, 3.6]], ...ADIT },
  { id: 'gallery', pts: [[124, 14, 4.2, 2.6], [119, 0, 4.6, 2.7], [108, -10, 6, 2.9], [96, -12, 7.4, 2.7], [88, -6, 8.2, 2.8]], ...ADIT, hMin: 3.0, hMax: 3.8 },
  // Ravine Crack (north): from the ravine floor (y ~33) east then south down a tight squeeze to the NW ledge
  { id: 'ravine', pts: [[-10, -103.5, 32.6, 2.8], [-1, -102, 32.2, 2.6], [7, -95, 30.4, 2.3], [9, -86, 27.2, 2.05], [6, -77, 23.6, 2.15], [-2, -69, 19.4, 2.4], [-11, -62, 15, 2.6], [-18, -56, 11.8, 2.9], [-22, -51, 10, 3.2]], ...ROCKT },
  // Smugglers' Stair (west): door behind the waterfall, a store gallery, a carved stair up to the west balcony
  { id: 'stair', pts: [[-187, 33.6, 1.4, 1.7], [-182, 34.6, 0.7, 2.0], [-179, 36, 0.5, 2.5], [-162, 37, 0.6, 2.5], [-147, 42, 0.8, 2.4], [-132, 46, 1.0, 3.4], [-118, 39, 1.2, 2.4], [-104, 27, 7.6, 2.2], [-91, 16, 9.4, 2.3], [-76, 9, 11.4, 2.5], [-62, 8, 12, 3]], ...ROCKT },
];

/** Underground lagoon (water 0, bed -5): polyline [x, z, radius] from the sea channel to the sinkhole pool. */
const LAGOON: [number, number, number][] = [[30, 70, 10], [26, 50, 12], [21, 32, 15], [13, 12, 15], [6, -8, 13], [4, -22, 10.5], [5, -30, 8]];
export const LAGOON_BED = -5;
/** Sinkhole shaft: centre (x, z) and radius; it opens in the summit sinkhole floor (y ~66) and drops into the lagoon. */
export const CAVE_SHAFT = { x: 4, z: -23.3, r: 4.8 }; // art6: wider (3.4 -> 4.8) so the sky reads from the pool
/** Low rock lip + underwater sill across the sea channel: rafts, skiffs and runners pass, trawlers and tugs don't. */
export const CAVE_LIP = { z: 74, x0: 19, x1: 41, y0: 2.1, sill: -0.72 };

/** Raised terraces: [shape, height]. Shape = ellipse (x, z, rx, rz, rot) or capsule polyline (pts, r). */
type Terr = { h: number; e?: [number, number, number, number, number]; c?: [number, number][]; r?: number };
const TERRACES: Terr[] = [
  { h: 11, c: [[66, -30], [70, -14], [66, 4], [60, 14]], r: 6.5 },        // east shelf (adit arrives here)
  { h: 8, e: [46, -44, 17, 11, -0.45] },                                    // den platform
  { h: 11, e: [34, -4, 6.5, 5.5, 0.3] },                                    // east bridge pillar
  { h: 11, e: [-12, 2, 6.5, 6, 0.2] },                                      // west bridge spur
  { h: 12, c: [[-62, -4], [-60, 8], [-56, 16]], r: 6 },                     // west balcony (Smugglers' Stair arrives here)
  { h: 19.5, e: [-60.5, -10.5, 4.4, 3.8, 0.1] },                             // marksman ledge
  { h: 10, e: [-24, -50, 10, 7, -0.4] },                                    // NW ledge (Ravine Crack arrives here)
];
const TERR_PTS = TERRACES.map((t) => (t.c ? t.c.map(([a, b]) => [a, b, 0, t.r!]) : null));
/** Ramps: a (x, z, y) -> b (x, z, y), half width. */
const RAMPS: [[number, number, number], [number, number, number], number][] = [
  [[60, 18, 11], [47, 22, 4.2], 2.4],     // east shelf -> east floor (south end)
  [[57, -32, 11], [52, -38, 8], 2.2],     // east shelf -> den platform
  [[33, -36, 8], [27, -27, 3.6], 2.3],    // den platform -> north causeway (den gate)
  [[39, 2, 11], [47, 10, 4.2], 2.0],      // east pillar -> east floor
  [[-16, 9, 11], [-27, 14, 3.2], 2.0],    // west spur -> west floor
  [[-51, 17, 12], [-42, 24, 3.2], 2.2],   // west balcony -> SW bay floor
  [[-17, -45, 10], [-8, -38, 3.4], 2.2],  // NW ledge -> north causeway
  [[7.5, 37.2, -1.6], [0, 38.6, 3.4], 2.3], // slipway: lagoon -> camp bank (swimmers climb out)
  [[7, -31, -1.6], [7, -37.5, 3.4], 2.3],  // slipway: sinkhole pool -> north causeway
];

// ───────────────────────── geometry helpers ─────────────────────────
function sdEll(cx: number, cz: number, rx: number, rz: number, rot: number, px: number, pz: number): number {
  let x = px - cx, z = pz - cz;
  if (rot) { const c = Math.cos(rot), s = Math.sin(rot); const tx = x * c + z * s; z = -x * s + z * c; x = tx; }
  const ax = Math.abs(x), az = Math.abs(z);
  if (rx === rz) return Math.hypot(x, z) - rx;
  { const lb = Math.hypot(x, z) - Math.max(rx, rz); if (lb > 12) return lb; } // far: a lower bound is all callers need
  let tx = 0.70710678, ty = 0.70710678; const k = rx * rx - rz * rz;
  for (let i = 0; i < 3; i++) {
    const ex = (k * tx * tx * tx) / rx, ey = (-k * ty * ty * ty) / rz;
    const qx = ax - ex, qy = az - ey; const r = Math.hypot(rx * tx - ex, rz * ty - ey), q = Math.hypot(qx, qy) || 1e-9;
    tx = clamp01((qx * r / q + ex) / rx); ty = clamp01((qy * r / q + ey) / rz);
    const t = Math.hypot(tx, ty) || 1; tx /= t; ty /= t;
  }
  const d = Math.hypot(ax - rx * tx, az - rz * ty);
  return (ax * ax) / (rx * rx) + (az * az) / (rz * rz) < 1 ? -d : d;
}
/** Closest point on segment: distance and t (written to segT; returns the distance). */
let segT = 0;
function segD(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax, vz = bz - az; const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? clamp01(((px - ax) * vx + (pz - az) * vz) / l2) : 0;
  segT = t; return Math.hypot(px - ax - vx * t, pz - az - vz * t);
}
function seg(px: number, pz: number, ax: number, az: number, bx: number, bz: number): [number, number] { const d = segD(px, pz, ax, az, bx, bz); return [d, segT]; }
/** Variable-radius polyline: signed distance (returned) + interpolated value of column `k` at the closest point (polyVal). */
let polyVal = 0;
function polyD(pts: number[][], px: number, pz: number, k: number, rk: number): number {
  let best = Infinity, val = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const d = segD(px, pz, a[0], a[1], b[0], b[1]); const t = segT;
    const sd = d - (a[rk] + (b[rk] - a[rk]) * t);
    if (sd < best) { best = sd; val = a[k] + (b[k] - a[k]) * t; }
  }
  polyVal = val; return best;
}
function polyField(pts: number[][], px: number, pz: number, k: number, rk: number): [number, number] { const d = polyD(pts, px, pz, k, rk); return [d, polyVal]; }
/** Tunnel bounding boxes (x0, z0, x1, z1), padded by the largest radius. */
const TUN_BOX = CAVE_TUNNELS.map((t) => { let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity, r = 0; for (const p of t.pts) { x0 = Math.min(x0, p[0]); z0 = Math.min(z0, p[1]); x1 = Math.max(x1, p[0]); z1 = Math.max(z1, p[1]); r = Math.max(r, p[3]); } return [x0 - r, z0 - r, x1 + r, z1 + r]; });

// ───────────────────────── field evaluation (exact; baked below) ─────────────────────────
/** Per primitive (halls then tunnels): hMin, hMax, w, bank (+2 spare); scratch distances / floors. */
const PRIM_P = new Float64Array((CAVE_HALLS.length + CAVE_TUNNELS.length) * 6);
[...CAVE_HALLS, ...CAVE_TUNNELS].forEach((p, i) => { PRIM_P[i * 6] = p.hMin; PRIM_P[i * 6 + 1] = p.hMax; PRIM_P[i * 6 + 2] = p.w; PRIM_P[i * 6 + 3] = p.bank; });
const PRIM_D = new Float64Array(CAVE_HALLS.length + CAVE_TUNNELS.length), PRIM_F = new Float64Array(CAVE_HALLS.length + CAVE_TUNNELS.length);
export interface CaveSample { dV: number; F: number; C: number; }
const sOut: CaveSample = { dV: 0, F: 0, C: 0 };
/** Exact cave field at (x, z): void footprint distance, floor and ceiling. Used for the bake; query the grid instead. */
export function caveFieldExact(x: number, z: number, out: CaveSample = sOut): CaveSample {
  // void primitives: smooth union of the distances; params blended by soft-min weights
  const np = PRIM_P.length / 6;
  let dmin = Infinity;
  for (let i = 0; i < CAVE_HALLS.length; i++) { const h = CAVE_HALLS[i]; const d = sdEll(h.x, h.z, h.rx, h.rz, h.rot, x, z); PRIM_D[i] = d; PRIM_F[i] = h.floor; if (d < dmin) dmin = d; }
  for (let k = 0; k < CAVE_TUNNELS.length; k++) {
    const i = CAVE_HALLS.length + k; const bb = TUN_BOX[k];
    const bd = Math.hypot(Math.max(bb[0] - x, 0, x - bb[2]), Math.max(bb[1] - z, 0, z - bb[3]));
    if (bd > 26) { PRIM_D[i] = bd; PRIM_F[i] = 0; continue; } // a lower bound, far enough to change nothing
    const d = polyD(CAVE_TUNNELS[k].pts, x, z, 2, 3); PRIM_D[i] = d; PRIM_F[i] = polyVal; if (d < dmin) dmin = d;
  }
  // far inside the rock: only the (large, positive) distance matters
  if (dmin > 16) { out.dV = dmin; out.F = 0; out.C = 0; return out; }
  let dV = Infinity; let wsum = 0, fref = 0, hMin = 0, hMax = 0, w = 0, bank = 0;
  for (let i = 0; i < np; i++) {
    const d = PRIM_D[i];
    dV = i === 0 ? d : smin(dV, d, 5);
    if (d - dmin > 14) continue;
    const wt = Math.exp(-(d - dmin) / 1.6);
    wsum += wt; fref += PRIM_F[i] * wt; hMin += PRIM_P[i * 6] * wt; hMax += PRIM_P[i * 6 + 1] * wt; w += PRIM_P[i * 6 + 2] * wt; bank += PRIM_P[i * 6 + 3] * wt;
  }
  fref /= wsum; hMin /= wsum; hMax /= wsum; w /= wsum; bank /= wsum;
  // ragged walls (shared by physics and the mesh: both read dV from the grid)
  // (tunnels get much less: a 2 m squeeze must stay 2 m)
  const big = sstep(6, 14, hMax) * 0.82 + 0.18;
  dV += nz.fbm(x * 0.045 + 3.1, z * 0.045 - 7.7, 3) * 3.2 * big + nz.noise(x * 0.21, z * 0.21) * (0.2 + 0.25 * big);

  // floor
  let F = fref + (nz.fbm(x * 0.06 - 4, z * 0.06 + 9, 3) * 0.55 + nz.noise(x * 0.5, z * 0.5) * 0.06) * (hMax > 12 ? 1 : 0.4);
  // lagoon (min): rock shore ~1.1 slope down to the bed
  {
    const dl = polyD(LAGOON, x, z, 2, 2);
    const dln = dl + nz.noise(x * 0.09 + 20, z * 0.09) * 2.2;
    F = Math.min(F, Math.max(LAGOON_BED + nz.noise(x * 0.2, z * 0.2) * 0.3, dln * 1.05 - 0.4));
  }
  // terraces (max): cliff edges with ~6:1 faces, edges broken by noise
  for (let ti = 0; ti < TERRACES.length; ti++) {
    const t = TERRACES[ti];
    let d: number;
    if (t.e) d = sdEll(t.e[0], t.e[1], t.e[2], t.e[3], t.e[4], x, z);
    else d = polyD(TERR_PTS[ti]!, x, z, 2, 3);
    if (d - 1.2 > (t.h - F) / 6) continue; // cliff foot can't reach here
    d += nz.noise(x * 0.17 + t.h, z * 0.17) * 1.1;
    const top = t.h + nz.noise(x * 0.4, z * 0.4 + t.h) * 0.06;
    F = Math.max(F, top - Math.max(0, d) * 6);
  }
  // ramps (set)
  for (const [a, b, hw] of RAMPS) {
    const d = segD(x, z, a[0], a[1], b[0], b[1]); const t = segT;
    if (d > hw + 1.2) continue;
    const rh = lerp(a[2], b[2], t);
    const k = 1 - sstep(hw, hw + 1.2, d);
    // ends blend into the levels they join
    F = lerp(F, rh, k);
  }
  // north causeway: keep the floor around the north end of the lagoon dry and level
  {
    const d = segD(x, z, -14, -38, 26, -40);
    if (d < 9) F = lerp(F, Math.max(F, 3.4), 1 - sstep(5, 9, d));
  }
  // sea channel sill (underwater rock bar under the lip)
  if (x > CAVE_LIP.x0 - 2 && x < CAVE_LIP.x1 + 2) {
    const g = Math.exp(-Math.pow((z - CAVE_LIP.z) / 2.2, 2));
    F = Math.max(F, lerp(F, CAVE_LIP.sill + nz.noise(x * 0.5, z * 0.5) * 0.04, g));
  }
  // banks: talus rising into the walls
  const bk = sstep(-4, 0, dV); F += bank * bk * bk;

  // ceiling: arched from the walls toward hMax, never closer than 3.6 m over a walkable floor
  const arch = hMin + (hMax - hMin) * (1 - Math.exp(-Math.max(0, -dV) / w));
  let C = fref + arch + nz.fbm(x * 0.05 + 11, z * 0.05, 2) * (hMax > 12 ? 3 : 0.4);
  C = smax(C, F + 3.6, 2);
  // the lip: rock dips to y0 across the channel
  if (x > CAVE_LIP.x0 - 4 && x < CAVE_LIP.x1 + 4) {
    const g = Math.exp(-Math.pow((z - CAVE_LIP.z) / 1.6, 2));
    C = lerp(C, CAVE_LIP.y0, g);
  }
  // sinkhole shaft: the ceiling rises through the mountain
  {
    const ds = Math.hypot(x - CAVE_SHAFT.x, z - CAVE_SHAFT.z) + nz.noise(x * 0.3, z * 0.3) * 0.5;
    C = Math.max(C, 400 * Math.pow(sstep(CAVE_SHAFT.r + 3.2, CAVE_SHAFT.r - 0.2, ds), 1.6));
  }
  out.dV = dV; out.F = F; out.C = C;
  return out;
}

// ───────────────────────── baked grid (1 m, bilinear) ─────────────────────────
const GDV = new Float32Array(NX * NZ), GF = new Float32Array(NX * NZ), GC = new Float32Array(NX * NZ);
{
  const s: CaveSample = { dV: 0, F: 0, C: 0 };
  for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
    const k = j * NX + i; caveFieldExact(CAVE_X0 + i * CAVE_RES, CAVE_Z0 + j * CAVE_RES, s);
    GDV[k] = s.dV; GF[k] = s.F; GC[k] = s.C;
  }
}
/** Raw grids (row-major z then x) for renderers / bakers. */
export const CAVE_GRID = { dV: GDV, F: GF, C: GC };

let bi = 0, bt0 = 0, bt1 = 0;
/** Sets the bilinear cell; false outside the grid. */
function cell(x: number, z: number): boolean {
  const fx = (x - CAVE_X0) / CAVE_RES, fz = (z - CAVE_Z0) / CAVE_RES;
  if (!(fx >= 0 && fz >= 0 && fx < NX - 1 && fz < NZ - 1)) return false;
  const i = Math.floor(fx), j = Math.floor(fz); bi = j * NX + i; bt0 = fx - i; bt1 = fz - j;
  return true;
}
function bil(g: Float32Array): number {
  const a = g[bi], b = g[bi + 1], c = g[bi + NX], d = g[bi + NX + 1];
  return (a + (b - a) * bt0) * (1 - bt1) + (c + (d - c) * bt0) * bt1;
}
/** True if (x, z) lies in the cave grid's bounds. */
export function inCaveBounds(x: number, z: number): boolean { return x > CAVE_X0 && x < CAVE_X1 - 1 && z > CAVE_Z0 && z < CAVE_Z1 - 1; }
/** Void footprint signed distance (m, negative inside the cave); +99 outside the grid. */
export function caveDV(x: number, z: number): number { return cell(x, z) ? bil(GDV) : 99; }
/**
 * Longest safe step (m) for a ray march through terrain at (x, z): near the cave's walls the rock between two voids can
 * be thin, so terrain marches (bullets, sight lines) shorten their stride to about half the distance to the wall line.
 */
export function caveMarchStep(x: number, z: number): number {
  if (!cell(x, z)) return Infinity;
  const v = bil(GDV); const d = Math.abs(v - 0.2);
  // inside: terrace cliffs and ramps are steep, so never more than 0.8 m
  return Math.max(0.25, Math.min(d * 0.5, v < 0 ? 0.8 : Infinity));
}
/** Cave floor height (only meaningful where caveDV < 0). */
export function caveFloor(x: number, z: number): number { return cell(x, z) ? bil(GF) : -99; }
/** Cave ceiling height (rock underside; > the mountain surface where the void is open to the sky). */
export function caveCeil(x: number, z: number): number { return cell(x, z) ? bil(GC) : 1e4; }

/**
 * Terrain carve (shared/world.ts): inside the void the ground is the cave floor; a steep blend at the wall line.
 * `h` = the uncarved terrain height at (x, z).
 */
export function caveCarve(x: number, z: number, h: number): number {
  if (!cell(x, z)) return h;
  const dV = bil(GDV);
  if (dV >= WALL_OUT) return h;
  const F = bil(GF);
  const inner = F < h ? F : h;
  return inner + (h - inner) * sstep(WALL_IN, WALL_OUT, dV);
}

/** Wave damping inside the cave (shared/waves.ts shoal grid): 1 at the sea tunnel, ~0.06 in the lagoon. */
export function caveCalm(x: number, z: number): number {
  if (!cell(x, z)) return 1;
  const dV = bil(GDV);
  const inside = 1 - sstep(-2, 6, dV);
  const along = sstep(100, 64, z);
  return 1 - inside * along * 0.94;
}

// ───────────────────────── content: props, caches, garrison, structures, lights ─────────────────────────
export const CAVE_POI = 'hollow_den';
export interface CaveProp { key: string; x: number; z: number; rot: number; y: number; s?: number; sy?: number; rx?: number; rz?: number; noCol?: boolean; }
export interface CaveCache { x: number; z: number; rot: number; y: number; tier: number; kind: LootKind; }
export interface CaveBot { role: BotRole; x: number; z: number; y: number; patrol?: [number, number][]; }
export interface CaveLadder { x: number; z: number; y0: number; y1: number; face: number; }
export interface CaveBox { x: number; z: number; rot: number; hx: number; hz: number; y0: number; y1: number; walk: boolean; mat: SurfaceMat; ramp?: [number, number]; }
export type CaveLightKind = 'lantern' | 'fire' | 'torch' | 'bio';
export interface CaveLight { x: number; y: number; z: number; kind: CaveLightKind; power: number; range: number; }
/** Rope bridge / timber walkway / pontoon: deck polyline [x, y, z], width. */
export interface CaveSpan { kind: 'rope' | 'walkway' | 'pontoon'; pts: [number, number, number][]; w: number; rails: boolean; }
/** Visual carved steps (rock treads over a ramp): centre x, z, tread top y, yaw (+Z up the stair), width. */
export interface CaveStep { x: number; z: number; y: number; yaw: number; w: number; }

export const CAVE_PROPS: CaveProp[] = [];
export const CAVE_CACHES: CaveCache[] = [];
export const CAVE_BOTS: CaveBot[] = [];
export const CAVE_LADDERS: CaveLadder[] = [];
export const CAVE_BOXES: CaveBox[] = [];
export const CAVE_LIGHTS: CaveLight[] = [];
export const CAVE_SPANS: CaveSpan[] = [];
export const CAVE_STEPS: CaveStep[] = [];
/** Mine track polylines (x, y, z) and timber sets (x, y, z, yaw across the tunnel, half width). */
export const CAVE_RAILS: [number, number, number][][] = [];
export const CAVE_TIMBERS: [number, number, number, number, number][] = [];
/** Bioluminescent fungus clusters / glow pools: x, y, z, size. */
export const CAVE_FUNGI: [number, number, number, number][] = [];
export const CAVE_GLOWPOOLS: [number, number, number, number][] = [];

const fy = (x: number, z: number) => Math.round(caveFloor(x, z) * 100) / 100;
const face = (dx: number, dz: number) => Math.atan2(dx, dz);
function prop(key: string, x: number, z: number, rot = 0, o: Partial<CaveProp> = {}): void { CAVE_PROPS.push({ key, x, z, rot, y: o.y ?? fy(x, z), ...o }); }
function cache(x: number, z: number, rot: number, tier: number, kind: LootKind, y?: number): void { CAVE_CACHES.push({ x, z, rot, tier, kind, y: y ?? fy(x, z) }); }
function light(x: number, y: number, z: number, kind: CaveLightKind = 'lantern', power = 1, range = 14): void { CAVE_LIGHTS.push({ x, y, z, kind, power, range }); }
/** Hanging lamp ('@lamp' piece: rope from the ceiling) + its light. */
function lamp(x: number, z: number, y: number, _rope = 3): void {
  const C = caveCeil(x, z); const ly = Math.min(y, C - 0.7); const rope = Math.max(0.4, C - ly - 0.1);
  prop('@lamp', x, z, 0, { y: ly, sy: rope, noCol: true }); light(x, ly - 0.35, z, 'lantern', 1, 15);
}
/** Lantern post standing on the floor + its light. */
function post(x: number, z: number, rot = 0, y?: number): void { const gy = y ?? fy(x, z); prop('lantern_post', x, z, rot, { y: gy }); light(x + Math.sin(rot) * 0.35, gy + 2.25, z + Math.cos(rot) * 0.35, 'lantern', 1, 14); }
function box(x: number, z: number, rot: number, hx: number, hz: number, y0: number, y1: number, walk: boolean, mat: SurfaceMat = 'wood', ramp?: [number, number]): void {
  CAVE_BOXES.push({ x, z, rot, hx, hz, y0, y1, walk, mat, ...(ramp ? { ramp } : {}) });
}
/** Deck spans: walkable plank boxes along the polyline (sloped segments are ramps) + optional rope/timber rails. */
function span(kind: CaveSpan['kind'], pts: [number, number, number][], w: number, rails: boolean): void {
  CAVE_SPANS.push({ kind, pts, w, rails });
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay, az] = pts[i - 1], [bx, by, bz] = pts[i];
    const L = Math.hypot(bx - ax, bz - az); const rot = Math.atan2(bx - ax, bz - az); // box local +z along the span
    const cx = (ax + bx) / 2, cz = (az + bz) / 2; const th = kind === 'pontoon' ? 0.35 : 0.3;
    // ramp convention: top at local -hz (ya) and +hz (yb); local z = dx*sin(rot)+dz*cos(rot) -> +z points a->b
    box(cx, cz, rot, w / 2, L / 2 + 0.05, Math.min(ay, by) - th, Math.max(ay, by), true, 'wood', ay !== by ? [ay, by] : undefined);
    if (rails) for (const sd of [-1, 1]) {
      const ox = Math.cos(rot) * (w / 2 + 0.06) * sd, oz = -Math.sin(rot) * (w / 2 + 0.06) * sd;
      box(cx + ox, cz + oz, rot, 0.05, L / 2, Math.min(ay, by) + 0.2, Math.max(ay, by) + 1.05, false, 'wood');
    }
  }
}
/** Rope bridge between two anchors with a catenary-ish sag. */
function ropeBridge(a: [number, number, number], b: [number, number, number], sag: number, n: number): void {
  const pts: [number, number, number][] = [];
  for (let i = 0; i <= n; i++) { const t = i / n; pts.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t) - sag * 4 * t * (1 - t), lerp(a[2], b[2], t)]); }
  span('rope', pts, 1.7, true);
}

function buildContent(): void {
  // ── Smugglers' dock on the lagoon's west shore + camp ──
  const DY = 1.6;
  for (let i = 0; i < 4; i++) prop('boardwalk', 2.5 + 2 + i * 4, 30.5, Math.PI / 2, { y: DY });
  prop('boardwalk', 20.6, 28.5, 0, { y: DY }); prop('boardwalk', 20.6, 32.5, 0, { y: DY });
  prop('dock_posts', 22.2, 30.5, 0, { y: DY - 0.3, noCol: true });
  post(21.4, 33.6, face(0, -1), DY); post(4.6, 28.8, face(1, 0), DY);
  prop('crate_wood', 13.5, 29.4, 0.2, { y: DY }); prop('barrel', 15.2, 29.3, 0, { y: DY }); prop('rope_coil', 18.6, 31.6, 0, { y: DY });
  prop('net_pile', 9.5, 31.4, 0.6, { y: DY, noCol: true }); prop('oil_drum_blue', 20, 26.8, 0, { y: DY });
  prop('dinghy', 14, 35.5, Math.PI / 2 + 0.15, { y: -0.12, noCol: true });
  cache(21, 30.5, 1.2, 3, 'crate', DY);
  span('walkway', [[0.4, fy(0.4, 30.5) + 0.05, 30.5], [3.6, DY, 30.5]], 2.2, false); // gangway down from the bank
  // camp on the bank behind the dock
  prop('shack', -12, 31, face(1, -0.15)); cache(-12.6, 30.4, face(1, 0), 4, 'military', fy(-12, 31) + 0.39);
  prop('tarp_camp', -3, 22, face(1, 0.4), { noCol: true }); prop('campfire', 0.5, 25.5, 0, { noCol: true }); light(0.5, fy(0.5, 25.5) + 0.7, 25.5, 'fire', 1.3, 16);
  prop('table_wood', -4, 26.5, 0.3); prop('crate_wood', -6.5, 18.5, 0.4); prop('crate_wood', -7.4, 19.6, 1.1, { y: fy(-6.5, 18.5) + 0.46 });
  prop('barrel', -8.6, 17.6, 0); prop('barrel', -9.4, 18.6, 0); prop('crate_military', -5, 16.2, 0.9);
  cache(-2.6, 20.4, 0.5, 3, 'sack');
  prop('sandbag_wall', 3.2, 19.5, 1.8); // first15: along the slope's contour prop('sandbag_wall', -16, 22, face(1, -0.2));
  // ── West bank: rock cover, the spur up to the rope bridge ──
  for (const [x, z, s, r] of [[-26, -6, 2.6, 0.4], [-34, 6, 2.2, 1.9], [-20, -20, 3, 2.6], [-40, -16, 2.4, 4.1], [-8, -24, 1.8, 0.9], [-30, 30, 2.4, 5.2]] as const) prop('@outcrop', x, z, r, { s, sy: 0.75, y: fy(x, z) - 0.4 });
  prop('crate_wood', -24, -10, 0.2); prop('crate_wood_small', -23, -11.2, 1.0); prop('mine_cart', -30, -26, 1.2);
  cache(-13, 4, 0.3, 3, 'crate', 11); post(-9.5, 6.5, face(1, -0.2), 11);
  prop('crate_wood', -15.5, 0, 0.9, { y: 11 }); prop('barrel', -14, -1.5, 0, { y: 11 });
  // ── SW bay + west balcony + marksman ledge ──
  prop('crate_wood', -44, 28, 0.3); prop('crate_wood', -43, 29.2, 1.4, { y: fy(-44, 28) + 0.46 }); prop('barrel', -46, 26, 0); prop('oil_drum', -45, 30.5, 0);
  prop('tarp_camp', -38, 30, face(0, -1), { noCol: true }); post(-36, 26, face(-1, 0));
  prop('crate_military', -58, 12, 0.2, { y: 12 }); prop('barrel', -57.5, 14, 0, { y: 12 }); post(-55, 4, face(1, 0), 12);
  cache(-60.2, -11.4, 0.4, 4, 'military', fy(-60.2, -11.4)); prop('sandbag_wall', -57.6, -9.4, face(1, 0.3), { y: fy(-57.6, -9.4) });
  lamp(-60, -12, 23.5, 2);
  // ── North: NW ledge (ravine arrival), causeway around the sinkhole pool, timber walkway along the north wall ──
  cache(-27, -52, 0.8, 3, 'chest', fy(-27, -52)); post(-19, -48, face(1, 0.6), 10); prop('crate_wood', -26, -47, 0.6, { y: 10 });
  prop('@outcrop', -2, -42, 2.1, { s: 2, sy: 0.7, y: fy(-2, -42) - 0.4 }); prop('@outcrop', 16, -44, 0.3, { s: 2.4, sy: 0.8, y: fy(16, -44) - 0.4 });
  prop('mine_cart', 8, -40, 0.3); prop('crate_wood', 20, -38, 0.5);
  // ── East floor, the bridge pillar, the east shelf ──
  for (const [x, z, s, r] of [[44, -16, 2.8, 1.2], [40, 14, 2.2, 3.4], [54, -4, 2, 0.2], [30, -20, 1.8, 2.2]] as const) prop('@outcrop', x, z, r, { s, sy: 0.8, y: fy(x, z) - 0.4 });
  prop('crate_wood', 48, 4, 0.1); prop('crate_military', 46.5, 5.2, 1.3); prop('barrel', 36, 16, 0); prop('mine_cart', 52, -10, 0.6);
  cache(35, -6, 2.1, 3, 'sack', 11); post(37, -1.5, face(-1, 0), 11);
  cache(70, -26, 1.6, 3, 'crate', 11); prop('mine_cart', 67, -4, 0.15, { y: 11 }); prop('crate_wood', 64, 8, 0.8, { y: 11 }); prop('generator', 66, -10, 1.4, { y: 11 });
  prop('tool_cart', 63, -22, 0.4, { y: 11 }); post(61, -14, face(-1, 0), 11);
  // ── The Quartermaster's den (NE bay, platform y 8) ──
  const DEN = 8;
  // palisade front facing the lagoon, gate over the ramp head
  // first15: every panel stands fully on the platform (the old line hung its stakes over the drop to the lagoon)
  for (const [x, z, r] of [[32.5, -44, 1.0], [32.5, -40.5, 0.92], [37.5, -34.6, 0.68], [40.7, -33.2, 0.4], [44.1, -33.5, 0.05]] as const) prop('palisade', x, z, r, { y: DEN });
  prop('sandbag_wall', 39, -38, face(-1, 1)); prop('sandbag_wall', 44, -34, face(-0.4, 1));
  prop('shack', 52, -48, face(-1, 0.7), { y: DEN, s: 1.15 });
  cache(52.6, -48.4, face(-1, 0.7), 4, 'strongbox', DEN + 0.45);
  cache(46, -52, 0.4, 4, 'chest', DEN); cache(57, -41, 2.2, 4, 'military', DEN);
  prop('tower_wood', 37, -48, face(1, 0.6), { y: DEN });
  prop('table_wood', 46, -42, 0.5, { y: DEN }); prop('crate_ammo', 46.2, -42, 0.2, { y: DEN + 0.8 }); prop('crate_wood', 50, -38, 0.3, { y: DEN });
  prop('barrel', 55, -45, 0, { y: DEN }); prop('barrel', 56, -46.2, 0, { y: DEN }); prop('oil_drum', 43, -50, 0, { y: DEN });
  prop('campfire', 44, -45.5, 0, { y: DEN, noCol: true }); light(44, DEN + 0.7, -45.5, 'fire', 1.4, 18);
  post(35, -35.5, face(-1, 1), DEN); post(54, -36, face(-1, 0.3), DEN); lamp(48, -45, 15, 3);
  // ── Lanterns around the cavern (hung from the ceiling) and glow ──
  lamp(9, 0, 15, 4); lamp(-28, 4, 12, 3); lamp(24, -30, 13, 4); lamp(40, 20, 11, 3); lamp(-20, -36, 13, 3); lamp(30, 54, 6, 3); lamp(28, 80, 5, 2.5);
  // ── Sea channel: rock lip marker lamps + a wreck on the shore ──
  prop('wreck_debris', 22, 58, 1.2, { y: fy(22, 58), noCol: true });
  // the lip blocks deep or tall hulls (boats test the band from keel to gunwale + 1.2 m)
  box((CAVE_LIP.x0 + CAVE_LIP.x1) / 2, CAVE_LIP.z, 0, (CAVE_LIP.x1 - CAVE_LIP.x0) / 2, 1.2, CAVE_LIP.y0, CAVE_LIP.y0 + 6, false, 'rock');
  // ── Mine adit: rails, timber sets, carts, the collapse, lamps ──
  const adit = CAVE_TUNNELS.find((t) => t.id === 'adit')!.pts;
  const rail: [number, number, number][] = [];
  for (let i = 1; i < adit.length; i++) {
    const [ax, az] = adit[i - 1], [bx, bz] = adit[i]; const L = Math.hypot(bx - ax, bz - az); const n = Math.max(1, Math.round(L / 3.5));
    for (let k = 0; k < n; k++) {
      const t = k / n; const x = lerp(ax, bx, t), z = lerp(az, bz, t);
      rail.push([x, fy(x, z), z]);
      const yaw = Math.atan2(bx - ax, bz - az) + Math.PI / 2;
      const hw = lerp(adit[i - 1][3], adit[i][3], t) - 0.55;
      if (!(x < 107 && x > 101)) CAVE_TIMBERS.push([x, fy(x, z), z, yaw, hw]);
    }
  }
  rail.push([adit[adit.length - 1][0], fy(adit[adit.length - 1][0], adit[adit.length - 1][1]), adit[adit.length - 1][1]]);
  CAVE_RAILS.push(rail);
  prop('mine_cart', 134, 16.4, face(-1, -0.25)); prop('mine_cart', 93.4, -5.6, face(-1, -0.4), { rz: 0.35 });
  for (const [x, z, s, r] of [[106, 6.4, 1.6, 0.3], [103.5, 4.6, 1.4, 1.7], [101, 3.4, 1.2, 2.9], [108.6, 7.6, 1.1, 4.4]] as const) prop('@rubble', x, z, r, { s, y: fy(x, z) - 0.1 });
  cache(102.5, -0.2, 0.9, 3, 'sack');
  cache(110, -9.2, 0.2, 3, 'military'); prop('crate_wood', 114, -5, 0.8); prop('barrel', 98, -13, 0);
  lamp(142, 18, 6.4, 1.6); lamp(118, 10, 7.6, 1.6); lamp(92, -4, 11.2, 1.6); lamp(113, -6, 8.4, 1.4); lamp(78, -14, 13.6, 1.6);
  // ── Ravine crack: shoring, a niche cache, a dim lamp at the squeeze ──
  cache(0.9, -71.2, 1.2, 3, 'crate'); lamp(8.5, -90, 32.8, 1.2); lamp(-9, -63.5, 18.6, 1.4);
  for (const [x, z, yaw] of [[2, -100, 1.9], [8.4, -88, 0.1], [2, -72, 0.9]] as const) CAVE_TIMBERS.push([x, fy(x, z), z, yaw, 1.3]);
  // timber-set posts are solid (bodies and bullets): thin boxes matching client/src/render/cave.ts buildStructures
  for (const [x, y, z, yaw, hw] of CAVE_TIMBERS) {
    if (Math.min(y + 3.3, caveCeil(x, z) - 0.15) - y < 1.9) continue; // the client skips sets that don't fit
    for (const sd of [-1, 1]) box(x + Math.sin(yaw) * hw * sd, z + Math.cos(yaw) * hw * sd, yaw, 0.13, 0.13, y - 0.2, Math.min(y + 3.3, caveCeil(x, z) - 0.15), false, 'wood');
  }
  // ── Smugglers' Stair: the store gallery, carved steps, wall torches ──
  cache(-133, 49, 0.3, 3, 'chest'); cache(-129, 43.4, 1.0, 3, 'sack');
  prop('crate_wood', -136, 44, 0.2); prop('barrel', -135.4, 48.4, 0); prop('barrel', -134.6, 49.4, 0); prop('crate_wood_small', -128, 48.6, 0.6);
  lamp(-132, 46, 4.4, 1.2); lamp(-160, 37, 3.8, 1); lamp(-110, 33, 10.4, 1.2); lamp(-84, 11, 14.2, 1.2); lamp(-66, 8, 16.5, 2.5);
  {
    const st = CAVE_TUNNELS.find((t) => t.id === 'stair')!.pts; const a = st[6], b = st[7];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]); const n = Math.round((b[2] - a[2]) / 0.3);
    const yaw = Math.atan2(b[0] - a[0], b[1] - a[1]);
    for (let i = 0; i < n; i++) { const t = (i + 0.5) / n; const x = lerp(a[0], b[0], t), z = lerp(a[1], b[1], t); CAVE_STEPS.push({ x, z, y: fy(x, z), yaw, w: 3.2 }); }
    void L;
  }
  // ── Spans: rope bridge over the lagoon, timber walkway along the north wall, floating pontoon ──
  ropeBridge([-5.8, 11, 1.4], [28.4, 11, -3.4], 1.3, 14);
  span('walkway', [[-17, 10, -50.5], [-4, 10, -49.5], [10, 10, -48.6], [22, 9.2, -48.2], [30.5, 8, -47.6]], 2, true);
  span('pontoon', [[-3, 0.45, 15.5], [8, 0.45, 14.2], [18, 0.45, 12.6], [28.5, 0.45, 11]], 2.2, false);
  // ── Bioluminescence: fungus on damp walls near water, glow pools on the floor ──
  const R = mulberry(77);
  for (let k = 0; k < 260 && CAVE_FUNGI.length < 70; k++) {
    const x = CAVE_X0 + R() * (CAVE_X1 - CAVE_X0), z = CAVE_Z0 + R() * (CAVE_Z1 - CAVE_Z0);
    const d = caveDV(x, z); if (d > -0.8 || d < -3.5) continue;
    const F = caveFloor(x, z); if (F < 0.3) continue;
    CAVE_FUNGI.push([x, F, z, 0.6 + R() * 0.9]);
  }
  for (const [x, z, r] of [[-6, -34, 2.2], [14, -36, 1.6], [-30, -20, 1.8], [-44, 8, 1.5], [24, 40, 1.4], [58, 0, 1.6], [-20, 26, 1.3]] as const) { CAVE_GLOWPOOLS.push([x, fy(x, z) + 0.03, z, r]); light(x, fy(x, z) + 0.4, z, 'bio', 0.6, 9); }
  // ── Garrison (12 with the director's tier-4 doubling): the Quartermaster + gunners in the den, posts on every route ──
  CAVE_BOTS.push({ role: 'captain', x: 49, z: -45, y: DEN });
  CAVE_BOTS.push({ role: 'gunner', x: 36, z: -38, y: DEN, patrol: [[36, -38], [44, -36], [40, -46]] });
  CAVE_BOTS.push({ role: 'marksman', x: -59, z: -9.6, y: fy(-59, -9.6) });
  CAVE_BOTS.push({ role: 'deckhand', x: -3, z: 24, y: fy(-3, 24), patrol: [[-3, 24], [-14, 12], [-2, 16], [-8, 30]] });
  CAVE_BOTS.push({ role: 'gunner', x: 66, z: -8, y: 11, patrol: [[66, -8], [69, -18], [63, 8]] });
  CAVE_BOTS.push({ role: 'deckhand', x: -20, z: -46, y: 10, patrol: [[-20, -46], [-28, -50], [-4, -49.5]] });
  CAVE_BOTS.push({ role: 'gunner', x: -12, z: 3, y: 11, patrol: [[-12, 3], [-14, -2]] });
  // marksman ledge ladder: at the ledge cliff foot on the balcony, facing the ledge
  {
    const lx = -60.5, ly0 = 12; let z = -2; while (caveFloor(lx, z - 1.05) < 19 && z > -9) z -= 0.1;
    CAVE_LADDERS.push({ x: lx, z: Math.round(z * 100) / 100, y0: Math.min(ly0, fy(lx, z + 0.6)), y1: fy(lx, z - 1.05) + 0.1, face: Math.PI });
  }
}
function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
buildContent();
