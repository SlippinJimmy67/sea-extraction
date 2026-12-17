/**
 * OWNER: progression worker (round 3). Dockyard screen (E at the board on your homestead dock): the boat path
 * (raft → skiff → reinforced skiff → runner / trawler → tug) with what each costs or needs, the selected boat's stats
 * with upgrades applied, its four upgrade slots (3 levels each), launch / buy / free daily skiff.
 */
import { audio } from '../audio/audio'; // polish5: panel sounds
import { ITEMS } from '@shared/items';
import { BOATS, type BoatType } from '@shared/boats';
import {
  REFUEL_FULL_S, BOAT_OFFERS, NO_UPGRADES, SLOT_NAME, UPGRADE_MAX, boatName, boatSlots, fuelCap, isReinforced, packUpgrades, upgradedDef, upgradeCost,
  type BoatSlot, type ProgView, type Upgrades,
} from '@shared/progression';
import { itemIcon } from './icons';
import { pips } from './workbench';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement, html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; parent?.appendChild(e); return e;
};
const PATH: BoatType[][] = [['raft'], ['skiff'], ['runner', 'trawler'], ['tug']];
const SLOT_EFFECT: Record<BoatSlot, string> = { engine: '+8% top speed, +12% acceleration per level', plating: '+15% hull per level · riveted plates', cargo: '+2 hold slots per level · crates on deck', tank: '+35% fuel per level · jerrycan rack' };
const KN = 1.944;

export class DockyardUI {
  readonly root: HTMLDivElement;
  private list: HTMLDivElement; private detail: HTMLDivElement; private sub: HTMLElement; private right: HTMLElement;
  private sel: BoatType = 'skiff';
  private view: ProgView | null = null;
  isOpen = false;
  onBuy: (t: BoatType) => void = () => {};
  onUpgrade: (t: BoatType, s: BoatSlot) => void = () => {};
  onLaunch: (t: BoatType) => void = () => {};
  onFreeSkiff: () => void = () => {};
  onClose: () => void = () => {};

  constructor(parent: HTMLElement) {
    this.root = el('div', 'pg hidden', parent);
    const box = el('div', 'pg-box', this.root);
    const top = el('div', 'pg-top', box);
    el('h1', '', top, 'Dockyard'); this.sub = el('span', 'sub', top); this.right = el('span', 'right', top);
    const main = el('div', 'pg-main', box); main.style.marginTop = '12px';
    this.list = el('div', 'pg-list pg-path', main); this.list.style.width = '340px';
    this.detail = el('div', 'pg-detail', main);
    el('div', 'pg-help', box, '<span><b>Click</b> select</span><span><b>Esc</b> close</span><span>Paid from your stash · sunk boats are lost · the raft is always free</span>');
  }

  open(): void { this.isOpen = true; this.root.classList.remove('hidden'); if (this.view) this.sel = this.view.active === 'raft' && !this.view.boats.skiff ? 'skiff' : this.view.active; this.render(); audio.uiSfx('open'); }
  close(): void { if (!this.isOpen) return; this.isOpen = false; this.root.classList.add('hidden'); audio.uiSfx('close'); this.onClose(); }
  set(v: ProgView | null): void { this.view = v; if (this.isOpen) this.render(); }

  private owned(t: BoatType): boolean { return t === 'raft' || !!this.view?.boats[t]; }
  private ups(t: BoatType): Upgrades { return this.view?.boats[t]?.up ?? { ...NO_UPGRADES }; }
  /** Same rules as the server's ProgressionServer.boatLocked (display only). */
  private lockedWhy(t: BoatType): string {
    const v = this.view; if (!v || t === 'raft' || t === 'skiff' || v.boats[t]) return '';
    if (t === 'runner' || t === 'trawler') {
      const sk = v.boats.skiff; const past = v.unlocked.some((x) => x === 'runner' || x === 'trawler' || x === 'tug');
      if (!past && !(sk && isReinforced('skiff', sk.up))) return 'Needs a Reinforced Skiff';
      if (v.bench < 2) return 'Needs the Brass bench';
      return '';
    }
    if (!v.unlocked.some((x) => x === 'runner' || x === 'trawler')) return 'Needs a Runner or Trawler';
    if (v.bench < 3) return 'Needs the Rig-alloy bench';
    return '';
  }

  private render(): void {
    const v = this.view;
    this.sub.textContent = v ? `Active: ${boatName(v.active, this.ups(v.active))}` : '';
    this.right.textContent = v ? `Stash value ${v.stashValue}` : '';
    this.list.innerHTML = '';
    PATH.forEach((tier, i) => {
      if (i) el('div', 'arrow', this.list, '▼');
      for (const t of tier) {
        const own = this.owned(t); const act = v?.active === t; const why = this.lockedWhy(t);
        const row = el('div', `pg-row${t === this.sel ? ' sel' : ''}${!own && why ? ' locked' : ''}`, this.list);
        row.style.setProperty('--rar', own ? 'var(--teal)' : 'var(--ink-faint)');
        const tag = act ? '<span class="pg-tag act">Active</span>' : own ? '<span class="pg-tag own">Owned</span>' : why ? '<span class="pg-tag lock">Locked</span>' : '<span class="pg-tag buy">Buy</span>';
        const name = own ? boatName(t, this.ups(t)) : BOATS[t].name;
        const free = t === 'skiff' && !own && v?.freeSkiff ? ' · free replacement today' : '';
        row.innerHTML = `<div><div class="nm">${name}${tag}</div><div class="why${own ? ' ok' : ''}">${own ? `Tier ${BOATS[t].tier} · ${t === 'raft' ? 'always free' : 'yours'}` : why || `Tier ${BOATS[t].tier}${free}`}</div></div>`;
        row.onclick = () => { this.sel = t; this.render(); };
      }
    });
    this.renderDetail();
  }

