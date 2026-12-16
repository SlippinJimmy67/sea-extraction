/** Every boat type survives 10 simulated minutes of mixed driving in calm and rough seas without flipping or exploding. */
import { createBoat, stepBoat } from '../../shared/sim/boat';
import { BOAT_TYPES, BOATS } from '../../shared/boats';
import { SIM_DT } from '../../shared/sim/types';
import { waveHeight, setSeaState } from '../../shared/waves';
import { check, finish } from './_util';

console.log('boat-stability');
for (const sea of [1.0, 1.5]) {
  setSeaState(sea);
  for (const type of BOAT_TYPES) {
    const def = BOATS[type];
    const b = createBoat(1, type, 640, -640, 0.7); b.seats[0] = 99;
    let maxP = 0, maxR = 0, maxSpeed = 0, maxSub = 0, maxAir = 0, bad = false, maxVy = 0;
    const ticks = 60 * 600;
    for (let i = 0; i < ticks; i++) {
      const t = i * SIM_DT; const phase = Math.floor(i / 1800) % 4;
      b.inThrottle = phase === 3 ? -1 : phase === 2 ? 0 : 1;
      b.inSteer = phase === 0 ? 0.7 : phase === 1 ? -1 : Math.sin(i * 0.004);
      stepBoat(b, t);
      if (![b.x, b.y, b.z, b.pitch, b.roll, b.yaw, b.vx, b.vy, b.vz].every(Number.isFinite)) { bad = true; break; }
      maxP = Math.max(maxP, Math.abs(b.pitch)); maxR = Math.max(maxR, Math.abs(b.roll));
      maxSpeed = Math.max(maxSpeed, Math.hypot(b.vx, b.vz)); maxVy = Math.max(maxVy, Math.abs(b.vy));
      if (i > 120) { const d = b.y - waveHeight(b.x, b.z, t); maxSub = Math.max(maxSub, -d); maxAir = Math.max(maxAir, d); }
    }
    // maxAir = hull centre above the local surface. In the sea-1.5 storm (8 m crest-to-trough) a runner launched off a
    // crest at the clamped 6.5 m/s climb (~2 m ballistic) can find all of its hull over a trough a second later.
    const label = `${type.padEnd(7)} sea ${sea}: pitch ${(maxP * 57.3).toFixed(0)}° roll ${(maxR * 57.3).toFixed(0)}° speed ${maxSpeed.toFixed(1)}/${def.maxSpeed} sub ${maxSub.toFixed(2)}m air ${maxAir.toFixed(2)}m vy ${maxVy.toFixed(1)}`;
    check(!bad && maxP < 0.5 && maxR < 0.56 && maxSpeed < def.maxSpeed * 1.35 && maxSub < def.draft + def.freeboard + 0.3 && maxAir < (sea > 1 ? 7 : 6) && maxVy < 16, label);
  }
}
setSeaState(1);
finish('boat-stability');
