/**
 * OWNER: gameplay worker. Server-side inventory model (slot lists with stacking) + validated move/equip rules.
 * Pure TS (runs in Node and in the in-browser offline server).
 */
import { ITEMS, itemDef, isItem, RESERVE_IDS, weaponOf, type ItemStack } from '../../shared/items';
import { cleanMods } from '../../shared/progressionItems'; // prog3: crafted weapon mods

export const BAG_SLOTS = 12;
/** Equip slots: 0 primary, 1 secondary, 2 melee, 3 armor, 4 helmet. */
export const EQ_SLOTS = 5;
export const EQ_NAMES = ['Primary', 'Secondary', 'Melee', 'Armor', 'Helmet'];

export type Slots = (ItemStack | null)[];

export function makeSlots(n: number): Slots { return Array.from({ length: n }, () => null); }

/** Validate/clean an untrusted stack (persisted data, client-provided). */
export function cleanStack(s: unknown): ItemStack | null {
  if (!s || typeof s !== 'object') return null;
  const o = s as { id?: unknown; n?: unknown; m?: unknown };
  if (!isItem(o.id)) return null;
  const def = ITEMS[o.id];
  const n = Math.floor(Number(o.n));
  if (!Number.isFinite(n) || n <= 0) return null;
  const out: ItemStack = { id: o.id, n: Math.min(n, def.stack) };
  const w = def.weapon;
  if (w && Number.isFinite(Number(o.m))) out.m = Math.max(0, Math.min(w.mag, Math.floor(Number(o.m))));
  if (w) { const mods = cleanMods((o as { mods?: unknown }).mods); if (mods) out.mods = mods; } // prog3
  return out;
}

/** Can stack `s` go into equip slot `i`? */
export function fitsEq(id: string, i: number): boolean {
  const d = itemDef(id); if (!d) return false;
  if (i <= 2) return !!d.weapon && d.weapon.slot === i;
  if (i === 3) return d.armor?.slot === 'armor';
  if (i === 4) return d.armor?.slot === 'helmet';
  return false;
}
/** Preferred equip slot for an item, or -1. */
export function eqSlotFor(id: string): number {
  const d = itemDef(id); if (!d) return -1;
  if (d.weapon) return d.weapon.slot;
  if (d.armor) return d.armor.slot === 'armor' ? 3 : 4;
  return -1;
}

/** Add a stack into slots (merging first). Returns the leftover count (0 = all fit). */
export function addTo(slots: Slots, stack: ItemStack): number {
  const def = itemDef(stack.id); if (!def) return 0;
  let n = stack.n;
  if (def.stack > 1) {
    for (const s of slots) {
      if (n <= 0) break;
      if (s && s.id === stack.id && s.n < def.stack) { const k = Math.min(n, def.stack - s.n); s.n += k; n -= k; }
    }
  }
  for (let i = 0; i < slots.length && n > 0; i++) {
    if (slots[i]) continue;
    const k = Math.min(n, def.stack);
    slots[i] = { id: stack.id, n: k, ...(stack.m !== undefined ? { m: stack.m } : {}), ...(stack.mods ? { mods: [...stack.mods] } : {}) };
    n -= k;
  }
  return n;
}

/** Total count of an item id in slots. */
export function countIn(slots: Slots, id: string): number { let n = 0; for (const s of slots) if (s && s.id === id) n += s.n; return n; }

/** Remove up to n of an id (from the last stacks first). Returns how many were removed. */
export function removeFrom(slots: Slots, id: string, n: number): number {
  let left = n;
  for (let i = slots.length - 1; i >= 0 && left > 0; i--) {
    const s = slots[i]; if (!s || s.id !== id) continue;
    const k = Math.min(left, s.n); s.n -= k; left -= k;
    if (s.n <= 0) slots[i] = null;
  }
  return n - left;
}

/** Unlimited list (stash): merge stacks without slot limits. */
export function addToList(list: ItemStack[], stack: ItemStack): void {
  const def = itemDef(stack.id); if (!def) return;
  let n = stack.n;
  if (def.stack > 1) for (const s of list) { if (n <= 0) break; if (s.id === stack.id && s.n < def.stack) { const k = Math.min(n, def.stack - s.n); s.n += k; n -= k; } }
  while (n > 0) { const k = Math.min(n, def.stack); list.push({ id: stack.id, n: k, ...(stack.m !== undefined ? { m: stack.m } : {}), ...(stack.mods ? { mods: [...stack.mods] } : {}) }); n -= k; }
}

export class Inventory {
  bag: Slots = makeSlots(BAG_SLOTS);
  eq: Slots = makeSlots(EQ_SLOTS);

  isEmpty(): boolean { return this.bag.every((s) => !s) && this.eq.every((s) => !s); }
  /** Every stack carried (bag + equipped). */
  all(): ItemStack[] { return [...this.eq, ...this.bag].filter((s): s is ItemStack => !!s).map((s) => ({ ...s })); }
  clear(): void { this.bag = makeSlots(BAG_SLOTS); this.eq = makeSlots(EQ_SLOTS); }
  count(id: string): number { return countIn(this.bag, id); }
  reserves(out: Record<string, number> = {}): Record<string, number> {
    for (const id of RESERVE_IDS) out[id] = this.count(id);
    return out;
  }
  /** Give an item: equip it if the slot is free and it is equippable, else into the bag. Returns leftover. */
  give(stack: ItemStack, autoEquip = true): number {
    const e = eqSlotFor(stack.id);
    if (autoEquip && e >= 0 && !this.eq[e]) { this.eq[e] = { ...stack, n: 1 }; return stack.n - 1 > 0 ? addTo(this.bag, { ...stack, n: stack.n - 1 }) : 0; }
    return addTo(this.bag, stack);
  }
}

/**
 * Move between two slot lists. Merges equal stacks, swaps different ones (if `canSwap`), else moves.
 * Returns true if anything changed.
 */
export function moveStack(src: Slots, si: number, dst: Slots, di: number, accept: (id: string, i: number) => boolean = () => true, acceptBack: (id: string, i: number) => boolean = () => true): boolean {
  const a = src[si]; if (!a) return false;
  if (di < 0 || di >= dst.length) return false;
  if (src === dst && si === di) return false;
  if (!accept(a.id, di)) return false;
  const b = dst[di];
  if (!b) { dst[di] = a; src[si] = null; return true; }
  const def = ITEMS[a.id];
  if (b.id === a.id && def.stack > 1) {
    const k = Math.min(a.n, def.stack - b.n); if (k <= 0) return false;
    b.n += k; a.n -= k; if (a.n <= 0) src[si] = null; return true;
  }
  if (!acceptBack(b.id, si)) return false;
  dst[di] = a; src[si] = b; return true;
}

/** First index in `dst` where `stack` can go (merge target first, then empty), or -1. */
export function slotFor(dst: Slots, stack: ItemStack, accept: (id: string, i: number) => boolean = () => true): number {
  const def = ITEMS[stack.id];
  if (def && def.stack > 1) { const i = dst.findIndex((s, k) => s && s.id === stack.id && s.n < def.stack && accept(stack.id, k)); if (i >= 0) return i; }
  return dst.findIndex((s, k) => !s && accept(stack.id, k));
}

export function isWeaponStack(s: ItemStack | null): boolean { return !!s && !!weaponOf(s.id); }
