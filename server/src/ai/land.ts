/**
 * OWNER: bots worker (round 3). Land pirate behaviour: a small state machine on top of PirateBase.
 *
 *   idle / patrol ──(sound)──▶ investigate ──(sight)──▶ combat ──(lost)──▶ search ──▶ return ──▶ idle / patrol
 *                                   ▲                    │ ▲
 *                                   └────(sight)─────────┘ └─ retreat (heal behind cover) ◀─ low hp
 *
 * Combat by role: deckhands rush (machete) or close to pistol range and sidestep; gunners and captains fight from
 * precomputed cover (hide → peek → burst → hide, reload behind cover); marksmen hold their perch and settle the
 * scope before each shot; the captain sends one mate wide to flank. Everything moves on the garrison NavGrid
 * (never into the sea, ladders included) with stuck detection and repathing.
 */
import { BTN, SIM_HZ, type InputCmd, type PlayerState } from '../../../shared/sim/types';
import { LADDERS, type BotRole } from '../../../shared/pois';
import { sampleHeight } from '../../../shared/world';
import { structureGround } from '../../../shared/sim/staticWorld';
import { wrapAngle, type Vec3 } from '../../../shared/sim/math';
import { losClear } from '../../../shared/ai/los';
import { NAV_SEA, terrainSlope, type CoverPoint, type NavGrid, type NavPoint } from '../../../shared/ai/nav';
import { PirateBase, type Host } from './pirate';

export type LandState = 'idle' | 'patrol' | 'investigate' | 'combat' | 'search' | 'return' | 'retreat';

/** Squad context a land pirate belongs to. */
export interface Squad {
  readonly nav: NavGrid;
  readonly tier: number;
  readonly members: LandPirate[];
  /** Tell mates about a contact (they investigate / acquire it). */
  alert(from: LandPirate, target: number, at: Vec3): void;
  /** Cover points other members are using. */
  coverTaken(c: CoverPoint, by: LandPirate): boolean;
}

const E: Vec3 = [0, 0, 0];
const THINK = 6; // ticks between decisions (10 Hz)

export class LandPirate extends PirateBase {
  state: LandState = 'idle';
  stateTick = 0;
  // movement
  private path: NavPoint[] | null = null; private pathI = 0;
  private goal: Vec3 | null = null; private goalTick = 0;
  private moveSpeed = 0.55; private sprint = false; private crouch = false;
  private stuckRef: Vec3 = [0, 0, 0]; private stuckTick = 0; private stuck = 0;
  private interactPulse = false; private jumpPulse = false; private climbTicks = 0;
  // patrol / idle
  patrolI = 0; private waitUntil = 0; private nextLook = 0;
  // combat
  cover: CoverPoint | null = null;
  private coverPhase: 'goto' | 'hide' | 'peek' = 'goto'; private phaseUntil = 0; private peekAt: Vec3 | null = null;
  private flankGoal: Vec3 | null = null; private flankUntil = 0;
  private strafeUntil = 0;
  private searchLeft = 0;
  private healedTick = -1e9; private healing = false;
  private prevBtn = 0;
  suppressing = false;
  /** Times this bot got hopelessly stuck (tests). */
  stuckEvents = 0;

  constructor(pid: number, role: BotRole, host: Host, readonly squad: Squad,
    readonly home: Vec3, readonly homeFace: number, readonly patrol: Vec3[] | null, readonly leader: LandPirate | null) {
    super(pid, role, host);
    this.aimYaw = this.lookYaw = homeFace;
    this.state = patrol && patrol.length > 1 ? 'patrol' : 'idle';
  }

  private setState(s: LandState): void {
    if (s === this.state) return;
    this.state = s; this.stateTick = this.tick;
    this.path = null; this.goal = null; this.cover = null; this.coverPhase = 'goto'; this.peekAt = null; this.healing = false;
    this.waitUntil = 0;
  }

  // ───────────────────────── per tick ─────────────────────────
  command(p: PlayerState): Omit<InputCmd, 'seq'> | null {
    this.sync(p);
    const dt = 1 / SIM_HZ;
    if (p.hp <= 0) return { mx: 0, mz: 0, yaw: p.yaw, pitch: p.pitch, btn: 0 };
    if ((this.tick + this.thinkPhase) % THINK === 0) this.think(THINK / SIM_HZ);
    const mv = this.steer();
    this.updateAim(dt);
    let btn = this.triggerButtons(this.prevBtn);
    if (mv.sprint && !(btn & (BTN.AIM | BTN.FIRE))) btn |= BTN.SPRINT;
    if (this.crouch && !mv.moving) btn |= BTN.CROUCH;
    if (this.interactPulse) { if (!(this.prevBtn & BTN.INTERACT)) btn |= BTN.INTERACT; this.interactPulse = false; }
    if (this.jumpPulse) { btn |= BTN.JUMP; this.jumpPulse = false; }
    if (this.healing) { btn &= ~(BTN.FIRE | BTN.AIM); if (p.use <= 0 && !(this.prevBtn & BTN.FIRE) && p.slot === 3) btn |= BTN.FIRE; }
    const yaw = this.aimYaw - this.platformYaw();
    // Movement input relative to the look yaw.
    const fx = Math.sin(this.aimYaw), fz = Math.cos(this.aimYaw);
    const mz = (mv.dx * fx + mv.dz * fz) * mv.speed, mx = (mv.dx * -fz + mv.dz * fx) * mv.speed;
    this.prevBtn = btn;
    return { mx: p.mode === 'climb' ? 0 : mx, mz: p.mode === 'climb' ? mv.climb : mz, yaw, pitch: this.aimPitch, btn, slot: this.healing ? 3 : this.slot };
  }

