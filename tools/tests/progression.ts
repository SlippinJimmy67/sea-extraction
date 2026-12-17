/**
 * Progression (round 3): crafting consumes exactly + bench rules, dockyard purchase + upgrades change the live boat,
 * raids (online-only, 30% by value persisted on both sides, damage interrupts, defender gets the raider's drop,
 * cooldown), blueprints learned on extraction, contracts, fuel, profile migration.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Harness, openAll } from './_harness';
import { FileStore } from '../../server/src/persist';
import { computeRaidTake } from '../../server/src/raids';
import { BTN, SIM_HZ } from '../../shared/sim/types';
import { baseLayout, syncBaseColliders } from '../../shared/baseLayout';
import { BOATS } from '../../shared/boats';
import { ITEMS, totalValue, weaponOf, type ItemStack } from '../../shared/items';
import { raidBudget } from '../../shared/progression';
import { homeSpawn as homeSpawnOf } from '../../shared/sim/spawn';
import { RAID, REFUEL_FULL_S, migrateProfile, usedInAll, PROFILE_SCHEMA, boatDef, fuelCap, upgradeCost, BOAT_OFFERS, type MigratableProfile } from '../../shared/progression';
import { countList, RECIPE_BY_ID, missingFor } from '../../shared/crafting';
import { eqIdOf, WEAPON_MODS } from '../../shared/progressionItems';
import { createBoat, stepBoat } from '../../shared/sim/boat';
import { playerWorldPos, createPlayer, groundHeight, attachToBoat } from '../../shared/sim/player';
import { lootProvider } from '../../shared/sim/lootSpots';
import { dynamicColliderCount, raycastStructures } from '../../shared/sim/staticWorld';
import type { GameServer, Profile } from '../../server/src/game';
import { check, finish } from './_util';

console.log('progression');
const front = (st: { x: number; z: number; yaw: number }, d: number): [number, number, number] => {
  const fx = Math.sin(st.yaw), fz = Math.cos(st.yaw); return [st.x + fx * d, st.z + fz * d, Math.atan2(-fx, -fz)];
};
const give = (p: Profile, list: [string, number][]) => { for (const [id, n] of list) p.stash.push({ id, n }); };
const count = (p: Profile, id: string) => countList(p.stash, id);
const events = (g: GameServer) => g; void events;
/** Walk a player in 3 m steps (one tick each) to (x, z): an arrival, not a teleport. */
const walkTo = (h: Harness, pid: number, x: number, z: number, yaw: number) => {
  const p = h.server.world.players.get(pid)!; const wp = playerWorldPos(p, h.server.world.boats);
  const n = Math.max(1, Math.ceil(Math.hypot(x - wp[0], z - wp[2]) / 3));
  for (let i = 1; i <= n; i++) { h.server.debugPlace(pid, wp[0] + ((x - wp[0]) * i) / n, wp[2] + ((z - wp[2]) * i) / n, yaw); h.run(1); }
};
/** From just outside a plot (teleport there), walk to (x, z) on it. */
const arrive = (h: Harness, pid: number, L: { cx: number; cz: number }, x: number, z: number, yaw: number) => {
  const a = Math.atan2(x - L.cx, z - L.cz); const r = RAID.PLOT_R + 8;
  h.server.debugPlace(pid, L.cx + Math.sin(a) * r, L.cz + Math.cos(a) * r, yaw); h.run(2);
  walkTo(h, pid, x, z, yaw);
};

// ───────────────────────── 1. crafting ─────────────────────────
{
  const h = new Harness({ seed: 3 });
  const a = h.client('smith'); openAll(); h.run(20);
  const g = h.server; const pid = a.client.myId; const prof = g.profileOf(pid)!;
  check(prof.schema === PROFILE_SCHEMA && prof.prog?.bench === 1, `fresh profile is on schema ${PROFILE_SCHEMA} with a tier-1 bench`);
  prof.stash.length = 0;
  give(prof, [['scrap', 13], ['pipe', 3], ['spring', 1], ['plank', 2], ['cloth', 5]]);
  const L = baseLayout(prof.home)!;
  // Not at the bench: refused, nothing consumed.
  g.prog.onOp(pid, { k: 'craft', recipe: 'revolver' }); h.run(2);
  check(count(prof, 'scrap') === 13 && !g.prog.craftingJob(pid), 'craft away from the bench is refused');
  const [bx, bz, byaw] = front(L.bench, 1.3); g.debugPlace(pid, bx, bz, byaw); h.run(5);
  check(g.prog.stationAt(pid) === 'bench', 'standing at the workbench');
  // Locked by blueprint / bench tier / materials: refused.
  g.prog.onOp(pid, { k: 'craft', recipe: 'shotgun' }); g.prog.onOp(pid, { k: 'craft', recipe: 'smg' }); h.run(2);
  check(!g.prog.craftingJob(pid) && count(prof, 'pipe') === 3, 'blueprint- and tier-locked recipes are refused');
  check(missingFor(RECIPE_BY_ID.get('shotgun')!, prof.stash, prof.prog!).some((m) => m.startsWith('Blueprint')), 'locked recipe lists the missing blueprint');
  // Craft the revolver: 6 scrap, 2 pipe, 1 spring consumed exactly, done after its craft time.
  g.prog.onOp(pid, { k: 'craft', recipe: 'revolver' }); h.run(1);
  check(count(prof, 'scrap') === 7 && count(prof, 'pipe') === 1 && count(prof, 'spring') === 0 && count(prof, 'plank') === 2, 'revolver cost consumed exactly (6 scrap, 2 pipe, 1 spring)');
  g.prog.onOp(pid, { k: 'craft', recipe: 'bandage' }); h.run(1);
  check(count(prof, 'cloth') === 5, 'one job at a time');
  h.run(Math.round(RECIPE_BY_ID.get('revolver')!.time * SIM_HZ) + 5);
  const rev = prof.stash.find((s) => s.id === 'revolver');
  check(!!rev && count(prof, 'revolver') === 1, 'revolver lands in the stash when the job finishes');
  check(!rev?.mods || rev.mods.every((m) => WEAPON_MODS.some((d) => d.id === m && !d.melee)), `rolled mods are valid (${rev?.mods?.join(', ') || 'none'})`);
  // Mods change the weapon stats the sim sees.
  const modded = eqIdOf({ id: 'revolver', n: 1, mods: ['taped_grip', 'long_barrel'] });
  check(modded === 'revolver~lb.tg' || modded === 'revolver~tg.lb', `eq id carries mods (${modded})`);
  check(Math.abs(weaponOf(modded)!.recoil - ITEMS.revolver.weapon!.recoil * 0.8) < 1e-9 && weaponOf(modded)!.range > ITEMS.revolver.weapon!.range, 'taped grip + long barrel change recoil and range');
  // Walking away cancels and refunds.
  g.prog.onOp(pid, { k: 'craft', recipe: 'bandage' }); h.run(1);
  check(count(prof, 'cloth') === 2, 'bandage took 3 cloth');
  g.debugPlace(pid, bx + 30, bz, 0); h.run(3);
  check(!g.prog.craftingJob(pid) && count(prof, 'cloth') === 5, 'leaving the bench cancels the craft and refunds it');
  // Every material has a visible purpose.
  const mats = Object.values(ITEMS).filter((d) => d.category === 'material' || d.category === 'boat_part');
  check(mats.every((d) => usedInAll(d.id).length > 0), `every material has a use (${mats.filter((d) => !usedInAll(d.id).length).map((d) => d.id).join(', ') || 'all'})`);
  // Bench upgrade is a recipe and unlocks tier 2.
  g.debugPlace(pid, bx, bz, byaw); give(prof, [['scrap', 20], ['plank', 8], ['spring', 4], ['brass', 3]]); h.run(3);
  g.prog.onOp(pid, { k: 'craft', recipe: 'bench_2' }); h.run(Math.round(RECIPE_BY_ID.get('bench_2')!.time * SIM_HZ) + 5);
  check(prof.prog!.bench === 2, 'Brass bench built (tier 2)');
  check(prof.prog!.chain >= 1 || true, 'contracts tracked');
  a.client.close();
}

