/**
 * OWNER: gameplay worker. Server-authoritative shooting:
 *  - LagHistory: per-tick world hitboxes of every player + boat poses (~0.67 s ring buffer).
 *  - Lag compensation: a shot is traced against the world as the shooter saw it (their interpolation time `vt`),
 *    interpolated between history ticks. The rewind is capped per player by their *measured* round trip
 *    (`rewindCap`: half the RTT + interpolation delay + jitter margin, never more than MAX_REWIND_S), so a faked
 *    `vt` or an inflated ping can't shoot people who already reached cover. Terrain / scatter / water are static (wave time is
 *    the rewound time too).
 *  - Hitscan pellets with secret-salted spread (a fresh crypto-random salt per shot, never sent to clients, so the
 *    next shot's offset can't be computed client-side), falloff, headshots, armor,
 *    hull damage; harpoon bolts as slow projectiles with gravity; machete as a short multi-ray sweep.
 */
import { SIM_DT, SIM_HZ, type BoatState, type InputCmd, type PlayerState } from '../../shared/sim/types';
import { falloffMul, itemDef, weaponOf, type WeaponStats } from '../../shared/items';
import { aimRay, spreadDir, type FireEvent } from '../../shared/sim/weapons';
import { traceRay, playerHitbox, lerpHitbox, type Hitbox, type TraceHit, type TraceTarget } from '../../shared/sim/hitscan';
import { playerWorldPos } from '../../shared/sim/player';
import { lerp, lerpAngle, type Vec3 } from '../../shared/sim/math';
import type { SimWorld } from '../../shared/sim/world';
import { r3, type GameEvent } from '../../shared/protocol';

export const HISTORY_TICKS = 40;
/** Hard ceiling on lag-compensation rewind (s), whatever the measured ping. */
export const MAX_REWIND_S = 0.25;
/** Client interpolation delay (s) the rewind has to cover (client/src/net/netClient.ts INTERP_DELAY). */
export const REWIND_INTERP_S = 0.1;
/** Margin for input buffering / network jitter (s). */
export const REWIND_JITTER_S = 0.05;
/** Rewind cap (s) before a player's round trip has been measured. */
export const REWIND_UNMEASURED_S = 0.15;
/** Max rewind in ticks (ceiling). */
export const MAX_REWIND = Math.round(MAX_REWIND_S * SIM_HZ);

/** Allowed rewind (s) for a measured round trip `rtt` (s; NaN / <0 = not measured yet) and its jitter (s). */
export function rewindCap(rtt: number, jitter = 0): number {
  if (!(rtt >= 0)) return REWIND_UNMEASURED_S;
  return Math.min(MAX_REWIND_S, rtt / 2 + REWIND_INTERP_S + Math.max(REWIND_JITTER_S, 2 * jitter));
}

/** Secret per-shot spread salt (crypto random; tests may inject a deterministic source). */
export type SaltSource = () => number;
export const cryptoSalt: SaltSource = () => {
  const c = (globalThis as { crypto?: { getRandomValues(a: Uint32Array): Uint32Array } }).crypto;
  if (c?.getRandomValues) { const a = new Uint32Array(1); c.getRandomValues(a); return (a[0] | 1) >>> 0; }
  return ((Math.random() * 0xfffffffe) | 1) >>> 0;
};

interface Frame { tick: number; boxes: Map<number, Hitbox>; boats: BoatState[]; }

export class LagHistory {
  private frames: Frame[] = [];

  /** play7: recycled frames (hitbox objects, boat copies and maps reused: no per-tick garbage). */
  private spare: (Frame & { pool: Hitbox[] })[] = [];
  record(w: SimWorld): void {
    const f = (this.spare.pop() ?? { tick: 0, boxes: new Map<number, Hitbox>(), boats: [], pool: [] }) as Frame & { pool: Hitbox[] };
    f.tick = w.tick; f.boxes.clear();
    let k = 0;
    for (const p of w.players.values()) if (p.hp > 0) { const hb = f.pool[k] ?? (f.pool[k] = playerHitbox(p, w.boats)); k++; f.boxes.set(p.id, playerHitbox(p, w.boats, hb)); }
    let n = 0;
    for (const b of w.boats.values()) { const c = f.boats[n]; if (c) Object.assign(c, b); else f.boats[n] = { ...b, seats: b.seats }; n++; }
    f.boats.length = n;
    this.frames.push(f);
    if (this.frames.length > HISTORY_TICKS) this.spare.push(this.frames.shift() as Frame & { pool: Hitbox[] });
  }

  clear(): void { this.frames = []; }

