/**
 * OWNER: terrain worker.
 * Web Worker for world generation, used in two phases by worldVisuals.ts (N workers in parallel):
 *  - 'heights': compute the height-cache grids with index % parts === part, return the snapshot.
 *  - 'build':   import the full height cache, then build terrain tile data (tile index % parts) and the
 *               scatter of islands with index % parts === part.
 */
import { warmHeightCache, exportHeightCache, importHeightCache, ISLANDS, type HeightCacheSnapshot } from '@shared/world';
import { scatterForIsland, type ScatterItem } from '@shared/scatter';
import { buildAllTiles, type TileData } from './terrainData';

export type WorldJob =
  | { phase: 'heights'; part: number; parts: number }
  | { phase: 'build'; part: number; parts: number; heights: HeightCacheSnapshot[] };
export interface HeightsResult { phase: 'heights'; heights: HeightCacheSnapshot; ms: number; }
export interface BuildResult { phase: 'build'; tiles: TileData[]; scatter: Record<string, ScatterItem[]>; ms: number; }

self.onmessage = (ev: MessageEvent<WorldJob>) => {
  const job = ev.data; const t0 = performance.now();
  if (job.phase === 'heights') {
    warmHeightCache(job.part, job.parts);
    const res: HeightsResult = { phase: 'heights', heights: exportHeightCache(), ms: performance.now() - t0 };
    (self as unknown as Worker).postMessage(res);
    return;
  }
  for (const h of job.heights) importHeightCache(h);
  const tiles = buildAllTiles(job.part, job.parts);
  const scatter: Record<string, ScatterItem[]> = {};
  ISLANDS.forEach((isl, i) => { if (i % job.parts === job.part) scatter[isl.id] = scatterForIsland(isl.id); });
  const transfer: ArrayBuffer[] = [];
  for (const t of tiles) { transfer.push(t.pos.buffer as ArrayBuffer, t.nor.buffer as ArrayBuffer, t.spl.buffer as ArrayBuffer, t.edge.buffer as ArrayBuffer); if (t.hole) transfer.push(t.hole.buffer as ArrayBuffer); } // cave4: + hole
  const res: BuildResult = { phase: 'build', tiles, scatter, ms: performance.now() - t0 };
  (self as unknown as Worker).postMessage(res, transfer);
};
