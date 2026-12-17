/**
 * OWNER: gameplay worker. Client side of combat, looting and extraction, owned by Game:
 *  - local (predicted) fire → muzzle flash / smoke along the barrel, cosmetic tracer + impact puff (the client
 *    can't know the server's salted spread), per-weapon recoil pattern / shake, sound, spent cases; the server's
 *    own-shot events then place the real decals (and a puff where the prediction missed by more than 0.6 m)
 *  - server events → remote shots, hit markers, damage direction, deaths, harpoon bolts, reveal / pickup sounds
 *  - "use" targets (search / stash / unload) → E mapping + prompt; inventory screen; trip summary
 *  - HUD gameplay state (hotbar, ammo, bloom, actions, death)
 */
import { tutorialEvent } from '../ui/tutorial'; // polish5
import * as THREE from 'three';
import { ITEMS, RARITIES, weaponOf, itemDef, type Rarity } from '@shared/items';
import { BTN, type BoatState, type InputCmd, type PlayerState } from '@shared/sim/types';
import { aimRay, spreadDir, currentSpread, activeWeapon, canUseHands, type FireEvent } from '@shared/sim/weapons';
import { traceRay, playerHitbox, rayBoat, type TraceTarget } from '@shared/sim/hitscan';
import { staticBlockers } from '@shared/sim/colliders';
import { sampleHeight, surfaceAt } from '@shared/world';
import { findUse, type UseTarget } from '@shared/sim/use';
import type { GameEvent } from '@shared/protocol';
import type { Vec3 } from '@shared/sim/math';
import { audio } from '../audio/audio';
import type { AssetKey } from '../assets/manifest';
import { CombatFx, type ShellKind } from './combatFx';
import { groundHeight } from '@shared/sim/player';
import { waveHeight } from '@shared/waves';
import { LootView } from './lootView';
import { InventoryUI } from '../ui/inventory';
import type { NetClient } from '../net/netClient';
import type { CameraRig, CameraCollider } from './cameraRig';
import type { Avatar } from './characterAvatar';
import type { Hud, HudHotbarSlot, HudWeapon } from '../ui/hud';
import type { InputSource } from './input';
import { ProgressionClient } from './progression';
import { cameraProxyCollider } from './cameraProxies';
import { collidersNear, type Collider } from '@shared/scatter'; // play7: camera vs trunks
import { BOATS } from '@shared/boats'; // play7: outboard keep-out
import { PromptHighlight } from './highlight'; // prog3: crafting / dockyard / contracts / raids

const O: Vec3 = [0, 0, 0], D: Vec3 = [0, 0, 0], PD: Vec3 = [0, 0, 0];
const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3();

/** Footing surface for a case on land: rock or sand by the terrain material, wood on structures above the terrain. */
function surfaceUnder(x: number, z: number, y: number): string {
  if (y > sampleHeight(x, z) + 0.15) return 'wood';
  return surfaceAt(x, z).rocky > 0.45 ? 'rock' : 'sand';
}

const IMPACT_SFX: Record<string, AssetKey> = { sand: 'sfx_impact_sand', rock: 'sfx_impact_rock', wood: 'sfx_impact_wood', metal: 'sfx_impact_metal', water: 'sfx_impact_water', flesh: 'sfx_impact_flesh' };
const COMBAT_SFX: AssetKey[] = ['sfx_shot_pipe_pistol', 'sfx_shot_revolver', 'sfx_shot_smg', 'sfx_shot_shotgun', 'sfx_shot_rifle', 'sfx_shot_harpoon', 'sfx_shot_ar',
  'sfx_reload_pistol', 'sfx_reload_revolver', 'sfx_reload_rifle', 'sfx_reload_shotgun', 'sfx_dry_fire', 'sfx_ui_hitmarker', 'sfx_pickup', 'sfx_crate_open', 'sfx_body_fall',
  'sfx_impact_sand', 'sfx_impact_rock', 'sfx_impact_wood', 'sfx_impact_metal', 'sfx_impact_water', 'sfx_impact_flesh', 'sfx_impact_hull_metal', 'sfx_melee_hit', 'sfx_ui_confirm', 'sfx_wood_break'];

export interface GameplayHooks {
  /** Avatar for a player id (local or remote), if rendered. */
  avatar(id: number): Avatar | null;
  /** Render pose of boats by id. */
  boats(): Iterable<BoatState>;
  /** Interpolated remote players currently drawn. */
  remotePlayers(): Iterable<PlayerState>;
  /** World position of the local player's feet (render). */
  myPos: THREE.Vector3;
  waveT(): number;
  /** [bots] Pirate callouts. */
  shout?(e: Extract<GameEvent, { e: 'shout' }>): void;
}

