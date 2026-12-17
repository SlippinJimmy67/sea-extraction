/**
 * OWNER: gameplay worker. SimWorld = the deterministic game state + fixed-step update.
 * Used by the server (authoritative), the in-browser offline server, and client prediction.
 *
 * Tick order (must be identical everywhere):
 *   1. players consume input commands (stepPlayer; drivers write boat controls)
 *   2. every boat steps once with wave time t = tick * SIM_DT
 *   3. boat-vs-boat collision, tick++
 */
import { SIM_DT, type BoatState, type InputCmd, type PlayerState } from './types';
import { stepPlayer, detachFromBoat } from './player';
import { stepBoat, collideBoats } from './boat';
import { doInteract, leaveSeat } from './interact';
import { stepWeapon, type FireEvent } from './weapons';

export class SimWorld {
  tick = 0;
  players = new Map<number, PlayerState>();
  boats = new Map<number, BoatState>();

  get time(): number { return this.tick * SIM_DT; }

  private interactHook = (p: PlayerState) => doInteract(this, p);
  /** Called when a player's weapon fires / clicks / swings (server: hit trace; client: cosmetic effects). */
  onFire: ((p: PlayerState, cmd: InputCmd, ev: FireEvent) => void) | null = null;

  /** Apply one input command to a player (phase 1): movement, then the weapon state machine. */
  applyCmd(p: PlayerState, cmd: InputCmd): void {
    const tick = typeof cmd.tick === 'number' && Number.isFinite(cmd.tick) ? Math.max(this.tick - 120, Math.min(this.tick + 120, cmd.tick)) : this.tick;
    const prevBtn = p.btn;
    stepPlayer(this, p, cmd, tick * SIM_DT, this.interactHook);
    const ev = stepWeapon(p, cmd, cmd.btn & ~prevBtn);
    if (ev && this.onFire) this.onFire(p, cmd, ev);
  }

  /** Step boats (phase 2+3) and advance the clock. `only` restricts stepping (client prediction). */
  stepBoats(only?: (b: BoatState) => boolean): void {
    const t = this.time;
    const list: BoatState[] = [];
    for (const b of this.boats.values()) { if (!only || only(b)) stepBoat(b, t); list.push(b); }
    collideBoats(list);
    this.tick++;
  }

  removePlayer(id: number): void {
    const p = this.players.get(id); if (!p) return;
    if (p.boat) {
      const b = this.boats.get(p.boat);
      if (p.mode === 'seat') leaveSeat(p, b);
      detachFromBoat(p, b);
    }
    for (const b of this.boats.values()) b.seats = b.seats.map((s) => (s === id ? 0 : s));
    this.players.delete(id);
  }

  removeBoat(id: number): void {
    const b = this.boats.get(id); if (!b) return;
    for (const p of this.players.values()) if (p.boat === id) { if (p.mode === 'seat') leaveSeat(p, b); detachFromBoat(p, b); }
    this.boats.delete(id);
  }
}
