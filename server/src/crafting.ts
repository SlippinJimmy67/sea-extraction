/**
 * OWNER: progression worker (round 3). Server side of the meta loop, plugged into GameServer (server/src/game.ts)
 * through a narrow host interface:
 *  - Workbench crafting (stash materials, bench tiers, blueprints, timed job at the bench, rolled weapon mods)
 *  - Dockyard: buy boats along the unlock path, upgrade slots, choose the boat launched at the mooring, free daily
 *    skiff replacement, refuel at home; sunk boats are lost; stolen boats extracted to your dock are yours
 *  - Contracts: starter chain (first 30 minutes) + 3 dailies, rewards straight into the stash
 *  - Blueprints learned when extracted (full-screen card for the finder, server-wide announcement)
 *  - Raids (server/src/raids.ts)
 * Every request is validated here: you must stand at your own station (bench / dockyard / radio) and own the stuff.
 */
import { ITEMS, totalValue, type ItemStack } from '../../shared/items';
import { BOATS, BOAT_TYPES, type BoatType } from '../../shared/boats';
import {
  BOAT_OFFERS, BOAT_SLOTS, CONTRACT_BY_ID, DAILY_POOL, NO_UPGRADES, STARTER, UPGRADE_MAX, boatDef, boatName, boatSlots, contractText, dailyFor, dayKey,
  fuelCap, isReinforced, migrateProfile, packUpgrades, upgradeCost, REFUEL_FULL_S, RAID, raidBudget, shieldLeft,
  type BoatSlot, type ContractEvent, type ContractView, type ProgEvent, type ProgOp, type ProgProfile, type ProgView, type Station,
} from '../../shared/progression';
import { RECIPES, consumeCost, countList, missingFor, recipe, rollMods, BASE_PART_NAME, BENCH_NAME, type Recipe, type BasePart } from '../../shared/crafting';
import { baseLayout, nearStation, syncBaseColliders, clearBaseColliders, STATION_REACH } from '../../shared/baseLayout';
import { lootProvider } from '../../shared/sim/lootSpots';
const extractPointOf = (home: string) => lootProvider().extractPoints().find((e) => e.home === home) ?? null;
import { SIM_HZ, type BoatState } from '../../shared/sim/types';
import type { ServerMsg } from '../../shared/protocol';
import { RaidSystem, type RaidHost } from './raids';
import { addToList } from './inventory';
import type { Profile } from './game';

export interface ProgHost extends RaidHost {
  send(pid: number, m: ServerMsg): void;
  profileOf(pid: number): Profile | null;
  /** The player's own boat launched at their mooring (null if none). */
  homeBoat(pid: number): BoatState | null;
  /** Replace the home boat with the profile's active boat if it is idle at the mooring. Returns false if it can't now. */
  relaunch(pid: number): boolean;
  /** Re-apply upgrades to the live home boat (stats, hull, hold size). */
  refit(pid: number): void;
  rng(): number;
  /** Pirate boat `boatId` was commandeered by this player (0 = not stolen). */
  stolenBy(boatId: number): number;
  /** Forget a stolen pirate boat (claimed). */
  releaseStolen(boatId: number): void;
  boat(id: number): BoatState | undefined;
  /** Anyone seated in or standing on the boat. */
  boatOccupied(id: number): boolean;
  /** Empty the boat's hold (returns its stacks). */
  takeHold(id: number): ItemStack[];
  removeBoat(id: number): void;
}

/** Parts you strip from a stolen boat whose type you already own. */
const SALVAGE: Partial<Record<BoatType, ItemStack[]>> = {
  skiff: [{ id: 'scrap', n: 10 }, { id: 'plank', n: 6 }],
  runner: [{ id: 'scrap', n: 14 }, { id: 'engine_parts', n: 1 }],
  trawler: [{ id: 'scrap', n: 14 }, { id: 'plank', n: 10 }, { id: 'cloth', n: 4 }],
  tug: [{ id: 'scrap', n: 20 }, { id: 'engine_parts', n: 2 }],
};

interface Job { pid: number; recipe: Recipe; done: number; total: number; }
/** econ5: station request limits (per player): burst, refill per second, double-send window (s). */
export const OP_BURST = 6;
export const OP_RATE = 3;
export const OP_DUP_S = 0.4;

/** A boat type taken home (e.g. a stolen pirate boat unloaded at your dock): it's yours now. Returns true if new. */
export function onBoatExtracted(profile: Profile, boatType: BoatType): boolean {
  migrateProfile(profile);
  const prog = profile.prog!;
  if (boatType === 'raft' || prog.boats[boatType]) return false;
  prog.boats[boatType] = { up: { ...NO_UPGRADES } };
  if (!prog.unlocked.includes(boatType)) prog.unlocked = BOAT_TYPES.filter((t) => t === boatType || prog.unlocked.includes(t));
  profile.boats = [...prog.unlocked];
  return true;
}

