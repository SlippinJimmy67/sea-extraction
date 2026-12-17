/**
 * OWNER: progression worker (round 3). Online-only base raids (GDD §8, owner's rule):
 *  - A base can be raided only while its owner is online (server session list, never a client flag). Offline (or
 *    unclaimed) plots are "warded": a fog dome nobody can enter (players and boats are pushed out every tick).
 *  - An outsider landing on the plot starts the raid: alarm horn (heard nearby) + owner alert, 15 s grace. A dead
 *    owner is respawned at home at once.
 *  - The raider holds Use at the vault (the stash chest) for 45 s; any damage (or letting go / stepping away) resets.
 *  - Success: 30% of the owner's total stash value moves into the raider's carried inventory (materials first, gear
 *    last; overflow drops as sacks on the owner's dock). The raider still has to extract it.
 *  - Failure (raider dies / leaves the plot / 5 min): the defender keeps everything and the raider's dropped gear goes
 *    into the defender's stash.
 *  - Every raid (either result) puts the base on a 20 min cooldown. Both sides get a raid-log entry; both profiles
 *    are saved immediately.
 * Every check (distance to the vault, plot membership, online state) runs on the server each tick.
 */
import { ITEMS, RARITIES, totalValue, type ItemStack } from '../../shared/items';
import { RAID, type BaseView, type ProgEvent, type RaidLogEntry } from '../../shared/progression';
import { baseLayout } from '../../shared/baseLayout';
import { HOME_ISLANDS } from '../../shared/sim/spawn';
import { SIM_HZ, type PlayerState } from '../../shared/sim/types';
import type { Vec3 } from '../../shared/sim/math';
import type { Profile } from './game';

// ───────────────────────── the 30% take (pure, tested) ─────────────────────────
/** Category order for raid picks: materials first, personal gear last (the owner keeps their favourite gun longest). */
const CAT_RANK: Record<string, number> = { material: 0, boat_part: 1, quest: 2, ammo: 3, consumable: 4, blueprint: 5, armor: 6, weapon: 7 };
const unitValue = (s: ItemStack) => ITEMS[s.id]?.value ?? 0;

/**
 * Pick the stacks a successful raid takes: `target = round(fraction × total value)` (the same rounding as the stash
 * screen's "at risk if raided"). Materials, parts, ammo, meds and blueprints go first, highest unit value first so the
 * cheap units are left to land the total exactly; personal gear (armor, then weapons; commonest first) only if the
 * rest doesn't cover it. Whole units only: if a remainder is left that no unit fits, one more unit of the cheapest
 * remaining item is taken when that lands closer to the target than stopping short.
 * Returns the taken stacks (mods / mags kept) and the new stash; the input is not modified.
 */
export function computeRaidTake(stash: readonly ItemStack[], fraction: number = RAID.LOSS): { take: ItemStack[]; keep: ItemStack[]; value: number; target: number; total: number } {
  const total = totalValue(stash);
  const target = Math.round(total * fraction);
  const keep = stash.map((s) => ({ ...s, ...(s.mods ? { mods: [...s.mods] } : {}) }));
  const gear = (i: number) => { const c = ITEMS[keep[i].id].category; return c === 'weapon' || c === 'armor'; };
  const order = keep.map((_s, i) => i).filter((i) => unitValue(keep[i]) > 0).sort((a, b) => {
    const A = keep[a], B = keep[b]; const da = ITEMS[A.id], db = ITEMS[B.id];
    const ga = gear(a) ? 1 : 0, gb = gear(b) ? 1 : 0;
    if (ga !== gb) return ga - gb;
    if (!ga) return unitValue(B) - unitValue(A) || (CAT_RANK[da.category] ?? 9) - (CAT_RANK[db.category] ?? 9) || a - b;
    return (CAT_RANK[da.category] ?? 9) - (CAT_RANK[db.category] ?? 9) || RARITIES.indexOf(da.rarity) - RARITIES.indexOf(db.rarity) || unitValue(B) - unitValue(A) || a - b;
  });
  const take: ItemStack[] = [];
  let rem = target;
  const takeUnits = (i: number, n: number) => {
    const s = keep[i]; if (n <= 0) return;
    const part: ItemStack = { id: s.id, n, ...(s.m !== undefined ? { m: s.m } : {}), ...(s.mods ? { mods: [...s.mods] } : {}) };
    take.push(part); s.n -= n; rem -= unitValue(s) * n;
  };
  for (const i of order) { if (rem <= 0) break; const u = unitValue(keep[i]); takeUnits(i, Math.min(keep[i].n, Math.floor(rem / u))); }
  if (rem > 0) {
    let best = -1;
    for (const i of order) if (keep[i].n > 0 && (best < 0 || unitValue(keep[i]) < unitValue(keep[best]))) best = i;
    if (best >= 0 && unitValue(keep[best]) - rem < rem) takeUnits(best, 1);
  }
  const value = totalValue(take);
  return { take, keep: keep.filter((s) => s.n > 0), value, target, total };
}

