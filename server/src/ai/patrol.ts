/**
 * OWNER: bots worker (round 3). Pirate patrol boats: a skiff / runner with a helmsman and a deck gunner cruising a
 * sea lane. They notice player boats (and swimmers) within ~180 m, hail, close in, circle at 25-40 m while the
 * gunner shoots, chase for a while and give up (or flee when the hull is below 40 %). Never cannons: the gunner is
 * a normal pirate with a normal gun standing on the deck.
 *
 * Crew dead → the boat drifts, its hold (rolled loot) is open to anyone, and a player taking the helm steals it
 * (`PirateDirector.stolen`, the progression hook). Derelicts nobody touches vanish after 3 minutes; a replacement
 * patrol sails out `respawnS` later.
 */
import { BTN, SIM_HZ, type BoatState, type InputCmd, type PlayerState } from '../../../shared/sim/types';
import { BOATS, type BoatType } from '../../../shared/boats';
import { sampleHeight, BOUNDARY_RADIUS } from '../../../shared/world';
import { raycastStructures } from '../../../shared/sim/staticWorld';
import { sitInSeat } from '../../../shared/sim/interact';
import { attachToBoat } from '../../../shared/sim/player';
import { wrapAngle, clamp } from '../../../shared/sim/math';
import { rollLoot } from '../loot';
import { addTo } from '../inventory';
import { PirateBase, type Host } from './pirate';
import { ROLES } from './config';

/** Loops of open-water waypoints between islands (validated: >= 2 m deep within 20 m of the line). */
export const LANES: [number, number][][] = [
  [[540, -60], [530, 200], [480, 300], [270, 290], [290, 60], [560, -130]],
  [[-130, 300], [-140, 560], [110, 430], [220, 330], [-90, 280]],
  [[-620, -480], [-330, -580], [-100, -560], [-110, -380], [-260, -60], [-500, 180], [-260, -60], [-110, -380], [-100, -560], [-330, -580]],
  [[250, -420], [180, -640], [-80, -660], [-60, -420], [140, -330]],
];
const LANE_BOAT: BoatType[] = ['skiff', 'skiff', 'runner', 'skiff'];

/** Minimum water depth (m) the helmsman accepts ahead. */
const MIN_DEPTH = 2.2;
const ORBIT_R = 32;
const NOTICE_R = 180;

type PState = 'cruise' | 'engage' | 'flee' | 'derelict' | 'stolen' | 'gone';

interface Director extends Host {
  readonly opts: { respawnS: number };
  /** events6: a zone to keep out of (squall). */
  readonly hazard: ((x: number, z: number) => boolean) | null;
  readonly stolen: Map<number, { pid: number; type: string }>;
  registerBot(b: PirateBase): void;
}

/** The helmsman: no gun in hand while steering, but shouts and dies like anyone. */
class Helm extends PirateBase {
  steer = 0; throttle = 0;
  constructor(pid: number, host: Host) { super(pid, 'deckhand', host); }
  command(p: PlayerState): Omit<InputCmd, 'seq'> | null {
    this.sync(p);
    if (p.hp <= 0 || p.mode !== 'seat') return { mx: 0, mz: 0, yaw: p.yaw, pitch: 0, btn: 0 };
    let t = this.throttle; const s = clamp(this.steer, -1, 1);
    // Keep the (mx, mz) vector inside the unit circle without losing the steering.
    const room = Math.sqrt(Math.max(0, 1 - s * s));
    if (Math.abs(t) > room) t = Math.sign(t) * room;
    return { mx: s, mz: t, yaw: 0, pitch: 0, btn: 0 };
  }
}

