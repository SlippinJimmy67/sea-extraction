/**
 * Runs the real GameServer and the real client NetClient/Predictor against each other over a fake
 * transport with latency (in sim ticks) and checks how much reconciliation has to correct.
 */
import { GameServer, type Profile } from '../../server/src/game';
import { NetClient } from '../../client/src/net/netClient';
import type { Transport } from '../../client/src/net/transport';
import type { ClientMsg, DebugJoin, ServerMsg } from '../../shared/protocol';
import { BTN, SIM_DT } from '../../shared/sim/types';
import { check, finish } from './_util';

type Q<T> = { at: number; m: T }[];

function run(name: string, debug: DebugJoin, latencyTicks: number, jitter: number, seconds: number, drive: (i: number, c: NetClient) => { mx: number; mz: number; yaw: number; btn: number }) {
  const store = new Map<string, Profile>();
  const server = new GameServer({ store: { load: (id) => store.get(id) ?? null, save: (p) => store.set(p.id, p) }, allowDebug: true });
  let tick = 0;
  const c2s: Q<ClientMsg> = [], s2c: Q<ServerMsg> = [];
  const half = Math.round(latencyTicks / 2);
  let rng = 12345; const rand = () => ((rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let lastC = 0, lastS = 0; // TCP-like: jittered but in-order delivery
  const atC = () => (lastC = Math.max(lastC, tick + half + Math.round(rand() * jitter)));
  const atS = () => (lastS = Math.max(lastS, tick + half + Math.round(rand() * jitter)));
  const transport: Transport = {
    kind: 'local', label: 'test',
    send: (m) => c2s.push({ at: atC(), m: JSON.parse(JSON.stringify(m)) }),
    close: () => {}, onOpen: () => {}, onMessage: () => {}, onClose: () => {},
  };
  const handle = server.connect({ send: (m) => s2c.push({ at: atS(), m: JSON.parse(JSON.stringify(m)) }), close: () => {} });
  const client = new NetClient(transport, 'tester', 'test-token-0001', debug, () => tick * SIM_DT);
  transport.onOpen();
  let maxCorr = 0, sumCorr = 0, nCorr = 0, snaps = 0;
  const total = Math.round(seconds / SIM_DT);
  for (; tick < total; tick++) {
    while (c2s.length && c2s[0].at <= tick) handle.message(c2s.shift()!.m);
    const inp = drive(tick, client);
    client.pushCmd({ mx: inp.mx, mz: inp.mz, yaw: inp.yaw, pitch: 0, btn: inp.btn });
    client.flush();
    server.step();
    while (s2c.length && s2c[0].at <= tick) {
      const m = s2c.shift()!.m; transport.onMessage(m);
      if (m.t === 'snap' && tick > 60) { snaps++; const c = Math.max(client.predictor!.lastCorrection, client.predictor!.lastBoatCorrection); maxCorr = Math.max(maxCorr, c); sumCorr += c; nCorr++; }
    }
  }
  client.close();
  const me = client.predictor?.me;
  console.log(`  ${name}: ${snaps} snaps, replay depth ${client.predictor?.replayed}, mean corr ${(sumCorr / Math.max(1, nCorr) * 100).toFixed(3)} cm, max ${(maxCorr * 100).toFixed(3)} cm, final mode ${me?.mode}`);
  return { maxCorr, mean: sumCorr / Math.max(1, nCorr), me, client };
}

console.log('prediction-agreement');
for (const [lat, jit] of [[0, 0], [6, 0], [12, 4]]) {
  const r = run(`walk/jump on island, RTT ${Math.round(lat * SIM_DT * 1000)} ms, jitter ${Math.round(jit * SIM_DT * 1000)} ms`, {}, lat, jit, 20, (i) => ({
    mx: Math.sin(i * 0.02) > 0.5 ? 1 : 0, mz: 1, yaw: 2.2 + Math.sin(i * 0.005) * 2, btn: BTN.SPRINT | (i % 70 === 0 ? BTN.JUMP : 0),
  }));
  check(r.maxCorr < 1e-6, `walking: client prediction matches server exactly (max ${r.maxCorr.toExponential(1)} m)`);
}
for (const [lat, jit] of [[6, 0], [12, 4]]) {
  const r = run(`drive skiff, RTT ${Math.round(lat * SIM_DT * 1000)} ms, jitter ${Math.round(jit * SIM_DT * 1000)} ms`, { start: 'helm', boat: 'skiff' }, lat, jit, 30, (i) => ({ mx: Math.sin(i * 0.01), mz: 1, yaw: 0, btn: 0 }));
  check(r.me?.mode === 'seat' && r.mean < 0.05 && r.maxCorr < 0.5, `driving: mean correction ${(r.mean * 100).toFixed(2)} cm < 5 cm, max ${(r.maxCorr * 100).toFixed(1)} cm < 50 cm`);
}
{
  // Swim to the boat, press E (predicted boarding), drive off.
  const r = run('board from water + drive, RTT 100 ms', { start: 'water', boat: 'raft' }, 6, 2, 20, (i, c) => {
    const me = c.predictor?.me;
    if (!me || me.mode !== 'seat') return { mx: 0, mz: 0, yaw: 0, btn: i === 120 ? BTN.INTERACT : 0 };
    return { mx: 0.3, mz: 1, yaw: 0, btn: 0 };
  });
  check(r.me?.mode === 'seat' && r.me.seat === 0, `boarded the raft and took the helm via predicted E (mode ${r.me?.mode})`);
}
finish('prediction-agreement');
