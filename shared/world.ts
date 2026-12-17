/**
 * Deterministic world layout + terrain height function. Shared by client (meshes) and server (collision).
 * World units = meters. Y up. Sea level = 0. Map spans [-HALF, HALF] on X and Z.
 * Compass convention used by the level design below: north = -Z, east = +X, south = +Z, west = -X.
 *
 * Each island is a hand-authored union of ellipses (signed distance field in meters), so the
 * shoreline distance `s` is metric: beaches get a consistent width, cliffs a consistent drop.
 * A per-island "interior" function adds the designed relief (plateaus, mountain, ravine, sinkhole),
 * and POI pads are flattened last.
 */
import { Noise2D } from './noise';
import { caveCarve } from './cave'; // cave4

export const WORLD_SIZE = 2400;
export const HALF = WORLD_SIZE / 2;
export const BOUNDARY_RADIUS = 1150; // soft boundary
export const WORLD_SEED = 1337;

export type IslandKind =
  | 'cay' | 'lighthouse' | 'village' | 'wrecks' | 'fort' | 'rig' | 'hollow' | 'homestead';

export interface IslandDef {
  id: string; name: string; kind: IslandKind; tier: number;
  x: number; z: number;
  /** Approximate shoreline radius (m). */
  radius: number;
  /** Peak height above sea (m). */
  peak: number;
  /** Elongation + rotation for less circular shapes (kept for compatibility; shapes come from SHAPES). */
  stretch: number; rot: number;
  seed: number;
}

export const ISLANDS: IslandDef[] = [
  // Center
  { id: 'hollow', name: 'The Hollow', kind: 'hollow', tier: 4, x: 0, z: 0, radius: 190, peak: 64, stretch: 1.2, rot: 0, seed: 11 },
  // Middle ring
  { id: 'fort', name: 'Fort Calloway', kind: 'fort', tier: 3, x: 440, z: -270, radius: 100, peak: 19, stretch: 1.3, rot: 0.5, seed: 21 },
  { id: 'village', name: 'Saltmarsh Village', kind: 'village', tier: 2, x: -430, z: -300, radius: 130, peak: 5, stretch: 2.4, rot: -0.45, seed: 22 },
  { id: 'wrecks', name: 'Rustbelt Wrecks', kind: 'wrecks', tier: 2, x: -390, z: 390, radius: 110, peak: 2.2, stretch: 2.0, rot: 0.35, seed: 23 },
  { id: 'lighthouse', name: 'Gull Rock', kind: 'lighthouse', tier: 2, x: 370, z: 410, radius: 45, peak: 27, stretch: 1.4, rot: 0, seed: 24 },
  { id: 'rig', name: 'Rig 7', kind: 'rig', tier: 3, x: 40, z: -560, radius: 0, peak: 0, stretch: 1, rot: 0, seed: 25 },
  // Cays (tier 1) — Driftwood Cays is a cluster of three islets around cay_a.
  { id: 'cay_a', name: 'Driftwood Cays', kind: 'cay', tier: 1, x: -720, z: 40, radius: 60, peak: 3.2, stretch: 1.6, rot: 0.9, seed: 31 },
  { id: 'cay_b', name: 'Palm Cay', kind: 'cay', tier: 1, x: 700, z: 80, radius: 48, peak: 3.6, stretch: 1.7, rot: 2.4, seed: 32 },
  { id: 'cay_c', name: 'Bone Cay', kind: 'cay', tier: 1, x: 60, z: 640, radius: 44, peak: 3.0, stretch: 2.2, rot: 1.7, seed: 33 },
  // Homesteads (player bases) on the outer ring
  ...Array.from({ length: 8 }, (_, i): IslandDef => {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8; const r = 900;
    return { id: `home_${i}`, name: `Homestead ${i + 1}`, kind: 'homestead', tier: 0, x: Math.cos(a) * r, z: Math.sin(a) * r, radius: 38, peak: 4.5, stretch: 1.3, rot: a + Math.PI, seed: 100 + i };
  }),
];

const noise = new Noise2D(WORLD_SEED);
const noiseB = new Noise2D(WORLD_SEED + 101);
export const SEABED = -36;

// ───────────────────────── shape primitives ─────────────────────────
interface Ell { x: number; z: number; rx: number; rz: number; rot?: number; }
interface Cut extends Ell { depth: number; /** bank width scale (1 = soft 20 m banks; small = steep walls) */ bank?: number; }
/** Carved/filled ramp (stair notch): ground follows a straight incline from a (height ha) to b (hb) within half-width w. */
interface RampDef { a: [number, number]; b: [number, number]; ha: number; hb: number; w: number; }
interface PathDef { pts: [number, number][]; width: number; }

interface Shape {
  land: Ell[];
  /** Water carved into land (coves, lagoons, inlets): seabed at `depth` (negative). */
  cuts: Cut[];
  /** smooth-union radius (m) */
  blend: number;
  beachW: number; beachTop: number;
  /** Underwater: shallow shelf width (m) & slope, then drop slope. */
  shelfW: number; shelfSlope: number; dropSlope: number;
  coastNoise: number;
  /** Dirt paths (local coords) — painted by the splat shader, kept clear of vegetation, gently smoothed. */
  paths: PathDef[];
  ramps: RampDef[];
}

/** Island-local coordinates: rotation by `rot`, so shapes can be authored axis-aligned. */
function toLocal(isl: IslandDef, x: number, z: number): [number, number] {
  const dx = x - isl.x, dz = z - isl.z;
  const c = Math.cos(isl.rot), s = Math.sin(isl.rot);
  return [dx * c + dz * s, -dx * s + dz * c];
}
export function islandById(id: string): IslandDef | undefined { return ISLANDS.find((i) => i.id === id); }
export function toWorld(isl: IslandDef, lx: number, lz: number): [number, number] {
  const c = Math.cos(isl.rot), s = Math.sin(isl.rot);
  return [isl.x + lx * c - lz * s, isl.z + lx * s + lz * c];
}

