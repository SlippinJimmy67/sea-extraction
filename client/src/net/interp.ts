/** OWNER: gameplay worker. Snapshot buffer + interpolation for remote entities (pure TS). */
import type { BoatState, PlayerState } from '@shared/sim/types';
import { SIM_DT } from '@shared/sim/types';
import { lerp, lerpAngle } from '@shared/sim/math';

interface Snap { time: number; players: Map<number, PlayerState>; boats: Map<number, BoatState>; }

export function lerpBoat(a: BoatState, b: BoatState, t: number): BoatState {
  return {
    ...b,
    x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t),
    vx: lerp(a.vx, b.vx, t), vy: lerp(a.vy, b.vy, t), vz: lerp(a.vz, b.vz, t),
    yaw: lerpAngle(a.yaw, b.yaw, t), pitch: lerp(a.pitch, b.pitch, t), roll: lerp(a.roll, b.roll, t),
    throttle: lerp(a.throttle, b.throttle, t), steer: lerp(a.steer, b.steer, t), slam: lerp(a.slam, b.slam, t),
  };
}
export function lerpPlayer(a: PlayerState, b: PlayerState, t: number): PlayerState {
  if (a.boat !== b.boat) return t < 0.5 ? a : b;
  return {
    ...b,
    x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t),
    vx: lerp(a.vx, b.vx, t), vy: lerp(a.vy, b.vy, t), vz: lerp(a.vz, b.vz, t),
    face: lerpAngle(a.face, b.face, t), yaw: lerpAngle(a.yaw, b.yaw, t), pitch: lerp(a.pitch, b.pitch, t),
  };
}

export class SnapshotBuffer {
  private snaps: Snap[] = [];

  push(tick: number, players: PlayerState[], boats: BoatState[]): void {
    const s: Snap = { time: tick * SIM_DT, players: new Map(players.map((p) => [p.id, p])), boats: new Map(boats.map((b) => [b.id, b])) };
    if (this.snaps.length && s.time <= this.snaps[this.snaps.length - 1].time) return;
    this.snaps.push(s);
    while (this.snaps.length > 40) this.snaps.shift();
  }
  get latestTime(): number { return this.snaps.length ? this.snaps[this.snaps.length - 1].time : 0; }
  get latest(): Snap | undefined { return this.snaps[this.snaps.length - 1]; }
  clear(): void { this.snaps = []; }

  /** Interpolated entity states at server time `t` (holds the newest state up to 250 ms past the end). */
  sample(t: number): { players: Map<number, PlayerState>; boats: Map<number, BoatState> } {
    const out = { players: new Map<number, PlayerState>(), boats: new Map<number, BoatState>() };
    const n = this.snaps.length; if (!n) return out;
    let i = n - 1;
    while (i > 0 && this.snaps[i - 1].time > t) i--;
    // snaps[i-1].time <= t < snaps[i].time  (or clamp at ends)
    const b = this.snaps[i]; const a = i > 0 ? this.snaps[i - 1] : b;
    let f = a === b ? 1 : (t - a.time) / (b.time - a.time);
    if (t > b.time) { f = 1; }
    f = Math.max(0, Math.min(1, f));
    for (const [id, pb] of b.players) { const pa = a.players.get(id); out.players.set(id, pa ? lerpPlayer(pa, pb, f) : pb); }
    for (const [id, bb] of b.boats) {
      const ba = a.boats.get(id);
      let s = ba ? lerpBoat(ba, bb, f) : bb;
      // Short extrapolation if we've run past the newest snapshot (late packet).
      if (t > b.time && i === n - 1) {
        const ex = Math.min(t - b.time, 0.25);
        s = { ...s, x: s.x + s.vx * ex, z: s.z + s.vz * ex, yaw: s.yaw + s.wYaw * ex };
      }
      out.boats.set(id, s);
    }
    return out;
  }
}
