/**
 * OWNER: gameplay worker. In-game HUD (DOM): compass, crosshair with bloom, hit markers, damage direction,
 * prompt, health, hotbar + ammo, action progress, boat panel (hull), death screen, trip summary, net status.
 */
import { ISLANDS } from '@shared/world';
import { ITEMS, RARITY_COLOR, type ItemStack } from '@shared/items';
import type { TripSummary } from '@shared/protocol';
import { actionLabel, moveLabel, onBindsChanged } from './keybinds'; // polish5
import { loadSettings, persistQuiet } from './settings'; // polish5

export interface HudBoatInfo { name: string; speed: number; throttle: number; hull: number; hullMax: number; }
export interface HudHotbarSlot { key: string; label: string; count: string; empty: boolean; }
export interface HudWeapon { name: string; mag: number; magMax: number; reserve: number; melee: boolean; }
export interface HudState {
  /** Camera yaw (forward = (sin, cos)). */
  yaw: number;
  px: number; pz: number;
  hp: number; hpMax: number;
  prompt: string | null;
  /** Key shown on the prompt chip. */
  promptKey?: string;
  /** An inventory panel is open (hides the hint bar). */
  uiOpen?: boolean;
  crosshair: 'normal' | 'aim' | 'hidden';
  /** Crosshair gap in CSS px (spread bloom). */
  spreadPx?: number;
  boat: HudBoatInfo | null;
  /** Hull of the boat you stand on / own while on foot nearby (small readout). */
  deckHull?: { hull: number; hullMax: number } | null;
  status: { text: string; level: 'ok' | 'warn' | 'bad' };
  net: string;
  home: string;
  zone: string | null;
  hotbar?: HudHotbarSlot[];
  slot?: number;
  weapon?: HudWeapon | null;
  /** Timed action in progress (reload, bandage, unload, search). */
  action?: { label: string; p: number } | null;
  /** Seconds to respawn while dead. */
  dead?: number | null;
  carried?: number;
  /** polish5: aiming / firing right now (interact prompts and the key bar step back). */
  combat?: boolean;
  /** feel3: scoped rifle view: breath left 0..1, holding. */
  scope?: { breath: number; holding: boolean } | null;
  /** events6: world-event markers on the compass (client/src/game/events.ts). */
  markers?: { x: number; z: number; color: string; label: string; kind: string }[];
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement, html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; parent?.appendChild(e); return e;
};

/** Compass bearing in degrees (0 = north = -Z, 90 = east = +X) for a direction (dx, dz). */
export function bearing(dx: number, dz: number): number { const b = (Math.atan2(dx, -dz) * 180) / Math.PI; return (b + 360) % 360; }


export class Hud {
  readonly root: HTMLDivElement;
  private compass: HTMLCanvasElement;
  private cross: HTMLDivElement;
  private hit: HTMLDivElement;
  private dmgLayer: HTMLDivElement;
  private prompt: HTMLDivElement; private promptKey: HTMLSpanElement; private promptText: HTMLSpanElement; private promptBar: HTMLElement;
  private hpBar: HTMLElement; private hpVal: HTMLElement; private hpWrap: HTMLElement; private hpGhost: HTMLElement;
  private boat: HTMLDivElement; private boatName: HTMLElement; private boatSpeed: HTMLElement; private thrBar: HTMLElement; private hullBar: HTMLElement; private hullWrap: HTMLElement; private hullVal: HTMLElement;
  private deckHull: HTMLDivElement;
  private status: HTMLDivElement; private statusText: HTMLSpanElement;
  private net: HTMLDivElement;
  private zone: HTMLDivElement;
  private hint: HTMLDivElement;
  private hotbar: HTMLDivElement; private hotSlots: HTMLDivElement[] = [];
  private ammo: HTMLDivElement;
  private act: HTMLDivElement; private actBar: HTMLElement; private actLabel: HTMLElement;
  private death: HTMLDivElement; private deathT: HTMLElement;
  private tripCard: HTMLDivElement;
  readonly banner: HTMLDivElement;
  private hintT = 0; private hintForced = false;
  private lastPrompt = '';
  private hitT = 0;
  private hpShown = 100; private ghostT = 0;
  private tripT = 0;
  private lowHp: HTMLDivElement; private dmgFlash: HTMLDivElement; private xammo: HTMLDivElement;
  private scope: HTMLDivElement; private breathBar: HTMLElement; private scopeTip: HTMLElement;
  private t = 0;
  private pulseT = 0; // play7