/** Signed distance to an ellipse (exact, 0xfaded's trig-free iteration; negative inside). */
function sdEll(e: Ell, px: number, pz: number): number {
  let x = px - e.x, z = pz - e.z;
  if (e.rot) { const c = Math.cos(e.rot), s = Math.sin(e.rot); const tx = x * c + z * s; z = -x * s + z * c; x = tx; }
  const a = e.rx, b = e.rz; const ax = Math.abs(x), az = Math.abs(z);
  if (a === b) return Math.hypot(x, z) - a;
  let tx = 0.70710678, ty = 0.70710678;
  const k = a * a - b * b;
  for (let i = 0; i < 3; i++) {
    const ex = (k * tx * tx * tx) / a, ey = (-k * ty * ty * ty) / b;
    const rx = a * tx - ex, ry = b * ty - ey, qx = ax - ex, qy = az - ey;
    const r = Math.hypot(rx, ry), q = Math.hypot(qx, qy) || 1e-9;
    tx = clamp01((qx * r / q + ex) / a); ty = clamp01((qy * r / q + ey) / b);
    const t = Math.hypot(tx, ty) || 1; tx /= t; ty /= t;
  }
  const d = Math.hypot(ax - a * tx, az - b * ty);
  return (ax * ax) / (a * a) + (az * az) / (b * b) < 1 ? -d : d;
}
function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export function smoothstep(a: number, b: number, v: number): number { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); }
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): [number, number] {
  const vx = bx - ax, vz = bz - az; const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? clamp01(((px - ax) * vx + (pz - az) * vz) / l2) : 0;
  return [Math.hypot(px - (ax + vx * t), pz - (az + vz * t)), t];
}
/** Distance to a polyline + normalized arc parameter (0..1) of the closest point. */
function polyDist(pts: [number, number][], px: number, pz: number): [number, number] {
  let best = Infinity, bestU = 0, acc = 0, total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1], [bx, bz] = pts[i]; const len = Math.hypot(bx - ax, bz - az);
    const [d, t] = segDist(px, pz, ax, az, bx, bz);
    if (d < best) { best = d; bestU = (acc + t * len) / total; }
    acc += len;
  }
  return [best, bestU];
}

// ───────────────────────── authored island shapes ─────────────────────────
function baseShape(over: Partial<Shape> & { land: Ell[] }): Shape {
  return { cuts: [], blend: 18, beachW: 18, beachTop: 1.6, shelfW: 30, shelfSlope: 0.06, dropSlope: 0.45, coastNoise: 1, paths: [], ramps: [], ...over };
}

// The Hollow — designed in world-aligned local coords (rot 0). North = -Z.
const HOLLOW_SUMMIT: [number, number] = [12, -18];
const HOLLOW_SINK: [number, number] = [2, -30];
const HOLLOW_RAVINE: [number, number][] = [[-6, -62], [-8, -100], [-24, -132], [-22, -164], [-14, -204]];
const HOLLOW_INLET: Cut = { x: 30, z: 158, rx: 11, rz: 34, depth: -5.5 };
/** Sea-arch tunnel: a steep-walled channel running north under the arch rock (roof is a mesh, see shared/pois.ts). */
const HOLLOW_TUNNEL: Cut = { x: 30, z: 108, rx: 8.5, rz: 26, depth: -5, bank: 0.25 };
/** Smugglers' Stair: plunge pool under the waterfall + a stone stair cut up the back-beach scarp. */
const HOLLOW_POOL: Cut = { x: -185, z: 37.5, rx: 4.4, rz: 3.8, depth: -1.2, bank: 0.35 }; // cave4: pulled off the door so a dry ledge runs behind the fall
export const HOLLOW_STAIR: RampDef = { a: [-188, 58], b: [-166.4, 58], ha: 1.6, hb: 16, w: 1.5 };

