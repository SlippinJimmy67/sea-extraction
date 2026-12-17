/**
 * OWNER: perf6. Local-only playtest telemetry. Nothing is ever sent over the network.
 *
 * Writes one JSON-lines file per session to the desktop app's userData `playtest/` folder
 * (%APPDATA%\Saltwake\playtest\session-<date>.jsonl on Windows) through the preload bridge, and keeps the last lines
 * in localStorage (`saltwake.playtest`) as a fallback (browser builds: Settings → Game → "Download log").
 *
 * Lines ({ t: seconds since session start, ev: type, ... }):
 *   session_start   version, platform, GPU name / class, auto preset, screen, dpr, cores, memory
 *   quality         preset / render scale changes (manual, auto drop, dynamic resolution)
 *   game_start / game_end   transport (local / ws), playtime in that game
 *   first           first extraction / first craft / first skiff of this session (seconds since session start and
 *                   since the first game started)
 *   extract         trip value, item count
 *   craft           recipe
 *   boat            boat bought / claimed (type)
 *   death           cause (pirate role / player / world), killer id, headshot, on a boat, area, x/z
 *   raid            raidAlert / raidStart / raidEnd (result, value, my role)
 *   fps             every 5 min and at the end: per-area frame-time percentiles (p50/p95/p99 ms), fps, minutes,
 *                   hitches (> 100 ms), for menu / homestead / open_sea / each island / cave
 *   error           window.onerror / unhandled rejections / WebGL context loss (message, source:line, stack head)
 *   session_end     session length, totals
 */
import type { Game } from './game/game';
import type { GameEvent } from '@shared/protocol';
import type { ProgEvent } from '@shared/progression';

interface Bridge {
  appendPlaytest?: (name: string, text: string) => Promise<void>;
  writePlaytestFile?: (name: string, text: string) => Promise<string>;
  openPlaytestFolder?: () => Promise<string>;
  version?: string; platform?: string;
}
const bridge = (): Bridge | undefined => (window as unknown as { saltwake?: Bridge }).saltwake;

const LS_KEY = 'saltwake.playtest';
const LS_MAX = 400_000; // chars kept in localStorage
// frame-time histogram: 1 ms bins up to 100 ms, then one overflow bin
const BINS = 101;

class AreaHist {
  bins = new Uint32Array(BINS); n = 0; sec = 0; hitches = 0;
  add(ms: number): void { this.bins[Math.min(BINS - 1, Math.floor(ms))]++; this.n++; this.sec += ms / 1000; if (ms > 100) this.hitches++; }
  pct(p: number): number { const target = this.n * p; let acc = 0; for (let i = 0; i < BINS; i++) { acc += this.bins[i]; if (acc >= target) return i + 0.5; } return BINS; }
  summary() { return { min: +(this.sec / 60).toFixed(2), fps: this.sec ? +(this.n / this.sec).toFixed(1) : 0, p50: this.pct(0.5), p95: this.pct(0.95), p99: this.pct(0.99), hitches: this.hitches }; }
}

class Telemetry {
  readonly file: string;
  private t0 = performance.now();
  private buf: string[] = [];
  private areas = new Map<string, AreaHist>();
  private firsts: Record<string, number> = {};
  private gameT0 = -1; private gameT = 0;
  private game: Game | null = null; private lastTrip: unknown = null;
  private counts = { deaths: 0, extracts: 0, crafts: 0, raids: 0, errors: 0, games: 0 };
  private started = false;
  private fpsT = 0;
  private lastHit = new Map<number, { by: number; head: boolean; boat: boolean }>();

  constructor() {
    const d = new Date(); const pad = (n: number) => String(n).padStart(2, '0');
    this.file = `session-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.jsonl`;
  }

  get canOpenFolder(): boolean { return !!bridge()?.openPlaytestFolder; }
  private now(): number { return +((performance.now() - this.t0) / 1000).toFixed(1); }

