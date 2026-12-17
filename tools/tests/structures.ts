/** Static structures in the shared sim: fort walls block, docks are ground (no swimming), ladders climb, boats stop at rig legs. */
import { SimWorld } from '../../shared/sim/world';
import { createPlayer, attachToBoat, groundHeight } from '../../shared/sim/player';
import { createBoat } from '../../shared/sim/boat';
import { sitInSeat } from '../../shared/sim/interact';
import { ladderExitTop } from '../../shared/sim/ladder';
import { boatStaticPush, raycastStructures, STATIC_COLLIDER_COUNT } from '../../shared/sim/staticWorld';
import { BOATS } from '../../shared/boats';
import { homeSpawn } from '../../shared/sim/spawn';
import { BTN, type InputCmd, type PlayerState } from '../../shared/sim/types';
import { getStaticColliders, HOMESTEADS, LADDERS, POIS, type BoxCollider } from '../../shared/pois';
import { sampleHeight } from '../../shared/world';
import { check, finish } from './_util';

console.log('structures');
const cmd = (seq: number, o: Partial<InputCmd> = {}): InputCmd => ({ seq, mx: 0, mz: 0, yaw: 0, pitch: 0, btn: 0, ...o });
const yawTo = (p: PlayerState, x: number, z: number) => Math.atan2(x - p.x, z - p.z);
const toLocal = (c: BoxCollider, x: number, z: number): [number, number] => {
  const dx = x - c.x, dz = z - c.z, cs = Math.cos(c.rot), sn = Math.sin(c.rot);
  return [dx * cs - dz * sn, dx * sn + dz * cs];
};
const toWorld = (c: BoxCollider, lx: number, lz: number): [number, number] => {
  const cs = Math.cos(c.rot), sn = Math.sin(c.rot);
  return [c.x + lx * cs + lz * sn, c.z - lx * sn + lz * cs];
};
console.log(`  (${STATIC_COLLIDER_COUNT} static colliders)`);

// ── Fort wall: walking / sprinting / jumping into it from inside the courtyard never gets you through. ──
{
  const fort = POIS.find((p) => p.id === 'fort')!;
  const walls = getStaticColliders().filter((c): c is BoxCollider => c.poi === 'fort' && c.shape === 'box' && c.y1 - c.y0 > 6.5 && c.hz > 7 && c.hx < 2.5 && !c.ramp);
  let tried = 0, through = 0, climbed = 0;
  for (const c of walls) {
    // start on whichever side faces the fort centre, 3 m off the face
    const [clx] = toLocal(c, fort.x, fort.z); const side = clx >= 0 ? 1 : -1;
    for (const lz of [-4, 0, 3.5]) {
      const [sx, sz] = toWorld(c, side * (c.hx + 3), lz);
      if (Math.abs(sampleHeight(sx, sz) - c.y0) > 1.5) continue; // start on the pad, not on rubble / a ramp
      const w = new SimWorld(); const p = createPlayer(1, sx, sz); p.y = groundHeight(sx, sz, sampleHeight(sx, sz) + 0.5); w.players.set(1, p);
      const [tx, tz] = toWorld(c, -side * (c.hx + 3), lz);
      const y0 = p.y;
      for (let i = 0; i < 360; i++) {
        w.applyCmd(p, cmd(i + 1, { mz: 1, yaw: yawTo(p, tx, tz), btn: BTN.SPRINT | (i % 20 === 0 ? BTN.JUMP : 0) })); w.stepBoats();
      }
      tried++;
      const [plx] = toLocal(c, p.x, p.z);
      if (plx * side < 0) through++;
      if (p.y > y0 + 2) climbed++;
    }
  }
  check(tried >= 6 && through === 0 && climbed === 0, `fort walls: ${tried} sprint+jump runs into ${walls.length} walls, ${through} got through, ${climbed} climbed`);
}

