/**
 * OWNER: gameplay worker. Boat type definitions (GDD §5) + hull geometry helpers shared by
 * the physics (deck bounds, buoyancy points) and the procedural placeholder visuals.
 *
 * Boat local frame: +Z = bow (forward), +X = port (left), +Y = up. Origin = design waterline at midships.
 */
export type BoatType = 'raft' | 'skiff' | 'trawler' | 'runner' | 'tug';
export const BOAT_TYPES: BoatType[] = ['raft', 'skiff', 'trawler', 'runner', 'tug'];

export interface SeatDef {
  /**
   * Boat-local seat marker (matches the `seat_*` markers of the boat_* models): for `sit` the seat surface under the
   * hips, for `stand` the floor under the feet.
   */
  x: number; y: number; z: number;
  driver: boolean;
  pose: 'sit' | 'stand';
  /** Where you step out when leaving the seat (boat-local x, z on the deck). Default: beside the seat. */
  exit?: [number, number];
}
/** Axis-aligned (boat-local) obstacle on deck, e.g. a cabin. Players can't walk through it. */
export interface DeckObstacle { x: number; z: number; hx: number; hz: number; }

/**
 * Hull lines — the exact parameters tools/assets/proc/boats.mjs `hull()` lofts the boat_* models from, so the
 * physics deck/hull outline is the drawn hull. D = keel→gunwale depth, Tk = keel depth below the waterline.
 */
export interface HullLines { D: number; Tk: number; sheer: number; transom: number; vee: number; flare: number; bowRise: number; maxAt: number; }

export interface BoatDef {
  type: BoatType; name: string; tier: number;
  /** Hull dimensions (m): length overall, moulded beam (gunwale beam before flare), draft, freeboard (midships). */
  length: number; beam: number; draft: number; freeboard: number;
  /** Walkable deck height above waterline (local y) = the model's deck marker (raft: top of the cross-beams the feet rest on). */
  deckY: number;
  /** Bulwark/rail height above the deck (m). Rails >= RAIL_BLOCK keep you aboard unless you jump over them. */
  rail: number;
  /** Hull lines (null = rectangular log raft). */
  lines: HullLines | null;
  mass: number;
  /** Top forward speed (m/s), reverse speed (m/s), forward acceleration (m/s²). */
  maxSpeed: number; reverseSpeed: number; accel: number;
  /** Max yaw rate (rad/s), how fast yaw rate builds (rad/s²), min steering authority at zero speed (0..1). */
  turnRate: number; turnAccel: number; minTurn: number;
  /** Lateral (keel) drag, 1/s. Lower = more drift in turns. */
  latDrag: number;
  /** Throttle response (1/s). */
  spool: number;
  /** Roll into turns, bow lift under throttle (visual feel). */
  lean: number; bowLift: number;
  hull: number; hold: number;
  seats: SeatDef[];
  obstacles: DeckObstacle[];
  /** Deck spans boat-local z in [deckZ0, deckZ1] (stern → bow end of the walkable floor). */
  deckZ0: number; deckZ1: number;
  /** Has a motor (fuel) — raft rows/sails forever. */
  motor: boolean;
}

/** Rails at least this tall (m above deck) can't be walked through. */
export const RAIL_BLOCK = 0.65;

