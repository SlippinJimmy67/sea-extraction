/**
 * OWNER: progression worker (round 3). The meta loop's shared data: persistent progression profile (schema +
 * migration), boat unlock path + upgrades (stats compatible with shared/boats.ts), fuel, contracts, raid rules,
 * and the progression protocol payloads (carried by the single `prog` message pair in shared/protocol.ts).
 *
 * Pure TS: imported by the server (authority), the client UI and the sim (`boatDef` for per-boat upgraded stats).
 */
import { BOATS, BOAT_TYPES, type BoatDef, type BoatType } from './boats';
import { ITEMS, type ItemStack } from './items';
import { ISLANDS } from './world';
import { BASE_PARTS, usedIn, type BasePart } from './crafting';
import { RAID_LOSS_FRACTION } from './constants';

// ───────────────────────── raid rules (GDD §8) ─────────────────────────
export const RAID = {
  /** Fraction of the owner's total stash value the raider takes (owner's rule: 30%). */
  LOSS: RAID_LOSS_FRACTION,
  /** Seconds after the alarm before the vault can be touched. */
  GRACE_S: 15,
  /** Seconds of uninterrupted hold at the vault. */
  HOLD_S: 45,
  /** Raid fails after this long (s). */
  TIMEOUT_S: 300,
  /** Per-base cooldown after any raid (s). */
  COOLDOWN_S: 20 * 60,
  /** Plot radius around the homestead island centre (m): landing inside = raid, leaving = fail. Covers the dock. */
  PLOT_R: 56,
  /** Fog dome radius of a warded (owner offline) base. */
  WARD_R: 60,
  /** Vault reach (m, from the stash chest). */
  VAULT_REACH: 2.8,
  /** Alarm horn audible radius (m). */
  HORN_R: 320,
  // ---- econ5: raid fairness (critique round 3 §11) ----
  /** Successful raids a victim can suffer per rolling 24 h. */
  DAILY_RAIDS: 2,
  /** Total take per victim per rolling 24 h, as a fraction of (stash now + already taken): 30% a day, not per raid. */
  DAILY_LOSS: RAID_LOSS_FRACTION,
  /** Below this much value left in the daily budget the base counts as raid-capped. */
  MIN_BUDGET: 10,
  /** New-player shield: no raids on you until the Brass bench or this much play time (s). Raiding drops it. */
  SHIELD_PLAY_S: 3 * 3600,
  /** "Sail home" on a raid alarm: channel (s), interrupted by any hit; only from farther out than SAIL_HOME_MIN_M. */
  SAIL_HOME_S: 10,
  SAIL_HOME_MIN_M: 120,
  /** Pry Bar (crafted, 10 scrap) carried and used up to start a raid. */
  PRY_BAR: 'pry_bar',
  /** Gate level → seconds of prying (Use at the gate) before the vault can be touched. */
  GATE_BREACH_S: [0, 10, 20, 30],
  /** Wall level → extra seconds on the vault hold. */
  WALL_HOLD_S: [0, 5, 10, 15],
  /** Gate reach (m) for prying. */
  GATE_REACH: 3.6,
} as const;

/** Seconds of new-player shield left (0 = raidable): ends at the Brass bench, after SHIELD_PLAY_S, or by raiding. */
export function shieldLeft(prog: Pick<ProgProfile, 'bench' | 'playS' | 'shieldOff'> | undefined): number {
  if (!prog || prog.shieldOff || prog.bench >= 2) return 0;
  return Math.max(0, RAID.SHIELD_PLAY_S - prog.playS);
}
/**
 * Per-victim daily cap (rolling 24 h): successful raids suffered, value already taken, and the value still at risk
 * today (`budget` = 30% of (stash now + taken) − taken). `capped`: no more raids today.
 */