// ── Dock: standing / walking on the homestead dock never swims and stays on the planks. ──
{
  let swims = 0, minAbove = Infinity, maxAbove = -Infinity;
  for (const h of HOMESTEADS) {
    const [dx, dy, dz] = h.dockEnd;
    const w = new SimWorld(); const p = createPlayer(1, dx, dz); p.y = dy; w.players.set(1, p);
    // walk to the shore end of the dock (the boardwalk plank farthest from the dock end), then on up the beach
    let sx = dx, sz = dz, far = 0;
    for (const c of getStaticColliders()) {
      if (c.poi !== h.islandId || c.shape !== 'box' || Math.abs(c.y1 - dy) > 0.01) continue;
      const d = Math.hypot(c.x - dx, c.z - dz); if (d > far) { far = d; sx = c.x; sz = c.z; }
    }
    sx += (sx - dx) / far * 10; sz += (sz - dz) / far * 10;
    for (let i = 0; i < 600; i++) {
      const walk = i > 120;
      w.applyCmd(p, cmd(i + 1, { mz: walk ? 1 : 0, yaw: yawTo(p, sx, sz) })); w.stepBoats();
      if (p.mode === 'swim') swims++;
      if (i < 120) { minAbove = Math.min(minAbove, p.y - dy); maxAbove = Math.max(maxAbove, p.y - dy); }
    }
  }
  check(swims === 0, `docks: 8 homesteads, idle 2 s at the dock end then walk ashore: ${swims} swim ticks`);
  check(Math.abs(minAbove) < 0.05 && Math.abs(maxAbove) < 0.05, `docks: idle player rests on the planks (y offset ${minAbove.toFixed(3)}..${maxAbove.toFixed(3)} m)`);
}

// ── Stairs / ramps: walk up every fort and rig stair to its top without snagging. ──
{
  const ramps = getStaticColliders().filter((c): c is BoxCollider => (c.poi === 'fort' || c.poi === 'rig') && c.shape === 'box' && !!c.ramp && Math.abs(c.ramp[1] - c.ramp[0]) > 2);
  const fails: string[] = []; let ok = 0;
  for (const c of ramps) {
    const [ya, yb] = c.ramp!; const up = yb > ya ? 1 : -1; const lo = Math.min(ya, yb), hi = Math.max(ya, yb);
    const [sx, sz] = toWorld(c, 0, -up * (c.hz - 0.3));
    const [tx, tz] = toWorld(c, 0, up * (c.hz + 3));
    const w = new SimWorld(); const p = createPlayer(1, sx, sz); p.y = groundHeight(sx, sz, lo + 0.2); w.players.set(1, p);
    let maxY = -Infinity;
    for (let i = 0; i < 400; i++) {
      w.applyCmd(p, cmd(i + 1, { mz: 1, yaw: yawTo(p, tx, tz) })); w.stepBoats();
      maxY = Math.max(maxY, p.y);
      const [, plz] = toLocal(c, p.x, p.z); if (plz * up > c.hz - 0.2) break;
    }
    if (maxY > hi - 0.35 && p.mode !== 'swim') ok++; else fails.push(`${c.poi} ramp ${lo.toFixed(1)}→${hi.toFixed(1)} reached ${maxY.toFixed(2)} (${p.mode})`);
  }
  check(ramps.length >= 4 && ok === ramps.length, `stairs: ${ok}/${ramps.length} fort/rig stairs walked to the top${fails.length ? ' — ' + fails.join('; ') : ''}`);
}

