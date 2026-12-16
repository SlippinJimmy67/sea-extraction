// Generates client/src/assets/manifest.ts from the curated list below + tools/assets/asset-meta.json
// (bounds/markers written by the build scripts). Usage: node tools/assets/gen-manifest.mjs
import fs from 'node:fs';
import path from 'node:path';

const ROOT = new URL('../../', import.meta.url).pathname;
const PUB = path.join(ROOT, 'client/public/');
const meta = JSON.parse(fs.readFileSync(new URL('./asset-meta.json', import.meta.url), 'utf8'));
const extra = fs.existsSync(new URL('./extra-meta.json', import.meta.url)) ? JSON.parse(fs.readFileSync(new URL('./extra-meta.json', import.meta.url), 'utf8')) : {};

// source ids -> see CREDITS.md
const SRC = { proc: 'saltwake-procedural', ph: 'polyhaven', q: 'quaternius-universal', kenney: 'kenney', oga: 'opengameart' };

const CHAR_CLIPS = {
  idle: 'Idle_Loop', walk: 'Walk_Loop', run: 'Jog_Fwd_Loop', sprint: 'Sprint_Loop',
  jumpStart: 'Jump_Start', jumpLoop: 'Jump_Loop', jumpLand: 'Jump_Land', death: 'Death01',
  aimIdle: 'Pistol_Idle_Loop', aim: 'Pistol_Aim_Neutral', aimUp: 'Pistol_Aim_Up', aimDown: 'Pistol_Aim_Down', shoot: 'Pistol_Shoot', reload: 'Pistol_Reload',
  swimIdle: 'Swim_Idle_Loop', swim: 'Swim_Fwd_Loop', sit: 'Sitting_Idle_Loop', sitEnter: 'Sitting_Enter', sitExit: 'Sitting_Exit', drive: 'Driving_Loop',
  crouchIdle: 'Crouch_Idle_Loop', crouchWalk: 'Crouch_Fwd_Loop', hit: 'Hit_Chest', hitHead: 'Hit_Head', knockback: 'Hit_Knockback', roll: 'Roll',
  interact: 'Interact', pickup: 'PickUp_Table', openChest: 'Chest_Open', climb: 'ClimbUp_1m_RM', melee: 'Sword_Attack', meleeIdle: 'Sword_Idle',
  meleeHook: 'Melee_Hook', punch: 'Punch_Jab', throw: 'OverhandThrow', repair: 'Fixing_Kneeling', carry: 'Walk_Carry_Loop', consume: 'Consume', lanternIdle: 'Idle_Lantern_Loop', railIdle: 'Idle_Rail_Loop',
};

/** [key, category, file (relative to assets/), label, source, extra] */
const MODELS = [
  ['char_player', 'characters', 'characters/char_player.glb', 'Player (castaway)', SRC.q, { skinned: true, animLib: 'anim_ual', clips: CHAR_CLIPS }],
  ['char_player_f', 'characters', 'characters/char_player_f.glb', 'Player (castaway, female)', SRC.q, { skinned: true, animLib: 'anim_ual', clips: CHAR_CLIPS }],
  ['char_pirate', 'characters', 'characters/char_pirate.glb', 'Pirate deckhand', SRC.q, { skinned: true, animLib: 'anim_ual', clips: CHAR_CLIPS }],
  ['char_pirate_captain', 'characters', 'characters/char_pirate_captain.glb', 'Pirate captain', SRC.q, { skinned: true, animLib: 'anim_ual', clips: CHAR_CLIPS }],
  ['anim_ual', 'anims', 'characters/anims_ual.glb', 'Animation library (UAL1+2 subset)', SRC.q, {}],
];
for (const [k, label] of [['wpn_pipe_pistol', 'Pipe Pistol'], ['wpn_revolver', 'Nail Revolver'], ['wpn_smg', 'Scrap SMG'], ['wpn_shotgun', 'Coachgun'],
  ['wpn_rifle', 'Driftwood Rifle'], ['wpn_harpoon', 'Harpoon Gun'], ['wpn_ar', 'Rigger AR'], ['wpn_machete', 'Machete'], ['thr_pipe_bomb', 'Pipe bomb'], ['thr_molotov', 'Molotov']]) {
  MODELS.push([k, 'weapons', `weapons/${k}.glb`, label, ['wpn_rifle', 'wpn_machete'].includes(k) ? SRC.ph : SRC.proc, {}]);
}
for (const [k, label] of [['boat_raft', 'Driftwood Raft'], ['boat_skiff', 'Patchwork Skiff'], ['boat_trawler', 'Trawler'], ['boat_runner', 'Runner'], ['boat_tug', 'Ironclad Tug']]) {
  MODELS.push([k, 'boats', `boats/${k}.glb`, label, SRC.proc, {}]);
}
// everything else is discovered from asset-meta.json (props/buildings)
const LABELS = {};
for (const [k, m] of Object.entries(meta)) {
  if (MODELS.some((e) => e[0] === k)) continue;
  if (!['props', 'buildings'].includes(m.cat)) continue;
  const file = m.kit || `${m.cat}/${k}.glb`;
  MODELS.push([k, m.cat, file, LABELS[k] || k.replace(/_/g, ' '), m.src ? SRC.ph : SRC.proc, m.node ? { node: m.node } : {}]);
}

