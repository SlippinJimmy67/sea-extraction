/**
 * OWNER: gameplay worker. Scripted input runs for headless screenshots:
 *   ?autotest=walk|wade|crouch|boat|board|deck|aim|swim|shoot|loot|extract|inventory|dock|rig|fort|village
 *   feel3: shoot_pistol|shoot_revolver|shoot_shotgun|shoot_rifle|shoot_ar|scope|reload|death|ladder
 *   cave4: ?autotest=cave_arch|cave_adit|cave_den|cave_sink, cave_at&at=x,y,z,yaw[&pitch=rad][&pirates=1] (any pose, held)
 *   prog3: ?autotest=craft|dockyard|skiff|raid|raided|ward (progression presets, server/src/progDebug.ts)
 * Combat / loot runs use debug kits and a strafing target dummy; `each` hooks keep the aim on the target.
 */
import { BTN } from '@shared/sim/types';
import type { DebugJoin } from '@shared/protocol';
import type { BoatType } from '@shared/boats';
import { aimRay } from '@shared/sim/weapons';
import { playerHitbox } from '@shared/sim/hitscan';
import type { Vec3 } from '@shared/sim/math';
import type { ScriptStep } from './input';
import { ISLANDS } from '@shared/world';
import { HOMESTEADS, LADDERS, POIS } from '@shared/pois';
import type { Game } from './game';
import { eventsAutotest } from './eventsAutotest'; // events6
import { losClear } from '@shared/ai/los'; // play7

export interface AutotestPlan { debug: DebugJoin; steps: ScriptStep[]; }

/** World pose [x, y, z, yaw] at island-local (lx, lz), facing island-local (tx, tz) (same frame as shared/pois.ts Site). */
function islandPose(islandId: string, lx: number, ly: number, lz: number, tx: number, tz: number): number[] {
  const isl = ISLANDS.find((i) => i.id === islandId)!; const c = Math.cos(isl.rot), s = Math.sin(isl.rot);
  const w = (x: number, z: number) => [isl.x + x * c - z * s, isl.z + x * s + z * c];
  const [x, z] = w(lx, lz); const [ax, az] = w(tx, tz);
  return [x, ly, z, Math.atan2(ax - x, az - z)];
}
/** First homestead's dock: shore end (local x 25), facing out along the planks. */
function dockPose(): number[] {
  const h = HOMESTEADS[0]; const isl = ISLANDS.find((i) => i.id === h.islandId)!;
  const ax = Math.cos(isl.rot), az = Math.sin(isl.rot);
  return [h.dockEnd[0] - ax * 20, h.dockEnd[1], h.dockEnd[2] - az * 20, Math.atan2(ax, az)];
}
/** Rig 7 (unrotated site at the island centre): world pose at rig-local (x, y, z) facing (tx, tz). */
function rigPose(x: number, y: number, z: number, tx: number, tz: number): number[] {
  const r = POIS.find((p) => p.id === 'rig')!;
  return [r.x + x, y, r.z + z, Math.atan2(tx - x, tz - z)];
}
/** Fort courtyard: island-local offsets from the fort centre (22, -4), pad height 19. */
const fortPose = (dx: number, dz: number, tx: number, tz: number) => islandPose('fort', 22 + dx, 19, -4 + dz, 22 + tx, -4 + tz);

const O: Vec3 = [0, 0, 0], D: Vec3 = [0, 0, 0];
/** Point the camera at the nearest other player (chest or head). */
function aimAtTarget(game: () => Game | null | undefined, part: 'body' | 'head' = 'body'): void {
  const g = game(); const pred = g?.net.predictor; const me = pred?.me; if (!g || !pred || !me) return;
  const sample = g.net.snaps.sample(g.net.serverTime() - 0.1);
  let best: ReturnType<typeof playerHitbox> | null = null; let bd = Infinity;
  const cam = g.rig.camera.position;
  for (const p of sample.players.values()) {
    if (p.id === me.id || p.hp <= 0) continue;
    const box = playerHitbox(p, pred.world.boats); let d = Math.hypot(box.ax - g.myPos.x, box.az - g.myPos.z);
    // play7: like a player, prefer someone you can actually see (chest in view) over the nearest one behind a crest
    if (!losClear(cam.x, cam.y, cam.z, (box.ax + box.bx) / 2, (box.ay + box.by) / 2 + 0.1, (box.az + box.bz) / 2)) d += 200;
    if (d < bd) { bd = d; best = box; }
  }
  if (!best) return;
  const [tx, ty, tz] = part === 'head' ? [best.hx, best.hy, best.hz] : [(best.ax + best.bx) / 2, (best.ay + best.by) / 2 + 0.1, (best.az + best.bz) / 2];
  let yaw = g.rig.yaw, pitch = g.rig.pitch;
  for (let i = 0; i < 3; i++) {
    aimRay({ ...me, yaw, pitch, aim: true }, pred.world.boats, O, D);
    yaw = Math.atan2(tx - O[0], tz - O[2]); pitch = Math.atan2(ty - O[1], Math.hypot(tx - O[0], tz - O[2]));
  }
  g.rig.yaw = yaw; g.rig.pitch = pitch;
}

