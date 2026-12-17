/**
 * OWNER: gameplay worker. A running game session: networking, prediction, entity views, camera, HUD.
 * main.ts owns the renderer/environment and calls `update(dt)` every frame before rendering.
 */
import * as THREE from 'three';
import type { Environment } from '../render/environment';
import { NetClient, INTERP_DELAY } from '../net/netClient';
import type { Transport } from '../net/transport';
import { BTN } from '@shared/sim/types'; // polish5
import { Tutorial } from '../ui/tutorial'; // polish5
import type { DebugJoin } from '@shared/protocol';
import { SIM_DT, SIM_HZ, type BoatState, type PlayerState, type Pose } from '@shared/sim/types';
import { BOATS } from '@shared/boats';
import { waveHeight, gerstner } from '@shared/waves';
import { islandAt } from '@shared/world';
import { localToWorld, type Vec3 } from '@shared/sim/math';
import { findInteraction } from '@shared/sim/interact';
import { PLAYER } from '@shared/sim/player';
import { lerpBoat, lerpPlayer } from '../net/interp';
import { createAvatar, type Avatar, type SeatPose } from './characterAvatar';
import { audio, type Surface } from '../audio/audio';
import { surfaceAt } from '@shared/world';
import { createBoatView, type BoatView } from './boatView';
import { CameraRig, type CamTarget } from './cameraRig';
import { ScriptedInput, type InputSource } from './input'; // polish5: value import (tutorial off in autotests)
import type { Hud } from '../ui/hud';
import { Gameplay } from './gameplay';
import { canUseHands } from '@shared/sim/weapons';
import { weaponOf } from '@shared/items';
import { PirateFx, pirateAvatarKey, pirateLabel, stylePirate, caveLift } from './pirates'; // [bots]; play7: caveLift
import { syncBoatUpgrades } from './boatUpgrades'; // prog3: visible boat upgrades
import { boatDef } from '@shared/progression'; // prog3: upgraded hull max
import { EventsClient } from './events'; // events6: world events
import { setSquall } from '@shared/waves'; // events6
import { syncEventColliders } from '@shared/events'; // events6


export interface GameOptions {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  env: Environment;
  transport: Transport;
  name: string; token: string; debug?: DebugJoin;
  input: InputSource;
  hud: Hud;
  /** Free debug camera: the game runs but doesn't drive the camera. */
  debugCam?: boolean;
  /** Called once the first snapshot has been applied. */
  onReady?: () => void;
  /** Fresh transport to the same server (auto-reconnect). */
  reconnect?: () => Transport;
  /** Store the server-issued identity token. */
  onToken?: (token: string) => void;
}

interface RenderBoat { state: BoatState; view: BoatView; pose: Pose; }
interface RenderPlayer { avatar: Avatar; tag: HTMLDivElement | null; mode: string; boat: number; local: boolean; bot?: string; lift?: boolean; }

const tmp3: Vec3 = [0, 0, 0];
const gd: [number, number, number] = [0, 0, 0];
const v1 = new THREE.Vector3(), v2 = new THREE.Vector3();
const euler = new THREE.Euler(0, 0, 0, 'YXZ');
const qBoat = new THREE.Quaternion(), qFace = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

const seatV = new THREE.Vector3(); const seatE = new THREE.Euler(); // first15

