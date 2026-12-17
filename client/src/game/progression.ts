/**
 * OWNER: progression worker (round 3). Client side of the meta loop, owned by Gameplay (one marked hook each in
 * gameplay.ts): station prompts + E mapping (bench / dockyard / radio / enemy vault), the three station screens,
 * the progression HUD layer (toasts, raid alarm, vault bar, blueprint card, fuel, craft bar, next unlock), base
 * visuals in the world, the alarm horn, and the local "fixing at the bench" pose.
 */
import { tutorialEvent } from '../ui/tutorial'; // polish5
import * as THREE from 'three';
import type { PlayerState, BoatState } from '@shared/sim/types';
import { baseLayout, nearStation } from '@shared/baseLayout';
import { RAID, fuelCap, type Station } from '@shared/progression';
import { RECIPES } from '@shared/crafting';
import { audio } from '../audio/audio';
import type { NetClient } from '../net/netClient';
import type { InputSource } from './input';
import { WorkbenchUI } from '../ui/workbench';
import { DockyardUI } from '../ui/dockyard';
import { RadioUI } from '../ui/radio';
import { RaidHud } from '../ui/raidHud';
import { injectProgStyle } from '../ui/progStyle';
import { BaseWorldView } from './baseView';
import { raidLogHtml, raidGuardHtml } from '../ui/raidLog'; // econ5: raid guard line

export interface ProgTarget { kind: Station | 'vault' | 'gate'; label: string; /** first15: where the prompt's highlight goes. */ at?: { x: number; y: number; z: number }; } // econ5: 'gate' = pry an enemy gate
export interface ProgHooks { boats(): Iterable<BoatState>; myPos: THREE.Vector3; camera: THREE.Camera; }

export class ProgressionClient {
  readonly bench: WorkbenchUI;
  readonly dock: DockyardUI;
  readonly radio: RadioUI;
  readonly hud: RaidHud;
  readonly world = new BaseWorldView();
  /** What E does here (null = nothing progression-related). */
  target: ProgTarget | null = null;
  private lastProg = -1; private lastBases = -1;
  private keyH = (e: KeyboardEvent) => { if (this.bench.isOpen && e.code === 'Enter') { e.preventDefault(); this.bench.key('Enter'); } };

  constructor(private net: NetClient, uiRoot: HTMLElement, scene: THREE.Object3D, private input: InputSource, private hooks: ProgHooks) {
    injectProgStyle();
    // econ5: every station request carries an increasing sequence number (the server drops replays / duplicates).
    { let seq = Date.now() % 1e9; const send = net.progOp.bind(net); net.progOp = (op) => send({ ...op, n: ++seq }); }
    scene.add(this.world.root);
    this.hud = new RaidHud(uiRoot);
    this.bench = new WorkbenchUI(uiRoot); this.bench.clock = () => net.serverTime(); this.dock = new DockyardUI(uiRoot); this.radio = new RadioUI(uiRoot);
    const closed = () => { this.input.uiOpen = false; (this.input as { requestLock?: () => void }).requestLock?.(); };
    this.bench.onClose = closed; this.dock.onClose = closed; this.radio.onClose = closed;
    this.bench.onCraft = (recipe) => { net.progOp({ k: 'craft', recipe }); audio.play('sfx_ui_click', { vol: 0.6 }); };
    this.dock.onBuy = (type) => net.progOp({ k: 'buyBoat', type });
    this.dock.onUpgrade = (type, slot) => net.progOp({ k: 'upgrade', type, slot });
    this.dock.onLaunch = (type) => net.progOp({ k: 'setActive', type });
    this.dock.onFreeSkiff = () => net.progOp({ k: 'freeSkiff' });
    this.radio.onClaim = (id) => { net.progOp({ k: 'claim', id }); audio.play('sfx_ui_click', { vol: 0.6 }); };
    this.hud.onSailHome = (cancel) => net.progOp({ k: 'sailHome', ...(cancel ? { cancel } : {}) }); // econ5: raid alarm → H
    addEventListener('keydown', this.keyH);
  }

