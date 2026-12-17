/**
 * OWNER: progression worker (round 3). Radio board (E at the radio by your shack): the starter contract chain and
 * today's three dailies with progress and rewards, plus your base (parts, raid cooldown) and raid log.
 */
import { audio } from '../audio/audio'; // polish5: panel sounds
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
  onClaim: (id: string) => void = () => {};

  constructor(parent: HTMLElement) {
    this.root = el('div', 'pg hidden', parent);
    const box = el('div', 'pg-box', this.root);
    const top = el('div', 'pg-top', box);
    el('h1', '', top, 'Radio board'); this.sub = el('span', 'sub', top);
    const main = el('div', 'pg-main', box); main.style.marginTop = '12px';
    this.list = el('div', 'pg-list', main); this.list.style.width = '520px'; this.list.style.gap = '8px';
    this.detail = el('div', 'pg-detail', main);
    el('div', 'pg-help', box, '<span><b>Esc</b> close</span><span>Finished contracts: <b>Claim</b> to move the reward into your stash</span>');
  }
  open(): void { this.isOpen = true; this.root.classList.remove('hidden'); this.render(); audio.uiSfx('open'); }
  close(): void { if (!this.isOpen) return; this.isOpen = false; this.root.classList.add('hidden'); audio.uiSfx('close'); this.onClose(); }
  set(v: ProgView | null): void { this.view = v; if (this.isOpen) this.render(); }

  private render(): void {
    const v = this.view; this.list.innerHTML = ''; this.detail.innerHTML = '';
    if (!v) return;
    const chainDone = !v.contracts.some((c) => !c.daily && !c.done);
    const ready = v.contracts.filter((c) => c.done && !c.claimed).length;
    this.sub.textContent = ready ? `${ready} reward${ready > 1 ? 's' : ''} to claim` : chainDone ? 'Starter contracts done · dailies reset at 00:00 UTC' : 'Contracts';
    const order = [...v.contracts].sort((a, b) => Number(b.done && !b.claimed) - Number(a.done && !a.claimed));
    for (const c of order) {
      const idx = STARTER.findIndex((s) => s.id === c.id);
      const claimable = c.done && !c.claimed;
      const box = el('div', `pg-ctr${c.daily ? ' daily' : ''}${c.done ? ' done' : ''}${claimable ? ' claim' : ''}`, this.list);
      const tag = claimable ? 'Complete' : c.daily ? (c.done ? 'Daily · claimed' : 'Daily') : `Starter ${idx + 1}/${STARTER.length}`;
      box.innerHTML = `<div class="tt">${c.title}<small>${tag}</small></div>`
        + `<div class="ds">${c.desc}</div><div class="bar"><b style="width:${Math.round((c.prog / c.goal) * 100)}%"></b></div>`
        + `<div class="rw"><span style="letter-spacing:.18em;text-transform:uppercase;font-size:12px">${claimable ? 'reward' : `${c.prog}/${c.goal} · reward`}</span>${c.reward.map((r) => `<span>${itemIcon(r.id)}${r.n > 1 ? `${r.n}× ` : ''}${ITEMS[r.id]?.name ?? r.id}</span>`).join('')}</div>`;
      if (claimable) { const b = el('button', 'pg-btn', box, 'Claim'); b.onclick = () => this.onClaim(c.id); }
    }
    const d = this.detail;
    el('div', 'pg-h', d, 'Your base').style.marginTop = '0';
    el('div', 'pg-slots', d, BASE_PARTS.map((p) => `<div class="pg-slot"><div class="hd">${BASE_PART_NAME[p]}${pips(v.base[p], 3)}</div></div>`).join(''));
    el('div', 'pg-note', d, v.cooldown > 0 ? `Raid cooldown: ${Math.floor(v.cooldown / 60)}:${String(v.cooldown % 60).padStart(2, '0')} · nobody can raid you until it ends` : 'Raidable while you are online · 30% of stash value at risk');
    el('div', 'pg-h', d, `Raid log · best trip ${v.bestTrip}`);
    el('div', 'pg-log', d, raidLogHtml(v.raidLog, 10));
  }
}
