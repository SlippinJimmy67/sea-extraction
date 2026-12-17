/**
 * OWNER: gameplay worker. Scripted input runs for headless screenshots:
 *   ?autotest=walk|wade|crouch|boat|board|deck|aim|swim|shoot|loot|extract|inventory
 * Combat / loot runs use debug kits and a strafing target dummy; `each` hooks keep the aim on the target.
 */
import { BTN } from '@shared/sim/types';
import type { DebugJoin } from '@shared/protocol';
import type { BoatType } from '@shared/boats';
import { aimRay } from '@shared/sim/weapons';
import { playerHitbox } from '@shared/sim/hitscan';
import type { Vec3 } from '@shared/sim/math';
import type { ScriptStep } from './input';
import type { Game } from './game';

export interface AutotestPlan { debug: DebugJoin; steps: ScriptStep[]; }

const O: Vec3 = [0, 0, 0], D: Vec3 = [0, 0, 0];
/** Point the camera at the nearest other player (chest or head). */
function aimAtTarget(game: () => Game | null | undefined, part: 'body' | 'head' = 'body'): void {
  const g = game(); const pred = g?.net.predictor; const me = pred?.me; if (!g || !pred || !me) return;
  const sample = g.net.snaps.sample(g.net.serverTime() - 0.1);
  let best: ReturnType<typeof playerHitbox> | null = null; let bd = Infinity;
  for (const p of sample.players.values()) {
    if (p.id === me.id || p.hp <= 0) continue;
    const box = playerHitbox(p, pred.world.boats); const d = Math.hypot(box.ax - g.myPos.x, box.az - g.myPos.z);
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
    case 'walk': return {
      debug: {},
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
      debug: {},
      steps: [{ dur: 0.6 }, { dur: 1.0, look: [1100, 0] }, { dur: 1.5, mz: 1 }, { dur: 1.0, mx: 0.6, btn: BTN.AIM }],
    };
    case 'boat': return {
      debug: { start: 'helm', boat: boat ?? 'skiff' },
      steps: [{ dur: 0.8 }, { dur: 3.0, mz: 1 }, { dur: 4.0, mz: 1, mx: 0.35, look: [-60, 10] }],
    };
    case 'board': return {
      debug: { start: 'water', boat: boat ?? 'raft' },
      steps: [{ dur: 1.0 }, { dur: 1.0, look: [-120, -40] }],
    };
    case 'deck': return {
      debug: { start: 'deck', boat: boat ?? 'trawler' },
      steps: [{ dur: 0.6 }, { dur: 1.0, mz: -0.6, look: [300, 0] }, { dur: 1.0 }],
    };
    case 'wade': return { // walk from the beach spawn into the surf (spawn faces the sea), stop knee-deep, look back
      debug: {},
      steps: [{ dur: 0.6 }, { dur: 2.6, mz: 1 }, { dur: 0.8 }, { dur: 1.0, look: [500, 60] }],
    };
    case 'crouch': return {
      debug: {},
      steps: [{ dur: 0.6 }, { dur: 1.0, look: [1430, 0] }, { dur: 1.6, mz: 1, btn: BTN.CROUCH }, { dur: 0.6, btn: BTN.CROUCH, look: [300, 0] }],
    };
    case 'swim': return {
      debug: { start: 'water', boat: boat ?? 'raft' },
      steps: [{ dur: 0.5 }, { dur: 1.2, look: [1430, 0] }, { dur: 2.5, mz: 1 }],
    };
    default: return null;
  }
}
