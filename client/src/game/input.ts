/** OWNER: gameplay worker. Keyboard/mouse input with pointer lock, plus a scripted source for ?autotest. */
import { BTN } from '@shared/sim/types';

export interface InputSource {
  /** Movement axes: mx strafe (+right), mz forward. */
  move(): { mx: number; mz: number };
  /** Held buttons + latched taps since the last `consumePulses()`. */
  buttons(): number;
  /** Clear latched taps (call after a command consumed them). */
  consumePulses(): void;
  /** Mouse look delta in pixels since the last call. */
  takeLook(): [number, number];
  /** True when the game should receive input (pointer locked / script running). */
  readonly active: boolean;
  /** Advance internal clock (scripts). */
  tick?(dt: number): void;
  /** Selected hotbar slot (0..3) or undefined = keep. */
  slot?(): number | undefined;
  /** UI keys (Tab, F1, Escape while a panel is open): handled by the game, not sent to the sim. */
  onUiKey?: ((code: string) => void) | null;
  /** While a UI panel is open the mouse is free and gameplay input is suppressed. */
  uiOpen?: boolean;
  dispose(): void;
}

export class KeyboardMouseInput implements InputSource {
  private keys = new Set<string>();
  private dx = 0; private dy = 0;
  private pulses = 0;
  private crouchToggle = false;
  private aim = false; private fire = false;
  private selSlot: number | undefined = undefined;
  onUiKey: ((code: string) => void) | null = null;
  uiOpen = false;
  locked = false;
  /** Allow input without pointer lock (e.g. touchpads / debugging). */
  allowUnlocked = false;
  onLockChange: (locked: boolean) => void = () => {};
  private off: (() => void)[] = [];

