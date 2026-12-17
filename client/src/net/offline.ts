/**
 * OWNER: gameplay worker. In-browser server for ?offline=1 / single player (same GameServer code as Node).
 * play7: by default the server runs in a Web Worker (offlineWorker.ts) behind `offlineTransport()`, so its simulation,
 * pirate AI and snapshot garbage stay off the render thread. `?offlineWorker=0` keeps the old in-page server
 * (`getOfflineServer()` + LoopbackTransport) for debugging.
 */
import { GameServer, type PlayerStore, type Profile } from '../../../server/src/game';
import { LoopbackTransport, type Transport } from './transport';
import { decodeServer, encode, type ClientMsg, type ServerMsg } from '@shared/protocol';
import type { ToWorker, FromWorker } from './offlineWorker';

class LocalStore implements PlayerStore {
  private mem = new Map<string, Profile>();
  load(id: string): Profile | null {
    try {
      const s = localStorage.getItem(`saltwake.profile.${id}`);
      if (s) return JSON.parse(s) as Profile;
    } catch { /* private mode etc. */ }
    return this.mem.get(id) ?? null;
  }
  findByToken(token: string): Profile | null {
    for (const p of this.mem.values()) if (p.token === token) return structuredClone(p);
    try {
      const id = localStorage.getItem(`saltwake.tok.${token}`);
      if (id) return this.load(id);
    } catch { /* ignore */ }
    return null;
  }
  save(p: Profile): void {
    try { if (p.token) localStorage.setItem(`saltwake.tok.${p.token}`, p.id); } catch { /* ignore */ }
    this.mem.set(p.id, structuredClone(p));
    try { localStorage.setItem(`saltwake.profile.${p.id}`, JSON.stringify(p)); } catch { /* ignore */ }
  }
}

/** [bots] Pirates on in solo play (?pirates=0 turns them off); autotests other than pirates / patrol run without them. */
function wantPirates(): boolean {
  const q = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
  const at = q.get('autotest');
  return q.get('pirates') !== '0' && (!at || at === 'pirates' || at === 'patrol' || at === 'cave_den' || (at === 'cave_at' && q.get('pirates') === '1') || at === 'barge'); // events6: the barge crew // cave4: the den fight
}

let server: GameServer | null = null;
/** The in-page server (only with ?offlineWorker=0, or for code that needs the object itself). */
export function getOfflineServer(): GameServer {
  if (!server) {
    server = new GameServer({ store: new LocalStore(), allowDebug: true, log: (s) => console.info(`[offline] ${s}`), pirates: wantPirates() });
    server.start();
  }
  return server;
}
export function stopOfflineServer(): void { server?.stop(); server = null; host?.stop(); host = null; }

// ───────────────────────── play7: the worker host ─────────────────────────
/**
 * Worker unless `?offlineWorker=0`. Screenshot autotests keep the in-page server unless `?offlineWorker=1`: their
 * scripted inputs advance with (very slow, software-GL) rendered frames, and an in-page server is throttled by the
 * same frames, which is what every autotest's timing was tuned against. Real play and `?bench=1` use the worker.
 */
const OW = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
const USE_WORKER = typeof Worker !== 'undefined' && OW.get('offlineWorker') !== '0' && (!OW.has('autotest') || OW.get('offlineWorker') === '1');

