# Saltwake

**Every trip out is a bet.** Saltwake is a 3D multiplayer sea extraction shooter set on a scattered archipelago in open ocean. Start on a leaky driftwood raft with a pipe pistol, sail between islands, loot crates and pirate camps, fight other crews on decks, beaches and in caves, then get your haul back to your home dock. Only what you extract is yours; whatever you carry is at risk until then.

Guns, not cannons: boats are transport, cover and cargo. Fights are won with welded-pipe firearms.

---

## Download (Windows)

The Windows build is made automatically by GitHub Actions on every push to `main`.

- **Releases** (tagged versions; the repo is private, so you need access to it): open the repo's **Releases** page and download either
  - `Saltwake-Setup-<version>.exe`: installer (lets you pick a folder, adds Desktop and Start-menu shortcuts), or
  - `Saltwake-<version>-win-x64.zip`: portable; unzip anywhere and run `Saltwake.exe`.
- **Latest build from `main`**: open **Actions → Build Windows**, click the newest green run, and scroll to **Artifacts**. Download `Saltwake-Setup-windows` (installer) or `Saltwake-portable-windows` (zip). You need to be signed in to GitHub with access to the repo. Artifacts come zipped by GitHub, so unzip first.

The build is not code-signed, so Windows SmartScreen may show "Windows protected your PC". Click **More info → Run anyway**.

Requirements: Windows 10/11 64-bit and a GPU with WebGL2 (any card from the last ~8 years). Saltwake asks Windows for the high-performance GPU on laptops with two GPUs.

## Playing

From the main menu:

- **Play (solo)**: offline game. The whole server simulation runs inside the game, so you don't need a network.
- **Host**: starts a real game server on your PC (port **7777**) and joins it. Friends join you with **Join**. The server stops when you quit Saltwake. Hosted-world data (player profiles and stashes) is saved in `%APPDATA%\Saltwake\server-data`.
- **Join (by IP)**: type the host's address, e.g. `192.168.1.20:7777` on the same network, or `203.0.113.5:7777` over the internet. The port defaults to 7777.

### Hosting over the internet

For people outside your home network:

1. On your router, **forward TCP port 7777** to the hosting PC's local IP address.
2. When Windows Firewall asks the first time you host, allow Saltwake on **private and public** networks. If you missed the prompt, add an inbound rule for TCP 7777 or for `Saltwake.exe`.
3. Give friends your **public** IP (search "what is my IP"). They join with `your.public.ip:7777`.

Players on the same LAN can join with the host's local IP and need no port forwarding.

### Dedicated server

Run a server with no game window:

```
"C:\Program Files\Saltwake\Saltwake.exe" --server-only --port=7777
```

(Use your install folder, or the unzipped portable folder.) Saltwake.exe is a windowed app, so the command returns immediately and prints nothing; logs go to `%APPDATA%\Saltwake\dedicated-server.log`. Stop it by ending the `Saltwake` processes in Task Manager (the server saves profiles as it shuts down). A desktop shortcut with `--server-only` added to its Target works too. On any machine with Node 22 you can also run the bundled server from source (see below): `PORT=7777 node dist-server/server.cjs`.

### Controls

| Key | Action |
|---|---|
| W A S D | Move. At the helm: throttle (W/S) and steer (A/D) |
| Mouse | Look |
| Shift | Sprint |
| Space | Jump |
| C / Left Ctrl | Crouch (toggle) |
| Right mouse | Aim |
| Left mouse | Fire |
| R | Reload |
| 1-4 / mouse wheel | Hotbar slot |
| E | Use / interact (loot, board boat, take the helm, extract at your dock) |
| Tab | Inventory |
| F1 | Help / key hints |
| Esc | Release mouse / pause menu |
| F11 or Alt+Enter | Toggle fullscreen |

The window remembers its size, position and fullscreen state.

## Running from source

Requirements: Node 22 and npm.

```bash
npm ci
npm run dev            # Vite client on http://localhost:5173 + game server on :7777
```

In the browser, **Play** runs solo. **Join** with `localhost:7777` uses the dev server.

Useful scripts:

| Script | What it does |
|---|---|
| `npm run dev` | client (Vite, hot reload) + server (tsx watch) |
| `npm run build` | production client into `dist-client/`, server bundle into `dist-server/server.cjs` (esbuild) |
| `npm run electron` | build, then open the desktop app from source |
| `npm run dist:win` | build the Windows installer and portable zip into `release/` (on Windows, or the CI runner) |
| `npm run pack:dir` | build an unpacked app for the current OS into `release/` (quick packaging check) |
| `npm run typecheck` | TypeScript check |
| `npx tsx tools/tests/run-all.ts` | headless simulation / netcode tests |
| `npm run icons` | regenerate `build/icon.png` / `icon.ico` from the inline SVG (needs `sharp`, not a project dependency) |

Server environment variables: `PORT` (default 7777), `SALTWAKE_DATA_DIR` (default `./server/data`), `SALTWAKE_DEBUG=1`.

### Layout

- `client/`: Three.js + TypeScript game client (Vite)
- `server/`: authoritative Node + `ws` game server (20 Hz)
- `shared/`: deterministic code shared by both (waves, world, simulation, protocol)
- `electron/`: desktop shell. It loads the built client through an `app://` protocol and spawns the bundled server for Host / `--server-only`.
- `.github/workflows/build.yml`: Windows build. It runs typecheck and tests, then electron-builder (NSIS installer + zip). It uploads artifacts and, on `v*` tags, publishes a GitHub Release.
- `docs/`: design doc (`GDD.md`) and architecture (`ARCHITECTURE.md`)

### Making a release

```bash
git tag v0.2.0
git push origin v0.2.0
```

The workflow sets the app version from the tag and attaches the installer and zip to a new GitHub Release.

## Credits

All third-party assets are CC0. The full list of sources is in [CREDITS.md](CREDITS.md). Built with [Three.js](https://threejs.org), [postprocessing](https://github.com/pmndrs/postprocessing), [ws](https://github.com/websockets/ws), [Vite](https://vitejs.dev), [Electron](https://www.electronjs.org) and [electron-builder](https://www.electron.build).