  // ───────────────────────── decisions (10 Hz) ─────────────────────────
  /** Patrol points snapped onto the grid and checked reachable from home (first think). */
  private routeReady = false;
  private prepareRoute(): void {
    this.routeReady = true;
    const nav = this.squad.nav; const w0 = nav.work;
    if (this.patrol) {
      const ok: Vec3[] = [];
      for (const q of this.patrol) {
        const n = nav.nearest(q[0], q[1], q[2], 4, 4); if (n < 0) continue;
        const v: Vec3 = [nav.nodeX(n), nav.nodeY(n), nav.nodeZ(n)];
        if (nav.findPath(this.home[0], this.home[1], this.home[2], v[0], v[1], v[2])) ok.push(v);
      }
      this.patrol.splice(0, this.patrol.length, ...ok);
      if (ok.length < 2 && this.state === 'patrol' && !this.leader) this.state = 'idle';
    }
    this.host.pathSpent(nav.work - w0);
  }
  /** Bot has a path it is trying to follow (tests). */
  get wantsToMove(): boolean { return !!this.goal && !!this.path && this.pathI < this.path.length; }

  private think(dt: number): void {
    if (!this.routeReady) { if (!this.host.pathSlot()) return; this.prepareRoute(); }
    this.perceive(dt);
    const h = this.target ? this.host.human(this.target) : undefined;
    const now = this.tick;
    if (this.target && !h) { this.target = 0; this.targetVisible = false; }
    // Escalate on contact.
    if (h && this.state !== 'combat' && this.state !== 'retreat' && (this.targetVisible || (this.aware.get(h.pid) ?? 0) >= 1)) {
      this.setState('combat');
      this.say('spot', 6);
      this.squad.alert(this, h.pid, this.lastSeen ?? [h.x, h.y, h.z]);
    }
    if (!this.target && this.heardAt && now - this.heardTick < SIM_HZ * 2 && (this.state === 'idle' || this.state === 'patrol' || this.state === 'return')) {
      this.setState('investigate'); this.say('hear', 8);
    }
    this.wantAim = false; this.fireAllowed = false; this.crouch = false; this.suppressing = false; this.sprint = false;
    switch (this.state) {
      case 'idle': this.doIdle(); break;
      case 'patrol': this.doPatrol(); break;
      case 'investigate': this.doInvestigate(); break;
      case 'combat': this.doCombat(); break;
      case 'search': this.doSearch(); break;
      case 'return': this.doReturn(); break;
      case 'retreat': this.doRetreat(); break;
    }
    this.checkStuck();
    // Path upkeep: (re)plan when the goal changed or the path ran out.
    if (this.goal && (!this.path || now - this.goalTick > SIM_HZ * 3) && this.host.pathSlot()) this.plan();
  }

  private doIdle(): void {
    this.moveSpeed = 0.5;
    if (Math.hypot(this.home[0] - this.pos[0], this.home[2] - this.pos[2]) > 1.5) this.moveTo(this.home);
    else { this.stop(); this.lookAround(this.homeFace, 1.1); }
    this.alerted = this.alerted && this.tick - this.stateTick < SIM_HZ * 30;
  }

  private doPatrol(): void {
    this.moveSpeed = this.role === 'captain' ? 0.45 : 0.55;
    if (this.leader && this.leader.alive && this.leader.state === 'patrol') {
      // Walk beside the leader (pairs).
      const lf = this.leader.aimYaw; const ox = -Math.cos(lf) * 1.8, oz = Math.sin(lf) * 1.8;
      const g: Vec3 = [this.leader.pos[0] + ox, this.leader.pos[1], this.leader.pos[2] + oz];
      if (Math.hypot(g[0] - this.pos[0], g[2] - this.pos[2]) > 2.2) { this.moveTo(g, 1.5); this.moveSpeed = 0.7; } else { this.stop(); this.lookAround(this.leader.aimYaw, 0.8); }
      return;
    }
    const route = this.patrol!;
    if (route.length < 2) { this.setState('idle'); return; }
    if (this.waitUntil) {
      if (this.tick < this.waitUntil) { this.lookAround(this.lookYaw, 1.4); return; }
      this.waitUntil = 0; this.patrolI = (this.patrolI + 1) % route.length;
    }
    const wp = route[this.patrolI];
    const unreachable = this.failGoal && this.tick < this.failUntil && Math.hypot(this.failGoal[0] - wp[0], this.failGoal[2] - wp[2]) < 2;
    if (Math.hypot(wp[0] - this.pos[0], wp[2] - this.pos[2]) < 1.2 || unreachable) {
      this.stop(); this.waitUntil = this.tick + Math.round((2 + this.host.rng() * 3.5) * SIM_HZ);
      return;
    }
    this.moveTo(wp);
    this.faceMove();
  }

