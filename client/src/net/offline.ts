/** OWNER: gameplay worker. In-browser server for ?offline=1 / single player (same GameServer code as Node). */
import { GameServer, type PlayerStore, type Profile } from '../../../server/src/game';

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

let server: GameServer | null = null;
export function getOfflineServer(): GameServer {
  if (!server) {
    // [bots] Pirates on in solo play (?pirates=0 turns them off); autotests other than pirates / patrol run without them.
    const q = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
    const at = q.get('autotest');
    const pirates = q.get('pirates') !== '0' && (!at || at === 'pirates' || at === 'patrol' || at === 'cave_den' || (at === 'cave_at' && q.get('pirates') === '1') || at === 'barge') // events6: the barge crew // cave4: the den fight;
    server = new GameServer({ store: new LocalStore(), allowDebug: true, log: (s) => console.info(`[offline] ${s}`), pirates });
    server.start();
  }
  return server;
}
export function stopOfflineServer(): void { server?.stop(); server = null; }