export class ProgressionServer {
  readonly raids: RaidSystem;
  private jobs = new Map<number, Job>();
  private pending = new Map<number, ProgEvent[]>();
  private viewDirty = new Set<number>();
  private lastVault = new Map<number, string>();
  /** Claimed stolen boats waiting for everyone to step off before they're hauled into the dockyard: boat → pid. */
  private hauling = new Map<number, number>();
  /** Wall-clock skew for tests (cooldowns, daily rollover). */
  skewMs = 0;

  constructor(private h: ProgHost) {
    this.raids = new RaidSystem(h);
  }

  // ───────────────────────── lifecycle hooks (called from game.ts) ─────────────────────────
  /** Profile loaded (join): migrate to the current schema, roll today's dailies. */
  prepare(profile: Profile): void { migrateProfile(profile); this.rollDaily(profile); }
  joined(pid: number): void { this.viewDirty.add(pid); this.raids.dirty = true; const b = this.buckets.get(pid); if (b) b.lastN = 0; /* econ5: new connection, new sequence */ }
  left(pid: number): void { this.cancelJob(pid, true); this.raids.dirty = true; this.lastVault.delete(pid); this.buckets.delete(pid); }

  onInput(pid: number, btn: number, useBit: number): void { this.raids.onInput(pid, btn, useBit); }
  onDamage(victim: number): void { this.raids.onDamage(victim); }

  /** E with no loot target: open a progression station you stand at. */
  onUse(pid: number): void {
    const st = this.stationAt(pid); if (!st) return;
    this.h.send(pid, { t: 'prog', view: this.view(pid)!, open: st });
  }

  /**
   * A player died. If they were raiding, their gear goes to the defender's stash (raid fails) and this returns true
   * (`strip` takes the dead player's carried stacks). Also cancels crafting and counts contract kills.
   */
  onKill(pid: number, by: number, victimIsNpc: boolean, strip: () => ItemStack[]): boolean {
    this.cancelJob(pid, true);
    if (by && by !== pid) this.event(by, { k: 'kill', npc: victimIsNpc });
    const d = this.raids.onDeath(pid);
    if (!d) return false;
    const items = strip();
    for (const s of items) addToList(d.profile.stash, s);
    d.finish(totalValue(items));
    return true;
  }

  /** A boat was sunk (hull 0). If it was someone's home boat, it is lost (the raft is always free). */
  onBoatSunk(b: BoatState, ownerPid: number): void {
    const prof = this.h.profileOf(ownerPid); if (!prof?.prog) return;
    if (this.h.homeBoat(ownerPid)?.id !== b.id) return;
    const prog = prof.prog;
    if (b.type === 'raft') { delete prog.boats.raft; this.notice(ownerPid, 'Your raft went down. Another one is always tied up at home.'); }
    else {
      delete prog.boats[b.type];
      if (prog.active === b.type) prog.active = 'raft';
      this.notice(ownerPid, `Your ${BOATS[b.type].name} sank with her upgrades.${b.type === 'skiff' && this.freeSkiff(prog) ? ' A free replacement skiff waits at your dockyard (once a day).' : ''}`);
    }
    this.h.save(prof); this.viewDirty.add(ownerPid);
  }

  /**
   * Unload at your dock finished. Learns blueprints now safe in the stash, counts contracts, and takes ownership of
   * a non-home boat you stand on (stolen pirate boat brought home).
   */
  onUnload(pid: number, moved: ItemStack[], value: number, boatUnderfoot: BoatState | null): void {
    const prof = this.h.profileOf(pid); if (!prof?.prog) return;
    const prog = prof.prog;
    // Blueprints: learned on extraction (consumed); duplicates stay in the stash as trade value.
    for (let i = prof.stash.length - 1; i >= 0; i--) {
      const s = prof.stash[i]; if (ITEMS[s.id]?.category !== 'blueprint' || prog.learned.includes(s.id)) continue;
      prog.learned.push(s.id);
      s.n -= 1; if (s.n <= 0) prof.stash.splice(i, 1);
      const name = ITEMS[s.id].name;
      for (const c of this.h.humans()) this.push(c.pid, { e: 'blueprint', id: s.id, by: prof.name, mine: c.pid === pid });
      this.h.log(`blueprint learned: ${prof.name} ${name}`);
    }
    if (value > prog.bestTrip) prog.bestTrip = value;
    this.event(pid, { k: 'extract', value, items: moved });
    this.h.save(prof); this.viewDirty.add(pid); this.h.stashChanged(pid);
    if (boatUnderfoot) this.checkClaim(pid, boatUnderfoot);
  }