export function raidBudget(prog: Pick<ProgProfile, 'raidTaken'> | undefined, stashValue: number, nowMs: number): { raids: number; taken: number; budget: number; capped: boolean } {
  const recent = (prog?.raidTaken ?? []).filter((e) => nowMs - e.t < 24 * 3600 * 1000);
  const taken = recent.reduce((a, e) => a + e.v, 0);
  const budget = Math.max(0, Math.round(RAID.DAILY_LOSS * (stashValue + taken)) - taken);
  return { raids: recent.length, taken, budget, capped: recent.length >= RAID.DAILY_RAIDS || budget < RAID.MIN_BUDGET };
}

// ───────────────────────── boats: unlock path + upgrades ─────────────────────────
export type BoatSlot = 'engine' | 'plating' | 'cargo' | 'tank';
export const BOAT_SLOTS: BoatSlot[] = ['engine', 'plating', 'cargo', 'tank'];
export const SLOT_NAME: Record<BoatSlot, string> = { engine: 'Engine', plating: 'Hull plating', cargo: 'Cargo hold', tank: 'Fuel tank' };
export const UPGRADE_MAX = 3;
export type Upgrades = Record<BoatSlot, number>;
export const NO_UPGRADES: Upgrades = { engine: 0, plating: 0, cargo: 0, tank: 0 };

/** Which slots a boat type can take (the raft has no motor: no engine / fuel tank). */
export function boatSlots(t: BoatType): BoatSlot[] { return BOATS[t].motor ? BOAT_SLOTS : ['plating', 'cargo']; }

/** Fuel capacity in "seconds at full throttle" (motor boats only). */
const FUEL_BASE: Record<BoatType, number> = { raft: 0, skiff: 240, trawler: 420, runner: 200, tug: 480 };
/** Below this the engine only limps (fraction of thrust). */
export const OUT_OF_FUEL_THRUST = 0.18;

/** Packed upgrade levels (BoatState.up): engine | plating<<2 | cargo<<4 | tank<<6. */
export function packUpgrades(u: Upgrades): number { return (u.engine & 3) | ((u.plating & 3) << 2) | ((u.cargo & 3) << 4) | ((u.tank & 3) << 6); }
export function unpackUpgrades(up: number | undefined): Upgrades {
  const v = up ?? 0; return { engine: v & 3, plating: (v >> 2) & 3, cargo: (v >> 4) & 3, tank: (v >> 6) & 3 };
}

/** Upgraded boat stats (same shape as BOATS[type]); memoized per type + levels. */
const defCache = new Map<string, BoatDef>();
export function upgradedDef(type: BoatType, up: number | undefined): BoatDef {
  if (!up) return BOATS[type];
  const k = `${type}:${up}`; let d = defCache.get(k);
  if (d) return d;
  const u = unpackUpgrades(up); const b = BOATS[type];
  d = {
    ...b,
    maxSpeed: b.maxSpeed * (1 + 0.08 * u.engine), accel: b.accel * (1 + 0.12 * u.engine), spool: b.spool * (1 + 0.08 * u.engine),
    hull: Math.round(b.hull * (1 + 0.15 * u.plating)),
    hold: b.hold + 2 * u.cargo,
  };
  defCache.set(k, d);
  return d;
}
/** Effective stats of a live boat (sim + HUD): upgrades applied. */
export function boatDef(b: { type: BoatType; up?: number }): BoatDef { return upgradedDef(b.type, b.up); }
export function fuelCap(type: BoatType, up: number | undefined): number { return Math.round(FUEL_BASE[type] * (1 + 0.35 * unpackUpgrades(up).tank)); }

/** Display name: a skiff with plating + cargo work is the "Reinforced Skiff" (the round-2 boat ladder). */
export function boatName(type: BoatType, u: Upgrades): string {
  if (type === 'skiff' && isReinforced(type, u)) return 'Reinforced Skiff';
  return BOATS[type].name;
}
export function isReinforced(type: BoatType, u: Upgrades): boolean { return type === 'skiff' && u.plating >= 1 && u.cargo >= 1; }

