/**
 * OWNER: packaging. Saltwake desktop shell.
 *  - Loads the Vite build (dist-client/) through a privileged `app://saltwake/` protocol so
 *    relative asset paths, module workers and fetch() of .glb/.jpg all behave like a web origin.
 *  - Hosts the bundled game server (dist-server/server.cjs) as a child process running on
 *    Electron's own Node (ELECTRON_RUN_AS_NODE), for the menu's "Host" button.
 *  - `--server-only [--port=7777]` runs a dedicated server with no window.
 */
'use strict';
const { app, BrowserWindow, Menu, ipcMain, protocol, net, shell, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { fork } = require('node:child_process');
const net_ = require('node:net');
const { pathToFileURL } = require('node:url');

const DEFAULT_PORT = 7777;
const SCHEME = 'app';
const HOST = 'saltwake';
const ROOT = path.join(__dirname, '..');
const CLIENT_DIR = path.join(ROOT, 'dist-client');
// The server bundle and its launcher are asarUnpack'ed: a child Node process gets real files.
const unpacked = (p) => p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
const SERVER_ENTRY = unpacked(path.join(ROOT, 'dist-server', 'server.cjs'));
const SERVER_HOST = unpacked(path.join(__dirname, 'server-host.cjs'));

const argv = process.argv.slice(1);
const flag = (name) => argv.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));
const flagValue = (name) => { const a = argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : undefined; };
const SERVER_ONLY = flag('server-only');

// Profiles, window state, logs and hosted-server data live in %APPDATA%\Saltwake (not the npm package name).
app.setName('Saltwake');
app.setPath('userData', path.join(app.getPath('appData'), 'Saltwake'));

// ---------- GPU: prefer the discrete GPU, don't let the blocklist force software WebGL ----------
// perf6 (verified): `force_high_performance_gpu` is Chromium's own switch name (underscores) for picking the discrete GPU
// on dual-GPU laptops (the WebGL context also asks for powerPreference 'high-performance'). A per-app choice in
// Windows Settings → Display → Graphics still overrides both.
app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
// perf6: never throttle the game: covered / minimised windows keep full-rate timers (the hosted server, the offline sim
// and network keep-alives tick on them) and rendering resumes without a ramp-up. backgroundThrottling: false (below)
// covers the page; these cover the occlusion tracker and the renderer process priority.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

if (!SERVER_ONLY) {
  protocol.registerSchemesAsPrivileged([{
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
  }]);
}