  /**
   * A pirate boat this player commandeered is at their own dock: it's theirs. A new type is unlocked at the dockyard
   * (full-screen "Boat claimed" card + server-wide announcement); a type they already own is stripped for parts.
   * Either way the boat is hauled into the dockyard (removed) once everyone has stepped off; its hold goes to the stash.
   */
  checkClaim(pid: number, b: BoatState): void {
    if (this.hauling.has(b.id) || this.h.stolenBy(b.id) !== pid || this.h.homeBoat(pid)?.id === b.id) return;
    const prof = this.h.profileOf(pid); if (!prof?.prog) return;
    // At the dock end or the mooring beside it (a bit wider than the unload circle: a long hull noses in).
    const ex = extractPointOf(prof.home); if (!ex || Math.hypot(b.x - ex.x, b.z - ex.z) > ex.r + 8) return;
    this.h.releaseStolen(b.id);
    this.hauling.set(b.id, pid);
    const fresh = onBoatExtracted(prof, b.type);
    const salvage = fresh ? [] : (SALVAGE[b.type] ?? [{ id: 'scrap', n: 8 }]).map((s) => ({ ...s }));
    for (const s of salvage) addToList(prof.stash, s);
    for (const c of this.h.humans()) this.push(c.pid, { e: 'boatClaimed', type: b.type, by: prof.name, mine: c.pid === pid, fresh, salvage });
    this.h.save(prof); this.viewDirty.add(pid); this.h.stashChanged(pid);
    this.h.log(`boat claimed: ${prof.name} ${b.type}${fresh ? ' (unlocked)' : ' (salvaged)'}`);
    this.h.ledger({ k: 'boatClaim', who: prof.id, type: b.type, fresh, salvage }); // econ5
  }

  /** The stash changed (inventory moves at the stash): refresh counts shown at the bench / dockyard. */
  stashTouched(pid: number): void { this.viewDirty.add(pid); }
  onSearch(pid: number, island: string, tier?: number): void { this.event(pid, { k: 'search', island, ...(tier !== undefined ? { tier } : {}) }); }

  /** Boat launched at the mooring for this profile (spawn). */
  spawnType(profile: Profile): BoatType {
    const prog = profile.prog; if (!prog) return 'raft';
    return prog.active !== 'raft' && prog.boats[prog.active] ? prog.active : 'raft';
  }
  /** Apply a profile's upgrades + a full tank to a freshly launched home boat. */
  fit(b: BoatState, profile: Profile): void {
    const o = profile.prog?.boats[b.type];
    b.up = o ? packUpgrades(o.up) : 0; if (!b.up) delete b.up;
    const def = boatDef(b);
    b.hull = def.hull;
    if (def.motor) { const cap = fuelCap(b.type, b.up); b.fuel = Math.min(cap, o?.fuel ?? cap); } else delete b.fuel;
  }
  /** Remember the live home boat's tank on the profile (relaunch / reconnect keep it). */
  storeFuel(b: BoatState, profile: Profile): void {
    const o = profile.prog?.boats[b.type]; if (!o || b.fuel === undefined) return;
    o.fuel = Math.round(b.fuel);
  }