const SHAPES: Record<string, Shape> = {
  hollow: baseShape({
    land: [
      { x: 10, z: -5, rx: 170, rz: 150, rot: 0.25 },
      { x: -150, z: 40, rx: 60, rz: 100, rot: -0.15 }, // west beach lobe
      { x: 95, z: 95, rx: 85, rz: 62, rot: 0.6 },     // south-east shoulder
      { x: 130, z: -95, rx: 55, rz: 45 },             // north-east headland
    ],
    cuts: [HOLLOW_INLET, HOLLOW_TUNNEL, HOLLOW_POOL, { x: -14, z: -196, rx: 16, rz: 22, depth: -3 }],
    ramps: [HOLLOW_STAIR],
    blend: 40, beachW: 26, beachTop: 1.8, shelfW: 26, shelfSlope: 0.08, dropSlope: 0.55, coastNoise: 1.4,
    paths: [
      { pts: [[-205, 50], [-180, 40], [-150, 20], [-115, -5], [-80, -20], [-45, -28], [-10, -34]], width: 3 },
      { pts: [[-14, -190], [-22, -162], [-24, -130], [-6, -95]], width: 3 },
    ],
  }),
  fort: baseShape({
    // local x along the long axis. East half (+x) is the seaward cliff side.
    land: [
      { x: 0, z: 0, rx: 105, rz: 72 },
      { x: -70, z: 30, rx: 55, rz: 48 },   // western beach lobe
    ],
    cuts: [{ x: -125, z: -30, rx: 24, rz: 16, depth: -2.5 }],
    blend: 30, beachW: 22, beachTop: 1.6, shelfW: 24, coastNoise: 1.1,
    paths: [{ pts: [[-118, 22], [-90, 12], [-62, 4], [-30, 0], [0, 0]], width: 3.2 }],
  }),
  village: baseShape({
    land: [
      { x: 0, z: 0, rx: 175, rz: 58 },
      { x: 120, z: 20, rx: 70, rz: 45 },
      { x: -120, z: -12, rx: 70, rz: 40 },
    ],
    cuts: [
      { x: -10, z: 22, rx: 70, rz: 26, depth: -1.4 },   // lagoon
      { x: -40, z: 58, rx: 12, rz: 26, depth: -1.6 },   // lagoon mouth to the south
    ],
    blend: 30, beachW: 30, beachTop: 0.9, shelfW: 90, shelfSlope: 0.018, dropSlope: 0.3, coastNoise: 1.3,
    paths: [{ pts: [[-150, -10], [-100, -20], [-50, -16], [0, -14], [50, -10], [110, 0], [160, 10]], width: 2.5 }],
  }),
  wrecks: baseShape({
    land: [
      { x: -40, z: -18, rx: 95, rz: 14, rot: 0.08 },
      { x: 70, z: 30, rx: 70, rz: 12, rot: -0.25 },
      { x: -10, z: 52, rx: 48, rz: 10, rot: 0.3 },
      { x: 110, z: -40, rx: 30, rz: 9, rot: 0.5 },
      { x: 14, z: 10, rx: 30, rz: 11, rot: 0 },        // bank the freighter bow ran up on
    ],
    blend: 10, beachW: 30, beachTop: 2.0, shelfW: 120, shelfSlope: 0.025, dropSlope: 0.25, coastNoise: 0.7,
  }),
  lighthouse: baseShape({
    // Tight steep rock + a tail ridge running south-west down to a small pebble landing.
    land: [
      { x: 0, z: 0, rx: 34, rz: 30 },
      { x: 18, z: -14, rx: 22, rz: 18, rot: 0.6 },
      { x: -30, z: 30, rx: 24, rz: 13, rot: -0.55 },
      { x: -48, z: 58, rx: 18, rz: 10, rot: -1.1 },
      { x: -64, z: 66, rx: 13, rz: 11 },
    ],
    blend: 14, beachW: 8, beachTop: 1.2, shelfW: 10, shelfSlope: 0.15, dropSlope: 0.7, coastNoise: 0.8,
    paths: [{ pts: [[-64, 68], [-52, 60], [-46, 48], [-36, 42], [-30, 30], [-18, 24], [-10, 10], [2, -2]], width: 2.0 }],
  }),
  cay_a: baseShape({
    land: [
      { x: 0, z: 0, rx: 62, rz: 30, rot: 0.2 },
      { x: 30, z: 18, rx: 34, rz: 18, rot: -0.4 },
      { x: -70, z: 62, rx: 26, rz: 15, rot: 0.6 },   // second islet
      { x: 82, z: -52, rx: 20, rz: 12, rot: -0.3 },  // third islet
    ],
    blend: 14, beachW: 22, beachTop: 1.3, shelfW: 70, shelfSlope: 0.03, dropSlope: 0.3, coastNoise: 0.8,
  }),
  cay_b: baseShape({
    land: [
      { x: 0, z: 0, rx: 58, rz: 26 },
      { x: 36, z: 22, rx: 28, rz: 20, rot: 0.8 },
    ],
    cuts: [{ x: -6, z: 34, rx: 30, rz: 14, depth: -1.2 }], // crescent bay
    blend: 16, beachW: 22, beachTop: 1.3, shelfW: 60, shelfSlope: 0.03, dropSlope: 0.3, coastNoise: 0.8,
  }),
  cay_c: baseShape({
    land: [
      { x: 0, z: 0, rx: 72, rz: 20, rot: 0.1 },
      { x: -50, z: -12, rx: 26, rz: 18 },
    ],
    blend: 14, beachW: 20, beachTop: 1.2, shelfW: 60, shelfSlope: 0.03, dropSlope: 0.3, coastNoise: 0.8,
  }),
};
// Homesteads: rounded islet, local +x faces the map centre; a sheltered cove is cut on that side for the dock.
for (let i = 0; i < 8; i++) {
  SHAPES[`home_${i}`] = baseShape({
    land: [
      { x: 4, z: 0, rx: 40, rz: 32 },
      { x: 20, z: (i % 2 ? -34 : 34), rx: 22, rz: 12, rot: (i % 2 ? 0.5 : -0.5) }, // headland sheltering the cove
      { x: -18, z: 10 - (i % 3) * 8, rx: 26, rz: 22 },
    ],
    // dock cove off to one side of the centre-facing beach (the spawn walks straight out over the gentle beach)
    cuts: [{ x: 38, z: (i % 2 ? -18 : 18), rx: 15, rz: 10, depth: -3.2 }],
    blend: 14, beachW: 14, beachTop: 1.4, shelfW: 30, shelfSlope: 0.05, dropSlope: 0.4, coastNoise: 0.7,
    paths: [{ pts: [[26, (i % 2 ? -15 : 15)], [12, 4 * (i % 2 ? -1 : 1)], [-4, 0]], width: 2.2 }],
  });
}

// ───────────────────────── POI pads + Hollow entrances ─────────────────────────
export interface PoiPad {
  islandId: string; name: string; x: number; z: number; radius: number;
  /** Ground height of the flattened pad (m). Negative = seabed (dock water / hull bed). */
  height: number;
}
interface PadSpec { islandId: string; name: string; lx: number; lz: number; radius: number; height?: number; }

const PAD_SPECS: PadSpec[] = [
  { islandId: 'hollow', name: 'Smugglers Beach Camp', lx: -186, lz: 72, radius: 8, height: 2.0 },
  { islandId: 'hollow', name: 'Mine Adit Ledge', lx: 168, lz: 18, radius: 10, height: 3.0 },
  { islandId: 'hollow', name: 'Summit Overlook', lx: 34, lz: -2, radius: 7 },
  { islandId: 'fort', name: 'Fort Calloway', lx: 22, lz: -4, radius: 34, height: 19 },
  { islandId: 'fort', name: 'Fort Landing', lx: -112, lz: 26, radius: 9, height: 1.4 },
  { islandId: 'village', name: 'Saltmarsh Village', lx: 10, lz: -22, radius: 26, height: 1.8 },
  { islandId: 'village', name: 'Saltmarsh Pier', lx: -10, lz: 22, radius: 14, height: -1.4 },
  { islandId: 'village', name: 'Garrison Hut', lx: 125, lz: 8, radius: 12, height: 2.6 },
  { islandId: 'wrecks', name: 'Beached Freighter', lx: 16, lz: 10, radius: 19, height: 0.75 },
  { islandId: 'wrecks', name: 'Salvage Camp', lx: -70, lz: -18, radius: 10 },
  { islandId: 'lighthouse', name: 'Gull Rock Lighthouse', lx: 6, lz: -4, radius: 10, height: 27 },
  { islandId: 'lighthouse', name: 'Gull Rock Landing', lx: -66, lz: 70, radius: 6, height: 1.2 },
  { islandId: 'lighthouse', name: "Keeper's Cottage", lx: -12, lz: 12, radius: 5 },
  { islandId: 'hollow', name: 'Mine Adit Mouth', lx: 154, lz: 18, radius: 3, height: 3.0 },
  { islandId: 'cay_a', name: 'Driftwood Camp', lx: -8, lz: 2, radius: 6 },
  { islandId: 'cay_b', name: 'Palm Cay Shack', lx: 6, lz: -6, radius: 6 },
  { islandId: 'cay_c', name: 'Bone Cay Wreckage', lx: 12, lz: 0, radius: 6 },
  ...Array.from({ length: 8 }, (_, i): PadSpec[] => [
    { islandId: `home_${i}`, name: `Homestead ${i + 1} Base`, lx: -6, lz: 0, radius: 15, height: 3.6 },
    { islandId: `home_${i}`, name: `Homestead ${i + 1} Dock`, lx: 42, lz: (i % 2 ? -19 : 19), radius: 4, height: -3.2 },
  ]).flat(),
];

