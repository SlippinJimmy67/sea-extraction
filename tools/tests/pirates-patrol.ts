/**
 * Pirate patrol boats.
 *  1. Cruise soak: every lane's patrol sails for 10 simulated minutes with nobody around. No beaching (grounded
 *     ticks), no flip (max roll), they actually travel their lanes.
 *  2. Engagement: a player skiff puttering along; a patrol appears 120 m away. It must hail first, close in, circle
 *     at roughly 25-40 m and have its gunner shoot (missing plenty), never ramming the player into the shallows.
 *  3. Steal: kill the crew, take the helm → the boat is the player's (director.stolen), the hold has loot.
 */
import { SIM_HZ } from '../../shared/sim/types';
import { sampleHeight, warmHeightCache } from '../../shared/world';
import { PROTOCOL_VERSION, type ServerMsg } from '../../shared/protocol';
import { sitInSeat, leaveSeat } from '../../shared/sim/interact';
import { check, finish } from './_util';
import { pirateServer } from './_pirates';

console.log('pirates-patrol');
warmHeightCache();
const MINUTES = Number(process.env.PATROL_SOAK_MIN ?? 10);

// ---- 1. cruise soak --------------------------------------------------------------------------------------------
{
  const s = pirateServer({ patrols: 4, budget: 0 }, 3);
  const d = s.pirates!;
  check(d.patrols.length === 4, `${d.patrols.length} patrol boats on ${d.patrols.length} lanes`);
  const travelled = d.patrols.map(() => 0);
  const last = d.patrols.map((pb) => { const b = pb.boat!; return [b.x, b.z]; });
  let minDepth = Infinity; let flips = 0;
  const t0 = performance.now();
  for (let t = 0; t < MINUTES * 60 * SIM_HZ; t++) {
    s.step();
    if (t % SIM_HZ === 0) d.patrols.forEach((pb, i) => {
      const b = pb.boat; if (!b) return;
      travelled[i] += Math.hypot(b.x - last[i][0], b.z - last[i][1]); last[i] = [b.x, b.z];
      minDepth = Math.min(minDepth, -sampleHeight(b.x, b.z));
      if (Math.abs(b.roll) > 1.2 || Math.abs(b.pitch) > 1.2) flips++;
    });
  }
  console.log(`  ${MINUTES} sim min in ${((performance.now() - t0) / 1000).toFixed(1)} s wall`);
  d.patrols.forEach((pb, i) => console.log(`  lane ${i} ${pb.boat?.type}: ${travelled[i].toFixed(0)} m, state ${pb.state}, grounded ticks ${pb.groundedTicks}, max roll ${pb.maxRoll.toFixed(2)} rad`));
  check(d.patrols.every((pb) => pb.state === 'cruise' && !!pb.boat), 'all patrols still cruising');
  check(d.patrols.every((pb) => pb.groundedTicks === 0), 'no patrol boat ever grounded');
  check(d.patrols.every((pb) => pb.maxRoll < 0.6) && flips === 0, 'no patrol boat flipped or rolled past 0.6 rad');
  check(travelled.every((m) => m > MINUTES * 60 * 2.5), `every patrol kept moving (min ${Math.min(...travelled).toFixed(0)} m)`);
  check(minDepth > 0.8, `shallowest water under a patrol hull ${minDepth.toFixed(1)} m`);
}

