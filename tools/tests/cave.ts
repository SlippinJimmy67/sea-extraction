/**
 * cave4: The Hollow's cave network (shared/cave.ts).
 *  - every walking entrance (Mine Adit, Ravine Crack, Smugglers' Stair) is walkable from outside to the central cavern
 *    (nav path, then a real player sim walks it);
 *  - the Summit Sinkhole drop lands safely in the underground lagoon;
 *  - small boats sail in through the Sea Arch channel; a trawler / tug can't pass the rock lip;
 *  - bullets never pass through cave rock (walls, ceilings, the roof), from anywhere in the cave;
 *  - underground the ground is the cave floor (no terrain / roof override), with a ceiling overhead;
 *  - the cave garrison spawns and does not get stuck in a 5-minute soak (CAVE_SOAK_MIN to change).
 */
import { SimWorld } from '../../shared/sim/world';
import { createPlayer, groundHeight, PLAYER } from '../../shared/sim/player';
import { createBoat, stepBoat } from '../../shared/sim/boat';
import { structureCeiling, structureGround } from '../../shared/sim/staticWorld';
import { traceRay } from '../../shared/sim/hitscan';
import { caveRoofTop, caveCeilingAt } from '../../shared/sim/caveRoof';
import { NavGrid } from '../../shared/ai/nav';
import { BTN, SIM_DT, SIM_HZ, type InputCmd, type PlayerState } from '../../shared/sim/types';
import { sampleHeight, sampleTopHeight, warmHeightCache } from '../../shared/world';
import { waveHeight } from '../../shared/waves';
import { CAVE_SHAFT, CAVE_LIP, CAVE_X0, CAVE_X1, CAVE_Z0, CAVE_Z1, CAVE_BOTS, CAVE_CACHES, caveDV, caveFloor, caveCeil } from '../../shared/cave';
import { BOT_SPAWNS, LOOT_SPOTS } from '../../shared/pois';
import { mulberry32 } from '../../shared/rng';
import type { BoatType } from '../../shared/boats';
import { check, finish } from './_util';
import { pirateServer, addHuman } from './_pirates';

console.log('cave');
warmHeightCache();
const cmd = (seq: number, o: Partial<InputCmd> = {}): InputCmd => ({ seq, mx: 0, mz: 0, yaw: 0, pitch: 0, btn: 0, ...o });
const inCave = (x: number, z: number) => caveDV(x, z) < 0;
/** Underground: inside the void and below the rock ceiling (not up on the summit over it). */
const under = (x: number, y: number, z: number) => caveDV(x, z) < 0 && y < caveCeil(x, z);
/** Cavern centre (west lagoon bank, floor ~3). */
const HUB: [number, number, number] = [-22, 3, -4];

// ── 1. Entrance routes: nav path from outside the mouth to the cavern, walked by the player sim. ──
const t0 = performance.now();
const nav = new NavGrid(CAVE_X0 - 12, CAVE_Z0 + 1, CAVE_X1 + 8, CAVE_Z1 - 2);
console.log(`  nav over the whole cave: ${nav.nodeCount} nodes in ${(performance.now() - t0).toFixed(0)} ms`);
const ROUTES: { name: string; from: [number, number] }[] = [
  { name: 'Mine Adit', from: [163, 18] },
  { name: 'Ravine Crack', from: [-14, -106] },
  { name: "Smugglers' Stair", from: [-191, 33] },
];
function walk(p: PlayerState, w: SimWorld, pts: { x: number; y: number; z: number }[], maxS: number): { ok: boolean; maxDev: number; time: number } {
  let i = 0; let seq = 0; let stuck = 0; let lx = p.x, lz = p.z; let maxDev = 0;
  for (let k = 0; k < maxS * SIM_HZ; k++) {
    while (i < pts.length && Math.hypot(pts[i].x - p.x, pts[i].z - p.z) < (i === pts.length - 1 ? 0.8 : 1.3)) i++;
    if (i >= pts.length) return { ok: true, maxDev, time: k / SIM_HZ };
    const q = pts[i];
    w.applyCmd(p, cmd(++seq, { mz: 1, yaw: Math.atan2(q.x - p.x, q.z - p.z), btn: (stuck > 40 && k % 30 === 0 ? BTN.JUMP : 0) }));
    w.stepBoats();
    // underground the feet stay on the cave floor (never on the roof / mountain surface)
    if (inCave(p.x, p.z) && caveRoofTop(p.x, p.z) > -Infinity) maxDev = Math.max(maxDev, p.y - Math.max(caveFloor(p.x, p.z), structureGround(p.x, p.z, p.y + 0.3, 0.6, 0.3)));
    if (k % SIM_HZ === 0) { stuck = Math.hypot(p.x - lx, p.z - lz) < 0.5 ? stuck + SIM_HZ : 0; lx = p.x; lz = p.z; }
  }
  return { ok: false, maxDev, time: maxS };
}
for (const r of ROUTES) {
  const [sx, sz] = r.from; const sy = groundHeight(sx, sz, sampleTopHeight(sx, sz) + 0.5);
  const path = nav.findPath(sx, sy, sz, HUB[0], HUB[1], HUB[2], 400000);
  let len = 0; if (path) for (let k = 1; k < path.length; k++) len += Math.hypot(path[k].x - path[k - 1].x, path[k].z - path[k - 1].z);
  check(!!path, `${r.name}: nav path from outside (${sx}, ${sy.toFixed(1)}, ${sz}) to the cavern${path ? ` (${len.toFixed(0)} m, ${path.length} pts)` : ''}`);
  if (!path) continue;
  const w = new SimWorld(); const p = createPlayer(1, sx, sz); p.y = sy; w.players.set(1, p);
  const res = walk(p, w, path, 240);
  check(res.ok, `${r.name}: the player sim walks it in ${res.time.toFixed(0)} s (ended at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})`);
  check(res.maxDev < 0.7, `${r.name}: feet stay on the cave floor underground (max ${res.maxDev.toFixed(2)} m above it)`);
}
// the den, the marksman ledge (ladder) and the dock are reachable from the hub
for (const [name, x, z, yh] of [["Quartermaster's den", 49, -45, 9], ['marksman ledge', -59, -9.6, 21], ['smugglers dock', 14, 30.5, 2], ['east shelf', 66, -8, 12]] as [string, number, number, number][]) {
  const y = groundHeight(x, z, yh);
  const path = nav.findPath(HUB[0], HUB[1], HUB[2], x, y, z, 400000);
  check(!!path, `${name}: reachable on foot from the cavern floor`);
}

