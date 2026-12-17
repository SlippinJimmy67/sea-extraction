/**
 * OWNER: bots worker (round 3). Shared pirate "senses and trigger finger": perception (vision cone + line of sight,
 * awareness meter, hearing, being hit), a human-ish aim model (reaction delay, tracking lag, turn-rate limit,
 * distance / motion / time-on-target error, deliberate first misses) and fire control (bursts, taps, reloads,
 * friendly-fire check). Land pirates (land.ts) and boat crews (patrol.ts) build their behaviour on top.
 *
 * Bots press the same buttons as players: the shot itself is simulated by the shared weapon code and traced by the
 * server with the same lag-compensated hitscan. Bots never read where a bullet will go; they only aim imperfectly.
 */
import { BTN, SIM_HZ, type PlayerState } from '../../../shared/sim/types';
import { playerWorldPos } from '../../../shared/sim/player';
import { aimRay, activeWeapon } from '../../../shared/sim/weapons';
import { wrapAngle, type Vec3 } from '../../../shared/sim/math';
import type { Hitbox } from '../../../shared/sim/hitscan';
import type { BotRole } from '../../../shared/pois';
import { weaponOf } from '../../../shared/items';
import { losClear } from '../../../shared/ai/los';
import type { GameServer } from '../game';
import { ROLES, aimSigma, type RoleCfg } from './config';

export type ShoutKind = 'spot' | 'hear' | 'flank' | 'reload' | 'hurt' | 'lost' | 'giveup' | 'hail' | 'boatGiveup' | 'charge' | 'cover' | 'stolen';
export const SHOUT_LINES: Record<ShoutKind, string[]> = {
  spot: ['Over there!', 'Intruder!', 'Weapons up, lads!', 'We got company!', 'There! Get \'em!'],
  hear: ['What was that?', 'Gunfire! Look sharp!', 'Someone\'s shooting!', 'You hear that?'],
  flank: ['Flank \'em! Go wide!', 'Get round the side!', 'Pin \'em down, cut \'em off!'],
  reload: ['Reloading!', 'Cover me, reloading!', 'Out! Reloading!'],
  hurt: ['I\'m hit!', 'Argh! Patch me up!', 'They got me!'],
  lost: ['Lost \'em.', 'Where\'d they go?', 'Keep your eyes open...'],
  giveup: ['Bah. Back to your posts.', 'Gone. Back to it.', 'Must\'ve been the gulls.'],
  hail: ['Ahoy! Heave to and hand over the cargo!', 'Cut your engine, sailor!', 'That\'s a fine boat. Ours now!'],
  boatGiveup: ['Let \'em run!', 'Not worth the fuel.', 'Bah! Back on course.'],
  charge: ['Charge!', 'I\'ll gut ye!', 'Come here!'],
  cover: ['Take cover!', 'Get down!'],
  stolen: ['You commandeered the pirate boat'],
};

export interface Human {
  pid: number; p: PlayerState;
  /** World feet position, world velocity estimate (m/s). */
  x: number; y: number; z: number; vx: number; vz: number; speed: number;
  box: Hitbox;
  /** Boat the player is aboard (0 = none). */
  boat: number;
}

/** What a pirate needs from its director. */
export interface Host {
  readonly server: GameServer;
  readonly tick: number;
  humans(): readonly Human[];
  human(pid: number): Human | undefined;
  rng(): number;
  shout(bot: PirateBase, kind: ShoutKind): void;
  /** Living pirates (friendly-fire checks, squad tactics). */
  allPirates(): Iterable<PirateBase>;
  /** Chest position of a human `ticksAgo` ticks ago (tracking lag). */
  delayedChest(pid: number, ticksAgo: number, out: Vec3): boolean;
  /** Path-search time budget: false once this tick's A* time is spent (callers retry next tick). */
  pathSlot(): boolean;
  pathSpent(ms: number): void;
}

const O: Vec3 = [0, 0, 0], D: Vec3 = [0, 0, 0], P: Vec3 = [0, 0, 0];

