/**
 * OWNER: gameplay worker (integration). Ladders (shared/pois.ts LADDERS): climb with E or by walking into the rungs,
 * W/S to go up / down, step off onto the floor at the top, E or jump to let go. Deterministic, stateless apart from
 * `p.mode = 'climb'`: the ladder in use is always the one whose line the player is on.
 */
import { LADDERS, type Ladder } from '../pois';
import { sampleHeight } from '../world';
import { structureGround } from './staticWorld';
import { SIM_DT, type PlayerState } from './types';

export const LADDER = {
  /** Horizontal reach to grab a ladder from its foot (E or walking into it). */
  reach: 0.8,
  /** Horizontal reach to grab it from the floor at the top (E / walking backwards over the edge). */
  topReach: 1.6,
  up: 2.7, down: 3.4,
  /** Snap toward the ladder line / exit point (m/s). */
  slide: 3.2,
  /** Exit point distance in front of the ladder line (onto the floor it leads to). */
  exit: 1.05,
} as const;

/** Floor height you step onto at the top of each ladder (-Infinity if it leads nowhere walkable). */
const exitTops: number[] = LADDERS.map((l) => {
  const fx = Math.sin(l.face), fz = Math.cos(l.face);
  const ax = l.x + fx * LADDER.exit, az = l.z + fz * LADDER.exit;
  const s = structureGround(ax, az, l.y1 + 0.4, 0, 0.3);
  const g = sampleHeight(ax, az);
  const top = Math.max(s, g <= l.y1 + 0.4 ? g : -Infinity);
  return top > l.y0 + 0.8 ? top : -Infinity;
});

export function ladderExitTop(i: number): number { return exitTops[i]; }

/** Index of the ladder a player at (x, y, z) can grab (from the foot or the top), or -1. */
export function findLadder(x: number, y: number, z: number, fromTop: boolean): number {
  let best = -1, bd = Infinity;
  for (let i = 0; i < LADDERS.length; i++) {
    const l = LADDERS[i];
    const dx = x - l.x, dz = z - l.z; const d = Math.hypot(dx, dz);
    if (d > LADDER.topReach) continue;
    const top = exitTops[i];
    const fx = Math.sin(l.face), fz = Math.cos(l.face);
    let ok = false;
    if (d <= LADDER.reach && y >= l.y0 - 1.6 && y <= (top > -Infinity ? top : l.y1) - 0.9) ok = true; // at the foot / on the way up
    if (fromTop && top > -Infinity && Math.abs(y - top) < 0.35 && dx * fx + dz * fz > -0.2) ok = true; // on the floor above it
    if (ok && d < bd) { bd = d; best = i; }
  }
  return best;
}

/** Index of the ladder a climber is on (its line, or the exit strip above it), or -1. */
function currentLadder(p: PlayerState): number {
  let best = -1, bd = Infinity;
  for (let i = 0; i < LADDERS.length; i++) {
    const l = LADDERS[i];
    const d = Math.hypot(p.x - l.x, p.z - l.z);
    if (d > LADDER.exit + 0.3 || d >= bd) continue;
    const top = exitTops[i] > -Infinity ? exitTops[i] : l.y1;
    if (p.y < l.y0 - 1 || p.y > top + 0.5) continue;
    bd = d; best = i;
  }
  return best;
}

export function startClimb(p: PlayerState, i: number): void {
  p.mode = 'climb'; p.vx = p.vy = p.vz = 0; p.crouch = false; p.sprint = false; p.aim = false;
  p.face = LADDERS[i].face;
}

/** Let go of the ladder (E / jump): drop back off it. */
export function releaseClimb(p: PlayerState, jump: boolean): void {
  const i = currentLadder(p); const l: Ladder | undefined = LADDERS[i];
  p.mode = 'air'; p.coyote = 0;
  const fx = l ? Math.sin(l.face) : 0, fz = l ? Math.cos(l.face) : 0;
  p.vx = -fx * (jump ? 3 : 1.2); p.vz = -fz * (jump ? 3 : 1.2); p.vy = jump ? 3.5 : 0;
}

/** Walking into a ladder's foot (forward input pushing toward the rungs) grabs it. */
export function autoGrab(p: PlayerState, wx: number, wz: number): boolean {
  if (wx * wx + wz * wz < 0.25) return false;
  const i = findLadder(p.x, p.y, p.z, false); if (i < 0) return false;
  const l = LADDERS[i];
  const wl = Math.hypot(wx, wz);
  if ((wx * Math.sin(l.face) + wz * Math.cos(l.face)) / wl < 0.6) return false;
  startClimb(p, i); return true;
}

/**
 * One climbing step. `mz` = forward input (+ up, - down). Returns false if the player left the ladder
 * (mode already switched).
 */
export function stepClimb(p: PlayerState, mz: number): boolean {
  const dt = SIM_DT;
  const i = currentLadder(p);
  if (i < 0) { p.mode = 'air'; p.vy = 0; return false; }
  const l = LADDERS[i];
  const fx = Math.sin(l.face), fz = Math.cos(l.face);
  const top = exitTops[i];
  const capY = top > -Infinity ? top : l.y1 - 1.0;
  p.face = l.face; p.vx = 0; p.vz = 0;
  // Distance off the ladder line toward the exit (0 = on the rungs).
  const along = (p.x - l.x) * fx + (p.z - l.z) * fz;
  const moveTo = (tx: number, tz: number): number => {
    const dx = tx - p.x, dz = tz - p.z; const d = Math.hypot(dx, dz); const st = LADDER.slide * dt;
    if (d <= st) { p.x = tx; p.z = tz; return 0; }
    p.x += (dx / d) * st; p.z += (dz / d) * st; return d - st;
  };
  const ground = Math.max(sampleHeight(p.x, p.z), structureGround(p.x, p.z, p.y, 0.05));
  if (mz > 0.2) {
    if (p.y < capY - 1e-4 || top === -Infinity) {
      moveTo(l.x, l.z);
      p.vy = LADDER.up; p.y = Math.min(capY, p.y + p.vy * dt);
    } else {
      p.vy = 0; p.y = top;
      const rest = moveTo(l.x + fx * LADDER.exit, l.z + fz * LADDER.exit);
      if (rest <= 0) { p.mode = 'ground'; p.vx = fx * 1.5; p.vz = fz * 1.5; p.coyote = 7; return false; }
    }
  } else if (mz < -0.2) {
    if (along > 0.12) { p.vy = 0; moveTo(l.x, l.z); } // back over the edge onto the rungs first
    else {
      moveTo(l.x, l.z);
      p.vy = -LADDER.down; p.y += p.vy * dt;
      if (p.y <= ground) { p.y = ground; p.vy = 0; p.mode = 'ground'; p.coyote = 7; return false; }
    }
  } else {
    p.vy = 0;
    if (along > 0.12 && p.y < capY - 0.1) moveTo(l.x, l.z);
  }
  return true;
}
