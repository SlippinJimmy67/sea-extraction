/**
 * Economy pacing (econ5, critique round 3 §10): early engine part, planks off the tier-1 race (tier-2 tables +
 * driftwood piles on every island), beach wrecks on every homestead (tier-1 loot within ~350 m of every home), pirate
 * bonus drops (patrol captain 8% engine part), pity timer.
 */
import { Harness, openAll } from './_harness';
import { LOOT_TABLES, rollLoot, mulberry, applyPity, rollPirateBonus, PITY, PATROL_CAPTAIN_ENGINE_CHANCE, respawnTicksForSpot, RESPAWN_TICKS, revealDelayTicks } from '../../server/src/loot';
import { lootProvider } from '../../shared/sim/lootSpots';
import { HOME_ISLANDS, homeSpawn } from '../../shared/sim/spawn';
import { ISLANDS } from '../../shared/world';
import { STARTER, BOAT_OFFERS, starterGround, nearestCay, contractText } from '../../shared/progression';
import { DRIFTWOOD_RESPAWN_S, BEACH_WRECK_RESPAWN_S, DRIFTWOOD_SEARCH_S } from '../../shared/extraLoot';
import { countList } from '../../shared/crafting';
import { BTN } from '../../shared/sim/types';
import type { ItemStack } from '../../shared/items';
import { check, finish } from './_util';

console.log('economy');
const spots = lootProvider().lootSpots();

// ---- 1. engine part before the skiff ----
{
  const iHaul = STARTER.findIndex((c) => c.id === 'first_haul'), iSkiff = STARTER.findIndex((c) => c.id === 'unlock_skiff');
  check(STARTER[iHaul].reward.some((r) => r.id === 'engine_parts') && iHaul < iSkiff, 'the "Bring it home" contract pays the skiff\'s engine part, before the skiff purchase');
  check(BOAT_OFFERS.skiff.cost.find((c) => c.id === 'engine_parts')?.n === 1, 'the skiff needs exactly one engine part');
  check(!STARTER[iSkiff].reward.some((r) => r.id === 'engine_parts'), 'no longer paid only after buying the skiff');
}

// ---- 2. planks: tier-2 tables + driftwood piles everywhere ----
{
  check(LOOT_TABLES[2].some((e) => e.id === 'plank' && e.w >= 6 && e.min >= 2 && e.max >= 5), 'tier-2 caches roll planks (w 6, 2-5)');
  const r = mulberry(4); let pl = 0; const N = 3000;
  for (let i = 0; i < N; i++) for (const s of rollLoot(2, 'crate_wood', r)) if (s.id === 'plank') pl += s.n;
  check(pl / N > 0.6, `tier-2 crate: ${(pl / N).toFixed(2)} planks on average`);
  const drift = spots.filter((s) => s.kind === 'driftwood');
  for (const kind of ['cay', 'homestead', 'village', 'wrecks', 'fort'] as const) {
    const isl = ISLANDS.filter((i) => i.kind === kind);
    check(isl.every((i) => drift.some((d) => d.island === i.id)), `driftwood on every ${kind} beach (${isl.map((i) => drift.filter((d) => d.island === i.id).length).join('/')})`);
  }
  let ok = true; for (let i = 0; i < 200; i++) { const s = rollLoot(1, 'driftwood', r); if (s.length !== 1 || s[0].id !== 'plank' || s[0].n < 2 || s[0].n > 3) ok = false; }
  check(ok, 'a driftwood pile is 2-3 planks');
  check(respawnTicksForSpot(drift.find((d) => !d.island.startsWith('home_'))) === DRIFTWOOD_RESPAWN_S * 60 && DRIFTWOOD_RESPAWN_S < RESPAWN_TICKS / 60, `driftwood respawns in ${DRIFTWOOD_RESPAWN_S} s (caches ${RESPAWN_TICKS / 60} s)`);
  check(revealDelayTicks({ id: 'plank', n: 2 }, true, 'driftwood') === DRIFTWOOD_SEARCH_S * 60, `gathering a pile takes ${DRIFTWOOD_SEARCH_S} s`);
  check(drift.every((d) => d.y > 0.3 && d.y < 1.6), 'piles sit on dry beach (0.3-1.6 m)');
}

// ---- 3. tier-1 loot within ~350 m of every homestead ----
{
  for (const h of HOME_ISLANDS) {
    const sp = homeSpawn(h.id);
    const d = Math.min(...spots.filter((s) => s.tier === 1 && s.kind !== 'driftwood' && (!s.island.startsWith('home_') || s.island === h.id)).map((s) => Math.hypot(s.x - sp.px, s.z - sp.pz)));
    check(d <= 350, `${h.id}: tier-1 cache ${d.toFixed(0)} m from the dock`);
  }
  const wrecks = spots.filter((s) => s.id.includes('_wreck_'));
  check(wrecks.length === HOME_ISLANDS.length * 2 && respawnTicksForSpot(wrecks[0]) === BEACH_WRECK_RESPAWN_S * 60, `2 beach-wreck caches per homestead, ${BEACH_WRECK_RESPAWN_S} s respawn`);
  for (const h of ['home_5', 'home_6']) check(starterGround(h).id === h && contractText('Loot {cay}', h) === 'Loot the beach wreck', `${h} (no cay within 500 m): first contract is its own beach wreck`);
  check(starterGround('home_0').id === nearestCay('home_0').id, 'home_0: first contract stays at its cay');
}

