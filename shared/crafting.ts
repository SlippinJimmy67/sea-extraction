/**
 * OWNER: progression worker (round 3). Workbench recipes (GDD §6, critique round 2 §15).
 *
 * One bench per homestead with 3 tiers: 1 Scrap bench (start), 2 Brass bench, 3 Rig-alloy bench. The bench upgrades
 * are themselves recipes. Some recipes need a learned blueprint (rare loot, learned when extracted). Locked recipes
 * are still listed with what is missing, and every material lists what it is "used in".
 *
 * Pure data + helpers shared by the server (validation, consumption) and the client (workbench UI, tooltips).
 */
import { ITEMS, type ItemStack } from './items';
import { WEAPON_MODS } from './progressionItems';

export type RecipeCat = 'weapon' | 'ammo' | 'meds' | 'armor' | 'boat' | 'base' | 'bench';
export type BasePart = 'walls' | 'gate' | 'tower' | 'vault';
export const BASE_PARTS: BasePart[] = ['walls', 'gate', 'tower', 'vault'];
export const BASE_PART_NAME: Record<BasePart, string> = { walls: 'Palisade walls', gate: 'Dock gate', tower: 'Watchtower', vault: 'Vault' };
export const BASE_MAX_LEVEL = 3;
export const BENCH_MAX = 3;
export const BENCH_NAME = ['', 'Scrap bench', 'Brass bench', 'Rig-alloy bench'];

export type RecipeOut =
  | { kind: 'item'; id: string; n: number }
  | { kind: 'bench'; level: number }
  | { kind: 'base'; part: BasePart; level: number };

export interface Recipe {
  id: string;
  name: string;
  cat: RecipeCat;
  /** Bench tier needed (1..3). */
  tier: number;
  cost: ItemStack[];
  out: RecipeOut;
  /** Craft time at the bench (s). */
  time: number;
  /** Blueprint item that must have been learned first. */
  blueprint?: string;
  /** Short note in the UI. */
  note?: string;
}

const c = (...pairs: [string, number][]): ItemStack[] => pairs.map(([id, n]) => ({ id, n }));
const item = (id: string, n = 1): RecipeOut => ({ kind: 'item', id, n });