export abstract class PirateBase {
  cfg: RoleCfg;
  p!: PlayerState;
  /** World feet position (refreshed every tick). */
  readonly pos: Vec3 = [0, 0, 0];
  // ---- perception ----
  readonly aware = new Map<number, number>();
  target = 0;
  targetVisible = false;
  lastSeen: Vec3 | null = null;
  lastSeenTick = -1e9;
  /** First tick the current target may be shot at (reaction delay). */
  reactAt = 0;
  /** Tick since the target has been continuously visible. */
  onTargetSince = 0;
  alerted = false;
  heardAt: Vec3 | null = null; heardTick = -1e9;
  // ---- aim ----
  aimYaw = 0; aimPitch = 0;
  lookYaw = 0; lookPitch = 0;
  private errX = 0; private errY = 0; private errTX = 0; private errTY = 0;
  private lastShots = -1;
  shotsAtTarget = 0;
  /** Desired (error-free) aim at the target this tick, and whether the barrel is on it. */
  settled = false;
  // ---- fire ----
  private burstUntil = 0; private nextFireAt = 0;
  aimInSince = 0;
  wantAim = false;
  slot = 0;
  lastShout = -1e9;
  /** Set by land / boat behaviour each tick. */
  fireAllowed = false;
  /**
   * play7: can the target see this bot's torso (from the target's eye)? A pirate whose head alone clears a crest
   * sees you, but you can't see him in a dark cave: he doesn't fire until his body is in view (land bots step out).
   */
  exposed = true;
  /** Tick the bot last had the target in sight but was not exposed (0 = exposed / not in sight). */
  hiddenSince = 0;
  thinkPhase: number;

  constructor(readonly pid: number, readonly role: BotRole, readonly host: Host) {
    this.cfg = ROLES[role];
    this.thinkPhase = pid % 6;
  }

  get server(): GameServer { return this.host.server; }
  get tick(): number { return this.host.tick; }
  get alive(): boolean { return !!this.p && this.p.hp > 0; }

  /** Refresh the cached state + world position (every tick before behaviour). */
  sync(p: PlayerState): void {
    this.p = p;
    playerWorldPos(p, this.server.world.boats, this.pos);
    if (this.lastShots < 0) this.lastShots = p.shots;
  }
  /** World yaw offset of the platform the bot stands on. */
  platformYaw(): number { const b = this.p.boat ? this.server.world.boats.get(this.p.boat) : undefined; return b ? b.yaw : 0; }
  eye(out: Vec3): Vec3 { out[0] = this.pos[0]; out[1] = this.pos[1] + (this.p.crouch ? 1.12 : this.p.mode === 'seat' ? 1.0 : 1.6); out[2] = this.pos[2]; return out; }

  // ───────────────────────── perception ─────────────────────────
  /** Can this bot see human h right now (cone ignored)? Tests head and chest. */
  canSee(h: Human): boolean {
    const e = this.eye(P);
    const b = h.box;
    if (losClear(e[0], e[1], e[2], b.hx, b.hy, b.hz)) return true;
    return losClear(e[0], e[1], e[2], (b.ax + b.bx) / 2, (b.ay + b.by) / 2, (b.az + b.bz) / 2);
  }

  /** Vision update (call at think rate, dt = seconds since the last call). */
  perceive(dt: number): void {
    const viewYaw = this.aimYaw;
    let bestNew = 0, bestScore = 0;
    this.targetVisible = false;
    for (const h of this.host.humans()) {
      const dx = h.x - this.pos[0], dz = h.z - this.pos[2]; const d = Math.hypot(dx, dz);
      const range = this.cfg.sight * (this.alerted ? 1.15 : 1);
      let a = this.aware.get(h.pid) ?? 0;
      let seen = false;
      if (d < range) {
        const off = Math.abs(wrapAngle(Math.atan2(dx, dz) - viewYaw));
        const cone = this.alerted || this.target ? this.cfg.coneAlert : this.cfg.cone;
        // Very close movers are noticed from any side (footsteps, splashes).
        const felt = d < 6 && h.speed > 1.5;
        if ((off < cone || felt) && this.canSee(h)) seen = true;
      }
      if (seen) {
        let rate = (0.55 + 30 / Math.max(4, d)) * (h.speed > 1 ? 1.3 : 1) * (h.p.crouch ? 0.6 : 1) * (this.alerted ? 2.2 : 1);
        if (h.p.mode === 'swim') rate *= 0.7;
        a = Math.min(1.5, a + rate * dt);
      } else a = Math.max(0, a - 0.12 * dt);
      if (a > 0) this.aware.set(h.pid, a); else this.aware.delete(h.pid);
      if (h.pid === this.target && seen) {
        this.targetVisible = true;
        this.lastSeen = [h.x, h.y, h.z]; this.lastSeenTick = this.tick;
      }
      if (seen && a >= 1 && h.pid !== this.target) { const score = a + 30 / Math.max(5, d); if (score > bestScore) { bestScore = score; bestNew = h.pid; } }
    }
    if (this.target && !this.host.human(this.target)) { this.target = 0; this.targetVisible = false; }
    // Switch to a newly spotted human if we have none, or the current one has been gone a while.
    if (bestNew && (!this.target || (!this.targetVisible && this.tick - this.lastSeenTick > SIM_HZ * 2))) this.acquire(bestNew, true);
    if (this.targetVisible) { if (!this.onTargetSince) this.onTargetSince = this.tick; } else this.onTargetSince = 0;
    // play7: exposure to the target (torso seen from their eye).
    const th = this.targetVisible && this.target ? this.host.human(this.target) : undefined;
    this.exposed = th ? this.exposedTo(th.box.hx, th.box.hy, th.box.hz) : true;
    if (th && !this.exposed) { if (!this.hiddenSince) this.hiddenSince = this.tick; } else this.hiddenSince = 0;
  }

