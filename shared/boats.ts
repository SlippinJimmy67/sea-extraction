/**
 * OWNER: gameplay worker. Boat type definitions (GDD §5) + hull geometry helpers shared by
 * the physics (deck bounds, buoyancy points) and the procedural placeholder visuals.
 *
 * Boat local frame: +Z = bow (forward), +X = port (left), +Y = up. Origin = design waterline at midships.
 */
export type BoatType = 'raft' | 'skiff' | 'trawler' | 'runner' | 'tug';
export const BOAT_TYPES: BoatType[] = ['raft', 'skiff', 'trawler', 'runner', 'tug'];

export interface SeatDef {
  /** Local position of the seat (hips). y is relative to the waterline. */
  x: number; y: number; z: number;
  driver: boolean;
}
/** Axis-aligned (boat-local) obstacle on deck, e.g. a cabin. Players can't walk through it. */
export interface DeckObstacle { x: number; z: number; hx: number; hz: number; }

export interface BoatDef {
  type: BoatType; name: string; tier: number;
  /** Hull dimensions (m). */
  length: number; beam: number; draft: number; freeboard: number;
  /** Walkable deck height above waterline (local y). */
  deckY: number;
  /** Fraction of the length (from the stern) where the bow taper starts. */
  bowStart: number;
  /** Stern (transom) width as a fraction of the beam. */
  transom: number;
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
  /** Has a motor (fuel) — raft rows/sails forever. */
  motor: boolean;
}

export const BOATS: Record<BoatType, BoatDef> = {
  raft: {
    type: 'raft', name: 'Driftwood Raft', tier: 0,
    length: 3.6, beam: 2.4, draft: 0.2, freeboard: 0.18, deckY: 0.2, bowStart: 0.85, transom: 1.0,
    mass: 320, maxSpeed: 4.4, reverseSpeed: 1.6, accel: 1.5,
    turnRate: 0.7, turnAccel: 1.6, minTurn: 0.6, latDrag: 1.6, spool: 1.2,
    lean: 0.05, bowLift: 0.0, hull: 120, hold: 6, motor: false,
    seats: [{ x: 0, y: 0.45, z: -1.05, driver: true }],
    obstacles: [],
  },
  skiff: {
    type: 'skiff', name: 'Patchwork Skiff', tier: 1,
    length: 4.9, beam: 1.85, draft: 0.32, freeboard: 0.5, deckY: 0.02, bowStart: 0.42, transom: 0.78,
    mass: 520, maxSpeed: 9.5, reverseSpeed: 2.5, accel: 3.0,
    turnRate: 0.95, turnAccel: 2.6, minTurn: 0.2, latDrag: 2.2, spool: 1.8,
    lean: 0.09, bowLift: 1.1, hull: 260, hold: 10, motor: true,
    seats: [{ x: 0.35, y: 0.36, z: -1.75, driver: true }, { x: 0, y: 0.36, z: 0.25, driver: false }],
    obstacles: [],
  },
  trawler: {
    type: 'trawler', name: 'Trawler', tier: 2,
    length: 9.6, beam: 3.3, draft: 0.75, freeboard: 1.0, deckY: 0.85, bowStart: 0.5, transom: 0.82,
    mass: 4200, maxSpeed: 8.4, reverseSpeed: 2.4, accel: 1.7,
    turnRate: 0.42, turnAccel: 0.9, minTurn: 0.15, latDrag: 2.6, spool: 0.9,
    lean: 0.035, bowLift: 0.35, hull: 500, hold: 18, motor: true,
    seats: [
      { x: 0, y: 1.3, z: -0.55, driver: true },
      { x: 1.05, y: 1.3, z: -3.2, driver: false }, { x: -1.05, y: 1.3, z: -3.2, driver: false },
    ],
    obstacles: [{ x: 0, z: 0.9, hx: 1.05, hz: 1.2 }],
  },
  runner: {
    type: 'runner', name: 'Runner', tier: 3,
    length: 7.4, beam: 2.3, draft: 0.38, freeboard: 0.62, deckY: 0.18, bowStart: 0.45, transom: 0.86,
    mass: 1300, maxSpeed: 16, reverseSpeed: 3.0, accel: 4.6,
    turnRate: 0.85, turnAccel: 2.2, minTurn: 0.15, latDrag: 1.9, spool: 2.2,
    lean: 0.06, bowLift: 1.6, hull: 420, hold: 12, motor: true,
    seats: [{ x: 0.45, y: 0.58, z: -0.6, driver: true }, { x: -0.45, y: 0.58, z: -0.6, driver: false }],
    obstacles: [],
  },
  tug: {
    type: 'tug', name: 'Ironclad Tug', tier: 4,
    length: 10.6, beam: 3.9, draft: 1.0, freeboard: 1.15, deckY: 1.05, bowStart: 0.55, transom: 0.85,
    mass: 7800, maxSpeed: 8.8, reverseSpeed: 2.8, accel: 1.8,
    turnRate: 0.4, turnAccel: 0.8, minTurn: 0.18, latDrag: 2.8, spool: 0.8,
    lean: 0.025, bowLift: 0.25, hull: 900, hold: 24, motor: true,
    seats: [
      { x: 0, y: 1.5, z: -0.9, driver: true },
      { x: 1.3, y: 1.5, z: -3.4, driver: false }, { x: -1.3, y: 1.5, z: -3.4, driver: false },
      { x: 0, y: 1.5, z: 3.3, driver: false },
    ],
    obstacles: [{ x: 0, z: 0.75, hx: 1.25, hz: 1.35 }],
  },
};

/** Hull half-beam (m) at boat-local z. Shared by visuals and deck bounds so they always agree. */
export function hullHalfBeam(def: BoatDef, lz: number): number {
  const s = lz / def.length + 0.5; // 0 = stern, 1 = bow
  if (s < 0 || s > 1) return 0;
  const hb = def.beam / 2;
  if (def.type === 'raft') return hb; // rectangular log raft
  if (s < def.bowStart) {
    const u = s / def.bowStart; const e = u * u * (3 - 2 * u);
    return hb * (def.transom + (1 - def.transom) * Math.sqrt(e));
  }
  const u = (s - def.bowStart) / (1 - def.bowStart);
  return hb * Math.max(0, 1 - Math.pow(u, 2.1));
}

/** Half-width of the walkable deck at local z (hull minus bulwark/rail inset). */
export function deckHalfWidth(def: BoatDef, lz: number): number {
  return Math.max(0, hullHalfBeam(def, lz) - (def.type === 'raft' ? 0.05 : 0.18));
}
export function deckHalfLength(def: BoatDef): number { return def.length / 2 - (def.type === 'raft' ? 0.05 : 0.25); }

/** True if (lx,lz) lies on the deck (margin > 0 grows the area). */
export function onDeck(def: BoatDef, lx: number, lz: number, margin = 0): boolean {
  const hl = deckHalfLength(def) + margin;
  if (lz < -hl || lz > hl) return false;
  return Math.abs(lx) <= deckHalfWidth(def, Math.max(-deckHalfLength(def), Math.min(deckHalfLength(def), lz))) + margin;
}

/** Circles (local z offsets + radius) used for boat-vs-boat collision. */
export function boatCircles(def: BoatDef): { z: number; r: number }[] {
  const r = Math.max(def.beam / 2, def.length / 4) * 0.95;
  return [{ z: def.length / 4, r }, { z: -def.length / 4, r }];
}
export function boatRadius(def: BoatDef): number { return Math.hypot(def.length / 2, def.beam / 2); }
