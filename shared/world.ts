/**
 * Deterministic world layout + terrain height function. Shared by client (meshes) and server (collision).
 * World units = meters. Y up. Sea level = 0. Map spans [-HALF, HALF] on X and Z.
 */
import { Noise2D } from './noise';

export const WORLD_SIZE = 2400;
export const HALF = WORLD_SIZE / 2;
export const BOUNDARY_RADIUS = 1150; // soft boundary
export const WORLD_SEED = 1337;

export type IslandKind =
  | 'cay' | 'lighthouse' | 'village' | 'wrecks' | 'fort' | 'rig' | 'hollow' | 'homestead';

export interface IslandDef {
  id: string; name: string; kind: IslandKind; tier: number;
  x: number; z: number;
  /** Approximate shoreline radius (m). */
  radius: number;
  /** Peak height above sea (m). */
  peak: number;
  /** Elongation + rotation for less circular shapes. */
  stretch: number; rot: number;
  seed: number;
}

export const ISLANDS: IslandDef[] = [
  // Center
  { id: 'hollow', name: 'The Hollow', kind: 'hollow', tier: 4, x: 0, z: 0, radius: 150, peak: 58, stretch: 1.25, rot: 0.4, seed: 11 },
  // Middle ring
  { id: 'fort', name: 'Fort Calloway', kind: 'fort', tier: 3, x: 430, z: -260, radius: 95, peak: 24, stretch: 1.1, rot: 1.2, seed: 21 },
  { id: 'village', name: 'Saltmarsh Village', kind: 'village', tier: 2, x: -420, z: -300, radius: 110, peak: 14, stretch: 1.5, rot: 2.1, seed: 22 },
  { id: 'wrecks', name: 'Rustbelt Wrecks', kind: 'wrecks', tier: 2, x: -380, z: 380, radius: 85, peak: 10, stretch: 1.8, rot: 0.2, seed: 23 },
  { id: 'lighthouse', name: 'Gull Rock', kind: 'lighthouse', tier: 2, x: 360, z: 410, radius: 60, peak: 30, stretch: 1.0, rot: 0, seed: 24 },
  { id: 'rig', name: 'Rig 7', kind: 'rig', tier: 3, x: 40, z: -560, radius: 0, peak: 0, stretch: 1, rot: 0, seed: 25 },
  // Cays (tier 1)
  { id: 'cay_a', name: 'Driftwood Cay', kind: 'cay', tier: 1, x: -720, z: 40, radius: 45, peak: 6, stretch: 1.4, rot: 0.9, seed: 31 },
  { id: 'cay_b', name: 'Palm Cay', kind: 'cay', tier: 1, x: 700, z: 80, radius: 40, peak: 5, stretch: 1.3, rot: 2.4, seed: 32 },
  { id: 'cay_c', name: 'Bone Cay', kind: 'cay', tier: 1, x: 60, z: 640, radius: 42, peak: 7, stretch: 1.6, rot: 1.7, seed: 33 },
  // Homesteads (player bases) on the outer ring
  ...Array.from({ length: 8 }, (_, i): IslandDef => {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8; const r = 900;
    return { id: `home_${i}`, name: `Homestead ${i + 1}`, kind: 'homestead', tier: 0, x: Math.cos(a) * r, z: Math.sin(a) * r, radius: 34, peak: 5, stretch: 1.2, rot: a, seed: 100 + i };
  }),
];

const noise = new Noise2D(WORLD_SEED);
const SEABED = -38;

/** Island-local shape value: >0 means above sea. */
function islandHeight(isl: IslandDef, x: number, z: number): number {
  if (isl.radius <= 0) return -Infinity;
  const dx = x - isl.x, dz = z - isl.z;
  const c = Math.cos(isl.rot), s = Math.sin(isl.rot);
  const lx = (dx * c - dz * s) / isl.stretch, lz = dx * s + dz * c;
  const R = isl.radius / Math.sqrt(isl.stretch) * 1.15;
  // Domain warp the coastline
  const warp = noise.fbm(x * 0.006 + isl.seed, z * 0.006 - isl.seed, 4) * 0.28;
  const d = Math.hypot(lx, lz) / R + warp; // ~1 at the shoreline
  if (d > 2.4) return -Infinity;
  // Core profile: plateau-ish dome with beach shelf
  const t = Math.max(0, 1 - d);
  const dome = Math.pow(t, 1.4) * (3 - 2 * t);
  const detail = isl.kind === 'cay' || isl.kind === 'homestead'
    ? noise.fbm(x * 0.03, z * 0.03, 3) * 0.15
    : noise.ridged(x * 0.008 + isl.seed * 7, z * 0.008, 4) * 0.35 + noise.fbm(x * 0.05, z * 0.05, 3) * 0.08;
  const land = isl.peak * dome * (0.7 + detail);
  // Beach shelf: +1.2m plateau inland, gentle beach slope, then drop-off to seabed
  const shore = d < 1.25 ? 1.2 - (d - 0.88) * 14 : -4 - (d - 1.25) * 30;
  // Outside the coastline (d >= 1) the dome is 0, so max(land, shore) used to clamp the sea floor to y=0 (flat
  // terrain at sea level poking through wave troughs). Only let the land profile win inside the coastline.
  return d < 1 ? Math.max(land, Math.min(shore, 1.2)) : Math.min(shore, 1.2);
}

/** Terrain height at world (x,z). Ocean floor where no island. */
export function terrainHeight(x: number, z: number): number {
  let h = SEABED + noise.fbm(x * 0.002, z * 0.002, 3) * 6;
  for (const isl of ISLANDS) {
    const ih = islandHeight(isl, x, z);
    if (ih > h) h = ih;
  }
  return h;
}

export function islandAt(x: number, z: number, margin = 1.4): IslandDef | undefined {
  for (const isl of ISLANDS) {
    if (isl.radius > 0 && Math.hypot(x - isl.x, z - isl.z) < isl.radius * isl.stretch * margin) return isl;
  }
  return undefined;
}