  private renderDetail(): void {
    const d = this.detail; d.innerHTML = ''; const v = this.view; const t = this.sel;
    const own = this.owned(t); const u = this.ups(t); const def = upgradedDef(t, own ? packUpgrades(u) : 0); const base = BOATS[t];
    el('div', 'hero', d, `<div><h2>${own ? boatName(t, u) : base.name}</h2><div class="stat">${base.motor ? 'Outboard / diesel' : 'Oar & sail · never runs dry'} · ${base.seats.length} seat${base.seats.length > 1 ? 's' : ''}</div></div>`);
    el('div', 'pg-h', d, 'Stats');
    const st = el('div', 'pg-stats', d);
    const row = (label: string, val: number, baseVal: number, max: number, txt: string) => {
      st.insertAdjacentHTML('beforeend', `<span>${label}</span><div class="bar"><u style="left:0;width:${Math.min(100, (val / max) * 100)}%"></u><b style="width:${Math.min(100, (baseVal / max) * 100)}%"></b></div><em>${txt}</em>`);
    };
    row('Speed', def.maxSpeed, base.maxSpeed, 20, `${(def.maxSpeed * KN).toFixed(0)} kn`);
    row('Hull', def.hull, base.hull, 1100, `${def.hull}`);
    row('Hold', def.hold, base.hold, 30, `${def.hold}`);
    if (base.motor) row('Fuel', fuelCap(t, own ? packUpgrades(u) : 0), fuelCap(t, 0), 700, `${Math.round(fuelCap(t, own ? packUpgrades(u) : 0) / 60)} min`);
    if (own) {
      el('div', 'pg-h', d, 'Upgrades · visible on the boat');
      const slots = el('div', 'pg-slots', d);
      for (const s of boatSlots(t)) {
        const lvl = u[s]; const box = el('div', 'pg-slot', slots);
        box.innerHTML = `<div class="hd">${SLOT_NAME[s]}${pips(lvl, UPGRADE_MAX)}</div><div class="eff">${SLOT_EFFECT[s]}</div>`;
        if (lvl < UPGRADE_MAX) {
          const cost = upgradeCost(t, s, lvl + 1); const ok = cost.every((c) => (v?.have[c.id] ?? 0) >= c.n);
          el('div', 'c', box, cost.map((c) => `<span class="${(v?.have[c.id] ?? 0) >= c.n ? '' : 'short'}">${c.n} ${ITEMS[c.id].name}</span>`).join(''));
          const b = el('button', 'pg-btn', box, `Fit level ${lvl + 1}`); b.disabled = !ok; b.onclick = () => { audio.uiSfx('buy'); this.onUpgrade(t, s); };
        } else el('div', 'eff', box, 'Maxed');
      }
      if (!base.motor) el('div', 'pg-note', d, 'No engine or fuel tank: the raft rows and sails forever.');
      else {
        const cap = fuelCap(t, packUpgrades(u)); const f = Math.min(cap, v?.boats[t]?.fuel ?? cap);
        el('div', 'pg-note', d, `Tank ${Math.round((f / cap) * 100)}% · refuels free while moored at your dock (empty to full in ${REFUEL_FULL_S} s)`);
      }
    } else {
      const why = this.lockedWhy(t);
      el('div', 'pg-h', d, why ? `Locked · ${why}` : 'Price');
      if (t !== 'raft') {
        const cost = el('div', 'pg-cost', d);
        for (const c of BOAT_OFFERS[t as Exclude<BoatType, 'raft'>].cost) {
          const have = v?.have[c.id] ?? 0;
          el('div', have >= c.n ? 'ok' : 'short', cost, `${itemIcon(c.id)}<span>${ITEMS[c.id].name}</span><b>${have}/${c.n}</b>`);
        }
        el('div', 'pg-note', d, `Path: ${BOAT_OFFERS[t as Exclude<BoatType, 'raft'>].needs}`);
      }
    }
    const act = el('div', 'pg-act', d);
    el('div', 'pg-prog', act, `<span>${own ? (v?.active === t ? 'Moored at your dock' : 'In the boat shed') : ''}</span>`);
    if (t === 'skiff' && !own && v?.freeSkiff) { const b = el('button', 'pg-btn alt', act, 'Claim free skiff'); b.onclick = () => this.onFreeSkiff(); }
    if (own) { const b = el('button', 'pg-btn', act, v?.active === t ? 'Launched' : 'Launch this boat'); b.disabled = v?.active === t; b.onclick = () => this.onLaunch(t); }
    else if (t !== 'raft') {
      const cost = BOAT_OFFERS[t as Exclude<BoatType, 'raft'>].cost;
      const b = el('button', 'pg-btn', act, `Buy ${base.name}`); b.disabled = !!this.lockedWhy(t) || !cost.every((c) => (v?.have[c.id] ?? 0) >= c.n);
      b.onclick = () => { audio.uiSfx('buy'); this.onBuy(t); };
    }
  }
}
