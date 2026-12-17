/**
 * Monte-Carlo pacing sim (econ5): expected time-to-skiff / reinforced skiff / Brass bench / runner for a SOLO player,
 * per homestead. Uses the real game data: loot tables + rolls (server/src/loot.ts), loot spots (shared/sim/lootSpots,
 * incl. driftwood piles + beach wrecks), pirate garrisons (shared/pois BOT_SPAWNS) + bonus drops, the pity timer,
 * recipes (shared/crafting), boat offers / upgrades / starter chain / dailies (shared/progression).
 *
 *   npx tsx tools/pacing-sim.ts [trials=200]
 *
 * Player model (deliberately plain, not optimal): follows the starter chain's first sortie, then each trip goes to the
 * one loot location with the best "progress toward the next goal per minute" (expected yield of still-needed items ×
 * survival chance ÷ round-trip time), clears the garrison, searches every ready cache, sails home, unloads, claims contracts, crafts /
 * buys whatever the goal path allows. Raft 85% of top speed (4.4 m/s), skiff 85% of 9.5 m/s, +15% detour.
 * Per cache 14 / 22 / 30 s at tier 1 / 2 / 3+ (walk + reveal), driftwood ~5 s; per pirate deckhand 12 s, gunner 18 s,
 * marksman / captain 25 s; 90 s at home per return (unload, stash, bench, radio, ammo / meds, plotting) + craft times.
 * Death per visit (pipe pistol / revolver / Brass-bench gear): tier 1 6/4/3%, tier 2 25/15/10%, tier 3+ 65/45/30%;
 * a death loses the carried loot.
 * Carry limit: 10 bag slots + the boat hold (raft 6, skiff 10).
 */
import * as Loot from '../server/src/loot';
import { lootProvider, type LootSpot } from '../shared/sim/lootSpots';
import { BOT_SPAWNS } from '../shared/pois';
import { HOME_ISLANDS, homeSpawn } from '../shared/sim/spawn';
import { ITEMS, totalValue, type ItemStack } from '../shared/items';
import { BOATS } from '../shared/boats';
import { RECIPE_BY_ID, type Recipe } from '../shared/crafting';
import { BOAT_OFFERS, STARTER, DAILY_POOL, dailyFor, upgradeCost, type ContractEvent } from '../shared/progression';

const TRIALS = Number(process.argv[2]) || 200;
const LIMIT_S = 8 * 3600;
const L = Loot as unknown as Record<string, unknown>;
const rollLoot = Loot.rollLoot;
const RESPAWN_S = Loot.RESPAWN_TICKS / 60;
const respawnS = (s: LootSpot): number => (typeof L.respawnTicksForSpot === 'function' ? (L.respawnTicksForSpot as (s: LootSpot) => number)(s) / 60 : RESPAWN_S);
const pirateBonus = typeof L.rollPirateBonus === 'function' ? (L.rollPirateBonus as (role: string, onBoat: boolean, rng: () => number) => ItemStack[]) : null;
const applyPity = typeof L.applyPity === 'function' ? (L.applyPity as (tier: number, items: (ItemStack | null)[], c: Record<string, number>) => string | null) : null;

type Bag = Map<string, number>;
const lastMissing: Map<string, number> = new Map();
const add = (b: Bag, id: string, n: number) => b.set(id, (b.get(id) ?? 0) + n);
const has = (b: Bag, cost: readonly ItemStack[]) => cost.every((c) => (b.get(c.id) ?? 0) >= c.n);
const pay = (b: Bag, cost: readonly ItemStack[]) => { for (const c of cost) add(b, c.id, -c.n); };
const slotsOf = (b: Bag) => { let n = 0; for (const [id, k] of b) if (k > 0) n += Math.ceil(k / ITEMS[id].stack); return n; };
const toList = (b: Bag): ItemStack[] => [...b].filter(([, n]) => n > 0).map(([id, n]) => ({ id, n }));
const USEFUL = new Set(Object.values(ITEMS).filter((d) => d.category === 'material' || d.category === 'boat_part' || d.category === 'quest' || d.category === 'blueprint').map((d) => d.id));

interface Group { island: string; spots: LootSpot[]; x: number; z: number; tier: number; bots: string[]; }
const spots = lootProvider().lootSpots();
const groups: Group[] = [];
for (const s of spots) {
  let g = groups.find((k) => k.island === s.island);
  if (!g) groups.push((g = { island: s.island, spots: [], x: 0, z: 0, tier: 0, bots: [] }));
  g.spots.push(s);
}
for (const g of groups) {
  g.x = g.spots.reduce((a, s) => a + s.x, 0) / g.spots.length; g.z = g.spots.reduce((a, s) => a + s.z, 0) / g.spots.length;
  g.tier = Math.max(...g.spots.filter((s) => s.kind !== ('driftwood' as never)).map((s) => s.tier), 1);
  const poi = g.island === 'lighthouse' ? 'gull_rock' : g.island;
  g.bots = BOT_SPAWNS.filter((b) => b.poiId === poi).map((b) => b.role);
}

