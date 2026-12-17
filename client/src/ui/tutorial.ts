/**
 * OWNER: polish5. First-run tutorial: contextual hint cards that follow the starter contracts (loot the nearest cay,
 * bring it home, craft at the bench). Each card advances when the player does the thing, never blocks input, and can
 * be skipped (the Skip button is clickable whenever the cursor is free: pause menu, panels). Progress persists, so a
 * returning player continues where they left off; Settings → Game → Replay restarts it.
 *
 * Steps: move & sprint → board the raft & sail → loot a cache → extract at your dock → open the workbench → craft.
 */
import { loadSettings, persistQuiet } from './settings';
import { actionLabel, moveLabel } from './keybinds';
import type { ContractView } from '@shared/progression';

export interface TutorialProbe {
  /** Local player on foot / swimming / seated, position, sprinting. */
  mode: string; seat: number; x: number; z: number; sprint: boolean; dead: boolean;
  /** Speed (m/s) of the boat you drive (0 if none). */
  boatSpeed: number;
  /** Value of loot carried (not yet extracted). */
  carried: number;
  contracts: ContractView[] | null;
}
type Ev = 'extract' | 'bench' | 'crafted';
const listeners = new Set<(e: Ev) => void>();
/** Gameplay hooks call this (trip banked, bench opened, item crafted). */
export function tutorialEvent(e: Ev): void { for (const f of listeners) f(e); }

interface Step { title: string; body: () => string; done: (p: TutorialProbe, ev: Set<Ev>, st: StepState) => boolean; }
interface StepState { t: number; dist: number; sprinted: number; lx: number; lz: number; drive: number; carried0: number; }
const K = (code: string) => `<span class="key">${code}</span>`;

export class Tutorial {
  readonly root: HTMLDivElement;
  private step: number;
  private active: boolean;
  private st: StepState = { t: 0, dist: 0, sprinted: 0, lx: NaN, lz: NaN, drive: 0, carried0: 0 };
  private events = new Set<Ev>();
  private finishT = -1;
  private cay = 'the nearest cay';
  private onEv = (e: Ev) => { if (this.active) this.events.add(e); };
  private steps: Step[];

  constructor(parent: HTMLElement, enabled = true) {
    const s = loadSettings();
    this.step = Math.max(0, s.tutorialStep | 0); this.active = enabled && !s.tutorialDone;
    this.root = document.createElement('div'); this.root.className = 'tut'; parent.appendChild(this.root);
    listeners.add(this.onEv);
    this.steps = [
      { title: 'Find your feet', body: () => `${K(moveLabel())} to move, the mouse to look. Hold ${K(actionLabel('sprint'))} to sprint. This island is your homestead; have a look around.`,
        done: (_p, _e, st) => st.dist > 22 && st.sprinted > 1.2 },
      { title: 'Take the helm', body: () => `Walk onto your raft at the dock and press ${K(actionLabel('interact'))} at the helm. ${K(actionLabel('forward'))} / ${K(actionLabel('back'))} throttle, ${K(actionLabel('left'))} / ${K(actionLabel('right'))} steer.`,
        done: (_p, _e, st) => st.drive > 3 },
      { title: 'Loot a cache', body: () => `Contract: sail to <b>${this.cay}</b> (on your compass), go ashore and press ${K(actionLabel('interact'))} on a crate to search it. ${K(actionLabel('inventory'))} opens your pack.`,
        done: (p, _e, st) => p.carried > st.carried0 || this.contractProg('loot_cay') > 0 },
      { title: 'Bring it home', body: () => `Only what you extract is yours. Moor at your own dock, then hold ${K(actionLabel('interact'))} on your boat to unload the haul into your stash.`,
        done: (_p, ev) => ev.has('extract') },
      { title: 'Open the workbench', body: () => `Your haul is parts for the bench. Walk to the workbench by your shack and press ${K(actionLabel('interact'))}.`,
        done: (_p, ev) => ev.has('bench') },
      { title: 'Craft something', body: () => `Pick a recipe whose parts you have (the Nail Revolver is the next contract) and press Craft. It takes a few seconds at the bench.`,
        done: (_p, ev) => ev.has('crafted') },
    ];
    const skip = () => { this.finish(true); };
    this.root.addEventListener('click', (e) => { if ((e.target as HTMLElement).classList.contains('skip')) skip(); });
    if (this.active && this.step < this.steps.length) this.render();
  }

  private contracts: ContractView[] | null = null;
  private contractProg(id: string): number { return this.contracts?.find((c) => c.id === id)?.prog ?? 0; }

  /** Restart from the first card (Settings → Game → Replay). */
  restart(): void { this.step = 0; this.active = true; this.finishT = -1; this.events.clear(); this.resetStep(); persistQuiet({ tutorialDone: false, tutorialStep: 0 }); this.render(); }

  private resetStep(): void { this.st = { t: 0, dist: 0, sprinted: 0, lx: NaN, lz: NaN, drive: 0, carried0: this.st.carried0 }; this.events.clear(); }

  private render(done = false): void {
    if (done) {
      this.root.className = 'tut show done';
      this.root.innerHTML = `<div class="step">Tutorial complete</div><h3>You're set</h3><p>Contracts on the radio board by your shack pay out in parts and blueprints: claim them there. Every trip out is a bet.</p>`;
      return;
    }
    const s = this.steps[this.step];
    this.root.className = 'tut show';
    this.root.innerHTML = `<div class="step">First voyage · ${this.step + 1}/${this.steps.length}<i></i></div><h3>${s.title}</h3><p>${s.body()}</p>
      <div class="bar"><b style="width:${Math.round((this.step / this.steps.length) * 100)}%"></b></div><button class="skip">Skip tutorial</button>`;
  }

  private finish(skipped: boolean): void {
    this.active = false; persistQuiet({ tutorialDone: true, tutorialStep: this.steps.length });
    if (skipped) { this.root.className = 'tut'; return; }
    this.render(true); this.finishT = 7;
  }

  update(dt: number, p: TutorialProbe | null): void {
    if (this.finishT > 0) { this.finishT -= dt; if (this.finishT <= 0) this.root.className = 'tut'; }
    if (!this.active || !p) return;
    this.contracts = p.contracts;
    const c = p.contracts?.find((q) => q.id === 'loot_cay'); if (c) this.cay = c.title.replace(/^Loot\s+/i, '');
    const st = this.st; st.t += dt;
    if (p.mode !== 'seat' && !p.dead) {
      if (Number.isFinite(st.lx)) { const d = Math.hypot(p.x - st.lx, p.z - st.lz); if (d < 5) st.dist += d; }
      if (p.sprint) st.sprinted += dt;
    }
    st.lx = p.x; st.lz = p.z;
    if (p.mode === 'seat' && p.seat === 0 && p.boatSpeed > 1.5) st.drive += dt;
    if (st.t < 0.2) st.carried0 = p.carried;
    if (this.steps[this.step].done(p, this.events, st)) {
      this.step++; persistQuiet({ tutorialStep: this.step });
      if (this.step >= this.steps.length) { this.finish(false); return; }
      this.resetStep(); this.st.carried0 = p.carried; this.render();
    }
  }

  dispose(): void { listeners.delete(this.onEv); this.root.remove(); }
}
