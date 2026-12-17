/**
 * Combat: lag-compensated hits at 150 ms RTT (vs. no compensation), per-player rewind cap from the server-measured
 * RTT (a low-ping client faking an old view time is clamped), secret-salted spread (unpredictable, same cone),
 * TTK table, coachgun ADS one-shot range, headshots, terrain blocking, hull damage, misfire rate,
 * death → loot sack + respawn, container reach re-checked on every inventory op.
 */
import { Harness, openAll } from './_harness';
import { BTN, SIM_DT, type PlayerState } from '../../shared/sim/types';
import { INTERP_DELAY } from '../../client/src/net/netClient';
import { aimRay, stepWeapon, spreadDir } from '../../shared/sim/weapons';
import { playerWorldPos, createPlayer } from '../../shared/sim/player';
import { traceRay, playerHitbox } from '../../shared/sim/hitscan';
import { sampleHeight } from '../../shared/world';
import { ITEMS, falloffMul, rangeNote } from '../../shared/items';
import { ROLES } from '../../server/src/ai/config';
import { rewindCap, MAX_REWIND_S, REWIND_UNMEASURED_S } from '../../server/src/combat';
import { RESPAWN_S } from '../../server/src/game';
import { beachSpawn } from '../../shared/sim/spawn';
import { structureGround } from '../../shared/sim/staticWorld';
import { check, finish } from './_util';
import type { Vec3 } from '../../shared/sim/math';

console.log('combat');
const O: Vec3 = [0, 0, 0], D: Vec3 = [0, 0, 0];

/** Find a spot `dist` m from the shooter with ground, dry feet and a clear line of sight. */
function findRange(h: Harness, me: PlayerState, dist: number): { x: number; z: number; yaw: number } | null {
  const wp = playerWorldPos(me, h.server.world.boats);
  for (let k = 0; k < 64; k++) {
    const a = me.face + Math.PI + (k % 2 ? 1 : -1) * Math.floor(k / 2) * 0.2;
    const x = wp[0] + Math.sin(a) * dist, z = wp[2] + Math.cos(a) * dist;
    const g = sampleHeight(x, z); if (g < 0.6 || Math.abs(g - wp[1]) > 3) continue;
    const t = createPlayer(999, x, z);
    const box = playerHitbox(t, h.server.world.boats);
    const ox = wp[0], oy = wp[1] + 1.8, oz = wp[2];
    const dx = box.bx - ox, dy = box.by - 0.3 - oy, dz = box.bz - oz; const L = Math.hypot(dx, dy, dz);
    // Clear LOS along the whole strafe line too (±5 m sideways).
    let clear = true;
    for (const s of [-5, -2.5, 0, 2.5, 5]) {
      const sx = x + Math.cos(a) * s, sz = z - Math.sin(a) * s;
      if (Math.abs(sampleHeight(sx, sz) - g) > 1.2) { clear = false; break; }
      const ddx = sx - ox, ddz = sz - oz, ddy = g + 1.0 - oy; const LL = Math.hypot(ddx, ddy, ddz);
      const hit = traceRay(ox, oy, oz, ddx / LL, ddy / LL, ddz / LL, LL, { players: [], boats: [], waveT: 0 }, { noPlayers: true });
      if (hit.kind !== 'none') { clear = false; break; }
    }
    if (clear && L > 0) return { x, z, yaw: Math.atan2(wp[0] - x, wp[2] - z) };
  }
  return null;
}