  /** Hide the in-world HUD under a modal screen (inventory, stations, reward cards). */
  setModal(on: boolean): void { this.root.classList.toggle('modal', on); }

  constructor(parent: HTMLElement) {
    this.root = el('div', 'hud hidden', parent);
    const cw = el('div', 'hud-compass', this.root);
    this.compass = el('canvas', '', cw); this.compass.width = 1240; this.compass.height = 124;
    this.cross = el('div', 'hud-cross', this.root, '<i class="d"></i><i class="t"></i><i class="b"></i><i class="l"></i><i class="r"></i>');
    this.hit = el('div', 'hud-hit', this.root, '<i></i><i></i><i></i><i></i>');
    this.scope = el('div', 'hud-scope', this.root, '<div class="glass"></div><div class="bubble"></div><div class="dot"></div>');
    const br = el('div', 'breath', this.scope); this.breathBar = el('b', '', br); this.scopeTip = el('div', 'tip', this.scope, 'Shift · hold breath');
    this.lowHp = el('div', 'hud-lowhp', this.root); this.dmgFlash = el('div', 'hud-dmgflash', this.root);
    this.xammo = el('div', 'hud-xammo', this.root);
    this.dmgLayer = el('div', 'hud-dmg', this.root);
    this.prompt = el('div', 'hud-prompt', this.root);
    this.promptKey = el('span', 'key', this.prompt, 'E');
    this.promptText = el('span', '', this.prompt);
    this.promptBar = el('b', 'pbar', this.prompt); // vis7: hold progress lives inside the prompt chip (one label, no duplicate)
    const v = el('div', 'hud-vitals', this.root);
    const lab = el('div', 'hud-label', v, '<span><b class="cross-ico"></b>Health</span>'); this.hpVal = el('span', 'val', lab);
    this.hpWrap = el('div', 'hud-bar hp', v); this.hpGhost = el('i', 'ghost', this.hpWrap); this.hpBar = el('b', '', this.hpWrap);
    this.deckHull = el('div', 'hud-deckhull', v);
    this.boat = el('div', 'hud-boat', this.root);
    this.boatName = el('div', 'name', this.boat);
    this.boatSpeed = el('div', 'speed', this.boat);
    const r1 = el('div', 'row', this.boat); el('div', 'hud-label', r1, '<span>Throttle</span>'); const tb = el('div', 'hud-bar thr', r1); this.thrBar = el('b', '', tb);
    const r2 = el('div', 'row', this.boat); const hl = el('div', 'hud-label', r2, '<span>Hull</span>'); this.hullVal = el('span', '', hl);
    this.hullWrap = el('div', 'hud-bar hull segs', r2); this.hullBar = el('b', '', this.hullWrap);
    this.status = el('div', 'hud-status', this.root, '<span class="dot"></span>'); this.statusText = el('span', '', this.status);
    this.net = el('div', 'hud-net', this.root); this.net.style.display = 'none'; // polish5: setShowFps (settings / ?fps=1)
    this.zone = el('div', 'hud-zone', this.root);
    this.hotbar = el('div', 'hud-hotbar', this.root);
    for (let i = 0; i < 4; i++) this.hotSlots.push(el('div', 'slot', this.hotbar));
    this.ammo = el('div', 'hud-ammo', this.root);
    this.act = el('div', 'hud-act', this.root); this.actLabel = el('div', 'lbl', this.act); const ab = el('div', 'bar', this.act); this.actBar = el('b', '', ab);
    this.hint = el('div', 'hud-hint', this.root); this.renderHints(); onBindsChanged(() => this.renderHints());
    this.death = el('div', 'hud-death', this.root, '<h1>You were killed</h1><p>Everything you carried is in a sack where you fell.</p>');
    this.deathT = el('div', 't', this.death);
    this.tripCard = el('div', 'hud-trip', this.root);
    this.banner = el('div', 'hud-banner', this.root);
  }

  show(on: boolean): void { this.root.classList.toggle('hidden', !on); }
  setBanner(text: string | null, sub = ''): void {
    this.banner.classList.toggle('show', !!text);
    if (text) this.banner.innerHTML = `${text}${sub ? `<small>${sub}</small>` : ''}`;
  }
  toggleHints(): void { this.hintForced = !this.hintForced; if (this.hintForced) this.hintT = 0; }

