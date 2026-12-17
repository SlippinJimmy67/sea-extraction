/**
 * OWNER: events worker (events6). Screenshot runs for world events: ?autotest=barge|drop|buoy|squall|map
 * (the debug join's `event` starts them next to you; `kind+N` fast-forwards one by N seconds).
 */
import { BTN } from '@shared/sim/types';
import { BARGE, bargeSites, bargeToWorld, beachSites, buoySites } from '@shared/events';
import { sampleHeight } from '@shared/world';
import type { BoatType } from '@shared/boats';
import type { AutotestPlan } from './autotest';
import type { Game } from './game';

/** Keep the camera on a world point (yaw / pitch from the player). */
function lookAt(game: () => Game | null | undefined, x: number, y: number, z: number, lead = 0.12): () => void {
  return () => {
    const g = game(); if (!g) return;
    const p = g.myPos; const yaw = Math.atan2(x - p.x, z - p.z); const pitch = Math.atan2(y - (p.y + 1.6), Math.hypot(x - p.x, z - p.z));
    let d = yaw - g.rig.yaw; d = Math.atan2(Math.sin(d), Math.cos(d)); g.rig.yaw += d * lead; g.rig.pitch += (pitch - g.rig.pitch) * lead;
  };
}

export function eventsAutotest(name: string, boat: BoatType | null, game: () => Game | null | undefined): AutotestPlan | null {
  switch (name) {
    case 'barge_close': { // vis7: 16 m off the barge's port quarter, looking along the hull at the wheelhouse and funnel
      const s = bargeSites()[0];
      const side = new URLSearchParams(location.search).get('side') === 'stbd' ? -1 : 1; // &side=stbd: the other beam
      const [bx, bz] = bargeToWorld(s.x, s.z, s.yaw, side * 17, -5);
      const [tx, tz] = bargeToWorld(s.x, s.z, s.yaw, 0, 3);
      const face = Math.atan2(tx - bx, tz - bz);
      return {
        debug: { start: 'deck', boat: boat ?? 'skiff', boatAt: [bx, bz, face], event: 'barge', kit: ['rifle', 'revolver', 'bandage'] },
        steps: [{ dur: 1.0, each: lookAt(game, tx, BARGE.deck + 2, tz, 1) }, { dur: 3.0, each: lookAt(game, tx, BARGE.deck + 2.5, tz, 0.2) }],
      };
    }
    case 'barge': { // the supply barge in a sea lane west of Palm Cay, its crew on deck, black smoke; you idle 60 m off her port bow
      const s = bargeSites()[0];
      const [bx, bz] = bargeToWorld(s.x, s.z, s.yaw, 32, 18);
      const [tx, tz] = bargeToWorld(s.x, s.z, s.yaw, 0, -2);
      const face = Math.atan2(tx - bx, tz - bz);
      return {
        debug: { start: 'deck', boat: boat ?? 'skiff', boatAt: [bx, bz, face], event: 'barge', kit: ['rifle', 'revolver', 'bandage'] },
        steps: [{ dur: 1.0, each: lookAt(game, tx, BARGE.deck + 2, tz, 1) }, { dur: 3.0, each: lookAt(game, tx, BARGE.deck + 3, tz, 0.2) }],
      };
    }
    case 'drop': { // a smugglers' drop just landed on a beach: red flare smoke, collapsed canopy; hold E to pry it open (bar)
      const b = beachSites().find((q) => q.island === 'cay_b') ?? beachSites()[0];
      const ax = b.x + Math.sin(b.yaw + 0.5) * 2.2, az = b.z + Math.cos(b.yaw + 0.5) * 2.2;
      const face = Math.atan2(b.x - ax, b.z - az);
      return {
        debug: { at: [ax, sampleHeight(ax, az) + 0.2, az, face], event: 'drop+23', kit: ['smg', 'revolver', 'bandage'] },
        steps: [
          { dur: 1.0, each: lookAt(game, b.x, b.y + 3, b.z, 1) },
          { dur: 1.6, each: lookAt(game, b.x, b.y + 5, b.z, 0.15) },
          { dur: 3.0, btn: BTN.INTERACT, each: lookAt(game, b.x, b.y + 1.5, b.z, 0.15) },
        ],
      };
    }
    case 'buoy': { // standing on the skiff's deck inside an open extraction buoy's ring with a haul: beam, floats, prompt
      const q = buoySites()[0];
      return {
        debug: { start: 'deck', boat: boat ?? 'skiff', boatAt: [q.x + 10, q.z + 4, Math.atan2(-10, -4) + 1.2], event: 'buoy+44', kit: ['smg', 'optics', 'brass', 'electronics', 'rig_alloy'] },
        steps: [{ dur: 1.0, each: lookAt(game, q.x, 2.5, q.z, 1) }, { dur: 2.5, each: lookAt(game, q.x, 3, q.z, 0.12) }, { dur: 1.2, btn: BTN.INTERACT, each: lookAt(game, q.x, 3, q.z, 0.12) }],
      };
    }
    case 'squall': { // at the helm in the heart of a squall: heavy seas, rain, dark sky, a lightning strike
      return {
        debug: { start: 'helm', boat: boat ?? 'skiff', boatAt: [buoySites()[1].x, buoySites()[1].z, 0.6], event: 'squall+72' },
        steps: [
          { dur: 1.2 }, { dur: 2.5, mz: 0.7, mx: 0.15 },
          { dur: 1.0, mz: 0.7, run: () => game()?.events.debugStrike() },
          { dur: 0.3, mz: 0.7 },
        ],
      };
    }
    case 'squall_far': { // a squall seen from outside: the rain curtain and cloud cap on the horizon
      const q = buoySites()[1];
      return { debug: { start: 'helm', boat: boat ?? 'skiff', boatAt: [q.x, q.z, 0.6], event: 'squall+20' }, steps: [{ dur: 1.0 }, { dur: 3.0, look: [0, 30] }] };
    }
    case 'map': { // the chart with live events (M)
      return {
        debug: { start: 'sea', boat: boat ?? 'skiff', event: 'barge,drop+5,buoy,squall+60' },
        steps: [{ dur: 1.5 }, { dur: 0.2, run: () => game()?.events.map.toggle(true) }, { dur: 3.0 }],
      };
    }
    case 'events_hud': { // compass markers + events panel + a radio call, at sea
      return { debug: { start: 'sea', boat: boat ?? 'skiff', event: 'barge,squall' }, steps: [{ dur: 1.5 }, { dur: 2.5, mz: 0.4 }] };
    }
    default: return null;
  }
}
