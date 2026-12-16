/**
 * OWNER: gameplay worker. Item definitions — STUB for round 1 (loot/crafting arrive next round).
 * Keep ids stable: they are persisted in server/data/players/<id>.json stashes.
 */
export type ItemCategory = 'weapon' | 'ammo' | 'material' | 'armor' | 'consumable' | 'boat_part' | 'quest';

export interface ItemDef {
  id: string; name: string; category: ItemCategory;
  /** Max stack size. */
  stack: number;
  /** Base value (scrap) for raid 30% rule + trading. */
  value: number;
  /** Asset manifest key for the world/inventory model, if any. */
  model?: string;
}

export interface ItemStack { id: string; n: number; }

export const ITEMS: Record<string, ItemDef> = {
  scrap: { id: 'scrap', name: 'Scrap Metal', category: 'material', stack: 50, value: 2 },
  pipe: { id: 'pipe', name: 'Pipe', category: 'material', stack: 20, value: 4 },
  plank: { id: 'plank', name: 'Wood Plank', category: 'material', stack: 30, value: 2 },
  cloth: { id: 'cloth', name: 'Cloth', category: 'material', stack: 30, value: 2 },
  gunpowder: { id: 'gunpowder', name: 'Gunpowder', category: 'material', stack: 40, value: 5 },
  ammo_pistol: { id: 'ammo_pistol', name: 'Pistol Rounds', category: 'ammo', stack: 60, value: 1 },
  pipe_pistol: { id: 'pipe_pistol', name: 'Pipe Pistol', category: 'weapon', stack: 1, value: 25, model: 'wpn_pipe_pistol' },
  machete: { id: 'machete', name: 'Machete', category: 'weapon', stack: 1, value: 15, model: 'wpn_machete' },
  bandage: { id: 'bandage', name: 'Bandage', category: 'consumable', stack: 10, value: 3 },
};

export function isItem(id: string): boolean { return id in ITEMS; }
