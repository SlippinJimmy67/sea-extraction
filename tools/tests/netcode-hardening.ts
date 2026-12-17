/**
 * Netcode hardening: command-rate limiting (no speedhack by flooding), input sanitisation, server-issued identity,
 * heartbeat timeout, reconnect hold (60 s) and client auto-reconnect.
 */
import { Harness, openAll } from './_harness';
import { BTN, SIM_DT } from '../../shared/sim/types';
import { CREDIT_CAP, sanitizeCmd } from '../../server/src/game';
import { playerWorldPos } from '../../shared/sim/player';
import { check, finish } from './_util';

console.log('netcode-hardening');

// ---- 1. Flooding commands cannot run faster than real time ----
{
  const h = new Harness();
  const honest = h.client('honest');
  const cheat = h.client('cheat');
  openAll(); h.run(5);
  const pc = h.server.world.players.get(cheat.client.myId)!;
  const ph = h.server.world.players.get(honest.client.myId)!;
  // Same open stretch of sea for both (spawns differ per homestead).
  for (const [p, dx] of [[pc, 0], [ph, 40]] as const) { p.x = 600 + dx; p.z = -600; p.y = -1.2; p.vx = p.vy = p.vz = 0; p.mode = 'swim'; p.yaw = p.face = 0; }
  h.run(30);
  const start = playerWorldPos(pc, h.server.world.boats); const startH = playerWorldPos(ph, h.server.world.boats);
  let seq = 1_000;
  const T = 600;
  const ack0 = 0;
  h.run(T, () => {
    // The cheater sends 3 commands per tick (3x speed if the server applied them all).
    cheat.link.raw({ t: 'input', cmds: [1, 2, 3].map(() => ({ seq: ++seq, mx: 0, mz: 1, yaw: pc.yaw, pitch: 0, btn: BTN.SPRINT })) });
    honest.client.pushCmd({ mx: 0, mz: 1, yaw: ph.yaw, pitch: 0, btn: BTN.SPRINT }); honest.client.flush();
  });
  const applied = (seq - 1_000) - h.server.queueLength(cheat.client.myId);
  const appliedFromAck = seq - 1_000;
  void ack0; void appliedFromAck;
  const end = playerWorldPos(pc, h.server.world.boats); const endH = playerWorldPos(ph, h.server.world.boats);
  const dC = Math.hypot(end[0] - start[0], end[2] - start[2]), dH = Math.hypot(endH[0] - startH[0], endH[2] - startH[2]);
  // Commands consumed by the server = sent - still queued - dropped; check consumption rate via displacement + queue cap.
  check(h.server.queueLength(cheat.client.myId) <= 30, `flood queue stays capped (${h.server.queueLength(cheat.client.myId)} ≤ 30)`);
  check(dC <= dH * 1.1 + 0.5, `flooding cheater moved ${dC.toFixed(1)} m vs honest ${dH.toFixed(1)} m in ${(T * SIM_DT).toFixed(0)} s (≤ +10%)`);
  void applied;
}

// ---- 2. Budget: a burst after a stall catches up at most CREDIT_CAP commands ----
{
  const h = new Harness();
  const a = h.client('burst'); openAll(); h.run(5);
  const pid = a.client.myId;
  // Stall 60 ticks, then dump 120 commands at once.
  h.run(60);
  let seq = 5000;
  a.link.raw({ t: 'input', cmds: Array.from({ length: 64 }, () => ({ seq: ++seq, mx: 0, mz: 0, yaw: 0, pitch: 0, btn: 0 })) });
  a.link.raw({ t: 'input', cmds: Array.from({ length: 56 }, () => ({ seq: ++seq, mx: 0, mz: 0, yaw: 0, pitch: 0, btn: 0 })) });
  const a0 = h.server.appliedCount(pid);
  h.run(20);
  const consumed = h.server.appliedCount(pid) - a0;
  check(consumed <= 20 + CREDIT_CAP, `after a stall, 20 ticks consumed ${consumed} queued commands (≤ ${20 + CREDIT_CAP})`);
}

