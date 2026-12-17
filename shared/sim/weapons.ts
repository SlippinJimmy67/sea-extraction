/**
 * OWNER: gameplay worker. Deterministic weapon / med state machine, stepped once per input command right after the
 * movement step (server and client prediction run the exact same code, so the client knows the precise tick its
 * shot leaves the barrel and the spread direction the server will use).
 *
 * Damage is NOT applied here: a fired shot is reported through the `onFire` hook; the server traces it with lag
 * compensation (server/src/combat.ts), the client plays cosmetic effects for fresh (non-replayed) commands.
 */
import { BTN, SIM_HZ, type BoatState, type InputCmd, type PlayerState } from './types';
import { ITEMS, weaponOf, type WeaponStats } from '../items';
import { PLAYER, playerWorldPos } from './player';
import { clamp, type Vec3 } from './math';

/** Over-the-shoulder camera geometry. The camera rig and the server aim ray share these. */
export const AIM_CAM = {
  pivotStand: 1.58, pivotCrouch: 1.12, pivotSwim: 2.0,
  side: 0.6, sideAim: 0.95, up: 0.18, upAim: 0.26,
  back: 3.2, backAim: 2.25, fovAim: 0.72,
};

export type FireKind = 'shot' | 'dry' | 'misfire' | 'swing';
export interface FireEvent {
  kind: FireKind;
  weapon: string;
  /** p.shots after the shot (seed for spread). */
  shot: number;
}

const ticks = (s: number) => Math.round(s * SIM_HZ);
export const SWAP_TICKS = ticks(0.4);

/** Cheap deterministic hash → [0,1). */
export function hash01(a: number, b: number, c: number): number {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return ((h >>> 0) % 1000003) / 1000003;
}

export function activeWeapon(p: PlayerState): WeaponStats | undefined {
  return p.slot >= 0 && p.slot < 3 ? weaponOf(p.eq[p.slot]) : undefined;
}

/** Can this player use weapons in their current movement mode? */
export function canUseHands(p: PlayerState): boolean {
  if (p.hp <= 0) return false;
  if (p.mode === 'swim') return false;
  if (p.mode === 'seat' || p.mode === 'climb') return false;
  return true;
}

/** Current cone half-angle (rad) for the active weapon (also drives the crosshair bloom). */
export function currentSpread(p: PlayerState, w: WeaponStats): number {
  const sp = Math.hypot(p.vx, p.vz);
  let s = p.aim ? w.spreadAim : w.spreadHip;
  s += p.bloom * w.bloomMax;
  s += Math.min(1, sp / PLAYER.walk) * w.moveSpread * (p.aim ? 0.5 : 1);
  if (p.mode === 'air') s += 0.04;
  if (p.crouch) s *= 0.8;
  return s;
}

/**
 * Advance weapon timers and handle trigger / reload / slot / med input for one command. `edge` = newly pressed
 * buttons this command. Returns the fire event, if any.
 */
export function stepWeapon(p: PlayerState, cmd: InputCmd, edge: number): FireEvent | null {
  if (p.hp <= 0) return null;
  // Slot switch (1-4).
  const want = typeof cmd.slot === 'number' && Number.isInteger(cmd.slot) ? clamp(cmd.slot, 0, 3) : p.slot;
  if (want !== p.slot) {
    p.slot = want; p.rel = 0; p.use = 0; p.useId = '';
    p.swap = SWAP_TICKS;
  }
  if (p.cool > 0) p.cool = Math.max(0, p.cool - 1);
  if (p.swap > 0) p.swap--;
  p.bloom = Math.max(0, p.bloom - 1.6 / SIM_HZ);
  const hands = canUseHands(p);

  // Using a med (interrupted by losing your hands, e.g. jumping in the sea).
  if (p.use > 0) {
    if (!hands) { p.use = 0; p.useId = ''; return null; }
    p.use--;
    if (p.use === 0) {
      const heal = ITEMS[p.useId]?.heal;
      if (heal && (p.res[p.useId] ?? 0) > 0) { p.res[p.useId]--; p.hp = Math.min(PLAYER.hp, p.hp + heal.hp); }
      p.useId = '';
    }
    return null;
  }
  if (!hands) { p.rel = 0; return null; }

  if (p.slot === 3) {
    // Meds slot: click to use (medkit when badly hurt, else bandage).
    if ((edge & BTN.FIRE) && p.hp < PLAYER.hp && p.swap <= 0) {
      const id = p.hp <= 45 && (p.res.medkit ?? 0) > 0 ? 'medkit' : (p.res.bandage ?? 0) > 0 ? 'bandage' : (p.res.medkit ?? 0) > 0 ? 'medkit' : '';
      if (id) { p.useId = id; p.use = ticks(ITEMS[id].heal!.time); }
    }
    return null;
  }
  const w = activeWeapon(p); if (!w) return null;
  const s = p.slot;

  // Reload in progress.
  if (p.rel > 0) {
    p.rel--;
    if (p.rel === 0 && w.ammo) {
      const take = Math.min(w.mag - p.mags[s], p.res[w.ammo] ?? 0);
      if (take > 0) { p.mags[s] += take; p.res[w.ammo] -= take; }
    }
    return null;
  }
  const canReload = w.ammo !== null && p.mags[s] < w.mag && (p.res[w.ammo] ?? 0) > 0;
  if ((edge & BTN.RELOAD) && canReload && p.swap <= 0) { p.rel = ticks(w.reload); return null; }

  const trigger = w.auto ? (cmd.btn & BTN.FIRE) !== 0 : (edge & BTN.FIRE) !== 0;
  if (!trigger || p.cool > 0 || p.swap > 0) return null;
  if (p.sprint && Math.hypot(p.vx, p.vz) > PLAYER.walk + 0.6) return null;
  const period = (60 / w.rpm) * SIM_HZ;
  if (w.cls === 'melee') { p.cool += period; p.shots++; return { kind: 'swing', weapon: p.eq[s], shot: p.shots }; }
  if (p.mags[s] <= 0) {
    p.cool = ticks(0.3);
    if (canReload) p.rel = ticks(w.reload);
    return (edge & BTN.FIRE) ? { kind: 'dry', weapon: p.eq[s], shot: p.shots } : null;
  }
  p.mags[s]--; p.shots++;
  if (w.misfire > 0 && hash01(p.id, p.shots, 99) < w.misfire) {
    p.cool = ticks(0.55);
    return { kind: 'misfire', weapon: p.eq[s], shot: p.shots };
  }
  p.cool += period;
  p.bloom = Math.min(1, p.bloom + w.bloomPerShot);
  return { kind: 'shot', weapon: p.eq[s], shot: p.shots };
}

