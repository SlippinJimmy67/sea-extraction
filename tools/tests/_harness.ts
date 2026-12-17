/** Test harness: a real GameServer + real NetClients over fake in-order transports with latency (in sim ticks). */
import { GameServer, MemoryStore, type PlayerStore } from '../../server/src/game';
import { NetClient } from '../../client/src/net/netClient';
import type { Transport } from '../../client/src/net/transport';
import type { ClientMsg, DebugJoin, ServerMsg } from '../../shared/protocol';
import { SIM_DT } from '../../shared/sim/types';

type Q<T> = { at: number; m: T }[];

export class Harness {
  tick = 0;
  readonly server: GameServer;
  private links: Link[] = [];
  constructor(opts: { store?: PlayerStore; seed?: number; pirates?: ConstructorParameters<typeof GameServer>[0]['pirates'] } = {}) {
    this.server = new GameServer({ store: opts.store ?? new MemoryStore(), allowDebug: true, seed: opts.seed ?? 7, pirates: opts.pirates });
  }
  now = () => this.tick * SIM_DT;
  /** Connect a NetClient with `rttTicks` round trip. */
  client(name: string, debug: DebugJoin = {}, rttTicks = 0, token = ''): { client: NetClient; link: Link } {
    const link = new Link(this, rttTicks);
    this.links.push(link);
    const client = new NetClient(link.transport(), name, token, { debug, now: this.now, reconnect: () => { const l2 = new Link(this, rttTicks); this.links.push(l2); return l2.transport(); } });
    return { client, link };
  }
  /** Advance one sim tick: deliver due messages, step the server, deliver replies. */
  step(): void {
    openAll();
    for (const l of this.links) l.deliverToServer();
    this.server.step();
    for (const l of this.links) l.deliverToClient();
    this.tick++;
  }
  run(ticks: number, each?: (i: number) => void): void { for (let i = 0; i < ticks; i++) { each?.(i); this.step(); } }
}

export class Link {
  c2s: Q<ClientMsg> = []; s2c: Q<ServerMsg> = [];
  /** Stop delivering in both directions (simulated cable pull). */
  dead = false;
  private handle: ReturnType<GameServer['connect']> | null = null;
  private t: Transport | null = null;
  constructor(private h: Harness, private rtt: number) {}
  transport(): Transport {
    const half = Math.round(this.rtt / 2);
    const t: Transport = {
      kind: 'local', label: 'test',
      send: (m) => { if (!this.dead) this.c2s.push({ at: this.h.tick + half, m: JSON.parse(JSON.stringify(m)) }); },
      close: () => { if (this.handle) { const hd = this.handle; this.handle = null; hd.close(); } },
      onOpen: () => {}, onMessage: () => {}, onClose: () => {},
    };
    this.t = t;
    this.handle = this.h.server.connect({
      send: (m) => { if (!this.dead) this.s2c.push({ at: this.h.tick + half, m: JSON.parse(JSON.stringify(m)) }); },
      close: () => { /* server closed us */ },
    });
    pendingOpen.push(t);
    return t;
  }
  /** Send a raw (possibly malicious) message straight to the server. */
  raw(m: unknown): void { this.handle?.message(m as ClientMsg); }
  deliverToServer(): void { while (this.c2s.length && this.c2s[0].at <= this.h.tick) { const m = this.c2s.shift()!.m; this.handle?.message(m); } }
  deliverToClient(): void { while (this.s2c.length && this.s2c[0].at <= this.h.tick) { const m = this.s2c.shift()!.m; this.t?.onMessage(m); } }
}

/** NetClient binds onOpen after transport creation; transports open at the start of the next harness step. */
const pendingOpen: Transport[] = [];
/** Fire queued onOpen callbacks (call after constructing clients). */
export function openAll(): void { while (pendingOpen.length) pendingOpen.shift()!.onOpen(); }