export const RECIPES: Recipe[] = [
  // ---- Weapons (GDD §6). The Rigger AR is late-game only: tier 3 bench, blueprint, Rig 7 alloy. ----
  { id: 'pipe_pistol', name: 'Pipe Pistol', cat: 'weapon', tier: 1, cost: c(['scrap', 4], ['pipe', 1]), out: item('pipe_pistol'), time: 3 },
  { id: 'revolver', name: 'Nail Revolver', cat: 'weapon', tier: 1, cost: c(['scrap', 6], ['pipe', 2], ['spring', 1]), out: item('revolver'), time: 4, note: 'Your first real gun.' },
  { id: 'machete', name: 'Machete', cat: 'weapon', tier: 1, cost: c(['scrap', 3], ['plank', 1], ['cloth', 1]), out: item('machete'), time: 3 },
  { id: 'smg', name: 'Scrap SMG', cat: 'weapon', tier: 2, cost: c(['scrap', 12], ['pipe', 3], ['spring', 3], ['brass', 1]), out: item('smg'), time: 6 },
  { id: 'shotgun', name: 'Coachgun', cat: 'weapon', tier: 2, cost: c(['pipe', 4], ['plank', 3], ['spring', 2], ['brass', 2]), out: item('shotgun'), time: 6, blueprint: 'bp_shotgun' },
  { id: 'rifle', name: 'Driftwood Rifle', cat: 'weapon', tier: 2, cost: c(['pipe', 3], ['plank', 4], ['spring', 2], ['brass', 2], ['optics', 1]), out: item('rifle'), time: 7, blueprint: 'bp_rifle' },
  { id: 'harpoon', name: 'Harpoon Gun', cat: 'weapon', tier: 3, cost: c(['pipe', 4], ['spring', 4], ['brass', 4], ['engine_parts', 1]), out: item('harpoon'), time: 8, blueprint: 'bp_harpoon' },
  { id: 'ar', name: 'Rigger AR', cat: 'weapon', tier: 3, cost: c(['rig_alloy', 3], ['brass', 5], ['spring', 4], ['electronics', 2], ['optics', 1]), out: item('ar'), time: 10, blueprint: 'bp_ar', note: 'Late game. Needs Rig 7 alloy.' },
  // ---- Ammo ----
  { id: 'ammo_pistol', name: 'Pistol Rounds ×12', cat: 'ammo', tier: 1, cost: c(['scrap', 2], ['gunpowder', 1]), out: item('ammo_pistol', 12), time: 2 },
  { id: 'ammo_shell', name: 'Shotgun Shells ×6', cat: 'ammo', tier: 1, cost: c(['scrap', 2], ['gunpowder', 2], ['cloth', 1]), out: item('ammo_shell', 6), time: 2 },
  { id: 'ammo_rifle', name: 'Rifle Rounds ×10', cat: 'ammo', tier: 2, cost: c(['brass', 1], ['gunpowder', 2]), out: item('ammo_rifle', 10), time: 3 },
  { id: 'ammo_harpoon', name: 'Harpoon Bolts ×3', cat: 'ammo', tier: 3, cost: c(['pipe', 2], ['scrap', 3]), out: item('ammo_harpoon', 3), time: 3 },
  // ---- Meds ----
  { id: 'bandage', name: 'Bandage ×2', cat: 'meds', tier: 1, cost: c(['cloth', 3]), out: item('bandage', 2), time: 2 },
  { id: 'medkit', name: 'Medkit', cat: 'meds', tier: 2, cost: c(['cloth', 4], ['gunpowder', 1], ['electronics', 1]), out: item('medkit'), time: 4 },
  // ---- Armor ----
  { id: 'helmet_tin', name: 'Tin Helmet', cat: 'armor', tier: 1, cost: c(['scrap', 8], ['cloth', 2]), out: item('helmet_tin'), time: 4 },
  { id: 'vest_scrap', name: 'Scrap Plate Vest', cat: 'armor', tier: 2, cost: c(['scrap', 14], ['cloth', 4], ['spring', 2]), out: item('vest_scrap'), time: 6 },
  { id: 'helmet_diving', name: 'Diving Helmet', cat: 'armor', tier: 3, cost: c(['brass', 6], ['optics', 1], ['scrap', 6]), out: item('helmet_diving'), time: 8, blueprint: 'bp_diving' },
  // ---- Boat parts (spent at the dockyard) ----
  { id: 'plate_kit', name: 'Hull Plating Kit', cat: 'boat', tier: 1, cost: c(['scrap', 8], ['plank', 2]), out: item('plate_kit'), time: 4 },
  { id: 'motor_kit', name: 'Outboard Rebuild Kit', cat: 'boat', tier: 2, cost: c(['engine_parts', 1], ['spring', 2], ['electronics', 1]), out: item('motor_kit'), time: 5 },
  { id: 'engine_parts', name: 'Engine Parts', cat: 'boat', tier: 2, cost: c(['scrap', 10], ['pipe', 2], ['electronics', 2]), out: item('engine_parts'), time: 5, note: 'Salvage your own.' },
  // ---- Raiding (econ5): you must carry one to start a raid; it's used up when the alarm sounds ----
  { id: 'pry_bar', name: 'Pry Bar', cat: 'base', tier: 1, cost: c(['scrap', 10]), out: item('pry_bar'), time: 3, note: 'Carry one to raid a base (used up). Pries gates open.' },
  // ---- Bench upgrades ----
  { id: 'bench_2', name: 'Brass bench', cat: 'bench', tier: 1, cost: c(['scrap', 20], ['plank', 8], ['spring', 4], ['brass', 3]), out: { kind: 'bench', level: 2 }, time: 8, note: 'Unlocks tier 2 recipes.' },
  { id: 'bench_3', name: 'Rig-alloy bench', cat: 'bench', tier: 2, cost: c(['rig_alloy', 2], ['brass', 6], ['electronics', 4], ['engine_parts', 2]), out: { kind: 'bench', level: 3 }, time: 10, note: 'Unlocks tier 3 recipes.' },
  // ---- Base parts (GDD §8): built in place on your homestead ----
  { id: 'walls_1', name: 'Palisade walls', cat: 'base', tier: 1, cost: c(['plank', 16], ['cloth', 2]), out: { kind: 'base', part: 'walls', level: 1 }, time: 6, note: 'Cover around the yard. Raiders need +5 s on the vault.' },
  { id: 'walls_2', name: 'Plank & scrap walls', cat: 'base', tier: 2, cost: c(['plank', 12], ['scrap', 20], ['pipe', 4]), out: { kind: 'base', part: 'walls', level: 2 }, time: 8, note: 'Vault hold +10 s.' },
  { id: 'walls_3', name: 'Iron-clad walls', cat: 'base', tier: 3, cost: c(['scrap', 30], ['brass', 4], ['rig_alloy', 1]), out: { kind: 'base', part: 'walls', level: 3 }, time: 10, note: 'Vault hold +15 s.' },
  { id: 'gate_1', name: 'Dock gate', cat: 'base', tier: 1, cost: c(['plank', 8], ['scrap', 4]), out: { kind: 'base', part: 'gate', level: 1 }, time: 5, note: 'Raiders must pry it 10 s before the vault.' },
  { id: 'gate_2', name: 'Barred gate', cat: 'base', tier: 2, cost: c(['plank', 6], ['scrap', 12], ['spring', 2]), out: { kind: 'base', part: 'gate', level: 2 }, time: 6, note: 'Pry time 20 s.' },
  { id: 'gate_3', name: 'Steel gate', cat: 'base', tier: 3, cost: c(['scrap', 20], ['brass', 3], ['engine_parts', 1]), out: { kind: 'base', part: 'gate', level: 3 }, time: 8, note: 'Pry time 30 s.' },
  { id: 'tower_1', name: 'Lookout post', cat: 'base', tier: 1, cost: c(['plank', 10], ['cloth', 2]), out: { kind: 'base', part: 'tower', level: 1 }, time: 5, note: 'Earlier raid warning.' },
  { id: 'tower_2', name: 'Watchtower', cat: 'base', tier: 2, cost: c(['plank', 14], ['scrap', 8], ['optics', 1]), out: { kind: 'base', part: 'tower', level: 2 }, time: 7 },
  { id: 'tower_3', name: 'Signal tower', cat: 'base', tier: 3, cost: c(['scrap', 16], ['electronics', 4], ['radio_parts', 2]), out: { kind: 'base', part: 'tower', level: 3 }, time: 9 },
  { id: 'vault_1', name: 'Strongbox vault', cat: 'base', tier: 1, cost: c(['scrap', 12], ['spring', 2]), out: { kind: 'base', part: 'vault', level: 1 }, time: 5, note: 'Looks the part. Raiders still need 45 s (+ walls).' },
  { id: 'vault_2', name: 'Iron vault', cat: 'base', tier: 2, cost: c(['scrap', 20], ['brass', 2], ['spring', 3]), out: { kind: 'base', part: 'vault', level: 2 }, time: 7 },
  { id: 'vault_3', name: 'Brass-bound vault', cat: 'base', tier: 3, cost: c(['brass', 6], ['rig_alloy', 1], ['electronics', 2]), out: { kind: 'base', part: 'vault', level: 3 }, time: 9 },
];
export const RECIPE_BY_ID = new Map(RECIPES.map((r) => [r.id, r]));
export function recipe(id: unknown): Recipe | undefined { return typeof id === 'string' ? RECIPE_BY_ID.get(id) : undefined; }