// ── Ladders: walking into the foot climbs to the top and steps off onto the floor. ──
{
  let ok = 0, n = 0; const fails: string[] = [];
  for (let li = 0; li < LADDERS.length; li++) {
    const l = LADDERS[li]; const top = ladderExitTop(li);
    if (top === -Infinity) continue;
    n++;
    const fx = Math.sin(l.face), fz = Math.cos(l.face);
    const sx = l.x - fx * 0.7, sz = l.z - fz * 0.7;
    const w = new SimWorld(); const p = createPlayer(1, sx, sz, l.face);
    p.y = groundHeight(sx, sz, l.y0 + 0.3); if (p.y < -0.5) { p.mode = 'swim'; p.y = -0.8; }
    w.players.set(1, p);
    let climbed = false;
    for (let i = 0; i < 600; i++) {
      w.applyCmd(p, cmd(i + 1, { mz: 1, yaw: l.face })); w.stepBoats();
      if (p.mode === 'climb') climbed = true;
      if (climbed && p.mode === 'ground' && Math.abs(p.y - top) < 0.05) break;
    }
    if (climbed && p.mode === 'ground' && Math.abs(p.y - top) < 0.05) ok++;
    else fails.push(`${l.poi}#${li} mode ${p.mode} y ${p.y.toFixed(2)} / top ${top.toFixed(2)}${climbed ? '' : ' (never grabbed)'}`);
  }
  check(n > 0 && ok === n, `ladders: ${ok}/${n} climbed to the top and stepped off${fails.length ? ' — ' + fails.join('; ') : ''}`);
  // Climb back down from the top with E + S.
  const li = LADDERS.findIndex((l) => l.poi === 'home_0');
  if (li >= 0) {
    const l = LADDERS[li]; const top = ladderExitTop(li); const fx = Math.sin(l.face), fz = Math.cos(l.face);
    const w = new SimWorld(); const p = createPlayer(1, l.x + fx * 1.0, l.z + fz * 1.0); p.y = top; w.players.set(1, p);
    w.applyCmd(p, cmd(1, { btn: BTN.INTERACT })); w.stepBoats();
    const grabbed = p.mode === 'climb';
    for (let i = 0; i < 400 && p.mode === 'climb'; i++) { w.applyCmd(p, cmd(i + 2, { mz: -1, yaw: l.face })); w.stepBoats(); }
    check(grabbed && p.mode === 'ground' && p.y < l.y0 + 0.6, `ladders: E at the top + S climbs down to the foot (y ${p.y.toFixed(2)}, foot ${l.y0.toFixed(2)})`);
  }
}

// ── Boats: a full-throttle skiff stops against a Rig 7 leg. ──
{
  const rig = POIS.find((p) => p.id === 'rig')!;
  const lx = rig.x - 9, lz = rig.z - 9; // north-west leg
  const legR = 1.3;
  const dir = Math.atan2(1, 1); // heading +x +z, straight at the leg from the outside
  const sx = lx - Math.sin(dir) * 45, sz = lz - Math.cos(dir) * 45;
  const w = new SimWorld();
  const b = createBoat(1, 'skiff', sx, sz, dir); w.boats.set(1, b);
  const d = createPlayer(1, sx, sz); w.players.set(1, d); attachToBoat(d, b, 0, BOATS.skiff.deckY, 0, 0, 0, 0); sitInSeat(d, b, 0);
  let minD = Infinity, maxSpeed = 0;
  const half = BOATS.skiff.length / 2;
  for (let i = 0; i < 900; i++) {
    w.applyCmd(d, cmd(i + 1, { mz: 1 })); w.stepBoats();
    maxSpeed = Math.max(maxSpeed, Math.hypot(b.vx, b.vz));
    // nearest distance from the leg centre to the hull centre line
    const fx = Math.sin(b.yaw), fz = Math.cos(b.yaw);
    const t = Math.max(-half, Math.min(half, (lx - b.x) * fx + (lz - b.z) * fz));
    minD = Math.min(minD, Math.hypot(b.x + fx * t - lx, b.z + fz * t - lz));
  }
  const beam = BOATS.skiff.beam / 2;
  check(maxSpeed > 5 && minD > legR - 0.1, `boats: skiff at ${maxSpeed.toFixed(1)} m/s vs rig leg: hull line never closer than ${minD.toFixed(2)} m (leg r ${legR}, half beam ${beam.toFixed(2)})`);
  check(b.hull < BOATS.skiff.hull, `boats: ramming the leg dents the hull (${b.hull.toFixed(0)} / ${BOATS.skiff.hull})`);
}