/** Deck gunner: wide lookout, extra error from the moving platform. */
class BoatGunner extends PirateBase {
  private prevBtn = 0;
  engaged = false;
  constructor(pid: number, host: Host, readonly boat: () => BoatState | undefined) {
    super(pid, 'gunner', host);
    this.cfg = { ...ROLES.gunner, name: 'Pirate Gunner', sight: NOTICE_R, cone: Math.PI, coneAlert: Math.PI, engage: 110, aimErr: 1.2, missFirst: 3, react: [0.6, 1.0] };
  }
  command(p: PlayerState): Omit<InputCmd, 'seq'> | null {
    this.sync(p);
    if (p.hp <= 0) return { mx: 0, mz: 0, yaw: p.yaw, pitch: p.pitch, btn: 0 };
    if ((this.tick + this.thinkPhase) % 6 === 0) {
      this.perceive(0.1);
      const h = this.target ? this.host.human(this.target) : undefined;
      // Land targets: only fight back when they are close to the water's edge.
      if (h && !h.boat && h.p.mode !== 'swim' && Math.hypot(h.x - this.pos[0], h.z - this.pos[2]) > 80) { this.target = 0; this.targetVisible = false; }
      if (h) this.slot = this.chooseSlot(Math.hypot(h.x - this.pos[0], h.z - this.pos[2]));
    }
    const b = this.boat();
    if (!this.target) { this.lookYaw = (b?.yaw ?? 0) + Math.sin(this.tick / 200 + this.pid) * 1.6; this.lookPitch = 0; }
    this.wantAim = !!this.target && this.targetVisible;
    this.fireAllowed = this.engaged;
    this.updateAim(1 / SIM_HZ, b ? Math.hypot(b.vx, b.vz) : 0);
    let btn = this.triggerButtons(this.prevBtn);
    this.prevBtn = btn;
    // polish5: sits low on the deck while cruising, stands up (visibly) once he has a target.
    if (!this.target && p.mode !== 'seat') btn |= BTN.CROUCH;
    return { mx: 0, mz: 0, yaw: this.aimYaw - this.platformYaw(), pitch: this.aimPitch, btn, slot: this.slot };
  }
}

export class PatrolBoat {
  state: PState = 'cruise';
  readonly boatId: number;
  readonly helm: Helm;
  readonly gunner: BoatGunner;
  private laneI = 0;
  private stateTick = 0;
  private target = 0;
  private orbitDir = 1;
  private cooldown = new Map<number, number>();
  private nobodyNear = 0;
  private respawnAt = 0;
  private reverseUntil = 0;
  /** Diagnostics for tests. */
  maxRoll = 0; groundedTicks = 0; engagements = 0;

  constructor(readonly dir: Director, readonly lane: number, debug?: { pid: number; dist: number }) {
    const srv = dir.server;
    const L = LANES[lane];
    let x = L[0][0], z = L[0][1]; let yaw = Math.atan2(L[1][0] - x, L[1][1] - z);
    if (debug) {
      const p = srv.world.players.get(debug.pid)!; const b = p.boat ? srv.world.boats.get(p.boat) : undefined;
      const px = b ? b.x : p.x, pz = b ? b.z : p.z; const by = (b ? b.yaw : p.yaw) + 0.7;
      // First deep, open spot around the player at that distance (never in the shallows of an island).
      let best = -Infinity;
      for (let k = 0; k < 24; k++) {
        const a = by + k * (Math.PI / 12); const cx = px + Math.sin(a) * debug.dist, cz = pz + Math.cos(a) * debug.dist;
        let dep = Infinity; for (let r = 0; r < 6.3; r += 0.8) dep = Math.min(dep, -sampleHeight(cx + Math.sin(r) * 14, cz + Math.cos(r) * 14), -sampleHeight(cx, cz));
        if (dep > best) { best = dep; x = cx; z = cz; yaw = a + Math.PI * 0.75; }
        if (dep > MIN_DEPTH + 2) break;
      }
      this.laneI = 0;
    } else this.laneI = 1;
    const type = LANE_BOAT[lane] ?? 'skiff';
    const b = srv.spawnBoat(type, x, z, yaw);
    this.boatId = b.id;
    const hold = srv.holds.get(b.id);
    if (hold) for (const s of rollLoot(2, 'crate_military', () => dir.rng())) addTo(hold, s);
    const def = BOATS[type];
    const hp = srv.addNpc('Pirate Helmsman', x, z, yaw, (p) => this.helm.command(p), ['revolver', 'machete', 'bandage'], { role: 'deckhand', noRespawn: true });
    const gp = srv.addNpc('Pirate Gunner', x, z, yaw, (p) => this.gunner.command(p), ['smg', 'pipe_pistol', 'bandage'], { role: 'gunner', noRespawn: true });
    this.helm = new Helm(hp, dir); this.gunner = new BoatGunner(gp, dir, () => srv.world.boats.get(this.boatId));
    const ph = srv.world.players.get(hp)!, pg = srv.world.players.get(gp)!;
    sitInSeat(ph, b, 0);
    const gz = type === 'runner' ? -2.4 : 0.6;
    attachToBoat(pg, b, 0, def.deckY, gz, 0, 0, 0);
    pg.slot = 0; this.gunner.slot = 0;
    b.owner = hp;
    this.helm.sync(ph); this.gunner.sync(pg);
    this.gunner.aimYaw = yaw; this.helm.aimYaw = yaw;
    dir.registerBot(this.helm); dir.registerBot(this.gunner);
    if (debug) { this.gunner.aware.set(debug.pid, 0.85); this.gunner.alerted = true; }
  }

