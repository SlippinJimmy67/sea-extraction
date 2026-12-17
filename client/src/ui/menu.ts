/**
 * OWNER: gameplay worker (polish5: logotype, Credits, Settings sheet, Join history, version). Main menu + pause
 * overlay (DOM).
 */
import type { CamSettings } from '../game/cameraRig';
import { loadSettings as loadAll, saveSettings as saveAll, rememberServer, type Settings } from './settings';
import { SettingsScreen } from './settingsScreen';
import { CreditsScreen } from './credits';
import { version as pkgVersion } from '../../../package.json';
import './polish.css';

export interface MenuActions {
  play(): void;
  host(): void;
  join(address: string): void;
  quit(): void;
  /** Kept for compatibility: settings now apply through ui/settings.ts onSettingsChanged. */
  settingsChanged?(s: CamSettings & { name: string; volume: number }): void;
}

/** Desktop bridge the Electron preload may expose as `window.saltwake` (lead/packaging). */
export interface DesktopBridge { hostServer?(port: number): Promise<{ port: number }>; quit?(): void; version?: string; }
export function desktopBridge(): DesktopBridge | undefined { return (window as unknown as { saltwake?: DesktopBridge }).saltwake; }

/** Settings (compat wrappers: the store lives in ui/settings.ts). */
export function loadSettings(): Settings { return loadAll(); }
export function saveSettings(s: Partial<Settings>): void { saveAll(s); }

export const GAME_VERSION = desktopBridge()?.version ?? pkgVersion;

/** The wake mark under the word: a boat's Kelvin wake, two thin arms opening to the left with a few transverse ripples. */
const WAKE_MARK = `<svg class="logo-mark" viewBox="0 0 360 34" preserveAspectRatio="none" aria-hidden="true">
  <path d="M352 17 C 300 15.5, 200 9, 4 3" stroke-width="1.6" opacity="0.9"/>
  <path d="M352 17 C 300 18.5, 200 25, 4 31" stroke-width="1.6" opacity="0.9"/>
  <path d="M330 16 C 260 14.5, 170 11, 60 8.5" stroke-width="0.8" opacity="0.35"/>
  <path d="M330 18 C 260 19.5, 170 23, 60 25.5" stroke-width="0.8" opacity="0.35"/>
  <path d="M300 14.2 q 3 2.8 0 5.6 M262 12.6 q 4 4.4 0 8.8 M220 11.2 q 5 5.8 0 11.6 M174 9.6 q 6 7.4 0 14.8" stroke-width="1" opacity="0.45"/>
  <circle cx="354.5" cy="17" r="2.6" fill="#c8693c" stroke="none"/>
</svg>`;

export class Menu {
  readonly root: HTMLDivElement;
  private err: HTMLDivElement;
  private panels: Record<string, HTMLDivElement> = {};
  readonly pause: HTMLDivElement;
  readonly settings: SettingsScreen;
  readonly credits: CreditsScreen;
  private hist: HTMLDivElement; private addr: HTMLInputElement;
  onResume: () => void = () => {};
  onLeave: () => void = () => {};

