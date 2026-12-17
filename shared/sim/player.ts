/**
 * OWNER: gameplay worker. Deterministic player movement (capsule on terrainHeight, swimming, decks).
 * Same code runs on the server (authoritative) and in client prediction.
 */
import { BOATS, hullHalfBeam, onDeck, railHalfWidth, RAIL_BLOCK, type BoatDef } from '../boats';
import { waveHeight } from '../waves';
import { sampleHeight, HALF } from '../world';
import { collidersNear, type Collider } from '../scatter';
import { BTN, SIM_DT, type BoatState, type InputCmd, type PlayerState } from './types';
import { approach, approachAngle, clamp, localToWorld, rotate, unrotate, worldToLocal, wrapAngle, type Vec3 } from './math';
import { boatPointVelocity } from './boat';
import { structureGround, structureCeiling, resolveBody } from './staticWorld';
import { autoGrab, releaseClimb, stepClimb } from './ladder';

export const PLAYER = {
  radius: 0.4, height: 1.8, crouchHeight: 1.2, eye: 1.62,
  walk: 4.2, sprint: 6.8, crouch: 2.1, aimWalk: 3.0, swim: 2.5, swimSprint: 3.5,
  groundAccel: 38, groundDecel: 46, airAccel: 7, swimAccel: 7,
  gravity: 22, jumpVel: 7.4,
  stepUp: 0.55, stepDown: 0.6,
  /** tan(52°): steeper ground is not walkable. */
  maxSlope: 1.28,
  /**
   * Swimming is decided by the still-water depth at the feet (sea level 0 minus ground), with hysteresis, so wading
   * in the surf never flip-flops as waves pass: start swimming past swimEnter m, stand up again below swimExit m.
   * Falling into deep water also needs swimEnterWet m of actual water above the feet.
   */
  swimEnter: 1.2, swimExit: 1.0, swimEnterWet: 1.0, swimFloat: 1.2,
  turnRate: 11,
  hp: 100,
  /** Walk speed while bandaging / using a medkit. */
  useWalk: 1.8,
} as const;

/** Read-only view of the world the player step needs. */
export interface PlayerWorld {
  boats: Map<number, BoatState>;
}

export function createPlayer(id: number, x: number, z: number, face = 0): PlayerState {
  return {
    id, x, y: sampleHeight(x, z), z, vx: 0, vy: 0, vz: 0, face, yaw: face, pitch: 0,
    mode: 'ground', boat: 0, seat: -1, crouch: false, sprint: false, aim: false, btn: 0, coyote: 0, hp: PLAYER.hp,
    slot: 1, eq: ['', '', ''], mags: [0, 0, 0], res: {}, cool: 0, rel: 0, swap: 0, use: 0, useId: '', shots: 0, bloom: 0, armor: '', helmet: '',
  };
}

/** Deep-enough copy of a player state (arrays / reserve map are not shared). */
export function clonePlayer(p: PlayerState): PlayerState {
  return { ...p, eq: [...p.eq], mags: [...p.mags], res: { ...p.res } };
}

const tmp: Vec3 = [0, 0, 0];
const tmp2: Vec3 = [0, 0, 0];

function sanitize(cmd: InputCmd): { mx: number; mz: number } {
  let mx = Number.isFinite(cmd.mx) ? clamp(cmd.mx, -1, 1) : 0;
  let mz = Number.isFinite(cmd.mz) ? clamp(cmd.mz, -1, 1) : 0;
  const l = Math.hypot(mx, mz); if (l > 1) { mx /= l; mz /= l; }
  return { mx, mz };
}

