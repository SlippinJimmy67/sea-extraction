/**
 * OWNER: gameplay worker. "Use" targets (E when one is in reach): search a container / loot a sack, open your
 * stash, unload at your dock. Shared so the client prompt and the server agree on what E does.
 */
import { extractAt, stashOf } from './lootSpots';
import type { LootableView } from '../protocol';
import type { PlayerState } from './types';
import { raycastStructures } from './staticWorld';

/** Nothing solid (walls, floors, decks) between the player's chest and the point (the target's own box excepted). */
function reachable(wp: readonly number[], x: number, y: number, z: number): boolean {
  const ox = wp[0], oy = wp[1] + 1.1, oz = wp[2];
  const dx = x - ox, dy = y - oy, dz = z - oz; const L = Math.hypot(dx, dy, dz);
  if (L < 1e-6) return true;
  const h = raycastStructures(ox, oy, oz, dx / L, dy / L, dz / L, L);
  return !h || h.t > L - 0.75;
}

export const USE_REACH = 2.4;
export const STASH_REACH = 2.8;
/** Hold time for unloading (s). */
export const UNLOAD_TIME = 2.5;

export type UseTarget =
  | { kind: 'search'; id: number; label: string }
  | { kind: 'stash'; label: string }
  | { kind: 'unload'; label: string };

/**
 * What E would do (or null → fall through to boat interactions). `wp` = player world position (feet).
 * `canUnload` = the player carries something unloadable (bag or own boat hold not empty).
 */
export function findUse(p: PlayerState, wp: readonly number[], lootables: Iterable<LootableView>, home: string, canUnload: boolean): UseTarget | null {
  if (p.hp <= 0 || p.mode === 'seat') return null;
  let best: LootableView | null = null; let bestD = USE_REACH;
  for (const l of lootables) {
    if (l.empty && l.kind === 'sack') continue;
    const d = Math.hypot(l.x - wp[0], l.z - wp[2]);
    if (d < bestD && Math.abs(l.y - wp[1]) < 2.6 && reachable(wp, l.x, l.y + 0.3, l.z)) { bestD = d; best = l; }
  }
  if (best) return { kind: 'search', id: best.id, label: best.kind === 'sack' ? 'Loot sack' : best.empty ? 'Open (empty)' : 'Search' };
  const st = home ? stashOf(home) : null;
  if (st && Math.hypot(st.x - wp[0], st.z - wp[2]) < STASH_REACH && Math.abs(st.y - wp[1]) < 2.5 && reachable(wp, st.x, st.y + 0.3, st.z)) return { kind: 'stash', label: 'Open stash' };
  if (canUnload && home && p.mode !== 'swim' && extractAt(home, wp[0], wp[2])) return { kind: 'unload', label: 'Hold to unload' };
  return null;
}
