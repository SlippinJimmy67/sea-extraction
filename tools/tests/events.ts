/**
 * events6: world events. The director schedules (solo too) and expires events; the supply barge stands as solid deck
 * with crates and sinks (its loot lost); the smugglers' drop opens once after an 8 s interruptible pry; the extraction
 * buoy banks loot while open and not after; the squall keeps the shared wave surface consistent between server,
 * client and the shader formula; heavy cargo triggers the red-smoke flare by value.
 */
import { Harness, openAll } from './_harness';
import { BTN, SIM_HZ } from '../../shared/sim/types';
import { playerWorldPos, attachToBoat, groundHeight } from '../../shared/sim/player';
import { structureGround, dynamicColliderCount } from '../../shared/sim/staticWorld';
import { BOATS } from '../../shared/boats';
import { gerstner, waveHeight, setSquall, squall, squallFactor, squallStrength, type SquallState } from '../../shared/waves';
import { BARGE, DROP, BUOY, FLARE, EVENT_TUNING, bargeSites, beachSites, buoySites, bargeToWorld, makeSquall, squallCentre, type WorldEventView } from '../../shared/events';
import { mulberry } from '../../server/src/loot';
import { check, finish } from './_util';

console.log('events');
type Srv = Harness['server'];
const dmg = (s: Srv, pid: number) => (s as unknown as { damagePlayer(v: number, d: number, by: number, head: boolean, from: number[], w: string): void }).damagePlayer(pid, 3, 0, false, [0, 0, 0], 'smg');
const hold = (h: Harness, c: ReturnType<Harness['client']>['client'], ticks: number, btn: (i: number) => number) => {
  const me = h.server.world.players.get(c.myId)!;
  for (let i = 0; i < ticks; i++) { c.pushCmd({ mx: 0, mz: 0, yaw: me.yaw, pitch: 0, btn: btn(i), slot: 1 }); c.flush(); h.step(); }
};

// ── sites ──
{
  check(bargeSites().length >= 6, `barge sites on the sea lanes (${bargeSites().length})`);
  check(beachSites().length >= 15 && new Set(beachSites().map((b) => b.island)).size >= 5, `drop beaches on ${new Set(beachSites().map((b) => b.island)).size} islands (${beachSites().length})`);
  check(buoySites().length >= 6, `buoy sites in open water (${buoySites().length})`);
}

// ── 1. director schedules (solo) and expires ──
{
  const h = new Harness({ seed: 3 });
  const a = h.client('solo'); openAll(); h.run(20);
  const ev = h.server.wevents!;
  const seen = new Map<number, WorldEventView>(); let radio = 0; let maxLive = 0;
  const T = (EVENT_TUNING.firstDelayS + EVENT_TUNING.intervalS[0] + EVENT_TUNING.jitterS + 30) * SIM_HZ;
  let firstAt = -1;
  for (let i = 0; i < T; i++) {
    h.step();
    if (i % 30 === 0) {
      for (const e of a.client.worldEvents) { if (!seen.has(e.id)) { seen.set(e.id, e); if (firstAt < 0) firstAt = h.tick / SIM_HZ; } }
      radio += a.client.takeRadio().length;
      maxLive = Math.max(maxLive, a.client.worldEvents.filter((e) => e.kind !== 'flare').length);
    }
  }
  check(seen.size >= 2, `solo: ${seen.size} events in ${(T / SIM_HZ / 60).toFixed(1)} min (${[...seen.values()].map((e) => e.kind).join(', ')})`);
  check(firstAt >= EVENT_TUNING.firstDelayS && firstAt < EVENT_TUNING.firstDelayS + 5, `first event after ${firstAt.toFixed(0)} s`);
  check(maxLive === 1, `solo: one event at a time (max ${maxLive})`);
  check(radio >= seen.size, `each announced by radio (${radio} calls)`);
  // Every event that ran its course expired (the director forgets it, the client list follows).
  const ended = [...seen.values()].filter((e) => e.t1 < h.tick / SIM_HZ - 2);
  check(ended.length >= 1 && ended.every((e) => !ev.live.has(e.id) && !a.client.worldEvents.some((x) => x.id === e.id)), `expired events are gone from server and client (${ended.length})`);
  ev.clear();
}
// Crowd: two at once, far apart.
{
  const h = new Harness({ seed: 4 });
  const cl = Array.from({ length: 5 }, (_, i) => h.client(`p${i}`)); openAll(); h.run(20);
  h.run((EVENT_TUNING.firstDelayS + 3) * SIM_HZ);
  const live = cl[0].client.worldEvents.filter((e) => e.kind !== 'flare');
  check(live.length === 2, `5 players: two concurrent events (${live.map((e) => `${e.kind} ${e.where}`).join(' / ')})`);
  if (live.length === 2) check(Math.hypot(live[0].x - live[1].x, live[0].z - live[1].z) > 300, `…far apart (${Math.hypot(live[0].x - live[1].x, live[0].z - live[1].z).toFixed(0)} m)`);
  h.server.wevents!.clear();
}