  get uiOpen(): boolean { return this.bench.isOpen || this.dock.isOpen || this.radio.isOpen || this.hud.cardOpen; }
  /** Crafting job running (local avatar plays the fixing pose at the bench). */
  get crafting(): boolean { return !!this.net.prog?.job && this.target?.kind === 'bench'; }

  /** Tab / Esc / E while a screen is open. Returns true if handled. */
  uiKey(code: string): boolean {
    if (this.hud.cardOpen && (code === 'Escape' || code === 'KeyE' || code === 'Tab')) { this.hud.hideCard(); if (!this.uiOpen) this.input.uiOpen = false; return true; }
    for (const p of [this.bench, this.dock, this.radio]) if (p.isOpen && (code === 'Escape' || code === 'KeyE' || code === 'Tab')) { p.close(); return true; }
    return false;
  }

  private openStation(st: Station): void {
    if (this.uiOpen) return;
    this.input.uiOpen = true;
    if (document.pointerLockElement) document.exitPointerLock();
    const v = this.net.prog;
    if (st === 'bench') { this.bench.set(v); this.bench.open(); }
    else if (st === 'dockyard') { this.dock.set(v); this.dock.open(); }
    else { this.radio.set(v); this.radio.open(); }
    audio.play('sfx_ui_click', { vol: 0.5 });
  }

