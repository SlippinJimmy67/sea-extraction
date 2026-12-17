/**
 * OWNER: systems worker (econ5). Extra loot spots merged into the default loot provider (shared/sim/lootSpots.ts),
 * kept apart from the POI piece layouts in shared/pois.ts (no islands moved, no pieces edited):
 *  - Driftwood piles on the beaches of every island (cays, POI islands, homesteads): searching one takes ~2 s and
 *    yields 2-3 planks; they come back after a few minutes, so planks are never a global race.
 *  - A beach wreck on every homestead (2 tier-1 caches on your own shore, slower respawn). Homes 5 and 6 have no other
 *    land within 900 m: this guarantees every home tier-1 loot within ~350 m (critique round 3 §10).
 * Positions are derived deterministically from the shared terrain (same on server and client).
 */
import { ISLANDS, terrainHeight, type IslandDef } from './world';
import { LOOT_SPOTS, HOMESTEADS, staticCollidersNear } from './pois';
import type { LootSpot } from './sim/lootSpots';

/** Driftwood piles per island kind (homesteads get one on their own beach). */
const PILES: Partial<Record<IslandDef['kind'], number>> = { cay: 3, village: 2, wrecks: 2, lighthouse: 1, fort: 2, homestead: 1 };
/** Respawn of driftwood piles (s): wild beaches / your own homestead. */
export const DRIFTWOOD_RESPAWN_S = 150;
export const HOME_DRIFTWOOD_RESPAWN_S = 300;
/** Homestead beach-wreck caches respawn slower than POI caches (they're private and safe). */
export const BEACH_WRECK_RESPAWN_S = 480;
/** Search time of a driftwood pile (s): "hold E ~2 s". */
export const DRIFTWOOD_SEARCH_S = 2;

/** Beach points of an island: walking in from the sea along rays, the first flat dry ground (0.45-1.4 m). */
function beachPoints(isl: IslandDef, rays = 72): { x: number; y: number; z: number; out: number }[] {
  const out: { x: number; y: number; z: number; out: number }[] = [];
  const R = isl.radius * Math.max(1, isl.stretch) * 1.9 + 30;
  for (let k = 0; k < rays; k++) {
    const a = (k / rays) * Math.PI * 2 + 0.013 * isl.seed; const dx = Math.sin(a), dz = Math.cos(a);
    let coarse = true;
    for (let r = R; r > 4; r -= coarse ? 4 : 1) {
      const x = isl.x + dx * r, z = isl.z + dz * r; const y = terrainHeight(x, z);
      if (y < 0.45) continue;
      if (coarse) { coarse = false; r += 4; continue; } // found land: back up and walk in 1 m steps
      if (y > 1.4) break; // a cliff, no beach on this ray
      // Flat enough to stand on and see.
      const s = [terrainHeight(x + 1.5, z), terrainHeight(x - 1.5, z), terrainHeight(x, z + 1.5), terrainHeight(x, z - 1.5)];
      if (s.every((h) => Math.abs(h - y) < 0.45 && h > 0.25)) out.push({ x, y, z, out: a });
      break;
    }
  }
  return out;
}

const clear = (x: number, z: number, r: number) => staticCollidersNear(x, z, r).length === 0;

/** Greedy farthest-point pick of n points (spread around the island). */
function spread<T extends { x: number; z: number }>(pts: T[], n: number, taken: { x: number; z: number }[], minD: number): T[] {
  const got: T[] = [];
  while (got.length < n) {
    let best: T | null = null, bestD = -1;
    for (const p of pts) {
      const d = Math.min(1e9, ...[...taken, ...got].map((q) => Math.hypot(q.x - p.x, q.z - p.z)));
      if (d >= minD && d > bestD) { bestD = d; best = p; }
    }
    if (!best) break;
    got.push(best);
  }
  return got;
}

let cache: LootSpot[] | null = null;
/** All extra loot spots (driftwood piles + homestead beach wrecks). */
export function extraLootSpots(): LootSpot[] {
  if (cache) return cache;
  const out: LootSpot[] = [];
  const existing = LOOT_SPOTS.map((l) => ({ x: l.x, z: l.z }));
  for (const isl of ISLANDS) {
    const n = PILES[isl.kind]; if (!n) continue;
    const home = isl.kind === 'homestead' ? HOMESTEADS.find((h) => h.islandId === isl.id) : undefined;
    // Keep homestead extras away from the yard (wall ring ~23 m around the centre), the dock and the stations.
    const avoid = home ? [{ x: home.dockEnd[0], z: home.dockEnd[2], r: 26 }, { x: home.stash[0], z: home.stash[2], r: 14 }, { x: home.bench[0], z: home.bench[2], r: 12 }, { x: home.mooring[0], z: home.mooring[2], r: 14 }] : [];
    const pts = beachPoints(isl).filter((p) => clear(p.x, p.z, 2.5) && avoid.every((a) => Math.hypot(p.x - a.x, p.z - a.z) > a.r)
      && (!home || Math.hypot(p.x - isl.x, p.z - isl.z) > 27));
    const pick = spread(pts, n + (home ? 2 : 0), existing, home ? 7 : 14);
    pick.forEach((p, i) => {
      const yaw = p.out + Math.PI; // facing inland
      if (home && i < 2) {
        out.push({ id: `${isl.id}_wreck_${i}`, island: isl.id, x: p.x, y: p.y, z: p.z, yaw, tier: 1, kind: i === 0 ? 'crate_wood' : 'barrel', name: i === 0 ? 'Beach wreck crate' : 'Wreck barrel' });
      } else {
        out.push({ id: `${isl.id}_drift_${i}`, island: isl.id, x: p.x, y: p.y, z: p.z, yaw, tier: 1, kind: 'driftwood', name: 'Driftwood' });
      }
      existing.push(p);
    });
  }
  return (cache = out);
}

/** Respawn time (s) of a spot: driftwood and homestead wrecks have their own clocks. */
export function spotRespawnS(s: LootSpot, defaultS: number): number {
  if (s.kind === 'driftwood') return s.island.startsWith('home_') ? HOME_DRIFTWOOD_RESPAWN_S : DRIFTWOOD_RESPAWN_S;
  if (s.id.includes('_wreck_')) return BEACH_WRECK_RESPAWN_S;
  return defaultS;
}