export interface BoatOffer {
  type: BoatType;
  cost: ItemStack[];
  /** Requirement description (checked by `canBuyBoat`). */
  needs: string;
}
const k = (...p: [string, number][]): ItemStack[] => p.map(([id, n]) => ({ id, n }));
/** Dockyard purchase path: raft (free) → skiff → (reinforced skiff via upgrades) → runner or trawler → tug. */
export const BOAT_OFFERS: Record<Exclude<BoatType, 'raft'>, BoatOffer> = {
  skiff: { type: 'skiff', cost: k(['scrap', 20], ['plank', 12], ['engine_parts', 1]), needs: 'Driftwood Raft' },
  runner: { type: 'runner', cost: k(['scrap', 70], ['engine_parts', 16], ['motor_kit', 1], ['electronics', 10], ['brass', 8]), needs: 'Reinforced Skiff · Brass bench' },
  trawler: { type: 'trawler', cost: k(['plank', 40], ['scrap', 30], ['engine_parts', 3], ['cloth', 10]), needs: 'Reinforced Skiff · Brass bench' },
  tug: { type: 'tug', cost: k(['scrap', 60], ['engine_parts', 6], ['motor_kit', 2], ['brass', 6], ['rig_alloy', 2]), needs: 'Runner or Trawler · Rig-alloy bench' },
};

/** Materials for upgrading `slot` of a `type` boat to `level` (1..3). Bigger boats cost more. */
export function upgradeCost(type: BoatType, slot: BoatSlot, level: number): ItemStack[] {
  const m = 1 + BOATS[type].tier * 0.5; const n = (x: number) => Math.max(1, Math.round(x * m));
  switch (slot) {
    case 'engine': return k(['motor_kit', level], ['scrap', n(4 * level)], ...(level >= 3 ? [['electronics', n(2)] as [string, number]] : []));
    case 'plating': return k(['plate_kit', level], ['scrap', n(5 * level)], ...(level >= 3 ? [['brass', n(1)] as [string, number]] : []));
    case 'cargo': return k(['plank', n(6 * level)], ['cloth', n(2 * level)], ['scrap', n(3 * level)], ['pipe', n(2 * level)]); // econ5: + pipe (reinforced skiff ≈ the 30 min goal)
    case 'tank': return k(['scrap', n(5 * level)], ['pipe', n(2 * level)], ...(level >= 2 ? [['engine_parts', level - 1] as [string, number]] : []));
  }
}

/** Everything an item is used for: bench recipes, dockyard boats + upgrades, contracts ("Used in: …" tooltips). */
const usedAllCache = new Map<string, string[]>();
export function usedInAll(itemId: string): string[] {
  let u = usedAllCache.get(itemId); if (u) return u;
  u = [...usedIn(itemId)];
  for (const o of Object.values(BOAT_OFFERS)) if (o.cost.some((c) => c.id === itemId)) u.push(BOATS[o.type].name);
  for (const slot of BOAT_SLOTS) if (BOAT_TYPES.some((t) => [1, 2, 3].some((l) => upgradeCost(t, slot, l).some((c) => c.id === itemId)))) u.push(`${SLOT_NAME[slot]} upgrades`);
  if (itemId === 'radio_parts') u.push('Radio contracts');
  if (itemId === RAID.PRY_BAR) u.push('Starting a base raid'); // econ5
  usedAllCache.set(itemId, u = [...new Set(u)]);
  return u;
}

// ───────────────────────── persistent profile ─────────────────────────
/** Current profile schema. 1 = round-1 (token-less), 2 = round-2 (token, stash, stats), 3 = progression. */
export const PROFILE_SCHEMA = 3;

