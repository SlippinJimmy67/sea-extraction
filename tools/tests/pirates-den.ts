/**
 * play7: den readability. A player at the Quartermaster's den gate fights the garrison: every shot a pirate fires
 * must come from a body the player can see (chest in line of sight from the player's eye), and the gunners must
 * actually show themselves (step out over the ramp crest) and land hits.
 */
import { SIM_HZ } from '../../shared/sim/types';
import { losClear } from '../../shared/ai/los';
import { playerHitbox } from '../../shared/sim/hitscan';
import { pirateServer, humanInput } from './_pirates';
import { check, finish } from './_util';

const s = pirateServer({ patrols: 0 }, 3);
const d = s.pirates!;
const yaw = Math.atan2(46 - 27, -44 + 27);
const hu = humanInput(s, [27, 3.6, -27, yaw], 'Raider');
s.step(); s.step();
let shots = 0, hidden = 0, hits = 0; const shooters = new Set<number>();
const last = new Map<number, number>();
for (let t = 0; t < SIM_HZ * 25; t++) {
  if (t % 120 === 0) hu.ping();
  const me = hu.p(); if (!me) { s.step(); continue; }
  const hp0 = me.hp;
  hu.cmd({ mx: 0, mz: 0, yaw, pitch: 0.1, btn: 0 });
  s.step();
  if (me.hp < hp0) hits++;
  me.hp = 100;
  const box = playerHitbox(me, s.world.boats);
  for (const b of d.landBots()) {
    const n = b.p?.shots ?? 0; const was = last.get(b.pid) ?? n; last.set(b.pid, n);
    if (n <= was || Math.hypot(b.pos[0] - me.x, b.pos[2] - me.z) > 60) continue;
    shots += n - was; shooters.add(b.pid);
    const cy = b.pos[1] + (b.p.crouch ? 0.8 : 1.15);
    if (!losClear(box.hx, box.hy, box.hz, b.pos[0], cy, b.pos[2])) { hidden += n - was; }
  }
}
console.log(`  den gate, 25 s: ${shots} shots from ${shooters.size} pirates, ${hits} hits, ${hidden} shots from a hidden body`);
check(shots > 0 && hits > 0, `the garrison fights back (${shots} shots, ${hits} hits)`);
check(hidden <= shots * 0.05, `shots come from visible bodies (${hidden}/${shots} hidden)`);
finish('pirates-den');