export class Game {
  readonly net: NetClient;
  readonly rig: CameraRig;
  private boats = new Map<number, RenderBoat>();
  private players = new Map<number, RenderPlayer>();
  private root = new THREE.Group();
  private acc = 0;
  private displayT = 0;
  private haveDisplayT = false;
  private lastPlatform = 0;
  private lastPlatformYaw = 0;
  private ready = false;
  private tagLayer: HTMLDivElement;
  /** Most recent world-space render position of the local player. */
  readonly myPos = new THREE.Vector3();
  /** play7: how far underground the camera is (0..1, main.ts sets it from the world's cave factor). */
  caveLight = 0;
  myBoatPose: Pose | null = null;
  private fpsAcc = 0; private fpsN = 0; private fps = 0;
  readonly gameplay: Gameplay;
  private remoteStates = new Map<number, PlayerState>();
  /** [bots] Pirate looks, callouts, scope glints. */
  readonly pirates: PirateFx;
  private clock = 0;
  /** polish5: first-run hint cards. */
  readonly tutorial: Tutorial;
  /** events6: world events (visuals, markers, panel, radio, chart). */
  readonly events: EventsClient;

  constructor(private o: GameOptions) {
    this.net = new NetClient(o.transport, o.name, o.token, { debug: o.debug, reconnect: o.reconnect, onToken: o.onToken, timeout: o.transport.kind === 'ws' });
    this.rig = new CameraRig(o.camera);
    o.scene.add(this.root);
    this.tagLayer = document.createElement('div');
    this.tagLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
    o.hud.root.appendChild(this.tagLayer);
    this.pirates = new PirateFx(o.hud.root); o.scene.add(this.pirates.root); // [bots]
    const self = this;
    this.gameplay = new Gameplay(this.net, this.rig, o.camera, o.scene, o.hud.root.parentElement ?? o.hud.root, o.hud, o.input, {
      avatar: (id) => this.players.get(id)?.avatar ?? null,
      boats: function* () { for (const b of self.boats.values()) yield b.state; },
      remotePlayers: () => this.remoteStates.values(),
      myPos: this.myPos,
      waveT: () => this.displayT,
      shout: (e) => this.pirates.shout(e, this.net.botRoles.get(e.id), this.players.get(e.id)?.avatar.object3d.position ?? null, this.myPos, this.net.myId), // [bots]
    });
    this.events = new EventsClient(this.net, o.camera, o.scene, o.hud.root, o.hud.root.parentElement ?? o.hud.root, { myPos: this.myPos, waveT: () => this.displayT, yaw: () => this.rig.yaw }); // events6
    this.gameplay.eventsTarget = () => this.events.target; // events6
    const scripted = o.input instanceof ScriptedInput && new URLSearchParams(location.search).get('tutorial') !== '1';
    this.tutorial = new Tutorial(o.hud.root.parentElement ?? o.hud.root, !scripted); // polish5
    this.net.onFirstSnapshot = () => {
      const me = this.net.predictor?.me;
      if (me) this.rig.yaw = me.boat ? (this.net.snaps.latest?.boats.get(me.boat)?.yaw ?? 0) + me.face : me.face;
    };
  }

  /** Wave clock for rendering (ocean shader + boat heights). */
  get waveTime(): number { return this.displayT; }

  /** A UI panel (inventory) has the mouse. */
  get uiOpen(): boolean { return this.gameplay.uiOpen; }

  dispose(): void {
    this.gameplay.dispose();
    this.tutorial.dispose(); // polish5
    this.pirates.dispose(); // [bots]
    this.events.dispose(); setSquall(null); syncEventColliders([]); // events6
    this.net.close();
    for (const b of this.boats.values()) b.view.dispose();
    for (const p of this.players.values()) { p.avatar.dispose(); p.tag?.remove(); }
    this.root.removeFromParent(); this.tagLayer.remove();
  }

