/**
 * OWNER: gameplay worker. Wire protocol (JSON over WebSocket). Bump PROTOCOL_VERSION (shared/constants.ts) on breaking changes.
 *
 * Flow: client → hello; server → welcome (or reject); then client streams `input` (batched fixed-step
 * commands with sequence numbers) and the server streams `snap` at 20 Hz with `ack` = last applied seq.
 */
import type { BoatType } from './boats';
import type { BoatState, InputCmd, PlayerState } from './sim/types';
import type { ItemStack } from './items';

import { PROTOCOL_VERSION, DEFAULT_PORT } from './constants';
export { PROTOCOL_VERSION };
export const DEFAULT_SERVER_PORT = DEFAULT_PORT;
/** Snapshot interest radius (m). */
export const INTEREST_RADIUS = 400;
export const MAX_PLAYERS = 16;

/** Debug options honoured only by servers started with allowDebug (offline / dev). */
export interface DebugJoin {
  boat?: BoatType; start?: 'shore' | 'helm' | 'deck' | 'water';
  /** Spawn the boat (and player) out at sea near another island's mooring instead of at your homestead. */
  near?: string;
}

export type ClientMsg =
  | { t: 'hello'; v: number; name: string; token: string; debug?: DebugJoin }
  | { t: 'input'; cmds: InputCmd[] }
  | { t: 'ping'; c: number };

export interface RosterEntry { id: number; name: string; }
export interface ProfileView { id: string; name: string; home: string; stash: ItemStack[]; boats: BoatType[]; }

export type ServerMsg =
  | { t: 'welcome'; v: number; id: number; tick: number; home: string; seaState: number; profile: ProfileView }
  | { t: 'reject'; reason: string }
  | { t: 'roster'; players: RosterEntry[] }
  | {
      t: 'snap'; tick: number;
      /** Last input seq applied for this client. */
      ack: number;
      /** Full-precision own state (for reconciliation). */
      you: PlayerState | null;
      players: PlayerState[];
      boats: BoatState[];
    }
  | { t: 'pong'; c: number; tick: number }
  | { t: 'msg'; text: string };

export function encode(m: ClientMsg | ServerMsg): string { return JSON.stringify(m); }
export function decodeClient(s: string): ClientMsg | null {
  try {
    const m = JSON.parse(s) as ClientMsg;
    return m && typeof m === 'object' && typeof (m as { t?: unknown }).t === 'string' ? m : null;
  } catch { return null; }
}
export function decodeServer(s: string): ServerMsg | null {
  try { const m = JSON.parse(s) as ServerMsg; return m && typeof m.t === 'string' ? m : null; } catch { return null; }
}

/** Round numbers in a state for remote entities (render only) to shrink snapshots. */
export function roundState<T extends object>(s: T): T {
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) o[k] = typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v;
  return o as T;
}