/** Horizontal velocity update shared by land / deck / swim. Yaw is in the player's current frame. */
function moveHorizontal(p: PlayerState, cmd: InputCmd, speedMul: number): void {
  const { mx, mz } = sanitize(cmd);
  const fx = Math.sin(cmd.yaw), fz = Math.cos(cmd.yaw); // forward
  const rx = -fz, rz = fx;                                 // right
  const wx = fx * mz + rx * mx, wz = fz * mz + rz * mx;
  let speed: number, accel: number;
  if (p.mode === 'swim') { speed = p.sprint ? PLAYER.swimSprint : PLAYER.swim; accel = PLAYER.swimAccel; }
  else {
    speed = p.crouch ? PLAYER.crouch : p.aim ? PLAYER.aimWalk : p.sprint && mz > 0.3 ? PLAYER.sprint : PLAYER.walk;
    if (p.use > 0) speed = Math.min(speed, PLAYER.useWalk);
    accel = p.mode === 'air' ? PLAYER.airAccel : (mx !== 0 || mz !== 0) ? PLAYER.groundAccel : PLAYER.groundDecel;
  }
  speed *= speedMul;
  const tx = wx * speed, tz = wz * speed;
  const dx = tx - p.vx, dz = tz - p.vz; const dl = Math.hypot(dx, dz);
  const maxD = accel * SIM_DT;
  if (p.mode === 'air' && mx === 0 && mz === 0) return; // keep momentum in the air
  if (dl <= maxD) { p.vx = tx; p.vz = tz; } else { p.vx += (dx / dl) * maxD; p.vz += (dz / dl) * maxD; }
}

function updateFacing(p: PlayerState, cmd: InputCmd): void {
  const sp = Math.hypot(p.vx, p.vz);
  if (p.aim) p.face = approachAngle(p.face, cmd.yaw, PLAYER.turnRate * 1.6 * SIM_DT);
  else if (sp > 0.6) p.face = approachAngle(p.face, Math.atan2(p.vx, p.vz), PLAYER.turnRate * SIM_DT);
}

function terrainGrad(x: number, z: number): [number, number] {
  const e = 0.3;
  return [(sampleHeight(x + e, z) - sampleHeight(x - e, z)) / (2 * e), (sampleHeight(x, z + e) - sampleHeight(x, z - e)) / (2 * e)];
}

const near: Collider[] = [];
/** Push the player's circle out of solid scatter (tree trunks, boulders) whose vertical span overlaps the body. */
function collideScatter(p: PlayerState): void {
  const r = PLAYER.radius * 0.75;
  collidersNear(p.x, p.z, r + 0.1, near);
  for (const c of near) {
    if (p.y > c.y1 - 0.05 || p.y + PLAYER.height < c.y0) continue;
    const dx = p.x - c.x, dz = p.z - c.z; const d = Math.hypot(dx, dz); const min = c.r + r;
    if (d >= min) continue;
    const ux = d > 1e-6 ? dx / d : 1, uz = d > 1e-6 ? dz / d : 0;
    p.x = c.x + ux * min; p.z = c.z + uz * min;
    const vn = p.vx * ux + p.vz * uz;
    if (vn < 0) { p.vx -= ux * vn; p.vz -= uz * vn; }
  }
}

/** Radius of the foot disc that can stand on structure edges (no falling into seams between dock planks). */
const FOOT_R = 0.22;
/** Body radius against structure walls (narrower than the boat / player capsule so doorways fit). */
const WALL_R = 0.34;

/** Ground under the feet: terrain, or the highest walkable structure top at most `stepUp` above `yFeet`. */
export function groundHeight(x: number, z: number, yFeet: number, stepUp: number = PLAYER.stepUp): number {
  return Math.max(sampleHeight(x, z), structureGround(x, z, yFeet, stepUp, FOOT_R));
}