export interface OwnedBoat {
  up: Upgrades;
  /** Fuel left in the tank (s at full throttle); missing = full. Persisted so relaunching never fills it for free. */
  fuel?: number;
}
/** Free refuelling at your own dock: an empty tank fills in this many seconds (while you unload, stash and craft). */
export const REFUEL_FULL_S = 60;
export interface RaidLogEntry {
  /** Wall-clock ms. */
  t: number;
  role: 'attacker' | 'defender';
  other: string;
  result: 'success' | 'fail';
  /** Value moved (success) or dropped gear value (fail by death). */
  value: number;
  /** Short reason for fails: 'died', 'left', 'timeout'. */
  why?: string;
}
export interface ContractState { id: string; prog: number; done: boolean; claimed: boolean; }
export interface ProgProfile {
  bench: number;
  /** Learned blueprint item ids. */
  learned: string[];
  /** Boats currently owned with their upgrades (the raft is always available; listed only once upgraded). */
  boats: Partial<Record<BoatType, OwnedBoat>>;
  /** Boat types ever owned (unlock path). */
  unlocked: BoatType[];
  /** Boat launched at the mooring on spawn. */
  active: BoatType;
  /** Day (YYYY-MM-DD, UTC) the free skiff replacement was last used. */
  freeSkiffDay: string;
  base: Record<BasePart, number>;
  raidLog: RaidLogEntry[];
  /** Wall-clock ms until which this base can't be raided. */
  raidCooldownUntil: number;
  /** Starter contract chain: index of the current step (== STARTER.length when finished) + its progress. */
  chain: number; chainProg: number;
  daily: { day: string; list: ContractState[] };
  /** Lifetime counters (contracts, "best trip"). */
  bestTrip: number;
  /** Completed contracts whose reward waits at the radio board ("claim"). */
  claims: ContractClaim[];
  /** econ5: pity counters (tier-2+ caches opened without the item; server/src/loot.ts PITY). */
  pity: Record<string, number>;
  /** econ5: seconds played (online) — the new-player raid shield lasts RAID.SHIELD_PLAY_S or until the Brass bench. */
  playS: number;
  /** econ5: the shield was dropped early (you raided someone). */
  shieldOff: boolean;
  /** econ5: successful raids suffered (wall-clock ms + value taken), last 24 h: per-victim daily cap. */
  raidTaken: { t: number; v: number }[];
}
export interface ContractClaim { id: string; title: string; reward: ItemStack[]; }

export function defaultProg(): ProgProfile {
  return {
    bench: 1, learned: [], boats: {}, unlocked: ['raft'], active: 'raft', freeSkiffDay: '',
    base: { walls: 0, gate: 0, tower: 0, vault: 0 }, raidLog: [], raidCooldownUntil: 0,
    chain: 0, chainProg: 0, daily: { day: '', list: [] }, bestTrip: 0, claims: [],
    pity: {}, playS: 0, shieldOff: false, raidTaken: [],
  };
}

/** Minimal shape of a persisted profile that migration touches (server/src/game.ts Profile). */
export interface MigratableProfile {
  schema?: number;
  boats: BoatType[];
  stash: ItemStack[];
  prog?: ProgProfile;
  stats?: { trips: number; extracted: number; deaths: number; kills: number };
}

const clampInt = (v: unknown, lo: number, hi: number, d: number): number => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const isBoatType = (t: unknown): t is BoatType => typeof t === 'string' && (BOAT_TYPES as string[]).includes(t);
function cleanUpgrades(u: unknown): Upgrades {
  const o = (u && typeof u === 'object' ? u : {}) as Record<string, unknown>;
  return { engine: clampInt(o.engine, 0, 3, 0), plating: clampInt(o.plating, 0, 3, 0), cargo: clampInt(o.cargo, 0, 3, 0), tank: clampInt(o.tank, 0, 3, 0) };
}

/**
 * Bring any older (or hand-edited / corrupt) profile up to PROFILE_SCHEMA in place. Idempotent.
 * v1/v2 → v3: `boats` (unlocked list) seeds the owned boats + unlock path; everything else gets defaults.
 */