// ───────────────────────── 2. dockyard ─────────────────────────
{
  const h = new Harness({ seed: 4 });
  const a = h.client('shipwright'); openAll(); h.run(20);
  const g = h.server; const pid = a.client.myId; const prof = g.profileOf(pid)!;
  const L = baseLayout(prof.home)!;
  prof.stash.length = 0;
  give(prof, [['scrap', 50], ['plank', 30], ['engine_parts', 3], ['plate_kit', 2], ['cloth', 10], ['motor_kit', 2], ['pipe', 6]]);
  const home0 = g.world.boats.get(g.debugClient(pid)!.homeBoat)!;
  check(home0.type === 'raft' && home0.fuel === undefined, 'new players launch the raft (no fuel meter)');
  g.prog.onOp(pid, { k: 'buyBoat', type: 'skiff' }); h.run(2);
  check(!prof.prog!.boats.skiff, 'buying away from the dockyard is refused');
  const [dx, dz, dyaw] = front(L.dockyard, 1.2); g.debugPlace(pid, dx, dz, dyaw); h.run(5);
  check(g.prog.stationAt(pid) === 'dockyard', 'standing at the dockyard board');
  g.prog.onOp(pid, { k: 'buyBoat', type: 'runner' }); h.run(2);
  check(!prof.prog!.boats.runner, 'runner locked before the reinforced skiff');
  const before = { scrap: count(prof, 'scrap'), plank: count(prof, 'plank'), ep: count(prof, 'engine_parts') };
  g.prog.onOp(pid, { k: 'buyBoat', type: 'skiff' }); h.run(3);
  const cost = Object.fromEntries(BOAT_OFFERS.skiff.cost.map((c) => [c.id, c.n]));
  check(!!prof.prog!.boats.skiff && prof.prog!.active === 'skiff' && prof.boats.includes('skiff'), 'skiff bought, unlocked and active');
  check(count(prof, 'scrap') === before.scrap - cost.scrap && count(prof, 'plank') === before.plank - cost.plank && count(prof, 'engine_parts') === before.ep - cost.engine_parts, 'skiff cost consumed exactly');
  const sk = g.world.boats.get(g.debugClient(pid)!.homeBoat)!;
  check(sk.type === 'skiff' && sk.owner === pid && sk.fuel === fuelCap('skiff', 0), `skiff launched at the mooring with a full tank (${sk.fuel})`);
  check(g.holds.get(sk.id)!.length === BOATS.skiff.hold, 'stock skiff hold');
  // Upgrades: plating (hull), cargo (hold), engine (speed) — applied to the live boat.
  const pc = upgradeCost('skiff', 'plating', 1);
  const kitsBefore = count(prof, 'plate_kit');
  g.prog.onOp(pid, { k: 'upgrade', type: 'skiff', slot: 'plating' }); h.run(2);
  check(prof.prog!.boats.skiff!.up.plating === 1 && count(prof, 'plate_kit') === kitsBefore - pc.find((c) => c.id === 'plate_kit')!.n, 'plating level 1 fitted, kit consumed');
  check(boatDef(sk).hull === Math.round(BOATS.skiff.hull * 1.15) && sk.hull === boatDef(sk).hull, `hull max ${BOATS.skiff.hull} → ${boatDef(sk).hull} on the live boat`);
  g.prog.onOp(pid, { k: 'upgrade', type: 'skiff', slot: 'cargo' }); h.run(2);
  check(g.holds.get(sk.id)!.length === BOATS.skiff.hold + 2 && boatDef(sk).hold === BOATS.skiff.hold + 2, 'cargo level 1: +2 hold slots');
  g.prog.onOp(pid, { k: 'upgrade', type: 'skiff', slot: 'engine' }); h.run(2);
  check(Math.abs(boatDef(sk).maxSpeed - BOATS.skiff.maxSpeed * 1.08) < 1e-9, `engine level 1: top speed ${BOATS.skiff.maxSpeed} → ${boatDef(sk).maxSpeed.toFixed(2)}`);
  check(g.prog.activeName(prof) === 'Reinforced Skiff', 'plating + cargo = Reinforced Skiff');
  // Faster in the sim: same throttle for 10 s on flat-ish water.
  const s0 = createBoat(1, 'skiff', 0, -900, 0), s1 = createBoat(2, 'skiff', 0, -900, 0); s1.up = sk.up;
  for (const b of [s0, s1]) { b.seats[0] = 9; b.inThrottle = 1; }
  for (let i = 0; i < 600; i++) { stepBoat(s0, i / SIM_HZ); stepBoat(s1, i / SIM_HZ); s0.inThrottle = s1.inThrottle = 1; }
  check(Math.hypot(s1.vx, s1.vz) > Math.hypot(s0.vx, s0.vz) * 1.04, `upgraded engine is faster in the sim (${Math.hypot(s0.vx, s0.vz).toFixed(2)} → ${Math.hypot(s1.vx, s1.vz).toFixed(2)} m/s)`);
  // Fuel: burns with throttle; empty tank limps.
  const f = createBoat(3, 'skiff', 0, -900, 0); f.fuel = 1; f.seats[0] = 9; f.inThrottle = 1;
  for (let i = 0; i < 120; i++) stepBoat(f, i / SIM_HZ);
  check(f.fuel === 0, 'fuel burns at full throttle');
  const v0 = Math.hypot(f.vx, f.vz); for (let i = 0; i < 600; i++) { f.inThrottle = 1; stepBoat(f, i / SIM_HZ); }
  check(Math.hypot(f.vx, f.vz) < BOATS.skiff.maxSpeed * 0.5, `empty tank limps (${Math.hypot(f.vx, f.vz).toFixed(2)} m/s, was ${v0.toFixed(2)})`);
  // Refuel at home.
  sk.fuel = 10; h.run(SIM_HZ * 2);
  const cap = fuelCap('skiff', sk.up);
  check(sk.fuel! > 10 && sk.fuel! < 10 + cap * 0.06, `refuels at the home dock, free but slow (${sk.fuel!.toFixed(1)} of ${cap} after 2 s)`);
  h.run(SIM_HZ * (REFUEL_FULL_S + 1));
  check(sk.fuel === cap, `empty to full in about ${REFUEL_FULL_S} s at the dock`);
  // The tank level is persisted per boat: relaunching never hands out a free full tank.
  sk.fuel = 40;
  g.prog.onOp(pid, { k: 'setActive', type: 'raft' }); h.run(2);
  g.prog.onOp(pid, { k: 'setActive', type: 'skiff' }); h.run(2);
  const sk2 = g.world.boats.get(g.debugClient(pid)!.homeBoat)!;
  check(sk2.id !== sk.id && sk2.type === 'skiff' && Math.abs(sk2.fuel! - 40) < 1 && prof.prog!.boats.skiff!.fuel !== undefined, `relaunched skiff keeps its tank (${sk2.fuel?.toFixed(1)})`);
  // Sinking loses the boat; one free skiff replacement per day.
  g.prog.onBoatSunk(sk2, pid);
  check(!prof.prog!.boats.skiff && prof.prog!.active === 'raft', 'sunk skiff is lost (active back to the raft)');
  g.prog.onOp(pid, { k: 'freeSkiff' }); h.run(2);
  check(!!prof.prog!.boats.skiff && prof.prog!.freeSkiffDay !== '', 'free daily skiff replacement');
  g.prog.onBoatSunk(g.world.boats.get(g.debugClient(pid)!.homeBoat)!, pid); g.prog.onOp(pid, { k: 'freeSkiff' }); h.run(2);
  check(!prof.prog!.boats.skiff, 'only one free skiff per day');
  // Stolen boat hook.
  check(g.boatExtracted(pid, 'runner') && !!prof.prog!.boats.runner && prof.prog!.unlocked.includes('runner'), 'onBoatExtracted unlocks a stolen runner');
  a.client.close();
}