export class Gameplay {
  readonly fx: CombatFx;
  readonly loot = new LootView();
  /** first15: outline / ring on what the E prompt points at. */
  readonly highlight = new PromptHighlight();
  /** first15: world position of the boat seat / helm the sim prompt offers (set by Game each frame). */
  seatAt: { x: number; y: number; z: number } | null = null;
  readonly inv: InventoryUI;
  /** prog3: stations, progression HUD, base visuals. */
  readonly prog: ProgressionClient;
  private useTarget: UseTarget | null = null;
  private openOnExt = 0;
  private lastInvVersion = -1; private lastLootVersion = -1;
  private bolts = new Map<number, number>();
  private wasDead = false;
  private lastRel = new Map<number, number>();
  private reloadPlayed = false;
  /** Recoil pattern: index of the shot within the current burst, time of the last shot. */
  private burstIdx = 0; private lastShotT = -10; private now = 0;
  /** Recent predicted impact points (reconciled against the server's own-shot events). */
  private predicted: { x: number; y: number; z: number; t: number }[] = [];
  /** Delayed effects (bolt cycling: case + clack). */
  private timers: { t: number; f: () => void }[] = [];
  private gruntAt = new Map<number, number>(); // polish5

  constructor(private net: NetClient, private rig: CameraRig, private camera: THREE.PerspectiveCamera, scene: THREE.Object3D, uiRoot: HTMLElement,
    private hud: Hud, private input: InputSource, private hooks: GameplayHooks) {
    this.fx = new CombatFx(camera);
    scene.add(this.fx.root, this.loot.root, this.highlight.root);
    this.inv = new InventoryUI(uiRoot);
    this.inv.onOp = (op) => this.net.invOp(op);
    this.inv.onClose = () => {
      this.input.uiOpen = false;
      this.net.invOp({ k: 'close' });
      (this.input as { requestLock?: () => void }).requestLock?.();
    };
    this.input.onUiKey = (code) => this.uiKey(code);
    this.prog = new ProgressionClient(net, uiRoot, scene, input, { boats: hooks.boats, myPos: hooks.myPos, camera }); // prog3
    this.inv.stashExtra = (foot) => this.prog.stashFooter(foot); // prog3: raid log in the stash screen
    audio.warmCombat(COMBAT_SFX);
    // Camera: boats + static structures block the boom.
    rig.colliders.push(this.boatCollider(), this.staticCollider(), cameraProxyCollider(), this.trunkCollider()); // first15: + timber braces / rig cross-braces; play7: + trunks
    this.fx.shellFloor = (x, y, z) => this.floorAt(x, y, z);
    this.fx.onShellLand = (p, kind, surface) => audio.shell(p, kind, surface);
    net.onWelcome = () => { this.loot.setHome(net.home); };
    if (net.predictor) this.bindPredictor();
  }

  get uiOpen(): boolean { return this.inv.isOpen || this.prog.uiOpen; }

  private uiKey(code: string): void {
    if (this.prog.uiKey(code)) return; // prog3
    if (code === 'F1') { this.hud.toggleHints(); return; }
    if (code === 'Tab') { if (this.inv.isOpen) this.inv.close(); else this.openInventory(); return; }
    if ((code === 'Escape' || code === 'KeyE') && this.inv.isOpen) this.inv.close();
  }

  openInventory(): void {
    if (this.inv.isOpen) return;
    this.input.uiOpen = true;
    if (document.pointerLockElement) document.exitPointerLock();
    const me = this.net.predictor?.me;
    this.inv.holdAvailable = !!me && !!me.boat && this.ownBoat(me.boat);
    this.inv.set(this.net.inv);
    this.inv.open();
  }

  private ownBoat(id: number): boolean {
    for (const b of this.hooks.boats()) if (b.id === id) return b.owner === this.net.myId || b.owner === 0;
    return false;
  }

  private boundPred: unknown = null;
  private bindPredictor(): void {
    const pred = this.net.predictor; if (!pred || pred === this.boundPred) return;
    this.boundPred = pred;
    pred.onLocalFire = (p, cmd, ev) => this.localFire(p, cmd, ev);
  }

  // ───────────────────────── input mapping ─────────────────────────
  /** Adjust the buttons of the next command: E → USE when a use target is in reach. */
  mapButtons(btn: number, me: PlayerState): number {
    if (!(btn & BTN.INTERACT)) { this.eLatched = false; return btn; }
    const evT = this.eventsTarget?.() ?? null; // events6
    if (this.useTarget || this.eLatched || this.prog.target || evT) {
      // An E press that started as a gameplay use stays a use until released, so finishing a hold-to-unload
      // never falls through to boat INTERACT (taking the helm) while the key is still down.
      this.eLatched = true;
      btn = (btn & ~BTN.INTERACT) | (this.useTarget || this.prog.target || evT ? BTN.USE : 0); // prog3: stations + vault; events6: drop / buoy
      if (this.useTarget && !(me.btn & BTN.USE) && (this.useTarget.kind === 'search' || this.useTarget.kind === 'stash')) this.openOnExt = 1;
    }
    return btn;
  }
  private eLatched = false;
  /** events6: hold-E world-event target (pry the smugglers' drop / extract at the buoy). */
  eventsTarget: (() => { kind: string; label: string } | null) | null = null;