export function migrateProfile(p: MigratableProfile): void {
  const from = Number(p.schema) || (p.stats ? 2 : 1);
  const d = defaultProg();
  const raw = (p.prog && typeof p.prog === 'object' ? p.prog : {}) as Partial<ProgProfile>;
  const prog: ProgProfile = {
    bench: clampInt(raw.bench, 1, 3, 1),
    learned: Array.isArray(raw.learned) ? [...new Set(raw.learned.filter((id) => typeof id === 'string' && ITEMS[id]?.category === 'blueprint'))] : [],
    boats: {},
    unlocked: Array.isArray(raw.unlocked) ? [...new Set(raw.unlocked.filter(isBoatType))] : [],
    active: isBoatType(raw.active) ? raw.active : 'raft',
    freeSkiffDay: typeof raw.freeSkiffDay === 'string' ? raw.freeSkiffDay : '',
    base: { ...d.base },
    raidLog: Array.isArray(raw.raidLog) ? raw.raidLog.filter((e) => e && typeof e === 'object').slice(-30) : [],
    raidCooldownUntil: Number(raw.raidCooldownUntil) || 0,
    chain: clampInt(raw.chain, 0, 999, 0), chainProg: clampInt(raw.chainProg, 0, 1e9, 0),
    daily: raw.daily && typeof raw.daily === 'object' && Array.isArray(raw.daily.list) ? { day: String(raw.daily.day ?? ''), list: raw.daily.list.filter((c) => c && typeof c.id === 'string') } : { day: '', list: [] },
    bestTrip: clampInt(raw.bestTrip, 0, 1e12, 0),
    claims: Array.isArray(raw.claims) ? raw.claims.filter((c) => c && typeof c.id === 'string' && Array.isArray(c.reward))
      .map((c) => ({ id: c.id, title: String(c.title ?? ''), reward: c.reward.filter((r) => r && typeof r.id === 'string' && ITEMS[r.id]).map((r) => ({ id: r.id, n: clampInt(r.n, 1, 9999, 1) })) })).slice(-20) : [],
    // econ5
    pity: Object.fromEntries(Object.entries(raw.pity && typeof raw.pity === 'object' ? raw.pity : {}).filter(([id]) => !!ITEMS[id]).map(([id, n]) => [id, clampInt(n, 0, 999, 0)])),
    // Profiles from before the shield: estimate play time from trips (~4 min each) so veterans aren't re-shielded.
    playS: raw.playS !== undefined ? clampInt(raw.playS, 0, 1e9, 0) : Math.min(1e9, (Number(p.stats?.trips) || 0) * 240),
    shieldOff: raw.shieldOff === true,
    raidTaken: Array.isArray(raw.raidTaken) ? raw.raidTaken.filter((e) => e && Number.isFinite(Number(e.t)) && Number.isFinite(Number(e.v))).map((e) => ({ t: Number(e.t), v: Math.max(0, Math.round(Number(e.v))) })).slice(-10) : [],
  };
  for (const part of BASE_PARTS) prog.base[part] = clampInt(raw.base?.[part], 0, 3, 0);
  if (raw.boats && typeof raw.boats === 'object') {
    for (const [t, b] of Object.entries(raw.boats)) {
      if (!isBoatType(t)) continue;
      const o = b as OwnedBoat | undefined; const f = Number(o?.fuel);
      prog.boats[t] = { up: cleanUpgrades(o?.up), ...(o?.fuel !== undefined && Number.isFinite(f) ? { fuel: Math.max(0, Math.round(f)) } : {}) };
    }
  }
  if (from < 3) {
    // Round-1/2 profiles listed unlocked boats in `boats`: they own those (no upgrades yet).
    for (const t of Array.isArray(p.boats) ? p.boats : []) if (isBoatType(t) && t !== 'raft' && !prog.boats[t]) prog.boats[t] = { up: { ...NO_UPGRADES } };
  }
  const unlocked = new Set<BoatType>(['raft', ...prog.unlocked, ...(Object.keys(prog.boats) as BoatType[])]);
  prog.unlocked = BOAT_TYPES.filter((t) => unlocked.has(t));
  if (prog.active !== 'raft' && !prog.boats[prog.active]) prog.active = 'raft';
  p.prog = prog;
  // Keep the legacy `boats` list meaningful (= unlocked) for older readers / ProfileView.
  p.boats = [...prog.unlocked];
  p.schema = PROFILE_SCHEMA;
}