  // ───────────────────────── requests ─────────────────────────
  onOp(pid: number, op: ProgOp): void {
    if (!op || typeof op !== 'object') return;
    const prof = this.h.profileOf(pid); if (!prof?.prog) return;
    const err = (text: string) => this.push(pid, { e: 'error', text });
    if (!this.admit(pid, op)) return; // econ5: rate limit + idempotence
    switch (op.k) {
      case 'open': {
        if (op.station !== 'bench' && op.station !== 'dockyard' && op.station !== 'radio') return;
        if (this.stationAt(pid) !== op.station) return err('Too far away');
        this.h.send(pid, { t: 'prog', view: this.view(pid)!, open: op.station });
        return;
      }
      case 'craft': {
        if (this.stationAt(pid) !== 'bench') return err('Stand at your workbench');
        if (this.jobs.has(pid)) return err('Already crafting');
        const r = recipe(op.recipe); if (!r) return;
        const miss = missingFor(r, prof.stash, prof.prog);
        if (miss.length) return err(`Missing: ${miss.join(', ')}`);
        if (!consumeCost(prof.stash, r.cost)) return err('Missing materials');
        const t = this.h.tick();
        this.jobs.set(pid, { pid, recipe: r, done: t + Math.round(r.time * SIM_HZ), total: r.time });
        this.h.ledger({ k: 'craft', who: prof.id, phase: 'start', recipe: r.id, cost: r.cost }); // econ5
        this.h.save(prof); this.viewDirty.add(pid); this.h.stashChanged(pid);
        return;
      }
      case 'buyBoat': {
        if (this.stationAt(pid) !== 'dockyard') return err('Stand at your dockyard');
        const t = op.type; if (t === 'raft' || !BOAT_TYPES.includes(t)) return;
        const why = this.boatLocked(prof.prog, t); if (why) return err(why);
        const offer = BOAT_OFFERS[t];
        const miss = offer.cost.filter((c) => countList(prof.stash, c.id) < c.n).map((c) => `${c.n - countList(prof.stash, c.id)} ${ITEMS[c.id].name}`);
        if (miss.length) return err(`Missing: ${miss.join(', ')}`);
        consumeCost(prof.stash, offer.cost);
        this.h.ledger({ k: 'buyBoat', who: prof.id, type: t, cost: offer.cost }); // econ5
        prof.prog.boats[t] = { up: { ...NO_UPGRADES } };
        if (!prof.prog.unlocked.includes(t)) prof.prog.unlocked = BOAT_TYPES.filter((x) => x === t || prof.prog!.unlocked.includes(x));
        prof.boats = [...prof.prog.unlocked];
        prof.prog.active = t;
        this.push(pid, { e: 'bought', type: t });
        this.event(pid, { k: 'buyBoat', type: t });
        this.afterBoatChange(pid, prof);
        return;
      }
      case 'upgrade': {
        if (this.stationAt(pid) !== 'dockyard') return err('Stand at your dockyard');
        const t = op.type; if (!BOAT_TYPES.includes(t) || !(BOAT_SLOTS as string[]).includes(op.slot)) return;
        if (t !== 'raft' && !prof.prog.boats[t]) return err(`You don't own a ${BOATS[t].name}`);
        if (!boatSlots(t).includes(op.slot)) return err(`The ${BOATS[t].name} has no ${op.slot}`);
        const owned = prof.prog.boats[t] ?? { up: { ...NO_UPGRADES } };
        const lvl = owned.up[op.slot];
        if (lvl >= UPGRADE_MAX) return err('Already maxed');
        const cost = upgradeCost(t, op.slot, lvl + 1);
        const miss = cost.filter((c) => countList(prof.stash, c.id) < c.n).map((c) => `${c.n - countList(prof.stash, c.id)} ${ITEMS[c.id].name}`);
        if (miss.length) return err(`Missing: ${miss.join(', ')}`);
        consumeCost(prof.stash, cost);
        this.h.ledger({ k: 'upgrade', who: prof.id, type: t, slot: op.slot, level: lvl + 1, cost }); // econ5
        owned.up[op.slot] = lvl + 1; prof.prog.boats[t] = owned;
        this.push(pid, { e: 'upgraded', type: t, slot: op.slot, level: lvl + 1 });
        this.event(pid, { k: 'upgrade' });
        if (this.h.homeBoat(pid)?.type === t) this.h.refit(pid);
        this.h.save(prof); this.viewDirty.add(pid); this.h.stashChanged(pid);
        return;
      }
      case 'setActive': {
        if (this.stationAt(pid) !== 'dockyard') return err('Stand at your dockyard');
        const t = op.type; if (!BOAT_TYPES.includes(t)) return;
        if (t !== 'raft' && !prof.prog.boats[t]) return err(`You don't own a ${BOATS[t].name}`);
        prof.prog.active = t;
        this.afterBoatChange(pid, prof);
        return;
      }
      case 'claim': {
        if (this.stationAt(pid) !== 'radio') return err('Claim rewards at your radio board');
        if (typeof op.id !== 'string') return;
        this.claim(pid, prof, op.id);
        return;
      }
      case 'sailHome': { // econ5: raid alarm → channel home (raids.ts)
        const e = this.raids.sailHome(pid, op.cancel === true); if (e) err(e);
        return;
      }
      case 'freeSkiff': {
        if (this.stationAt(pid) !== 'dockyard') return err('Stand at your dockyard');
        if (!this.freeSkiff(prof.prog)) return err('No free skiff today');
        prof.prog.boats.skiff = { up: { ...NO_UPGRADES } }; prof.prog.freeSkiffDay = dayKey(this.now());
        prof.prog.active = 'skiff';
        this.notice(pid, 'Replacement skiff delivered. Next free one tomorrow.');
        this.afterBoatChange(pid, prof);
        return;
      }
    }
  }

