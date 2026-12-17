/**
 * OWNER: bots worker (round 3). PirateDirector: owns every pirate on the server.
 *
 *  - Garrisons: BOT_SPAWNS clustered per POI area (single-link 55 m), tier-scaled (cays: pairs of light deckhands;
 *    tier 2 adds deckhand buddies; Fort / Rig add gunner pairs and a captain; Hollow doubles up), within a global
 *    bot budget. A garrison only thinks while a player is within `wakeRadius` (sleeping bots send no commands).
 *    Its NavGrid (shared/ai/nav.ts) is built the first time it wakes. A cleared garrison respawns `respawnS` later,
 *    once nobody is within `respawnClear`.
 *  - Patrol boats (patrol.ts) on sea lanes.
 *  - Senses: gunshots / swings heard within radius, nearby impacts, damage; callouts as `shout` events.
 *  - Deaths: tier-based extras into the bag before the server drops the body sack; no individual respawn.
 *  - Pirates never damage pirates (friendly-fire filter).
 */
import { SIM_HZ, type PlayerState } from '../../../shared/sim/types';
import { playerWorldPos, groundHeight, PLAYER } from '../../../shared/sim/player';
import { playerHitbox } from '../../../shared/sim/hitscan';
import { bodyBlocked } from '../../../shared/sim/staticWorld';
import { BOT_SPAWNS, POIS, type BotRole, type BotSpawn } from '../../../shared/pois';
import { navGrid, type CoverPoint, type NavGrid } from '../../../shared/ai/nav';
import type { Vec3 } from '../../../shared/sim/math';
import type { GameEvent } from '../../../shared/protocol';
import { ITEMS } from '../../../shared/items';
import { rollLoot, mulberry } from '../loot';
import { addTo } from '../inventory';
import type { GameServer } from '../game';
import { DEFAULT_PIRATES, HEAR_SHOT, HEAR_SWING, ROLES, kitFor, type PirateOptions } from './config';
import { PirateBase, SHOUT_LINES, type Host, type Human, type ShoutKind } from './pirate';
import { LandPirate, type Squad } from './land';
import { PatrolBoat, LANES } from './patrol';

interface SpawnPlan { role: BotRole; x: number; y: number; z: number; face: number; patrol: Vec3[] | null; leaderIdx: number; }

const HIST = 32;

export class Garrison implements Squad {
  readonly members: LandPirate[] = [];
  awake = false;
  clearedAt = 0;
  spawned = false;
  /** events6: a world-event crew (barge): never respawns, removed by the event director. */
  event = false;
  private _nav: NavGrid | null = null;
  private lastShout = -1e9;
  constructor(readonly director: PirateDirector, readonly id: string, readonly poiId: string, readonly tier: number,
    readonly plan: SpawnPlan[], readonly cx: number, readonly cz: number, readonly bounds: [number, number, number, number]) {}

  get nav(): NavGrid {
    if (!this._nav) this._nav = navGrid(this.id, ...this.bounds);
    return this._nav;
  }
  get alive(): number { let n = 0; for (const m of this.members) if (m.alive) n++; return n; }

  alert(from: LandPirate, target: number, at: Vec3): void {
    let captain: LandPirate | null = null;
    for (const m of this.members) {
      if (m === from || !m.alive) continue;
      if (Math.hypot(m.pos[0] - from.pos[0], m.pos[2] - from.pos[2]) > 70) continue;
      if (m.role === 'captain') captain = m;
      if (!m.target) { m.alerted = true; m.heardAt = [at[0], at[1], at[2]]; m.heardTick = this.director.tick; m.aware.set(target, Math.max(m.aware.get(target) ?? 0, 0.6)); }
    }
    // The captain (or a spotting captain) sends one mate wide.
    const cap = from.role === 'captain' ? from : captain;
    if (cap) {
      let best: LandPirate | null = null; let bd = Infinity;
      for (const m of this.members) {
        if (!m.alive || m === cap || m.role === 'marksman') continue;
        const d = Math.hypot(m.pos[0] - at[0], m.pos[2] - at[2]); if (d < bd) { bd = d; best = m; }
      }
      if (best) { best.target = target; best.alerted = true; best.flank(at[0], at[2]); cap.say('flank', 10); }
    }
  }
  coverTaken(c: CoverPoint, by: LandPirate): boolean {
    for (const m of this.members) if (m !== by && m.alive && m.cover && Math.hypot(m.cover.x - c.x, m.cover.z - c.z) < 1.6) return true;
    return false;
  }
  canShout(): boolean { const t = this.director.tick; if (t - this.lastShout < SIM_HZ * 1.5) return false; this.lastShout = t; return true; }
}

