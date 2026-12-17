/**
 * Shared wave surface (shoaling) sanity: startup cost, open water untouched, surf zone flattened, beaches walkable
 * without wading↔swimming flip-flops, and the GLSL-equivalent bilinear lookup reproduces shoalAt().
 */
import { getShoalGrid, shoalAt, waveHeight, gerstner, SHOAL_N, SHOAL_CELL, SHOAL_ORIGIN, SHOAL_MIN } from '../../shared/waves';
import { terrainHeight } from '../../shared/world';
import { SimWorld } from '../../shared/sim/world';
import { createPlayer } from '../../shared/sim/player';
import { beachSpawn as homeSpawn, HOME_ISLANDS } from '../../shared/sim/spawn';
import type { InputCmd } from '../../shared/sim/types';
import { check, finish } from './_util';

console.log('wave-agreement');
const t0 = performance.now();
const g = getShoalGrid();
const ms = performance.now() - t0;
check(ms < 1500, `shoal grid baked in ${ms.toFixed(0)} ms (${SHOAL_N}² nodes, ${SHOAL_CELL} m)`);

// Open water: exactly the unshoaled Gerstner sum.
{
  let maxS = 0;
  for (let i = 0; i < 200; i++) { const x = -1100 + i * 11, z = 900 - i * 3; if (terrainHeight(x, z) < -20) maxS = Math.max(maxS, Math.abs(shoalAt(x, z) - 1)); }
  check(maxS === 0, 'deep water: shoal factor exactly 1');
}
// Surf zone: waves flattened, more so on the beach than at 3 m depth.
{
  const sp = homeSpawn(HOME_ISLANDS[0].id);
  const dx = sp.bx - sp.px, dz = sp.bz - sp.pz; const L = Math.hypot(dx, dz);
  let beach = 1, mid = 0;
  for (let r = 0; r < L; r += 0.5) {
    const x = sp.px + (dx / L) * r, z = sp.pz + (dz / L) * r; const h = terrainHeight(x, z);
    if (h > 0.2) beach = Math.min(beach, shoalAt(x, z));
    if (h < -2.8 && h > -3.2) mid = shoalAt(x, z);
  }
  check(beach <= SHOAL_MIN + 0.05 && mid > beach + 0.2 && mid < 1, `surf zone: shoal ${beach.toFixed(2)} on the sand, ${mid.toFixed(2)} at 3 m depth`);
}
// GLSL path: integer texel fetch + manual bilinear (as written in client/src/render/ocean.ts) == shoalAt.
{
  const fetch = (i: number, j: number) => g[j * SHOAL_N + i];
  let maxErr = 0;
  for (let k = 0; k < 20000; k++) {
    const x = (Math.sin(k * 12.9898) * 0.5) * 2200, z = (Math.sin(k * 78.233) * 0.5) * 2200;
    const fx = (x - SHOAL_ORIGIN) / SHOAL_CELL, fz = (z - SHOAL_ORIGIN) / SHOAL_CELL;
    const i = Math.floor(fx), j = Math.floor(fz); const tx = fx - i, tz = fz - j;
    const a = fetch(i, j), b = fetch(i + 1, j), c = fetch(i, j + 1), d = fetch(i + 1, j + 1);
    const ab = a + (b - a) * tx; const v = ab + ((c + (d - c) * tx) - ab) * tz;
    maxErr = Math.max(maxErr, Math.abs(v - shoalAt(x, z)));
  }
  check(maxErr < 1e-6, `shader lookup reproduces shoalAt (max err ${maxErr.toExponential(1)})`);
}
// waveHeight is the height of the displaced Gerstner surface (the drawn vertex) at that x,z.
{
  let maxErr = 0;
  for (let k = 0; k < 2000; k++) {
    const bx = 500 + Math.sin(k) * 300, bz = -500 + Math.cos(k * 1.7) * 300, t = k * 0.37;
    const d = gerstner(bx, bz, t, [0, 0, 0]);
    maxErr = Math.max(maxErr, Math.abs(waveHeight(bx + d[0], bz + d[2], t) - d[1]));
  }
  check(maxErr < 0.02, `waveHeight matches the displaced surface vertex (max err ${(maxErr * 100).toFixed(2)} cm)`);
}
// Wading into the sea and back from every homestead beach: swim mode changes at most once each way.
{
  const cmd = (seq: number, yaw: number): InputCmd => ({ seq, mx: 0, mz: 1, yaw, pitch: 0, btn: 0 });
  let worst = 0, label = '';
  for (const isl of HOME_ISLANDS) {
    const sp = homeSpawn(isl.id);
    const w = new SimWorld(); const p = createPlayer(1, sp.px, sp.pz, sp.pface); w.players.set(1, p);
    const out = Math.atan2(sp.bx - sp.px, sp.bz - sp.pz);
    let flips = 0, last = p.mode === 'swim', seq = 0, swam = false;
    for (let i = 0; i < 60 * 14; i++) { w.applyCmd(p, cmd(++seq, out)); w.stepBoats(); const s = p.mode === 'swim'; if (s !== last) flips++; last = s; swam ||= s; }
    for (let i = 0; i < 60 * 20; i++) { w.applyCmd(p, cmd(++seq, out + Math.PI)); w.stepBoats(); const s = p.mode === 'swim'; if (s !== last) flips++; last = s; }
    if (!swam) flips = 99;
    if (flips > worst) { worst = flips; label = isl.id; }
  }
  check(worst <= 2, `beach wade out + back: ≤ 2 swim transitions on every homestead (worst ${worst}${label ? ` at ${label}` : ''})`);
}
finish('wave-agreement');
