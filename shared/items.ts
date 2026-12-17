/**
 * OWNER: gameplay worker. Item definitions (GDD §6): weapons with full ballistics, ammo, materials, meds, armor.
 * Keep ids stable: they are persisted in server/data/players/<id>.json stashes.
 */
export type ItemCategory = 'weapon' | 'ammo' | 'material' | 'armor' | 'consumable' | 'boat_part' | 'quest' | /* prog3 */ 'blueprint';
// PROGRESSION (prog3): blueprints, boat kits + crafted weapon mods live in progressionItems.ts.
import { PROGRESSION_ITEMS, moddedWeapon, baseItemId } from './progressionItems';
export type Rarity = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';
export const RARITIES: Rarity[] = ['common', 'uncommon', 'rare', 'epic', 'legendary'];
/** UI chip colours per rarity (faded marine paints, no neon). */
export const RARITY_COLOR: Record<Rarity, string> = {
  common: '#a9a395', uncommon: '#7fa37a', rare: '#5d8fb0', epic: '#a0739e', legendary: '#d39a45',
};

export type AmmoType = 'ammo_pistol' | 'ammo_shell' | 'ammo_rifle' | 'ammo_harpoon';
export type WeaponClass = 'sidearm' | 'smg' | 'shotgun' | 'rifle' | 'assault' | 'special' | 'melee';
/** Equip slot a weapon goes into. 0 = primary, 1 = secondary (sidearm), 2 = melee. */
export type WeaponSlot = 0 | 1 | 2;

export interface WeaponStats {
  cls: WeaponClass;
  slot: WeaponSlot;
  /** Damage per pellet / hit before falloff. */
  damage: number;
  pellets: number;
  /** Rounds per minute (minimum time between shots). */
  rpm: number;
  auto: boolean;
  mag: number;
  /** Seconds. */
  reload: number;
  ammo: AmmoType | null;
  /** Cone half-angle (rad) when hip firing / aiming (standing still). */
  spreadHip: number; spreadAim: number;
  /** Bloom added per shot (0..1 of `bloomMax`), and the extra spread at full bloom (rad). */
  bloomPerShot: number; bloomMax: number;
  /** Camera kick per shot (rad, pitch up) and random yaw kick (rad). */
  recoil: number; recoilYaw: number;
  /** Full damage up to falloff0 (m), linearly down to minMul at falloff1; nothing past range. */
  falloff0: number; falloff1: number; minMul: number; range: number;
  /** Damage multiplier against boat hulls. */
  hullMul: number;
  headMul: number;
  /** Chance (0..1) a trigger pull misfires: click, round lost (cheap guns are unreliable). */
  misfire: number;
  /** Projectile speed (m/s) and gravity (m/s²) for slow projectiles (harpoon). 0 = hitscan. */
  projSpeed: number; projGravity: number;
  /** Asset keys. */
  model: string; sfxShot: string; sfxReload: string;
  /** Long gun held with two hands (support marker). */
  twoHanded: boolean;
  /** Extra cone (rad) when moving at full run speed while hip firing (half of it when aiming). */
  moveSpread: number;
  // ---- Feel (client only: camera, effects; the server never reads these) ----
  /** Fraction of the camera kick that recovers after the shot (the rest is real muzzle climb to pull down). */
  recoilRecover: number;
  /**
   * Horizontal recoil pattern for sustained fire: yaw kick multiplier (× recoilYaw) per shot of a burst (the last
   * entry repeats). Learnable, not random: a small random jitter (recoilYaw × 0.35) is added on top.
   */
  recoilPattern: number[];
  /** Camera shake per shot (0..1). */
  shake: number;
  /** Field of view multiplier when aiming down sights (1 = no zoom). */
  adsFov: number;
  /** Aiming shows a scope overlay (bottle-glass optic) with sway and hold-breath. */
  scope: boolean;
  /** Spent case: kind, and when it leaves the gun ('shot' = every shot, 'cycle' = bolt worked after the shot, 'reload' = dumped on reload). */
  shell: { kind: 'brass' | 'rifle' | 'shell'; when: 'shot' | 'cycle' | 'reload' } | null;
}

