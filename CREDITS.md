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