// ───────────────────────── contracts (radio board) ─────────────────────────
export type ContractEvent =
  | { k: 'search'; island: string; tier?: number }
  | { k: 'extract'; value: number; items: ItemStack[] }
  | { k: 'craft'; recipe: string; cat: string }
  | { k: 'buyBoat'; type: BoatType }
  | { k: 'upgrade' }
  | { k: 'build'; recipe: string }
  | { k: 'kill'; npc: boolean };

export interface ContractDef {
  id: string;
  title: string;
  desc: string;
  goal: number;
  reward: ItemStack[];
  /** Progress added by an event (0 = not relevant). `home` = the player's homestead id. */
  count(e: ContractEvent, home: string): number;
}

/** The cay nearest to a homestead (the first-sortie target). */
export function nearestCay(home: string): { id: string; name: string } {
  const h = ISLANDS.find((i) => i.id === home);
  const cays = ISLANDS.filter((i) => i.kind === 'cay');
  if (!h) return cays[0];
  return cays.reduce((a, b) => (Math.hypot(a.x - h.x, a.z - h.z) <= Math.hypot(b.x - h.x, b.z - h.z) ? a : b));
}

/** A cay this close (m) is the first-sortie target; homes without one (5, 6) start on their own beach wreck. */
export const STARTER_CAY_MAX_M = 500;
/**
 * econ5: where the first "Loot …" contract sends you: the nearest cay if it's within STARTER_CAY_MAX_M, else the beach
 * wreck on your own homestead (shared/extraLoot.ts) so no one's first sortie is a 950 m raft crossing.
 */
export function starterGround(home: string): { id: string; name: string } {
  const c = nearestCay(home); const h = ISLANDS.find((i) => i.id === home); const cay = ISLANDS.find((i) => i.id === c.id);
  if (h && cay && Math.hypot(cay.x - h.x, cay.z - h.z) - cay.radius > STARTER_CAY_MAX_M) return { id: home, name: 'the beach wreck' };
  return c;
}

/** First 30 minutes: the starter chain (critique round 2 §15 beat sheet). */
export const STARTER: ContractDef[] = [
  { id: 'loot_cay', title: 'Loot {cay}', desc: 'Search 2 caches at {cay}.', goal: 2, reward: k(['scrap', 8], ['pipe', 2], ['spring', 1]),
    count: (e, home) => (e.k === 'search' && e.island === starterGround(home).id ? 1 : 0) },
  // econ5: the skiff's engine part comes early (before the purchase), so the first skiff lands at ~15-20 min.
  { id: 'first_haul', title: 'Bring it home', desc: 'Unload a haul worth 20+ at your dock.', goal: 1, reward: k(['engine_parts', 1], ['gunpowder', 3], ['scrap', 4]),
    count: (e) => (e.k === 'extract' && e.value >= 20 ? 1 : 0) },
  { id: 'craft_revolver', title: 'Craft the Nail Revolver', desc: 'Build it at your workbench.', goal: 1, reward: k(['ammo_pistol', 24]),
    count: (e) => (e.k === 'craft' && e.recipe === 'revolver' ? 1 : 0) },
  { id: 'plate_kit', title: 'Cut some plating', desc: 'Craft a Hull Plating Kit.', goal: 1, reward: k(['plank', 6], ['cloth', 2]),
    count: (e) => (e.k === 'craft' && e.recipe === 'plate_kit' ? 1 : 0) },
  { id: 'unlock_skiff', title: 'Unlock the skiff', desc: 'Buy the Patchwork Skiff at your dockyard.', goal: 1, reward: k(['cloth', 4], ['spring', 2], ['bandage', 2]),
    count: (e) => (e.k === 'buyBoat' && e.type === 'skiff' ? 1 : 0) },
  { id: 'first_upgrade', title: 'Make her yours', desc: 'Fit any boat upgrade at the dockyard.', goal: 1, reward: k(['cloth', 6], ['bandage', 2]),
    count: (e) => (e.k === 'upgrade' ? 1 : 0) },
  { id: 'palisade', title: 'Raise a palisade', desc: 'Build Palisade walls around your yard.', goal: 1, reward: k(['brass', 2]),
    count: (e) => (e.k === 'build' && e.recipe === 'walls_1' ? 1 : 0) },
  { id: 'radio_parts', title: 'Radio parts from Gull Rock', desc: 'Extract 2 Radio Parts.', goal: 2, reward: k(['electronics', 2], ['brass', 2]),
    count: (e) => (e.k === 'extract' ? e.items.filter((s) => s.id === 'radio_parts').reduce((n, s) => n + s.n, 0) : 0) },
  { id: 'brass_bench', title: 'Build the Brass bench', desc: 'Upgrade your workbench to tier 2.', goal: 1, reward: k(['optics', 1]),
    count: (e) => (e.k === 'craft' && e.recipe === 'bench_2' ? 1 : 0) },
];

