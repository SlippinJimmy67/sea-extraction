/**
 * OWNER: world / level-design worker.
 * Hand-authored, deterministic layouts for every named location (GDD §4): placed model pieces (manifest keys,
 * or `@`-prefixed procedural rock pieces built by the client), static collision (oriented boxes / ramps /
 * cylinders) for players, bullets and the camera, plus gameplay anchors: loot spots, bot spawns + patrols,
 * extraction points, ladders and homestead anchors.
 *
 * Pure function of shared/world.ts — runs identically on server and client.
 * Conventions: world metres, Y up. Piece `rotY` = three.js `rotation.y` (a model's +Z front faces
 * (sin rotY, cos rotY)). All layouts are authored in island-local coordinates (see world.ts toWorld).
 */
import { ISLANDS, HOLLOW_STAIR, islandById, terrainHeight as carvedHeight, terrainTopHeight, toWorld, type IslandDef } from './world';
import { caveRoofTop } from './sim/caveRoof'; // cave4
import { mulberry32 } from './rng';
/** cave4: ground for layout snapping: the mountain surface over The Hollow's cave (its roof), else the terrain. */
function terrainHeight(x: number, z: number): number { const r = caveRoofTop(x, z); return r > -Infinity ? r : carvedHeight(x, z); }
import { CAVE_PROPS, CAVE_CACHES, CAVE_BOTS, CAVE_BOXES, CAVE_LADDERS } from './cave'; // cave4

// ───────────────────────── public types ─────────────────────────
export type LootKind = 'crate' | 'military' | 'chest' | 'strongbox' | 'sack';
export type BotRole = 'deckhand' | 'gunner' | 'marksman' | 'captain';
export type SurfaceMat = 'wood' | 'stone' | 'metal' | 'rock' | 'sand' | 'canvas';

export interface PoiDef {
  id: string; name: string; islandId: string; tier: number;
  /** Representative centre (world). */
  x: number; z: number;
  kind: 'homestead' | 'village' | 'fort' | 'lighthouse' | 'wrecks' | 'rig' | 'cay' | 'hollow';
}

export interface PlacedPiece {
  /** Manifest asset key, or '@arch' | '@stack' | '@outcrop' | '@rubble' | '@waterfall' | '@tunnel' | '@lamp' (client-procedural). */
  key: string;
  x: number; y: number; z: number;
  rotY: number;
  /** Uniform scale (default 1). */
  scale: number;
  /** Extra vertical scale multiplier (default 1). */
  sy?: number;
  /** Visual-only tilt (rad, applied in order X then Z before yaw); colliders ignore tilt. */
  rotX?: number; rotZ?: number;
  poi: string;
  /** Deterministic per-piece variation seed. */
  seed: number;
}

export interface BoxCollider {
  shape: 'box';
  x: number; z: number; rot: number; hx: number; hz: number; y0: number; y1: number;
  /** Ramp: top surface height at local -hz (ya) and +hz (yb). y1 = max(ya, yb). */
  ramp?: [number, number];
  /** Top surface can be stood on. */
  walk: boolean;
  mat: SurfaceMat; poi: string;
}
export interface CylCollider {
  shape: 'cyl';
  x: number; z: number; r: number; y0: number; y1: number;
  walk: boolean; mat: SurfaceMat; poi: string;
}
export type StaticCollider = BoxCollider | CylCollider;

export interface LootSpot { id: string; poiId: string; x: number; y: number; z: number; tier: number; kind: LootKind; /** The layout places the container model here (cache()); plain loot() spots get theirs from the client. */ model?: boolean; }
export interface BotSpawn { poiId: string; x: number; y: number; z: number; role: BotRole; patrol?: [number, number][]; }
export interface ExtractPoint { id: string; islandId: string; x: number; y: number; z: number; radius: number; }
/** Climbable ladder: bottom (x, y0, z) to top y1; `face` = yaw the climber faces (toward the rungs). */
export interface Ladder { poi: string; x: number; z: number; y0: number; y1: number; face: number; }
export interface Homestead { islandId: string; stash: [number, number, number]; bench: [number, number, number, number]; dockEnd: [number, number, number]; mooring: [number, number, number]; }

// ───────────────────────── collider templates (model space, unscaled) ─────────────────────────
interface TBox { b: [number, number, number, number, number, number]; walk?: boolean; ramp?: [number, number]; mat?: SurfaceMat; }
interface TCyl { c: [number, number, number, number, number]; walk?: boolean; mat?: SurfaceMat; }
type Tpl = (TBox | TCyl)[];
const bx = (cx: number, cz: number, hx: number, hz: number, y0: number, y1: number, walk = false, mat: SurfaceMat = 'wood'): TBox => ({ b: [cx, cz, hx, hz, y0, y1], walk, mat });
const rp = (cx: number, cz: number, hx: number, hz: number, ya: number, yb: number, mat: SurfaceMat = 'stone'): TBox => ({ b: [cx, cz, hx, hz, Math.min(0, ya, yb), Math.max(ya, yb)], walk: true, ramp: [ya, yb], mat });
const cy = (cx: number, cz: number, r: number, y0: number, y1: number, walk = false, mat: SurfaceMat = 'wood'): TCyl => ({ c: [cx, cz, r, y0, y1], walk, mat });

/** Fort kit walls: walkway on top at y 7.0, crenellated parapet on the +x (outer) half. */
const fortWall = (hx: number, hz: number): Tpl => [bx(0, 0, hx, hz, 0, 7.0, true, 'stone'), bx(hx * 0.55, 0, hx * 0.45, hz, 7.0, 8.5, false, 'stone')];

const TEMPLATES: Record<string, Tpl> = {
  shack: [bx(0, 0, 1.6, 1.4, 0, 0.39, true), bx(0, -1.38, 1.6, 0.07, 0.36, 2.5), bx(-1.58, 0, 0.07, 1.4, 0.36, 2.5), bx(1.58, 0, 0.07, 1.4, 0.36, 2.5),
    bx(-0.7, 1.38, 0.9, 0.07, 0.36, 2.5), bx(1.35, 1.38, 0.25, 0.07, 0.36, 2.5), bx(0, 0.2, 1.85, 1.85, 2.55, 2.95, true, 'metal')],
  stilt_house: [bx(0, 0.8, 2.1, 2.6, 2.5, 2.64, true), bx(0, -1.8, 2.1, 0.07, 2.64, 5.0), bx(-2.1, 0, 0.07, 1.8, 2.64, 5.0), bx(2.1, 0, 0.07, 1.8, 2.64, 5.0),
    bx(-1.25, 1.8, 0.85, 0.07, 2.64, 5.0), bx(1.25, 1.8, 0.85, 0.07, 2.64, 5.0), bx(0, 0, 2.45, 2.1, 5.0, 6.1, false, 'metal')],
  water_tower: [cy(-2.6, -2.6, 0.35, 0, 11), cy(2.6, -2.6, 0.35, 0, 11), cy(2.6, 2.6, 0.35, 0, 11), cy(-2.6, 2.6, 0.35, 0, 11), bx(0, 0, 2.2, 2.2, 11, 11.2, true), cy(0, 0, 2.05, 11.2, 14.9)],
  lighthouse: [cy(0, 0, 3.2, 0, 1.0, true, 'stone'), cy(0, 0, 2.1, 1.0, 17.0, false, 'stone'), cy(0, 0, 2.3, 16.9, 17.25, true, 'metal'), cy(0, 0, 1.25, 17.25, 21.5, false, 'metal')],
  tower_wood: [bx(0, 0, 1.39, 1.39, 5.4, 5.55, true), bx(0, 1.39, 1.39, 0.06, 5.55, 6.6), bx(0, -1.39, 1.39, 0.06, 5.55, 6.6), bx(1.39, 0, 0.06, 1.39, 5.55, 6.6),
    bx(-1.39, -0.95, 0.06, 0.45, 5.55, 6.6), bx(-1.39, 0.95, 0.06, 0.45, 5.55, 6.6), cy(-1.35, -1.35, 0.13, 0, 5.4), cy(1.35, -1.35, 0.13, 0, 5.4), cy(-1.35, 1.35, 0.13, 0, 5.4), cy(1.35, 1.35, 0.13, 0, 5.4)],
  wall_stone: fortWall(1.275, 7.41),
  wall_stone_thick: fortWall(2.09, 7.28),
  wall_stone_corner: [bx(0, 0, 2.28, 2.28, 0, 7.0, true, 'stone')],
  wall_stone_gate: [bx(0, -2.6, 1.34, 1.1, 0, 7.0, true, 'stone'), bx(0, 2.6, 1.34, 1.1, 0, 7.0, true, 'stone'), bx(0, 0, 1.34, 1.5, 4.6, 7.0, true, 'stone')],
  wall_stone_stairs: [rp(0, -2.1, 1.77, 5.31, 0, 7.5), bx(0, 5.31, 1.77, 2.1, 0, 7.5, true, 'stone')],
  wall_stone_walkway: [bx(0, 0, 1.68, 7.28, 4.6, 7.5, true, 'stone'), bx(0, -6.7, 1.68, 0.6, 0, 4.6, false, 'stone'), bx(0, -2.3, 1.68, 0.5, 0, 4.6, false, 'stone'),
    bx(0, 2.3, 1.68, 0.5, 0, 4.6, false, 'stone'), bx(0, 6.7, 1.68, 0.6, 0, 4.6, false, 'stone')],
  tower_stone: [cy(0, 0, 7.6, 0, 12.0, true, 'stone')],
  dock: [bx(0, 0, 1.245, 1.758, -0.3, 0.2, true)], dock_b: [bx(0, 0, 1.25, 1.7, -0.3, 0.2, true)], dock_end: [bx(0, 0, 1.23, 1.58, -0.3, 0.2, true)],
  boardwalk: [bx(0, 0, 1.1, 2.0, -0.3, 0, true)],
  freighter_bow: [
    bx(0, 12.6, 5.3, 12.3, 0, 0.92, true, 'metal'), // tank top
    bx(-5.45, 10, 0.12, 10, 0, 8, false, 'metal'), bx(5.45, 4, 0.12, 4, 0, 8, false, 'metal'), bx(5.45, 11.25, 0.12, 3.25, 4.6, 8, false, 'metal'), bx(5.45, 17.25, 0.12, 2.75, 0, 8, false, 'metal'),
    bx(0, 26.5, 4.2, 6, 0, 10.4, true, 'metal'), // tapered bow + forecastle (approx.)
    bx(0, 2.4, 5.4, 0.6, 7.86, 8.0, true, 'metal'), bx(0, 12.5, 5.4, 1.5, 7.86, 8.0, true, 'metal'), bx(0, 22.75, 5.4, 1.25, 7.86, 8.0, true, 'metal'),
    bx(-4.45, 7, 0.95, 4, 7.86, 8.0, true, 'metal'), bx(4.45, 7, 0.95, 4, 7.86, 8.0, true, 'metal'), bx(-4.45, 17.75, 0.95, 3.75, 7.86, 8.0, true, 'metal'), bx(4.45, 17.75, 0.95, 3.75, 7.86, 8.0, true, 'metal'),
    bx(-3.0, 12.5, 2.3, 0.08, 0.9, 7.86, false, 'metal'), bx(3.0, 12.5, 2.3, 0.08, 0.9, 7.86, false, 'metal'), bx(0, 12.5, 0.7, 0.08, 3.4, 7.86, false, 'metal'),
    bx(3.5, 7, 0.1, 4, 8, 8.9, false, 'metal'), bx(-3.5, 7, 0.1, 4, 8, 8.9, false, 'metal'), bx(0, 11, 3.6, 0.1, 8, 8.9, false, 'metal'), bx(0.6, 3, 3.0, 0.1, 8, 8.9, false, 'metal'),
    bx(3.5, 17.75, 0.1, 3.75, 8, 8.9, false, 'metal'), bx(-3.5, 17.75, 0.1, 3.75, 8, 8.9, false, 'metal'), bx(0, 14, 3.6, 0.1, 8, 8.9, false, 'metal'), bx(0, 21.5, 3.6, 0.1, 8, 8.9, false, 'metal'),
    rp(-3, 6.9, 0.5, 3.7, 8, 0.9, 'metal'), // stair in hold 1 (top at the aft end)
    bx(2.2, 6.5, 1.25, 3.05, 0.9, 3.6, true, 'metal'), // fallen container
    cy(0, 12.6, 0.36, 8, 20, false, 'metal'),
  ],
  freighter_stern: [bx(0, -13.5, 5.5, 13.5, 0, 8, true, 'metal'), bx(0, -17.5, 5.1, 5.5, 8, 16.4, true, 'metal')],
  wreck_hull: [bx(1.6, 1, 2.2, 5.5, 0, 2.8, false, 'wood')],
  rig_column: [cy(0, 0, 1.3, 0, 12, false, 'metal')],
  rig_girder: [bx(0, 0, 9, 0.4, -1.4, 0, true, 'metal')],
  rig_deck: [bx(0, 0, 3, 3, -0.42, 0, true, 'metal')],
  rig_derrick: [bx(0, 0, 4.6, 4.6, 0, 1.2, true, 'metal'), bx(-2.6, 3.0, 1.5, 1.2, 1.2, 3.8, true, 'metal'),
    cy(-3.5, -3.5, 0.2, 1.2, 30), cy(3.5, -3.5, 0.2, 1.2, 30), cy(3.5, 3.5, 0.2, 1.2, 30), cy(-3.5, 3.5, 0.2, 1.2, 30)],
  rig_helipad: [cy(0, 0, 9.4, -0.3, 0, true, 'metal')],
  rig_module: [bx(0, 0, 4.55, 3.05, 0, 3.25, true, 'metal')],
  rig_tank: [bx(0.07, 0, 2.5, 1.0, 0, 2.3, false, 'metal')],
  rig_crane: [cy(0, 0, 0.6, 0, 1.6, false, 'metal'), bx(0, -0.2, 0.8, 0.9, 1.6, 3.0, true, 'metal')],
  rig_stairs: [rp(0, -1.84, 0.5, 1.84, 3.0, 0, 'metal')],
  rig_railing: [bx(0, 0, 1.5, 0.04, 0, 1.1, false, 'metal')],
  rig_landing: [bx(0, 0, 5, 1.6, -0.4, 0, true, 'metal')],
  rig_pipes: [bx(0, 0, 3, 0.9, 0, 1.9, false, 'metal')],
  rig_scaffold: [bx(0, 0, 1.56, 1.56, 2.95, 3.05, true, 'metal')],
  container: [bx(0, 0, 1.22, 3.05, 0, 2.6, true, 'metal')],
  stone_house: [bx(0, -2.25, 3, 0.25, 0, 3.2, false, 'stone'), bx(-2.75, 0, 0.25, 2.5, 0, 3.2, false, 'stone'), bx(2.75, 0, 0.25, 2.5, 0, 2.56, false, 'stone'),
    bx(-2.4, 2.25, 0.6, 0.25, 0, 3.2, false, 'stone'), bx(1.2, 2.25, 1.8, 0.25, 0, 3.2, false, 'stone'), bx(-1.2, 2.25, 0.6, 0.25, 2.3, 3.2, false, 'stone'), bx(0, 0, 3.25, 2.8, 3.2, 4.6, false, 'metal')],
  adit_frame: [bx(-1.75, -2.4, 0.13, 2.6, 0, 3.5), bx(1.75, -2.4, 0.13, 2.6, 0, 3.5), bx(0, -2.4, 1.85, 2.6, 3.4, 3.7), bx(0, -5.0, 1.8, 0.08, 0, 3.6, false, 'rock')],
  hoist: [bx(0, 0.6, 1.7, 1.4, 0, 0.1, true)],
  timber_frame: [cy(-1.2, 0, 0.15, 0, 4.2), cy(1.2, 0, 0.15, 0, 4.2)],
  palisade: [bx(0, 0, 2.0, 0.17, 0, 2.6)],
  sandbag_wall: [bx(0, 0, 1.5, 0.3, 0, 0.95, true, 'sand')],
  stone_steps: [rp(0, -1.8, 1.2, 1.8, 2.4, 0)],
  cave_mouth: [bx(0, -3.0, 2.3, 0.1, 0, 5.2, false, 'rock'), bx(-2.4, -0.2, 0.3, 3, 0, 5.4, false, 'rock'), bx(2.4, -0.2, 0.3, 3, 0, 5.4, false, 'rock')],
  crate_wood: [bx(0, 0, 0.58, 0.27, 0, 0.46, true)], crate_wood_small: [bx(0, 0, 0.41, 0.2, 0, 0.35, true)],
  crate_military: [bx(0, 0, 0.62, 0.26, 0, 0.46, true, 'metal')], crate_ammo: [bx(0, 0, 0.41, 0.27, 0, 0.3, true, 'metal')],
  chest: [bx(0, 0, 0.48, 0.26, 0, 0.62, true)],
  barrel: [cy(0, 0, 0.37, 0, 0.87, true)], oil_drum: [cy(0, 0, 0.28, 0, 0.88, true, 'metal')], oil_drum_blue: [cy(0, 0, 0.32, 0, 0.93, true, 'metal')],
  workbench: [bx(0, 0.05, 1.0, 0.45, 0, 0.95, true)], table_wood: [bx(0, 0, 0.57, 0.35, 0, 0.8, true)],
  generator: [bx(0, 0, 0.41, 0.28, 0, 0.58, true, 'metal')], tool_cart: [bx(0, 0, 0.64, 0.38, 0, 0.96, false, 'metal')],
  fence_wood: [bx(0, 0, 1.5, 0.07, 0, 1.15)], lantern_post: [cy(0, 0, 0.09, 0, 2.4)],
  mine_cart: [bx(0, 0, 0.5, 0.75, 0, 1.1, true, 'metal')],
  // client-procedural rocks: unit radius 1; stack unit height 2, outcrop 1, rubble 0.6
  '@lamp': [], '@drift': [],
  '@stack': [cy(0, 0, 0.85, 0, 2.0, true, 'rock')], '@outcrop': [cy(0, 0, 0.8, 0, 1.0, true, 'rock')], '@rubble': [cy(0, 0, 0.9, 0, 0.6, true, 'rock')],
  // sea arch legs: solid rock from the opening (|x| > 12.5) out to the cliffs, full height (see client archGeo)
  '@arch': [bx(-24, 0, 11.5, 9, -7, 28, false, 'rock'), bx(24, 0, 11.5, 9, -7, 28, false, 'rock')],
  '@tunnel': [bx(-12, 0, 2.2, 21, -6, 20, false, 'rock'), bx(12, 0, 2.2, 21, -6, 20, false, 'rock')],
};