// ── 2. supply barge: deck, crates, crew; sinks and the loot is lost ──
{
  const h = new Harness({ seed: 5, pirates: { patrols: 0 } });
  const a = h.client('raider', { start: 'shore' }); openAll(); h.run(20);
  const s = h.server; const ev = s.wevents!;
  const site = bargeSites()[0];
  const id = ev.start('barge', { x: site.x, z: site.z }); h.run(5);
  const v = a.client.worldEvents.find((e) => e.id === id)!;
  check(!!v && v.kind === 'barge' && v.state === 'active', `barge announced ${v?.where}`);
  check(dynamicColliderCount(`ev:${id}`) > 0 && structureGround(v.x, v.z, BARGE.deck, 0.5) > BARGE.deck - 0.05, 'deck is solid structure at the barge (server + client share it)');
  const crates = [...s.containers.values()].filter((k) => k.name.startsWith('Barge'));
  check(crates.length === BARGE.crates.length && crates.every((k) => k.tier >= 3 && k.items.some(Boolean)), `${crates.length} tier 3-4 crates on deck`);
  const crew = [...s.world.players.values()].filter((p) => s.isNpc(p.id) && Math.hypot(p.x - v.x, p.z - v.z) < BARGE.hz + 3);
  check(crew.length === BARGE.crew.length && crew.every((p) => p.y > BARGE.deck - 0.1), `pirate crew of ${crew.length} aboard`);
  // A player walks up the stern ramp out of the water onto the deck.
  const me = s.world.players.get(a.client.myId)!;
  const [rx, rz] = bargeToWorld(v.x, v.z, v.yaw, 0, -BARGE.hz - 6.2);
  s.debugPlace(a.client.myId, rx, rz, v.yaw); me.y = -1.2; me.mode = 'swim';
  for (let i = 0; i < 60 * 4; i++) { a.client.pushCmd({ mx: 0, mz: 1, yaw: v.yaw, pitch: 0, btn: BTN.SPRINT, slot: 1 }); a.client.flush(); h.step(); }
  const wp = playerWorldPos(me, s.world.boats);
  check(me.mode === 'ground' && wp[1] > BARGE.deck - 0.1, `swam to the stern ramp and walked up onto the deck (y ${wp[1].toFixed(2)}, ${me.mode})`);
  // Fast-forward to the sinking: warning, then gone.
  const sack = (s as unknown as { wevents: unknown }) && [...s.containers.values()].length;
  ev.debugShift(id, v.t1 - BARGE.sinkS - s.world.time + 0.2);
  h.run(30);
  check(a.client.worldEvents.find((e) => e.id === id)?.state === 'sinking', 'sinking warning a minute before');
  me.hp = 100; // the crew has had a minute to shoot at us
  const onDeck = playerWorldPos(me, s.world.boats)[1] > BARGE.deck - 0.2;
  ev.debugShift(id, BARGE.sinkS);
  h.run(30);
  check(!ev.live.has(id) && !a.client.worldEvents.some((e) => e.id === id), 'barge gone after its lifetime');
  check(crates.every((k) => !s.containers.has(k.id)), 'crates (and their loot) are lost with it');
  check(dynamicColliderCount('ev:') === 0 && structureGround(v.x, v.z, BARGE.deck, 0.5) === -Infinity, 'deck colliders removed');
  check(![...s.world.players.values()].some((p) => s.isNpc(p.id) && Math.hypot(p.x - v.x, p.z - v.z) < BARGE.hz + 3), 'remaining crew went down with her');
  hold(h, a.client, 60 * 2, () => 0); // (players only move while their commands arrive)
  check(onDeck && me.hp > 0 && (me.mode === 'swim' || me.mode === 'air') && me.y < BARGE.deck - 0.5, `the player on deck drops into the sea (${me.mode}, y ${me.y.toFixed(1)})`);
  check(ev.stats.sunk === 1 && sack > 0, `stats: sunk ${ev.stats.sunk}, lost ${ev.stats.lostCrates}`);
}

