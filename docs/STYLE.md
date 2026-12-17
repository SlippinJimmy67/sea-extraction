# Saltwake: environment style guide

One material language for the world, boats, props and characters, so a photoscan crate, a procedural stilt house
and a painted skiff read as the same place. GDD §2 is the pitch. This file sets the rules the code follows.
Owners: environment art (`client/src/render/**`, `shared/world.ts`, `shared/scatter.ts`, `shared/pois.ts` visuals,
`tools/assets/**`).

## 1. Light: one locked grade
- **Late afternoon, always.** The sun sits about 12.5° up at azimuth about 230° (`GOLDEN_TOD` in `render/environment.ts`).
  The menu, the game and every screenshot use it. `?tod=` exists only for debugging.
- Key light: warm (sun colour from the atmosphere model). Fill: a hemisphere sky light with warm sand bounce from below.
- Post grade (`render/postFx.ts`): ACES, then a split tone (warm highs, cool shadows), a +3 % warm cast and tamed
  saturated blues, so a frame that looks away from the sun still reads as late afternoon. Daylight shade gets a
  small lift and is never pitch black (a courtyard in shadow holds about 25-30 % luminance after the grade).
- Lights in the world: lanterns are warm (`#ffa24a` emissive) and always carry a halo sprite (`lampGlows`), so
  "lanterns = people/cave" reads from a boat.

## 2. Palette
| Role | Values (linear-ish albedo) | Notes |
|---|---|---|
| Sand (dry / wet) | `#c9a978` / ×0.62 | Beach drifts reuse the terrain scan (`sandMat`) |
| Sandstone cliffs | warm grey, 44 % saturation of the scan | Strata are warped, never ruler-straight |
| Basalt (stacks, crags, arch) | cool grey `0.66 0.68 0.70` × rock luminance | Vertex colour r > 1.5 switches it on |
| Foliage | olive to blue-green, value 0.35-0.55 | No lime: grass tips ≤ `0.27 0.31 0.13`, groves share a tone |
| Weathered wood | grey-brown planks, driftwood bleached | Never orange "new pine" |
| Marine paint | faded teal, red-oxide, off-white | Always chipped (see §4) |
| Rust | orange-brown streaks, darker at the waterline | |
| Water | deep `0.006 0.032 0.062`, shallows turquoise over sand | Foam `0.92 0.94 0.92`, never pure white |

Saturation ceiling: nothing in the world is more saturated than the turquoise shallows. Accent colours (rust red
roofs, teal boards, lantern orange) appear in small areas only.

## 3. Materials
- **PBR only, rough by default.** Built things are roughness ≥ 0.55 and environment reflections ≤ 0.75
  (`shareMaterial` in `render/pois.ts`). Wet areas (waterline, under water) are the only glossy surfaces.
- **Scanned (Poly Haven) and procedural share textures.** Procedural models (`tools/assets/proc/*.mjs`) use the same
  CC0 scans (`weathered_planks`, `rusty_metal_02`, `castle_wall_slates` and the rest), at real-world texel density
  of about 1-2 m per repeat. Don't add flat-colour materials except glass, rubber and lamp glow.
- **Rock is world-space triplanar** (`rockMaterial`) with a warped side projection and a low-frequency brightness
  field. Terrain cliffs pick their triplanar weights from the face normal, so walls don't smear.
- **Organic rock forms are sculpted, not primitives.** The sea arch, stacks and outcrops are marching-cubes iso
  surfaces of signed-distance fields (`render/poiRocks.ts`). They are jointed (planar cuts), lean, and are wider at
  the foot. No icospheres, no extruded cylinders with banding.

## 4. Weathering rules (applied in code, `render/weathering.ts`)
Every procedural building, prop and scanned prop gets the shared treatment, in world space. It is driven by the
baked terrain-height map, so it works on merged and instanced geometry:
1. **Ground contact:** a damp grime band and occlusion in the first 0.5-2 m above the ground or sea, with a ragged
   top edge. This is the contact AO that seats props in the sand.
2. **Streaks:** rain and rust runs down vertical faces (stronger on metal: `streaks 1.4`).
3. **Upward faces:** sun-bleached, with moss in noise patches (stronger on stone: `moss 1.3`, weak on metal).
4. **Chips:** paint is gone in small patches (darker, desaturated, rougher). Scanned props skip this because their
   albedo already carries real wear.

Authoring rules for new pieces:
- **Nothing is perfectly straight.** Houses settle (yaw ±0.04, roll and pitch ≤ 0.02 rad), wrecks list and sink,
  stacks lean, fences and boards jitter. Keep visual tilts inside what the collider can absorb (≤ 0.3 m at the edges).
- **Damage tells a story.** Missing boards, a slipped roof sheet, a hanging shutter, a breached wall with rubble
  below. Every location has at least one "what happened here" read.
- **No grids.** Placement comes from clumping noise (groves, flower and grass patches, rubble piles), never from
  a jittered lattice that reads as even dots. Vegetation never grows below the waterline plus a 0.6 m margin. The
  only exceptions are mangroves in the tidal fringe (prop roots visible) and fully submerged seaweed.
- **Landmarks are silhouettes.** Every location must be recognisable at 400 m from a boat: The Hollow (sea arch,
  crags, waterfall, lanterns), Saltmarsh (water tower and mast), Gull Rock (lighthouse), Fort (walls on the cliff),
  Rustbelt (freighter halves), Rig 7 (derrick and flare).

## 5. Boats and characters
Boats and characters must follow the same rules: weathered wood, faded paint with chips, and rust at the waterline.
The shared shader is `applyWeathering(material, opts)`. The gameplay side owns boat and character rendering and
should call it on their materials. (The environment pass applies it to POI materials only; see the art3 report.)

## 6. Water
- One surf band at the waterline (run-up within about 0.6 m of depth), broken by world-space noise. No
  depth-contour rings.
- Swell shading mixes the four shared Gerstner waves with normal-only cross swells and a macro amplitude mask, so
  the far field never shows one dominant stripe direction.
- Wakes: a streaky, torn trail aligned with the heading, Kelvin arms at about 19.5°, and bow spray above about 9 kn.
  No isotropic cell textures inside foam.
