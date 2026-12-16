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
} as const;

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
}

export type PlayerMode = 'ground' | 'air' | 'swim' | 'seat';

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
}

/** Minimal world-pose view of anything with a transform. */
export interface Pose { x: number; y: number; z: number; yaw: number; pitch: number; roll: number; }