function lagRun(useVt: boolean, rttTicks = 9, fakeVtTicks = 0): { shots: number; hits: number; cap: number } {
  const h = new Harness({ seed: 3 });
  const s = h.client('shooter', { kit: ['rifle'] }, rttTicks); // 9 ticks = 150 ms RTT
  openAll(); h.run(30);
  const me0 = h.server.world.players.get(s.client.myId)!;
  const spot = findRange(h, me0, 22);
  if (!spot) { console.log('  (no clear range found)'); return { shots: 0, hits: 0, cap: 0 }; }
  let k = 0;
  const npc = h.server.addNpc('Target', spot.x, spot.z, spot.yaw, () => ({ mx: Math.floor(++k / 45) % 2 ? 1 : -1, mz: 0, yaw: spot.yaw, pitch: 0, btn: 0 }));
  h.run(60);
  let shots = 0, hits = 0;
  s.client.predictor!.onLocalFire = (_p, _c, ev) => { if (ev.kind === 'shot') shots++; };
  for (let i = 0; i < 60 * 45; i++) {
    const c = s.client; const pred = c.predictor!; const me = pred.me!;
    const renderT = c.serverTime() - INTERP_DELAY;
    const tgt = c.snaps.sample(renderT - fakeVtTicks * SIM_DT).players.get(npc); // a cheat aims at an older view
    let yaw = me.yaw, pitch = 0;
    if (tgt) {
      const box = playerHitbox(tgt, pred.world.boats);
      const cx = (box.ax + box.bx) / 2, cy = (box.ay + box.by) / 2, cz = (box.az + box.bz) / 2;
      for (let it = 0; it < 3; it++) {
        const q = { ...me, yaw, pitch, aim: true } as PlayerState; aimRay(q, pred.world.boats, O, D);
        yaw = Math.atan2(cx - O[0], cz - O[2]); pitch = Math.atan2(cy - O[1], Math.hypot(cx - O[0], cz - O[2]));
      }
    }
    const fire = i % 80 === 40 && i > 120 ? BTN.FIRE : 0;
    c.pushCmd({ mx: 0, mz: 0, yaw, pitch, btn: BTN.AIM | fire | (me.mags[0] === 0 && i % 80 === 0 ? BTN.RELOAD : 0), slot: 0, ...(useVt ? { vt: renderT / SIM_DT - fakeVtTicks } : {}) });
    c.flush(); c.update();
    h.step();
    for (const e of c.takeEvents()) if (e.e === 'hit' && e.tgt === npc && e.by === c.myId) hits++;
    const np = h.server.world.players.get(npc); if (np) np.hp = 100; // immortal target
  }
  return { shots, hits, cap: (h.server.combat.rewindTicks.get(s.client.myId) ?? NaN) * SIM_DT };
}

{
  const a = lagRun(true);
  check(a.shots >= 20 && a.hits / a.shots >= 0.9, `150 ms RTT, strafing target at 22 m, lag compensated: ${a.hits}/${a.shots} hits`);
  check(a.cap > 0.2 && a.cap <= MAX_REWIND_S + 1e-9, `server measured the 150 ms round trip: rewind cap ${(a.cap * 1000).toFixed(0)} ms (max ${MAX_REWIND_S * 1000})`);
  const b = lagRun(false);
  check(b.hits / Math.max(1, b.shots) < a.hits / Math.max(1, a.shots) - 0.3, `without the view time (no rewind) the same aim mostly misses: ${b.hits}/${b.shots}`);
  // A LAN-ping client shooting where people were 300 ms ago, claiming that as its view time: clamped.
  const c = lagRun(true, 0, 18);
  check(c.cap < 0.17, `LAN client's rewind cap from its measured RTT: ${(c.cap * 1000).toFixed(0)} ms`);
  check(c.hits / Math.max(1, c.shots) < 0.5, `faked 300 ms-old view time on a LAN ping mostly misses (rewind clamped): ${c.hits}/${c.shots}`);
  check(Math.abs(rewindCap(NaN) - REWIND_UNMEASURED_S) < 1e-9 && rewindCap(2) === MAX_REWIND_S && rewindCap(0.06, 0.04) > rewindCap(0.06, 0), 'rewind cap: unmeasured default, hard ceiling, jitter widens it');
}

// ---- Spread: secret per-shot salt (a client can't compute the server's pellet offsets) ----
{
  const p = createPlayer(42, 0, 0); p.aim = false;
  const w = ITEMS.smg.weapon!; const dir: Vec3 = [0, 0, 1], a: Vec3 = [0, 0, 0], b: Vec3 = [0, 0, 0];
  let same = 0, maxA = 0, sumA = 0, sumU = 0; const N = 400;
  for (let i = 0; i < N; i++) {
    spreadDir(p, w, i + 1, 0, dir, a); // client: unsalted prediction
    spreadDir(p, w, i + 1, 0, dir, b, (Math.random() * 0xffffffff) | 1); // server: salted
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-4) same++;
    const ang = Math.acos(Math.min(1, b[2])); maxA = Math.max(maxA, ang); sumA += ang; sumU += Math.acos(Math.min(1, a[2]));
  }
  check(same < N * 0.02, `salted server spread differs from the client's unsalted prediction (${same}/${N} identical)`);
  check(maxA <= w.spreadHip + 1e-6 && Math.abs(sumA - sumU) / sumU < 0.15, `same cone: max ${maxA.toFixed(3)} ≤ ${w.spreadHip}, mean ${(sumA / N).toFixed(4)} vs ${(sumU / N).toFixed(4)} rad`);
}

