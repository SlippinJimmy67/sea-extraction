/**
 * OWNER: progression worker (round 3). Where the buildable base parts of a homestead go (GDD §8): palisade wall
 * segments on a ring around the yard, the gate on the path from the dock, the watchtower, the vault shell around the
 * stash chest, plus the progression stations (dockyard board on the dock, radio board by the shack, the bench).
 *
 * Derived from the homestead layout in shared/pois.ts (read only: island frame + HOMESTEADS) so it tracks that
 * layout. World coordinates; yaw = three.js rotation.y. Server (ray blockers, station reach) and client (meshes,
 * prompts) both use it.
 */
import { HOMESTEADS, type Homestead, type StaticCollider } from './pois';
import { setDynamicColliders, clearDynamicColliders } from './sim/staticWorld';
import { ISLANDS, terrainHeight, type IslandDef } from './world';
import type { BasePart } from './crafting';
import type { BoxCollider } from './sim/colliders';

export interface PartPiece { x: number; y: number; z: number; yaw: number; /** Segment length (walls), m. */ len?: number; }
export interface Station { x: number; y: number; z: number; yaw: number; }
export interface BaseLayout {
  home: string;
  /** Island centre (dome / plot centre). */
  cx: number; cz: number;
  walls: PartPiece[];
  gate: PartPiece;
  tower: PartPiece;
  vault: PartPiece;
  bench: Station;
  dockyard: Station;
  radio: Station;
  /** Where the raid alarm horn sounds from (top of the gate). */
  horn: [number, number, number];
}

const cache = new Map<string, BaseLayout>();

/** Island-local frame of a homestead (same as shared/pois.ts Site): w(lx,lz) and the cove side sign. */
function frame(isl: IslandDef, h: Homestead) {
  const c = Math.cos(isl.rot), sn = Math.sin(isl.rot);
  const w = (lx: number, lz: number): [number, number] => [isl.x + lx * c - lz * sn, isl.z + lx * sn + lz * c];
  const toLocal = (x: number, z: number): [number, number] => { const dx = x - isl.x, dz = z - isl.z; return [dx * c + dz * sn, -dx * sn + dz * c]; };
  const s = Math.sign(toLocal(h.bench[0], h.bench[2])[1]) || 1; // bench sits at local z = 9 s
  /** local yaw (a model's +Z along local (dx, dz)) → world yaw. */
  const yawOf = (dx: number, dz: number) => Math.atan2(dx, dz) - isl.rot;
  return { w, toLocal, s, yawOf };
}

export function baseLayout(home: string): BaseLayout | null {
  const hit = cache.get(home); if (hit) return hit;
  const h = HOMESTEADS.find((k) => k.islandId === home); const isl = ISLANDS.find((i) => i.id === home);
  if (!h || !isl) return null;
  const { w, s, yawOf } = frame(isl, h);
  const at = (lx: number, lz: number, y?: number): Station => { const [x, z] = w(lx, lz * s); return { x, y: y ?? terrainHeight(x, z), z, yaw: 0 }; };

  // Wall ring around the yard (centre local (-2, 0), R 23), gap at the gate (toward the dock's shore end) and wherever
  // the ground is too low (beach / water).
  const cx0 = -2, R = 23; const dockShore: [number, number] = [23, 18 * s];
  const gateA = Math.atan2(dockShore[1], dockShore[0] - cx0);
  const walls: PartPiece[] = [];
  const N = 36;
  for (let i = 0; i < N; i++) {
    const a0 = (i / N) * Math.PI * 2, a1 = ((i + 1) / N) * Math.PI * 2, am = (a0 + a1) / 2;
    let da = am - gateA; da = Math.atan2(Math.sin(da), Math.cos(da));
    if (Math.abs(da) < 0.16) continue; // gate opening (~7 m)
    const p0: [number, number] = [cx0 + Math.cos(a0) * R, Math.sin(a0) * R], p1: [number, number] = [cx0 + Math.cos(a1) * R, Math.sin(a1) * R];
    const [x0, z0] = w(p0[0], p0[1]), [x1, z1] = w(p1[0], p1[1]);
    const xm = (x0 + x1) / 2, zm = (z0 + z1) / 2;
    const y = Math.min(terrainHeight(x0, z0), terrainHeight(x1, z1), terrainHeight(xm, zm));
    if (y < 0.7) continue;
    walls.push({ x: xm, y, z: zm, yaw: Math.atan2(-(z1 - z0), x1 - x0), len: Math.hypot(x1 - x0, z1 - z0) + 0.15 });
  }
  const gl: [number, number] = [cx0 + Math.cos(gateA) * R, Math.sin(gateA) * R];
  const [gx, gz] = w(gl[0], gl[1]);
  // Gate spans the opening: its long axis is tangent to the ring.
  const gate: PartPiece = { x: gx, y: terrainHeight(gx, gz), z: gz, yaw: yawOf(Math.cos(gateA), Math.sin(gateA)), len: 6.6 };
  const tw = at(9, -12);
  const tower: PartPiece = { ...tw, yaw: yawOf(-1, 0.4 * s) };
  const vault: PartPiece = { x: h.stash[0], y: h.stash[1], z: h.stash[2], yaw: yawOf(1, 0) };
  const bench: Station = { x: h.bench[0], y: h.bench[1], z: h.bench[2], yaw: h.bench[3] };
  // Dockyard board on the dock (dinghy side edge, shore half), radio board by the shack.
  const dy = at(27.5, 18 + 1.55, h.dockEnd[1]); dy.yaw = yawOf(0, -s); // shore side of the net pile (x 31), clear of the spawn (x 36.5)
  const rd = at(-9.6, 1.6); rd.yaw = yawOf(1, 0.2 * s);
  const layout: BaseLayout = {
    home, cx: isl.x, cz: isl.z, walls, gate, tower, vault, bench, dockyard: dy, radio: rd,
    horn: [gate.x, gate.y + 4, gate.z],
  };
  cache.set(home, layout);
  return layout;
}

