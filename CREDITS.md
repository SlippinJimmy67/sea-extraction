# Credits

## Terrain & islands (terrain worker)

All third-party assets below are **CC0 1.0 (public domain)**. No attribution is legally required; we credit them anyway.

### Terrain textures — `client/public/assets/textures/terrain/` (1K, re-encoded JPEG)
| File | Source asset | Author / site | License |
|---|---|---|---|
| `sand_dry_diff.jpg`, `sand_dry_nor.jpg` | Aerial Beach 01 | Poly Haven (polyhaven.com/a/aerial_beach_01) | CC0 |
| `sand_wet_diff.jpg` | Damp Beach Sand | Poly Haven (polyhaven.com/a/damp_beach_sand) | CC0 |
| `grass_diff.jpg`, `grass_nor.jpg` | Rocky Terrain 02 | Poly Haven (polyhaven.com/a/rocky_terrain_02) | CC0 |
| `jungle_diff.jpg`, `jungle_nor.jpg` | Brown Mud Leaves 01 | Poly Haven (polyhaven.com/a/brown_mud_leaves_01) | CC0 |
| `rock_diff.jpg`, `rock_nor.jpg` | Cliff Side | Poly Haven (polyhaven.com/a/cliff_side) | CC0 |
| `dirt_diff.jpg` | Forest Ground 05 | Poly Haven (polyhaven.com/a/forest_ground_05) | CC0 |

### Foliage textures — `client/public/assets/nature/` (baked by us from CC0 leaf scans)
| File | Built from | Source | License |
|---|---|---|---|
| `palm_frond.png` | leaflets from LeafSet013 | ambientCG (ambientcg.com/a/LeafSet013) | CC0 |
| `leaves_broad.png` | LeafSet004 + LeafSet018 | ambientCG (ambientcg.com/a/LeafSet004, /LeafSet018) | CC0 |
| `leaves_bush.png` | LeafSet022 + LeafSet024 | ambientCG (ambientcg.com/a/LeafSet022, /LeafSet024) | CC0 |
| `fern_frond.png` | leaflets from LeafSet013 | ambientCG (ambientcg.com/a/LeafSet013) | CC0 |

The leaf sprays / fronds were composited (rotated, scaled, tinted, colour-dilated) from the individual scanned
leaves into alpha-tested card textures.

### Models
Palms, jungle trees, mangroves, bushes, ferns, grass tufts, rocks/boulders, driftwood and seaweed are generated
procedurally in code (`client/src/render/vegetationMeshes.ts`) — no third-party meshes. Bark and driftwood
textures are generated at runtime (canvas noise).

## Models & audio