TEMPLATES.stilt_house_b = TEMPLATES.stilt_house; TEMPLATES.stilt_house_c = TEMPLATES.stilt_house;

// ───────────────────────── outputs ─────────────────────────
export const POIS: PoiDef[] = [];
export const POI_PIECES: PlacedPiece[] = [];
export const LOOT_SPOTS: LootSpot[] = [];
const PIECE_COLS = new Map<PlacedPiece, [number, number]>();
const PIECE_LOOT = new Map<PlacedPiece, number>();
export const BOT_SPAWNS: BotSpawn[] = [];
export const EXTRACT_POINTS: ExtractPoint[] = [];
export const LADDERS: Ladder[] = [];
export const HOMESTEADS: Homestead[] = [];
/** Circles kept clear of vegetation/rocks by shared/scatter.ts (world x, z, radius). */
export const POI_CLEARINGS: [number, number, number][] = [];
const COLLIDERS: StaticCollider[] = [];

// ───────────────────────── layout builder ─────────────────────────
interface PutOpts {
  /** absolute world y of the piece origin (else snapped to the ground) */
  y?: number; dy?: number;
  /** ground snapping over the collider footprint: 'avg' (default), 'min' (stilts/posts reach the ground), 'max' */
  ground?: 'avg' | 'min' | 'max';
  s?: number; sy?: number; rx?: number; rz?: number;
  noCol?: boolean;
  /** clear vegetation in this radius (default: from the footprint) */
  clear?: number;
}
const TAU = Math.PI * 2;

class Site {
  readonly cos: number; readonly sin: number; private k = 0; private n = 0;
  constructor(readonly poi: string, readonly ox: number, readonly oz: number, readonly rot: number, readonly rnd = mulberry32(hashId(poi))) {
    this.cos = Math.cos(rot); this.sin = Math.sin(rot);
  }
  static island(poi: string, isl: IslandDef): Site { return new Site(poi, isl.x, isl.z, isl.rot); }
  /** island-local -> world */
  w(lx: number, lz: number): [number, number] { return [this.ox + lx * this.cos - lz * this.sin, this.oz + lx * this.sin + lz * this.cos]; }
  /** local yaw -> world yaw (three.js rotation.y) */
  yaw(r: number): number { return r - this.rot; }
  ground(lx: number, lz: number): number { const [x, z] = this.w(lx, lz); return terrainHeight(x, z); }
  put(key: string, lx: number, lz: number, rot = 0, o: PutOpts = {}): PlacedPiece {
    const [x, z] = this.w(lx, lz); const rotY = this.yaw(rot); const s = o.s ?? 1; const sy = o.sy ?? 1;
    const tpl = TEMPLATES[key];
    const ext = footprint(tpl);
    let y: number;
    if (o.y !== undefined) y = o.y;
    else {
      const c = Math.cos(rotY), sn = Math.sin(rotY); const hs: number[] = [terrainHeight(x, z)];
      for (const [px, pz] of [[-ext[0], -ext[1]], [ext[0], -ext[1]], [ext[0], ext[1]], [-ext[0], ext[1]]]) hs.push(terrainHeight(x + (px * c + pz * sn) * s, z + (-px * sn + pz * c) * s));
      const mode = o.ground ?? 'avg';
      y = mode === 'min' ? Math.min(...hs) : mode === 'max' ? Math.max(...hs) : hs.reduce((a, b) => a + b, 0) / hs.length;
    }
    y += o.dy ?? 0;
    const p: PlacedPiece = { key, x, y, z, rotY, scale: s, poi: this.poi, seed: (hashId(this.poi) + this.k++ * 7919) >>> 0 };
    if (sy !== 1) p.sy = sy; if (o.rx) p.rotX = o.rx; if (o.rz) p.rotZ = o.rz;
    POI_PIECES.push(p);
    const c0 = COLLIDERS.length;
    if (tpl && !o.noCol) addTemplate(tpl, x, y, z, rotY, s, sy, this.poi);
    PIECE_COLS.set(p, [c0, COLLIDERS.length]);
    const cr = o.clear ?? (tpl ? Math.hypot(ext[0], ext[1]) * s + 0.6 : 0);
    if (cr > 0) POI_CLEARINGS.push([x, z, cr]);
    return p;
  }
  /** Pieces along a line a->b at `step` spacing (piece +Z along the line, or +X with alongX). */
  run(key: string, a: [number, number], b: [number, number], step: number, o: PutOpts & { alongX?: boolean; skip?: number[] } = {}): void {
    const dx = b[0] - a[0], dz = b[1] - a[1]; const L = Math.hypot(dx, dz); const n = Math.max(1, Math.round(L / step));
    const r = Math.atan2(-dz, dx); // local yaw with +X along the line... (+Z along the line = r + PI/2)
    for (let i = 0; i < n; i++) {
      if (o.skip?.includes(i)) continue;
      const t = (i + 0.5) / n;
      this.put(key, a[0] + dx * t, a[1] + dz * t, o.alongX ? r : r + Math.PI / 2, o);
    }
  }
  loot(lx: number, lz: number, tier: number, kind: LootKind, y?: number): void {
    const [x, z] = this.w(lx, lz);
    LOOT_SPOTS.push({ id: `${this.poi}_${this.n++}`, poiId: this.poi, x: r2(x), y: r2(y ?? terrainHeight(x, z)), z: r2(z), tier, kind });
  }
  /** Loot spot with its container model placed (crate / military crate / chest / strongbox / sack). */
  cache(lx: number, lz: number, rot: number, tier: number, kind: LootKind, y?: number): void {
    const key = kind === 'crate' ? 'crate_wood' : kind === 'military' ? 'crate_military' : kind === 'sack' ? 'loot_sack' : kind === 'strongbox' ? 'crate_ammo' : 'chest';
    const p = this.put(key, lx, lz, rot, y !== undefined ? { y } : {});
    PIECE_LOOT.set(p, LOOT_SPOTS.length);
    LOOT_SPOTS.push({ id: `${this.poi}_${this.n++}`, poiId: this.poi, x: r2(p.x), y: r2(p.y), z: r2(p.z), tier, kind, model: true });
  }
  bot(role: BotRole, lx: number, lz: number, patrol?: [number, number][], y?: number): void {
    const [x, z] = this.w(lx, lz);
    BOT_SPAWNS.push({ poiId: this.poi, x: r2(x), y: r2(y ?? terrainHeight(x, z)), z: r2(z), role, patrol: patrol?.map(([a, b]) => { const [px, pz] = this.w(a, b); return [r2(px), r2(pz)] as [number, number]; }) });
  }
  ladder(lx: number, lz: number, y0: number, y1: number, faceLocal: number): void {
    const [x, z] = this.w(lx, lz); LADDERS.push({ poi: this.poi, x: r2(x), z: r2(z), y0, y1, face: this.yaw(faceLocal) });
  }
  box(lx: number, lz: number, rot: number, hx: number, hz: number, y0: number, y1: number, walk: boolean, mat: SurfaceMat, ramp?: [number, number]): void {
    const [x, z] = this.w(lx, lz);
    COLLIDERS.push({ shape: 'box', x, z, rot: this.yaw(rot), hx, hz, y0, y1, walk, mat, poi: this.poi, ...(ramp ? { ramp } : {}) });
  }
  r(): number { return this.rnd(); }
}

