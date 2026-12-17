// Builds all procedural models. Usage: node tools/assets/build-proc.mjs [filter]
// Writes GLBs into client/public/assets/<category>/ and metadata (bounds, markers) to tools/assets/proc-meta.json
import fs from 'node:fs';
import * as W from './proc/weapons.mjs';
import * as B from './proc/boats.mjs';
import * as S from './proc/structures.mjs';
import * as P from './proc/pois.mjs';
const extraFile = new URL('./extra-meta.json', import.meta.url).pathname;
const extra = fs.existsSync(extraFile) ? JSON.parse(fs.readFileSync(extraFile, 'utf8')) : {};
const OUT = new URL('../../client/public/assets/', import.meta.url).pathname;
const metaFile = new URL('./asset-meta.json', import.meta.url).pathname;
const meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : {};
const jobs = {
  boats: { boat_raft: B.raft, boat_skiff: B.skiff, boat_trawler: B.trawler, boat_runner: B.runner, boat_tug: B.tug },
  props: { loot_sack: S.lootSack, workbench: S.workbench, rope_coil: S.ropeCoil, net_pile: S.netPile, fence_wood: S.fence, fence_rope: S.fenceRope, lantern_post: S.lanternPost, wreck_debris: S.wreckDebris },
  buildings: { shack: S.shack, stilt_house: S.stiltHouse, stilt_house_b: () => S.stiltHouseVariant('b'), stilt_house_c: () => S.stiltHouseVariant('c'), water_tower: S.waterTower, lighthouse: S.lighthouse, tower_wood: S.towerWood, wreck_hull: S.wreckHull,
    rig_deck: S.rigDeck, rig_leg: S.rigLeg, rig_scaffold: S.rigScaffold, rig_stairs: S.rigStairs, rig_railing: S.rigRailing, rig_tank: S.rigTank, rig_crane: S.crane },
  // level-design pieces for the named locations (placed by shared/pois.ts)
  buildings_poi: { freighter_bow: P.freighterBow, freighter_stern: P.freighterStern, rig_column: P.rigColumn, rig_brace: P.rigBrace, rig_girder: P.rigGirder,
    rig_derrick: P.rigDerrick, rig_helipad: P.rigHelipad, rig_module: P.rigModule, rig_flare: P.rigFlare, rig_ladder: P.rigLadder, rig_landing: P.rigLanding,
    rig_pipes: P.rigPipes, container: P.container, boardwalk: P.boardwalk, stone_house: P.stoneHouse, adit_frame: P.aditFrame, hoist: P.hoist,
    timber_frame: P.timberFrame, palisade: P.palisade, cave_mouth: P.caveMouth },
  props_poi: { tarp_camp: P.tarpCamp, campfire: P.campfire, mine_rails: P.mineRails, mine_cart: P.mineCart, stone_steps: P.stoneSteps, sandbag_wall: P.sandbagWall, dinghy: P.dinghy, driftwood_pile: P.driftwoodPile },
  weapons: { wpn_pipe_pistol: W.pipePistol, wpn_revolver: W.revolver, wpn_smg: W.smg, wpn_shotgun: W.shotgun, wpn_harpoon: W.harpoon, wpn_ar: W.ar, thr_pipe_bomb: W.pipeBomb, thr_molotov: W.molotov },
};
const filter = process.argv[2];
for (const [cat0, list] of Object.entries(jobs)) {
  const cat = cat0.replace(/_poi$/, '');
  for (const [key, fn] of Object.entries(list)) {
    if (filter && !key.includes(filter) && cat !== filter && cat0 !== filter) continue;
    fs.mkdirSync(OUT + cat, { recursive: true });
    let m = fn(); let boat;
    if (m.boat) { boat = m.boat; m = m.m; }
    meta[key] = { cat, ...(await m.write(`${OUT}${cat}/${key}.glb`)) };
    if (boat) {
      const r = (v) => Math.round(v * 1000) / 1000; const mn = meta[key].min, mx = meta[key].max;
      const rv = (a) => a.map(r);
      extra[key] = { boat: { ...boat, length: r(mx[2] - mn[2]), beam: r(mx[0] - mn[0]), height: r(mx[1] - mn[1]), draft: r(boat.draft), depth: r(-mn[1]),
        engine: rv(boat.engine), hold: rv(boat.hold), driver: { ...boat.driver, pos: rv(boat.driver.pos) }, passengers: boat.passengers.map((p) => ({ ...p, pos: rv(p.pos) })) } };
    }
    console.log(key, JSON.stringify(meta[key]));
  }
}
fs.writeFileSync(metaFile, JSON.stringify(meta, null, 1));
fs.writeFileSync(extraFile, JSON.stringify(extra, null, 1));
