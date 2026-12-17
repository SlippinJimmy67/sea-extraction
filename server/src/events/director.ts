/**
 * OWNER: events worker (events6). EventDirector: server-authoritative world events that make players converge
 * (shared/events.ts has the data, tuning and geometry).
 *
 *  - Schedules 1-2 concurrent events every ~6-10 min (interval and concurrency scale with the human count; solo play
 *    gets them too), announces each by radio to everyone, and keeps a small event list every client mirrors (`wev`).
 *  - Runs each event's lifecycle (barge sinking, drop landing + 8 s pry-open channel, buoy opening / closing, squall
 *    crossing + wash-up crates) and the heavy-cargo flare rule.
 *  - Talks to the game only through `EventHost` (server/src/game.ts eventHost()); nothing is persisted.
 */
import { SIM_HZ } from '../../../shared/sim/types';
import { BTN } from '../../../shared/sim/types';
import { setSquall, type SquallState } from '../../../shared/waves';
import {
  EVENT_TUNING, BARGE, DROP, BUOY, SQUALL, FLARE, EVENT_NAMES, placeName, maxConcurrentEvents, homeDistance, bargeSites, beachSites, buoySites, makeSquall,
  squallCentre, beachesNearTrack, bargeToWorld, syncEventColliders, type EventKind, type WorldEventView, type RadioCall, type BeachSite,
} from '../../../shared/events';
import { squallStrength } from '../../../shared/waves';
import type { ServerMsg } from '../../../shared/protocol';
import type { ContainerKind } from '../../../shared/sim/lootSpots';
import type { BotRole } from '../../../shared/pois';
import { mulberry } from '../loot';

export interface EventHuman { pid: number; name: string; x: number; y: number; z: number; boat: number; dead: boolean; }
export interface EventHost {
  tick(): number;
  humans(): EventHuman[];
  /** Cargo value a player hauls (bag + own boat hold while aboard; equipment excluded). */
  cargoValue(pid: number): number;
  send(pid: number, m: ServerMsg): void;
  sendAll(m: ServerMsg): void;
  /** A loot container that never respawns (removed by the director). */
  addContainer(kind: ContainerKind, tier: number, x: number, y: number, z: number, yaw: number, name: string, island: string): number;
  removeContainer(id: number): void;
  /** Open container `id` for player pid (the drop winner sees the loot at once). */
  openFor(pid: number, id: number): void;
  /** Remove loot sacks lying inside a world-space rectangle (barge deck) → count. */
  removeSacksIn(x: number, z: number, yaw: number, hx: number, hz: number, yMin: number): number;
  /** Pirate crew (null when pirates are off). */
  guards: {
    spawn(key: string, tier: number, plan: { role: BotRole; x: number; y: number; z: number; face: number }[], bounds: [number, number, number, number]): unknown;
    dismiss(g: unknown): void;
    alive(g: unknown): number;
    /** Pirate patrol boats keep out of this zone (squall). */
    setHazard(f: ((x: number, z: number) => boolean) | null): void;
  } | null;
  log(s: string): void;
}

export interface EventOptions {
  /** Scheduling on (tests can drive events by hand). Default true. */
  schedule: boolean;
  seed: number;
}

interface Live {
  view: WorldEventView;
  /** barge: container ids + guard garrison; drop: container id once claimed. */
  conts: number[];
  guards: unknown;
  /** drop: pry-open progress (ticks) per player. */
  pry: Map<number, number>;
  site?: number;
  warned?: boolean;
  washed?: boolean;
}

const TICK = 1 / SIM_HZ;

export class EventDirector {
  readonly opts: EventOptions;
  readonly live = new Map<number, Live>();
  private nextId = 1;
  private nextAt = -1;
  private rng: () => number;
  private dirty = true;
  /** Heavy-cargo state per player: tick it crossed the threshold, tick of the last flare. */
  private heavy = new Map<number, { since: number; last: number; streak: number }>();
  /** Held USE (from the input stream) per player, for the drop channel. */
  private holding = new Map<number, boolean>();
  /** Recent sites per kind (avoid repeats). */
  private recent: Record<string, number[]> = {};
  /** Diagnostics for tests. */
  readonly stats = { started: 0, ended: 0, flares: 0, extracted: 0, sunk: 0, washed: 0, lostCrates: 0 };

