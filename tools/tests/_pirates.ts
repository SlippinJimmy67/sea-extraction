/** Helpers for the pirate tests: a server with pirates, raw "human" sessions (hello + pings, no NetClient), test bots. */
import { GameServer, MemoryStore } from '../../server/src/game';
import { PROTOCOL_VERSION, type ServerMsg } from '../../shared/protocol';
import { SIM_HZ, type InputCmd, type PlayerState } from '../../shared/sim/types';
import { groundHeight } from '../../shared/sim/player';
import type { PirateOptions } from '../../server/src/ai/config';
import { PirateBase } from '../../server/src/ai/pirate';
import type { BotRole } from '../../shared/pois';

export function pirateServer(opts: Partial<PirateOptions>, seed = 7): GameServer {
  return new GameServer({ store: new MemoryStore(), allowDebug: true, seed, pirates: opts });
}

export interface TestHuman { pid: number; ping(): void; p(): PlayerState; }
/** Join a human standing at world pose [x, y, z, yaw] (no input: they stand still unless moved). */
export function addHuman(s: GameServer, at: number[], name = 'Human'): TestHuman {
  let pid = 0;
  const h = s.connect({ send: (m: ServerMsg) => { if (m.t === 'welcome') pid = m.id; }, close: () => {} });
  h.message({ t: 'hello', v: PROTOCOL_VERSION, name, token: '', debug: { at } });
  return { get pid() { return pid; }, ping: () => h.message({ t: 'ping', c: 0 }), p: () => s.world.players.get(pid)! };
}
/** Drive a human with raw input commands (seq auto-increment). */
export function humanInput(s: GameServer, at: number[], name = 'Human'): TestHuman & { cmd(c: Omit<InputCmd, 'seq'>): void } {
  let pid = 0; let seq = 0;
  const h = s.connect({ send: (m: ServerMsg) => { if (m.t === 'welcome') pid = m.id; }, close: () => {} });
  h.message({ t: 'hello', v: PROTOCOL_VERSION, name, token: '', debug: { at } });
  return {
    get pid() { return pid; }, ping: () => h.message({ t: 'ping', c: 0 }), p: () => s.world.players.get(pid)!,
    cmd: (c) => h.message({ t: 'input', cmds: [{ ...c, seq: ++seq } as InputCmd] }),
  };
}

/** A stationary pirate that only perceives, aims and shoots (no movement): isolates the senses + trigger. */
export class TestBot extends PirateBase {
  private prev = 0;
  firstVisibleTick = -1; firstShotTick = -1; acquiredTick = -1;
  command(p: PlayerState): Omit<InputCmd, 'seq'> | null {
    this.sync(p);
    if (p.hp <= 0) return null;
    if (this.tick % 6 === 0) this.perceive(0.1);
    if (this.targetVisible && this.firstVisibleTick < 0) this.firstVisibleTick = this.tick;
    if (this.target && this.acquiredTick < 0) this.acquiredTick = this.tick;
    this.wantAim = !!this.target; this.fireAllowed = true;
    this.updateAim(1 / SIM_HZ);
    const btn = this.triggerButtons(this.prev); this.prev = btn;
    if (p.shots > 0 && this.firstShotTick < 0) this.firstShotTick = this.tick;
    return { mx: 0, mz: 0, yaw: this.aimYaw, pitch: this.aimPitch, btn, slot: p.eq[0] ? 0 : 1 };
  }
}
export function addTestBot(s: GameServer, role: BotRole, x: number, y: number, z: number, face: number, kit: string[]): TestBot {
  const d = s.pirates!;
  let bot: TestBot | null = null;
  const pid = s.addNpc('Test Pirate', x, z, face, (p) => bot!.command(p), kit, { role, noRespawn: true });
  bot = new TestBot(pid, role, d);
  const p = s.world.players.get(pid)!; p.y = groundHeight(x, z, y + 0.3); p.slot = 0;
  bot.aimYaw = bot.lookYaw = face; bot.sync(p);
  d.registerBot(bot);
  return bot;
}