function hashId(s: string): number { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
const r2 = (v: number) => Math.round(v * 100) / 100;
/** Facing yaw for a model whose +Z should point along local direction (dx, dz). */
const face = (dx: number, dz: number) => Math.atan2(dx, dz);
/** Yaw for a model whose long +X axis should run along local direction (dx, dz). */
const alongX = (dx: number, dz: number) => Math.atan2(-dz, dx);

export function footprintOf(key: string): [number, number] { return footprint(TEMPLATES[key]); }
function footprint(tpl: Tpl | undefined): [number, number] {
  if (!tpl) return [0.4, 0.4];
  let mx = 0.3, mz = 0.3;
  for (const t of tpl) {
    if ('b' in t) { mx = Math.max(mx, Math.abs(t.b[0]) + t.b[2]); mz = Math.max(mz, Math.abs(t.b[1]) + t.b[3]); }
    else { mx = Math.max(mx, Math.abs(t.c[0]) + t.c[2]); mz = Math.max(mz, Math.abs(t.c[1]) + t.c[2]); }
  }
  return [mx, mz];
}

function addTemplate(tpl: Tpl, px: number, py: number, pz: number, rotY: number, s: number, sy: number, poi: string): void {
  const c = Math.cos(rotY), sn = Math.sin(rotY);
  for (const t of tpl) {
    if ('b' in t) {
      const [cx, cz, hx, hz, y0, y1] = t.b;
      const col: BoxCollider = { shape: 'box', x: px + (cx * c + cz * sn) * s, z: pz + (-cx * sn + cz * c) * s, rot: rotY, hx: hx * s, hz: hz * s,
        y0: py + y0 * s * sy, y1: py + y1 * s * sy, walk: !!t.walk, mat: t.mat ?? 'wood', poi };
      if (t.ramp) col.ramp = [py + t.ramp[0] * s * sy, py + t.ramp[1] * s * sy];
      COLLIDERS.push(col);
    } else {
      const [cx, cz, r, y0, y1] = t.c;
      COLLIDERS.push({ shape: 'cyl', x: px + (cx * c + cz * sn) * s, z: pz + (-cx * sn + cz * c) * s, r: r * s, y0: py + y0 * s * sy, y1: py + y1 * s * sy, walk: !!t.walk, mat: t.mat ?? 'wood', poi });
    }
  }
}

function addPoi(id: string, name: string, islandId: string, tier: number, kind: PoiDef['kind'], x: number, z: number): void {
  POIS.push({ id, name, islandId, tier, kind, x: r2(x), z: r2(z) });
}

// ───────────────────────── Homesteads (8) ─────────────────────────
function buildHomestead(isl: IslandDef, i: number): void {
  const S = Site.island(isl.id, isl); const s = i % 2 ? -1 : 1; // cove side (local z sign)
  addPoi(isl.id, isl.name, isl.id, 0, 'homestead', isl.x, isl.z);
  const deck = 1.45; const cz = 18 * s;
  // dock: from the beach out across the cove (opens to the sea on +x), T-head at the end
  S.run('boardwalk', [23, cz], [43, cz], 4, { y: deck });
  S.put('boardwalk', 45.1, cz, 0, { y: deck }); S.put('boardwalk', 45.1, cz - 4 * s, 0, { y: deck });
  S.put('dock_posts', 46.7, cz - 2 * s, Math.PI / 2, { y: deck - 0.3, noCol: true });
  S.put('lantern_post', 46.1, cz + 1.4 * s, -Math.PI / 2, { y: deck });
  S.put('rope_coil', 44.2, cz - 0.7 * s, 0, { y: deck }); S.put('net_pile', 31, cz + 0.4 * s, 0.6, { y: deck, noCol: true });
  S.put('crate_wood_small', 39.5, cz - 0.6 * s, 0.2, { y: deck }); S.put('barrel', 40.6, cz - 0.6 * s, 0, { y: deck });
  S.put('dinghy', 41, cz + 3.4 * s, Math.PI / 2 + 0.1, { y: -0.12, noCol: true });
  S.put('tarp_camp', 20.5, cz + 3.5 * s, face(1, 0)); S.put('fence_rope', 19, cz - 3.5 * s, alongX(1, 0.2)); S.put('net_pile', 18.5, cz - 2.6 * s, 1.4, { noCol: true });
  EXTRACT_POINTS.push({ id: `extract_${isl.id}`, islandId: isl.id, ...xyz(S, 44, cz - 1.5 * s, deck), radius: 6 });
  // yard on the base pad: shack + stash, workbench under a tarp, fire pit, lookout on the knoll, fence + sandbags
  S.put('shack', -12, -6 * s, face(1, 0.4 * s));
  S.put('chest', -14.4, -1.6 * s, face(1, 0));
  S.put('workbench', 2, 9 * s, face(-0.2, -s));
  S.put('tarp_camp', 2, 10 * s, face(-0.2, -s), { noCol: true });
  S.put('toolbox', 3.1, 8.7 * s, 0.4, { y: S.ground(2, 9 * s) + 0.95 });
  S.put('campfire', 2, -3 * s, 0);
  S.put('lantern_post', -7.6, -3.4 * s, face(1, 0)); S.put('lantern_post', 12, 8 * s, face(-1, 0));
  S.put('crate_wood', -15, -10 * s, 0.4); S.put('barrel', -16.2, -8.8 * s, 0); S.put('oil_drum_blue', -15.6, -11.4 * s, 0);
  S.put('generator', -9, -12.5 * s, 1.2); S.put('jerrycan', -8.2, -13 * s, 0.4);
  S.put('tower_wood', -28, 10 * s, face(1, 0)); S.ladder(-30.2, 10 * s, S.ground(-30, 10 * s), S.ground(-30, 10 * s) + 6.4, Math.PI / 2);
  for (let k = 0; k < 7; k++) { const a = Math.PI * (0.58 + k * 0.12) * 1; const ax = Math.cos(a), az = -Math.sin(a) * s; S.put('fence_wood', -6 + ax * 17, az * 17, alongX(-az, ax)); }
  S.put('sandbag_wall', 16, -5 * s, face(1, -0.3 * s)); S.put('sandbag_wall', 17, 1.5 * s, face(1, 0.2 * s));
  S.put('lantern_post', 21.5, cz - 1.8 * s, face(1, 0), {});
  const stash = xyz(S, -14.4, -1.6 * s);
  const bench = xyz(S, 2, 9 * s);
  const moor = xyz(S, 41, cz + 3.4 * s, 0);
  HOMESTEADS.push({ islandId: isl.id, stash: [stash.x, stash.y, stash.z], bench: [bench.x, bench.y, bench.z, S.yaw(face(-0.2, -s))], dockEnd: [r2(S.w(45.1, cz)[0]), deck, r2(S.w(45.1, cz)[1])], mooring: [moor.x, 0, moor.z] });
}
function xyz(S: Site, lx: number, lz: number, y?: number): { x: number; y: number; z: number } { const [x, z] = S.w(lx, lz); return { x: r2(x), y: r2(y ?? terrainHeight(x, z)), z: r2(z) }; }

// ───────────────────────── Saltmarsh Village ─────────────────────────
function buildVillage(isl: IslandDef): void {
  const S = Site.island('village', isl);
  addPoi('village', isl.name, isl.id, 2, 'village', ...S.w(0, 0));
  const D = 1.3; // boardwalk deck height
  let hk = 0;
  // three hull/roof variants, five sizes, and nothing quite plumb: each house settles a little on its stilts
  const HV = ['stilt_house', 'stilt_house_b', 'stilt_house_c', 'stilt_house_b', 'stilt_house', 'stilt_house_c', 'stilt_house_b'];
  const house = (lx: number, lz: number, r: number) => {
    const k = hk++; const sc = [1, 1.12, 0.94, 1.06, 0.9][k % 5]; const off = 3.4 * (sc - 1);
    S.put(HV[k % HV.length], lx - Math.sin(r) * off, lz - Math.cos(r) * off, r + ((k * 37) % 7 - 3) * 0.012, { y: D - 2.64 * sc, s: sc, rx: ((k * 53) % 5 - 2) * 0.008, rz: ((k * 29) % 5 - 2) * 0.01 });
  };
  // spine: village square (north shore) -> out over the lagoon
  S.run('boardwalk', [2, -2], [2, 22], 4, { y: D });
  // east & west arms along z = 22
  S.run('boardwalk', [4.2, 22], [44, 22], 4, { y: D, alongX: false });
  S.run('boardwalk', [-0.2, 22], [-56, 22], 4, { y: D });
  // branches to houses
  S.run('boardwalk', [-24, 20], [-24, 6], 4, { y: D }); S.run('boardwalk', [24, 20], [24, 8], 4, { y: D });
  S.run('boardwalk', [-44, 24], [-44, 32], 4, { y: D });
  // houses: doors (+Z) toward the walk they hang off
  house(-24, 2.6, 0); house(-34, 17.5, 0); house(-14, 17.5, 0); house(-50, 17.5, 0); house(-44, 35.4, Math.PI);
  house(24, 4.6, 0); house(14, 26.5, Math.PI); house(34, 26.5, Math.PI); house(-24, 26.5, Math.PI); house(44, 17.5, 0);
  // two older houses up on the north shore (floor reached by their ladders)
  const shore = (lx: number, lz: number, r: number) => { const p = S.put('stilt_house', lx, lz, r, { ground: 'min', dy: -0.25 }); S.ladder(...pointFrom(lx, lz, r, 1.5, 3.9), p.y, p.y + 2.64, r + Math.PI); return p.y + 2.64; };
  const fl1 = shore(-40, -14, 0.3); shore(46, -12, -0.4);
  // landmark: the old water tower with its radio mast on the north shore, the village's silhouette from the sea
  S.put('water_tower', -30, -33, 0.35);
  // lagoon end platform + moored boats
  S.put('boardwalk', -58.2, 22, 0, { y: D }); S.put('boardwalk', -58.2, 26, 0, { y: D });
  S.put('dinghy', -61.5, 25, 0.1, { y: -0.12, noCol: true }); S.put('dinghy', 6, 12, 0.05, { y: -0.12, noCol: true });
  S.put('boat_raft', 47.5, 24.5, Math.PI / 2 + 0.2, { y: 0, noCol: true }); S.put('boat_skiff', -2, 30, -1.3, { y: 0, noCol: true });
  S.put('net_pile', -56.5, 21, 0.3, { y: D, noCol: true }); S.put('rope_coil', 38, 21.4, 0, { y: D });
  for (const [x, z] of [[2, 3], [2, 20], [-30, 22.9], [30, 22.9]] as [number, number][]) S.put('lantern_post', x + 1.2, z, face(-1, 0), { y: D });
  // village square on the north shore: drying racks, nets, a market tarp, campfire
  S.put('tarp_camp', 12, -20, face(0, 1)); S.put('tarp_camp', -6, -24, face(0.4, 1));
  S.put('campfire', 2, -16, 0); S.put('table_wood', 10, -16, 0.3); S.put('net_pile', -2, -28, 0.8, { noCol: true });
  S.put('fence_wood', 22, -14, face(1, 0)); S.put('fence_wood', 22, -17, face(1, 0)); S.put('fence_rope', -18, -10, 0.4, {});
  S.put('shack', 18, -28, face(-0.5, 1)); S.put('shack', -14, -30, face(0.6, 1)); S.put('shack', 30, -22, face(-1, 0.4));
  S.put('fence_rope', -4, -10, alongX(1, 0.1)); S.put('fence_rope', -7.5, -10.4, alongX(1, 0.1)); S.put('net_pile', -6, -8.5, 0.2, { noCol: true });
  S.put('tower_wood', -26, 48, face(0, 1)); S.ladder(-28.2, 48, S.ground(-28, 48), S.ground(-28, 48) + 6.4, Math.PI / 2);
  for (const [x, z] of [[-10, 34], [10, 36], [-36, 8], [52, 30]] as [number, number][]) S.put('dock_posts', x, z, 0.3 + x * 0.01, { y: D - 0.3, noCol: true, clear: 0 });
  S.put('buoy', -40, 62, 0, { y: -0.3, noCol: true }); S.put('buoy', -34, 70, 0, { y: -0.3, noCol: true });
  S.put('barrel', 14, -26, 0); S.put('barrel', 15, -26.6, 0); S.put('crate_wood', 13, -27.5, 0.3);
  // loot: houses + square
  S.cache(-24.6, 3.2, 0.2, 2, 'crate', D); S.cache(-34, 16.4, 0, 2, 'sack', D); S.cache(24.5, 5.6, 0, 2, 'crate', D); S.cache(14, 27.6, 0, 2, 'chest', D);
  S.cache(-44, 34.6, 0.5, 2, 'sack', D); S.cache(44.5, 16.6, 0, 2, 'crate', D); S.cache(-40, -14, 0.3, 2, 'chest', fl1); S.cache(4, -18, 1.2, 1, 'crate');
  // pirate garrison on the eastern rise: palisade ring, watchtower, sandbag nest, hut
  const G: [number, number] = [125, 8];
  for (let k = 0; k < 17; k++) {
    if (k >= 8 && k <= 9) continue; // gate gap facing the village (west)
    const a = (k / 17) * TAU; const R = 11;
    S.put('palisade', G[0] + Math.cos(a) * R, G[1] + Math.sin(a) * R, alongX(-Math.sin(a), Math.cos(a)));
  }
  S.put('tower_wood', G[0] + 5, G[1] - 5, face(-1, 0)); S.ladder(G[0] + 5 - 2.0, G[1] - 5, S.ground(G[0] + 3, G[1] - 5), S.ground(G[0] + 3, G[1] - 5) + 6.4, Math.PI / 2);
  S.put('shack', G[0] + 4, G[1] + 5, face(-1, -0.2));
  S.put('sandbag_wall', G[0] - 9, G[1] - 3, face(-1, 0)); S.put('sandbag_wall', G[0] - 8, G[1] + 4, face(-1, 0.3));
  S.put('campfire', G[0] - 2, G[1] + 1, 0); S.put('tarp_camp', G[0] - 4, G[1] - 6, face(0, 1));
  S.put('crate_military', G[0] + 1, G[1] + 8, 0.2); S.put('oil_drum', G[0] + 7.5, G[1] + 1, 0); S.put('oil_drum', G[0] + 8.2, G[1] + 1.6, 0);
  S.cache(G[0] + 4, G[1] + 5, 0, 3, 'military', S.ground(G[0] + 4, G[1] + 5) + 0.39); S.cache(G[0] - 3.5, G[1] - 6, 0.3, 2, 'strongbox');
  S.bot('captain', G[0] + 2, G[1] + 2, [[G[0] + 2, G[1] + 2], [G[0] - 6, G[1]], [G[0] + 1, G[1] - 7]]);
  S.bot('marksman', G[0] + 5, G[1] - 5, undefined, S.ground(G[0] + 5, G[1] - 5) + 5.55);
  S.bot('gunner', G[0] - 8, G[1] + 1, [[G[0] - 8, G[1] + 1], [G[0] - 20, G[1] + 4]]);
  S.bot('deckhand', 2, 10, [[2, 0], [2, 21], [-30, 22], [30, 22]], D);
  S.bot('deckhand', -40, 22, [[-56, 22], [-10, 22]], D);
  S.bot('gunner', 8, -18, [[8, -18], [-10, -22], [20, -12]]);
}

// ───────────────────────── Fort Calloway ─────────────────────────
function buildFort(isl: IslandDef): void {
  const S = Site.island('fort', isl);
  const C: [number, number] = [22, -4]; const H = 19.5; // half side (wall centre lines)
  addPoi('fort', isl.name, isl.id, 3, 'fort', ...S.w(C[0], C[1]));
  const y0 = 19; // pad height
  const P = (dx: number, dz: number): [number, number] => [C[0] + dx, C[1] + dz];
  // corner towers (scaled bastions)
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) S.put('tower_stone', ...P(sx * H, sz * H), 0.4 + sx * 0.3 + sz, { s: 0.6, y: y0 - 0.4 });
  // west: gate in the middle (faces the beach approach), walls either side. Wall local +X = outside.
  const W = Math.PI, E = 0, N = Math.PI / 2, So = -Math.PI / 2;
  S.put('wall_stone_gate', ...P(-H, 0), W, { y: y0 - 0.2 });
  S.put('wall_stone', ...P(-H, -11.1), W, { y: y0 - 0.2 }); S.put('wall_stone', ...P(-H, 11.1), W, { y: y0 - 0.2 });
  // north: one intact wall, one breached (stub + rubble)
  S.put('wall_stone', ...P(-7.4, -H), N, { y: y0 - 0.2 });
  S.put('wall_stone', ...P(7.4, -H), N, { y: y0 - 0.2, sy: 0.32, noCol: true }); S.box(...P(7.4, -H), N, 1.3, 7.4, y0 - 0.2, y0 + 2.5, true, 'stone');
  S.put('@rubble', ...P(6, -H + 4), 0.3, { s: 2.2, y: y0 - 0.2 }); S.put('@rubble', ...P(10, -H - 4), 1.1, { s: 2.6 }); S.put('@rubble', ...P(3, -H - 2), 2.0, { s: 1.6 });
  // east (sea side): arcaded walkway walls, read from the sea
  S.put('wall_stone_walkway', ...P(H, -7.4), E, { y: y0 - 0.2 }); S.put('wall_stone_walkway', ...P(H, 7.4), E, { y: y0 - 0.2 });
  // south: wall + one breach low enough to vault (sy 0.18) + rubble
  S.put('wall_stone', ...P(-7.4, H), So, { y: y0 - 0.2 });
  S.put('wall_stone_thick', ...P(7.4, H), So, { y: y0 - 0.2 });
  // ramps up to the wall walks (inside faces)
  S.put('wall_stone_stairs', ...P(-5, H - 3.1), Math.PI / 2, { y: y0 - 0.2 });
  S.put('wall_stone_stairs', ...P(-H + 3.1, -11.6), Math.PI, { y: y0 - 0.2 });
  // real treads on the wall-walk ramps: two flights of worn stone steps laid over each ramp (visual; the ramp collider
  // under them is the walking surface)
  for (const [sx, sz, r] of [[...P(-5, H - 3.1), Math.PI / 2], [...P(-H + 3.1, -11.6), Math.PI]] as [number, number, number][]) {
    for (let k = 0; k < 2; k++) {
      const lz = -7.41 + 5.31 * k;
      S.put('stone_steps', sx + lz * Math.sin(r), sz + lz * Math.cos(r), r + Math.PI, { y: y0 - 0.2 + 3.75 * k - 0.04, s: 1.475, sy: 1.06, noCol: true, clear: 0 });
    }
  }
  // the yard is a ruin people still use: fallen masonry along the wall feet, a cart and stacked stores for cover,
  // a broken awning frame, scattered planks
  for (const [dx, dz, sc, r] of [[-15.5, 8, 1.7, 0.4], [4.5, -16.2, 1.4, 1.9], [15.8, 14.5, 1.9, 2.7], [-6, -16.4, 1.2, 0.8], [-16, -4, 1.1, 3.6], [11, 16.5, 1.3, 5.0]] as [number, number, number, number][]) {
    S.put('@rubble', ...P(dx, dz), r, { s: sc, y: y0 - 0.15 });
  }
  S.put('mine_cart', ...P(-3, 2.5), 0.65, { y: y0, rz: 0.08 });
  S.put('crate_wood', ...P(4.5, -4), 0.3, { y: y0 }); S.put('crate_wood_small', ...P(4.4, -4.1), 1.1, { y: y0 + 0.46 }); S.put('crate_wood', ...P(5.6, -2.9), 1.6, { y: y0 });
  S.put('barrel', ...P(-3.6, -14.2), 0, { y: y0 }); S.put('barrel', ...P(-2.8, -14.8), 0, { y: y0 }); S.put('oil_drum', ...P(-4.4, -15), 0, { y: y0, rz: 1.45, noCol: true });
  S.put('timber_frame', ...P(-1.5, -7), 0.2, { y: y0, rz: 0.12 });
  for (const [dx, dz, r] of [[6, 12.5, 0.4], [-10, 8.5, 2.2], [-1, -9, 1.2]] as [number, number, number][]) S.put('wreck_debris', ...P(dx, dz), r, { y: y0 + 0.02, noCol: true, clear: 0 });
  // courtyard: captain's quarters, powder store, barracks tarps, well-worn yard
  S.put('stone_house', ...P(9, -10), face(0, 1), { y: y0 });
  S.put('stone_house', ...P(-8, -12), face(1, 0.2), { y: y0 });
  S.put('tarp_camp', ...P(8, 9), face(-1, 0), { y: y0 }); S.put('tarp_camp', ...P(13, 3), face(-1, 0), { y: y0 });
  S.put('campfire', ...P(2, 6), 0, { y: y0 });
  S.put('sandbag_wall', ...P(-12, 4), face(1, 0), { y: y0 }); S.put('sandbag_wall', ...P(-12, -3), face(1, 0.2), { y: y0 });
  S.put('crate_wood', ...P(-4, 12), 0.2, { y: y0 }); S.put('barrel', ...P(-2.6, 12.4), 0, { y: y0 }); S.put('barrel', ...P(-2, 11.4), 0, { y: y0 });
  S.put('container', ...P(15, -2), 0.05, { y: y0 });
  S.put('lantern_post', ...P(-H + 2.5, 4.8), face(1, 0), { y: y0 }); S.put('lantern_post', ...P(-H + 2.5, -4.8), face(1, 0), { y: y0 });
  // loot
  S.cache(...P(9, -10), 0, 3, 'strongbox', y0 + 0.1); S.cache(...P(10.5, -11), 0.4, 3, 'military', y0 + 0.1);
  S.cache(...P(-8, -12), 1.4, 2, 'crate', y0 + 0.1); S.cache(...P(14, 7), 0, 2, 'military', y0); S.cache(...P(-14, 14), 0.5, 2, 'crate', y0);
  S.cache(...P(H, H), 0.2, 3, 'chest', y0 - 0.4 + 0.6 * 12); // on the south-east bastion top
  S.cache(...P(15, -6.5), 0, 2, 'crate', y0 + 2.6);
  // garrison
  S.bot('captain', ...P(8, -5), [P(8, -5), P(-8, -6), P(4, 10)]);
  S.bot('marksman', ...P(H, -H), undefined, y0 - 0.4 + 0.6 * 12); S.bot('marksman', ...P(-H, H), undefined, y0 - 0.4 + 0.6 * 12);
  S.bot('gunner', ...P(-H - 0.6, -9), [P(-H - 0.6, -9), P(-H - 0.6, 9)], y0 - 0.2 + 7);
  S.bot('gunner', ...P(-14, 0), [P(-14, 0), P(0, -14), P(10, 12)]);
  S.bot('deckhand', ...P(0, 0), [P(-6, 6), P(10, 0), P(0, -14)]);
  S.bot('deckhand', -50, 8, [[-50, 8], [-90, 16], [-30, 3]]);
  // beach landing: jetty, lantern, a sandbag outpost halfway up the ramp
  S.run('boardwalk', [-110, 26], [-130, 30], 4, { y: 1.5 });
  S.put('lantern_post', -109, 23, face(-1, 0)); S.put('crate_wood', -106, 24, 0.5); S.put('dinghy', -128, 34, 1.4, { y: -0.12, noCol: true });
  S.put('sandbag_wall', -46, 2, face(-1, 0.2)); S.put('sandbag_wall', -44, 9, face(-1, -0.3));
  S.put('fence_wood', -72, 8, face(0.2, 1)); S.put('fence_wood', -66, 6.5, face(0.2, 1));
  S.cache(-104, 22, 0.3, 1, 'crate'); S.cache(-45, 5, 0, 2, 'sack');
}

