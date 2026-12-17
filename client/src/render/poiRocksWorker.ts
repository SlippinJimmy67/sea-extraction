/**
 * OWNER: environment-art worker.
 * Worker entry: builds the procedural POI rock forms (client/src/render/poiRocks.ts) off the main thread.
 */
import { buildRockGeos, packGeo, type PackedGeo } from './poiRocks';

self.onmessage = () => {
  const t0 = performance.now();
  const geos = buildRockGeos();
  const out: Record<string, PackedGeo[]> = {}; const transfer: ArrayBuffer[] = [];
  for (const [k, list] of Object.entries(geos)) {
    out[k] = list.map(packGeo);
    for (const p of out[k]) { for (const a of Object.values(p.attrs)) transfer.push(a.array.buffer as ArrayBuffer); if (p.index) transfer.push(p.index.buffer as ArrayBuffer); }
  }
  (self as unknown as Worker).postMessage({ out, ms: performance.now() - t0 }, transfer);
};
