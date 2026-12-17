/**
 * OWNER: progression worker (round 3). Radio board (E at the radio by your shack): the starter contract chain and
 * today's three dailies with progress and rewards, plus your base (parts, raid cooldown) and raid log.
 */
import { ITEMS } from '@shared/items';
import { STARTER, type ProgView } from '@shared/progression';
import { BASE_PARTS, BASE_PART_NAME } from '@shared/crafting';
import { itemIcon } from './icons';
import { pips } from './workbench';
import { raidLogHtml } from './raidLog';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement, html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; parent?.appendChild(e); return e;
};

export class RadioUI {
  readonly root: HTMLDivElement;
  private list: HTMLDivElement; private detail: HTMLDivElement; private sub: HTMLElement;
  private view: ProgView | null = null;
  isOpen = false;
  onClose: () => void = () => {};

  constructor(parent: HTMLElement) {
    this.root = el('div', 'pg hidden', parent);
    const box = el('div', 'pg-box', this.root);
    const top = el('div', 'pg-top', box);
    el('h1', '', top, 'Radio board'); this.sub = el('span', 'sub', top);
    const main = el('div', 'pg-main', box); main.style.marginTop = '12px';
    this.list = el('div', 'pg-list', main); this.list.style.width = '520px'; this.list.style.gap = '8px';
    this.detail = el('div', 'pg-detail', main);
    el('div', 'pg-help', box, '<span><b>Esc</b> close</span><span>Rewards are paid into your stash the moment a contract completes</span>');
  }
  open(): void { this.isOpen = true; this.root.classList.remove('hidden'); this.render(); }
  close(): void { if (!this.isOpen) return; this.isOpen = false; this.root.classList.add('hidden'); this.onClose(); }
  set(v: ProgView | null): void { this.view = v; if (this.isOpen) this.render(); }

  private render(): void {
    const v = this.view; this.list.innerHTML = ''; this.detail.innerHTML = '';
    if (!v) return;
    const chainDone = !v.contracts.some((c) => !c.daily);
    this.sub.textContent = chainDone ? 'Starter contracts done · dailies reset at 00:00 UTC' : 'Contracts';
    for (const c of v.contracts) {
      const idx = STARTER.findIndex((s) => s.id === c.id);
      const box = el('div', `pg-ctr${c.daily ? ' daily' : ''}${c.done ? ' done' : ''}`, this.list);
      box.innerHTML = `<div class="tt">${c.title}<small>${c.daily ? (c.done ? 'Daily · done' : 'Daily') : `Starter ${idx + 1}/${STARTER.length}`}</small></div>`
        + `<div class="ds">${c.desc}</div><div class="bar"><b style="width:${Math.round((c.prog / c.goal) * 100)}%"></b></div>`
        + `<div class="rw"><span style="letter-spacing:.18em;text-transform:uppercase;font-size:12px">${c.prog}/${c.goal} · reward</span>${c.reward.map((r) => `<span>${itemIcon(r.id)}${r.n > 1 ? `${r.n}× ` : ''}${ITEMS[r.id]?.name ?? r.id}</span>`).join('')}</div>`;
    }
    const d = this.detail;
    el('div', 'pg-h', d, 'Your base').style.marginTop = '0';
    el('div', 'pg-slots', d, BASE_PARTS.map((p) => `<div class="pg-slot"><div class="hd">${BASE_PART_NAME[p]}${pips(v.base[p], 3)}</div></div>`).join(''));
    el('div', 'pg-note', d, v.cooldown > 0 ? `Raid cooldown: ${Math.floor(v.cooldown / 60)}:${String(v.cooldown % 60).padStart(2, '0')} · nobody can raid you until it ends` : 'Raidable while you are online · 30% of stash value at risk');
    el('div', 'pg-h', d, `Raid log · best trip ${v.bestTrip}`);
    el('div', 'pg-log', d, raidLogHtml(v.raidLog, 10));
  }
}