  /** Per-frame: refresh use target, loot props, inventory, events, HUD bits. */
  update(dt: number): void {
    this.bindPredictor();
    const net = this.net; const me = net.predictor?.me ?? null;
    if (net.lootVersion !== this.lastLootVersion) { this.lastLootVersion = net.lootVersion; this.loot.sync(net.loot); }
    if (net.home) this.loot.setHome(net.home);
    this.loot.update(this.hooks.waveT(), this.camera.position); // play7: + distance cull
    if (net.invVersion !== this.lastInvVersion) {
      this.lastInvVersion = net.invVersion;
      this.inv.set(net.inv);
      if (this.openOnExt && net.inv?.ext) { this.openOnExt = 0; if (!this.inv.isOpen) this.openInventory(); }
      if (this.inv.isOpen && !net.inv?.ext && this.wasExt) { /* container closed server side (walked off): keep the bag open */ }
      this.wasExt = !!net.inv?.ext;
    }
    // Use target (search / stash / unload).
    if (me) {
      const wp = [this.hooks.myPos.x, this.hooks.myPos.y, this.hooks.myPos.z];
      const canUnload = !!net.inv && (net.inv.bag.some((s) => s && !['bandage', 'medkit'].includes(s.id) && !this.equippedAmmo(s.id)) || this.holdHasItems(me));
      this.useTarget = me.mode === 'seat' ? null : findUse(me, wp, net.loot.values(), net.home, canUnload);
    } else this.useTarget = null;
    this.prog.update(dt, me, !!me?.boat); // prog3
    // first15: highlight the prompt's target (same priority as prompt()).
    {
      const u = this.useTarget; const pt = this.prog.target;
      this.highlight.set(this.uiOpen || !me || me.hp <= 0 ? null
        : u?.kind === 'search' ? this.loot.highlightOf(u.id)
        : u?.kind === 'stash' ? this.loot.stashHighlight()
        : u ? null
        : pt?.at ? { key: `prog_${pt.kind}`, x: pt.at.x, y: pt.at.y, z: pt.at.z, ring: pt.kind === 'gate' ? 1.6 : 0.8 }
        : this.seatAt ? { key: 'seat', x: this.seatAt.x, y: this.seatAt.y + 0.1, z: this.seatAt.z, ring: 0.42 } : null);
      this.highlight.update(dt);
    }
    this.hud.setModal(this.uiOpen);
    for (const e of net.takeEvents()) this.onEvent(e);
    if (net.trip) { this.hud.showTrip(net.trip); net.trip = null; audio.play('sfx_ui_confirm', { vol: 0.8 }); audio.sting('extract'); tutorialEvent('extract'); this.prog.onTrip(); } // polish5: extraction sting + tutorial
    // Respawn: snap the camera behind the new body.
    const dead = net.deadFor > 0 || (!!me && me.hp <= 0);
    if (this.wasDead && !dead && me) { this.rig.snap(); this.rig.yaw = me.face; this.rig.pitch = -0.1; (this.input as { setSlot?: (s: number) => void }).setSlot?.(me.slot); }
    if (dead && this.inv.isOpen) this.inv.close();
    if (dead) this.prog.uiKey('Escape'); // prog3
    this.wasDead = dead;
    // Remote reload sounds (state edge).
    for (const p of this.hooks.remotePlayers()) {
      const prev = this.lastRel.get(p.id) ?? 0;
      if (p.rel > 0 && prev === 0) { const w = activeWeapon(p); if (w) audio.reload(w.cls, w.sfxReload as AssetKey, this.posOf(p.id)); } // polish5: SMG / AR mag foley
      this.lastRel.set(p.id, p.rel);
    }
    // Remote reloads dump spent cases too (revolver / pipe pistol / coachgun).
    for (const p of this.hooks.remotePlayers()) if (p.rel > 0 && (this.lastRelDump.get(p.id) ?? 0) === 0) this.dumpCases(p);
    for (const p of this.hooks.remotePlayers()) this.lastRelDump.set(p.id, p.rel);
    if (me) {
      if (me.rel > 0 && !this.reloadPlayed) { const w = activeWeapon(me); if (w) audio.reload(w.cls, w.sfxReload as AssetKey); // polish5
        this.reloadPlayed = true; this.dumpCases(me); }
      if (me.rel === 0) this.reloadPlayed = false;
      // Per-weapon ADS zoom; the rifle's bottle-glass scope (sway, hold breath on Shift).
      const w = activeWeapon(me);
      const aiming = me.aim && me.hp > 0 && canUseHands(me) && me.slot < 3;
      this.rig.adsFov = w && me.slot < 3 ? w.adsFov : 0.72;
      this.rig.scoped = aiming && !!w?.scope && me.rel === 0;
      this.rig.holdBreath = this.rig.scoped && (this.input.buttons() & BTN.SPRINT) !== 0;
      const av = this.hooks.avatar(me.id);
      if (av && av.muzzleWorld(v1)) this.fx.barrelSmoke(v1, dt);
    }
    this.now += dt;
    for (let i = this.timers.length - 1; i >= 0; i--) if (this.now >= this.timers[i].t) { const f = this.timers[i].f; this.timers.splice(i, 1); f(); }
    this.predicted = this.predicted.filter((q) => this.now - q.t < 1.5);
    this.fx.update(dt);
  }
  private wasExt = false;
  private lastRelDump = new Map<number, number>();

