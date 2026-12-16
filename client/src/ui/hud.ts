/** OWNER: gameplay worker. In-game HUD (DOM): compass, crosshair, prompt, vitals, boat panel, net status. */
import { ISLANDS } from '@shared/world';

export interface HudBoatInfo { name: string; speed: number; throttle: number; hull: number; hullMax: number; }
export interface HudState {
  /** Camera yaw (forward = (sin, cos)). */
  yaw: number;
  px: number; pz: number;
  hp: number; hpMax: number;
  prompt: string | null;
  crosshair: 'normal' | 'aim' | 'hidden';
  boat: HudBoatInfo | null;
  status: { text: string; level: 'ok' | 'warn' | 'bad' };
  net: string;
  home: string;
  zone: string | null;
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
  private prompt: HTMLDivElement; private promptText: HTMLSpanElement;
  private hpBar: HTMLElement; private hpVal: HTMLElement;
  private boat: HTMLDivElement; private boatName: HTMLElement; private boatSpeed: HTMLElement; private thrBar: HTMLElement; private hullBar: HTMLElement; private hullWrap: HTMLElement; private hullVal: HTMLElement;
  private status: HTMLDivElement; private statusText: HTMLSpanElement;
  private net: HTMLDivElement;
  private zone: HTMLDivElement;
  private hint: HTMLDivElement;
  readonly banner: HTMLDivElement;
  private hintT = 0;
  private lastPrompt = '';

  constructor(parent: HTMLElement) {
    this.root = el('div', 'hud hidden', parent);
    const cw = el('div', 'hud-compass', this.root);
    this.compass = el('canvas', '', cw); this.compass.width = 1240; this.compass.height = 124;
    this.cross = el('div', 'hud-cross', this.root, '<i class="d"></i><i class="t"></i><i class="b"></i><i class="l"></i><i class="r"></i>');
    this.prompt = el('div', 'hud-prompt', this.root, '<span class="key">E</span>');
    this.promptText = el('span', '', this.prompt);
    const v = el('div', 'hud-vitals', this.root);
    const lab = el('div', 'hud-label', v, '<span>Health</span>'); this.hpVal = el('span', '', lab);
    const bar = el('div', 'hud-bar segs', v); this.hpBar = el('b', '', bar);
    this.boat = el('div', 'hud-boat', this.root);
    this.boatName = el('div', 'name', this.boat);
    this.boatSpeed = el('div', 'speed', this.boat);
    const r1 = el('div', 'row', this.boat); el('div', 'hud-label', r1, '<span>Throttle</span>'); const tb = el('div', 'hud-bar thr', r1); this.thrBar = el('b', '', tb);
    const r2 = el('div', 'row', this.boat); const hl = el('div', 'hud-label', r2, '<span>Hull</span>'); this.hullVal = el('span', '', hl);
    this.hullWrap = el('div', 'hud-bar hull segs', r2); this.hullBar = el('b', '', this.hullWrap);
    this.status = el('div', 'hud-status', this.root, '<span class="dot"></span>'); this.statusText = el('span', '', this.status);
    this.net = el('div', 'hud-net', this.root);
    this.zone = el('div', 'hud-zone', this.root);
    this.hint = el('div', 'hud-hint', this.root,
      '<span><span class="key">W A S D</span>Move</span><span><span class="key">Shift</span>Sprint</span><span><span class="key">Space</span>Jump</span><span><span class="key">C</span>Crouch</span><span><span class="key">RMB</span>Aim</span><span><span class="key">E</span>Interact</span><span><span class="key">Esc</span>Menu</span>');
    this.banner = el('div', 'hud-banner', this.root);
  }

  show(on: boolean): void { this.root.classList.toggle('hidden', !on); }
  setBanner(text: string | null, sub = ''): void {
    this.banner.classList.toggle('show', !!text);
    if (text) this.banner.innerHTML = `${text}${sub ? `<small>${sub}</small>` : ''}`;
  }

  update(dt: number, s: HudState): void {
    this.hintT += dt;
    this.hint.style.opacity = this.hintT < 14 ? '1' : '0';
    this.cross.className = `hud-cross${s.crosshair === 'aim' ? ' aim' : s.crosshair === 'hidden' ? ' hidden' : ''}`;
    const p = s.prompt ?? '';
    if (p !== this.lastPrompt) { this.lastPrompt = p; if (p) this.promptText.textContent = p; this.prompt.classList.toggle('show', !!p); }
    this.prompt.classList.toggle('low', s.crosshair === 'hidden');
    const hpF = Math.max(0, s.hp / s.hpMax);
    this.hpBar.style.width = `${hpF * 100}%`; this.hpVal.textContent = `${Math.ceil(s.hp)}`;
    this.hpBar.parentElement!.classList.toggle('low', hpF < 0.3);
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
    this.status.className = `hud-status ${s.status.level === 'ok' ? '' : s.status.level}`;
    this.statusText.textContent = s.status.text;
    this.net.textContent = s.net;
    this.zone.innerHTML = s.zone ? `Near<b>${s.zone}</b>` : '';
    this.drawCompass(s);
  }

  private drawCompass(s: HudState): void {
    const c = this.compass; const g = c.getContext('2d')!; const W = c.width, H = c.height;
    g.clearRect(0, 0, W, H);
    const heading = bearing(Math.sin(s.yaw), Math.cos(s.yaw));
    const span = 150; const pxPerDeg = W / span;
    const x = (deg: number) => { let d = deg - heading; d = ((d + 540) % 360) - 180; return W / 2 + d * pxPerDeg; };
    // backdrop fade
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
    // Island markers (named POIs + your homestead), nearest first
    const marks = ISLANDS.filter((i) => i.kind !== 'homestead' || i.id === s.home)
      .map((i) => ({ i, d: Math.hypot(i.x - s.px, i.z - s.pz), b: bearing(i.x - s.px, i.z - s.pz) }))
      .filter((m) => m.d > 25 && m.d < 1400)
      .sort((a, b) => a.d - b.d);
    let labelled = 0; const labelX: number[] = [];
    for (const m of marks) {
      const xx = x(m.b); if (xx < 30 || xx > W - 30) continue;
      const fade = 1 - Math.min(1, Math.abs(xx - W / 2) / (W / 2)) ** 2;
      const home = m.i.id === s.home;
      g.fillStyle = home ? `rgba(111,165,157,${fade})` : `rgba(236,230,214,${fade * 0.9})`;
      g.beginPath(); g.moveTo(xx, 74); g.lineTo(xx - 8, 86); g.lineTo(xx + 8, 86); g.closePath(); g.fill();
      if (Math.abs(xx - W / 2) < W * 0.34 && labelled < 3 && labelX.every((lx) => Math.abs(lx - xx) > 190)) {
        labelled++; labelX.push(xx);
        g.font = `600 25px 'Barlow Condensed', sans-serif`;
        g.fillText(`${home ? 'HOME' : m.i.name.toUpperCase()}  ${m.d >= 1000 ? (m.d / 1000).toFixed(1) + 'KM' : Math.round(m.d) + 'M'}`, xx, 106);
      }
    }
    // center notch
    g.fillStyle = '#c8693c'; g.fillRect(W / 2 - 2, 22, 4, 14);
    g.font = `600 22px 'Barlow Condensed', sans-serif`; g.fillStyle = 'rgba(236,230,214,0.85)';
    g.fillText(String(Math.round(heading) % 360).padStart(3, '0'), W / 2, 11);
  }
}
