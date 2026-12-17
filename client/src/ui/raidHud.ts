/**
 * OWNER: progression worker (round 3). Always-on progression HUD layer:
 *  - toasts (notices, errors, contracts paid, crafted items with their mods, warded plots, raid results)
 *  - RAID ALARM banner for the owner (grace countdown → vault under attack %), vault-crack bar for the raider
 *  - full-screen blueprint card for the finder (others get a toast: server-wide announcement)
 *  - fuel gauge while driving a metered boat, craft progress at the bench, the "next unlock" line on the trip card
 *  - the alarm horn (synthesised: two-tone diesel horn, spatialised, audible ~300 m)
 */
import { ITEMS, RARITY_COLOR, type ItemStack } from '@shared/items';
import { modDef } from '@shared/progressionItems';
import { RECIPES } from '@shared/crafting';
import { BOATS } from '@shared/boats';
import type { BaseView, ProgEvent, ProgView } from '@shared/progression';
import { getAudioContext } from '../assets/loader';
import { itemIcon } from './icons';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement, html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; parent?.appendChild(e); return e;
};
const rewardHtml = (r: ItemStack[]) => r.map((s) => `${itemIcon(s.id)}<span>${s.n > 1 ? `${s.n}× ` : ''}${ITEMS[s.id]?.name ?? s.id}</span>`).join('');

export class RaidHud {
  readonly root: HTMLDivElement;
  private toasts: HTMLDivElement;
  private alarm: HTMLDivElement; private alarmH: HTMLElement; private alarmP: HTMLElement; private alarmBar: HTMLElement;
  private vault: HTMLDivElement; private vaultBar: HTMLElement; private vaultHd: HTMLElement; private vaultP: HTMLElement;
  private card: HTMLDivElement;
  private fuel: HTMLDivElement; private fuelBar: HTMLElement; private fuelVal: HTMLElement;
  private craft: HTMLDivElement; private craftHd: HTMLElement; private craftBar: HTMLElement;
  private alarmUntil = 0;
  private alarmStart = 0; private alarmGrace = 15; private alarmBy = '';
  private cardT = 0;
  private tripAt = -1;
  /** econ5: "Sail home" (H during your raid alarm): request / cancel the 10 s channel. */
  onSailHome: ((cancel: boolean) => void) | null = null;
  private sailEnd = 0; private alarmHint: HTMLElement;
  private keyH = (e: KeyboardEvent) => {
    if (e.code !== 'KeyH' || e.repeat || !this.alarm.classList.contains('show')) return;
    const t = e.target as HTMLElement | null; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    this.onSailHome?.(this.sailEnd > 0);
  };

  constructor(parent: HTMLElement) {
    this.root = el('div', '', parent); this.root.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
    this.toasts = el('div', 'pg-toasts', this.root);
    this.alarm = el('div', 'pg-alarm', this.root);
    el('div', 'k', this.alarm, 'Raid alarm');
    this.alarmH = el('h2', '', this.alarm); this.alarmP = el('p', '', this.alarm);
    this.alarmBar = el('b', '', el('div', 'bar', this.alarm));
    this.alarmHint = el('p', 'hint', this.alarm); this.alarmHint.style.cssText = 'font-size:14px;opacity:.85;margin-top:6px;';
    addEventListener('keydown', this.keyH);
    this.vault = el('div', 'pg-vault', this.root);
    this.vaultHd = el('div', 'hd', this.vault); this.vaultBar = el('b', '', el('div', 'bar', this.vault)); this.vaultP = el('p', '', this.vault);
    this.card = el('div', 'pg-card', this.root);
    this.card.addEventListener('pointerdown', () => this.hideCard());
    this.fuel = el('div', 'pg-fuel', this.root);
    const lb = el('div', 'hud-label', this.fuel, '<span>Fuel</span>'); this.fuelVal = el('span', '', lb);
    this.fuelBar = el('b', '', el('div', 'hud-bar', this.fuel));
    this.craft = el('div', 'pg-craftbar', this.root);
    this.craftHd = el('div', 'hd', this.craft); this.craftBar = el('b', '', el('div', 'bar', this.craft));
  }

  get cardOpen(): boolean { return this.card.classList.contains('show'); }
  hideCard(): void { this.card.classList.remove('show'); }