  // ───────────────────────── econ5: request hygiene ─────────────────────────
  /** Per-player token bucket for station requests: OP_BURST at once, refilling OP_RATE per second. */
  private buckets = new Map<number, { tokens: number; at: number; lastN: number; lastKey: string; lastKeyAt: number; warnAt: number }>();
  /** Dropped requests (tests / logs). */
  dropped = 0;
  /**
   * Admit a request: (1) a client sequence number `n`, when present, must increase (replays / duplicates dropped);
   * (2) the same one-shot purchase (buy / upgrade / claim) repeated within OP_DUP_S is a double-send and dropped (one click = one upgrade);
   * (3) a token bucket caps spam (OP_BURST, OP_RATE/s). 'open' is cheap but still counts.
   */
  private admit(pid: number, op: ProgOp): boolean {
    const t = this.h.tick();
    let b = this.buckets.get(pid);
    if (!b) this.buckets.set(pid, (b = { tokens: OP_BURST, at: t, lastN: 0, lastKey: '', lastKeyAt: -1e9, warnAt: -1e9 }));
    b.tokens = Math.min(OP_BURST, b.tokens + ((t - b.at) / SIM_HZ) * OP_RATE); b.at = t;
    if (typeof op.n === 'number' && Number.isFinite(op.n)) { if (op.n <= b.lastN) { this.dropped++; return false; } b.lastN = op.n; }
    if (op.k === 'buyBoat' || op.k === 'upgrade' || op.k === 'claim' || op.k === 'freeSkiff') { // one-shot purchases (crafts queue on purpose)
      const key = JSON.stringify({ ...op, n: undefined });
      if (key === b.lastKey && t - b.lastKeyAt < OP_DUP_S * SIM_HZ) { this.dropped++; return false; }
      b.lastKey = key; b.lastKeyAt = t;
    }
    if (b.tokens < 1) {
      this.dropped++;
      if (t - b.warnAt > SIM_HZ * 3) { b.warnAt = t; this.push(pid, { e: 'error', text: 'Slow down' }); }
      return false;
    }
    b.tokens -= 1;
    return true;
  }

  private afterBoatChange(pid: number, prof: Profile): void {
    if (!this.h.relaunch(pid)) this.notice(pid, `${BOATS[prof.prog!.active].name} will be at your mooring when your boat is back and empty.`);
    this.h.save(prof); this.viewDirty.add(pid); this.h.stashChanged(pid);
  }

  /** Why a boat can't be bought ('' = can). */
  boatLocked(prog: ProgProfile, t: BoatType): string {
    if (t === 'raft') return 'Always free';
    if (prog.boats[t]) return 'Already owned';
    if (t === 'skiff') return '';
    if (t === 'runner' || t === 'trawler') {
      const sk = prog.boats.skiff; const past = prog.unlocked.some((x) => x === 'runner' || x === 'trawler' || x === 'tug');
      if (!past && !(sk && isReinforced('skiff', sk.up))) return 'Needs a Reinforced Skiff (plating + cargo upgrades)';
      if (prog.bench < 2) return 'Needs the Brass bench';
      return '';
    }
    if (!prog.unlocked.some((x) => x === 'runner' || x === 'trawler')) return 'Needs a Runner or Trawler first';
    if (prog.bench < 3) return 'Needs the Rig-alloy bench';
    return '';
  }
  private freeSkiff(prog: ProgProfile): boolean { return prog.unlocked.includes('skiff') && !prog.boats.skiff && prog.freeSkiffDay !== dayKey(this.now()); }