/** Station reach (m, horizontal) and height tolerance. */
export const STATION_REACH = 2.6;
export function nearStation(st: Station, x: number, y: number, z: number, reach = STATION_REACH): boolean {
  return Math.hypot(st.x - x, st.z - z) < reach && Math.abs(st.y - y) < 2.4;
}

/** Height of a wall segment / gate per level (m). */
export const WALL_H = [0, 2.1, 2.6, 3.0];

/** Bullet cover of a base's built parts (registered as ray blockers on server + client). */
export function baseBlockerBoxes(home: string, parts: Record<BasePart, number>): BoxCollider[] {
  const L = baseLayout(home); if (!L) return [];
  const out: BoxCollider[] = [];
  const wl = parts.walls ?? 0;
  if (wl > 0) {
    const hy = WALL_H[wl] / 2;
    for (const p of L.walls) out.push({ x: p.x, y: p.y + hy - 0.2, z: p.z, hx: (p.len ?? 4) / 2, hy, hz: 0.18 + 0.05 * wl, yaw: p.yaw, surface: wl >= 3 ? 'metal' : 'wood' });
  }
  const gl = parts.gate ?? 0;
  if (gl > 0) {
    // Two door leaves half-open (the gate is a choke with cover, not a lock).
    const hy = WALL_H[gl] / 2; const c = Math.cos(L.gate.yaw), sn = Math.sin(L.gate.yaw);
    for (const side of [-1, 1]) {
      const ox = side * 2.6;
      out.push({ x: L.gate.x + ox * c, y: L.gate.y + hy, z: L.gate.z - ox * sn, hx: 0.6, hy, hz: 0.2, yaw: L.gate.yaw, surface: gl >= 3 ? 'metal' : 'wood' });
    }
  }
  // play7: the vault shell (back + side walls + roof, front open; dims match client/src/game/baseView.ts buildVault) is
  // solid: you stand in its doorway to reach the chest instead of walking into a kiosk lower than your head, and the
  // camera boom stops at its walls.
  const vl = parts.vault ?? 0;
  if (vl > 0) {
    const v = L.vault; const w = 1.7 + vl * 0.12, d = 1.35 + vl * 0.08, h = 1.35 + vl * 0.12, t = 0.12;
    const c = Math.cos(v.yaw), sn = Math.sin(v.yaw);
    const box = (lx: number, ly: number, lz: number, hx: number, hy: number, hz: number) =>
      out.push({ x: v.x + lx * c + lz * sn, y: v.y + ly, z: v.z - lx * sn + lz * c, hx, hy, hz, yaw: v.yaw, surface: vl >= 3 ? 'metal' : 'wood' });
    box(0, h / 2, -d / 2 + t / 2, w / 2, h / 2, t / 2); // back
    for (const sx of [-1, 1]) box(sx * (w / 2 - t / 2), h / 2, t / 2, t / 2, h / 2, (d - t) / 2); // sides
    box(0, h + 0.07, 0.02, w / 2 + 0.11, 0.07, d / 2 + 0.12); // roof
  }
  return out;
}

/**
 * Built walls + gate leaves as solid structure (movement, boats, bullets, camera, bot LOS) through the shared static
 * world. Idempotent per (home, parts): the server calls it when a base changes and the client when it receives the
 * base view; in offline play both run in one page and share the registry, so each base registers once.
 * The gate is a choke, not a lock: its two leaves stand half open, leaving a ~4 m passage for everyone (raiders go
 * through the gate or over the beach where the wall ring has gaps at the waterline).
 */
export function syncBaseColliders(home: string, parts: Record<BasePart, number>): void {
  const key = `${parts.walls ?? 0}:${parts.gate ?? 0}:${parts.vault ?? 0}`; // play7: + vault
  const cols: StaticCollider[] = baseBlockerBoxes(home, parts).map((b) => ({
    shape: 'box', x: b.x, z: b.z, rot: b.yaw ?? 0, hx: b.hx, hz: b.hz, y0: b.y - b.hy, y1: b.y + b.hy,
    walk: false, mat: b.surface === 'metal' ? 'metal' : 'wood', poi: `base:${home}`,
  }));
  setDynamicColliders(`base:${home}`, key, cols);
}
/** Drop every base's colliders (server shutdown, leaving a game). */
export function clearBaseColliders(): void { clearDynamicColliders('base:'); }
