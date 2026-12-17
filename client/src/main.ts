/**
 * OWNER: gameplay worker. Entry point: boots renderer, environment, world visuals, then menu or game.
 *
 * URL params (tooling):
 *   (none)                 main menu
 *   ?offline=1             start a solo game immediately (server sim runs in-browser)
 *   ?server=ws://host:port connect to a dedicated server immediately
 *   ?autotest=walk|wade|crouch|aim|boat|board|deck|swim|shoot|loot|extract|inventory [&boat=raft|skiff|trawler|runner|tug]
 *   ?fps=1                 show the FPS / ping readout
 *                          offline game driven by a scripted input; sets window.__ready when done
 *   ?debugcam=1            free orbit camera while the game runs (offline unless ?server)
 *   ?cx&cy&cz&tx&ty&tz     camera pose. Alone (no game params) = environment-only view, as before.
 *   ?lag=120               simulated round-trip latency (ms) for the offline loopback
 *   ?token=slot2           use a separate stored identity slot (several local clients on one server)
 *   ?near=home_0           (debug servers) spawn your boat near another island, e.g. to meet a tools/bot.ts boat
 *   ?lab=avatar[&view=side|back|front|three|close][&only=0,3]  character pose lab (client/src/game/avatarLab.ts)
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createEnvironment } from './render/environment';
import { createWorldVisuals } from './render/worldVisuals';
import { menuCamera } from './render/menuShot';
import { Game } from './game/game';
import { KeyboardMouseInput, ScriptedInput, type InputSource } from './game/input';
import { autotestPlan } from './game/autotest';
import { AvatarLab } from './game/avatarLab';
import { LoopbackTransport, WsTransport, type Transport } from './net/transport';
import { getOfflineServer, stopOfflineServer } from './net/offline';
import { Hud } from './ui/hud';
import { Menu, desktopBridge, loadSettings } from './ui/menu';
import { onSettingsChanged, type Settings } from './ui/settings';
import { LoadingScreen } from './ui/loading';
import { preload } from './assets/loader';
import { CRITICAL_ASSETS } from './game/assetsCritical';
import { audio } from './audio/audio';
import { PerfHost, BENCH } from './render/perfHost'; // perf6
let reverbZone: 'open' | 'interior' | 'cave' = 'open';
import { BOAT_TYPES, type BoatType } from '@shared/boats';
import type { DebugJoin } from '@shared/protocol';
import { DEFAULT_SERVER_PORT } from '@shared/protocol';

declare global { interface Window { __ready?: boolean; __game?: Game | null; } }

const canvas = document.getElementById('game') as HTMLCanvasElement;
const uiRoot = document.getElementById('ui') as HTMLDivElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
// cave4: ?worldStats also logs whole-frame draw calls / triangles (renderer.info summed over the post passes)
const frameStats = new URLSearchParams(location.search).has('worldStats'); let frameStatT = 0;
if (frameStats) renderer.info.autoReset = false;
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 6000);
const params = new URLSearchParams(location.search);
const num = (k: string, d: number) => { const v = params.get(k); return v !== null && v !== '' && Number.isFinite(+v) ? +v : d; };
const lab = params.get('lab');
const hasCamPose = !!lab || ['cx', 'cy', 'cz', 'tx', 'ty', 'tz'].some((k) => params.has(k));
camera.position.set(num('cx', 260), num('cy', 70), num('cz', 260));

const env = createEnvironment(renderer, scene);
const world = createWorldVisuals(scene, renderer);
env.holdRender(world.ready); // no half-built frames while the world streams in (loading screen covers the canvas)

// perf6: GPU detection + Auto quality, dynamic resolution, frame cap, culling, ?perf=1 / F3 overlay, ?bench=1
const perfHost = new PerfHost({ renderer, scene, env, world, camera, game: () => game });
const settings = loadSettings();
const hud = new Hud(uiRoot);
// polish5: settings apply live (audio buses, quality preset, resolution scale, camera, FPS readout).
function applySettings(s: Settings): void {
  audio.setVolumes({ master: s.volume, music: s.music, sfx: s.sfx, voice: s.voice });
  perfHost.applyGraphics(s); // perf6: quality (Auto / preset), AA, pixel ratio (preset cap × scale × dynamic)
  hud.setShowFps(s.showFps || params.get('fps') === '1');
  if (game) game.rig.settings = { sensitivity: s.sensitivity, fov: s.fov, invertY: s.invertY };
}
onSettingsChanged(applySettings);
// UI sounds for every menu / pause button.
uiRoot.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('button')) audio.ui('click'); });
uiRoot.addEventListener('pointerover', (e) => { const b = (e.target as HTMLElement).closest('button'); if (b && !b.contains(e.relatedTarget as Node)) audio.ui('hover'); });
let game: Game | null = null;
let input: InputSource | null = null;
let controls: OrbitControls | null = null;
let menuCam = true;

const autotest = params.get('autotest');
const boatParam = params.get('boat') as BoatType | null;
const debugCam = params.get('debugcam') === '1' || BENCH; // perf6: ?bench=1 drives a detached camera
const offline = params.get('offline') === '1';
const serverUrl = params.get('server');

/**
 * Identity: the server issues a secret token on first join; we keep it per server address (and per ?token= slot, so
 * several local clients can share one browser profile).
 */