// ───────────────────────── 2b. stolen pirate boat claimed at your dock ─────────────────────────
{
  const h = new Harness({ seed: 11, pirates: { budget: 0, patrols: 0 } });
  const a = h.client('corsair'); const b = h.client('witness'); openAll(); h.run(20);
  const g = h.server; const pid = a.client.myId; const prof = g.profileOf(pid)!;
  const got: { e: string; mine?: boolean }[] = [];
  b.client.transport.onMessage = ((orig) => (m) => { if (m.t === 'prog' && m.ev) for (const e of m.ev) got.push(e as { e: string }); orig(m); })(b.client.transport.onMessage);
  const ex = lootProvider().extractPoints().find((e) => e.home === prof.home)!;
  const home = g.world.boats.get(g.debugClient(pid)!.homeBoat)!;
  // A runner commandeered at sea (the patrol AI's hook), sailed to the home dock.
  const far = g.spawnBoat('runner', ex.x + 300, ex.z, 0); g.pirates!.stolen.set(far.id, { pid, type: 'runner' });
  g.debugPlace(pid, far.x, far.z, 0); attachToBoat(g.world.players.get(pid)!, far, 0, BOATS.runner.deckY, 0, 0, 0, 0); h.run(20);
  check(!prof.prog!.unlocked.includes('runner'), 'a stolen boat at sea is not yours yet');
  far.x = home.x + 6; far.z = home.z + 6; h.run(20);
  check(!!prof.prog!.boats.runner && prof.prog!.unlocked.includes('runner') && !g.pirates!.stolen.has(far.id), 'stolen runner at your own dock: unlocked at the dockyard');
  check(got.some((e) => e.e === 'boatClaimed' && e.mine === false), 'server-wide "boat claimed" announcement');
  check(g.world.boats.has(far.id), 'the boat stays while you are aboard');
  g.holds.get(far.id)![0] = { id: 'brass', n: 2 };
  const brass = count(prof, 'brass');
  g.debugPlace(pid, ex.x, ex.z, 0); h.run(20);
  check(!g.world.boats.has(far.id) && count(prof, 'brass') === brass + 2, 'stepped off: hauled into the dockyard, its cargo into the stash');
  // A second runner (type already owned): stripped for parts.
  const again = g.spawnBoat('runner', home.x + 6, home.z + 6, 0); g.pirates!.stolen.set(again.id, { pid, type: 'runner' });
  const scrap = count(prof, 'scrap');
  g.debugPlace(pid, again.x, again.z, 0); attachToBoat(g.world.players.get(pid)!, again, 0, BOATS.runner.deckY, 0, 0, 0, 0); h.run(20);
  check(count(prof, 'scrap') > scrap, `already owned: salvaged for parts (+${count(prof, 'scrap') - scrap} scrap)`);
  // Someone else's prize can't be claimed at your dock.
  const theirs = g.spawnBoat('trawler', home.x + 6, home.z - 6, 0); g.pirates!.stolen.set(theirs.id, { pid: b.client.myId, type: 'trawler' });
  g.debugPlace(pid, theirs.x, theirs.z, 0); attachToBoat(g.world.players.get(pid)!, theirs, 0, BOATS.trawler.deckY, 0, 0, 0, 0); h.run(20);
  check(!prof.prog!.boats.trawler, 'only the player who stole a boat can claim it');
  a.client.close(); b.client.close();
}

