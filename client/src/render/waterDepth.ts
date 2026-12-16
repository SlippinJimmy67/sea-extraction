/**
 * OWNER: rendering worker.
 * Bakes terrainHeight() into a texture the ocean shader uses for water depth and shoreline effects.
 *   R = terrain height (m), G = distance from the shoreline (m; >0 in water, <0 on land).
 * Only texels near islands call terrainHeight (open sea is constant seabed) so the bake stays well under budget.
 */
import * as THREE from 'three';
import { ISLANDS, terrainHeight } from '@shared/world';

export interface WaterDepthMap { texture: THREE.DataTexture; origin: THREE.Vector2; size: number; buildMs: number; }

const SEA_FLOOR = -40;

export function bakeWaterDepth(res = 1024, worldSize = 2600): WaterDepthMap {
  const t0 = performance.now();
  const N = res; const texel = worldSize / N; const ox = -worldSize / 2, oz = -worldSize / 2;
  const h = new Float32Array(N * N).fill(SEA_FLOOR);
  const done = new Uint8Array(N * N);
  // Coarse pass (every C texels) inside island bounds, then exact evaluation only for texels whose coarse cell
  // straddles the interesting band (near the waterline); elsewhere bilinear from the coarse grid.
  const C = 4; const NC = Math.ceil(N / C) + 1;
  const coarse = new Float32Array(NC * NC).fill(SEA_FLOOR);
  const cDone = new Uint8Array(NC * NC);
  const boxes: [number, number, number, number][] = [];
  for (const isl of ISLANDS) {
    if (isl.radius <= 0) continue;
    const R = isl.radius * isl.stretch * 2.6 + 16;
    const x0 = Math.max(0, Math.floor((isl.x - R - ox) / texel)), x1 = Math.min(N - 1, Math.ceil((isl.x + R - ox) / texel));
    const z0 = Math.max(0, Math.floor((isl.z - R - oz) / texel)), z1 = Math.min(N - 1, Math.ceil((isl.z + R - oz) / texel));
    boxes.push([x0, x1, z0, z1]);
    for (let cj = Math.floor(z0 / C); cj <= Math.ceil(z1 / C) && cj < NC; cj++) for (let ci = Math.floor(x0 / C); ci <= Math.ceil(x1 / C) && ci < NC; ci++) {
      const k = cj * NC + ci; if (cDone[k]) continue; cDone[k] = 1;
      coarse[k] = terrainHeight(ox + (ci * C + 0.5) * texel, oz + (cj * C + 0.5) * texel);
    }
  }
  const BAND_LO = -16, BAND_HI = 3;
  for (const [x0, x1, z0, z1] of boxes) {
    for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) {
      const k = j * N + i; if (done[k]) continue; done[k] = 1;
      const ci = Math.min(Math.floor(i / C), NC - 2), cj = Math.min(Math.floor(j / C), NC - 2);
      const a = coarse[cj * NC + ci], b = coarse[cj * NC + ci + 1], c = coarse[(cj + 1) * NC + ci], d = coarse[(cj + 1) * NC + ci + 1];
      const mn = Math.min(a, b, c, d), mx = Math.max(a, b, c, d);
      if (mx < BAND_LO || mn > BAND_HI) {
        const fx = (i - ci * C) / C, fz = (j - cj * C) / C;
        h[k] = (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + d * fx) * fz;
      } else {
        h[k] = terrainHeight(ox + (i + 0.5) * texel, oz + (j + 0.5) * texel);
      }
    }
  }
  const tH = performance.now() - t0;
  // Signed distance to shoreline: two-pass chamfer distance transform (3-4 metric), for water and land separately.
  const INF = 1e9;
  const dWater = new Float32Array(N * N), dLand = new Float32Array(N * N);
  for (let k = 0; k < N * N; k++) { const land = h[k] > 0; dWater[k] = land ? 0 : INF; dLand[k] = land ? INF : 0; }
  const chamfer = (d: Float32Array) => {
    const a = 1, b = Math.SQRT2;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = j * N + i; let v = d[k]; if (v === 0) continue;
      if (i > 0) v = Math.min(v, d[k - 1] + a);
      if (j > 0) { v = Math.min(v, d[k - N] + a); if (i > 0) v = Math.min(v, d[k - N - 1] + b); if (i < N - 1) v = Math.min(v, d[k - N + 1] + b); }
      d[k] = v;
    }
    for (let j = N - 1; j >= 0; j--) for (let i = N - 1; i >= 0; i--) {
      const k = j * N + i; let v = d[k]; if (v === 0) continue;
      if (i < N - 1) v = Math.min(v, d[k + 1] + a);
      if (j < N - 1) { v = Math.min(v, d[k + N] + a); if (i < N - 1) v = Math.min(v, d[k + N + 1] + b); if (i > 0) v = Math.min(v, d[k + N - 1] + b); }
      d[k] = v;
    }
  };
  chamfer(dWater); chamfer(dLand);
  const data = new Uint16Array(N * N * 2);
  const toHalf = THREE.DataUtils.toHalfFloat;
  for (let k = 0; k < N * N; k++) {
    // sub-texel shoreline estimate from height keeps the zero crossing smooth
    let sd: number;
    if (h[k] > 0) sd = -Math.min(dLand[k] * texel, 400) + texel * 0.5;
    else sd = Math.min(dWater[k] * texel, 400) - texel * 0.5;
    data[k * 2] = toHalf(h[k]); data[k * 2 + 1] = toHalf(sd);
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGFormat, THREE.HalfFloatType);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false; tex.colorSpace = THREE.NoColorSpace; tex.needsUpdate = true;
  const buildMs = performance.now() - t0;
  console.info(`[waterDepth] heights ${tH.toFixed(0)} ms, total ${buildMs.toFixed(0)} ms`);
  return { texture: tex, origin: new THREE.Vector2(ox, oz), size: worldSize, buildMs };
}