// ───────────────────────── Gull Rock ─────────────────────────
function buildGull(isl: IslandDef): void {
  const S = Site.island('gull_rock', isl);
  addPoi('gull_rock', isl.name, isl.id, 2, 'lighthouse', ...S.w(6, -4));
  const ly = S.ground(6, -4);
  S.put('lighthouse', 6, -4, face(-1, 1), { y: ly });
  S.ladder(...rotAround([6, -4], 2.6, face(-1, -1)), ly + 1, ly + 17.2, face(1, 1));
  for (let k = 0; k < 3; k++) S.put('rig_ladder', ...rotAround([6, -4], 2.28, face(-1, -1)), face(1, 1) + Math.PI, { y: ly + 1 + k * 5.4, sy: 0.9, noCol: true }); // caged rungs up the tower
  S.put('shack', -12, 12, face(1, -0.6));
  S.put('fence_wood', -18, 6, face(1, 0) + Math.PI / 2); S.put('fence_wood', -18, 9, face(1, 0) + Math.PI / 2);
  S.put('lantern_post', -6, 8, face(1, -1)); S.put('barrel', -15, 14, 0); S.put('crate_wood_small', -9.5, 15.5, 0.3);
  // sniper perch: watchtower on the eastern brink + sandbag nest on the north edge
  S.put('tower_wood', 20, 6, face(1, 0)); S.ladder(17.8, 6, S.ground(18, 6), S.ground(18, 6) + 6.4, Math.PI / 2);
  S.put('sandbag_wall', 6, -20, face(0, -1)); S.put('sandbag_wall', 1.2, -19, face(-0.4, -1));
  // landing jetty + path markers down the tail ridge
  S.run('boardwalk', [-70, 74], [-82, 86], 4, { y: 1.5 });
  S.put('lantern_post', -66, 69, face(-1, 1)); S.put('lantern_post', -34, 40, face(-1, 1)); S.put('lantern_post', -12, 16, face(-1, 1));
  S.put('dinghy', -84, 82, 0.9, { y: -0.12, noCol: true });
  // loot
  S.cache(-12, 12, 0, 2, 'chest', S.ground(-12, 12) + 0.39); S.cache(20, 6, 0, 2, 'military', S.ground(20, 6) + 5.55);
  S.loot(6, -4, 2, 'strongbox', ly + 17.25); S.cache(3.5, -19.6, 0.1, 1, 'crate');
  S.cache(-63, 70, 0.4, 1, 'sack');
  S.bot('marksman', 6, -4, undefined, ly + 17.25);
  S.bot('gunner', -5, 4, [[-5, 4], [14, -12], [18, 8]]);
  S.bot('deckhand', -40, 44, [[-58, 62], [-24, 26]]);
}
function rotAround(c: [number, number], r: number, a: number): [number, number] { return [c[0] + Math.sin(a) * r, c[1] + Math.cos(a) * r]; }
/** Local point at model offset (mx, mz) of a piece placed at (lx, lz) with local yaw r. */
function pointFrom(lx: number, lz: number, r: number, mx: number, mz: number): [number, number] { return [lx + mx * Math.cos(r) + mz * Math.sin(r), lz - mx * Math.sin(r) + mz * Math.cos(r)]; }

