/**
 * OWNER: progression worker (round 3). Workbench screen (E at your homestead bench): recipes by category, locked ones
 * listed with exactly what is missing (blueprint, bench tier, materials), costs against your stash, the craft
 * button and the running job's progress. Requests go to the server (`prog` craft op); it validates everything.
 */
import { tutorialEvent } from './tutorial'; // polish5
import { audio } from '../audio/audio'; // polish5: panel sounds
import { ITEMS, RARITY_COLOR, weaponOf, rangeNote } from '@shared/items';
import { RECIPES, missingFor, BENCH_NAME, BASE_PART_NAME, type Recipe, type RecipeCat } from '@shared/crafting';
import type { ProgView } from '@shared/progression';
import { WEAPON_MODS } from '@shared/progressionItems';
import { itemIcon } from './icons';

const TABS: { cat: RecipeCat; label: string }[] = [
  { cat: 'weapon', label: 'Weapons' }, { cat: 'ammo', label: 'Ammo' }, { cat: 'meds', label: 'Meds' }, { cat: 'armor', label: 'Armor' },
  { cat: 'boat', label: 'Boat parts' }, { cat: 'base', label: 'Base' }, { cat: 'bench', label: 'Bench' },
];
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement, html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; parent?.appendChild(e); return e;
};
export const pips = (n: number, max: number) => `<span class="pg-pips">${Array.from({ length: max }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('')}</span>`;

function recipeIcon(r: Recipe): string {
  if (r.out.kind === 'item') return itemIcon(r.out.id);
  if (r.out.kind === 'bench') return itemIcon('motor_kit');
  return itemIcon(r.out.part === 'walls' ? 'plank' : r.out.part === 'gate' ? 'plate_kit' : r.out.part === 'tower' ? 'optics' : 'brass');
}
function recipeRarity(r: Recipe): string { return r.out.kind === 'item' ? RARITY_COLOR[ITEMS[r.out.id]?.rarity ?? 'common'] : r.out.kind === 'bench' ? RARITY_COLOR.rare : RARITY_COLOR.uncommon; }
function stat(r: Recipe): string {
  if (r.out.kind !== 'item') return r.out.kind === 'bench' ? `Unlocks tier ${r.out.level} recipes` : `${BASE_PART_NAME[r.out.part]} · level ${r.out.level}`;
  const d = ITEMS[r.out.id]; const w = weaponOf(r.out.id);
  if (w) return w.cls === 'melee' ? `${w.damage} dmg · melee` : `${w.pellets > 1 ? `${w.pellets}×` : ''}${w.damage} dmg · ${w.rpm} rpm · ${w.mag} rd · ${rangeNote(w)}`; // econ5: effective range
  if (d.heal) return `+${d.heal.hp} health · ${d.heal.time}s`;
  if (d.armor) return d.desc ?? '';
  return `value ${d.value}`;
}

export class WorkbenchUI {
  readonly root: HTMLDivElement;
  private tabs: HTMLDivElement; private list: HTMLDivElement; private detail: HTMLDivElement; private sub: HTMLElement; private right: HTMLElement;
  private tab: RecipeCat = 'weapon';
  private sel = 'revolver';
  private view: ProgView | null = null;
  isOpen = false;
  onCraft: (recipe: string) => void = () => {};
  onClose: () => void = () => {};