export class PirateDirector implements Host {
  readonly opts: PirateOptions;
  readonly garrisons: Garrison[] = [];
  readonly bots = new Map<number, PirateBase>();
  readonly patrols: PatrolBoat[] = [];
  /** Pirate boats taken by players: boat id → { pid, type }. Progression hook (see report). */
  readonly stolen = new Map<number, { pid: number; type: string }>();
  private garrisonOf = new Map<number, Garrison>();
  private humanList: Human[] = [];
  private humanMap = new Map<number, Human>();
  private hist = new Map<number, { buf: Float32Array; n: number }>();
  private rand: () => number;
  private heardTick = new Map<number, number>();
  /** Per-tick brain cost (ms, exponential average) for perf reports. */
  costMs = 0;
  /** events6: world-event crews (barge guards) and a zone patrol boats keep out of (squall). */
  readonly eventGarrisons: Garrison[] = [];
  hazard: ((x: number, z: number) => boolean) | null = null;

  constructor(readonly server: GameServer, opts: Partial<PirateOptions> = {}) {
    this.opts = { ...DEFAULT_PIRATES, ...opts };
    this.rand = mulberry(this.opts.seed);
    this.buildGarrisons();
    for (const g of this.garrisons) this.spawnGarrison(g);
    for (let i = 0; i < Math.min(this.opts.patrols, LANES.length); i++) this.patrols.push(new PatrolBoat(this, i));
  }

  get tick(): number { return this.server.tick; }
  rng(): number { return this.rand(); }
  humans(): readonly Human[] { return this.humanList; }
  human(pid: number): Human | undefined { return this.humanMap.get(pid); }
  /** play7: the live bots as an array rebuilt once per tick (was a generator per call: garbage on every trigger check). */
  allPirates(): Iterable<PirateBase> {
    if (this.aliveTick !== this.tick) { this.aliveTick = this.tick; this.aliveList.length = 0; for (const b of this.bots.values()) if (b.alive) this.aliveList.push(b); }
    return this.aliveList;
  }
  private aliveList: PirateBase[] = []; private aliveTick = -1;
  landBots(): LandPirate[] { return [...this.bots.values()].filter((b): b is LandPirate => b instanceof LandPirate); }

  delayedChest(pid: number, ticksAgo: number, out: Vec3): boolean {
    const h = this.hist.get(pid); if (!h || h.n === 0) return false;
    const k = Math.min(ticksAgo, Math.min(h.n, HIST) - 1);
    const i = ((h.n - 1 - k) % HIST + HIST) % HIST;
    out[0] = h.buf[i * 3]; out[1] = h.buf[i * 3 + 1]; out[2] = h.buf[i * 3 + 2];
    return true;
  }

