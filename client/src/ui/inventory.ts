/**
 * OWNER: gameplay worker. Inventory screen: equipment slots, backpack, and the open container / sack / boat hold /
 * stash. Click to quick-move, drag between slots, right-click to drop. Unsearched slots show as unknown until the
 * server reveals them one by one (rarity colour flash). All changes are requests; the server's `inv` push redraws.
 */
import { audio } from '../audio/audio'; // polish5: panel sounds
import { ITEMS, RARITY_COLOR, weaponOf, rangeNote, type ItemStack } from '@shared/items';
import type { InvLoc, InvOp, InvView } from '@shared/protocol';
// prog3: item icons, crafted-mod labels and "Used in: …" in tooltips
import { itemIcon } from './icons';
import { usedInAll } from '@shared/progression';
import { modDef } from '@shared/progressionItems';

const EQ_LABEL = ['Primary', 'Secondary', 'Melee', 'Armor', 'Helmet'];

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement, html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; parent?.appendChild(e); return e;
};

function statLine(s: ItemStack): string {
  const d = ITEMS[s.id]; if (!d) return '';
  const w = d.weapon;
  if (w) {
    if (w.cls === 'melee') return `${w.damage} dmg · melee`;
    return `${w.pellets > 1 ? `${w.pellets}×` : ''}${w.damage} dmg · ${w.rpm} rpm · ${w.mag} rd · ${ITEMS[w.ammo!]?.name ?? ''} · ${rangeNote(w)}`; // econ5
  }
  if (d.heal) return `+${d.heal.hp} health · ${d.heal.time}s`;
  if (d.armor) return d.desc ?? '';
  return `${d.category} · value ${d.value}`;
}