  get boat(): BoatState | undefined { return this.dir.server.world.boats.get(this.boatId); }

  /** Every tick (director). Decisions at 5 Hz, steering every tick. */
  step(): void {
    const b = this.boat;
    const t = this.dir.tick;
    if (this.state === 'gone') { if (this.respawnAt && t >= this.respawnAt) this.respawn(); return; }
    if (!b) { this.goGone(); return; }
    if (this.state === 'stolen') return;
    this.maxRoll = Math.max(this.maxRoll, Math.abs(b.roll));
    if (b.grounded > 0.3) this.groundedTicks++;
    if ((t + this.boatId) % 12 === 0) this.decide(b);
    if (this.state === 'cruise' || this.state === 'engage' || this.state === 'flee') this.drive(b);
  }

  private crewAlive(): { helm: boolean; gun: boolean } {
    const w = this.dir.server.world;
    const h = w.players.get(this.helm.pid), g = w.players.get(this.gunner.pid);
    return { helm: !!h && h.hp > 0 && h.boat === this.boatId, gun: !!g && g.hp > 0 && g.boat === this.boatId };
  }

  private setState(s: PState): void { this.state = s; this.stateTick = this.dir.tick; }

  private decide(b: BoatState): void {
    const t = this.dir.tick;
    const crew = this.crewAlive();
    if (this.state === 'derelict' || this.state === 'stolen') {
      // A player at the helm of a crewless pirate boat: it's theirs now.
      const driver = b.seats[0];
      if (this.state === 'derelict' && driver && !this.dir.server.isNpc(driver)) {
        b.owner = driver; this.dir.stolen.set(b.id, { pid: driver, type: b.type });
        this.dir.server.emitEvent({ e: 'shout', id: driver, k: 'stolen', t: `${BOATS[b.type].name} commandeered! Extract with it to keep it.` }, b.x, b.z);
        this.goGone();
        return;
      }
      {
        const near = this.dir.humans().some((h) => Math.hypot(h.x - b.x, h.z - b.z) < 150);
        this.nobodyNear = near ? 0 : this.nobodyNear + 12;
        if (this.nobodyNear > SIM_HZ * 180) { this.dir.server.world.removeBoat(b.id); this.dir.server.holds.delete(b.id); this.goGone(); }
      }
      return;
    }
    if (!crew.helm && !crew.gun) { this.setState('derelict'); this.nobodyNear = 0; this.gunner.engaged = false; return; }
    // events6: a squall on top of us or the target: break off and run for calm water.
    if (this.dir.hazard && this.state === 'engage') {
      const th = this.dir.human(this.target);
      if (this.dir.hazard(b.x, b.z) || (th && this.dir.hazard(th.x, th.z))) { this.helm.say('boatGiveup', 1); this.cooldown.set(this.target, t + SIM_HZ * 60); this.gunner.target = 0; this.gunner.targetVisible = false; this.target = 0; this.setState('cruise'); this.nearestLanePoint(b); return; }
    }
    const h = this.gunner.target ? this.dir.human(this.gunner.target) : undefined;
    const hull = b.hull / BOATS[b.type].hull;
    switch (this.state) {
      case 'cruise': {
        this.gunner.engaged = false;
        if (!crew.gun) return; // no shooter: keep sailing
        if (h && (h.boat || h.p.mode === 'swim') && (this.cooldown.get(h.pid) ?? 0) <= t && this.gunner.targetVisible && !this.dir.hazard?.(h.x, h.z)) { // events6: not into a squall
          this.target = h.pid; this.engagements++;
          this.orbitDir = this.dir.rng() < 0.5 ? 1 : -1;
          this.setState('engage'); this.helm.say('hail', 1);
          this.gunner.reactAt = Math.max(this.gunner.reactAt, t + Math.round(SIM_HZ * 2.5)); // hail first, shoot after (polish5: 2 → 2.5 s)
        }
        return;
      }
      case 'engage': {
        const th = this.dir.human(this.target);
        const d = th ? Math.hypot(th.x - b.x, th.z - b.z) : Infinity;
        const wasEngaged = this.gunner.engaged;
        this.gunner.engaged = !!th && d < 120;
        // polish5: closing to firing range: a second horn blast + hail, then 2.5 s before the first shot.
        if (this.gunner.engaged && !wasEngaged) { this.helm.say('hail', 1); this.gunner.reactAt = Math.max(this.gunner.reactAt, t + Math.round(SIM_HZ * 2.5)); }
        const tooLong = t - this.stateTick > SIM_HZ * 80;
        const onLand = th && !th.boat && th.p.mode !== 'swim';
        if (!th || d > 260 || tooLong || (onLand && t - this.stateTick > SIM_HZ * 20)) {
          this.helm.say('boatGiveup', 1); this.cooldown.set(this.target, t + SIM_HZ * 90);
          this.gunner.target = 0; this.gunner.targetVisible = false; this.target = 0; this.setState('cruise'); this.nearestLanePoint(b);
          return;
        }
        if (hull < 0.4 || !crew.gun) { this.helm.say('boatGiveup', 1); this.cooldown.set(this.target, t + SIM_HZ * 120); this.setState('flee'); return; }
        return;
      }
      case 'flee':
        this.gunner.engaged = crew.gun;
        if (t - this.stateTick > SIM_HZ * 15) { this.target = 0; this.gunner.target = 0; this.setState('cruise'); this.nearestLanePoint(b); }
        return;
    }
  }