  // ── polish5: key bar from the current bindings; it retires after 10 minutes of total play (F1 brings it back) ──
  private playSave = 0; private combatT = 0;
  private renderHints(): void {
    const k = (key: string, label: string) => `<span><span class="key">${key}</span>${label}</span>`;
    const slots = ['slot1', 'slot2', 'slot3', 'slot4'].map((a) => actionLabel(a as 'slot1')).join('');
    this.hint.innerHTML = k(moveLabel(), 'Move') + k(actionLabel('sprint'), 'Sprint') + k(actionLabel('crouch'), 'Crouch') + k(actionLabel('aim'), 'Aim') + k(actionLabel('fire'), 'Fire')
      + k(actionLabel('reload'), 'Reload') + k(slots === '1234' ? '1-4' : slots, 'Hotbar') + k(actionLabel('interact'), 'Use') + k(actionLabel('inventory'), 'Inventory') + k(actionLabel('help'), 'Help');
  }
  setShowFps(on: boolean): void { this.net.style.display = on ? '' : 'none'; }

  /** Hit confirmation: body, head (distinct) or kill. */
  hitMarker(head: boolean, kill: boolean): void {
    this.hit.className = `hud-hit show${head ? ' head' : ''}${kill ? ' kill' : ''}`;
    this.hitT = kill ? 0.45 : 0.22;
  }

  /** Damage indicator: an arc pointing at the attacker. `rel` = attacker bearing relative to the view (rad, 0 = ahead, + = right).
   *  play7: plus a chevron that keeps pointing at the shooter while you turn (`worldYaw` = bearing to the attacker in
   *  world yaw, tracked against the camera yaw every frame for ~1.6 s), and a red edge flash on every hit. */
  damageFrom(rel: number, amount: number, worldYaw?: number): void {
    const d = el('div', 'arc', this.dmgLayer);
    d.style.transform = `rotate(${(rel * 180) / Math.PI}deg)`;
    d.style.opacity = String(Math.min(1, 0.6 + amount / 40));
    if (worldYaw !== undefined) {
      const c = el('div', 'chev', this.dmgLayer, '<i></i>');
      this.dirs.push({ el: c, yaw: worldYaw, t: 1.6 });
      while (this.dirs.length > 4) this.dirs.shift()!.el.remove();
    }
    this.dmgFlash.style.transition = 'none'; this.dmgFlash.style.opacity = String(Math.min(1, 0.6 + amount / 40));
    requestAnimationFrame(() => requestAnimationFrame(() => { this.dmgFlash.style.transition = ''; this.dmgFlash.style.opacity = '0'; }));
    setTimeout(() => d.classList.add('fade'), 30);
    setTimeout(() => d.remove(), 1500);
  }
  private dirs: { el: HTMLDivElement; yaw: number; t: number }[] = []; // play7

  showTrip(t: TripSummary): void {
    const rows = t.items.slice(0, 8).map((s: ItemStack) => {
      const d = ITEMS[s.id];
      return `<li><i style="background:${RARITY_COLOR[d?.rarity ?? 'common']}"></i>${d?.name ?? s.id}<span>×${s.n}</span></li>`;
    }).join('');
    this.tripCard.innerHTML = `<h2>Trip extracted</h2><ul>${rows}${t.items.length > 8 ? `<li class="more">+${t.items.length - 8} more</li>` : ''}</ul>
      <div class="sum"><span>Value banked</span><b>${t.value}</b></div><div class="sum dim"><span>Stash value</span><b>${t.stashValue}</b></div>
      <div class="risk">At risk if raided: ${Math.round(t.stashValue * 0.3)}</div>`;
    this.tripCard.classList.add('show'); this.tripT = 7;
  }

