/**
 * Pirate senses + trigger finger:
 *  - line of sight never passes through structure walls (every tall thin wall in the world), and a bot facing a
 *    player behind a wall never becomes aware of them (while the same bot spots them in the open)
 *  - reaction delay: first shot >= 0.4 s after the bot first sees its target (and after it acquires it)
 *  - accuracy: SMG gunner at 50 m vs a strafing player: hit rate over the first 2 s well under 50 %
 */
import { getStaticColliders, type BoxCollider } from '../../shared/pois';
import { losClear } from '../../shared/ai/los';
import { groundHeight, PLAYER } from '../../shared/sim/player';
import { bodyBlocked } from '../../shared/sim/staticWorld';
import { sampleHeight, ISLANDS } from '../../shared/world';
import { SIM_HZ } from '../../shared/sim/types';
import { check, finish } from './_util';
import { ROLES } from '../../server/src/ai/config';
import { pirateServer, humanInput, addTestBot, type TestBot } from './_pirates';
import type { GameServer } from '../../server/src/game';

console.log('pirates-senses');

// ───────── 1. LOS vs walls (pure) ─────────
const walls = getStaticColliders().filter((c): c is BoxCollider => c.shape === 'box' && !c.walk && c.y1 - c.y0 >= 2.4 && Math.min(c.hx, c.hz) <= 0.45 && Math.max(c.hx, c.hz) >= 1.0);
let through = 0;
for (const w of walls) {
  const thinX = w.hx < w.hz; const cs = Math.cos(w.rot), sn = Math.sin(w.rot);
  // Box-local axis → world: local (lx, lz) → (lx*cs + lz*sn, -lx*sn + lz*cs).
  const [nx, nz] = thinX ? [cs, -sn] : [sn, cs];
  const y = w.y0 + Math.min(1.5, (w.y1 - w.y0) * 0.6);
  for (const along of [-0.5, 0, 0.5]) {
    const [ax2, az2] = thinX ? [sn * along * w.hz, cs * along * w.hz] : [cs * along * w.hx, -sn * along * w.hx];
    const cx = w.x + ax2, cz = w.z + az2;
    const d = (thinX ? w.hx : w.hz) + 2.5;
    if (losClear(cx - nx * d, y, cz - nz * d, cx + nx * d, y + 0.1, cz + nz * d)) through++;
  }
}
check(walls.length >= 30, `found ${walls.length} tall walls to test`);
check(through === 0, `line of sight never passes through a wall (${through} of ${walls.length * 3} sight lines leaked)`);

// ───────── helpers ─────────
function pump(s: GameServer, ticks: number, each?: (i: number) => void): void { for (let i = 0; i < ticks; i++) { each?.(i); s.step(); } }
function place(s: GameServer, pid: number, x: number, z: number, y: number, yaw: number): void {
  const p = s.world.players.get(pid)!; p.x = x; p.z = z; p.y = groundHeight(x, z, y + 0.3); p.vx = p.vy = p.vz = 0; p.mode = 'ground'; p.face = p.yaw = yaw;
}
function standable(x: number, z: number, y: number): number | null {
  const g = groundHeight(x, z, y + 0.4);
  if (Math.abs(g - y) > 0.6 || g < 0.3) return null;
  if (bodyBlocked(x, z, 0.4, g, g + PLAYER.height, PLAYER.stepUp)) return null;
  return g;
}
/** A flat, open firing range: shooter A, target line centred on B (dist m), clear sight along B ± 5 m. */
function openRange(dist: number): { ax: number; ay: number; az: number; bx: number; by: number; bz: number; yaw: number } | null {
  for (const isl of ISLANDS) {
    for (let k = 0; k < 400; k++) {
      const a = k * 2.399, r = isl.radius * 0.7 * Math.sqrt((k % 37) / 37);
      const ax = isl.x + Math.cos(a) * r, az = isl.z + Math.sin(a) * r; const ay = standable(ax, az, sampleHeight(ax, az)); if (ay === null) continue;
      for (const da of [0, 1.6, 3.1, 4.7]) {
        const bx = ax + Math.cos(a + da) * dist, bz = az + Math.sin(a + da) * dist; const by = standable(bx, bz, sampleHeight(bx, bz)); if (by === null || Math.abs(by - ay) > 2.5) continue;
        const yaw = Math.atan2(bx - ax, bz - az); const px = Math.cos(yaw), pz = -Math.sin(yaw);
        let ok = true;
        for (const s of [-5, -2.5, 0, 2.5, 5]) {
          const sx = bx + px * s, sz = bz + pz * s; const sy = standable(sx, sz, by); if (sy === null || Math.abs(sy - by) > 0.8) { ok = false; break; }
          if (!losClear(ax, ay + 1.6, az, sx, sy + 1.0, sz) || !losClear(ax, ay + 1.6, az, sx, sy + 1.6, sz)) { ok = false; break; }
        }
        if (ok) return { ax, ay, az, bx, by, bz, yaw };
      }
    }
  }
  return null;
}

