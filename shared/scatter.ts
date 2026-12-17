/**
 * Deterministic vegetation / rock placement for all islands + solid collider list.
 * Shared by client (instanced rendering) and server (collision). Pure function of shared/world.ts.
 * Dense, purely visual ground cover (grass tufts) is NOT here — the client generates it near the camera.
 */
import { ISLANDS, POI_PADS, HOLLOW_ENTRANCES, sampleTopHeight as sampleHeight, surfaceAt, smoothstep, type IslandDef } from './world'; // cave4: the mountain surface over the cave
import { caveSkyOpenNear } from './sim/caveRoof'; // cave4
import { hash2 } from './rng';
import { POI_CLEARINGS } from './pois';
import { Noise2D } from './noise';

export type ScatterKind =
  | 'palm' | 'jungle_tree' | 'mangrove' | 'bush' | 'fern'
  | 'beach_rock' | 'boulder' | 'driftwood' | 'seaweed';

export interface ScatterItem {
  kind: ScatterKind;
  x: number; y: number; z: number;
  /** yaw (rad). Palms lean along their yaw direction. */
  rot: number;
  scale: number;
  variant: number;
  island: string;
}

/** Vertical solid cylinder for collision (players, bullets, boats against rocks in shallows). */
export interface Collider { x: number; z: number; r: number; y0: number; y1: number; kind: ScatterKind; }

const n = new Noise2D(4242);

/** Number of mesh variants per kind (client builds this many). */
export const SCATTER_VARIANTS: Record<ScatterKind, number> = {
  palm: 5, jungle_tree: 6, mangrove: 4, bush: 3, fern: 2, beach_rock: 4, boulder: 5, driftwood: 3, seaweed: 2,
};

interface Ctx { isl: IslandDef; out: ScatterItem[]; }

function slopeAt(x: number, z: number): [number, number, number] {
  const e = 1.2;
  const hx = sampleHeight(x + e, z) - sampleHeight(x - e, z), hz = sampleHeight(x, z + e) - sampleHeight(x, z - e);
  const gx = hx / (2 * e), gz = hz / (2 * e);
  return [Math.hypot(gx, gz), gx, gz];
}

/** POI structure footprints, hashed in 16 m cells (vegetation never grows through a building or deck). */
const CLEAR_CELL = 16;
const clearGrid = new Map<number, [number, number, number][]>();
for (const c of POI_CLEARINGS) {
  const [x, z, r] = c;
  for (let j = Math.floor((z - r) / CLEAR_CELL); j <= Math.floor((z + r) / CLEAR_CELL); j++)
    for (let i = Math.floor((x - r) / CLEAR_CELL); i <= Math.floor((x + r) / CLEAR_CELL); i++) {
      const k = (i + 2048) * 4096 + (j + 2048); let a = clearGrid.get(k); if (!a) clearGrid.set(k, (a = [])); a.push(c);
    }
}
export function inClearing(x: number, z: number, pad: number): boolean {
  const a = clearGrid.get((Math.floor(x / CLEAR_CELL) + 2048) * 4096 + (Math.floor(z / CLEAR_CELL) + 2048));
  if (a) for (const [cx, cz, r] of a) if (Math.hypot(x - cx, z - cz) < r + pad) return true;
  return false;
}

function blocked(x: number, z: number, pad: number): boolean {
  if (inClearing(x, z, pad * 0.6)) return true;
  for (const p of POI_PADS) { const d = Math.hypot(x - p.x, z - p.z); if (d < p.radius + pad) return true; }
  for (const e of HOLLOW_ENTRANCES) { if (Math.hypot(x - e.x, z - e.z) < (e.id === 'sinkhole' ? 22 : 9) + pad) return true; }
  // cave4: nothing grows over the cave's open mouths and shafts
  if (Math.abs(x) < 200 && Math.abs(z) < 130 && caveSkyOpenNear(x, z, 2.5 + pad)) return true;
  return false;
}