  private doInvestigate(): void {
    this.moveSpeed = 0.6; this.wantAim = true;
    const at = this.heardAt;
    if (!at || this.tick - this.stateTick > SIM_HZ * 20) { this.setState('return'); return; }
    const dHome = Math.hypot(at[0] - this.home[0], at[2] - this.home[2]);
    // Look toward the noise; walk toward it only within the leash (marksmen just turn and watch).
    this.lookYaw = Math.atan2(at[0] - this.pos[0], at[2] - this.pos[2]); this.lookPitch = 0;
    if (this.role === 'marksman' || dHome > this.cfg.leash) { this.stop(); return; }
    if (Math.hypot(at[0] - this.pos[0], at[2] - this.pos[2]) < 6) { this.setState('search'); this.searchLeft = 2; return; }
    this.moveTo(at, 4);
  }

  private doSearch(): void {
    this.moveSpeed = 0.6; this.wantAim = true;
    if (this.tick - this.stateTick > SIM_HZ * 25) { this.say('giveup', 10); this.setState('return'); return; }
    if (!this.goal || (this.path && this.pathI >= this.path.length)) {
      if (this.waitUntil === 0) { this.stop(); this.waitUntil = this.tick + Math.round((3 + this.host.rng() * 3) * SIM_HZ); }
      if (this.tick < this.waitUntil) { this.lookAround(this.lookYaw, 2.4); return; }
      this.waitUntil = 0;
      if (this.searchLeft-- <= 0 || this.role === 'marksman') { this.say('giveup', 10); this.setState('return'); return; }
      const c = this.lastSeen ?? this.pos;
      const n = this.squad.nav.randomNear(c[0], c[1], c[2], 10, () => this.host.rng());
      if (n >= 0) this.moveTo([this.squad.nav.nodeX(n), this.squad.nav.nodeY(n), this.squad.nav.nodeZ(n)]);
    }
    this.faceMove();
  }

  private doReturn(): void {
    this.moveSpeed = 0.55;
    const back = this.patrol && this.patrol.length > 1 ? this.patrol[this.patrolI % this.patrol.length] : this.home;
    const unreachable = this.failGoal && this.tick < this.failUntil && Math.hypot(this.failGoal[0] - back[0], this.failGoal[2] - back[2]) < 2;
    if (unreachable && this.patrol && this.patrol.length > 1) { this.patrolI = (this.patrolI + 1) % this.patrol.length; if (this.patrolI !== 0) return; }
    if (Math.hypot(back[0] - this.pos[0], back[2] - this.pos[2]) < 1.5 || unreachable || this.tick - this.stateTick > SIM_HZ * 60) {
      // Cut off from home (rare: chased onto another floor with no way back): this spot is home now.
      if (unreachable) { this.home[0] = this.pos[0]; this.home[1] = this.pos[1]; this.home[2] = this.pos[2]; if (this.patrol) this.patrol.length = 0; }
      this.target = 0; this.lastSeen = null; this.heardAt = null;
      this.setState(this.patrol && this.patrol.length > 1 ? 'patrol' : 'idle');
      return;
    }
    this.moveTo(back); this.faceMove();
  }

  private doRetreat(): void {
    const h = this.target ? this.host.human(this.target) : undefined;
    const p = this.p;
    if (this.healing) {
      this.stop(); this.crouch = true;
      if (p.use <= 0 && this.tick - this.stateTick > SIM_HZ * 1.5 && (p.res.bandage ?? 0) + (p.res.medkit ?? 0) === 0) this.healing = false;
      if (p.use <= 0 && (p.hp >= 70 || (p.res.bandage ?? 0) + (p.res.medkit ?? 0) === 0) && this.tick - this.stateTick > SIM_HZ) { this.healing = false; this.healedTick = this.tick; this.setState('combat'); }
      if (this.tick - this.stateTick > SIM_HZ * 14) { this.healing = false; this.healedTick = this.tick; this.setState('combat'); }
      return;
    }
    if (!this.goal) {
      // Back off to cover hidden from the threat (or just away from it), then patch up.
      const c = h ? this.pickCover(h.x, h.y, h.z, 0, 18) : null;
      if (c) { this.cover = c; this.moveTo([c.x, c.y, c.z], 0.4); }
      else {
        const ax = h ? this.pos[0] - h.x : 1, az = h ? this.pos[2] - h.z : 0; const al = Math.hypot(ax, az) || 1;
        const n = this.squad.nav.nearest(this.pos[0] + (ax / al) * 10, this.pos[1], this.pos[2] + (az / al) * 10, 4, 3);
        if (n >= 0) this.moveTo([this.squad.nav.nodeX(n), this.squad.nav.nodeY(n), this.squad.nav.nodeZ(n)], 0.6);
        else this.healing = true;
      }
      this.sprint = true; this.moveSpeed = 1;
    }
    if (this.arrived() || this.tick - this.stateTick > SIM_HZ * 6) { this.healing = true; this.stop(); this.stateTick = this.tick; }
    else { this.sprint = true; this.moveSpeed = 1; this.faceMove(); }
  }

