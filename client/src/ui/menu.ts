/** OWNER: gameplay worker. Main menu + pause overlay (DOM). */
import type { CamSettings } from '../game/cameraRig';

export interface MenuActions {
  play(): void;
  host(): void;
  join(address: string): void;
  quit(): void;
  settingsChanged(s: CamSettings & { name: string; volume: number }): void;
}

/** Desktop bridge the Electron preload may expose as `window.saltwake` (lead/packaging). */
export interface DesktopBridge { hostServer?(port: number): Promise<{ port: number }>; quit?(): void; }
export function desktopBridge(): DesktopBridge | undefined { return (window as unknown as { saltwake?: DesktopBridge }).saltwake; }

const SETTINGS_KEY = 'saltwake.settings';
export function loadSettings(): CamSettings & { name: string; lastServer: string; volume: number } {
  const d = { volume: 0.8, sensitivity: 1, fov: 72, invertY: false, name: `Sailor-${Math.floor(Math.random() * 900 + 100)}`, lastServer: 'localhost:7777' };
  try { return { ...d, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as object) }; } catch { return d; }
}
export function saveSettings(s: Partial<ReturnType<typeof loadSettings>>): void {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...loadSettings(), ...s })); } catch { /* ignore */ }
}

export class Menu {
  readonly root: HTMLDivElement;
  private err: HTMLDivElement;
  private panels: Record<string, HTMLDivElement> = {};
  readonly pause: HTMLDivElement;
  onResume: () => void = () => {};
  onLeave: () => void = () => {};

  constructor(parent: HTMLElement, private actions: MenuActions) {
    const s = loadSettings();
    this.root = document.createElement('div'); this.root.className = 'menu hidden'; parent.appendChild(this.root);
    const col = document.createElement('div'); col.className = 'menu-col'; this.root.appendChild(col);
    col.innerHTML = `<h1 class="menu-title">Salt<span>wake</span></h1><div class="menu-sub">Every trip out is a bet</div>`;
    const btn = (label: string, sub: string, fn: () => void) => {
      const b = document.createElement('button'); b.className = 'menu-btn'; b.innerHTML = `${label}${sub ? `<small>${sub}</small>` : ''}`;
      b.addEventListener('click', fn); col.appendChild(b); return b;
    };
    const panel = (key: string, html: string) => { const p = document.createElement('div'); p.className = 'menu-panel'; p.innerHTML = html; this.panels[key] = p; return p; };
    const toggle = (key: string) => { for (const [k, p] of Object.entries(this.panels)) p.classList.toggle('show', k === key ? !p.classList.contains('show') : false); this.setError(''); };

    btn('Play', 'solo', () => actions.play());
    btn('Host', 'lan / internet', () => { if (desktopBridge()?.hostServer) actions.host(); else toggle('host'); });
    col.appendChild(panel('host', `<div class="note">Hosting runs a game server on this machine (desktop build). In development run <b>npm run dev:server</b>, then use Join with <b>localhost:7777</b>.</div>`));
    btn('Join', 'by ip', () => toggle('join'));
    const jp = panel('join', `<label>Address <input type="text" class="addr" spellcheck="false"></label><div style="text-align:right"><button class="go">Connect</button></div>`);
    col.appendChild(jp);
    const addr = jp.querySelector('.addr') as HTMLInputElement; addr.value = s.lastServer;
    const doJoin = () => { saveSettings({ lastServer: addr.value.trim() }); actions.join(addr.value.trim()); };
    (jp.querySelector('.go') as HTMLButtonElement).addEventListener('click', doJoin);
    addr.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });
    btn('Settings', '', () => toggle('settings'));
    const sp = panel('settings', `
      <label>Name <input type="text" class="nm" maxlength="20" spellcheck="false"></label>
      <label>Mouse sensitivity <input type="range" class="sens" min="0.2" max="3" step="0.05"></label>
      <label>Field of view <input type="range" class="fov" min="60" max="95" step="1"></label>
      <label>Invert Y <input type="checkbox" class="inv"></label>
      <label>Master volume <input type="range" class="vol" min="0" max="1" step="0.05"></label>`);
    col.appendChild(sp);
    const nm = sp.querySelector('.nm') as HTMLInputElement, sens = sp.querySelector('.sens') as HTMLInputElement, fov = sp.querySelector('.fov') as HTMLInputElement, inv = sp.querySelector('.inv') as HTMLInputElement;
    const vol = sp.querySelector('.vol') as HTMLInputElement;
    nm.value = s.name; sens.value = String(s.sensitivity); fov.value = String(s.fov); inv.checked = s.invertY; vol.value = String(s.volume);
    const changed = () => {
      const v = { name: nm.value.trim() || s.name, sensitivity: +sens.value, fov: +fov.value, invertY: inv.checked, volume: +vol.value };
      saveSettings(v); actions.settingsChanged(v);
    };
    for (const i of [nm, sens, fov, inv]) i.addEventListener('change', changed);
    vol.addEventListener('input', changed);
    btn('Quit', '', () => actions.quit());
    this.err = document.createElement('div'); this.err.className = 'menu-err'; col.appendChild(this.err);
    const foot = document.createElement('div'); foot.className = 'menu-foot'; foot.textContent = 'Early build · round 1'; col.appendChild(foot);

    this.pause = document.createElement('div'); this.pause.className = 'pause'; parent.appendChild(this.pause);
    this.pause.innerHTML = `<div class="pause-box"><h2>Paused</h2></div>`;
    const box = this.pause.firstElementChild as HTMLDivElement;
    const pb = (label: string, fn: () => void) => { const b = document.createElement('button'); b.className = 'menu-btn'; b.textContent = label; b.addEventListener('click', fn); box.appendChild(b); };
    pb('Resume', () => this.onResume());
    pb('Leave to menu', () => this.onLeave());
  }

  show(on: boolean): void { this.root.classList.toggle('hidden', !on); if (on) this.showPause(false); }
  get visible(): boolean { return !this.root.classList.contains('hidden'); }
  showPause(on: boolean): void { this.pause.classList.toggle('show', on); }
  setError(t: string): void { this.err.textContent = t; }
}