export interface HollowEntrance { id: 'sea_arch' | 'sinkhole' | 'mine_adit' | 'ravine_crack' | 'smugglers_stair'; name: string; x: number; z: number; y: number; }

// ───────────────────────── height evaluation ─────────────────────────
interface IslandRT { def: IslandDef; shape: Shape; bound: number; pads: PoiPad[]; }
const RT: IslandRT[] = [];

function coastWarp(isl: IslandDef, shape: Shape, x: number, z: number): number {
  const k = shape.coastNoise;
  return (noise.fbm(x * 0.011 + isl.seed * 3.1, z * 0.011 - isl.seed, 3) * 7 + noiseB.noise(x * 0.045, z * 0.045) * 1.6) * k;
}

/** Signed distance to the coastline (m): negative on land. */
function islandSdf(rt: IslandRT, lx: number, lz: number, x: number, z: number): number {
  const sh = rt.shape;
  let d = Infinity;
  for (const e of sh.land) d = d === Infinity ? sdEll(e, lx, lz) : smin(d, sdEll(e, lx, lz), sh.blend);
  d += coastWarp(rt.def, sh, x, z);
  return d;
}

/** Ground profile as a function of metric shore distance s (>0 inland). */
function shoreProfile(sh: Shape, s: number): number {
  if (s >= 0) return sh.beachTop * (1 - Math.exp(-s / (sh.beachW * 0.42)));
  const t = -s;
  return -(Math.min(t, sh.shelfW) * sh.shelfSlope + Math.max(0, t - sh.shelfW) * sh.dropSlope + Math.max(0, t - sh.shelfW * 0.4) * sh.shelfSlope * 0.6);
}

/** Terraced strata for cliffs. */
function terrace(h: number, step: number, sharp: number): number {
  const k = h / step; const f = Math.floor(k); const fr = k - f;
  const sm = Math.pow(fr, sharp);
  return (f + sm) * step;
}

/**
 * Natural sea-cliff profile: rubble talus at the foot, steep face with strata, rounded lip.
 * s = inland distance from the coastline (m), H = height of the land behind the cliff.
 */
function cliffFace(s: number, H: number, x: number, z: number, width: number): number {
  const n1 = noise.fbm(x * 0.031 + 17, z * 0.031, 2);
  const n2 = noise.fbm(x * 0.09, z * 0.09, 2);
  const se = s + n2 * 2.2;                         // buttresses & gullies on the face
  const w = width * (0.55 + 0.9 * (n1 * 0.5 + 0.5));
  const talusW = 2.5 + (n1 + 1) * 2.2;
  const talus = H * (0.12 + 0.1 * (n2 * 0.5 + 0.5)) * smoothstep(-2, talusW, se);
  const t = clamp01((se - talusW * 0.45) / w);
  const f = Math.pow(Math.sin(t * Math.PI * 0.5), 0.75);
  let h = Math.max(talus, H * f);
  const strata = 4 * t * (1 - t);
  h = lerp(h, terrace(h, 2.4 + n1 * 0.6, 3.2), strata * 0.7);
  return h;
}

/** Detailed per-kind relief. Returns raw height before POI flattening. */
function islandRaw(rt: IslandRT, x: number, z: number): number {
  const isl = rt.def, sh = rt.shape;
  const [lx, lz] = toLocal(isl, x, z);
  const sdf = islandSdf(rt, lx, lz, x, z);
  if (sdf > rt.bound) return -Infinity;
  const s = -sdf;
  let h: number;
  const fine = s > 0 ? noise.fbm(x * 0.09, z * 0.09, 2) : 0;
  switch (isl.kind) {
    case 'hollow': h = hollowHeight(sh, lx, lz, s, x, z); break;
    case 'fort': h = fortHeight(sh, lx, lz, s, x, z); break;
    case 'lighthouse': h = gullHeight(sh, lx, lz, s, x, z); break;
    case 'village': h = marshHeight(sh, lx, lz, s, x, z); break;
    case 'wrecks': {
      h = shoreProfile(sh, s);
      if (s > 0) h += smoothstep(3, 14, s) * (0.6 + 0.5 * noise.fbm(x * 0.02, z * 0.02, 2)) * 1.6 + fine * 0.1;
      break;
    }
    case 'homestead': {
      h = shoreProfile(sh, s);
      if (s > 0) {
        const r = Math.hypot(lx + 6, lz);
        h += smoothstep(6, 22, s) * (2.4 + noise.fbm(x * 0.03, z * 0.03, 2) * 0.8) * (1 - smoothstep(30, 55, r) * 0.5) + fine * 0.1;
        // low rocky knoll on the back side
        h += smoothstep(26, 4, Math.hypot(lx + 30, lz + (isl.seed % 2 ? 10 : -10))) * 3.2;
      }
      break;
    }
    default: { // cay: low dunes, a slightly higher vegetated spine
      h = shoreProfile(sh, s);
      if (s > 0) h += smoothstep(10, 34, s) * (isl.peak - sh.beachTop) * (0.65 + 0.35 * noise.fbm(x * 0.025 + isl.seed, z * 0.025, 2)) + fine * 0.06;
      break;
    }
  }
  // carved water (coves / lagoons / inlets) — smooth banks
  for (const c of sh.cuts) {
    const bk = c.bank ?? 1;
    const dc = sdEll(c, lx, lz) + noiseB.noise(x * 0.06, z * 0.06) * 1.5 * bk;
    if (dc < 14 * bk) {
      const bank = smoothstep(-6 * bk, 14 * bk, dc); // 0 in the cut, 1 outside
      const bottom = c.depth + noise.fbm(x * 0.05, z * 0.05, 2) * 0.3;
      const target = lerp(bottom, Math.min(h, 1.2 + dc * 0.1 / bk), smoothstep(-6 * bk, 0, dc));
      h = Math.min(h, lerp(target, h, bank));
    }
  }
  // carved stair ramps
  for (const r of sh.ramps) {
    const [d, t] = segDist(lx, lz, r.a[0], r.a[1], r.b[0], r.b[1]);
    if (d < r.w + 4) {
      const rh = lerp(r.ha, r.hb, t);
      const k = 1 - smoothstep(r.w, r.w + 4, d);
      h = lerp(h, rh, k);
    }
  }
  // dirt paths: soften local bumps a little
  if (s > 0) for (const p of sh.paths) {
    const [d] = polyDist(p.pts, lx, lz);
    if (d < p.width * 2) h -= fine * 0.12 * (1 - d / (p.width * 2));
  }
  return h;
}

