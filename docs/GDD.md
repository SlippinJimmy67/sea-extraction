# SALTWAKE — Game Design Document (v0.1)

Working title: **Saltwake**. A session-based-meets-persistent PvPvE extraction shooter set on a scattered archipelago in open ocean.

## 1. Pillars
1. **Every trip out is a bet.** What you carry on your boat and body is at risk until it's back in your base.
2. **Guns, not cannons.** Boats are transport, cover and cargo. Fights are won with handcrafted firearms, on decks, beaches and in caves.
3. **The sea is crowded enough.** Map is sized so crews cross paths every few minutes. Islands funnel traffic.
4. **Climb from driftwood.** You start on a leaky raft with a pipe pistol. Every boat tier and weapon is a visible, felt step up.
5. **Feels made by a team.** Cohesive art direction, tuned audio, no jank. Stylized-realistic, warm, salty, weathered.

## 2. Art direction
- Stylized-realistic, painterly light. Late-afternoon golden key light, deep turquoise shallows → navy deep water, white foam on shorelines and wakes.
- Palette: weathered wood, rust orange, faded marine paint (teal, red-oxide, off-white), sun-bleached canvas.
- Everything handmade-looking: weapons are welded pipe, tape, wood stocks. Boats are patched, bolted, painted by hand.
- Post: ACES tonemap, subtle bloom, SMAA, light fog/haze toward the horizon, color grade (warm highs, cool shadows).
- UI: diegetic-feeling, stencilled military/maritime fonts, off-white on translucent dark, minimal. No neon, no generic gradients.

## 3. Core loop
```
 Base (safe-ish) ── craft / upgrade / stash
   │  load boat, gear up
   ▼
 Sea ── sail between islands, spot other boats, avoid/fight pirates
   │
   ▼
 Islands / POIs ── land, loot containers, fight bots & players
   │
   ▼
 Return to base dock ── "Extract": unload hold + backpack into stash
```
- **Death:** you drop everything on your body as a loot sack. Your boat stays where it is and can be looted (its hold) until it's sunk/claimed. You respawn at base with nothing equipped.
- **Boat destroyed (hull 0):** sinks over ~8 s; cargo hold spills into 1-3 floating crates. Boat is lost. Starter raft is always free.
- **Extraction:** only loot stashed at your base is safe. Base stash is still exposed to raids (30% rule).

## 4. World
- Ocean square **2.4 km × 2.4 km**, soft boundary (fog wall + rising swell + "turn back" warning beyond 1.2 km radius).
- **~14 islands** in 3 rings:
  - Outer ring: **player homestead plots** (8 small islets, one base each) + low-tier islands.
  - Middle ring: mid-tier POIs.
  - Center: high-tier POIs incl. **The Hollow** (mega cave).
- Typical crossing between neighbouring islands: 30-60 s on a skiff. Center reachable from any base in ~2 min.

### Named locations
| Location | Tier | Hook |
|---|---|---|
| Driftwood Cays (3 small islets) | 1 | Beach crates, palms, washed-up junk |
| Gull Rock Lighthouse | 1-2 | Climb the lighthouse, sniper perch, radio parts |
| Saltmarsh Village | 2 | Stilt houses, piers, pirate garrison |
| Rustbelt Wrecks | 2 | Ship graveyard, beached freighter to walk inside |
| Fort Calloway | 2-3 | Ruined stone fort, walls, pirate captain |
| Rig 7 (oil platform) | 3 | Multi-level steel platform in deep water, ladders, top loot |
| **The Hollow** | 3-4 | Mega cave island, 5 entrances, underground lagoon, smugglers' den, boss |

### The Hollow (mega cave)
A large rocky island with jungle top. Underneath: a cave network converging on a huge cavern with an underground lagoon, a smugglers' dock and a gang of elite pirates + **"The Quartermaster"** boss.
Entrances:
1. **Sea Arch** — boat-accessible tunnel, sail straight into the underground lagoon (small boats only).
2. **Sinkhole** — drop from the jungle summit (one-way, fast).
3. **Mine Adit** — old mine entrance on the east cliff with rails.
4. **Ravine Crack** — narrow walking slot through the north ravine.
5. **Smugglers' Stair** — hidden carved stair from the west beach behind a waterfall.
Inside: lit by lanterns, bioluminescent pools, shafts of light from the sinkhole. Multiple levels, chokepoints, flanks.