/** Island extent for scatter sampling (generous). */
function islandSpan(isl: IslandDef): number { return isl.radius * Math.max(1.4, isl.stretch) + 120; }

/** Jittered grid walk over an island; cb gets (x, z, r1, r2, r3) with stable per-cell randoms. */
function walk(isl: IslandDef, spacing: number, salt: number, cb: (x: number, z: number, r: number[]) => void) {
  const span = islandSpan(isl);
  const i0 = Math.floor((isl.x - span) / spacing), i1 = Math.ceil((isl.x + span) / spacing);
  const j0 = Math.floor((isl.z - span) / spacing), j1 = Math.ceil((isl.z + span) / spacing);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const r = [hash2(i, j, salt), hash2(i, j, salt + 1), hash2(i, j, salt + 2), hash2(i, j, salt + 3), hash2(i, j, salt + 4)];
    const x = (i + r[0]) * spacing, z = (j + r[1]) * spacing;
    cb(x, z, r);
  }
}

function add(c: Ctx, kind: ScatterKind, x: number, z: number, rot: number, scale: number, vr: number, y?: number) {
  if (kind === 'boulder' || kind === 'beach_rock') {
    // seat rocks on the lowest ground under their footprint (+ embed), so no edge floats on a slope
    const R = scale * (kind === 'boulder' ? 0.95 : 0.8); let lo = sampleHeight(x, z);
    for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2 + rot; lo = Math.min(lo, sampleHeight(x + Math.cos(a) * R, z + Math.sin(a) * R)); }
    y = lo - scale * (kind === 'boulder' ? 0.22 : 0.15);
  }
  c.out.push({ kind, x, z, y: y ?? sampleHeight(x, z), rot, scale, variant: Math.floor(vr * SCATTER_VARIANTS[kind]) % SCATTER_VARIANTS[kind], island: c.isl.id });
}

