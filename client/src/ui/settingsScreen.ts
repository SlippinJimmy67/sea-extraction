/**
 * OWNER: polish5. The settings sheet (main menu → Settings, Esc → Settings in game). Four tabs, every change applies
 * live and persists (ui/settings.ts):
 *  - Graphics: quality preset (low / medium / high → env.setQuality), resolution scale, field of view, fullscreen,
 *    FPS readout.
 *  - Controls: mouse sensitivity, invert Y, key bindings for every action (click, then press a key or mouse button;
 *    Esc cancels, Backspace clears the alternate), reset to defaults.
 *  - Audio: master / music / effects / voices.
 *  - Game: sailor name, control hints, replay the first-run tutorial.
 */
import { loadSettings, saveSettings, type Settings, type Quality, type FpsCap, type AaMode } from './settings';
import { ACTIONS, DEFAULT_BINDS, RESERVED, binds, capture, keyLabel, type Action } from './keybinds';
import { audio } from '../audio/audio';
import { autoInfo } from '../render/perfQuality'; // perf6
import { telemetry } from '../telemetry'; // perf6

type Tab = 'graphics' | 'controls' | 'audio' | 'game';
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement, html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; parent?.appendChild(e); return e;
};

export class SettingsScreen {
  readonly root: HTMLDivElement;
  private body: HTMLDivElement;
  private tabs: HTMLDivElement;
  private tab: Tab = 'graphics';
  private waiting: { action: Action; slot: number; btn: HTMLButtonElement } | null = null;
  onClose: () => void = () => {};
  /** Replay tutorial pressed (game tab). */
  onReplayTutorial: () => void = () => {};

  constructor(parent: HTMLElement) {
    this.root = el('div', 'sheet', parent);
    const box = el('div', 'sheet-box', this.root);
    const head = el('div', 'sheet-head', box); el('h2', '', head, 'Settings');
    this.tabs = el('div', 'sheet-tabs', head);
    for (const [t, label] of [['graphics', 'Graphics'], ['controls', 'Controls'], ['audio', 'Audio'], ['game', 'Game']] as [Tab, string][]) {
      const b = el('button', '', this.tabs, label); b.dataset.tab = t; b.onclick = () => { this.tab = t; this.cancelWait(); audio.uiSfx('tab'); this.render(); };
    }
    this.body = el('div', 'sheet-body', box);
    const foot = el('div', 'sheet-foot', box); el('span', '', foot, 'Changes apply at once and are saved');
    const done = el('button', 'sheet-btn', foot, 'Done'); done.onclick = () => this.close();
    this.root.addEventListener('mousedown', (e) => { if (e.target === this.root) this.close(); });
    addEventListener('keydown', this.onKey, true);
    addEventListener('mousedown', this.onMouse, true);
    addEventListener('contextmenu', (e) => { if (this.isOpen) e.preventDefault(); }, true);
  }

  get isOpen(): boolean { return this.root.classList.contains('show'); }
  open(tab?: Tab): void { if (tab) this.tab = tab; this.root.classList.add('show'); this.render(); audio.uiSfx('open'); }
  close(): void { if (!this.isOpen) return; this.cancelWait(); this.root.classList.remove('show'); audio.uiSfx('close'); this.onClose(); }

  private set(p: Partial<Settings>): void { saveSettings(p); }