  constructor(parent: HTMLElement) {
    this.root = el('div', 'pg hidden', parent);
    const box = el('div', 'pg-box', this.root);
    const top = el('div', 'pg-top', box);
    el('h1', '', top, 'Workbench'); this.sub = el('span', 'sub', top); this.right = el('span', 'right', top);
    this.tabs = el('div', 'pg-tabs', box);
    for (const t of TABS) { const b = el('button', '', this.tabs, t.label); b.dataset.cat = t.cat; b.onclick = () => { audio.uiSfx('tab'); this.tab = t.cat; this.sel = RECIPES.find((r) => r.cat === t.cat)?.id ?? ''; this.render(); }; }
    const main = el('div', 'pg-main', box);
    this.list = el('div', 'pg-list', main); this.detail = el('div', 'pg-detail', main);
    el('div', 'pg-help', box, '<span><b>Click</b> select</span><span><b>Enter</b> craft</span><span><b>Esc</b> close</span><span>Uses materials from your stash</span>');
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  open(): void { this.isOpen = true; this.root.classList.remove('hidden'); this.render(); audio.uiSfx('open'); tutorialEvent('bench'); }
  close(): void { if (!this.isOpen) return; this.isOpen = false; this.root.classList.add('hidden'); audio.uiSfx('close'); this.onClose(); }
  set(v: ProgView | null): void { this.view = v; this.recv = this.clock(); if (this.isOpen) this.render(); }
  /** Seconds clock for the job countdown (the net's server clock, so it tracks the sim rather than wall time). */
  clock: () => number = () => performance.now() / 1000;
  private recv = 0;
  /** Seconds left on the running job (interpolated locally between server views). */
  jobLeft(): number { const j = this.view?.job; return j ? Math.max(0, j.t - (this.clock() - this.recv)) : 0; }
  key(code: string): boolean { if (code === 'Enter') { this.craft(); return true; } return false; }
  select(id: string): void { const r = RECIPES.find((x) => x.id === id); if (r) { this.tab = r.cat; this.sel = id; if (this.isOpen) this.render(); } }

  private craft(): void { const v = this.view; const r = RECIPES.find((x) => x.id === this.sel); if (!v || !r || v.job) return; if (!this.missing(r).length) { audio.uiSfx('craft'); this.onCraft(r.id); } }
  private stash() { const have = this.view?.have ?? {}; return Object.entries(have).map(([id, n]) => ({ id, n })); }
  private missing(r: Recipe): string[] { const v = this.view; if (!v) return ['…']; return missingFor(r, this.stash(), { bench: v.bench, learned: v.learned, base: v.base }); }

  /** Live job progress (called every frame while open). */
  tick(): void {
    const j = this.view?.job; if (!this.isOpen || !j) return;
    const left = this.jobLeft();
    const bar = this.detail.querySelector('.pg-prog .bar b') as HTMLElement | null; const sp = this.detail.querySelector('.pg-prog span') as HTMLElement | null;
    if (bar) bar.style.width = `${Math.round((1 - left / j.total) * 100)}%`;
    if (sp) sp.textContent = `Crafting ${RECIPES.find((x) => x.id === j.recipe)?.name ?? ''} · ${Math.ceil(left)}s`;
  }

  private render(): void {
    const v = this.view;
    this.sub.innerHTML = v ? `${BENCH_NAME[v.bench]}${pips(v.bench, 3)}` : '';
    this.right.textContent = v ? `Stash value ${v.stashValue}` : '';
    for (const b of this.tabs.querySelectorAll('button')) b.classList.toggle('on', b.dataset.cat === this.tab);
    this.list.innerHTML = '';
    const rows = RECIPES.filter((r) => r.cat === this.tab).sort((a, b) => a.tier - b.tier);
    if (!rows.some((r) => r.id === this.sel)) this.sel = rows[0]?.id ?? '';
    for (const r of rows) {
      const miss = this.missing(r); const locked = miss.some((m) => m.startsWith('Blueprint') || m.includes('(tier') || m.includes('first') || m === 'Already built');
      const row = el('div', `pg-row${r.id === this.sel ? ' sel' : ''}${locked ? ' locked' : ''}`, this.list);
      row.style.setProperty('--rar', recipeRarity(r));
      row.innerHTML = `${recipeIcon(r)}<div><div class="nm">${r.name}</div><div class="why${miss.length ? '' : ' ok'}">${miss.length ? (locked ? `Locked · ${miss[0]}` : `Need ${miss.slice(0, 2).join(', ')}${miss.length > 2 ? '…' : ''}`) : 'Ready to craft'}</div></div><span class="t">T${r.tier}</span>`;
      row.onclick = () => { this.sel = r.id; this.render(); };
    }
    this.renderDetail();
  }

  private renderDetail(): void {
    const d = this.detail; d.innerHTML = '';
    const r = RECIPES.find((x) => x.id === this.sel); const v = this.view; if (!r) return;
    const hero = el('div', 'hero', d);
    hero.innerHTML = `${recipeIcon(r)}<div><h2>${r.name}</h2><div class="stat">${stat(r)}</div>${r.out.kind === 'item' && ITEMS[r.out.id]?.desc ? `<div class="desc">${ITEMS[r.out.id].desc}</div>` : ''}${r.note ? `<div class="desc">${r.note}</div>` : ''}</div>`;
    (hero.querySelector('svg') as SVGElement | null)?.style.setProperty('color', recipeRarity(r));
    el('div', 'pg-h', d, `Materials · tier ${r.tier} bench · ${r.time}s`);
    const cost = el('div', 'pg-cost', d);
    for (const k of r.cost) {
      const have = v?.have[k.id] ?? 0;
      el('div', have >= k.n ? 'ok' : 'short', cost, `${itemIcon(k.id)}<span>${ITEMS[k.id]?.name ?? k.id}</span><b>${have}/${k.n}</b>`);
    }
    const miss = this.missing(r);
    if (miss.length) el('div', 'pg-miss', d, `Missing: ${miss.join(' · ')}`);
    const outW = r.out.kind === 'item' ? ITEMS[r.out.id]?.weapon : undefined;
    if (outW) {
      const pool = WEAPON_MODS.filter((m) => m.melee === (outW.cls === 'melee'));
      el('div', 'pg-note', d, `Handmade: each one rolls 0–2 mods · ${pool.map((m) => `${m.name} (${m.effect})`).join(' · ')}`);
    }
    const act = el('div', 'pg-act', d);
    const j = v?.job;
    if (j) {
      const left = this.jobLeft();
      el('div', 'pg-prog', act, `<span>Crafting ${RECIPES.find((x) => x.id === j.recipe)?.name ?? ''} · ${Math.ceil(left)}s</span><div class="bar"><b style="width:${Math.round((1 - left / j.total) * 100)}%"></b></div>`);
    } else el('div', 'pg-prog', act, `<span>${miss.length ? 'Gather what is missing' : 'Ready'}</span>`);
    const b = el('button', 'pg-btn', act, j ? 'Working…' : 'Craft'); b.disabled = !!j || miss.length > 0;
    b.onclick = () => this.craft();
  }
}