  // ───────────────────────── garrisons ─────────────────────────
  private buildGarrisons(): void {
    const byPoi = new Map<string, BotSpawn[]>();
    for (const s of BOT_SPAWNS) { let a = byPoi.get(s.poiId); if (!a) byPoi.set(s.poiId, (a = [])); a.push(s); }
    for (const [poiId, spawns] of byPoi) {
      const poi = POIS.find((p) => p.id === poiId); const tier = poi?.tier ?? 1;
      // Single-link clusters (spawn + patrol points within 55 m).
      const groups: BotSpawn[][] = [];
      for (const s of spawns) {
        const near = groups.filter((g) => g.some((o) => Math.hypot(o.x - s.x, o.z - s.z) < 55));
        const merged = near.flat(); merged.push(s);
        for (const g of near) groups.splice(groups.indexOf(g), 1);
        groups.push(merged);
      }
      groups.forEach((g, gi) => {
        const plan: SpawnPlan[] = [];
        for (const s of g) {
          let role: BotRole = s.role;
          if (role === 'captain' && tier < 3) role = 'gunner'; // captains at Fort and Rig only
          const patrol = s.patrol && s.patrol.length > 1 ? s.patrol.map(([x, z]) => [x, s.y, z] as Vec3) : null;
          const face = patrol ? Math.atan2(patrol[1][0] - s.x, patrol[1][2] - s.z) : Math.atan2((poi?.x ?? s.x) - s.x, (poi?.z ?? s.z) - s.z) + Math.PI;
          const lead = plan.length;
          plan.push({ role, x: s.x, y: s.y, z: s.z, face, patrol, leaderIdx: -1 });
          // Tier scaling: deckhands patrol in pairs; Fort / Rig gunners and Hollow posts come doubled.
          const extra = (role === 'deckhand' ? 1 : 0) + (role === 'gunner' && tier >= 3 ? 1 : 0);
          for (let k = 0; k < extra; k++) {
            const o = this.freeSpot(s.x, s.y, s.z, 1.6 + k);
            if (o) plan.push({ role, x: o[0], y: o[1], z: o[2], face, patrol: role === 'deckhand' ? patrol : null, leaderIdx: role === 'deckhand' ? lead : -1 });
          }
        }
        let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
        for (const s of plan) for (const q of [[s.x, s.z], ...(s.patrol ?? []).map((v) => [v[0], v[2]])]) { x0 = Math.min(x0, q[0]); z0 = Math.min(z0, q[1]); x1 = Math.max(x1, q[0]); z1 = Math.max(z1, q[1]); }
        const m = 32;
        const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
        this.garrisons.push(new Garrison(this, `${poiId}#${gi}`, poiId, tier, plan, cx, cz, [x0 - m, z0 - m, x1 + m, z1 + m]));
      });
    }
    this.garrisons.sort((a, b) => a.tier - b.tier);
  }

  /** A clear standing spot about r m from (x, y, z) on the same floor. */
  private freeSpot(x: number, y: number, z: number, r: number): Vec3 | null {
    for (let k = 0; k < 12; k++) {
      const a = k * 0.5236 + 0.3; const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      const gy = groundHeight(px, pz, y + 0.3);
      if (Math.abs(gy - y) > 0.4 || gy < -0.2) continue;
      if (bodyBlocked(px, pz, 0.4, gy, gy + PLAYER.height, PLAYER.stepUp)) continue;
      return [px, gy, pz];
    }
    return null;
  }

  private landCount(): number { let n = 0; for (const b of this.bots.values()) if (b instanceof LandPirate) n++; return n; }

  private spawnGarrison(g: Garrison): void {
    g.members.length = 0; g.clearedAt = 0; g.spawned = true;
    const made: LandPirate[] = [];
    for (const s of g.plan) {
      if (this.landCount() >= this.opts.budget) break;
      const kit = kitFor(s.role, g.tier, this.rng());
      const leader = s.leaderIdx >= 0 ? made[s.leaderIdx] ?? null : null;
      let bot: LandPirate | null = null;
      const pid = this.server.addNpc(ROLES[s.role].name, s.x, s.z, s.face, (pp) => (g.awake && bot ? bot.command(pp) : null), kit, { role: s.role, noRespawn: true });
      bot = new LandPirate(pid, s.role, this, g, [s.x, s.y, s.z], s.face, s.patrol, leader);
      const p = this.server.world.players.get(pid)!;
      p.y = groundHeight(s.x, s.z, s.y + 0.3);
      bot.sync(p);
      bot.slot = p.eq[0] ? 0 : p.eq[1] ? 1 : 2; p.slot = bot.slot;
      made.push(bot);
      g.members.push(bot);
      this.bots.set(pid, bot); this.garrisonOf.set(pid, g);
    }
  }

  // ───────────────────────── per tick ─────────────────────────
  /** A* milliseconds spent this tick (land brains share PATH_MS_PER_TICK; the first search always runs). */
  private pathMs = 0;
  pathSlot(): boolean { return this.pathMs < PATH_MS_PER_TICK; }
  pathSpent(ms: number): void { this.pathMs += ms; }

  step(): void {
    const t0 = now();
    this.pathMs = 0;
    this.refreshHumans();
    if (this.tick % 30 === 0) this.manage();
    for (const pb of this.patrols) pb.step();
    this.costMs += (now() - t0 - this.costMs) * 0.05;
  }