// ───────────────────────── Rustbelt Wrecks ─────────────────────────
function buildWrecks(isl: IslandDef): void {
  const S = Site.island('wrecks', isl);
  addPoi('wrecks', isl.name, isl.id, 2, 'wrecks', ...S.w(16, 10));
  // the freighter: bow section ran up the bank (walkable), stern broke off and lies listing in the shallows
  const by = 0.75 - 0.9;
  S.put('freighter_bow', 0, 10, Math.PI / 2, { y: by });
  S.put('freighter_stern', -7, 13.5, Math.PI / 2 + 0.22, { y: -3.0, rz: 0.28, rx: -0.07 });
  // the bow is half-buried: sand drifted against both sides and piled at the stem (visual; walkable ground is the pad)
  for (const [x, z, sc, r] of [[13, 3.2, 12, Math.PI / 2 + 0.05], [14, 16.9, 12, Math.PI / 2 - 0.06], [31.5, 10, 5.5, 0.1], [2, 3.8, 6, Math.PI / 2 + 0.3]] as [number, number, number, number][]) {
    S.put('@drift', x, z, r, { y: S.ground(x, z) - 0.25, s: sc, sy: 0.32, noCol: true, clear: 0 });
  }
  // containers spilled from the deck, tumbling down the bank into the shallows
  S.put('container', 27, -5, 0.9, { dy: -0.5, rz: 0.14, rx: -0.05 }); S.put('container', 34, 1.5, 2.3, { dy: -1.1, rx: 0.12 });
  S.put('container', 46, 8, 1.4, { y: -1.6, rz: -0.22, noCol: true }); S.box(46, 8, 1.4, 1.22, 3.05, -1.6, 0.9, false, 'metal');
  S.put('container', -20, 30, 0.2, { dy: -0.7, rz: -0.1 });
  // walk-in breach is on the bow's starboard side (local -z here); a sand ramp leads to it (pad at 0.75)
  // debris field: smaller wrecks, containers spilled across the bars, a trawler sunk to the wheelhouse
  S.put('wreck_hull', -60, -30, 0.6); S.put('wreck_hull', 70, 36, 2.2); S.put('wreck_hull', 96, -48, -0.8); S.put('wreck_hull', -12, 56, 3.4);
  S.put('boat_trawler', 52, -12, 2.6, { y: -1.4, rz: 0.35, rx: 0.1, noCol: true }); S.box(52, -12, 2.6, 2.2, 5, -1.4, 2.6, false, 'metal');
  S.put('container', 40, 28, 0.4, { dy: -0.4, rz: 0.12 }); S.put('container', 46, 31, 1.9, { dy: -0.3 }); S.put('container', -28, -16, 0.15, {});
  S.put('container', -32, -12, 0.1, { y: S.ground(-28, -16) + 2.6 }); S.put('container', 24, 46, 1.2, { dy: -0.8, rx: 0.15 });
  for (const [x, z, r] of [[-40, -18, 0.3], [-90, -26, 2.1], [30, 40, 1.2], [80, 30, 0.2], [-8, 50, 2.8], [100, -38, 1.4], [60, 0, 0.6], [-20, 0, 1.8]] as [number, number, number][]) S.put('wreck_debris', x, z, r, { noCol: true, clear: 0 });
  for (const [x, z] of [[-35, -13], [-34, -14.2], [42, 26], [70, 40], [-62, -26]] as [number, number][]) S.put('oil_drum', x, z, x * 0.3, { rz: x > 0 ? 1.4 : 0 });
  // salvage camp on the western bar: tarp, fire, lookout, crates
  const K: [number, number] = [-70, -18];
  S.put('tarp_camp', K[0], K[1] - 2, face(0, 1)); S.put('campfire', K[0] + 3, K[1] + 2, 0); S.put('tower_wood', K[0] - 8, K[1] + 1, face(1, 0));
  S.ladder(K[0] - 10.2, K[1] + 1, S.ground(K[0] - 10, K[1] + 1), S.ground(K[0] - 10, K[1] + 1) + 6.4, Math.PI / 2);
  S.put('generator', K[0] + 6, K[1] - 3, 0.4); S.put('crate_wood', K[0] + 5, K[1] + 4, 0.2); S.put('barrel', K[0] + 6.5, K[1] + 4.3, 0);
  S.put('dinghy', K[0] + 2, K[1] + 14, 2.5, { y: -0.1, noCol: true });
  // loot
  const deck = by + 8, hold = by + 0.92;
  S.loot(...lwBow(4, 22), 3, 'strongbox', deck + 2.4); // forecastle
  S.cache(...lwBow(-3, 18), 0, 2, 'military', hold); S.cache(...lwBow(2, 3), 0.5, 2, 'crate', hold); S.cache(...lwBow(-1.5, 20), 0, 2, 'crate', deck);
  S.cache(...lwBow(3, 9), 1.2, 2, 'chest', hold + 2.7); // on the fallen container
  S.cache(K[0] - 1, K[1] - 2, 0, 1, 'crate'); S.cache(-31, -12, 0, 2, 'military', S.ground(-28, -16) + 2.6); S.cache(43, 29, 0.4, 2, 'crate');
  S.cache(70, 36, 0, 1, 'sack'); S.cache(52, -12, 0, 2, 'chest', 1.0);
  S.bot('captain', ...lwBow(0, 13), [lwBow(0, 9), lwBow(0, 18)], hold);
  S.bot('marksman', ...lwBow(0, 27), undefined, deck + 2.4);
  S.bot('gunner', ...lwBow(-4.4, 6), [lwBow(-4.4, 6), lwBow(-4.4, 20)], deck);
  S.bot('gunner', K[0], K[1] + 2, [[K[0], K[1] + 2], [K[0] + 20, K[1] + 4]]);
  S.bot('deckhand', 40, 30, [[30, 36], [70, 34], [44, 22]]);
}
/** Freighter-bow model coords -> wrecks island-local (bow placed at (0,10) with rotY PI/2: model +Z -> local +X). */
function lwBow(bx: number, bz: number): [number, number] { return [bz, 10 - bx]; }

