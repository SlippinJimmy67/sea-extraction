# Weapons: balance & feel

Data lives in `shared/items.ts` (`WeaponStats`); the deterministic fire / spread logic in `shared/sim/weapons.ts`;
server hits in `server/src/combat.ts`. Regenerate the tables below with `npx tsx tools/weapon-table.ts`;
`tools/tests/combat.ts` asserts the TTK targets and the coachgun's ADS one-shot range.

## Targets (100 HP, no armour, inside full-damage range)
| Weapon | Role | TTK target |
|---|---|---|
| Pipe Pistol | Crappy starter: 4 of its 5 rounds to kill (one spare), misfires 1 in 12 | ~1.2 s |
| Nail Revolver | First crafted power spike, rewards headshots | ~0.8 s |
| Scrap SMG | Close range spray, falls off hard past 15 m | ~0.7 s |
| Coachgun | One shot inside ~6 m when aimed (ADS cone 0.04 vs hip 0.09 rad) | instant |
| Driftwood Rifle | 2 body / 1 head, scoped (bottle-glass optic) | 1.25 s / instant |
| Rigger AR | Endgame, ~0.6 s, real spread and a climbing pattern at range; wins on range (effective to 40 m vs the SMG's 15 m) | ~0.6 s |
| Harpoon Gun | Slow bolt with real drop (84 m/s, g 9: ~1.2 s and ~6 m drop at 100 m), 2 body / 1 head, hull breaker: not a laser sniper | 1.5 s |

## Table (generated)
| Weapon | Dmg | RPM | Mag | Body shots | Body TTK | Head shots | Head TTK | Spread hip / ADS (rad) | Move | Falloff (m) | Bench tooltip | ADS FOV |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Pipe Pistol | 26 | 150 | 5 | 4 | 1.20 s | 2 | 0.40 s | 0.045 / 0.014 | 0.03 | 18→60 (×0.45) | effective to 18 m | 0.8 |
| Nail Revolver | 40 | 150 | 6 | 3 | 0.80 s | 2 | 0.40 s | 0.03 / 0.005 | 0.025 | 25→80 (×0.5) | effective to 25 m | 0.76 |
| Scrap SMG | 13 | 600 | 24 | 8 | 0.70 s | 4 | 0.30 s | 0.05 / 0.02 | 0.012 | 15→55 (×0.4) | effective to 15 m | 0.74 |
| Coachgun | 15×9 | 280 | 2 | 1 | 0.00 s | 1 | 0.00 s | 0.09 / 0.04 | 0.02 | 6→25 (×0.12) | effective to 6 m | 0.82 |
| Driftwood Rifle | 72 | 48 | 5 | 2 | 1.25 s | 1 | 0.00 s | 0.06 / 0.0012 | 0.035 | 120→400 (×0.75) | effective to 120 m | 0.24 scope |
| Rigger AR | 17 | 500 | 30 | 6 | 0.60 s | 3 | 0.24 s | 0.045 / 0.009 | 0.02 | 40→150 (×0.55) | effective to 40 m | 0.62 |
| Harpoon Gun | 95 | 40 | 1 | 2 | 1.50 s | 1 | 0.00 s | 0.02 / 0.003 | 0.02 | 80→180 (×0.75) | slow bolt: 1.2 s and 6 m drop at 100 m · full damage to 80 m | 0.7 |
| Machete | 45 | 95 | - | 3 | 1.26 s | 2 | 0.63 s | 0 / 0 | 0 | 2.4→2.4 (×1) | melee | 1 |

| Harpoon bolt (84 m/s, g 9 m/s²) | 25 m | 50 m | 100 m | 150 m |
|---|---|---|---|---|
| Flight time / drop (fired level) | 0.30 s / 0.4 m | 0.60 s / 1.6 m | 1.19 s / 6.4 m | 1.79 s / 14.3 m |

| Coachgun range | Hip: avg dmg / kill % | ADS: avg dmg / kill % |
|---|---|---|
| 3 m | 135 / 100% | 135 / 100% |
| 5 m | 97 / 67% | 135 / 100% |
| 6 m | 84 / 56% | 135 / 100% |
| 8 m | 50 / 33% | 111 / 88% |
| 10 m | 30 / 18% | 84 / 66% |
| 15 m | 14 / 4% | 42 / 5% |
| 20 m | 5 / 0% | 17 / 0% |

TTK = (shots - 1) × 60 / rpm: the first shot is free. Headshots use `headMul` (×2, coachgun / harpoon ×1.5).
Armour: scrap vest -30% body, tin helmet -25% / diving helmet -50% head.
"Bench tooltip" is the range line the workbench and stash tooltips show (`rangeNote` in `shared/items.ts`): full-damage
range (`falloff0`), or the bolt's flight for slow projectiles.
Pirate gunners engage only inside 35 m (`server/src/ai/config.ts`) and close in from farther out instead of
chip-shooting with an SMG at 70 m.

## Spread
Cone half-angle = `spreadAim` or `spreadHip` + bloom (`bloomPerShot` → up to `bloomMax`, decays 1.6/s)
+ movement (`moveSpread` × speed / 4.2 m/s, halved when aiming) + 0.04 in the air; × 0.8 crouched.
Shooting while sprinting is not possible (sim). Damage falls off linearly from `falloff0` to `falloff1`
(× `minMul` beyond), nothing past `range`.

## Feel data (client only)
| Field | Meaning |
|---|---|
| `recoil` / `recoilYaw` | Camera kick per shot (pitch up, yaw amplitude). ADS × 0.75. |
| `recoilRecover` | Part of the kick that returns (pistols ~0.85; AR 0.6 so sustained fire climbs and must be pulled down). |
| `recoilPattern` | Learnable horizontal pattern per shot of a burst (× `recoilYaw`, last entry repeats) + 35 % random jitter. AR: straight up for 2, drifts right, then hard left from shot 10. |
| `shake` | Camera shake per shot (coachgun 0.55 … SMG 0.07). |
| `adsFov` | FOV multiplier aimed (rifle 0.24 ≈ 4× with the scope overlay, sway and hold-breath on Shift). |
| `shell` | Spent case: brass / rifle / shotgun shell; ejected per shot, on the bolt cycle (rifle) or dumped at reload (revolver, pipe pistol, coachgun). |

## Netcode / anti-cheat
* **Spread salt**: the server draws a fresh crypto-random 32-bit salt for every shot and mixes it into the spread
  hash (`spreadDir(..., salt)`). It is never sent to clients, so a client can't precompute the next shot's
  offset (zero-spread cheat). Clients predict with the unsalted hash: same cone, different pellets; their tracer /
  impact puffs are cosmetic and the server's `shot` events place the real decals (own shots are reconciled).
* **Rewind cap per player**: the server pings every client twice a second (`sping` / `spong`, timed in server
  ticks) and keeps a smoothed RTT + jitter. A shot may rewind at most `RTT / 2 + 100 ms interpolation +
  max(50 ms, 2 × jitter)`, never more than 250 ms (150 ms until the first measurement). A LAN client faking a
  300 ms-old view time is clamped to ~150 ms and misses (test).
* **Reach**: every inventory op that touches a container re-checks the distance to it (not just opening it and the
  per-tick sweep); use / search / stash / unload are resolved from the server's own player position.