/** World-space aim ray (origin = the camera's shoulder point, direction = look yaw/pitch). */
export function aimRay(p: PlayerState, boats: Map<number, BoatState>, outO: Vec3, outD: Vec3): void {
  playerWorldPos(p, boats, outO);
  const b = p.boat ? boats.get(p.boat) : undefined;
  const yaw = p.yaw + (b ? b.yaw : 0);
  const h = p.mode === 'swim' ? AIM_CAM.pivotSwim : p.crouch ? AIM_CAM.pivotCrouch : AIM_CAM.pivotStand;
  const side = p.aim ? AIM_CAM.sideAim : AIM_CAM.side;
  const up = p.aim ? AIM_CAM.upAim : AIM_CAM.up;
  const rx = -Math.cos(yaw), rz = Math.sin(yaw);
  outO[0] += rx * side; outO[1] += h + up; outO[2] += rz * side;
  const cp = Math.cos(p.pitch);
  outD[0] = Math.sin(yaw) * cp; outD[1] = Math.sin(p.pitch); outD[2] = Math.cos(yaw) * cp;
}

/**
 * Pellet direction with cone spread (uniform disk in angle space).
 *
 * Anti-cheat: the server passes a fresh secret `salt` per shot (crypto random, never sent to clients), so the
 * offset is unpredictable; a client calls this without a salt and gets the same *distribution* (cone size, bloom,
 * movement) for its cosmetic tracer, but not the server's exact pellet directions. Impacts / decals are then
 * reconciled with the server's `shot` events.
 */
export function spreadDir(p: PlayerState, w: WeaponStats, shot: number, pellet: number, dir: Vec3, out: Vec3, salt = 0): Vec3 {
  const cone = currentSpreadAtShot(p, w);
  const seed = salt ? (Math.imul(salt ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(p.id, 0xc2b2ae35)) | 0 : p.id;
  const a = hash01(seed, shot, pellet * 2 + 1) * Math.PI * 2;
  const r = Math.sqrt(hash01(seed, shot, pellet * 2 + 2)) * cone;
  // Orthonormal basis around dir.
  const [dx, dy, dz] = dir;
  let ux = -dz, uy = 0, uz = dx; let ul = Math.hypot(ux, uz);
  if (ul < 1e-6) { ux = 1; uz = 0; ul = 1; }
  ux /= ul; uz /= ul;
  const vx = dy * uz - dz * uy, vy = dz * ux - dx * uz, vz = dx * uy - dy * ux;
  const ca = Math.cos(a) * Math.tan(r), sa = Math.sin(a) * Math.tan(r);
  let ox = dx + ux * ca + vx * sa, oy = dy + uy * ca + vy * sa, oz = dz + uz * ca + vz * sa;
  const l = Math.hypot(ox, oy, oz); ox /= l; oy /= l; oz /= l;
  out[0] = ox; out[1] = oy; out[2] = oz; return out;
}

/**
 * Spread at the moment of the shot. stepWeapon already added this shot's bloom, so take it back out: the first
 * shot of a burst uses the rested cone.
 */
function currentSpreadAtShot(p: PlayerState, w: WeaponStats): number {
  const b = p.bloom; p.bloom = Math.max(0, b - w.bloomPerShot);
  const s = currentSpread(p, w); p.bloom = b; return s;
}