// ───────────────────────── Rig 7 ─────────────────────────
function buildRig(isl: IslandDef): void {
  const S = new Site('rig', isl.x, isl.z, 0);
  addPoi('rig', isl.name, isl.id, 3, 'rig', isl.x, isl.z);
  const L1 = 10, L2 = 16, L3 = 22; const A = 9; // columns at (±9, ±9)
  const legs: [number, number][] = [[-A, -A], [A, -A], [A, A], [-A, A]];
  for (const [x, z] of legs) {
    const bed = S.ground(x, z); const nSeg = Math.ceil((L3 - bed + 1) / 12); const start = L3 - nSeg * 12;
    for (let k = 0; k < nSeg; k++) S.put('rig_column', x, z, k * 1.3, { y: start + k * 12, noCol: k < nSeg - 3 });
  }
  // X-bracing on all four faces: one tier below the waterline, one above
  for (const yb of [-14, -2]) {
    S.put('rig_brace', 0, -A, 0, { y: yb, noCol: true }); S.put('rig_brace', 0, A, Math.PI, { y: yb, noCol: true });
    S.put('rig_brace', -A, 0, Math.PI / 2, { y: yb, noCol: true }); S.put('rig_brace', A, 0, -Math.PI / 2, { y: yb, noCol: true });
  }
  // decks: L1 cellar deck 24x24, L2 main deck 24x30 (cantilevered south), L3 drill deck 18x24 (north part)
  const deck = (y: number, xs: number[], zs: number[]) => { for (const x of xs) for (const z of zs) S.put('rig_deck', x, z, 0, { y }); };
  deck(L1, [-9, -3, 3, 9], [-9, -3, 3, 9]);
  deck(L2, [-3, 3, 9], [-9, -3, 3, 9, 15]); deck(L2, [-9], [-9, -3, 15]); // stairwell hole at x -12..-6, z 0..12
  deck(L3, [-9, -3, 3, 9], [-9, -3, 3]);
  for (const y of [L1, L2, L3]) for (const s of [-1, 1]) { S.put('rig_girder', 0, s * A, 0, { y: y - 0.4 }); S.put('rig_girder', s * A, 0, Math.PI / 2, { y: y - 0.4 }); }
  S.put('rig_girder', 0, 15, 0, { y: L2 - 0.4 }); for (const s of [-1, 1]) S.put('rig_girder', s * 9, 12, Math.PI / 2, { y: L2 - 0.4, s: 0.5, noCol: true });
  // railings around deck edges (gaps where stairs arrive)
  const rail = (y: number, x0: number, x1: number, z0: number, z1: number, gaps: [number, number][] = []) => {
    const edges: [[number, number], [number, number]][] = [[[x0, z0], [x1, z0]], [[x1, z0], [x1, z1]], [[x1, z1], [x0, z1]], [[x0, z1], [x0, z0]]];
    for (const [a, b] of edges) {
      const n = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3);
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n; const px = a[0] + (b[0] - a[0]) * t, pz = a[1] + (b[1] - a[1]) * t;
        if (gaps.some(([gx, gz]) => Math.hypot(px - gx, pz - gz) < 2.2)) continue;
        S.put('rig_railing', px, pz, Math.atan2(-(b[1] - a[1]), b[0] - a[0]), { y });
      }
    }
  };
  // stairs: landing -> L1 (south-east), L1 -> L2 (west), L2 -> L3 (east). rig_stairs climbs toward its -Z.
  S.put('rig_landing', 10, 18.5, 0, { y: 1.4 });
  const sL = (L1 - 1.4) / 3;
  S.put('rig_stairs', 13.5, 17.2, 0, { y: 1.4, s: sL }); // landing -> L1, outside the east edge, top at z 6.6
  S.put('rig_stairs', -10.6, 7.4, 0, { y: L1, s: 2 }); // L1 -> L2 through the stairwell
  S.put('rig_stairs', 10.6, 13.36, 0, { y: L2, s: 2 }); // L2 -> L3 onto the drill deck's south edge
  S.put('rig_ladder', 6, 16.85, 0, { y: 1.4, noCol: true }); S.put('rig_ladder', 6, 16.85, 0, { y: 5.4, noCol: true });
  rail(L1, -12, 12, -12, 12, [[12, 6.6]]);
  rail(L2, -12, 12, -12, 18, [[-12, 6]]);
  rail(L3, -12, 12, -12, 6, [[10.6, 6], [-12, -3]]);
  // L1: tanks, pipe racks, a generator room
  S.put('rig_tank', -5, -6, 0, { y: L1 }); S.put('rig_tank', -5, -1.5, 0, { y: L1 }); S.put('rig_tank', 4, 7, Math.PI / 2, { y: L1 });
  S.put('rig_pipes', 3, -7, 0, { y: L1 }); S.put('rig_pipes', 3, -3, 0, { y: L1 });
  S.put('container', -6, 7, Math.PI / 2, { y: L1 }); S.put('generator', 8, -9, 0.2, { y: L1 }); S.put('oil_drum', 9, -6, 0, { y: L1 }); S.put('oil_drum', 9.6, -5.4, 0, { y: L1 });
  // L2: accommodation block (two storeys), cranes, containers
  S.put('rig_module', -5, 15, 0, { y: L2 }); S.put('rig_module', -5, 15, 0, { y: L2 + 3.25 });
  S.put('rig_crane', 10, 16, face(1, 1), { y: L2 }); S.put('rig_crane', -10.5, -10.5, face(-1, -1), { y: L3 });
  S.put('container', 4, 12, 0, { y: L2 }); S.put('container', 4, 12, 0.03, { y: L2 + 2.6 }); S.put('container', 2, 2, Math.PI / 2, { y: L2 });
  S.put('rig_pipes', -6, 2, Math.PI / 2, { y: L2 });
  // L3: derrick + doghouse, flare boom off the north-east corner, helipad cantilevered west
  S.put('rig_derrick', 1, -5, 0, { y: L3 });
  S.put('rig_flare', 11, -11, face(1, -1), { y: L2, noCol: true });
  S.put('rig_helipad', -21.5, -3, 0, { y: L3 + 0.4 });
  S.put('rig_girder', -14, -3, 0, { y: L3, s: 0.6, noCol: true });
  S.box(-13.2, -3, 0, 2.4, 1.6, L3 - 0.4, L3 + 0.4, true, 'metal', [L3, L3 + 0.4]);
  // loot (tier 3)
  S.cache(-6, 8.4, 0, 3, 'military', L1); S.cache(7, -10, 0.4, 3, 'crate', L1);
  S.cache(-8, 11, 0, 3, 'chest', L2); S.cache(6.5, 9, 1.57, 3, 'military', L2);
  S.cache(-3, -6, 0, 4, 'strongbox', L3 + 1.2); S.cache(-21.5, -3, 0, 3, 'military', L3 + 0.4);
  S.cache(-5, 15, 0.5, 3, 'crate', L2 + 6.5);
  S.bot('captain', 0, 4, [[0, 4], [-8, 14], [8, 0]], L2);
  S.bot('marksman', -21.5, -6, undefined, L3 + 0.4); S.bot('marksman', -6, 15, undefined, L2 + 6.5);
  S.bot('gunner', 0, -9, [[-8, -9], [8, -9], [8, 0]], L3); S.bot('gunner', 0, 0, [[-9, -9], [9, 9]], L1);
  S.bot('deckhand', 8, 18.5, [[6, 18.5], [13, 18.5]], 1.4);
}

// ───────────────────────── Cays ─────────────────────────
function buildCays(): void {
  const A = islandById('cay_a')!; const S = Site.island('cay_a', A);
  addPoi('cay_a', A.name, A.id, 1, 'cay', A.x, A.z);
  S.put('tarp_camp', -8, 2, face(0.3, 1)); S.put('campfire', -6, 6, 0); S.put('crate_wood', -11, 4, 0.8); S.put('barrel', -11.5, 5.2, 0);
  S.put('dinghy', -14, 22, 2.6, { noCol: true, dy: 0.05, rz: 0.15 }); S.put('wreck_debris', 18, -8, 0.6, { noCol: true });
  S.cache(-9.5, 1.2, 0.3, 1, 'crate'); S.cache(16, -6, 1.1, 1, 'sack'); S.cache(-68, 62, 0, 1, 'crate'); S.cache(82, -52, 0.5, 1, 'sack');
  S.put('tarp_camp', -68, 60, face(1, 1)); S.put('campfire', 80, -50, 0); S.put('wreck_hull', 86, -46, 2.1);
  S.bot('deckhand', -6, 4, [[-6, 4], [10, -4], [-20, 10]]);
  const B = islandById('cay_b')!; const T = Site.island('cay_b', B);
  addPoi('cay_b', B.name, B.id, 1, 'cay', B.x, B.z);
  T.put('shack', 6, -6, face(0, 1)); T.put('tarp_camp', 13, -2, face(-1, 1)); T.put('campfire', 8, 1, 0); T.put('crate_wood_small', 2, -4, 0.4);
  T.put('fence_rope', 0, 2, 0.2); T.put('dinghy', -4, 30, 1.2, { y: 0.4, noCol: true, rz: 0.1 }); T.put('lantern_post', 3, -2.5, face(0, 1));
  T.cache(6, -6, 0, 1, 'crate', T.ground(6, -6) + 0.39); T.cache(14, -1, 0.5, 1, 'sack'); T.cache(30, 22, 1, 1, 'crate');
  T.bot('deckhand', 8, 0, [[8, 0], [30, 18], [-20, 4]]);
  const Cc = islandById('cay_c')!; const U = Site.island('cay_c', Cc);
  addPoi('cay_c', Cc.name, Cc.id, 1, 'cay', Cc.x, Cc.z);
  U.put('wreck_hull', 12, 0, 0.3); U.put('wreck_debris', 20, 4, 1.2, { noCol: true }); U.put('wreck_debris', 2, -6, 2.2, { noCol: true });
  U.put('tarp_camp', -6, -2, face(1, 0)); U.put('campfire', -2, 2, 0); U.put('barrel_broken', 18, -4, 0.4, { noCol: true });
  U.cache(13, 2, 0.2, 1, 'chest'); U.cache(-6, -2, 0, 1, 'sack'); U.cache(-48, -10, 0.7, 1, 'crate');
  U.bot('deckhand', 0, 0, [[-10, 0], [20, 2]]);
}