  toast(html: string, kind: '' | 'err' | 'ok' | 'rust' = '', secs = 4): void {
    const t = el('div', `pg-toast ${kind}`, this.toasts, html);
    while (this.toasts.children.length > 4) this.toasts.firstElementChild?.remove();
    setTimeout(() => t.classList.add('fade'), secs * 1000);
    setTimeout(() => t.remove(), secs * 1000 + 450);
  }

  /** Handle one progression event (myName for "mine" checks on raid results). */
  event(e: ProgEvent, hornAt: (x: number, y: number, z: number) => void): void {
    switch (e.e) {
      case 'notice': this.toast(e.text, 'rust', 5); return;
      case 'error': this.toast(e.text, 'err', 3.5); return;
      case 'contract':
        if (e.ready) this.toast(`<small>Contract complete</small> ${e.title} · claim the reward at your radio board`, 'ok', 6);
        else this.toast(`<small>Reward claimed</small> ${rewardHtml(e.reward)} · in your stash`, 'ok', 5);
        return;
      case 'crafted': {
        const r = RECIPES.find((x) => x.id === e.recipe);
        const mods = e.item?.mods?.map((m) => modDef(m)?.name).filter(Boolean) ?? [];
        this.toast(`${e.item ? itemIcon(e.item.id) : ''}<small>Crafted</small> ${r?.name ?? e.recipe}${mods.length ? ` · <span style="color:var(--teal)">${mods.join(' · ')}</span>` : ''}`, 'ok', 5);
        return;
      }
      case 'bought': this.toast(`<small>Dockyard</small> ${BOATS[e.type].name} is yours · launched at your mooring`, 'ok', 5); return;
      case 'upgraded': this.toast(`<small>Dockyard</small> ${BOATS[e.type].name}: ${e.slot} level ${e.level} fitted`, 'ok', 4); return;
      case 'warded': this.toast('<small>Warded</small> The owner is offline: this homestead is fogged and can\'t be entered', 'rust', 4); return;
      case 'boatClaimed': {
        const name = BOATS[e.type].name;
        if (e.mine) this.showBoatCard(e.type, e.fresh, e.salvage);
        else if (e.fresh) this.toast(`<small>Server</small> ${e.by} sailed a stolen ${name} home and kept her`, 'rust', 6);
        return;
      }
      case 'blueprint': {
        const d = ITEMS[e.id];
        if (e.mine) this.showCard(e.id);
        else this.toast(`${itemIcon(e.id)}<small>Server</small> ${e.by} found ${d?.name ?? e.id}`, 'rust', 6);
        return;
      }
      case 'raidAlert':
        this.alarmBy = e.attacker; this.alarmStart = performance.now(); this.alarmGrace = e.grace; this.alarmUntil = Infinity;
        return;
      case 'raidStart':
        this.toast(`<small>Raid</small> Alarm raised on ${e.owner}'s homestead · the vault unlocks after the grace`, 'rust', 6);
        return;
      case 'raidEnd': {
        this.alarmUntil = 0; this.sailEnd = 0;
        if (e.mine === 'defender') this.toast(e.result === 'success' ? `<small>Raid</small> ${e.attacker} cracked your vault · −${e.value} value. Hunt them down before they extract.` : `<small>Raid</small> You held off ${e.attacker}${e.why ? ` (${e.why})` : ''}${e.value ? ` · their gear (+${e.value}) is in your stash` : ''}`, e.result === 'success' ? 'err' : 'ok', 8);
        else if (e.mine === 'attacker') this.toast(e.result === 'success' ? `<small>Vault cracked</small> +${e.value} value in your pack · get it home to keep it` : `<small>Raid failed</small> ${e.why === 'left' ? 'You left the plot' : e.why === 'timeout' ? 'Out of time' : e.why === 'offline' ? `${e.owner} went offline · raid called off` : 'You fell'}`, e.result === 'success' ? 'ok' : 'err', 8);
        return;
      }
      case 'horn': hornAt(e.x, e.y, e.z); return;
      case 'sailHome': // econ5
        if (e.state === 'start') this.sailEnd = performance.now() + e.s * 1000;
        else { this.sailEnd = 0; if (e.state === 'done') this.toast('<small>Raid</small> You\'re home · your pack waits in a sack where you were', 'ok', 6); else this.toast('Sail home cancelled', 'rust', 3); }
        return;
    }
  }

