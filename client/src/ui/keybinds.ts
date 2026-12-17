/**
 * OWNER: polish5. Remappable controls. Every gameplay action maps to one or more `KeyboardEvent.code`s, or mouse
 * buttons as `Mouse0` (left) / `Mouse1` (middle) / `Mouse2` (right) / `Mouse3` / `Mouse4`. Stored in the settings
 * (localStorage); input.ts reads `binds()` live, so a change applies at once.
 */
export type Action =
  | 'forward' | 'back' | 'left' | 'right' | 'sprint' | 'jump' | 'crouch' | 'interact' | 'reload'
  | 'fire' | 'aim' | 'inventory' | 'help' | 'slot1' | 'slot2' | 'slot3' | 'slot4';

export const ACTIONS: { id: Action; label: string }[] = [
  { id: 'forward', label: 'Move forward / throttle' }, { id: 'back', label: 'Move back / reverse' },
  { id: 'left', label: 'Move left / steer left' }, { id: 'right', label: 'Move right / steer right' },
  { id: 'sprint', label: 'Sprint · hold breath' }, { id: 'jump', label: 'Jump' }, { id: 'crouch', label: 'Crouch (toggle)' },
  { id: 'interact', label: 'Use · board · search' }, { id: 'reload', label: 'Reload' },
  { id: 'fire', label: 'Fire' }, { id: 'aim', label: 'Aim' },
  { id: 'inventory', label: 'Inventory' }, { id: 'help', label: 'Control hints' },
  { id: 'slot1', label: 'Primary' }, { id: 'slot2', label: 'Sidearm' }, { id: 'slot3', label: 'Melee' }, { id: 'slot4', label: 'Meds' },
];

export type Binds = Record<Action, string[]>;
export const DEFAULT_BINDS: Binds = {
  forward: ['KeyW'], back: ['KeyS'], left: ['KeyA'], right: ['KeyD'], sprint: ['ShiftLeft', 'ShiftRight'], jump: ['Space'],
  crouch: ['KeyC', 'ControlLeft'], interact: ['KeyE'], reload: ['KeyR'], fire: ['Mouse0'], aim: ['Mouse2'],
  inventory: ['Tab'], help: ['F1'], slot1: ['Digit1'], slot2: ['Digit2'], slot3: ['Digit3'], slot4: ['Digit4'],
};
/** Keys the game reserves (pause / menus). */
export const RESERVED = new Set(['Escape', 'F11', 'F12']);

let current: Binds = { ...DEFAULT_BINDS };
export function binds(): Binds { return current; }
export function setBinds(b: Partial<Binds> | undefined): void {
  const out = { ...DEFAULT_BINDS } as Binds;
  if (b) for (const a of ACTIONS) { const v = b[a.id]; if (Array.isArray(v) && v.length && v.every((k) => typeof k === 'string')) out[a.id] = v.slice(0, 3); }
  current = out;
  for (const f of listeners) f();
}
const listeners: (() => void)[] = [];
export function onBindsChanged(f: () => void): void { listeners.push(f); }

/** Which action (if any) a code triggers. */
export function actionOf(code: string): Action | null {
  for (const a of ACTIONS) if (current[a.id].includes(code)) return a.id;
  return null;
}
export function bound(a: Action, code: string): boolean { return current[a].includes(code); }

/** Short label for a code: 'KeyW' → 'W', 'ShiftLeft' → 'Shift', 'Mouse2' → 'RMB'. */
export function keyLabel(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return `Num ${code.slice(6)}`;
  const m: Record<string, string> = {
    Mouse0: 'LMB', Mouse1: 'MMB', Mouse2: 'RMB', Mouse3: 'Mouse 4', Mouse4: 'Mouse 5', Space: 'Space', ShiftLeft: 'Shift', ShiftRight: 'R-Shift',
    ControlLeft: 'Ctrl', ControlRight: 'R-Ctrl', AltLeft: 'Alt', AltRight: 'R-Alt', Tab: 'Tab', CapsLock: 'Caps', Backquote: '`', Enter: 'Enter',
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Backspace: 'Bksp', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\',
  };
  return m[code] ?? code;
}
/** Label for an action's main binding (first code), e.g. for hint chips. */
export function actionLabel(a: Action): string { return keyLabel(current[a][0] ?? ''); }
/** Movement cluster label: 'WASD' when default, else the four keys. */
export function moveLabel(): string {
  const k = [current.forward[0], current.left[0], current.back[0], current.right[0]].map(keyLabel);
  return k.every((x) => x.length === 1) ? k.join('') : k.join(' ');
}
/** The settings screen is waiting for a key to bind: gameplay input ignores everything meanwhile. */
export const capture = { on: false };
