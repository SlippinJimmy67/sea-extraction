/**
 * OWNER: gameplay worker. NetClient: handshake, input batching, snapshot buffering, server clock estimate,
 * heartbeat timeout + auto-reconnect (same server-issued token, the server holds our character for 60 s),
 * gameplay events / inventory / loot state. Pure TS (no THREE) so tests and tools/bot.ts can drive it.
 */
import {
  PROTOCOL_VERSION, CLIENT_TIMEOUT_S, RECONNECT_HOLD_S,
  type DebugJoin, type ProfileView, type RosterEntry, type ServerMsg, type GameEvent, type InvView, type LootableView,
  type TripSummary, type ActionView, type InvOp,
} from '@shared/protocol';
import { SIM_DT, type InputCmd } from '@shared/sim/types';
import type { ProgView, BaseView, ProgEvent, VaultView, Station, ProgOp } from '@shared/progression'; // prog3
import { setSeaState, setSquall } from '@shared/waves';
import { syncEventColliders, type WorldEventView, type RadioCall } from '@shared/events'; // events6
import { Predictor } from './prediction';
import { SnapshotBuffer } from './interp';
import type { Transport } from './transport';

export type NetStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'rejected';

/** Remote entities are rendered this far in the past (2 snapshots at 20 Hz). */
export const INTERP_DELAY = 0.1;

export interface NetClientOptions {
  debug?: DebugJoin;
  /** Clock in seconds (tests drive a fake clock). */
  now?: () => number;
  /** Creates a fresh transport to the same server for auto-reconnect (omit: no reconnect). */
  reconnect?: () => Transport;
  /** Called with the server-issued identity token (store it per server). */
  onToken?: (token: string) => void;
  /** Heartbeat timeout (default true). Off for the in-page offline server, which can't drop but can stall with the frame. */
  timeout?: boolean;
}

export class NetClient {
  status: NetStatus = 'connecting';
  statusText = 'Connecting…';
  myId = 0;
  home = '';
  profile: ProfileView | null = null;
  roster = new Map<number, string>();
  /** [bots] Pirate role per NPC id (from the roster). */
  botRoles = new Map<number, string>();
  predictor: Predictor | null = null;
  readonly snaps = new SnapshotBuffer();
  rtt = 0;
  messages: string[] = [];
  /** Gameplay events since the last `takeEvents()`. */
  private events: GameEvent[] = [];
  inv: InvView | null = null;
  invVersion = 0;
  loot = new Map<number, LootableView>();
  lootVersion = 0;
  trip: TripSummary | null = null;
  action: ActionView | null = null;
  // ── prog3: progression state (crafting / dockyard / contracts / bases & raids) ──
  prog: ProgView | null = null;
  progVersion = 0;
  bases: BaseView[] = [];
  basesVersion = 0;
  vault: VaultView | null = null;
  /** Station screen the server just opened (consumed by the UI). */
  progOpen: Station | null = null;
  private progEvents: ProgEvent[] = [];
  // ── events6: world events (shared/events.ts) ──
  worldEvents: WorldEventView[] = [];
  worldEventsVersion = 0;
  private radioCalls: RadioCall[] = [];
  takeRadio(): RadioCall[] { const r = this.radioCalls; this.radioCalls = []; return r; }
  takeProgEvents(): ProgEvent[] { const e = this.progEvents; this.progEvents = []; return e; }
  progOp(op: ProgOp): void { if (this.connected) this.transport.send({ t: 'prog', op }); }
  /** Seconds until respawn (0 = alive). */
  deadFor = 0;
  /**
   * Death screen countdown (seconds), or null while alive. The local body counts as dead the moment its
   * reconciled HP reaches 0, even before a snapshot carries the server's respawn timer.
   */
  get deathCountdown(): number | null {
    if (this.deadFor > 0) return this.deadFor;
    const me = this.predictor?.me;
    return me && me.hp <= 0 ? 6 : null;
  }
  /** Reconnect bookkeeping (seconds left in the server's hold window). */
  reconnectLeft = 0;
  transport: Transport;
  private seq = 0;
  private outbox: InputCmd[] = [];
  /** serverTime ≈ localTime + clockOffset (seconds). */
  private clockOffset = 0;
  private haveClock = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastSnapAt = 0;
  private retryAt = 0;
  private token: string;
  private now: () => number;
  onWelcome: () => void = () => {};
  onFirstSnapshot: () => void = () => {};
  private gotSnap = false;

  constructor(transport: Transport, private name: string, token: string, private o: NetClientOptions = {}) {
    this.token = token;
    this.now = o.now ?? (() => performance.now() / 1000);
    this.transport = transport;
    this.bind(transport);
  }