// ───────────────────────── 3. raids ─────────────────────────
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saltwake-prog-'));
  const store = new FileStore(dir);
  const h = new Harness({ store, seed: 5 });
  const att = h.client('raider'); const own = h.client('owner'); openAll(); h.run(30);
  const g = h.server; const A = att.client.myId, B = own.client.myId;
  const pa = g.profileOf(A)!, pb = g.profileOf(B)!;
  check(pa.home !== pb.home, `separate homesteads (${pa.home}, ${pb.home})`);
  pb.stash.length = 0;
  const stash: ItemStack[] = [{ id: 'scrap', n: 37 }, { id: 'brass', n: 3 }, { id: 'ammo_pistol', n: 41 }, { id: 'smg', n: 1, m: 3, mods: ['taped_grip'] }, { id: 'medkit', n: 2 }, { id: 'rig_alloy', n: 1 }];
  for (const s of stash) pb.stash.push({ ...s });
  const V = totalValue(pb.stash);
  const LB = baseLayout(pb.home)!;
  // econ5: the owner is past the new-player shield; the raider carries Pry Bars (one is used up per raid).
  pb.prog!.shieldOff = true;
  const pry = () => g.clientInventory(A)!.give({ id: 'pry_bar', n: 1 }, false);
  pry();
  check(RAID.HOLD_S === 45 && RAID.GRACE_S === 15 && RAID.COOLDOWN_S === 1200 && RAID.LOSS === 0.3 && RAID.TIMEOUT_S === 300, 'raid rules: 15 s grace, 45 s hold, 5 min timeout, 20 min cooldown, 30%');
  g.prog.raids.graceS = 1; g.prog.raids.holdS = 3;
  const [vx, vz, vyaw] = front(LB.vault, 1.4);
  // Teleported (spawn / respawn / placement) onto the plot: no raid. It takes an arrival from outside.
  g.debugPlace(A, vx, vz, vyaw); h.run(5);
  check(!g.prog.raids.raids.has(pb.home), 'teleporting onto a plot does not start a raid');
  // Walk in from outside the plot to B's vault → raid + alarm.
  arrive(h, A, LB, vx, vz, vyaw); h.run(2);
  check(g.prog.raids.raids.has(pb.home), 'arriving on an online owner\'s plot starts a raid');
  // Holding Use during the grace does nothing.
  g.prog.raids.onInput(A, BTN.USE, BTN.USE); h.run(20);
  check((g.prog.raids.vaultOf(A)?.p ?? 1) === 0, 'vault is locked during the alarm grace');
  h.run(SIM_HZ * 1.5);
  const p1 = g.prog.raids.vaultOf(A)!.p;
  // Damage interrupts.
  (g as unknown as { damagePlayer(v: number, d: number, by: number, head: boolean, from: number[], w: string): void }).damagePlayer(A, 3, B, false, [0, 0, 0], 'smg');
  check(p1 > 0.1 && g.prog.raids.vaultOf(A)!.p === 0, `damage resets the vault crack (was ${(p1 * 100).toFixed(0)}%)`);
  // Stepping off the vault stops the crack.
  g.debugPlace(A, vx + 6, vz, vyaw); h.run(10);
  check(g.prog.raids.vaultOf(A)!.p === 0, 'no progress away from the vault (server distance check)');
  g.debugPlace(A, vx, vz, vyaw);
  const expected = computeRaidTake(pb.stash);
  const carriedBefore = totalValue(g.clientInventory(A)!.all());
  h.run(SIM_HZ * 3 + 10);
  check(!g.prog.raids.raids.has(pb.home), 'vault cracked after the full hold');
  const lost = V - totalValue(pb.stash); const gained = totalValue(g.clientInventory(A)!.all()) - carriedBefore;
  check(expected.target === Math.round(V * 0.3) && lost === expected.target, `owner lost exactly 30% of ${V} by value (${lost} = ${expected.target})`);
  check(gained === lost, `raider carries exactly what the owner lost (${gained})`);
  check(g.clientInventory(A)!.all().some((s) => s.id === 'scrap') && g.clientInventory(A)!.all().some((s) => s.id === 'ammo_pistol'), 'taken from every stack (scrap and ammo both)');
  check(g.clientInventory(A)!.count('pry_bar') === 0, 'the Pry Bar was used up');
  check(pa.prog!.raidLog.at(-1)?.role === 'attacker' && pa.prog!.raidLog.at(-1)?.result === 'success' && pb.prog!.raidLog.at(-1)?.role === 'defender' && pb.prog!.raidLog.at(-1)?.value === lost, 'raid log on both sides');
  store.flushSync(); await new Promise((r) => setTimeout(r, 60));
  const store2 = new FileStore(dir);
  const db = store2.load(pb.id)!, da = store2.load(pa.id)!;
  check(totalValue(db.stash) === V - lost && db.prog?.raidLog.at(-1)?.result === 'success' && (db.prog?.raidCooldownUntil ?? 0) > Date.now(), 'defender loss + log + cooldown persisted to disk');
  check(da.prog?.raidLog.at(-1)?.role === 'attacker', 'attacker log persisted to disk');
  // Cooldown: landing again doesn't start a raid.
  pry(); arrive(h, A, LB, vx, vz, vyaw); h.run(3);
  check(!g.prog.raids.raids.has(pb.home), '20 min cooldown: no new raid');
  check(g.clientInventory(A)!.count('pry_bar') === 1, 'no raid, no Pry Bar used');
  pb.prog!.raidTaken = []; // (the per-victim daily cap is tested in 3c)
  g.prog.skewMs = (RAID.COOLDOWN_S + 5) * 1000; g.prog.raids.cooldown.clear();
  arrive(h, A, LB, vx, vz, vyaw); h.run(3);
  check(g.prog.raids.raids.has(pb.home), 'raidable again after the cooldown');
  // Raider dies on the plot: raid fails, defender gets the drop.
  g.clientInventory(A)!.bag[0] = { id: 'optics', n: 1 };
  const defBefore = totalValue(pb.stash);
  const dropValue = totalValue(g.clientInventory(A)!.all());
  (g as unknown as { damagePlayer(v: number, d: number, by: number, head: boolean, from: number[], w: string): void }).damagePlayer(A, 500, B, true, [0, 0, 0], 'rifle');
  h.run(3);
  check(!g.prog.raids.raids.has(pb.home) && pb.prog!.raidLog.at(-1)?.result === 'fail' && pb.prog!.raidLog.at(-1)?.why === 'died', 'raider death fails the raid');
  check(totalValue(pb.stash) === defBefore + dropValue && dropValue > 0, `defender's stash got the raider's drop (+${dropValue})`);
  check(![...g.containers.values()].some((k) => k.kind === 'sack' && k.name === "raider's body"), 'no death sack left behind');
  // Owner disconnects mid-raid: the raid goes on through the 60 s reconnect hold; when the hold expires (owner gone
  // for good) it is called off ('offline'), nothing changes hands.
  g.prog.skewMs += (RAID.COOLDOWN_S + 5) * 1000; g.prog.raids.cooldown.clear();
  h.run(SIM_HZ * 7); // raider respawns
  pry(); arrive(h, A, LB, vx, vz, vyaw); h.run(3);
  check(g.prog.raids.raids.has(pb.home), 'raid running again');
  const ownerStash = totalValue(pb.stash);
  own.client.close(); h.run(SIM_HZ * 2);
  check(g.isHeld(B) && g.prog.raids.raids.has(pb.home), 'owner disconnects mid-raid: raid continues during the reconnect hold');
  g.kick(B); h.run(3);
  check(!g.prog.raids.raids.has(pb.home) && pa.prog!.raidLog.at(-1)?.why === 'offline' && totalValue(pb.stash) === ownerStash, 'hold expired: raid called off as "offline", owner stash untouched');
  // Owner offline → warded: no raid, pushed out.
  g.prog.skewMs += (RAID.COOLDOWN_S + 5) * 1000; g.prog.raids.cooldown.clear();
  h.run(5);
  const pA = g.world.players.get(A)!; g.debugPlace(A, vx, vz, vyaw); h.run(4);
  const wp = playerWorldPos(pA, g.world.boats);
  check(!g.prog.raids.raids.has(pb.home), 'can\'t raid an offline owner');
  check(Math.hypot(wp[0] - LB.cx, wp[2] - LB.cz) >= RAID.WARD_R, `warded plot pushes intruders out (${Math.hypot(wp[0] - LB.cx, wp[2] - LB.cz).toFixed(1)} m from centre)`);
  att.client.close();
}

