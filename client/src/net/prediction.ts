/**
 * OWNER: gameplay worker. Client-side prediction + reconciliation for the local player and the boat
 * they drive. Pure TS (no THREE/DOM) so tools/tests can run it headless.
 *
 * - Each fixed step the client creates an InputCmd, applies it to its own SimWorld copy and sends it.
 * - On every snapshot: reset own player (+ all boats) to the authoritative state, drop acked commands,
 *   replay the rest. Any visual difference is folded into a decaying render offset (no pops).
 */
import { SimWorld } from '@shared/sim/world';
import type { BoatState, InputCmd, PlayerState } from '@shared/sim/types';
import { clonePlayer } from '@shared/sim/player';
import type { FireEvent } from '@shared/sim/weapons';

export interface SnapForPrediction { tick: number; ack: number; you: PlayerState | null; boats: BoatState[]; }

export interface PredOffset { x: number; y: number; z: number; yaw: number; }
const zero = (): PredOffset => ({ x: 0, y: 0, z: 0, yaw: 0 });

export class Predictor {
  readonly world = new SimWorld();
  me: PlayerState | null = null;
  /** State before the latest step (for render interpolation between fixed steps). */
  prevMe: PlayerState | null = null;
  prevBoat: BoatState | null = null;
  pending: InputCmd[] = [];
  /** Visual error offsets, decayed by `decay(dt)`. Player offset is in the player's frame (local if on a boat). */
  meOffset = zero();
  boatOffset = zero();
  /** Stats for HUD / tests. */
  lastCorrection = 0;
  lastBoatCorrection = 0;
  corrections = 0;
  replayed = 0;

  /** Fires for fresh local commands only (never for replays): cosmetic muzzle flash / sound / recoil. */
  onLocalFire: ((p: PlayerState, cmd: InputCmd, ev: FireEvent) => void) | null = null;
  private fresh = false;

  constructor(readonly myId: number) {
    this.world.onFire = (p, cmd, ev) => { if (this.fresh && this.onLocalFire) this.onLocalFire(p, cmd, ev); };
  }

  /** Id of the boat we are driving (predicted), or 0. */
  get drivenBoat(): number {
    const m = this.me; return m && m.mode === 'seat' && m.seat === 0 ? m.boat : 0;
  }

  private stepOne(cmd: InputCmd): void {
    const me = this.me!;
    this.world.applyCmd(me, cmd);
    const driven = this.drivenBoat;
    this.world.stepBoats((b) => b.id === driven);
  }

  /** Apply a freshly generated local command (also queue it for sending by the caller). */
  applyLocal(cmd: InputCmd): void {
    if (!this.me) return;
    this.prevMe = clonePlayer(this.me);
    const db = this.drivenBoat ? this.world.boats.get(this.drivenBoat) : undefined;
    this.prevBoat = db ? { ...db, seats: [...db.seats] } : null;
    this.pending.push(cmd);
    if (this.pending.length > 240) this.pending.shift();
    this.fresh = true;
    try { this.stepOne(cmd); } finally { this.fresh = false; }
  }

  /** Reconcile with an authoritative snapshot. */
  reconcile(s: SnapForPrediction): void {
    if (!s.you) return;
    const old = this.me ? clonePlayer(this.me) : null;
    const oldDriven = this.drivenBoat;
    const oldB = oldDriven ? this.world.boats.get(oldDriven) : undefined;
    const oldBoat = oldB ? { ...oldB } : null;

    this.world.tick = s.tick;
    this.world.boats.clear();
    for (const b of s.boats) this.world.boats.set(b.id, { ...b, seats: [...b.seats] });
    this.me = clonePlayer(s.you);
    this.world.players.clear();
    this.world.players.set(this.me.id, this.me);
    this.pending = this.pending.filter((c) => c.seq > s.ack);
    this.replayed = this.pending.length;
    for (const c of this.pending) this.stepOne(c);

    // Fold the correction into render offsets so the camera/avatar never pops.
    const me = this.me;
    if (old && old.boat === me.boat) {
      const ex = old.x - me.x, ey = old.y - me.y, ez = old.z - me.z;
      const err = Math.hypot(ex, ey, ez);
      this.lastCorrection = err;
      if (err > 1e-4) this.corrections++;
      if (err < 4) {
        this.meOffset.x += ex; this.meOffset.y += ey; this.meOffset.z += ez;
        if (this.prevMe && this.prevMe.boat === me.boat) { this.prevMe.x -= ex; this.prevMe.y -= ey; this.prevMe.z -= ez; }
      } else { this.meOffset = zero(); this.prevMe = clonePlayer(me); }
    } else { this.meOffset = zero(); this.prevMe = clonePlayer(me); this.lastCorrection = 0; }

    const driven = this.drivenBoat;
    const nb = driven ? this.world.boats.get(driven) : undefined;
    if (nb && oldBoat && oldBoat.id === nb.id) {
      const ex = oldBoat.x - nb.x, ey = oldBoat.y - nb.y, ez = oldBoat.z - nb.z;
      let eyaw = oldBoat.yaw - nb.yaw; eyaw = Math.atan2(Math.sin(eyaw), Math.cos(eyaw));
      this.lastBoatCorrection = Math.hypot(ex, ey, ez);
      if (Math.hypot(ex, ez) < 6) {
        this.boatOffset.x += ex; this.boatOffset.y += ey; this.boatOffset.z += ez; this.boatOffset.yaw += eyaw;
        if (this.prevBoat && this.prevBoat.id === nb.id) { this.prevBoat.x -= ex; this.prevBoat.y -= ey; this.prevBoat.z -= ez; this.prevBoat.yaw -= eyaw; }
      } else { this.boatOffset = zero(); this.prevBoat = { ...nb, seats: [...nb.seats] }; }
    } else {
      this.lastBoatCorrection = 0;
      this.boatOffset = zero();
      this.prevBoat = nb ? { ...nb, seats: [...nb.seats] } : null;
    }
  }

  /** Exponentially decay the visual offsets. */
  decay(dt: number): void {
    const k = Math.exp(-dt * 10);
    for (const o of [this.meOffset, this.boatOffset]) { o.x *= k; o.y *= k; o.z *= k; o.yaw *= k; }
  }
}