// Expected roll per (tier, kind): Monte Carlo through the real roll.
const expCache = new Map<string, Map<string, number>>();
function expected(s: LootSpot): Map<string, number> {
  const key = `${s.tier}:${s.kind}`; let e = expCache.get(key); if (e) return e;
  e = new Map(); const r = Loot.mulberry(99); const N = 3000;
  for (let i = 0; i < N; i++) for (const st of rollLoot(s.tier, s.kind, r)) add(e, st.id, st.n / N);
  expCache.set(key, e); return e;
}
const expBonus = new Map<string, number>();
if (pirateBonus) { const r = Loot.mulberry(7); const N = 4000; for (const role of ['deckhand', 'gunner', 'marksman', 'captain']) for (let i = 0; i < N; i++) for (const st of pirateBonus(role, false, r)) add(expBonus as Bag, `${role}:${st.id}`, st.n / N); }

/** Death chance per visit by POI tier (1..3+) × gear (pipe pistol / revolver / Brass bench: SMG + vest). */
const DEATH = [[0.06, 0.04, 0.03], [0.25, 0.15, 0.1], [0.65, 0.45, 0.3]];
const BOT_S: Record<string, number> = { deckhand: 12, gunner: 18, marksman: 25, captain: 25 };
const cacheS = (s: LootSpot) => (s.kind === ('driftwood' as never) ? 5 : s.tier <= 1 ? 14 : s.tier === 2 ? 22 : 30);
const rec = (id: string): Recipe => RECIPE_BY_ID.get(id)!;
const cost = (id: string) => rec(id).cost;

interface Result { skiff: number; reinforced: number; bench2: number; runner: number; firstEp: number; trips: number; }