  /** Revolver / pipe pistol / coachgun: the reload dumps the fired cases at the shooter's feet. */
  private dumpCases(p: PlayerState): void {
    const w = activeWeapon(p); if (!w?.shell || w.shell.when !== 'reload' || p.slot > 2) return;
    const n = Math.max(1, Math.min(6, w.mag - (p.mags[p.slot] ?? 0)));
    const av = this.hooks.avatar(p.id); if (!av) return;
    const base = v3.copy(av.object3d.position); base.y += 1.05;
    const kind = w.shell.kind as ShellKind;
    for (let i = 0; i < n; i++) this.timers.push({ t: this.now + 0.25 + i * 0.03, f: () => this.fx.shell(kind, v2.copy(base).add(v1.set((Math.random() - 0.5) * 0.1, 0, (Math.random() - 0.5) * 0.1)), v1.set((Math.random() - 0.5) * 0.3, -0.6, (Math.random() - 0.5) * 0.3)) });
  }

  /** Eject the case for a shot now (or on the bolt cycle). */
  private ejectCase(id: number, w: ReturnType<typeof weaponOf>, local: boolean): void {
    if (!w?.shell || w.shell.when === 'reload') return;
    const go = () => {
      const av = this.hooks.avatar(id); if (!av) return;
      const pos = new THREE.Vector3(), dir = new THREE.Vector3();
      if (!av.ejectWorld(pos, dir)) return;
      this.fx.shell(w.shell!.kind as ShellKind, pos, dir);
      if (w.shell!.when === 'cycle') audio.bolt(local ? undefined : pos);
    };
    if (w.shell.when === 'cycle') this.timers.push({ t: this.now + 0.42, f: go }); else go();
  }

  /** Floor for spent cases: terrain / structures, a boat deck below, or the sea. */
  private floorAt(x: number, y: number, z: number): { y: number; surface: string } | null {
    let best: { y: number; surface: string } | null = null;
    for (const b of this.hooks.boats()) {
      if (Math.hypot(b.x - x, b.z - z) > 14) continue;
      const h = rayBoat(b, x, y, z, 0, -1, 0, 3);
      if (h && (!best || y - h.t > best.y)) best = { y: y - h.t, surface: 'wood' };
    }
    if (best) return best;
    const g = groundHeight(x, z, y, 0.1);
    const water = waveHeight(x, z, this.hooks.waveT());
    if (water > g) return { y: water, surface: 'water' };
    return { y: g, surface: surfaceUnder(x, z, g) };
  }

  private equippedAmmo(id: string): boolean {
    const me = this.net.predictor?.me; if (!me) return false;
    return me.eq.some((e) => weaponOf(e)?.ammo === id);
  }
  /** Standing on your own boat: its hold may have cargo to unload (the server checks). */
  private holdHasItems(me: PlayerState): boolean { return !!me.boat && (this.net.inv?.hold ?? 0) > 0; }

  private boatMap(): Map<number, BoatState> { const m = new Map<number, BoatState>(); for (const b of this.hooks.boats()) m.set(b.id, b); return m; }

