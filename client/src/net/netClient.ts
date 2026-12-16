/**
 * OWNER: gameplay worker. NetClient: handshake, input batching, snapshot buffering, server clock estimate.
 * Pure TS (no THREE) so tests can drive it.
 */
import { PROTOCOL_VERSION, type DebugJoin, type ProfileView, type RosterEntry, type ServerMsg } from '@shared/protocol';
import { SIM_DT, type InputCmd } from '@shared/sim/types';
import { setSeaState } from '@shared/waves';
import { Predictor } from './prediction';
import { SnapshotBuffer } from './interp';
import type { Transport } from './transport';

export type NetStatus = 'connecting' | 'connected' | 'disconnected' | 'rejected';

/** Remote entities are rendered this far in the past (2 snapshots at 20 Hz). */
export const INTERP_DELAY = 0.1;

export class NetClient {
  status: NetStatus = 'connecting';
  statusText = 'Connecting…';
  myId = 0;
  home = '';
  profile: ProfileView | null = null;
  roster = new Map<number, string>();
  predictor: Predictor | null = null;
  readonly snaps = new SnapshotBuffer();
  rtt = 0;
  messages: string[] = [];
  private seq = 0;
  private outbox: InputCmd[] = [];
  /** serverTime ≈ localTime + clockOffset (seconds). */
  private clockOffset = 0;
  private haveClock = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  onWelcome: () => void = () => {};
  onFirstSnapshot: () => void = () => {};
  private gotSnap = false;

  constructor(readonly transport: Transport, name: string, token: string, debug?: DebugJoin, private now: () => number = () => performance.now() / 1000) {
    transport.onOpen = () => {
      transport.send({ t: 'hello', v: PROTOCOL_VERSION, name, token, debug });
      this.pingTimer = setInterval(() => transport.send({ t: 'ping', c: this.now() }), 1000);
    };
    transport.onMessage = (m) => this.onMessage(m);
    transport.onClose = (r) => {
      if (this.status !== 'rejected') { this.status = 'disconnected'; this.statusText = r; }
      if (this.pingTimer) clearInterval(this.pingTimer);
    };
  }

  get connected(): boolean { return this.status === 'connected'; }

  /** Estimated current server time (s). */
  serverTime(): number { return this.now() + this.clockOffset; }

  private onMessage(m: ServerMsg): void {
    switch (m.t) {
      case 'welcome':
        this.myId = m.id; this.home = m.home; this.profile = m.profile;
        if (Number.isFinite(m.seaState)) setSeaState(m.seaState); // prediction + ocean must use the server's sea
        this.status = 'connected'; this.statusText = 'Connected';
        this.predictor = new Predictor(m.id);
        this.clockOffset = m.tick * SIM_DT - this.now(); this.haveClock = true;
        this.onWelcome();
        break;
      case 'reject':
        this.status = 'rejected'; this.statusText = m.reason;
        break;
      case 'roster':
        this.roster = new Map(m.players.map((p: RosterEntry) => [p.id, p.name]));
        break;
      case 'pong':
        this.rtt = Math.max(0, this.now() - m.c);
        break;
      case 'msg':
        this.messages.push(m.text);
        break;
      case 'snap': {
        const sample = m.tick * SIM_DT - this.now();
        if (!this.haveClock) { this.clockOffset = sample; this.haveClock = true; }
        else if (sample > this.clockOffset) this.clockOffset += (sample - this.clockOffset) * 0.25;
        else this.clockOffset += (sample - this.clockOffset) * 0.03;
        if (Math.abs(sample - this.clockOffset) > 1) this.clockOffset = sample;
        this.snaps.push(m.tick, m.players, m.boats);
        this.predictor?.reconcile(m);
        if (!this.gotSnap) { this.gotSnap = true; this.onFirstSnapshot(); }
        break;
      }
    }
  }

  /** Create the next command (assigns seq), predict it locally and queue it for sending. */
  pushCmd(c: Omit<InputCmd, 'seq' | 'tick'>): InputCmd | null {
    if (!this.predictor || !this.predictor.me) return null;
    const cmd: InputCmd = { ...c, seq: ++this.seq, tick: this.predictor.world.tick };
    this.predictor.applyLocal(cmd);
    this.outbox.push(cmd);
    return cmd;
  }

  /** Send batched commands (call once per frame). */
  flush(): void {
    if (!this.outbox.length || !this.connected) return;
    this.transport.send({ t: 'input', cmds: this.outbox });
    this.outbox = [];
  }

  close(): void { if (this.pingTimer) clearInterval(this.pingTimer); this.transport.close(); }
}