  constructor(private host: EventHost, opts: Partial<EventOptions> = {}) {
    this.opts = { schedule: true, seed: 0x5eed, ...opts };
    this.rng = mulberry(this.opts.seed);
  }

  get time(): number { return this.host.tick() * TICK; }
  list(): WorldEventView[] { return [...this.live.values()].map((l) => ({ ...l.view, ...(l.view.sq ? { sq: { ...l.view.sq } } : {}) })); }

  // ───────────────────────── per tick ─────────────────────────
  step(): void {
    const t = this.time; const tick = this.host.tick();
    if (this.opts.schedule && tick % SIM_HZ === 0) this.schedule(t);
    for (const l of [...this.live.values()]) this.advance(l, t);
    for (const l of this.live.values()) if (l.view.kind === 'drop' && l.view.state === 'active') this.pryTick(l);
    if (tick % 30 === 0) this.flares(t);
    if (this.radioQ.length && tick % 10 === 0) this.flushRadio(); // play7
    if (this.dirty) { this.dirty = false; this.broadcast(); }
  }

  /** The current list to a player who just joined (and the squall state their waves need). */
  joined(pid: number): void { this.host.send(pid, { t: 'wev', list: this.list() }); }
  left(pid: number): void { this.heavy.delete(pid); this.holding.delete(pid); }

  private broadcast(radio?: RadioCall[]): void { this.host.sendAll({ t: 'wev', list: this.list(), ...(radio ? { radio } : {}) }); }
  /** play7: radio calls go out one at a time, `radioGapS` apart (several events starting together no longer spam). */
  private radio(kind: RadioCall['kind'], text: string): void { this.radioQ.push({ kind, text }); this.flushRadio(); }
  private radioQ: RadioCall[] = [];
  private radioAt = -1e9;
  private flushRadio(): void {
    const t = this.time;
    if (!this.radioQ.length || t < this.radioAt) return;
    this.radioAt = t + EVENT_TUNING.radioGapS;
    this.host.sendAll({ t: 'wev', radio: [this.radioQ.shift()!] });
  }
  /** Radio wording of an event's place (bearing spelled out). */
  private said(v: { x: number; z: number; kind?: string; sq?: { x0: number; z0: number } }): string { return v.sq ? placeName(v.sq.x0 * 0.85, v.sq.z0 * 0.85, true) : placeName(v.x, v.z, true); }

  // ───────────────────────── scheduling ─────────────────────────
  private schedule(t: number): void {
    const humans = this.host.humans().length;
    if (!humans) return;
    if (this.nextAt < 0) { this.nextAt = t + EVENT_TUNING.firstDelayS; return; }
    if (t < this.nextAt) return;
    const k = Math.min(1, Math.max(0, (humans - 1) / 7));
    const [a, b] = EVENT_TUNING.intervalS;
    this.nextAt = t + a + (b - a) * k + (this.rng() * 2 - 1) * EVENT_TUNING.jitterS;
    const cap = maxConcurrentEvents(humans); // play7: 1 / 2 / 3 by player count
    // Start one, and with a crowd a second one far from it (two hot spots split the lobby).
    for (let n = 0; n < cap; n++) {
      const scheduled = [...this.live.values()].filter((l) => l.view.kind !== 'flare' && !(l.view.kind === 'drop' && l.view.who === 'wash')).length;
      if (scheduled >= cap) break;
      const kind = this.pickKind();
      if (!kind) break;
      this.start(kind);
    }
  }
  private pickKind(): Exclude<EventKind, 'flare'> | null {
    const busy = new Set([...this.live.values()].map((l) => l.view.kind));
    const opts = (Object.entries(EVENT_TUNING.weights) as [Exclude<EventKind, 'flare'>, number][]).filter(([k]) => !busy.has(k));
    const total = opts.reduce((s, [, w]) => s + w, 0); if (!total) return null;
    let r = this.rng() * total; for (const [k, w] of opts) { if ((r -= w) < 0) return k; }
    return opts[opts.length - 1][0];
  }
  /**
   * Pick a site index far from other live events and not used recently.
   * play7: sites closer than `homeClear` to any homestead, or than `minSeparation` to another live event, lose to
   * any site that is clear (they're only used when the map leaves nothing else). Debug / autotest starts (`near`)
   * take the closest site that keeps `minSpacing` from the other live events, so a chart full of debug events
   * still shows them spread out.
   */
  private pickSite<T extends { x: number; z: number }>(kind: string, sites: T[], near?: { x: number; z: number; maxD: number }): number {
    if (!sites.length) return -1;
    const others = [...this.live.values()].map((l) => l.view).filter((v) => v.kind !== 'flare' && !(v.kind === 'drop' && v.who === 'wash'));
    const recent = this.recent[kind] ?? [];
    let best = -1, bestS = -Infinity;
    for (let i = 0; i < sites.length; i++) {
      const s = sites[i];
      if (near && Math.hypot(s.x - near.x, s.z - near.z) > near.maxD) continue;
      let crowd = 0, tooClose = false;
      for (const o of others) {
        const [ox, oz] = o.sq ? squallCentre(o.sq, Math.max(this.time, o.sq.t0)) : [o.x, o.z];
        const d = Math.hypot(ox - s.x, oz - s.z);
        if (d < EVENT_TUNING.minSpacing) tooClose = true;
        if (d < EVENT_TUNING.minSeparation) crowd++;
      }
      let score: number;
      if (near) score = -Math.hypot(s.x - near.x, s.z - near.z) - (tooClose ? 1e5 : 0); // debug / tests: the closest clear site
      else {
        const homeD = homeDistance(s.x, s.z);
        score = this.rng() * 100 - (recent.includes(i) ? 400 : 0) - crowd * 1000 - (tooClose ? 4000 : 0)
          - (homeD < EVENT_TUNING.homeClear ? 2000 + (EVENT_TUNING.homeClear - homeD) * 4 : 0);
      }
      if (score > bestS) { bestS = score; best = i; }
    }
    if (best >= 0) { recent.push(best); if (recent.length > 3) recent.shift(); this.recent[kind] = recent; }
    return best;
  }

