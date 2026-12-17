/**
 * OWNER: gameplay worker. Transport-agnostic authoritative game server.
 * Runs in Node (server/src/index.ts, over `ws`) and in the browser for ?offline=1 (client/src/net/offline.ts).
 * Must not import Node-only modules.
 *
 * Netcode hardening (v2):
 *  - Commands are applied against a time budget: one credit per sim tick (burst cap CREDIT_CAP), so flooding
 *    commands never moves a player faster than real time. Overflowing queues drop the oldest commands.
 *  - Every numeric input is validated (finite, clamped); unknown fields are ignored; handlers never throw.
 *  - Identity: the server issues a random secret token on first join; the store maps token → profile.
 *  - Heartbeat: sessions silent for SERVER_TIMEOUT_S are closed. A disconnected player stays in the world for
 *    RECONNECT_HOLD_S and is resumed by a hello with the same token; after that their gear drops as a sack.
 */
import { SimWorld } from '../../shared/sim/world';
import { SIM_HZ, NET_TICK_EVERY, BTN, BTN_MASK, type InputCmd, type PlayerState, type BoatState } from '../../shared/sim/types';
import { createPlayer, playerWorldPos, PLAYER, clonePlayer, groundHeight } from '../../shared/sim/player';
import { createBoat } from '../../shared/sim/boat';
import { sitInSeat, leaveSeat } from '../../shared/sim/interact';
import { attachToBoat, detachFromBoat } from '../../shared/sim/player';
import { beachSpawn, homeSpawn, HOME_ISLANDS } from '../../shared/sim/spawn';
import { bodyBlocked, raycastStructures } from '../../shared/sim/staticWorld';
import { BOATS, type BoatType, BOAT_TYPES } from '../../shared/boats';
import { ISLANDS, sampleHeight } from '../../shared/world';
import { seaState } from '../../shared/waves';
import { localToWorld, wrapAngle, clamp, type Vec3 } from '../../shared/sim/math';
import { lootProvider, extractAt as extractAtHome } from '../../shared/sim/lootSpots'; // events6: extractAt
import { findUse, UNLOAD_TIME } from '../../shared/sim/use';
import { ITEMS, RESERVE_IDS, totalValue, weaponOf, isItem, itemDef, type ItemStack } from '../../shared/items';
import {
  PROTOCOL_VERSION, INTEREST_RADIUS, MAX_PLAYERS, SERVER_TIMEOUT_S, RECONNECT_HOLD_S, roundState,
  type ClientMsg, type ServerMsg, type ProfileView, type DebugJoin, type GameEvent, type InvOp, type InvLoc,
  type InvView, type ExtView, type LootableView, type TripSummary,
} from '../../shared/protocol';
import { Inventory, cleanStack, fitsEq, eqSlotFor, moveStack, slotFor, addTo, addToList, makeSlots, countIn, removeFrom, type Slots } from './inventory';
import { Combat } from './combat';
import { RttMeter, PING_EVERY_TICKS } from './rtt'; // feel3
import { makeContainer, makeSack, refill, revealDelayTicks, mulberry, respawnTicksForSpot, applyPity, rollPirateBonus, type Container } from './loot'; // econ5: per-spot respawn, pity, pirate bonus
import { PirateDirector } from './ai/director'; // [bots]
import type { PirateOptions } from './ai/config'; // [bots]
// ── PROGRESSION (prog3): crafting, dockyard, contracts, bases & raids live in ./crafting + ./raids ──
import { ProgressionServer, onBoatExtracted, type ProgHost } from './crafting';
import { eqIdOf } from '../../shared/progressionItems';
import { boatDef, raidBudget, shieldLeft, RAID, type ProgProfile } from '../../shared/progression'; // econ5: raid guard
import { progDebugPreset } from './progDebug';
import { EventDirector, type EventHost, type EventOptions } from './events/director'; // events6
import { FLARE } from '../../shared/events'; // events6

export interface Profile {
  id: string; name: string; home: string;
  stash: ItemStack[]; boats: BoatType[];
  created: number; lastSeen: number;
  /** Server-issued secret (never sent to other players). */
  token?: string;
  stats?: { trips: number; extracted: number; deaths: number; kills: number };
  /** prog3: profile schema version (shared/progression.ts PROFILE_SCHEMA) + progression state. */
  schema?: number;
  prog?: ProgProfile;
}
/** econ5: one append-only ledger line (raids, crafts, trades) for rollback; `t` (wall-clock ms) is added by the store. */
export interface LedgerEntry { k: 'raid' | 'craft' | 'buyBoat' | 'upgrade' | 'claim' | 'boatClaim' | 'sailHome'; who: string; [key: string]: unknown; }
/** Persistence backend (Node: JSON files with atomic writes; browser: localStorage). */
export interface PlayerStore {
  load(id: string): Profile | null;
  save(p: Profile): void;
  /** Profile owning a secret token (or a legacy profile whose id equals the token). */
  findByToken(token: string): Profile | null;
  /** econ5: append-only ledger (optional: the browser store has none). */
  ledger?(e: LedgerEntry): void;
}
/**
 * econ5: debug joins / presets (free kits, staged profiles) only with SALTWAKE_DEBUG=1, and never inside the packaged
 * Electron host (electron/main.cjs forks the server with ELECTRON_RUN_AS_NODE=1 and passes the user's environment
 * through, so a stray SALTWAKE_DEBUG in the shell must not turn a player's Host button into a cheat server).
 */
export function debugAllowed(env: Record<string, string | undefined>): boolean {
  return env.SALTWAKE_DEBUG === '1' && !env.ELECTRON_RUN_AS_NODE;
}
/** In-memory store (tests, fallback). */
export class MemoryStore implements PlayerStore {
  readonly map = new Map<string, Profile>();
  readonly lines: LedgerEntry[] = []; // econ5
  ledger(e: LedgerEntry): void { this.lines.push({ ...e }); }
  load(id: string): Profile | null { const p = this.map.get(id); return p ? structuredClone(p) : null; }
  save(p: Profile): void { this.map.set(p.id, structuredClone(p)); }
  findByToken(token: string): Profile | null { for (const p of this.map.values()) if (p.token === token) return structuredClone(p); return null; }
}

export interface Conn { send(msg: ServerMsg): void; close(): void; }
export interface ConnHandle { message(m: ClientMsg): void; close(): void; }

export interface GameServerOptions {
  store: PlayerStore;
  /** Honour DebugJoin options (offline / dev only). */
  allowDebug?: boolean;
  log?: (s: string) => void;
  /** Seed for loot rolls (tests). */
  seed?: number;
  /** [bots] Pirate garrisons + patrol boats (server/src/ai). Off unless set. */
  pirates?: boolean | Partial<PirateOptions>;
  /** events6: world events (server/src/events). On unless false; `{ schedule: false }` = only debug / test starts. */
  events?: boolean | Partial<EventOptions>;
}

/** A bot / NPC brain: produce this tick's command (seq/tick are filled in). Round 3 pirates plug in here. */
export type NpcBrain = (p: PlayerState, server: GameServer) => Omit<InputCmd, 'seq'> | null; // [bots] null = asleep (no command)

interface Session { conn: Conn; client: Client | null; lastHeard: number; open: boolean; }
interface OpenExt { kind: 'cont' | 'sack' | 'hold' | 'stash'; id: number; }
interface Client {
  session: Session | null;
  pid: number;
  profile: Profile | null;
  name: string;
  queue: InputCmd[];
  lastSeq: number;   // last applied seq (ack)
  lastQueued: number;
  credit: number;
  idleTicks: number;
  homeBoat: number;
  /** Tick until which a disconnected player is held in the world (0 = connected). */
  heldUntil: number;
  inv: Inventory;
  open: OpenExt | null;
  nextReveal: number;
  action: { kind: 'unload'; ticks: number } | null;
  deadUntil: number;
  invDirty: boolean;
  /** Stacks in the usable boat hold underfoot (last sent). */
  holdN: number;
  priv: GameEvent[];
  trip: ItemStack[];
  applied: number;
  npc: { brain: NpcBrain; spawn: [number, number, number]; face?: number; kit: string[]; role?: string; noRespawn?: boolean } | null;
  /** Debug kit given on (re)spawn. */
  kit: string[] | null;
  /** feel3: server-measured round trip (lag-compensation cap). */
  rtt: RttMeter;
}

/** Command budget: one per sim tick, plus this much burst for jitter recovery. */
export const CREDIT_CAP = 6;
export const MAX_QUEUE = 30;
const MAX_CMDS_PER_TICK = 2;
export const RESPAWN_S = 6;
const NEW_PLAYER_KIT: ItemStack[] = [{ id: 'pipe_pistol', n: 1, m: 5 } /* econ5: 5-round mag */, { id: 'ammo_pistol', n: 16 }, { id: 'bandage', n: 1 }];
const PITY_KIT: ItemStack[] = [{ id: 'pipe_pistol', n: 1, m: 5 }, { id: 'ammo_pistol', n: 12 }];