const lines = [];
const missing = [];
const keys = [];
for (const [key, category, file, label, source, ex] of MODELS) {
  if (!fs.existsSync(path.join(PUB, 'assets', file))) { missing.push(key); continue; }
  const m = meta[key] || {}; const x = extra[key] || {};
  const e = { url: `assets/${file}`, kind: 'model', category, label, source, scale: 1, offset: [0, 0, 0], rotationY: 0 };
  if (m.min && m.max) e.size = m.max.map((v, i) => +(v - m.min[i]).toFixed(3));
  if (m.min) e.bounds = { min: m.min.map((v) => +v.toFixed(3)), max: m.max.map((v) => +v.toFixed(3)) };
  if (ex.node) e.node = ex.node;
  if (ex.skinned) e.skinned = true;
  if (ex.animLib) e.animLib = ex.animLib;
  if (ex.clips) e.clips = ex.clips;
  if (x.size) e.size = x.size;
  if (m.markers && Object.keys(m.markers).length) e.markers = Object.keys(m.markers);
  if (category === 'weapons' && m.markers) {
    const mk = m.markers; const len = +(m.max[2] - m.min[2]).toFixed(3);
    e.meta = { type: 'weapon', grip: mk.grip || [0, 0, 0], muzzle: mk.muzzle || mk.tip || [0, 0, 0], support: mk.support || mk.grip || [0, 0, 0], sight: mk.sight || mk.grip || [0, 0, 0], length: len };
  }
  if (category === 'boats' && x.boat) e.meta = { type: 'boat', ...x.boat };
  if (x.meta) e.meta = { ...(e.meta || {}), ...x.meta };
  keys.push(key);
  lines.push(`  ${key}: ${JSON.stringify(e)},`);
}

// audio: discovered from client/public/assets/audio/*.ogg + audio-meta (volume/loop/source)
const audioMeta = fs.existsSync(new URL('./audio-meta.json', import.meta.url)) ? JSON.parse(fs.readFileSync(new URL('./audio-meta.json', import.meta.url), 'utf8')) : {};
for (const f of fs.existsSync(path.join(PUB, 'assets/audio')) ? fs.readdirSync(path.join(PUB, 'assets/audio')).sort() : []) {
  if (!/\.(ogg|mp3)$/.test(f)) continue;
  const key = f.replace(/\.(ogg|mp3)$/, '');
  const am = audioMeta[key] || {};
  const e = { url: `assets/audio/${f}`, kind: 'audio', category: 'audio', label: key, source: am.source || 'unknown', scale: 1, offset: [0, 0, 0], rotationY: 0,
    volume: am.volume ?? 1, loop: !!am.loop, positional: am.positional ?? !/^(ui_|amb_|music_)/.test(key.replace(/^sfx_/, '')) };
  if (am.duration) e.duration = am.duration;
  keys.push(key); lines.push(`  ${key}: ${JSON.stringify(e)},`);
}
// shared PBR texture sets
for (const f of fs.readdirSync(path.join(PUB, 'assets/textures')).sort()) {
  if (!/_diff\.jpg$/.test(f)) continue;
  const base = f.replace(/_diff\.jpg$/, '');
  for (const map of ['diff', 'nor', 'arm']) {
    const key = `tex_${base}_${map}`;
    keys.push(key);
    lines.push(`  ${key}: ${JSON.stringify({ url: `assets/textures/${base}_${map}.jpg`, kind: 'texture', category: 'textures', label: `${base} ${map}`, source: SRC.ph, scale: 1, offset: [0, 0, 0], rotationY: 0 })},`);
  }
}