function tokenKey(server: string): string { return `saltwake.id.${params.get('token') ?? 'main'}.${server}`; }
function loadToken(server: string): string { try { return localStorage.getItem(tokenKey(server)) ?? ''; } catch { return ''; } }
function saveToken(server: string, t: string): void { try { localStorage.setItem(tokenKey(server), t); } catch { /* private mode */ } }

function wsUrl(address: string): string {
  const a = address.trim();
  if (/^wss?:\/\//.test(a)) return a;
  return `ws://${a.includes(':') ? a : `${a}:${DEFAULT_SERVER_PORT}`}`;
}

function wsTransport(url: string): WsTransport { return new WsTransport(url); }

function setupOrbit(): void {
  controls = new OrbitControls(camera, canvas);
  controls.target.set(num('tx', 0), num('ty', 10), num('tz', 0));
}

const menu = new Menu(uiRoot, {
  play: () => startGame(new LoopbackTransport(getOfflineServer(), num('lag', 0))),
  host: async () => {
    try { const r = await desktopBridge()!.hostServer!(DEFAULT_SERVER_PORT); startGame(wsTransport(`ws://localhost:${r.port}`)); }
    catch (e) { menu.setError(`Could not host: ${String(e)}`); }
  },
  join: (addr) => { if (!addr) return menu.setError('Enter an address, e.g. 192.168.1.20:7777'); startGame(wsTransport(wsUrl(addr))); },
  quit: () => { const b = desktopBridge(); if (b?.quit) b.quit(); else { window.close(); menu.setError('Close this tab to quit.'); } },
});
applySettings(settings);
menu.onResume = () => { menu.showPause(false); (input as KeyboardMouseInput | null)?.requestLock?.(); };
menu.onLeave = () => leaveGame();
menu.settings.onReplayTutorial = () => game?.tutorial.restart(); // polish5

function startGame(transport: Transport, debug?: DebugJoin, scripted?: ScriptedInput): void {
  leaveGame(false);
  menu.show(false); menu.setError('');
  menuCam = false;
  if (scripted) input = scripted;
  else {
    const kmi = new KeyboardMouseInput(canvas);
    kmi.allowUnlocked = debugCam;
    kmi.onLockChange = (locked) => { if (game && !menu.visible && !game.uiOpen) { if (!locked) menu.showPause(true); else if (!menu.sheetOpen) menu.showPause(false); } };
    input = kmi;
  }
  const server = transport.kind === 'ws' ? transport.label : 'local';
  game = new Game({
    scene, camera, env, transport, name: settings.name, token: autotest ? '' : loadToken(server), debug, input, hud, debugCam,
    onReady: () => { if (!scripted) markReady(); if (BENCH) void world.ready.then(() => setTimeout(() => perfHost.startBench(), 1000)); }, // perf6
    reconnect: transport.kind === 'ws' ? () => new WsTransport(transport.label) : undefined,
    onToken: autotest ? undefined : (t) => saveToken(server, t),
  });
  game.rig.settings = { sensitivity: settings.sensitivity, fov: settings.fov, invertY: settings.invertY };
  hud.show(true);
  audio.setMusic(scripted ? 'off' : 'game'); // polish5
  window.__game = game;
  if (input instanceof KeyboardMouseInput && !debugCam) input.requestLock();
}

function leaveGame(showMenu = true): void {
  if (game) { game.dispose(); game = null; window.__game = null; }
  input?.dispose(); input = null;
  hud.show(false); hud.setBanner(null);
  if (showMenu) { menu.show(true); menuCam = true; audio.setMusic('menu'); } // polish5
}

canvas.addEventListener('click', () => {
  if (game && !game.uiOpen && input instanceof KeyboardMouseInput && !input.locked && !debugCam) { menu.showPause(false); input.requestLock(); }
});

// ---- Boot mode ----
const gameParams = !!(autotest || offline || serverUrl || debugCam);
const envOnly = hasCamPose && !gameParams;
/** Loading screen until the world is built and the critical assets are in the cache (skipped for env-only views). */
async function boot(): Promise<void> {
  if (envOnly) return;
  const ls = new LoadingScreen(uiRoot);
  const ui = new URLSearchParams(location.search).get('shot') === 'loading';
  // perf6: weighted parts (world build dominates), world progress from this machine's last boot time, shader warm-up
  ls.set('world', 0, 'Charting the islands', 6); ls.set('assets', 0, undefined, 2); ls.set('shaders', 0, undefined, 2);
  let worldDone = false; const tB = performance.now(); const expect = perfHost.expectedWorldMs();
  const tick = setInterval(() => { if (!worldDone) ls.set('world', Math.min(0.95, (performance.now() - tB) / expect)); }, 100);
  const assets = preload(CRITICAL_ASSETS, (d, n) => ls.set('assets', d / n, worldDone ? 'Mustering the crew' : undefined));
  await world.ready; worldDone = true; ls.set('world', 1, 'Mustering the crew'); const tW = performance.now();
  await assets; clearInterval(tick); const tA = performance.now();
  ls.set('assets', 1, 'Readying the guns');
  await perfHost.prepare((f) => ls.set('shaders', f)); // far LODs + shader warm-up (water, cave, gunfire)
  perfHost.bootDone({ worldMs: tW - tB, assetsMs: tA - tB, shadersMs: performance.now() - tA });
  ls.set('shaders', 1, 'Casting off');
  if (ui) return; // ?shot=loading: keep the screen up for screenshots
  ls.hide();
}

function enterMode(): void {
  if (envOnly) {
    // Environment-only view for screenshots (other workers rely on this).
    if (lab === 'avatar') { avatarLab = new AvatarLab(scene, camera, params); (window as unknown as { __lab: AvatarLab }).__lab = avatarLab; menuCam = false; }
    else { setupOrbit(); menuCam = false; }
  } else if (autotest) {
    const plan = autotestPlan(autotest, boatParam && BOAT_TYPES.includes(boatParam) ? boatParam : null, () => game);
    if (!plan) { console.error(`unknown autotest ${autotest}`); }
    else {
      const script = new ScriptedInput(plan.steps, () => markReady());
      const near = params.get('near');
      if (near) plan.debug.near = near;
      startGame(serverUrl ? new WsTransport(serverUrl) : new LoopbackTransport(getOfflineServer(), num('lag', 0)), plan.debug, script);
    }
  } else if (gameParams) {
    const debug: DebugJoin = BENCH ? { boat: 'skiff', start: 'sea', patrol: 90 } : { // perf6: bench scene
      boat: boatParam && BOAT_TYPES.includes(boatParam) ? boatParam : undefined,
      start: (params.get('start') as DebugJoin['start']) ?? undefined,
      near: params.get('near') ?? undefined,
    };
    startGame(serverUrl ? new WsTransport(serverUrl) : new LoopbackTransport(getOfflineServer(), num('lag', 0)), debug);
    if (debugCam && !BENCH) { setupOrbit(); if (!hasCamPose) controls!.target.set(0, 10, 0); }
  } else {
    menu.show(true); audio.setMusic('menu'); // polish5
  }
  booted = true;
}
let booted = false;
let avatarLab: AvatarLab | null = null;
/** Screenshot handshake: `__ready` only once the world (terrain, vegetation, POI buildings) is in the scene. */
function markReady(): void {
  world.ready.then(() => requestAnimationFrame(() => requestAnimationFrame(() => { window.__ready = true; })), () => { window.__ready = true; });
}
const booting = boot(); // perf6: keep holding frames until the loading screen is done (assets, LODs, shader warm-up)
env.holdRender(Promise.all([world.ready, booting])); // (frames behind the loading screen only slowed the boot down)
booting.then(enterMode, (e) => { console.error('[boot] failed', e); enterMode(); });

// ---- Frame loop ----
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); env.resize(innerWidth, innerHeight); });
const timer = new THREE.Timer();
let elapsed = 0;
let firstFrame = true;
renderer.setAnimationLoop((now) => {
  if (perfHost.skipFrame(now)) return; // perf6: frame cap
  perfHost.frameStart(now); // perf6
  timer.update(now); const dt = Math.min(timer.getDelta(), 0.1); elapsed += dt;
  if (game) {
    game.update(dt);
    if (game.net.status === 'rejected' || game.net.status === 'disconnected') {
      if (game.uiOpen) game.gameplay.inv.close();
      const why = game.net.statusText;
      if (game.net.transport.kind === 'ws') { leaveGame(); menu.setError(why); }
    }
  }
  if (menuCam && !game) {
    // Composed hero shot behind the menu (environment art owns the framing: render/menuShot.ts).
    menuCamera(camera, elapsed);
  }
  controls?.update();
  avatarLab?.update(dt);
  perfHost.beforeEnv(dt); // perf6
  const t = game ? game.waveTime : elapsed;
  env.update(dt, t, camera); world.update(dt, camera); env.setCave(world.caveFactor); // cave4
  if (game) game.caveLight = world.caveFactor; // play7: cave fill on other characters (next frame)
  { const cf = world.caveFactor; const z = cf > 0.6 ? 'cave' : cf > 0.25 ? 'interior' : 'open'; if (z !== reverbZone) { reverbZone = z; audio.setReverbZone(z); } }
  if (frameStats) renderer.info.reset(); // cave4: whole-frame counts (all post passes)
  env.render(camera);
  if (frameStats && performance.now() - frameStatT > 1500) { // cave4
    frameStatT = performance.now(); const r = renderer.info.render;
    console.info('[frame stats]', JSON.stringify({ calls: r.calls, tris: r.triangles, cave: world.caveStats(), caveK: +world.caveFactor.toFixed(2), cam: camera.position.toArray().map((v) => +v.toFixed(1)) }));
  }
  audio.update(dt, camera, game);
  perfHost.frameEnd(dt); // perf6
  if (firstFrame && booted) {
    firstFrame = false;
    if (!game && !autotest) markReady(); // menu / environment-only views / loading screen shot
  }
});

addEventListener('beforeunload', () => { leaveGame(false); stopOfflineServer(); });