// ---- Balance: TTK targets (docs/WEAPONS.md) and the coachgun's ADS one-shot range ----
{
  const ttk = (id: string) => { const w = ITEMS[id].weapon!; return (Math.ceil(100 / w.damage) - 1) * 60 / w.rpm; };
  const want: [string, number][] = [['pipe_pistol', 1.2], ['revolver', 0.8], ['smg', 0.7], ['ar', 0.6]];
  for (const [id, t] of want) check(Math.abs(ttk(id) - t) < 0.08, `${ITEMS[id].name} TTK ${ttk(id).toFixed(2)} s (target ~${t} s)`);
  const r = ITEMS.rifle.weapon!; check(r.damage * 2 >= 100 && r.damage < 100 && r.damage * r.headMul >= 100, 'Driftwood Rifle: 2 body shots / 1 headshot');
  check(ITEMS.pipe_pistol.weapon!.misfire > 0, 'pipe pistol still misfires');
  // econ5 balance: pipe pistol has a spare round; harpoon bolt drops and takes ~1.2 s to 100 m; gunners engage ≤ 35 m.
  const pp = ITEMS.pipe_pistol.weapon!; check(pp.mag === 5 && pp.mag > Math.ceil(100 / pp.damage), `pipe pistol: ${pp.mag}-round mag, ${Math.ceil(100 / pp.damage)} shots to kill (one spare)`);
  const hw = ITEMS.harpoon.weapon!;
  { let x = 0, y = 0, vx = hw.projSpeed, vy = 0, t = 0; while (x < 100 && t < 5) { vy -= hw.projGravity * SIM_DT; x += vx * SIM_DT; y += vy * SIM_DT; t += SIM_DT; }
    check(t > 1.05 && t < 1.35 && -y > 4, `harpoon bolt: ${t.toFixed(2)} s and ${(-y).toFixed(1)} m drop at 100 m (server integration: no laser)`); }
  check(ROLES.gunner.engage <= 35, `pirate gunners engage inside ${ROLES.gunner.engage} m (was 70)`);
  check(rangeNote(ITEMS.ar.weapon!) === 'effective to 40 m' && rangeNote(ITEMS.smg.weapon!) === 'effective to 15 m' && rangeNote(hw).includes('100 m'), `bench tooltip ranges: AR "${rangeNote(ITEMS.ar.weapon!)}", SMG "${rangeNote(ITEMS.smg.weapon!)}", harpoon "${rangeNote(hw)}"`);
  const sg = ITEMS.shotgun.weapon!; const killPct = (aim: boolean, r: number) => {
    const p = createPlayer(1, 0, 0); p.aim = aim; const t = createPlayer(2, -1800, -1800 + r); t.y = 0; const box = playerHitbox(t, new Map());
    let kills = 0; const N = 300; const PD: Vec3 = [0, 0, 0];
    for (let i = 0; i < N; i++) {
      let dmg = 0;
      for (let k = 0; k < sg.pellets; k++) {
        spreadDir(p, sg, 1, k, [0, 0, 1], PD, (i * 2654435761) | 1);
        const hh = traceRay(-1800, 1.2, -1800, PD[0], PD[1], PD[2], sg.range, { players: [{ id: 2, box }], boats: [], waveT: 0 });
        if (hh.kind === 'player') dmg += sg.damage * falloffMul(sg, hh.t) * (hh.head ? sg.headMul : 1);
      }
      if (dmg >= 100) kills++;
    }
    return kills / N;
  };
  const ads6 = killPct(true, 6), hip6 = killPct(false, 6), ads15 = killPct(true, 15);
  check(ads6 > 0.9 && hip6 < 0.75 && ads15 < 0.2, `coachgun one-shot: ADS at 6 m ${(ads6 * 100).toFixed(0)}%, hip at 6 m ${(hip6 * 100).toFixed(0)}%, ADS at 15 m ${(ads15 * 100).toFixed(0)}%`);
}