/** Recipes known from the start (no blueprint). */
export function recipeKnown(r: Recipe, learned: readonly string[]): boolean { return !r.blueprint || learned.includes(r.blueprint); }

/** Count of an item across a stack list (stash). */
export function countList(list: readonly (ItemStack | null)[], id: string): number { let n = 0; for (const s of list) if (s && s.id === id) n += s.n; return n; }

export interface CraftState { bench: number; learned: readonly string[]; base: Record<BasePart, number>; }

/** Why a recipe can't be crafted right now ([] = craftable). Human-readable lines, also shown as "locked" reasons. */
export function missingFor(r: Recipe, stash: readonly ItemStack[], st: CraftState): string[] {
  const out: string[] = [];
  if (r.blueprint && !st.learned.includes(r.blueprint)) out.push(`Blueprint: ${ITEMS[r.blueprint]?.name.replace('Blueprint: ', '') ?? r.blueprint}`);
  if (st.bench < r.tier) out.push(`${BENCH_NAME[r.tier]} (tier ${r.tier})`);
  if (r.out.kind === 'bench' && st.bench !== r.out.level - 1) out.push(st.bench >= r.out.level ? 'Already built' : `${BENCH_NAME[r.out.level - 1]} first`);
  if (r.out.kind === 'base') {
    const cur = st.base[r.out.part] ?? 0;
    if (cur >= r.out.level) out.push('Already built');
    else if (cur !== r.out.level - 1) out.push(`${BASE_PART_NAME[r.out.part]} level ${r.out.level - 1} first`);
  }
  for (const k of r.cost) { const have = countList(stash, k.id); if (have < k.n) out.push(`${k.n - have} ${ITEMS[k.id]?.name ?? k.id}`); }
  return out;
}