/** feel3: a ladder foot on dry land, 0.9 m back from the rungs, facing them. */
function ladderPose(): number[] {
  const l = LADDERS.find((q) => q.y0 > 1) ?? LADDERS[0];
  const fx = Math.sin(l.face), fz = Math.cos(l.face);
  return [l.x - fx * 0.9, l.y0 + 0.05, l.z - fz * 0.9, l.face];
}
/** feel3: hip-fire then ADS bursts with one weapon at a strafing dummy (ends mid-shot). */
function shootPlan(weapon: string, dist: number, track: () => void, fire = 0.6, slot = 0): AutotestPlan {
  return {
    debug: { kit: [weapon, 'machete', 'bandage'], dummy: -dist },
    steps: [
      { dur: 0.8, slot }, { dur: 1.0, look: [1430, 0], slot },
      { dur: 0.4, each: track, slot },
      { dur: fire, btn: BTN.FIRE, each: track, slot },
      { dur: 0.5, btn: BTN.AIM, each: track, slot },
      { dur: 0.25, btn: BTN.AIM | BTN.FIRE, each: track, slot },
    ],
  };
}
/** [bots] Turn the camera toward the nearest boat other than our own (patrol autotest). */
function lookAtOtherBoat(game: () => Game | null | undefined): void {
  const g = game(); const me = g?.net.predictor?.me; if (!g || !me) return;
  let best: { x: number; z: number } | null = null; let bd = Infinity;
  for (const b of g.net.snaps.sample(g.net.serverTime() - 0.1).boats.values()) {
    if (b.id === me.boat) continue;
    const d = Math.hypot(b.x - g.myPos.x, b.z - g.myPos.z); if (d < bd) { bd = d; best = b; }
  }
  if (!best) return;
  const want = Math.atan2(best.x - g.myPos.x, best.z - g.myPos.z);
  let d = want - g.rig.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
  g.rig.yaw += d * 0.08; g.rig.pitch = -0.12;
}
/** cave4: hold the camera on a fixed heading / pitch (cave screenshots). */
function holdView(game: () => Game | null | undefined, yaw: number, pitch: number): () => void {
  return () => { const g = game(); if (g) { g.rig.yaw = yaw; g.rig.pitch = pitch; } };
}
/** [bots] Palm Cay pirates: island pose (world) ~26 m from the deckhand pair's spawn, facing them. */
function cayPose(): number[] {
  const sx = 694.1, sz = 85.4; const x = 674, z = 76; // ahead of them along their patrol (inside their view cone)
  return [x, 2.5, z, Math.atan2(sx - x, sz - z)];
}