function simulate(home: string, seed: number): Result {
  const rng = Loot.mulberry(seed);
  const sp = homeSpawn(home);
  const stash: Bag = new Map();
  let t = 0; let trips = 0;
  const res: Result = { skiff: NaN, reinforced: NaN, bench2: NaN, runner: NaN, firstEp: NaN, trips: 0 };
  let boat: 'raft' | 'skiff' = 'raft'; let plating = 0, cargo = 0, bench = 1, chain = 0, chainProg = 0;
  let revolver = false; const claims: ItemStack[][] = [];
  const day = '2026-12-17'; const daily = dailyFor(day, `sim${seed}`).map((id) => ({ def: DAILY_POOL.find((d) => d.id === id)!, prog: 0, done: false }));
  const ready = new Map<string, number>(); // spot id → time available
  const botsBack = new Map<string, number>(); // island → time the garrison is back
  const pity: Record<string, number> = {};
  const ev = (e: ContractEvent) => {
    const st = STARTER[chain];
    if (st) { const n = st.count(e, home); if (n > 0) { chainProg += n; if (chainProg >= st.goal) { chain++; chainProg = 0; claims.push(st.reward); } } }
    for (const d of daily) { if (d.done) continue; const n = d.def.count(e, home); if (n > 0) { d.prog += n; if (d.prog >= d.def.goal) { d.done = true; claims.push(d.def.reward); } } }
  };
  const craft = (id: string) => { pay(stash, cost(id)); t += rec(id).time; const o = rec(id).out; if (o.kind === 'item') add(stash, o.id, o.n); ev({ k: 'craft', recipe: id, cat: rec(id).cat }); if (o.kind === 'base') ev({ k: 'build', recipe: id }); };
  const reinforced = () => plating >= 1 && cargo >= 1;
  const runnerCost = BOAT_OFFERS.runner.cost;

  const atHome = () => {
    t += 90;
    for (const c of claims.splice(0)) for (const s of c) add(stash, s.id, s.n);
    for (let guard = 0; guard < 40; guard++) {
      if (!revolver && has(stash, cost('revolver'))) { craft('revolver'); revolver = true; continue; }
      if (STARTER[chain]?.id === 'plate_kit' && has(stash, cost('plate_kit'))) { craft('plate_kit'); continue; }
      if (boat === 'raft' && has(stash, BOAT_OFFERS.skiff.cost)) { pay(stash, BOAT_OFFERS.skiff.cost); boat = 'skiff'; res.skiff = t; ev({ k: 'buyBoat', type: 'skiff' }); continue; }
      if (boat === 'skiff' && plating === 0) {
        const c = upgradeCost('skiff', 'plating', 1);
        if (has(stash, c)) { pay(stash, c); plating = 1; ev({ k: 'upgrade' }); continue; }
        if ((stash.get('plate_kit') ?? 0) < 1 && has(stash, cost('plate_kit'))) { craft('plate_kit'); continue; }
      }
      if (boat === 'skiff' && cargo === 0) { const c = upgradeCost('skiff', 'cargo', 1); if (has(stash, c)) { pay(stash, c); cargo = 1; ev({ k: 'upgrade' }); continue; } }
      if (reinforced() && Number.isNaN(res.reinforced)) res.reinforced = t;
      if (reinforced() && STARTER[chain]?.id === 'palisade' && has(stash, cost('walls_1'))) { craft('walls_1'); continue; }
      if (reinforced() && bench < 2 && has(stash, cost('bench_2'))) { craft('bench_2'); bench = 2; res.bench2 = t; continue; }
      if (bench >= 2) {
        if ((stash.get('motor_kit') ?? 0) < 1 && has(stash, cost('motor_kit')) && (stash.get('engine_parts') ?? 0) >= 2) { craft('motor_kit'); continue; }
        const needEp = 4 + ((stash.get('motor_kit') ?? 0) < 1 ? 1 : 0);
        if ((stash.get('engine_parts') ?? 0) < needEp && has(stash, cost('engine_parts')) && (stash.get('electronics') ?? 0) >= 2 + 3) { craft('engine_parts'); continue; }
        if (reinforced() && has(stash, runnerCost)) { pay(stash, runnerCost); res.runner = t; return; }
        if (process.env.SIM_DEBUG && reinforced()) for (const c of runnerCost) if ((stash.get(c.id) ?? 0) < c.n) add(lastMissing, c.id, 1 / 1000);
      }
      break;
    }
  };

  /** Items still needed for the current goal path (value-weighted progress). */
  const needs = (): Bag => {
    const n: Bag = new Map(); const want = (c: readonly ItemStack[]) => { for (const s of c) add(n, s.id, s.n); };
    if (!revolver) want(cost('revolver'));
    if (boat === 'raft') { want(BOAT_OFFERS.skiff.cost); if (STARTER[chain]?.id === 'plate_kit') want(cost('plate_kit')); }
    else if (!reinforced()) { if (plating === 0) { want(upgradeCost('skiff', 'plating', 1).filter((s) => s.id !== 'plate_kit')); want(cost('plate_kit')); } if (cargo === 0) want(upgradeCost('skiff', 'cargo', 1)); }
    else {
      if (bench < 2) want(cost('bench_2'));
      if (STARTER[chain]?.id === 'palisade') want(cost('walls_1'));
      if (STARTER[chain]?.id === 'radio_parts') want([{ id: 'radio_parts', n: 2 }]);
      want(runnerCost.filter((s) => s.id !== 'motor_kit')); if ((stash.get('motor_kit') ?? 0) < 1) want(cost('motor_kit'));
    }
    for (const [id, k] of n) n.set(id, Math.max(0, k - (stash.get(id) ?? 0)));
    return n;
  };

  const speed = () => BOATS[boat].maxSpeed * 0.85;
  const legTime = (g: Group) => (Math.hypot(g.x - sp.bx, g.z - sp.bz) * 1.15) / speed() + 25;
  const groupYield = (g: Group, need: Bag): number => {
    let total = 0; for (const [id, k] of need) total += k * ITEMS[id].value; if (total <= 0) return 0;
    const exp: Bag = new Map();
    for (const s of g.spots) if ((ready.get(s.id) ?? 0) <= t + legTime(g)) for (const [id, k] of expected(s)) add(exp, id, k);
    if ((botsBack.get(g.island) ?? 0) <= t + legTime(g)) for (const r of g.bots) for (const [key, k] of expBonus) if (key.startsWith(`${r}:`)) add(exp, key.slice(r.length + 1), k);
    let got = 0; for (const [id, k] of need) got += Math.min(k, exp.get(id) ?? 0) * ITEMS[id].value;
    return got / total;
  };

  atHome();
  while (Number.isNaN(res.runner) && t < LIMIT_S) {
    const need = needs();
    let dest: Group | null = null;
    if (STARTER[chain]?.id === 'loot_cay') dest = groups.find((g) => g.spots.some((s) => s.kind !== ('driftwood' as never) && STARTER[0].count({ k: 'search', island: s.island, tier: s.tier } as ContractEvent, home) > 0)) ?? null;
    if (!dest) {
      let best = -1;
      for (const g of groups) {
        if (g.island.startsWith('home_') && g.island !== home) continue; // other players' plots
        const time = 2 * legTime(g) + g.spots.reduce((a, s) => a + cacheS(s), 0) + g.bots.reduce((a, r) => a + BOT_S[r], 0);
        const score = (groupYield(g, need) * (1 - DEATH[Math.min(3, g.tier) - 1][bench >= 2 ? 2 : revolver ? 1 : 0])) / time; // risk-aware
        if (score > best) { best = score; dest = g; }
      }
    }
    if (!dest) break;
    trips++;
    t += legTime(dest);
    const carried: Bag = new Map(); const cap = 10 + BOATS[boat].hold + (boat === 'skiff' ? 2 * cargo : 0);
    const take = (s: ItemStack) => { if (!USEFUL.has(s.id)) return; if (slotsOf(carried) >= cap && !(carried.get(s.id))) return; add(carried, s.id, s.n); };
    // Garrison
    let kills = 0;
    if ((botsBack.get(dest.island) ?? 0) <= t && dest.bots.length) {
      t += dest.bots.reduce((a, r) => a + BOT_S[r], 0); kills = dest.bots.length; botsBack.set(dest.island, t + 360);
      for (const r of dest.bots) { if (pirateBonus) for (const s of pirateBonus(r, false, rng)) take(s); ev({ k: 'kill', npc: true }); }
    }
    const pDeath = DEATH[Math.min(3, dest.tier) - 1][bench >= 2 ? 2 : revolver ? 1 : 0];
    let died = rng() < pDeath;
    for (const s of dest.spots) {
      if ((ready.get(s.id) ?? 0) > t) continue;
      const drift = s.kind === ('driftwood' as never);
      t += cacheS(s);
      const items: (ItemStack | null)[] = rollLoot(s.tier, s.kind, rng);
      if (!drift) ev({ k: 'search', island: s.island, tier: s.tier } as ContractEvent);
      // Pity timer (the server's own function), per tier-2+ cache opened.
      if (!drift && applyPity) applyPity(s.tier, items, pity);
      for (const st of items) if (st) take(st);
      ready.set(s.id, t + respawnS(s));
    }
    void kills;
    if (died) { t += 30; trips++; atHome(); continue; }
    t += legTime(dest);
    const list = toList(carried);
    if (list.some((s) => s.id === 'engine_parts') && Number.isNaN(res.firstEp)) res.firstEp = t;
    for (const s of list) add(stash, s.id, s.n);
    if (list.length) ev({ k: 'extract', value: totalValue(list), items: list });
    atHome();
    died = false;
  }
  if (!Number.isNaN(res.runner) && Number.isNaN(res.firstEp)) res.firstEp = res.skiff;
  res.trips = trips;
  return res;
}