/** Daily contract pool (3 a day, seeded by day + profile). */
export const DAILY_POOL: ContractDef[] = [
  { id: 'd_haul', title: 'Big haul', desc: 'Extract 250 value in one day.', goal: 250, reward: k(['brass', 2], ['gunpowder', 4]), count: (e) => (e.k === 'extract' ? e.value : 0) },
  { id: 'd_search', title: 'Scavenger', desc: 'Search 8 caches.', goal: 8, reward: k(['scrap', 15], ['spring', 2]), count: (e) => (e.k === 'search' ? 1 : 0) },
  { id: 'd_pirates', title: 'Bounty', desc: 'Take down 4 pirates.', goal: 4, reward: k(['ammo_pistol', 30], ['medkit', 1]), count: (e) => (e.k === 'kill' && e.npc ? 1 : 0) },
  { id: 'd_craft', title: 'Busy hands', desc: 'Craft 3 things at the bench.', goal: 3, reward: k(['electronics', 2], ['cloth', 4]), count: (e) => (e.k === 'craft' ? 1 : 0) },
  { id: 'd_radio', title: 'Static on the wire', desc: 'Extract 3 Radio Parts.', goal: 3, reward: k(['optics', 1]), count: (e) => (e.k === 'extract' ? e.items.filter((s) => s.id === 'radio_parts').reduce((n, s) => n + s.n, 0) : 0) },
  { id: 'd_engine', title: 'Grease monkey', desc: 'Extract 2 Engine Parts.', goal: 2, reward: k(['motor_kit', 1]), count: (e) => (e.k === 'extract' ? e.items.filter((s) => s.id === 'engine_parts').reduce((n, s) => n + s.n, 0) : 0) },
  { id: 'd_build', title: 'Fortify', desc: 'Build or upgrade a base part.', goal: 1, reward: k(['plank', 12], ['scrap', 10]), count: (e) => (e.k === 'build' ? 1 : 0) },
];
export const CONTRACT_BY_ID = new Map([...STARTER, ...DAILY_POOL].map((c) => [c.id, c]));

export function dayKey(ms: number): string { return new Date(ms).toISOString().slice(0, 10); }
/** The 3 daily contracts for a profile on a day (deterministic). */
export function dailyFor(day: string, profileId: string): string[] {
  let h = 2166136261; for (const ch of `${day}:${profileId}`) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  const ids = DAILY_POOL.map((c) => c.id); const out: string[] = [];
  while (out.length < 3) { h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0; const id = ids[h % ids.length]; if (!out.includes(id)) out.push(id); }
  return out;
}
export function contractText(s: string, home: string): string { return s.replace(/\{cay\}/g, starterGround(home).name); }