// ── 2. Summit Sinkhole: walk off the shaft rim, land in the lagoon unhurt. ──
{
  const a = 0.4; const sx = CAVE_SHAFT.x + Math.cos(a) * 9, sz = CAVE_SHAFT.z + Math.sin(a) * 9;
  const w = new SimWorld(); const p = createPlayer(1, sx, sz); p.y = groundHeight(sx, sz, sampleTopHeight(sx, sz) + 0.5); w.players.set(1, p);
  const y0 = p.y; let minY = Infinity; let k = 0; let landed = '';
  for (; k < 30 * SIM_HZ; k++) {
    w.applyCmd(p, cmd(k + 1, { mz: Math.hypot(p.x - CAVE_SHAFT.x, p.z - CAVE_SHAFT.z) > 0.5 && p.y > 20 ? 1 : 0, yaw: Math.atan2(CAVE_SHAFT.x - p.x, CAVE_SHAFT.z - p.z) }));
    w.stepBoats(); minY = Math.min(minY, p.y);
    if (p.y < 5 && (p.mode === 'swim' || p.mode === 'ground')) { landed = p.mode; break; }
  }
  check(y0 > 55, `sinkhole rim at y ${y0.toFixed(1)}`);
  check(landed === 'swim' && p.hp === 100 && inCave(p.x, p.z) && minY > -6, `sinkhole drop: ${landed || 'no landing'} after ${(k / SIM_HZ).toFixed(1)} s at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}, hp ${p.hp}`);
  // swim to the slipway and climb out onto the causeway
  const path = [{ x: 7, y: 0, z: -30 }, { x: 7, y: 2, z: -36 }, { x: 7, y: 3.4, z: -39 }];
  const res = walk(p, w, path, 60);
  check(res.ok && p.mode === 'ground' && p.y > 3, `...and climbs out of the pool up the slipway (${p.mode} at y ${p.y.toFixed(1)})`);
}