  /** Per frame (before Gameplay maps buttons). */
  update(dt: number, me: PlayerState | null, onBoat: boolean): void {
    const net = this.net;
    if (net.progVersion !== this.lastProg) {
      this.lastProg = net.progVersion;
      this.bench.set(net.prog); this.dock.set(net.prog); this.radio.set(net.prog);
      this.hud.tripNext(net.prog);
    }
    if (net.basesVersion !== this.lastBases) { this.lastBases = net.basesVersion; this.world.sync(net.bases); }
    if (net.progOpen) { const st = net.progOpen; net.progOpen = null; this.openStation(st); }
    for (const e of net.takeProgEvents()) {
      this.hud.event(e, (x, y, z) => this.horn(x, y, z));
      if (e.e === 'crafted') { audio.play('sfx_ui_confirm', { vol: 0.8 }); audio.uiSfx('craft'); tutorialEvent('crafted'); } // polish5
      if (e.e === 'error') audio.play('sfx_ui_error', { vol: 0.6 });
      if ((e.e === 'blueprint' || e.e === 'boatClaimed') && e.mine) { audio.play('sfx_ui_confirm', { vol: 1, rate: 0.8 }); audio.play('sfx_pickup', { vol: 0.8, rate: 0.7 }); this.input.uiOpen = true; if (document.pointerLockElement) document.exitPointerLock(); }
      if (e.e === 'raidAlert') audio.play('sfx_ui_error', { vol: 1, rate: 0.7 });
      if (e.e === 'contract') audio.play(e.ready ? 'sfx_ui_confirm' : 'sfx_pickup', { vol: 0.7, rate: 1.2 });
    }
    // E targets: your stations, or another online base's vault.
    this.target = null;
    const p = this.hooks.myPos;
    if (me && me.hp > 0 && me.mode !== 'seat' && me.mode !== 'swim') {
      const L = baseLayout(net.home);
      if (L) {
        if (nearStation(L.bench, p.x, p.y, p.z)) this.target = { kind: 'bench', label: net.prog?.job ? 'Workbench · crafting' : 'Use workbench', at: L.bench };
        else if (nearStation(L.dockyard, p.x, p.y, p.z)) this.target = { kind: 'dockyard', label: 'Dockyard · boats & upgrades', at: L.dockyard };
        else if (nearStation(L.radio, p.x, p.y, p.z)) {
          const n = net.prog?.contracts.filter((c) => c.done && !c.claimed).length ?? 0;
          this.target = { kind: 'radio', label: n ? `Radio board · ${n} reward${n > 1 ? 's' : ''} to claim` : 'Radio board · contracts', at: L.radio };
        }
      }
      if (!this.target) {
        for (const b of net.bases) {
          if (b.home === net.home || !b.online) continue;
          const BL = baseLayout(b.home); if (!BL) continue;
          // econ5: a barred gate must be pried first (hold E at the gate).
          if (b.raid?.phase === 'breach' && Math.hypot(BL.gate.x - p.x, BL.gate.z - p.z) < RAID.GATE_REACH && Math.abs(BL.gate.y - p.y) < 3) { this.target = { kind: 'gate', label: 'Hold · Pry the gate open', at: BL.gate }; break; }
          if (Math.hypot(BL.vault.x - p.x, BL.vault.z - p.z) < RAID.VAULT_REACH && Math.abs(BL.vault.y - p.y) < 2.5) {
            this.target = { kind: 'vault', label: b.raid ? (b.raid.phase === 'breach' ? 'Vault · pry the gate first' : 'Hold · Crack the vault') : b.shield ? 'Vault (new-player shield)' : b.capped ? 'Vault (raid-capped today)' : b.cooldown > 0 ? 'Vault (raided recently)' : 'Vault', at: BL.vault };
            break;
          }
        }
      }
    }
    // Crafting job: sparks + hammer ticks at your bench.
    const job = net.prog?.job; const L = baseLayout(net.home);
    const craftingHere = !!job && !!L && p.distanceTo(new THREE.Vector3(L.bench.x, L.bench.y, L.bench.z)) < 7;
    this.world.update(dt, craftingHere && L ? L.bench : null, p, onBoat, this.hooks.camera.position); // play7: + cam (distance cull)
    audio.craftLoop(craftingHere && L ? L.bench : null); // polish5: saw / hammer / sparks loop at the bench
    this.bench.tick();
    // HUD layer.
    let fuel: { v: number; cap: number } | null = null;
    if (me && me.mode === 'seat' && me.seat === 0 && onBoat) for (const b of this.hooks.boats()) if (b.id === me.boat && b.fuel !== undefined) fuel = { v: b.fuel, cap: fuelCap(b.type, b.up) };
    const left = this.bench.jobLeft();
    const craft = job ? { name: RECIPES.find((r) => r.id === job.recipe)?.name ?? '', left, p: 1 - left / job.total } : null;
    this.hud.update({ myHome: net.home, bases: net.bases, vault: net.vault, fuel, craft, uiOpen: this.uiOpen });
    if (!this.uiOpen && this.input.uiOpen && this.wasCard) this.input.uiOpen = false;
    this.wasCard = this.hud.cardOpen;
  }
  private wasCard = false;

  /** Raid log under the stash's "at risk if raided" box. */
  stashFooter(foot: HTMLElement): void {
    const v = this.net.prog; if (!v) return;
    const h = document.createElement('div'); h.className = 'pg-loghd'; h.textContent = v.cooldown > 0 ? `Raid log · safe for ${Math.ceil(v.cooldown / 60)} min` : 'Raid log'; foot.appendChild(h);
    const l = document.createElement('div'); l.className = 'pg-log'; l.innerHTML = raidLogHtml(v.raidLog, 5); foot.appendChild(l);
    if (v.raidGuard) { const gd = document.createElement('div'); gd.innerHTML = raidGuardHtml(v.raidGuard); if (gd.firstElementChild) foot.insertBefore(gd.firstElementChild, h); } // econ5
  }

  onTrip(): void { this.hud.tripShown(); this.hud.tripNext(this.net.prog); }

  /** polish5: the raid horn is positional on the sfx bus (settings volume) + the raid stinger on the music bus. */
  private horn(x: number, y: number, z: number): void { audio.raidHorn({ x, y, z }); }

  dispose(): void {
    removeEventListener('keydown', this.keyH);
    this.world.dispose();
    for (const r of [this.bench.root, this.dock.root, this.radio.root, this.hud.root]) r.remove();
  }
}
