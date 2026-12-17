/**
 * Server robustness (econ5, critique round 3 §14): station requests are rate-limited + idempotent, profile backups
 * rotate (7 daily snapshots) with an append-only ledger, debug joins are impossible without SALTWAKE_DEBUG=1 (and the
 * Electron host never enables them), and snapshots cull far / terrain-hidden players (anti-ESP lite).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Harness, openAll } from './_harness';
import { GameServer, MemoryStore, debugAllowed, terrainLos, SEE_ALWAYS_M, COARSE_M, type Conn } from '../../server/src/game';
import { FileStore, BACKUP_DAYS } from '../../server/src/persist';
import { OP_BURST } from '../../server/src/crafting';
import { baseLayout } from '../../shared/baseLayout';
import { PROTOCOL_VERSION, INTEREST_RADIUS, type ServerMsg } from '../../shared/protocol';
import { sampleHeight, ISLANDS } from '../../shared/world';
import { SIM_HZ, type PlayerState } from '../../shared/sim/types';
import { check, finish } from './_util';

console.log('server-robustness');
const front = (st: { x: number; z: number; yaw: number }, d: number): [number, number, number] => {
  const fx = Math.sin(st.yaw), fz = Math.cos(st.yaw); return [st.x + fx * d, st.z + fz * d, Math.atan2(-fx, -fz)];
};

// ---- 1. rate limit + idempotence of station requests ----
{
  const store = new MemoryStore();
  const h = new Harness({ store, seed: 31 });
  const a = h.client('spammer'); openAll(); h.run(20);
  const g = h.server; const pid = a.client.myId; const prof = g.profileOf(pid)!;
  for (const [id, n] of [['scrap', 400], ['plank', 200], ['cloth', 100], ['pipe', 100], ['engine_parts', 5]] as const) prof.stash.push({ id, n });
  prof.prog!.boats.skiff = { up: { engine: 0, plating: 0, cargo: 0, tank: 0 } }; prof.prog!.unlocked = ['raft', 'skiff'];
  const L = baseLayout(prof.home)!; const [dx, dz, dyaw] = front(L.dockyard, 1.2); g.debugPlace(pid, dx, dz, dyaw); h.run(5);
  // A double-click (same request twice in one tick) upgrades once.
  g.prog.onOp(pid, { k: 'upgrade', type: 'skiff', slot: 'cargo' }); g.prog.onOp(pid, { k: 'upgrade', type: 'skiff', slot: 'cargo' }); h.run(2);
  check(prof.prog!.boats.skiff!.up.cargo === 1, `double-sent upgrade applied once (cargo ${prof.prog!.boats.skiff!.up.cargo})`);
  // A replayed sequence number is dropped; a new one goes through.
  h.run(SIM_HZ);
  g.prog.onOp(pid, { k: 'upgrade', type: 'skiff', slot: 'tank', n: 5 }); h.run(SIM_HZ);
  g.prog.onOp(pid, { k: 'upgrade', type: 'skiff', slot: 'tank', n: 5 }); h.run(SIM_HZ);
  check(prof.prog!.boats.skiff!.up.tank === 1, 'replayed request (same n) dropped');
  g.prog.onOp(pid, { k: 'upgrade', type: 'skiff', slot: 'tank', n: 6 }); h.run(2);
  check(prof.prog!.boats.skiff!.up.tank === 2, 'next sequence number accepted');
  // Spam: 60 requests in one tick → only the burst is served.
  h.run(SIM_HZ * 3);
  const before = g.prog.dropped;
  for (let i = 0; i < 60; i++) g.prog.onOp(pid, { k: 'open', station: 'dockyard' });
  h.run(1);
  check(g.prog.dropped - before >= 60 - OP_BURST, `spam of 60 requests in a tick: ${g.prog.dropped - before} dropped (burst ${OP_BURST})`);
  h.run(SIM_HZ * 3);
  const dropped = g.prog.dropped;
  g.prog.onOp(pid, { k: 'open', station: 'dockyard' }); h.run(2);
  check(g.prog.dropped === dropped, 'the bucket refills: normal play continues');
  // Raw network path: the same limits apply to `prog` messages from the socket.
  a.link.raw({ t: 'prog', op: { k: 'craft', recipe: 'bandage' } }); a.link.raw({ t: 'prog', op: { k: 'craft', recipe: 'bandage' } }); h.run(2);
  check(store.lines.some((l) => l.k === 'upgrade') && store.lines.filter((l) => l.k === 'upgrade').length === 3, `ledger: every applied upgrade logged once (${store.lines.filter((l) => l.k === 'upgrade').length})`);
  a.client.close();
}

// ---- 2. backups (7 daily snapshots) + append-only ledger ----
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saltwake-bak-'));
  let now = Date.UTC(2026, 11, 1, 12);
  const mk = () => new FileStore(dir, () => now);
  const store = mk();
  const prof = { id: 'p1', name: 'Bak', home: 'home_0', stash: [{ id: 'scrap', n: 5 }], boats: ['raft' as const], created: now, lastSeen: now };
  store.save(prof); store.flushSync();
  for (let d = 0; d < 10; d++) { now += 24 * 3600 * 1000; prof.stash[0].n = 10 + d; store.save(prof); store.flushSync(); }
  const days = store.backups();
  check(days.length === BACKUP_DAYS, `${BACKUP_DAYS} daily snapshots kept (${days.join(', ')})`);
  const last = JSON.parse(fs.readFileSync(path.join(dir, 'backups', days.at(-1)!, 'p1.json'), 'utf8'));
  check(days.at(-1) === new Date(now).toISOString().slice(0, 10) && last.stash[0].n === 18, `today's snapshot holds the state as of the day's first save (${last.stash[0].n})`);
  store.ledger({ k: 'raid', who: 'p2', result: 'success', value: 30 });
  store.ledger({ k: 'craft', who: 'p1', recipe: 'revolver' });
  const lines = fs.readFileSync(store.ledgerPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  check(lines.length === 2 && lines[0].k === 'raid' && lines[1].recipe === 'revolver' && lines.every((l) => l.t === now), 'ledger: JSON lines with a timestamp, appended in order');
  const again = mk(); again.ledger({ k: 'claim', who: 'p1' });
  check(fs.readFileSync(store.ledgerPath(), 'utf8').trim().split('\n').length === 3, 'ledger is append-only across restarts');
  store.close(); again.close();
  // Through the game: a raid / craft / purchase writes the ledger (MemoryStore lines).
  const ms = new MemoryStore(); const h = new Harness({ store: ms, seed: 32 });
  const a = h.client('crafter'); openAll(); h.run(20);
  const g = h.server; const pid = a.client.myId; const prof2 = g.profileOf(pid)!;
  prof2.stash.push({ id: 'cloth', n: 9 });
  const L = baseLayout(prof2.home)!; const [bx, bz, byaw] = front(L.bench, 1.3); g.debugPlace(pid, bx, bz, byaw); h.run(5);
  g.prog.onOp(pid, { k: 'craft', recipe: 'bandage' }); h.run(SIM_HZ * 3);
  check(ms.lines.some((l) => l.k === 'craft' && l.phase === 'start') && ms.lines.some((l) => l.k === 'craft' && l.phase === 'done'), 'craft start + done in the ledger');
  a.client.close();
}

// ---- 3. debug joins need SALTWAKE_DEBUG=1, never in the Electron host ----
{
  check(debugAllowed({ SALTWAKE_DEBUG: '1' }) && !debugAllowed({}) && !debugAllowed({ SALTWAKE_DEBUG: 'true' }), 'SALTWAKE_DEBUG=1 (exactly) enables debug joins');
  check(!debugAllowed({ SALTWAKE_DEBUG: '1', ELECTRON_RUN_AS_NODE: '1' }), 'never inside the Electron host (ELECTRON_RUN_AS_NODE), even with SALTWAKE_DEBUG=1 in the environment');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const main = fs.readFileSync(path.join(root, 'electron/main.cjs'), 'utf8');
  check(!/SALTWAKE_DEBUG/.test(main) && /ELECTRON_RUN_AS_NODE:\s*'1'/.test(main), 'electron/main.cjs never sets SALTWAKE_DEBUG and forks the server with ELECTRON_RUN_AS_NODE=1');
  const idx = fs.readFileSync(path.join(root, 'server/src/index.ts'), 'utf8');
  check(/debug:\s*debugAllowed\(process\.env\)/.test(idx), 'server entry derives allowDebug from debugAllowed(process.env)');
  // A server without allowDebug ignores debug kits / presets in the hello.
  const g = new GameServer({ store: new MemoryStore(), seed: 3 });
  const got: ServerMsg[] = []; const conn: Conn = { send: (m) => got.push(m), close: () => {} };
  const hd = g.connect(conn);
  hd.message({ t: 'hello', v: PROTOCOL_VERSION, name: 'Cheater', token: '', debug: { kit: ['ar', 'helmet_diving'], prog: 'craft', start: 'loot' } });
  g.step();
  const pid = [...g.world.players.keys()][0]; const inv = g.clientInventory(pid)!; const prof = g.profileOf(pid)!;
  check(!inv.all().some((s) => s.id === 'ar' || s.id === 'helmet_diving') && prof.prog!.bench === 1 && !prof.stash.some((s) => s.id === 'rig_alloy'), 'no allowDebug: debug kit and the "craft" preset are ignored');
  g.prog.dispose();
}

// ---- 4. interest management ----
{
  check(INTEREST_RADIUS === 400, 'range cull at 400 m');
  // Pure: the Hollow (peak 64 m) hides a player behind it; open sea doesn't.
  const hol = ISLANDS.find((i) => i.id === 'hollow')!;
  check(!terrainLos(hol.x - 170, 2, hol.z, hol.x + 170, 2, hol.z), 'terrain line of sight: blocked across The Hollow');
  check(terrainLos(1200, 1, -1200, 1200, 1, -900), 'terrain line of sight: clear over open sea');
  // Server: snapshots carry a far player only when the terrain doesn't hide them; past 250 m positions are coarse.
  const h = new Harness({ seed: 33 });
  const a = h.client('watcher'); const b = h.client('hider'); openAll(); h.run(20);
  const g = h.server; const A = a.client.myId, B = b.client.myId;
  const snaps: { players: PlayerState[] }[] = [];
  a.client.transport.onMessage = ((orig) => (m: ServerMsg) => { if (m.t === 'snap') snaps.push(m as unknown as { players: PlayerState[] }); orig(m); })(a.client.transport.onMessage);
  const seesB = () => { snaps.length = 0; h.run(12); return snaps.some((s) => s.players.some((p) => p.id === B)); };
  const farB = () => { snaps.length = 0; h.run(12); return snaps.flatMap((s) => s.players).find((p) => p.id === B); };
  // Find land spots on The Hollow: a pair 150-380 m apart hidden from each other, and a visible pair 260-390 m apart.
  const pts: [number, number, number][] = [];
  for (let x = -260; x <= 260; x += 20) for (let z = -260; z <= 260; z += 20) { const y = sampleHeight(hol.x + x, hol.z + z); if (y > 1 && y < 50) pts.push([hol.x + x, y, hol.z + z]); }
  let hidden: [number, number, number][] | null = null; let open: [number, number, number][] | null = null;
  for (let i = 0; i < pts.length && !hidden; i += 3) for (let j = i + 1; j < pts.length; j += 5) {
    const [p, q] = [pts[i], pts[j]]; const d = Math.hypot(p[0] - q[0], p[2] - q[2]);
    if (!hidden && d > SEE_ALWAYS_M + 30 && d < 380 && !terrainLos(p[0], p[1] + 1.6, p[2], q[0], q[1] + 2.5, q[2]) && !terrainLos(p[0], p[1] + 1.6, p[2], q[0], q[1] + 0.2, q[2])) hidden = [p, q];
  }
  // Visible pair: land points on any two islands with clear sight over water.
  const land: [number, number, number][] = [];
  for (const isl of ISLANDS) for (let x = -200; x <= 200; x += 25) for (let z = -200; z <= 200; z += 25) { const y = sampleHeight(isl.x + x, isl.z + z); if (y > 1 && y < 30) land.push([isl.x + x, y, isl.z + z]); }
  for (let i = 0; i < land.length && !open; i++) for (let j = i + 1; j < land.length && !open; j++) {
    const [p, q] = [land[i], land[j]]; const d = Math.hypot(p[0] - q[0], p[2] - q[2]);
    if (d > COARSE_M + 10 && d < 390 && terrainLos(p[0], p[1] + 1.6, p[2], q[0], q[1] + 0.6, q[2]) && terrainLos(p[0], p[1] + 2.5, p[2], q[0], q[1] + 2.5, q[2])) open = [p, q];
  }
  check(!!hidden && !!open, `found test spots (hidden pair ${!!hidden}, open pair ${!!open})`);
  if (hidden) {
    g.debugPlace(A, hidden[0][0], hidden[0][2], 0); g.debugPlace(B, hidden[1][0], hidden[1][2], 0);
    check(!seesB(), `a player ${Math.hypot(hidden[0][0] - hidden[1][0], hidden[0][2] - hidden[1][2]).toFixed(0)} m away behind the terrain is not sent`);
    const p0 = hidden[0]; g.debugPlace(B, p0[0] + 30, p0[2], 0);
    check(seesB(), `within ${SEE_ALWAYS_M} m everyone is sent`);
  }
  if (open) {
    g.debugPlace(A, open[0][0], open[0][2], 0); g.debugPlace(B, open[1][0], open[1][2], 0);
    const pb = farB();
    check(!!pb && Math.abs(pb.x * 4 - Math.round(pb.x * 4)) < 1e-6 && Math.abs(pb.z * 4 - Math.round(pb.z * 4)) < 1e-6 && pb.vx === 0 && pb.vz === 0, `a visible player ${Math.hypot(open[0][0] - open[1][0], open[0][2] - open[1][2]).toFixed(0)} m out is sent coarse (0.25 m grid, no velocity)`);
  }
  // Out of range: never sent.
  const L = baseLayout(g.profileOf(A)!.home)!; const LB = baseLayout(g.profileOf(B)!.home)!;
  g.debugPlace(A, L.bench.x + 2, L.bench.z, 0); g.debugPlace(B, LB.bench.x + 2, LB.bench.z, 0);
  check(Math.hypot(L.cx - LB.cx, L.cz - LB.cz) > INTEREST_RADIUS && !seesB(), 'a player on another homestead (> 400 m) is not sent');
  a.client.close(); b.client.close();
}

finish('server-robustness');
process.exit(process.exitCode ?? 0);