export class InventoryUI {
  readonly root: HTMLDivElement;
  private eqCol: HTMLDivElement; private bagGrid: HTMLDivElement; private extCol: HTMLDivElement;
  private extHead: HTMLDivElement; private extGrid: HTMLDivElement; private extFoot: HTMLDivElement;
  private bagHead: HTMLDivElement;
  private tip: HTMLDivElement;
  private ghost: HTMLDivElement;
  private inv: InvView | null = null;
  private prevExt: string[] = [];
  private drag: { from: InvLoc; x: number; y: number; moved: boolean } | null = null;
  isOpen = false;
  holdAvailable = false;
  onOp: (op: InvOp) => void = () => {};
  onClose: () => void = () => {};
  /** prog3: extra stash footer content (raid log). */
  stashExtra: ((foot: HTMLElement) => void) | null = null;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'inv hidden', parent);
    const panel = el('div', 'inv-panel', this.root);
    const left = el('div', 'inv-col', panel);
    el('div', 'inv-h', left, '<span>Equipment</span>');
    this.eqCol = el('div', 'inv-eq', left);
    this.bagHead = el('div', 'inv-h', left);
    this.bagGrid = el('div', 'inv-grid', left);
    this.extCol = el('div', 'inv-col ext', panel);
    this.extHead = el('div', 'inv-h', this.extCol);
    this.extGrid = el('div', 'inv-grid', this.extCol);
    this.extFoot = el('div', 'inv-foot', this.extCol);
    el('div', 'inv-help', this.root, '<span><b>Click</b> quick move</span><span><b>Drag</b> move</span><span><b>Right-click</b> drop</span><span><b>Tab</b> close</span>');
    this.tip = el('div', 'inv-tip', this.root);
    this.ghost = el('div', 'inv-ghost', this.root);
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
    this.root.addEventListener('pointermove', (e) => this.onMove(e));
    this.root.addEventListener('pointerup', (e) => this.onUp(e));
  }

  open(): void { this.isOpen = true; this.root.classList.remove('hidden'); this.render(); audio.uiSfx('open'); }
  close(): void { if (!this.isOpen) return; this.isOpen = false; audio.uiSfx('close'); this.root.classList.add('hidden'); this.tip.style.display = 'none'; this.drag = null; this.ghost.style.display = 'none'; this.onClose(); }

  set(inv: InvView | null): void { this.inv = inv; if (this.isOpen) this.render(); }

  private slotEl(parent: HTMLElement, loc: InvLoc, s: ItemStack | null, opts: { label?: string; hidden?: boolean; reveal?: boolean } = {}): HTMLDivElement {
    const e = el('div', `inv-slot${s ? ' full' : ''}${opts.hidden ? ' hidden-item' : ''}${opts.reveal ? ' reveal' : ''}`, parent);
    e.dataset.c = loc.c; e.dataset.i = String(loc.i);
    if (opts.label && !s) el('span', 'lbl', e, opts.label);
    if (opts.hidden) { el('span', 'q', e, '?'); return e; }
    if (!s) return e;
    const d = ITEMS[s.id];
    const col = RARITY_COLOR[d?.rarity ?? 'common'];
    e.style.setProperty('--rar', col);
    el('span', 'name', e, d?.name ?? s.id);
    el('span', 'pg-i', e, itemIcon(s.id)); // prog3
    if (s.mods?.length) el('span', 'pg-mod', e, s.mods.map((m) => modDef(m)?.name ?? m).join(' · ')); // prog3
    const w = weaponOf(s.id);
    if (w && w.mag > 0) el('span', 'cnt', e, `${s.m ?? 0}/${w.mag}`);
    else if (s.n > 1) el('span', 'cnt', e, `×${s.n}`);
    if (opts.label) el('span', 'lbl small', e, opts.label);
    e.addEventListener('pointerdown', (ev) => {
      if (ev.button === 2) { if (loc.c !== 'ext') this.onOp({ k: 'drop', from: loc }); return; }
      if (ev.button !== 0) return;
      this.drag = { from: loc, x: ev.clientX, y: ev.clientY, moved: false };
      this.ghost.textContent = d?.name ?? s.id; this.ghost.style.setProperty('--rar', col);
    });
    e.addEventListener('pointerenter', () => {
      const mods = s.mods?.map((m) => modDef(m)).filter((m) => !!m).map((m) => `${m!.name}: ${m!.effect}`) ?? []; const used = usedInAll(s.id); // prog3
      this.tip.innerHTML = `<b style="color:${col}">${d?.name ?? s.id}</b><span class="r">${d?.rarity ?? ''}</span><div>${statLine(s)}</div>${d?.desc && !d.armor ? `<i>${d.desc}</i>` : ''}`
        + (mods.length ? `<div class="pg-mods">${mods.join('<br>')}</div>` : '') + (used.length ? `<div class="pg-used">Used in: <em>${used.slice(0, 5).join(', ')}${used.length > 5 ? '…' : ''}</em></div>` : '');
      const r = e.getBoundingClientRect(); this.tip.style.display = 'block'; this.tip.style.left = `${r.right + 8}px`; this.tip.style.top = `${r.top}px`;
    });
    e.addEventListener('pointerleave', () => { this.tip.style.display = 'none'; });
    return e;
  }

  private onMove(e: PointerEvent): void {
    const d = this.drag; if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) { d.moved = true; this.ghost.style.display = 'block'; this.tip.style.display = 'none'; }
    if (d.moved) { this.ghost.style.left = `${e.clientX + 10}px`; this.ghost.style.top = `${e.clientY + 6}px`; }
  }
  private onUp(e: PointerEvent): void {
    const d = this.drag; this.drag = null; this.ghost.style.display = 'none';
    if (!d || e.button !== 0) return;
    if (!d.moved) { this.onOp({ k: 'move', from: d.from }); return; }
    const t = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest('.inv-slot') as HTMLElement | null;
    if (!t || !t.dataset.c) return;
    const to: InvLoc = { c: t.dataset.c as InvLoc['c'], i: Number(t.dataset.i) };
    if (to.c === d.from.c && to.i === d.from.i) return;
    this.onOp({ k: 'move', from: d.from, to });
  }

  private render(): void {
    const inv = this.inv;
    this.eqCol.innerHTML = ''; this.bagGrid.innerHTML = ''; this.extGrid.innerHTML = ''; this.extFoot.innerHTML = '';
    if (!inv) return;
    inv.eq.forEach((s, i) => this.slotEl(this.eqCol, { c: 'eq', i }, s, { label: EQ_LABEL[i] }));
    const used = inv.bag.filter(Boolean).length;
    this.bagHead.innerHTML = `<span>Backpack</span><em>${used}/${inv.bag.length} · value ${inv.carriedValue}</em>`;
    inv.bag.forEach((s, i) => this.slotEl(this.bagGrid, { c: 'bag', i }, s));
    const x = inv.ext;
    this.extCol.classList.toggle('none', !x);
    if (!x) {
      this.extHead.innerHTML = '<span>Nothing open</span>';
      const n = el('div', 'inv-empty', this.extGrid, 'Search a crate or sack with <b>E</b>, or open your stash at home.');
      if (this.holdAvailable) { const b = el('button', 'inv-btn', n, 'Open boat hold'); b.onclick = () => this.onOp({ k: 'open', what: 'hold' }); }
      this.prevExt = [];
      return;
    }
    const sub = x.kind === 'stash' ? `value ${x.value}` : x.searching ? 'searching…' : `${x.items.filter(Boolean).length} items`;
    this.extHead.innerHTML = `<span>${x.name}</span><em>${sub}</em>`;
    const now = x.items.map((s) => (s ? s.id : ''));
    x.items.forEach((s, i) => {
      const hidden = !s && i < x.items.length && x.hidden > 0 && this.isHiddenSlot(x, i);
      const reveal = !!s && x.kind === 'cont' && !this.prevExt[i] && this.prevExt.length === now.length;
      this.slotEl(this.extGrid, { c: 'ext', i }, s, { hidden, reveal });
    });
    this.prevExt = now;
    if (x.kind === 'stash') {
      el('div', 'inv-risk', this.extFoot, `<span>At risk if raided</span><b>${x.atRisk}</b><small>30% of stash value</small>`);
      this.stashExtra?.(this.extFoot); // prog3: raid log
    } else if (x.items.some(Boolean)) {
      const b = el('button', 'inv-btn', this.extFoot, 'Take all'); b.onclick = () => this.onOp({ k: 'takeAll' });
    }
  }

  /** Slots past the revealed prefix that hold something are drawn as unknown. */
  private isHiddenSlot(x: NonNullable<InvView['ext']>, i: number): boolean {
    // The server nulls unrevealed slots; it reports how many of them hold items. Show that many "?" after the last revealed item.
    let lastShown = -1; x.items.forEach((s, k) => { if (s) lastShown = k; });
    return i > lastShown && i <= lastShown + x.hidden;
  }
}
