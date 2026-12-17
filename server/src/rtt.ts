/**
 * OWNER: gameplay worker (feel3). Server-measured round trip per client, for the lag-compensation cap.
 *
 * The server pings (`sping`, a nonce) twice a second and the client echoes it (`spong`) straight away; timing is in
 * server ticks so it is the same in real servers and the test harness. A client can only make its RTT look *bigger*
 * by answering late, which buys at most MAX_REWIND_S of rewind (server/src/combat.ts rewindCap); it can never get
 * rewind beyond what its real connection would need plus the jitter margin it pays for in input delay.
 */
import { SIM_DT } from '../../shared/sim/types';

export const PING_EVERY_TICKS = 30;
const MAX_PENDING = 8;

export class RttMeter {
  private pending = new Map<number, number>();
  private next = 1;
  /** Smoothed RTT (s); NaN until the first answer. */
  rtt = NaN;
  /** Mean deviation (s). */
  jitter = 0;
  samples = 0;

  /** A new nonce to send now (tick = current server tick). */
  ping(tick: number): number {
    const n = this.next++;
    this.pending.set(n, tick);
    if (this.pending.size > MAX_PENDING) this.pending.delete(this.pending.keys().next().value!);
    return n;
  }

  /** Echo received at `tick`. Returns true if it matched an outstanding ping. */
  pong(n: unknown, tick: number): boolean {
    if (typeof n !== 'number' || !this.pending.has(n)) return false;
    const sent = this.pending.get(n)!; this.pending.delete(n);
    // Older nonces that were skipped are lost: drop them.
    for (const k of [...this.pending.keys()]) if (k < n) this.pending.delete(k);
    const s = Math.max(0, (tick - sent) * SIM_DT);
    if (!(this.rtt >= 0)) { this.rtt = s; this.jitter = s * 0.25; }
    else {
      // Rises are believed quickly (a lag spike must not cost legit hits for long), falls a bit slower.
      const k = s > this.rtt ? 0.3 : 0.15;
      this.jitter += (Math.abs(s - this.rtt) - this.jitter) * 0.2;
      this.rtt += (s - this.rtt) * k;
    }
    this.samples++;
    return true;
  }

  reset(): void { this.pending.clear(); this.rtt = NaN; this.jitter = 0; this.samples = 0; }
}
