/** OWNER: gameplay worker. Transports: WebSocket (remote server) and Loopback (in-browser offline server). */
import { decodeServer, encode, type ClientMsg, type ServerMsg } from '@shared/protocol';
import type { GameServer } from '../../../server/src/game';

export interface Transport {
  readonly kind: 'ws' | 'local';
  readonly label: string;
  send(m: ClientMsg): void;
  close(): void;
  onOpen: () => void;
  onMessage: (m: ServerMsg) => void;
  onClose: (reason: string) => void;
}

export class WsTransport implements Transport {
  readonly kind = 'ws' as const;
  onOpen = () => {}; onMessage = (_m: ServerMsg) => {}; onClose = (_r: string) => {};
  private ws: WebSocket;
  constructor(readonly label: string) {
    this.ws = new WebSocket(label);
    this.ws.onopen = () => this.onOpen();
    this.ws.onmessage = (e) => { const m = decodeServer(String(e.data)); if (m) this.onMessage(m); };
    this.ws.onclose = (e) => this.onClose(e.reason || (e.code === 1006 ? 'Connection failed' : 'Disconnected'));
  }
  send(m: ClientMsg): void { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(encode(m)); }
  close(): void { this.ws.close(); }
}

/**
 * Talks to a GameServer instance in the same JS context. Messages are JSON round-tripped (no shared
 * references) and optionally delayed by `latencyMs` round trip, to exercise prediction (?lag=120).
 */
export class LoopbackTransport implements Transport {
  readonly kind = 'local' as const;
  readonly label = 'local';
  onOpen = () => {}; onMessage = (_m: ServerMsg) => {}; onClose = (_r: string) => {};
  private handle: ReturnType<GameServer['connect']>;
  private closed = false;
  constructor(server: GameServer, private latencyMs = 0) {
    this.handle = server.connect({
      send: (m) => { const s = encode(m); this.later(() => { const d = decodeServer(s); if (d && !this.closed) this.onMessage(d); }); },
      close: () => this.later(() => this.onClose('Closed by server')),
    });
    setTimeout(() => this.onOpen(), 0);
  }
  private later(fn: () => void): void {
    if (this.latencyMs <= 0) queueMicrotask(fn);
    else setTimeout(fn, this.latencyMs / 2); // constant delay keeps ordering (like TCP)
  }
  send(m: ClientMsg): void {
    const s = encode(m);
    this.later(() => { if (!this.closed) this.handle.message(JSON.parse(s) as ClientMsg); });
  }
  close(): void { if (this.closed) return; this.closed = true; this.handle.close(); }
}