  /** play7: is this bot's chest visible from (ex, ey, ez)? (Head and shoulders over a crest don't count.) */
  exposedTo(ex: number, ey: number, ez: number): boolean {
    const crouch = this.p.crouch; const seat = this.p.mode === 'seat';
    return losClear(ex, ey, ez, this.pos[0], this.pos[1] + (crouch ? 0.8 : seat ? 0.75 : 1.15), this.pos[2]);
  }

  /** Lock onto a human. `seen` = by sight (reaction delay from now). */
  acquire(pid: number, seen: boolean, reactScale = 1): void {
    const h = this.host.human(pid); if (!h) return;
    const fresh = this.target !== pid;
    this.target = pid; this.alerted = true;
    this.aware.set(pid, Math.max(1, this.aware.get(pid) ?? 0));
    if (seen) { this.targetVisible = true; this.lastSeen = [h.x, h.y, h.z]; this.lastSeenTick = this.tick; }
    if (fresh) {
      const [r0, r1] = this.cfg.react;
      this.reactAt = this.tick + Math.round((r0 + (r1 - r0) * this.host.rng()) * reactScale * SIM_HZ);
      this.shotsAtTarget = 0;
      this.onTargetSince = 0;
      this.onAcquire(pid);
    }
  }
  protected onAcquire(_pid: number): void { /* behaviour hook */ }

  /** A gunshot was heard at (x, y, z) from human `by` (0 = unknown). */
  hear(x: number, y: number, z: number, by: number, close: boolean): void {
    if (!this.alive) return;
    this.alerted = true;
    // Rough direction: the sound comes from within ~8 m of the shooter.
    const j = close ? 2 : 8;
    this.heardAt = [x + (this.host.rng() - 0.5) * j, y, z + (this.host.rng() - 0.5) * j]; this.heardTick = this.tick;
    if (by) this.aware.set(by, Math.max(this.aware.get(by) ?? 0, close ? 0.9 : 0.5));
    if (!this.target && by && close) { this.target = by; this.lastSeen = this.heardAt; this.lastSeenTick = this.tick; this.reactAt = this.tick + Math.round(0.5 * SIM_HZ); this.onAcquire(by); }
    else if (this.target === by && !this.targetVisible) { this.lastSeen = this.heardAt; this.lastSeenTick = this.tick; }
  }

  /** Took damage from human `by` standing at `from`. */
  damaged(by: number, from: Vec3): void {
    this.alerted = true;
    if (!this.host.human(by)) return;
    if (this.target !== by) {
      // Being shot: you know roughly where from and react a bit faster.
      this.target = by; this.reactAt = this.tick + Math.round((0.3 + 0.25 * this.host.rng()) * SIM_HZ); this.shotsAtTarget = 0; this.onAcquire(by);
    }
    this.aware.set(by, 1.2);
    if (!this.targetVisible) { this.lastSeen = [from[0], from[1] - 1.5, from[2]]; this.lastSeenTick = this.tick; }
    this.lookYaw = Math.atan2(from[0] - this.pos[0], from[2] - this.pos[2]);
  }

  // ───────────────────────── aim ─────────────────────────
  /** Weapon currently in hand. */
  weapon() { return activeWeapon(this.p); }