const q = (a: number[], p: number) => { const s = a.filter((x) => !Number.isNaN(x)).sort((x, y) => x - y); if (!s.length) return NaN; return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const fm = (s: number) => (Number.isNaN(s) ? '  n/a' : `${(s / 60).toFixed(0).padStart(4)}`);
console.log(`Pacing sim: ${TRIALS} solo runs per home (minutes: median [p10-p90]); 8 h cap\n`);
console.log('| Home | Nearest T1 (m) | First skiff | Reinforced skiff | Brass bench | Runner | Runner by 8 h |');
console.log('|---|---|---|---|---|---|---|');
const all: Result[] = [];
for (const h of HOME_ISLANDS) {
  const sp = homeSpawn(h.id);
  const t1 = Math.min(...spots.filter((s) => s.tier === 1 && s.kind !== ('driftwood' as never) && (!s.island.startsWith('home_') || s.island === h.id)).map((s) => Math.hypot(s.x - sp.bx, s.z - sp.bz)));
  const rs: Result[] = [];
  for (let i = 0; i < TRIALS; i++) rs.push(simulate(h.id, 1000 + i * 7919 + h.id.length));
  all.push(...rs);
  const col = (k: keyof Result) => `${fm(q(rs.map((r) => r[k]), 0.5))} [${fm(q(rs.map((r) => r[k]), 0.1)).trim()}-${fm(q(rs.map((r) => r[k]), 0.9)).trim()}]`;
  console.log(`| ${h.id} | ${t1.toFixed(0)} | ${col('skiff')} | ${col('reinforced')} | ${col('bench2')} | ${col('runner')} | ${((rs.filter((r) => !Number.isNaN(r.runner)).length / rs.length) * 100).toFixed(0)}% |`);
}
const col = (k: keyof Result) => `${fm(q(all.map((r) => r[k]), 0.5))} [${fm(q(all.map((r) => r[k]), 0.1)).trim()}-${fm(q(all.map((r) => r[k]), 0.9)).trim()}]`;
console.log(`| **all** | | ${col('skiff')} | ${col('reinforced')} | ${col('bench2')} | ${col('runner')} | ${((all.filter((r) => !Number.isNaN(r.runner)).length / all.length) * 100).toFixed(0)}% |`);

if (process.env.SIM_DEBUG) console.log('missing-at-home tallies', [...lastMissing].map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', '));