// ---- 3. Input sanitisation ----
{
  const bad = [
    { seq: 1, mx: Infinity, mz: NaN, yaw: 1e308, pitch: -Infinity, btn: 0xffffff },
    { seq: 2, mx: '5', mz: { a: 1 }, yaw: 'x', pitch: null, btn: -1, tick: Infinity, slot: 99, vt: NaN },
    { seq: 2.5 }, { seq: -4 }, null, 'cmd', { seq: 3, mx: 50, mz: -50, yaw: 7, pitch: 9, btn: 1 },
  ];
  const out = bad.map(sanitizeCmd);
  const ok = out.filter((c): c is NonNullable<typeof c> => !!c);
  check(out[2] === null && out[3] === null && out[4] === null && out[5] === null, 'non-integer / negative seq and non-objects rejected');
  check(ok.every((c) => [c.mx, c.mz, c.yaw, c.pitch].every(Number.isFinite) && Math.hypot(c.mx, c.mz) <= 1 + 1e-9 && Math.abs(c.yaw) <= Math.PI && Math.abs(c.pitch) <= 1.45 && c.btn >= 0 && c.btn <= 0xff),
    `numeric fields finite and clamped (${ok.length} accepted)`);
  check(ok[1].slot === 3 && ok[1].vt === undefined && ok[1].tick === undefined, 'bad optional fields dropped / clamped');

  const h = new Harness();
  const a = h.client('fuzz'); openAll(); h.run(5);
  const p = h.server.world.players.get(a.client.myId)!;
  let threw = false;
  try {
    let seq = 10;
    for (let i = 0; i < 300; i++) {
      a.link.raw({ t: 'input', cmds: [{ seq: ++seq, mx: Math.random() > 0.5 ? Infinity : -1e9, mz: NaN, yaw: Infinity, pitch: NaN, btn: 0xffff, tick: -1e12, slot: -7, vt: 1e30 }] });
      a.link.raw({ t: 'inv', op: { k: 'move', from: { c: 'bag', i: -3 }, to: { c: 'eq', i: 1e9 } } });
      a.link.raw({ t: 'inv', op: { k: 'move', from: { c: 'ext', i: NaN } } });
      a.link.raw({ t: 'inv', op: { k: 'drop', from: null } });
      a.link.raw({ t: 'inv', op: null });
      a.link.raw({ t: 'hello', v: 'x' });
      a.link.raw({ t: 'ping', c: { evil: 1 } });
      a.link.raw({ t: 'nope' });
      h.step();
    }
  } catch (e) { threw = true; console.log(e); }
  check(!threw, 'server survives 300 ticks of fuzzed inputs / inventory ops');
  check([p.x, p.y, p.z, p.vx, p.vy, p.vz, p.yaw, p.pitch].every(Number.isFinite), `player state stays finite (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})`);
}

// ---- 4. Server-issued identity + reconnect hold ----
{
  const h = new Harness();
  let issued = '';
  const a = h.client('ident'); openAll(); h.run(5);
  issued = (a.client as unknown as { token: string }).token;
  check(/^[0-9a-f]{32}$/.test(issued), `server issued a 128-bit token (${issued.slice(0, 8)}…)`);
  const pid = a.client.myId;
  const inv = h.server.clientInventory(pid)!;
  check(inv.eq[1]?.id === 'pipe_pistol', 'new player starts with the pipe pistol equipped');
  // Guessing / forging a token does not reach the profile.
  const forged = h.client('forger', {}, 0, 'deadbeef'.repeat(4)); openAll(); h.run(5);
  check(forged.client.myId !== pid && forged.client.connected, 'unknown token gets a fresh profile, not someone else’s');
  // Cable pull: the server notices the silence, holds the character.
  a.link.dead = true;
  h.run(60 * 11);
  check(h.server.isHeld(pid) && h.server.world.players.has(pid), 'silent session timed out; character held in the world');
  // The client noticed too and is reconnecting with the same token.
  for (let i = 0; i < 60 * 4; i++) { a.client.update(); h.step(); }
  check(a.client.status === 'connected' && a.client.myId === pid, `client auto-reconnected and resumed player #${pid} (status ${a.client.status})`);
  check(!h.server.isHeld(pid), 'hold cleared after resume');
  // Hold expiry: after 60 s the character (and its gear) leaves the world as a sack.
  const b = h.client('leaver'); openAll(); h.run(5);
  const bid = b.client.myId;
  b.link.dead = true; b.client.close();
  h.run(60 * 72);
  const sack = [...h.server.containers.values()].find((k) => k.kind === 'sack' && k.name === "leaver's gear");
  check(!h.server.world.players.has(bid), 'held player removed after the 60 s window');
  check(!!sack && sack.items.some((s) => s?.id === 'pipe_pistol'), 'abandoned gear (pipe pistol) dropped as a loot sack');
}
finish('netcode-hardening');
process.exit(process.exitCode ?? 0);