// ───────────────────────── live raids ─────────────────────────
/** What the raid system needs from the game server (implemented in server/src/game.ts). */
export interface RaidHost {
  tick(): number;
  nowMs(): number;
  /** Online, connected (or reconnect-held) human players. */
  humans(): Iterable<{ pid: number; profile: Profile; name: string }>;
  /** All player ids in the world (humans + NPCs) with world position and state. */
  everyone(): Iterable<{ pid: number; p: PlayerState; wp: Vec3 }>;
  pos(pid: number): { p: PlayerState; wp: Vec3 } | null;
  isDead(pid: number): boolean;
  /** Connected right now (not merely held in the world for the reconnect window). */
  online(pid: number): boolean;
  /** Push a player / their boat so their world position is at (x, z). */
  pushTo(pid: number, x: number, z: number): void;
  respawnHome(pid: number): void;
  /** Give stacks to a player's carried inventory (no auto-equip); returns what didn't fit. */
  giveCarried(pid: number, stacks: ItemStack[]): ItemStack[];
  dropSack(x: number, y: number, z: number, stacks: ItemStack[], name: string): void;
  save(profile: Profile): void;
  event(pid: number, ev: ProgEvent): void;
  /** Event to every human within r of (x, z) (r = Infinity: everyone). */
  eventNear(x: number, z: number, r: number, ev: ProgEvent): void;
  stashChanged(pid: number): void;
  log(s: string): void;
}

interface Raid {
  home: string;
  owner: number; ownerName: string; ownerProfile: Profile;
  attacker: number; attackerName: string; attackerProfile: Profile;
  start: number;
  hold: number;
  holdingUse: boolean;
}

export class RaidSystem {
  readonly raids = new Map<string, Raid>();
  /** home → wall-clock ms until which it can't be raided (also persisted on the owner's profile). */
  readonly cooldown = new Map<string, number>();
  private useHeld = new Map<number, boolean>();
  private noticeAt = new Map<string, number>();
  private warnedAt = new Map<string, number>();
  /** Per player: last position seen + homes they have been outside of since their last spawn / teleport. */
  private track = new Map<number, { x: number; z: number; out: Set<string> }>();
  dirty = true;
  /** Timers (s); autotests shorten them. */
  graceS: number = RAID.GRACE_S;
  holdS: number = RAID.HOLD_S;
  /** New raids can start (off: PvE-only servers, fixtures that put players on other plots). Wards stay on. */
  enabled = true;

  constructor(private h: RaidHost) {}

  /** Occupant (online owner) of each homestead. */
  owners(): Map<string, { pid: number; profile: Profile; name: string }> {
    const m = new Map<string, { pid: number; profile: Profile; name: string }>();
    for (const c of this.h.humans()) if (c.profile.home) m.set(c.profile.home, c);
    return m;
  }

  cooldownLeft(home: string, prof?: Profile): number {
    const until = Math.max(this.cooldown.get(home) ?? 0, prof?.prog?.raidCooldownUntil ?? 0);
    return Math.max(0, (until - this.h.nowMs()) / 1000);
  }

  onInput(pid: number, btn: number, useBit: number): void { this.useHeld.set(pid, (btn & useBit) !== 0); }

