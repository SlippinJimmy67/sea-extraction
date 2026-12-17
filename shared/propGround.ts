/**
 * Prop grounding (first15): where a POI prop's base meets the ground or the structure under it.
 *  - `propSupport` = rendered terrain (cave floors and the rock over the cave included) or the walkable structure top under (x, z) near a height hint;
 *  - long, low props (sandbag walls, palisades, fences) are "draped": the client shifts each vertex by the change of
 *    support under it relative to the piece centre, so every bag / stake sits on the ground instead of a rigid
 *    model floating over the low side of a slope. `tools/tests/prop-grounding.ts` checks every placed piece.
 */
import { groundHeight } from './sim/player';
export { DRAPE_KEYS, GROUND_SKIP } from './pois';
/** Largest drape shift (m): beyond it the piece is over a drop and must be moved. */
export const DRAPE_MAX = 1.2;

/** Ground or walkable structure top under (x, z), for a base near `yHint`. */
export function propSupport(x: number, z: number, yHint: number): number {
  return groundHeight(x, z, yHint, 0.3);
}

/** Vertical drape offset at (x, z) for a piece centred at (cx, cz) with base y `py`. */
export function drapeOffset(x: number, z: number, cx: number, cz: number, py: number): number {
  const d = propSupport(x, z, py) - propSupport(cx, cz, py);
  return Math.max(-DRAPE_MAX, Math.min(DRAPE_MAX, d));
}
