/**
 * OWNER: gameplay worker. Wire protocol (JSON over WebSocket). Bump PROTOCOL_VERSION (shared/constants.ts) on breaking changes.
 *
 * Flow: client → hello (with the server-issued secret token, or '' the first time); server → welcome (carries the
 * token to store) or reject; then client streams `input` (batched fixed-step commands with sequence numbers) and the
 * server streams `snap` at 20 Hz with `ack` = last applied seq plus gameplay events. Inventory is server-owned and
 * pushed as `inv` whenever it changes; clients request changes with `inv` ops (validated server side).
 *
 * v2: server-issued identity + reconnect hold, heartbeat, combat events, inventory / loot / extraction messages.
 */
import type { BoatType } from './boats';
import type { BoatState, InputCmd, PlayerState } from './sim/types';
import type { ItemStack } from './items';
import type { ContainerKind } from './sim/lootSpots';
import type { HitKind } from './sim/hitscan';
import type { HitSurface } from './sim/colliders';
import type { ProgOp, ProgView, BaseView, ProgEvent, VaultView, Station } from './progression'; // prog3
import type { WorldEventView, RadioCall } from './events'; // events6

import { PROTOCOL_VERSION, DEFAULT_PORT } from './constants';
export { PROTOCOL_VERSION };
export const DEFAULT_SERVER_PORT = DEFAULT_PORT;
/** Snapshot interest radius (m). */
export const INTEREST_RADIUS = 400;
export const MAX_PLAYERS = 16;
/** Server drops a connection that has sent nothing for this long (s). Clients ping every second. */
export const SERVER_TIMEOUT_S = 10;
/** Client declares the connection lost after this long without a snapshot (s). */
export const CLIENT_TIMEOUT_S = 3;
/** A disconnected player's character stays in the world this long (s) for a reconnect. */
export const RECONNECT_HOLD_S = 60;

/** Debug options honoured only by servers started with allowDebug (offline / dev). */
export interface DebugJoin {
  /** 'sea': at the helm at your mooring, turned toward the longest stretch of open water (boat autotest). */
  boat?: BoatType; start?: 'shore' | 'helm' | 'deck' | 'water' | 'loot' | 'dock' | 'sea';
  /** Spawn the boat (and player) out at sea near another island's mooring instead of at your homestead. */
  near?: string;
  /** Spawn with this loadout instead of the stash-less default (ids from shared/items.ts). */
  kit?: string[];
  /** Spawn a target dummy (NPC) this many metres in front of you. */
  dummy?: number;
  /** start 'loot': next to the first container on this island (default Palm Cay). */
  lootAt?: string;
  /** Stand at this world pose [x, y (feet, snapped to the floor below), z, yaw] instead of the dock spawn. */
  at?: number[];
  /** [bots] A pirate patrol boat appears this many metres away, hunting you. */
  patrol?: number;
  /** cave4: launch the boat at this world pose [x, z, yaw] (with start 'helm': you at its helm). */
  boatAt?: number[];
  /** prog3 autotest presets (server/src/progDebug.ts): 'craft' | 'dockyard' | 'raid' | 'raided' | 'ward'. */
  prog?: string;
  /** events6 autotests: start this world event near you now ('barge' | 'drop' | 'buoy' | 'squall' | 'flare'). */
  event?: string;
}

/** Inventory location. eq: 0 primary, 1 secondary, 2 melee, 3 armor, 4 helmet. ext: the open container/hold/stash. */
export interface InvLoc { c: 'bag' | 'eq' | 'ext'; i: number; }
export type InvOp =
  | { k: 'move'; from: InvLoc; to?: InvLoc }
  | { k: 'drop'; from: InvLoc }
  | { k: 'takeAll' }
  | { k: 'open'; what: 'hold' | 'stash' }
  | { k: 'close' };

export type ClientMsg =
  | { t: 'hello'; v: number; name: string; token: string; debug?: DebugJoin }
  | { t: 'input'; cmds: InputCmd[] }
  | { t: 'ping'; c: number }
  /** Echo of the server's `sping` (feel3: server-measured RTT for the lag-compensation cap). */
  | { t: 'spong'; n: number }
  | { t: 'inv'; op: InvOp }
  /** prog3: crafting / dockyard / contracts requests (shared/progression.ts ProgOp). */
  | { t: 'prog'; op: ProgOp };

