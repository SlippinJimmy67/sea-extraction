/**
 * OWNER: gameplay worker. Transport-agnostic authoritative game server.
 * Runs in Node (server/src/index.ts, over `ws`) and in the browser for ?offline=1 (client/src/net/offline.ts).
 * Must not import Node-only modules.
 */
import { SimWorld } from '../../shared/sim/world';
import { SIM_DT, NET_TICK_EVERY, type InputCmd, type PlayerState } from '../../shared/sim/types';
import { createPlayer, playerWorldPos } from '../../shared/sim/player';
import { createBoat } from '../../shared/sim/boat';
import { sitInSeat } from '../../shared/sim/interact';
import { attachToBoat } from '../../shared/sim/player';
import { homeSpawn, HOME_ISLANDS } from '../../shared/sim/spawn';
import { BOATS, type BoatType, BOAT_TYPES } from '../../shared/boats';
import { ISLANDS } from '../../shared/world';
import { seaState } from '../../shared/waves';
import { localToWorld } from '../../shared/sim/math';
import {
  PROTOCOL_VERSION, INTEREST_RADIUS, MAX_PLAYERS, roundState,
  type ClientMsg, type ServerMsg, type ProfileView, type DebugJoin,
} from '../../shared/protocol';
import type { ItemStack } from '../../shared/items';

export interface Profile {
  id: string; name: string; home: string;
  stash: ItemStack[]; boats: BoatType[];
  created: number; lastSeen: number;
}
/** Persistence backend (Node: JSON files with atomic writes; browser: localStorage). */
export interface PlayerStore {
  load(id: string): Profile | null;
  save(p: Profile): void;
}
export interface Conn { send(msg: ServerMsg): void; close(): void; }
export interface ConnHandle { message(m: ClientMsg): void; close(): void; }

export interface GameServerOptions {
  store: PlayerStore;
  /** Honour DebugJoin options (offline / dev only). */
  allowDebug?: boolean;
  log?: (s: string) => void;
}

interface Client {
  conn: Conn;
  pid: number;       // 0 until welcomed
  profile: Profile | null;
  name: string;
  queue: InputCmd[];
  lastSeq: number;   // last applied seq (ack)
  lastQueued: number;
  idleTicks: number;
  homeBoat: number;
}

const STARTER_STASH: ItemStack[] = [{ id: 'pipe_pistol', n: 1 }, { id: 'ammo_pistol', n: 24 }, { id: 'bandage', n: 2 }];

export class GameServer {
  readonly world = new SimWorld();
  private clients = new Set<Client>();
  private nextPlayerId = 1;
  private nextBoatId = 1;
  private timer: ReturnType<typeof setInterval> | null = null;
  private acc = 0;
  private last = 0;
  private log: (s: string) => void;

  constructor(private opts: GameServerOptions) {
    this.log = opts.log ?? (() => {});
  }

  get playerCount(): number { let n = 0; for (const c of this.clients) if (c.pid) n++; return n; }