  update(dt: number): void {
    const { input, hud } = this.o;
    const net = this.net;
    input.tick?.(dt);
    net.update();
    this.clock += dt; this.pirates.update(dt); // [bots]
    this.gameplay.tickFrame();
    const [ldx, ldy] = input.takeLook();
    const alive = (net.predictor?.me?.hp ?? 1) > 0;
    if (!this.o.debugCam && alive) this.rig.look(ldx, ldy);

    const pred = net.predictor;
    // ---- Fixed-step input → prediction ----
    if (pred?.me) {
      this.acc += dt;
      let steps = 0;
      while (this.acc >= SIM_DT && steps < 8) {
        const me = pred.me;
        const mv = input.active ? input.move() : { mx: 0, mz: 0 };
        const btn = this.gameplay.mapButtons(input.active ? input.buttons() : 0, me);
        const platYaw = me.boat && this.myBoatPose ? this.myBoatPose.yaw : 0;
        const vt = (net.serverTime() - INTERP_DELAY) / SIM_DT;
        net.pushCmd({ mx: mv.mx, mz: mv.mz, yaw: this.rig.yaw - platYaw, pitch: this.rig.pitch, btn, slot: input.slot?.() ?? me.slot, vt });
        input.consumePulses();
        this.acc -= SIM_DT; steps++;
      }
      if (this.acc > SIM_DT * 4) this.acc = SIM_DT * 4;
      net.flush();
      pred.decay(dt);
    }
    const alpha = pred?.me ? this.acc / SIM_DT : 1;

    // ---- Clocks ----
    const serverT = net.serverTime();
    const renderT = serverT - INTERP_DELAY;
    const predT = pred?.me ? (pred.world.tick - 1 + alpha) * SIM_DT : serverT;
    if (!this.haveDisplayT && net.connected) { this.displayT = predT; this.haveDisplayT = true; }
    this.displayT += dt;
    const drift = predT - this.displayT;
    if (Math.abs(drift) > 0.5) this.displayT = predT; else this.displayT += drift * Math.min(1, dt * 3);
    const T = this.displayT;

    // ---- Boats ----
    const sample = net.snaps.sample(renderT);
    const driven = pred?.drivenBoat ?? 0;
    const seen = new Set<number>();
    for (const [id, s0] of sample.boats) {
      let s = s0;
      if (id === driven && pred) {
        const cur = pred.world.boats.get(id);
        if (cur) {
          s = pred.prevBoat && pred.prevBoat.id === id ? lerpBoat(pred.prevBoat, cur, alpha) : cur;
          const o = pred.boatOffset;
          s = { ...s, x: s.x + o.x, y: s.y + o.y, z: s.z + o.z, yaw: s.yaw + o.yaw };
        }
      } else {
        // Interpolated boats are 100 ms+ in the past; re-float them on the water we're drawing now.
        s = { ...s, y: s.y + waveHeight(s.x, s.z, T) - waveHeight(s.x, s.z, renderT) };
      }
      seen.add(id);
      let rb = this.boats.get(id);
      if (!rb || rb.view.type !== s.type) {
        rb?.view.dispose();
        const view = createBoatView(s.type); this.root.add(view.object3d);
        rb = { state: s, view, pose: s }; this.boats.set(id, rb);
      }
      rb.state = s; rb.pose = s;
      rb.view.object3d.position.set(s.x, s.y, s.z);
      rb.view.object3d.rotation.set(s.pitch, s.yaw, s.roll, 'YXZ');
      const speed = Math.hypot(s.vx, s.vz);
      rb.view.update(dt, { throttle: s.throttle, steer: s.steer, speed });
      syncBoatUpgrades(rb.view.object3d, s.type, s.up); // prog3
      this.wake(rb);
      const def = BOATS[s.type];
      localToWorld(s, 0, 0.3, -def.length * 0.45, tmp3);
      audio.boat(id, s.type, { x: tmp3[0], y: tmp3[1], z: tmp3[2] }, s.throttle, speed, def.maxSpeed, id === driven || id === pred?.me?.boat, dt);
    }
    // Driven boat may be missing from the interpolation window right after boarding — still draw it.
    if (driven && !seen.has(driven) && pred) {
      const cur = pred.world.boats.get(driven);
      const rb = this.boats.get(driven);
      if (cur && rb) { seen.add(driven); rb.state = cur; rb.pose = cur; rb.view.object3d.position.set(cur.x, cur.y, cur.z); rb.view.object3d.rotation.set(cur.pitch, cur.yaw, cur.roll, 'YXZ'); }
    }
    for (const [id, rb] of this.boats) if (!seen.has(id)) { rb.view.dispose(); this.boats.delete(id); }

    // ---- Players ----
    const seenP = new Set<number>();
    const me = pred?.me ?? null;
    if (me && pred) {
      let ls: PlayerState = pred.prevMe && pred.prevMe.boat === me.boat ? lerpPlayer(pred.prevMe, me, alpha) : me;
      const o = pred.meOffset;
      ls = { ...ls, x: ls.x + o.x, y: ls.y + o.y, z: ls.z + o.z };
      const platform = me.boat ? this.boats.get(me.boat)?.pose ?? pred.world.boats.get(me.boat) ?? null : null;
      this.myBoatPose = platform;
      this.placePlayer(me.id, ls, platform, true, dt);
      seenP.add(me.id);
      // Camera carry: rotate the view with the deck we stand on.
      if (platform && this.lastPlatform === me.boat) { let d = platform.yaw - this.lastPlatformYaw; d = Math.atan2(Math.sin(d), Math.cos(d)); this.rig.carry(d); }
      this.lastPlatform = platform ? me.boat : 0; this.lastPlatformYaw = platform?.yaw ?? 0;
    }
    this.remoteStates.clear();
    for (const [id, p] of sample.players) {
      if (id === net.myId) continue;
      this.remoteStates.set(id, p);
      const platform = p.boat ? this.boats.get(p.boat)?.pose ?? null : null;
      if (p.boat && !platform) continue;
      this.placePlayer(id, p, platform, false, dt);
      seenP.add(id);
    }
    for (const [id, rp] of this.players) if (!seenP.has(id)) { rp.avatar.dispose(); rp.tag?.remove(); this.players.delete(id); }

    // ---- Camera ----
    if (me && !this.o.debugCam) {
      let target: CamTarget;
      if (me.mode === 'seat' && this.myBoatPose) {
        const bp = this.myBoatPose; const def = BOATS[this.boats.get(me.boat)?.state.type ?? 'raft'];
        const st = this.boats.get(me.boat)?.state;
        target = { kind: 'boat', pos: v2.set(bp.x, bp.y, bp.z), length: def.length, deckY: def.deckY, speed: st ? Math.hypot(st.vx, st.vz) : 0, boatYaw: bp.yaw, driving: me.seat === 0 };
      } else {
        target = { kind: 'foot', pos: v2.copy(this.myPos), crouch: me.crouch || me.hp <= 0, swim: me.mode === 'swim', aim: me.aim && me.hp > 0, boatLen: me.boat ? BOATS[this.boats.get(me.boat)?.state.type ?? 'skiff']?.length : undefined }; // play7: boatLen
      }
      this.rig.update(dt, target, T);
    }

    // ---- HUD ----
    this.fpsAcc += dt; this.fpsN++;
    if (this.fpsAcc > 0.5) { this.fps = this.fpsN / this.fpsAcc; this.fpsAcc = 0; this.fpsN = 0; }
    if (me && pred) {
      const it = findInteraction(pred.world, me);
      { // first15: ring on the seat / helm the prompt offers
        const sb = it && (it.kind === 'seat' || it.kind === 'helm') ? this.boats.get(it.boat) : undefined;
        const sd = sb ? BOATS[sb.state.type].seats[it!.seat] : undefined;
        if (sb && sd) {
          const pz = sb.pose; seatV.set(sd.x, sd.y, sd.z).applyEuler(seatE.set(pz.pitch, pz.yaw, pz.roll, 'YXZ'));
          this.gameplay.seatAt = { x: pz.x + seatV.x, y: pz.y + seatV.y, z: pz.z + seatV.z };
        } else this.gameplay.seatAt = null;
      }
      const rb = me.boat ? this.boats.get(me.boat) : undefined;
      const isl = islandAt(this.myPos.x, this.myPos.z, 1.6);
      const gp = this.gameplay.hudState(me);
      this.events.update(dt, me); // events6
      const pr = this.gameplay.prompt(it ? it.label : null);
      const shoot = this.gameplay.canShoot(me);
      hud.update(dt, {
        yaw: this.rig.yaw, px: this.myPos.x, pz: this.myPos.z,
        hp: me.hp, hpMax: PLAYER.hp,
        prompt: this.uiOpen ? null : pr.text, promptKey: pr.key, uiOpen: this.uiOpen,
        crosshair: me.mode === 'seat' || me.hp <= 0 ? 'hidden' : !shoot ? (canUseHands(me) ? 'normal' : 'hidden') : me.aim ? 'aim' : 'normal',
        spreadPx: shoot ? gp.spreadPx : 6,
        boat: me.mode === 'seat' && rb ? { name: BOATS[rb.state.type].name, speed: Math.hypot(rb.state.vx, rb.state.vz), throttle: rb.state.throttle, hull: rb.state.hull, hullMax: boatDef(rb.state).hull } : null,
        deckHull: rb && me.mode !== 'seat' ? { hull: rb.state.hull, hullMax: boatDef(rb.state).hull } : null,
        status: this.statusInfo(),
        net: `${Math.round(this.fps)} FPS${net.transport.kind === 'ws' ? ` · ${Math.round(net.rtt * 1000)} MS` : ''} · ${net.roster.size}P`,
        home: net.home,
        zone: isl ? (isl.id === net.home ? 'Your homestead' : isl.name) : null,
        hotbar: gp.hotbar, slot: gp.slot, weapon: me.mode === 'seat' ? null : gp.weapon, action: gp.action, dead: gp.dead, carried: gp.carried,
        scope: this.rig.scoped && this.rig.aimAmount > 0.85 ? { breath: this.rig.breath, holding: this.rig.holding } : null,
        combat: me.hp > 0 && me.mode !== 'seat' && (me.aim || (this.o.input.buttons() & (BTN.AIM | BTN.FIRE)) !== 0), // polish5
        markers: this.events.markers, // events6
      });
      // polish5: first-run tutorial probes.
      this.tutorial.update(dt, { mode: me.mode, seat: me.seat, x: this.myPos.x, z: this.myPos.z, dead: me.hp <= 0,
        sprint: (input.buttons() & BTN.SPRINT) !== 0 && Math.hypot(me.vx, me.vz) > 4, boatSpeed: me.mode === 'seat' && rb ? Math.hypot(rb.state.vx, rb.state.vz) : 0,
        carried: net.inv?.carriedValue ?? 0, contracts: net.prog?.contracts ?? null });
      // ADS / tight boom: fade our own character so it never blocks the shot.
      const mine = this.players.get(me.id)?.avatar;
      // first15: also fade continuously as the camera closes in on the body (boom pulled in by a wall / beam / rock)
      const near = THREE.MathUtils.smoothstep(this.rig.boom, 0.55, 1.5);
      mine?.setOpacity(this.rig.scoped && this.rig.aimAmount > 0.6 ? 0 : Math.min(me.aim && this.rig.boom < 1.6 ? 0.55 : 1, 0.15 + 0.85 * near));
    } else {
      hud.update(dt, { yaw: this.rig.yaw, px: 0, pz: 0, hp: PLAYER.hp, hpMax: PLAYER.hp, prompt: null, crosshair: 'hidden', boat: null, status: this.statusInfo(), net: '', home: '', zone: null });
    }
    this.gameplay.update(dt);
    if (net.status === 'reconnecting') hud.setBanner('Connection lost', `Reconnecting… your sailor waits ${Math.ceil(net.reconnectLeft)} s`);
    else if (this.reconBanner) hud.setBanner(null);
    this.reconBanner = net.status === 'reconnecting';
    if (!this.ready && me) { this.ready = true; this.o.onReady?.(); }
  }