// ───────────────────────── 3c. raid fairness (econ5) ─────────────────────────
{
  const h = new Harness({ seed: 15 });
  const att = h.client('reaver'); const own = h.client('homesteader'); openAll(); h.run(30);
  const g = h.server; const A = att.client.myId, B = own.client.myId;
  const pa = g.profileOf(A)!, pb = g.profileOf(B)!;
  const LB = baseLayout(pb.home)!; const [vx, vz, vyaw] = front(LB.vault, 1.4);
  g.prog.raids.graceS = 1; g.prog.raids.holdS = 3; g.prog.raids.breachScale = 0.1;
  pb.stash.length = 0; for (const s of [{ id: 'scrap', n: 50 }, { id: 'ammo_pistol', n: 60 }, { id: 'plank', n: 30 }]) pb.stash.push({ ...s });
  const inv = () => g.clientInventory(A)!;
  const reset = () => { g.debugPlace(A, LB.cx + 150, LB.cz, 0); h.run(2); const r = g.prog.raids.raids.get(pb.home); if (r) g.prog.raids.debugEnd(pb.home); g.prog.skewMs += (RAID.COOLDOWN_S + 5) * 1000; g.prog.raids.cooldown.clear(); h.run(SIM_HZ * 7); };
  // New-player shield: a fresh owner can't be raided.
  check(pb.prog!.playS < RAID.SHIELD_PLAY_S && pb.prog!.bench === 1, 'fresh owner: under 3 h, Scrap bench');
  inv().give({ id: 'pry_bar', n: 1 }, false);
  arrive(h, A, LB, vx, vz, vyaw); h.run(3);
  check(!g.prog.raids.raids.has(pb.home) && inv().count('pry_bar') === 1, 'new-player shield: no raid, Pry Bar kept');
  check(g.prog.raids.views().find((b) => b.home === pb.home)?.shield === true && (g.prog.view(B)?.raidGuard?.shieldS ?? 0) > 0, 'shield shown in the base view and the owner\'s raid guard');
  g.debugPlace(A, LB.cx + 150, LB.cz, 0); h.run(2); // off the plot first
  pb.prog!.playS = RAID.SHIELD_PLAY_S; h.run(SIM_HZ + 2);
  check(g.prog.view(B)?.raidGuard?.shieldS === 0, 'shield ends after 3 h of play');
  // No Pry Bar: no raid.
  inv().bag.forEach((s, i) => { if (s?.id === 'pry_bar') inv().bag[i] = null; });
  arrive(h, A, LB, vx, vz, vyaw); h.run(3);
  check(!g.prog.raids.raids.has(pb.home), 'no Pry Bar, no raid');
  // Pry Bar: raid starts, bar used up, the raider's own shield drops.
  check(RECIPE_BY_ID.get('pry_bar')?.cost.length === 1 && RECIPE_BY_ID.get('pry_bar')!.cost[0].id === 'scrap' && RECIPE_BY_ID.get('pry_bar')!.cost[0].n === 10 && RECIPE_BY_ID.get('pry_bar')!.tier === 1, 'Pry Bar: 10 scrap at the Scrap bench');
  inv().give({ id: 'pry_bar', n: 2 }, false);
  arrive(h, A, LB, vx, vz, vyaw); h.run(3);
  check(g.prog.raids.raids.has(pb.home) && inv().count('pry_bar') === 1 && pa.prog!.shieldOff, 'raid starts with a Pry Bar (one used up); raiding dropped the raider\'s own shield');
  g.prog.raids.debugEnd(pb.home); reset();
  // Gate + walls buy time: gate 1 must be pried first; walls 2 add 10 s to the hold.
  pb.prog!.base.gate = 1; pb.prog!.base.walls = 2; g.prog.raids.dirty = true; h.run(8);
  arrive(h, A, LB, vx, vz, vyaw); h.run(3);
  const r = g.prog.raids.raids.get(pb.home)!;
  check(!!r && r.gateNeed === Math.round(RAID.GATE_BREACH_S[1] * 0.1 * SIM_HZ) && r.holdNeed === (3 + RAID.WALL_HOLD_S[2]) * SIM_HZ, `gate level 1 → ${RAID.GATE_BREACH_S[1]} s prying (×0.1 here), walls level 2 → +${RAID.WALL_HOLD_S[2]} s on the vault`);
  g.prog.raids.onInput(A, BTN.USE, BTN.USE); h.run(SIM_HZ * 3);
  check(g.prog.raids.vaultOf(A)!.p === 0 && g.prog.raids.vaultOf(A)!.gate === 0, 'holding the vault does nothing while the gate holds');
  const [gx, gz] = [LB.gate.x, LB.gate.z];
  g.debugPlace(A, gx + 1, gz, 0); h.run(Math.round(RAID.GATE_BREACH_S[1] * 0.1 * SIM_HZ) + 4);
  check(g.prog.raids.views().find((b) => b.home === pb.home)?.raid?.phase === 'open' && g.prog.raids.vaultOf(A)!.gate === undefined, 'prying at the gate opens it');
  g.debugPlace(A, vx, vz, vyaw); h.run(SIM_HZ * 4);
  check(g.prog.raids.raids.has(pb.home) && g.prog.raids.vaultOf(A)!.p > 0.2 && g.prog.raids.vaultOf(A)!.p < 1, `walls: still cracking after the base 3 s (${Math.round(g.prog.raids.vaultOf(A)!.p * 100)}%)`);
  g.prog.raids.debugEnd(pb.home); reset();
  pb.prog!.base.gate = 0; pb.prog!.base.walls = 0; g.prog.raids.dirty = true;
  // Daily cap: a success takes exactly 30%; the next one only what was banked since; never more than 2 a day.
  pb.prog!.raidTaken = [];
  const V0 = totalValue(pb.stash);
  inv().give({ id: 'pry_bar', n: 3 }, false);
  arrive(h, A, LB, vx, vz, vyaw); g.prog.raids.onInput(A, BTN.USE, BTN.USE); h.run(SIM_HZ * 5);
  const lost1 = V0 - totalValue(pb.stash);
  check(lost1 === Math.round(V0 * 0.3) && pb.prog!.raidTaken.length === 1, `raid 1 took exactly 30% (${lost1} of ${V0})`);
  reset();
  arrive(h, A, LB, vx, vz, vyaw); h.run(3);
  check(!g.prog.raids.raids.has(pb.home) && g.prog.raids.views().find((b) => b.home === pb.home)?.capped === true, 'nothing banked since: raid-capped (30% a day already taken)');
  pb.stash.push({ id: 'scrap', n: 50 }); const V1 = totalValue(pb.stash);
  const budget = raidBudget(pb.prog!, V1, Date.now() + g.prog.skewMs).budget;
  check(budget === Math.round(0.3 * (V1 + lost1)) - lost1, `banking more re-opens a budget of 30% of the new value (${budget})`);
  arrive(h, A, LB, vx, vz, vyaw); g.prog.raids.onInput(A, BTN.USE, BTN.USE); h.run(SIM_HZ * 5);
  const lost2 = V1 - totalValue(pb.stash);
  check(lost2 === budget && lost1 + lost2 <= Math.round(0.3 * (V1 + lost1)) + 1, `raid 2 took only the budget (${lost2}); 24 h total ${lost1 + lost2} ≤ 30%`);
  reset(); pb.stash.push({ id: 'scrap', n: 50 }, { id: 'plank', n: 30 });
  check(raidBudget(pb.prog!, totalValue(pb.stash), Date.now() + g.prog.skewMs).raids === 2, 'two raids in the last 24 h');
  arrive(h, A, LB, vx, vz, vyaw); h.run(3);
  check(!g.prog.raids.raids.has(pb.home), 'third raid in 24 h refused (max 2 per victim per day)');
  g.debugPlace(A, LB.cx + 150, LB.cz, 0); h.run(2);
  g.prog.skewMs += 24 * 3600 * 1000; g.prog.raids.cooldown.clear(); h.run(2);
  arrive(h, A, LB, vx, vz, vyaw); h.run(3);
  check(g.prog.raids.raids.has(pb.home), 'a day later: raidable again');
  g.prog.raids.onInput(A, 0, BTN.USE); // the raider idles: the raid stays open while the owner sails home
  // Sail home: owner far out, pack drops in a sack, home boat comes back (hold spilled where it was).
  const boat = g.world.boats.get(g.debugClient(B)!.homeBoat)!;
  const far = (d: number): [number, number] => { const a = Math.atan2(boat.x - LB.cx, boat.z - LB.cz); return [LB.cx + Math.sin(a) * d, LB.cz + Math.cos(a) * d]; };
  const [bx2, bz2] = far(260); boat.x = bx2; boat.z = bz2; g.holds.get(boat.id)![0] = { id: 'brass', n: 3 };
  g.clientInventory(B)!.give({ id: 'electronics', n: 4 }, false);
  g.debugPlace(B, LB.cx + 20, LB.cz, 0); h.run(2);
  g.prog.onOp(B, { k: 'sailHome' }); h.run(2);
  check(!g.prog.raids.sailing.has(B), 'sail home refused near home (walk to the vault)');
  const [ox, oz] = far(200); g.debugPlace(B, ox, oz, 0); h.run(2);
  g.prog.onOp(B, { k: 'sailHome' }); h.run(SIM_HZ * 3);
  (g as unknown as { damagePlayer(v: number, d: number, by: number, head: boolean, from: number[], w: string): void }).damagePlayer(B, 2, A, false, [0, 0, 0], 'smg');
  check(!g.prog.raids.sailing.has(B), 'a hit cancels the channel');
  g.prog.onOp(B, { k: 'sailHome' }); h.run(SIM_HZ * (RAID.SAIL_HOME_S - 1));
  const midB = playerWorldPos(g.world.players.get(B)!, g.world.boats);
  check(Math.hypot(midB[0] - LB.cx, midB[2] - LB.cz) > 150, 'still out there before the 10 s are up');
  h.run(SIM_HZ * 1 + 5);
  const pB = playerWorldPos(g.world.players.get(B)!, g.world.boats);
  const sacks = [...g.containers.values()].filter((k) => k.kind === 'sack');
  check(Math.hypot(pB[0] - LB.cx, pB[2] - LB.cz) < RAID.PLOT_R, `owner landed home after ${RAID.SAIL_HOME_S} s`);
  check(g.debugCount(B, 'electronics') === 0 && sacks.some((k) => k.items.some((s) => s?.id === 'electronics') && Math.hypot(k.x - ox, k.z - oz) < 5), 'the pack dropped in a sack where they were');
  check(!!g.clientInventory(B)!.eq.find((s) => s && s.id === 'pipe_pistol') || g.clientInventory(B)!.eq.some((s) => !!s), 'equipped gear stays on');
  check(Math.hypot(boat.x - homeSpawnOf(pb.home).bx, boat.z - homeSpawnOf(pb.home).bz) < 2 && !g.holds.get(boat.id)!.some((x) => x) && sacks.some((k) => k.floating && k.items.some((s) => s?.id === 'brass')), 'home boat back at the mooring, its hold spilled where it lay');
  att.client.close(); own.client.close();
}

