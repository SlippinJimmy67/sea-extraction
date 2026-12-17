/**
 * A pirate kills an idle player (the `?autotest=pirates` scene at Palm Cay, with the real GameServer + NetClient):
 *  - the client sees HP 0 together with the death event, the death screen countdown and an emptied hotbar
 *  - the countdown never drops out while the body is dead (no "0 HP, standing, no overlay" frames)
 *  - the player always respawns at the homestead with full health
 */
import { Harness } from './_harness';
import { check, finish } from './_util';
import { SIM_HZ } from '../../shared/sim/types';
import { PLAYER } from '../../shared/sim/player';
import { HOMESTEADS } from '../../shared/pois';
import { RESPAWN_S } from '../../server/src/game';

console.log('pirate-death');
const sx = 694.1, sz = 85.4; const x = 674, z = 76; // same pose as the client's `pirates` autotest
const h = new Harness({ pirates: true });
const { client } = h.client('Victim', { at: [x, 2.5, z, Math.atan2(sx - x, sz - z)], kit: ['revolver', 'bandage'] }, 4);
let killedTick = -1, sawDeathEv = false, gapTicks = 0, respawnTick = -1, minHp = PLAYER.hp;
let eqAtDeath = '';
for (let i = 0; i < SIM_HZ * 240 && respawnTick < 0; i++) {
  h.step();
  // Idle player: keep sending empty commands like the client does.
  if (client.predictor?.me) { client.pushCmd({ mx: 0, mz: 0, yaw: 0, pitch: 0, btn: 0, slot: client.predictor.me.slot, vt: h.tick }); client.flush(); }
  for (const e of client.takeEvents()) if (e.e === 'death' && e.id === client.myId) sawDeathEv = true;
  const me = client.predictor?.me; if (!me) continue;
  minHp = Math.min(minHp, me.hp);
  if (killedTick < 0 && me.hp <= 0) { killedTick = h.tick; }
  if (killedTick >= 0 && respawnTick < 0) {
    if (me.hp <= 0 && client.deathCountdown === null) gapTicks++;
    if (h.tick === killedTick + 10) eqAtDeath = me.eq.join(',');
    if (me.hp > 0) respawnTick = h.tick;
  }
}
check(killedTick > 0, `the deckhands kill an idle player (after ${(killedTick / SIM_HZ).toFixed(1)} s)`);
check(sawDeathEv, 'the client receives its own death event');
check(gapTicks === 0, `death screen shows on every tick the body is at 0 HP (${gapTicks} ticks without it)`);
check(eqAtDeath === ',,', `hotbar is empty while dead (gear is in the sack): [${eqAtDeath}]`);
const dt = (respawnTick - killedTick) / SIM_HZ;
check(respawnTick > 0 && Math.abs(dt - RESPAWN_S) < 1, `respawns ${dt.toFixed(1)} s after death (RESPAWN_S ${RESPAWN_S})`);
const me = client.predictor?.me;
check(!!me && me.hp === PLAYER.hp, `full health after respawn (${me?.hp})`);
const home = HOMESTEADS.find((hs) => hs.islandId === client.home) ?? HOMESTEADS[0];
const dHome = me ? Math.hypot(me.x - home.stash[0], me.z - home.stash[2]) : 1e9;
check(dHome < 120, `back at the homestead (${dHome.toFixed(0)} m from the stash)`);
h.run(SIM_HZ);
check(client.deathCountdown === null && client.deadFor === 0, 'no death screen once alive again');
finish('pirate-death');
process.exit(process.exitCode ?? 0);