  private reconBanner = false;

  private statusInfo(): { text: string; level: 'ok' | 'warn' | 'bad' } {
    const n = this.net;
    if (n.status === 'connected') return { text: n.transport.kind === 'local' ? 'Offline · solo' : `Online · ${n.transport.label.replace(/^wss?:\/\//, '')}`, level: 'ok' };
    if (n.status === 'connecting') return { text: 'Connecting…', level: 'warn' };
    if (n.status === 'reconnecting') return { text: 'Reconnecting…', level: 'warn' };
    return { text: n.statusText || 'Disconnected', level: 'bad' };
  }

  private placePlayer(id: number, p: PlayerState, platform: Pose | null, local: boolean, dt: number): void {
    let rp = this.players.get(id);
    const bot = local ? undefined : this.net.botRoles.get(id); // [bots]
    if (rp && rp.bot !== bot) { rp.avatar.dispose(); rp.tag?.remove(); this.players.delete(id); rp = undefined; }
    if (!rp) {
      const avatar = createAvatar(id, local ? 'char_player' : bot ? pirateAvatarKey(bot) : undefined);
      this.root.add(avatar.object3d);
      let tag: HTMLDivElement | null = null;
      if (!local) {
        tag = document.createElement('div');
        tag.style.cssText = "position:absolute;transform:translate(-50%,-100%);font:600 14px 'Barlow Condensed',sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#ece6d6;text-shadow:0 1px 3px rgba(0,0,0,.8);white-space:nowrap;";
        this.tagLayer.appendChild(tag);
      }
      const nrp: RenderPlayer = { avatar, tag, mode: p.mode, boat: p.boat, local, bot };
      avatar.onFootstep = () => this.footstep(nrp);
      rp = nrp; this.players.set(id, rp);
    }
    const obj = rp.avatar.object3d;
    if (platform) {
      localToWorld(platform, p.x, p.y, p.z, tmp3);
      obj.position.set(tmp3[0], tmp3[1], tmp3[2]);
      if (p.mode === 'seat') {
        euler.set(platform.pitch, platform.yaw, platform.roll, 'YXZ'); qBoat.setFromEuler(euler);
        qFace.setFromAxisAngle(UP, p.face); obj.quaternion.copy(qBoat).multiply(qFace);
      } else obj.quaternion.setFromAxisAngle(UP, platform.yaw + p.face);
    } else {
      obj.position.set(p.x, p.y, p.z);
      obj.quaternion.setFromAxisAngle(UP, p.face);
    }
    if (local) this.myPos.copy(obj.position);
    // Water entry splash (falling or wading into swimming depth).
    if (p.mode === 'swim' && rp.mode !== 'swim' && rp.mode !== 'seat') audio.splash(obj.position, rp.mode === 'air' ? 1 : 0.5);
    rp.mode = p.mode; rp.boat = p.boat;
    let seat: SeatPose | undefined;
    if (p.mode === 'seat' && p.boat) {
      const bt = this.boats.get(p.boat)?.state.type;
      const sd = bt ? BOATS[bt].seats[p.seat] : undefined;
      if (sd) seat = sd.pose === 'sit' ? (sd.driver ? 'drive' : 'sit') : (sd.driver ? 'helm' : 'stand');
    }
    const weapon = p.slot < 3 ? p.eq?.[p.slot] ?? '' : '';
    const wst = weaponOf(weapon);
    let look = p.yaw - p.face; look = Math.atan2(Math.sin(look), Math.cos(look));
    rp.avatar.setPose({
      mode: p.mode, speed: Math.hypot(p.vx, p.vz), vy: p.vy, crouch: p.crouch, aim: p.aim, sprint: p.sprint, pitch: p.pitch, seat, look,
      weapon, eq: p.eq, dead: p.hp <= 0, act: p.rel > 0 ? 'reload' : p.use > 0 ? 'heal' : local && this.gameplay.prog.crafting ? 'reload' : null,
      reloadT: p.rel > 0 && wst ? 1 - p.rel / Math.max(1, Math.round(wst.reload * SIM_HZ)) : 0,
      y: p.boat ? obj.position.y : p.y, onBoat: !!p.boat,
    });
    rp.avatar.update(dt);
    if (!local && (this.caveLight > 0.05 || rp.lift)) { caveLift(obj, this.caveLight); rp.lift = this.caveLight > 0.05; } // play7: readable bodies underground
    if (bot) { // [bots] pirate gear + scope glint
      stylePirate(obj, bot, this.clock);
      v1.copy(obj.position); v1.y += p.crouch ? 1.15 : 1.6;
      this.pirates.glint(id, bot, p, v1, platform ? platform.yaw : 0, this.o.camera);
    }
    if (rp.tag) {
      v1.copy(obj.position); v1.y += 2.15;
      const d = v1.distanceTo(this.o.camera.position);
      v1.project(this.o.camera);
      let vis = v1.z < 1 && d < 80 && Math.abs(v1.x) < 1.1 && Math.abs(v1.y) < 1.1 && p.hp > 0;
      if (bot && vis) { v2.copy(obj.position); v2.y += 1.3; vis = this.pirates.aimedAt(this.o.camera, v2); } // [bots] pirates: only when aimed at
      rp.tag.style.display = vis ? 'block' : 'none';
      if (vis) {
        rp.tag.style.left = `${(v1.x * 0.5 + 0.5) * 100}%`; rp.tag.style.top = `${(-v1.y * 0.5 + 0.5) * 100}%`;
        rp.tag.style.opacity = String(Math.max(0.25, 1 - d / 80));
        rp.tag.textContent = bot ? pirateLabel(bot) : this.net.roster.get(id) ?? `#${id}`;
        if (bot) rp.tag.style.color = '#e0806a';
      }
    }
  }