function hollowHeight(sh: Shape, lx: number, lz: number, s: number, x: number, z: number): number {
  const ang = Math.atan2(lz, lx); // 0 = east, +pi/2 = south (z+), pi = west
  // Coast type: beach on the west (ang ~ pi), cliffs elsewhere. Partial beaches in two small coves.
  const westness = Math.cos(ang - Math.PI);
  const beachMask = smoothstep(0.5, 0.8, westness) * smoothstep(-100, -140, lx) + smoothstep(18, 0, Math.hypot(lx + 14, lz + 196)) * 0.9;
  const cliff = 1 - clamp01(beachMask);
  let h = shoreProfile(sh, s);
  if (s < 0) {
    // rocky skirt under cliffs: steeper, lumpy
    const t = -s;
    const steep = -(t * 0.9 + noise.ridged(x * 0.05, z * 0.05, 2) * 1.5);
    return lerp(h, Math.max(steep, h - 14), cliff * smoothstep(0, 6, t) * (1 - smoothstep(30, 60, t)));
  }
  // massif: tall jungle mountain, radial erosion gullies, ridge spurs (domain warped)
  const sx = lx - HOLLOW_SUMMIT[0], sz = lz - HOLLOW_SUMMIT[1];
  const wx = x + noise.fbm(x * 0.008, z * 0.008, 2) * 26, wz = z + noise.fbm(x * 0.008 + 9, z * 0.008 - 3, 2) * 26;
  const rr = Math.hypot(sx * 0.92, sz * 1.12);
  const t = clamp01(1 - rr / 235);
  const sang = Math.atan2(sz, sx);
  const radial = noise.ridged(Math.cos(sang) * 1.9 + rr * 0.005 + 11, Math.sin(sang) * 1.9 - rr * 0.003, 2); // spurs (high) & gullies (low)
  // broad rounded ridges (2 octaves, softened) — avoids small conical 'anthill' crests
  const ridges = Math.pow(noise.ridged(wx * 0.011, wz * 0.011, 2) / 0.75, 1.6) * 0.75 * 0.7 + (noise.fbm(wx * 0.02, wz * 0.02, 2) * 0.5 + 0.5) * 0.3;
  let massif = 96 * (0.55 * Math.pow(t, 2.1) + 0.45 * Math.pow(t, 1.1));
  massif *= 1 - (1 - radial) * 0.3 * smoothstep(0.15, 0.5, t) * (1 - smoothstep(0.7, 0.92, t)) * smoothstep(20, 60, rr);
  massif += ridges * 9 * smoothstep(0.1, 0.5, t);
  // secondary peak on the south-east shoulder
  massif = Math.max(massif, 62 * Math.pow(clamp01(1 - Math.hypot(lx - 92, lz - 70) / 95), 1.7) * (0.85 + ridges * 0.3));
  // the cliff-top rim (jungle shelf above the sea cliffs)
  const rim = 24 + noise.fbm(x * 0.02, z * 0.02, 3) * 6 + ridges * 4;
  let inland = Math.max(massif, rim * smoothstep(0, 45, s));
  // west lobe: beach -> back-beach cliff (~18 m) -> jungle slope
  const westLobe = smoothstep(-95, -135, lx);
  const backCliff = smoothstep(sh.beachW + 2, sh.beachW + 9, s + noise.fbm(x * 0.05, z * 0.05, 2) * 4);
  const westInland = lerp(sh.beachTop + smoothstep(0, sh.beachW, s) * 0.6, Math.max(14 + ridges * 3, massif), backCliff);
  inland = lerp(inland, Math.min(inland, westInland), westLobe * (1 - cliff));
  // cliffs: rise within ~7 m of shore, with strata terraces on the face
  const cliffH = cliffFace(s, inland, x, z, 9);
  const beachH = h + Math.max(0, inland - h) * smoothstep(sh.beachW * 0.8, sh.beachW + 26, s);
  h = lerp(beachH, cliffH, cliff);
  // summit sinkhole: steep-walled depression
  const dk = Math.hypot(lx - HOLLOW_SINK[0], lz - HOLLOW_SINK[1]) + noise.noise(x * 0.1, z * 0.1) * 2.5;
  h = Math.min(h, lerp(66 + noise.fbm(x * 0.06, z * 0.06, 2) * 0.5, h, smoothstep(13, 22, dk))); // cave4: a smooth crater floor (1 m bumps read as rock/moss patchwork)
  // north ravine: V/U-shaped slot cut from the summit to the north coast
  const [rd, ru] = polyDist(HOLLOW_RAVINE, lx, lz);
  const rdw = rd + noise.fbm(x * 0.07, z * 0.07, 2) * 2;
  if (rdw < 30) {
    const floor = lerp(52, 0.8, Math.pow(ru, 0.8)) + noise.fbm(x * 0.1, z * 0.1, 2) * 0.4;
    const wall = floor + Math.pow(Math.max(0, rdw - 3.5), 1.35) * 2.2;
    h = Math.min(h, lerp(wall, h, smoothstep(16, 30, rdw)));
  }
  return h + noise.fbm(x * 0.12, z * 0.12, 2) * 0.25;
}