/** Player on foot / swimming / climbing in world space. */
function stepWorld(world: PlayerWorld, p: PlayerState, cmd: InputCmd, edge: number, t: number): void {
  const dt = SIM_DT;
  if (p.mode === 'climb') {
    if (edge & BTN.JUMP) releaseClimb(p, true);
    else if (stepClimb(p, sanitize(cmd).mz)) return;
    if (p.mode === 'climb') return;
  }
  let water = waveHeight(p.x, p.z, t);
  const stepUpFor = () => (p.mode === 'ground' ? PLAYER.stepUp : p.mode === 'air' ? (p.vy > 0 ? 0.05 : 0.3) : 0.3);
  let stepUp = stepUpFor();
  let th = sampleHeight(p.x, p.z);
  let sh = structureGround(p.x, p.z, p.y, stepUp, FOOT_R);
  let gh = Math.max(th, sh);
  let onStructure = sh > -Infinity && sh >= th - 0.02;
  const wade = onStructure ? 0 : clamp((water - p.y - 0.35) / 1.0, 0, 1);
  moveHorizontal(p, cmd, p.mode === 'swim' ? 1 : 1 - wade * 0.35);

  // Walking / swimming into the foot of a ladder grabs it.
  if ((p.mode === 'ground' || p.mode === 'swim') && sanitize(cmd).mz > 0.3 && autoGrab(p, p.vx, p.vz)) return;

  // Steep ground under the feet: slide down, no control uphill.
  if (p.mode === 'ground' && !onStructure) {
    const [gx, gz] = terrainGrad(p.x, p.z); const gl = Math.hypot(gx, gz);
    if (gl > PLAYER.maxSlope) {
      const ux = gx / gl, uz = gz / gl; const up = p.vx * ux + p.vz * uz;
      if (up > 0) { p.vx -= ux * up; p.vz -= uz * up; }
      p.vx -= ux * 9 * dt; p.vz -= uz * 9 * dt;
    }
  }

  // Horizontal move with slope limit (block walking up walls).
  let nx = p.x + p.vx * dt, nz = p.z + p.vz * dt;
  {
    const ngh = sampleHeight(nx, nz);
    const footY = p.mode === 'swim' ? p.y + 0.2 : p.y;
    const dist = Math.hypot(nx - p.x, nz - p.z);
    if (dist > 1e-6 && ngh > footY + PLAYER.stepUp * 0.25 && (ngh - th) / dist > PLAYER.maxSlope) {
      const [gx, gz] = terrainGrad(nx, nz); const gl = Math.hypot(gx, gz) || 1;
      const ux = gx / gl, uz = gz / gl; const up = p.vx * ux + p.vz * uz;
      if (up > 0) { p.vx -= ux * up; p.vz -= uz * up; }
      nx = p.x + p.vx * dt; nz = p.z + p.vz * dt;
      const ngh2 = sampleHeight(nx, nz);
      const d2 = Math.hypot(nx - p.x, nz - p.z);
      if (d2 > 1e-6 && ngh2 > footY + PLAYER.stepUp * 0.25 && (ngh2 - th) / d2 > PLAYER.maxSlope) { nx = p.x; nz = p.z; p.vx = 0; p.vz = 0; }
    }
  }
  p.x = clamp(nx, -HALF + 1, HALF - 1); p.z = clamp(nz, -HALF + 1, HALF - 1);
  collideScatter(p);
  // Structure walls (anything taller than a step at the contact point).
  {
    const hgt = p.mode === 'swim' ? 1.0 : p.crouch ? PLAYER.crouchHeight : PLAYER.height;
    const ob = resolveBody(p.x, p.z, WALL_R, p.y, p.y + hgt, stepUp);
    if (ob.hit) {
      p.x = ob.x; p.z = ob.z;
      const vn = p.vx * ob.nx + p.vz * ob.nz;
      if (vn < 0) { p.vx -= ob.nx * vn; p.vz -= ob.nz * vn; }
    }
  }
  th = sampleHeight(p.x, p.z);
  sh = structureGround(p.x, p.z, p.y, stepUp, FOOT_R);
  gh = Math.max(th, sh);
  water = waveHeight(p.x, p.z, t);

  // Vertical
  if (p.mode === 'ground') {
    if ((edge & BTN.JUMP) && !p.crouch) { p.vy = PLAYER.jumpVel; p.mode = 'air'; p.y += p.vy * dt; p.coyote = 0; }
    else if (gh >= p.y - PLAYER.stepDown) { p.y = gh; p.vy = 0; }
    else { p.mode = 'air'; p.vy = 0; }
  } else if (p.mode === 'air') {
    if ((edge & BTN.JUMP) && p.coyote > 0 && !p.crouch) { p.vy = PLAYER.jumpVel; p.coyote = 0; }
    const y0 = p.y;
    p.vy -= PLAYER.gravity * dt; p.y += p.vy * dt;
    if (p.vy > 0) { // head bump on decks / beams overhead
      const hgt = p.crouch ? PLAYER.crouchHeight : PLAYER.height;
      const c = structureCeiling(p.x, p.z, WALL_R * 0.8, y0 + 0.6, p.y + hgt);
      if (c < Infinity) { p.y = Math.max(y0, c - hgt - 0.01); p.vy = 0; }
    }
    if (p.y <= gh) { p.y = gh; p.vy = 0; p.mode = 'ground'; }
  }
  p.coyote = p.mode === 'ground' ? 7 : Math.max(0, p.coyote - 1);
  onStructure = sh > -Infinity && sh >= th - 0.02;
  const restDepth = -gh;
  if (p.mode === 'swim') {
    const target = water - PLAYER.swimFloat;
    p.vy += ((target - p.y) * 9 - p.vy * 5) * dt;
    if (p.vy > 3) p.vy = 3;
    p.y += p.vy * dt;
    if (p.y < th) { p.y = th; if (p.vy < 0) p.vy = 0; }
    if (restDepth < PLAYER.swimExit) { p.mode = 'ground'; p.y = gh; p.vy = 0; }
  } else if (!onStructure && restDepth > PLAYER.swimEnter && water - p.y > PLAYER.swimEnterWet && (p.mode === 'air' ? p.vy < 1 : true)) {
    p.mode = 'swim'; p.crouch = false; p.vy *= 0.3;
  }

  collideBoatsWorld(world, p);
}