  // ───────────────────────── firing ─────────────────────────
  private localFire(p: PlayerState, cmd: InputCmd, ev: FireEvent): void {
    const w = weaponOf(ev.weapon); if (!w) return;
    const av = this.hooks.avatar(p.id);
    if (ev.kind === 'dry' || ev.kind === 'misfire') { audio.play('sfx_dry_fire', { vol: ev.kind === 'misfire' ? 1 : 0.7, rate: ev.kind === 'misfire' ? 0.85 : 1 }); if (ev.kind === 'misfire') this.rig.addShake(0.15); return; }
    if (ev.kind === 'swing') { audio.play('sfx_melee_hit', { vol: 0.5, rate: 1.3 }); av?.kick(0.8); this.rig.addRecoil(0.01, 0.03); return; }
    audio.shot(w.sfxShot as AssetKey, this.hooks.myPos, true);
    // Recoil: vertical kick + a learnable horizontal pattern over the burst (+ a little jitter), per-weapon recovery.
    const period = 60 / w.rpm;
    if (this.now - this.lastShotT > period * 1.8 + 0.12) this.burstIdx = 0;
    this.lastShotT = this.now;
    const pat = w.recoilPattern[Math.min(this.burstIdx, w.recoilPattern.length - 1)] ?? 0;
    this.burstIdx++;
    const adsK = p.aim ? 0.75 : 1;
    this.rig.addRecoil(w.recoil * adsK * (0.92 + Math.random() * 0.16), (pat + (Math.random() - 0.5) * 0.7) * w.recoilYaw * adsK, w.recoilRecover);
    this.rig.addShake(w.shake * (p.aim ? 0.6 : 1));
    av?.kick(Math.min(1, 0.35 + w.recoil * 8));
    // Cosmetic: the client's unsalted spread has the server's cone but not its pellets (anti-cheat), so this tracer /
    // puff is a prediction; decals come from the server's events.
    const boats = this.net.predictor!.world.boats;
    aimRay(p, boats, O, D);
    const muzzle = av && av.muzzleWorld(v1) ? v1 : v1.set(O[0], O[1], O[2]);
    const dirV = av && av.muzzleDir(v3) ? v3 : v3.set(D[0], D[1], D[2]);
    this.fx.muzzle(muzzle, dirV, w.pellets > 1 ? 1.4 : w.cls === 'rifle' ? 1.2 : 1);
    this.ejectCase(p.id, w, true);
    if (w.projSpeed > 0) return; // the bolt arrives as a server event
    const world = { players: this.targets(), boats: [...this.hooks.boats()], waveT: this.hooks.waveT() };
    const mz = muzzle.clone();
    for (let k = 0; k < w.pellets; k++) {
      spreadDir(p, w, ev.shot, k, D, PD);
      const hit = traceRay(O[0], O[1], O[2], PD[0], PD[1], PD[2], w.range, world, { ignore: p.id, ignoreBoat: p.boat || undefined });
      v2.set(hit.x, hit.y, hit.z);
      if (k < 3 || Math.random() < 0.4) this.fx.tracer(mz, v2);
      this.fx.impact(v2, v3.set(hit.nx, hit.ny, hit.nz), hit.surface, hit.kind, 'puff');
      if (hit.kind !== 'none') this.predicted.push({ x: hit.x, y: hit.y, z: hit.z, t: this.now });
      if (k === 0 && hit.kind !== 'none' && hit.kind !== 'player') audio.play(IMPACT_SFX[hit.surface], { pos: v2, vol: 0.55, ref: 2.5, delay: hit.t / 900 });
    }
    void cmd;
  }

  private targets(): TraceTarget[] {
    const out: TraceTarget[] = []; const boats = this.boatMap();
    for (const p of this.hooks.remotePlayers()) if (p.hp > 0) out.push({ id: p.id, box: playerHitbox(p, boats) });
    return out;
  }