  private showCard(id: string): void {
    const d = ITEMS[id]; const r = RECIPES.find((x) => x.blueprint === id);
    this.card.style.setProperty('--rar', RARITY_COLOR[d?.rarity ?? 'rare']);
    this.card.innerHTML = `<div class="in"><div class="k">Blueprint found</div><div class="big">${itemIcon(r?.out.kind === 'item' ? r.out.id : id)}</div><h1>${r?.name ?? d?.name ?? id}</h1>`
      + `<p>Recipe learned · craft it at your workbench (tier ${r?.tier ?? 1})</p><p style="font-size:15px;color:var(--ink-faint)">The whole sea heard about it.</p><div class="go">Click to continue</div></div>`;
    this.card.classList.add('show'); this.cardT = performance.now();
  }

  private showBoatCard(type: keyof typeof BOATS, fresh: boolean, salvage: ItemStack[]): void {
    const d = BOATS[type];
    this.card.style.setProperty('--rar', fresh ? RARITY_COLOR.epic : RARITY_COLOR.uncommon);
    const hull = `<svg viewBox="0 0 120 64" width="120" height="64" aria-hidden="true"><path d="M8 34 L112 34 L98 52 Q60 58 20 52 Z" fill="#7a4a2e" stroke="#e8dcc4" stroke-width="2"/>`
      + `<rect x="46" y="18" width="30" height="16" fill="#2f5d5a" stroke="#e8dcc4" stroke-width="2"/><path d="M58 18 L58 6" stroke="#e8dcc4" stroke-width="2"/><path d="M58 6 L72 10 L58 14" fill="#a8402c"/></svg>`;
    this.card.innerHTML = `<div class="in"><div class="k">${fresh ? 'Boat claimed' : 'Prize brought home'}</div><div class="big">${hull}</div><h1>${d.name}</h1>`
      + (fresh
        ? `<p>She's yours now · launch her from your dockyard (hull ${d.hull}, hold ${d.hold})</p><p style="font-size:15px;color:var(--ink-faint)">The whole sea heard you took her from the pirates.</p>`
        : `<p>You already own one · stripped for parts</p><div class="pg-salv">${rewardHtml(salvage)}</div>`)
      + '<div class="go">Click to continue</div></div>';
    this.card.classList.add('show'); this.cardT = performance.now();
  }