function scatterIsland(isl: IslandDef, out: ScatterItem[]) {
  const c: Ctx = { isl, out };
  const kind = isl.kind;
  const seed = isl.seed * 101;

  // ── palms: coastal fringe (all islands but Gull Rock), leaning seaward, in loose groups
  const palmSpacing = kind === 'cay' || kind === 'homestead' ? 6.5 : 8;
  walk(isl, palmSpacing, seed + 1, (x, z, r) => {
    const h = sampleHeight(x, z); if (h < 1.1 || h > 16) return;
    const s = surfaceAt(x, z); if (s.island?.id !== isl.id || s.path > 0.3) return;
    const [sl, gx, gz] = slopeAt(x, z); if (sl > 0.45) return;
    let p = 0;
    if (kind === 'cay' || kind === 'homestead') p = 0.6 * smoothstep(1, 5, s.shore) + 0.15;
    else if (kind === 'hollow') p = 0.75 * smoothstep(3, 9, s.shore) * (1 - smoothstep(26, 50, s.shore)) * (h < 12 ? 1 : 0);
    else if (kind === 'fort') p = 0.5 * smoothstep(3, 8, s.shore) * (1 - smoothstep(30, 60, s.shore)) * (h < 10 ? 1 : 0);
    else if (kind === 'village') p = 0.35 * smoothstep(2, 10, s.shore);
    else if (kind === 'wrecks') p = 0.12 * smoothstep(4, 14, s.shore);
    const grove = smoothstep(-0.35, 0.35, n.fbm(x * 0.018 + seed, z * 0.018, 2));
    if (r[2] > p * (0.35 + 0.9 * grove)) return;
    if (blocked(x, z, 2.5)) return;
    // lean towards the sea (downhill), with variation
    const yaw = Math.atan2(-gz, -gx) + (r[3] - 0.5) * 1.4;
    add(c, 'palm', x, z, sl > 0.02 ? yaw : r[3] * Math.PI * 2, 0.8 + r[4] * 0.45, r[3]);
  });

  // ── jungle trees: the Hollow's interior + groves on Fort/Saltmarsh/homesteads
  const treeSpacing = kind === 'hollow' ? 5.6 : 9;
  if (kind !== 'wrecks' && kind !== 'cay' && kind !== 'lighthouse') {
    walk(isl, treeSpacing, seed + 2, (x, z, r) => {
      const h = sampleHeight(x, z); if (h < 2.5) return;
      const s = surfaceAt(x, z); if (s.island?.id !== isl.id || s.path > 0.15) return;
      const [sl] = slopeAt(x, z); if (sl > 0.95) return;
      const forest = n.fbm(x * 0.012 + seed, z * 0.012 - seed, 3);
      let p = 0;
      if (kind === 'hollow') p = (0.5 + 0.8 * s.jungle) * smoothstep(-0.3, 0.15, forest) * smoothstep(8, 22, s.shore) * (1 - smoothstep(0.6, 0.9, sl)); // cave4: glades break the canopy
      else if (kind === 'fort') p = 0.5 * smoothstep(0.05, 0.35, forest) * smoothstep(12, 30, s.shore);
      else if (kind === 'village') p = 0.4 * smoothstep(0.1, 0.4, forest) * smoothstep(8, 20, s.shore);
      else if (kind === 'homestead') p = 0.6 * smoothstep(0.15, 0.45, forest) * smoothstep(10, 18, s.shore);
      if (r[2] > p) return;
      if (blocked(x, z, 4)) return;
      // cave4: the Hollow's canopy mixes in tall palms and a wider spread of crown sizes (no single hedge line)
      if (kind === 'hollow' && (r[3] * 7.31) % 1 < 0.22) { add(c, 'palm', x, z, r[4] * Math.PI * 2, 0.95 + r[4] * 0.5, r[3]); return; }
      add(c, 'jungle_tree', x, z, r[3] * Math.PI * 2, (kind === 'hollow' ? 0.5 + r[4] * 0.85 : 0.62 + r[4] * 0.62) + (r[2] < p * (kind === 'hollow' ? 0.16 : 0.1) ? 0.4 : 0), r[3], h - 0.15); // a few emergent giants break the canopy line
    });
  }

  // ── mangroves: Saltmarsh shallows and lagoon rim, roots in the water
  if (kind === 'village') {
    walk(isl, 7, seed + 3, (x, z, r) => {
      // only the tidal fringe (roots visibly standing in < ~0.6 m of water or on wet sand), in tight clumps
      const h = sampleHeight(x, z); if (h < -0.6 || h > 0.9) return;
      const s = surfaceAt(x, z); if (s.island?.id !== isl.id || s.shore < -9) return;
      const clump = smoothstep(0.05, 0.35, n.fbm(x * 0.045 + 7, z * 0.045, 2));
      if (r[2] > 0.9 * clump) return;
      if (blocked(x, z, 3)) return;
      add(c, 'mangrove', x, z, r[3] * Math.PI * 2, 0.6 + r[4] * 0.45, r[3]);
    });
  }

  // ── bushes: understory, forest edges, scrub on open ground
  walk(isl, kind === 'hollow' ? 5 : 6, seed + 4, (x, z, r) => {
    const h = sampleHeight(x, z); if (h < 1.7) return;
    const s = surfaceAt(x, z); if (s.island?.id !== isl.id || s.path > 0.25) return;
    const [sl] = slopeAt(x, z); if (sl > (kind === 'hollow' ? 1.1 : 0.8)) return;
    let p = 0.22 + s.jungle * 0.45 + s.marsh * 0.2 + (kind === 'hollow' ? 0.15 * smoothstep(8, 20, s.shore) : 0);
    if (kind === 'lighthouse') p = 0.25; if (kind === 'wrecks') p = 0.1;
    p *= smoothstep(-0.5, 0.3, n.fbm(x * 0.03 - seed, z * 0.03, 2));
    if (r[2] > p) return;
    if (blocked(x, z, 1)) return;
    add(c, 'bush', x, z, r[3] * Math.PI * 2, 0.7 + r[4] * 0.7, r[3], h - 0.1);
  });

  // ── ferns: jungle floor carpets
  if (kind === 'hollow' || kind === 'fort' || kind === 'homestead' || kind === 'village') {
    walk(isl, 3.2, seed + 5, (x, z, r) => {
      const h = sampleHeight(x, z); if (h < 2.5) return;
      const s = surfaceAt(x, z); if (s.island?.id !== isl.id || s.path > 0.2) return;
      const [sl] = slopeAt(x, z); if (sl > 0.9) return;
      const p = (s.jungle * 0.75 + 0.05) * smoothstep(-0.3, 0.3, n.fbm(x * 0.05 + 3, z * 0.05, 2));
      if (r[2] > p) return;
      if (blocked(x, z, 0)) return;
      add(c, 'fern', x, z, r[3] * Math.PI * 2, 0.7 + r[4] * 0.6, r[3], h - 0.05);
    });
  }

  // ── rocks along the waterline; dense talus at cliff feet; scattered boulders on slopes
  walk(isl, 4, seed + 6, (x, z, r) => {
    const h = sampleHeight(x, z); if (h < -4 || h > 3) return;
    const s = surfaceAt(x, z); if (s.island?.id !== isl.id) return;
    // cliff foot: ground 8 m inland is much higher
    const [sl, gx, gz] = slopeAt(x, z);
    const gl = Math.hypot(gx, gz) || 1;
    const up = sampleHeight(x - (gx / gl) * -8, z - (gz / gl) * -8);
    const cliffFoot = smoothstep(4, 12, up - h);
    let p = 0.02 + cliffFoot * 0.65 + (kind === 'lighthouse' ? 0.35 : 0) + (kind === 'cay' || kind === 'wrecks' ? -0.01 : 0);
    p *= smoothstep(-0.4, 0.2, n.fbm(x * 0.04 + seed, z * 0.04, 2)) * (sl > 1.6 ? 0 : 1);
    if (r[2] > p) return;
    if (blocked(x, z, 2)) return;
    const big = cliffFoot > 0.5 && r[4] > 0.55;
    add(c, big ? 'boulder' : 'beach_rock', x, z, r[3] * Math.PI * 2, big ? 1.4 + r[4] * 1.8 : 0.5 + r[4] * 1.1, r[3], h - 0.25);
  });
  walk(isl, 9, seed + 7, (x, z, r) => {
    const h = sampleHeight(x, z); if (h < 2) return;
    const s = surfaceAt(x, z); if (s.island?.id !== isl.id || s.path > 0.2) return;
    const [sl] = slopeAt(x, z); if (sl < 0.15 || sl > 1.4) return;
    const p = (0.06 + s.rocky * 0.4 + smoothstep(0.4, 0.9, sl) * 0.25) * (kind === 'cay' ? 0.2 : 1);
    if (r[2] > p) return;
    if (blocked(x, z, 3)) return;
    add(c, 'boulder', x, z, r[3] * Math.PI * 2, 0.8 + r[4] * 1.6, r[3], h - 0.35);
  });

  // ── driftwood on the upper beach (wrack line)
  walk(isl, 7, seed + 8, (x, z, r) => {
    const h = sampleHeight(x, z); if (h < 0.5 || h > 2.0) return;
    const s = surfaceAt(x, z); if (s.island?.id !== isl.id) return;
    const p = kind === 'cay' ? 0.2 : kind === 'wrecks' ? 0.22 : kind === 'lighthouse' ? 0.05 : 0.07;
    if (r[2] > p) return;
    if (blocked(x, z, 1)) return;
    const [, gx, gz] = slopeAt(x, z);
    add(c, 'driftwood', x, z, Math.atan2(gz, gx) + Math.PI / 2 + (r[3] - 0.5) * 1.2, 0.7 + r[4] * 0.8, r[3], h - 0.08);
  });

  // ── seaweed beds in the shallows (fully submerged: the client clamps blade height to the water depth)
  walk(isl, 3.5, seed + 9, (x, z, r) => {
    const h = sampleHeight(x, z); if (h < -7 || h > -1.6) return;
    const bed = smoothstep(0.05, 0.4, n.fbm(x * 0.035 + seed, z * 0.035 - 5, 2));
    if (r[2] > bed * 0.3) return;
    add(c, 'seaweed', x, z, r[3] * Math.PI * 2, 0.6 + r[4] * 0.8, r[3]);
  });
}