  constructor(parent: HTMLElement, private actions: MenuActions) {
    const s = loadAll();
    this.root = document.createElement('div'); this.root.className = 'menu hidden'; parent.appendChild(this.root);
    const col = document.createElement('div'); col.className = 'menu-col'; this.root.appendChild(col);
    col.innerHTML = `<h1 class="logo"><span class="logo-word">Salt<span class="w">wake</span></span>${WAKE_MARK}</h1><div class="menu-sub">Every trip out is a bet</div>`;
    const btn = (label: string, sub: string, fn: () => void) => {
      const b = document.createElement('button'); b.className = 'menu-btn'; b.innerHTML = `${label}${sub ? `<small>${sub}</small>` : ''}`;
      b.addEventListener('click', fn); col.appendChild(b); return b;
    };
    const panel = (key: string, html: string) => { const p = document.createElement('div'); p.className = 'menu-panel'; p.innerHTML = html; this.panels[key] = p; return p; };
    const toggle = (key: string) => { for (const [k, p] of Object.entries(this.panels)) p.classList.toggle('show', k === key ? !p.classList.contains('show') : false); this.setError(''); };

    btn('Play', 'solo', () => actions.play());
    btn('Host', 'lan / internet', () => { if (desktopBridge()?.hostServer) actions.host(); else toggle('host'); });
    col.appendChild(panel('host', `<div class="note">Hosting runs a game server on this machine (desktop build). In development run <b>npm run dev:server</b>, then use Join with <b>localhost:7777</b>.</div>`));
    btn('Join', 'by ip', () => { toggle('join'); this.renderHistory(); setTimeout(() => this.addr.focus(), 0); });
    const jp = panel('join', `<label>Address <input type="text" class="addr" spellcheck="false" placeholder="192.168.1.20:7777"></label><div class="join-hist"></div><div style="text-align:right"><button class="go">Connect</button></div>`);
    col.appendChild(jp);
    this.addr = jp.querySelector('.addr') as HTMLInputElement; this.addr.value = s.lastServer;
    this.hist = jp.querySelector('.join-hist') as HTMLDivElement;
    const doJoin = () => { const a = this.addr.value.trim(); if (a) rememberServer(a); actions.join(a); };
    (jp.querySelector('.go') as HTMLButtonElement).addEventListener('click', doJoin);
    this.addr.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });
    btn('Settings', '', () => { toggle(''); this.settings.open(); });
    btn('Credits', '', () => { toggle(''); this.credits.open(); });
    btn('Quit', '', () => actions.quit());
    this.err = document.createElement('div'); this.err.className = 'menu-err'; col.appendChild(this.err);
    const foot = document.createElement('div'); foot.className = 'menu-foot'; col.appendChild(foot);
    foot.innerHTML = `<span>Version <b>${GAME_VERSION}</b></span><span>Early access</span>`;

    this.settings = new SettingsScreen(parent);
    this.credits = new CreditsScreen(parent, `v${GAME_VERSION}`);

    this.pause = document.createElement('div'); this.pause.className = 'pause'; parent.appendChild(this.pause);
    this.pause.innerHTML = `<div class="pause-box"><h2>Paused</h2></div>`;
    const box = this.pause.firstElementChild as HTMLDivElement;
    const pb = (label: string, fn: () => void) => { const b = document.createElement('button'); b.className = 'menu-btn'; b.textContent = label; b.addEventListener('click', fn); box.appendChild(b); };
    pb('Resume', () => this.onResume());
    pb('Settings', () => this.settings.open());
    pb('Leave to menu', () => this.onLeave());
  }

  /** Recent servers as chips: click connects, × forgets. */
  private renderHistory(): void {
    const s = loadAll(); this.hist.innerHTML = '';
    if (!s.servers.length) return;
    const l = document.createElement('div'); l.className = 'lbl'; l.textContent = 'Recent'; this.hist.appendChild(l);
    for (const a of s.servers) {
      const c = document.createElement('button'); c.className = 'chip'; c.textContent = a;
      const x = document.createElement('i'); x.textContent = '×'; x.title = 'Forget'; c.appendChild(x);
      c.addEventListener('click', (e) => {
        if (e.target === x) { saveAll({ servers: loadAll().servers.filter((q) => q !== a) }); this.renderHistory(); return; }
        this.addr.value = a; rememberServer(a); this.actions.join(a);
      });
      this.hist.appendChild(c);
    }
  }

  show(on: boolean): void { this.root.classList.toggle('hidden', !on); if (on) this.showPause(false); if (!on) { this.settings.close(); this.credits.close(); } }
  get visible(): boolean { return !this.root.classList.contains('hidden'); }
  /** A sheet (settings / credits) is open on top of the game or menu. */
  get sheetOpen(): boolean { return this.settings.isOpen || this.credits.isOpen; }
  showPause(on: boolean): void { this.pause.classList.toggle('show', on); if (!on) this.settings.close(); }
  setError(t: string): void { this.err.textContent = t; }
}