const out = `/**
 * OWNER: asset worker. GENERATED by tools/assets/gen-manifest.mjs — do not edit by hand; edit the generator.
 *
 * Conventions for every model:
 *  - 1 unit = 1 meter, +Y up. Models face/point +Z (characters look toward +Z, boat bows at +Z, gun barrels along +Z).
 *  - Origin: characters/props/buildings = base center (on the ground). Weapons = grip point (firing hand).
 *    Boats = design waterline at hull center (y=0 floats on the sea surface). Docks = deck top (poles go below).
 *  - Characters ~1.8 m, share one skeleton (Quaternius Universal rig); clips live in the shared \`anim_ual\` library
 *    and bind by bone name. Use \`entry.clips\` (semantic name -> clip name).
 *  - Procedural models carry named marker nodes (\`markers\`), also listed numerically in \`meta\`.
 *  - Shared PBR textures live in assets/textures (\`tex_*\` keys: _diff sRGB, _nor OpenGL normal, _arm = AO/Rough/Metal).
 */
export type Vec3 = [number, number, number];
export type AssetKind = 'model' | 'audio' | 'texture';
export type AssetCategory = 'characters' | 'anims' | 'weapons' | 'boats' | 'props' | 'buildings' | 'audio' | 'textures';

export interface WeaponMeta { type: 'weapon'; grip: Vec3; muzzle: Vec3; support: Vec3; sight: Vec3; length: number }
export interface BoatSeat { pos: Vec3; pose: 'drive' | 'sit' | 'stand' }
export interface BoatMeta {
  type: 'boat';
  length: number; beam: number; height: number;
  /** Deck / floor height above the waterline (y of the surface you stand on). */
  deckHeight: number;
  /** Waterline y in model space (always 0 by convention) and hull depth below it. */
  waterline: number; draft: number;
  /** Deepest point below the waterline incl. props/rudder/outboard leg. */
  depth: number;
  driver: BoatSeat; passengers: BoatSeat[];
  /** Where the propeller/oar churns the water (wake + engine sound source). */
  engine: Vec3;
  /** Cargo hold / stash point. */
  hold: Vec3;
}
export type AssetMeta = WeaponMeta | BoatMeta | ({ type: 'other' } & Record<string, unknown>);

export interface AssetEntry {
  url: string;
  kind: AssetKind;
  category: AssetCategory;
  label: string;
  /** Credit id, see CREDITS.md. */
  source: string;
  /** Extra transform applied by the loader (models are pre-normalized, so these are identity). */
  scale: number; offset: Vec3; rotationY: number;
  /** Normalized size (m) and bounds in model space. */
  size?: Vec3; bounds?: { min: Vec3; max: Vec3 };
  /** For kit files: name of the node to instance from the shared GLB. */
  node?: string;
  skinned?: boolean;
  /** Key of the animation library providing this model's clips. */
  animLib?: string;
  /** Semantic clip name -> clip name in the library. */
  clips?: Record<string, string>;
  markers?: string[];
  meta?: AssetMeta;
  // audio
  volume?: number; loop?: boolean; positional?: boolean; duration?: number;
}

export type AssetKey =
${keys.map((k) => `  | '${k}'`).join('\n')};

export const MANIFEST: Record<AssetKey, AssetEntry> = {
${lines.join('\n')}
};

export const ASSET_KEYS = Object.keys(MANIFEST) as AssetKey[];
export function isAssetKey(k: string): k is AssetKey { return k in MANIFEST; }
/** Weapon metadata (grip/muzzle/support/sight in model space, meters). */
export function weaponMeta(key: AssetKey): WeaponMeta | undefined { const m = MANIFEST[key].meta; return m?.type === 'weapon' ? m : undefined; }
/** Boat metadata (seats, deck height, draft...). */
export function boatMeta(key: AssetKey): BoatMeta | undefined { const m = MANIFEST[key].meta; return m?.type === 'boat' ? m : undefined; }
`;
fs.writeFileSync(path.join(ROOT, 'client/src/assets/manifest.ts'), out);
console.log(`manifest: ${keys.length} keys; missing files: ${missing.join(', ') || 'none'}`);