// ---- Headshot, armor, terrain blocking ----
{
  const h = new Harness({ seed: 4 });
  const s = h.client('marksman', { kit: ['revolver'] }, 0);
  openAll(); h.run(30);
  const me = h.server.world.players.get(s.client.myId)!;
  const spot = findRange(h, me, 12)!;
  const npc = h.server.addNpc('Target', spot.x, spot.z, spot.yaw, (q) => ({ mx: 0, mz: 0, yaw: q.face, pitch: 0, btn: 0 }));
  h.run(30);
  const dmgs: { dmg: number; head: boolean }[] = [];
  const aimAt = (part: 'head' | 'body') => {
    const pred = s.client.predictor!; const m = pred.me!; const tgt = h.server.world.players.get(npc)!;
    const box = playerHitbox(tgt, h.server.world.boats);
    const [tx, ty, tz] = part === 'head' ? [box.hx, box.hy, box.hz] : [(box.ax + box.bx) / 2, (box.ay + box.by) / 2, (box.az + box.bz) / 2];
    let yaw = m.yaw, pitch = 0;
    for (let it = 0; it < 3; it++) { aimRay({ ...m, yaw, pitch, aim: true }, pred.world.boats, O, D); yaw = Math.atan2(tx - O[0], tz - O[2]); pitch = Math.atan2(ty - O[1], Math.hypot(tx - O[0], tz - O[2])); }
    return { yaw, pitch };
  };
  for (const part of ['body', 'head', 'body', 'head'] as const) {
    for (let i = 0; i < 40; i++) {
      const { yaw, pitch } = aimAt(part);
      s.client.pushCmd({ mx: 0, mz: 0, yaw, pitch, btn: BTN.AIM | (i === 35 ? BTN.FIRE : 0), slot: 1, vt: s.client.serverTime() / SIM_DT - 6 }); s.client.flush(); h.step();
      for (const e of s.client.takeEvents()) if (e.e === 'hit' && e.tgt === npc) dmgs.push({ dmg: e.dmg, head: e.head });
      h.server.world.players.get(npc)!.hp = 100;
    }
  }
  const heads = dmgs.filter((d) => d.head), bodies = dmgs.filter((d) => !d.head);
  check(heads.length === 2 && bodies.length === 2, `2 head + 2 body hits registered (${heads.length}/${bodies.length})`);
  if (heads.length && bodies.length) check(Math.abs(heads[0].dmg / bodies[0].dmg - ITEMS.revolver.weapon!.headMul) < 0.15, `headshot multiplier ×${(heads[0].dmg / bodies[0].dmg).toFixed(2)} (dmg ${heads[0].dmg} vs ${bodies[0].dmg})`);

  // Terrain: a ray straight through The Hollow hits the island, not the target behind it.
  const far = createPlayer(77, 300, 0); far.y = 0.5;
  const box = playerHitbox(far, new Map());
  const ox = -300, oy = 8, oz = 0; const dx = box.bx - ox, dy = (box.by - 0.4) - oy, dz = box.bz - oz; const L = Math.hypot(dx, dy, dz);
  const hit = traceRay(ox, oy, oz, dx / L, dy / L, dz / L, L + 5, { players: [{ id: 77, box }], boats: [], waveT: 0 });
  check(hit.kind === 'terrain', `shot across The Hollow is stopped by terrain (${hit.kind} at ${hit.t.toFixed(0)} m, surface ${hit.surface})`);
}