  /**
   * Turn the aim toward the target (with tracking lag + error) or toward lookYaw/lookPitch. Call every tick.
   * Returns true while aiming at the target.
   */
  updateAim(dt: number, shooterSpeed = 0): boolean {
    const h = this.target ? this.host.human(this.target) : undefined;
    let wantYaw = this.lookYaw, wantPitch = this.lookPitch; let onTarget = false;
    const fresh = h && this.targetVisible && this.tick - this.lastSeenTick < SIM_HZ;
    if (h && fresh) {
      // Where the target was trackLag ago (strafing makes the bot trail behind).
      // A shooter that has been on the target for a while reads the strafe rhythm: the lag shrinks to ~35 %.
      const onFor = this.onTargetSince ? (this.tick - this.onTargetSince) / SIM_HZ : 0;
      const lagTicks = Math.round(this.cfg.trackLag * (0.35 + 0.65 * Math.exp(-onFor / 2)) * SIM_HZ);
      if (!this.host.delayedChest(h.pid, lagTicks, P)) { P[0] = (h.box.ax + h.box.bx) / 2; P[1] = (h.box.ay + h.box.by) / 2 + 0.1; P[2] = (h.box.az + h.box.bz) / 2; }
      const dist = Math.hypot(P[0] - this.pos[0], P[2] - this.pos[2]);
      // New error sample per shot (and slowly drifting otherwise).
      const shots = this.p.shots;
      if (shots !== this.lastShots) { this.lastShots = shots; this.shotsAtTarget++; this.resampleError(h, dist, shooterSpeed); }
      else if (this.host.rng() < dt * 1.5) this.resampleError(h, dist, shooterSpeed);
      const k = Math.min(1, dt * 7);
      this.errX += (this.errTX - this.errX) * k; this.errY += (this.errTY - this.errY) * k;
      // Right / up vectors perpendicular to the line of fire.
      const ux = (P[0] - this.pos[0]) / Math.max(0.01, dist), uz = (P[2] - this.pos[2]) / Math.max(0.01, dist);
      const tx = P[0] - uz * this.errX, ty = P[1] + this.errY, tz = P[2] + ux * this.errX;
      const p2 = { ...this.p, aim: this.wantAim, yaw: this.aimYaw - this.platformYaw(), pitch: this.aimPitch };
      for (let i = 0; i < 2; i++) {
        aimRay(p2, this.server.world.boats, O, D);
        wantYaw = Math.atan2(tx - O[0], tz - O[2]); wantPitch = Math.atan2(ty - O[1], Math.hypot(tx - O[0], tz - O[2]));
        p2.yaw = wantYaw - this.platformYaw();
      }
      onTarget = true;
    }
    const rate = (onTarget ? this.cfg.turnRate : 2.6) * dt;
    const dy = wrapAngle(wantYaw - this.aimYaw);
    this.aimYaw = wrapAngle(this.aimYaw + Math.max(-rate, Math.min(rate, dy)));
    const dp = wantPitch - this.aimPitch;
    this.aimPitch += Math.max(-rate, Math.min(rate, dp));
    this.settled = onTarget && Math.abs(dy) < 0.05 + 0.6 / Math.max(5, Math.hypot(P[0] - this.pos[0], P[2] - this.pos[2])) && Math.abs(dp) < 0.06;
    return onTarget;
  }