export interface ItemDef {
  id: string; name: string; category: ItemCategory;
  /** Max stack size. */
  stack: number;
  /** Base value (scrap) for raid 30% rule + trading. */
  value: number;
  rarity: Rarity;
  /** Asset manifest key for the world/inventory model, if any. */
  model?: string;
  weapon?: WeaponStats;
  /** Consumable heal: hp restored, use time (s). */
  heal?: { hp: number; time: number };
  /** Armor: which equip slot, fraction of damage removed. */
  armor?: { slot: 'armor' | 'helmet'; reduce: number };
  /** Short flavour line for tooltips. */
  desc?: string;
}

/**
 * A stack in an inventory. `m` = rounds loaded in a weapon's magazine (weapons only, persisted with the item so a
 * looted gun keeps what was in it).
 */
export interface ItemStack { id: string; n: number; m?: number; /** prog3: crafted weapon mods (ids from progressionItems WEAPON_MODS). */ mods?: string[]; }

const W = (w: Partial<WeaponStats> & Pick<WeaponStats, 'cls' | 'slot' | 'damage' | 'rpm' | 'mag' | 'reload' | 'ammo' | 'model' | 'sfxShot'>): WeaponStats => ({
  pellets: 1, auto: false, spreadHip: 0.035, spreadAim: 0.008, bloomPerShot: 0.25, bloomMax: 0.04, recoil: 0.02, recoilYaw: 0.006,
  falloff0: 40, falloff1: 120, minMul: 0.5, range: 250, hullMul: 0.6, headMul: 2, misfire: 0, projSpeed: 0, projGravity: 0,
  sfxReload: 'sfx_reload_pistol', twoHanded: false, moveSpread: 0.025,
  recoilRecover: 0.8, recoilPattern: [0], shake: 0.1, adsFov: 0.72, scope: false, shell: { kind: 'brass', when: 'shot' }, ...w,
});