  // ───────────────────────── combat ─────────────────────────
  private doCombat(): void {
    const h = this.target ? this.host.human(this.target) : undefined;
    if (!h) { if (this.lastSeen) { this.setState('search'); this.searchLeft = 1; } else this.setState('return'); return; }
    const lost = (this.tick - this.lastSeenTick) / SIM_HZ;
    const dist = Math.hypot(h.x - this.pos[0], h.z - this.pos[2]);
    const homeD = Math.hypot(this.pos[0] - this.home[0], this.pos[2] - this.home[2]);
    if (lost > 22) { this.say('lost', 8); this.setState('search'); this.searchLeft = 2; return; }
    if (!this.targetVisible && homeD > this.cfg.leash + 10) { this.say('giveup', 10); this.setState('return'); return; }
    const p = this.p;
    const meds = (p.res.bandage ?? 0) + (p.res.medkit ?? 0);
    if (p.hp < this.cfg.retreatHp && meds > 0 && this.tick - this.healedTick > SIM_HZ * 20 && this.role !== 'marksman') {
      this.say('hurt', 5); this.setState('retreat'); return;
    }
    this.slot = this.chooseSlot(dist);
    this.wantAim = this.targetVisible && dist < this.cfg.engage + 10;
    this.fireAllowed = true;
    if (!this.targetVisible) {
      this.lookYaw = this.lastSeen ? Math.atan2(this.lastSeen[0] - this.pos[0], this.lastSeen[2] - this.pos[2]) : this.lookYaw;
      // Suppress: keep pressure on the corner they ducked behind for a moment.
      if ((this.role === 'gunner' || this.role === 'captain') && lost < 1.2) this.suppressing = true;
    }
    if (this.flankGoal && this.tick < this.flankUntil) {
      this.sprint = !this.targetVisible || dist > 25; this.moveSpeed = 1;
      this.moveTo(this.flankGoal, 2);
      if (this.arrived()) this.flankGoal = null;
      if (!this.targetVisible) this.faceMove();
      return;
    }
    this.flankGoal = null;
    switch (this.role) {
      case 'deckhand': return this.fightRush(h.x, h.y, h.z, dist, lost);
      case 'marksman': return this.fightPerch(dist, lost);
      default: return this.fightCover(h.x, h.y, h.z, dist, lost);
    }
  }

  private fightRush(tx: number, ty: number, tz: number, dist: number, lost: number): void {
    const w = this.weapon();
    const melee = !w || w.cls === 'melee';
    if (!this.targetVisible) {
      if (lost > 10) { this.setState('search'); this.searchLeft = 2; return; }
      if (this.lastSeen) { this.moveTo(this.lastSeen, 1.5); this.moveSpeed = 0.9; this.faceMove(); }
      return;
    }
    if (melee || dist > this.cfg.prefer + 5) {
      this.moveSpeed = 1; this.sprint = melee || dist > 25; if (melee) { this.say('charge', 8); this.wantAim = false; }
      this.moveTo([tx, ty, tz], melee ? 1.2 : this.cfg.prefer);
      if (melee) this.lookYaw = Math.atan2(tx - this.pos[0], tz - this.pos[2]);
      return;
    }
    // In range: sidestep around while shooting.
    this.moveSpeed = 0.75;
    if (this.needsToShow()) { this.stepIntoView(tx, ty, tz); return; } // play7
    if (this.tick >= this.strafeUntil || this.arrived()) {
      const ax = tx - this.pos[0], az = tz - this.pos[2]; const al = Math.hypot(ax, az) || 1;
      const s = this.host.rng() < 0.5 ? -1 : 1; const r = 2.5 + this.host.rng() * 2.5;
      const n = this.squad.nav.nearest(this.pos[0] - (az / al) * r * s, this.pos[1], this.pos[2] + (ax / al) * r * s, 1.5, 1);
      if (n >= 0) this.moveTo([this.squad.nav.nodeX(n), this.squad.nav.nodeY(n), this.squad.nav.nodeZ(n)], 0.4); else this.stop();
      this.strafeUntil = this.tick + Math.round((1 + this.host.rng() * 1.2) * SIM_HZ);
    }
  }

  private fightPerch(dist: number, lost: number): void {
    // Hold the perch; only defend with the sidearm up close.
    if (Math.hypot(this.home[0] - this.pos[0], this.home[2] - this.pos[2]) > 1.5 && dist > 12) { this.moveTo(this.home, 0.6); this.moveSpeed = 0.8; this.faceMove(); return; }
    this.stop();
    this.crouch = !this.targetVisible;
    if (lost > 18) { this.say('lost', 8); this.setState('search'); this.searchLeft = 0; }
  }