  /** World as of (fractional) tick vt. Falls back to the newest frame. */
  at(vt: number): { players: TraceTarget[]; boats: BoatState[]; tick: number } {
    const f = this.frames; const n = f.length;
    if (!n) return { players: [], boats: [], tick: vt };
    let i = n - 1;
    while (i > 0 && f[i - 1].tick > vt) i--;
    const b = f[i]; const a = i > 0 ? f[i - 1] : b;
    const t = a === b ? 1 : Math.max(0, Math.min(1, (vt - a.tick) / (b.tick - a.tick)));
    const players: TraceTarget[] = [];
    for (const [id, hb] of b.boxes) { const ha = a.boxes.get(id); players.push({ id, box: ha ? lerpHitbox(ha, hb, t) : hb }); }
    const boats: BoatState[] = [];
    for (const bb of b.boats) {
      const ba = a.boats.find((x) => x.id === bb.id);
      boats.push(ba ? { ...bb, x: lerp(ba.x, bb.x, t), y: lerp(ba.y, bb.y, t), z: lerp(ba.z, bb.z, t), yaw: lerpAngle(ba.yaw, bb.yaw, t), pitch: lerp(ba.pitch, bb.pitch, t), roll: lerp(ba.roll, bb.roll, t) } : bb);
    }
    return { players, boats, tick: lerp(a.tick, b.tick, t) };
  }
  get newestTick(): number { return this.frames.length ? this.frames[this.frames.length - 1].tick : 0; }
}

export interface CombatSink {
  damagePlayer(victim: number, dmg: number, by: number, head: boolean, from: Vec3, weapon: string): void;
  damageBoat(boat: number, dmg: number, by: number): void;
  emit(ev: GameEvent, x: number, z: number): void;
}

interface Projectile { pid: number; owner: number; weapon: string; x: number; y: number; z: number; vx: number; vy: number; vz: number; travelled: number; }

const O: Vec3 = [0, 0, 0], D: Vec3 = [0, 0, 0], PD: Vec3 = [0, 0, 0];

export class Combat {
  readonly history = new LagHistory();
  private projs: Projectile[] = [];
  private nextPid = 1;
  /** Last trace results (tests / debugging). */
  lastHits: TraceHit[] = [];
  lastRewindTick = 0;

  /** Per-player rewind cap in ticks (from their measured RTT); players without an entry get the unmeasured cap. */
  readonly rewindTicks = new Map<number, number>();
  /** Last salt used (tests). */
  lastSalt = 0;

  constructor(private w: SimWorld, private sink: CombatSink, private salt: SaltSource = cryptoSalt) {}

  /** Set a player's rewind cap from their measured round trip (s) and jitter (s). */
  setRtt(pid: number, rtt: number, jitter = 0): void { this.rewindTicks.set(pid, rewindCap(rtt, jitter) * SIM_HZ); }

  /** Clamp a client's view tick into the rewind window allowed for that player. */
  viewTick(cmd: InputCmd, pid = 0): number {
    const now = this.w.tick;
    const vt = typeof cmd.vt === 'number' && Number.isFinite(cmd.vt) ? cmd.vt : now;
    const cap = Math.min(MAX_REWIND, this.rewindTicks.get(pid) ?? REWIND_UNMEASURED_S * SIM_HZ);
    return Math.max(now - cap, Math.min(now, vt));
  }

  /** Handle a fire event from the sim (called during the shooter's command, before boats step). */
  fire(p: PlayerState, cmd: InputCmd, ev: FireEvent): void {
    const w = weaponOf(ev.weapon); if (!w) return;
    const pos = playerWorldPos(p, this.w.boats);
    if (ev.kind === 'dry' || ev.kind === 'misfire') { this.sink.emit({ e: ev.kind, id: p.id, w: ev.weapon }, pos[0], pos[2]); return; }
    aimRay(p, this.w.boats, O, D);
    const vt = this.viewTick(cmd, p.id);
    const salt = this.lastSalt = this.salt();
    this.lastRewindTick = vt;
    const past = this.history.at(vt);
    const world = { players: past.players, boats: past.boats, waveT: past.tick * SIM_DT };
    this.lastHits = [];
    if (ev.kind === 'swing') { this.swing(p, w, ev, world, pos); return; }
    if (w.projSpeed > 0) {
      spreadDir(p, w, ev.shot, 0, D, PD, salt);
      // Spawn at the shoulder point a little ahead, with the rewound world for its first segment.
      const pid = this.nextPid++;
      const pr: Projectile = { pid, owner: p.id, weapon: ev.weapon, x: O[0], y: O[1], z: O[2], vx: PD[0] * w.projSpeed, vy: PD[1] * w.projSpeed, vz: PD[2] * w.projSpeed, travelled: 0 };
      this.projs.push(pr);
      this.sink.emit({ e: 'proj', pid, id: p.id, w: ev.weapon, o: r3(pr.x, pr.y, pr.z), v: r3(pr.vx, pr.vy, pr.vz) }, pos[0], pos[2]);
      return;
    }
    for (let k = 0; k < w.pellets; k++) {
      spreadDir(p, w, ev.shot, k, D, PD, salt);
      const hit = traceRay(O[0], O[1], O[2], PD[0], PD[1], PD[2], w.range, world, { ignore: p.id, ignoreBoat: p.boat || undefined });
      this.lastHits.push(hit);
      this.applyHit(p.id, ev.weapon, w, hit, pos);
      this.sink.emit({ e: 'shot', id: p.id, w: ev.weapon, o: r3(O[0], O[1], O[2]), h: r3(hit.x, hit.y, hit.z), k: hit.kind, s: hit.surface, n: r3(hit.nx, hit.ny, hit.nz), tgt: hit.id, head: hit.head }, pos[0], pos[2]);
    }
  }