export const ITEMS: Record<string, ItemDef> = {
  // ---- Weapons (GDD §6) ----
  pipe_pistol: {
    id: 'pipe_pistol', name: 'Pipe Pistol', category: 'weapon', stack: 1, value: 25, rarity: 'common', model: 'wpn_pipe_pistol',
    desc: 'Welded pipe and a prayer. Misfires.',
    weapon: W({ cls: 'sidearm', slot: 1, damage: 26, rpm: 150, mag: 5 /* econ5: 4 → 5 (one spare round over the 4-shot kill) */, reload: 2.2, ammo: 'ammo_pistol', model: 'wpn_pipe_pistol', sfxShot: 'sfx_shot_pipe_pistol',
      spreadHip: 0.045, spreadAim: 0.014, bloomPerShot: 0.45, bloomMax: 0.05, recoil: 0.04, recoilYaw: 0.012, falloff0: 18, falloff1: 60, minMul: 0.45, range: 140, misfire: 1 / 12,
      moveSpread: 0.03, recoilRecover: 0.85, recoilPattern: [0.3, -0.5, 0.6, -0.4], shake: 0.2, adsFov: 0.8, shell: { kind: 'brass', when: 'reload' } }),
  },
  revolver: {
    id: 'revolver', name: 'Nail Revolver', category: 'weapon', stack: 1, value: 90, rarity: 'uncommon', model: 'wpn_revolver',
    desc: 'Six heavy nails. Hits like a door.',
    weapon: W({ cls: 'sidearm', slot: 1, damage: 40, rpm: 150, mag: 6, reload: 3.0, ammo: 'ammo_pistol', model: 'wpn_revolver', sfxShot: 'sfx_shot_revolver', sfxReload: 'sfx_reload_revolver',
      spreadHip: 0.03, spreadAim: 0.005, bloomPerShot: 0.5, bloomMax: 0.05, recoil: 0.058, recoilYaw: 0.012, falloff0: 25, falloff1: 80, minMul: 0.5, range: 180,
      moveSpread: 0.025, recoilRecover: 0.88, recoilPattern: [0.4, 0.6, -0.2, 0.5], shake: 0.28, adsFov: 0.76, shell: { kind: 'brass', when: 'reload' } }),
  },
  smg: {
    id: 'smg', name: 'Scrap SMG', category: 'weapon', stack: 1, value: 140, rarity: 'uncommon', model: 'wpn_smg',
    desc: 'Tin-can magazine. Sprays more than it shoots.',
    weapon: W({ cls: 'smg', slot: 0, damage: 13, rpm: 600, auto: true, mag: 24, reload: 2.4, ammo: 'ammo_pistol', model: 'wpn_smg', sfxShot: 'sfx_shot_smg', twoHanded: true,
      spreadHip: 0.05, spreadAim: 0.02, bloomPerShot: 0.09, bloomMax: 0.06, recoil: 0.011, recoilYaw: 0.008, falloff0: 15, falloff1: 55, minMul: 0.4, range: 150, misfire: 1 / 200,
      moveSpread: 0.012, recoilRecover: 0.72, recoilPattern: [0, 0.5, -0.4, 0.8, -0.8, 1, -0.6, 0.4, -1, 0.9], shake: 0.07, adsFov: 0.74 }),
  },
  shotgun: {
    id: 'shotgun', name: 'Coachgun', category: 'weapon', stack: 1, value: 160, rarity: 'rare', model: 'wpn_shotgun',
    desc: 'Two barrels. Devastating close.',
    weapon: W({ cls: 'shotgun', slot: 0, damage: 15, pellets: 9, rpm: 280, mag: 2, reload: 2.6, ammo: 'ammo_shell', model: 'wpn_shotgun', sfxShot: 'sfx_shot_shotgun', sfxReload: 'sfx_reload_shotgun', twoHanded: true,
      spreadHip: 0.09, spreadAim: 0.04, bloomPerShot: 0.3, bloomMax: 0.02, recoil: 0.095, recoilYaw: 0.02, falloff0: 6, falloff1: 25, minMul: 0.12, range: 60, headMul: 1.5, hullMul: 0.8,
      moveSpread: 0.02, recoilRecover: 0.9, recoilPattern: [0.6, -0.6], shake: 0.55, adsFov: 0.82, shell: { kind: 'shell', when: 'reload' } }),
  },
  rifle: {
    id: 'rifle', name: 'Driftwood Rifle', category: 'weapon', stack: 1, value: 260, rarity: 'rare', model: 'wpn_rifle',
    desc: 'Bolt action, bottle-glass scope. Patient work.',
    weapon: W({ cls: 'rifle', slot: 0, damage: 72, rpm: 48, mag: 5, reload: 3.4, ammo: 'ammo_rifle', model: 'wpn_rifle', sfxShot: 'sfx_shot_rifle', sfxReload: 'sfx_reload_rifle', twoHanded: true,
      spreadHip: 0.06, spreadAim: 0.0012, bloomPerShot: 0.8, bloomMax: 0.03, recoil: 0.075, recoilYaw: 0.012, falloff0: 120, falloff1: 400, minMul: 0.75, range: 450, hullMul: 0.9,
      moveSpread: 0.035, recoilRecover: 0.92, recoilPattern: [0.5, -0.5], shake: 0.38, adsFov: 0.24, scope: true, shell: { kind: 'rifle', when: 'cycle' } }),
  },
  harpoon: {
    id: 'harpoon', name: 'Harpoon Gun', category: 'weapon', stack: 1, value: 300, rarity: 'epic', model: 'wpn_harpoon',
    desc: 'Slow bolt, huge damage. Punches through wooden hulls.',
    weapon: W({ cls: 'special', slot: 0, damage: 95, rpm: 40, mag: 1, reload: 2.8, ammo: 'ammo_harpoon', model: 'wpn_harpoon', sfxShot: 'sfx_shot_harpoon', sfxReload: 'sfx_reload_rifle', twoHanded: true,
      spreadHip: 0.02, spreadAim: 0.003, bloomPerShot: 0, bloomMax: 0, recoil: 0.05, recoilYaw: 0.01, falloff0: 80, falloff1: 180, minMul: 0.75, range: 180, hullMul: 3.2, headMul: 1.5,
      projSpeed: 84, projGravity: 9 /* econ5: real bolt drop, ~1.2 s and ~6 m of drop at 100 m (was 70 / 5) */, moveSpread: 0.02, recoilRecover: 0.9, shake: 0.3, adsFov: 0.7, shell: null }),
  },
  ar: {
    id: 'ar', name: 'Rigger AR', category: 'weapon', stack: 1, value: 480, rarity: 'legendary', model: 'wpn_ar',
    desc: 'Built from Rig 7 alloy. Reliable at last.',
    weapon: W({ cls: 'assault', slot: 0, damage: 17, rpm: 500, auto: true, mag: 30, reload: 2.6, ammo: 'ammo_rifle', model: 'wpn_ar', sfxShot: 'sfx_shot_ar', sfxReload: 'sfx_reload_rifle', twoHanded: true,
      spreadHip: 0.045, spreadAim: 0.009, bloomPerShot: 0.08, bloomMax: 0.035, recoil: 0.017, recoilYaw: 0.007, falloff0: 40, falloff1: 150, minMul: 0.55, range: 300,
      moveSpread: 0.02, recoilRecover: 0.6, recoilPattern: [0, 0, 0.2, 0.4, 0.7, 1, 1, 0.8, 0.3, -0.4, -0.9, -1, -1, -0.6, 0, 0.6, 1], shake: 0.09, adsFov: 0.62 }),
  },
  machete: {
    id: 'machete', name: 'Machete', category: 'weapon', stack: 1, value: 15, rarity: 'common', model: 'wpn_machete',
    desc: 'Cuts rope, cane and pirates.',
    weapon: W({ cls: 'melee', slot: 2, damage: 45, rpm: 95, mag: 0, reload: 0, ammo: null, model: 'wpn_machete', sfxShot: 'sfx_melee_hit',
      spreadHip: 0, spreadAim: 0, bloomPerShot: 0, bloomMax: 0, recoil: 0.01, recoilYaw: 0.02, falloff0: 2.4, falloff1: 2.4, minMul: 1, range: 2.4, hullMul: 0.2, headMul: 1.3,
      moveSpread: 0, shake: 0.05, adsFov: 1, shell: null }),
  },
  // ---- Ammo ----
  ammo_pistol: { id: 'ammo_pistol', name: 'Pistol Rounds', category: 'ammo', stack: 60, value: 1, rarity: 'common', model: 'ammo_box' },
  ammo_shell: { id: 'ammo_shell', name: 'Shotgun Shells', category: 'ammo', stack: 24, value: 2, rarity: 'common', model: 'ammo_box' },
  ammo_rifle: { id: 'ammo_rifle', name: 'Rifle Rounds', category: 'ammo', stack: 40, value: 3, rarity: 'uncommon', model: 'ammo_box' },
  ammo_harpoon: { id: 'ammo_harpoon', name: 'Harpoon Bolts', category: 'ammo', stack: 8, value: 8, rarity: 'rare' },
  // ---- Meds ----
  bandage: { id: 'bandage', name: 'Bandage', category: 'consumable', stack: 10, value: 3, rarity: 'common', heal: { hp: 25, time: 2.5 }, desc: 'Restores 25 health.' },
  medkit: { id: 'medkit', name: 'Medkit', category: 'consumable', stack: 3, value: 30, rarity: 'uncommon', model: 'medkit', heal: { hp: 70, time: 5 }, desc: 'Restores 70 health. Slow.' },
  // ---- Armor ----
  vest_scrap: { id: 'vest_scrap', name: 'Scrap Plate Vest', category: 'armor', stack: 1, value: 120, rarity: 'uncommon', armor: { slot: 'armor', reduce: 0.3 }, desc: 'Body damage -30%.' },
  helmet_tin: { id: 'helmet_tin', name: 'Tin Helmet', category: 'armor', stack: 1, value: 60, rarity: 'uncommon', armor: { slot: 'helmet', reduce: 0.25 }, desc: 'Head damage -25%.' },
  helmet_diving: { id: 'helmet_diving', name: 'Diving Helmet', category: 'armor', stack: 1, value: 380, rarity: 'epic', armor: { slot: 'helmet', reduce: 0.5 }, desc: 'Head damage -50%. Brass and nerve.' },
  // ---- Materials (GDD §6) ----
  scrap: { id: 'scrap', name: 'Scrap Metal', category: 'material', stack: 50, value: 2, rarity: 'common' },
  pipe: { id: 'pipe', name: 'Pipe', category: 'material', stack: 20, value: 4, rarity: 'common' },
  spring: { id: 'spring', name: 'Spring', category: 'material', stack: 20, value: 6, rarity: 'common' },
  plank: { id: 'plank', name: 'Wood Plank', category: 'material', stack: 30, value: 2, rarity: 'common' },
  cloth: { id: 'cloth', name: 'Cloth', category: 'material', stack: 30, value: 2, rarity: 'common' },
  gunpowder: { id: 'gunpowder', name: 'Gunpowder', category: 'material', stack: 40, value: 5, rarity: 'uncommon' },
  electronics: { id: 'electronics', name: 'Electronics', category: 'material', stack: 20, value: 14, rarity: 'uncommon' },
  engine_parts: { id: 'engine_parts', name: 'Engine Parts', category: 'boat_part', stack: 10, value: 22, rarity: 'rare' },
  brass: { id: 'brass', name: 'Brass', category: 'material', stack: 20, value: 18, rarity: 'rare' },
  optics: { id: 'optics', name: 'Optics', category: 'material', stack: 5, value: 45, rarity: 'epic' },
  rig_alloy: { id: 'rig_alloy', name: 'Rig Alloy', category: 'material', stack: 10, value: 70, rarity: 'legendary' },
  radio_parts: { id: 'radio_parts', name: 'Radio Parts', category: 'quest', stack: 10, value: 20, rarity: 'rare' },
  // econ5: raids cost something even when you sail in naked (crafted at the Scrap bench, used up when a raid starts).
  pry_bar: { id: 'pry_bar', name: 'Pry Bar', category: 'material', stack: 5, value: 20, rarity: 'common', desc: 'Carry one to raid a base: used up when the alarm sounds. Pries gates open.' },
};

