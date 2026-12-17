/**
 * OWNER: bots worker (round 3). Pirate tuning: roles, kits per tier, perception, aim error model, timings.
 * All times in seconds, distances in metres, angles in radians.
 */
import type { BotRole } from '../../../shared/pois';

export interface RoleCfg {
  name: string;
  /** Vision range (m) and half cone (rad) while calm / alerted. */
  sight: number; cone: number; coneAlert: number;
  /** Reaction delay after spotting (s, uniform). */
  react: [number, number];
  /** Aim error scale (1 = baseline) and aim turn rate (rad/s). */
  aimErr: number; turnRate: number;
  /** Seconds of target-position lag the aim tracks with (human reaction to strafing). */
  trackLag: number;
  /** Max engage distance (m) and preferred fighting distance (m). */
  engage: number; prefer: number;
  /** How far from home it will chase (m). */
  leash: number;
  /** Retreat / heal under this hp. */
  retreatHp: number;
  /** Shots that deliberately miss when first engaging a target past 18 m. */
  missFirst: number;
}

export const ROLES: Record<BotRole, RoleCfg> = {
  deckhand: { name: 'Pirate Deckhand', sight: 75, cone: 0.95, coneAlert: 1.35, react: [0.55, 0.9], aimErr: 1.25, turnRate: 4.2, trackLag: 0.22, engage: 45, prefer: 11, leash: 95, retreatHp: 30, missFirst: 2 },
  gunner: { name: 'Pirate Gunner', sight: 95, cone: 0.95, coneAlert: 1.4, react: [0.45, 0.85], aimErr: 1.0, turnRate: 3.6, trackLag: 0.18, engage: 35 /* econ5: was 70 (SMG chip damage from 70 m); out of range they close in */, prefer: 22, leash: 70, retreatHp: 35, missFirst: 2 },
  marksman: { name: 'Pirate Marksman', sight: 230, cone: 0.7, coneAlert: 1.1, react: [0.6, 0.9], aimErr: 0.55, turnRate: 2.2, trackLag: 0.2, engage: 220, prefer: 90, leash: 25, retreatHp: 30, missFirst: 1 },
  captain: { name: 'Pirate Captain', sight: 100, cone: 1.0, coneAlert: 1.45, react: [0.4, 0.75], aimErr: 0.85, turnRate: 3.8, trackLag: 0.16, engage: 80, prefer: 20, leash: 60, retreatHp: 40, missFirst: 2 },
};

/** Loadouts: role → tier → kit (ids from shared/items.ts; weapons come loaded, with 4 mags of reserve). */
export function kitFor(role: BotRole, tier: number, roll: number): string[] {
  switch (role) {
    case 'deckhand':
      if (tier <= 1) return roll < 0.35 ? ['machete', 'bandage'] : ['pipe_pistol', 'machete', 'bandage'];
      return roll < 0.25 ? ['machete', 'pipe_pistol', 'bandage'] : roll < 0.7 ? ['pipe_pistol', 'machete', 'bandage'] : ['revolver', 'machete', 'bandage'];
    case 'gunner':
      if (tier <= 2) return roll < 0.7 ? ['smg', 'pipe_pistol', 'bandage'] : ['shotgun', 'pipe_pistol', 'bandage'];
      return roll < 0.6 ? ['smg', 'revolver', 'bandage', 'vest_scrap'] : ['shotgun', 'revolver', 'bandage', 'vest_scrap'];
    case 'marksman':
      return tier >= 3 ? ['rifle', 'revolver', 'bandage', 'helmet_tin'] : ['rifle', 'pipe_pistol', 'bandage'];
    case 'captain':
      return tier >= 3 && roll < 0.5 ? ['ar', 'revolver', 'vest_scrap', 'helmet_tin', 'medkit', 'bandage'] : ['smg', 'revolver', 'vest_scrap', 'helmet_tin', 'medkit', 'bandage'];
  }
}

/** Director defaults (override through GameServerOptions.pirates). */
export interface PirateOptions {
  /** Max land bots alive at once. */
  budget: number;
  /** A garrison thinks only while a player is this close (m). */
  wakeRadius: number;
  /** A cleared garrison comes back after this long (s)... */
  respawnS: number;
  /** ...but only while no player is within this distance (m). */
  respawnClear: number;
  /** Patrol boats on the sea lanes (0 disables). */
  patrols: number;
  /** Seed for spawn / kit rolls. */
  seed: number;
}
export const DEFAULT_PIRATES: PirateOptions = { budget: 64, wakeRadius: 250, respawnS: 360, respawnClear: 200, patrols: 3, seed: 12345 };

/** Hearing radius for gunshots by weapon class (m). */
export const HEAR_SHOT = 140;
export const HEAR_SWING = 14;

/**
 * Aim error (1-sigma, metres at the target) for one shot: grows with distance and target speed, shrinks the longer
 * the bot has had the target in its sights (down to 35 %).
 */
export function aimSigma(role: RoleCfg, dist: number, targetSpeed: number, onTarget: number, shooterSpeed = 0): number {
  const base = 0.22 + 0.021 * dist;
  const motion = 1 + 0.24 * targetSpeed + 0.18 * shooterSpeed;
  const settle = 0.35 + 0.65 * Math.exp(-onTarget / 2.5);
  return base * motion * settle * role.aimErr;
}
