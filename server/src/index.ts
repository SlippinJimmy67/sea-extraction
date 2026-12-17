/**
 * OWNER: gameplay worker. Dedicated server entry: `PORT=7777 tsx server/src/index.ts`.
 * Env: PORT (default 7777), SALTWAKE_DATA_DIR (default ./server/data), SALTWAKE_DEBUG=1 (allow debug joins).
 */
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { GameServer, debugAllowed } from './game'; // econ5: debugAllowed
import { FileStore } from './persist';
import { decodeClient, encode, DEFAULT_SERVER_PORT } from '../../shared/protocol';
import { getShoalGrid } from '../../shared/waves';
import { warmHeightCache } from '../../shared/world';
import { getColliders } from '../../shared/scatter';

/** Bake the shared world caches up front (shoal grid, 1 m height blocks, scatter colliders) so ticks never hitch. */
function warmWorld(): void {
  const t0 = performance.now(); getShoalGrid();
  const t1 = performance.now(); warmHeightCache();
  const t2 = performance.now(); const n = getColliders().length;
  const t3 = performance.now();
  console.log(`[saltwake] world baked in ${((t3 - t0) / 1000).toFixed(1)} s (shoal ${(t1 - t0).toFixed(0)} ms, heights ${(t2 - t1).toFixed(0)} ms, scatter ${(t3 - t2).toFixed(0)} ms, ${n} colliders)`);
}

export function startServer(opts: { port: number; dataDir: string; debug?: boolean }) {
  warmWorld();
  const store = new FileStore(opts.dataDir);
  if (opts.debug) console.warn('[saltwake] DEBUG JOINS ENABLED (SALTWAKE_DEBUG=1): clients can request free kits and staged profiles'); // econ5
  const game = new GameServer({ store, allowDebug: opts.debug, log: (s) => console.log(`[game] ${s}`), pirates: process.env.SALTWAKE_BOTS !== '0' }); // [bots] SALTWAKE_BOTS=0 disables pirates
  if (game.pirates) console.log(`[saltwake] pirate nav baked in ${(game.pirates.prewarmNav() / 1000).toFixed(1)} s`); // [bots]
  const wss = new WebSocketServer({ port: opts.port, maxPayload: 64 * 1024 });
  wss.on('connection', (ws: WebSocket, req) => {
    ws.binaryType = 'nodebuffer';
    const handle = game.connect({
      send: (m) => { if (ws.readyState === ws.OPEN) ws.send(encode(m)); },
      close: () => ws.close(),
    });
    ws.on('message', (data) => {
      const m = decodeClient(data.toString());
      if (m) { try { handle.message(m); } catch (e) { console.error('[net] handler error', e); } }
    });
    ws.on('close', () => handle.close());
    ws.on('error', () => handle.close());
    console.log(`[net] connection from ${req.socket.remoteAddress}`);
  });
  game.start();
  console.log(`[saltwake] server listening on :${opts.port} (data: ${opts.dataDir})`);
  const shutdown = () => { game.stop(); store.close(); wss.close(); process.exit(0); };
  process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
  return { game, wss, store };
}

startServer({
  port: Number(process.env.PORT) || DEFAULT_SERVER_PORT,
  dataDir: process.env.SALTWAKE_DATA_DIR ?? path.resolve('server/data'),
  debug: debugAllowed(process.env),
});
