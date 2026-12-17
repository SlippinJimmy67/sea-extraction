/**
 * OWNER: gameplay worker. Node persistence: server/data/players/<id>.json with atomic writes (tmp + rename).
 * econ5: rollback safety —
 *  - daily snapshots: the first save of each UTC day (and server start) copies players/ to backups/<YYYY-MM-DD>/;
 *    the last BACKUP_DAYS days are kept, older ones deleted;
 *  - an append-only ledger (ledger.jsonl: one JSON object per line) of raids, crafts, dockyard trades, contract
 *    claims and boat claims, so a bad raid take or a craft dupe can be traced and rolled back by hand.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LedgerEntry, PlayerStore, Profile } from './game';

/** Daily profile snapshots kept. */
export const BACKUP_DAYS = 7;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export class FileStore implements PlayerStore {
  private dir: string;
  private pending = new Map<string, Profile>();
  private writing = false;
  /** token → profile id (built by scanning the profile files once; kept up to date on save). */
  private tokens = new Map<string, string>();

  private root: string;
  private backupDir: string;
  private ledgerFile: string;
  private snapDay = '';
  /** Clock (tests skew it to cross days). */
  now: () => number = () => Date.now();

  constructor(dataDir: string, clock?: () => number) {
    if (clock) this.now = clock;
    this.root = dataDir;
    this.dir = path.join(dataDir, 'players');
    this.backupDir = path.join(dataDir, 'backups');
    this.ledgerFile = path.join(dataDir, 'ledger.jsonl');
    fs.mkdirSync(this.dir, { recursive: true });
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      try { const raw = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8')) as Partial<Profile>; if (raw?.token && raw.id) this.tokens.set(String(raw.token), String(raw.id)); } catch { /* skip corrupt */ }
    }
    this.snapshot();
  }

  /** econ5: today's snapshot of players/ (once per UTC day) + rotation to the last BACKUP_DAYS days. */
  snapshot(): void {
    const day = dayOf(this.now()); if (day === this.snapDay) return;
    this.snapDay = day;
    try {
      if (!fs.readdirSync(this.dir).some((f) => f.endsWith('.json'))) return; // nothing to back up yet
      const dst = path.join(this.backupDir, day);
      if (!fs.existsSync(dst)) {
        fs.mkdirSync(dst, { recursive: true });
        for (const f of fs.readdirSync(this.dir)) if (f.endsWith('.json')) fs.copyFileSync(path.join(this.dir, f), path.join(dst, f));
      }
      const days = fs.readdirSync(this.backupDir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
      for (const d of days.slice(0, Math.max(0, days.length - BACKUP_DAYS))) fs.rmSync(path.join(this.backupDir, d), { recursive: true, force: true });
    } catch (e) { console.error('[persist] snapshot failed:', e); }
  }
  /** econ5: snapshot days on disk (tests / admin). */
  backups(): string[] { try { return fs.readdirSync(this.backupDir).sort(); } catch { return []; } }

  /** econ5: append one ledger line (raids, crafts, trades). Synchronous append: never lost on a crash after it. */
  ledger(e: LedgerEntry): void {
    try { fs.appendFileSync(this.ledgerFile, `${JSON.stringify({ t: this.now(), ...e })}\n`); } catch (err) { if (!this.closed) console.error('[persist] ledger append failed:', err); }
  }
  ledgerPath(): string { return this.ledgerFile; }
  dataDir(): string { return this.root; }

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
        // prog3: progression state + schema (migrated on join by shared/progression.ts migrateProfile)
        ...(raw.prog ? { prog: raw.prog } : {}), ...(raw.schema ? { schema: Number(raw.schema) } : {}),
      };
    } catch { return null; }
  }

  save(p: Profile): void {
    if (p.token) this.tokens.set(p.token, p.id);
    if (dayOf(this.now()) !== this.snapDay) this.snapshot(); // econ5: first save of a new day snapshots yesterday's state
    this.pending.set(p.id, structuredClone(p));
    this.ver.set(p.id, (this.ver.get(p.id) ?? 0) + 1);
    this.pendingVer.set(p.id, this.ver.get(p.id)!);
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
        const myVer = this.pendingVer.get(id) ?? 0;
        this.inflight = p; this.inflightVer = myVer;
        const target = this.file(id); const tmp = `${target}.${process.pid}.${this.seq++}.tmp`;
        try {
          const fh = await fs.promises.open(tmp, 'w');
          try { await fh.writeFile(JSON.stringify(p, null, 2)); await fh.sync(); } finally { await fh.close(); }
          // flushSync may have written a newer version meanwhile: never let an older async write land on top.
          if ((this.written.get(id) ?? -1) > myVer) { await fs.promises.unlink(tmp).catch(() => {}); }
          else { await fs.promises.rename(tmp, target); this.written.set(id, myVer); }
        } catch (e) { if (!this.closed) console.error(`[persist] failed to save ${id}:`, e); }
        this.inflight = null;
      }
    } finally { this.writing = false; }
  }
  private inflight: Profile | null = null;
  private inflightVer = 0;
  private ver = new Map<string, number>();
  private pendingVer = new Map<string, number>();
  private written = new Map<string, number>();
  private seq = 0;
  private closed = false;

  /** Synchronous flush for shutdown. */
  flushSync(): void {
    // An async write may be mid-flight: write its profile too (unless a newer one is pending), with unique tmp names.
    const all = new Map<string, [Profile, number]>();
    if (this.inflight) all.set(this.inflight.id, [this.inflight, this.inflightVer]);
    for (const [id, p] of this.pending) all.set(id, [p, this.pendingVer.get(id) ?? 0]);
    for (const [id, [p, v]] of all) {
      const target = this.file(id); const tmp = `${target}.${process.pid}.${this.seq++}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(p, null, 2)); fs.renameSync(tmp, target);
      this.written.set(id, v + 0.5); // newer than the in-flight write of version v
    }
    this.pending.clear();
  }
  /** Flush and stop logging late async failures (shutdown). */
  close(): void { this.flushSync(); this.closed = true; }
}