  constructor(private canvas: HTMLElement) {
    const on = <K extends keyof WindowEventMap>(t: K, f: (e: WindowEventMap[K]) => void, target: Window | Document = window) => {
      target.addEventListener(t, f as EventListener); this.off.push(() => target.removeEventListener(t, f as EventListener));
    };
    on('keydown', (e) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.code === 'Tab' || e.code === 'F1' || (this.uiOpen && (e.code === 'Escape' || e.code === 'KeyE'))) {
        e.preventDefault(); if (!e.repeat) this.onUiKey?.(e.code); return;
      }
      if (!this.active) return;
      if (e.repeat) return;
      if (/^Digit[1-4]$/.test(e.code)) this.selSlot = +e.code.slice(5) - 1;
      this.keys.add(e.code);
      if (e.code === 'KeyE') this.pulses |= BTN.INTERACT;
      if (e.code === 'Space') { this.pulses |= BTN.JUMP; e.preventDefault(); }
      if (e.code === 'KeyC' || e.code === 'ControlLeft') this.crouchToggle = !this.crouchToggle;
      if (e.code === 'KeyR') this.pulses |= BTN.RELOAD;
    });
    on('keyup', (e) => { this.keys.delete(e.code); });
    on('blur', () => { this.keys.clear(); this.aim = this.fire = false; });
    on('mousemove', (e) => { if (this.locked || this.allowUnlocked) { this.dx += e.movementX; this.dy += e.movementY; } });
    on('mousedown', (e) => {
      if (!this.active) return;
      if (e.button === 2) this.aim = true;
      if (e.button === 0) { this.fire = true; this.pulses |= BTN.FIRE; }
    });
    on('mouseup', (e) => { if (e.button === 2) this.aim = false; if (e.button === 0) this.fire = false; });
    on('contextmenu', (e) => e.preventDefault());
    on('wheel', (e) => {
      if (!this.active) return;
      const cur = this.selSlot ?? 1; this.selSlot = (cur + (e.deltaY > 0 ? 1 : 3)) % 4;
    });
    const plc = () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked) { this.keys.clear(); this.aim = this.fire = false; }
      this.onLockChange(this.locked);
    };
    document.addEventListener('pointerlockchange', plc); this.off.push(() => document.removeEventListener('pointerlockchange', plc));
  }

  get active(): boolean { return (this.locked || this.allowUnlocked) && !this.uiOpen; }
  slot(): number | undefined { return this.selSlot; }
  /** Sync the selection with the authoritative state (e.g. after respawn). */
  setSlot(s: number): void { this.selSlot = s; }

  requestLock(): void {
    const el = this.canvas as HTMLElement & { requestPointerLock(o?: unknown): Promise<void> | void };
    try { const r = el.requestPointerLock({ unadjustedMovement: true }); if (r && 'catch' in r) r.catch(() => el.requestPointerLock()); } catch { el.requestPointerLock(); }
  }

  move(): { mx: number; mz: number } {
    const k = this.keys;
    const mx = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    const mz = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
    return { mx, mz };
  }
  buttons(): number {
    const k = this.keys; let b = this.pulses;
    if (k.has('Space')) b |= BTN.JUMP;
    if (k.has('ShiftLeft') || k.has('ShiftRight')) b |= BTN.SPRINT;
    if (k.has('KeyE')) b |= BTN.INTERACT;
    if (this.crouchToggle) b |= BTN.CROUCH;
    if (this.aim) b |= BTN.AIM;
    if (this.fire) b |= BTN.FIRE;
    return b;
  }
  /** Sprinting cancels crouch toggle, like most shooters. */
  consumePulses(): void {
    this.pulses = 0;
    if (this.crouchToggle && (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'))) this.crouchToggle = false;
  }
  takeLook(): [number, number] { const r: [number, number] = [this.dx, this.dy]; this.dx = this.dy = 0; return r; }
  dispose(): void { for (const f of this.off) f(); }
}

/** A timeline step for scripted input. `look` is pixels per second. */
export interface ScriptStep {
  dur: number; mx?: number; mz?: number; btn?: number; tap?: number; look?: [number, number]; slot?: number;
  /** Run once when the step starts (open UI, inventory ops...). */
  run?: () => void;
  /** Run every frame while the step is active (e.g. keep aiming at a target). */
  each?: () => void;
}

/** Plays a fixed input timeline (in sim time) for headless screenshots/tests. */
export class ScriptedInput implements InputSource {
  private t = 0; private idx = 0; private stepT = 0; private tapped = -1;
  private lookAcc: [number, number] = [0, 0];
  done = false;
  readonly active = true;
  constructor(private steps: ScriptStep[], private onDone: () => void = () => {}) {}
  private cur(): ScriptStep { return this.steps[Math.min(this.idx, this.steps.length - 1)] ?? { dur: 1 }; }
  tick(dt: number): void {
    if (this.done) return;
    this.t += dt; this.stepT += dt;
    const s = this.cur();
    if (s.look) { this.lookAcc[0] += s.look[0] * dt; this.lookAcc[1] += s.look[1] * dt; }
    if (this.ran !== this.idx) { this.ran = this.idx; s.run?.(); }
    s.each?.();
    if (this.stepT >= s.dur) {
      this.stepT = 0; this.idx++;
      if (this.idx >= this.steps.length) { this.done = true; this.idx = this.steps.length - 1; this.onDone(); }
    }
  }
  private ran = -1;
  private lastSlot: number | undefined;
  slot(): number | undefined { const s = this.cur().slot; if (s !== undefined) this.lastSlot = s; return this.lastSlot; }
  onUiKey: ((code: string) => void) | null = null;
  move() { const s = this.cur(); return { mx: s.mx ?? 0, mz: s.mz ?? 0 }; }
  buttons(): number { const s = this.cur(); let b = s.btn ?? 0; if (s.tap && this.tapped !== this.idx) b |= s.tap; return b; }
  consumePulses(): void { if (this.cur().tap) this.tapped = this.idx; }
  takeLook(): [number, number] { const r = this.lookAcc; this.lookAcc = [0, 0]; return r; }
  dispose(): void {}
}