// ── 3. smugglers' drop: lands, 8 s pry (interruptible), opens once ──
{
  const h = new Harness({ seed: 6 });
  const a = h.client('first', { start: 'shore' }); const b = h.client('second', { start: 'shore' }); openAll(); h.run(20);
  const s = h.server; const ev = s.wevents!;
  const site = beachSites()[0];
  const id = ev.start('drop', { x: site.x, z: site.z });
  const v = () => a.client.worldEvents.find((e) => e.id === id)!;
  h.run(5);
  check(v().state === 'incoming', `drop announced ${v().where}, falling`);
  s.debugPlace(a.client.myId, site.x + 1.2, site.z, 0); s.debugPlace(b.client.myId, site.x - 1.4, site.z, 0);
  hold(h, a.client, 60, () => BTN.USE);
  check(!a.client.action, 'nothing to pry before it lands');
  ev.debugShift(id, DROP.fallS); h.run(5);
  check(v().state === 'active', 'landed');
  // 4 s, then damaged: progress resets.
  hold(h, a.client, 4 * SIM_HZ, () => BTN.USE);
  const p1 = a.client.action?.p ?? 0;
  dmg(s, a.client.myId); hold(h, a.client, 3, () => BTN.USE);
  check(p1 > 0.4 && p1 < 0.6 && (a.client.action?.p ?? 0) < 0.05 && a.client.action?.what === 'drop', `damage at ${(p1 * 100).toFixed(0)}% resets the pry`);
  // Letting go resets too.
  hold(h, a.client, 3 * SIM_HZ, () => BTN.USE); hold(h, a.client, 4, () => 0);
  check(!a.client.action, 'letting go of E stops it');
  // Full 8 s.
  hold(h, a.client, DROP.searchS * SIM_HZ + 10, (i) => (i < 2 ? 0 : BTN.USE));
  const conts = [...s.containers.values()].filter((k) => k.name === "Smugglers' drop");
  check(v().state === 'claimed' && v().who === 'first', `claimed by ${v().who}`);
  check(conts.length === 1 && conts[0].tier === DROP.tier && a.client.inv?.ext?.id === conts[0].id, `one tier-${conts[0]?.tier} crate, opened for the winner`);
  hold(h, b.client, DROP.searchS * SIM_HZ + 10, (i) => (i < 2 ? 0 : BTN.USE));
  check([...s.containers.values()].filter((k) => k.name === "Smugglers' drop").length === 1 && v().who === 'first', 'it opens once: the second player can only loot what is left');
  ev.clear();
}

// ── 4. extraction buoy: banks loot while open, not before / after ──
{
  const h = new Harness({ seed: 7 });
  const a = h.client('far', { boat: 'skiff' }); openAll(); h.run(20);
  const s = h.server; const ev = s.wevents!; const pid = a.client.myId;
  const site = buoySites()[0];
  const id = ev.start('buoy', { x: site.x, z: site.z }); h.run(5);
  const me = s.world.players.get(pid)!;
  const boat = [...s.world.boats.values()].find((x) => x.owner === pid)!;
  boat.x = site.x + 6; boat.z = site.z; boat.vx = boat.vz = 0;
  attachToBoat(me, boat, 0, BOATS[boat.type].deckY, 0, 0, 0, 0);
  s.clientInventory(pid)!.give({ id: 'optics', n: 2 }); s.holds.get(boat.id)![0] = { id: 'rig_alloy', n: 1 };
  const stash0 = s.profileOf(pid)!.stash.length;
  hold(h, a.client, 4 * SIM_HZ, (i) => (i < 2 ? 0 : BTN.USE));
  check(!a.client.trip && s.profileOf(pid)!.stash.length === stash0, 'buoy not open yet: no extraction');
  ev.debugShift(id, BUOY.leadS); h.run(5);
  check(a.client.worldEvents.find((e) => e.id === id)?.state === 'active', 'buoy open');
  hold(h, a.client, 4 * SIM_HZ, (i) => (i < 2 ? 0 : BTN.USE));
  const stash = s.profileOf(pid)!.stash.map((x) => x.id);
  check(!!a.client.trip && stash.includes('optics') && stash.includes('rig_alloy'), `extracted at the buoy: ${a.client.trip?.value} banked (bag + hold)`);
  check(ev.stats.extracted === 1, 'counted as a buoy extraction');
  a.client.trip = null;
  ev.debugShift(id, BUOY.openS); h.run(10);
  check(!a.client.worldEvents.some((e) => e.id === id), 'buoy closed after 90 s');
  s.clientInventory(pid)!.give({ id: 'brass', n: 3 });
  hold(h, a.client, 4 * SIM_HZ, (i) => (i < 2 ? 0 : BTN.USE));
  check(!a.client.trip && !s.profileOf(pid)!.stash.some((x) => x.id === 'brass'), 'closed buoy: no extraction');
}

