/** OWNER: gameplay worker. Node persistence: server/data/players/<id>.json with atomic writes (tmp + rename). */
import fs from 'node:fs';
import path from 'node:path';
import type { PlayerStore, Profile } from './game';

export class FileStore implements PlayerStore {
  private dir: string;
  private pending = new Map<string, Profile>();
  private writing = false;
  /** token → profile id (built by scanning the profile files once; kept up to date on save). */
  private tokens = new Map<string, string>();

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'players');
    fs.mkdirSync(this.dir, { recursive: true });
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      try { const raw = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8')) as Partial<Profile>; if (raw?.token && raw.id) this.tokens.set(String(raw.token), String(raw.id)); } catch { /* skip corrupt */ }
    }
  }

  findByToken(token: string): Profile | null {
    const id = this.tokens.get(token);
    if (id) return this.load(id);
    // Legacy profiles (round 1) were keyed by the client-chosen token itself and have no secret yet.
    const legacy = this.load(token);
    return legacy && !legacy.token ? legacy : null;
  }

  private file(id: string): string { return path.join(this.dir, `${id.replace(/[^a-z0-9-]/gi, '')}.json`); }

  load(id: string): Profile | null {
    const queued = this.pending.get(id); if (queued) return structuredClone(queued);
    try {
      const raw = JSON.parse(fs.readFileSync(this.file(id), 'utf8')) as Partial<Profile>;
      if (!raw || raw.id !== id) return null;
      return {
        id, name: String(raw.name ?? 'Sailor'), home: String(raw.home ?? ''),
        stash: Array.isArray(raw.stash) ? raw.stash : [], boats: Array.isArray(raw.boats) && raw.boats.length ? raw.boats : ['raft'],
        created: Number(raw.created) || Date.now(), lastSeen: Number(raw.lastSeen) || Date.now(),
        ...(raw.token ? { token: String(raw.token) } : {}),
        ...(raw.stats ? { stats: raw.stats } : {}),
      };
    } catch { return null; }
  }

  save(p: Profile): void {
    if (p.token) this.tokens.set(p.token, p.id);
    this.pending.set(p.id, structuredClone(p));
    void this.flush();
  }

  /** Write queued profiles one at a time: write tmp file, fsync, rename over the target. */
  async flush(): Promise<void> {
    if (this.writing) return;
    this.writing = true;
    try {
      while (this.pending.size) {
        const [id, p] = this.pending.entries().next().value as [string, Profile];
        this.pending.delete(id);
        const target = this.file(id); const tmp = `${target}.${process.pid}.tmp`;
        try {
          const fh = await fs.promises.open(tmp, 'w');
          try { await fh.writeFile(JSON.stringify(p, null, 2)); await fh.sync(); } finally { await fh.close(); }
          await fs.promises.rename(tmp, target);
        } catch (e) { console.error(`[persist] failed to save ${id}:`, e); }
      }
    } finally { this.writing = false; }
  }

  /** Synchronous flush for shutdown. */
  flushSync(): void {
    for (const [id, p] of this.pending) {
      const target = this.file(id); const tmp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(p, null, 2)); fs.renameSync(tmp, target);
    }
    this.pending.clear();
  }
}