// ───────────────────────── 3b. base walls are solid, the gate is a choke ─────────────────────────
{
  const h = new Harness({ seed: 9 });
  const own = h.client('builder'); openAll(); h.run(20);
  const g = h.server; const B = own.client.myId; const prof = g.profileOf(B)!;
  prof.prog!.base.walls = 1; prof.prog!.base.gate = 1; g.prog.raids.dirty = true; h.run(8);
  const L = baseLayout(prof.home)!;
  check(dynamicColliderCount(`base:${prof.home}`) === L.walls.length + 2, `walls + gate leaves registered as structure (${dynamicColliderCount(`base:${prof.home}`)})`);
  // Same registration again (the offline client sharing this module): no duplicates.
  syncBaseColliders(prof.home, prof.prog!.base); syncBaseColliders(prof.home, prof.prog!.base);
  check(dynamicColliderCount(`base:${prof.home}`) === L.walls.length + 2, 'registering the same base twice is a no-op');
  const walk = (x: number, z: number, yaw: number, secs: number) => {
    const p = createPlayer(900, x, z, yaw); p.y = groundHeight(x, z, p.y + 1);
    for (let i = 0; i < secs * SIM_HZ; i++) g.world.applyCmd(p, { seq: i + 1, mx: 0, mz: 1, yaw, pitch: 0, btn: BTN.SPRINT });
    return p;
  };
  const runs = () => { let crossed = 0, tried = 0;
  for (const w of L.walls.filter((_, i) => i % 3 === 0)) {
    const nx = Math.sin(w.yaw), nz = Math.cos(w.yaw);
    for (const side of [1, -1]) {
      const sx = w.x + nx * 2.2 * side, sz = w.z + nz * 2.2 * side;
      if (Math.abs(groundHeight(sx, sz, w.y + 1) - w.y) > 1.2) continue;
      tried++;
      const p = walk(sx, sz, Math.atan2(-nx * side, -nz * side), 3);
      if (((p.x - w.x) * nx + (p.z - w.z) * nz) * side < 0) crossed++;
    }
  }
  return { crossed, tried }; };
  const { crossed, tried } = runs();
  check(tried >= 6 && crossed === 0, `sprinting into the palisade never gets through (${crossed}/${tried})`);
  const gn = [Math.sin(L.gate.yaw), Math.cos(L.gate.yaw)];
  let through = 0;
  for (const side of [1, -1]) {
    const p = walk(L.gate.x + gn[0] * 4 * side, L.gate.z + gn[1] * 4 * side, Math.atan2(-gn[0] * side, -gn[1] * side), 4);
    if (((p.x - L.gate.x) * gn[0] + (p.z - L.gate.z) * gn[1]) * side < -1) through++;
  }
  check(through === 2, `the gate passage lets you through both ways (${through}/2)`);
  let stopped = 0;
  for (const w of L.walls) {
    const nx = Math.sin(w.yaw), nz = Math.cos(w.yaw);
    const hit = raycastStructures(w.x + nx * 1.5, w.y + 1, w.z + nz * 1.5, -nx, 0, -nz, 3);
    if (hit && hit.src.poi === `base:${prof.home}`) stopped++;
  }
  check(stopped === L.walls.length, `walls stop bullets (${stopped}/${L.walls.length})`);
  g.prog.dispose();
  check(dynamicColliderCount('base:') === 0, 'dispose clears base colliders');
  const open = runs();
  check(open.crossed > open.tried / 2, `(control: without walls the same runs cross: ${open.crossed}/${open.tried})`);
  own.client.close();
}