function fortHeight(sh: Shape, lx: number, lz: number, s: number, x: number, z: number): number {
  let h = shoreProfile(sh, s);
  // cliff on the east (+x) side, beach on the west lobe
  const cliff = smoothstep(-40, 10, lx);
  if (s < 0) {
    const t = -s;
    return lerp(h, Math.max(-(t * 0.8) - noise.ridged(x * 0.06, z * 0.06, 2) * 1.2, h - 12), cliff * smoothstep(0, 5, t) * (1 - smoothstep(25, 50, t)));
  }
  // tilted plateau (cuesta): high at the eastern cliff, dipping gently west
  const plateau = lerp(9, 22, smoothstep(-110, 70, lx)) + noise.fbm(x * 0.02, z * 0.02, 3) * 2.2 + noise.ridged(x * 0.05, z * 0.05, 2) * 0.9;
  // gentle grassy ramp from the western beach up to the plateau
  const ramp = smoothstep(sh.beachW * 0.7, sh.beachW + 70, s + Math.max(0, lx + 40) * 0.6);
  const beachSide = h + (plateau - h) * ramp;
  const cliffSide = cliffFace(s, plateau, x, z, 8);
  return lerp(beachSide, cliffSide, cliff) + noise.fbm(x * 0.12, z * 0.12, 2) * 0.15;
}

function gullHeight(sh: Shape, lx: number, lz: number, s: number, x: number, z: number): number {
  let h = shoreProfile(sh, s);
  // distance along the tail axis (towards SW = (-1, +1)/√2)
  const along = (-lx + lz) * Math.SQRT1_2;
  const landing = smoothstep(70, 92, along); // pebble landing at the tail tip
  if (s < 0) {
    const t = -s;
    return lerp(h, Math.max(-(t * 1.1) - noise.ridged(x * 0.08, z * 0.08, 2) * 2, h - 16), (1 - landing) * smoothstep(0, 4, t) * (1 - smoothstep(20, 40, t)));
  }
  const top = 27 - Math.hypot(lx, lz) * 0.06 + noise.ridged(x * 0.06, z * 0.06, 3) * 2.2 + noise.fbm(x * 0.03, z * 0.03, 2) * 1.5;
  // tail ridge: ramps from the top (along≈22) down to the landing (along≈72)
  const tail = lerp(top, 1.6, smoothstep(20, 88, along)) + Math.sin(along * 0.18) * 1.2 * smoothstep(20, 40, along) * (1 - smoothstep(70, 85, along));
  const inland = along > 20 ? tail : top;
  const face = along > 20 ? lerp(cliffFace(s, inland, x, z, 6), inland * smoothstep(-1, 9, s), smoothstep(40, 75, along)) : cliffFace(s, inland, x, z, 6);
  // along the tail crest keep it walkable: shoulders fall off sideways steeply but the crest is smooth
  const beachy = h + Math.max(0, inland - h) * smoothstep(2, 9, s);
  h = lerp(face, beachy, landing);
  return h + noise.ridged(x * 0.15, z * 0.15, 2) * 0.35 * smoothstep(3, 10, s);
}

function marshHeight(sh: Shape, lx: number, lz: number, s: number, x: number, z: number): number {
  let h = shoreProfile(sh, s);
  if (s > 0) {
    const hummock = noise.fbm(x * 0.018, z * 0.018, 3);
    h += smoothstep(8, 45, s) * (1.2 + hummock * 1.4 + Math.max(0, noise.fbm(x * 0.05, z * 0.05, 2)) * 1.2);
    // higher sandy ground on the eastern end (garrison)
    h += smoothstep(60, 140, lx) * smoothstep(10, 40, s) * 1.6;
  } else {
    // mangrove shallows: very flat, pocked with channels
    h += noise.fbm(x * 0.04, z * 0.04, 3) * 0.35 * smoothstep(-80, -5, s);
  }
  return h;
}

function computeBound(shape: Shape): number {
  let r = 0;
  for (const e of shape.land) r = Math.max(r, Math.hypot(e.x, e.z) + Math.max(e.rx, e.rz));
  return r;
}

function initRuntime() {
  for (const def of ISLANDS) {
    const shape = SHAPES[def.id];
    if (!shape || def.radius <= 0) continue;
    // underwater extent: until the profile reaches the seabed
    let reach = 0; while (shoreProfile(shape, -reach) > SEABED - 4 && reach < 400) reach += 4;
    const bound = reach + 14;
    RT.push({ def, shape, bound, pads: [] });
    (RT[RT.length - 1] as IslandRT & { extent: number }).extent = computeBound(shape) + bound;
  }
}
initRuntime();
function extentOf(rt: IslandRT): number { return (rt as IslandRT & { extent: number }).extent; }

export const POI_PADS: PoiPad[] = [];
for (const p of PAD_SPECS) {
  const rt = RT.find((r) => r.def.id === p.islandId); if (!rt) continue;
  const [x, z] = toWorld(rt.def, p.lx, p.lz);
  const height = p.height ?? Math.round(islandRaw(rt, x, z) * 10) / 10;
  const pad: PoiPad = { islandId: p.islandId, name: p.name, x, z, radius: p.radius, height };
  rt.pads.push(pad); POI_PADS.push(pad);
}

function islandHeight(rt: IslandRT, x: number, z: number): number {
  let h = islandRaw(rt, x, z);
  if (h === -Infinity) return h;
  for (const p of rt.pads) {
    const d = Math.hypot(x - p.x, z - p.z);
    const blend = Math.max(6, p.radius * 0.6);
    if (d < p.radius + blend) {
      const w = 1 - smoothstep(p.radius, p.radius + blend, d);
      h = lerp(h, p.height, w);
    }
  }
  return h;
}

function seabedHeight(x: number, z: number): number {
  return SEABED + noise.fbm(x * 0.002, z * 0.002, 3) * 6 + noise.fbm(x * 0.02, z * 0.02, 2) * 0.8;
}

/**
 * cave4: terrain height at world (x,z) with The Hollow's cave carved in (inside the cave void the ground is the cave
 * floor, see shared/cave.ts). This is what everything physical uses (players, bots, boats, bullets, water).
 */
export function terrainHeight(x: number, z: number): number { return caveCarve(x, z, terrainTopHeight(x, z)); }
/** Uncarved terrain: the visible mountain surface (cave4: also the top of the rock over the cave). */
export function terrainTopHeight(x: number, z: number): number {
  let h = seabedHeight(x, z);
  for (const rt of RT) {
    const dx = x - rt.def.x, dz = z - rt.def.z; const e = extentOf(rt);
    if (dx * dx + dz * dz > e * e) continue;
    const ih = islandHeight(rt, x, z);
    if (ih > h) h = ih;
  }
  return h;
}

/**
 * Island at (x,z): the island whose coastline is closest/inland, if the point lies on it or within
 * (margin-1)*radius metres offshore (default: 40% of the island radius out to sea).
 */