  private render(): void {
    for (const b of this.tabs.querySelectorAll('button')) b.classList.toggle('on', b.dataset.tab === this.tab);
    const s = loadSettings(); const B = this.body; B.innerHTML = '';
    const row = (label: string, sub = ''): HTMLDivElement => { const r = el('div', 'set-row', B); el('span', '', r, `${label}${sub ? `<small>${sub}</small>` : ''}`); return el('div', 'set-ctl', r); };
    const sec = (t: string) => el('div', 'set-sec', B, t);
    const slider = (label: string, sub: string, min: number, max: number, step: number, val: number, fmt: (v: number) => string, on: (v: number) => void) => {
      const c = row(label, sub); const i = el('input', '', c) as HTMLInputElement; i.type = 'range'; i.min = String(min); i.max = String(max); i.step = String(step); i.value = String(val);
      const o = el('output', '', c, fmt(val)); i.oninput = () => { o.textContent = fmt(+i.value); on(+i.value); };
    };
    const toggle = (label: string, sub: string, val: boolean, on: (v: boolean) => void) => {
      const c = row(label, sub); const b = el('button', `tog${val ? ' on' : ''}`, c); b.onclick = () => { const v = !b.classList.contains('on'); b.classList.toggle('on', v); audio.uiSfx('tab'); on(v); };
    };
    const pct = (v: number) => `${Math.round(v * 100)}%`;
    switch (this.tab) {
      case 'graphics': {
        sec('Display');
        // perf6: Auto (detected preset + dynamic resolution + drops a preset if fps stays low), Low .. Ultra
        const kind = autoInfo.kind === 'discrete' ? 'dedicated GPU' : autoInfo.kind === 'integrated' ? 'integrated GPU' : autoInfo.kind === 'software' ? 'software rendering' : 'GPU';
        const q = row('Quality', s.quality === 'auto' ? `Auto picked ${autoInfo.preset} for this ${kind}` : 'Shadows, water detail, vegetation, post effects'); const seg = el('div', 'seg', q);
        for (const v of ['auto', 'low', 'medium', 'high', 'ultra'] as Quality[]) { const b = el('button', v === s.quality ? 'on' : '', seg, v); b.onclick = () => { this.set({ quality: v }); audio.uiSfx('tab'); this.render(); }; }
        const fr = row('Frame rate limit', 'The display\'s refresh rate (vsync) always caps it too'); const fseg = el('div', 'seg', fr);
        for (const [v, label] of [[60, '60'], [120, '120'], [0, 'Unlimited']] as [FpsCap, string][]) { const b = el('button', v === s.fpsCap ? 'on' : '', fseg, label); b.onclick = () => { this.set({ fpsCap: v }); audio.uiSfx('tab'); this.render(); }; }
        toggle('Dynamic resolution', 'Lowers the render resolution (down to 60 %) in heavy scenes to hold the frame rate', s.dynamicRes, (v) => this.set({ dynamicRes: v }));
        const aa = row('Anti-aliasing', 'Auto: FXAA on Low, SMAA above'); const aseg = el('div', 'seg', aa);
        for (const [v, label] of [['auto', 'Auto'], ['fxaa', 'FXAA'], ['smaa', 'SMAA'], ['off', 'Off']] as [AaMode, string][]) { const b = el('button', v === s.aa ? 'on' : '', aseg, label); b.onclick = () => { this.set({ aa: v }); audio.uiSfx('tab'); this.render(); }; }
        slider('Resolution scale', 'Render below native resolution for speed', 0.5, 1, 0.05, s.resScale, pct, (v) => this.set({ resScale: v }));
        slider('Field of view', 'Vertical, on foot', 60, 95, 1, s.fov, (v) => `${v}°`, (v) => this.set({ fov: v }));
        toggle('Fullscreen', 'F11 also toggles it', !!document.fullscreenElement, (v) => { if (v) void document.documentElement.requestFullscreen?.().catch(() => {}); else if (document.fullscreenElement) void document.exitFullscreen(); });
        toggle('Show FPS', 'Frame rate and ping, top right', s.showFps, (v) => this.set({ showFps: v }));
        break;
      }
      case 'controls': {
        sec('Mouse');
        slider('Mouse sensitivity', '', 0.2, 3, 0.05, s.sensitivity, (v) => v.toFixed(2), (v) => this.set({ sensitivity: v }));
        toggle('Invert Y', 'Mouse up looks down', s.invertY, (v) => this.set({ invertY: v }));
        sec('Key bindings');
        const cur = binds();
        const dupes = new Map<string, number>(); for (const a of ACTIONS) for (const k of cur[a.id]) dupes.set(k, (dupes.get(k) ?? 0) + 1);
        for (const a of ACTIONS) {
          const c = row(a.label);
          for (const slot of [0, 1]) {
            const code = cur[a.id][slot];
            const b = el('button', `bind${slot ? ' alt' : ''}${code && (dupes.get(code) ?? 0) > 1 ? ' dup' : ''}`, c, code ? keyLabel(code) : slot ? '—' : '?');
            b.title = slot ? 'Alternate key (Backspace while waiting clears it)' : 'Click, then press a key or mouse button';
            b.onclick = (e) => { e.stopPropagation(); this.startWait(a.id, slot, b); };
          }
        }
        const r = el('div', 'set-row', B); el('span', '', r, '<small>Red keys are bound twice. Esc stays the pause key.</small>');
        const c = el('div', 'set-ctl', r); const reset = el('button', 'sheet-btn ghost', c, 'Reset to defaults');
        reset.onclick = () => { this.set({ binds: { ...DEFAULT_BINDS } }); this.render(); };
        break;
      }
      case 'audio': {
        sec('Volume');
        slider('Master', '', 0, 1, 0.05, s.volume, pct, (v) => this.set({ volume: v }));
        slider('Music', 'Menu theme, sailing and combat score', 0, 1, 0.05, s.music, pct, (v) => this.set({ music: v }));
        slider('Effects', 'Guns, sea, boats, footsteps, interface', 0, 1, 0.05, s.sfx, pct, (v) => this.set({ sfx: v }));
        slider('Voices', 'Pirate calls and barks', 0, 1, 0.05, s.voice, pct, (v) => this.set({ voice: v }));
        break;
      }
      case 'game': {
        sec('Sailor');
        const c = row('Name', 'Shown to other players'); const nm = el('input', '', c) as HTMLInputElement; nm.type = 'text'; nm.maxLength = 20; nm.spellcheck = false; nm.value = s.name;
        nm.onchange = () => this.set({ name: nm.value.trim() || s.name });
        sec('Help');
        toggle('Control hints', 'The key bar under the hotbar (F1 shows it any time)', s.playtime < 600, (v) => this.set({ playtime: v ? 0 : 600 }));
        const t = row('First-run tutorial', s.tutorialDone ? 'Finished or skipped' : `Step ${s.tutorialStep + 1}`);
        const rb = el('button', 'sheet-btn ghost', t, 'Replay'); rb.onclick = () => { this.set({ tutorialDone: false, tutorialStep: 0 }); this.onReplayTutorial(); this.render(); };
        // perf6: local playtest log (never sent anywhere): the owner zips the folder and sends it to the team
        sec('Playtest');
        const pl = row('Playtest log', telemetry.canOpenFolder ? 'Session logs stay on this computer. Send us the folder after playing.' : 'Kept in this browser (desktop app writes files)');
        const ob = el('button', 'sheet-btn ghost', pl, telemetry.canOpenFolder ? 'Open playtest log folder' : 'Download log');
        ob.onclick = () => { void telemetry.openFolder(); };
        break;
      }
    }
  }

