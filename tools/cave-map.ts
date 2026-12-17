/** cave4: top-down map of The Hollow's cave (floor heights, water, walls, ceilings, anchors) -> PNG. `npx tsx tools/cave-map.ts out.png [scale]` */
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { CAVE_X0, CAVE_Z0, CAVE_X1, CAVE_Z1, caveDV, caveFloor, caveCeil, CAVE_SHAFT } from '../shared/cave';
import * as cave from '../shared/cave';

const out = process.argv[2] ?? '/tmp/cave_map.png';
const S = Number(process.argv[3] ?? 3); // px per metre
const W = Math.round((CAVE_X1 - CAVE_X0) * S), H = Math.round((CAVE_Z1 - CAVE_Z0) * S);
const img = new Uint8Array(W * H * 3);
let topFn: ((x: number, z: number) => number) | null = null;
try { const w = await import('../shared/world'); const f = (w as unknown as { sampleTopHeight?: (x: number, z: number) => number }).sampleTopHeight; topFn = f ?? null; } catch { /* */ }
function px(x: number, z: number, r: number, g: number, b: number) {
  const i = Math.round((x - CAVE_X0) * S), j = Math.round((z - CAVE_Z0) * S);
  if (i < 0 || j < 0 || i >= W || j >= H) return; const k = (j * W + i) * 3; img[k] = r; img[k + 1] = g; img[k + 2] = b;
}
for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
  const x = CAVE_X0 + i / S, z = CAVE_Z0 + j / S; const k = (j * W + i) * 3;
  const dV = caveDV(x, z);
  let r = 40, g = 38, b = 36;
  if (topFn) { const t = topFn(x, z); if (t < 0) { r = 20; g = 40; b = 70; } else { const v = 50 + Math.min(1, t / 100) * 90; r = v; g = v * 0.95; b = v * 0.85; } }
  if (dV < 0) {
    const F = caveFloor(x, z), C = caveCeil(x, z);
    if (F < 0) { const d = Math.min(1, -F / 5); r = 30; g = 90 - 40 * d; b = 150 - 40 * d; }
    else { const t = Math.min(1, F / 20); r = 200 - 60 * t + 30 * t; g = 180 - 120 * t; b = 120 - 80 * t; }
    // contour lines every 2 m
    const fr = (F / 2) - Math.floor(F / 2); if (fr < 0.06 * (F < 0 ? 0 : 1)) { r *= 0.7; g *= 0.7; b *= 0.7; }
    if (C - F < 3.7 && F > -1) { r = 255; g = 0; b = 255; }
    if (topFn && C > topFn(x, z) - 0.5) { r = Math.min(255, r + 60); g = Math.min(255, g + 60); b = Math.min(255, b + 80); }
  } else if (dV < 0.4) { r = 10; g = 10; b = 10; }
  img[k] = r; img[k + 1] = g; img[k + 2] = b;
}
// grid every 20 m
for (let x = Math.ceil(CAVE_X0 / 20) * 20; x < CAVE_X1; x += 20) for (let z = CAVE_Z0; z < CAVE_Z1; z += 0.5) px(x, z, 90, 90, 90);
for (let z = Math.ceil(CAVE_Z0 / 20) * 20; z < CAVE_Z1; z += 20) for (let x = CAVE_X0; x < CAVE_X1; x += 0.5) px(x, z, 90, 90, 90);
for (let a = 0; a < 6.3; a += 0.02) px(CAVE_SHAFT.x + Math.cos(a) * CAVE_SHAFT.r, CAVE_SHAFT.z + Math.sin(a) * CAVE_SHAFT.r, 255, 255, 255);
const ex = cave as unknown as Record<string, unknown>;
const dot = (x: number, z: number, r: number, g: number, b: number, rad = 1) => { for (let dx = -rad; dx <= rad; dx += 0.34) for (let dz = -rad; dz <= rad; dz += 0.34) px(x + dx, z + dz, r, g, b); };
for (const l of (ex.CAVE_LIGHTS as { x: number; z: number }[] | undefined) ?? []) dot(l.x, l.z, 255, 200, 60, 0.6);
for (const l of (ex.CAVE_CACHES as { x: number; z: number }[] | undefined) ?? []) dot(l.x, l.z, 60, 255, 60, 0.9);
for (const b of (ex.CAVE_BOTS as { x: number; z: number; patrol?: [number, number][] }[] | undefined) ?? []) { dot(b.x, b.z, 255, 40, 40, 1.1); for (const p of b.patrol ?? []) dot(p[0], p[1], 255, 120, 120, 0.4); }
for (const c of (ex.CAVE_BOXES as { x: number; z: number; hx: number; hz: number; rot: number }[] | undefined) ?? []) {
  const cs = Math.cos(c.rot), sn = Math.sin(c.rot);
  for (let u = -c.hx; u <= c.hx; u += 0.3) for (let v = -c.hz; v <= c.hz; v += 0.3) if (Math.abs(u) > c.hx - 0.3 || Math.abs(v) > c.hz - 0.3) px(c.x + u * cs + v * sn, c.z - u * sn + v * cs, 140, 220, 255);
}
// PNG
const raw = Buffer.alloc((W * 3 + 1) * H);
for (let j = 0; j < H; j++) { raw[j * (W * 3 + 1)] = 0; Buffer.from(img.buffer, j * W * 3, W * 3).copy(raw, j * (W * 3 + 1) + 1); }
const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc = (b: Buffer) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
const ih = Buffer.alloc(13); ih.writeUInt32BE(W, 0); ih.writeUInt32BE(H, 4); ih[8] = 8; ih[9] = 2;
writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
console.log('wrote', out, W, H);