/** True if boat-local (lx,lz) lies inside the hull's waterplane outline grown by `margin`. */
function inHull(def: BoatDef, lx: number, lz: number, margin: number): boolean {
  const hl = def.length / 2;
  if (lz < -hl - margin || lz > hl + margin) return false;
  return Math.abs(lx) <= hullHalfBeam(def, clamp(lz, -hl, hl)) + margin;
}

/** Push world-space players out of hulls, or land them onto decks (become platform-relative). */
function collideBoatsWorld(world: PlayerWorld, p: PlayerState): void {
  for (const b of world.boats.values()) {
    const def = BOATS[b.type];
    const reach = def.length / 2 + 2;
    if (Math.abs(p.x - b.x) > reach || Math.abs(p.z - b.z) > reach) continue;
    worldToLocal(b, p.x, p.y, p.z, tmp);
    const lx = tmp[0], ly = tmp[1], lz = tmp[2];
    if (ly < -def.draft - 2.2 || ly > def.deckY + 2.5) continue;
    const R = PLAYER.radius;
    if (!inHull(def, lx, lz, R) && !onDeck(def, lx, lz, R)) continue;
    const insideDeck = onDeck(def, lx, lz, 0.05);
    // Land on the deck from above (falling or walking up onto it).
    const above = ly >= def.deckY - 0.45 && (p.mode !== 'swim' || ly >= def.deckY - 0.2);
    if (insideDeck && above && (def.rail < RAIL_BLOCK || ly >= def.deckY + def.rail - 0.3 || p.mode === 'air')) {
      const bv = boatPointVelocity(b, p.x, p.z);
      if (p.vy - bv[1] > 2) continue; // still rising
      attachToBoat(p, b, clamp(lx, -railLimit(def, lz), railLimit(def, lz)), def.deckY, lz, p.vx - bv[0], 0, p.vz - bv[2]);
      return;
    }
    if (ly >= def.deckY + Math.max(def.rail, 0.2)) continue; // above the hull: nothing to hit
    // Hull side: push out horizontally in boat-local space, to the nearest edge of the hull outline.
    const hl = def.length / 2 + R + 0.1;
    const hw = hullHalfBeam(def, clamp(lz, -def.length / 2, def.length / 2)) + R + 0.1;
    const dxSide = hw - Math.abs(lx), dzEnd = hl - Math.abs(lz);
    let ox = lx, oz = lz;
    if (dxSide < dzEnd) ox = Math.sign(lx || 1) * hw; else oz = Math.sign(lz || 1) * hl;
    localToWorld(b, ox, ly, oz, tmp2);
    const px = tmp2[0] - p.x, pz = tmp2[2] - p.z; const pl = Math.hypot(px, pz);
    p.x = tmp2[0]; p.z = tmp2[2];
    if (pl > 1e-6) {
      const ux = px / pl, uz = pz / pl; const bv = boatPointVelocity(b, p.x, p.z);
      const rel = (p.vx - bv[0]) * ux + (p.vz - bv[2]) * uz;
      if (rel < 0) { p.vx -= ux * rel; p.vz -= uz * rel; }
    }
  }
}