// ───────────────────────── The Hollow (exterior) ─────────────────────────
function buildHollow(isl: IslandDef): void {
  const S = Site.island('hollow', isl);
  addPoi('hollow', isl.name, isl.id, 4, 'hollow', isl.x, isl.z);
  // 1. Sea Arch: arch rock over the inlet + roofed tunnel running north under the cliff
  // the arch stands proud at the inlet mouth (a rock bridge over the water, legs on the flanking cliffs); the roofed
  // tunnel opens at the inner end of the inlet behind it
  S.put('@arch', 30, 162, 0, { y: 0, clear: 36 }); S.put('@tunnel', 30, 108, 0, { y: 0, clear: 0 });
  // smugglers' dressing that reads from a boat: lanterns hung under the arch and in the tunnel mouth, a plank landing
  for (const [lx, lz, y, rope] of [[25, 162, 12, 6], [35, 162, 12.5, 5.5], [24, 127, 7, 3.5], [36, 127, 7, 3.5], [22.5, 116, 6.5, 2.2], [37.5, 108, 6.5, 2.2], [23, 96, 6, 3]] as [number, number, number, number][]) S.put('@lamp', lx, lz, 0, { y, sy: rope, noCol: true, clear: 0 });
  S.run('boardwalk', [38.6, 110], [38.6, 126], 4, { y: 0.9, clear: 0 });
  S.put('dock_posts', 37.2, 126.5, Math.PI / 2, { y: 0.6, noCol: true, clear: 0 });
  S.put('lantern_post', 39.4, 124.5, face(-1, 0), { y: 0.9, clear: 0 }); S.put('crate_wood', 39.2, 114, 0.3, { y: 0.9, clear: 0 }); S.put('barrel', 39.1, 117.5, 0, { y: 0.9, clear: 0 });
  S.put('rope_coil', 38.3, 120, 0, { y: 0.9, clear: 0 });
  S.box(30, 110, 0, 12, 22, 13, 22, true, 'rock'); // walkable roof over the tunnel
  // sea stacks off the cliffs: [lx, lz, base radius, top height above sea, yaw]
  for (const [lx, lz, sc, top, r] of [[58, 170, 5, 24, 0.4], [72, 160, 3.4, 15, 1.3], [-8, 176, 4, 18, 2.2], [114, 150, 5.5, 12, 0.9], [184, 98, 4.2, 21, 2.8], [-142, 156, 4.6, 9, 1.7], [196, -58, 4.6, 16, 0.2], [-112, -196, 5.2, 13, 2.4], [150, -150, 3.8, 19, 1.1]] as [number, number, number, number, number][]) {
    const g = S.ground(lx, lz) - 1.5;
    S.put('@stack', lx, lz, r, { s: sc, sy: (top - g) / (2 * sc), y: g, clear: sc * 2 });
    // real stacks come in families: a broken-off stump or two beside the main column, rubble at the foot
    const sr = mulberry32(Math.round(lx * 31 + lz * 7));
    for (let k = 0; k < 2; k++) {
      if (k === 1 && sr() < 0.45) continue;
      const a = r + 1.3 + k * 2.4 + sr() * 0.8; const d = sc * (1.9 + sr() * 0.9); const s2 = sc * (0.35 + sr() * 0.25);
      const px = lx + Math.cos(a) * d, pz = lz + Math.sin(a) * d; const g2 = S.ground(px, pz) - 1.2; const t2 = Math.max(g2 + 3, top * (0.25 + sr() * 0.35));
      S.put('@stack', px, pz, a * 2.1, { s: s2, sy: (t2 - g2) / (2 * s2), y: g2, clear: s2 * 2 });
    }
    S.put('@outcrop', lx + sc * 1.15, lz - sc * 0.7, r * 3, { s: sc * 0.45, sy: 0.6, y: Math.max(g + 0.3, -1.6), noCol: true, clear: 0 });
  }
  // summit crags: broken basalt teeth breaking the canopy, so the island has a ragged skyline, not a dome
  for (const [lx, lz, sc, h, r] of [[34, -40, 7, 26, 0.3], [-20, -8, 5.5, 18, 1.9], [44, 4, 5, 15, 2.6], [-38, -52, 4.5, 14, 4.0], [14, 22, 4, 12, 5.1]] as [number, number, number, number, number][]) {
    const g = S.ground(lx, lz) - 2.5;
    S.put('@stack', lx, lz, r, { s: sc, sy: (h + 2.5) / (2 * sc), y: g, clear: sc * 1.6 });
  }
  // rock outcrops breaking the canopy line (grey basalt)
  const R = mulberry32(77);
  for (let k = 0; k < 26; k++) {
    const a = R() * TAU; const rr = 40 + R() * 130; const lx = Math.cos(a) * rr * 1.05 + 10, lz = Math.sin(a) * rr * 0.92 - 5;
    const g = S.ground(lx, lz); if (g < 8) continue;
    S.put('@outcrop', lx, lz, R() * TAU, { s: 3 + R() * 5, sy: 0.8 + R() * 1.6, y: g - 1.2, clear: 6 });
  }
  // 2. Sinkhole: hoist + plank platform on the south rim, rope down into the dark
  const sink: [number, number] = [2, -30];
  const hp = rotAround(sink, 17, face(0.3, 1));
  // shaft in the sinkhole floor (dark box laid on its back, opening flush with the floor) with the hoist straddling it
  // cave4: the shaft is real now (shared/cave.ts CAVE_SHAFT): it drops through the rock into the underground lagoon
  const sh = rotAround(sink, 7, face(0.3, 1)); const fy = terrainTopHeight(sh[0], sh[1] + 4.6);
  // cave4: no rubble ring on the rim (flat mounds on the slope read as patchwork): the rim is the terrain's own edge
  const hs = rotAround(sh, 1.6, face(0.3, 1)); S.put('hoist', hs[0], hs[1], face(-0.3, -1), { y: fy + 0.05 });
  S.put('rig_scaffold', hp[0] + 3.4, hp[1] + 1.6, 0.4, { ground: 'min', noCol: true });
  S.put('crate_wood', hp[0] - 3, hp[1] + 2.5, 0.6); S.put('lantern_post', hp[0] + 2.6, hp[1] - 1.2, face(-0.3, -1));
  S.cache(hp[0] - 2.2, hp[1] + 3.6, 0.2, 3, 'military');
  // 3. Mine Adit on the east ledge: portal into the cliff, rails out to a loading jetty
  // cave4: the adit is a real tunnel now; its timber portal sets are drawn with the cave (client/src/render/cave*.ts)
  // headframe lookout + spoil heap so the ledge reads from the sea
  S.put('tower_wood', 171, 12.5, face(1, 0)); S.ladder(168.8, 12.5, 3.0, 9.4, Math.PI / 2);
  S.put('@rubble', 172, 26, 0.7, { s: 3.2, y: 2.6 }); S.put('@rubble', 166, 27.5, 2.1, { s: 2.2, y: 2.8 });
  S.put('timber_frame', 160, 18, Math.PI / 2, { y: 3.0, noCol: true });
  S.run('mine_rails', [157, 18], [175, 18], 6, { y: 3.0, noCol: true, clear: 2 });
  S.put('mine_cart', 166, 18, Math.PI / 2, { y: 3.15 });
  S.run('boardwalk', [178.5, 18], [190.5, 18], 4, { y: 2.4 });
  S.put('lantern_post', 158, 14.6, face(1, 0)); S.put('crate_wood', 160, 23, 0.3); S.put('timber_frame', 168, 24, 0.2, {}); S.put('oil_drum', 161, 22, 0);
  S.cache(162, 12.5, 1.3, 3, 'crate'); S.cache(152.5, 19.6, 1.5, 3, 'strongbox', 3.0);
  // 4. Ravine Crack: shoring frames through the north slot
  const [rx, rz] = [-9, -104];
  for (const [x, z] of [[-9.5, -106], [-12.5, -112], [-15.5, -118]] as [number, number][]) S.put('timber_frame', x, z, alongX(0.894, -0.447), { ground: 'min' });
  S.put('lantern_post', rx - 3, rz - 4, face(1, 0)); S.cache(rx - 2, rz + 2, 0.4, 3, 'crate');
  // 5. Smugglers' Stair: cave door behind the waterfall, plunge pool, carved stair up the scarp
  // rock jambs + lintel wrap the cave box into a scarp; the fall drops from the lintel in front of the door
  S.put('@outcrop', -176.2, 30.8, 0.4, { s: 4.6, sy: 2.3, y: -1.2, clear: 4 }); S.put('@outcrop', -176.2, 41.2, 2.6, { s: 4.6, sy: 2.1, y: -1.2, clear: 4 });
  S.put('@outcrop', -174.4, 36, 1.3, { s: 4.4, sy: 1.1, y: 5.2, noCol: true, clear: 4 });
  S.put('@waterfall', -178.4, 36, -Math.PI / 2, { y: 0.5, sy: 8.1 / 10.5, clear: 6 }); // cave4: lands on the door ledge (cave floor ~0.55), foam and spray visible
  S.put('lantern_post', -186, 44, face(1, 0)); S.put('lantern_post', -186, 28, face(1, 0));
  // first15: a natural pool edge: low boulders around the plunge pool's rim break its cut bank (none on the ledge side)
  for (const [a, sc, r] of [[1.75, 0.9, 0.3], [2.35, 0.7, 1.9], [2.85, 1.0, 4.1], [3.4, 0.75, 2.6], [3.95, 0.95, 0.9], [4.5, 0.7, 5.3], [5.05, 0.65, 1.4]] as [number, number, number][]) {
    const x = -185 + Math.cos(a) * 3.6, z = 37.5 + Math.sin(a) * 3.2;
    S.put('@outcrop', x, z, r, { s: sc, sy: 0.6, y: Math.max(S.ground(x, z), -0.2) - 0.2 * sc, noCol: true, clear: 0 });
  }
  const [ax, az] = HOLLOW_STAIR.a; const [bx2] = HOLLOW_STAIR.b;
  const flights = Math.round((bx2 - ax) / 3.6);
  for (let k = 0; k < flights; k++) S.put('stone_steps', ax + k * 3.6, az, -Math.PI / 2, { y: HOLLOW_STAIR.ha + k * 2.4 - 0.05, noCol: true, clear: 3 });
  S.put('tarp_camp', -190, 70, face(1, -0.3)); S.put('campfire', -194, 66, 0); S.put('dinghy', -206, 62, 1.9, { y: -0.1, noCol: true });
  S.put('crate_wood', -188, 74, 0.2); S.put('barrel', -189.3, 75, 0);
  S.cache(-191, 72.5, 0.3, 2, 'sack'); S.cache(-170, 40, 0.8, 3, 'chest');
  S.bot('gunner', -186, 66, [[-186, 66], [-180, 44], [-170, 58]]);
  S.bot('deckhand', 160, 18, [[158, 18], [186, 18]], 3);
  S.bot('marksman', hp[0], hp[1]);
  S.bot('gunner', rx, rz - 14, [[rx, rz - 30], [rx, rz]]);
}

// cave4: The Hollow's cave network (layout + content authored in shared/cave.ts; The Hollow sits at the origin, rot 0)
function buildHollowCave(S: Site): void {
  for (const p of CAVE_PROPS) S.put(p.key, p.x, p.z, p.rot, { y: p.y, s: p.s, sy: p.sy, rx: p.rx, rz: p.rz, noCol: p.noCol, clear: 0 });
  for (const c of CAVE_CACHES) S.cache(c.x, c.z, c.rot, c.tier, c.kind, c.y);
  for (const b of CAVE_BOTS) S.bot(b.role, b.x, b.z, b.patrol, b.y);
  for (const b of CAVE_BOXES) S.box(b.x, b.z, b.rot, b.hx, b.hz, b.y0, b.y1, b.walk, b.mat, b.ramp);
  for (const l of CAVE_LADDERS) S.ladder(l.x, l.z, l.y0, l.y1, l.face);
}

// ───────────────────────── build all ─────────────────────────
(function buildAll() {
  for (const isl of ISLANDS) {
    switch (isl.kind) {
      case 'homestead': buildHomestead(isl, +isl.id.split('_')[1]); break;
      case 'village': buildVillage(isl); break;
      case 'fort': buildFort(isl); break;
      case 'lighthouse': buildGull(isl); break;
      case 'wrecks': buildWrecks(isl); break;
      case 'rig': buildRig(isl); break;
      case 'hollow': buildHollow(isl); break;
      default: break;
    }
  }
  buildCays();
  // cave4: the cave's content goes last so every existing spot / spawn keeps its index (loot yaw, ids)
  { const isl = islandById('hollow'); if (isl) buildHollowCave(Site.island('hollow', isl)); }
})();

// ───────────────────────── prop grounding (first15) ─────────────────────────
/** Long, low props drawn conformed to the ground under each vertex (client) instead of as a rigid model. */
export const DRAPE_KEYS: ReadonlySet<string> = new Set(['sandbag_wall', 'palisade', 'fence_wood', 'fence_rope']);
/** Pieces that are not loose ground props (procedural forms, buildings / structures with foundations, boats, water / hanging things). */
export const GROUND_SKIP = /^@|^(rig_|freighter_|wreck_hull|boardwalk|dock|stone_steps|mine_rails|cave_mouth|adit_frame|timber_frame|hoist|lighthouse|water_tower|stilt_house|shack|stone_house|tower_wood|tower_stone|wall_|gate|fort_|container|dinghy|boat_|buoy|net_pile|rope_coil)/;
/**
 * Seat every loose rigid prop on what is under it: the highest of terrain / rock over the cave / walkable structure
 * tops (other than its own colliders) under its centre and inner corners, within reach of where it was authored.
 * A prop left hovering (the deck it was put on ends short of it) or sunk into a slope is moved, with its colliders
 * and its loot spot. Big gaps (> 1.6 m: a prop authored on a structure that is not there) are left for the
 * prop-grounding test to report.
 */
const ownCols = new Set<StaticCollider>();
/** Support under (x, z) for piece `p` (terrain, rock over the cave, walkable tops other than p's own) at most `lim` high. */
export function pieceSupport(p: PlacedPiece, x: number, z: number, lim: number): number {
  ownCols.clear(); const [c0, c1] = PIECE_COLS.get(p) ?? [0, 0]; for (let i = c0; i < c1; i++) ownCols.add(COLLIDERS[i]);
  const t = carvedHeight(x, z); let best = t <= lim + 2.4 ? t : -Infinity; // rock high overhead (the sea arch) is no support
  const rt = caveRoofTop(x, z); if (rt > best && rt <= lim) best = rt;
  for (const c of COLLIDERS) {
    if (!c.walk || ownCols.has(c) || c.y1 > lim + 1e-6 || c.y1 <= best) continue;
    if (Math.abs(c.x - x) > 40 || Math.abs(c.z - z) > 40) continue;
    const t = colliderTopAt(c, x, z); if (t > best && t <= lim + 1e-6) best = t;
  }
  return best;
}
/** Highest support under a piece's centre + inner corners (`at` = piece centre). */
export function pieceRest(p: PlacedPiece, x = p.x, z = p.z, lim = p.y + 0.3, min = false): number {
  const [ex, ez] = footprint(TEMPLATES[p.key]); const c = Math.cos(p.rotY), sn = Math.sin(p.rotY);
  let top = min ? Infinity : -Infinity;
  for (const [fx, fz] of [[0, 0], [-0.7, -0.7], [0.7, -0.7], [0.7, 0.7], [-0.7, 0.7]]) {
    const lx = ex * fx * p.scale, lz = ez * fz * p.scale;
    const h = pieceSupport(p, x + lx * c + lz * sn, z - lx * sn + lz * c, lim);
    top = min ? Math.min(top, h) : Math.max(top, h);
  }
  return top;
}
/**
 * Seat every loose rigid prop on what is under it (terrain / rock over the cave / walkable structure tops other than
 * its own colliders). A prop sunk into a slope or a deck (up to 0.6 m) is raised; one hovering past the edge of the
 * deck it was authored on is first slid (≤ 3 m) to the nearest spot where all of it rests at its height, else dropped
 * to the ground (≤ 3.5 m). Its colliders and loot spot move with it. Anything else is left for tools/tests/prop-grounding.ts.
 */
