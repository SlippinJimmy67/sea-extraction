/**
 * Pirate navigation soak: every garrison awake (one player per POI, teleported to a random spot every 30 s so the
 * pirates patrol, chase, search and return), 5 simulated minutes. No pirate may end up in the sea or stuck.
 * Also reports nav grid build times.
 */
import { SIM_HZ } from '../../shared/sim/types';
import { sampleHeight, warmHeightCache } from '../../shared/world';
import { structureGround } from '../../shared/sim/staticWorld';
import { groundHeight } from '../../shared/sim/player';
import { mulberry32 } from '../../shared/rng';
import { check, finish } from './_util';
import { pirateServer, addHuman } from './_pirates';
import type { LandPirate } from '../../server/src/ai/land';

console.log('pirates-nav');
const MINUTES = Number(process.env.PIRATE_SOAK_MIN ?? 5);
warmHeightCache();
const s = pirateServer({ patrols: 0 }, 11);
const d = s.pirates!;
const rnd = mulberry32(5);
const humans = d.garrisons.map((g) => addHuman(s, [g.cx, 50, g.cz, 0], `Visitor ${g.id}`));
s.step(); s.step();
// Build grids up front (timed).
let buildMs = 0; let maxBuild = 0;
for (const g of d.garrisons) { const n = g.nav; buildMs += n.buildMs; maxBuild = Math.max(maxBuild, n.buildMs); }
console.log(`  nav grids: ${d.garrisons.length} built in ${buildMs.toFixed(0)} ms total (max ${maxBuild.toFixed(0)} ms), ${d.garrisons.reduce((a, g) => a + g.nav.nodeCount, 0)} nodes, ${d.garrisons.reduce((a, g) => a + g.nav.covers.length, 0)} cover points`);

function teleport(i: number): void {
  const g = d.garrisons[i]; const hp = humans[i].p(); if (!hp) return;
  const n = g.nav.randomNear(g.cx, 2, g.cz, 45, rnd, 40);
  if (n < 0) return;
  hp.x = g.nav.nodeX(n); hp.z = g.nav.nodeZ(n); hp.y = groundHeight(hp.x, hp.z, g.nav.nodeY(n) + 0.3); hp.vx = hp.vy = hp.vz = 0; hp.mode = 'ground';
}
humans.forEach((_, i) => teleport(i));

const bots = (): LandPirate[] => d.landBots().filter((b) => b.alive);
const total = bots().length;
check(total >= 45, `${total} land pirates spawned (budget ${d.opts.budget})`);
const inSea = new Set<number>(); const stuckBots = new Set<number>();
const hist = new Map<number, { x: number; y: number; z: number; still: number }>();
const statesSeen = new Map<string, number>();
const t0 = performance.now();
const ticks = MINUTES * 60 * SIM_HZ;
for (let t = 0; t < ticks; t++) {
  if (t % (SIM_HZ * 30) === 0) humans.forEach((_, i) => teleport(i));
  if (t % 120 === 0) humans.forEach((h) => h.ping());
  for (const h of humans) { const p = h.p(); if (p) p.hp = 100; }
  s.step();
  if (t % SIM_HZ === 0) {
    for (const b of bots()) {
      statesSeen.set(b.state, (statesSeen.get(b.state) ?? 0) + 1);
      const p = b.p; const [x, y, z] = b.pos;
      const floor = structureGround(x, z, y + 0.2, 0.6, 0.3);
      if (p.mode === 'swim' || (sampleHeight(x, z) < -0.35 && floor === -Infinity && p.mode !== 'climb')) { if (!inSea.has(b.pid)) console.log(`  in sea: #${b.pid} ${b.role} ${b.squad.nav ? '' : ''}at ${x.toFixed(1)},${y.toFixed(1)},${z.toFixed(1)} state ${b.state}`); inSea.add(b.pid); }
    }
  }
  if (t % SIM_HZ === 0) {
    // Stuck = wanted to move for 30 s straight and never got more than 1 m from where that started.
    for (const b of bots()) {
      const [x, y, z] = b.pos; const moving = b.wantsToMove && !(b.patrol === null && b.state === 'return');
      let h = hist.get(b.pid);
      if (!h || !moving || Math.hypot(x - h.x, z - h.z) + Math.abs(y - h.y) > 1.0) { h = { x, y, z, still: 0 }; hist.set(b.pid, h); }
      if (moving && ++h.still >= 30 && !stuckBots.has(b.pid)) { stuckBots.add(b.pid); console.log(`  stuck: #${b.pid} ${b.role} ${b.state} at ${x.toFixed(1)},${y.toFixed(1)},${z.toFixed(1)}`); }
    }
  }
}
const wall = (performance.now() - t0) / 1000;
const hopeless = bots().reduce((a, b) => a + b.stuckEvents, 0);
const fails = bots().reduce((a, b) => a + b.planFails, 0);
console.log(`  ${MINUTES} sim min in ${wall.toFixed(1)} s wall; states (bot-seconds): ${[...statesSeen].map(([k, v]) => `${k} ${v}`).join(', ')}`);
console.log(`  give-ups after 4 failed unstick attempts: ${hopeless}; unreachable goals: ${fails} (${d.garrisons.reduce((a, g) => a + g.nav.fastFails, 0)} answered instantly by component labels, ${d.garrisons.reduce((a, g) => a + g.nav.searches, 0)} A* searches)`);
check(inSea.size === 0, `no pirate fell into the sea (${inSea.size})`);
check(stuckBots.size === 0, `no pirate stuck for 30 s while trying to move (${stuckBots.size})`);
check(bots().length === total, 'nobody died (pirates never hurt each other)');
check((statesSeen.get('combat') ?? 0) > 0 && (statesSeen.get('patrol') ?? 0) > 0, 'pirates both patrolled and fought');
finish('pirates-nav');