Object.assign(ITEMS, PROGRESSION_ITEMS); // PROGRESSION (prog3)

export function isItem(id: unknown): id is string { return typeof id === 'string' && Object.prototype.hasOwnProperty.call(ITEMS, id); }
/** Item definition; also resolves a modded equip id (`smg~lb.tg`, prog3) to its base item. */
export function itemDef(id: string): ItemDef | undefined { if (isItem(id)) return ITEMS[id]; const s = id as unknown; if (typeof s !== 'string' || s.indexOf('~') < 0) return undefined; const b = baseItemId(id); return isItem(b) ? ITEMS[b] : undefined; }
/** Weapon stats; modded equip ids (`smg~lb.tg`, prog3 crafted mods) resolve to the modded stats. */
export function weaponOf(id: string | null | undefined): WeaponStats | undefined {
  if (!id) return undefined;
  if (!id.includes('~')) return itemDef(id)?.weapon;
  const base = itemDef(id)?.weapon; return base ? moddedWeapon(id, base) : undefined;
}
export function stackValue(s: ItemStack): number { return (itemDef(s.id)?.value ?? 0) * s.n; }
export function totalValue(list: readonly (ItemStack | null)[]): number { let v = 0; for (const s of list) if (s) v += stackValue(s); return v; }

/** Ids that live in the sim's reserve counters (ammo + meds), synced from the inventory every tick. */
export const RESERVE_IDS = ['ammo_pistol', 'ammo_shell', 'ammo_rifle', 'ammo_harpoon', 'bandage', 'medkit'] as const;
export type ReserveId = typeof RESERVE_IDS[number];

/** Damage falloff multiplier at distance d for a weapon. */
export function falloffMul(w: WeaponStats, d: number): number {
  if (d <= w.falloff0) return 1;
  if (d >= w.falloff1) return w.minMul;
  return 1 + (w.minMul - 1) * ((d - w.falloff0) / (w.falloff1 - w.falloff0));
}

/** econ5: projectile flight to a horizontal distance (fired level): time (s) and drop (m). */
export function boltFlight(w: WeaponStats, dist: number): { t: number; drop: number } {
  if (!w.projSpeed) return { t: 0, drop: 0 };
  const t = dist / w.projSpeed; return { t, drop: 0.5 * w.projGravity * t * t };
}
/** econ5: the range line for tooltips (bench, stash): "effective to 40 m", or the bolt's flight for slow projectiles. */
export function rangeNote(w: WeaponStats): string {
  if (w.cls === 'melee') return 'melee';
  if (w.projSpeed > 0) { const f = boltFlight(w, 100); return `slow bolt: ${f.t.toFixed(1)} s and ${f.drop.toFixed(0)} m drop at 100 m · full damage to ${w.falloff0} m`; }
  return `effective to ${w.falloff0} m`;
}