  // ───────────────────────── events ─────────────────────────
  private onEvent(e: GameEvent): void {
    const myId = this.net.myId;
    switch (e.e) {
      case 'shot': {
        if (e.id === myId) {
          // Authoritative impact of our own (predicted) shot: decal here; a puff too if the prediction landed elsewhere.
          if (e.k === 'none') return;
          const at = v2.set(e.h[0], e.h[1], e.h[2]); const n = v3.set(e.n[0], e.n[1], e.n[2]);
          const near = this.predicted.some((q) => Math.hypot(q.x - at.x, q.y - at.y, q.z - at.z) < 0.6);
          this.fx.impact(at, n, e.s, e.k, near ? 'decal' : 'all');
          if (!near && e.k !== 'player') audio.play(IMPACT_SFX[e.s] ?? 'sfx_impact_sand', { pos: at, vol: 0.45, ref: 2.5 });
          return;
        }
        const w = weaponOf(e.w); const av = this.hooks.avatar(e.id);
        const from = av && av.muzzleWorld(v1) ? v1 : v1.set(e.o[0], e.o[1], e.o[2]);
        const to = v2.set(e.h[0], e.h[1], e.h[2]);
        const dir = v3.subVectors(to, from).normalize();
        // Only the first pellet of a burst plays the shot / flash.
        if (this.lastShotKey !== `${e.id}:${this.frame}`) {
          this.lastShotKey = `${e.id}:${this.frame}`;
          const barrel = new THREE.Vector3();
          this.fx.muzzle(from, av && av.muzzleDir(barrel) ? barrel : dir, w && w.pellets > 1 ? 1.4 : 1);
          if (w) audio.shot(w.sfxShot as AssetKey, from, false);
          av?.kick(0.6);
          this.ejectCase(e.id, w, false);
        }
        this.fx.tracer(from, to);
        this.fx.impact(to, new THREE.Vector3(e.n[0], e.n[1], e.n[2]), e.s, e.k);
        if (e.k !== 'none') audio.play(IMPACT_SFX[e.s] ?? 'sfx_impact_sand', { pos: to, vol: 0.6, ref: 2.5 });
        this.nearMiss(from, to, e.tgt === myId && e.k === 'player');
        return;
      }
      case 'dry': case 'misfire': if (e.id !== myId) audio.play('sfx_dry_fire', { pos: this.posOf(e.id), vol: 0.6, ref: 2 }); return;
      case 'swing': if (e.id !== myId) { audio.play('sfx_melee_hit', { pos: this.posOf(e.id), vol: 0.5, ref: 2, rate: 1.3 }); this.hooks.avatar(e.id)?.kick(0.8); } return;
      case 'hit': {
        if (e.by === myId && e.tgt !== myId) {
          this.hud.hitMarker(e.head, e.kill);
          if (e.boat) audio.play('sfx_impact_hull_metal', { vol: 0.25, rate: 1.4 });
          else audio.play('sfx_ui_hitmarker', { vol: e.head ? 0.95 : 0.6, rate: e.head ? 1.35 : 1 });
          if (e.head && !e.boat) audio.headTink();
          if (e.kill && !e.boat) audio.killConfirm();
          // Victim flinch (additive hit reaction), away from us.
          if (!e.boat && !e.kill) this.hooks.avatar(e.tgt)?.flinch(this.hooks.myPos, e.head, e.dmg / 60);
        }
        if (e.tgt === myId && !e.boat) {
          const dx = e.from[0] - this.hooks.myPos.x, dz = e.from[2] - this.hooks.myPos.z;
          const attackerYaw = Math.atan2(dx, dz);
          let rel = this.rig.yaw - attackerYaw; rel = Math.atan2(Math.sin(rel), Math.cos(rel));
          this.hud.damageFrom(rel, e.dmg, attackerYaw); // play7: chevron tracks the shooter
          this.rig.addShake(Math.min(0.8, 0.25 + e.dmg / 60));
          audio.play('sfx_impact_flesh', { vol: 0.8 });
          if (!e.kill) this.hooks.avatar(myId)?.flinch(v1.set(e.from[0], e.from[1], e.from[2]), e.head, e.dmg / 60);
        }
        // polish5: pirates grunt when hit (rate-limited per pirate).
        if (!e.kill && !e.boat && this.net.botRoles.has(e.tgt) && this.now > (this.gruntAt.get(e.tgt) ?? 0)) { this.gruntAt.set(e.tgt, this.now + 1.4); audio.bark('hit', this.posOf(e.tgt), e.tgt); }
        return;
      }
      case 'death': {
        this.hooks.avatar(e.id)?.killedFrom(e.by && e.by !== e.id ? this.posOf(e.by) as THREE.Vector3 : v1.set(e.x, e.y, e.z - 1));
        if (this.net.botRoles.has(e.id)) audio.bark('dying', { x: e.x, y: e.y + 1.4, z: e.z }, e.id); // polish5
        this.timers.push({ t: this.now + 0.55, f: () => audio.play('sfx_body_fall', { pos: { x: e.x, y: e.y, z: e.z }, vol: 0.9, ref: 3 }) });
        return;
      }
      case 'proj': {
        const w = weaponOf(e.w);
        const av = e.id === myId ? null : this.hooks.avatar(e.id);
        if (e.id !== myId && w) { audio.shot(w.sfxShot as AssetKey, { x: e.o[0], y: e.o[1], z: e.o[2] }, false); if (av?.muzzleWorld(v1)) this.fx.muzzle(v1, v3.set(e.v[0], e.v[1], e.v[2]).normalize(), 0.8); }
        this.bolts.set(e.pid, this.fx.bolt(e.o, e.v, w?.projGravity ?? 0));
        return;
      }
      case 'projEnd': {
        const i = this.bolts.get(e.pid); this.bolts.delete(e.pid);
        if (i !== undefined) this.fx.endBolt(i, e.k === 'none' || e.k === 'water' || e.k === 'player' ? undefined : e.h);
        const at = v2.set(e.h[0], e.h[1], e.h[2]);
        this.fx.impact(at, new THREE.Vector3(e.n[0], e.n[1], e.n[2]), e.s, e.k);
        if (e.k !== 'none') audio.play(e.k === 'boat' ? 'sfx_wood_break' : IMPACT_SFX[e.s] ?? 'sfx_impact_sand', { pos: at, vol: 0.9, ref: 4 });
        return;
      }
      case 'reveal': {
        // Escalating "slot machine" sound with rarity.
        const r = Math.max(0, RARITIES.indexOf(e.rarity as Rarity));
        audio.play(r >= 2 ? 'sfx_ui_confirm' : 'sfx_ui_click', { vol: 0.5 + r * 0.12, rate: 0.9 + r * 0.12 });
        if (r >= 3) audio.play('sfx_pickup', { vol: 0.5, rate: 1.4 });
        return;
      }
      case 'pickup': audio.play('sfx_pickup', { vol: 0.6 }); return;
      case 'reload': return;
      case 'shout': this.hooks.shout?.(e); return; // [bots]
    }
  }
  private lastShotKey = ''; private frame = 0;
  tickFrame(): void { this.frame++; }