/** Recipe names that consume `itemId` (for "Used in: …" tooltips). */
const usedInCache = new Map<string, string[]>();
export function usedIn(itemId: string): string[] {
  let u = usedInCache.get(itemId);
  if (!u) { u = RECIPES.filter((r) => r.cost.some((k) => k.id === itemId)).map((r) => r.name.replace(/ ×\d+$/, '')); usedInCache.set(itemId, u); }
  return u;
}

/** Remove a recipe's cost from a stash list (validated first by the caller). Returns false (and changes nothing) if short. */
export function consumeCost(stash: ItemStack[], cost: readonly ItemStack[]): boolean {
  for (const k of cost) if (countList(stash, k.id) < k.n) return false;
  for (const k of cost) {
    let left = k.n;
    for (let i = stash.length - 1; i >= 0 && left > 0; i--) {
      const s = stash[i]; if (s.id !== k.id) continue;
      const t = Math.min(left, s.n); s.n -= t; left -= t;
      if (s.n <= 0) stash.splice(i, 1);
    }
  }
  return true;
}

/** Roll 0–2 mods for a freshly crafted weapon (35% none, 45% one, 20% two). Melee gets melee mods. */
export function rollMods(itemId: string, rng: () => number): string[] {
  const w = ITEMS[itemId]?.weapon; if (!w) return [];
  const pool = WEAPON_MODS.filter((m) => m.melee === (w.cls === 'melee'));
  const r = rng(); const n = r < 0.35 ? 0 : r < 0.8 ? 1 : 2;
  const out: string[] = [];
  while (out.length < n && out.length < pool.length) { const m = pool[Math.floor(rng() * pool.length)]; if (!out.includes(m.id)) out.push(m.id); }
  return out.sort();
}

/** Blueprint drops added to the loot tables (tier → entries), consumed by server/src/loot.ts. */
export const BLUEPRINT_LOOT: { tier: number; id: string; w: number }[] = [
  { tier: 2, id: 'bp_shotgun', w: 1.2 }, { tier: 2, id: 'bp_rifle', w: 0.8 },
  { tier: 3, id: 'bp_shotgun', w: 0.8 }, { tier: 3, id: 'bp_rifle', w: 1.2 }, { tier: 3, id: 'bp_harpoon', w: 1 }, { tier: 3, id: 'bp_diving', w: 0.7 }, { tier: 3, id: 'bp_ar', w: 0.5 },
  { tier: 4, id: 'bp_harpoon', w: 1.4 }, { tier: 4, id: 'bp_diving', w: 1.2 }, { tier: 4, id: 'bp_ar', w: 1.2 },
];