export function autotestPlan(name: string, boat: BoatType | null, game: () => Game | null | undefined = () => null): AutotestPlan | null {
  const track = () => aimAtTarget(game);
  switch (name) {
    case 'shoot': return { // ADS + SMG bursts at a strafing dummy inland; ends mid-burst (muzzle flash, tracers, hit markers)
      debug: { kit: ['smg', 'revolver', 'machete', 'bandage'], dummy: -9 },
      steps: [
        { dur: 0.8, slot: 0 }, { dur: 1.0, look: [1430, 0], slot: 0 },
        { dur: 0.6, btn: BTN.AIM, each: track, slot: 0 },
        { dur: 0.5, btn: BTN.AIM | BTN.FIRE, each: track, slot: 0 },
        { dur: 0.5, btn: BTN.AIM, each: track, slot: 0 },
        { dur: 0.32, btn: BTN.AIM | BTN.FIRE, each: track, slot: 0 },
      ],
    };
    // ── feel3 screenshot runs ──
    case 'shoot_pistol': return shootPlan('pipe_pistol', 8, track, 0.6, 1);
    case 'shoot_revolver': return shootPlan('revolver', 10, track, 0.6, 1);
    case 'shoot_shotgun': return shootPlan('shotgun', 7, track, 0.3);
    case 'shoot_rifle': return shootPlan('rifle', 20, track, 0.3);
    case 'shoot_ar': return shootPlan('ar', 14, track);
    case 'scope': return { // rifle ADS through the scope at a dummy 30 m away, holding breath (Shift)
      debug: { kit: ['rifle', 'bandage'], dummy: -30 },
      steps: [{ dur: 0.8, slot: 0 }, { dur: 1.0, look: [1430, 0], slot: 0 }, { dur: 1.0, btn: BTN.AIM, each: track, slot: 0 }, { dur: 0.6, btn: BTN.AIM | BTN.SPRINT, each: track, slot: 0 }],
    };
    case 'reload': return { // AR: burst, then R; ends mid-reload (mag out, left hand at the well)
      debug: { kit: ['ar', 'bandage'], dummy: -12 },
      steps: [{ dur: 0.8, slot: 0 }, { dur: 1.0, look: [1430, 0], slot: 0 }, { dur: 0.5, btn: BTN.FIRE, each: track, slot: 0 }, { dur: 0.3, slot: 0 }, { dur: 0.2, tap: BTN.RELOAD, slot: 0 }, { dur: 0.9, slot: 0 }],
    };
    case 'death': return { // beach spawn: coachgun at a dummy 4 m ahead on the sand until it drops; watch the body settle + its gear sack
      debug: { start: 'shore', kit: ['shotgun', 'bandage'], dummy: 4 },
      steps: [{ dur: 1.0, slot: 0 }, { dur: 0.4, btn: BTN.AIM, each: track, slot: 0 }, { dur: 0.15, btn: BTN.AIM | BTN.FIRE, each: track, slot: 0 }, { dur: 0.35, btn: BTN.AIM, each: track, slot: 0 }, { dur: 0.15, btn: BTN.AIM | BTN.FIRE, each: track, slot: 0 }, { dur: 0.5, slot: 0 }],
    };
    case 'ladder': return { // walk into a watchtower ladder, climb hand over hand, orbit to the side
      debug: { at: ladderPose(), kit: ['rifle', 'revolver'] },
      steps: [{ dur: 0.8 }, { dur: 0.6, mz: 1 }, { dur: 0.9, mz: 1, look: [700, 0] }],
    };
    case 'loot': return { // next to a Palm Cay crate: E → search, items reveal one by one (ends mid-search)
      debug: { start: 'loot' },
      steps: [{ dur: 1.2 }, { dur: 0.2, tap: BTN.INTERACT }, { dur: 1.3 }],
    };
    case 'inventory': return { // search, take all, show equipment + backpack + emptied crate
      debug: { start: 'loot', kit: ['shotgun', 'revolver', 'vest_scrap', 'bandage', 'medkit'] },
      steps: [{ dur: 1.2 }, { dur: 0.2, tap: BTN.INTERACT }, { dur: 3.2 }, { dur: 0.6, run: () => game()?.net.invOp({ k: 'takeAll' }) }, { dur: 0.4 }],
    };
    case 'extract': return { // on your own boat at the home mooring with loot: hold E to unload → trip summary
      debug: { start: 'dock', boat: boat ?? 'skiff', kit: ['smg', 'brass', 'optics', 'electronics', 'engine_parts', 'radio_parts'] },
      steps: [{ dur: 1.0 }, { dur: 1.0, look: [700, 60] }, { dur: 3.0, btn: BTN.INTERACT }, { dur: 0.8 }],
    };
    case 'dock': return { // homestead dock: walk out along the planks to the T-head (no swimming), look back at the raft
      debug: { at: dockPose() },
      steps: [{ dur: 0.8 }, { dur: 3.2, mz: 1 }, { dur: 0.6 }, { dur: 1.0, look: [520, 40] }],
    };
    case 'rig': return { // Rig 7 drill deck (L3): stroll toward the derrick, look over the rail
      debug: { at: rigPose(8, 22, 1, 1, -5), kit: ['rifle'] },
      steps: [{ dur: 0.8 }, { dur: 1.4, mz: 1 }, { dur: 0.6, look: [-260, 30] }, { dur: 0.6 }],
    };
    case 'fort': return { // Fort Calloway courtyard: SMG bursts into the west curtain wall from 5 m (impact decals)
      debug: { at: fortPose(-13, 10, -19.5, 10), kit: ['smg', 'revolver'] },
      steps: [{ dur: 0.8, slot: 0 }, { dur: 0.6, btn: BTN.AIM, slot: 0 }, { dur: 0.9, btn: BTN.AIM | BTN.FIRE, slot: 0, look: [110, 0] }, { dur: 2.0, btn: BTN.AIM, slot: 0 }],
    };
    case 'village': return { // Saltmarsh Village cache: E → search (ends mid-search)
      debug: { start: 'loot', lootAt: 'village' },
      steps: [{ dur: 1.2 }, { dur: 0.2, tap: BTN.INTERACT }, { dur: 1.3 }],
    };
    case 'pirates': return { // [bots] Palm Cay: two deckhands spot you, call out, open fire; you shoot back (ends mid-fight)
      debug: { at: cayPose(), kit: ['smg', 'revolver', 'machete', 'bandage', 'vest_scrap'] },
      steps: [
        { dur: 0.6, slot: 0 }, { dur: 1.8, slot: 0, btn: BTN.AIM, each: track },
        { dur: 0.5, btn: BTN.AIM | BTN.FIRE, each: track, slot: 0 }, { dur: 0.4, btn: BTN.AIM, each: track, slot: 0 },
        { dur: 0.3, btn: BTN.AIM | BTN.FIRE, each: track, slot: 0 },
      ],
    };
    case 'patrol': return { // [bots] at the helm of a skiff off Palm Cay; a pirate patrol hails, closes in and circles, gunner firing
      debug: { start: 'helm', boat: boat ?? 'skiff', near: 'cay_b', patrol: 70 },
      steps: [{ dur: 0.6 }, { dur: 1.2, mz: 0.5 }, { dur: 3.0, mz: 0.3, mx: 0.2, each: () => lookAtOtherBoat(game) }, { dur: 0.8, each: () => lookAtOtherBoat(game) }],
    };
    case 'walk': return {
      debug: { start: 'shore' },
      steps: [
        { dur: 0.6 },
        { dur: 1.0, look: [1430, 0] },                   // turn around (spawn faces the sea)
        { dur: 1.0, mz: 1 },
        { dur: 0.4, mz: 1, btn: BTN.SPRINT, tap: BTN.JUMP },
        { dur: 1.6, mz: 1, btn: BTN.SPRINT, look: [-120, 20] },
        { dur: 1.2, mz: 1, mx: 0.3, look: [-500, 0] },  // ends mid-stride, looking along the beach
      ],
    };
    case 'aim': return {
      debug: { start: 'shore' },
      steps: [{ dur: 0.6 }, { dur: 1.0, look: [1100, 0] }, { dur: 1.5, mz: 1 }, { dur: 1.0, mx: 0.6, btn: BTN.AIM }],
    };
    case 'boat': return { // at the helm, turned toward open water: full throttle, then a gentle right turn
      debug: { start: 'sea', boat: boat ?? 'skiff' },
      steps: [{ dur: 0.8 }, { dur: 3.0, mz: 1 }, { dur: 4.0, mz: 1, mx: 0.35, look: [-60, 10] }],
    };
    case 'board': return {
      debug: { start: 'water', boat: boat ?? 'raft' },
      steps: [{ dur: 1.0 }, { dur: 1.0, look: [-120, -40] }],
    };
    case 'skiff_sit': return { // first15: standing in the skiff, the free thwart is offered ("E Sit") with its ring
      debug: { start: 'deck', boat: boat ?? 'skiff' },
      steps: [{ dur: 1.2 }, { dur: 0.8, look: [0, 60] }],
    };
    case 'deck': return {
      debug: { start: 'deck', boat: boat ?? 'trawler' },
      steps: [{ dur: 0.6 }, { dur: 1.0, mz: -0.6, look: [300, 0] }, { dur: 1.0 }],
    };
    case 'wade': return { // walk from the beach spawn into the surf (spawn faces the sea), stop knee-deep, look back
      debug: { start: 'shore' },
      steps: [{ dur: 0.6 }, { dur: 2.6, mz: 1 }, { dur: 0.8 }, { dur: 1.0, look: [500, 60] }],
    };
    case 'crouch': return {
      debug: { start: 'shore' },
      steps: [{ dur: 0.6 }, { dur: 1.0, look: [1430, 0] }, { dur: 1.6, mz: 1, btn: BTN.CROUCH }, { dur: 0.6, btn: BTN.CROUCH, look: [300, 0] }],
    };
    case 'swim': return {
      debug: { start: 'water', boat: boat ?? 'raft' },
      steps: [{ dur: 0.5 }, { dur: 1.2, look: [1430, 0] }, { dur: 2.5, mz: 1 }],
    };
    // cave4: The Hollow's caves (layout in shared/cave.ts)
    case 'cave_arch': return { // skiff at the helm off the Sea Arch: motor in under the arch toward the lagoon
      debug: { start: 'helm', boat: boat ?? 'skiff', boatAt: [30, 132, Math.PI] },
      steps: [{ dur: 0.8 }, { dur: 5.5, mz: 0.8, each: holdView(game, Math.PI + 0.05, -0.05) }, { dur: 1.2, mz: 0.3, each: holdView(game, Math.PI + 0.1, 0.02) }],
    };
    case 'cave_adit': return { // the Mine Adit's portal on the east slope: walk in along the rails
      debug: { at: [162, 18, 18.5, -Math.PI / 2 - 0.15], kit: ['smg', 'revolver', 'bandage'] },
      steps: [{ dur: 0.8 }, { dur: 3.2, mz: 1, each: holdView(game, -Math.PI / 2 - 0.15, -0.05) }, { dur: 0.6 }],
    };
    case 'cave_den': return { // [bots] at the den gate with an SMG: the Quartermaster's gunners open up, you return fire
      debug: { at: [27, 3.6, -27, Math.atan2(46 - 27, -44 + 27)], kit: ['ar', 'revolver', 'machete', 'bandage', 'vest_scrap'] },
      steps: [
        // play7: hold the gate a few seconds (the gunners step out over the ramp crest to shoot), then return fire
        { dur: 0.5, slot: 0 }, { dur: 1.3, slot: 0, btn: BTN.AIM, each: track },
        { dur: 0.4, btn: BTN.AIM | BTN.FIRE, each: track, slot: 0 }, { dur: 0.2, btn: BTN.AIM | BTN.FIRE, each: track, slot: 0 },
      ],
    };
    case 'cave_sink': return { // the Summit Sinkhole from below (vis7): standing on the slipway at the pool's south edge, ~11 m off the
      // shaft's axis, looking up it (pitch > 1.1 is allowed under the shaft) so the opening sits ~40 % down the screen
      debug: { at: [7, 4, -35, Math.atan2(-3, 11.7)] },
      steps: [{ dur: 1.0, each: holdView(game, Math.atan2(-3, 11.7), 0.2) }, { dur: 2.6, each: holdView(game, Math.atan2(-3, 11.7), 1.3) }],
    };
    case 'cave_at': { // any pose: ?at=x,y,z,yaw[&pitch=rad]
      const q = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
      const at = (q.get('at') ?? '-22,3,-4,0').split(',').map(Number); const pitch = Number(q.get('pitch') ?? 0);
      return { debug: { at, kit: ['ar', 'revolver', 'bandage'], ...(q.get('boatAt') ? { boatAt: q.get('boatAt')!.split(',').map(Number), start: 'helm' as const, boat: boat ?? 'skiff' } : {}) }, steps: [{ dur: 1.0, each: holdView(game, at[3], pitch) }, { dur: 0.5, each: holdView(game, at[3], pitch) }] };
    }
    // prog3: progression runs (debug presets in server/src/progDebug.ts)
    case 'craft': return { // homestead bench T2 with a rich stash: E → workbench, pick the Coachgun (blueprint learned), craft; ends mid-craft
      debug: { prog: 'craft' },
      steps: [
        { dur: 0.6 }, { dur: 0.2, tap: BTN.INTERACT }, { dur: 0.4, run: () => game()?.gameplay.prog.bench.select('shotgun') },
        { dur: 0.3, run: () => game()?.net.progOp({ k: 'craft', recipe: 'shotgun' }) }, { dur: 2.0 },
      ],
    };
    case 'dockyard': return { // dockyard with an upgraded skiff moored alongside: E → boat path + upgrade slots
      debug: { prog: 'dockyard' },
      steps: [{ dur: 0.6 }, { dur: 0.2, tap: BTN.INTERACT }, { dur: 0.6 }],
    };
    case 'skiff': return { // the same upgraded skiff seen from the dock (plating, twin outboard, crates, jerrycans)
      debug: { prog: 'dockyard' },
      steps: [{ dur: 1.0 }, { dur: 0.8, look: [-1250, 260] }, { dur: 0.6 }],
    };
    case 'raid': return { // raider on an online owner's plot: horn + grace (3 s in this preset), then hold E at the vault (bar)
      debug: { prog: 'raid' },
      steps: [{ dur: 1.0 }, { dur: 3.4 }, { dur: 4.0, btn: BTN.INTERACT }],
    };
    case 'raided': return { // the defender's view: alarm banner, vault being cracked by a raider in front
      debug: { prog: 'raided' },
      steps: [{ dur: 1.2 }, { dur: 2.5 }],
    };
    case 'ward': return { // an offline homestead: fog dome; motoring in gets pushed back out
      debug: { prog: 'ward', start: 'helm', boat: 'skiff' },
      steps: [{ dur: 1.0 }, { dur: 2.5, mz: 1 }, { dur: 0.6 }],
    };
    default: return eventsAutotest(name, boat, game); // events6: barge | drop | buoy | squall | squall_far | map | events_hud
  }
}