// ---- Hull damage + boat sinking spill ----
{
  const h = new Harness({ seed: 5 });
  const s = h.client('raider', { kit: ['smg'], start: 'deck', boat: 'skiff' }, 0);
  const v = h.client('victim', { start: 'deck', boat: 'raft' }, 0);
  openAll(); h.run(30);
  const w = h.server.world;
  const me = w.players.get(s.client.myId)!; const vb = [...w.boats.values()].find((b) => b.owner === v.client.myId)!;
  // Park the victim's raft 15 m off the shooter's port side; put loot in its hold.
  const sb = w.boats.get(me.boat)!;
  vb.x = sb.x + Math.sin(sb.yaw + Math.PI / 2) * 15; vb.z = sb.z + Math.cos(sb.yaw + Math.PI / 2) * 15; vb.vx = vb.vz = 0;
  const hold = h.server.holds.get(vb.id)!; hold[0] = { id: 'brass', n: 5 };
  // Empty the raft: the victim jumps into the water.
  const vp = w.players.get(v.client.myId)!; vp.boat = 0; vp.x = vb.x + 30; vp.z = vb.z; vp.y = -1.2; vp.mode = 'swim';
  const hull0 = vb.hull; let hullHits = 0;
  for (let i = 0; i < 60 * 25 && w.boats.has(vb.id); i++) {
    const pred = s.client.predictor!; const m = pred.me!; const tb = w.boats.get(vb.id);
    let yaw = m.yaw, pitch = 0;
    if (tb) for (let it = 0; it < 3; it++) { aimRay({ ...m, yaw, pitch, aim: true }, pred.world.boats, O, D); yaw = Math.atan2(tb.x - O[0], tb.z - O[2]); pitch = Math.atan2(tb.y + 0.1 - O[1], Math.hypot(tb.x - O[0], tb.z - O[2])); }
    s.client.pushCmd({ mx: 0, mz: 0, yaw: yaw - (pred.world.boats.get(m.boat)?.yaw ?? 0), pitch, btn: BTN.AIM | BTN.FIRE | (m.mags[0] === 0 ? BTN.RELOAD : 0), slot: 0, vt: s.client.serverTime() / SIM_DT });
    s.client.flush(); h.step();
    for (const e of s.client.takeEvents()) if (e.e === 'hit' && e.boat && e.tgt === vb.id) hullHits++;
    const inv = h.server.clientInventory(s.client.myId)!; if (inv.count('ammo_pistol') < 10) inv.bag[11] = { id: 'ammo_pistol', n: 60 };
  }
  check(hullHits > 5, `SMG fire chipped the raft's hull (${hullHits} hull hits, hull ${hull0} → ${w.boats.get(vb.id)?.hull ?? 0})`);
  check(!w.boats.has(vb.id), 'raft sank at 0 hull');
  const spill = [...h.server.containers.values()].find((k) => k.kind === 'sack' && k.name === 'Spilled cargo');
  check(!!spill && spill.items.some((x) => x?.id === 'brass'), 'cargo hold spilled into a floating sack');
}

// ---- Misfire rate (cheap guns are unreliable) ----
{
  const p = createPlayer(5, 0, 0); p.eq = ['', 'pipe_pistol', '']; p.slot = 1; p.mags[1] = 4; p.res = { ammo_pistol: 1e6 };
  let shots = 0, misfires = 0;
  for (let i = 0; i < 60 * 600; i++) {
    const ev = stepWeapon(p, { seq: i, mx: 0, mz: 0, yaw: 0, pitch: 0, btn: i % 2 ? BTN.FIRE : 0, slot: 1 }, i % 2 ? BTN.FIRE : 0);
    p.btn = i % 2 ? BTN.FIRE : 0;
    if (ev?.kind === 'shot') shots++; if (ev?.kind === 'misfire') misfires++;
    if (p.mags[1] === 0 && p.rel === 0) p.mags[1] = 4;
  }
  const rate = misfires / (shots + misfires);
  check(rate > 0.05 && rate < 0.12, `pipe pistol misfires ${(rate * 100).toFixed(1)}% of trigger pulls (≈ 1/12)`);
}