  private fightCover(tx: number, ty: number, tz: number, dist: number, lost: number): void {
    const w = this.weapon();
    const shotgun = w?.cls === 'shotgun';
    // Lost sight a while: push to the last known position (gunners hold longer than the captain).
    if (!this.targetVisible && lost > (this.role === 'captain' ? 4 : 6)) {
      if (lost > 14) { this.setState('search'); this.searchLeft = 2; return; }
      if (this.lastSeen && Math.hypot(this.lastSeen[0] - this.home[0], this.lastSeen[2] - this.home[2]) < this.cfg.leash) {
        this.cover = null; this.moveTo(this.lastSeen, 3); this.moveSpeed = 0.75; this.wantAim = true; this.faceMove();
      }
      return;
    }
    // Cover still good? (hidden from where the target is now)
    if (this.cover && this.coverPhase !== 'goto' && this.targetVisible) {
      const c = this.cover;
      const hb = this.host.human(this.target)!.box;
      if (losClear(hb.hx, hb.hy, hb.hz, c.x, c.y + 0.75, c.z)) this.cover = null;
    }
    // Shotguns close the distance between cover hops; econ5: so do gunners out of their (35 m) engage range, instead
    // of chip-shooting an SMG from 70 m.
    const closeIn = shotgun ? 18 : this.role === 'gunner' ? this.cfg.engage : Infinity;
    if (dist > closeIn && this.targetVisible) {
      this.cover = null; this.moveTo([tx, ty, tz], shotgun ? 12 : this.cfg.prefer); this.moveSpeed = 0.85; this.sprint = dist > 30; return;
    }
    if (!this.cover) {
      const c = this.pickCover(tx, ty, tz, this.cfg.prefer, 16);
      if (c) { this.cover = c; this.coverPhase = 'goto'; this.moveTo([c.x, c.y, c.z], 0.35); this.say('cover', 12); }
      else {
        // No cover: hold at fighting range and sidestep like a deckhand.
        this.fightRush(tx, ty, tz, dist, lost); return;
      }
    }
    const c = this.cover!;
    const p = this.p;
    switch (this.coverPhase) {
      case 'goto':
        this.sprint = Math.hypot(c.x - this.pos[0], c.z - this.pos[2]) > 6; this.moveSpeed = 1;
        this.moveTo([c.x, c.y, c.z], 0.35);
        if (this.arrived(0.5)) { this.coverPhase = 'hide'; this.phaseUntil = this.tick + Math.round((0.6 + this.host.rng() * 0.8) * SIM_HZ); this.stop(); }
        return;
      case 'hide': {
        this.crouch = true; this.fireAllowed = false; this.showAt = null;
        this.moveTo([c.x, c.y, c.z], 0.35);
        const w2 = this.weapon(); const mag = p.mags[p.slot] ?? 0;
        if (w2?.ammo && mag < w2.mag * 0.5 && p.rel <= 0 && (p.res[w2.ammo] ?? 0) > 0) { this.reloadPulse(); this.say('reload', 10); }
        if (this.tick >= this.phaseUntil && p.rel <= 0) {
          this.coverPhase = 'peek'; this.phaseUntil = this.tick + Math.round((1.4 + this.host.rng() * 1.4) * SIM_HZ);
          this.peekAt = null;
          if (!c.low) {
            // Tall cover: lean out past the edge on whichever side can see the target.
            for (const s of [1, -1]) {
              const px = c.x + c.dz * s * 1.0, pz = c.z - c.dx * s * 1.0;
              if (losClear(px, c.y + 1.6, pz, tx, ty + 1.2, tz)) { const n = this.squad.nav.nearest(px, c.y, pz, 0.8, 0.6); if (n >= 0) { this.peekAt = [this.squad.nav.nodeX(n), this.squad.nav.nodeY(n), this.squad.nav.nodeZ(n)]; break; } }
            }
          }
        }
        return;
      }
      case 'peek':
        this.crouch = false;
        if (this.needsToShow()) { this.stepIntoView(tx, ty, tz); this.phaseUntil = Math.max(this.phaseUntil, this.tick + SIM_HZ); } // play7
        else if (this.showAt) this.moveTo(this.showAt, 0.3);
        else if (this.peekAt) this.moveTo(this.peekAt, 0.3); else this.stop();
        this.moveSpeed = 0.6;
        if (this.tick >= this.phaseUntil || (p.mags[p.slot] ?? 1) <= 0) { this.coverPhase = 'hide'; this.phaseUntil = this.tick + Math.round((0.9 + this.host.rng() * 1.3) * SIM_HZ); }
        return;
    }
  }

