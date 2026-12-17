/**
 * OWNER: gameplay worker. Where loot containers, extraction docks and stash chests are.
 *
 * Default: the POI layout (shared/pois.ts LOOT_SPOTS tiered caches, EXTRACT_POINTS at the homestead dock ends,
 * HOMESTEADS stash chests). `setLootProvider(...)` can still override it (tests). Everything gameplay (server loot
 * tables, client props, prompts) reads through `lootProvider()`.
 */
import { EXTRACT_POINTS, HOMESTEADS, LOOT_SPOTS, POIS, type LootKind as PoiLootKind } from '../pois';
import { homeSpawn } from './spawn';
import { extraLootSpots } from '../extraLoot'; // econ5: driftwood piles + homestead beach wrecks

/** econ5: 'driftwood' = beach driftwood pile (2-3 planks, ~2 s search, quick respawn; shared/extraLoot.ts). */
export type ContainerKind = 'crate_wood' | 'crate_military' | 'chest' | 'crate_ammo' | 'barrel' | 'toolbox' | 'driftwood';
export interface LootSpot {
  id: string;
  island: string;
  x: number; y: number; z: number; yaw: number;
  /** Loot tier 1 (beach junk) .. 4 (Hollow / bosses). */
  tier: number;
  kind: ContainerKind;
  /** Display name (defaults to the container kind's name). */
  name?: string;
  /** The world layout already draws a prop here (client shows no extra model). */
  placed?: boolean;
}
/** Unload zone: your own homestead's dock / mooring (only the owner of `home` can unload there). */
export interface ExtractPoint { id: string; home: string; x: number; z: number; r: number; }
/** The stash chest at a homestead base (open the stash screen). */
export interface StashPoint { home: string; x: number; y: number; z: number; yaw: number; placed?: boolean; }

export interface LootProvider {
  lootSpots(): LootSpot[];
  extractPoints(): ExtractPoint[];
  stashPoints(): StashPoint[];
}

// ───────────────────────── default layout: the POI worker's world (shared/pois.ts) ─────────────────────────
/** POI cache kinds → container kinds (loot table bias) + display names. Strongboxes roll like chests (rarity bias). */
const KIND_MAP: Record<PoiLootKind, { kind: ContainerKind; name?: string }> = {
  crate: { kind: 'crate_wood' }, military: { kind: 'crate_military' }, chest: { kind: 'chest' },
  strongbox: { kind: 'chest', name: 'Strongbox' }, sack: { kind: 'crate_wood', name: 'Supply sack' },
};
/** Extraction radius around each homestead's dock end (covers the T-head and a boat lying alongside). */
const EXTRACT_R = 9;

let defaultCache: { spots: LootSpot[]; extract: ExtractPoint[]; stash: StashPoint[] } | null = null;
function buildDefault() {
  if (defaultCache) return defaultCache;
  const spots: LootSpot[] = LOOT_SPOTS.map((l, i) => {
    const poi = POIS.find((p) => p.id === l.poiId);
    const m = KIND_MAP[l.kind];
    return { id: l.id, island: poi?.islandId ?? l.poiId, x: l.x, y: l.y, z: l.z, yaw: (i * 2.39996) % (Math.PI * 2), tier: l.tier, kind: m.kind, name: m.name, placed: !!l.model }; // first15: plain loot() spots get a client model
  });
  spots.push(...extraLootSpots()); // econ5: separate data list (no POI layout edits); the client draws their props
  const extract: ExtractPoint[] = EXTRACT_POINTS.map((e) => ({ id: e.id, home: e.islandId, x: e.x, z: e.z, r: Math.max(e.radius, EXTRACT_R) }));
  const stash: StashPoint[] = HOMESTEADS.map((h) => {
    const sp = homeSpawn(h.islandId);
    return { home: h.islandId, x: h.stash[0], y: h.stash[1], z: h.stash[2], yaw: Math.atan2(sp.px - h.stash[0], sp.pz - h.stash[2]), placed: true };
  });
  return (defaultCache = { spots, extract, stash });
}

const DEFAULT_PROVIDER: LootProvider = {
  lootSpots: () => buildDefault().spots,
  extractPoints: () => buildDefault().extract,
  stashPoints: () => buildDefault().stash,
};
let provider: LootProvider = DEFAULT_PROVIDER;
export function setLootProvider(p: LootProvider | null): void { provider = p ?? DEFAULT_PROVIDER; }
export function lootProvider(): LootProvider { return provider; }

/** The extraction point of `home` containing (x,z), if any. */
export function extractAt(home: string, x: number, z: number): ExtractPoint | null {
  for (const e of provider.extractPoints()) if (e.home === home && Math.hypot(x - e.x, z - e.z) <= e.r) return e;
  return null;
}
export function stashOf(home: string): StashPoint | null { return provider.stashPoints().find((s) => s.home === home) ?? null; }