  private refreshHumans(): void {
    const w = this.server.world;
    this.humanList.length = 0; this.humanMap.clear();
    for (const p of w.players.values()) {
      if (this.server.isNpc(p.id) || p.hp <= 0) continue;
      const wp = playerWorldPos(p, w.boats);
      const box = playerHitbox(p, w.boats);
      let h = this.hist.get(p.id); if (!h) this.hist.set(p.id, (h = { buf: new Float32Array(HIST * 3), n: 0 }));
      const i = h.n % HIST;
      h.buf[i * 3] = (box.ax + box.bx) / 2; h.buf[i * 3 + 1] = (box.ay + box.by) / 2 + 0.1; h.buf[i * 3 + 2] = (box.az + box.bz) / 2;
      h.n++;
      let vx = 0, vz = 0;
      if (h.n > 6) { const j = (h.n - 7) % HIST; vx = (h.buf[i * 3] - h.buf[j * 3]) * 10; vz = (h.buf[i * 3 + 2] - h.buf[j * 3 + 2]) * 10; }
      const hu: Human = { pid: p.id, p, x: wp[0], y: wp[1], z: wp[2], vx, vz, speed: Math.hypot(vx, vz), box, boat: p.boat };
      this.humanList.push(hu); this.humanMap.set(p.id, hu);
    }
    for (const pid of this.hist.keys()) if (!w.players.has(pid)) this.hist.delete(pid);
  }

  /** Twice a second: wake / sleep garrisons, respawn cleared ones. */
  private manage(): void {
    const R = this.opts.wakeRadius;
    for (const g of [...this.garrisons, ...this.eventGarrisons]) { // events6: + event crews
      let nearest = Infinity;
      for (const h of this.humanList) nearest = Math.min(nearest, Math.hypot(h.x - g.cx, h.z - g.cz));
      // Dead players still count for "someone is near" (no respawn under a corpse-run).
      for (const p of this.server.world.players.values()) if (!this.server.isNpc(p.id)) { const q = playerWorldPos(p, this.server.world.boats); nearest = Math.min(nearest, Math.hypot(q[0] - g.cx, q[2] - g.cz)); }
      const wasAwake = g.awake;
      g.awake = g.alive > 0 && (g.awake ? nearest < R + 60 : nearest < R);
      if (g.awake && !wasAwake) void g.nav; // build the grid on first wake
      if (g.spawned && g.alive === 0 && !g.event) { // events6: event crews never respawn
        if (!g.clearedAt) g.clearedAt = this.tick;
        else if (this.tick - g.clearedAt > this.opts.respawnS * SIM_HZ && nearest > this.opts.respawnClear) {
          for (const m of g.members) this.bots.delete(m.pid);
          this.spawnGarrison(g);
        }
      }
    }
  }

  // ───────────────────────── server hooks ─────────────────────────
  /** Every combat event (shots, swings): hearing + near misses. */
  onEvent(ev: GameEvent, x: number, z: number): void {
    if (ev.e !== 'shot' && ev.e !== 'swing') return;
    const shooter = ev.id;
    if (this.server.isNpc(shooter)) return;
    const sp = this.server.world.players.get(shooter); if (!sp) return;
    const once = this.heardTick.get(shooter) !== this.tick; this.heardTick.set(shooter, this.tick);
    const R = ev.e === 'shot' ? HEAR_SHOT : HEAR_SWING;
    const y = playerWorldPos(sp, this.server.world.boats)[1];
    for (const b of this.bots.values()) {
      if (!b.alive || !b.p) continue;
      const g = this.garrisonOf.get(b.pid); if (g && !g.awake) continue;
      const d = Math.hypot(b.pos[0] - x, b.pos[2] - z);
      let close = false;
      if (ev.e === 'shot') { const hx = ev.h[0] - b.pos[0], hz = ev.h[2] - b.pos[2]; close = Math.hypot(hx, hz) < 4 && Math.abs(ev.h[1] - b.pos[1] - 1) < 3; }
      if (close || (once && d < R)) b.hear(x, y, z, shooter, close);
    }
  }
  onDamage(victim: number, by: number, from: Vec3): void {
    const b = this.bots.get(victim); if (b && !this.server.isNpc(by)) b.damaged(by, from);
  }
  /** Pirates don't hurt pirates. */
  friendly(victim: number, by: number): boolean { return victim !== by && this.bots.has(victim) && this.bots.has(by); }
  /** A pirate died (before the server bags its gear): add tier extras to its bag. */
  onKilled(pid: number): void {
    const b = this.bots.get(pid); if (!b) return;
    const inv = this.server.clientInventory(pid); if (!inv) return;
    const g = this.garrisonOf.get(pid);
    const tier = g?.tier ?? 2;
    const extra = rollLoot(tier, 'crate_wood', () => this.rng()).filter((s) => ITEMS[s.id].category !== 'weapon');
    const n = tier >= 3 ? 2 : 1;
    for (const s of extra.slice(0, n)) addTo(inv.bag, s);
    addTo(inv.bag, { id: 'scrap', n: 1 + Math.floor(this.rng() * (2 + tier * 2)) });
    if (b.role === 'captain') addTo(inv.bag, { id: tier >= 3 ? 'optics' : 'brass', n: 1 });
  }
  /** NPC respawn hook: pirates are removed (the garrison respawns as a whole). */
  onNpcRemoved(pid: number): void { this.bots.delete(pid); }