## 5. Boats (no cannons)
| Tier | Boat | Speed | Hull | Hold | Seats | Notes |
|---|---|---|---|---|---|---|
| 0 | **Driftwood Raft** | slow (oar/sail) | 120 | 6 | 1 | Free, infinite |
| 1 | **Patchwork Skiff** | ok | 260 | 10 | 2 | Small outboard |
| 2 | **Trawler** | medium | 500 | 18 | 3 | Cabin = cover |
| 3 | **Runner** | fast | 420 | 12 | 2 | Speed boat, low profile |
| 4 | **Ironclad Tug** | medium | 900 | 24 | 4 | Armored wheelhouse |

Upgrade slots per boat: **Engine**, **Hull plating**, **Cargo hold**, **Fuel tank**. Fuel matters on motor boats (raft never runs out). Boats take damage from bullets and rocks; repair with scrap + tool at base or field repair kit.

## 6. Weapons (handcrafted)
All built at the base workbench from components. Each has a distinct silhouette and sound.
| Weapon | Class | Notes |
|---|---|---|
| Pipe Pistol | sidearm | Starter, single-shot-ish semi |
| Nail Revolver | sidearm | 6 shots, high damage |
| Scrap SMG | SMG | Tin-can mag, fast, inaccurate |
| Coachgun | shotgun | 2 barrels, devastating close |
| Driftwood Rifle | bolt rifle | Wood stock, long range, scope from bottle glass |
| Harpoon Gun | special | Slow, huge damage, pierces wood hulls |
| Rigger AR | assault | Late-game, built from Rig 7 parts |
Ammo types: pistol, shell, rifle, harpoon bolts. Melee: machete. Throwables: molotov, pipe bomb.
Armor: vest (scrap plate), helmet (diving helmet top-tier, cosmetic+armor).

Materials: scrap metal, pipe, spring, wood plank, cloth, gunpowder, electronics, engine parts, rare: brass, optics, rig alloy.

## 7. Pirates (bots)
- **Deckhands**: pistols/machetes, patrol islands in pairs.
- **Gunners**: SMG/shotgun, hold garrisons.
- **Marksmen**: rifle on towers/lighthouse.
- **Pirate boats**: skiffs with 2 crew roam sea lanes; they chase and board-shoot, never cannons.
- **Captains / Quartermaster**: bosses with armor, unique loot.
AI: perception (vision cone, hearing gunshots), cover usage, suppressive fire, flank, retreat when hurt. Never aimbot; deliberate inaccuracy, reaction time.

## 8. Bases & raids
- Each player claims a **homestead plot** (outer-ring islet). Base starts as a dock + shack + stash + workbench; upgradable (walls, gate, watchtower, turret? no — defensive positions only).
- **Raidable only while the owner is online.** When the owner logs off, the base goes into "Ghost" state: walls fog over and cannot be entered.
- **Raid flow:** attacker lands on plot → triggers RAID ALERT to owner (they have 15 s grace before vault can be touched). Attacker must reach the **Vault** and hold interact for 45 s (interrupted by damage). Raid ends:
  - Attacker cracks vault → **30% of the owner's stash value transfers** to attacker's carried inventory (rolled per item stack; overflow spills as crates). Attacker still has to extract it home.
  - Attacker dies / leaves plot / 5 min timeout → defender wins, keeps everything, gets attacker's dropped gear.
- Raid cooldown per base: 20 min after any raid, to avoid farming.

## 9. Progression & hook
- Stash value, boat tier, weapon blueprints (some found as loot — finding a blueprint is a big moment).
- Contracts board at base: "Bring 3 radio parts from Gull Rock" → rewards. Daily contracts.
- Visible prestige: boat paint, flag, base decorations.
- Session target: a sortie is 8-15 minutes.

## 10. Multiplayer
- Authoritative Node server, 20 Hz tick, client interpolation + local prediction for own movement.
- Up to 16 players per world + bots. Persistent stash/base data per player on server disk.
- Players host or join by IP (LAN/internet) for now; dedicated hosting later.

## 11. Milestones
- **M1 Vertical slice:** ocean, 3 islands, raft + skiff sailing, on-foot movement, 2 weapons, looting, pirates, extraction to base. Looks great.
- **M2 Full map:** all islands, all boats, crafting, upgrades.
- **M3 The Hollow** cave.
- **M4 Bases & raids**, contracts.
- **M5 Polish & ship:** audio pass, menus, settings, installer, perf.
