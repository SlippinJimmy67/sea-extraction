/** OWNER: gameplay worker. Deterministic spawn points: homestead dock + boat moored alongside it. */
import { ISLANDS, terrainHeight, type IslandDef } from '../world';
import { HOMESTEADS } from '../pois';

export interface HomeSpawn {
  island: IslandDef;
  /** Player spawn on the beach (world). */
  px: number; pz: number; pface: number;
  /** Player spawn height (dock planks, or the ground). */
  py: number;
  /** Free boat mooring just offshore (world) + heading (pointing out to sea). */
  bx: number; bz: number; byaw: number;
}

export const HOME_ISLANDS = ISLANDS.filter((i) => i.kind === 'homestead');

const cache = new Map<string, HomeSpawn>();

const dockCache = new Map<string, HomeSpawn>();
/**
 * Homesteads: the player stands on the dock (shore half), the boat lies alongside the dock's open side, bow pointing
 * away from the planks so you can motor straight off. Other islands: `beachSpawn`.
 */
export function homeSpawn(islandId: string): HomeSpawn {
  const hit = dockCache.get(islandId); if (hit) return hit;
  const h = HOMESTEADS.find((k) => k.islandId === islandId);
  const island = ISLANDS.find((i) => i.id === islandId);
  if (!h || !island) return beachSpawn(islandId);
  // Dock frame (shared/pois.ts buildHomestead): island-local +x runs out along the dock to dockEnd at local x 45.1;
  // the T-head sits on the -side, the dinghy (mooring) on the +side.
  const c = Math.cos(island.rot), sn = Math.sin(island.rot);
  const ax = c, az = sn;     // local +x (out along the dock)
  const vx = -sn, vz = c;    // local +z
  const side = Math.sign((h.mooring[0] - h.dockEnd[0]) * vx + (h.mooring[2] - h.dockEnd[2]) * vz) || 1;
  const sx = -side * vx, sz = -side * vz; // T-head side of the dock
  const at = (along: number, off: number): [number, number] => [h.dockEnd[0] + ax * (along - 45.1) + sx * off, h.dockEnd[2] + az * (along - 45.1) + sz * off];
  const [px, pz] = at(36.5, 0);
  const [bx, bz] = at(38, 3.3);
  const sp: HomeSpawn = { island, px, pz, py: h.dockEnd[1], pface: Math.atan2(sx, sz), bx, bz, byaw: Math.atan2(sx, sz) };
  dockCache.set(islandId, sp);
  return sp;
}

/** Walk from the island centre toward the map centre to find the beach, then deep-enough water. */
export function beachSpawn(islandId: string): HomeSpawn {
  const hit = cache.get(islandId); if (hit) return hit;
  const island = ISLANDS.find((i) => i.id === islandId) ?? HOME_ISLANDS[0];
  const baseA = Math.atan2(-island.z, -island.x); // toward world centre
  let best: HomeSpawn | null = null;
  for (const da of [0, 0.35, -0.35, 0.7, -0.7, 1.2, -1.2, 2, -2, 3]) {
    const a = baseA + da; const dx = Math.cos(a), dz = Math.sin(a);
    let beach = -1, deep = -1;
    for (let r = 0; r < 260; r += 0.5) {
      const h = terrainHeight(island.x + dx * r, island.z + dz * r);
      if (beach < 0 && h < 1.0) beach = r;
      if (beach >= 0 && h < -3.2) { deep = r; break; }
    }
    if (beach < 0 || deep < 0) continue;
    const pr = Math.max(0, beach - 7);
    const px = island.x + dx * pr, pz = island.z + dz * pr;
    if (terrainHeight(px, pz) < 0.8) continue;
    const br = deep + 3.5;
    const byaw = Math.atan2(dx, dz); // forward (sin,cos) = (dx,dz): bow faces out to sea
    best = { island, px, pz, py: terrainHeight(px, pz), pface: byaw, bx: island.x + dx * br, bz: island.z + dz * br, byaw };
    break;
  }
  if (!best) {
    best = { island, px: island.x, pz: island.z, py: terrainHeight(island.x, island.z), pface: 0, bx: island.x + island.radius * 2, bz: island.z, byaw: Math.PI / 2 };
  }
  cache.set(islandId, best);
  return best;
}