export const BOATS: Record<BoatType, BoatDef> = {
  raft: {
    type: 'raft', name: 'Driftwood Raft', tier: 0,
    length: 3.4, beam: 2.1, draft: 0.14, freeboard: 0.3, deckY: 0.27, rail: 0, lines: null, deckZ0: -1.6, deckZ1: 1.6,
    mass: 320, maxSpeed: 4.4, reverseSpeed: 1.6, accel: 1.5,
    turnRate: 0.7, turnAccel: 1.6, minTurn: 0.6, latDrag: 1.6, spool: 1.2,
    lean: 0.05, bowLift: 0.0, hull: 120, hold: 6, motor: false,
    seats: [{ x: 0.25, y: 0.27, z: -1.25, driver: true, pose: 'stand', exit: [-0.4, -0.6] }],
    obstacles: [{ x: 0, z: 0.55, hx: 0.07, hz: 0.07 }, { x: -0.55, z: -1.15, hx: 0.27, hz: 0.22 }],
  },
  skiff: {
    type: 'skiff', name: 'Patchwork Skiff', tier: 1,
    length: 4.7, beam: 1.65, draft: 0.24, freeboard: 0.54, deckY: -0.06, rail: 0.6,
    lines: { D: 0.78, Tk: 0.24, sheer: 0.22, transom: 0.78, vee: 0.35, flare: 0.1, bowRise: 0.45, maxAt: 0.45 }, deckZ0: -2.25, deckZ1: 1.45,
    mass: 520, maxSpeed: 9.5, reverseSpeed: 2.5, accel: 3.0,
    turnRate: 0.95, turnAccel: 2.6, minTurn: 0.2, latDrag: 2.2, spool: 1.8,
    lean: 0.09, bowLift: 1.1, hull: 260, hold: 10, motor: true,
    seats: [{ x: 0, y: 0.33, z: -1.55, driver: true, pose: 'sit', exit: [0, -0.7] }, { x: 0, y: 0.33, z: 0.35, driver: false, pose: 'sit', exit: [0, -0.5] }],
    obstacles: [],
  },
  trawler: {
    type: 'trawler', name: 'Trawler', tier: 2,
    length: 9.6, beam: 3.3, draft: 0.85, freeboard: 1.15, deckY: 0.38, rail: 0.77,
    lines: { D: 2.0, Tk: 0.85, sheer: 0.45, transom: 0.82, vee: 0.25, flare: 0.08, bowRise: 0.3, maxAt: 0.5 }, deckZ0: -4.72, deckZ1: 4.3,
    mass: 4200, maxSpeed: 8.4, reverseSpeed: 2.4, accel: 1.7,
    turnRate: 0.42, turnAccel: 0.9, minTurn: 0.15, latDrag: 2.6, spool: 0.9,
    lean: 0.035, bowLift: 0.35, hull: 500, hold: 18, motor: true,
    seats: [
      { x: 0, y: 0.38, z: 1.7, driver: true, pose: 'stand', exit: [0.5, -0.5] },
      { x: 0.9, y: 0.38, z: -2.2, driver: false, pose: 'stand' }, { x: -0.9, y: 0.38, z: -2.9, driver: false, pose: 'stand' },
    ],
    obstacles: [
      { x: 0, z: 1.2, hx: 1.05, hz: 1.15 },      // wheelhouse
      { x: 0, z: -1.4, hx: 0.66, hz: 0.3 },      // winch drum
      { x: 1.0, z: -3.3, hx: 0.3, hz: 0.25 },    // crate
      { x: 0, z: 2.95, hx: 0.09, hz: 0.09 },     // mast
    ],
  },
  runner: {
    type: 'runner', name: 'Runner', tier: 3,
    length: 7.4, beam: 2.3, draft: 0.38, freeboard: 0.67, deckY: 0.12, rail: 0.55,
    lines: { D: 1.05, Tk: 0.38, sheer: 0.12, transom: 0.9, vee: 0.95, flare: 0.04, bowRise: 0.55, maxAt: 0.35 }, deckZ0: -3.6, deckZ1: 0.9,
    mass: 1300, maxSpeed: 16, reverseSpeed: 3.0, accel: 4.6,
    turnRate: 0.85, turnAccel: 2.2, minTurn: 0.15, latDrag: 1.9, spool: 2.2,
    lean: 0.06, bowLift: 1.6, hull: 420, hold: 12, motor: true,
    seats: [{ x: 0.35, y: 0.63, z: -0.35, driver: true, pose: 'sit', exit: [0.3, -1.3] }, { x: -0.45, y: 0.63, z: -0.35, driver: false, pose: 'sit', exit: [-0.3, -1.3] }],
    obstacles: [
      { x: 0, z: 2.3, hx: 1.25, hz: 1.45 },      // closed foredeck + windscreen
      { x: 0.35, z: 0.45, hx: 0.35, hz: 0.28 },  // console
      { x: 0.35, z: -0.42, hx: 0.24, hz: 0.24 }, { x: -0.45, z: -0.42, hx: 0.24, hz: 0.24 }, // bucket seats
    ],
  },
  tug: {
    type: 'tug', name: 'Ironclad Tug', tier: 4,
    length: 11.5, beam: 4.4, draft: 1.25, freeboard: 1.25, deckY: 0.55, rail: 0.7,
    lines: { D: 2.5, Tk: 1.25, sheer: 0.55, transom: 0.86, vee: 0.2, flare: 0.1, bowRise: 0.25, maxAt: 0.5 }, deckZ0: -5.65, deckZ1: 5.25,
    mass: 7800, maxSpeed: 8.8, reverseSpeed: 2.8, accel: 1.8,
    turnRate: 0.4, turnAccel: 0.8, minTurn: 0.18, latDrag: 2.8, spool: 0.8,
    lean: 0.025, bowLift: 0.25, hull: 900, hold: 24, motor: true,
    seats: [
      { x: 0, y: 2.45, z: 2.0, driver: true, pose: 'stand', exit: [0.7, -0.8] },
      { x: 1.4, y: 0.55, z: -2.4, driver: false, pose: 'stand' }, { x: -1.4, y: 0.55, z: -2.4, driver: false, pose: 'stand' },
      { x: 0, y: 0.55, z: 3.6, driver: false, pose: 'stand' },
    ],
    obstacles: [
      { x: 0, z: 1.4, hx: 1.5, hz: 1.7 },        // armored wheelhouse
      { x: 0, z: -3.6, hx: 0.45, hz: 0.25 },     // towing bitt
      { x: 1.4, z: -4.8, hx: 0.14, hz: 0.14 }, { x: -1.4, z: -4.8, hx: 0.14, hz: 0.14 },
      { x: 1.2, z: 4.0, hx: 0.14, hz: 0.14 }, { x: -1.2, z: 4.0, hx: 0.14, hz: 0.14 },
    ],
  },
};