  private nearestLanePoint(b: BoatState): void {
    const L = LANES[this.lane]; let bi = 0, bd = Infinity;
    L.forEach((q, i) => { const d = Math.hypot(q[0] - b.x, q[1] - b.z); if (d < bd) { bd = d; bi = i; } });
    this.laneI = bi;
  }

  /** Steering + throttle toward this state's aim point, with shallow-water / structure avoidance. */
  private drive(b: BoatState): void {
    const t = this.dir.tick;
    const def = BOATS[b.type];
    if (!this.crewAlive().helm) return;
    let gx: number, gz: number, thr = 0.65;
    const th = this.target ? this.dir.human(this.target) : undefined;
    if (this.state === 'engage' && th) {
      const d = Math.hypot(th.x - b.x, th.z - b.z);
      if (d > 55) {
        const lead = Math.min(4, d / 12);
        gx = th.x + th.vx * lead; gz = th.z + th.vz * lead; thr = 0.95;
      } else {
        // Circle the target at 25-40 m, a little ahead along the orbit.
        const a = Math.atan2(b.x - th.x, b.z - th.z) + this.orbitDir * 0.55;
        const r = ORBIT_R + Math.sin(t / 240) * 6;
        gx = th.x + Math.sin(a) * r + th.vx * 1.5; gz = th.z + Math.cos(a) * r + th.vz * 1.5;
        const ts = th.speed;
        thr = clamp(0.45 + ts / def.maxSpeed * 0.6 + (d < 22 ? 0.2 : 0), 0.35, 1);
      }
    } else if (this.state === 'flee' && th) {
      gx = b.x + (b.x - th.x); gz = b.z + (b.z - th.z); thr = 1;
    } else {
      const L = LANES[this.lane]; const q = L[this.laneI % L.length];
      if (Math.hypot(q[0] - b.x, q[1] - b.z) < 28) this.laneI = (this.laneI + 1) % L.length;
      const q2 = L[this.laneI % L.length]; gx = q2[0]; gz = q2[1]; thr = 0.6;
    }
    // events6: steer around / out of a squall cell (rough sea): the first heading whose point 120 m out is calm.
    if (this.dir.hazard && (this.dir.hazard(b.x, b.z) || this.dir.hazard(gx, gz))) {
      const w0 = Math.atan2(gx - b.x, gz - b.z);
      for (const off of [0, 0.5, -0.5, 1, -1, 1.6, -1.6, 2.3, -2.3, Math.PI]) {
        const px = b.x + Math.sin(w0 + off) * 120, pz = b.z + Math.cos(w0 + off) * 120;
        if (!this.dir.hazard(px, pz) && !this.dir.hazard((b.x + px) / 2, (b.z + pz) / 2)) { gx = px; gz = pz; thr = Math.max(thr, 0.9); break; }
      }
    }
    // Stay inside the soft boundary.
    const rr = Math.hypot(gx, gz); if (rr > BOUNDARY_RADIUS - 80) { gx *= (BOUNDARY_RADIUS - 80) / rr; gz *= (BOUNDARY_RADIUS - 80) / rr; }
    let want = Math.atan2(gx - b.x, gz - b.z);
    // In the shallows already (pushed, spawned or chased in): head for the deepest water nearby first.
    if (-sampleHeight(b.x, b.z) < MIN_DEPTH) {
      let bd = -Infinity;
      for (let k = 0; k < 16; k++) {
        const a = k * Math.PI / 8; const dep = -sampleHeight(b.x + Math.sin(a) * 16, b.z + Math.cos(a) * 16) - Math.abs(wrapAngle(a - want)) * 0.3;
        if (dep > bd) { bd = dep; gx = b.x + Math.sin(a) * 30; gz = b.z + Math.cos(a) * 30; }
      }
      want = Math.atan2(gx - b.x, gz - b.z); thr = Math.min(thr, 0.5);
    }
    // Avoidance: keep a clear, deep lane ahead (look further at speed).
    const speed = Math.hypot(b.vx, b.vz);
    const look = 22 + speed * 4;
    if (clearAhead(b.x, b.z, want, look) < look) {
      let best = want, bestScore = -Infinity;
      for (const off of [0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.5, -1.5, 2.2, -2.2]) {
        const c = clearAhead(b.x, b.z, want + off, look);
        const s = c - Math.abs(off) * 6;
        if (c >= look) { best = want + off; bestScore = Infinity; break; }
        if (s > bestScore) { bestScore = s; best = want + off; }
      }
      want = best;
      if (bestScore !== Infinity) thr = Math.min(thr, 0.35);
    }
    if (b.grounded > 0.15 && this.reverseUntil < t) this.reverseUntil = t + SIM_HZ * 2;
    const diff = wrapAngle(want - b.yaw);
    let steer = clamp(-diff * 1.8, -1, 1);
    if (this.reverseUntil > t) { thr = -0.6; steer = -steer; }
    else thr *= 1 - Math.min(0.55, Math.abs(diff) / Math.PI);
    this.helm.steer = steer; this.helm.throttle = thr;
  }