  private posOf(id: number): { x: number; y: number; z: number } {
    const av = this.hooks.avatar(id); return av ? av.object3d.position : this.hooks.myPos;
  }

  /** A bullet passing within ~2.5 m of our head cracks (and shakes a little). */
  private nearMiss(a: THREE.Vector3, b: THREE.Vector3, hitMe: boolean): void {
    if (hitMe) return;
    const head = v3.copy(this.hooks.myPos); head.y += 1.6;
    const ab = new THREE.Vector3().subVectors(b, a); const L = ab.length(); if (L < 1) return;
    const t = Math.max(0, Math.min(1, new THREE.Vector3().subVectors(head, a).dot(ab) / (L * L)));
    const d = head.distanceTo(new THREE.Vector3().copy(a).addScaledVector(ab, t));
    if (d < 2.5 && a.distanceTo(head) > 4) { audio.crack(1 - d / 3); this.rig.addShake(0.12); }
  }

  // ───────────────────────── camera colliders ─────────────────────────
  private boatCollider(): CameraCollider {
    return {
      raycast: (ox, oy, oz, dx, dy, dz, maxD, target) => {
        let best: number | null = null;
        const me = this.net.predictor?.me;
        for (const b of this.hooks.boats()) {
          if (target.kind === 'boat' && me && b.id === me.boat) continue; // chase cam sits behind its own boat
          const h = rayBoat(b, ox, oy, oz, dx, dy, dz, maxD);
          if (h && (best === null || h.t < best)) best = h.t;
        }
        return best;
      },
      // play7: outboards on the transom of small motor boats (above the hull box rayBoat tests) keep out of the frame.
      clearance: (x, y, z, target) => {
        let m = Infinity; const me = this.net.predictor?.me;
        for (const b of this.hooks.boats()) {
          const def = BOATS[b.type]; if (!def.motor || def.length > 8.5) continue;
          if (target.kind === 'boat' && me && b.id === me.boat) continue;
          const dx = x - b.x, dz = z - b.z; if (dx * dx + dz * dz > 100) continue;
          const c = Math.cos(b.yaw), sn = Math.sin(b.yaw);
          const lx = dx * c - dz * sn, lz = dx * sn + dz * c, ly = y - b.y;
          const mz = -def.length / 2 - 0.15, my = def.freeboard + 0.4;
          m = Math.min(m, Math.hypot(lx, (ly - my) * 1.2, lz - mz) - 0.7);
        }
        return m;
      },
    };
  }
  /**
   * play7: tree trunks / boulders (scatter cylinders) for the camera: a hard ray test along the boom and a soft
   * keep-out so a palm beside the camera doesn't fill a quarter of the screen.
   */
  private trunkCollider(): CameraCollider {
    const near: Collider[] = [];
    const TRUNK = new Set(['palm', 'jungle_tree', 'mangrove', 'boulder']);
    return {
      raycast: (ox, oy, oz, dx, dy, dz, maxD) => {
        collidersNear(ox + dx * maxD * 0.5, oz + dz * maxD * 0.5, maxD * 0.5 + 1, near);
        let best: number | null = null;
        for (const c of near) {
          if (!TRUNK.has(c.kind)) continue;
          const fx = ox - c.x, fz = oz - c.z; const A = dx * dx + dz * dz; if (A < 1e-9) continue;
          const B = 2 * (fx * dx + fz * dz), C = fx * fx + fz * fz - (c.r + 0.1) * (c.r + 0.1);
          const disc = B * B - 4 * A * C; if (disc < 0) continue;
          const t = (-B - Math.sqrt(disc)) / (2 * A); if (t < 0 || t > maxD) continue;
          const y = oy + dy * t; if (y < c.y0 || y > c.y1) continue;
          if (best === null || t < best) best = t;
        }
        return best;
      },
      clearance: (x, y, z) => {
        collidersNear(x, z, 2, near);
        let m = Infinity;
        for (const c of near) {
          if (!TRUNK.has(c.kind) || y < c.y0 - 0.5 || y > c.y1 + 0.5) continue;
          m = Math.min(m, Math.hypot(x - c.x, z - c.z) - c.r);
        }
        return m;
      },
    };
  }
  private staticCollider(): CameraCollider {
    return {
      raycast: (ox, oy, oz, dx, dy, dz, maxD) => {
        let best: number | null = null;
        for (const s of staticBlockers()) { const h = s.raycast(ox, oy, oz, dx, dy, dz, maxD); if (h && (best === null || h.t < best)) best = h.t; }
        return best;
      },
    };
  }

