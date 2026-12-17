/**
 * OWNER: events worker (events6). World events: data, tuning and pure geometry shared by the server director
 * (server/src/events/director.ts), the client views (client/src/game/events*.ts, client/src/ui/events*.ts) and tests.
 *
 * Everything here is deterministic. The server owns the event list and broadcasts it as `wev` messages
 * (shared/protocol.ts); the client only draws what it is told, and registers the same barge colliders
 * (`syncEventColliders`) so prediction walks on the deck the server simulates.
 *
 * Events:
 *  - barge   a derelict supply barge drifts into a sea lane: tier 3/4 crates on deck, a pirate crew aboard; it sinks
 *            after BARGE.lifeS (crates and anything left on the deck are lost).
 *  - drop    a smugglers' crate under a red flare lands on a beach: the first to pry it open (hold E 8 s, interrupted by
 *            damage or letting go) gets tier-4 loot.
 *  - buoy    a neutral extraction buoy opens mid-map for 90 s: anyone can unload to their stash there.
 *  - squall  a storm cell crosses the map: rougher sea inside (shared/waves.ts squall), rain / dark sky / lightning on the
 *            client, pirate patrols steer clear; when it has passed, wreckage washes up crates on the beaches it hit.
 *  - flare   (rule, not scheduled) a player hauling cargo worth more than FLARE.value throws red smoke every 60 s.
 */
import { ISLANDS, sampleHeight, BOUNDARY_RADIUS, islandAt } from './world';
import { setDynamicColliders, clearDynamicColliders, structureGround, bodyBlocked } from './sim/staticWorld';
import { LOOT_SPOTS, type StaticCollider } from './pois';
import type { SquallState } from './waves';

export type EventKind = 'barge' | 'drop' | 'buoy' | 'squall' | 'flare';
/** incoming: announced, not there / not open yet. active: live. sinking: barge's last minute. claimed: drop opened. */
export type EventState = 'incoming' | 'active' | 'sinking' | 'claimed' | 'ended';

export interface WorldEventView {
  id: number; kind: EventKind; state: EventState;
  /** Display name and place ("Supply barge", "east of Palm Cay"). */
  name: string; where: string;
  /** Marker position (squall: the cell centre at t0; use squallCentre()). y: ground / deck height. */
  x: number; y: number; z: number; yaw: number;
  /** Zone radius (m): buoy extraction radius, squall cell radius, barge half length, drop search reach. */
  r: number;
  /** World times (s, tick * SIM_DT): announced, starts (lands / opens / sails in), ends (sinks / closes / expires). */
  tA: number; t0: number; t1: number;
  /** squall: the wave cell (shared/waves.ts). */
  sq?: SquallState;
  /** flare: carrier id + name; drop: who claimed it. */
  pid?: number; who?: string;
  /** barge: seconds until the sinking warning starts (t1 - BARGE.sinkS). */
}
/** One radio announcement (subtitle + crackle). */
export interface RadioCall { kind: EventKind | 'info'; text: string; /** Private: only the recipient (heavy-cargo warning). */ me?: boolean; }

