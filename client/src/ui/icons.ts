/**
 * OWNER: progression worker (round 3). Item icons: one consistent family of flat off-white silhouettes (stencil
 * style, GDD §2), drawn as inline SVG so they need no assets and scale crisply. Weapons use a wide 64×32 canvas,
 * everything else 32×32. Unknown ids fall back to a category glyph.
 */
import { itemDef } from '@shared/items';

type Icon = { w: 64 | 32; d: string };
const R = (x: number, y: number, w: number, h: number, r = 0.8) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/>`;
const C = (x: number, y: number, r: number) => `<circle cx="${x}" cy="${y}" r="${r}"/>`;
const P = (d: string) => `<path d="${d}"/>`;
const HOLE = (x: number, y: number, r: number) => `<circle cx="${x}" cy="${y}" r="${r}" class="h"/>`;

const ICONS: Record<string, Icon> = {
  pipe_pistol: { w: 64, d: R(14, 9, 34, 6, 2) + R(44, 8, 6, 8) + P('M18 14h10l-3 13h-8z') + R(26, 15, 6, 2) },
  revolver: { w: 64, d: R(30, 10, 24, 4.5, 1.5) + C(27, 13, 5.5) + P('M14 11h12v6l-4 0-3 11h-7l3-11z') + R(52, 8.5, 2, 2) },
  smg: { w: 64, d: R(16, 10, 32, 7, 1.5) + R(48, 11.5, 10, 3, 1) + C(32, 21.5, 4.5) + P('M18 16h7l-2 10h-6z') + P('M16 11 L5 12 L5 19 L8 19 L8 15 L16 15z') },
  shotgun: { w: 64, d: R(24, 9, 36, 3, 1.2) + R(24, 12.5, 36, 3, 1.2) + P('M4 16 Q12 13 24 11 L26 18 Q16 19 8 24 Q4 24 4 21z') + R(22, 17, 4, 3) },
  rifle: { w: 64, d: R(22, 12, 40, 2.6, 1) + R(24, 6.5, 14, 4, 2) + R(29, 10, 3, 3) + P('M2 15 Q12 13 24 12 L28 17 Q16 18 6 23 Q2 23 2 20z') + R(26, 15, 2, 5) },
  harpoon: { w: 64, d: R(16, 12, 30, 5, 1.5) + R(44, 13.6, 16, 1.8, 0.6) + P('M58 10 L64 14.5 L58 19 L59.5 14.5z') + P('M18 16h6l-2 10h-5z') + P('M16 13 L4 14 L4 20 L16 17z') + C(30, 19.5, 2.5) },
  ar: { w: 64, d: R(14, 10, 34, 7, 1.2) + R(48, 11.5, 13, 3, 1) + R(20, 7.5, 18, 2.5, 0.6) + P('M30 17h6l3 10-6 1z') + P('M18 16h6l-2 9h-5z') + P('M14 11 L2 12 L2 19 L5 19 L6 15 L14 15z') },
  machete: { w: 64, d: P('M22 13 Q42 6 60 9 Q56 16 22 18z') + R(6, 13, 16, 5, 2) + R(20, 11, 3, 9, 1) },
  ammo_pistol: { w: 32, d: [7, 13, 19].map((x) => P(`M${x} 26v-12q0-5 3-7q3 2 3 7v12z`)).join('') + R(6, 26, 20, 2.5, 0.5) },
  ammo_shell: { w: 32, d: R(7, 8, 8, 18, 1) + R(17, 8, 8, 18, 1) + R(6.5, 22, 9, 5, 0.5) + R(16.5, 22, 9, 5, 0.5) },
  ammo_rifle: { w: 32, d: [8, 14.5, 21].map((x) => P(`M${x} 28v-13l1-2v-4q1.5-4 3-6q1.5 2 1.5 6v4l1 2v13z`)).join('') },
  ammo_harpoon: { w: 32, d: [9, 16, 23].map((x) => R(x - 1, 9, 2, 20, 0.5) + P(`M${x - 3} 10 L${x} 2 L${x + 3} 10 L${x} 8z`)).join('') },
  bandage: { w: 32, d: C(14, 17, 9) + HOLE(14, 17, 3) + P('M20 23 L29 26 L28 29 L18 26z') },
  medkit: { w: 32, d: R(4, 9, 24, 18, 2) + R(12, 5, 8, 5, 1.5) + `<path class="h" d="M14 12h4v4h4v4h-4v4h-4v-4h-4v-4h4z"/>` },
  vest_scrap: { w: 32, d: P('M9 4h4q3 4 6 0h4l5 6-3 3v15H7V13L4 10z') + `<path class="h" d="M10 16h12v2H10zM10 21h12v2H10z"/>` },
  helmet_tin: { w: 32, d: P('M4 22 Q4 6 16 6 Q28 6 28 22h2v3H2v-3z') + `<path class="h" d="M8 18h16v1.6H8z"/>` },
  helmet_diving: { w: 32, d: C(16, 15, 12) + R(7, 25, 18, 5, 1) + HOLE(16, 15, 5.5) + C(16, 15, 3.2) + HOLE(6, 15, 1.5) + HOLE(26, 15, 1.5) },
  scrap: { w: 32, d: P('M4 11 L13 6 L18 9 L27 7 L29 17 L24 26 L14 24 L6 27 L3 19z') + HOLE(11, 14, 1.6) + HOLE(21, 18, 1.6) },
  pipe: { w: 32, d: P('M6 22 L22 6 L26 10 L10 26z') + C(24, 8, 3.4) + HOLE(24, 8, 1.6) + C(8, 24, 3.4) },
  spring: { w: 32, d: `<path class="s" d="M8 5h16M8 9h16M8 13h16M8 17h16M8 21h16M8 25h16M24 5 8 9M24 9 8 13M24 13 8 17M24 17 8 21M24 21 8 25"/>` },
  plank: { w: 32, d: P('M3 12 L27 7 L29 13 L5 18z') + P('M5 20 L29 15 L30 20 L6 25z') },
  cloth: { w: 32, d: P('M4 8h24l-3 6 3 6-3 6H4l3-6-3-6z') + `<path class="h" d="M8 14h16v1.4H8z"/>` },
  gunpowder: { w: 32, d: P('M10 9h12l4 18H6z') + R(11, 4, 10, 5, 1.5) + `<path class="h" d="M12 17h8v1.6h-8z"/>` },
  electronics: { w: 32, d: R(7, 7, 18, 18, 1.5) + HOLE(16, 16, 4) + [9, 13, 17, 21].map((v) => R(v, 3, 2, 4, 0.3) + R(v, 25, 2, 4, 0.3) + R(3, v, 4, 2, 0.3) + R(25, v, 4, 2, 0.3)).join('') },
  engine_parts: { w: 32, d: P('M16 3l3 4 5-1 1 5 4 3-3 4 3 4-4 3-1 5-5-1-3 4-3-4-5 1-1-5-4-3 3-4-3-4 4-3 1-5 5 1z') + HOLE(16, 16, 5) },
  brass: { w: 32, d: P('M4 22 L9 12 H27 L30 22z') + P('M8 12 L12 6 H24 L26 12z') },
  optics: { w: 32, d: C(16, 16, 11) + HOLE(16, 16, 7.5) + `<path class="h" d="M11 13a6 6 0 0 1 5-4v2a4 4 0 0 0-3.5 2.5z"/>` },
  rig_alloy: { w: 32, d: P('M3 8h26v4h-9v8h9v4H3v-4h9v-8H3z') },
  radio_parts: { w: 32, d: R(4, 13, 24, 15, 2) + R(21, 3, 2, 11, 0.5) + HOLE(11, 20, 4) + `<path class="h" d="M19 18h6v1.6h-6zM19 22h6v1.6h-6z"/>` },
  plate_kit: { w: 32, d: P('M4 6h20l4 4v16H4z') + [8, 16, 24].map((x) => HOLE(x, 10, 1.4) + HOLE(x, 22, 1.4)).join('') },
  motor_kit: { w: 32, d: R(9, 3, 14, 14, 2) + R(13, 17, 6, 10, 1) + R(7, 26, 18, 3, 1) + `<path class="h" d="M11 7h10v1.6H11zM11 11h10v1.6H11z"/>` },
  blueprint: { w: 32, d: P('M5 7h19a4 4 0 0 1 0 8h-1v11H5z') + `<path class="h" d="M8 11h12v1.4H8zM8 15h10v1.4H8zM8 19h12v1.4H8z"/>` + C(24, 11, 3) },
};
const CAT_FALLBACK: Record<string, string> = { blueprint: 'blueprint', ammo: 'ammo_pistol', consumable: 'bandage', armor: 'vest_scrap', boat_part: 'engine_parts', quest: 'radio_parts', material: 'scrap', weapon: 'pipe_pistol' };

/** Inline SVG icon for an item id (colour = currentColor). */
export function itemIcon(id: string, cls = 'ic'): string {
  const def = itemDef(id);
  const ic = ICONS[id] ?? ICONS[CAT_FALLBACK[def?.category ?? 'material'] ?? 'scrap'];
  const vb = ic.w === 64 ? '0 0 64 32' : '0 0 32 32';
  return `<svg class="${cls}${ic.w === 64 ? ' wide' : ''}" viewBox="${vb}" aria-hidden="true">${ic.d}</svg>`;
}

/** CSS for the icon family (injected once by progStyle). */
export const ICON_CSS = `
svg.ic { width: 30px; height: 30px; fill: currentColor; color: var(--ink); flex: none; overflow: visible; }
svg.ic.wide { width: 56px; height: 28px; }
svg.ic .h { fill: rgba(12,17,20,.9); }
svg.ic .s { fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; }
`;
