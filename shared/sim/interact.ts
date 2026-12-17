/** OWNER: gameplay worker. E-key interactions (board / helm / sit / leave). Used by sim AND HUD prompt. */
import { BOATS, deckHalfWidth, hullHalfBeam, onDeck, type BoatDef, type SeatDef } from '../boats';
import type { BoatState, PlayerState } from './types';
import { attachToBoat, playerWorldPos, seatPos, type PlayerWorld } from './player';
import { clamp, worldToLocal, type Vec3 } from './math';
import { findLadder, releaseClimb, startClimb, ladderExitTop } from './ladder';

export type InteractionKind = 'board' | 'helm' | 'seat' | 'leave' | 'climb' | 'release';
export interface Interaction { kind: InteractionKind; boat: number; seat: number; label: string; }

const BOARD_REACH = 2.1;
const SEAT_REACH = 1.7;
const tmp: Vec3 = [0, 0, 0];

function freeSeat(b: BoatState): number {
  const i = b.seats.findIndex((s) => s === 0);
  return i;
}

/** What pressing E would do right now (or null). Pure — no mutation. */
export function findInteraction(world: PlayerWorld, p: PlayerState): Interaction | null {
  if (p.hp <= 0) return null;
  if (p.mode === 'seat' && p.boat) {
    return { kind: 'leave', boat: p.boat, seat: p.seat, label: p.seat === 0 ? 'Leave helm' : 'Stand up' };
  }
  if (p.boat) {
    const b = world.boats.get(p.boat); if (!b) return null;
    if (p.mode !== 'ground') return null;
    const def = BOATS[b.type];
    let best = -1, bestD = SEAT_REACH;
    def.seats.forEach((s, i) => {
      if (b.seats[i] !== 0) return;
      // Seats inside a cabin (helm in a wheelhouse) are reached from their exit point (the door).
      const [ex, ez] = seatExit(def, s);
      const d = Math.min(Math.hypot(s.x - p.x, s.z - p.z), Math.hypot(ex - p.x, ez - p.z));
      if (d < bestD) { bestD = d; best = i; }
    });
    if (best < 0) return null;
    return { kind: best === 0 ? 'helm' : 'seat', boat: b.id, seat: best, label: best === 0 ? 'Take helm' : 'Sit' };
  }
  // Ladders: let go, or grab the one at your feet / the top of the one you stand above.
  if (p.mode === 'climb') return { kind: 'release', boat: 0, seat: -1, label: 'Let go' };
  {
    const li = findLadder(p.x, p.y, p.z, true);
    if (li >= 0) return { kind: 'climb', boat: 0, seat: li, label: Math.abs(p.y - ladderExitTop(li)) < 0.4 ? 'Climb down' : 'Climb ladder' };
  }
  // On foot / swimming: board the nearest boat in reach.
  const wp = playerWorldPos(p, world.boats, [0, 0, 0]);
  let best: BoatState | null = null, bestD = BOARD_REACH;
  for (const b of world.boats.values()) {
    const def = BOATS[b.type];
    if (Math.abs(wp[0] - b.x) > def.length + 3 || Math.abs(wp[2] - b.z) > def.length + 3) continue;
    worldToLocal(b, wp[0], wp[1], wp[2], tmp);
    const ly = tmp[1];
    if (ly < -def.draft - 2.2 || ly > def.deckY + 2.2) continue;
    const hl = def.length / 2;
    const cz = clamp(tmp[2], -hl, hl);
    const hw = hullHalfBeam(def, cz);
    const dx = Math.max(0, Math.abs(tmp[0]) - hw), dz = Math.max(0, Math.abs(tmp[2]) - hl);
    const d = Math.hypot(dx, dz);
    if (d < bestD) { bestD = d; best = b; }
  }
  if (!best) return null;
  const def = BOATS[best.type];
  const seat = best.seats[0] === 0 ? 0 : freeSeat(best);
  const noun = def.name.split(' ').pop()!.toLowerCase();
  return { kind: 'board', boat: best.id, seat, label: `Board ${noun}` };
}

/** Where you stand when leaving a seat (boat-local x, z on the main deck). */
export function seatExit(def: BoatDef, s: SeatDef): [number, number] {
  return s.exit ? [s.exit[0], s.exit[1]] : [s.x + (s.x >= 0 ? -0.55 : 0.55), s.z];
}

export function sitInSeat(p: PlayerState, b: BoatState, seat: number): void {
  const sp = seatPos(b, seat);
  b.seats[seat] = p.id;
  p.boat = b.id; p.seat = seat; p.mode = 'seat';
  p.x = sp[0]; p.y = sp[1]; p.z = sp[2]; p.vx = p.vy = p.vz = 0; p.face = 0;
}

export function leaveSeat(p: PlayerState, b: BoatState | undefined): void {
  if (b && p.seat >= 0 && b.seats[p.seat] === p.id) {
    b.seats[p.seat] = 0;
    if (p.seat === 0) { b.inThrottle = 0; b.inSteer = 0; }
  }
  if (b) {
    const def = BOATS[b.type]; const s = def.seats[p.seat] ?? def.seats[0];
    let [x, z] = seatExit(def, s);
    if (!onDeck(def, x, z, -0.3)) { z = clamp(z, def.deckZ0 + 0.4, def.deckZ1 - 0.4); x = clamp(x, -deckHalfWidth(def, z) + 0.4, deckHalfWidth(def, z) - 0.4); }
    p.x = x; p.y = def.deckY; p.z = z;
  }
  p.seat = -1; p.mode = 'ground'; p.vx = p.vy = p.vz = 0;
}

/** Apply the E interaction for this player (authoritative on server, predicted on client). */
export function doInteract(world: PlayerWorld, p: PlayerState): void {
  const it = findInteraction(world, p);
  if (!it) return;
  if (it.kind === 'climb') { startClimb(p, it.seat); return; }
  if (it.kind === 'release') { releaseClimb(p, false); return; }
  const b = world.boats.get(it.boat);
  if (!b) return;
  if (it.kind === 'leave') { leaveSeat(p, b); return; }
  if (it.kind === 'helm' || it.kind === 'seat') { sitInSeat(p, b, it.seat); return; }
  // board from outside
  if (it.seat >= 0) {
    if (!p.boat) attachToBoat(p, b, 0, BOATS[b.type].deckY, 0, 0, 0, 0);
    sitInSeat(p, b, it.seat);
  } else {
    // Boat full: climb onto the deck at the nearest point.
    const wp = playerWorldPos(p, world.boats, [0, 0, 0]);
    worldToLocal(b, wp[0], wp[1], wp[2], tmp);
    const def = BOATS[b.type];
    const z = clamp(tmp[2], def.deckZ0 + 0.4, def.deckZ1 - 0.4);
    const x = clamp(tmp[0], -deckHalfWidth(def, z) + 0.4, deckHalfWidth(def, z) - 0.4);
    attachToBoat(p, b, x, def.deckY, z, 0, 0, 0);
  }
}