  /** play7: in sight of the target but hidden from them (head over a crest) for a moment: time to step out. */
  private needsToShow(): boolean { return this.targetVisible && !this.exposed && this.hiddenSince > 0 && this.tick - this.hiddenSince > SIM_HZ * 0.5; }
  private showAt: Vec3 | null = null;
  private showUntil = 0;
  /**
   * play7: move to a nearby spot where the target can see this bot's torso (toward the target first, then to the
   * sides), so fire always comes from a visible body. Falls back to closing in.
   */
  private stepIntoView(tx: number, ty: number, tz: number): void {
    if (this.showAt && this.tick < this.showUntil) { this.moveTo(this.showAt, 0.3); this.moveSpeed = 0.75; return; }
    const h = this.target ? this.host.human(this.target) : undefined; if (!h) return;
    const ax = tx - this.pos[0], az = tz - this.pos[2]; const al = Math.hypot(ax, az) || 1; const ux = ax / al, uz = az / al;
    const nav = this.squad.nav; let pick: Vec3 | null = null;
    for (const [f, sd] of [[2.5, 0], [2, 2.5], [2, -2.5], [4.5, 0], [0.5, 4], [0.5, -4], [4, 4], [4, -4], [7, 0]] as const) {
      const n = nav.nearest(this.pos[0] + ux * f - uz * sd, this.pos[1], this.pos[2] + uz * f + ux * sd, 1.6, 2.5); if (n < 0) continue;
      const nx = nav.nodeX(n), ny = nav.nodeY(n), nz = nav.nodeZ(n);
      if (Math.hypot(nx - this.home[0], nz - this.home[2]) > this.cfg.leash) continue;
      if (losClear(h.box.hx, h.box.hy, h.box.hz, nx, ny + 1.15, nz)) { pick = [nx, ny, nz]; break; }
    }
    if (!pick) { const n = nav.nearest(this.pos[0] + ux * 4, this.pos[1], this.pos[2] + uz * 4, 2, 3); if (n >= 0) pick = [nav.nodeX(n), nav.nodeY(n), nav.nodeZ(n)]; }
    this.showAt = pick; this.showUntil = this.tick + SIM_HZ * 2;
    if (pick) { this.moveTo(pick, 0.3); this.moveSpeed = 0.75; } else this.stop();
  }

  private reloadPulse(): void { /* RELOAD is pressed by triggerButtons when empty; behind cover we top up early. */ this.forceReload = true; }
  private forceReload = false;

  /** Cover point near this bot that hides a crouched body from (tx, ty, tz) and can shoot back from. */
  pickCover(tx: number, ty: number, tz: number, prefer: number, radius: number): CoverPoint | null {
    let best: CoverPoint | null = null; let bestS = -Infinity; let tested = 0;
    const cand = this.squad.nav.covers.filter((c) => Math.abs(c.x - this.pos[0]) < radius && Math.abs(c.z - this.pos[2]) < radius && Math.abs(c.y - this.pos[1]) < 4);
    cand.sort((a, b) => Math.hypot(a.x - this.pos[0], a.z - this.pos[2]) - Math.hypot(b.x - this.pos[0], b.z - this.pos[2]));
    for (const c of cand) {
      if (tested > 14) break;
      const vx = tx - c.x, vz = tz - c.z; const vd = Math.hypot(vx, vz); if (vd < 5) continue;
      if ((c.dx * vx + c.dz * vz) / vd < 0.55) continue;
      if (Math.hypot(c.x - this.home[0], c.z - this.home[2]) > this.cfg.leash) continue;
      if (this.squad.coverTaken(c, this)) continue;
      tested++;
      if (losClear(tx, ty + 1.6, tz, c.x, c.y + 0.75, c.z)) continue; // not hidden
      const canShoot = c.low ? losClear(c.x, c.y + 1.6, c.z, tx, ty + 1.2, tz) : true;
      const s = -Math.hypot(c.x - this.pos[0], c.z - this.pos[2]) - Math.abs(vd - prefer) * 0.25 + (c.low ? 2 : 0) + (canShoot ? 3 : 0);
      if (s > bestS) { bestS = s; best = c; }
    }
    return best;
  }

  /** Captain's order: go wide around the target. */
  flank(tx: number, tz: number): void {
    const ax = this.pos[0] - tx, az = this.pos[2] - tz; const d = Math.max(8, Math.min(22, Math.hypot(ax, az)));
    const base = Math.atan2(ax, az) + (this.host.rng() < 0.5 ? 1.3 : -1.3);
    const n = this.squad.nav.nearest(tx + Math.sin(base) * d, this.pos[1], tz + Math.cos(base) * d, 5, 4);
    if (n < 0) return;
    this.flankGoal = [this.squad.nav.nodeX(n), this.squad.nav.nodeY(n), this.squad.nav.nodeZ(n)];
    this.flankUntil = this.tick + SIM_HZ * 15;
    this.path = null;
  }

  // ───────────────────────── movement ─────────────────────────
  private moveTo(g: Vec3, stopWithin = 0.5): void {
    if (this.failGoal && this.tick < this.failUntil && Math.hypot(this.failGoal[0] - g[0], this.failGoal[2] - g[2]) < 2) return;
    if (this.goal && Math.hypot(this.goal[0] - g[0], this.goal[2] - g[2]) < Math.max(1, stopWithin) && Math.abs(this.goal[1] - g[1]) < 1.5) return;
    this.goal = [g[0], g[1], g[2]]; this.goalStop = stopWithin; this.path = null;
  }
  private goalStop = 0.5;
  private stop(): void { this.goal = null; this.path = null; }
  private arrived(r = 0.8): boolean {
    if (!this.goal) return true;
    return Math.hypot(this.goal[0] - this.pos[0], this.goal[2] - this.pos[2]) < Math.max(r, this.goalStop) && Math.abs(this.goal[1] - this.pos[1]) < 1.6;
  }
  private plan(): void {
    const g = this.goal!; this.goalTick = this.tick;
    const w0 = this.squad.nav.work;
    const path = this.squad.nav.findPath(this.pos[0], this.pos[1], this.pos[2], g[0], g[1], g[2]);
    this.host.pathSpent(this.squad.nav.work - w0);
    this.path = path ?? []; this.pathI = 0;
    if (!path) { this.failGoal = g; this.failUntil = this.tick + SIM_HZ * 2; this.goal = null; this.planFails++; }
  }
  /** A goal that just proved unreachable (no path: 2 s) or unwalkable (stuck give-up: 10 s), not retried before failUntil. */
  private failGoal: Vec3 | null = null; private failUntil = -1;
  /** A* failures (tests / tuning). */
  planFails = 0;
  private faceMove(): void {
    const w = this.path && this.path[this.pathI];
    if (w) this.lookYaw = Math.atan2(w.x - this.pos[0], w.z - this.pos[2]);
    this.lookPitch = 0;
  }
  private lookAround(center: number, spread: number): void {
    if (this.tick >= this.nextLook) {
      this.lookYaw = center + (this.host.rng() - 0.5) * 2 * spread;
      this.lookPitch = (this.host.rng() - 0.6) * 0.15;
      this.nextLook = this.tick + Math.round((1.8 + this.host.rng() * 2.6) * SIM_HZ);
    }
  }