// ---- Death drops a sack with everything; respawn at the homestead ----
{
  const h = new Harness({ seed: 6 });
  const a = h.client('killer', { kit: ['shotgun'] }, 0);
  const b = h.client('dies', { kit: ['smg', 'revolver', 'vest_scrap', 'medkit'] }, 0);
  openAll(); h.run(30);
  const w = h.server.world;
  const victim = w.players.get(b.client.myId)!; const killer = w.players.get(a.client.myId)!;
  h.server.prog.raids.enabled = false; // prog3: this fixture stands the victim on the killer's plot (that would be a raid)
  const carried = h.server.clientInventory(victim.id)!.all().map((s) => s.id).sort();
  // Move the killer onto their home beach (spawn is on the dock, facing the water), the victim 4 m in front.
  const bs = beachSpawn(h.server.profileOf(killer.id)!.home);
  killer.x = bs.px; killer.z = bs.pz; killer.y = bs.py; killer.face = bs.pface; h.run(10);
  const kp = playerWorldPos(killer, w.boats);
  victim.x = kp[0] + Math.sin(killer.face) * 4; victim.z = kp[2] + Math.cos(killer.face) * 4; victim.y = sampleHeight(victim.x, victim.z);
  h.run(10);
  let died = false; let deathAt = 0;
  for (let i = 0; i < 60 * 6 && !died; i++) {
    const pred = a.client.predictor!; const m = pred.me!; const vt = w.players.get(victim.id)!;
    const box = playerHitbox(vt, w.boats); const tx = (box.ax + box.bx) / 2, ty = (box.ay + box.by) / 2, tz = (box.az + box.bz) / 2;
    let yaw = m.yaw, pitch = 0;
    for (let it = 0; it < 3; it++) { aimRay({ ...m, yaw, pitch, aim: true }, pred.world.boats, O, D); yaw = Math.atan2(tx - O[0], tz - O[2]); pitch = Math.atan2(ty - O[1], Math.hypot(tx - O[0], tz - O[2])); }
    a.client.pushCmd({ mx: 0, mz: 0, yaw, pitch, btn: BTN.AIM | (i % 20 === 10 ? BTN.FIRE : 0), slot: 0, vt: a.client.serverTime() / SIM_DT });
    a.client.flush(); h.step();
    if (w.players.get(victim.id)!.hp <= 0) { died = true; deathAt = h.tick; }
  }
  check(died, 'coachgun killed the victim at 4 m');
  const sack = [...h.server.containers.values()].find((k) => k.kind === 'sack' && k.name === "dies's body");
  const dropped = sack ? sack.items.filter((s): s is NonNullable<typeof s> => !!s).map((s) => s.id).sort() : [];
  check(!!sack && JSON.stringify(dropped) === JSON.stringify(carried), `death sack holds everything carried (${dropped.join(', ')})`);
  check(h.server.clientInventory(victim.id)!.isEmpty(), 'victim inventory emptied');
  h.run(RESPAWN_S * 60 + 5 - (h.tick - deathAt));
  const rp = w.players.get(victim.id)!;
  check(rp.hp === 100 && rp.eq.every((e) => e === ''), `respawned after ${RESPAWN_S} s with full health and nothing equipped`);
  check((h.server.profileOf(victim.id)?.stash ?? []).some((s) => s.id === 'pipe_pistol'), 'stash holds a spare pipe pistol to gear up');
}
// ───────── Target dummy on a dock respawns on the planks, not on the sea floor under them ─────────
{
  const h = new Harness({ seed: 21 });
  const a = h.client('dockhand'); openAll(); h.run(20);
  const g = h.server; const me = g.world.players.get(a.client.myId)!;
  const dockY = me.y;
  // Face along the dock (a direction with planks 4 m away).
  for (let k = 0; k < 32; k++) { const yaw = (k / 32) * Math.PI * 2; if (Math.abs(structureGround(me.x + Math.sin(yaw) * 4, me.z + Math.cos(yaw) * 4, dockY, 0.6) - dockY) < 0.3) { me.yaw = yaw; break; } }
  const id = g.addDummy(a.client.myId, 4);
  const d0 = g.world.players.get(id)!;
  const under = sampleHeight(d0.x, d0.z);
  check(Math.abs(d0.y - dockY) < 0.3 && dockY - under > 0.5, `dummy spawns on the dock (y ${d0.y.toFixed(2)}, dock ${dockY.toFixed(2)}, ground below ${under.toFixed(2)})`);
  (g as unknown as { damagePlayer(v: number, d: number, by: number, head: boolean, from: number[], w: string): void }).damagePlayer(id, 999, a.client.myId, false, [0, 0, 0], 'rifle');
  h.run(Math.round((RESPAWN_S + 0.5) / SIM_DT));
  const d1 = g.world.players.get(id)!;
  check(!!d1 && d1.hp > 0 && Math.abs(d1.y - dockY) < 0.3, `and respawns on the dock (y ${d1?.y.toFixed(2)})`);
  a.client.close();
}

finish('combat');
process.exit(process.exitCode ?? 0);
