/**
 * Pirate CPU cost: every garrison awake (a player at each POI, kept alive) plus every patrol lane and one hunting
 * patrol → ~60 active bots fighting. Reports the server step cost with and without pirates, and the AI-only cost
 * (all brains + the director) per tick. Budget: 60 Hz → 16.7 ms per tick for the whole server.
 */
import { SIM_HZ } from '../../shared/sim/types';
import { warmHeightCache } from '../../shared/world';
import { GameServer, MemoryStore } from '../../server/src/game';
import { check, finish } from './_util';
import { pirateServer, addHuman } from './_pirates';
import type { PirateBase } from '../../server/src/ai/pirate';

console.log('pirates-perf');
warmHeightCache();
const WARM = SIM_HZ * 10, MEASURE = SIM_HZ * 30;

const spots = pirateServer({ patrols: 0 }, 4).pirates!.garrisons.map((g) => [g.cx, 50, g.cz, 0]);

function run(s: GameServer, onTick?: () => void): { stepMs: number; worst: number } {
  const humans = spots.map((at, i) => addHuman(s, at, `Visitor ${i}`));
  s.step();
  if (s.pirates) s.pirates.debugPatrol(humans[0].pid, 120);
  let total = 0, worst = 0;
  for (let t = 0; t < WARM + MEASURE; t++) {
    if (t % 120 === 0) humans.forEach((h) => h.ping());
    for (const h of humans) { const p = h.p(); if (p) p.hp = 100; }
    onTick?.();
    const t0 = performance.now(); s.step(); const dt = performance.now() - t0;
    if (t >= WARM) { total += dt; worst = Math.max(worst, dt); if (process.env.PERF_DBG && dt > 12) console.log(`    slow tick ${t}: ${dt.toFixed(1)} ms`); }
  }
  return { stepMs: total / MEASURE, worst };
}

// Baseline: same players, no pirates.
const base = run(new GameServer({ store: new MemoryStore(), allowDebug: true, seed: 4 }));

// With pirates: time every brain call + the director step.
const s = pirateServer({ patrols: 4 }, 4);
const d = s.pirates!;
let aiMs = 0, measuring = false, tick = 0, aiTick = 0, aiWorst = 0;
const wrapped = new Set<PirateBase>();
const wrap = (b: PirateBase): void => {
  if (wrapped.has(b)) return; wrapped.add(b);
  const orig = (b as any).command.bind(b);
  (b as any).command = (p: any) => { const t0 = performance.now(); const r = orig(p); const e = performance.now() - t0; aiTick += e; if (measuring) aiMs += e; return r; };
};
const origStep = d.step.bind(d);
d.step = () => { if (measuring) aiWorst = Math.max(aiWorst, aiTick); aiTick = 0; const t0 = performance.now(); origStep(); const e = performance.now() - t0; aiTick += e; if (measuring) aiMs += e; };
let active = 0;
const res = run(s, () => {
  tick++; measuring = tick > WARM;
  for (const b of d.landBots()) wrap(b);
  for (const pb of d.patrols) { wrap(pb.helm); wrap(pb.gunner); }
  if (tick === WARM + 1) active = d.awakeBots() + d.patrols.length * 2;
});
const aiPerTick = aiMs / MEASURE;
console.log(`  active bots: ${active} (${d.awakeBots()} land awake at the end, ${d.patrols.length} patrol boats × 2 crew)`);
console.log(`  server step: ${base.stepMs.toFixed(3)} ms/tick without pirates, ${res.stepMs.toFixed(3)} ms/tick with (worst tick ${res.worst.toFixed(1)} ms; without ${base.worst.toFixed(1)} ms)`);
console.log(`  AI only (brains + director): ${aiPerTick.toFixed(3)} ms/tick, ${(aiPerTick / Math.max(1, active) * 1000).toFixed(1)} µs per bot; worst tick ${aiWorst.toFixed(1)} ms`);
check(active >= 55, `${active} bots active`);
check(aiPerTick < 3, `AI cost ${aiPerTick.toFixed(2)} ms/tick (< 3 ms of the 16.7 ms tick)`);
check(res.stepMs < 10, `whole server step ${res.stepMs.toFixed(2)} ms/tick with pirates (< 10 ms)`);
finish('pirates-perf');