// ── 5. squall: one wave surface everywhere ──
{
  const rng = mulberry(9);
  const sq: SquallState = makeSquall(rng, 100);
  setSquall(null);
  const pts = Array.from({ length: 400 }, (_, k) => [Math.sin(k * 1.3) * 900, Math.cos(k * 0.7) * 900, 100 + k * 0.8]);
  const calm = pts.map(([x, z, t]) => waveHeight(x, z, t));
  setSquall(sq);
  let outside = 0, inside = 0, maxBoost = 1;
  pts.forEach(([x, z, t], i) => { const f = squallFactor(x, z, t); if (f === 1) { outside++; if (waveHeight(x, z, t) !== calm[i]) outside = -1e9; } else inside++; maxBoost = Math.max(maxBoost, f); });
  check(outside > 0 && squallFactor(sq.x0 + 2000, sq.z0, sq.t0 + 50) === 1, `outside the cell the sea is bit-identical (${outside} points)`);
  // Inside the cell: rougher, and waveHeight still lands on the displaced vertex.
  const [cx, cz] = squallCentre(sq, sq.t0 + 120);
  check(squallStrength(cx, cz, sq.t0 + 120) > 0.99 && squallFactor(cx, cz, sq.t0 + 120) > 1.8, `core of the cell: wave amplitude ×${squallFactor(cx, cz, sq.t0 + 120).toFixed(2)}`);
  let maxErr = 0;
  for (let k = 0; k < 1500; k++) {
    const t = sq.t0 + 60 + k * 0.13; const [qx, qz] = squallCentre(sq, t);
    const bx = qx + Math.sin(k) * sq.r, bz = qz + Math.cos(k * 1.7) * sq.r;
    const d = gerstner(bx, bz, t, [0, 0, 0]); maxErr = Math.max(maxErr, Math.abs(waveHeight(bx + d[0], bz + d[2], t) - d[1]));
  }
  check(maxErr < 0.03, `waveHeight matches the displaced vertex inside the squall (max err ${(maxErr * 100).toFixed(2)} cm)`);
  // GLSL path (client/src/render/ocean.ts squallAt in float32) reproduces squallFactor.
  {
    const f32 = Math.fround; const ss = (a: number, b: number, v: number) => { const k = f32(Math.min(1, Math.max(0, f32(f32(v - a) / f32(b - a))))); return f32(k * k * f32(3 - 2 * k)); };
    let me = 0;
    for (let k = 0; k < 5000; k++) {
      const t = sq.t0 + (k % 400) * 0.9; const [qx, qz] = squallCentre(sq, t); const x = qx + Math.sin(k * 3.1) * 200, z = qz + Math.cos(k * 2.3) * 200;
      let g = 1;
      if (t > sq.t0 && t < sq.t1) {
        const env = f32(ss(sq.t0, sq.t0 + sq.ramp, t) * f32(1 - ss(sq.t1 - sq.ramp, sq.t1, t)));
        const dt = f32(t - sq.t0); const ccx = f32(sq.x0 + f32(sq.vx * dt)), ccz = f32(sq.z0 + f32(sq.vz * dt));
        const d = f32(Math.hypot(f32(x - ccx), f32(z - ccz)));
        if (d < sq.r) g = 1 + sq.amp * env * (1 - ss(0.45, 1, f32(d / sq.r)));
      }
      me = Math.max(me, Math.abs(g - squallFactor(x, z, t)));
    }
    check(me < 2e-3, `shader formula reproduces squallFactor (max err ${me.toExponential(1)})`);
  }
  setSquall(null);
  check(squall === null && waveHeight(cx, cz, sq.t0 + 120) === waveHeight(cx, cz, sq.t0 + 120), 'cleared');
  // End to end: the server's squall reaches the client before it builds, and a boat driven inside it predicts with
  // the server (same waves on both sides).
  const h = new Harness({ seed: 8 });
  const a = h.client('sailor', { start: 'sea', boat: 'skiff' }, 4); openAll(); h.run(30);
  const s = h.server; const me = s.world.players.get(a.client.myId)!; const wp = playerWorldPos(me, s.world.boats);
  const id = s.wevents!.start('squall', { x: wp[0], z: wp[2] });
  h.run(10);
  const v = a.client.worldEvents.find((e) => e.id === id)!;
  check(!!v?.sq && v.sq.t0 > s.world.time + 5 && JSON.stringify(squall) === JSON.stringify(v.sq), `client got the cell ${(v.sq!.t0 - s.world.time).toFixed(0)} s before it builds`);
  s.wevents!.debugShift(id, v.sq!.t0 + 40 - s.world.time);
  h.run(30);
  let maxD = 0; let strength = 0;
  for (let i = 0; i < 60 * 6; i++) {
    a.client.pushCmd({ mx: 0.2, mz: 0.8, yaw: 0, pitch: 0, btn: 0, slot: 1 }); a.client.flush(); h.step();
    const sb = s.world.boats.get(me.boat); const pb = a.client.predictor?.world.boats.get(me.boat);
    if (sb && pb && i > 60) { strength = Math.max(strength, squallStrength(sb.x, sb.z, s.world.time)); maxD = Math.max(maxD, Math.abs(sb.y - pb.y)); }
  }
  check(strength > 0.5, `boat inside the squall (strength ${strength.toFixed(2)})`);
  check(maxD < 0.25, `client prediction rides the same squall sea as the server (max height gap ${(maxD * 100).toFixed(1)} cm)`);
  s.wevents!.clear();
  check(squall === null, 'squall cleared at the end');
}

