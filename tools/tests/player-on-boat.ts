/** Players standing on / jumping on / walking on moving decks stay aboard and exactly platform-relative. */
import { SimWorld } from '../../shared/sim/world';
import { createPlayer, attachToBoat, playerWorldPos } from '../../shared/sim/player';
import { createBoat } from '../../shared/sim/boat';
import { sitInSeat, findInteraction } from '../../shared/sim/interact';
import { BOATS, BOAT_TYPES, onDeck } from '../../shared/boats';
import { BTN, type InputCmd } from '../../shared/sim/types';
import { sampleHeight as terrainHeight } from '../../shared/world';
import { beachSpawn as homeSpawn } from '../../shared/sim/spawn';
import { waveHeight } from '../../shared/waves';
import { check, finish } from './_util';

console.log('player-on-boat');
const cmd = (seq: number, o: Partial<InputCmd> = {}): InputCmd => ({ seq, mx: 0, mz: 0, yaw: 0, pitch: 0, btn: 0, ...o });

for (const type of BOAT_TYPES) {
  const def = BOATS[type];
  const w = new SimWorld();
  const b = createBoat(1, type, 600, -600, 0.4); w.boats.set(1, b);
  const driver = createPlayer(1, 600, -600); w.players.set(1, driver);
  attachToBoat(driver, b, 0, def.deckY, 0, 0, 0, 0); sitInSeat(driver, b, 0);
  const rider = createPlayer(2, 600, -600); w.players.set(2, rider);
  // Rider stands on a free patch of deck (clear of cabins, winches, seats): scan from midships aft.
  let sx = 0, sz = 0;
  scan: for (let z = 0; z > def.deckZ0 + 0.6; z -= 0.1) for (const x of [0, 0.4, -0.4]) {
    if (!onDeck(def, x, z, -0.6)) continue;
    if (def.obstacles.some((o) => Math.abs(x - o.x) < o.hx + 0.6 && Math.abs(z - o.z) < o.hz + 0.6)) continue;
    sx = x; sz = z; break scan;
  }
  attachToBoat(rider, b, sx, def.deckY, sz, 0, 0, 0);
  let maxDrift = 0, detached = false, seq = 0, jumps = 0, landed = 0;
  // 60 s: driver full throttle with S-turns; rider stands still, sometimes jumps.
  for (let i = 0; i < 3600; i++) {
    seq++;
    w.applyCmd(driver, cmd(seq, { mz: 1, mx: 0.5 + 0.5 * Math.sin(i * 0.01) }));
    const jump = i % 240 === 0;
    w.applyCmd(rider, cmd(seq, { btn: jump ? BTN.JUMP : 0 }));
    if (jump) jumps++;
    w.stepBoats();
    if (rider.boat !== 1) { detached = true; break; }
    if (rider.mode === 'ground') {
      if (i % 240 > 60) landed++;
      maxDrift = Math.max(maxDrift, Math.hypot(rider.x - sx, rider.z - sz), Math.abs(rider.y - def.deckY));
    }
  }
  const speed = Math.hypot(b.vx, b.vz);
  check(!detached && maxDrift < 1e-9, `${type}: idle rider stays put on a ${speed.toFixed(1)} m/s deck for 60 s incl. ${jumps} jumps (drift ${maxDrift.toExponential(1)} m)`);
  // Rider walks in a small circle on deck for 20 s → stays aboard.
  let left = false;
  for (let i = 0; i < 1200; i++) {
    seq++;
    w.applyCmd(driver, cmd(seq, { mz: 1, mx: 0.3 }));
    w.applyCmd(rider, cmd(seq, { mz: 0.5, yaw: i * 0.12 }));
    w.stepBoats();
    if (rider.boat !== 1) { left = true; break; }
  }
  check(!left, `${type}: rider walking in circles on deck stays aboard`);
}

// Walking off the edge drops you into the sea, swimming, in world space.
{
  const w = new SimWorld();
  const b = createBoat(1, 'skiff', 600, -600, 0); w.boats.set(1, b);
  const p = createPlayer(2, 600, -600); w.players.set(2, p);
  attachToBoat(p, b, 0, BOATS.skiff.deckY, 0, 0, 0, 0);
  let seq = 0;
  for (let i = 0; i < 240; i++) { w.applyCmd(p, cmd(++seq, { mx: p.boat ? 1 : 0, yaw: 0 })); w.stepBoats(); }
  check(p.boat === 0 && p.mode === 'swim', `walking off the side → world space, swimming (mode ${p.mode})`);
  // Swim back toward the hull until the prompt appears, then board again with E.
  for (let i = 0; i < 300 && !findInteraction(w, p); i++) { w.applyCmd(p, cmd(++seq, { mx: -1, yaw: 0 })); w.stepBoats(); }
  const it = findInteraction(w, p);
  check(!!it && it.kind === 'board', `in water next to boat: prompt "${it?.label}"`);
  w.applyCmd(p, cmd(++seq, { btn: BTN.INTERACT })); w.stepBoats();
  check(p.boat === 1 && p.mode === 'seat' && b.seats[0] === 2, 'E boards into the helm');
  w.applyCmd(p, cmd(++seq, { btn: 0 })); w.applyCmd(p, cmd(++seq, { btn: BTN.INTERACT })); w.stepBoats();
  check(p.boat === 1 && p.mode === 'ground' && b.seats[0] === 0, 'E again leaves the helm onto the deck');
}

// On-foot: 60 s of random running on the home island never ends below the terrain.
{
  const w = new SimWorld(); const sp = homeSpawn('home_3');
  const p = createPlayer(1, sp.px, sp.pz, sp.pface); w.players.set(1, p);
  let below = 0, nan = false, yaw = sp.pface, swims = 0;
  for (let i = 0; i < 3600; i++) {
    if (i % 90 === 0) yaw += 1.3;
    w.applyCmd(p, cmd(i + 1, { mz: 1, yaw, btn: BTN.SPRINT | (i % 50 === 0 ? BTN.JUMP : 0) })); w.stepBoats();
    if (![p.x, p.y, p.z].every(Number.isFinite)) { nan = true; break; }
    if (p.y < terrainHeight(p.x, p.z) - 1e-6) below++;
    if (p.mode === 'swim') swims++;
  }
  check(!nan && below === 0, `60 s random running: never below terrain (${below} violations, ${swims} swim ticks)`);
  // Standing still on a slope doesn't slide.
  const q = createPlayer(2, sp.px, sp.pz); w.players.set(2, q);
  const x0 = q.x, z0 = q.z;
  for (let i = 0; i < 600; i++) { w.applyCmd(q, cmd(i + 1)); w.stepBoats(); }
  check(Math.hypot(q.x - x0, q.z - z0) < 1e-6, 'idle player on the beach does not slide');
  void waveHeight;
}
finish('player-on-boat');