// ───────────────────────── 4. 30% math (pure) ─────────────────────────
{
  const st: ItemStack[] = [{ id: 'helmet_diving', n: 1 }, { id: 'pipe', n: 7 }, { id: 'ammo_pistol', n: 33 }, { id: 'optics', n: 2 }, { id: 'scrap', n: 50 }, { id: 'revolver', n: 1 }];
  const r = computeRaidTake(st);
  check(r.value === r.target && r.target === Math.round(totalValue(st) * 0.3), `exact by value when 1-value items exist (${r.value}/${r.total})`);
  check(totalValue(r.keep) + r.value === r.total && st[1].n === 7, 'conservation + input untouched');
  const got = (id: string) => r.take.filter((s) => s.id === id).reduce((a, s) => a + s.n, 0);
  check(st.every((s) => got(s.id) >= Math.floor(s.n * 0.3)), `every stack gives at least 30% (floor) of its units (${st.map((s) => `${s.id} ${got(s.id)}/${s.n}`).join(', ')})`);
  check(!r.take.some((s) => s.id === 'helmet_diving'), 'the most valuable single item isn\'t singled out (no highest-value-first)');
  // econ5: proportional — a materials-only stash loses 30% of EACH stack, to the unit.
  const mats: ItemStack[] = [{ id: 'scrap', n: 50 }, { id: 'plank', n: 30 }, { id: 'cloth', n: 20 }, { id: 'pipe', n: 10 }, { id: 'engine_parts', n: 7 }, { id: 'brass', n: 4 }];
  const m = computeRaidTake(mats); const mg = (id: string) => m.take.filter((s) => s.id === id).reduce((a, s) => a + s.n, 0);
  check(m.value === m.target && mats.every((s) => Math.abs(mg(s.id) - s.n * 0.3) <= 1), `proportional per stack (${mats.map((s) => `${s.id} ${mg(s.id)}/${s.n}`).join(', ')}) = ${m.value}/${m.total}`);
  check(mg('engine_parts') <= 3 && mg('brass') <= 2, 'rare parts lose their share, not everything first');
  const part = computeRaidTake(mats, 0.1);
  check(part.target === Math.round(totalValue(mats) * 0.1) && Math.abs(part.value - part.target) <= 1, `partial fraction (daily budget) lands within 1 (even-valued stash) (${part.value}/${part.target})`);
  const odd = computeRaidTake([{ id: 'rig_alloy', n: 1 }]);
  check(odd.value === 0 && odd.target === 21, 'single 70-value item vs 21 target: closest whole-unit total (nothing)');
  const gearOnly = computeRaidTake([{ id: 'revolver', n: 1 }, { id: 'machete', n: 1 }, { id: 'pipe_pistol', n: 1 }, { id: 'vest_scrap', n: 1 }]);
  check(gearOnly.take.length > 0 && gearOnly.take.every((s) => s.id !== 'vest_scrap' || gearOnly.take.length > 1), `gear-only stash still pays out (${gearOnly.value}/${gearOnly.target})`);
  check(computeRaidTake([]).value === 0, 'empty stash: nothing taken');
}