// ── 6. heavy cargo flare by value ──
{
  const h = new Harness({ seed: 10 });
  const a = h.client('rich', { start: 'shore' }); const b = h.client('hunter', { start: 'shore' }); openAll(); h.run(20);
  const s = h.server; const ev = s.wevents!; const pid = a.client.myId;
  const inv = s.clientInventory(pid)!;
  inv.give({ id: 'brass', n: 10 }); // 180 < threshold
  h.run((FLARE.graceS + 10) * SIM_HZ);
  check(ev.stats.flares === 0, `cargo 180 < ${FLARE.value}: no smoke`);
  inv.give({ id: 'rig_alloy', n: 4 }); // +280 = 460
  a.client.takeRadio(); b.client.takeRadio();
  h.run(5 * SIM_HZ);
  check(a.client.takeRadio().some((r) => r.me && r.kind === 'flare'), 'carrier warned privately when crossing the threshold');
  h.run((FLARE.graceS) * SIM_HZ);
  const f = () => b.client.worldEvents.filter((e) => e.kind === 'flare');
  check(ev.stats.flares === 1 && f().length === 1 && f()[0].pid === pid, `first flare ${FLARE.graceS} s after (marker at ${f()[0]?.x}, ${f()[0]?.z})`);
  check(b.client.takeRadio().some((r) => r.kind === 'flare' && !r.me), 'others hear about the red smoke');
  h.run((FLARE.everyS - 9) * SIM_HZ); // first flare was ~5 s ago
  check(ev.stats.flares === 1, 'no second flare before 60 s');
  h.run(8 * SIM_HZ);
  check(ev.stats.flares === 2 && f().length === 1, 'again every 60 s (one marker per carrier)');
  inv.clear(); h.run((FLARE.everyS + 30) * SIM_HZ);
  check(ev.stats.flares === 2 && f().length === 0, 'banked / dropped below the threshold: smoke stops, marker fades');
}

// ── 7. patrol boats steer out of a squall ──
{
  const h = new Harness({ seed: 12, pirates: { budget: 0 } });
  h.client('x', { start: 'shore' }); openAll(); h.run(20);
  const s = h.server; const pb = s.pirates!.patrols[0];
  const b0 = s.world.boats.get(pb.boatId)!;
  // A cell sitting right on the patrol boat (slow, long-lived).
  const sq: SquallState = { x0: b0.x, z0: b0.z, vx: 0.01, vz: 0, t0: s.world.time - 50, t1: s.world.time + 400, r: 170, amp: 0.85, ramp: 40 };
  setSquall(sq); s.pirates!.hazard = (x, z) => Math.hypot(x - sq.x0, z - sq.z0) < sq.r + 60;
  h.run(60 * 40);
  const b1 = s.world.boats.get(pb.boatId)!;
  const d = Math.hypot(b1.x - sq.x0, b1.z - sq.z0);
  check(d > sq.r, `patrol ran out of the cell (${d.toFixed(0)} m from its centre)`);
  setSquall(null); s.pirates!.hazard = null;
}
void groundHeight;
finish('events');
process.exit(process.exitCode ?? 0);