// ───────────────────────── protocol payloads (shared/protocol.ts `prog` messages) ─────────────────────────
/** econ5: `n` = client sequence number (increasing per connection; the server drops replays / duplicates). */
export type ProgOp = ProgOpBody & { n?: number };
export type ProgOpBody =
  | { k: 'craft'; recipe: string }
  | { k: 'buyBoat'; type: BoatType }
  | { k: 'upgrade'; type: BoatType; slot: BoatSlot }
  | { k: 'setActive'; type: BoatType }
  | { k: 'freeSkiff' }
  /** Collect a completed contract's reward at the radio board. */
  | { k: 'claim'; id: string }
  /** Open a station screen (server checks you stand there and replies with the view). */
  | { k: 'open'; station: Station }
  /** econ5: raid alarm on your base: channel "Sail home" (or cancel it). */
  | { k: 'sailHome'; cancel?: boolean };
export type Station = 'bench' | 'dockyard' | 'radio';

export interface CraftJobView { recipe: string; t: number; total: number; }
export interface ContractView { id: string; title: string; desc: string; prog: number; goal: number; done: boolean; claimed: boolean; reward: ItemStack[]; daily: boolean; }
export interface BaseView {
  home: string;
  owner: string;
  /** Owner online (raidable) vs warded (fog dome). Unclaimed plots are warded too. */
  online: boolean;
  parts: Record<BasePart, number>;
  /** Raid on this base: phase (grace → breach (prying the gate) → open) + vault progress (+ gate progress). */
  raid: { attacker: string; phase: 'grace' | 'breach' | 'open'; p: number; gate?: number } | null;
  cooldown: number;
  /** econ5: new-player shield (can't be raided). */
  shield?: boolean;
  /** econ5: daily raid cap reached (2 raids or 30% taken in 24 h). */
  capped?: boolean;
}
export interface ProgView {
  bench: number;
  learned: string[];
  boats: Partial<Record<BoatType, OwnedBoat>>;
  unlocked: BoatType[];
  active: BoatType;
  freeSkiff: boolean;
  base: Record<BasePart, number>;
  raidLog: RaidLogEntry[];
  contracts: ContractView[];
  job: CraftJobView | null;
  /** "Next unlock" line for the trip summary. */
  next: { label: string; have: number; need: number; item: string } | null;
  bestTrip: number;
  cooldown: number;
  /** Stash counts per item id (bench / dockyard cost display). */
  have: Record<string, number>;
  stashValue: number;
  /** econ5: raid protection of your base: shield seconds left (0 = none) + the rolling-24 h cap. */
  raidGuard?: { shieldS: number; raids: number; maxRaids: number; budget: number; capped: boolean };
}

export type ProgEvent =
  | { e: 'crafted'; recipe: string; item?: ItemStack }
  | { e: 'blueprint'; id: string; by: string; mine: boolean }
  | { e: 'raidAlert'; home: string; attacker: string; grace: number }
  | { e: 'raidStart'; home: string; owner: string }
  | { e: 'raidEnd'; home: string; result: 'success' | 'fail'; value: number; attacker: string; owner: string; why?: string; mine: 'attacker' | 'defender' | 'none' }
  | { e: 'horn'; x: number; y: number; z: number }
  | { e: 'warded'; home: string }
  /** econ5: "Sail home" channel (s left) started / cancelled / done. */
  | { e: 'sailHome'; state: 'start' | 'cancel' | 'done'; s: number }
  /** Contract completed (`ready`: reward waits at the radio board) or its reward claimed into the stash. */
  | { e: 'contract'; title: string; reward: ItemStack[]; ready?: boolean }
  | { e: 'bought'; type: BoatType }
  /** A commandeered pirate boat brought to its taker's dock: unlocked (fresh) or stripped for `salvage`. */
  | { e: 'boatClaimed'; type: BoatType; by: string; mine: boolean; fresh: boolean; salvage: ItemStack[] }
  | { e: 'upgraded'; type: BoatType; slot: BoatSlot; level: number }
  | { e: 'error'; text: string }
  | { e: 'notice'; text: string };

/** Raider's progress: vault crack 0..1 (+ gate prying 0..1 while the gate still holds). */
export interface VaultView { p: number; home: string; gate?: number }