  /** Per frame. `bases` for the owner banner, `vault` = own crack progress, fuel / craft bars. */
  update(o: { myHome: string; bases: BaseView[]; vault: { p: number; home: string; gate?: number } | null; fuel: { v: number; cap: number } | null; craft: { name: string; p: number; left: number } | null; uiOpen: boolean }): void {
    // Owner alarm.
    const mine = o.bases.find((b) => b.home === o.myHome);
    const raid = mine?.raid ?? null;
    if (this.alarmUntil && !raid && performance.now() - this.alarmStart > 3000) this.alarmUntil = 0;
    const show = !!this.alarmUntil && !o.uiOpen;
    this.alarm.classList.toggle('show', show);
    if (show) {
      const left = Math.max(0, this.alarmGrace - (performance.now() - this.alarmStart) / 1000);
      this.alarmH.textContent = `${raid?.attacker ?? this.alarmBy} landed on your homestead`;
      if (left > 0 && raid?.phase !== 'open') { this.alarmP.textContent = `Vault locked for ${Math.ceil(left)} s · get home and defend it`; this.alarmBar.style.width = `${(left / this.alarmGrace) * 100}%`; }
      else if (raid?.phase === 'breach') { const g = raid.gate ?? 0; this.alarmP.textContent = g > 0 ? `They're prying your gate · ${Math.round(g * 100)}%` : 'Your gate is holding · they must pry it open'; this.alarmBar.style.width = `${g * 100}%`; }
      else { const p = raid?.p ?? 0; this.alarmP.textContent = p > 0 ? `Vault under attack · ${Math.round(p * 100)}% cracked` : 'Vault open to attack · stop them at the stash'; this.alarmBar.style.width = `${p * 100}%`; }
      // econ5: Sail home.
      const sl = this.sailEnd ? Math.max(0, (this.sailEnd - performance.now()) / 1000) : 0;
      this.alarmHint.textContent = this.sailEnd ? `Sailing home · ${sl.toFixed(1)} s · any hit cancels (H to stop)` : 'Far out? Press H to sail home (10 s · your pack stays behind in a sack, gear stays on)';
    }
    // Raider vault bar.
    this.vault.classList.toggle('show', !!o.vault && !o.uiOpen);
    if (o.vault) {
      const b = o.bases.find((x) => x.home === o.vault!.home);
      const grace = b?.raid?.phase === 'grace'; const gate = o.vault.gate; // econ5: gate prying first
      const pct = gate !== undefined ? gate : o.vault.p;
      this.vaultHd.innerHTML = `<span>${grace ? 'Alarm raised' : gate !== undefined ? 'Prying the gate' : 'Cracking vault'}</span><em>${b?.owner ? `${b.owner}'s homestead` : ''} · ${Math.round(pct * 100)}%</em>`;
      this.vaultBar.style.width = `${pct * 100}%`;
      this.vaultP.textContent = grace ? 'Vault locked during the alarm grace' : gate !== undefined ? 'Hold E at their gate · any hit resets · then the vault' : 'Hold E at the vault · any hit resets · then sail it home';
    }
    // Fuel.
    this.fuel.classList.toggle('show', !!o.fuel);
    if (o.fuel) { const f = o.fuel.v / Math.max(1, o.fuel.cap); this.fuelBar.style.width = `${f * 100}%`; this.fuelVal.textContent = f <= 0 ? 'EMPTY · limping' : `${Math.ceil(o.fuel.v / 60)} min`; this.fuel.classList.toggle('low', f < 0.2); }
    // Crafting at the bench (outside the workbench screen).
    this.craft.classList.toggle('show', !!o.craft && !o.uiOpen);
    if (o.craft) { this.craftHd.innerHTML = `<span>Crafting ${o.craft.name}</span><span>${Math.ceil(o.craft.left)}s</span>`; this.craftBar.style.width = `${o.craft.p * 100}%`; }
    if (this.cardOpen && performance.now() - this.cardT > 7000) this.hideCard();
  }

  /** Trip card was just shown: add / refresh the "Next unlock" line from the latest view. */
  tripShown(): void { this.tripAt = performance.now(); }
  tripNext(v: ProgView | null): void {
    if (this.tripAt < 0 || performance.now() - this.tripAt > 6000) return;
    const card = document.querySelector('.hud-trip'); if (!card) return;
    card.querySelector('.pg-next')?.remove();
    const n = v?.next; if (!n) return;
    el('div', 'pg-next', card as HTMLElement, `Next unlock: <b>${n.label}</b> · ${n.have}/${n.need} ${n.item}<div class="bar"><b style="width:${Math.round((n.have / n.need) * 100)}%"></b></div>`);
  }

  /** Two-tone foghorn from (x,y,z), relative to the listener position. */
  horn(rel: { x: number; z: number; d: number }): void {
    let ctx: AudioContext;
    try { ctx = getAudioContext(); } catch { return; }
    if (ctx.state !== 'running') return;
    const t = ctx.currentTime; const vol = Math.max(0.05, Math.min(0.6, 40 / Math.max(20, rel.d)));
    const out = ctx.createGain(); out.gain.value = 0;
    const pan = ctx.createStereoPanner(); pan.pan.value = Math.max(-0.9, Math.min(0.9, rel.x));
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.max(400, 2400 - rel.d * 5);
    out.connect(lp); lp.connect(pan); pan.connect(ctx.destination);
    for (const [k, start] of [[0, 0], [1, 1.5], [2, 3.0]] as const) {
      for (const f of [146.8, 185, 220]) {
        const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f * (k === 1 ? 0.89 : 1);
        const g = ctx.createGain(); g.gain.value = 0;
        g.gain.setValueAtTime(0, t + start); g.gain.linearRampToValueAtTime(vol * 0.22, t + start + 0.08); g.gain.setValueAtTime(vol * 0.22, t + start + 1.1); g.gain.linearRampToValueAtTime(0, t + start + 1.35);
        o.connect(g); g.connect(out); o.start(t + start); o.stop(t + start + 1.4);
      }
    }
    out.gain.setValueAtTime(1, t);
  }
}
