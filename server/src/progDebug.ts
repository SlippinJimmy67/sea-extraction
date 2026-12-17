/**
 * OWNER: progression worker (round 3). Debug presets for `?autotest=craft|dockyard|raid|raided|ward` (DebugJoin.prog,
 * honoured only by servers started with allowDebug). They stage a profile (materials, bench, boats, base parts), add
 * a scripted second "online" player where a raid needs one, and put the tester at the right spot.
 */
import type { GameServer, Profile } from './game';
import { baseLayout } from '../../shared/baseLayout';
import { HOME_ISLANDS, homeSpawn } from '../../shared/sim/spawn';
import { ISLANDS } from '../../shared/world';
import { BTN } from '../../shared/sim/types';
import { addToList } from './inventory';
import type { ItemStack } from '../../shared/items';

const RICH: ItemStack[] = [
  { id: 'scrap', n: 50 }, { id: 'scrap', n: 50 }, { id: 'pipe', n: 20 }, { id: 'spring', n: 20 }, { id: 'plank', n: 30 }, { id: 'plank', n: 30 },
  { id: 'cloth', n: 30 }, { id: 'gunpowder', n: 40 }, { id: 'electronics', n: 12 }, { id: 'engine_parts', n: 8 }, { id: 'brass', n: 14 },
  { id: 'optics', n: 3 }, { id: 'rig_alloy', n: 4 }, { id: 'plate_kit', n: 4 }, { id: 'motor_kit', n: 3 }, { id: 'radio_parts', n: 3 },
  { id: 'revolver', n: 1, m: 6, mods: ['taped_grip'] }, { id: 'ammo_pistol', n: 48 }, { id: 'bandage', n: 4 },
];
const nullConn = { send: () => {}, close: () => {} };
const fill = (p: Profile, list: ItemStack[]) => { for (const s of list) addToList(p.stash, { ...s }); };

/** Stand `d` m in front of a station (its +Z side), facing it. */
function front(st: { x: number; z: number; yaw: number }, d: number): [number, number, number] {
  const fx = Math.sin(st.yaw), fz = Math.cos(st.yaw);
  return [st.x + fx * d, st.z + fz * d, Math.atan2(-fx, -fz)];
}

export function progDebugPreset(g: GameServer, pid: number, preset: string): void {
  if (!g.debugAllowed) return; // econ5: belt and braces (the join path already drops debug options)
  const me = g.debugClient(pid); const prof = me?.profile; if (!prof?.prog) return;
  const L = baseLayout(prof.home); if (!L) return;
  switch (preset) {
    case 'craft': {
      fill(prof, RICH); prof.prog.bench = 2; prof.prog.learned = ['bp_shotgun'];
      // Stand where the bench's work surface faces (the toolbox side), looking at it.
      const [x, z, yaw] = front(L.bench, 1.3);
      g.debugPlace(pid, x, z, yaw);
      break;
    }
    case 'dockyard': {
      fill(prof, RICH); prof.prog.bench = 2;
      prof.prog.boats.skiff = { up: { engine: 2, plating: 2, cargo: 1, tank: 1 } };
      prof.prog.unlocked = ['raft', 'skiff']; prof.boats = ['raft', 'skiff']; prof.prog.active = 'skiff';
      g.prog.relaunchHome(pid);
      const [x, z, yaw] = front(L.dockyard, 1.2);
      g.debugPlace(pid, x, z, yaw);
      break;
    }
    case 'raid': case 'raided': {
      g.prog.raids.graceS = 3; g.prog.raids.holdS = 10;
      const other = g.debugSession(nullConn, preset === 'raid' ? 'Bosun Reyes' : 'Salt Kane');
      const op = g.debugClient(other)?.profile; if (!op?.prog) return;
      const owner = preset === 'raid' ? op : prof; const raider = preset === 'raid' ? pid : other;
      fill(owner, RICH); owner.prog!.base = { walls: 2, gate: 1, tower: 1, vault: 2 };
      // econ5: no new-player shield on the staged owner; the raider carries a Pry Bar; gate prying shortened.
      owner.prog!.shieldOff = true; g.prog.raids.breachScale = 0.3;
      g.debugClient(raider)?.inv.give({ id: 'pry_bar', n: 2 }, false);
      const OL = baseLayout(owner.home)!;
      // Raider lands in the yard next to the vault (raid starts); in 'raided' they also start cracking.
      const [vx, vz] = front(OL.vault, 1.6);
      g.debugPlace(raider, vx, vz, Math.atan2(OL.vault.x - vx, OL.vault.z - vz));
      if (preset === 'raided') {
        g.prog.raids.holdS = 45;
        g.prog.raids.onInput(other, BTN.USE, BTN.USE);
        // Defender by the campfire with a view of the raider at the stash.
        const [x, z] = front(OL.vault, 9);
        g.debugPlace(pid, x, z, Math.atan2(OL.vault.x - x, OL.vault.z - z));
      }
      g.savePlayer(other); g.savePlayer(pid); g.prog.joined(pid);
      break;
    }
    case 'ward': {
      // A homestead nobody is on: stand on its dock road just outside the fog dome, facing in.
      const used = new Set([prof.home]);
      const free = HOME_ISLANDS.find((h) => !used.has(h.id))!;
      const isl = ISLANDS.find((i) => i.id === free.id)!; const sp = homeSpawn(free.id);
      const dx = sp.bx - isl.x, dz = sp.bz - isl.z; const d = Math.hypot(dx, dz);
      const r = 75; const x = isl.x + (dx / d) * r, z = isl.z + (dz / d) * r;
      const b = g.world.boats.get(me!.homeBoat);
      if (b) { b.x = x; b.z = z; b.yaw = Math.atan2(-dx, -dz); b.vx = b.vz = 0; }
      break;
    }
  }
  g.savePlayer(pid);
  g.prog.joined(pid);
}