  /** Any damage to the raider resets the vault hold. */
  onDamage(victim: number): void {
    for (const r of this.raids.values()) if (r.attacker === victim && r.hold > 0) { r.hold = 0; this.h.event(victim, { e: 'notice', text: 'Hit! Vault crack interrupted' }); this.dirty = true; }
  }

  /** Raider died: the raid fails and their drop goes to the defender. Returns the defender's profile to divert to. */
  onDeath(pid: number): { profile: Profile; pid: number; finish: (value: number) => void } | null {
    for (const r of this.raids.values()) {
      if (r.attacker !== pid) continue;
      return { profile: r.ownerProfile, pid: r.owner, finish: (value) => this.end(r, 'fail', value, 'died') };
    }
    return null;
  }

  /** Vault progress of the raid this player leads (0..1), or null. */
  vaultOf(pid: number): { p: number; home: string } | null {
    for (const r of this.raids.values()) if (r.attacker === pid) return { p: r.hold / (this.holdS * SIM_HZ), home: r.home };
    return null;
  }

  views(): BaseView[] {
    const owners = this.owners(); const out: BaseView[] = [];
    for (const isl of HOME_ISLANDS) {
      const o = owners.get(isl.id); const r = this.raids.get(isl.id);
      const parts = o?.profile.prog?.base ?? { walls: 0, gate: 0, tower: 0, vault: 0 };
      out.push({
        home: isl.id, owner: o?.name ?? '', online: (!!o && this.h.online(o.pid)) || !!r, parts: { ...parts },
        raid: r ? { attacker: r.attackerName, phase: this.elapsed(r) < this.graceS ? 'grace' : 'open', p: Math.round((r.hold / (this.holdS * SIM_HZ)) * 100) / 100 } : null,
        cooldown: Math.ceil(this.cooldownLeft(isl.id, o?.profile)),
      });
    }
    return out;
  }

  private elapsed(r: Raid): number { return (this.h.tick() - r.start) / SIM_HZ; }

