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
  save(p: Profile): void {
    this.mem.set(p.id, structuredClone(p));
    try { localStorage.setItem(`saltwake.profile.${p.id}`, JSON.stringify(p)); } catch { /* ignore */ }
  }
}

let server: GameServer | null = null;
export function getOfflineServer(): GameServer {
  if (!server) {
    server = new GameServer({ store: new LocalStore(), allowDebug: true, log: (s) => console.info(`[offline] ${s}`) });
    server.start();
  }
  return server;
}
export function stopOfflineServer(): void { server?.stop(); server = null; }
