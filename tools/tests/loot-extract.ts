/**
 * Looting + extraction: search reveals items one by one, take them, unload at your dock (hold E, interrupted by
 * damage), stash persists through the file store (atomic JSON) and a fresh server, identity by token.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Harness, openAll } from './_harness';
import { FileStore } from '../../server/src/persist';
import { BTN } from '../../shared/sim/types';
import { lootProvider, extractAt } from '../../shared/sim/lootSpots';
import { homeSpawn } from '../../shared/sim/spawn';
import { BOATS } from '../../shared/boats';
import { rollLoot, mulberry } from '../../server/src/loot';
import { attachToBoat, playerWorldPos } from '../../shared/sim/player';
import { totalValue } from '../../shared/items';
import { check, finish } from './_util';

console.log('loot-extract');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saltwake-test-'));
let token = '';
let extractedIds: string[] = [];
{
  const store = new FileStore(dir);
  const h = new Harness({ store, seed: 11 });
  const a = h.client('looter', { start: 'loot' }, 6);
  openAll(); h.run(30);
  const c = a.client; const w = h.server.world; const pid = c.myId;
  token = (c as unknown as { token: string }).token;
  check(lootProvider().lootSpots().length >= 10 && c.loot.size >= 10, `loot spots known to the client (${c.loot.size})`);
  // Press E next to the crate → search.
  const me = w.players.get(pid)!;
  const wp = playerWorldPos(me, w.boats);
  const near = [...h.server.containers.values()].sort((x, y) => Math.hypot(x.x - wp[0], x.z - wp[2]) - Math.hypot(y.x - wp[0], y.z - wp[2]))[0];
  const total = near.items.filter(Boolean).length;
  const reveals: number[] = [];
  for (let i = 0; i < 60 * 5; i++) {
    c.pushCmd({ mx: 0, mz: 0, yaw: me.yaw, pitch: 0, btn: i < 3 ? BTN.USE : 0, slot: 1 }); c.flush(); h.step();
    for (const e of c.takeEvents()) if (e.e === 'reveal') reveals.push(h.tick);
  }
  const ext = c.inv?.ext;
  check(ext?.kind === 'cont' && ext.id === near.id, `E opened the nearest container (${near.name}, tier ${near.tier})`);
  check(reveals.length === total && reveals.length >= 2, `items revealed one by one (${reveals.length}/${total})`);
  const spanS = (reveals[reveals.length - 1] - reveals[0] + 33) / 60;
  check(spanS >= 0.8 && spanS <= 4, `search took ${spanS.toFixed(1)} s`);
  // Reach is re-checked on every container op: a take-all sent from 12 m away (before the per-tick sweep) is refused.
  {
    const x0 = me.x; me.x += 12;
    a.link.raw({ t: 'inv', op: { k: 'takeAll' } });
    me.x = x0;
    check(near.items.filter(Boolean).length === total, 'take-all from 12 m away is refused (reach checked per op)');
    for (let i = 0; i < 30; i++) { c.pushCmd({ mx: 0, mz: 0, yaw: me.yaw, pitch: 0, btn: i < 3 ? BTN.USE : 0, slot: 1 }); c.flush(); h.step(); }
  }
  // Take all.
  c.invOp({ k: 'takeAll' }); h.run(10);
  const got = h.server.clientInventory(pid)!.all().map((s) => s.id);
  check(near.items.every((s) => !s) && got.length >= total, `take all moved the loot into the backpack (${got.join(', ')})`);
  check(c.lootVersion > 1 && [...c.loot.values()].find((l) => l.id === near.id)?.empty === true, 'container shows as emptied to clients');

  // Sail home: put the player on their own boat at the home mooring.
  const prof = h.server.profileOf(pid)!; const sp = homeSpawn(prof.home);
  const boat = [...w.boats.values()].find((b) => b.owner === pid)!;
  boat.x = sp.bx; boat.z = sp.bz; boat.vx = boat.vz = 0;
  attachToBoat(me, boat, 0, BOATS[boat.type].deckY, 0, 0, 0, 0);
  h.server.holds.get(boat.id)![0] = { id: 'optics', n: 1 };
  check(!!extractAt(prof.home, boat.x, boat.z), 'the mooring is an extraction point of the home');
  // Hold E 1 s, get shot (damage interrupts), then hold the full 2.5 s.
  for (let i = 0; i < 60; i++) { c.pushCmd({ mx: 0, mz: 0, yaw: me.yaw, pitch: 0, btn: BTN.USE, slot: 1 }); c.flush(); h.step(); }
  const progBefore = c.action?.p ?? 0;
  (h.server as unknown as { damagePlayer(v: number, d: number, by: number, head: boolean, from: number[], w: string): void }).damagePlayer(pid, 5, 0, false, [0, 0, 0], 'smg');
  h.run(8);
  check(progBefore > 0.2 && !c.action, `damage interrupted the unload at ${(progBefore * 100).toFixed(0)}%`);
  const carried = h.server.clientInventory(pid)!.bag.filter(Boolean).map((s) => s!.id);
  for (let i = 0; i < 60 * 3; i++) { c.pushCmd({ mx: 0, mz: 0, yaw: me.yaw, pitch: 0, btn: i === 0 ? 0 : BTN.USE, slot: 1 }); c.flush(); h.step(); }
  check(!!c.trip && c.trip.value > 0, `unload completed: trip summary ${c.trip?.items.length} stacks worth ${c.trip?.value}`);
  const stash = h.server.profileOf(pid)!.stash.map((s) => s.id);
  extractedIds = [...new Set([...carried.filter((id) => id !== 'bandage' && id !== 'ammo_pistol'), 'optics'])];
  check(extractedIds.every((id) => stash.includes(id)), `stash now holds the extracted loot (${stash.join(', ')})`);
  check(h.server.holds.get(boat.id)!.every((s) => !s), 'boat hold emptied into the stash');
  check(c.inv?.carriedValue !== undefined, 'inventory view carries value');
  store.flushSync();
  await new Promise((r) => setTimeout(r, 100));
  c.close();
}
{
  // A new server + store on the same data dir: the token finds the same profile and stash.
  const store2 = new FileStore(dir);
  const prof = store2.findByToken(token);
  check(!!prof && extractedIds.every((id) => prof.stash.some((s) => s.id === id)), `file store round trip: stash survives a restart (${prof?.stash.length} stacks)`);
  const raw = fs.readFileSync(path.join(dir, 'players', `${prof!.id}.json`), 'utf8');
  check(raw.includes(token), 'token stored server-side with the profile');
  const h = new Harness({ store: store2, seed: 12 });
  const a = h.client('looter', {}, 0, token); openAll(); h.run(10);
  check(a.client.profile?.id === prof!.id && a.client.profile.stash.length === prof!.stash.length, 'rejoining with the token restores the profile');
  a.client.close();
}
{
  // Loot tables: higher tiers are worth more.
  const val = (t: number) => { const r = mulberry(t * 77); let v = 0; for (let i = 0; i < 400; i++) v += totalValue(rollLoot(t, 'crate_military', r)); return v / 400; };
  const v1 = val(1), v2 = val(2), v3 = val(3);
  check(v1 < v2 && v2 < v3, `average crate value rises with tier (${v1.toFixed(0)} < ${v2.toFixed(0)} < ${v3.toFixed(0)})`);
}
fs.rmSync(dir, { recursive: true, force: true });
finish('loot-extract');
process.exit(process.exitCode ?? 0);