// ───────── 2. A bot facing a player behind a wall never notices them ─────────
{
  const s = pirateServer({ budget: 0, patrols: 0 });
  const hu = humanInput(s, [0, 30, 0, 0], 'Hider'); pump(s, 2);
  let tested = 0, leaked = 0, controlSeen = 0, controls = 0;
  for (const w of walls) {
    if (tested >= 14) break;
    const thinX = w.hx < w.hz; const cs = Math.cos(w.rot), sn = Math.sin(w.rot);
    const [nx, nz] = thinX ? [cs, -sn] : [sn, cs];
    const d = (thinX ? w.hx : w.hz) + 2.2;
    const ay = standable(w.x - nx * d, w.z - nz * d, w.y0), by = standable(w.x + nx * d, w.z + nz * d, w.y0);
    if (ay === null || by === null || Math.abs(ay - by) > 0.5) continue;
    if (w.y1 < ay + 2.2) continue;
    tested++;
    const yawToB = Math.atan2(nx, nz);
    const bot: TestBot = addTestBot(s, 'gunner', w.x - nx * d, ay, w.z - nz * d, yawToB, ['smg']);
    place(s, hu.pid, w.x + nx * d, w.z + nz * d, by, yawToB + Math.PI);
    let aware = 0;
    pump(s, SIM_HZ * 4, () => { hu.cmd({ mx: 0, mz: 0, yaw: yawToB + Math.PI, pitch: 0, btn: 0 }); s.world.players.get(hu.pid)!.hp = 100; aware = Math.max(aware, bot.aware.get(hu.pid) ?? 0); });
    if (aware > 0 || bot.target) leaked++;
    // Control: step out to the bot's side of the wall, 6 m in front of it, a little to the side.
    const cx = w.x - nx * (d + 6), cz = w.z - nz * (d + 6);
    const cy = standable(cx, cz, ay);
    if (cy !== null && losClear(w.x - nx * d, ay + 1.6, w.z - nz * d, cx, cy + 1.2, cz)) {
      controls++;
      place(s, hu.pid, cx, cz, cy, yawToB);
      bot.aimYaw = Math.atan2(cx - bot.pos[0], cz - bot.pos[2]);
      pump(s, SIM_HZ * 2, () => { hu.cmd({ mx: 0, mz: 0, yaw: yawToB, pitch: 0, btn: 0 }); s.world.players.get(hu.pid)!.hp = 100; });
      if (bot.target === hu.pid) controlSeen++;
    }
    s.removeNpc(bot.pid);
  }
  check(tested >= 6, `wall scenarios found (${tested})`);
  check(leaked === 0, `bot behind a wall never became aware of the player (${leaked}/${tested} leaked)`);
  check(controls === 0 || controlSeen >= controls * 0.8, `same bot spots the player in the open (${controlSeen}/${controls})`);
}

// ───────── 3. Reaction delay ─────────
const range20 = openRange(20);
check(!!range20, 'found an open 20 m range');
if (range20) {
  const s = pirateServer({ budget: 0, patrols: 0, seed: 99 });
  const r = range20;
  const hu = humanInput(s, [r.bx, r.by, r.bz, r.yaw + Math.PI], 'Target'); pump(s, 2);
  const delays: number[] = [], fromAcq: number[] = [];
  for (let trial = 0; trial < 20; trial++) {
    place(s, hu.pid, r.bx, r.bz, r.by, r.yaw + Math.PI);
    const bot = addTestBot(s, trial % 2 ? 'gunner' : 'deckhand', r.ax, r.ay, r.az, r.yaw, [trial % 2 ? 'smg' : 'pipe_pistol']);
    pump(s, SIM_HZ * 4, () => { hu.cmd({ mx: 0, mz: 0, yaw: r.yaw + Math.PI, pitch: 0, btn: 0 }); s.world.players.get(hu.pid)!.hp = 100; });
    if (bot.firstShotTick >= 0) { delays.push((bot.firstShotTick - bot.firstVisibleTick) / SIM_HZ); fromAcq.push((bot.firstShotTick - bot.acquiredTick) / SIM_HZ); }
    s.removeNpc(bot.pid);
  }
  const min = Math.min(...delays), avg = delays.reduce((a, b) => a + b, 0) / Math.max(1, delays.length);
  console.log(`  reaction: first sight -> first shot min ${min.toFixed(2)} s, avg ${avg.toFixed(2)} s; acquire -> shot min ${Math.min(...fromAcq).toFixed(2)} s (${delays.length} trials)`);
  check(delays.length >= 18, `bots opened fire in ${delays.length}/20 trials`);
  check(min >= 0.4, `never fires sooner than 0.4 s after first seeing the target (min ${min.toFixed(2)} s)`);
  check(Math.min(...fromAcq) >= 0.4, `never fires sooner than 0.4 s after acquiring the target`);
  check(avg <= 2.5, `but does react (avg ${avg.toFixed(2)} s)`);
}

