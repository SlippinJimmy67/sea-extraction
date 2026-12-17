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
 *
 * econ5 fairness pass (critique round 3 §11):
 *  - The raider must carry a Pry Bar (crafted, 10 scrap); it's used up when the alarm sounds (no zero-risk naked raids).
 *  - Base parts buy time: a built gate must be pried open first (hold Use at the gate 10 / 20 / 30 s by level, any hit
 *    resets) before the vault can be touched; walls add 5 / 10 / 15 s to the vault hold.
 *  - "Sail home": the alarmed owner, when farther than 120 m out, can channel 10 s (any hit cancels) to be put on
 *    their dock; everything in their pack (not the equipped gear) drops in a sack where they stood, their home boat
 *    comes back to the mooring with its hold spilled where it was. Getting home fast costs the run's loot: no free
 *    extraction, but the base is contestable.
 *  - Per victim: at most 2 successful raids per rolling 24 h and at most 30% of value per 24 h in total (the second
 *    raid can only take what was banked since). New players are shielded until the Brass bench or 3 h of play
 *    (raiding someone drops your own shield).
 *  - The 30% is taken proportionally from EVERY stack (largest-remainder rounding to land the exact value), not the
 *    most valuable items first.
 */
import { ITEMS, totalValue, type ItemStack } from '../../shared/items';
import { RAID, raidBudget, shieldLeft, type BaseView, type ProgEvent, type RaidLogEntry } from '../../shared/progression';
import { baseLayout } from '../../shared/baseLayout';
import { HOME_ISLANDS } from '../../shared/sim/spawn';
import { SIM_HZ, type PlayerState } from '../../shared/sim/types';
import type { Vec3 } from '../../shared/sim/math';
import type { LedgerEntry, Profile } from './game';

// ───────────────────────── the 30% take (pure, tested) ─────────────────────────
const unitValue = (s: ItemStack) => ITEMS[s.id]?.value ?? 0;
const isGear = (s: ItemStack) => { const c = ITEMS[s.id]?.category; return c === 'weapon' || c === 'armor'; };

/**
 * Pick what a successful raid takes: `target = round(fraction × total value)` (the same rounding as the stash screen's
 * "at risk if raided"), taken proportionally from EVERY stack (econ5), in whole units:
 *  1. each stack gives floor(fraction × n) units;
 *  2. largest remainders next: one more unit per stack in order of the dropped fraction (ties: materials before
 *     personal gear, cheaper first), as long as it doesn't overshoot the target;
 *  3. whatever value is still missing (single guns / armour that didn't fit) comes from the least-hit stacks first, a
 *     unit at a time, never overshooting; a last unit is added only if it lands closer to the target than stopping.
 * With 1-value items in the stash the total is exact; each stack loses at least floor(30%) of its units.
 * Returns the taken stacks (mods / mags kept) and the new stash; the input is not modified.
 */
