/**
 * OWNER: polish5. Player settings (localStorage `saltwake.settings`), shared by the main menu and the pause menu:
 * name, server history, audio buses, graphics (quality preset, resolution scale, fullscreen, FPS readout), camera
 * (FOV, sensitivity, invert Y), key bindings, first-run state (tutorial, playtime for the hint bar).
 */
import { setBinds, type Binds } from './keybinds';

export type Quality = 'low' | 'medium' | 'high';
export interface Settings {
  name: string;
  lastServer: string;
  /** Join history, most recent first. */
  servers: string[];
  volume: number; music: number; sfx: number; voice: number;
  sensitivity: number; fov: number; invertY: boolean;
  quality: Quality; resScale: number; showFps: boolean;
  binds: Partial<Binds>;
  /** Seconds played in total (the control-hint bar retires after 10 minutes). */
  playtime: number;
  /** First-run tutorial: finished / skipped, and the step reached. */
  tutorialDone: boolean; tutorialStep: number;
}

const KEY = 'saltwake.settings';
const defaults = (): Settings => ({
  name: `Sailor-${Math.floor(Math.random() * 900 + 100)}`, lastServer: 'localhost:7777', servers: [],
  volume: 0.8, music: 0.6, sfx: 1, voice: 1, sensitivity: 1, fov: 72, invertY: false,
  quality: 'medium', resScale: 1, showFps: false, binds: {}, playtime: 0, tutorialDone: false, tutorialStep: 0,
});

let cache: Settings | null = null;
export function loadSettings(): Settings {
  if (cache) return cache;
  let s = defaults();
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    s = { ...s, ...raw };
    // A first launch keeps its generated name (save it so it doesn't change every boot).
    if (!raw.name) localStorage.setItem(KEY, JSON.stringify(s));
  } catch { /* private mode / corrupt */ }
  if (!['low', 'medium', 'high'].includes(s.quality)) s.quality = 'medium';
  s.resScale = Math.max(0.5, Math.min(1, +s.resScale || 1));
  if (!Array.isArray(s.servers)) s.servers = [];
  setBinds(s.binds);
  cache = s;
  return s;
}

const listeners: ((s: Settings) => void)[] = [];
/** Live-apply hook (main.ts: audio buses, renderer, camera). */
export function onSettingsChanged(f: (s: Settings) => void): void { listeners.push(f); }

export function saveSettings(p: Partial<Settings>): Settings {
  const s = Object.assign(loadSettings(), p);
  if (p.binds) setBinds(s.binds);
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ }
  for (const f of listeners) f(s);
  return s;
}

/** Quiet persist (no listeners): playtime / tutorial progress. */
export function persistQuiet(p: Partial<Settings>): void {
  const s = Object.assign(loadSettings(), p);
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

/** Remember a joined address at the top of the history (max 6). */
export function rememberServer(addr: string): void {
  const a = addr.trim(); if (!a) return;
  const s = loadSettings();
  saveSettings({ lastServer: a, servers: [a, ...s.servers.filter((x) => x !== a)].slice(0, 6) });
}