// ───────── 4. Accuracy vs a strafing player (SMG gunner) ─────────
/** Strafing duel: hits / shots over the first 2 s after the first shot, after that (to 10 s), and overall. */
function duel(r: NonNullable<ReturnType<typeof openRange>>, trials: number, seed: number, role: 'gunner' | 'captain' = 'gunner') {
  let shots2 = 0, hits2 = 0, shotsLate = 0, hitsLate = 0, shotsAll = 0, hitsAll = 0;
  for (let trial = 0; trial < trials; trial++) {
    const s = pirateServer({ budget: 0, patrols: 0, seed: seed + trial });
    const hu = humanInput(s, [r.bx, r.by, r.bz, r.yaw + Math.PI], 'Strafer'); pump(s, 2);
    const bot = addTestBot(s, role, r.ax, r.ay, r.az, r.yaw, ['smg']);
    let k = trial * 17; let lastShots = 0;
    pump(s, SIM_HZ * 12, () => {
      k++;
      const p = s.world.players.get(hu.pid)!;
      // A/D strafing, switching every 0.6-1.0 s.
      hu.cmd({ mx: Math.floor(k / (36 + (trial % 3) * 12)) % 2 ? 1 : -1, mz: 0, yaw: r.yaw + Math.PI, pitch: 0, btn: 0 });
      const bp = s.world.players.get(bot.pid)!;
      const t = bot.firstShotTick >= 0 ? (s.tick - bot.firstShotTick) / SIM_HZ : -1;
      const newShots = bp.shots - lastShots; lastShots = bp.shots;
      const hit = p.hp < 100 ? 1 : 0; p.hp = 100;
      if (t >= 0 && t <= 10) { shotsAll += newShots; hitsAll += hit; if (t <= 2) { shots2 += newShots; hits2 += hit; } else { shotsLate += newShots; hitsLate += hit; } }
    });
  }
  return { shots2, hits2, shotsLate, hitsLate, shotsAll, hitsAll };
}
const range50 = openRange(50);
check(!!range50, 'found an open 50 m range');
if (range50) {
  // econ5: gunners no longer engage at 50 m (35 m clamp); the SMG aim model at 50 m is checked on a captain (80 m).
  const { shots2, hits2, shotsAll, hitsAll } = duel(range50, 8, 1000, 'captain');
  const r2 = hits2 / Math.max(1, shots2), rAll = hitsAll / Math.max(1, shotsAll);
  console.log(`  accuracy @50 m strafing: first 2 s ${hits2}/${shots2} = ${(r2 * 100).toFixed(0)} %, first 10 s ${hitsAll}/${shotsAll} = ${(rAll * 100).toFixed(0)} %`);
  check(shots2 >= 10, 'bots fired in the first 2 s');
  check(r2 < 0.3, `hit rate over the first 2 s well under 50 % (${(r2 * 100).toFixed(0)} %)`);
  check(rAll < 0.45, `still no aimbot over 10 s (${(rAll * 100).toFixed(0)} %)`);
  check(hitsAll > 0, 'but they do land hits eventually');
}
// econ5: a gunner never chip-shoots with its SMG from 50 m (engage clamp 35 m; land brains close in instead).
if (range50) {
  const d = duel(range50, 3, 3000, 'gunner');
  check(d.shotsAll === 0, `gunner holding 50 m out fires no shots (${d.shotsAll}); engage ${ROLES.gunner.engage} m`);
}
// A 1v1 against a gunner at 30 m is a real threat once it has settled, while the opening shots still miss.
const range30 = openRange(30);
check(!!range30, 'found an open 30 m range');
if (range30) {
  const d = duel(range30, 10, 2000);
  const r2 = d.hits2 / Math.max(1, d.shots2), rLate = d.hitsLate / Math.max(1, d.shotsLate);
  console.log(`  accuracy @30 m strafing: first 2 s ${d.hits2}/${d.shots2} = ${(r2 * 100).toFixed(0)} %, 2-10 s ${d.hitsLate}/${d.shotsLate} = ${(rLate * 100).toFixed(0)} %`);
  check(r2 < rLate, 'opening shots (warning shots) miss more than settled fire');
  check(rLate >= 0.18 && rLate <= 0.35, `settled hit rate 2-10 s is a real threat: ${(rLate * 100).toFixed(0)} % (target 20-30 %)`);
}

finish('pirates-senses');
