/**
 * Headless bot client for multiplayer testing (uses the real NetClient + prediction over WebSocket).
 *   npx tsx tools/bot.ts ws://localhost:7804 [boat=runner] [near=home_0] [name=Bot] [seconds=120]
 * The server must run with SALTWAKE_DEBUG=1 for boat/near to be honoured. The bot circles in its boat.
 */
import { NetClient } from '../client/src/net/netClient';
import { WsTransport } from '../client/src/net/transport';
import type { BoatType } from '../shared/boats';
import { SIM_DT } from '../shared/sim/types';

const [url = 'ws://localhost:7777', ...rest] = process.argv.slice(2);
const kv = Object.fromEntries(rest.map((a) => a.split('=') as [string, string]));
const client = new NetClient(new WsTransport(url), kv.name ?? 'Bot', '',
  { debug: { start: 'helm', boat: (kv.boat ?? 'runner') as BoatType, near: kv.near ?? 'home_0' }, reconnect: () => new WsTransport(url) });
const seconds = Number(kv.seconds ?? 120);
const t0 = performance.now(); let acc = 0; let last = t0; let n = 0;
const timer = setInterval(() => {
  const now = performance.now(); acc += (now - last) / 1000; last = now;
  client.update();
  while (acc >= SIM_DT) {
    n++;
    client.pushCmd({ mx: 0.55 + 0.3 * Math.sin(n * 0.004), mz: 1, yaw: 0, pitch: 0, btn: 0 });
    acc -= SIM_DT;
  }
  client.flush();
  if (n % 300 === 0) {
    const me = client.predictor?.me; const b = me?.boat ? client.predictor?.world.boats.get(me.boat) : undefined;
    console.log(`[bot] ${client.status} mode=${me?.mode} boat=${b ? `${b.x.toFixed(0)},${b.z.toFixed(0)} v=${Math.hypot(b.vx, b.vz).toFixed(1)}` : '-'} corr=${client.predictor?.lastBoatCorrection.toFixed(3)}`);
  }
  if ((now - t0) / 1000 > seconds || client.status === 'rejected' || client.status === 'disconnected') {
    console.log(`[bot] exit: ${client.statusText}`); clearInterval(timer); client.close(); process.exit(0);
  }
}, 8);