export function islandAt(x: number, z: number, margin = 1.4): IslandDef | undefined {
  let best: IslandDef | undefined, bestS = -Infinity;
  for (const rt of RT) {
    const dx = x - rt.def.x, dz = z - rt.def.z; const e = extentOf(rt);
    if (dx * dx + dz * dz > e * e) continue;
    const [lx, lz] = toLocal(rt.def, x, z);
    const s = -islandSdf(rt, lx, lz, x, z);
    if (s > -(margin - 1) * rt.def.radius && s > bestS) { bestS = s; best = rt.def; }
  }
  return best;
}

// ───────────────────────── surface info (shared by terrain splat + scatter) ─────────────────────────
export interface SurfaceInfo {
  /** metric distance from the coastline, >0 inland */
  shore: number;
  /** 0 = open grass/scrub, 1 = dense jungle floor */
  jungle: number;
  /** 0..1 dirt path */
  path: number;
  /** 0..1 forced bare rock (cliff bands, rocky islets) */
  rocky: number;
  /** 0..1 marsh mud / mangrove ground */
  marsh: number;
  island: IslandDef | undefined;
}

export function surfaceAt(x: number, z: number): SurfaceInfo {
  let best: IslandRT | undefined; let bestS = -Infinity;
  for (const rt of RT) {
    const dx = x - rt.def.x, dz = z - rt.def.z; const e = extentOf(rt);
    if (dx * dx + dz * dz > e * e) continue;
    const [lx, lz] = toLocal(rt.def, x, z);
    const s = -islandSdf(rt, lx, lz, x, z);
    if (s > bestS) { bestS = s; best = rt; }
  }
  const out: SurfaceInfo = { shore: bestS, jungle: 0, path: 0, rocky: 0, marsh: 0, island: best?.def };
  if (!best) return out;
  const [lx, lz] = toLocal(best.def, x, z);
  const n = noise.fbm(x * 0.03 + 50, z * 0.03, 3);
  for (const p of best.shape.paths) {
    const [d] = polyDist(p.pts, lx, lz);
    const wob = p.width * (1 + noise.noise(x * 0.08, z * 0.08) * 0.35);
    out.path = Math.max(out.path, 1 - smoothstep(wob * 0.5, wob, d));
  }
  for (const pad of best.pads) {
    if (pad.height < 0) continue;
    const d = Math.hypot(x - pad.x, z - pad.z);
    out.path = Math.max(out.path, (1 - smoothstep(pad.radius * 0.45, pad.radius * 0.95, d + n * pad.radius * 0.35)) * (0.45 + 0.3 * smoothstep(-0.2, 0.4, noise.fbm(x * 0.12, z * 0.12, 2))));
  }
  switch (best.def.kind) {
    case 'hollow': out.jungle = smoothstep(4, 30, bestS) * (0.9 + 0.3 * n); break;
    case 'fort': out.jungle = smoothstep(0.1, 0.5, n) * smoothstep(20, 50, bestS) * 0.6; out.rocky = smoothstep(0.35, 0.6, n) * 0.4; break;
    case 'lighthouse': out.rocky = 0.35 + 0.4 * smoothstep(-0.1, 0.4, n); break;
    case 'village': out.marsh = (1 - smoothstep(4, 22, bestS)) * 0.8 + smoothstep(0.2, 0.5, n) * 0.4; out.jungle = smoothstep(0.0, 0.5, -n) * 0.4; break;
    case 'homestead': out.jungle = smoothstep(0.2, 0.6, n) * 0.5; break;
    case 'cay': out.jungle = smoothstep(0.25, 0.6, n) * 0.35; break;
    default: break;
  }
  out.marsh = clamp01(out.marsh); out.jungle = clamp01(out.jungle * (1 - out.path));
  return out;
}

// ───────────────────────── The Hollow entrances ─────────────────────────
function hollowWorld(lx: number, lz: number): [number, number] { const d = ISLANDS[0]; return [d.x + lx, d.z + lz]; }
function entrance(id: HollowEntrance['id'], name: string, lx: number, lz: number, yOverride?: number): HollowEntrance {
  const [x, z] = hollowWorld(lx, lz);
  return { id, name, x, z, y: yOverride ?? Math.round(terrainHeight(x, z) * 10) / 10 };
}
/** Five cave entrances of The Hollow (world coords; y = ground/sea height at the mouth). */
export const HOLLOW_ENTRANCES: HollowEntrance[] = [
  entrance('sea_arch', 'Sea Arch', HOLLOW_INLET.x, 128, 0),
  entrance('sinkhole', 'Sinkhole', HOLLOW_SINK[0], HOLLOW_SINK[1]),
  entrance('mine_adit', 'Mine Adit', 154, 18),
  entrance('ravine_crack', 'Ravine Crack', -9, -104),
  entrance('smugglers_stair', "Smugglers' Stair", -180, 36),
];