  update(dt: number, s: HudState): void {
    this.hintT += dt; this.t += dt;
    // polish5: total playtime (persisted every 15 s); combat hides prompts and the key bar for a moment.
    const st = loadSettings(); st.playtime += dt; this.playSave += dt;
    if (this.playSave > 15) { this.playSave = 0; persistQuiet({ playtime: st.playtime }); }
    this.combatT = s.combat ? 0.9 : Math.max(0, this.combatT - dt);
    const fresh = st.playtime < 600;
    // On-foot control hints: hidden while driving / dead / in a panel (the boat panel has its own controls).
    this.hint.style.opacity = !s.uiOpen && !s.boat && !s.dead && !s.scope && (this.hintForced || (fresh && this.combatT <= 0)) ? '1' : '0';
    // Low-health vignette. play7: reliably visible under 35 HP (a pulse that quickens as HP falls), a faint edge from 50.
    let lowK = 0;
    if (!s.dead && s.hp < 50) {
      if (s.hp < 35) {
        const rate = 4 + (35 - Math.max(0, s.hp)) * 0.12; this.pulseT += dt * rate;
        lowK = 0.72 + 0.28 * (0.5 + 0.5 * Math.sin(this.pulseT)) + Math.min(0.15, (35 - s.hp) / 120);
      } else lowK = ((50 - s.hp) / 15) * 0.5;
    }
    this.lowHp.style.opacity = Math.min(1, lowK).toFixed(3);
    this.lowHp.classList.toggle('crit', !s.dead && s.hp < 35);
    // play7: hit-direction chevrons follow the camera yaw (rel = view yaw - bearing to the attacker, + = right).
    for (let i = this.dirs.length - 1; i >= 0; i--) {
      const dd = this.dirs[i]; dd.t -= dt;
      if (dd.t <= 0) { dd.el.remove(); this.dirs.splice(i, 1); continue; }
      let rel = s.yaw - dd.yaw; rel = Math.atan2(Math.sin(rel), Math.cos(rel));
      dd.el.style.transform = `rotate(${((rel * 180) / Math.PI).toFixed(1)}deg)`;
      dd.el.style.opacity = Math.min(1, dd.t / 0.5).toFixed(2);
    }
    // Scope overlay.
    this.scope.classList.toggle('show', !!s.scope && !s.dead);
    if (s.scope) { this.breathBar.style.width = `${Math.round(s.scope.breath * 100)}%`; this.scopeTip.style.opacity = s.scope.holding ? '0.3' : '1'; }
    // Crosshair + bloom
    this.cross.className = `hud-cross${s.crosshair === 'hidden' || s.dead || s.scope ? ' hidden' : s.crosshair === 'aim' ? ' aim' : ''}`;
    const gap = Math.max(3, Math.min(60, s.spreadPx ?? (s.crosshair === 'aim' ? 4 : 8)));
    this.cross.style.setProperty('--gap', `${gap}px`);
    this.hitT -= dt; if (this.hitT <= 0 && this.hit.classList.contains('show')) this.hit.classList.remove('show');
    // Prompt (right of / below the crosshair, never over the boat)
    const p = s.dead || s.scope || this.combatT > 0 ? '' : s.prompt ?? ''; // feel3: no prompt chip over the scope; polish5: nor while aiming / firing
    if (p !== this.lastPrompt) { this.lastPrompt = p; if (p) this.promptText.textContent = p; this.prompt.classList.toggle('show', !!p); }
    this.promptKey.textContent = s.promptKey ?? 'E';
    this.prompt.classList.toggle('low', s.crosshair === 'hidden');
    // Health (warm, with a ghost bar showing recent damage)
    const hpF = Math.max(0, s.hp / s.hpMax);
    if (s.hp < this.hpShown) { this.ghostT = 0.6; }
    this.hpShown = s.hp;
    this.ghostT -= dt;
    this.hpBar.style.width = `${hpF * 100}%`; this.hpVal.textContent = `${Math.ceil(s.hp)}`;
    if (this.ghostT <= 0) this.hpGhost.style.width = `${hpF * 100}%`;
    this.hpWrap.classList.toggle('low', hpF < 0.3);
    this.deckHull.style.display = s.deckHull && !s.boat ? '' : 'none';
    if (s.deckHull && !s.boat) this.deckHull.innerHTML = `<span>Hull</span><i><b style="width:${(s.deckHull.hull / s.deckHull.hullMax) * 100}%"></b></i><em>${Math.ceil(s.deckHull.hull)}</em>`;
    // Boat panel (teal, segmented hull)
    this.boat.classList.toggle('show', !!s.boat);
    if (s.boat) {
      const kn = s.boat.speed * 1.944;
      this.boatName.textContent = s.boat.name;
      this.boatSpeed.innerHTML = `${kn.toFixed(kn < 10 ? 1 : 0)}<small>KN</small>`;
      this.thrBar.style.width = `${Math.abs(s.boat.throttle) * 100}%`;
      this.thrBar.style.background = s.boat.throttle < 0 ? 'var(--ink-dim)' : '';
      const hf = s.boat.hull / s.boat.hullMax;
      this.hullBar.style.width = `${hf * 100}%`; this.hullVal.textContent = `${Math.ceil(s.boat.hull)} / ${s.boat.hullMax}`;
      this.hullWrap.classList.toggle('low', hf < 0.3);
    }
    // Hotbar + ammo
    const hb = s.hotbar;
    this.hotbar.style.display = hb && !s.boat ? '' : 'none';
    if (hb) hb.forEach((h, i) => {
      const e = this.hotSlots[i];
      const html = `<span class="k">${h.key}</span><span class="n">${h.label}</span>${h.count ? `<span class="c">${h.count}</span>` : ''}`;
      if (e.innerHTML !== html) e.innerHTML = html;
      e.classList.toggle('on', i === s.slot); e.classList.toggle('empty', h.empty);
    });
    const w = s.weapon;
    this.ammo.style.display = w && !s.boat && !s.dead ? '' : 'none';
    // Subtle magazine count beside the crosshair.
    const xa = w && !w.melee && s.crosshair !== 'hidden' && !s.dead && !s.scope;
    this.xammo.className = `hud-xammo${!xa ? ' hidden' : w!.mag === 0 ? ' out' : w!.mag <= Math.max(1, Math.floor(w!.magMax * 0.25)) ? ' low' : ''}`;
    if (xa && this.xammo.textContent !== `${w!.mag}`) this.xammo.textContent = `${w!.mag}`;
    if (w) {
      const html = w.melee ? `<b>${w.name}</b>` : `<b class="${w.mag === 0 ? 'out' : ''}">${w.mag}</b><small>/ ${w.reserve}</small><span>${w.name}</span>`;
      if (this.ammo.innerHTML !== html) this.ammo.innerHTML = html;
    }
    // Timed action
    // vis7: a hold action while its prompt chip is up (buoy banking, prying the drop, stash unload) fills the chip
    // itself instead of stacking a second label under the crosshair.
    const merged = !!s.action && !!p && !s.dead;
    this.prompt.classList.toggle('holding', merged);
    this.promptBar.style.width = merged ? `${Math.round(s.action!.p * 100)}%` : '0%';
    this.act.classList.toggle('show', !!s.action && !s.dead && !merged);
    if (s.action) { this.actLabel.textContent = s.action.label; this.actBar.style.width = `${Math.round(s.action.p * 100)}%`; }
    // Death
    this.death.classList.toggle('show', !!s.dead);
    if (s.dead) this.deathT.textContent = `Back at your homestead in ${Math.ceil(s.dead)}`;
    // Trip card
    if (this.tripT > 0) { this.tripT -= dt; if (this.tripT <= 0) this.tripCard.classList.remove('show'); }

    this.status.className = `hud-status ${s.status.level === 'ok' ? '' : s.status.level}`;
    this.statusText.textContent = s.status.text;
    if (this.net.style.display !== 'none') this.net.textContent = s.net;
    this.zone.innerHTML = s.zone ? `Near<b>${s.zone}</b>` : '';
    this.drawCompass(s);
  }

