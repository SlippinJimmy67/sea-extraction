/**
 * OWNER: terrain worker.
 * Pure (three.js-free) terrain tile data generation, usable from a Web Worker.
 */
import { ISLANDS, islandBlocks, sampleTopHeight as sampleHeight, surfaceAt, SEABED, BLOCK } from '@shared/world'; // cave4: mesh the mountain surface, the cave mesh draws the carve
import { CAVE_X0, CAVE_X1, CAVE_Z0, CAVE_Z1 } from '@shared/cave'; // cave4
import { caveSkyOpen } from '@shared/sim/caveRoof'; // cave4

export const TILE = BLOCK * 4; // 128 m

export interface TileData {
  x0: number; z0: number; res: number; n: number; maxH: number;
  pos: Float32Array; nor: Int8Array; spl: Uint8Array;
  /** perimeter vertex indices, in order (skirt vertex k = n*n + k) */
  edge: Uint32Array;
  /** cave4: per cell ((n-1)^2), 1 = cut out (a cave opening shows through; the cave mesh draws its rim) */
  hole?: Uint8Array;
}

/** Build one 128 m tile's vertex data at spacing `res` (+ a 3 m skirt ring). Null if entirely on the seabed. */
export function buildTileData(x0: number, z0: number, res: number): TileData | null {
  const n = TILE / res + 1;
  const heights = new Float32Array(n * n);
  let maxH = -Infinity;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const h = sampleHeight(x0 + i * res, z0 + j * res); heights[j * n + i] = h; if (h > maxH) maxH = h;
  }
  if (maxH < SEABED + 4) return null;
  const skirtN = 4 * (n - 1);
  const vCount = n * n + skirtN;
  const pos = new Float32Array(vCount * 3);
  const nor = new Int8Array(vCount * 4);
  const spl = new Uint8Array(vCount * 4);
  const sres = Math.max(2, res); const sn = TILE / sres + 1;
  let sgrid: Uint8Array | null = null;
  if (maxH > -1) {
    sgrid = new Uint8Array(sn * sn * 4);
    for (let j = 0; j < sn; j++) for (let i = 0; i < sn; i++) {
      const x = x0 + i * sres, z = z0 + j * sres; const k = (j * sn + i) * 4;
      if (sampleHeight(x, z) < -2) continue;
      const s = surfaceAt(x, z);
      sgrid[k] = s.jungle * 255; sgrid[k + 1] = s.path * 255; sgrid[k + 2] = s.rocky * 255; sgrid[k + 3] = s.marsh * 255;
    }
  }
  const hAt = (i: number, j: number) => (i >= 0 && j >= 0 && i < n && j < n ? heights[j * n + i] : sampleHeight(x0 + i * res, z0 + j * res));
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const v = j * n + i; const h = heights[v];
    pos[v * 3] = i * res; pos[v * 3 + 1] = h; pos[v * 3 + 2] = j * res;
    const dx = hAt(i + 1, j) - hAt(i - 1, j), dz = hAt(i, j + 1) - hAt(i, j - 1);
    let nx = -dx, ny = 2 * res, nz = -dz; const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    nor[v * 4] = nx * 127; nor[v * 4 + 1] = ny * 127; nor[v * 4 + 2] = nz * 127;
    if (sgrid) {
      const fx = (i * res) / sres, fz = (j * res) / sres; const si = Math.min(sn - 2, Math.floor(fx)), sj = Math.min(sn - 2, Math.floor(fz));
      const tx = fx - si, tz = fz - sj;
      for (let c = 0; c < 4; c++) {
        const a = sgrid[(sj * sn + si) * 4 + c], b = sgrid[(sj * sn + si + 1) * 4 + c], cc = sgrid[((sj + 1) * sn + si) * 4 + c], d = sgrid[((sj + 1) * sn + si + 1) * 4 + c];
        spl[v * 4 + c] = (a + (b - a) * tx) * (1 - tz) + (cc + (d - cc) * tx) * tz;
      }
    }
  }
  // cave4: cells touching a cave opening are cut out of the terrain
  let hole: Uint8Array | undefined;
  if (x0 < CAVE_X1 && x0 + TILE > CAVE_X0 && z0 < CAVE_Z1 && z0 + TILE > CAVE_Z0) {
    const open = new Uint8Array(n * n); let any = false;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = x0 + i * res, z = z0 + j * res;
      if (x < CAVE_X0 || x > CAVE_X1 || z < CAVE_Z0 || z > CAVE_Z1) continue;
      if (caveSkyOpen(x, z)) { open[j * n + i] = 1; any = true; }
    }
    if (any) {
      hole = new Uint8Array((n - 1) * (n - 1));
      for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
        const a = j * n + i;
        if (open[a] | open[a + 1] | open[a + n] | open[a + n + 1]) hole[j * (n - 1) + i] = 1;
      }
    }
  }
  const edge: number[] = [];
  for (let i = 0; i < n - 1; i++) edge.push(i);
  for (let j = 0; j < n - 1; j++) edge.push(j * n + n - 1);
  for (let i = n - 1; i > 0; i--) edge.push((n - 1) * n + i);
  for (let j = n - 1; j > 0; j--) edge.push(j * n);
  edge.forEach((src, k) => {
    const v = n * n + k;
    pos[v * 3] = pos[src * 3]; pos[v * 3 + 1] = pos[src * 3 + 1] - 3; pos[v * 3 + 2] = pos[src * 3 + 2];
    for (let c = 0; c < 4; c++) { nor[v * 4 + c] = nor[src * 4 + c]; spl[v * 4 + c] = spl[src * 4 + c]; }
  });
  return { x0, z0, res, n, maxH, pos, nor, spl, edge: new Uint32Array(edge), hole };
}

/** All terrain tiles for the archipelago (world-aligned 128 m tiles; 1 m near land, 2-4 m in deeper water). */
export function buildAllTiles(part = 0, parts = 1): TileData[] {
  const byTile = new Map<string, { x0: number; z0: number; fine: boolean; land: boolean }>();
  for (const isl of ISLANDS) {
    if (isl.radius <= 0) continue;
    for (const b of islandBlocks(isl.id)) {
      const tx = Math.floor(b.x0 / TILE) * TILE, tz = Math.floor(b.z0 / TILE) * TILE; const key = `${tx},${tz}`;
      const t = byTile.get(key) ?? { x0: tx, z0: tz, fine: false, land: false };
      if (b.data) { t.fine = true; let mx = -Infinity; for (const v of b.data) if (v > mx) mx = v; if (mx > -1.5) t.land = true; }
      byTile.set(key, t);
    }
  }
  const out: TileData[] = [];
  let k = 0;
  for (const t of byTile.values()) {
    if (k++ % parts !== part) continue;
    const d = buildTileData(t.x0, t.z0, t.land ? 1 : t.fine ? 2 : 4);
    if (d) out.push(d);
  }
  return out;
}