  // ───────────────────────── HUD ─────────────────────────
  prompt(simLabel: string | null): { text: string | null; key: string } {
    const u = this.useTarget;
    if (u) {
      if (u.kind === 'unload') return { text: 'Hold · Unload to stash', key: 'E' };
      return { text: u.label, key: 'E' };
    }
    if (this.prog.target) return { text: this.prog.target.label, key: 'E' }; // prog3
    { const ev = this.eventsTarget?.(); if (ev) return { text: ev.label, key: 'E' }; } // events6
    return { text: simLabel, key: 'E' };
  }

  hudState(me: PlayerState): { hotbar: HudHotbarSlot[]; slot: number; weapon: HudWeapon | null; spreadPx: number; action: { label: string; p: number } | null; dead: number | null; carried: number } {
    const res = me.res;
    const meds = (res.bandage ?? 0) + (res.medkit ?? 0);
    const hotbar: HudHotbarSlot[] = [0, 1, 2].map((i) => {
      const id = me.eq[i]; const w = weaponOf(id);
      return { key: String(i + 1), label: id ? itemDef(id)?.name ?? id : ['Primary', 'Sidearm', 'Melee'][i], count: w && w.mag > 0 ? `${me.mags[i]}` : '', empty: !id };
    });
    hotbar.push({ key: '4', label: 'Meds', count: meds ? `${res.bandage ?? 0}·${res.medkit ?? 0}` : '', empty: meds === 0 });
    const w = activeWeapon(me);
    const weapon: HudWeapon | null = w && me.slot < 3 ? { name: itemDef(me.eq[me.slot])?.name ?? '', mag: me.mags[me.slot], magMax: w.mag, reserve: w.ammo ? res[w.ammo] ?? 0 : 0, melee: w.cls === 'melee' } : null;
    // Crosshair bloom → pixels.
    let spreadPx = 8;
    if (w && w.cls !== 'melee') {
      const fovR = (this.camera.fov * Math.PI) / 180;
      spreadPx = 4 + (Math.tan(currentSpread(me, w)) / Math.tan(fovR / 2)) * (innerHeight / 2);
    }
    let action: { label: string; p: number } | null = null;
    if (me.rel > 0 && w) action = { label: 'Reloading', p: 1 - me.rel / Math.round(w.reload * 60) };
    else if (me.use > 0 && ITEMS[me.useId]?.heal) action = { label: `Using ${ITEMS[me.useId].name}`, p: 1 - me.use / Math.round(ITEMS[me.useId].heal!.time * 60) };
    else if (this.net.action?.kind === 'unload') action = { label: this.eventsTarget?.()?.kind === 'buoy' ? 'Banking at the extraction buoy' : 'Unloading to stash', p: this.net.action.p }; // events6: buoy label
    else if (this.net.action?.kind === 'search' && this.net.action.what === 'drop') action = { label: "Prying open the smugglers' drop", p: this.net.action.p }; // events6
    else if (this.net.inv?.ext?.searching && this.inv.isOpen === false) action = { label: 'Searching', p: 0.5 };
    const dead = this.net.deadFor > 0 ? this.net.deadFor : me.hp <= 0 ? 6 : this.net.deathCountdown;
    return { hotbar, slot: me.slot, weapon, spreadPx, action, dead, carried: this.net.inv?.carriedValue ?? 0 };
  }

  /** Whether the local player can shoot right now (crosshair visible). */
  canShoot(me: PlayerState): boolean { return canUseHands(me) && me.slot < 3 && !!activeWeapon(me); }

  dispose(): void {
    this.fx.dispose(); this.loot.dispose(); this.highlight.dispose(); this.inv.close(); this.inv.root.remove(); this.prog.dispose();
    this.input.onUiKey = null; this.input.uiOpen = false;
  }
}