  private swing(p: PlayerState, w: WeaponStats, ev: FireEvent, world: { players: TraceTarget[]; boats: BoatState[]; waveT: number }, pos: Vec3): void {
    // From the chest, three rays fanned ±0.3 rad.
    const b = p.boat ? this.w.boats.get(p.boat) : undefined;
    const yaw = p.yaw + (b ? b.yaw : 0);
    const ox = pos[0], oy = pos[1] + 1.35, oz = pos[2];
    let best: TraceHit | null = null;
    for (const da of [0, 0.3, -0.3]) {
      const cp = Math.cos(p.pitch * 0.7);
      const dx = Math.sin(yaw + da) * cp, dy = Math.sin(p.pitch * 0.7), dz = Math.cos(yaw + da) * cp;
      const h = traceRay(ox, oy, oz, dx, dy, dz, w.range, world, { ignore: p.id, ignoreBoat: p.boat || undefined });
      if (h.kind !== 'none' && (!best || (h.kind === 'player' && best.kind !== 'player') || (h.kind === best.kind && h.t < best.t))) best = h;
    }
    this.sink.emit({ e: 'swing', id: p.id, w: ev.weapon }, pos[0], pos[2]);
    if (best) { this.lastHits.push(best); this.applyHit(p.id, ev.weapon, w, best, pos); }
  }

  private applyHit(by: number, weapon: string, w: WeaponStats, hit: TraceHit, from: Vec3): void {
    if (hit.kind === 'player') {
      const dmg = w.damage * falloffMul(w, hit.t) * (hit.head ? w.headMul : 1);
      this.sink.damagePlayer(hit.id, dmg, by, hit.head, from, weapon);
    } else if (hit.kind === 'boat') {
      this.sink.damageBoat(hit.id, w.damage * falloffMul(w, hit.t) * w.hullMul * (hit.ny > 0.7 ? 0.5 : 1), by);
    }
  }

  /** Advance harpoon bolts one tick (against the current world). */
  stepProjectiles(): void {
    if (!this.projs.length) return;
    const players: TraceTarget[] = [];
    for (const p of this.w.players.values()) if (p.hp > 0) players.push({ id: p.id, box: playerHitbox(p, this.w.boats) });
    const world = { players, boats: [...this.w.boats.values()], waveT: this.w.time };
    const keep: Projectile[] = [];
    for (const pr of this.projs) {
      const w = weaponOf(pr.weapon)!;
      pr.vy -= w.projGravity * SIM_DT;
      const sp = Math.hypot(pr.vx, pr.vy, pr.vz); const step = sp * SIM_DT;
      const owner = this.w.players.get(pr.owner);
      const hit = traceRay(pr.x, pr.y, pr.z, pr.vx / sp, pr.vy / sp, pr.vz / sp, step, world, { ignore: pr.owner, ignoreBoat: pr.travelled < 3 ? owner?.boat || undefined : undefined });
      if (hit.kind !== 'none') {
        this.applyHit(pr.owner, pr.weapon, w, hit, [pr.x, pr.y, pr.z]);
        this.sink.emit({ e: 'projEnd', pid: pr.pid, h: r3(hit.x, hit.y, hit.z), k: hit.kind, s: hit.surface, n: r3(hit.nx, hit.ny, hit.nz) }, hit.x, hit.z);
        continue;
      }
      pr.x += pr.vx * SIM_DT; pr.y += pr.vy * SIM_DT; pr.z += pr.vz * SIM_DT; pr.travelled += step;
      if (pr.travelled < w.range && pr.y > -40) keep.push(pr);
      else this.sink.emit({ e: 'projEnd', pid: pr.pid, h: r3(pr.x, pr.y, pr.z), k: 'none', s: 'water', n: [0, 1, 0] }, pr.x, pr.z);
    }
    this.projs = keep;
  }

  /** Armor-adjusted damage for a victim. */
  static armorScale(victim: PlayerState, head: boolean): number {
    const id = head ? victim.helmet : victim.armor;
    const red = id ? itemDef(id)?.armor?.reduce ?? 0 : 0;
    return 1 - red;
  }
}