export interface RosterEntry { id: number; name: string; /** [bots] Pirate role (deckhand | gunner | marksman | captain) for NPC pirates. */ bot?: string; }
export interface ProfileView { id: string; name: string; home: string; stash: ItemStack[]; boats: BoatType[]; }

export type ExtKind = 'cont' | 'sack' | 'hold' | 'stash';
export interface ExtView {
  kind: ExtKind; id: number; name: string;
  /** Slot count; items are revealed one by one while searching (`hidden` still unknown). */
  slots: number; items: (ItemStack | null)[]; hidden: number; searching: boolean;
  /** Stash only: total value and the part at risk if raided (30% rule). */
  value?: number; atRisk?: number;
}
export interface InvView { bag: (ItemStack | null)[]; eq: (ItemStack | null)[]; ext: ExtView | null; carriedValue: number; /** Stacks in the boat hold you stand on (own / abandoned boat), for the unload prompt. */ hold?: number; }

export interface LootableView { id: number; kind: ContainerKind | 'sack'; x: number; y: number; z: number; yaw: number; empty: boolean; }

export type GameEvent =
  /** A shot (one per pellet). o = muzzle-ish origin (aim ray origin), h = end point. */
  | { e: 'shot'; id: number; w: string; o: number[]; h: number[]; k: HitKind; s: HitSurface; n: number[]; tgt: number; head: boolean }
  | { e: 'dry' | 'misfire' | 'swing' | 'reload'; id: number; w: string }
  | { e: 'hit'; tgt: number; by: number; dmg: number; head: boolean; kill: boolean; from: number[]; boat: boolean }
  | { e: 'death'; id: number; by: number; x: number; y: number; z: number }
  | { e: 'proj'; pid: number; id: number; w: string; o: number[]; v: number[] }
  | { e: 'projEnd'; pid: number; h: number[]; k: HitKind; s: HitSurface; n: number[] }
  | { e: 'reveal'; rarity: string }
  | { e: 'pickup'; id: string }
  /** [bots] Pirate callout (k = kind: spot / hear / flank / reload / hurt / lost / giveup / hail / boatGiveup / charge / cover / stolen). */
  | { e: 'shout'; id: number; k: string; t: string };

export interface ActionView { kind: 'unload' | 'search'; p: number; /** events6: what is being searched ('drop'). */ what?: string; }
export interface TripSummary { items: ItemStack[]; value: number; stashValue: number; }

export type ServerMsg =
  | { t: 'welcome'; v: number; id: number; tick: number; home: string; seaState: number; profile: ProfileView; token: string; resumed: boolean }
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
      ev?: GameEvent[];
      act?: ActionView | null;
      /** Seconds until respawn while dead. */
      dead?: number;
    }
  | { t: 'pong'; c: number; tick: number }
  /** Server ping (feel3): the client answers `spong` with the same nonce immediately. */
  | { t: 'sping'; n: number }
  | { t: 'msg'; text: string }
  | { t: 'inv'; inv: InvView }
  | { t: 'loot'; list: LootableView[] }
  | { t: 'trip'; trip: TripSummary }
  /**
   * prog3: progression state (sent when it changes), base/raid states of every homestead, progression events,
   * the vault-cracking progress of the raid you lead, and which station screen the server just opened for you.
   */
  | { t: 'prog'; view?: ProgView; bases?: BaseView[]; ev?: ProgEvent[]; vault?: VaultView | null; open?: Station }
  /**
   * events6: world events (shared/events.ts). `list` = every live event (sent whole whenever it changes, and on join);
   * `radio` = announcements to show as subtitles with a radio crackle.
   */
  | { t: 'wev'; list?: WorldEventView[]; radio?: RadioCall[] };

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
  for (const k in s) { const v = (s as Record<string, unknown>)[k]; o[k] = typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v; } // play7: no entries() arrays
  return o as T;
}
/** Round a vector for events (cm precision). */
export function r3(x: number, y: number, z: number): number[] { return [Math.round(x * 100) / 100, Math.round(y * 100) / 100, Math.round(z * 100) / 100]; }
