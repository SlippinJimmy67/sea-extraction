/**
 * OWNER: gameplay worker. Loot containers (tiered loot tables, respawn timer, per-player search reveal) and world
 * sacks (death drops / dropped items / spilled boat holds).
 */
import { ITEMS, RARITIES, type ItemStack } from '../../shared/items';
import type { ContainerKind, LootSpot } from '../../shared/sim/lootSpots';
import { makeSlots, addTo, type Slots } from './inventory';
import { BLUEPRINT_LOOT } from '../../shared/crafting'; // prog3

interface Entry { id: string; w: number; min: number; max: number; }
/** Weighted tables per tier. Higher tiers include better guns, armor and rare materials. */
export const LOOT_TABLES: Record<number, Entry[]> = {
  1: [
    { id: 'scrap', w: 20, min: 2, max: 8 }, { id: 'plank', w: 14, min: 2, max: 6 }, { id: 'cloth', w: 14, min: 1, max: 5 },
    { id: 'pipe', w: 10, min: 1, max: 3 }, { id: 'spring', w: 6, min: 1, max: 2 }, { id: 'gunpowder', w: 6, min: 1, max: 4 },
    { id: 'ammo_pistol', w: 14, min: 6, max: 18 }, { id: 'ammo_shell', w: 4, min: 2, max: 6 }, { id: 'bandage', w: 10, min: 1, max: 2 },
    { id: 'pipe_pistol', w: 4, min: 1, max: 1 }, { id: 'machete', w: 3, min: 1, max: 1 }, { id: 'electronics', w: 2, min: 1, max: 1 },
    { id: 'revolver', w: 1, min: 1, max: 1 }, { id: 'helmet_tin', w: 1, min: 1, max: 1 },
  ],
  2: [
    { id: 'scrap', w: 10, min: 4, max: 12 }, { id: 'gunpowder', w: 8, min: 2, max: 6 }, { id: 'electronics', w: 8, min: 1, max: 3 },
    { id: 'spring', w: 6, min: 1, max: 3 }, { id: 'engine_parts', w: 4, min: 1, max: 2 }, { id: 'brass', w: 4, min: 1, max: 3 },
    { id: 'ammo_pistol', w: 12, min: 12, max: 30 }, { id: 'ammo_shell', w: 8, min: 4, max: 10 }, { id: 'ammo_rifle', w: 6, min: 5, max: 15 },
    { id: 'bandage', w: 8, min: 1, max: 3 }, { id: 'medkit', w: 4, min: 1, max: 1 },
    { id: 'revolver', w: 3, min: 1, max: 1 }, { id: 'smg', w: 3, min: 1, max: 1 }, { id: 'shotgun', w: 2, min: 1, max: 1 },
    { id: 'rifle', w: 1, min: 1, max: 1 }, { id: 'vest_scrap', w: 2, min: 1, max: 1 }, { id: 'helmet_tin', w: 2, min: 1, max: 1 },
    { id: 'radio_parts', w: 3, min: 1, max: 2 }, { id: 'ammo_harpoon', w: 1, min: 1, max: 3 },
  ],
  3: [
    { id: 'electronics', w: 8, min: 2, max: 4 }, { id: 'engine_parts', w: 6, min: 1, max: 3 }, { id: 'brass', w: 6, min: 2, max: 5 },
    { id: 'optics', w: 3, min: 1, max: 1 }, { id: 'rig_alloy', w: 2, min: 1, max: 2 },
    { id: 'ammo_rifle', w: 10, min: 10, max: 30 }, { id: 'ammo_shell', w: 6, min: 6, max: 12 }, { id: 'ammo_harpoon', w: 4, min: 2, max: 5 },
    { id: 'medkit', w: 6, min: 1, max: 2 }, { id: 'smg', w: 4, min: 1, max: 1 }, { id: 'shotgun', w: 4, min: 1, max: 1 },
    { id: 'rifle', w: 3, min: 1, max: 1 }, { id: 'harpoon', w: 2, min: 1, max: 1 }, { id: 'ar', w: 1, min: 1, max: 1 },
    { id: 'vest_scrap', w: 4, min: 1, max: 1 }, { id: 'helmet_diving', w: 1, min: 1, max: 1 },
  ],
};
LOOT_TABLES[4] = LOOT_TABLES[3].map((e) => ({ ...e, w: ITEMS[e.id].rarity === 'common' ? e.w * 0.5 : e.w * 1.6 }));
// PROGRESSION (prog3): blueprints are rare loot (learned when extracted); late-game ones only in tier 3-4 caches.
for (const b of BLUEPRINT_LOOT) LOOT_TABLES[b.tier].push({ id: b.id, w: b.w, min: 1, max: 1 });