/** Half-width the player's centre may reach on deck at local z (inside tall bulwarks; the deck edge otherwise). */
function railLimit(def: BoatDef, lz: number): number {
  return def.rail >= RAIL_BLOCK ? railHalfWidth(def, lz, PLAYER.radius * 0.75) : Infinity;
}

/** Convert a world-space player to boat-local coordinates. Local velocity given in world axes (relative to the boat). */
export function attachToBoat(p: PlayerState, b: BoatState, lx: number, ly: number, lz: number, rvx: number, rvy: number, rvz: number): void {
  unrotate(b, rvx, rvy, rvz, tmp2);
  p.boat = b.id; p.x = lx; p.y = ly; p.z = lz;
  p.vx = tmp2[0]; p.vy = 0; p.vz = tmp2[2];
  p.face = wrapAngle(p.face - b.yaw); p.yaw = wrapAngle(p.yaw - b.yaw);
  p.mode = 'ground';
}

/** Convert a boat-local player back to world space, inheriting the deck's velocity. */
export function detachFromBoat(p: PlayerState, b: BoatState | undefined): void {
  if (b) {
    localToWorld(b, p.x, p.y, p.z, tmp);
    rotate(b, p.vx, p.vy, p.vz, tmp2);
    const bv = boatPointVelocity(b, tmp[0], tmp[2]);
    p.x = tmp[0]; p.y = tmp[1]; p.z = tmp[2];
    p.vx = tmp2[0] + bv[0]; p.vy = tmp2[1] + bv[1] * 0.5; p.vz = tmp2[2] + bv[2];
    p.face = wrapAngle(p.face + b.yaw); p.yaw = wrapAngle(p.yaw + b.yaw);
  } else {
    p.y = Math.max(p.y, sampleHeight(p.x, p.z));
  }
  p.boat = 0; p.seat = -1;
  p.mode = 'air';
}

/** Player standing / jumping on a deck, in the boat's local frame. */
function stepDeck(p: PlayerState, b: BoatState, cmd: InputCmd, edge: number): void {
  const def = BOATS[b.type];
  const dt = SIM_DT;
  moveHorizontal(p, cmd, 1);
  let nx = p.x + p.vx * dt, nz = p.z + p.vz * dt;
  // Deck obstacles (cabins): circle vs box push-out.
  for (const o of def.obstacles) {
    const cx = clamp(nx, o.x - o.hx, o.x + o.hx), cz = clamp(nz, o.z - o.hz, o.z + o.hz);
    const dx = nx - cx, dz = nz - cz; const d = Math.hypot(dx, dz);
    if (d < PLAYER.radius) {
      if (d > 1e-6) { nx = cx + (dx / d) * PLAYER.radius; nz = cz + (dz / d) * PLAYER.radius; }
      else { const sx = nx - o.x, sz = nz - o.z; if (o.hx - Math.abs(sx) < o.hz - Math.abs(sz)) nx = o.x + Math.sign(sx || 1) * (o.hx + PLAYER.radius); else nz = o.z + Math.sign(sz || 1) * (o.hz + PLAYER.radius); }
    }
  }
  // Tall bulwarks keep you aboard unless your feet clear the rail (jumping over it).
  if (def.rail >= RAIL_BLOCK && p.y < def.deckY + def.rail) {
    const r = PLAYER.radius * 0.75;
    const z0 = def.deckZ0 + r, z1 = def.deckZ1 - r;
    if (nz < z0) { nz = z0; if (p.vz < 0) p.vz = 0; }
    if (nz > z1) { nz = z1; if (p.vz > 0) p.vz = 0; }
    const hw = railLimit(def, nz);
    if (Math.abs(nx) > hw) { nx = Math.sign(nx) * hw; if (p.vx * nx > 0) p.vx = 0; }
  }
  p.x = nx; p.z = nz;
  if (p.mode === 'ground') {
    if ((edge & BTN.JUMP) && !p.crouch) { p.vy = PLAYER.jumpVel; p.mode = 'air'; p.y += p.vy * dt; }
    else { p.y = def.deckY; p.vy = 0; }
  } else {
    p.vy -= PLAYER.gravity * dt; p.y += p.vy * dt;
    if (p.y <= def.deckY && onDeck(def, p.x, p.z, 0.05)) { p.y = def.deckY; p.vy = 0; p.mode = 'ground'; }
  }
  // Walked or jumped off the edge → back to world space.
  if (!onDeck(def, p.x, p.z, 0.08) || p.y < def.deckY - 0.5) detachFromBoat(p, b);
}