  private bind(t: Transport): void {
    t.onOpen = () => {
      t.send({ t: 'hello', v: PROTOCOL_VERSION, name: this.name, token: this.token, debug: this.o.debug });
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => t.send({ t: 'ping', c: this.now() }), 1000);
    };
    t.onMessage = (m) => { if (t === this.transport) this.onMessage(m); };
    t.onClose = (r) => {
      if (t !== this.transport) return;
      if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
      if (this.status === 'rejected' || this.status === 'disconnected') return;
      if (this.status === 'connected' && this.o.reconnect) this.beginReconnect(r);
      else if (this.status !== 'reconnecting') { this.status = 'disconnected'; this.statusText = r; }
    };
  }

  get connected(): boolean { return this.status === 'connected'; }

  /** Estimated current server time (s). */
  serverTime(): number { return this.now() + this.clockOffset; }

  /** Call every frame: heartbeat timeout + reconnect attempts. */
  update(): void {
    const t = this.now();
    if (this.status === 'connected' && this.gotSnap && this.o.timeout !== false && t - this.lastSnapAt > CLIENT_TIMEOUT_S) {
      if (this.o.reconnect) this.beginReconnect('Connection lost');
      else { this.status = 'disconnected'; this.statusText = 'Connection lost'; }
    }
    if (this.status === 'reconnecting') {
      if (t >= this.retryAt) {
        const left = this.giveUpAt - t;
        if (left <= 0) { this.status = 'disconnected'; this.statusText = 'Connection lost'; try { this.transport.close(); } catch { /* */ } return; }
        this.retryAt = t + 2;
        try { this.transport.close(); } catch { /* */ }
        const nt = this.o.reconnect!();
        this.transport = nt; this.bind(nt);
      }
      this.reconnectLeft = Math.max(0, this.giveUpAt - t);
    }
  }
  private giveUpAt = 0;

  private beginReconnect(reason: string): void {
    this.status = 'reconnecting'; this.statusText = `${reason} — reconnecting…`;
    const t = this.now();
    this.giveUpAt = t + RECONNECT_HOLD_S - 2;
    this.retryAt = t + 0.5;
    this.outbox = [];
  }

  takeEvents(): GameEvent[] { const e = this.events; this.events = []; return e; }

  private onMessage(m: ServerMsg): void {
    switch (m.t) {
      case 'welcome':
        this.myId = m.id; this.home = m.home; this.profile = m.profile;
        if (typeof m.token === 'string' && m.token) { this.token = m.token; this.o.onToken?.(m.token); }
        if (Number.isFinite(m.seaState)) setSeaState(m.seaState); // prediction + ocean must use the server's sea
        this.status = 'connected'; this.statusText = m.resumed ? 'Reconnected' : 'Connected';
        this.predictor = new Predictor(m.id);
        this.snaps.clear(); this.gotSnap = false;
        this.clockOffset = m.tick * SIM_DT - this.now(); this.haveClock = true;
        this.lastSnapAt = this.now();
        this.onWelcome();
        break;
      case 'reject':
        this.status = 'rejected'; this.statusText = m.reason;
        break;
      case 'roster':
        this.roster = new Map(m.players.map((p: RosterEntry) => [p.id, p.name]));
        this.botRoles = new Map(m.players.filter((p: RosterEntry) => p.bot).map((p: RosterEntry) => [p.id, p.bot!])); // [bots]
        break;
      case 'pong':
        this.rtt = Math.max(0, this.now() - m.c);
        break;
      case 'sping': this.transport.send({ t: 'spong', n: m.n }); break;
      case 'msg':
        this.messages.push(m.text);
        break;
      case 'inv': this.inv = m.inv; this.invVersion++; break;
      case 'loot': this.loot = new Map(m.list.map((l) => [l.id, l])); this.lootVersion++; break;
      case 'trip': this.trip = m.trip; break;
      case 'prog': // prog3
        if (m.view) { this.prog = m.view; this.progVersion++; }
        if (m.bases) { this.bases = m.bases; this.basesVersion++; }
        if (m.ev) for (const e of m.ev) this.progEvents.push(e);
        if (m.vault !== undefined) this.vault = m.vault;
        if (m.open) this.progOpen = m.open;
        break;
      case 'wev': // events6: the squall must reach the waves (prediction + ocean) as soon as it is known
        if (m.list) {
          this.worldEvents = m.list; this.worldEventsVersion++;
          const sq = m.list.find((e) => e.kind === 'squall' && e.sq)?.sq ?? null; setSquall(sq);
          syncEventColliders(m.list);
        }
        if (m.radio) for (const r of m.radio) this.radioCalls.push(r);
        break;
      case 'snap': {
        this.lastSnapAt = this.now();
        const sample = m.tick * SIM_DT - this.now();
        if (!this.haveClock) { this.clockOffset = sample; this.haveClock = true; }
        else if (sample > this.clockOffset) this.clockOffset += (sample - this.clockOffset) * 0.25;
        else this.clockOffset += (sample - this.clockOffset) * 0.03;
        if (Math.abs(sample - this.clockOffset) > 1) this.clockOffset = sample;
        this.snaps.push(m.tick, m.players, m.boats);
        this.predictor?.reconcile(m);
        if (m.ev) for (const e of m.ev) this.events.push(e);
        this.action = m.act ?? null;
        this.deadFor = m.dead ?? 0;
        if (!this.gotSnap) { this.gotSnap = true; this.onFirstSnapshot(); }
        break;
      }
    }
  }

  /** Create the next command (assigns seq), predict it locally and queue it for sending. */
  pushCmd(c: Omit<InputCmd, 'seq' | 'tick'>): InputCmd | null {
    if (!this.predictor || !this.predictor.me || !this.connected) return null;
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

  invOp(op: InvOp): void { if (this.connected) this.transport.send({ t: 'inv', op }); }

  close(): void { this.status = 'disconnected'; if (this.pingTimer) clearInterval(this.pingTimer); this.transport.close(); }
}
