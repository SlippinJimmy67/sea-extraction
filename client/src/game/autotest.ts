/** OWNER: gameplay worker. Scripted input runs for headless screenshots: ?autotest=walk|wade|crouch|boat|board|deck|aim|swim. */
import { BTN } from '@shared/sim/types';
import type { DebugJoin } from '@shared/protocol';
import type { BoatType } from '@shared/boats';
import type { ScriptStep } from './input';

export interface AutotestPlan { debug: DebugJoin; steps: ScriptStep[]; }

export function autotestPlan(name: string, boat: BoatType | null): AutotestPlan | null {
  switch (name) {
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
