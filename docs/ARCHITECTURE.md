# Architecture & worker contract

Read `docs/GDD.md` first. This file defines module ownership so several workers can build in parallel without stepping on each other.

## Stack
- Client: TypeScript + Three.js r187 + `postprocessing`, bundled by Vite (`client/`). Entry `client/src/main.ts`.
- Server: Node 22 + `ws`, authoritative, 20 Hz (`server/src/`). Run with `npm run dev:server`.
- Shared deterministic code: `shared/` (import as `@shared/...` from client; relative imports from server).
- Desktop: Electron wraps the built client and spawns the bundled server for "Host game" (`electron/`). Windows installer via electron-builder in GitHub Actions.

## Conventions
- Units meters, Y up, sea level y=0. World spans ±1200 on X/Z. See `shared/world.ts`.
- Wave math lives ONLY in `shared/waves.ts`; the ocean shader must reproduce it exactly (boats float on the same surface on server and client).
- No `any` leaks across module boundaries. `npm run typecheck` must pass before you finish.
- Art: follow GDD §2. No neon, no default-gray boxes in final output, no stock emoji, no Comic/Inter-default UI.
- Assets: CC0 only (Quaternius, Kenney, Poly Haven, ambientCG, poly.pizza CC0 items, OpenGameArt CC0). Record every asset in `CREDITS.md`. Files go under `client/public/assets/<category>/`. Prefer `.glb`, textures as `.jpg/.png` ≤2K (1K for most), Draco/meshopt not required.
- Load assets through `client/src/assets/manifest.ts` keys (see below), never by hard-coded paths elsewhere.

## Ownership (one owner per file/folder)
| Area | Files | Owner |
|---|---|---|
| Renderer setup, sky, sun, fog, ocean, post FX | `client/src/render/environment.ts`, `render/ocean.ts`, `render/sky*.ts`, `render/post*.ts` | Rendering worker |
| Terrain shape, island materials, vegetation, rocks | `shared/world.ts` (terrain fn only), `client/src/render/terrain.ts`, `render/worldVisuals.ts`, `render/vegetation*.ts` | Terrain worker |
| Asset acquisition + manifest | `client/public/assets/**`, `client/src/assets/**`, `CREDITS.md` | Asset worker |
| Gameplay, net, server, input, camera, HUD | `client/src/main.ts`, `client/src/game/**`, `client/src/net/**`, `client/src/ui/**`, `server/**`, `shared/protocol.ts`, `shared/items.ts`, `shared/boats.ts`, `shared/sim/**` | Gameplay worker |
| Packaging | `electron/**`, `.github/**`, `package.json` scripts | Lead (me) |

If you need a change in a file you don't own, keep your change minimal, note it at the top of your final report.

## Public interfaces
- `createEnvironment(renderer, scene): Environment` → `{ sunDir, update(dt,t,camera), render(camera), resize(w,h) }`. Rendering worker may extend it (e.g. `addWake(pos, dir, speed)`, `setQuality(q)`), keep existing members.
- `createWorldVisuals(scene): WorldVisuals` → `{ update(dt,camera) }`. Terrain worker may add `colliders` export.
- `terrainHeight(x,z)` in `shared/world.ts` is the single source of truth for ground height (server collision uses it).

## Asset manifest keys (asset worker provides; gameplay uses with placeholder fallback)
Characters (rigged, animations idle/walk/run/jump/aim/shoot/death/sit if available): `char_player`, `char_pirate`, `char_pirate_captain`.
Weapons: `wpn_pipe_pistol`, `wpn_revolver`, `wpn_smg`, `wpn_shotgun`, `wpn_rifle`, `wpn_harpoon`, `wpn_ar`, `wpn_machete`.
Boats: `boat_raft`, `boat_skiff`, `boat_trawler`, `boat_runner`, `boat_tug` (no cannons — strip/hide any).
Props: `crate_wood`, `crate_military`, `barrel`, `chest`, `loot_sack`, `dock`, `shack`, `palm_*`, `rock_*`, `bush_*`, `grass_*`, `lighthouse`, `stilt_house`, `wall_stone`, `tower_wood`, `lantern`, `oil_rig_parts`...
Audio: `sfx_<name>` (gunshots per weapon, reload, footsteps sand/wood/rock, boat engine loop, waves loop, wind loop, ui click, hit marker), `amb_<name>`.

## Tooling
- `node tools/screenshot.mjs <url> <out.png> [w] [h] [waitMs]` renders in headless Chrome (SwiftShader, slow but accurate). Page sets `window.__ready = true` when the first frame is ready.
- Debug camera via URL: `?cx=..&cy=..&cz=..&tx=..&ty=..&tz=..`. Gameplay worker: keep this working (e.g. `?debugcam=1`).
- Each worker uses its own Vite port to avoid clashes (given in its brief).