// ---- 2. engagement + 3. steal -----------------------------------------------------------------------------------
{
  const s = pirateServer({ patrols: 0, budget: 0 }, 9);
  const d = s.pirates!;
  let pid = 0; let seq = 0;
  const shouts: { k: string; tick: number }[] = [];
  const h = s.connect({
    send: (m: ServerMsg) => {
      if (m.t === 'welcome') pid = m.id;
      if (m.t === 'snap' && (m as any).ev) for (const e of (m as any).ev) if (e.e === 'shout') shouts.push({ k: e.k, tick: s.world.tick });
    }, close: () => {},
  });
  h.message({ t: 'hello', v: PROTOCOL_VERSION, name: 'Sailor', token: '', debug: { boat: 'skiff', start: 'helm', near: 'cay_b', kit: ['ar', 'revolver'] } });
  s.step();
  const me = () => s.world.players.get(pid)!;
  d.debugPatrol(pid, 120);
  const pb = d.patrols[d.patrols.length - 1];
  check(!!pb && pb.state === 'cruise', 'debug patrol spawned 120 m away');
  const gunner = () => s.world.players.get(pb.gunner.pid)!;
  let hits = 0; let hailTick = -1; let firstShotTick = -1; const orbit: number[] = []; let myGrounded = 0;
  const start = s.world.tick;
  for (let t = 0; t < SIM_HZ * 45; t++) {
    // Slow lazy circle, like a player looking for the cay.
    h.message({ t: 'input', cmds: [{ seq: ++seq, mx: 0.25, mz: 0.35, yaw: 0, pitch: 0, btn: 0 }] as any });
    if (t % 120 === 0) h.message({ t: 'ping', c: 0 });
    const before = me().hp;
    s.step();
    if (me().hp < before) hits++;
    me().hp = 100;
    if (hailTick < 0 && pb.state === 'engage') hailTick = s.world.tick;
    if (firstShotTick < 0 && gunner().shots > 0) firstShotTick = s.world.tick;
    const b = pb.boat, mb = s.world.boats.get(me().boat);
    if (mb && mb.grounded > 0.3) myGrounded++;
    if (b && mb && t > SIM_HZ * 20) orbit.push(Math.hypot(b.x - mb.x, b.z - mb.z));
  }
  const shots = gunner().shots;
  orbit.sort((a, b) => a - b);
  const med = orbit[orbit.length >> 1] ?? Infinity;
  console.log(`  engage at ${((hailTick - start) / SIM_HZ).toFixed(1)} s, first shot ${((firstShotTick - start) / SIM_HZ).toFixed(1)} s, shots ${shots}, hits ${hits}, orbit median ${med.toFixed(1)} m (p10 ${orbit[orbit.length * 0.1 | 0]?.toFixed(1)}, p90 ${orbit[orbit.length * 0.9 | 0]?.toFixed(1)})`);
  console.log(`  shouts: ${shouts.map((x) => x.k).join(', ') || '(none captured)'}`);
  check(hailTick > 0, 'patrol noticed the player boat and engaged');
  check(firstShotTick > 0 && firstShotTick - hailTick >= SIM_HZ * 1.9, 'hail first: no shot until ~2 s after engaging');
  check(shots > 10, `gunner fired (${shots} rounds)`);
  check(hits < shots * 0.5, `gunner misses plenty from a moving deck (${hits} hit ticks for ${shots} rounds)`);
  check(med > 18 && med < 50, `circles at ${med.toFixed(0)} m (target 25-40)`);
  check(pb.groundedTicks === 0, 'patrol did not beach while hunting');

  // Steal: kill both crew, step into the helm.
  for (const id of [pb.helm.pid, pb.gunner.pid]) (s as any).damagePlayer(id, 999, pid, false, [0, 0, 0], 'ar');
  for (let t = 0; t < SIM_HZ; t++) s.step();
  check(pb.state === 'derelict', `crew dead → derelict (${pb.state})`);
  const bid = pb.boatId; const pboat = s.world.boats.get(bid)!;
  const hold = s.holds.get(bid);
  const holdItems = hold ? hold.filter((x: any) => x).length : 0;
  check(holdItems > 0, `derelict hold holds loot (${holdItems} stacks)`);
  const p = me(); leaveSeat(p, s.world.boats.get(p.boat)!);
  sitInSeat(p, pboat, 0);
  for (let t = 0; t < SIM_HZ; t++) s.step();
  check(d.stolenBy(bid) === pid && pboat.owner === pid, 'player at the helm stole the patrol boat (director.stolen)');
  check(s.world.boats.has(bid), 'stolen boat stays in the world');
}

finish('pirates-patrol');