  // ───────────────────────── tick ─────────────────────────
  step(): void {
    const t = this.h.tick();
    // Crafting jobs: finish at the bench (walk away → cancelled, refunded).
    for (const j of [...this.jobs.values()]) {
      const prof = this.h.profileOf(j.pid);
      if (!prof?.prog) { this.jobs.delete(j.pid); continue; }
      const L = baseLayout(prof.home); const pp = this.h.pos(j.pid);
      if (!L || !pp || !nearStation(L.bench, pp.wp[0], pp.wp[1], pp.wp[2], STATION_REACH + 3.5)) { this.cancelJob(j.pid, true); this.notice(j.pid, 'Crafting cancelled: you left the bench. Materials returned.'); continue; }
      if (t >= j.done) this.finishJob(j, prof);
    }
    this.raids.step();
    // econ5: play time (new-player shield: 3 h or the Brass bench, whichever first).
    if (t % SIM_HZ === 0) for (const c of this.h.humans()) {
      const pr = c.profile.prog; if (!pr || !this.h.online(c.pid)) continue;
      const had = shieldLeft(pr) > 0; pr.playS++;
      if (had && shieldLeft(pr) <= 0) { this.notice(c.pid, 'Your new-player shield is down: your base can be raided while you are online'); this.raids.dirty = true; this.viewDirty.add(c.pid); this.h.save(c.profile); }
      else if (pr.playS % 60 === 0) this.viewDirty.add(c.pid);
    }
    // Stolen pirate boats brought to your own dock: claim them (unlock the type), haul them in once empty.
    if (t % 15 === 0) {
      for (const c of this.h.humans()) {
        const pp = this.h.pos(c.pid); if (!pp?.p.boat) continue;
        const b = this.h.boat(pp.p.boat); if (b) this.checkClaim(c.pid, b);
      }
      for (const [id, pid] of [...this.hauling]) {
        const b = this.h.boat(id); if (!b) { this.hauling.delete(id); continue; }
        if (this.h.boatOccupied(id)) continue;
        this.hauling.delete(id);
        const prof = this.h.profileOf(pid); const cargo = this.h.takeHold(id);
        if (prof && cargo.length) {
          for (const s of cargo) addToList(prof.stash, s);
          this.notice(pid, `Cargo from the ${BOATS[b.type].name} (value ${totalValue(cargo)}) moved into your stash.`);
          this.h.save(prof); this.viewDirty.add(pid); this.h.stashChanged(pid);
        }
        this.h.removeBoat(id);
      }
    }
    // Refuel motor boats tied up at your own dock: free but slow (empty → full in REFUEL_FULL_S), and the tank level is
    // kept on the profile so relaunching or reconnecting never hands out a free full tank.
    if (t % 30 === 0) {
      for (const c of this.h.humans()) {
        const b = this.h.homeBoat(c.pid); if (!b || b.fuel === undefined) continue;
        const cap = fuelCap(b.type, b.up);
        const ex = extractPointOf(c.profile.home);
        if (b.fuel < cap && ex && Math.hypot(b.x - ex.x, b.z - ex.z) < ex.r + 8) b.fuel = Math.min(cap, b.fuel + (cap / REFUEL_FULL_S) * 0.5);
        this.storeFuel(b, c.profile);
      }
    }
    // Bases: ray blockers for built walls / gate (cover), broadcast states.
    if (this.raids.dirty && t % 6 === 0) {
      this.raids.dirty = false;
      const bases = this.raids.views();
      this.syncBlockers(bases.map((b) => ({ home: b.home, parts: b.parts })));
      for (const c of this.h.humans()) this.h.send(c.pid, { t: 'prog', bases });
    }
    // Vault progress for raiders, views, events.
    for (const c of this.h.humans()) {
      if (t % 6 === 0) {
        const v = this.raids.vaultOf(c.pid); const key = v ? `${v.home}:${v.p.toFixed(2)}` : '';
        if (key !== (this.lastVault.get(c.pid) ?? '')) { this.lastVault.set(c.pid, key); this.h.send(c.pid, { t: 'prog', vault: v }); }
      }
      const ev = this.pending.get(c.pid);
      const dirty = this.viewDirty.has(c.pid);
      if (ev?.length || dirty) {
        this.pending.delete(c.pid); this.viewDirty.delete(c.pid);
        this.h.send(c.pid, { t: 'prog', ...(dirty ? { view: this.view(c.pid)! } : {}), ...(ev?.length ? { ev } : {}) });
      }
    }
  }

  /** Built walls / gate become solid structure (movement + bullets) in the shared static world. */
  private syncBlockers(list: { home: string; parts: Record<string, number> }[]): void {
    for (const b of list) syncBaseColliders(b.home, b.parts as Record<BasePart, number>);
  }
  /** Unregister all base colliders (server shutdown / tests creating many servers). */
  dispose(): void { clearBaseColliders(); }

  private finishJob(j: Job, prof: Profile): void {
    this.jobs.delete(j.pid);
    const prog = prof.prog!; const r = j.recipe; const out = r.out;
    let made: ItemStack | undefined;
    if (out.kind === 'item') {
      const def = ITEMS[out.id];
      made = { id: out.id, n: out.n };
      if (def.weapon) { made.m = 0; const mods = rollMods(out.id, () => this.h.rng()); if (mods.length) made.mods = mods; }
      addToList(prof.stash, made);
    } else if (out.kind === 'bench') {
      const shielded = shieldLeft(prog) > 0;
      prog.bench = Math.max(prog.bench, out.level);
      if (shielded && shieldLeft(prog) <= 0) { this.notice(j.pid, 'Brass bench built: your new-player shield is down'); this.raids.dirty = true; } // econ5
      this.notice(j.pid, `${BENCH_NAME[out.level]} built: tier ${out.level} recipes unlocked`);
    } else {
      prog.base[out.part] = Math.max(prog.base[out.part], out.level);
      this.raids.dirty = true;
      this.notice(j.pid, `${BASE_PART_NAME[out.part]} level ${out.level} built`);
      this.event(j.pid, { k: 'build', recipe: r.id });
    }
    this.push(j.pid, { e: 'crafted', recipe: r.id, ...(made ? { item: made } : {}) });
    this.event(j.pid, { k: 'craft', recipe: r.id, cat: r.cat });
    this.h.save(prof); this.viewDirty.add(j.pid); this.h.stashChanged(j.pid);
    this.h.log(`craft ${prof.name}: ${r.id}${made?.mods ? ` [${made.mods.join(', ')}]` : ''}`);
    this.h.ledger({ k: 'craft', who: prof.id, phase: 'done', recipe: r.id, ...(made ? { made } : {}) }); // econ5
  }