/** Props the grounding pass moved (diagnostics: tools/tests/prop-grounding.ts --moved). */
export const PROPS_GROUNDED: { poi: string; key: string; x: number; y: number; z: number; dx: number; dy: number; dz: number }[] = [];
(function groundProps() {
  for (const p of POI_PIECES) {
    if (GROUND_SKIP.test(p.key) || DRAPE_KEYS.has(p.key)) continue;
    let dx = 0, dz = 0, dy = 0;
    const top = pieceRest(p, p.x, p.z, p.y + 0.6);
    if (top - p.y > 0.12) { // sunk: raise onto it (a steep slope can take a second step)
      dy = top - p.y; const t2 = pieceRest(p, p.x, p.z, p.y + dy + 0.6); if (t2 - p.y - dy > 0.12 && t2 - p.y < 1.2) dy = t2 - p.y;
    }
    else if (p.y - top > 0.12) {
      // hovering: slide onto the structure it was meant to stand on, else drop to what is under it
      let found = false;
      for (let r = 0.25; r <= 3 && !found; r += 0.25) for (let a = 0; a < 16 && !found; a++) {
        const px = p.x + Math.cos((a / 16) * Math.PI * 2) * r, pz = p.z + Math.sin((a / 16) * Math.PI * 2) * r;
        if (Math.abs(pieceRest(p, px, pz, p.y + 0.3, true) - p.y) < 0.1) { dx = px - p.x; dz = pz - p.z; found = true; }
      }
      if (!found && p.y - top <= 3.5) dy = top - p.y;
    }
    if (!dx && !dz && !dy) continue;
    PROPS_GROUNDED.push({ poi: p.poi, key: p.key, x: r2(p.x), y: r2(p.y), z: r2(p.z), dx: r2(dx), dy: r2(dy), dz: r2(dz) });
    p.x += dx; p.z += dz; p.y += dy;
    const [c0, c1] = PIECE_COLS.get(p) ?? [0, 0];
    for (let i = c0; i < c1; i++) { const k = COLLIDERS[i]; k.x += dx; k.z += dz; k.y0 += dy; k.y1 += dy; if (k.shape === 'box' && k.ramp) k.ramp = [k.ramp[0] + dy, k.ramp[1] + dy]; }
    const li = PIECE_LOOT.get(p); if (li !== undefined) { const l = LOOT_SPOTS[li]; l.x = r2(p.x); l.y = r2(p.y); l.z = r2(p.z); }
  }
})();

// ───────────────────────── queries ─────────────────────────
export function getStaticColliders(): readonly StaticCollider[] { return COLLIDERS; }

const CELL = 16;
const grid = new Map<number, StaticCollider[]>();
const gkey = (i: number, j: number) => (i + 4096) * 8192 + (j + 4096);
function radiusOf(c: StaticCollider): number { return c.shape === 'cyl' ? c.r : Math.hypot(c.hx, c.hz); }
for (const c of COLLIDERS) {
  const r = radiusOf(c);
  const i0 = Math.floor((c.x - r) / CELL), i1 = Math.floor((c.x + r) / CELL), j0 = Math.floor((c.z - r) / CELL), j1 = Math.floor((c.z + r) / CELL);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = gkey(i, j); let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(c); }
}

/** Static colliders whose footprint may intersect the circle (x, z, r). Uses a 16 m spatial hash. */
export function staticCollidersNear(x: number, z: number, r: number, out: StaticCollider[] = []): StaticCollider[] {
  out.length = 0;
  const i0 = Math.floor((x - r) / CELL), i1 = Math.floor((x + r) / CELL), j0 = Math.floor((z - r) / CELL), j1 = Math.floor((z + r) / CELL);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const a = grid.get(gkey(i, j)); if (!a) continue;
    for (const c of a) { if (Math.hypot(c.x - x, c.z - z) < radiusOf(c) + r && !out.includes(c)) out.push(c); }
  }
  return out;
}

/** Box-local coordinates of a world point. */
function toBox(c: BoxCollider, x: number, z: number): [number, number] {
  const dx = x - c.x, dz = z - c.z; const cs = Math.cos(c.rot), sn = Math.sin(c.rot);
  return [dx * cs - dz * sn, dx * sn + dz * cs];
}
/** Top surface height of a collider at (x, z), or -Infinity if (x, z) is outside its footprint. */
export function colliderTopAt(c: StaticCollider, x: number, z: number): number {
  if (c.shape === 'cyl') return Math.hypot(x - c.x, z - c.z) <= c.r ? c.y1 : -Infinity;
  const [lx, lz] = toBox(c, x, z);
  if (Math.abs(lx) > c.hx || Math.abs(lz) > c.hz) return -Infinity;
  return c.ramp ? c.ramp[0] + (c.ramp[1] - c.ramp[0]) * ((lz + c.hz) / (2 * c.hz)) : c.y1;
}

const tmp: StaticCollider[] = [];
/**
 * Highest walkable structure surface under (x, z) that is at most `stepUp` above `yFeet` (decks, floors, wall
 * walks, ramps, stairs). -Infinity if none: use max(sampleHeight(x, z), this) as the ground.
 */
export function surfaceHeightAt(x: number, z: number, yFeet: number, stepUp = 0.55): number {
  let best = -Infinity;
  for (const c of staticCollidersNear(x, z, 0.01, tmp)) {
    if (!c.walk) continue;
    const t = colliderTopAt(c, x, z);
    if (t > best && t <= yFeet + stepUp) best = t;
  }
  return best;
}

/**
 * Push a vertical body circle (feet y0, head y1, radius r) out of solid structure. Surfaces the body can step
 * onto (top <= y0 + stepUp) do not block. Returns the corrected [x, z] (unchanged if free).
 */
export function resolveStaticCircle(x: number, z: number, r: number, y0: number, y1: number, stepUp = 0.55): [number, number] {
  for (let iter = 0; iter < 3; iter++) {
    let moved = false;
    for (const c of staticCollidersNear(x, z, r + 0.5, tmp)) {
      if (c.y0 >= y1) continue;
      if (c.shape === 'cyl') {
        if (c.y1 <= y0 + stepUp) continue;
        const dx = x - c.x, dz = z - c.z; const d = Math.hypot(dx, dz); const m = c.r + r;
        if (d >= m) continue;
        const ux = d > 1e-6 ? dx / d : 1, uz = d > 1e-6 ? dz / d : 0; x = c.x + ux * m; z = c.z + uz * m; moved = true;
      } else {
        const [lx, lz] = toBox(c, x, z);
        const qx = Math.max(-c.hx, Math.min(c.hx, lx)), qz = Math.max(-c.hz, Math.min(c.hz, lz));
        const top = c.ramp ? c.ramp[0] + (c.ramp[1] - c.ramp[0]) * ((qz + c.hz) / (2 * c.hz)) : c.y1;
        if (top <= y0 + stepUp) continue;
        let ex = lx - qx, ez = lz - qz; let d = Math.hypot(ex, ez);
        if (d >= r) continue;
        if (d < 1e-6) { // centre inside: exit through the nearest face
          const px = c.hx - Math.abs(lx), pz = c.hz - Math.abs(lz);
          if (px < pz) { ex = Math.sign(lx) || 1; ez = 0; d = 0; lx > 0 ? (ex = 1) : (ex = -1); }
          else { ex = 0; ez = Math.sign(lz) || 1; }
          const nlx = ex ? Math.sign(ex) * (c.hx + r) : lx, nlz = ez ? Math.sign(ez) * (c.hz + r) : lz;
          const cs = Math.cos(c.rot), sn = Math.sin(c.rot);
          x = c.x + nlx * cs + nlz * sn; z = c.z - nlx * sn + nlz * cs; moved = true; continue;
        }
        const k = (r - d) / d; const nlx = lx + ex * k, nlz = lz + ez * k;
        const cs = Math.cos(c.rot), sn = Math.sin(c.rot);
        x = c.x + nlx * cs + nlz * sn; z = c.z - nlx * sn + nlz * cs; moved = true;
      }
    }
    if (!moved) break;
  }
  return [x, z];
}

/**
 * Ray vs static structure (bullets, camera boom). Direction need not be normalised; returns the hit distance
 * along the ray in units of |d| (t in [0, maxT]) and the collider, or null.
 */
export function raycastStatic(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT = 1): { t: number; collider: StaticCollider } | null {
  const ex = ox + dx * maxT, ez = oz + dz * maxT;
  const mx = (ox + ex) / 2, mz = (oz + ez) / 2; const half = Math.hypot(ex - ox, ez - oz) / 2;
  let best: { t: number; collider: StaticCollider } | null = null;
  for (const c of staticCollidersNear(mx, mz, half + 0.5, tmp)) {
    const t = c.shape === 'cyl' ? rayCyl(c, ox, oy, oz, dx, dy, dz) : rayBox(c, ox, oy, oz, dx, dy, dz);
    if (t !== null && t >= 0 && t <= maxT && (!best || t < best.t)) best = { t, collider: c };
  }
  return best;
}
function rayBox(c: BoxCollider, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number | null {
  const cs = Math.cos(c.rot), sn = Math.sin(c.rot);
  const [lx, lz] = toBox(c, ox, oz); const ldx = dx * cs - dz * sn, ldz = dx * sn + dz * cs;
  let t0 = -Infinity, t1 = Infinity;
  const slab = (o: number, d: number, lo: number, hi: number) => {
    if (Math.abs(d) < 1e-9) return o >= lo && o <= hi;
    let a = (lo - o) / d, b = (hi - o) / d; if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, b); return t0 <= t1;
  };
  if (!slab(lx, ldx, -c.hx, c.hx) || !slab(oy, dy, c.y0, c.y1) || !slab(lz, ldz, -c.hz, c.hz)) return null;
  if (c.ramp) { // refine against the sloped top: march the entry point up to the surface
    const t = Math.max(0, t0); const pz = lz + ldz * t, py = oy + dy * t;
    const top = c.ramp[0] + (c.ramp[1] - c.ramp[0]) * ((pz + c.hz) / (2 * c.hz));
    if (py > top) {
      const k = (c.ramp[1] - c.ramp[0]) / (2 * c.hz); const denom = dy - k * ldz;
      if (Math.abs(denom) < 1e-9) return null;
      const tr = (c.ramp[0] + k * (lz + c.hz) - oy) / denom;
      return tr >= t0 && tr <= t1 ? tr : null;
    }
  }
  return t0 >= 0 ? t0 : (t1 >= 0 ? 0 : null);
}
function rayCyl(c: CylCollider, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number | null {
  const fx = ox - c.x, fz = oz - c.z; const a = dx * dx + dz * dz; let t0 = -Infinity, t1 = Infinity;
  if (a < 1e-12) { if (fx * fx + fz * fz > c.r * c.r) return null; }
  else {
    const b = 2 * (fx * dx + fz * dz), cc = fx * fx + fz * fz - c.r * c.r; const disc = b * b - 4 * a * cc;
    if (disc < 0) return null; const q = Math.sqrt(disc); t0 = (-b - q) / (2 * a); t1 = (-b + q) / (2 * a);
  }
  if (Math.abs(dy) < 1e-9) { if (oy < c.y0 || oy > c.y1) return null; }
  else { let a2 = (c.y0 - oy) / dy, b2 = (c.y1 - oy) / dy; if (a2 > b2) [a2, b2] = [b2, a2]; t0 = Math.max(t0, a2); t1 = Math.min(t1, b2); }
  if (t0 > t1) return null;
  return t0 >= 0 ? t0 : (t1 >= 0 ? 0 : null);
}

/** Loot spots / bot spawns of one location. */
export function lootForPoi(poiId: string): LootSpot[] { return LOOT_SPOTS.filter((l) => l.poiId === poiId); }
export function botsForPoi(poiId: string): BotSpawn[] { return BOT_SPAWNS.filter((b) => b.poiId === poiId); }