let cache: ScatterItem[] | null = null;
/** Install a scatter list computed elsewhere (e.g. in a worker); must come from the same world. */
export function setScatter(items: ScatterItem[]): void { cache = items; colliders = null; grid = null; }
/** Scatter items of one island (same items, same order as in getScatter()). */
export function scatterForIsland(id: string): ScatterItem[] {
  const isl = ISLANDS.find((i) => i.id === id); const out: ScatterItem[] = [];
  if (isl && isl.radius > 0) scatterIsland(isl, out);
  return out;
}
/** All scatter items for the world (computed once, ~0.5-1.5 s). */
export function getScatter(): ScatterItem[] {
  if (cache) return cache;
  const out: ScatterItem[] = [];
  for (const isl of ISLANDS) if (isl.radius > 0) scatterIsland(isl, out);
  cache = out; return out;
}

/** Collider radii (m, at scale 1) & heights for solid kinds. */
const SOLID: Partial<Record<ScatterKind, { r: number; h: number }>> = {
  palm: { r: 0.28, h: 9 }, jungle_tree: { r: 0.5, h: 11 }, mangrove: { r: 0.9, h: 5 },
  boulder: { r: 0.85, h: 1.4 }, beach_rock: { r: 0.6, h: 0.6 },
};

let colliders: Collider[] | null = null;
/** Solid cylinders: tree trunks, mangroves, boulders and rocks taller than ~0.5 m. */
export function getColliders(): Collider[] {
  if (colliders) return colliders;
  colliders = [];
  for (const it of getScatter()) {
    const s = SOLID[it.kind]; if (!s) continue;
    if (it.kind === 'beach_rock' && it.scale < 0.9) continue;
    colliders.push({ x: it.x, z: it.z, r: s.r * it.scale, y0: it.y - 0.5, y1: it.y + s.h * it.scale, kind: it.kind });
  }
  return colliders;
}

const CELL = 32;
let grid: Map<number, Collider[]> | null = null;
const key = (i: number, j: number) => (i + 1000) * 4096 + (j + 1000);
/** Colliders whose circle intersects the query circle (x,z,radius). Uses a 32 m spatial hash. */
export function collidersNear(x: number, z: number, radius: number, out: Collider[] = []): Collider[] {
  if (!grid) {
    grid = new Map();
    for (const c of getColliders()) {
      const i0 = Math.floor((c.x - c.r) / CELL), i1 = Math.floor((c.x + c.r) / CELL), j0 = Math.floor((c.z - c.r) / CELL), j1 = Math.floor((c.z + c.r) / CELL);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = key(i, j); let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(c); }
    }
  }
  out.length = 0;
  const i0 = Math.floor((x - radius) / CELL), i1 = Math.floor((x + radius) / CELL), j0 = Math.floor((z - radius) / CELL), j1 = Math.floor((z + radius) / CELL);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const a = grid.get(key(i, j)); if (!a) continue;
    for (const c of a) { const ex = c.x - x, ez = c.z - z, rr = c.r + radius; if (ex * ex + ez * ez < rr * rr && !out.includes(c)) out.push(c); } // play7: no Math.hypot
  }
  return out;
}