/** Height of the hips above the feet when sitting (the avatar's root sits this far below the seat surface). */
export const SIT_DROP = 0.45;
/** Player root (feet) for a boat seat: standing seats put the feet on the marker, sitting seats hang them below it. */
export function seatPos(b: BoatState, seat: number): [number, number, number] {
  const s = BOATS[b.type].seats[seat];
  return [s.x, s.pose === 'sit' ? s.y - SIT_DROP : s.y, s.z];
}

/**
 * Advance a player by one command. `t` = wave time for this step. Interactions (E) are resolved by the
 * caller-provided `interact` hook so the world can arbitrate seats.
 */
export function stepPlayer(world: PlayerWorld, p: PlayerState, cmd: InputCmd, t: number, interact: (p: PlayerState) => void): void {
  const edge = cmd.btn & ~p.btn;
  p.btn = cmd.btn;
  p.yaw = Number.isFinite(cmd.yaw) ? wrapAngle(cmd.yaw) : p.yaw;
  p.pitch = Number.isFinite(cmd.pitch) ? clamp(cmd.pitch, -1.45, 1.45) : 0;
  if (p.hp <= 0) return;
  p.aim = (cmd.btn & BTN.AIM) !== 0 && p.mode !== 'swim' && p.mode !== 'climb';
  p.crouch = (cmd.btn & BTN.CROUCH) !== 0 && (p.mode === 'ground' || p.mode === 'air');
  p.sprint = (cmd.btn & BTN.SPRINT) !== 0 && !p.aim && !p.crouch && p.use <= 0;
  if (edge & BTN.INTERACT) interact(p);

  const b = p.boat ? world.boats.get(p.boat) : undefined;
  if (p.boat && !b) detachFromBoat(p, undefined);

  if (p.mode === 'seat' && b) {
    const sp = seatPos(b, p.seat);
    p.x = sp[0]; p.y = sp[1]; p.z = sp[2]; p.vx = p.vy = p.vz = 0;
    p.face = 0; p.crouch = false; p.sprint = false;
    if (p.seat === 0) {
      const { mx, mz } = sanitize(cmd);
      b.inThrottle = mz; b.inSteer = mx;
    }
    return;
  }
  if (p.mode === 'seat') { p.mode = 'air'; p.seat = -1; }
  if (b) stepDeck(p, b, cmd, edge);
  else stepWorld(world, p, cmd, edge, t);
  updateFacing(p, cmd);
}

/** World-space position of a player (resolving the platform frame). */
export function playerWorldPos(p: PlayerState, boats: Map<number, BoatState>, out: Vec3 = [0, 0, 0]): Vec3 {
  const b = p.boat ? boats.get(p.boat) : undefined;
  if (b) return localToWorld(b, p.x, p.y, p.z, out);
  out[0] = p.x; out[1] = p.y; out[2] = p.z; return out;
}