  /** Start an event now. `near`: debug / autotests (closest site to that point). Returns its id (0 = no site). */
  start(kind: Exclude<EventKind, 'flare'>, near?: { x: number; z: number }): number {
    const t = this.time; const id = this.nextId++;
    const n = near ? { ...near, maxD: Infinity } : undefined;
    let l: Live | null = null;
    if (kind === 'barge') {
      const sites = bargeSites(); const i = this.pickSite('barge', sites, n); if (i < 0) return 0;
      const s = sites[i];
      l = { view: { id, kind, state: 'active', name: EVENT_NAMES.barge, where: placeName(s.x, s.z), x: s.x, y: BARGE.deck, z: s.z, yaw: s.yaw, r: BARGE.hz, tA: t, t0: t, t1: t + BARGE.lifeS }, conts: [], guards: null, pry: new Map(), site: i };
      this.spawnBarge(l);
      this.radio('barge', `Derelict supply barge drifting ${this.said(l.view)}. Crates on deck and a pirate crew aboard. She's taking water, ${Math.round(BARGE.lifeS / 60)} minutes before she goes down.`);
    } else if (kind === 'drop') {
      const sites = beachSites(); const i = this.pickSite('drop', sites, n); if (i < 0) return 0;
      const s = sites[i];
      l = { view: { id, kind, state: 'incoming', name: EVENT_NAMES.drop, where: placeName(s.x, s.z), x: s.x, y: s.y, z: s.z, yaw: s.yaw, r: DROP.reach, tA: t, t0: t + DROP.fallS, t1: t + DROP.fallS + DROP.lifeS }, conts: [], guards: null, pry: new Map(), site: i };
      this.radio('drop', `Red flare ${this.said(l.view)}: a smugglers' drop is coming down. First to pry it open takes it.`);
    } else if (kind === 'buoy') {
      const sites = buoySites(); const i = this.pickSite('buoy', sites, n); if (i < 0) return 0;
      const s = sites[i];
      l = { view: { id, kind, state: 'incoming', name: EVENT_NAMES.buoy, where: placeName(s.x, s.z), x: s.x, y: 0, z: s.z, yaw: 0, r: BUOY.r, tA: t, t0: t + BUOY.leadS, t1: t + BUOY.leadS + BUOY.openS }, conts: [], guards: null, pry: new Map(), site: i };
      this.radio('buoy', `Extraction buoy lighting up ${this.said(l.view)} in ${BUOY.leadS} seconds. Open for ${BUOY.openS} seconds, anyone can bank their haul there.`);
    } else if (kind === 'squall') {
      let sq = makeSquall(this.rng, t + SQUALL.leadS);
      if (near) { // debug: put the cell's track through `near`, arriving about 25 s after it builds
        const dx = sq.vx, dz = sq.vz; const lead = 25 + SQUALL.ramp * 0.5;
        sq = { ...sq, x0: Math.round(near.x - dx * lead), z0: Math.round(near.z - dz * lead), t1: sq.t0 + 240 };
      }
      l = { view: { id, kind, state: 'incoming', name: EVENT_NAMES.squall, where: placeName(sq.x0 * 0.85, sq.z0 * 0.85), x: sq.x0, y: 0, z: sq.z0, yaw: Math.atan2(sq.vx, sq.vz), r: sq.r, tA: t, t0: sq.t0, t1: sq.t1, sq }, conts: [], guards: null, pry: new Map() };
      setSquall(sq);
      this.host.guards?.setHazard((x, z) => this.inSquall(x, z, 60));
      const head = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][((Math.round(Math.atan2(sq.vx, -sq.vz) / (Math.PI / 4)) % 8) + 8) % 8];
      this.radio('squall', `Squall building ${this.said(l.view)}, moving ${head}. Heavy seas inside, patrols are running for cover. Wrecks will wash up behind it.`);
    }
    if (!l) return 0;
    this.live.set(id, l); this.stats.started++; this.dirty = true;
    this.host.log(`event ${kind} #${id} ${l.view.where}`);
    syncEventColliders(this.list());
    return id;
  }

  /** Is (x,z) inside (or within `margin` m of) the squall cell right now? */
  inSquall(x: number, z: number, margin = 0): boolean {
    for (const l of this.live.values()) {
      const sq = l.view.sq; if (!sq) continue; const t = this.time;
      if (t < sq.t0 || t > sq.t1) continue;
      const [cx, cz] = squallCentre(sq, t);
      if (Math.hypot(x - cx, z - cz) < sq.r + margin && (margin > 0 || squallStrength(x, z, t, sq) > 0)) return true;
    }
    return false;
  }

  // ───────────────────────── lifecycles ─────────────────────────
  private advance(l: Live, t: number): void {
    const v = l.view;
    switch (v.kind) {
      case 'barge':
        if (v.state === 'active' && t >= v.t1 - BARGE.sinkS) { v.state = 'sinking'; this.dirty = true; this.radio('barge', `The barge ${this.said(v)} is going down. One minute, then everything aboard is gone.`); }
        if (t >= v.t1) this.sinkBarge(l);
        return;
      case 'drop':
        if (v.state === 'incoming' && t >= v.t0) { v.state = 'active'; this.dirty = true; }
        if (t >= v.t1) {
          if (v.state !== 'claimed') this.radio('info', `The smugglers' drop ${this.said(v)} went unclaimed. The tide has it.`);
          this.end(l);
        }
        return;
      case 'buoy':
        if (v.state === 'incoming' && t >= v.t0) { v.state = 'active'; this.dirty = true; this.radio('buoy', `Extraction buoy ${this.said(v)} is open. ${BUOY.openS} seconds.`); }
        if (v.state === 'active' && t >= v.t1) { this.radio('info', `Buoy ${this.said(v)} has gone dark.`); this.end(l); }
        return;
      case 'squall':
        if (v.state === 'incoming' && t >= v.t0) { v.state = 'active'; this.dirty = true; }
        if (t >= v.t1) { this.washUp(l); this.end(l); }
        return;
      case 'flare':
        if (t >= v.t1) this.end(l);
        return;
    }
  }

  private end(l: Live): void {
    if (!this.live.has(l.view.id)) return;
    l.view.state = 'ended';
    for (const c of l.conts) this.host.removeContainer(c);
    if (l.guards && this.host.guards) this.host.guards.dismiss(l.guards);
    if (l.view.kind === 'squall') { setSquall(null); this.host.guards?.setHazard(null); }
    this.live.delete(l.view.id); this.stats.ended++; this.dirty = true;
    syncEventColliders(this.list());
  }

  // ── barge ──
  private spawnBarge(l: Live): void {
    const v = l.view;
    syncEventColliders([...this.list(), v]);
    for (const c of BARGE.crates) {
      const [x, z] = bargeToWorld(v.x, v.z, v.yaw, c.x, c.z);
      l.conts.push(this.host.addContainer(c.kind, c.tier, x, BARGE.deck, z, v.yaw + c.x * 0.3, c.tier >= 4 ? "Barge strongbox" : 'Barge cargo', 'sea'));
    }
    const g = this.host.guards;
    if (g) {
      const plan = BARGE.crew.map((m) => { const [x, z] = bargeToWorld(v.x, v.z, v.yaw, m.x, m.z); return { role: m.role as BotRole, x, y: BARGE.deck + m.y, z, face: v.yaw + Math.PI + m.x * 0.4 }; });
      const R = BARGE.hz + 10;
      l.guards = g.spawn(`ev:barge#${l.site ?? 0}`, 3, plan, [v.x - R, v.z - R, v.x + R, v.z + R]);
    }
  }
  private sinkBarge(l: Live): void {
    const v = l.view;
    // Anything still aboard is lost: crates (with whatever is left in them) and sacks on the deck.
    let lost = 0;
    for (const c of l.conts) { this.host.removeContainer(c); lost++; }
    l.conts = [];
    lost += this.host.removeSacksIn(v.x, v.z, v.yaw, BARGE.hx + 0.5, BARGE.hz + 6, BARGE.deck - 0.6);
    this.stats.sunk++; this.stats.lostCrates += lost;
    this.radio('info', `The barge ${this.said(v)} has gone under.`);
    this.end(l);
  }

  // ── drop: hold E 8 s within reach (damage / release resets) ──
  onInput(pid: number, btn: number): void { this.holding.set(pid, (btn & BTN.USE) !== 0); }
  onDamage(pid: number): void { for (const l of this.live.values()) if (l.pry.has(pid)) l.pry.set(pid, 0); }
  private pryTick(l: Live): void {
    const v = l.view;
    for (const h of this.host.humans()) {
      const near = !h.dead && !h.boat && Math.hypot(h.x - v.x, h.z - v.z) < DROP.reach && Math.abs(h.y - v.y) < 2.2;
      if (!near || !this.holding.get(h.pid)) { if (l.pry.has(h.pid)) l.pry.delete(h.pid); continue; }
      const n = (l.pry.get(h.pid) ?? 0) + 1; l.pry.set(h.pid, n);
      if (n >= DROP.searchS * SIM_HZ) { this.claimDrop(l, h); return; }
    }
  }
  /** The drop channel progress for a player (snapshot `act`), or null. */
  actionOf(pid: number): { p: number; what: string } | null {
    for (const l of this.live.values()) { const n = l.pry.get(pid); if (n) return { p: Math.min(1, n / (DROP.searchS * SIM_HZ)), what: 'drop' }; }
    return null;
  }
  private claimDrop(l: Live, h: EventHuman): void {
    const v = l.view; l.pry.clear();
    v.state = 'claimed'; v.who = h.name; v.t1 = this.time + DROP.claimedS; this.dirty = true;
    const id = this.host.addContainer('crate_military', DROP.tier, v.x, v.y, v.z, v.yaw, "Smugglers' drop", nearestIsland(v.x, v.z));
    l.conts.push(id);
    this.host.openFor(h.pid, id);
    this.radio('drop', `${h.name} cracked the smugglers' drop ${this.said(v)}.`);
  }

  // ── buoy extraction ──
  /** An open buoy within reach of (x, z) (for "Hold E to extract"), or null. */
  buoyAt(x: number, z: number): WorldEventView | null {
    for (const l of this.live.values()) { const v = l.view; if (v.kind === 'buoy' && v.state === 'active' && Math.hypot(x - v.x, z - v.z) <= v.r) return v; }
    return null;
  }
  onBuoyExtract(pid: number, name: string, value: number): void {
    this.stats.extracted++;
    const b = [...this.live.values()].find((l) => l.view.kind === 'buoy');
    if (b && value > 0) this.radio('buoy', `${name} banked a haul at the buoy ${this.said(b.view)}.`);
  }

  // ── squall wash-up ──
  private washUp(l: Live): void {
    const sq = l.view.sq; if (!sq || l.washed) return; l.washed = true;
    const beaches = beachesNearTrack(sq, SQUALL.washR);
    const picks: BeachSite[] = [];
    while (picks.length < SQUALL.washCrates && beaches.length) picks.push(beaches.splice(Math.floor(this.rng() * beaches.length), 1)[0]);
    if (!picks.length) return;
    const t = this.time;
    const places = new Set<string>();
    for (const b of picks) {
      const id = this.nextId++;
      const cont = this.host.addContainer('crate_wood', SQUALL.washTier, b.x, b.y, b.z, b.yaw, 'Storm-washed crate', b.island);
      const where = placeName(b.x, b.z); places.add(placeName(b.x, b.z, true));
      this.live.set(id, { view: { id, kind: 'drop', state: 'claimed', name: 'Storm-washed crate', where, x: b.x, y: b.y, z: b.z, yaw: b.yaw, r: 2, tA: t, t0: t, t1: t + SQUALL.washLifeS, who: 'wash' }, conts: [cont], guards: null, pry: new Map() });
      this.stats.washed++;
    }
    this.dirty = true;
    this.radio('squall', `The squall has blown through. Wreckage washing up ${[...places].slice(0, 2).join(' and ')}.`);
  }

  // ── heavy cargo flare ──
  private flares(t: number): void {
    const tick = this.host.tick();
    const seen = new Set<number>();
    for (const h of this.host.humans()) {
      seen.add(h.pid);
      const value = h.dead ? 0 : this.host.cargoValue(h.pid);
      let st = this.heavy.get(h.pid);
      if (value < FLARE.value) { if (st) this.heavy.delete(h.pid); continue; }
      if (!st) {
        st = { since: tick, last: -1e9, streak: 0 }; this.heavy.set(h.pid, st);
        this.host.send(h.pid, { t: 'wev', radio: [{ kind: 'flare', me: true, text: `Heavy cargo (${value}). Your smoke marks you on every chart once a minute until you bank it.` }] });
      }
      const due = st.last < 0 || st.streak === 0 ? st.since + FLARE.graceS * SIM_HZ : st.last + FLARE.everyS * SIM_HZ;
      if (tick < due) continue;
      st.last = tick; st.streak++;
      this.flare(h, value, st.streak === 1, t);
    }
    for (const pid of [...this.heavy.keys()]) if (!seen.has(pid)) this.heavy.delete(pid);
  }
  private flare(h: EventHuman, value: number, first: boolean, t: number): void {
    // One marker per carrier: refresh it.
    for (const l of this.live.values()) if (l.view.kind === 'flare' && l.view.pid === h.pid) { this.live.delete(l.view.id); }
    const id = this.nextId++;
    const where = placeName(h.x, h.z); const said = placeName(h.x, h.z, true);
    this.live.set(id, { view: { id, kind: 'flare', state: 'active', name: EVENT_NAMES.flare, where, x: Math.round(h.x), y: Math.round(h.y * 10) / 10, z: Math.round(h.z), yaw: 0, r: 0, tA: t, t0: t, t1: t + FLARE.showS, pid: h.pid, who: h.name }, conts: [], guards: null, pry: new Map() });
    this.stats.flares++; this.dirty = true;
    if (first) for (const o of this.host.humans()) if (o.pid !== h.pid) this.host.send(o.pid, { t: 'wev', radio: [{ kind: 'flare', text: `Red smoke ${said}. Someone's hauling heavy cargo (about ${Math.round(value / 50) * 50}).` }] });
  }

  /** Tests / debug: move an event's clock `s` seconds ahead (its times shift earlier). */
  debugShift(id: number, sec: number): void {
    const l = this.live.get(id); if (!l) return; const v = l.view;
    v.tA -= sec; v.t0 -= sec; v.t1 -= sec;
    if (v.sq) { v.sq = { ...v.sq, t0: v.sq.t0 - sec, t1: v.sq.t1 - sec }; setSquall(v.sq); }
    this.dirty = true;
  }
  /** Remove everything (server shutdown / tests). */
  clear(): void { for (const l of [...this.live.values()]) this.end(l); setSquall(null); }
}

function nearestIsland(x: number, z: number): string {
  const s = beachSites(); let best = 'sea', bd = Infinity; for (const b of s) { const d = Math.hypot(b.x - x, b.z - z); if (d < bd) { bd = d; best = b.island; } }
  return best;
}