  connect(conn: Conn): ConnHandle {
    const c: Client = { conn, pid: 0, profile: null, name: '', queue: [], lastSeq: 0, lastQueued: 0, idleTicks: 0, homeBoat: 0 };
    this.clients.add(c);
    return {
      message: (m) => this.onMessage(c, m),
      close: () => this.onClose(c),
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
    while (this.acc >= SIM_DT && steps < 12) { this.step(); this.acc -= SIM_DT; steps++; }
    if (this.acc > 0.25) this.acc = 0; // too far behind: drop time rather than spiral
  }

  /** One fixed sim tick. */
  step(): void {
    const w = this.world;
    for (const c of this.clients) {
      if (!c.pid) continue;
      const p = w.players.get(c.pid); if (!p) continue;
      if (c.queue.length > 24) c.queue.splice(0, c.queue.length - 3);
      const n = c.queue.length > 3 ? 2 : c.queue.length > 0 ? 1 : 0;
      for (let i = 0; i < n; i++) {
        const cmd = c.queue.shift()!;
        w.applyCmd(p, cmd);
        c.lastSeq = cmd.seq;
      }
      if (n === 0) {
        c.idleTicks++;
        if (c.idleTicks > 15 && p.mode === 'seat' && p.seat === 0) {
          const b = w.boats.get(p.boat); if (b) { b.inThrottle = 0; b.inSteer = 0; }
        }
      } else c.idleTicks = 0;
    }
    w.stepBoats();
    if (w.tick % NET_TICK_EVERY === 0) this.broadcastSnapshots();
  }

  private send(c: Client, m: ServerMsg): void { try { c.conn.send(m); } catch { /* ignore */ } }

  private onMessage(c: Client, m: ClientMsg): void {
    switch (m.t) {
      case 'hello': return this.onHello(c, m.v, m.name, m.token, m.debug);
      case 'input': {
        if (!c.pid || !Array.isArray(m.cmds)) return;
        for (const cmd of m.cmds.slice(0, 64)) {
          if (!cmd || typeof cmd.seq !== 'number' || cmd.seq <= c.lastQueued) continue;
          c.lastQueued = cmd.seq;
          c.queue.push({ seq: cmd.seq, mx: +cmd.mx || 0, mz: +cmd.mz || 0, yaw: +cmd.yaw || 0, pitch: +cmd.pitch || 0, btn: (cmd.btn | 0) & 0xff, tick: typeof cmd.tick === 'number' ? cmd.tick | 0 : undefined });
        }
        return;
      }
      case 'ping': return this.send(c, { t: 'pong', c: m.c, tick: this.world.tick });
    }
  }

  private onHello(c: Client, v: number, rawName: string, rawToken: string, debug?: DebugJoin): void {
    if (c.pid) return;
    if (v !== PROTOCOL_VERSION) { this.send(c, { t: 'reject', reason: `Version mismatch (server ${PROTOCOL_VERSION}, client ${v})` }); c.conn.close(); return; }
    if (this.playerCount >= MAX_PLAYERS) { this.send(c, { t: 'reject', reason: 'Server full' }); c.conn.close(); return; }
    const token = String(rawToken ?? '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40);
    if (token.length < 8) { this.send(c, { t: 'reject', reason: 'Bad player token' }); c.conn.close(); return; }
    for (const o of this.clients) if (o.profile?.id === token) { this.send(c, { t: 'reject', reason: 'Already connected' }); c.conn.close(); return; }
    const name = String(rawName ?? '').replace(/[^\w .\-']/g, '').trim().slice(0, 20) || 'Sailor';

    // Profile + homestead
    let profile = this.opts.store.load(token);
    const used = new Set([...this.clients].filter((o) => o.profile).map((o) => o.profile!.home));
    if (!profile) profile = { id: token, name, home: '', stash: STARTER_STASH.map((s) => ({ ...s })), boats: ['raft'], created: Date.now(), lastSeen: Date.now() };
    profile.name = name;
    if (!profile.home || used.has(profile.home) || !HOME_ISLANDS.some((h) => h.id === profile!.home)) {
      const free = HOME_ISLANDS.find((h) => !used.has(h.id)) ?? HOME_ISLANDS[0];
      profile.home = free.id;
    }
    profile.lastSeen = Date.now();
    this.opts.store.save(profile);

    const pid = this.nextPlayerId++;
    c.pid = pid; c.profile = profile; c.name = name;
    const sp = homeSpawn(profile.home);
    const p = createPlayer(pid, sp.px, sp.pz, sp.pface);
    this.world.players.set(pid, p);

    const dbg = this.opts.allowDebug ? debug : undefined;
    const btype: BoatType = dbg?.boat && BOAT_TYPES.includes(dbg.boat) ? dbg.boat : 'raft';
    let bx = sp.bx, bz = sp.bz, byaw = sp.byaw;
    if (dbg?.near && ISLANDS.some((i) => i.id === dbg.near)) {
      const ns = homeSpawn(dbg.near); const a = sp.byaw + (pid % 4) * 1.3;
      bx = ns.bx + Math.sin(ns.byaw) * 30 + Math.cos(a) * 12; bz = ns.bz + Math.cos(ns.byaw) * 30 + Math.sin(a) * 12; byaw = a;
    }
    const boat = createBoat(this.nextBoatId++, btype, bx, bz, byaw, this.world.time);
    boat.owner = pid;
    this.world.boats.set(boat.id, boat);
    c.homeBoat = boat.id;
    if (dbg?.start === 'helm') sitInSeat(attachHelper(p, boat), boat, 0);
    else if (dbg?.start === 'deck') { attachToBoat(p, boat, 0, BOATS[btype].deckY, 0, 0, 0, 0); }
    else if (dbg?.start === 'water') {
      const def = BOATS[btype]; const wp = localToWorld(boat, def.beam / 2 + 1.6, 0, -def.length * 0.15);
      p.x = wp[0]; p.z = wp[2]; p.y = boat.y - 1.2; p.mode = 'swim'; p.face = p.yaw = boat.yaw - Math.PI / 2; // facing the hull
    }

    const view: ProfileView = { id: profile.id, name, home: profile.home, stash: profile.stash, boats: profile.boats };
    this.send(c, { t: 'welcome', v: PROTOCOL_VERSION, id: pid, tick: this.world.tick, home: profile.home, seaState, profile: view });
    this.broadcastRoster();
    this.log(`join #${pid} ${name} (${token.slice(0, 8)}) home=${profile.home}`);
  }

  private onClose(c: Client): void {
    if (!this.clients.has(c)) return;
    this.clients.delete(c);
    if (!c.pid) return;
    const w = this.world;
    w.removePlayer(c.pid);
    const b = w.boats.get(c.homeBoat);
    if (b && b.seats.every((s) => s === 0) && ![...w.players.values()].some((p) => p.boat === b.id)) w.removeBoat(b.id);
    else if (b) b.owner = 0;
    if (c.profile) { c.profile.lastSeen = Date.now(); this.opts.store.save(c.profile); }
    this.broadcastRoster();
    this.log(`leave #${c.pid} ${c.name}`);
  }

  private broadcastRoster(): void {
    const players = [...this.clients].filter((c) => c.pid).map((c) => ({ id: c.pid, name: c.name }));
    for (const c of this.clients) if (c.pid) this.send(c, { t: 'roster', players });
  }

  private broadcastSnapshots(): void {
    const w = this.world;
    const wpos = new Map<number, [number, number, number]>();
    for (const p of w.players.values()) wpos.set(p.id, playerWorldPos(p, w.boats));
    const r2 = INTEREST_RADIUS * INTEREST_RADIUS;
    for (const c of this.clients) {
      if (!c.pid) continue;
      const me = w.players.get(c.pid); if (!me) continue;
      const mp = wpos.get(me.id)!;
      const players: PlayerState[] = [];
      for (const p of w.players.values()) {
        if (p.id === me.id) continue;
        const q = wpos.get(p.id)!; const dx = q[0] - mp[0], dz = q[2] - mp[2];
        if (dx * dx + dz * dz <= r2) players.push(roundState(p));
      }
      const boats = [];
      for (const b of w.boats.values()) {
        const dx = b.x - mp[0], dz = b.z - mp[2];
        if (b.id === me.boat || b.owner === me.id) boats.push({ ...b, seats: [...b.seats] });
        else if (dx * dx + dz * dz <= r2) boats.push(roundState({ ...b, seats: [...b.seats] }));
      }
      this.send(c, { t: 'snap', tick: w.tick, ack: c.lastSeq, you: { ...me }, players, boats });
    }
  }
}

function attachHelper(p: PlayerState, b: import('../../shared/sim/types').BoatState): PlayerState {
  attachToBoat(p, b, 0, BOATS[b.type].deckY, 0, 0, 0, 0);
  return p;
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