  private goGone(): void {
    this.setState('gone');
    this.respawnAt = this.dir.tick + this.dir.opts.respawnS * SIM_HZ;
  }

  private respawn(): void {
    // A fresh patrol on the same lane (the director keeps the PatrolBoat list; swap our internals by rebuilding).
    const fresh = new PatrolBoat(this.dir, this.lane);
    Object.assign(this, { state: fresh.state, boatId: fresh.boatId, helm: fresh.helm, gunner: fresh.gunner, laneI: fresh.laneI, stateTick: this.dir.tick, target: 0, respawnAt: 0, nobodyNear: 0 });
  }
}

/** Distance (m) along heading `yaw` from (x, z) that is deep water and free of structures (capped at `max`). */
export function clearAhead(x: number, z: number, yaw: number, max: number): number {
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  for (let d = 4; d <= max; d += 4) {
    const px = x + fx * d, pz = z + fz * d;
    if (sampleHeight(px, pz) > -MIN_DEPTH) return d - 4;
    // Beam check: the hull is ~2 m wide.
    if (sampleHeight(px - fz * 2.5, pz + fx * 2.5) > -MIN_DEPTH + 0.5 || sampleHeight(px + fz * 2.5, pz - fx * 2.5) > -MIN_DEPTH + 0.5) return d - 4;
  }
  const s = raycastStructures(x, 0.6, z, fx, 0, fz, max);
  return s ? Math.max(0, s.t - 6) : max;
}
