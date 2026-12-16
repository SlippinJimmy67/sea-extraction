/**
 * OWNER: gameplay worker. Dedicated server entry: `PORT=7777 tsx server/src/index.ts`.
 * Env: PORT (default 7777), SALTWAKE_DATA_DIR (default ./server/data), SALTWAKE_DEBUG=1 (allow debug joins).
 */
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { GameServer } from './game';
import { FileStore } from './persist';
import { decodeClient, encode, DEFAULT_SERVER_PORT } from '../../shared/protocol';

export function startServer(opts: { port: number; dataDir: string; debug?: boolean }) {
  const store = new FileStore(opts.dataDir);
  const game = new GameServer({ store, allowDebug: opts.debug, log: (s) => console.log(`[game] ${s}`) });
  const wss = new WebSocketServer({ port: opts.port, maxPayload: 64 * 1024 });
  wss.on('connection', (ws: WebSocket, req) => {
    ws.binaryType = 'nodebuffer';
    const handle = game.connect({
      send: (m) => { if (ws.readyState === ws.OPEN) ws.send(encode(m)); },
      close: () => ws.close(),
    });
    ws.on('message', (data) => {
      const m = decodeClient(data.toString());
      if (m) handle.message(m);
    });
    ws.on('close', () => handle.close());
    ws.on('error', () => handle.close());
    console.log(`[net] connection from ${req.socket.remoteAddress}`);
  });
  game.start();
  console.log(`[saltwake] server listening on :${opts.port} (data: ${opts.dataDir})`);
  const shutdown = () => { game.stop(); store.flushSync(); wss.close(); process.exit(0); };
  process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
  return { game, wss, store };
}

startServer({
  port: Number(process.env.PORT) || DEFAULT_SERVER_PORT,
  dataDir: process.env.SALTWAKE_DATA_DIR ?? path.resolve('server/data'),
  debug: process.env.SALTWAKE_DEBUG === '1',
});