// ── Home spawn: player on the dock planks, raft alongside without touching it, both stay put. ──
{
  let bad = 0; const notes: string[] = [];
  for (const h of HOMESTEADS) {
    const sp = homeSpawn(h.islandId);
    const w = new SimWorld();
    const b = createBoat(1, 'raft', sp.bx, sp.bz, sp.byaw); w.boats.set(1, b);
    const p = createPlayer(1, sp.px, sp.pz, sp.pface); p.y = sp.py; w.players.set(1, p);
    let touched = false;
    for (let i = 0; i < 300; i++) {
      w.applyCmd(p, cmd(i + 1, { yaw: sp.pface })); w.stepBoats();
    }
    const drift = Math.hypot(b.x - sp.bx, b.z - sp.bz);
    const onDock = p.mode === 'ground' && Math.abs(p.y - h.dockEnd[1]) < 0.01;
    const fx = Math.sin(b.yaw), fz = Math.cos(b.yaw); const L = BOATS.raft.length / 2;
    for (const t of [-L, 0, L]) if (boatStaticPush(b.x + fx * t, b.z + fz * t, 0.3, b.y - 0.2, b.y + 1)) touched = true;
    if (!onDock || drift > 1.5 || touched) { bad++; notes.push(`${h.islandId}: ${p.mode} y ${p.y.toFixed(2)}, raft drift ${drift.toFixed(2)} m${touched ? ', touching' : ''}`); }
  }
  check(bad === 0, `home spawn: player on the dock, raft alongside clear of it on all 8 homesteads${notes.length ? ' — ' + notes.join('; ') : ''}`);
}

// ── Rays: a horizontal shot at a fort wall stops at its face. ──
{
  const c = getStaticColliders().find((k): k is BoxCollider => k.poi === 'fort' && k.shape === 'box' && k.y1 - k.y0 > 6.5 && k.hz > 7)!;
  const [ox, oz] = toWorld(c, c.hx + 10, 0);
  const y = c.y0 + 1.5;
  const [tx, tz] = toWorld(c, 0, 0);
  const L = Math.hypot(tx - ox, tz - oz);
  const h = raycastStructures(ox, y, oz, (tx - ox) / L, 0, (tz - oz) / L, 100);
  check(!!h && Math.abs(h.t - 10) < 1e-6 && h.surface === 'rock', `rays: shot at a fort wall from 10 m hits its face (t ${h?.t.toFixed(3)}, ${h?.surface})`);
}

// ── Cost: per-tick player step on structures. ──
{
  const h = HOMESTEADS[0];
  const w = new SimWorld(); const p = createPlayer(1, h.dockEnd[0], h.dockEnd[2]); p.y = h.dockEnd[1]; w.players.set(1, p);
  const N = 20000; let yaw = 0;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) { if (i % 60 === 0) yaw += 2.1; w.applyCmd(p, cmd(i + 1, { mz: 1, yaw })); w.tick++; }
  const us = ((performance.now() - t0) / N) * 1000;
  const N2 = 20000; const t1 = performance.now();
  let hits = 0;
  for (let i = 0; i < N2; i++) { const a = i * 0.37; if (raycastStructures(h.dockEnd[0], 3, h.dockEnd[2], Math.sin(a), -0.02, Math.cos(a), 200)) hits++; }
  const rus = ((performance.now() - t1) / N2) * 1000;
  console.log(`  player step on dock: ${us.toFixed(2)} µs/tick; 200 m structure ray: ${rus.toFixed(2)} µs (${hits} hits)`);
  check(us < 60, `cost: player step on structures ${us.toFixed(1)} µs < 60 µs`);
}

finish('structures');