// ---- 4. pirate bonus drops ----
{
  const r = mulberry(9); const N = 20000; let ep = 0, landEp = 0, any = 0;
  for (let i = 0; i < N; i++) {
    if (rollPirateBonus('deckhand', true, r).some((s) => s.id === 'engine_parts')) ep++;
    if (rollPirateBonus('deckhand', false, r).some((s) => s.id === 'engine_parts')) landEp++;
    if (rollPirateBonus('gunner', false, r).length) any++;
  }
  check(Math.abs(ep / N - PATROL_CAPTAIN_ENGINE_CHANCE) < 0.01, `patrol captain: engine part ${((ep / N) * 100).toFixed(1)}% (target 8%)`);
  check(landEp === 0, 'land deckhands never drop engine parts');
  check(any / N > 0.7, `gunners usually carry a bonus material (${((any / N) * 100).toFixed(0)}%)`);
}

// ---- 5. pity timer ----
{
  const c: Record<string, number> = {};
  let forcedAt = -1;
  for (let i = 1; i <= 20 && forcedAt < 0; i++) { const items: (ItemStack | null)[] = [{ id: 'scrap', n: 3 }, null]; if (applyPity(2, items, c) === 'engine_parts') forcedAt = i; }
  check(forcedAt === PITY.engine_parts, `after ${PITY.engine_parts - 1} tier-2 caches without one, the ${PITY.engine_parts}th has an engine part (${forcedAt})`);
  const c2: Record<string, number> = { engine_parts: 4 };
  applyPity(2, [{ id: 'engine_parts', n: 1 }], c2);
  check(c2.engine_parts === 0, 'finding one resets the counter');
  check(applyPity(1, [null], { engine_parts: 99 }) === null, 'tier-1 caches never trigger it');
  const full: (ItemStack | null)[] = [{ id: 'scrap', n: 2 }, { id: 'medkit', n: 1 }];
  applyPity(3, full, { engine_parts: 99 });
  check(full.some((s) => s?.id === 'engine_parts') && full.some((s) => s?.id === 'medkit'), 'a full cache swaps its cheapest stack');
}

// ---- 6. server: pity on open, driftwood search, pirate bonus in the drop ----
{
  const h = new Harness({ seed: 21 });
  const a = h.client('scav'); openAll(); h.run(20);
  const g = h.server; const pid = a.client.myId; const prof = g.profileOf(pid)!;
  const cont = [...g.containers.values()].find((k) => k.tier === 2 && k.kind === 'crate_wood')!;
  for (let i = 0; i < cont.items.length; i++) if (cont.items[i]?.id === 'engine_parts') cont.items[i] = null;
  prof.prog!.pity.engine_parts = PITY.engine_parts - 1;
  g.debugPlace(pid, cont.x + 1.2, cont.z, -Math.PI / 2); h.run(3);
  g.debugOpen(pid, cont.id); h.run(2);
  check(cont.items.some((s) => s?.id === 'engine_parts') && prof.prog!.pity.engine_parts === 0, 'opening the cache that hits the pity count holds an engine part');
  g.debugOpen(pid, cont.id); h.run(2);
  check(cont.items.filter((s) => s?.id === 'engine_parts').length === 1, 'reopening the same roll doesn\'t count again');
  // Driftwood: search → 2-3 planks after ~2 s.
  const pile = [...g.containers.values()].find((k) => k.kind === 'driftwood' && k.spot?.island === prof.home)!;
  g.debugPlace(pid, pile.x + 1, pile.z, -Math.PI / 2); h.run(3);
  g.debugOpen(pid, pile.id); h.run(DRIFTWOOD_SEARCH_S * 60 + 5);
  g.debugInvOp(pid, { k: 'takeAll' }); h.run(2);
  const planks = g.debugCount(pid, 'plank');
  check(planks >= 2 && planks <= 3 && pile.respawnAt > 0, `driftwood pile on the home beach gave ${planks} planks`);
  // A pirate killed aboard a boat as its helmsman can carry an engine part; kills drop a bonus roll.
  let bonus = 0; let kills = 0;
  for (let i = 0; i < 12; i++) {
    const npc = g.addNpc('Pirate Deckhand', cont.x + 3, cont.z + 3, 0, () => null, [], { role: 'gunner', noRespawn: true });
    (g as unknown as { kill(p: number, by: number, w: string): void }).kill(npc, pid, 'revolver'); kills++;
    const sack = [...g.containers.values()].filter((k) => k.kind === 'sack').at(-1);
    if (sack && sack.items.some((s) => s && ['scrap', 'spring', 'gunpowder', 'pipe'].includes(s.id))) bonus++;
    if (sack) g.containers.delete(sack.id);
  }
  check(bonus >= 6, `killed gunners dropped bonus materials (${bonus}/${kills})`);
  void BTN; void countList;
  a.client.close();
}

finish('economy');
