/**
 * cave4 — OWNER: cave worker. Worker entry: builds The Hollow's cave rock mesh (caveMesh.ts) off the main thread.
 */
import { buildCaveMesh } from './caveMesh';

self.onmessage = () => {
  const r = buildCaveMesh();
  const transfer: ArrayBuffer[] = [];
  for (const c of r.chunks) transfer.push(c.pos.buffer as ArrayBuffer, c.nor.buffer as ArrayBuffer, c.lamp.buffer as ArrayBuffer, c.aux.buffer as ArrayBuffer, c.idx.buffer as ArrayBuffer);
  (self as unknown as Worker).postMessage(r, transfer);
};