  step(): void {
    const t = this.h.tick();
    const owners = this.owners();
    // ---- Warded plots: nobody gets in (owner offline, reconnect-held or unclaimed). An ongoing raid keeps it open. ----
    if (t % 2 === 0) {
      for (const isl of HOME_ISLANDS) {
        const ow = owners.get(isl.id);
        if ((ow && this.h.online(ow.pid)) || this.raids.has(isl.id)) continue;
        for (const e of this.h.everyone()) {
          if (ow && e.pid === ow.pid) continue; // a held (disconnected) owner's body stays home
          const dx = e.wp[0] - isl.x, dz = e.wp[2] - isl.z; const d = Math.hypot(dx, dz);
          if (d >= RAID.WARD_R) continue;
          const k = (RAID.WARD_R + 0.6) / Math.max(0.01, d);
          const nx = d > 0.01 ? isl.x + dx * k : isl.x + RAID.WARD_R + 0.6, nz = d > 0.01 ? isl.z + dz * k : isl.z;
          this.h.pushTo(e.pid, nx, nz);
          const key = `${e.pid}:${isl.id}`;
          if (t - (this.warnedAt.get(key) ?? -1e9) > SIM_HZ * 4) { this.warnedAt.set(key, t); this.h.event(e.pid, { e: 'warded', home: isl.id }); }
        }
      }
    }
    // ---- Arrival tracking: a raid needs the attacker to come in from outside the plot (boat / swim / walk). A jump
    // of more than TELEPORT_M in one tick (spawn, respawn, admin placement) forgets where they have been. ----
    const seen = new Set<number>();
    for (const a of this.h.humans()) {
      const ap = this.h.pos(a.pid); if (!ap) continue;
      seen.add(a.pid);
      let tr = this.track.get(a.pid);
      if (!tr || Math.hypot(ap.wp[0] - tr.x, ap.wp[2] - tr.z) > TELEPORT_M) { tr = { x: 0, z: 0, out: new Set() }; this.track.set(a.pid, tr); }
      tr.x = ap.wp[0]; tr.z = ap.wp[2];
      for (const isl of HOME_ISLANDS) if (Math.hypot(ap.wp[0] - isl.x, ap.wp[2] - isl.z) >= RAID.PLOT_R) tr.out.add(isl.id);
    }
    for (const pid of [...this.track.keys()]) if (!seen.has(pid)) this.track.delete(pid);
    // ---- New raids: an outsider arrives on the plot of an owner who is online right now (connected, not held). ----
    for (const [home, o] of owners) {
      if (this.raids.has(home) || !this.enabled || !this.h.online(o.pid)) continue;
      const L = baseLayout(home); if (!L) continue;
      for (const a of this.h.humans()) {
        if (a.pid === o.pid || a.profile.home === home || this.h.isDead(a.pid)) continue;
        const ap = this.h.pos(a.pid); if (!ap) continue;
        const d = Math.hypot(ap.wp[0] - L.cx, ap.wp[2] - L.cz);
        // Watchtower: early warning of anyone closing in (boat or swimmer).
        const warnR = RAID.PLOT_R + 70 * (o.profile.prog?.base.tower ?? 0);
        if (d < warnR && d >= RAID.PLOT_R && (o.profile.prog?.base.tower ?? 0) > 0) {
          const key = `w:${home}:${a.pid}`;
          if (t - (this.noticeAt.get(key) ?? -1e9) > SIM_HZ * 60) { this.noticeAt.set(key, t); this.h.event(o.pid, { e: 'notice', text: `Watchtower: ${a.name} is closing on your homestead` }); }
        }
        if (d >= RAID.PLOT_R || !landed(ap.p) || !this.track.get(a.pid)?.out.has(home)) continue;
        const cd = this.cooldownLeft(home, o.profile);
        if (cd > 0) {
          const key = `${home}:${a.pid}`;
          if (t - (this.noticeAt.get(key) ?? -1e9) > SIM_HZ * 20) { this.noticeAt.set(key, t); this.h.event(a.pid, { e: 'notice', text: `${o.name}'s base was raided recently · cooldown ${fmt(cd)}` }); }
          continue;
        }
        this.begin(home, o, a);
        break;
      }
    }
    // ---- Running raids ----
    for (const r of [...this.raids.values()]) {
      const L = baseLayout(r.home)!;
      const ap = this.h.pos(r.attacker);
      if (!ap || !this.isHuman(r.attacker)) { this.end(r, 'fail', 0, 'left'); continue; }
      // The owner's reconnect hold ran out (they left for good): the raid is called off. During the hold the raid
      // goes on (pulling the plug doesn't save your stash), consistent with the 60 s hold of the player's body.
      if (!this.isHuman(r.owner)) { this.end(r, 'fail', 0, 'offline'); continue; }
      if (this.h.isDead(r.attacker)) continue; // onDeath ends it
      if (Math.hypot(ap.wp[0] - L.cx, ap.wp[2] - L.cz) > RAID.PLOT_R + 6) { this.end(r, 'fail', 0, 'left'); continue; }
      if (this.elapsed(r) > RAID.TIMEOUT_S) { this.end(r, 'fail', 0, 'timeout'); continue; }
      const atVault = Math.hypot(ap.wp[0] - L.vault.x, ap.wp[2] - L.vault.z) < RAID.VAULT_REACH && Math.abs(ap.wp[1] - L.vault.y) < 2.5;
      const holding = !!this.useHeld.get(r.attacker) && atVault && ap.p.hp > 0 && ap.p.mode !== 'seat';
      if (holding && this.elapsed(r) >= this.graceS) {
        r.hold++;
        if (r.hold % 30 === 0) this.dirty = true;
        if (r.hold >= this.holdS * SIM_HZ) this.succeed(r);
      } else {
        if (holding && !r.holdingUse && this.elapsed(r) < this.graceS) this.h.event(r.attacker, { e: 'notice', text: `Vault locked · alarm grace ${Math.ceil(this.graceS - this.elapsed(r))} s` });
        if (r.hold > 0) { r.hold = 0; this.dirty = true; }
      }
      r.holdingUse = holding;
    }
    if (t % 60 === 0) this.dirty = true; // cooldown counters
  }