// ───────────────────────── tuning (all in one place) ─────────────────────────
export const EVENT_TUNING = {
  /** First event this long after the first player joins (s). */
  firstDelayS: 120,
  /** Interval between scheduling rounds (s): solo → full crew (8+ humans) lerps from the first to the second. */
  intervalS: [570, 360] as [number, number],
  /** ± random jitter on the interval (s). */
  jitterS: 60,
  /** Max concurrent scheduled events: 1 below `twoAt` humans, else 2. */
  twoAt: 4,
  /** Pick weights per kind. */
  weights: { barge: 3, drop: 3, buoy: 2, squall: 2 } as Record<'barge' | 'drop' | 'buoy' | 'squall', number>,
  /** A second concurrent event must be at least this far from the first (m). */
  minSeparation: 500,
  /** play7: events keep at least this far from every homestead (m), unless no site is left. */
  homeClear: 350,
  /** play7: hard floor between two live events, also for debug / autotest starts (m). */
  minSpacing: 350,
  /** play7: radio calls are queued at least this far apart (s). */
  radioGapS: 7,
};
/** play7: concurrent scheduled events for a human count: 1 (1-3 players), 2 (4-7), 3 (8+). */
export function maxConcurrentEvents(humans: number): number {
  return humans <= 0 ? 0 : humans >= 8 ? 3 : humans >= EVENT_TUNING.twoAt ? 2 : 1;
}
/** play7: distance from (x, z) to the nearest homestead (m). */
export function homeDistance(x: number, z: number): number {
  let d = Infinity; for (const i of ISLANDS) if (i.kind === 'homestead') d = Math.min(d, Math.hypot(x - i.x, z - i.z) - i.radius);
  return d;
}
export const BARGE = {
  /** Lifetime from appearing to sinking (s); the last `sinkS` it lists and the radio warns. */
  lifeS: 420, sinkS: 60,
  /** Hull half extents (m, local x = beam, z = length) and deck height above the still waterline. */
  hx: 4.6, hz: 13, deck: 1.5,
  /** Crates on deck: local [x, z], kind, tier. */
  crates: [
    { x: 2.5, z: 4.6, kind: 'chest' as const, tier: 4 },
    { x: -2.5, z: -4.4, kind: 'crate_military' as const, tier: 3 },
    { x: 2.6, z: -9.2, kind: 'crate_ammo' as const, tier: 3 },
    { x: -2.2, z: 7.2, kind: 'crate_military' as const, tier: 3 },
  ],
  /** Pirate crew: local [x, y above deck, z], role. The marksman sits on the wheelhouse roof. */
  crew: [
    { x: 0.4, y: 0, z: -8.6, role: 'gunner' as const },
    { x: -2.7, y: 0, z: 0.8, role: 'gunner' as const },
    { x: 2.9, y: 0, z: 1.2, role: 'deckhand' as const },
    { x: 0, y: 3.1, z: 10.2, role: 'marksman' as const },
  ],
};
export const DROP = {
  /** Announced → lands (parachute descent) (s). */
  fallS: 25,
  /** Unclaimed drops vanish this long after landing (s); a claimed crate stays `claimedS`. */
  lifeS: 300, claimedS: 180,
  /** Hold E this long within `reach` m to pry it open (damage / letting go resets). */
  searchS: 8, reach: 2.6,
  tier: 4,
};
export const BUOY = {
  /** Announced → opens (s), open for `openS`. */
  leadS: 45, openS: 90,
  /** Extraction radius around the buoy (m): stand on your deck or in the water within it, hold E. */
  r: 12,
};
export const SQUALL = {
  /** Announced → cell starts to build (s). */
  leadS: 30,
  /** Cell radius (m), speed (m/s), extra wave amplitude at the core (×(1+amp)), ramp in/out (s). */
  r: 170, speed: 6.5, amp: 0.85, ramp: 40,
  /** Path: enters at this radius from the map centre, aims within `aim` m of the centre. */
  enterR: 1050, aim: 320,
  /** Crates washed up after it passes, on beaches within `washR` m of its track; they last `washLifeS`. */
  washCrates: 3, washR: 150, washLifeS: 360, washTier: 3,
};
export const FLARE = {
  /** Carried cargo value (bag + own hold aboard, equipment excluded) that makes you throw smoke. */
  value: 400,
  /** First flare this long after crossing the threshold, then every `everyS` (s); a marker lasts `showS`. */
  graceS: 15, everyS: 60, showS: 25,
};

export const EVENT_NAMES: Record<EventKind, string> = { barge: 'Supply barge', drop: "Smugglers' drop", buoy: 'Extraction buoy', squall: 'Squall', flare: 'Red smoke' };
/** Marker colours (UI, compass, map): rust for loot, teal for extraction, slate for weather, red for flares. */
export const EVENT_COLOR: Record<EventKind, string> = { barge: '#d08a4a', drop: '#e0b25a', buoy: '#6fb5a8', squall: '#8fa3b8', flare: '#e0503c' };

// ───────────────────────── places ─────────────────────────
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const COMPASS_SHORT = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
/**
 * Where an event is, relative to the nearest landmark island. North = -Z.
 * play7: short by default for cards, compass and chart ("SW of The Hollow", "off Palm Cay"; never ellipsized);
 * `long` spells the bearing out for radio lines ("south-west of The Hollow").
 */