  private cancelJob(pid: number, refund: boolean): void {
    const j = this.jobs.get(pid); if (!j) return;
    this.jobs.delete(pid);
    const prof = this.h.profileOf(pid);
    if (refund && prof) { for (const k of j.recipe.cost) addToList(prof.stash, { ...k }); this.h.save(prof); this.viewDirty.add(pid); this.h.stashChanged(pid); this.h.ledger({ k: 'craft', who: prof.id, phase: 'refund', recipe: j.recipe.id, cost: j.recipe.cost }); }
  }

  // ───────────────────────── contracts ─────────────────────────
  private now(): number { return this.h.nowMs(); }
  private rollDaily(prof: Profile): void {
    const prog = prof.prog!; const day = dayKey(this.now());
    if (prog.daily.day === day) return;
    // Yesterday's finished-but-unclaimed dailies keep their reward waiting at the radio board.
    for (const c of prog.daily.list) {
      const d = CONTRACT_BY_ID.get(c.id);
      if (c.done && !c.claimed && d) prog.claims.push({ id: `${prog.daily.day}:${c.id}`, title: d.title, reward: d.reward.map((r) => ({ ...r })) });
    }
    prog.daily = { day, list: dailyFor(day, prof.id).map((id) => ({ id, prog: 0, done: false, claimed: false })) };
  }

  /**
   * Feed a gameplay event into the starter chain + dailies. A completed contract's reward waits at the radio board
   * until claimed there (the chain moves on to its next step right away).
   */
  event(pid: number, e: ContractEvent): void {
    const prof = this.h.profileOf(pid); if (!prof?.prog) return;
    const prog = prof.prog; let changed = false;
    this.rollDaily(prof);
    const ready = (title: string, reward: ItemStack[]) => this.push(pid, { e: 'contract', title: contractText(title, prof.home), reward, ready: true });
    const step = STARTER[prog.chain];
    if (step) {
      const n = step.count(e, prof.home);
      if (n > 0) {
        prog.chainProg += n; changed = true;
        if (prog.chainProg >= step.goal) {
          prog.chain++; prog.chainProg = 0;
          prog.claims.push({ id: step.id, title: contractText(step.title, prof.home), reward: step.reward.map((r) => ({ ...r })) });
          ready(step.title, step.reward);
        }
      }
    }
    for (const c of prog.daily.list) {
      if (c.done) continue;
      const def = CONTRACT_BY_ID.get(c.id); if (!def) continue;
      const n = def.count(e, prof.home); if (n <= 0) continue;
      c.prog = Math.min(def.goal, c.prog + n); changed = true;
      if (c.prog >= def.goal) { c.done = true; c.claimed = false; ready(def.title, def.reward); }
    }
    if (changed) { this.h.save(prof); this.viewDirty.add(pid); }
  }

  /** Radio board "Claim": pay a completed contract's reward into the stash. */
  private claim(pid: number, prof: Profile, id: string): void {
    const prog = prof.prog!;
    let title = ''; let reward: ItemStack[] | null = null;
    const ci = prog.claims.findIndex((c) => c.id === id);
    if (ci >= 0) { ({ title, reward } = prog.claims[ci]); prog.claims.splice(ci, 1); }
    else {
      const c = prog.daily.list.find((x) => x.id === id && x.done && !x.claimed); const d = c && CONTRACT_BY_ID.get(c.id);
      if (!c || !d) return this.push(pid, { e: 'error', text: 'Nothing to claim' });
      c.claimed = true; title = d.title; reward = d.reward;
    }
    for (const s of reward) addToList(prof.stash, { ...s });
    this.h.ledger({ k: 'claim', who: prof.id, id, reward }); // econ5
    this.push(pid, { e: 'contract', title: contractText(title, prof.home), reward });
    this.h.save(prof); this.viewDirty.add(pid); this.h.stashChanged(pid);
  }

  // ───────────────────────── views ─────────────────────────
  pushEvent(pid: number, ev: ProgEvent): void { this.push(pid, ev); }
  private push(pid: number, ev: ProgEvent): void { let a = this.pending.get(pid); if (!a) this.pending.set(pid, (a = [])); a.push(ev); }
  private notice(pid: number, text: string): void { this.push(pid, { e: 'notice', text }); }