// ---------- logging (a packaged Windows GUI app has no console) ----------
let logStream = null;
function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(' ')}`;
  try { process.stdout.write(line + '\n'); } catch { /* no console */ }
  try {
    if (!logStream) logStream = fs.createWriteStream(path.join(app.getPath('userData'), SERVER_ONLY ? 'dedicated-server.log' : 'saltwake.log'), { flags: 'a' });
    logStream.write(line + '\n');
  } catch { /* ignore */ }
}

// ---------- game server child process ----------
/** @type {{ child: import('node:child_process').ChildProcess, port: number, ready: Promise<{port:number}> } | null} */
let server = null;

function startServer(port) {
  if (server) return server.ready;
  const dataDir = path.join(app.getPath('userData'), 'server-data');
  fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(SERVER_ENTRY)) return Promise.reject(new Error(`Server bundle missing: ${SERVER_ENTRY}`));
  const child = fork(SERVER_HOST, [SERVER_ENTRY], {
    execPath: process.execPath,
    cwd: dataDir,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: String(port), SALTWAKE_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });
  const entry = { child, port, ready: /** @type {Promise<{port:number}>} */ (Promise.resolve({ port })) };
  entry.ready = new Promise((resolve, reject) => {
    let settled = false; let tail = ''; let probing = false;
    // The server logs "listening" right after creating its socket; confirm the port really
    // accepts connections (and the child didn't die on EADDRINUSE) before telling the client.
    const probe = (tries = 0) => {
      if (settled || child.exitCode !== null) return;
      const sock = net_.connect({ host: '127.0.0.1', port }, () => {
        sock.destroy();
        setTimeout(() => { if (child.exitCode === null) done(null); }, 150);
      });
      sock.on('error', () => { sock.destroy(); if (tries < 40) setTimeout(() => probe(tries + 1), 100); else done(new Error(`Server not reachable on port ${port}`)); });
    };
    const done = (err) => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (err) { reject(err); } else resolve({ port });
    };
    // World baking takes a few seconds before the socket opens.
    const timer = setTimeout(() => done(new Error('Server did not start within 90 s')), 90_000);
    const onData = (buf) => {
      const s = buf.toString();
      for (const l of s.split(/\r?\n/)) if (l.trim()) log('[server]', l);
      tail = (tail + s).slice(-2000);
      if (!probing && /listening on/.test(tail)) { probing = true; probe(); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (b) => { onData(b); });
    child.on('exit', (code, sig) => {
      log(`[server] exited code=${code} signal=${sig}`);
      if (server && server.child === child) server = null;
      const reason = /EADDRINUSE/.test(tail) ? `Port ${port} is already in use (another server running?)` : `Server exited (code ${code})`;
      done(new Error(reason));
      if (SERVER_ONLY) app.exit(code ?? 0);
    });
  });
  server = entry;
  log(`[server] starting on port ${port}, data dir ${dataDir}`);
  return entry.ready;
}

/** Ask the server to save + exit (it flushes profiles on SIGTERM); hard-kill after a grace period. */
function stopServer() {
  const s = server; server = null;
  if (!s || s.child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const kill = setTimeout(() => { try { s.child.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, 4000);
    s.child.once('exit', () => { clearTimeout(kill); resolve(); });
    try { s.child.send({ type: 'stop' }); } catch { try { s.child.kill(); } catch { /* gone */ } }
  });
}

let quitting = false;
app.on('before-quit', (e) => {
  if (quitting || !server) return;
  e.preventDefault(); quitting = true;
  stopServer().finally(() => app.quit());
});
process.on('exit', () => { if (server) try { server.child.kill('SIGKILL'); } catch { /* gone */ } });

// ---------- dedicated server mode ----------
if (SERVER_ONLY) {
  const port = Number(flagValue('port')) || Number(process.env.PORT) || DEFAULT_PORT;
  app.whenReady().then(() => {
    log(`Saltwake ${app.getVersion()} dedicated server, logs: ${path.join(app.getPath('userData'), 'dedicated-server.log')}`);
    startServer(port).then(() => log(`Dedicated server ready on port ${port}. Ctrl+C or close this process to stop.`))
      .catch((e) => { log(String(e && e.message || e)); app.exit(1); });
  });
  const stop = () => { stopServer().finally(() => app.exit(0)); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  app.on('window-all-closed', () => { /* no windows in this mode; keep running */ });
} else {
  runClient();
}

// ---------- desktop client ----------
function runClient() {
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }

  /** @type {BrowserWindow | null} */
  let win = null;
  const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');
  const loadState = () => {
    try {
      const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
      if (typeof s.width === 'number' && typeof s.height === 'number') return s;
    } catch { /* first run */ }
    return { width: 1600, height: 900, maximized: false, fullscreen: false };
  };
  const saveState = () => {
    if (!win || win.isDestroyed()) return;
    const b = win.getNormalBounds();
    const s = { ...b, maximized: win.isMaximized(), fullscreen: win.isFullScreen() };
    try { fs.writeFileSync(stateFile(), JSON.stringify(s)); } catch { /* ignore */ }
  };
  /** Keep a remembered window on a display that still exists. */
  const visible = (s) => {
    if (typeof s.x !== 'number' || typeof s.y !== 'number') return false;
    return screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return s.x + 80 > a.x && s.y + 40 > a.y && s.x < a.x + a.width - 80 && s.y < a.y + a.height - 40;
    });
  };

  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

  ipcMain.handle('saltwake:hostServer', async (_e, port) => {
    const p = Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PORT;
    if (server && server.port !== p) await stopServer();
    return startServer(p);
  });
  ipcMain.handle('saltwake:stopServer', async () => { await stopServer(); });
  ipcMain.on('saltwake:quit', () => app.quit());
  ipcMain.on('saltwake:info', (e) => { e.returnValue = { version: app.getVersion(), platform: process.platform }; });
  // perf6: local playtest logs + bench reports in userData/playtest (never sent anywhere)
  const playtestDir = () => { const d = path.join(app.getPath('userData'), 'playtest'); fs.mkdirSync(d, { recursive: true }); return d; };
  const safeName = (n) => { const b = path.basename(String(n || '')); if (!/^[\w.-]{1,80}$/.test(b) || !/\.(jsonl|json)$/.test(b)) throw new Error('bad file name'); return b; };
  const capText = (t) => String(t || '').slice(0, 4 * 1024 * 1024);
  ipcMain.handle('saltwake:playtestAppend', async (_e, name, text) => { await fs.promises.appendFile(path.join(playtestDir(), safeName(name)), capText(text)); });
  ipcMain.handle('saltwake:playtestWrite', async (_e, name, text) => { const f = path.join(playtestDir(), safeName(name)); await fs.promises.writeFile(f, capText(text)); return f; });
  ipcMain.handle('saltwake:playtestOpen', async () => { const d = playtestDir(); await shell.openPath(d); return d; });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);

    protocol.handle(SCHEME, (req) => {
      const url = new URL(req.url);
      if (url.host !== HOST) return new Response('not found', { status: 404 });
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/' || rel === '') rel = '/index.html';
      const file = path.normalize(path.join(CLIENT_DIR, rel));
      if (!file.startsWith(CLIENT_DIR + path.sep)) return new Response('forbidden', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });

    const st = loadState();
    win = new BrowserWindow({
      width: st.width, height: st.height,
      ...(visible(st) ? { x: st.x, y: st.y } : {}),
      minWidth: 960, minHeight: 540,
      show: false,
      backgroundColor: '#0a2a30',
      title: 'Saltwake',
      icon: path.join(ROOT, 'build', 'icon.png'),
      autoHideMenuBar: true,
      fullscreen: !!st.fullscreen,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    if (st.maximized && !st.fullscreen) win.maximize();
    win.once('ready-to-show', () => win && win.show());

    win.webContents.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F11' || (input.key === 'Enter' && input.alt)) {
        e.preventDefault(); win.setFullScreen(!win.isFullScreen());
      } else if (input.key === 'F12' && input.control && input.shift) {
        win.webContents.toggleDevTools();
      }
    });
    // Never navigate the game window away; open real links in the user's browser.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(`${SCHEME}://${HOST}/`)) e.preventDefault(); });

    let saveTimer = null;
    const queueSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveState, 400); };
    for (const ev of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(ev, queueSave);
    win.on('close', saveState);
    win.on('closed', () => { win = null; });

    const devUrl = process.env.SALTWAKE_DEV_URL;
    win.loadURL(devUrl || `${SCHEME}://${HOST}/index.html`);
  });

  app.on('window-all-closed', () => app.quit());
}