// ───────────────────────── fast cached sampler ─────────────────────────
/** Fine grid resolution of the cached sampler (m). */
export const SAMPLE_RES = 1;
/** Fine blocks are BLOCK m square; blocks entirely deeper than DEEP_CUTOFF use the coarse grid. */
export const BLOCK = 32;
const COARSE = 8;
const DEEP_CUTOFF = -6;
interface Grid {
  rt: IslandRT; x0: number; z0: number; nb: number; // blocks per side
  coarse: Float32Array | null; cn: number;
  blocks: (Float32Array | null | 0)[]; // null = not computed, 0 = deep (use coarse)
}
const GRIDS: Grid[] = RT.map((rt) => {
  const e = extentOf(rt);
  const nb = Math.ceil((2 * e) / BLOCK);
  const x0 = Math.floor(rt.def.x - (nb * BLOCK) / 2), z0 = Math.floor(rt.def.z - (nb * BLOCK) / 2);
  return { rt, x0, z0, nb, coarse: null, cn: (nb * BLOCK) / COARSE + 1, blocks: new Array(nb * nb).fill(null) };
});
function gridFor(x: number, z: number): Grid | undefined {
  // nearest island centre whose grid contains the point (so overlapping grids partition space)
  let best: Grid | undefined, bd = Infinity;
  for (const g of GRIDS) {
    const span = g.nb * BLOCK;
    if (x >= g.x0 && z >= g.z0 && x < g.x0 + span && z < g.z0 + span) {
      const ex = x - g.rt.def.x, ez = z - g.rt.def.z; const d = Math.sqrt(ex * ex + ez * ez) - g.rt.def.radius * 1.2; // play7: no Math.hypot in the hot path
      if (d < bd) { bd = d; best = g; }
    }
  }
  return best;
}
function coarseOf(g: Grid): Float32Array {
  if (g.coarse) return g.coarse;
  const n = g.cn; const d = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) d[j * n + i] = terrainTopHeight(g.x0 + i * COARSE, g.z0 + j * COARSE); // cave4: cache the uncarved surface
  g.coarse = d; return d;
}
function coarseSample(g: Grid, x: number, z: number): number {
  const d = coarseOf(g); const n = g.cn;
  const fx = Math.min(n - 1.001, Math.max(0, (x - g.x0) / COARSE)), fz = Math.min(n - 1.001, Math.max(0, (z - g.z0) / COARSE));
  const i = Math.floor(fx), j = Math.floor(fz); const tx = fx - i, tz = fz - j; const k = j * n + i;
  return (d[k] + (d[k + 1] - d[k]) * tx) * (1 - tz) + (d[k + n] + (d[k + n + 1] - d[k + n]) * tx) * tz;
}
const BN = BLOCK / SAMPLE_RES + 1;
function blockOf(g: Grid, bi: number, bj: number): Float32Array | 0 {
  const idx = bj * g.nb + bi; const b = g.blocks[idx];
  if (b !== null) return b;
  // overlapping island grids: only the grid that sampleHeight resolves to owns the block
  if (gridFor(g.x0 + (bi + 0.5) * BLOCK, g.z0 + (bj + 0.5) * BLOCK) !== g) { g.blocks[idx] = 0; return 0; }
  // deep test on the coarse grid (block corners + interior, one coarse ring of margin)
  const c = coarseOf(g); const per = BLOCK / COARSE; let mx = -Infinity, mn = Infinity;
  for (let j = Math.max(0, bj * per - 1); j <= Math.min(g.cn - 1, (bj + 1) * per + 1); j++)
    for (let i = Math.max(0, bi * per - 1); i <= Math.min(g.cn - 1, (bi + 1) * per + 1); i++) { const v = c[j * g.cn + i]; mx = Math.max(mx, v); mn = Math.min(mn, v); }
  // coarse is enough for open water, and for smooth sub-tidal flats
  if (mx < DEEP_CUTOFF || (mx < -0.6 && mx - mn < 2.5)) { g.blocks[idx] = 0; return 0; }
  const d = new Float32Array(BN * BN); const bx = g.x0 + bi * BLOCK, bz = g.z0 + bj * BLOCK;
  for (let j = 0; j < BN; j++) for (let i = 0; i < BN; i++) d[j * BN + i] = terrainTopHeight(bx + i * SAMPLE_RES, bz + j * SAMPLE_RES); // cave4
  g.blocks[idx] = d; return d;
}
/**
 * Fast terrain height: bilinear over lazily computed 1 m blocks (32 m) per island, 4 m grid in deep water.
 * Error vs terrainHeight: a few cm on walkable ground, up to ~1.5 m on vertical cliff faces.
 */
export function sampleHeight(x: number, z: number): number { return caveCarve(x, z, sampleTopHeight(x, z)); } // cave4
/** cave4: fast uncarved terrain (the mountain surface, also over the cave): terrain mesh, vegetation, cave roof. */
export function sampleTopHeight(x: number, z: number): number {
  const g = gridFor(x, z);
  if (!g) return seabedHeight(x, z);
  const bi = Math.floor((x - g.x0) / BLOCK), bj = Math.floor((z - g.z0) / BLOCK);
  const d = blockOf(g, bi, bj);
  if (d === 0) return coarseSample(g, x, z);
  const fx = (x - g.x0 - bi * BLOCK) / SAMPLE_RES, fz = (z - g.z0 - bj * BLOCK) / SAMPLE_RES;
  const i = Math.min(BN - 2, Math.floor(fx)), j = Math.min(BN - 2, Math.floor(fz)); const tx = fx - i, tz = fz - j;
  const k = j * BN + i;
  return (d[k] + (d[k + 1] - d[k]) * tx) * (1 - tz) + (d[k + BN] + (d[k + BN + 1] - d[k + BN]) * tx) * tz;
}
/**
 * Pre-compute every non-deep block (call during a loading screen to avoid first-touch hitches).
 * With `part/parts`, only every parts-th block (for splitting the work across workers).
 */
export function warmHeightCache(part = 0, parts = 1): void {
  let k = 0;
  for (const g of GRIDS) for (let j = 0; j < g.nb; j++) for (let i = 0; i < g.nb; i++) { if (k++ % parts === part) blockOf(g, i, j); }
}

/** Block-level access for mesh builders. `data` is null for deep blocks (use sampleHeight at coarse spacing). */
export interface HeightBlock { x0: number; z0: number; size: number; n: number; res: number; data: Float32Array | null; }
export function islandBlocks(id: string): HeightBlock[] {
  const g = GRIDS.find((q) => q.rt.def.id === id); if (!g) return [];
  const out: HeightBlock[] = [];
  for (let j = 0; j < g.nb; j++) for (let i = 0; i < g.nb; i++) {
    const d = blockOf(g, i, j);
    out.push({ x0: g.x0 + i * BLOCK, z0: g.z0 + j * BLOCK, size: BLOCK, n: BN, res: SAMPLE_RES, data: d === 0 ? null : d });
  }
  return out;
}

/** Snapshot of the computed height cache (for handing a worker's results to the main thread). */
export interface HeightCacheSnapshot { grids: { coarse: Float32Array | null; blocks: (Float32Array | null | 0)[] }[]; }
export function exportHeightCache(): HeightCacheSnapshot {
  return { grids: GRIDS.map((g) => ({ coarse: g.coarse, blocks: g.blocks.slice() })) };
}
/** Install a cache computed elsewhere (same world definition). Existing entries are kept. */
export function importHeightCache(snap: HeightCacheSnapshot): void {
  snap.grids.forEach((sg, gi) => {
    const g = GRIDS[gi]; if (!g) return;
    if (!g.coarse && sg.coarse) g.coarse = sg.coarse;
    sg.blocks.forEach((b, i) => { if (g.blocks[i] === null && b !== null) g.blocks[i] = b; });
  });
}