  private drawCompass(s: HudState): void {
    const c = this.compass; const g = c.getContext('2d')!; const W = c.width, H = c.height;
    g.clearRect(0, 0, W, H);
    const heading = bearing(Math.sin(s.yaw), Math.cos(s.yaw));
    const span = 150; const pxPerDeg = W / span;
    const x = (deg: number) => { let d = deg - heading; d = ((d + 540) % 360) - 180; return W / 2 + d * pxPerDeg; };
    const grad = g.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, 'rgba(14,20,24,0)'); grad.addColorStop(0.2, 'rgba(14,20,24,0.55)'); grad.addColorStop(0.8, 'rgba(14,20,24,0.55)'); grad.addColorStop(1, 'rgba(14,20,24,0)');
    g.fillStyle = grad; g.fillRect(0, 26, W, 44);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const names: Record<number, string> = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    for (let d = 0; d < 360; d += 15) {
      const xx = x(d); if (xx < -20 || xx > W + 20) continue;
      const fade = 1 - Math.min(1, Math.abs(xx - W / 2) / (W / 2)) ** 2;
      if (names[d]) {
        g.fillStyle = d === 0 ? `rgba(200,105,60,${fade})` : `rgba(236,230,214,${fade})`;
        g.font = `700 ${d % 90 === 0 ? 36 : 27}px 'Barlow Condensed', sans-serif`; g.fillText(names[d], xx, 49);
      } else {
        g.fillStyle = `rgba(236,230,214,${fade * 0.55})`; g.fillRect(xx - 1.5, 39, 3, 18);
      }
    }
    // Island markers: every POI gets a tick; labels only where they don't collide (nearest island wins a spot).
    const marks = ISLANDS.filter((i) => i.kind !== 'homestead' || i.id === s.home)
      .map((i) => ({ i, d: Math.hypot(i.x - s.px, i.z - s.pz), b: bearing(i.x - s.px, i.z - s.pz) }))
      .filter((m) => m.d > 25 && m.d < 1400)
      .sort((a, b) => (a.i.id === s.home ? -1 : b.i.id === s.home ? 1 : a.d - b.d));
    g.font = `600 25px 'Barlow Condensed', sans-serif`;
    const taken: [number, number][] = [];
    // events6: world-event markers first (coloured diamonds, label + distance win the label slots over islands).
    for (const m of s.markers ?? []) {
      const d = Math.hypot(m.x - s.px, m.z - s.pz); if (d < 6) continue;
      const xx = x(bearing(m.x - s.px, m.z - s.pz)); if (xx < 30 || xx > W - 30) continue;
      const fade = 1 - Math.min(1, Math.abs(xx - W / 2) / (W / 2)) ** 2;
      g.save(); g.globalAlpha = Math.max(0.35, fade); g.fillStyle = m.color; g.strokeStyle = 'rgba(10,14,16,0.85)'; g.lineWidth = 3;
      g.translate(xx, 80); g.rotate(Math.PI / 4); g.strokeRect(-8, -8, 16, 16); g.fillRect(-8, -8, 16, 16); g.restore();
      if (Math.abs(xx - W / 2) > W * 0.4) continue;
      const label = `${m.label}  ${d >= 1000 ? (d / 1000).toFixed(1) + 'KM' : Math.round(d) + 'M'}`;
      const wdt = g.measureText(label).width; const l0 = xx - wdt / 2 - 14, l1 = xx + wdt / 2 + 14;
      if (taken.some(([a, b]) => l0 < b && l1 > a)) continue;
      taken.push([l0, l1]); g.fillStyle = m.color; g.globalAlpha = Math.max(0.5, fade); g.fillText(label, xx, 106); g.globalAlpha = 1;
    }
    for (const m of marks) {
      const xx = x(m.b); if (xx < 30 || xx > W - 30) continue;
      const fade = 1 - Math.min(1, Math.abs(xx - W / 2) / (W / 2)) ** 2;
      const home = m.i.id === s.home;
      g.fillStyle = home ? `rgba(111,165,157,${fade})` : `rgba(236,230,214,${fade * 0.9})`;
      g.beginPath(); g.moveTo(xx, 74); g.lineTo(xx - 8, 86); g.lineTo(xx + 8, 86); g.closePath(); g.fill();
      if (Math.abs(xx - W / 2) > W * 0.36 || taken.length >= 3) continue;
      const label = `${home ? 'HOME' : m.i.name.toUpperCase()}  ${m.d >= 1000 ? (m.d / 1000).toFixed(1) + 'KM' : Math.round(m.d) + 'M'}`;
      const wdt = g.measureText(label).width; const l0 = xx - wdt / 2 - 14, l1 = xx + wdt / 2 + 14;
      if (taken.some(([a, b]) => l0 < b && l1 > a)) continue;
      taken.push([l0, l1]);
      g.fillText(label, xx, 106);
    }
    g.fillStyle = '#c8693c'; g.fillRect(W / 2 - 2, 22, 4, 14);
    g.font = `600 22px 'Barlow Condensed', sans-serif`; g.fillStyle = 'rgba(236,230,214,0.85)';
    g.fillText(String(Math.round(heading) % 360).padStart(3, '0'), W / 2, 11);
  }
}
