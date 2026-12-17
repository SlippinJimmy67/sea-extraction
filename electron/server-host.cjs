/**
 * OWNER: packaging. Launcher for the bundled game server inside a child process
 * (Electron binary with ELECTRON_RUN_AS_NODE=1). On Windows child.kill() is a hard
 * TerminateProcess, so the parent asks for a clean stop over IPC instead; we route that
 * to the server's own SIGTERM handler, which flushes player profiles before exiting.
 * Usage: fork(server-host.cjs, [absolute path to server.cjs])
 */
'use strict';
const entry = process.argv[2];
if (!entry) { console.error('server-host: missing server entry path'); process.exit(2); }

let stopping = false;
const stop = () => {
  if (stopping) return; stopping = true;
  if (process.listenerCount('SIGTERM') > 0) process.emit('SIGTERM', 'SIGTERM'); else process.exit(0);
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('message', (m) => { if (m && m.type === 'stop') stop(); });
process.on('disconnect', stop); // parent (the game) went away

require(entry);