  /** Start the session (once): environment info + error hooks + periodic flushes. */
  start(info: Record<string, unknown>): void {
    if (this.started) return; this.started = true;
    const b = bridge();
    const nav = navigator as Navigator & { deviceMemory?: number };
    this.log('session_start', { version: b?.version ?? 'web', platform: b?.platform ?? navigator.platform, screen: [screen.width, screen.height], dpr: devicePixelRatio, cores: navigator.hardwareConcurrency, memGB: nav.deviceMemory, ...info });
    addEventListener('error', (e) => this.error('error', e.message, `${(e.filename || '').split('/').pop()}:${e.lineno}:${e.colno}`, (e.error as Error | undefined)?.stack));
    addEventListener('unhandledrejection', (e) => { const r = e.reason as Error | string | undefined; this.error('rejection', typeof r === 'string' ? r : r?.message ?? String(r), '', typeof r === 'object' ? r?.stack : undefined); });
    setInterval(() => this.flush(), 10_000);
    addEventListener('beforeunload', () => this.end());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.flush(); });
  }

  private error(kind: string, msg: string, at: string, stack?: string): void {
    if (this.counts.errors > 200) return; // a loop of errors must not fill the disk
    this.counts.errors++;
    this.log('error', { kind, msg: String(msg).slice(0, 400), at, stack: stack ? stack.split('\n').slice(0, 6).join(' | ').slice(0, 800) : undefined });
  }
  /** Context loss and similar non-exception failures. */
  warn(kind: string, msg: string): void { this.error(kind, msg, ''); }

  log(ev: string, data: Record<string, unknown> = {}): void {
    const line = JSON.stringify({ t: this.now(), ev, ...data });
    this.buf.push(line);
    try {
      let s = (localStorage.getItem(LS_KEY) ?? '') + line + '\n';
      if (s.length > LS_MAX) s = s.slice(s.indexOf('\n', s.length - LS_MAX) + 1);
      localStorage.setItem(LS_KEY, s);
    } catch { /* quota / private mode */ }
  }

  /** Per frame: frame interval (ms) and the coarse area (perfHost.area). */
  frame(ms: number, area: string, dt: number): void {
    if (!this.started) return;
    let h = this.areas.get(area); if (!h) { h = new AreaHist(); this.areas.set(area, h); }
    h.add(ms);
    if (this.game) this.gameT += dt;
    this.fpsT += dt;
    if (this.fpsT > 300) { this.fpsT = 0; this.logFps(); }
  }

  private logFps(): void {
    const areas: Record<string, unknown> = {};
    for (const [k, h] of this.areas) if (h.n > 30) areas[k] = h.summary();
    this.log('fps', { areas });
  }

  /** Called every frame with the current game (null in the menu): hooks a new game's event streams. */
  watch(game: Game | null, transport = ''): void {
    if (game === this.game) {
      if (game) this.pollTrip(game);
      return;
    }
    if (this.game) this.log('game_end', { played: +this.gameT.toFixed(0) });
    this.game = game; this.gameT = 0;
    if (!game) return;
    this.counts.games++;
    if (this.gameT0 < 0) this.gameT0 = this.now();
    this.log('game_start', { transport });
    this.lastTrip = game.net.trip;
    const net = game.net;
    const te = net.takeEvents.bind(net);
    net.takeEvents = () => { const ev = te(); if (ev.length) this.onEvents(game, ev); return ev; };
    const tp = net.takeProgEvents.bind(net);
    net.takeProgEvents = () => { const ev = tp(); if (ev.length) this.onProg(ev); return ev; };
  }

  quality(data: Record<string, unknown>): void { this.log('quality', data); }

  private first(what: string): void {
    if (this.firsts[what] !== undefined) return;
    const t = this.now(); this.firsts[what] = t;
    this.log('first', { what, sinceSession: t, sinceFirstGame: +(t - Math.max(0, this.gameT0)).toFixed(1) });
  }

  private pollTrip(game: Game): void {
    const trip = game.net.trip;
    if (trip && trip !== this.lastTrip) {
      this.counts.extracts++;
      this.log('extract', { value: trip.value, items: trip.items.reduce((a, s) => a + s.n, 0), stashValue: trip.stashValue });
      this.first('extraction');
    }
    this.lastTrip = trip;
  }

  private onEvents(game: Game, evs: GameEvent[]): void {
    const me = game.net.myId;
    for (const e of evs) {
      if (e.e === 'hit' && e.tgt === me) this.lastHit.set(me, { by: e.by, head: e.head, boat: e.boat });
      else if (e.e === 'death' && e.id === me) {
        const hit = this.lastHit.get(me);
        const by = e.by || hit?.by || 0;
        const role = by ? game.net.botRoles.get(by) : undefined;
        const cause = !by || by === me ? 'world' : role ? `pirate_${role}` : 'player';
        this.counts.deaths++;
        this.log('death', { cause, killer: by || undefined, head: hit?.head ?? false, onBoat: hit?.boat ?? false, area: areaOf(e.x, e.z), x: Math.round(e.x), y: Math.round(e.y), z: Math.round(e.z) });
        this.lastHit.delete(me);
      }
    }
  }

  private onProg(evs: ProgEvent[]): void {
    for (const e of evs) {
      if (e.e === 'crafted') { this.counts.crafts++; this.log('craft', { recipe: e.recipe }); this.first('craft'); }
      else if (e.e === 'bought' || (e.e === 'boatClaimed' && e.mine)) {
        this.log('boat', { how: e.e, type: e.type });
        if (e.type === 'skiff') this.first('skiff');
      } else if (e.e === 'raidAlert' || e.e === 'raidStart' || e.e === 'raidEnd') {
        if (e.e === 'raidStart') this.counts.raids++;
        this.log('raid', { ...e });
      }
    }
  }

  /** Append buffered lines to the session file (desktop app). */
  flush(): void {
    if (!this.buf.length) return;
    const b = bridge(); const text = this.buf.join('\n') + '\n';
    if (b?.appendPlaytest) { this.buf = []; b.appendPlaytest(this.file, text).catch(() => { /* keep going: localStorage still has it */ }); }
    else this.buf = [];
  }

  end(): void {
    if (!this.started) return;
    if (this.game) this.log('game_end', { played: +this.gameT.toFixed(0) });
    this.logFps();
    this.log('session_end', { length: this.now(), ...this.counts, firsts: this.firsts });
    this.flush();
  }

  /** Settings button: open the folder (desktop) or download the localStorage copy (browser). */
  async openFolder(): Promise<void> {
    this.flush();
    const b = bridge();
    if (b?.openPlaytestFolder) { await b.openPlaytestFolder(); return; }
    let text = ''; try { text = localStorage.getItem(LS_KEY) ?? ''; } catch { /* ignore */ }
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/x-ndjson' })); a.download = 'saltwake-playtest.jsonl';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
}

/** Area names (set by main from perfHost.areaAt; kept here as a hook to avoid importing render code). */
let areaOf: (x: number, z: number) => string = () => '';
export function setAreaResolver(f: (x: number, z: number) => string): void { areaOf = f; }

export const telemetry = new Telemetry();