  shout(bot: PirateBase, kind: ShoutKind): void {
    const g = this.garrisonOf.get(bot.pid);
    if (g && !g.canShout() && kind !== 'hail') return;
    const lines = SHOUT_LINES[kind];
    const text = lines[Math.floor(this.rng() * lines.length)];
    this.server.emitEvent({ e: 'shout', id: bot.pid, k: kind, t: text }, bot.pos[0], bot.pos[2]);
  }

  /** Debug: a patrol boat appears `dist` m off player pid's bow, already hunting them. */
  debugPatrol(pid: number, dist: number): void {
    const p = this.server.world.players.get(pid); if (!p) return;
    const pb = new PatrolBoat(this, this.patrols.length % LANES.length, { pid, dist });
    this.patrols.push(pb);
  }

  // ───────────────────────── events6: world-event crews ─────────────────────────
  /** Spawn a pirate crew for a world event (barge): a garrison of its own that never respawns. Ignores the budget. */
  spawnEventGarrison(key: string, tier: number, plan: { role: BotRole; x: number; y: number; z: number; face: number }[], bounds: [number, number, number, number]): Garrison {
    const g = new Garrison(this, key, key, tier, plan.map((s) => ({ ...s, patrol: null, leaderIdx: -1 })), (bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2, bounds);
    g.event = true;
    const budget = this.opts.budget; this.opts.budget = Infinity;
    try { this.spawnGarrison(g); } finally { this.opts.budget = budget; }
    this.eventGarrisons.push(g);
    return g;
  }
  /** Remove an event crew (the barge sank / the event ended): the living members vanish with it. */
  endEventGarrison(g: Garrison): void {
    const i = this.eventGarrisons.indexOf(g); if (i >= 0) this.eventGarrisons.splice(i, 1);
    for (const m of g.members) { this.garrisonOf.delete(m.pid); if (this.server.world.players.has(m.pid) && this.server.isNpc(m.pid)) this.server.removeNpc(m.pid); this.bots.delete(m.pid); }
    g.members.length = 0;
  }

  /** Is boat `id` a pirate boat this player took (progression hook: add its type when extracted)? */
  stolenBy(id: number): number { return this.stolen.get(id)?.pid ?? 0; }
  registerBot(b: PirateBase): void { this.bots.set(b.pid, b); }
  get landAlive(): number { let n = 0; for (const b of this.bots.values()) if (b instanceof LandPirate && b.alive) n++; return n; }
  /** Build every garrison's nav grid now (dedicated server boot) instead of on the tick a player first wanders in. */
  prewarmNav(): number { const t0 = now(); for (const g of this.garrisons) void g.nav; return now() - t0; }
  awakeBots(): number { let n = 0; for (const g of this.garrisons) if (g.awake) n += g.alive; return n; }
}

/** Per-tick A* budget across all land pirates, in deterministic work units (node expansions + 50 per search) so
 *  pathing behaves identically on any machine (a wall-clock budget starved bots on slow CI runners). */
const PATH_MS_PER_TICK = 12000;
function now(): number { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }
export type { PlayerState };
