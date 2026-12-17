/**
 * OWNER: gameplay worker. Where loot containers, extraction docks and stash chests are.
 *
 * Pluggable: the POI layout (shared/pois.ts, another worker) can replace the temporary hard-coded spots with
 * `setLootProvider({ lootSpots: () => LOOT_SPOTS.map(...), extractPoints: () => ..., stashPoints: () => ... })`
 * before the server / client start. Everything gameplay (server loot tables, client props, prompts) reads through
 * `lootProvider()`, so nothing else has to change.
 */
import { ISLANDS, sampleHeight, toWorld, POI_PADS, type IslandDef } from '../world';
import { homeSpawn, HOME_ISLANDS } from './spawn';

export type ContainerKind = 'crate_wood' | 'crate_military' | 'chest' | 'crate_ammo' | 'barrel' | 'toolbox';
export interface LootSpot {
  id: string;
  island: string;
  x: number; y: number; z: number; yaw: number;
  /** Loot tier 1 (beach junk) .. 4 (Hollow / bosses). */
  tier: number;
  kind: ContainerKind;
}
/** Unload zone: your own homestead's dock / mooring (only the owner of `home` can unload there). */
export interface ExtractPoint { id: string; home: string; x: number; z: number; r: number; }
/** The stash chest at a homestead base (open the stash screen). */
export interface StashPoint { home: string; x: number; y: number; z: number; yaw: number; }

export interface LootProvider {
  lootSpots(): LootSpot[];
  extractPoints(): ExtractPoint[];
  stashPoints(): StashPoint[];
}

// ───────────────────────── temporary hard-coded layout ─────────────────────────
interface Spec { island: string; lx: number; lz: number; tier: number; kind: ContainerKind; }
const SPECS: Spec[] = [
  // Palm Cay (tier 1-2): around the shack pad (local 6,-6) and along the beach.
  { island: 'cay_b', lx: 9, lz: -4, tier: 2, kind: 'crate_military' },
  { island: 'cay_b', lx: 3, lz: -9, tier: 1, kind: 'crate_wood' },
  { island: 'cay_b', lx: 1, lz: -2, tier: 1, kind: 'barrel' },
  { island: 'cay_b', lx: -16, lz: 6, tier: 1, kind: 'crate_wood' },
  { island: 'cay_b', lx: 22, lz: 4, tier: 1, kind: 'crate_ammo' },
  { island: 'cay_b', lx: -4, lz: 12, tier: 2, kind: 'chest' },
  // Driftwood Cays + Bone Cay (tier 1).
  { island: 'cay_a', lx: -6, lz: 4, tier: 1, kind: 'crate_wood' },
  { island: 'cay_a', lx: -11, lz: -1, tier: 1, kind: 'toolbox' },
  { island: 'cay_c', lx: 10, lz: 3, tier: 1, kind: 'crate_wood' },
  { island: 'cay_c', lx: 14, lz: -3, tier: 2, kind: 'crate_ammo' },
];
/** One small supply crate on every homestead (a little starter loot beside the base). */
for (const h of HOME_ISLANDS) SPECS.push({ island: h.id, lx: 2, lz: 9, tier: 1, kind: 'crate_wood' });

function onLand(isl: IslandDef, x: number, z: number): [number, number] {
  for (let i = 0; i < 40 && sampleHeight(x, z) < 0.4; i++) { x += (isl.x - x) * 0.08; z += (isl.z - z) * 0.08; }
  return [x, z];
}

let defaultCache: { spots: LootSpot[]; extract: ExtractPoint[]; stash: StashPoint[] } | null = null;
function buildDefault() {
  if (defaultCache) return defaultCache;
  const spots: LootSpot[] = [];
  SPECS.forEach((s, i) => {
    const isl = ISLANDS.find((d) => d.id === s.island); if (!isl) return;
    let [x, z] = toWorld(isl, s.lx, s.lz);
    [x, z] = onLand(isl, x, z);
    spots.push({ id: `L${i}`, island: s.island, x, y: sampleHeight(x, z), z, yaw: (i * 2.39996) % (Math.PI * 2), tier: s.tier, kind: s.kind });
  });
  const extract: ExtractPoint[] = []; const stash: StashPoint[] = [];
  for (const h of HOME_ISLANDS) {
    const sp = homeSpawn(h.id);
    extract.push({ id: `X${h.id}m`, home: h.id, x: sp.bx, z: sp.bz, r: 16 });
    const dock = POI_PADS.find((p) => p.islandId === h.id && /Dock/.test(p.name));
    if (dock) extract.push({ id: `X${h.id}d`, home: h.id, x: dock.x, z: dock.z, r: 16 });
    // Stash chest on the beach path between the base pad and the landing (near the spawn, facing the sea).
    const sx = sp.px - Math.sin(sp.pface) * 0.8 + Math.cos(sp.pface) * 3.4, sz = sp.pz - Math.cos(sp.pface) * 0.8 - Math.sin(sp.pface) * 3.4;
    stash.push({ home: h.id, x: sx, y: sampleHeight(sx, sz), z: sz, yaw: sp.pface });
  }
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