  // ── key capture ──
  private startWait(action: Action, slot: number, btn: HTMLButtonElement): void {
    this.cancelWait();
    this.waiting = { action, slot, btn }; capture.on = true; btn.classList.add('wait'); btn.textContent = 'Press…';
  }
  private cancelWait(): void { if (!this.waiting) return; this.waiting = null; setTimeout(() => { capture.on = false; }, 0); }
  private assign(code: string | null): void {
    const w = this.waiting; if (!w) return;
    const b = { ...binds() }; const list = [...b[w.action]];
    if (code === null) { if (w.slot > 0) list.splice(w.slot, 1); }
    else { list[w.slot] = code; if (w.slot === 0 && list[1] === code) list.splice(1, 1); }
    b[w.action] = list.filter(Boolean).slice(0, 2);
    if (!b[w.action].length) b[w.action] = [...DEFAULT_BINDS[w.action]];
    this.cancelWait(); this.set({ binds: b }); audio.uiSfx('tab'); this.render();
  }
  private onKey = (e: KeyboardEvent): void => {
    if (!this.isOpen) return;
    if (this.waiting) {
      e.preventDefault(); e.stopPropagation();
      if (e.code === 'Escape') { this.cancelWait(); this.render(); return; }
      if (e.code === 'Backspace' || e.code === 'Delete') { this.assign(null); return; }
      if (RESERVED.has(e.code)) return;
      this.assign(e.code); return;
    }
    if (e.code === 'Escape' && (e.target as HTMLElement)?.tagName !== 'INPUT') { e.preventDefault(); e.stopPropagation(); this.close(); }
  };
  private onMouse = (e: MouseEvent): void => {
    if (!this.waiting) return;
    e.preventDefault(); e.stopPropagation(); this.assign(`Mouse${e.button}`);
  };
}