  private footstep(rp: RenderPlayer): void {
    const pos = rp.avatar.object3d.position;
    let surface: Surface;
    if (rp.boat) surface = 'wood';
    else if (waveHeight(pos.x, pos.z, this.displayT) > pos.y + 0.08) surface = 'water';
    else { const s = surfaceAt(pos.x, pos.z); surface = s.rocky > 0.45 ? 'rock' : 'sand'; }
    audio.footstep(pos, surface, rp.local ? 0.8 : 1);
  }

  /**
   * Every frame per moving boat: the wake system stamps foam along the path travelled and draws the Kelvin arms from
   * the given point, so it is fed the bow (apex of the V); the hull covers the arms' first metres and the prop wash
   * trails out behind the engine. Width = the hull's beam.
   */
  private wake(rb: RenderBoat): void {
    const s = rb.state; const def = BOATS[s.type];
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    const fwd = s.vx * fx + s.vz * fz;
    const speed = Math.hypot(s.vx, s.vz);
    if (speed < 0.3 || s.grounded > 0.6) return;
    localToWorld(s, 0, 0, def.length * 0.42, tmp3);
    // The ocean shades wakes at each vertex's undisplaced (Lagrangian) position, so stamp at the water particle that
    // is under the bow right now: invert the horizontal Gerstner displacement (else the trail smears ±2 m sideways).
    let bx = tmp3[0], bz = tmp3[2];
    for (let i = 0; i < 3; i++) { const d = gerstner(bx, bz, this.displayT, gd); bx = tmp3[0] - d[0]; bz = tmp3[2] - d[2]; }
    const dx = fwd >= 0 ? s.vx / speed : fx, dz = fwd >= 0 ? s.vz / speed : fz;
    this.o.env.addWake(bx, bz, dx, dz, speed, def.beam * 0.75, def.length);
  }
}