All third-party assets below are **CC0 1.0 / public domain** (https://creativecommons.org/publicdomain/zero/1.0/). Licenses were checked on each source page. Assets were converted/decimated/re-encoded by the Saltwake asset pipeline (`tools/assets/`).

### Characters & animation — Quaternius (CC0)

Source: Quaternius Universal Base Characters, Modular Character Outfits (Fantasy), Universal Animation Library 1 & 2 — https://quaternius.com (license page: https://quaternius.com/license.html, CC0). Retrieved via the CC0 mirror https://github.com/Dallolz/moorfall-assets (`characters/`, `outfits/`, `hair/`, `animations/`, LICENSE.md states CC0, author Quaternius). Combined/re-tinted by `tools/assets/build-characters.mjs`.

- `characters/char_player.glb` — Superhero_Male head + Male_Peasant outfit + Hair_SimpleParted. Author: Quaternius. CC0.
- `characters/char_player_f.glb` — Superhero_Female head + Female_Peasant + Hair_Buns. Author: Quaternius. CC0.
- `characters/char_pirate.glb` — Superhero_Male head + Male_Ranger + Hair_Beard. Author: Quaternius. CC0.
- `characters/char_pirate_captain.glb` — Superhero_Male head + Male_Ranger (no hood) + Hair_Long + Hair_Beard. Author: Quaternius. CC0.
- `characters/anims_ual.glb` — 40-clip subset of UAL1 + UAL2 (skeleton only). Author: Quaternius. CC0.

### Props, weapons, fort & pier — Poly Haven (CC0)

Source: https://polyhaven.com (all assets CC0, https://polyhaven.com/license). Downloaded as 1k glTF via api.polyhaven.com / dl.polyhaven.org; normalized, decimated and textures re-encoded by `tools/assets/build-polyhaven.mjs`.

- `props/oil_drum.glb` (keys: oil_drum) — https://polyhaven.com/a/Barrel_01 — author(s): Jorge Camacho. CC0.
- `props/ammo_box.glb` (keys: ammo_box) — https://polyhaven.com/a/ammo_box — author(s): DanKit. CC0.
- `props/oil_drum_blue.glb` (keys: oil_drum_blue) — https://polyhaven.com/a/barrel_03 — author(s): Serhii Khromov. CC0.
- `weapons/wpn_rifle.glb` (keys: wpn_rifle) — https://polyhaven.com/a/bolt_action_rifle_7_62 — author(s): Mateusz Sadek. CC0.
- `props/sandbag.glb` (keys: sandbag) — https://polyhaven.com/a/cement_bag — author(s): PierreB3D. CC0.
- `props/rock_coast.glb` (keys: rock_coast) — https://polyhaven.com/a/coast_land_rocks_02 — author(s): Rob Tuytel, Rico Cilliers. CC0.
- `props/lifebuoy.glb` (keys: lifebuoy) — https://polyhaven.com/a/lifebuoy — author(s): Hank Kaamura. CC0.
- `weapons/wpn_machete.glb` (keys: wpn_machete) — https://polyhaven.com/a/machete — author(s): Ulan Cabanilla. CC0.
- `props/medkit.glb` (keys: medkit) — https://polyhaven.com/a/medical_box — author(s): Ulan Cabanilla. CC0.
- `props/jerrycan.glb` (keys: jerrycan) — https://polyhaven.com/a/metal_jerrycan — author(s): Sean Buckley. CC0.
- `props/toolbox.glb` (keys: toolbox) — https://polyhaven.com/a/metal_toolbox — author(s): Mateusz Sadek. CC0.
- `buildings/fort_kit.glb` (keys: tower_stone, wall_stone, wall_stone_corner, wall_stone_gate, wall_stone_stairs, wall_stone_thick, wall_stone_walkway) — https://polyhaven.com/a/modular_fort_01 — author(s): Rico Cilliers. CC0.
- `buildings/dock_kit.glb` (keys: dock, dock_b, dock_end, dock_posts) — https://polyhaven.com/a/modular_wooden_pier — author(s): Rico Cilliers. CC0.
- `props/buoy.glb` (keys: buoy) — https://polyhaven.com/a/ocean_buoy — author(s): Mateusz Sadek. CC0.
- `props/crate_ammo.glb, props/crate_ammo_open.glb` (keys: crate_ammo, crate_ammo_open) — https://polyhaven.com/a/old_military_crate — author(s): Jack Mava. CC0.
- `props/tyre.glb` (keys: tyre) — https://polyhaven.com/a/old_tyre — author(s): MP. CC0.
- `props/generator.glb` (keys: generator) — https://polyhaven.com/a/portable_generator — author(s): James Ray Cock. CC0.
- `props/propane_tank.glb` (keys: propane_tank) — https://polyhaven.com/a/propane_tank — author(s): Slinc. CC0.
- `props/rock_small.glb` (keys: rock_small) — https://polyhaven.com/a/sand_rocks_small_01 — author(s): Rob Tuytel, Rico Cilliers. CC0.
- `props/tool_cart.glb` (keys: tool_cart) — https://polyhaven.com/a/tool_cart — author(s): Savva Zakharov. CC0.
- `props/trash_bag.glb` (keys: trash_bag) — https://polyhaven.com/a/trashbag — author(s): Benny Weimer. CC0.
- `props/chest.glb` (keys: chest) — https://polyhaven.com/a/treasure_chest — author(s): Rico Cilliers. CC0.
- `props/barrel.glb` (keys: barrel) — https://polyhaven.com/a/wine_barrel_01 — author(s): James Ray Cock. CC0.
- `props/barrel_broken.glb` (keys: barrel_broken) — https://polyhaven.com/a/wooden_barrels_01 — author(s): James Ray Cock. CC0.
- `props/bucket.glb` (keys: bucket) — https://polyhaven.com/a/wooden_bucket_01 — author(s): James Ray Cock. CC0.
- `props/crate_wood_small.glb` (keys: crate_wood_small) — https://polyhaven.com/a/wooden_crate_01 — author(s): James Ray Cock. CC0.
- `props/crate_wood.glb` (keys: crate_wood) — https://polyhaven.com/a/wooden_crate_02 — author(s): James Ray Cock, Jurita Burger. CC0.
- `props/lantern.glb` (keys: lantern) — https://polyhaven.com/a/wooden_lantern_01 — author(s): James Ray Cock. CC0.
- `props/crate_military.glb` (keys: crate_military) — https://polyhaven.com/a/wooden_military_crate — author(s): Prabhjinder Singh. CC0.
- `props/table_wood.glb` (keys: table_wood) — https://polyhaven.com/a/wooden_table_02 — author(s): Serhii Khromov. CC0.

### Shared PBR textures — Poly Haven (CC0)

`client/public/assets/textures/<name>_{diff,nor,arm}.jpg`, resized to 1024/512 px. Used by all procedural models.

- `weathered_planks` — https://polyhaven.com/a/weathered_planks — author(s): Dario Barresi, Dimitrios Savva. CC0.
- `weathered_brown_planks` — https://polyhaven.com/a/weathered_brown_planks — author(s): Dimitrios Savva, Rico Cilliers. CC0.
- `blue_painted_planks` — https://polyhaven.com/a/blue_painted_planks — author(s): Rob Tuytel. CC0.
- `distressed_painted_planks` — https://polyhaven.com/a/distressed_painted_planks — author(s): Rob Tuytel. CC0.
- `dark_planks` — https://polyhaven.com/a/dark_planks — author(s): Rob Tuytel. CC0.
- `rough_wood` — https://polyhaven.com/a/rough_wood — author(s): Rob Tuytel. CC0.
- `rusty_metal_02` — https://polyhaven.com/a/rusty_metal_02 — author(s): Rob Tuytel. CC0.
- `rusty_painted_metal` — https://polyhaven.com/a/rusty_painted_metal — author(s): Amal Kumar. CC0.
- `rust_coarse_01` — https://polyhaven.com/a/rust_coarse_01 — author(s): Dimitrios Savva, Rico Cilliers. CC0.
- `rusty_metal_sheet` — https://polyhaven.com/a/rusty_metal_sheet — author(s): Amal Kumar. CC0.
- `rusty_corrugated_iron` — https://polyhaven.com/a/rusty_corrugated_iron — author(s): Charlotte Baglioni. CC0.
- `corrugated_iron_02` — https://polyhaven.com/a/corrugated_iron_02 — author(s): Jenelle van Heerden, Sergej Majboroda. CC0.
- `metal_plate` — https://polyhaven.com/a/metal_plate — author(s): Rob Tuytel. CC0.
- `metal_grate_rusty` — https://polyhaven.com/a/metal_grate_rusty — author(s): Rob Tuytel, Dimitrios Savva. CC0.
- `green_metal_rust` — https://polyhaven.com/a/green_metal_rust — author(s): Rob Tuytel. CC0.
- `blue_metal_plate` — https://polyhaven.com/a/blue_metal_plate — author(s): Rob Tuytel. CC0.
- `hessian_230` — https://polyhaven.com/a/hessian_230 — author(s): colormass, Rico Cilliers. CC0.
- `castle_wall_slates` — https://polyhaven.com/a/castle_wall_slates — author(s): Rob Tuytel. CC0.
- `old_stone_wall` — https://polyhaven.com/a/old_stone_wall — author(s): Charlotte Baglioni. CC0.
- `white_rough_plaster` — https://polyhaven.com/a/white_rough_plaster — author(s): Rob Tuytel. CC0.
- `fabric_leather_02` — https://polyhaven.com/a/fabric_leather_02 — author(s): Rob Tuytel. CC0.

### Procedural models — Saltwake (original, CC0)

Generated by `tools/assets/build-proc.mjs` (`tools/assets/proc/*.mjs`) from code + the Poly Haven textures above. Released CC0 by the project.

- `boats/boat_raft.glb`, `boats/boat_runner.glb`, `boats/boat_skiff.glb`, `boats/boat_trawler.glb`, `boats/boat_tug.glb`, `props/fence_rope.glb`, `props/fence_wood.glb`, `props/lantern_post.glb`, `buildings/lighthouse.glb`, `props/loot_sack.glb`, `props/net_pile.glb`, `buildings/rig_crane.glb`, `buildings/rig_deck.glb`, `buildings/rig_leg.glb`, `buildings/rig_railing.glb`, `buildings/rig_scaffold.glb`, `buildings/rig_stairs.glb`, `buildings/rig_tank.glb`, `props/rope_coil.glb`, `buildings/shack.glb`, `buildings/stilt_house.glb`, `weapons/thr_molotov.glb`, `weapons/thr_pipe_bomb.glb`, `buildings/tower_wood.glb`, `props/workbench.glb`, `weapons/wpn_ar.glb`, `weapons/wpn_harpoon.glb`, `weapons/wpn_pipe_pistol.glb`, `weapons/wpn_revolver.glb`, `weapons/wpn_shotgun.glb`, `weapons/wpn_smg.glb`, `props/wreck_debris.glb`, `buildings/wreck_hull.glb`

### Audio — OpenGameArt.org (all CC0, verified on each page)

- `audio/` sfx_shot_pipe_pistol (1911), sfx_shot_revolver (S&W 642), sfx_shot_smg (PPSh), sfx_shot_shotgun (Model 12), sfx_shot_rifle (Mosin Nagant), sfx_shot_ar (AK-47), sfx_shot_harpoon (Ruger Single Six, pitched/filtered, mixed with bfh1_metal_hit_02) — The Free Firearm Sound Library (Prepared SFX Library) — freefirearmsfx.com team — https://opengameart.org/content/the-free-firearm-sound-library. CC0.
- `audio/` sfx_explosion (Black Powder.wav, pitched/filtered) — kurt — https://opengameart.org/content/gunshots. CC0.
- `audio/` sfx_reload_pistol, sfx_reload_rifle, sfx_reload_shotgun, sfx_dry_fire (cut from shotguncock) — springyspringo — https://opengameart.org/content/gun-reload-sounds. CC0.
- `audio/` sfx_reload_revolver — starninjas — https://opengameart.org/content/2-gun-reloads. CC0.
- `audio/` sfx_impact_water, sfx_splash_big, sfx_paddle — peludo — https://opengameart.org/content/water-splash-and-sand-footsteps. CC0.
- `audio/` sfx_step_sand_1..3, sfx_step_rock_1..3 — Fantozzi (uploaded by qubodup) — https://opengameart.org/content/fantozzis-footsteps-grasssand-stone. CC0.
- `audio/` sfx_step_wood_1..3 — gboxmikefozzy — https://opengameart.org/content/footsteps-0. CC0.
- `audio/` amb_waves_loop (Vistula river waves, 30 s loop) — randommind — https://opengameart.org/content/sea-and-river-wave-sounds. CC0.
- `audio/` amb_wave_crash (jasinski alkaibeach) — jasinski (uploaded by qubodup) — https://opengameart.org/content/beach-ocean-waves. CC0.
- `audio/` amb_wind_loop — bashar3a — https://opengameart.org/content/mild-wind-background-noise. CC0.
- `audio/` amb_seagulls_1, amb_seagulls_2 — rango-mango — https://opengameart.org/content/solo-seagull-sound-effects. CC0.
- `audio/` sfx_engine_outboard_loop, sfx_engine_diesel_loop, sfx_engine_runner_loop (pitched/filtered car loops) — domasx2 — https://opengameart.org/content/racing-car-engine-sound-loops. CC0.
- `audio/` sfx_impact_sand, sfx_wood_break, sfx_body_fall, sfx_glass_break, sfx_melee_hit — rubberduck — https://opengameart.org/content/75-cc0-breaking-falling-hit-sfx. CC0.
- `audio/` sfx_ui_hitmarker (clink2), sfx_impact_hull_metal (bong1) — bmaczero — https://opengameart.org/content/metal-impact-sounds. CC0.
- `audio/` sfx_impact_wood, sfx_crate_open — Independent.nu (uploaded by qubodup) — https://opengameart.org/content/35-wooden-crackshitsdestructions. CC0.
- `audio/` sfx_impact_metal, sfx_impact_flesh, sfx_impact_rock — qubodup — https://opengameart.org/content/impact. CC0.
- `audio/` sfx_ui_hover, sfx_ui_confirm, sfx_ui_error, sfx_pickup — qubodup — https://opengameart.org/content/6-user-interface-ding-clicks. CC0.
- `audio/` sfx_ui_click — qubodup — https://opengameart.org/content/click. CC0.

Not used (license not CC0): OGA 'gunshot-sounds' sounds.zip (contains a CC-BY 3.0 notice despite the page tag).


### Music & procedural audio — Saltwake (original, CC0)

Composed and synthesised in code by the Saltwake team (polish5); no samples, nothing third-party. Rendered at
runtime in a worker (`client/src/audio/compose.ts`, `sfxSynth.ts`, `dsp.ts`); `npx tsx tools/assets/audio-render.ts`
writes them to WAV for review. Released CC0 with the game.

- Music: main menu theme (D minor, reed lead over plucked strings and pad), calm sailing layer, combat layer
  (frame drums, low ostinato, tremolo), extraction sting, raid alarm stinger.
- Pirate barks without words (formant grunts and finger whistles: alert, reloading, flanking, hit, dying, mutter;
  4 variants each), patrol boat hail horn, base raid horn.
- Crafting loop (saw, hammer, grinder sparks), hull slaps, panel sounds (open, close, tab, buy, craft), SMG and AR
  magazine reloads, cave / interior reverb impulses.

## Fonts
- Barlow Condensed (500/600/700) by Jeremy Tribby, SIL Open Font License 1.1, via npm @fontsource/barlow-condensed. License: client/public/assets/fonts/OFL-BarlowCondensed.txt