export function placeName(x: number, z: number, long = false): string {
  let best = ISLANDS[0]; let bd = Infinity;
  for (const i of ISLANDS) { if (i.kind === 'homestead') continue; const d = Math.hypot(x - i.x, z - i.z) - i.radius; if (d < bd) { bd = d; best = i; } }
  if (bd < 12) return `at ${best.name}`;
  if (bd < 70) return `off ${best.name}`;
  const a = Math.atan2(x - best.x, -(z - best.z)); const k = ((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8;
  return `${(long ? COMPASS : COMPASS_SHORT)[k]} of ${best.name}`;
}

// ───────────────────────── barge geometry ─────────────────────────
/** Barge-local (lx, lz) → world (x, z). Same convention as a box collider's `rot` and three.js rotation.y. */
export function bargeToWorld(bx: number, bz: number, yaw: number, lx: number, lz: number): [number, number] {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [bx + lx * c + lz * s, bz - lx * s + lz * c];
}
/** Local boxes [lx, lz, hx, hz, y0, y1, walk, ramp?]. The stern ramp dips under water so swimmers walk up it. */
export const BARGE_BOXES: { lx: number; lz: number; hx: number; hz: number; y0: number; y1: number; walk: boolean; ramp?: [number, number] }[] = [
  { lx: 0, lz: 0, hx: BARGE.hx, hz: BARGE.hz, y0: -2.2, y1: BARGE.deck, walk: true },                       // hull / deck
  { lx: BARGE.hx - 0.15, lz: 0.4, hx: 0.15, hz: BARGE.hz - 0.4, y0: BARGE.deck, y1: BARGE.deck + 0.95, walk: false },   // port bulwark
  { lx: -BARGE.hx + 0.15, lz: 0.4, hx: 0.15, hz: BARGE.hz - 0.4, y0: BARGE.deck, y1: BARGE.deck + 0.95, walk: false },  // starboard bulwark
  { lx: 0, lz: BARGE.hz - 0.15, hx: BARGE.hx, hz: 0.15, y0: BARGE.deck, y1: BARGE.deck + 0.95, walk: false },          // bow bulwark
  { lx: 3.35, lz: -BARGE.hz + 0.15, hx: 1.25, hz: 0.15, y0: BARGE.deck, y1: BARGE.deck + 0.95, walk: false },           // stern, beside the ramp
  { lx: -3.35, lz: -BARGE.hz + 0.15, hx: 1.25, hz: 0.15, y0: BARGE.deck, y1: BARGE.deck + 0.95, walk: false },
  { lx: 0, lz: 10.2, hx: 2.8, hz: 2.0, y0: BARGE.deck, y1: BARGE.deck + 3.1, walk: true },                  // wheelhouse
  { lx: -2.3, lz: 1.6, hx: 1.25, hz: 3.0, y0: BARGE.deck, y1: BARGE.deck + 2.6, walk: false },               // shipping container
  { lx: 2.1, lz: -4.0, hx: 1.25, hz: 3.0, y0: BARGE.deck, y1: BARGE.deck + 2.6, walk: false },               // shipping container
  { lx: 0, lz: -BARGE.hz - 2.9, hx: 1.9, hz: 3.0, y0: -2.4, y1: BARGE.deck, walk: true, ramp: [-1.7, BARGE.deck] }, // stern ramp (outer end low)
];
export function bargeColliders(x: number, z: number, yaw: number, id: number): StaticCollider[] {
  return BARGE_BOXES.map((b) => {
    const [wx, wz] = bargeToWorld(x, z, yaw, b.lx, b.lz);
    return { shape: 'box', x: wx, z: wz, rot: yaw, hx: b.hx, hz: b.hz, y0: b.y0, y1: b.y1, walk: b.walk, mat: 'metal', poi: `ev:${id}`, ...(b.ramp ? { ramp: b.ramp } : {}) } as StaticCollider;
  });
}
/** Register the colliders of every barge afloat in `list` (and drop the rest). Idempotent; server and client both call it. */
export function syncEventColliders(list: readonly WorldEventView[]): void {
  const keep = new Set<string>();
  for (const e of list) {
    if (e.kind !== 'barge' || e.state === 'ended' || e.state === 'incoming') continue;
    const id = `ev:${e.id}`; keep.add(id);
    setDynamicColliders(id, `${e.x},${e.z},${e.yaw}`, bargeColliders(e.x, e.z, e.yaw, e.id));
  }
  // clearDynamicColliders works by prefix: drop each stale barge group by its exact id.
  for (const id of [...registered]) if (!keep.has(id)) { clearDynamicColliders(`${id}`); registered.delete(id); }
  for (const id of keep) registered.add(id);
}
const registered = new Set<string>();

// ───────────────────────── sites (lazy, deterministic) ─────────────────────────
export interface BargeSite { x: number; z: number; yaw: number; }
export interface BeachSite { x: number; y: number; z: number; yaw: number; island: string; }
export interface SeaSite { x: number; z: number; }

/** The pirate patrol sea lanes (copy of server/src/ai/patrol.ts LANES; shared code can't import the server). */
const LANES_FOR_EVENTS: [number, number][][] = [
  [[540, -60], [530, 200], [480, 300], [270, 290], [290, 60], [560, -130]],
  [[-130, 300], [-140, 560], [110, 430], [220, 330], [-90, 280]],
  [[-620, -480], [-330, -580], [-100, -560], [-110, -380], [-260, -60], [-500, 180]],
  [[250, -420], [180, -640], [-80, -660], [-60, -420], [140, -330]],
];
let bargeCache: BargeSite[] | null = null;
/** Open-water spots along the pirate sea lanes with deep water all around the barge footprint. */
export function bargeSites(): BargeSite[] {
  if (bargeCache) return bargeCache;
  const out: BargeSite[] = [];
  for (const L of LANES_FOR_EVENTS) {
    for (let i = 0; i < L.length; i++) {
      const a = L[i], b = L[(i + 1) % L.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 80) continue;
      for (const f of [0.35, 0.65]) {
        const x = a[0] + (b[0] - a[0]) * f, z = a[1] + (b[1] - a[1]) * f;
        const yaw = Math.atan2(b[0] - a[0], b[1] - a[1]) + 0.35; // lying a little across the lane
        if (deepAround(x, z, yaw, 6, 14) && !out.some((o) => Math.hypot(o.x - x, o.z - z) < 150)) out.push({ x: r1(x), z: r1(z), yaw: r2(yaw) });
      }
    }
  }
  return (bargeCache = out);
}
function deepAround(x: number, z: number, yaw: number, depth: number, margin: number): boolean {
  for (let lz = -BARGE.hz - 6 - margin; lz <= BARGE.hz + margin; lz += 4) for (let lx = -BARGE.hx - margin; lx <= BARGE.hx + margin; lx += 4) {
    const [wx, wz] = bargeToWorld(x, z, yaw, lx, lz); if (sampleHeight(wx, wz) > -depth) return false;
  }
  return true;
}

let beachCache: BeachSite[] | null = null;
/** Dry sand just above the surf on the non-homestead islands (clear of structures and loot caches). */
export function beachSites(): BeachSite[] {
  if (beachCache) return beachCache;
  const out: BeachSite[] = [];
  for (const isl of ISLANDS) {
    if (isl.kind === 'homestead' || isl.kind === 'rig' || isl.radius <= 0) continue;
    const n = Math.max(10, Math.round(isl.radius / 6));
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + isl.seed * 0.37;
      // Walk in from the sea until the sand is 0.8-2.2 m above the waterline.
      for (let r = isl.radius * 2.6; r > 4; r -= 1.5) {
        const x = isl.x + Math.sin(a) * r, z = isl.z + Math.cos(a) * r; const h = sampleHeight(x, z);
        if (h < 0.8) continue;
        if (h > 2.4) break;
        // gentle: every neighbour within 1.2 m of height at 2 m
        let ok = true;
        for (let q = 0; q < 6 && ok; q++) { const qa = q * 1.047; if (Math.abs(sampleHeight(x + Math.sin(qa) * 2, z + Math.cos(qa) * 2) - h) > 0.9) ok = false; }
        if (!ok) break;
        if (structureGround(x, z, h + 2, 3) > -Infinity || bodyBlocked(x, z, 0.8, h + 0.1, h + 1.8, 0.3)) break;
        if (LOOT_SPOTS.some((l) => Math.hypot(l.x - x, l.z - z) < 14)) break;
        if (!out.some((o) => Math.hypot(o.x - x, o.z - z) < 30)) out.push({ x: r1(x), y: r2(h), z: r1(z), yaw: r2(a + Math.PI), island: isl.id });
        break;
      }
    }
  }
  return (beachCache = out);
}

let seaCache: SeaSite[] | null = null;
/** Deep, open water in the middle ring (extraction buoys): 250-700 m from the centre, ≥ 80 m from any island. */
export function buoySites(): SeaSite[] {
  if (seaCache) return seaCache;
  const out: SeaSite[] = [];
  for (let k = 0; k < 48; k++) {
    const a = k * 2.39996; const r = 260 + ((k * 97) % 430);
    const x = Math.sin(a) * r, z = Math.cos(a) * r;
    if (sampleHeight(x, z) > -8) continue;
    if (ISLANDS.some((i) => Math.hypot(i.x - x, i.z - z) < i.radius + 80) || islandAt(x, z, 1.6)) continue;
    let deep = true; for (let q = 0; q < 8 && deep; q++) { const qa = q * 0.785; if (sampleHeight(x + Math.sin(qa) * 30, z + Math.cos(qa) * 30) > -5) deep = false; }
    if (deep && !out.some((o) => Math.hypot(o.x - x, o.z - z) < 120)) out.push({ x: r1(x), z: r1(z) });
  }
  return (seaCache = out);
}

// ───────────────────────── squall path ─────────────────────────
/** A squall entering the map at a random bearing and crossing near the centre, starting at world time t0. */
export function makeSquall(rng: () => number, t0: number): SquallState {
  const a = rng() * Math.PI * 2;
  const x0 = Math.sin(a) * SQUALL.enterR, z0 = Math.cos(a) * SQUALL.enterR;
  const ta = rng() * Math.PI * 2, tr = rng() * SQUALL.aim;
  const ax = Math.sin(ta) * tr, az = Math.cos(ta) * tr;
  const dx = ax - x0, dz = az - z0; const L = Math.hypot(dx, dz);
  const vx = (dx / L) * SQUALL.speed, vz = (dz / L) * SQUALL.speed;
  // Crosses until it leaves the boundary on the far side: solve |p0 + v t| = enterR for the second root.
  const b = 2 * (x0 * vx + z0 * vz), c = x0 * x0 + z0 * z0 - SQUALL.enterR * SQUALL.enterR, A = SQUALL.speed * SQUALL.speed;
  const dur = (-b + Math.sqrt(Math.max(0, b * b - 4 * A * c))) / (2 * A);
  return { x0: r1(x0), z0: r1(z0), vx: r2(vx), vz: r2(vz), t0, t1: t0 + Math.max(120, Math.round(dur)), r: SQUALL.r, amp: SQUALL.amp, ramp: SQUALL.ramp };
}
/** Cell centre at world time t (clamped to its lifetime). */
export function squallCentre(s: SquallState, t: number): [number, number] {
  const dt = Math.min(s.t1, Math.max(s.t0, t)) - s.t0; return [s.x0 + s.vx * dt, s.z0 + s.vz * dt];
}
/** Beaches within `r` m of the squall's track (inside the map). */
export function beachesNearTrack(s: SquallState, r: number): BeachSite[] {
  return beachSites().filter((b) => {
    const vx = s.vx, vz = s.vz; const L2 = vx * vx + vz * vz; const T = s.t1 - s.t0;
    const k = Math.min(T, Math.max(0, ((b.x - s.x0) * vx + (b.z - s.z0) * vz) / L2));
    return Math.hypot(b.x - (s.x0 + vx * k), b.z - (s.z0 + vz * k)) < r && Math.hypot(b.x, b.z) < BOUNDARY_RADIUS;
  });
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
