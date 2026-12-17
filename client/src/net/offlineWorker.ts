/**
 * OWNER: gameplay worker (play7). The solo / offline GameServer in a Web Worker: the same server code as Node and as
 * the old in-page loopback, off the render thread (its sim, pirate AI and snapshot garbage no longer cost frames).
 *
 * Protocol (structured-clone messages; game messages are the wire JSON strings, so nothing is shared by reference):
 *   main → worker: init { opts, profiles, toks } · connect { cid } · msg { cid, s } · close { cid } · gather { x, z, n, rid } · stop
 *   worker → main: msg { cid, s } · closed { cid } · save { key, value }[] · ready · gathered { rid, k }
 * Persistence: the main thread hands over the saved profiles at init (localStorage isn't available in workers) and
 * writes back every save the server makes.
 */
import { GameServer, type PlayerStore, type Profile } from '../../../server/src/game';
import { encode, decodeClient, type ServerMsg } from '@shared/protocol';

export type ToWorker =
  | { t: 'init'; opts: { pirates: boolean }; profiles: Record<string, string>; toks: Record<string, string> }
  | { t: 'connect'; cid: number } | { t: 'msg'; cid: number; s: string } | { t: 'close'; cid: number }
  | { t: 'gather'; x: number; z: number; n: number; rid: number } | { t: 'stop' };
export type FromWorker =
  | { t: 'msg'; cid: number; s: string } | { t: 'closed'; cid: number } | { t: 'save'; kv: [string, string][] }
  | { t: 'ready' } | { t: 'gathered'; rid: number; k: number };

const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);

class WorkerStore implements PlayerStore {
  private profiles = new Map<string, Profile>();
  private toks = new Map<string, string>();
  constructor(profiles: Record<string, string>, toks: Record<string, string>) {
    for (const [id, s] of Object.entries(profiles)) { try { this.profiles.set(id, JSON.parse(s) as Profile); } catch { /* skip */ } }
    for (const [t, id] of Object.entries(toks)) this.toks.set(t, id);
  }
  load(id: string): Profile | null { const p = this.profiles.get(id); return p ? structuredClone(p) : null; }
  findByToken(token: string): Profile | null {
    for (const p of this.profiles.values()) if (p.token === token) return structuredClone(p);
    const id = this.toks.get(token); return id ? this.load(id) : null;
  }
  save(p: Profile): void {
    const kv: [string, string][] = [];
    if (p.token) { this.toks.set(p.token, p.id); kv.push([`saltwake.tok.${p.token}`, p.id]); }
    this.profiles.set(p.id, structuredClone(p)); kv.push([`saltwake.profile.${p.id}`, JSON.stringify(p)]);
    post({ t: 'save', kv });
  }
}

let server: GameServer | null = null;
const conns = new Map<number, ReturnType<GameServer['connect']>>();

self.onmessage = (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  switch (m.t) {
    case 'init':
      server = new GameServer({ store: new WorkerStore(m.profiles, m.toks), allowDebug: true, log: (s) => console.info(`[offline] ${s}`), pirates: m.opts.pirates });
      server.start(); post({ t: 'ready' });
      return;
    case 'connect': {
      if (!server) return; const cid = m.cid;
      conns.set(cid, server.connect({ send: (sm: ServerMsg) => post({ t: 'msg', cid, s: encode(sm) }), close: () => post({ t: 'closed', cid }) }));
      return;
    }
    case 'msg': { const h = conns.get(m.cid); const cm = decodeClient(m.s); if (h && cm) h.message(cm); return; }
    case 'close': { const h = conns.get(m.cid); conns.delete(m.cid); h?.close(); return; }
    case 'gather': { // perf bench: pull pirate patrol boats alongside (x, z)
      let k = 0; const srv = server; const pats = srv?.pirates?.patrols ?? [];
      for (const pb of pats) {
        if (!srv || k >= m.n) break;
        const b = srv.world.boats.get(pb.boatId); if (!b) continue;
        const a = (k / m.n) * Math.PI * 2 + 0.4; b.x = m.x + Math.cos(a) * (70 + k * 20); b.z = m.z + Math.sin(a) * (70 + k * 20); b.vx = b.vz = 0;
        k++;
      }
      post({ t: 'gathered', rid: m.rid, k });
      return;
    }
    case 'stop': server?.stop(); server = null; conns.clear(); return;
  }
};
