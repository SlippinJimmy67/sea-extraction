/** OWNER: gameplay worker. Core sim state + input types shared by server and client prediction. */
import type { BoatType } from '../boats';

/** Fixed simulation rate. Server sends snapshots every NET_TICK_EVERY sim ticks (20 Hz). */
export const SIM_HZ = 60;
export const SIM_DT = 1 / SIM_HZ;
export const NET_TICK_EVERY = 3;
export const NET_HZ = SIM_HZ / NET_TICK_EVERY;

/** Input button bits. */
export const BTN = {
  JUMP: 1, SPRINT: 2, CROUCH: 4, INTERACT: 8, AIM: 16, FIRE: 32, RELOAD: 64,
  /** Gameplay "use" (loot / search / unload / stash): E is mapped to this instead of INTERACT when a use target is near. */
  USE: 128,
} as const;
/** All valid button bits (server masks input with this). */
export const BTN_MASK = 0xff;
/** Hotbar slots: 0 primary, 1 secondary, 2 melee, 3 meds. */
export const HOTBAR_SLOTS = 4;

/** One fixed-step input command (client → server). */
export interface InputCmd {
  seq: number;
  /** Strafe (+1 = right) and forward (+1 = forward), [-1, 1]. Also boat steer/throttle when driving. */
  mx: number; mz: number;
  /** Look yaw (rad). World yaw on land; boat-relative yaw while attached to a boat. */
  yaw: number;
  /** Look pitch (rad, + = up). */
  pitch: number;
  btn: number;
  /**
   * Client's predicted sim tick for this command. Used only as the wave clock for the player step
   * (swimming / wading), so prediction matches the server regardless of arrival jitter. Clamped by the server.
   */
  tick?: number;
  /** Selected hotbar slot (0..3). */
  slot?: number;
  /**
   * View time (sim ticks, fractional) of the remote entities the client was looking at when it produced this command
   * (its interpolation time). Used for lag-compensated hit detection; clamped by the server.
   */
  vt?: number;
}

export type PlayerMode = 'ground' | 'air' | 'swim' | 'seat' | 'climb';

/**
 * Player state. When `boat` != 0 the position/velocity/face are in that boat's local frame
 * (platform-relative), so standing on a moving deck is exact and jitter free.
 */
export interface PlayerState {
  id: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  /** Body facing yaw (frame-relative). */
  face: number;
  /** Look yaw/pitch from the last input (frame-relative yaw). */
  yaw: number; pitch: number;
  mode: PlayerMode;
  boat: number; seat: number;
  crouch: boolean; sprint: boolean; aim: boolean;
  /** Buttons of the previous command, for edge detection. */
  btn: number;
  /** Ticks of "coyote time" left: a jump is still allowed briefly after walking off a ledge. */
  coyote: number;
  hp: number;
  // ---- Combat / loadout (deterministic: stepped by shared/sim/weapons.ts on server and in prediction) ----
  /** Active hotbar slot (0 primary, 1 secondary, 2 melee, 3 meds). */
  slot: number;
  /** Equipped weapon item ids per weapon slot (primary, secondary, melee); '' = empty. Written by the server inventory. */
  eq: string[];
  /** Rounds in each weapon slot's magazine. */
  mags: number[];
  /** Reserve counts of ammo + meds carried (synced from the inventory by the server every tick). */
  res: Record<string, number>;
  /** Ticks until the trigger may fire again. */
  cool: number;
  /** Reload ticks remaining (0 = not reloading). */
  rel: number;
  /** Weapon draw ticks remaining after a slot switch. */
  swap: number;
  /** Med use ticks remaining and the item being used. */
  use: number; useId: string;
  /** Shots fired (seeds deterministic spread / misfire rolls). */
  shots: number;
  /** Spread bloom 0..1 (grows per shot, decays). */
  bloom: number;
  /** Server only bookkeeping, mirrored for HUD: armor ids worn ('' = none). */
  armor: string; helmet: string;
}

export interface BoatState {
  id: number; type: BoatType;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  /** Euler YXZ. pitch > 0 = bow down, roll > 0 = starboard (right) down. */
  yaw: number; pitch: number; roll: number;
  wYaw: number; wPitch: number; wRoll: number;
  /** Smoothed controls and raw driver input. */
  throttle: number; steer: number; inThrottle: number; inSteer: number;
  hull: number;
  /** Player id per seat (0 = free). Seat 0 is the helm. */
  seats: number[];
  /** Owning player id (0 = nobody). */
  owner: number;
  /** 0..1 fraction of hull points touching ground. */
  grounded: number;
  /** Recent vertical slam strength (m/s), decays; for spray/sfx. */
  slam: number;
  /** prog3: packed upgrade levels (shared/progression.ts packUpgrades); absent = stock boat. */
  up?: number;
  /** prog3: fuel left (s at full throttle) for motor boats; absent = unmetered (pirates, debug boats). */
  fuel?: number;
}

/** Minimal world-pose view of anything with a transform. */
export interface Pose { x: number; y: number; z: number; yaw: number; pitch: number; roll: number; }
