/** Two independent SimWorlds fed identical inputs must produce bit-identical states. */
import { SimWorld } from '../../shared/sim/world';
import { createPlayer } from '../../shared/sim/player';
import { createBoat } from '../../shared/sim/boat';
import { sitInSeat } from '../../shared/sim/interact';
import { attachToBoat } from '../../shared/sim/player';
import { homeSpawn } from '../../shared/sim/spawn';
import { BTN, type InputCmd } from '../../shared/sim/types';
import { mulberry32 } from '../../shared/rng';
import { check, finish } from './_util';

function build(): SimWorld {
  const w = new SimWorld();
  const sp = homeSpawn('home_0');
  const p0 = createPlayer(1, sp.px, sp.pz, sp.pface); p0.y = sp.py; w.players.set(1, p0);
  const b = createBoat(1, 'skiff', sp.bx, sp.bz, sp.byaw);
  w.boats.set(1, b);
  const driver = createPlayer(2, sp.bx, sp.bz);
  w.players.set(2, driver);
  attachToBoat(driver, b, 0, 0, 0, 0, 0, 0); sitInSeat(driver, b, 0);
  w.boats.set(2, createBoat(2, 'trawler', sp.bx + 30, sp.bz + 10, 1));
  return w;
}
function inputs(seed: number, n: number): InputCmd[][] {
  const r = mulberry32(seed); const out: InputCmd[][] = [];
  let yaw = 0;
  for (let i = 0; i < n; i++) {
    yaw += (r() - 0.5) * 0.1;
    const btn = (r() < 0.02 ? BTN.JUMP : 0) | (r() < 0.5 ? BTN.SPRINT : 0) | (r() < 0.003 ? BTN.INTERACT : 0);
    out.push([
      { seq: i + 1, mx: Math.round((r() - 0.5) * 2), mz: r() < 0.8 ? 1 : 0, yaw, pitch: 0, btn },
      { seq: i + 1, mx: Math.sin(i * 0.01), mz: 1, yaw: 0, pitch: 0, btn: 0 },
    ]);
  }
  return out;
}

console.log('sim-determinism');
const A = build(), B = build();
const cmds = inputs(42, 60 * 120);
let firstDiff = -1;
for (let i = 0; i < cmds.length; i++) {
  for (const w of [A, B]) {
    w.applyCmd(w.players.get(1)!, cmds[i][0]);
    w.applyCmd(w.players.get(2)!, cmds[i][1]);
    w.stepBoats();
  }
  if (firstDiff < 0 && i % 30 === 0 && JSON.stringify([...A.players.values(), ...A.boats.values()]) !== JSON.stringify([...B.players.values(), ...B.boats.values()])) firstDiff = i;
}
check(firstDiff < 0, `2 minutes of mixed walking/driving identical across runs${firstDiff >= 0 ? ` (diverged at ${firstDiff})` : ''}`);
const s = JSON.stringify([...A.players.values(), ...A.boats.values()]);
check(!s.includes('null') && !s.includes('NaN'), 'no NaN in state');
const b1 = A.boats.get(1)!;
check(Math.hypot(b1.x - homeSpawn('home_0').bx, b1.z - homeSpawn('home_0').bz) > 50, `driven skiff moved (${Math.hypot(b1.x - homeSpawn('home_0').bx, b1.z - homeSpawn('home_0').bz).toFixed(0)} m)`);
finish('sim-determinism');