// ── 3. Sea Arch: small boats sail into the lagoon; deep / tall hulls stop at the lip. ──
function sail(type: BoatType): { x: number; z: number; minZ: number; hull: number; max: number } {
  const b = createBoat(1, type, 30, 128, Math.PI); b.seats[0] = 99;
  const wps: [number, number][] = [[30, 100], [29.5, 76], [28, 60], [21, 32]]; let i = 0; let minZ = Infinity; const hull0 = b.hull;
  for (let k = 0; k < 90 * SIM_HZ; k++) {
    while (i < wps.length - 1 && Math.hypot(wps[i][0] - b.x, wps[i][1] - b.z) < 6) i++;
    const want = Math.atan2(wps[i][0] - b.x, wps[i][1] - b.z); let e = want - b.yaw; e = Math.atan2(Math.sin(e), Math.cos(e));
    b.inThrottle = 0.75; b.inSteer = Math.max(-1, Math.min(1, -e * 2.5));
    stepBoat(b, k * SIM_DT); minZ = Math.min(minZ, b.z);
  }
  return { x: b.x, z: b.z, minZ, hull: b.hull, max: hull0 };
}
for (const type of ['raft', 'skiff', 'runner'] as BoatType[]) {
  const r = sail(type);
  check(r.minZ < 40 && inCave(r.x, r.z) && r.hull > r.max * 0.6, `${type} sails in through the Sea Arch into the lagoon (reached z ${r.minZ.toFixed(0)}, hull ${r.hull.toFixed(0)}/${r.max})`);
}
for (const type of ['trawler', 'tug'] as BoatType[]) {
  const r = sail(type);
  check(r.minZ > CAVE_LIP.z - 2, `${type} is stopped by the rock lip (got to z ${r.minZ.toFixed(1)}, lip at ${CAVE_LIP.z})`);
}
check(Math.abs(waveHeight(14, 10, 3.3)) < 0.12 && Math.abs(waveHeight(14, 10, 7.9)) < 0.12, 'the lagoon is calm (waves damped inside)');

// ── 4. Bullets vs rock: from random points in the cave, rays never cross solid rock. ──
{
  const rnd = mulberry32(44); let rays = 0, leaks = 0, worst = '';
  const world = { players: [], boats: [], waveT: 0 };
  const rock = (x: number, y: number, z: number): boolean => {
    if (y < sampleHeight(x, z) - 0.05) return true;
    const C = caveCeilingAt(x, z); if (C < Infinity && y > C + 0.05 && y < caveRoofTop(x, z) - 0.05) return true;
    return false;
  };
  while (rays < 6000) {
    const x = CAVE_X0 + rnd() * (CAVE_X1 - CAVE_X0), z = CAVE_Z0 + rnd() * (CAVE_Z1 - CAVE_Z0);
    if (caveDV(x, z) > -0.8) continue;
    const F = caveFloor(x, z), C = caveCeil(x, z); if (C > 300 || C - F < 2.5) continue;
    const y = Math.max(F, 0.2) + 0.4 + rnd() * Math.min(C - F - 0.8, 20);
    if (rock(x, y, z) || y > C - 0.3) continue;
    const th = rnd() * Math.PI * 2, el = (rnd() - 0.35) * 1.6; const dx = Math.cos(th) * Math.cos(el), dy = Math.sin(el), dz = Math.sin(th) * Math.cos(el);
    const h = traceRay(x, y, z, dx, dy, dz, 150, world, { noPlayers: true }); rays++;
    let inside = 0;
    for (let t = 0.3; t < h.t - 0.3; t += 0.25) { if (rock(x + dx * t, y + dy * t, z + dz * t)) { inside += 0.25; } }
    if (inside > 0.6) { leaks++; if (!worst) worst = `from ${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)} dir ${dx.toFixed(5)},${dy.toFixed(5)},${dz.toFixed(5)}: ${inside.toFixed(1)} m of rock before the ${h.kind} hit at ${h.t.toFixed(1)}`; }
  }
  check(leaks === 0, `bullets: ${rays} rays from inside the cave, ${leaks} crossed rock${worst ? ` (${worst})` : ''}`);
}

// ── 5. Underground ground + ceiling are the cave's, not the terrain heightfield / roof. ──
{
  const rnd = mulberry32(9); let n = 0, bad = 0, noCeil = 0, ex = '';
  while (n < 3000) {
    const x = CAVE_X0 + rnd() * (CAVE_X1 - CAVE_X0), z = CAVE_Z0 + rnd() * (CAVE_Z1 - CAVE_Z0);
    if (caveDV(x, z) > -1 || caveRoofTop(x, z) === -Infinity) continue;
    const F = caveFloor(x, z); if (F < 0.3) continue; n++;
    const g = groundHeight(x, z, F + 0.4);
    const sg = structureGround(x, z, F + 0.4, 0.6, 0.3);
    if (g > F + 0.3 && Math.abs(g - sg) > 0.05) { bad++; if (!ex) ex = `${x.toFixed(1)},${z.toFixed(1)}: ground ${g.toFixed(2)} vs floor ${F.toFixed(2)}`; }
    if (structureCeiling(x, z, 0.3, F + 0.1, F + 200) === Infinity) noCeil++;
  }
  check(bad === 0, `underground ground = cave floor at ${n} points (${bad} off${ex ? `: ${ex}` : ''})`);
  check(noCeil === 0, `a rock ceiling overhead everywhere under the roof (${noCeil} without)`);
  check(Math.abs(sampleHeight(8, -6) - caveFloor(8, -6)) < 0.01, 'terrain inside the cave void is the cave floor (carved)');
  // content sits inside the void, on its floor
  let off = 0;
  for (const c of CAVE_CACHES) if (caveDV(c.x, c.z) > -0.8 || c.y < caveFloor(c.x, c.z) - 0.1 || caveCeil(c.x, c.z) - c.y < 2.4) { off++; console.log(`  cache off: ${c.x}, ${c.y}, ${c.z}`); }
  check(off === 0, `${CAVE_CACHES.length} cave caches inside the cave (${off} not)`);
  const caveLoot = LOOT_SPOTS.filter((l) => inCave(l.x, l.z)); const caveSpawns = BOT_SPAWNS.filter((b) => under(b.x, b.y, b.z));
  check(caveLoot.length >= 14 && caveLoot.every((l) => l.tier >= 3) && caveLoot.some((l) => l.tier === 4 && l.kind === 'strongbox'), `${caveLoot.length} tier 3-4 caches in the layout, incl. the Quartermaster's strongbox`);
  check(caveSpawns.length >= CAVE_BOTS.length && caveSpawns.some((b) => b.role === 'captain'), `${caveSpawns.length} cave pirate posts incl. the Quartermaster (captain)`);
}