  /** Which of your own stations you stand at (server-side distance check). */
  stationAt(pid: number): Station | null {
    const prof = this.h.profileOf(pid); const pp = this.h.pos(pid);
    if (!prof || !pp || pp.p.hp <= 0 || pp.p.mode === 'seat') return null;
    const L = baseLayout(prof.home); if (!L) return null;
    const [x, y, z] = pp.wp;
    if (nearStation(L.bench, x, y, z)) return 'bench';
    if (nearStation(L.dockyard, x, y, z)) return 'dockyard';
    if (nearStation(L.radio, x, y, z)) return 'radio';
    return null;
  }

  view(pid: number): ProgView | null {
    const prof = this.h.profileOf(pid); if (!prof?.prog) return null;
    const prog = prof.prog;
    this.rollDaily(prof);
    const contracts: ContractView[] = [];
    for (const c of prog.claims) contracts.push({ id: c.id, title: c.title, desc: 'Complete · reward waiting', prog: 1, goal: 1, done: true, claimed: false, reward: c.reward, daily: false });
    const step = STARTER[prog.chain];
    if (step) contracts.push({ id: step.id, title: contractText(step.title, prof.home), desc: contractText(step.desc, prof.home), prog: prog.chainProg, goal: step.goal, done: false, claimed: false, reward: step.reward, daily: false });
    for (const c of prog.daily.list) {
      const d = DAILY_POOL.find((x) => x.id === c.id); if (!d) continue;
      contracts.push({ id: c.id, title: d.title, desc: d.desc, prog: c.prog, goal: d.goal, done: c.done, claimed: c.claimed, reward: d.reward, daily: true });
    }
    const j = this.jobs.get(pid);
    return {
      bench: prog.bench, learned: [...prog.learned], boats: structuredClone(prog.boats), unlocked: [...prog.unlocked], active: prog.active,
      freeSkiff: this.freeSkiff(prog), base: { ...prog.base }, raidLog: prog.raidLog.slice(-12), contracts,
      job: j ? { recipe: j.recipe.id, t: Math.max(0, (j.done - this.h.tick()) / SIM_HZ), total: j.total } : null,
      next: this.nextUnlock(prof), bestTrip: prog.bestTrip, cooldown: Math.ceil(this.raids.cooldownLeft(prof.home, prof)),
      have: Object.fromEntries([...new Set(prof.stash.map((s) => s.id))].map((id) => [id, countList(prof.stash, id)])), stashValue: totalValue(prof.stash),
      raidGuard: (() => { const b = raidBudget(prog, totalValue(prof.stash), this.now()); return { shieldS: Math.ceil(shieldLeft(prog)), raids: b.raids, maxRaids: RAID.DAILY_RAIDS, budget: b.budget, capped: b.capped }; })(), // econ5
    };
  }

  /** "Next unlock: Reinforced Skiff · 3/5 Engine Parts" (the scarcest ingredient of the next step on the boat path). */
  nextUnlock(prof: Profile): ProgView['next'] {
    const prog = prof.prog!; const stash = prof.stash;
    let label = ''; let cost: ItemStack[] = [];
    const sk = prog.boats.skiff;
    if (!prog.unlocked.includes('skiff')) { label = 'Patchwork Skiff'; cost = BOAT_OFFERS.skiff.cost; }
    else if (sk && !isReinforced('skiff', sk.up) && !prog.unlocked.some((t) => t === 'runner' || t === 'trawler')) {
      const slot: BoatSlot = sk.up.plating < 1 ? 'plating' : 'cargo';
      label = 'Reinforced Skiff'; cost = upgradeCost('skiff', slot, 1);
    } else if (prog.bench < 2) { label = 'Brass bench'; cost = RECIPES.find((r) => r.id === 'bench_2')!.cost; }
    else if (!prog.unlocked.some((t) => t === 'runner' || t === 'trawler')) { label = 'Runner'; cost = BOAT_OFFERS.runner.cost; }
    else if (prog.bench < 3) { label = 'Rig-alloy bench'; cost = RECIPES.find((r) => r.id === 'bench_3')!.cost; }
    else if (!prog.unlocked.includes('tug')) { label = 'Ironclad Tug'; cost = BOAT_OFFERS.tug.cost; }
    else return null;
    let worst: ItemStack | null = null; let wr = 2;
    for (const c of cost) { const r = Math.min(1, countList(stash, c.id) / c.n); if (r < wr) { wr = r; worst = c; } }
    if (!worst) return null;
    return { label, have: Math.min(worst.n, countList(stash, worst.id)), need: worst.n, item: ITEMS[worst.id].name };
  }

  /** Display name of the player's active boat (HUD / tests). */
  activeName(prof: Profile): string { const p = prof.prog!; return boatName(p.active, p.boats[p.active]?.up ?? NO_UPGRADES); }
  craftingJob(pid: number): Job | undefined { return this.jobs.get(pid); }
  relaunchHome(pid: number): boolean { return this.h.relaunch(pid); }
}