// ───────────────────────── hull geometry (mirrors tools/assets/proc/boats.mjs hull()) ─────────────────────────
const smooth01 = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const SECTION_PTS = 7;
/** Half-section polyline (keel → gunwale) at boat-local z: x[k], y[k]. */
function section(def: BoatDef, lz: number, xs: number[], ys: number[]): void {
  const L = def.length, B = def.beam, h = def.lines!;
  const t = Math.min(1, Math.max(0, lz / L + 0.5));
  let hb = t < h.maxAt ? h.transom + (1 - h.transom) * Math.sin((t / h.maxAt) * Math.PI / 2) : Math.pow(Math.max(0, Math.cos(((t - h.maxAt) / (1 - h.maxAt)) * Math.PI / 2)), 0.75);
  hb *= B / 2; if (t >= 1) hb = 0.0001;
  const keel = -h.Tk + (h.Tk + h.bowRise * h.D) * Math.pow(smooth01(0.6, 1, t), 1.6) + (t < 0.05 ? (0.05 - t) * h.Tk * 2 : 0);
  const gun = h.D - h.Tk + h.sheer * Math.pow(smooth01(0.45, 1, t), 2) + (t < 0.1 ? 0.02 : 0);
  const vb = keel + (gun - keel) * 0.18 * (0.3 + h.vee);
  for (let k = 0; k < SECTION_PTS; k++) {
    const s = k / (SECTION_PTS - 1);
    if (s <= 0.35) { const u = s / 0.35; xs[k] = hb * 0.86 * Math.pow(u, 0.9); ys[k] = keel + (vb - keel) * (h.vee * u + (1 - h.vee) * u * u); }
    else { const u = (s - 0.35) / 0.65; xs[k] = hb * (0.86 + 0.14 * Math.sin(u * Math.PI / 2)) + h.flare * hb * u * u; ys[k] = vb + (gun - vb) * u; }
  }
}
const SX: number[] = [], SY: number[] = [];
/** Hull half width (m) at boat-local z and height y (inside of the planking). */
export function hullWidthAt(def: BoatDef, lz: number, y: number): number {
  if (!def.lines) return Math.abs(lz) <= def.length / 2 ? def.beam / 2 : 0;
  if (lz < -def.length / 2 || lz > def.length / 2) return 0;
  section(def, lz, SX, SY);
  if (y <= SY[0]) return 0;
  for (let k = 1; k < SECTION_PTS; k++) if (SY[k] >= y) { const u = (y - SY[k - 1]) / Math.max(1e-6, SY[k] - SY[k - 1]); return SX[k - 1] + (SX[k] - SX[k - 1]) * u; }
  return SX[SECTION_PTS - 1];
}
/** Gunwale height (local y) at boat-local z. */
export function gunwaleY(def: BoatDef, lz: number): number {
  if (!def.lines) return def.freeboard;
  section(def, lz, SX, SY); return SY[SECTION_PTS - 1];
}

/** Hull half-beam at the gunwale (m) at boat-local z. */
export function hullHalfBeam(def: BoatDef, lz: number): number {
  if (!def.lines) return Math.abs(lz) <= def.length / 2 ? def.beam / 2 : 0;
  if (lz < -def.length / 2 || lz > def.length / 2) return 0;
  section(def, lz, SX, SY); return SX[SECTION_PTS - 1];
}

/** Half-width (m) of the walkable deck floor at local z (where your feet are supported). */
export function deckHalfWidth(def: BoatDef, lz: number): number {
  if (lz < def.deckZ0 - 1e-9 || lz > def.deckZ1 + 1e-9) return 0;
  if (!def.lines) return def.beam / 2 - 0.02;
  return Math.max(0, hullWidthAt(def, lz, def.deckY + 0.02) - 0.08);
}
/** Half-length of the deck measured from midships (the deck may be asymmetric: see deckZ0/deckZ1). */
export function deckHalfLength(def: BoatDef): number { return Math.max(-def.deckZ0, def.deckZ1); }
/** Half-width the player's centre can reach inside tall bulwarks (body radius r against the inner rail). */
export function railHalfWidth(def: BoatDef, lz: number, r: number): number {
  if (!def.lines) return deckHalfWidth(def, lz);
  return Math.max(0, Math.min(hullWidthAt(def, lz, def.deckY + 0.5), hullWidthAt(def, lz, def.deckY + 0.05) + 0.1) - r);
}

/** True if (lx,lz) lies on the deck (margin > 0 grows the area). */
export function onDeck(def: BoatDef, lx: number, lz: number, margin = 0): boolean {
  if (lz < def.deckZ0 - margin || lz > def.deckZ1 + margin) return false;
  return Math.abs(lx) <= deckHalfWidth(def, Math.max(def.deckZ0, Math.min(def.deckZ1, lz))) + margin;
}

/** Circles (local z offsets + radius) used for boat-vs-boat collision. */
export function boatCircles(def: BoatDef): { z: number; r: number }[] {
  const r = Math.max(def.beam / 2, def.length / 4) * 0.95;
  return [{ z: def.length / 4, r }, { z: -def.length / 4, r }];
}
export function boatRadius(def: BoatDef): number { return Math.hypot(def.length / 2, def.beam / 2); }