  private isHuman(pid: number): boolean { for (const c of this.h.humans()) if (c.pid === pid) return true; return false; }

  private begin(home: string, o: { pid: number; profile: Profile; name: string }, a: { pid: number; profile: Profile; name: string }): void {
    const r: Raid = { home, owner: o.pid, ownerName: o.name, ownerProfile: o.profile, attacker: a.pid, attackerName: a.name, attackerProfile: a.profile, start: this.h.tick(), hold: 0, holdingUse: false };
    this.raids.set(home, r); this.dirty = true;
    const L = baseLayout(home)!;
    if (this.h.isDead(o.pid)) this.h.respawnHome(o.pid);
    this.h.event(o.pid, { e: 'raidAlert', home, attacker: a.name, grace: this.graceS });
    this.h.event(a.pid, { e: 'raidStart', home, owner: o.name });
    this.h.eventNear(L.horn[0], L.horn[2], RAID.HORN_R, { e: 'horn', x: L.horn[0], y: L.horn[1], z: L.horn[2] });
    this.h.log(`raid: ${a.name} landed on ${o.name}'s base (${home})`);
  }

  private succeed(r: Raid): void {
    const owner = r.ownerProfile, att = r.attackerProfile;
    const res = computeRaidTake(owner.stash, RAID.LOSS);
    owner.stash.length = 0; owner.stash.push(...res.keep);
    const overflow = this.h.giveCarried(r.attacker, res.take);
    if (overflow.length) {
      const L = baseLayout(r.home)!; const dock = L.dockyard;
      this.h.dropSack(dock.x, dock.y, dock.z, overflow, `${r.ownerName}'s loot`);
    }
    this.h.log(`raid success: ${r.attackerName} took ${res.value}/${res.total} (target ${res.target}) from ${r.ownerName}; overflow ${overflow.length} stacks`);
    this.end(r, 'success', res.value);
    void att;
  }

  private end(r: Raid, result: 'success' | 'fail', value: number, why?: string): void {
    if (this.raids.get(r.home) !== r) return;
    this.raids.delete(r.home); this.dirty = true;
    const now = this.h.nowMs(); const until = now + RAID.COOLDOWN_S * 1000;
    this.cooldown.set(r.home, until);
    const owner = r.ownerProfile, att = r.attackerProfile;
    if (owner.prog) owner.prog.raidCooldownUntil = until;
    const logE = (p: Profile, e: RaidLogEntry) => { if (!p.prog) return; p.prog.raidLog.push(e); if (p.prog.raidLog.length > 30) p.prog.raidLog.splice(0, p.prog.raidLog.length - 30); };
    logE(owner, { t: now, role: 'defender', other: r.attackerName, result, value, ...(why ? { why } : {}) });
    logE(att, { t: now, role: 'attacker', other: r.ownerName, result, value, ...(why ? { why } : {}) });
    this.h.save(owner); this.h.save(att);
    const base = { e: 'raidEnd' as const, home: r.home, result, value, attacker: r.attackerName, owner: r.ownerName, ...(why ? { why } : {}) };
    this.h.event(r.owner, { ...base, mine: 'defender' });
    this.h.event(r.attacker, { ...base, mine: 'attacker' });
    this.h.stashChanged(r.owner); this.h.stashChanged(r.attacker);
    this.h.log(`raid end ${r.home}: ${result}${why ? ` (${why})` : ''} value ${value}`);
  }

  /** Tests / admin. */
  debugEnd(home: string): void { const r = this.raids.get(home); if (r) this.end(r, 'fail', 0, 'admin'); }
}

/** Moving further than this in one tick is a teleport (spawn / respawn / placement), not an arrival. */
const TELEPORT_M = 8;

/** On land (or the dock), not in a boat or swimming. */
function landed(p: PlayerState): boolean { return !p.boat && (p.mode === 'ground' || p.mode === 'climb' || p.mode === 'air'); }
function fmt(s: number): string { const m = Math.floor(s / 60); return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`; }