  private checkStuck(): void {
    if (this.tick - this.stuckTick < SIM_HZ) return;
    const moved = Math.hypot(this.pos[0] - this.stuckRef[0], this.pos[2] - this.stuckRef[2]) + Math.abs(this.pos[1] - this.stuckRef[1]);
    const trying = !!this.path && this.pathI < this.path.length && this.p.mode !== 'climb';
    if (trying && moved < 0.25) {
      this.stuck++;
      this.path = null; // replan
      if (this.stuck === 2) this.jumpPulse = true;
      if (this.stuck >= 4) { this.stuck = 0; if (this.goal) { this.failGoal = this.goal; this.failUntil = this.tick + SIM_HZ * 10; } this.goal = null; this.stuckEvents++; }
    } else if (moved > 0.6) this.stuck = 0;
    this.stuckRef[0] = this.pos[0]; this.stuckRef[1] = this.pos[1]; this.stuckRef[2] = this.pos[2]; this.stuckTick = this.tick;
  }

  /** Movement for this tick: world direction, speed factor, ladder climb input. */
  private steer(): { dx: number; dz: number; speed: number; sprint: boolean; moving: boolean; climb: number } {
    const none = { dx: 0, dz: 0, speed: 0, sprint: false, moving: false, climb: 0 };
    const p = this.p;
    // Fell in the sea: swim back to the nearest walkable node.
    if (p.mode === 'swim') {
      const n = this.squad.nav.nearest(this.pos[0], 0, this.pos[2], 12, 6);
      if (n >= 0) { const dx = this.squad.nav.nodeX(n) - this.pos[0], dz = this.squad.nav.nodeZ(n) - this.pos[2]; const l = Math.hypot(dx, dz) || 1; return { dx: dx / l, dz: dz / l, speed: 1, sprint: false, moving: true, climb: 0 }; }
      return none;
    }
    // Slid or got shoved down a steep bank to the waterline: wade back to the nearest node on
    // this level (a pier deck above is no way out), else straight uphill.
    if (p.mode === 'ground' && !p.boat && sampleHeight(this.pos[0], this.pos[2]) < NAV_SEA - 0.05 && structureGround(this.pos[0], this.pos[2], this.pos[1] + 0.2, 0.6, 0.3) === -Infinity) {
      let bx = 0, bz = 0, bh = -Infinity;
      const n = this.squad.nav.nearest(this.pos[0], this.pos[1], this.pos[2], 8, 1.2);
      if (n >= 0) { const dx = this.squad.nav.nodeX(n) - this.pos[0], dz = this.squad.nav.nodeZ(n) - this.pos[2]; const l = Math.hypot(dx, dz) || 1; bh = Infinity; bx = dx / l; bz = dz / l; }
      if (bh < Infinity) for (let k = 0; k < 12; k++) {
        const a = k * Math.PI / 6; const h = sampleHeight(this.pos[0] + Math.sin(a) * 2.5, this.pos[2] + Math.cos(a) * 2.5);
        if (h > bh) { bh = h; bx = Math.sin(a); bz = Math.cos(a); }
      }
      this.path = null;
      return { dx: bx, dz: bz, speed: 0.8, sprint: false, moving: true, climb: 0 };
    }
    // On a ladder without a ladder step to follow (path replaced mid-climb, or stuck at the foot): finish the climb
    // in the direction of the next waypoint, let go at the bottom, and never hang there for more than 8 s.
    if (p.mode === 'climb') {
      this.climbTicks++;
      const w0 = this.path && this.pathI < this.path.length ? this.path[this.pathI] : null;
      if (this.climbTicks > SIM_HZ * 8) { if ((this.tick & 7) === 0) this.jumpPulse = true; this.path = null; return none; }
      if (!w0 || w0.ladder === undefined) {
        const up = !!w0 && w0.y > this.pos[1] + 0.5;
        if (!up && this.pos[1] - sampleHeight(this.pos[0], this.pos[2]) < 0.25 && (this.tick & 7) === 0) this.jumpPulse = true;
        return { ...none, climb: up ? 1 : -1, moving: true };
      }
    } else this.climbTicks = 0;
    const path = this.path;
    if (!path || this.pathI >= path.length) {
      if (p.mode === 'climb') return { ...none, climb: 1 };
      // Fine positioning on the goal itself (cover spots).
      if (this.goal && !this.path) return none;
      return none;
    }
    let w = path[this.pathI];
    // Ladders.
    if (w.ladder !== undefined) {
      const l = LADDERS[w.ladder]; const fx = Math.sin(l.face), fz = Math.cos(l.face);
      if (p.mode === 'climb') return { ...none, climb: w.up ? 1 : -1, moving: true };
      if (Math.abs(this.pos[1] - w.y) < 0.6 && Math.hypot(w.x - this.pos[0], w.z - this.pos[2]) < 1.2) { this.pathI++; return none; }
      if (w.up) {
        const dx = l.x - this.pos[0], dz = l.z - this.pos[2]; const d = Math.hypot(dx, dz) || 1;
        this.lookYaw = l.face; this.wantAim = false;
        return { dx: d < 0.5 ? fx : dx / d, dz: d < 0.5 ? fz : dz / d, speed: 0.6, sprint: false, moving: true, climb: 0 };
      }
      // Down: stand on the top exit, press E (climb down).
      this.lookYaw = l.face + Math.PI; this.interactPulse = (this.tick & 15) === 0;
      return none;
    }
    const dx = w.x - this.pos[0], dz = w.z - this.pos[2]; let d = Math.hypot(dx, dz);
    const last = this.pathI === path.length - 1;
    const reach = last ? Math.max(0.3, Math.min(this.goalStop, 2.5)) : 0.45;
    if (d < reach && Math.abs(w.y - this.pos[1]) < 1.3) {
      this.pathI++;
      if (this.pathI >= path.length) return none;
      w = path[this.pathI];
      if (w.ladder !== undefined) return none;
      d = Math.hypot(w.x - this.pos[0], w.z - this.pos[2]);
    }
    let ux = (w.x - this.pos[0]) / (d || 1), uz = (w.z - this.pos[2]) / (d || 1);
    // Keep a little space from mates.
    for (const o of this.squad.members) {
      if (o === this || !o.alive) continue;
      const ox = this.pos[0] - o.pos[0], oz = this.pos[2] - o.pos[2]; const od = Math.hypot(ox, oz);
      if (od < 1.1 && od > 1e-3 && Math.abs(o.pos[1] - this.pos[1]) < 1.5) { ux += (ox / od) * 0.6; uz += (oz / od) * 0.6; }
    }
    const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
    // Never step into the sea or off an edge (separation must not shove anyone off a pier): fall back to the pure
    // path direction, else stop and replan.
    if (!this.safeStep(ux, uz)) {
      ux = (w.x - this.pos[0]) / (d || 1); uz = (w.z - this.pos[2]) / (d || 1);
      if (!this.safeStep(ux, uz)) { this.path = null; return none; }
    }
    let speed = this.moveSpeed;
    if (last && d < 2) speed = Math.min(speed, 0.35 + d * 0.3);
    return { dx: ux, dz: uz, speed, sprint: this.sprint, moving: true, climb: 0 };
  }

