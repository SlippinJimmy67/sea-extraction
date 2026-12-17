/**
 * OWNER: progression worker (round 3). Items added by the meta loop (blueprints, boat kits) and crafted-weapon mods.
 *
 * Merged into `ITEMS` by shared/items.ts (one marked line) so every existing lookup (cleanStack, loot, values)
 * knows them. Type-only imports from items.ts: no runtime import cycle.
 *
 * Weapon mods: a crafted weapon stack carries `mods: string[]`. The sim sees the weapon as `<id>~<mod>.<mod>` in
 * `PlayerState.eq` (see `eqIdOf`), and `weaponOf()` resolves that to the modded stats via `moddedWeapon` below, so
 * server combat, client prediction and the HUD all agree without touching the sim.
 */
import type { ItemDef, ItemStack, WeaponStats } from './items';

export const PROGRESSION_ITEMS: Record<string, ItemDef> = {
  // ---- Blueprints: rare loot; learned (consumed) when extracted to your stash. Raidable while unlearned. ----
  bp_shotgun: { id: 'bp_shotgun', name: 'Blueprint: Coachgun', category: 'blueprint', stack: 1, value: 90, rarity: 'rare', desc: 'Sketched on a sail-cloth scrap. Extract it to learn the Coachgun.' },
  bp_rifle: { id: 'bp_rifle', name: 'Blueprint: Driftwood Rifle', category: 'blueprint', stack: 1, value: 120, rarity: 'rare', desc: 'A gunsmith\'s notebook page. Extract it to learn the Driftwood Rifle.' },
  bp_harpoon: { id: 'bp_harpoon', name: 'Blueprint: Harpoon Gun', category: 'blueprint', stack: 1, value: 180, rarity: 'epic', desc: 'Whaler\'s plans, oil-stained. Extract it to learn the Harpoon Gun.' },
  bp_ar: { id: 'bp_ar', name: 'Blueprint: Rigger AR', category: 'blueprint', stack: 1, value: 300, rarity: 'legendary', desc: 'Rig 7 machinist schematics. Extract it to learn the Rigger AR.' },
  bp_diving: { id: 'bp_diving', name: 'Blueprint: Diving Helmet', category: 'blueprint', stack: 1, value: 160, rarity: 'epic', desc: 'Salvage-diver drawings. Extract it to learn the Diving Helmet.' },
  // ---- Boat kits (crafted at the bench, spent at the dockyard on upgrades) ----
  plate_kit: { id: 'plate_kit', name: 'Hull Plating Kit', category: 'boat_part', stack: 5, value: 40, rarity: 'uncommon', desc: 'Riveted scrap panels, cut to fit a hull.' },
  motor_kit: { id: 'motor_kit', name: 'Outboard Rebuild Kit', category: 'boat_part', stack: 5, value: 70, rarity: 'rare', desc: 'Pistons, gaskets and a prayer. Makes an engine sing.' },
};

// ───────────────────────── crafted weapon mods ─────────────────────────
export interface WeaponModDef {
  id: string;
  /** Short code used in `eq` ids (`smg~tg.lb`). */
  code: string;
  name: string;
  /** One-line effect for tooltips. */
  effect: string;
  /** Melee-only or firearm-only. */
  melee: boolean;
  apply(w: WeaponStats): void;
}

export const WEAPON_MODS: WeaponModDef[] = [
  { id: 'taped_grip', code: 'tg', name: 'Taped grip', effect: 'less recoil', melee: false, apply: (w) => { w.recoil *= 0.8; w.recoilYaw *= 0.85; } },
  { id: 'long_barrel', code: 'lb', name: 'Long barrel', effect: 'more range', melee: false, apply: (w) => { w.falloff0 *= 1.2; w.falloff1 *= 1.2; w.range *= 1.15; } },
  { id: 'trued_bore', code: 'tb', name: 'Trued bore', effect: 'tighter aim', melee: false, apply: (w) => { w.spreadAim *= 0.8; w.spreadHip *= 0.9; } },
  { id: 'oiled_action', code: 'oa', name: 'Oiled action', effect: 'faster reload', melee: false, apply: (w) => { w.reload *= 0.85; w.misfire *= 0.5; } },
  { id: 'weighted_stock', code: 'ws', name: 'Weighted stock', effect: 'steadier bursts', melee: false, apply: (w) => { w.bloomPerShot *= 0.85; w.recoilYaw *= 0.7; } },
  { id: 'hot_loads', code: 'hl', name: 'Hot-load chamber', effect: '+6% damage, more kick', melee: false, apply: (w) => { w.damage *= 1.06; w.recoil *= 1.1; } },
  { id: 'honed_edge', code: 'he', name: 'Honed edge', effect: '+10% damage', melee: true, apply: (w) => { w.damage *= 1.1; } },
  { id: 'wrapped_hilt', code: 'wh', name: 'Wrapped hilt', effect: 'faster swings', melee: true, apply: (w) => { w.rpm *= 1.1; } },
];
const BY_CODE = new Map(WEAPON_MODS.map((m) => [m.code, m]));
const BY_ID = new Map(WEAPON_MODS.map((m) => [m.id, m]));
export function modDef(id: string): WeaponModDef | undefined { return BY_ID.get(id); }

/** Stable, validated mod list (known ids, deduped, at most 2, sorted). */
export function cleanMods(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = [...new Set(raw.filter((m): m is string => typeof m === 'string' && BY_ID.has(m)))].sort().slice(0, 2);
  return out.length ? out : undefined;
}

/** The id the sim sees for an equipped stack: `smg` or `smg~lb.tg`. */
export function eqIdOf(s: ItemStack | null | undefined): string {
  if (!s) return '';
  if (!s.mods?.length) return s.id;
  return `${s.id}~${s.mods.map((m) => BY_ID.get(m)?.code ?? '').filter(Boolean).join('.')}`;
}
/** `smg~lb.tg` → `smg`. */
export function baseItemId(id: string): string { const k = id.indexOf('~'); return k < 0 ? id : id.slice(0, k); }
/** Mod ids encoded in an eq id. */
export function modsOfEqId(id: string): string[] {
  const k = id.indexOf('~'); if (k < 0) return [];
  return id.slice(k + 1).split('.').map((c) => BY_CODE.get(c)?.id).filter((m): m is string => !!m);
}

const modCache = new Map<string, WeaponStats>();
/** Stats of a modded weapon id (`smg~lb.tg`), memoized. `base` = the unmodded stats. */
export function moddedWeapon(id: string, base: WeaponStats): WeaponStats {
  let w = modCache.get(id);
  if (w) return w;
  w = { ...base };
  for (const m of modsOfEqId(id)) BY_ID.get(m)?.apply(w);
  modCache.set(id, w);
  return w;
}