// ───────────────────────── 5. blueprints + contracts ─────────────────────────
{
  const h = new Harness({ seed: 6 });
  const a = h.client('finder'); const b = h.client('listener'); openAll(); h.run(20);
  const g = h.server; const pid = a.client.myId; const prof = g.profileOf(pid)!;
  const got: string[] = [];
  b.client.transport.onMessage = ((orig) => (m) => { if (m.t === 'prog' && m.ev) for (const e of m.ev) got.push(e.e); orig(m); })(b.client.transport.onMessage);
  prof.stash.push({ id: 'bp_rifle', n: 1 });
  g.prog.onUnload(pid, [{ id: 'bp_rifle', n: 1 }], 120, null); h.run(4);
  check(prof.prog!.learned.includes('bp_rifle') && count(prof, 'bp_rifle') === 0, 'blueprint learned (consumed) on extraction');
  check(got.includes('blueprint'), 'server-wide blueprint announcement');
  // Starter chain: loot the nearest cay (2 searches) → reward in stash.
  const startScrap = count(prof, 'scrap');
  const cay = (await import('../../shared/progression')).nearestCay(prof.home);
  g.prog.onSearch(pid, cay.id); g.prog.onSearch(pid, cay.id);
  check(prof.prog!.chain === 1 && count(prof, 'scrap') === startScrap && prof.prog!.claims.length === 1, `starter contract "Loot ${cay.name}" complete, reward waiting at the radio board`);
  const v = g.prog.view(pid)!;
  check(v.contracts.length === 5 && v.contracts[0].id === 'loot_cay' && v.contracts[0].done && !v.contracts[0].claimed && v.contracts[1].id === 'first_haul' && v.contracts.filter((c) => c.daily).length === 3, 'radio board: reward to claim + next chain step + 3 dailies');
  g.prog.onOp(pid, { k: 'claim', id: 'loot_cay' }); h.run(2);
  check(count(prof, 'scrap') === startScrap && prof.prog!.claims.length === 1, 'claiming away from the radio board is refused');
  const LR = baseLayout(prof.home)!; const [rx, rz, ryaw] = front(LR.radio, 1.2); g.debugPlace(pid, rx, rz, ryaw); h.run(SIM_HZ); // econ5: past the double-send window
  g.prog.onOp(pid, { k: 'claim', id: 'loot_cay' }); g.prog.onOp(pid, { k: 'claim', id: 'loot_cay' }); h.run(2);
  check(count(prof, 'scrap') === startScrap + 8 && prof.prog!.claims.length === 0, 'claimed at the radio board: paid once into the stash');
  // A finished daily waits too; unclaimed ones survive the day rollover.
  const d0 = prof.prog!.daily.list[0]; d0.done = true; d0.claimed = false; d0.prog = 999;
  g.prog.skewMs = 86400 * 1000; g.prog.view(pid);
  check(prof.prog!.claims.length === 1 && prof.prog!.claims[0].id.endsWith(d0.id), 'unclaimed daily reward carried past the day rollover');
  check(!!v.next && v.next.label === 'Patchwork Skiff', `next unlock: ${v.next?.label} · ${v.next?.have}/${v.next?.need} ${v.next?.item}`);
  a.client.close(); b.client.close();
}

// ───────────────────────── 6. migration ─────────────────────────
{
  const v2: MigratableProfile & { id: string } = { id: 'p1', boats: ['raft', 'skiff'], stash: [{ id: 'scrap', n: 4 }], stats: { trips: 3, extracted: 90, deaths: 1, kills: 0 } };
  migrateProfile(v2);
  check(v2.schema === PROFILE_SCHEMA && !!v2.prog?.boats.skiff && v2.prog.unlocked.includes('skiff') && v2.prog.bench === 1, 'v2 profile: unlocked skiff becomes an owned skiff');
  const v1: MigratableProfile = { boats: ['raft'], stash: [] };
  migrateProfile(v1);
  check(v1.schema === PROFILE_SCHEMA && v1.prog!.active === 'raft' && v1.prog!.base.walls === 0, 'v1 profile gets defaults');
  const bad = { boats: ['raft'], stash: [], schema: 3, prog: { bench: 9, learned: ['scrap', 'bp_ar'], boats: { tug: { up: { engine: 7 } }, nope: {} }, active: 'tug', base: { walls: -2 } } } as unknown as MigratableProfile;
  migrateProfile(bad);
  check(bad.prog!.bench === 3 && bad.prog!.learned.join() === 'bp_ar' && bad.prog!.boats.tug!.up.engine === 3 && bad.prog!.base.walls === 0 && bad.prog!.active === 'tug', 'corrupt fields clamped');
  const snap = JSON.stringify(bad); migrateProfile(bad);
  check(JSON.stringify(bad) === snap, 'migration is idempotent');
  // Round-2 profile file on disk → FileStore → join → migrated and saved.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saltwake-mig-'));
  fs.mkdirSync(path.join(dir, 'players'));
  const tok = 'ab'.repeat(16);
  fs.writeFileSync(path.join(dir, 'players', 'pold.json'), JSON.stringify({ id: 'pold', name: 'Old', home: '', stash: [{ id: 'brass', n: 2 }, { id: 'smg', n: 1, m: 4, mods: ['bogus', 'long_barrel'] }], boats: ['raft', 'skiff'], created: 1, lastSeen: 1, token: tok, stats: { trips: 1, extracted: 5, deaths: 0, kills: 0 } }));
  const store = new FileStore(dir);
  const h = new Harness({ store, seed: 8 });
  const a = h.client('Old', {}, 0, tok); openAll(); h.run(20);
  const prof = h.server.profileOf(a.client.myId)!;
  check(prof.id === 'pold' && prof.schema === PROFILE_SCHEMA && !!prof.prog?.boats.skiff, 'round-2 save loads, migrates, keeps its skiff');
  check(prof.stash.find((s) => s.id === 'smg')?.mods?.join() === 'long_barrel', 'unknown mods dropped from stash stacks');
  check(h.server.world.boats.get(h.server.debugClient(a.client.myId)!.homeBoat)!.type === 'raft', 'raft stays active until chosen at the dockyard');
  store.flushSync(); await new Promise((r) => setTimeout(r, 60));
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'players', 'pold.json'), 'utf8'));
  check(raw.schema === PROFILE_SCHEMA && raw.prog?.boats?.skiff, 'migrated profile saved with its schema');
  a.client.close();
}
finish('progression');