  /** Is a step 0.7 m along (ux, uz) onto dry, level-enough floor? */
  private safeStep(ux: number, uz: number): boolean {
    if (this.p.boat !== 0) return true;
    const ax = this.pos[0] + ux * 0.7, az = this.pos[2] + uz * 0.7;
    const th = sampleHeight(ax, az);
    const floor = Math.max(th, structureGround(ax, az, this.pos[1], 0.6, 0.2));
    if (floor < this.pos[1] - 0.9) return false; // edge / drop
    if (floor <= th + 0.01 && (th < NAV_SEA || terrainSlope(ax, az) > 1.1)) return false; // sea / steep bank
    return true;
  }

  /** Extra reload press behind cover (partial mag). */
  override triggerButtons(prevBtn: number): number {
    let btn = super.triggerButtons(prevBtn);
    if (this.forceReload) { this.forceReload = false; if (!(prevBtn & BTN.RELOAD)) btn |= BTN.RELOAD; btn &= ~BTN.FIRE; }
    if (this.suppressing && this.lastSeen && this.tick >= this.reactAt && this.exposedTo(this.lastSeen[0], this.lastSeen[1] + 1.6, this.lastSeen[2])) { // play7: only from a spot they can see
      // Suppressive burst at the last known spot (big error: this is pressure, not precision).
      const w = this.weapon();
      if (w?.auto && (this.tick % 50) < 14 && !this.friendlyInLine(60)) {
        this.aimYaw = wrapAngle(Math.atan2(this.lastSeen[0] - this.pos[0], this.lastSeen[2] - this.pos[2]) + (this.host.rng() - 0.5) * 0.08);
        this.eye(E); this.aimPitch = Math.atan2(this.lastSeen[1] + 1.0 - E[1], Math.hypot(this.lastSeen[0] - this.pos[0], this.lastSeen[2] - this.pos[2]));
        btn |= BTN.FIRE | BTN.AIM;
      }
    }
    return btn;
  }
}