export function computeRaidTake(stash: readonly ItemStack[], fraction: number = RAID.LOSS): { take: ItemStack[]; keep: ItemStack[]; value: number; target: number; total: number } {
  const total = totalValue(stash);
  const target = Math.round(total * Math.max(0, Math.min(1, fraction)));
  const keep = stash.map((s) => ({ ...s, ...(s.mods ? { mods: [...s.mods] } : {}) }));
  const units = keep.map(() => 0);
  const idx = keep.map((_s, i) => i).filter((i) => unitValue(keep[i]) > 0 && keep[i].n > 0);
  const f = total > 0 ? target / total : 0;
  let rem = target;
  // 1. floors
  for (const i of idx) { units[i] = Math.min(keep[i].n, Math.floor(f * keep[i].n + 1e-9)); rem -= units[i] * unitValue(keep[i]); }
  // 2. largest remainders, no overshoot
  const frac = (i: number) => f * keep[i].n - Math.floor(f * keep[i].n + 1e-9);
  const byFrac = idx.filter((i) => units[i] < keep[i].n && frac(i) > 1e-9)
    .sort((a, b) => frac(b) - frac(a) || Number(isGear(keep[a])) - Number(isGear(keep[b])) || unitValue(keep[a]) - unitValue(keep[b]) || a - b);
  for (const i of byFrac) { const u = unitValue(keep[i]); if (u <= rem) { units[i]++; rem -= u; } }
  // 3. top up from the least-hit stacks, no overshoot
  for (let guard = 0; rem > 0 && guard < 100000; guard++) {
    let best = -1, bestF = Infinity;
    for (const i of idx) {
      if (units[i] >= keep[i].n || unitValue(keep[i]) > rem) continue;
      const hit = units[i] / keep[i].n;
      if (hit < bestF - 1e-12 || (Math.abs(hit - bestF) < 1e-12 && unitValue(keep[i]) < unitValue(keep[best]))) { bestF = hit; best = i; }
    }
    if (best < 0) break;
    units[best]++; rem -= unitValue(keep[best]);
  }
  // A last unit if it lands closer than stopping short.
  if (rem > 0) {
    let best = -1;
    for (const i of idx) if (units[i] < keep[i].n && (best < 0 || unitValue(keep[i]) < unitValue(keep[best]))) best = i;
    if (best >= 0 && unitValue(keep[best]) - rem < rem) { units[best]++; rem -= unitValue(keep[best]); }
  }
  const take: ItemStack[] = [];
  for (const i of idx) {
    const n = units[i]; if (n <= 0) continue;
    const s = keep[i];
    take.push({ id: s.id, n, ...(s.m !== undefined ? { m: s.m } : {}), ...(s.mods ? { mods: [...s.mods] } : {}) });
    s.n -= n;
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
  /** econ5: units of an item in the player's carried inventory / take up to n of them (returns how many). */
  carried(pid: number, id: string): number;
  takeCarried(pid: number, id: string, n: number): number;
  /** econ5: "Sail home" lands: pack → sack where they stand, home boat (hold spilled) → mooring, player → dock. */
  sailHome(pid: number): void;
  /** econ5: append-only ledger line (rollback trail). */
  ledger(e: LedgerEntry): void;
}

interface Raid {
  home: string;
  owner: number; ownerName: string; ownerProfile: Profile;
  attacker: number; attackerName: string; attackerProfile: Profile;
  start: number;
  hold: number;
  holdingUse: boolean;
  /** econ5: vault hold needed (ticks; walls add time) and gate prying progress / needed (ticks; 0 = no gate). */
  holdNeed: number;
  gate: number;
  gateNeed: number;
  /** econ5: what this raid may take (daily cap: ≤ 30% of value per 24 h). */
  budget: number;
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
  /** econ5: scale of the gate prying time (autotests shorten it). */
  breachScale = 1;
  /** econ5: owners channelling "Sail home": pid → tick it lands. */
  readonly sailing = new Map<number, number>();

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
    for (const r of this.raids.values()) {
      if (r.attacker !== victim) continue;
      if (r.hold > 0) { r.hold = 0; this.h.event(victim, { e: 'notice', text: 'Hit! Vault crack interrupted' }); this.dirty = true; }
      if (r.gate > 0 && r.gate < r.gateNeed) { r.gate = 0; this.h.event(victim, { e: 'notice', text: 'Hit! Prying interrupted' }); this.dirty = true; }
    }
    if (this.sailing.delete(victim)) this.h.event(victim, { e: 'sailHome', state: 'cancel', s: 0 }); // econ5: any hit cancels
  }

  // ───────────────────────── econ5: protection rules ─────────────────────────
  /** Why `owner`'s base can't be raided right now ('' = it can). Shield / daily cap (cooldown is separate). */
  protection(owner: Profile): string {
    const prog = owner.prog;
    if (shieldLeft(prog) > 0) return 'is under new-player protection';
    if (raidBudget(prog, totalValue(owner.stash), this.h.nowMs()).capped) return 'has been raided enough today';
    return '';
  }

  /** "Sail home" request from an owner whose base is being raided. Returns an error text ('' = channel started). */
  sailHome(pid: number, cancel = false): string {
    if (cancel) { if (this.sailing.delete(pid)) this.h.event(pid, { e: 'sailHome', state: 'cancel', s: 0 }); return ''; }
    const r = [...this.raids.values()].find((x) => x.owner === pid);
    if (!r) return 'Nothing to sail home for: your base isn\'t under attack';
    if (this.sailing.has(pid)) return '';
    if (this.h.isDead(pid)) return 'You\'re down';
    const pp = this.h.pos(pid); const L = baseLayout(r.home);
    if (!pp || !L) return '';
    if (Math.hypot(pp.wp[0] - L.cx, pp.wp[2] - L.cz) < RAID.SAIL_HOME_MIN_M) return 'You\'re close enough: get to the vault';
    this.sailing.set(pid, this.h.tick() + Math.round(RAID.SAIL_HOME_S * SIM_HZ));
    this.h.event(pid, { e: 'sailHome', state: 'start', s: RAID.SAIL_HOME_S });
    return '';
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
    for (const r of this.raids.values()) if (r.attacker === pid) return { p: r.hold / r.holdNeed, home: r.home, ...(r.gateNeed > 0 && r.gate < r.gateNeed ? { gate: r.gate / r.gateNeed } : {}) };
    return null;
  }

  views(): BaseView[] {
    const owners = this.owners(); const out: BaseView[] = [];
    for (const isl of HOME_ISLANDS) {
      const o = owners.get(isl.id); const r = this.raids.get(isl.id);
      const parts = o?.profile.prog?.base ?? { walls: 0, gate: 0, tower: 0, vault: 0 };
      const prot = o ? this.protection(o.profile) : '';
      out.push({
        home: isl.id, owner: o?.name ?? '', online: (!!o && this.h.online(o.pid)) || !!r, parts: { ...parts },
        raid: r ? {
          attacker: r.attackerName, phase: this.elapsed(r) < this.graceS ? 'grace' : r.gate < r.gateNeed ? 'breach' : 'open', p: Math.round((r.hold / r.holdNeed) * 100) / 100,
          ...(r.gateNeed ? { gate: Math.round(Math.min(1, r.gate / r.gateNeed) * 100) / 100 } : {}),
        } : null,
        cooldown: Math.ceil(this.cooldownLeft(isl.id, o?.profile)),
        ...(prot.startsWith('is under') ? { shield: true } : prot ? { capped: true } : {}),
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
      const all = this.h.everyone(); // play7: once per step, not once per homestead
      for (const isl of HOME_ISLANDS) {
        const ow = owners.get(isl.id);
        if ((ow && this.h.online(ow.pid)) || this.raids.has(isl.id)) continue;
        for (const e of all) {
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
        const key = `${home}:${a.pid}`; const say = (text: string) => { if (t - (this.noticeAt.get(key) ?? -1e9) > SIM_HZ * 20) { this.noticeAt.set(key, t); this.h.event(a.pid, { e: 'notice', text }); } };
        if (cd > 0) { say(`${o.name}'s base was raided recently · cooldown ${fmt(cd)}`); continue; }
        // econ5: shield / daily cap, then the raider must bring a Pry Bar (used up now).
        const prot = this.protection(o.profile);
        if (prot) { say(`${o.name}'s base ${prot} · no raid`); continue; }
        if (this.h.carried(a.pid, RAID.PRY_BAR) < 1) { say(`You need a Pry Bar to raid ${o.name}'s base (Scrap bench · 10 scrap)`); continue; }
        this.h.takeCarried(a.pid, RAID.PRY_BAR, 1);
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
      const use = !!this.useHeld.get(r.attacker) && ap.p.hp > 0 && ap.p.mode !== 'seat';
      // econ5: a built gate must be pried open first (hold Use at the gate; any hit or letting go resets).
      if (r.gate < r.gateNeed) {
        const atGate = Math.hypot(ap.wp[0] - L.gate.x, ap.wp[2] - L.gate.z) < RAID.GATE_REACH && Math.abs(ap.wp[1] - L.gate.y) < 3;
        if (use && atGate && this.elapsed(r) >= this.graceS) {
          r.gate++;
          if (r.gate % 30 === 0) this.dirty = true;
          if (r.gate >= r.gateNeed) { this.dirty = true; this.h.event(r.owner, { e: 'notice', text: `${r.attackerName} pried your gate open!` }); this.h.event(r.attacker, { e: 'notice', text: 'Gate pried open · now the vault' }); }
        } else if (r.gate > 0) { r.gate = 0; this.dirty = true; }
      }
      const atVault = Math.hypot(ap.wp[0] - L.vault.x, ap.wp[2] - L.vault.z) < RAID.VAULT_REACH && Math.abs(ap.wp[1] - L.vault.y) < 2.5;
      const holding = use && atVault;
      if (holding && this.elapsed(r) >= this.graceS && r.gate >= r.gateNeed) {
        r.hold++;
        if (r.hold % 30 === 0) this.dirty = true;
        if (r.hold >= r.holdNeed) this.succeed(r);
      } else {
        // Notices on pressing Use at a locked vault, at most every 2 s (spamming Use can't flood events).
        const nk = `v:${r.attacker}`; const quiet = t - (this.noticeAt.get(nk) ?? -1e9) < SIM_HZ * 2;
        if (holding && !r.holdingUse && !quiet) {
          this.noticeAt.set(nk, t);
          if (this.elapsed(r) < this.graceS) this.h.event(r.attacker, { e: 'notice', text: `Vault locked · alarm grace ${Math.ceil(this.graceS - this.elapsed(r))} s` });
          else this.h.event(r.attacker, { e: 'notice', text: `The gate is barred · pry it open first (${Math.ceil((r.gateNeed - r.gate) / SIM_HZ)} s at the gate)` });
        }
        if (r.hold > 0) { r.hold = 0; this.dirty = true; }
      }
      r.holdingUse = holding;
    }
    // ---- econ5: owners channelling "Sail home" ----
    for (const [pid, at] of [...this.sailing]) {
      const r = [...this.raids.values()].find((x) => x.owner === pid);
      if (!r || this.h.isDead(pid) || !this.isHuman(pid)) { this.sailing.delete(pid); this.h.event(pid, { e: 'sailHome', state: 'cancel', s: 0 }); continue; }
      if (t < at) continue;
      this.sailing.delete(pid);
      this.h.sailHome(pid);
      this.h.event(pid, { e: 'sailHome', state: 'done', s: 0 });
      this.h.ledger({ k: 'sailHome', who: r.ownerProfile.id, home: r.home });
      this.h.log(`raid: ${r.ownerName} sailed home to defend ${r.home}`);
    }
    if (t % 60 === 0) this.dirty = true; // cooldown counters
  }

  private isHuman(pid: number): boolean { for (const c of this.h.humans()) if (c.pid === pid) return true; return false; }

  private begin(home: string, o: { pid: number; profile: Profile; name: string }, a: { pid: number; profile: Profile; name: string }): void {
    const parts = o.profile.prog?.base ?? { walls: 0, gate: 0, tower: 0, vault: 0 };
    const budget = raidBudget(o.profile.prog, totalValue(o.profile.stash), this.h.nowMs()).budget;
    const r: Raid = {
      home, owner: o.pid, ownerName: o.name, ownerProfile: o.profile, attacker: a.pid, attackerName: a.name, attackerProfile: a.profile, start: this.h.tick(), hold: 0, holdingUse: false,
      holdNeed: Math.round((this.holdS + (RAID.WALL_HOLD_S[parts.walls] ?? 0)) * SIM_HZ), gate: 0, gateNeed: Math.round((RAID.GATE_BREACH_S[parts.gate] ?? 0) * this.breachScale * SIM_HZ), budget,
    };
    if (a.profile.prog) a.profile.prog.shieldOff = true; // raiding drops your own new-player shield
    this.raids.set(home, r); this.dirty = true;
    const L = baseLayout(home)!;
    if (this.h.isDead(o.pid)) this.h.respawnHome(o.pid);
    this.h.event(o.pid, { e: 'raidAlert', home, attacker: a.name, grace: this.graceS });
    if (r.gateNeed) this.h.event(o.pid, { e: 'notice', text: `Your gate holds them ${Math.round(r.gateNeed / SIM_HZ)} s after the grace` });
    this.h.event(a.pid, { e: 'raidStart', home, owner: o.name });
    this.h.eventNear(L.horn[0], L.horn[2], RAID.HORN_R, { e: 'horn', x: L.horn[0], y: L.horn[1], z: L.horn[2] });
    this.h.log(`raid: ${a.name} landed on ${o.name}'s base (${home})`);
  }

  private succeed(r: Raid): void {
    const owner = r.ownerProfile, att = r.attackerProfile;
    // econ5: exactly 30% of the stash value, unless the per-victim daily budget (≤ 30% per 24 h) is smaller.
    const total = totalValue(owner.stash);
    const res = computeRaidTake(owner.stash, total > 0 ? Math.min(RAID.LOSS, r.budget / total) : RAID.LOSS);
    if (owner.prog) { owner.prog.raidTaken.push({ t: this.h.nowMs(), v: res.value }); owner.prog.raidTaken = owner.prog.raidTaken.filter((e) => this.h.nowMs() - e.t < 24 * 3600 * 1000).slice(-10); }
    owner.stash.length = 0; owner.stash.push(...res.keep);
    const overflow = this.h.giveCarried(r.attacker, res.take);
    if (overflow.length) {
      const L = baseLayout(r.home)!; const dock = L.dockyard;
      this.h.dropSack(dock.x, dock.y, dock.z, overflow, `${r.ownerName}'s loot`);
    }
    this.h.log(`raid success: ${r.attackerName} took ${res.value}/${res.total} (target ${res.target}) from ${r.ownerName}; overflow ${overflow.length} stacks`);
    this.h.ledger({ k: 'raid', who: att.id, result: 'success', home: r.home, owner: owner.id, value: res.value, total: res.total, target: res.target, take: res.take, overflow });
    this.end(r, 'success', res.value);
    void att;
  }

  private end(r: Raid, result: 'success' | 'fail', value: number, why?: string): void {
    if (this.raids.get(r.home) !== r) return;
    this.raids.delete(r.home); this.dirty = true;
    if (this.sailing.delete(r.owner)) this.h.event(r.owner, { e: 'sailHome', state: 'cancel', s: 0 });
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
    if (result === 'fail') this.h.ledger({ k: 'raid', who: att.id, result, home: r.home, owner: owner.id, value, ...(why ? { why } : {}) });
  }

  /** Tests / admin. */
  debugEnd(home: string): void { const r = this.raids.get(home); if (r) this.end(r, 'fail', 0, 'admin'); }
}

/** Moving further than this in one tick is a teleport (spawn / respawn / placement), not an arrival. */
const TELEPORT_M = 8;

/** On land (or the dock), not in a boat or swimming. */
function landed(p: PlayerState): boolean { return !p.boat && (p.mode === 'ground' || p.mode === 'climb' || p.mode === 'air'); }
function fmt(s: number): string { const m = Math.floor(s / 60); return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`; }