  private resampleError(h: Human, dist: number, shooterSpeed: number): void {
    const onFor = this.onTargetSince ? (this.tick - this.onTargetSince) / SIM_HZ : 0;
    const sigma = aimSigma(this.cfg, dist, h.speed, onFor, shooterSpeed);
    const g = () => { const u = Math.max(1e-6, this.host.rng()), v = this.host.rng(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    if (this.shotsAtTarget < this.cfg.missFirst && dist > 18) {
      // Deliberate warning shots: kick up the ground in front, or crack past the shoulder.
      const m = Math.max(1.3, 1.8 * sigma) * (1 + 0.4 * this.host.rng());
      if (this.host.rng() < 0.55) { this.errTX = (this.host.rng() - 0.5) * m; this.errTY = -0.9 - 0.4 * m; }
      else { const s = this.host.rng() < 0.5 ? -1 : 1; this.errTX = s * m; this.errTY = (this.host.rng() - 0.3) * 0.8; }
      this.errX = this.errTX; this.errY = this.errTY;
      return;
    }
    this.errTX = g() * sigma; this.errTY = g() * sigma * 0.7;
  }

  // ───────────────────────── trigger ─────────────────────────
  /** Is any other pirate close to the line of fire (within 1 m, nearer than the target)? */
  friendlyInLine(tdist: number): boolean {
    const fx = Math.sin(this.aimYaw), fz = Math.cos(this.aimYaw);
    for (const o of this.host.allPirates()) {
      if (o === this || !o.alive) continue;
      const dx = o.pos[0] - this.pos[0], dz = o.pos[2] - this.pos[2];
      const along = dx * fx + dz * fz; if (along < 0.5 || along > tdist) continue;
      if (Math.abs(dx * fz - dz * fx) < 1.0 && Math.abs(o.pos[1] - this.pos[1]) < 3) return true;
    }
    return false;
  }

  /** Buttons for weapon handling this tick: AIM, FIRE (bursts / taps), RELOAD. */
  triggerButtons(prevBtn: number): number {
    let btn = 0;
    const w = this.weapon(); const p = this.p;
    if (this.wantAim) btn |= BTN.AIM;
    if (!w) return btn;
    const mag = p.mags[p.slot] ?? 0;
    if (w.ammo && mag <= 0 && p.rel <= 0 && (p.res[w.ammo] ?? 0) > 0) { if (!(prevBtn & BTN.RELOAD)) btn |= BTN.RELOAD; return btn; }
    const h = this.target ? this.host.human(this.target) : undefined;
    if (!this.fireAllowed || !h || !this.targetVisible || !this.settled || this.tick < this.reactAt || p.rel > 0 || p.swap > 0) {
      if (!this.settled) this.aimInSince = 0;
      return btn;
    }
    if (!this.aimInSince) this.aimInSince = this.tick;
    const dist = Math.hypot(h.x - this.pos[0], h.z - this.pos[2]);
    if (dist > Math.min(this.cfg.engage, w.range * 0.9)) return btn;
    if (w.cls === 'shotgun' && dist > 22) return btn;
    if (w.cls === 'melee' && dist > 2.3) return btn;
    if (!this.exposed && w.cls !== 'melee') return btn; // play7: never fire from where the target can't see you
    if (this.friendlyInLine(dist)) return btn;
    // Marksmen settle the scope first (the glint players see).
    if (w.cls === 'rifle' && this.tick - this.aimInSince < SIM_HZ * 1.25) return btn;
    const t = this.tick;
    if (w.auto) {
      if (t < this.burstUntil) btn |= BTN.FIRE;
      else if (t >= this.nextFireAt) {
        const len = (dist < 15 ? 0.45 : 0.25) + this.host.rng() * 0.3;
        this.burstUntil = t + Math.round(len * SIM_HZ);
        this.nextFireAt = this.burstUntil + Math.round((0.35 + this.host.rng() * 0.55 + dist * 0.006) * SIM_HZ);
        btn |= BTN.FIRE;
      }
    } else if (t >= this.nextFireAt && !(prevBtn & BTN.FIRE)) {
      btn |= BTN.FIRE;
      const gap = w.cls === 'rifle' ? 2.0 + this.host.rng() * 1.4 : w.cls === 'melee' ? 0.7 + this.host.rng() * 0.4 : w.cls === 'shotgun' ? 0.5 + this.host.rng() * 0.5 : 0.42 + this.host.rng() * 0.5 + dist * 0.008;
      this.nextFireAt = t + Math.round(gap * SIM_HZ);
      if (w.cls === 'rifle') this.aimInSince = t; // re-settle after each bolt
    }
    return btn;
  }

  /** Best weapon slot for a fight at this distance (0 primary, 1 sidearm, 2 melee). */
  chooseSlot(dist: number): number {
    const p = this.p;
    const has = (s: number) => !!weaponOf(p.eq[s]);
    const ammo = (s: number) => { const w = weaponOf(p.eq[s]); return !!w && (!w.ammo || p.mags[s] > 0 || (p.res[w.ammo] ?? 0) > 0); };
    if (has(2) && (dist < 3.2 || (!ammo(0) && !ammo(1)))) return 2;
    if (has(0) && ammo(0)) {
      const w = weaponOf(p.eq[0])!;
      if (w.cls === 'shotgun' && dist > 30 && has(1) && ammo(1)) return 1;
      return 0;
    }
    if (has(1) && ammo(1)) return 1;
    return has(2) ? 2 : p.slot;
  }

  /** Throttled callout. */
  say(kind: ShoutKind, minGap = 4): void {
    if (this.tick - this.lastShout < minGap * SIM_HZ) return;
    this.lastShout = this.tick;
    this.host.shout(this, kind);
  }

  /** This tick's command (null = asleep, no command). */
  abstract command(p: PlayerState): Omit<import('../../../shared/sim/types').InputCmd, 'seq'> | null;
}