/** Kind bias: ammo crates roll ammo, toolboxes materials, chests an extra roll. */
const KIND_BIAS: Record<ContainerKind, (id: string) => number> = {
  crate_wood: () => 1,
  crate_military: (id) => (ITEMS[id].category === 'weapon' || ITEMS[id].category === 'armor' ? 2.2 : 1),
  chest: (id) => (ITEMS[id].rarity !== 'common' ? 1.8 : 0.8),
  crate_ammo: (id) => (ITEMS[id].category === 'ammo' ? 4 : 0.4),
  barrel: (id) => (ITEMS[id].category === 'material' ? 1.6 : 0.6),
  toolbox: (id) => (ITEMS[id].category === 'material' || ITEMS[id].category === 'boat_part' ? 3 : 0.3),
};
const SLOTS: Record<ContainerKind, number> = { crate_wood: 6, crate_military: 8, chest: 10, crate_ammo: 6, barrel: 4, toolbox: 6 };

export type Rng = () => number;
export function mulberry(seed: number): Rng {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Roll a container's contents. */
export function rollLoot(tier: number, kind: ContainerKind, rng: Rng): ItemStack[] {
  const table = LOOT_TABLES[Math.max(1, Math.min(4, tier))];
  const bias = KIND_BIAS[kind];
  const weights = table.map((e) => e.w * bias(e.id));
  const total = weights.reduce((a, b) => a + b, 0);
  const n = 2 + Math.floor(rng() * (tier >= 3 ? 4 : 3)) + (kind === 'chest' ? 1 : 0);
  const out: ItemStack[] = [];
  for (let k = 0; k < n; k++) {
    let r = rng() * total; let i = 0;
    while (i < table.length - 1 && r >= weights[i]) { r -= weights[i]; i++; }
    const e = table[i];
    const cnt = e.min + Math.floor(rng() * (e.max - e.min + 1));
    const def = ITEMS[e.id];
    const st: ItemStack = { id: e.id, n: Math.min(cnt, def.stack) };
    if (def.weapon && def.weapon.mag > 0) st.m = Math.floor(rng() * (def.weapon.mag + 1));
    out.push(st);
  }
  return out;
}

export const RESPAWN_TICKS = 60 * 240;
export const SACK_LIFETIME_TICKS = 60 * 60 * 10;

export interface Container {
  id: number;
  kind: ContainerKind | 'sack';
  name: string;
  x: number; y: number; z: number; yaw: number;
  tier: number;
  items: Slots;
  /** Per player id: how many slots have been revealed by searching. */
  revealed: Map<number, number>;
  /** Tick at which an emptied / opened container re-rolls (0 = not scheduled). */
  respawnAt: number;
  /** Sacks: tick at which they vanish. */
  expiresAt: number;
  spot?: LootSpot;
  /** Sack floats on the water (spilled hold / dropped at sea). */
  floating?: boolean;
}

export const KIND_NAME: Record<ContainerKind | 'sack', string> = {
  crate_wood: 'Wooden crate', crate_military: 'Military crate', chest: 'Sea chest', crate_ammo: 'Ammo crate', barrel: 'Barrel', toolbox: 'Toolbox', sack: 'Loot sack',
};

export function makeContainer(id: number, spot: LootSpot, rng: Rng): Container {
  const c: Container = {
    id, kind: spot.kind, name: spot.name ?? KIND_NAME[spot.kind], x: spot.x, y: spot.y, z: spot.z, yaw: spot.yaw, tier: spot.tier,
    items: makeSlots(SLOTS[spot.kind]), revealed: new Map(), respawnAt: 0, expiresAt: 0, spot,
  };
  refill(c, rng);
  return c;
}

export function refill(c: Container, rng: Rng): void {
  c.items = makeSlots(c.items.length);
  for (const s of rollLoot(c.tier, c.kind as ContainerKind, rng)) addTo(c.items, s);
  c.revealed.clear(); c.respawnAt = 0;
}

export function makeSack(id: number, x: number, y: number, z: number, stacks: ItemStack[], now: number, name = 'Loot sack'): Container {
  const items = makeSlots(Math.max(8, Math.min(24, stacks.length + 2)));
  for (const s of stacks) if (addTo(items, s) > 0) { items.push({ ...s }); }
  return { id, kind: 'sack', name, x, y, z, yaw: (id * 1.7) % 6.28, tier: 0, items, revealed: new Map(), respawnAt: 0, expiresAt: now + SACK_LIFETIME_TICKS };
}

/** Seconds to reveal the next item (escalates with rarity: the slot machine). */
export function revealDelayTicks(s: ItemStack | null, first: boolean): number {
  const r = s ? RARITIES.indexOf(ITEMS[s.id]?.rarity ?? 'common') : 0;
  return Math.round(60 * ((first ? 0.55 : 0.35) + r * 0.3));
}