// ── 6. Garrison soak: a visitor roams the cave; the pirates fight, patrol, and never get stuck. ──
{
  const MIN = Number(process.env.CAVE_SOAK_MIN ?? 5);
  const s = pirateServer({ patrols: 0 }, 3);
  const d = s.pirates!;
  const hub = addHuman(s, [HUB[0], HUB[1], HUB[2], 0], 'Spelunker');
  s.step(); s.step();
  const caveBots = () => d.landBots().filter((b) => b.alive && under(b.pos[0], b.pos[1], b.pos[2]) && caveRoofTop(b.pos[0], b.pos[2]) > -Infinity);
  const n0 = caveBots().length;
  check(n0 >= 8 && n0 <= 16, `${n0} pirates garrison the cave`);
  const rnd = mulberry32(17); const spots: [number, number, number][] = [HUB, [10, 3.2, -40], [40, 3.1, 0], [-40, 3, 25], [-14, 11, 3], [62, 11, -10]];
  const stuck = new Set<number>(); const fell = new Set<number>();
  const hist = new Map<number, { x: number; y: number; z: number; still: number }>();
  const states = new Map<string, number>();
  const tw = performance.now();
  for (let t = 0; t < MIN * 60 * SIM_HZ; t++) {
    if (t % (SIM_HZ * 25) === 0) { const p = hub.p(); const q = spots[Math.floor(rnd() * spots.length)]; if (p) { p.x = q[0]; p.z = q[2]; p.y = groundHeight(q[0], q[2], q[1] + 0.3); p.vx = p.vy = p.vz = 0; p.mode = 'ground'; } }
    if (t % 120 === 0) hub.ping();
    const hp = hub.p(); if (hp) hp.hp = 100;
    s.step();
    if (t % SIM_HZ !== 0) continue;
    for (const b of caveBots()) {
      states.set(b.state, (states.get(b.state) ?? 0) + 1);
      const [x, y, z] = b.pos;
      // in rock / under the floor / swimming in the lagoon
      if (y < caveFloor(x, z) - 0.4 || b.p.mode === 'swim' || y + PLAYER.height > caveCeilingAt(x, z) + 0.6) { if (!fell.has(b.pid)) console.log(`  bad spot: #${b.pid} ${b.role} ${b.state} at ${x.toFixed(1)},${y.toFixed(1)},${z.toFixed(1)} mode ${b.p.mode}`); fell.add(b.pid); }
      const moving = b.wantsToMove && !(b.patrol === null && b.state === 'return');
      let h = hist.get(b.pid);
      if (!h || !moving || Math.hypot(x - h.x, z - h.z) + Math.abs(y - h.y) > 1.0) { h = { x, y, z, still: 0 }; hist.set(b.pid, h); }
      if (moving && ++h.still >= 30 && !stuck.has(b.pid)) { stuck.add(b.pid); console.log(`  stuck: #${b.pid} ${b.role} ${b.state} at ${x.toFixed(1)},${y.toFixed(1)},${z.toFixed(1)}`); }
    }
  }
  console.log(`  ${MIN} sim min in ${((performance.now() - tw) / 1000).toFixed(1)} s wall; states (bot-s): ${[...states].map(([k, v]) => `${k} ${v}`).join(', ')}`);
  check(stuck.size === 0, `no cave pirate stuck for 30 s while trying to move (${stuck.size})`);
  check(fell.size === 0, `no cave pirate in rock, under the floor or in the lagoon (${fell.size})`);
  check((states.get('combat') ?? 0) > 0, 'cave pirates fought the visitor');
}
finish('cave');