class WorkerHost {
  readonly worker: Worker;
  private next = 1;
  readonly conns = new Map<number, WorkerTransport>();
  private gathers = new Map<number, (k: number) => void>();
  constructor() {
    this.worker = new Worker(new URL('./offlineWorker.ts', import.meta.url), { type: 'module', name: 'saltwake-offline-server' });
    this.worker.onmessage = (ev: MessageEvent<FromWorker>) => this.receive(ev.data);
    this.worker.onerror = (e) => console.error('[offline] worker error', e.message);
    const profiles: Record<string, string> = {}, toks: Record<string, string> = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i); if (!k) continue;
        if (k.startsWith('saltwake.profile.')) profiles[k.slice(17)] = localStorage.getItem(k) ?? '';
        else if (k.startsWith('saltwake.tok.')) toks[k.slice(13)] = localStorage.getItem(k) ?? '';
      }
    } catch { /* private mode: profiles live for this session only */ }
    this.post({ t: 'init', opts: { pirates: wantPirates() }, profiles, toks });
  }
  post(m: ToWorker): void { this.worker.postMessage(m); }
  open(t: WorkerTransport): number { const cid = this.next++; this.conns.set(cid, t); this.post({ t: 'connect', cid }); return cid; }
  gather(x: number, z: number, n: number): Promise<number> {
    const rid = this.next++; return new Promise((res) => { this.gathers.set(rid, res); this.post({ t: 'gather', x, z, n, rid }); });
  }
  private receive(m: FromWorker): void {
    switch (m.t) {
      case 'msg': this.conns.get(m.cid)?.deliver(m.s); return;
      case 'closed': this.conns.get(m.cid)?.closedByServer(); return;
      case 'save': try { for (const [k, v] of m.kv) localStorage.setItem(k, v); } catch { /* ignore */ } return;
      case 'gathered': this.gathers.get(m.rid)?.(m.k); this.gathers.delete(m.rid); return;
      case 'ready': return;
    }
  }
  stop(): void { this.post({ t: 'stop' }); setTimeout(() => this.worker.terminate(), 200); }
}
let host: WorkerHost | null = null;
function workerHost(): WorkerHost { return (host ??= new WorkerHost()); }

/** Same Transport as LoopbackTransport (wire JSON, optional constant round-trip latency `?lag=`), via the worker. */
class WorkerTransport implements Transport {
  readonly kind = 'local' as const;
  readonly label = 'local';
  onOpen = () => {}; onMessage = (_m: ServerMsg) => {}; onClose = (_r: string) => {};
  private closed = false;
  private cid: number;
  constructor(private h: WorkerHost, private latencyMs = 0) {
    this.cid = h.open(this);
    setTimeout(() => this.onOpen(), 0);
  }
  private later(fn: () => void): void { if (this.latencyMs <= 0) fn(); else setTimeout(fn, this.latencyMs / 2); }
  deliver(s: string): void { this.later(() => { if (this.closed) return; const d = decodeServer(s); if (d) this.onMessage(d); }); }
  closedByServer(): void { this.later(() => this.onClose('Closed by server')); }
  send(m: ClientMsg): void { const s = encode(m); this.later(() => { if (!this.closed) this.h.post({ t: 'msg', cid: this.cid, s }); }); }
  close(): void { if (this.closed) return; this.closed = true; this.h.post({ t: 'close', cid: this.cid }); this.h.conns.delete(this.cid); }
}

/** play7: the solo-play transport (worker server by default; in-page with ?offlineWorker=0). */
export function offlineTransport(latencyMs = 0): Transport {
  return USE_WORKER ? new WorkerTransport(workerHost(), latencyMs) : new LoopbackTransport(getOfflineServer(), latencyMs);
}
/** perf bench: pull up to n pirate patrol boats alongside (x, z). */
export function offlineGatherPatrols(x: number, z: number, n: number): void {
  if (USE_WORKER) { void workerHost().gather(x, z, n).then((k) => console.info(`[bench] pulled ${k} patrol boats alongside`)); return; }
  const srv = getOfflineServer(); const pats = srv.pirates?.patrols ?? []; let k = 0;
  for (const pb of pats) {
    if (k >= n) break; const b = srv.world.boats.get(pb.boatId); if (!b) continue;
    const a = (k / n) * Math.PI * 2 + 0.4; b.x = x + Math.cos(a) * (70 + k * 20); b.z = z + Math.sin(a) * (70 + k * 20); b.vx = b.vz = 0; k++;
  }
  console.info(`[bench] pulled ${k} patrol boats alongside`);
}