function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes);
  const c = (globalThis as { crypto?: { getRandomValues(a: Uint8Array): Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(a); else for (let i = 0; i < bytes; i++) a[i] = (Math.random() * 256) | 0;
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** Validate an untrusted input command. Returns null if unusable. */
export function sanitizeCmd(raw: unknown): InputCmd | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const seq = c.seq;
  if (typeof seq !== 'number' || !Number.isInteger(seq) || seq <= 0 || seq > 2 ** 31) return null;
  let mx = clamp(num(c.mx), -1, 1), mz = clamp(num(c.mz), -1, 1);
  const l = Math.hypot(mx, mz); if (l > 1) { mx /= l; mz /= l; }
  const out: InputCmd = {
    seq, mx, mz,
    yaw: wrapAngle(num(c.yaw)), pitch: clamp(num(c.pitch), -1.45, 1.45),
    btn: (typeof c.btn === 'number' && Number.isFinite(c.btn) ? c.btn | 0 : 0) & BTN_MASK,
  };
  if (typeof c.tick === 'number' && Number.isFinite(c.tick)) out.tick = Math.floor(c.tick);
  if (typeof c.slot === 'number' && Number.isInteger(c.slot)) out.slot = clamp(c.slot, 0, 3);
  if (typeof c.vt === 'number' && Number.isFinite(c.vt)) out.vt = c.vt;
  return out;
}

export class GameServer {
  readonly world = new SimWorld();
  readonly combat: Combat;
  private sessions = new Set<Session>();
  private clients = new Map<number, Client>();
  private byProfile = new Map<string, Client>();
  private nextPlayerId = 1;
  private nextBoatId = 1;
  private nextContId = 1;
  private timer: ReturnType<typeof setInterval> | null = null;
  private acc = 0;
  private last = 0;
  private log: (s: string) => void;
  private events: { ev: GameEvent; x: number; z: number }[] = [];
  readonly containers = new Map<number, Container>();
  readonly holds = new Map<number, Slots>();
  private lootDirty = true;
  private lootSentTick = -999;
  private rng: () => number;
  /** [bots] Pirate AI (null when disabled). */
  readonly pirates: PirateDirector | null = null;

  constructor(private opts: GameServerOptions) {
    this.log = opts.log ?? (() => {});
    this.rng = mulberry(opts.seed ?? (Date.now() & 0x7fffffff));
    this.combat = new Combat(this.world, {
      damagePlayer: (v, d, by, head, from, w) => this.damagePlayer(v, d, by, head, from, w),
      damageBoat: (b, d, by) => this.damageBoat(b, d, by),
      emit: (ev, x, z) => { this.events.push({ ev, x, z }); this.pirates?.onEvent(ev, x, z); }, // [bots] hearing
    });
    this.world.onFire = (p, cmd, ev) => this.combat.fire(p, cmd, ev);
    for (const spot of lootProvider().lootSpots()) { const c = makeContainer(this.nextContId++, spot, this.rng); this.containers.set(c.id, c); }
    if (opts.pirates) this.pirates = new PirateDirector(this, opts.pirates === true ? {} : opts.pirates); // [bots]
    this.prog = new ProgressionServer(this.progHost()); // prog3
    if (opts.events !== false) this.wevents = new EventDirector(this.eventHost(), { seed: (opts.seed ?? 0) ^ 0x2e7e, ...(typeof opts.events === 'object' ? opts.events : {}) }); // events6
  }
  /** events6: world events (null when disabled). */
  readonly wevents: EventDirector | null = null;
  /** prog3: crafting / dockyard / contracts / raids. */
  readonly prog: ProgressionServer;

  /** econ5: debug joins / presets honoured (SALTWAKE_DEBUG=1 dedicated servers, offline play, tests only). */
  get debugAllowed(): boolean { return this.opts.allowDebug === true; }
  get playerCount(): number { let n = 0; for (const c of this.clients.values()) if (!c.npc) n++; return n; }
  get tick(): number { return this.world.tick; }

  connect(conn: Conn): ConnHandle {
    const s: Session = { conn, client: null, lastHeard: this.world.tick, open: true };
    this.sessions.add(s);
    return {
      message: (m) => {
        if (!s.open) return;
        s.lastHeard = this.world.tick;
        try { this.onMessage(s, m); } catch (e) { this.log(`bad message from session: ${String(e)}`); }
      },
      close: () => this.onSessionClose(s),
    };
  }

  /** Start the real-time loop (setInterval + accumulator, fixed 60 Hz sim, 20 Hz snapshots). */
  start(): void {
    if (this.timer) return;
    this.last = now();
    this.timer = setInterval(() => this.pump(), 4);
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** Advance by real elapsed time (call manually if not using start()). */
  pump(): void {
    const t = now(); this.acc += (t - this.last) / 1000; this.last = t;
    let steps = 0;
    while (this.acc >= 1 / SIM_HZ && steps < 12) { this.step(); this.acc -= 1 / SIM_HZ; steps++; }
    if (this.acc > 0.25) this.acc = 0; // too far behind: drop time rather than spiral
  }

  // ───────────────────────── tick ─────────────────────────
  /** One fixed sim tick. */
  step(): void {
    const w = this.world;
    this.pirates?.step(); // [bots]
    for (const c of this.clients.values()) {
      const p = w.players.get(c.pid); if (!p) continue;
      this.syncReserves(c, p);
      if (c.npc) {
        const cmd = c.npc.brain(p, this);
        if (cmd) this.applyOne(c, p, { ...cmd, seq: c.lastSeq + 1, tick: w.tick }); // [bots] null = sleeping
        continue;
      }
      c.credit = Math.min(CREDIT_CAP, c.credit + 1);
      if (c.queue.length > MAX_QUEUE) { const drop = c.queue.splice(0, c.queue.length - MAX_QUEUE); c.lastSeq = drop[drop.length - 1].seq; }
      // One command per tick; catch up (2/tick) only while a backlog builds (keeps a small jitter buffer), and never
      // beyond the time budget.
      const want = c.queue.length > 3 ? MAX_CMDS_PER_TICK : c.queue.length > 0 ? 1 : 0;
      let n = 0;
      while (n < want && c.queue.length && c.credit >= 1) {
        const cmd = c.queue.shift()!;
        this.applyOne(c, p, cmd);
        c.credit -= 1; n++; c.applied++;
      }
      if (n === 0) {
        c.idleTicks++;
        if (c.idleTicks > 15) {
          if (p.mode === 'seat' && p.seat === 0) { const b = w.boats.get(p.boat); if (b) { b.inThrottle = 0; b.inSteer = 0; } }
          if (c.action) c.action = null;
        }
      } else c.idleTicks = 0;
    }
    w.stepBoats();
    this.combat.stepProjectiles();
    this.combat.history.record(w);
    this.housekeeping();
    this.prog.step(); // prog3
    this.wevents?.step(); // events6
    if (w.tick % 6 === 0) for (const c of this.clients.values()) {
      // The client's "Hold to unload" prompt needs to know whether the hold underfoot has cargo.
      const p = w.players.get(c.pid); const hn = p && !c.npc ? this.holdCount(c, p) : 0;
      if (hn !== c.holdN) { c.holdN = hn; c.invDirty = true; }
    }
    for (const c of this.clients.values()) if (c.invDirty) this.pushInv(c);
    if (this.lootDirty && w.tick - this.lootSentTick >= 6) this.broadcastLoot();
    if (w.tick % NET_TICK_EVERY === 0) this.broadcastSnapshots();
    // feel3: server pings for the per-player lag-compensation cap.
    if (w.tick % PING_EVERY_TICKS === 0) for (const c of this.clients.values()) if (c.session && !c.npc) this.send(c, { t: 'sping', n: c.rtt.ping(w.tick) });
  }

  private applyOne(c: Client, p: PlayerState, cmd: InputCmd): void {
    const prev = p.btn;
    this.world.applyCmd(p, cmd);
    c.lastSeq = cmd.seq;
    this.consumeReserves(c, p);
    if (p.hp <= 0) return;
    const edge = cmd.btn & ~prev;
    if (!c.npc) this.prog.onInput(c.pid, cmd.btn, BTN.USE); // prog3: vault hold
    if (!c.npc) this.wevents?.onInput(c.pid, cmd.btn); // events6: smugglers' drop channel
    if (edge & BTN.USE) this.onUse(c, p);
    if (c.action) {
      if (!(cmd.btn & BTN.USE)) c.action = null;
      else if (++c.action.ticks >= UNLOAD_TIME * SIM_HZ) { c.action = null; this.unload(c, p); }
    }
  }

  /** Ammo + meds counts from the bag into the sim's reserve counters. */
  private syncReserves(c: Client, p: PlayerState): void { c.inv.reserves(p.res); }
  /** The sim spent reserves (reload / meds): take them out of the bag. */
  private consumeReserves(c: Client, p: PlayerState): void {
    for (const id of RESERVE_IDS) {
      const have = c.inv.count(id); const want = p.res[id] ?? 0;
      if (want < have) { removeFrom(c.inv.bag, id, have - want); c.invDirty = true; }
    }
  }

  private housekeeping(): void {
    const w = this.world; const t = w.tick;
    // Deaths → respawn; disconnected holds expire.
    for (const c of [...this.clients.values()]) {
      if (c.deadUntil && t >= c.deadUntil) this.respawn(c);
      if (c.heldUntil && t >= c.heldUntil) this.expire(c);
    }
    // Heartbeat timeouts (every half second).
    if (t % 30 === 0) {
      for (const s of [...this.sessions]) if (t - s.lastHeard > SERVER_TIMEOUT_S * SIM_HZ) { this.log('session timed out'); try { s.conn.close(); } catch { /* */ } this.onSessionClose(s); }
    }
    // Open containers: proximity, search reveal.
    for (const c of this.clients.values()) {
      if (!c.open) continue;
      const p = w.players.get(c.pid);
      if (!p || p.hp <= 0 || !this.extValid(c, p, c.open)) { c.open = null; c.invDirty = true; continue; }
      if (c.open.kind === 'cont' && t >= c.nextReveal) {
        const cont = this.containers.get(c.open.id)!;
        const r = cont.revealed.get(c.pid) ?? 0;
        if (r < cont.items.length) {
          let k = r; while (k < cont.items.length && !cont.items[k]) k++;
          const it = cont.items[k] ?? null;
          cont.revealed.set(c.pid, Math.min(cont.items.length, k + 1));
          if (it) c.priv.push({ e: 'reveal', rarity: ITEMS[it.id].rarity });
          let nx = k + 1; while (nx < cont.items.length && !cont.items[nx]) nx++;
          c.nextReveal = t + revealDelayTicks(cont.items[nx] ?? null, false, cont.kind);
          c.invDirty = true;
        }
      }
    }
    // Container respawn + sack expiry (once a second).
    if (t % 60 === 0) {
      for (const cont of [...this.containers.values()]) {
        if (cont.kind === 'sack') {
          if (t >= cont.expiresAt || (cont.items.every((s) => !s) && !this.anyOpen(cont.id))) { this.containers.delete(cont.id); this.lootDirty = true; }
          continue;
        }
        if (cont.respawnAt && t >= cont.respawnAt) {
          if (this.anyoneNear(cont.x, cont.z, 25)) cont.respawnAt = t + 600;
          else { refill(cont, this.rng); this.lootDirty = true; }
        }
      }
      // Ownerless, unoccupied boats drift away after 10 minutes.
      for (const b of [...w.boats.values()]) {
        const meta = this.boatAge.get(b.id) ?? t; this.boatAge.set(b.id, meta);
        if (b.owner === 0 && b.seats.every((s) => !s) && ![...w.players.values()].some((p) => p.boat === b.id) && t - meta > SIM_HZ * 600) this.removeBoatSpill(b);
      }
    }
  }
  private boatAge = new Map<number, number>();
  /** econ5: per viewer, per other player: tick until which they stay sent (terrain line-of-sight grace). */
  private visibility = new Map<number, Map<number, number>>();

  private anyoneNear(x: number, z: number, r: number): boolean {
    for (const p of this.world.players.values()) { const q = playerWorldPos(p, this.world.boats); if (Math.hypot(q[0] - x, q[2] - z) < r) return true; }
    return false;
  }
  private anyOpen(id: number): boolean { for (const c of this.clients.values()) if (c.open && (c.open.kind === 'cont' || c.open.kind === 'sack') && c.open.id === id) return true; return false; }

  // ───────────────────────── messages ─────────────────────────
  private send(c: Client, m: ServerMsg): void { const s = c.session; if (!s) return; try { s.conn.send(m); } catch { /* ignore */ } }
  private sendS(s: Session, m: ServerMsg): void { try { s.conn.send(m); } catch { /* ignore */ } }

  private onMessage(s: Session, m: ClientMsg): void {
    if (!m || typeof m !== 'object') return;
    switch (m.t) {
      case 'hello': return this.onHello(s, m.v, m.name, m.token, m.debug);
      case 'input': {
        const c = s.client; if (!c || !Array.isArray(m.cmds)) return;
        for (const raw of m.cmds.slice(0, 64)) {
          const cmd = sanitizeCmd(raw);
          if (!cmd || cmd.seq <= c.lastQueued) continue;
          c.lastQueued = cmd.seq;
          c.queue.push(cmd);
        }
        return;
      }
      case 'ping': return this.sendS(s, { t: 'pong', c: num(m.c), tick: this.world.tick });
      case 'spong': { // feel3: measured RTT → per-player rewind cap
        const c = s.client; if (c && c.session === s && c.rtt.pong(m.n, this.world.tick)) this.combat.setRtt(c.pid, c.rtt.rtt, c.rtt.jitter);
        return;
      }
      case 'inv': { const c = s.client; if (c && m.op && typeof m.op === 'object') this.onInvOp(c, m.op); return; }
      case 'prog': { const c = s.client; if (c && !c.npc && m.op && typeof m.op === 'object') this.prog.onOp(c.pid, m.op); return; } // prog3
    }
  }

  private onHello(s: Session, v: unknown, rawName: unknown, rawToken: unknown, debug?: DebugJoin): void {
    if (s.client) return;
    const reject = (reason: string) => { this.sendS(s, { t: 'reject', reason }); s.open = false; try { s.conn.close(); } catch { /* */ } this.sessions.delete(s); };
    if (v !== PROTOCOL_VERSION) return reject(`Version mismatch (server ${PROTOCOL_VERSION}, client ${String(v)})`);
    const token = String(rawToken ?? '').toLowerCase().replace(/[^a-f0-9-]/g, '').slice(0, 64);
    const name = String(rawName ?? '').replace(/[^\w .\-']/g, '').trim().slice(0, 20) || 'Sailor';

    let profile = token.length >= 16 ? this.opts.store.findByToken(token) : null;
    // Resume a held (or still connected: takeover) player.
    const existing = profile ? this.byProfile.get(profile.id) : undefined;
    if (existing) {
      if (existing.session) { const old = existing.session; old.client = null; old.open = false; this.sessions.delete(old); try { old.conn.close(); } catch { /* */ } }
      existing.session = s; s.client = existing; existing.heldUntil = 0; existing.credit = 0; existing.queue = []; existing.lastQueued = existing.lastSeq;
      existing.rtt.reset(); this.combat.rewindTicks.delete(existing.pid); // feel3: new connection, re-measure
      const p = existing.profile!;
      const view: ProfileView = { id: p.id, name: p.name, home: p.home, stash: p.stash, boats: p.boats };
      this.sendS(s, { t: 'welcome', v: PROTOCOL_VERSION, id: existing.pid, tick: this.world.tick, home: p.home, seaState, profile: view, token: p.token!, resumed: true });
      this.broadcastRoster(); this.sendLoot(existing); this.pushInv(existing);
      this.prog.joined(existing.pid); // prog3
      this.wevents?.joined(existing.pid); // events6
      this.log(`resume #${existing.pid} ${p.name}`);
      return;
    }
    if (this.playerCount >= MAX_PLAYERS) return reject('Server full');
    let fresh = false;
    if (!profile) {
      fresh = true;
      profile = { id: `p${randomHex(6)}`, name, home: '', stash: [], boats: ['raft'], created: Date.now(), lastSeen: Date.now(), token: randomHex(16), stats: { trips: 0, extracted: 0, deaths: 0, kills: 0 } };
    } else if (!profile.token) profile.token = randomHex(16); // legacy (client-chosen) id: issue a real secret
    profile.name = name;
    profile.stash = (profile.stash ?? []).map(cleanStack).filter((x): x is ItemStack => !!x);
    profile.stats ??= { trips: 0, extracted: 0, deaths: 0, kills: 0 };
    this.prog.prepare(profile); // prog3: schema migration + dailies
    const used = new Set([...this.clients.values()].filter((o) => o.profile).map((o) => o.profile!.home));
    if (!profile.home || used.has(profile.home) || !HOME_ISLANDS.some((h) => h.id === profile!.home)) {
      const free = HOME_ISLANDS.find((h) => !used.has(h.id)) ?? HOME_ISLANDS[0];
      profile.home = free.id;
    }
    profile.lastSeen = Date.now();
    this.opts.store.save(profile);

    const pid = this.nextPlayerId++;
    const c = this.newClient(pid, name, profile);
    c.session = s; s.client = c;
    this.clients.set(pid, c); this.byProfile.set(profile.id, c);
    const dbg = this.opts.allowDebug ? debug : undefined;
    if (dbg?.kit && Array.isArray(dbg.kit)) c.kit = dbg.kit.filter(isItem).slice(0, 12);
    this.spawn(c, dbg, fresh);

    const view: ProfileView = { id: profile.id, name, home: profile.home, stash: profile.stash, boats: profile.boats };
    this.sendS(s, { t: 'welcome', v: PROTOCOL_VERSION, id: pid, tick: this.world.tick, home: profile.home, seaState, profile: view, token: profile.token!, resumed: false });
    this.broadcastRoster(); this.sendLoot(c); this.pushInv(c);
    if (dbg?.dummy) this.addDummy(pid, dbg.dummy);
    if (dbg?.patrol && typeof dbg.patrol === 'number') this.pirates?.debugPatrol(pid, Math.max(40, Math.min(300, dbg.patrol))); // [bots]
    this.prog.joined(pid); // prog3
    if (typeof dbg?.prog === 'string') progDebugPreset(this, pid, dbg.prog); // prog3 autotests
    this.wevents?.joined(pid); // events6
    if (typeof dbg?.event === 'string') this.debugEvent(pid, dbg.event); // events6 autotests
    this.log(`join #${pid} ${name} (${profile.id}) home=${profile.home}`);
  }

  private newClient(pid: number, name: string, profile: Profile | null): Client {
    return {
      session: null, pid, profile, name, queue: [], lastSeq: 0, lastQueued: 0, credit: CREDIT_CAP, idleTicks: 0, homeBoat: 0, heldUntil: 0,
      inv: new Inventory(), open: null, nextReveal: 0, action: null, deadUntil: 0, invDirty: true, holdN: 0, priv: [], trip: [], applied: 0, npc: null, kit: null, rtt: new RttMeter(),
    };
  }

  /** Place a client's player at their homestead (join / respawn), with a boat at the mooring. */
  private spawn(c: Client, dbg: DebugJoin | undefined, fresh: boolean): void {
    const w = this.world; const profile = c.profile!;
    const sp = homeSpawn(profile.home);
    const p = createPlayer(c.pid, sp.px, sp.pz, sp.pface); p.y = sp.py;
    w.players.set(c.pid, p);
    // Loadout
    c.inv.clear();
    const kit = c.kit; c.kit = null; // debug kits only apply to the first spawn
    if (kit) this.giveKit(c, kit);
    else if (fresh) for (const s of NEW_PLAYER_KIT) c.inv.give({ ...s });
    this.syncEqToPlayer(c, p);
    const ammoFor = (slot: number) => { const wpn = weaponOf(p.eq[slot]); return wpn ? wpn.mag : 0; };
    if (kit) for (let i = 0; i < 3; i++) p.mags[i] = ammoFor(i);
    p.slot = p.eq[0] ? 0 : p.eq[1] ? 1 : p.eq[2] ? 2 : 1;

    // Boat: keep a home boat near the mooring, else launch a fresh raft.
    let boat = w.boats.get(c.homeBoat);
    if (boat && (boat.owner !== c.pid || Math.hypot(boat.x - sp.bx, boat.z - sp.bz) > 80)) { if (boat.owner === c.pid) boat.owner = 0; boat = undefined; }
    const btype: BoatType = dbg?.boat && BOAT_TYPES.includes(dbg.boat) ? dbg.boat : this.prog.spawnType(profile); // prog3: active boat
    let bx = sp.bx, bz = sp.bz, byaw = sp.byaw;
    if (dbg?.near && ISLANDS.some((i) => i.id === dbg.near)) {
      const ns = homeSpawn(dbg.near); const a = sp.byaw + (c.pid % 4) * 1.3;
      bx = ns.bx + Math.sin(ns.byaw) * 30 + Math.cos(a) * 12; bz = ns.bz + Math.cos(ns.byaw) * 30 + Math.sin(a) * 12; byaw = a;
    }
    if (Array.isArray(dbg?.boatAt) && dbg.boatAt.length === 3 && dbg.boatAt.every((v) => typeof v === 'number' && Number.isFinite(v))) { [bx, bz, byaw] = dbg.boatAt; boat = undefined; } // cave4
    if (!boat) {
      boat = createBoat(this.nextBoatId++, btype, bx, bz, byaw, w.time);
      boat.owner = c.pid; w.boats.set(boat.id, boat); c.homeBoat = boat.id;
      if (!dbg?.boat) this.prog.fit(boat, profile); // prog3: upgrades + fuel
      this.holds.set(boat.id, makeSlots(boatDef(boat).hold));
    }
    if (dbg?.start === 'shore') { const bs = beachSpawn(profile.home); p.x = bs.px; p.z = bs.pz; p.y = bs.py; p.face = p.yaw = bs.pface; }
    if (Array.isArray(dbg?.at) && dbg.at.length === 4 && dbg.at.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      const [x, y, z, yaw] = dbg.at;
      p.x = x; p.z = z; p.y = groundHeight(x, z, y + 0.3); p.face = p.yaw = yaw;
    }
    if (dbg?.start === 'sea') { boat.yaw = openWaterHeading(boat.x, boat.z); sitInSeat(attachHelper(p, boat), boat, 0); }
    else if (dbg?.start === 'helm') sitInSeat(attachHelper(p, boat), boat, 0);
    else if (dbg?.start === 'deck' || dbg?.start === 'dock') attachToBoat(p, boat, 0, BOATS[boat.type].deckY, 0, 0, 0, 0);
    else if (dbg?.start === 'water') {
      const def = BOATS[boat.type]; const wp = localToWorld(boat, def.beam / 2 + 1.6, 0, -def.length * 0.15);
      p.x = wp[0]; p.z = wp[2]; p.y = boat.y - 1.2; p.mode = 'swim'; p.face = p.yaw = boat.yaw - Math.PI / 2;
    } else if (dbg?.start === 'loot') {
      // Next to the first loot container on Palm Cay, facing it.
      const isl = typeof dbg.lootAt === 'string' ? dbg.lootAt : 'cay_b';
      const cont = [...this.containers.values()].find((k) => k.spot?.island === isl) ?? [...this.containers.values()][0];
      if (cont) {
        // First free spot around it on the same floor (stilt houses: inside, not in the water below).
        for (let k = 0; k < 16; k++) {
          const a = cont.yaw + 0.8 + k * 0.785, r = k < 8 ? 1.5 : 1.9;
          const x = cont.x + Math.sin(a) * r, z = cont.z + Math.cos(a) * r; const y = groundHeight(x, z, cont.y + 0.3);
          p.x = x; p.z = z; p.y = y;
          if (Math.abs(y - cont.y) < 0.35 && !bodyBlocked(x, z, 0.36, y, y + PLAYER.height, PLAYER.stepUp) && y > 0.3) break;
        }
        p.face = p.yaw = Math.atan2(cont.x - p.x, cont.z - p.z);
        // Bring the raft along (moored off that island).
        const ns = beachSpawn(isl); boat.x = ns.bx; boat.z = ns.bz; boat.yaw = ns.byaw;
      }
    }
  }

  private giveKit(c: Client, kit: string[]): void {
    for (const id of kit) {
      const def = itemDef(id); if (!def) continue;
      if (def.weapon) { c.inv.give({ id, n: 1, m: def.weapon.mag }); if (def.weapon.ammo) addTo(c.inv.bag, { id: def.weapon.ammo, n: Math.min(ITEMS[def.weapon.ammo].stack, def.weapon.mag * 4) }); }
      else c.inv.give({ id, n: def.category === 'ammo' ? def.stack : Math.min(def.stack, 2) });
    }
  }

  /** Add an NPC (bots, target dummies). Returns its player id. */
  addNpc(name: string, x: number, z: number, face: number, brain: NpcBrain, kit: string[] = [], opts: { role?: string; noRespawn?: boolean; y?: number } = {}): number {
    const pid = this.nextPlayerId++;
    const c = this.newClient(pid, name, null);
    const { y, ...rest } = opts;
    c.npc = { brain, spawn: [x, 0, z], face, kit, ...rest };
    const p = createPlayer(pid, x, z, face);
    // On the structure surface at that height (dock, deck, floor), not the terrain under it.
    if (y !== undefined && Number.isFinite(y)) p.y = groundHeight(x, z, y + 0.3);
    c.npc.spawn[1] = p.y;
    this.world.players.set(pid, p); this.clients.set(pid, c);
    this.giveKit(c, kit); this.syncEqToPlayer(c, p);
    this.broadcastRoster();
    return pid;
  }

  /**
   * A strafing target dummy `dist` m from player `pid` (debug / autotests / tests): in front of them, or for a
   * negative distance behind them (homestead spawns face the sea, so behind = inland).
   */
  addDummy(pid: number, dist: number): number {
    const p = this.world.players.get(pid); if (!p) return 0;
    const wp = playerWorldPos(p, this.world.boats);
    let yaw = p.yaw + (p.boat ? this.world.boats.get(p.boat)?.yaw ?? 0 : 0);
    if (dist < 0) { yaw += Math.PI; dist = -dist; }
    const x = wp[0] + Math.sin(yaw) * dist, z = wp[2] + Math.cos(yaw) * dist;
    let k = 0;
    return this.addNpc('Target', x, z, yaw + Math.PI, (q) => ({ mx: Math.sin(++k * 0.02) > 0 ? 0.6 : -0.6, mz: 0, yaw: q.face, pitch: 0, btn: 0 }), ['vest_scrap'], { y: wp[1] });
  }

  // ───────────────────────── [bots] hooks for server/src/ai ─────────────────────────
  /** Remove an NPC outright (pirates do not respawn individually). */
  removeNpc(pid: number): void {
    const c = this.clients.get(pid); if (!c?.npc) return;
    this.world.removePlayer(pid); this.clients.delete(pid);
    this.pirates?.onNpcRemoved(pid);
    this.broadcastRoster();
  }
  isNpc(pid: number): boolean { return !!this.clients.get(pid)?.npc; }
  /** Broadcast a world event (shouts) to players within interest range of (x, z). */
  emitEvent(ev: GameEvent, x: number, z: number): void { this.events.push({ ev, x, z }); }
  /** An ownerless boat with an empty hold (pirate patrols). */
  spawnBoat(type: BoatType, x: number, z: number, yaw: number): BoatState {
    const b = createBoat(this.nextBoatId++, type, x, z, yaw, this.world.time);
    this.world.boats.set(b.id, b); this.holds.set(b.id, makeSlots(BOATS[type].hold));
    return b;
  }

  private onSessionClose(s: Session): void {
    if (!this.sessions.has(s)) return;
    this.sessions.delete(s); s.open = false;
    const c = s.client; if (!c || c.session !== s) return;
    c.session = null; c.queue = []; c.action = null;
    c.heldUntil = this.world.tick + RECONNECT_HOLD_S * SIM_HZ;
    if (c.open) c.open = null;
    this.log(`lost #${c.pid} ${c.name} (held ${RECONNECT_HOLD_S} s)`);
  }

  /** A held player was not reclaimed in time: drop their gear, remove them. */
  private expire(c: Client): void {
    const w = this.world; const p = w.players.get(c.pid);
    if (p && p.hp > 0) this.dropAll(c, p, `${c.name}'s gear`);
    if (p) { if (p.mode === 'seat') leaveSeat(p, w.boats.get(p.boat)); w.removePlayer(c.pid); }
    const b = w.boats.get(c.homeBoat);
    if (b && b.owner === c.pid) {
      if (b.seats.every((s) => s === 0) && ![...w.players.values()].some((q) => q.boat === b.id)) this.removeBoatSpill(b);
      else b.owner = 0;
    }
    // Other boats they held (a commandeered pirate boat): ownerless now, so they drift off like any derelict.
    for (const ob of w.boats.values()) if (ob.owner === c.pid) { ob.owner = 0; this.pirates?.stolen.delete(ob.id); }
    if (c.profile) { c.profile.lastSeen = Date.now(); this.opts.store.save(c.profile); this.byProfile.delete(c.profile.id); }
    this.prog.left(c.pid); // prog3
    this.wevents?.left(c.pid); // events6
    this.visibility.delete(c.pid); // econ5
    this.clients.delete(c.pid);
    this.broadcastRoster();
    this.log(`leave #${c.pid} ${c.name}`);
  }

  /** Immediately remove a client (tests / admin). */
  kick(pid: number): void { const c = this.clients.get(pid); if (!c) return; if (c.session) { try { c.session.conn.close(); } catch { /* */ } this.onSessionClose(c.session); } this.expire(c); }

  // ───────────────────────── combat outcomes ─────────────────────────
  private damagePlayer(victim: number, raw: number, by: number, head: boolean, from: Vec3, weapon: string): void {
    const w = this.world; const p = w.players.get(victim); if (!p || p.hp <= 0) return;
    if (this.pirates?.friendly(victim, by)) return; // [bots] no pirate-on-pirate damage
    const dmg = Math.max(1, Math.round(raw * Combat.armorScale(p, head)));
    p.hp = Math.max(0, p.hp - dmg);
    const vc = this.clients.get(victim); const kill = p.hp <= 0;
    if (vc?.action) vc.action = null; // damage interrupts unloading
    this.prog.onDamage(victim); // prog3: damage interrupts a vault crack
    this.wevents?.onDamage(victim); // events6: damage interrupts prying the drop open
    const ev: GameEvent = { e: 'hit', tgt: victim, by, dmg, head, kill, from: [Math.round(from[0] * 10) / 10, Math.round(from[1] * 10) / 10, Math.round(from[2] * 10) / 10], boat: false };
    this.clients.get(by)?.priv.push(ev);
    if (vc && by !== victim) vc.priv.push(ev);
    this.pirates?.onDamage(victim, by, from); // [bots]
    if (kill) this.kill(victim, by, weapon);
  }

  private damageBoat(id: number, dmg: number, by: number): void {
    const b = this.world.boats.get(id); if (!b) return;
    b.hull = Math.max(0, b.hull - dmg);
    this.clients.get(by)?.priv.push({ e: 'hit', tgt: id, by, dmg: Math.round(dmg), head: false, kill: b.hull <= 0, from: [0, 0, 0], boat: true });
    if (b.hull <= 0) { this.prog.onBoatSunk(b, b.owner); this.removeBoatSpill(b); } // prog3: sunk boats are lost
  }

  /** Boat lost: occupants into the sea, cargo hold spills as a floating sack. */
  private removeBoatSpill(b: BoatState): void {
    const hold = this.holds.get(b.id);
    if (hold && hold.some((s) => s)) {
      const sack = makeSack(this.nextContId++, b.x, 0, b.z, hold.filter((s): s is ItemStack => !!s), this.world.tick, 'Spilled cargo');
      sack.floating = true; this.containers.set(sack.id, sack); this.lootDirty = true;
    }
    this.holds.delete(b.id); this.boatAge.delete(b.id);
    this.world.removeBoat(b.id);
    for (const c of this.clients.values()) if (c.open?.kind === 'hold' && c.open.id === b.id) { c.open = null; c.invDirty = true; }
  }

  private kill(pid: number, by: number, weapon: string): void {
    const w = this.world; const p = w.players.get(pid); const c = this.clients.get(pid); if (!p || !c) return;
    const aboard = !!p.boat; // econ5: patrol crew killed on their boat
    if (p.mode === 'seat') leaveSeat(p, w.boats.get(p.boat));
    // feel3: killed mid-air / on a ladder: the body (and its loot sack) drops to the floor below, or into the sea.
    if (!p.boat && (p.mode === 'air' || p.mode === 'climb')) {
      const g = groundHeight(p.x, p.z, p.y + 0.2, 0.2);
      if (g > -0.4) { p.y = g; p.mode = 'ground'; } else { p.y = -PLAYER.swimFloat; p.mode = 'swim'; }
    }
    const wp = playerWorldPos(p, w.boats);
    if (c.npc) this.pirates?.onKilled(pid); // [bots] tier extras into the bag before it drops
    // econ5: pirates carry a bonus material roll (patrol helmsman = the boat's captain: 8% engine part).
    if (c.npc?.role) for (const s of rollPirateBonus(c.npc.role, aboard && (c.npc.role === 'captain' || c.name === 'Pirate Helmsman'), this.rng)) c.inv.give(s, false);
    // prog3: a raider killed on the plot loses their gear to the defender's stash; contracts count kills.
    const diverted = this.prog.onKill(pid, by, !!c.npc, () => { this.syncMagsToStacks(c, p); const it = c.inv.all(); c.inv.clear(); this.syncEqToPlayer(c, p); p.res = {}; return it; });
    if (!diverted) this.dropAll(c, p, `${c.name}'s body`);
    p.vx = p.vy = p.vz = 0; p.rel = 0; p.use = 0; p.useId = '';
    c.deadUntil = w.tick + RESPAWN_S * SIM_HZ; c.open = null; c.action = null; c.invDirty = true;
    this.events.push({ ev: { e: 'death', id: pid, by, x: Math.round(wp[0] * 10) / 10, y: Math.round(wp[1] * 10) / 10, z: Math.round(wp[2] * 10) / 10 }, x: wp[0], z: wp[2] });
    if (c.profile?.stats) c.profile.stats.deaths++;
    const killer = this.clients.get(by); if (killer?.profile?.stats && by !== pid) killer.profile.stats.kills++;
    this.log(`#${pid} ${c.name} killed by #${by} (${weapon})`);
  }

  /** Everything carried goes into a sack at the player's feet. */
  private dropAll(c: Client, p: PlayerState, name: string): void {
    this.syncMagsToStacks(c, p);
    const items = c.inv.all();
    c.inv.clear(); this.syncEqToPlayer(c, p); p.res = {};
    if (!items.length) return;
    const wp = playerWorldPos(p, this.world.boats);
    const sack = makeSack(this.nextContId++, wp[0], wp[1], wp[2], items, this.world.tick, name);
    sack.floating = p.mode === 'swim';
    this.containers.set(sack.id, sack); this.lootDirty = true;
  }

  private respawn(c: Client): void {
    c.deadUntil = 0;
    const w = this.world;
    if (c.npc?.noRespawn) { this.removeNpc(c.pid); return; } // [bots]
    if (c.npc) {
      w.removePlayer(c.pid);
      const [sx, sy, sz] = c.npc.spawn;
      const p = createPlayer(c.pid, sx, sz, c.npc.face ?? 0); p.y = groundHeight(sx, sz, sy + 0.3); w.players.set(c.pid, p); // feel3 note: on the structure, not under it
      this.giveKit(c, c.npc.kit); this.syncEqToPlayer(c, p);
      return;
    }
    w.removePlayer(c.pid);
    // Nothing equipped on respawn: gear up at the stash. Never leave someone with no gun at all.
    const prof = c.profile!;
    if (!prof.stash.some((s) => weaponOf(s.id)?.ammo)) { for (const s of PITY_KIT) addToList(prof.stash, { ...s }); this.opts.store.save(prof); }
    this.spawn(c, undefined, false);
    c.priv.push({ e: 'pickup', id: '' });
    c.invDirty = true;
  }

  // ───────────────────────── use: search / stash / unload ─────────────────────────
  private lootViews(): LootableView[] {
    const out: LootableView[] = [];
    for (const k of this.containers.values()) out.push({ id: k.id, kind: k.kind, x: Math.round(k.x * 100) / 100, y: Math.round(k.y * 100) / 100, z: Math.round(k.z * 100) / 100, yaw: Math.round(k.yaw * 100) / 100, empty: k.items.every((s) => !s) });
    return out;
  }

  private canUnload(c: Client, p: PlayerState): boolean {
    if (this.unloadables(c).length) return true;
    const hold = this.ownHold(c, p);
    return !!hold && hold.some((s) => s);
  }
  private holdCount(c: Client, p: PlayerState): number { const h = this.ownHold(c, p); return h ? h.reduce((n, x) => n + (x ? 1 : 0), 0) : 0; }
  /** The hold of the boat this player stands on, if they may use it (own boat, or an abandoned / dead owner's). */
  private ownHold(c: Client, p: PlayerState): Slots | null {
    if (!p.boat) return null;
    const b = this.world.boats.get(p.boat); if (!b) return null;
    const owner = b.owner ? this.world.players.get(b.owner) : undefined;
    if (b.owner === c.pid || !owner || owner.hp <= 0) return this.holds.get(b.id) ?? null;
    return null;
  }

  private onUse(c: Client, p: PlayerState): void {
    if (c.npc) return;
    const wp = playerWorldPos(p, this.world.boats);
    const u = findUse(p, wp, this.lootViews(), c.profile?.home ?? '', this.canUnload(c, p));
    if (!u && p.mode !== 'seat' && this.wevents?.buoyAt(wp[0], wp[2]) && this.canUnload(c, p)) { c.action = { kind: 'unload', ticks: 0 }; return; } // events6: extraction buoy
    if (!u) { this.prog.onUse(c.pid); return; } // prog3: bench / dockyard / radio board
    if (u.kind === 'search') { const k = this.containers.get(u.id); if (k?.spot && k.kind !== 'driftwood' && !k.revealed.has(c.pid) && c.open?.id !== k.id && k.items.some((x) => x)) this.prog.onSearch(c.pid, k.spot.island, k.tier); } // prog3 contracts (econ5: tier; driftwood isn't a cache)
    if (u.kind === 'search') this.openExt(c, p, { kind: this.containers.get(u.id)?.kind === 'sack' ? 'sack' : 'cont', id: u.id });
    else if (u.kind === 'stash') this.openExt(c, p, { kind: 'stash', id: 0 });
    else if (u.kind === 'unload') c.action = { kind: 'unload', ticks: 0 };
  }

  private extValid(c: Client, p: PlayerState, o: OpenExt): boolean {
    const wp = playerWorldPos(p, this.world.boats);
    if (o.kind === 'cont' || o.kind === 'sack') {
      const k = this.containers.get(o.id); if (!k) return false;
      return Math.hypot(k.x - wp[0], k.z - wp[2]) < 3.6 && Math.abs(k.y - wp[1]) < 3;
    }
    if (o.kind === 'hold') return !!this.ownHold(c, p) && p.boat === o.id;
    if (o.kind === 'stash') return this.nearStash(c, wp);
    return false;
  }
  private nearStash(c: Client, wp: Vec3): boolean {
    const st = lootProvider().stashPoints().find((s) => s.home === c.profile?.home);
    return !!st && Math.hypot(st.x - wp[0], st.z - wp[2]) < 4;
  }

  private openExt(c: Client, p: PlayerState, o: OpenExt): void {
    if (!this.extValid(c, p, o)) return;
    c.open = o; c.invDirty = true;
    if (o.kind === 'cont') {
      const k = this.containers.get(o.id)!;
      if (!k.respawnAt) k.respawnAt = this.world.tick + respawnTicksForSpot(k.spot); // econ5: driftwood / beach wrecks own clocks
      // econ5: pity timer (engine parts / brass) on the first open of this roll by this player.
      const pr = c.profile?.prog;
      if (pr && k.tier >= 2 && !(k.seen ??= new Set()).has(c.pid)) { k.seen.add(c.pid); const f = applyPity(k.tier, k.items, pr.pity); if (f) this.log(`pity: ${c.name} gets ${f} in ${k.name}`); }
      let first = k.revealed.get(c.pid) ?? 0; while (first < k.items.length && !k.items[first]) first++;
      c.nextReveal = this.world.tick + revealDelayTicks(k.items[first] ?? null, true, k.kind);
    }
  }

  /** Bag items that unloading moves (keeps meds and the ammo your equipped guns use). */
  private unloadables(c: Client): number[] {
    const keep = new Set<string>(['bandage', 'medkit']);
    for (const s of c.inv.eq) { const a = s ? weaponOf(s.id)?.ammo : null; if (a) keep.add(a); }
    const out: number[] = [];
    c.inv.bag.forEach((s, i) => { if (s && !keep.has(s.id)) out.push(i); });
    return out;
  }

  private unload(c: Client, p: PlayerState): void {
    const prof = c.profile; if (!prof) return;
    const moved: ItemStack[] = [];
    for (const i of this.unloadables(c)) { const s = c.inv.bag[i]!; moved.push({ ...s }); addToList(prof.stash, s); c.inv.bag[i] = null; }
    const hold = this.ownHold(c, p);
    if (hold) for (let i = 0; i < hold.length; i++) { const s = hold[i]; if (s) { moved.push({ ...s }); addToList(prof.stash, s); hold[i] = null; } }
    if (!moved.length) return;
    const value = totalValue(moved);
    prof.stats!.trips++; prof.stats!.extracted += value;
    { const wp = playerWorldPos(p, this.world.boats); if (!extractAtHome(prof.home, wp[0], wp[2]) && this.wevents?.buoyAt(wp[0], wp[2])) this.wevents.onBuoyExtract(c.pid, c.name, value); } // events6
    this.opts.store.save(prof);
    const merged: ItemStack[] = []; for (const s of moved) addToList(merged, { id: s.id, n: s.n });
    const trip: TripSummary = { items: merged, value, stashValue: totalValue(prof.stash) };
    this.send(c, { t: 'trip', trip });
    this.prog.onUnload(c.pid, merged, value, p.boat ? this.world.boats.get(p.boat) ?? null : null); // prog3
    c.invDirty = true;
    this.log(`unload #${c.pid}: ${moved.length} stacks, value ${value}`);
  }

  // ───────────────────────── inventory ops ─────────────────────────
  /** Write magazine counts into the equipped weapon stacks (before moving them around). */
  private syncMagsToStacks(c: Client, p: PlayerState): void {
    for (let i = 0; i < 3; i++) { const s = c.inv.eq[i]; if (s && weaponOf(s.id)) s.m = p.mags[i]; }
  }
  /** Equipped stacks → sim loadout. */
  private syncEqToPlayer(c: Client, p: PlayerState): void {
    for (let i = 0; i < 3; i++) {
      const s = c.inv.eq[i]; const id = eqIdOf(s); // prog3: crafted mods ride on the eq id (`smg~lb.tg`)
      if (p.eq[i] !== id) { p.eq[i] = id; if (p.slot === i) { p.rel = 0; p.swap = Math.max(p.swap, 12); } }
      p.mags[i] = s ? Math.max(0, Math.min(weaponOf(s.id)?.mag ?? 0, s.m ?? 0)) : 0;
    }
    p.armor = c.inv.eq[3]?.id ?? ''; p.helmet = c.inv.eq[4]?.id ?? '';
    c.inv.reserves(p.res);
  }

  /** Resolve an inventory location to a slot list (and whether taking from slot i is allowed). */
  private loc(c: Client, l: InvLoc, p: PlayerState): { slots: Slots; canTake: (i: number) => boolean; accept: (id: string, i: number) => boolean; stash?: boolean } | null {
    if (!l || typeof l !== 'object' || !Number.isInteger(l.i) || l.i < 0) return null;
    if (l.c === 'bag') return { slots: c.inv.bag, canTake: () => true, accept: () => true };
    if (l.c === 'eq') return { slots: c.inv.eq, canTake: () => true, accept: (id, i) => fitsEq(id, i) };
    if (l.c === 'ext' && c.open && this.extValid(c, p, c.open)) {
      const o = c.open;
      if (o.kind === 'cont' || o.kind === 'sack') {
        const k = this.containers.get(o.id)!;
        const r = o.kind === 'sack' ? k.items.length : k.revealed.get(c.pid) ?? 0;
        return { slots: k.items, canTake: (i) => i < r, accept: (_id, i) => o.kind === 'sack' || i < r };
      }
      if (o.kind === 'hold') { const h = this.ownHold(c, p); return h ? { slots: h, canTake: () => true, accept: () => true } : null; }
      if (o.kind === 'stash') {
        const st = c.profile!.stash;
        // The stash is an unlimited list: expose it with one spare empty slot at the end.
        const slots: Slots = [...st, null];
        return { slots, canTake: () => true, accept: () => true, stash: true };
      }
    }
    return null;
  }

  private onInvOp(c: Client, op: InvOp): void {
    const p = this.world.players.get(c.pid); if (!p || p.hp <= 0 || c.npc) return;
    // feel3: every container op re-checks reach (not only open / the once-a-tick sweep).
    if (c.open && !this.extValid(c, p, c.open)) { c.open = null; c.invDirty = true; if (op.k !== 'open') return; }
    this.syncMagsToStacks(c, p);
    let changed = false;
    switch (op.k) {
      case 'move': {
        const src = this.loc(c, op.from, p); if (!src || op.from.i >= src.slots.length || !src.canTake(op.from.i)) break;
        const stack = src.slots[op.from.i]; if (!stack) break;
        let dstL: InvLoc | undefined = op.to;
        if (!dstL) dstL = this.autoDest(c, p, op.from, stack);
        if (!dstL) break;
        const dst = this.loc(c, dstL, p); if (!dst) break;
        if (src.stash || dst.stash) changed = this.moveStash(c, src, op.from.i, dst, dstL.i);
        else changed = moveStack(src.slots, op.from.i, dst.slots, dstL.i, dst.accept, src.accept);
        if (changed && op.from.c === 'ext') c.priv.push({ e: 'pickup', id: stack.id });
        break;
      }
      case 'drop': {
        const src = this.loc(c, op.from, p); if (!src || src.stash || !src.canTake(op.from.i)) break;
        const s = src.slots[op.from.i]; if (!s) break;
        if (op.from.c === 'ext') break; // dropping out of a container makes no sense
        src.slots[op.from.i] = null;
        const wp = playerWorldPos(p, this.world.boats);
        let sack = [...this.containers.values()].find((k) => k.kind === 'sack' && Math.hypot(k.x - wp[0], k.z - wp[2]) < 2);
        if (sack && addTo(sack.items, s) > 0) { sack.items.push({ ...s }); }
        if (!sack) { sack = makeSack(this.nextContId++, wp[0], wp[1], wp[2], [s], this.world.tick, 'Dropped items'); sack.floating = p.mode === 'swim'; this.containers.set(sack.id, sack); }
        this.lootDirty = true; changed = true;
        break;
      }
      case 'takeAll': {
        const o = c.open; if (!o || o.kind === 'stash') break;
        const src = this.loc(c, { c: 'ext', i: 0 }, p); if (!src) break;
        for (let i = 0; i < src.slots.length; i++) {
          const s = src.slots[i]; if (!s || !src.canTake(i)) continue;
          const e = eqSlotFor(s.id);
          if (e >= 0 && !c.inv.eq[e]) { c.inv.eq[e] = s; src.slots[i] = null; changed = true; continue; }
          const left = addTo(c.inv.bag, s);
          if (left < s.n) changed = true;
          if (left <= 0) src.slots[i] = null; else s.n = left;
        }
        if (changed) c.priv.push({ e: 'pickup', id: 'all' });
        break;
      }
      case 'open': {
        if (op.what === 'hold' && p.boat && this.ownHold(c, p)) { c.open = { kind: 'hold', id: p.boat }; changed = true; }
        if (op.what === 'stash') { const wp = playerWorldPos(p, this.world.boats); if (this.nearStash(c, wp)) { c.open = { kind: 'stash', id: 0 }; changed = true; } }
        break;
      }
      case 'close': c.open = null; changed = true; break;
    }
    if (changed) {
      this.syncEqToPlayer(c, p);
      if (c.open?.kind === 'cont' || c.open?.kind === 'sack') this.lootDirty = true;
      if (c.open?.kind === 'stash' || (op.k === 'move' && (op.from.c === 'ext' || op.to?.c === 'ext'))) { if (c.profile) this.opts.store.save(c.profile); }
      if (c.open?.kind === 'stash') this.prog.stashTouched(c.pid); // prog3
    }
    c.invDirty = true;
  }

  /** Where a click-moved item goes. */
  private autoDest(c: Client, p: PlayerState, from: InvLoc, s: ItemStack): InvLoc | undefined {
    if (from.c === 'ext') {
      const e = eqSlotFor(s.id); if (e >= 0 && !c.inv.eq[e]) return { c: 'eq', i: e };
      const i = slotFor(c.inv.bag, s); return i >= 0 ? { c: 'bag', i } : undefined;
    }
    if (from.c === 'bag') {
      if (c.open) { const dst = this.loc(c, { c: 'ext', i: 0 }, p); if (dst) { if (dst.stash) return { c: 'ext', i: dst.slots.length - 1 }; const i = slotFor(dst.slots, s, dst.accept); return i >= 0 ? { c: 'ext', i } : undefined; } }
      const e = eqSlotFor(s.id); if (e >= 0) return { c: 'eq', i: e };
      return undefined;
    }
    if (from.c === 'eq') {
      if (c.open) { const dst = this.loc(c, { c: 'ext', i: 0 }, p); if (dst?.stash) return { c: 'ext', i: dst.slots.length - 1 }; }
      const i = slotFor(c.inv.bag, s); return i >= 0 ? { c: 'bag', i } : undefined;
    }
    return undefined;
  }

  /** Moves involving the unlimited stash list. */
  private moveStash(c: Client, src: NonNullable<ReturnType<GameServer['loc']>>, si: number, dst: NonNullable<ReturnType<GameServer['loc']>>, di: number): boolean {
    const st = c.profile!.stash;
    const s = src.slots[si]; if (!s) return false;
    if (src.stash && dst.stash) return false;
    if (dst.stash) { addToList(st, s); src.slots[si] = null; return true; }
    // from stash into bag / eq
    const target = dst.slots[di];
    if (!dst.accept(s.id, di)) return false;
    if (!target) { dst.slots[di] = s; st.splice(si, 1); return true; }
    if (target.id === s.id && ITEMS[s.id].stack > 1) { const k = Math.min(s.n, ITEMS[s.id].stack - target.n); if (k <= 0) return false; target.n += k; s.n -= k; if (s.n <= 0) st.splice(si, 1); return true; }
    dst.slots[di] = s; st.splice(si, 1); addToList(st, target); return true;
  }

  private extView(c: Client, p: PlayerState | undefined): ExtView | null {
    const o = c.open; if (!o || !p) return null;
    if (o.kind === 'cont' || o.kind === 'sack') {
      const k = this.containers.get(o.id); if (!k) return null;
      const r = o.kind === 'sack' ? k.items.length : k.revealed.get(c.pid) ?? 0;
      let hidden = 0; const items = k.items.map((s, i) => { if (i < r) return s ? { ...s } : null; if (s) hidden++; return null; });
      return { kind: o.kind, id: k.id, name: k.name, slots: k.items.length, items, hidden, searching: hidden > 0 };
    }
    if (o.kind === 'hold') {
      const h = this.holds.get(o.id); const b = this.world.boats.get(o.id); if (!h || !b) return null;
      return { kind: 'hold', id: o.id, name: `${BOATS[b.type].name} hold`, slots: h.length, items: h.map((s) => (s ? { ...s } : null)), hidden: 0, searching: false };
    }
    const st = c.profile!.stash; const value = totalValue(st);
    // econ5: at risk = 30% (raid rule), 0 under the new-player shield, never more than today's per-victim budget.
    const pr = c.profile!.prog; const atRisk = shieldLeft(pr) > 0 ? 0 : Math.min(Math.round(value * RAID.LOSS), raidBudget(pr, value, Date.now() + this.prog.skewMs).budget);
    return { kind: 'stash', id: 0, name: 'Homestead stash', slots: st.length + 1, items: [...st.map((s) => ({ ...s })), null], hidden: 0, searching: false, value, atRisk };
  }

  private pushInv(c: Client): void {
    c.invDirty = false;
    if (!c.session) return;
    const p = this.world.players.get(c.pid);
    if (p) this.syncMagsToStacks(c, p);
    const inv: InvView = { bag: c.inv.bag.map((s) => (s ? { ...s } : null)), eq: c.inv.eq.map((s) => (s ? { ...s } : null)), ext: this.extView(c, p), carriedValue: totalValue(c.inv.all()), hold: c.holdN };
    this.send(c, { t: 'inv', inv });
  }

  // ───────────────────────── broadcast ─────────────────────────
  private broadcastRoster(): void {
    const players = [...this.clients.values()].map((c) => ({ id: c.pid, name: c.name, ...(c.npc?.role ? { bot: c.npc.role } : {}) })); // [bots] role
    for (const c of this.clients.values()) this.send(c, { t: 'roster', players });
  }
  private sendLoot(c: Client): void { this.send(c, { t: 'loot', list: this.lootViews() }); }
  private broadcastLoot(): void {
    this.lootDirty = false; this.lootSentTick = this.world.tick;
    const list = this.lootViews();
    for (const c of this.clients.values()) this.send(c, { t: 'loot', list });
  }

  private broadcastSnapshots(): void {
    const w = this.world;
    const wpos = new Map<number, Vec3>();
    for (const p of w.players.values()) wpos.set(p.id, playerWorldPos(p, w.boats));
    const r2 = INTEREST_RADIUS * INTEREST_RADIUS;
    const events = this.events; this.events = [];
    const vis = this.visibility; const tick = w.tick;
    for (const c of this.clients.values()) {
      if (!c.session) { c.priv = []; continue; }
      const me = w.players.get(c.pid); if (!me) continue;
      const mp = wpos.get(me.id)!;
      const players: PlayerState[] = [];
      // econ5 interest management (anti-ESP lite): range cull (400 m); past SEE_ALWAYS_M only what the terrain doesn't
      // hide from your eyes (kept 0.5 s after last line of sight), and past COARSE_M positions are snapped to a 0.25 m
      // grid without velocities.
      let seen = vis.get(c.pid); if (!seen) vis.set(c.pid, (seen = new Map()));
      for (const p of w.players.values()) {
        if (p.id === me.id) continue;
        const q = wpos.get(p.id)!; const dx = q[0] - mp[0], dz = q[2] - mp[2]; const d2 = dx * dx + dz * dz;
        if (d2 > r2) { seen.delete(p.id); continue; }
        if (d2 > SEE_ALWAYS_M * SEE_ALWAYS_M && !(me.boat && me.boat === p.boat)) {
          if (terrainLos(mp[0], mp[1] + 1.6, mp[2], q[0], q[1] + 1.5, q[2]) || terrainLos(mp[0], mp[1] + 1.6, mp[2], q[0], q[1] + 0.6, q[2])) seen.set(p.id, tick + LOS_GRACE_TICKS);
          if ((seen.get(p.id) ?? -1) < tick) continue;
        }
        players.push(d2 > COARSE_M * COARSE_M ? coarseState(p) : publicState(p));
      }
      if (tick % (SIM_HZ * 10) === 0) for (const id of [...seen.keys()]) if (!w.players.has(id)) seen.delete(id);
      const boats = [];
      for (const b of w.boats.values()) {
        const dx = b.x - mp[0], dz = b.z - mp[2];
        if (b.id === me.boat || b.owner === me.id) boats.push({ ...b, seats: [...b.seats] });
        else if (dx * dx + dz * dz <= r2) boats.push(roundState({ ...b, seats: [...b.seats] }));
      }
      const ev: GameEvent[] = [];
      for (const e of events) { const dx = e.x - mp[0], dz = e.z - mp[2]; if (dx * dx + dz * dz <= r2) ev.push(e.ev); }
      for (const e of c.priv) if (!ev.includes(e)) ev.push(e);
      c.priv = [];
      const evAct = !c.action ? this.wevents?.actionOf(c.pid) : null; // events6: prying the smugglers' drop open
      const act = c.action ? { kind: c.action.kind, p: Math.min(1, c.action.ticks / (UNLOAD_TIME * SIM_HZ)) } : evAct ? { kind: 'search' as const, p: evAct.p, what: evAct.what } : null;
      this.send(c, {
        t: 'snap', tick: w.tick, ack: c.lastSeq, you: clonePlayer(me), players, boats,
        ...(ev.length ? { ev } : {}), ...(act ? { act } : {}), ...(c.deadUntil ? { dead: Math.max(0, (c.deadUntil - w.tick) / SIM_HZ) } : {}),
      });
    }
  }

  // ───────────────────────── test / debug accessors ─────────────────────────
  clientInventory(pid: number): Inventory | null { return this.clients.get(pid)?.inv ?? null; }
  profileOf(pid: number): Profile | null { return this.clients.get(pid)?.profile ?? null; }
  isHeld(pid: number): boolean { return !!this.clients.get(pid)?.heldUntil; }
  appliedCount(pid: number): number { return this.clients.get(pid)?.applied ?? 0; }
  queueLength(pid: number): number { return this.clients.get(pid)?.queue.length ?? 0; }
  /** Directly open a container for a player (tests). */
  debugOpen(pid: number, contId: number): void { const c = this.clients.get(pid); const p = this.world.players.get(pid); if (c && p) this.openExt(c, p, { kind: this.containers.get(contId)?.kind === 'sack' ? 'sack' : 'cont', id: contId }); }
  debugInvOp(pid: number, op: InvOp): void { const c = this.clients.get(pid); if (c) this.onInvOp(c, op); }
  debugCount(pid: number, id: string): number { const c = this.clients.get(pid); return c ? countIn(c.inv.bag, id) : 0; }

  // ───────────────────────── PROGRESSION (prog3) host + hooks ─────────────────────────
  /**
   * Hook for the pirate AI: a boat of `boatType` was brought home by player `pid` (e.g. a stolen pirate skiff unloaded
   * at their dock; unloading on a non-home boat at your dock also calls this automatically). Returns true if new.
   */
  boatExtracted(pid: number, boatType: BoatType): boolean {
    const c = this.clients.get(pid); if (!c?.profile) return false;
    const fresh = onBoatExtracted(c.profile, boatType);
    if (fresh) { this.opts.store.save(c.profile); this.prog.joined(pid); }
    return fresh;
  }
  /** Debug / autotest helpers (server/src/progDebug.ts). */
  debugClient(pid: number): { profile: Profile | null; inv: Inventory; homeBoat: number } | null { const c = this.clients.get(pid); return c ? { profile: c.profile, inv: c.inv, homeBoat: c.homeBoat } : null; }
  debugSession(conn: Conn, name: string, token = ''): number {
    const h = this.connect(conn); h.message({ t: 'hello', v: PROTOCOL_VERSION, name, token });
    for (const s of this.sessions) if (s.client && s.conn === conn) { s.lastHeard = 1e12; return s.client.pid; }
    return 0;
  }
  debugPlace(pid: number, x: number, z: number, yaw: number): void {
    const p = this.world.players.get(pid); if (!p) return;
    if (p.boat) { const b = this.world.boats.get(p.boat); if (p.mode === 'seat') leaveSeat(p, b); detachFromBoat(p, b); }
    p.x = x; p.z = z; p.y = groundHeight(x, z, 30); p.face = p.yaw = yaw; p.vx = p.vy = p.vz = 0; p.mode = 'ground';
  }
  savePlayer(pid: number): void { const c = this.clients.get(pid); if (c?.profile) { this.opts.store.save(c.profile); c.invDirty = true; } }

  /**
   * econ5: "Sail home" (raid alarm, 10 s channel done): the pack (bag minus meds / ammo for equipped guns, like an
   * unload) drops in a sack where the owner was; their home boat comes back to the mooring if nobody else is aboard,
   * its hold spilled as a floating sack where it lay; the owner stands on their dock. Equipped gear stays on.
   */
  private sailHome(pid: number): void {
    const c = this.clients.get(pid); const p = this.world.players.get(pid); const w = this.world;
    if (!c?.profile || !p || p.hp <= 0) return;
    const sp = homeSpawn(c.profile.home);
    this.syncMagsToStacks(c, p);
    const wp = playerWorldPos(p, w.boats); const wet = p.mode === 'swim' || !!p.boat || wp[1] < 0.3;
    const stacks: ItemStack[] = [];
    for (const i of this.unloadables(c)) { stacks.push(c.inv.bag[i]!); c.inv.bag[i] = null; }
    if (stacks.length) { const k = makeSack(this.nextContId++, wp[0], Math.max(0, wp[1]), wp[2], stacks, w.tick, `${c.name}'s pack`); k.floating = wet; this.containers.set(k.id, k); this.lootDirty = true; }
    if (p.boat) { const b = w.boats.get(p.boat); if (p.mode === 'seat') leaveSeat(p, b); detachFromBoat(p, b); }
    const b = w.boats.get(c.homeBoat);
    if (b && b.owner === pid && Math.hypot(b.x - sp.bx, b.z - sp.bz) > 30 && b.seats.every((x) => !x) && ![...w.players.values()].some((q) => q.boat === b.id)) {
      const hold = this.holds.get(b.id);
      if (hold?.some((x) => x)) { const k = makeSack(this.nextContId++, b.x, 0, b.z, hold.filter((x): x is ItemStack => !!x), w.tick, `${c.name}'s cargo`); k.floating = true; this.containers.set(k.id, k); hold.fill(null); this.lootDirty = true; }
      b.x = sp.bx; b.z = sp.bz; b.yaw = sp.byaw; b.vx = b.vy = b.vz = 0; b.wYaw = b.wPitch = b.wRoll = 0; b.pitch = b.roll = 0; b.inThrottle = b.throttle = 0;
    }
    p.x = sp.px; p.z = sp.pz; p.y = sp.py; p.vx = p.vy = p.vz = 0; p.mode = 'ground'; p.face = p.yaw = sp.pface;
    c.open = null; c.action = null; c.invDirty = true;
  }

  // ───────────────────────── events6: world events host ─────────────────────────
  /** Start a world event for an autotest / debug join (next to the player where it can be). */
  debugEvent(pid: number, kind: string): number {
    const ev = this.wevents; const p = this.world.players.get(pid); if (!ev || !p) return 0;
    const wp = playerWorldPos(p, this.world.boats);
    // 'barge,drop+22': several, each optionally fast-forwarded by +N seconds (autotests).
    let last = 0;
    for (const part of kind.split(',').slice(0, 5)) {
      const [k, sh] = part.split('+'); const shift = Math.max(0, Math.min(600, Number(sh) || 0));
      if (k === 'flare') { const c = this.clients.get(pid); if (c) { c.inv.give({ id: 'rig_alloy', n: 4 }); c.inv.give({ id: 'optics', n: 3 }); c.invDirty = true; } continue; }
      if (k === 'barge' || k === 'drop' || k === 'buoy' || k === 'squall') { last = ev.start(k, { x: wp[0], z: wp[2] }); if (last && shift) ev.debugShift(last, shift); }
    }
    return last;
  }
  private eventHost(): EventHost {
    const self = this;
    return {
      tick: () => this.world.tick,
      humans: () => {
        const out = [];
        for (const c of self.clients.values()) {
          if (c.npc || !c.profile) continue; const p = self.world.players.get(c.pid); if (!p) continue;
          const wp = playerWorldPos(p, self.world.boats);
          out.push({ pid: c.pid, name: c.name, x: wp[0], y: wp[1], z: wp[2], boat: p.boat, dead: !!c.deadUntil || p.hp <= 0 });
        }
        return out;
      },
      cargoValue: (pid) => {
        const c = this.clients.get(pid); const p = this.world.players.get(pid); if (!c || !p) return 0;
        let v = totalValue(c.inv.bag.filter((s): s is ItemStack => !!s));
        const b = p.boat ? this.world.boats.get(p.boat) : undefined;
        if (b && b.owner === pid) { const h = this.holds.get(b.id); if (h) v += totalValue(h.filter((s): s is ItemStack => !!s)); }
        return v;
      },
      send: (pid, m) => { const c = this.clients.get(pid); if (c) this.send(c, m); },
      sendAll: (m) => { for (const c of this.clients.values()) if (!c.npc) this.send(c, m); },
      addContainer: (kind, tier, x, y, z, yaw, name, island) => {
        const k = makeContainer(this.nextContId++, { id: `ev_${island}_${this.nextContId}`, island, x, y, z, yaw, tier, kind, name }, this.rng);
        k.respawnAt = Number.MAX_SAFE_INTEGER; // event loot never re-rolls; the director removes it
        this.containers.set(k.id, k); this.lootDirty = true; return k.id;
      },
      removeContainer: (id) => { if (this.containers.delete(id)) this.lootDirty = true; },
      openFor: (pid, id) => { const c = this.clients.get(pid); const p = this.world.players.get(pid); if (c && p) { c.priv.push({ e: 'reveal', rarity: 'rare' }); this.openExt(c, p, { kind: 'cont', id }); } },
      removeSacksIn: (x, z, yaw, hx, hz, yMin) => {
        let n = 0; const cs = Math.cos(yaw), sn = Math.sin(yaw);
        for (const k of [...this.containers.values()]) {
          if (k.kind !== 'sack') continue; const dx = k.x - x, dz = k.z - z;
          const lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;
          if (Math.abs(lx) <= hx && Math.abs(lz) <= hz && k.y >= yMin) { this.containers.delete(k.id); n++; this.lootDirty = true; }
        }
        return n;
      },
      guards: this.pirates ? {
        spawn: (key, tier, plan, bounds) => this.pirates!.spawnEventGarrison(key, tier, plan, bounds),
        dismiss: (g) => this.pirates!.endEventGarrison(g as never),
        alive: (g) => (g as { alive: number }).alive,
        setHazard: (f) => { this.pirates!.hazard = f; },
      } : null,
      log: (m) => this.log(m),
    };
  }
  /** events6: heavy-cargo threshold (HUD). */
  static readonly FLARE_VALUE = FLARE.value;

  private progHost(): ProgHost {
    const humans = function* (self: GameServer) { for (const c of self.clients.values()) if (c.profile && !c.npc) yield { pid: c.pid, profile: c.profile, name: c.name }; };
    const pos = (pid: number) => { const p = this.world.players.get(pid); return p ? { p, wp: playerWorldPos(p, this.world.boats) } : null; };
    return {
      tick: () => this.world.tick,
      nowMs: () => Date.now() + (this.prog?.skewMs ?? 0),
      humans: () => humans(this),
      everyone: () => [...this.world.players.values()].map((p) => ({ pid: p.id, p, wp: playerWorldPos(p, this.world.boats) })),
      pos,
      online: (pid) => !!this.clients.get(pid)?.session,
      isDead: (pid) => { const c = this.clients.get(pid); const p = this.world.players.get(pid); return !!c?.deadUntil || !p || p.hp <= 0; },
      pushTo: (pid, x, z) => {
        const p = this.world.players.get(pid); if (!p) return;
        const b = p.boat ? this.world.boats.get(p.boat) : undefined;
        if (b) { const wp = playerWorldPos(p, this.world.boats); b.x += x - wp[0]; b.z += z - wp[2]; b.vx *= -0.3; b.vz *= -0.3; }
        else { p.x = x; p.z = z; p.vx = p.vz = 0; }
      },
      respawnHome: (pid) => { const c = this.clients.get(pid); if (c?.deadUntil) this.respawn(c); },
      giveCarried: (pid, stacks) => {
        const c = this.clients.get(pid); if (!c) return stacks;
        const over: ItemStack[] = [];
        for (const s of stacks) { const left = addTo(c.inv.bag, s); if (left > 0) over.push({ ...s, n: left }); }
        c.invDirty = true; return over;
      },
      dropSack: (x, y, z, stacks, name) => { const k = makeSack(this.nextContId++, x, y, z, stacks, this.world.tick, name); this.containers.set(k.id, k); this.lootDirty = true; },
      save: (prof) => this.opts.store.save(prof),
      event: (pid, ev) => this.prog.pushEvent(pid, ev),
      eventNear: (x, z, r, ev) => { for (const h of humans(this)) { const q = pos(h.pid); if (q && Math.hypot(q.wp[0] - x, q.wp[2] - z) <= r) this.prog.pushEvent(h.pid, ev); } },
      stashChanged: (pid) => { const c = this.clients.get(pid); if (c) c.invDirty = true; },
      log: (m) => this.log(m),
      send: (pid, m) => { const c = this.clients.get(pid); if (c) this.send(c, m); },
      profileOf: (pid) => this.clients.get(pid)?.profile ?? null,
      homeBoat: (pid) => { const c = this.clients.get(pid); const b = c ? this.world.boats.get(c.homeBoat) : undefined; return b && b.owner === pid ? b : null; },
      relaunch: (pid) => {
        const c = this.clients.get(pid); if (!c?.profile) return false;
        const sp = homeSpawn(c.profile.home); const w = this.world;
        const old = w.boats.get(c.homeBoat);
        if (old && old.owner === pid) {
          if (old.seats.some((x) => x) || [...w.players.values()].some((q) => q.boat === old.id) || Math.hypot(old.x - sp.bx, old.z - sp.bz) > 80) return false;
          this.prog.storeFuel(old, c.profile);
          const hold = this.holds.get(old.id); if (hold) for (const s of hold) if (s) addToList(c.profile.stash, s);
          this.holds.delete(old.id); this.boatAge.delete(old.id); w.removeBoat(old.id);
        }
        const type = this.prog.spawnType(c.profile);
        const b = createBoat(this.nextBoatId++, type, sp.bx, sp.bz, sp.byaw, w.time);
        b.owner = pid; w.boats.set(b.id, b); c.homeBoat = b.id;
        this.prog.fit(b, c.profile);
        this.holds.set(b.id, makeSlots(boatDef(b).hold));
        c.invDirty = true;
        return true;
      },
      refit: (pid) => {
        const c = this.clients.get(pid); const b = c ? this.world.boats.get(c.homeBoat) : undefined; if (!c?.profile || !b) return;
        const ratio = b.hull / Math.max(1, boatDef(b).hull); const fuel = b.fuel;
        this.prog.fit(b, c.profile);
        b.hull = Math.round(boatDef(b).hull * ratio); if (fuel !== undefined && b.fuel !== undefined) b.fuel = Math.min(b.fuel, fuel);
        const hold = this.holds.get(b.id); if (hold) while (hold.length < boatDef(b).hold) hold.push(null);
      },
      rng: () => this.rng(),
      stolenBy: (id) => this.pirates?.stolenBy(id) ?? 0,
      releaseStolen: (id) => { this.pirates?.stolen.delete(id); },
      boat: (id) => this.world.boats.get(id),
      boatOccupied: (id) => { const b = this.world.boats.get(id); return !!b && (b.seats.some((x) => x) || [...this.world.players.values()].some((q) => q.boat === id)); },
      takeHold: (id) => { const hold = this.holds.get(id); if (!hold) return []; const out = hold.filter((x): x is ItemStack => !!x).map((x) => ({ ...x })); hold.fill(null); return out; },
      removeBoat: (id) => { const b = this.world.boats.get(id); if (b) this.removeBoatSpill(b); },
      ledger: (e) => { try { this.opts.store.ledger?.(e); } catch { /* never break the game for the ledger */ } }, // econ5
      // econ5: raid hooks (pry bar, sail home)
      carried: (pid, id) => { const c = this.clients.get(pid); return c ? c.inv.count(id) : 0; },
      takeCarried: (pid, id, n) => { const c = this.clients.get(pid); if (!c) return 0; const k = Math.min(n, c.inv.count(id)); if (k > 0) { removeFrom(c.inv.bag, id, k); c.invDirty = true; } return k; },
      sailHome: (pid) => this.sailHome(pid),
    };
  }
}

/** Remote view of a player: no private reserve counts. */
function publicState(p: PlayerState): PlayerState {
  return roundState({ ...p, res: {}, eq: [...p.eq], mags: [0, 0, 0] });
}

// ───────────────────────── econ5: interest management (anti-ESP lite) ─────────────────────────
/** Inside this range everyone in range is sent (sounds, close fights, interpolation warm-up). */
export const SEE_ALWAYS_M = 110;
/** Past this range positions are snapped to a 0.25 m grid and velocities dropped. */
export const COARSE_M = 250;
const LOS_GRACE_TICKS = Math.round(SIM_HZ * 0.5);
/** Far remote view: coarse position, no velocity. */
function coarseState(p: PlayerState): PlayerState {
  const o = publicState(p); const q = (v: number) => Math.round(v * 4) / 4;
  o.x = q(o.x); o.z = q(o.z); o.vx = o.vy = o.vz = 0;
  return o;
}
/** Terrain-only line of sight (structures ignored: errs on the side of sending). 6 m steps. */
export function terrainLos(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  const d = Math.hypot(bx - ax, bz - az); const n = Math.max(2, Math.ceil(d / 6));
  for (let i = 1; i < n; i++) {
    const t = i / n; const x = ax + (bx - ax) * t, z = az + (bz - az) * t, y = ay + (by - ay) * t;
    if (sampleHeight(x, z) > y + 0.3) return false;
  }
  return true;
}

function attachHelper(p: PlayerState, b: BoatState): PlayerState {
  attachToBoat(p, b, 0, BOATS[b.type].deckY, 0, 0, 0, 0);
  return p;
}

/** Heading (yaw) from (x, z) with the longest run of water at least 2 m deep and no structure (debug starts). */
function openWaterHeading(x: number, z: number): number {
  let best = 0, bestD = -1;
  for (let k = 0; k < 48; k++) {
    const yaw = (k / 48) * Math.PI * 2; const dx = Math.sin(yaw), dz = Math.cos(yaw);
    let d = 4;
    for (; d < 400; d += 2) {
      // A boat's beam either side of the line.
      const ok = [-3, 0, 3].every((o) => sampleHeight(x + dx * d - dz * o, z + dz * d + dx * o) < -2);
      if (!ok) break;
    }
    const hit = raycastStructures(x, 0.6, z, dx, 0, dz, d);
    if (hit) d = Math.min(d, hit.t);
    if (d > bestD) { bestD = d; best = yaw; }
  }
  return best;
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

