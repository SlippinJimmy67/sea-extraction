// Procedural props + buildings (origin = base center on the ground, front/door faces +Z).
import * as THREE from 'three';
import { Model, box, cyl, cylZ, cylX, torus, tube, pipe, beam, T, deg, rng, sphere, lathe, extrude } from './lib.mjs';
import { hull } from './boats.mjs';

/** Wall of vertical boards between x0..x1 (along X) at z, height h, with optional opening [xa, xb, ya, yb]. */
function boardWall(m, w, h, mat, M, openings = [], board = 0.2, r = rng(3)) {
  const n = Math.round(w / board);
  for (let i = 0; i < n; i++) {
    const x = -w / 2 + (i + 0.5) * (w / n); const bw = w / n - 0.012;
    let segs = [[0, h + (r() - 0.5) * 0.06]];
    for (const [xa, xb, ya, yb] of openings) if (x > xa && x < xb) segs = segs.flatMap(([a, b]) => [[a, Math.min(b, ya)], [Math.max(a, yb), b]].filter(([p, q]) => q - p > 0.02));
    for (const [a, b] of segs) m.add(box(bw, b - a, 0.03), mat, M.clone().multiply(T([x, (a + b) / 2, 0], [0, 0, (r() - 0.5) * 0.01])));
  }
}
/** Gable/shed roof of corrugated sheets. */
function shedRoof(m, w, d, y0, rise, mat = 'corrugated_rust', over = 0.25) {
  const len = Math.hypot(d + over * 2, rise); const ang = Math.atan2(rise, d + over * 2);
  m.add(box(w + over * 2, 0.025, len), mat, T([0, y0 + rise / 2, 0], [-ang, 0, 0]));
}

export function shack() {
  const m = new Model('shack'); const W = 3.2, D = 2.8, H = 2.3;
  // stone/timber footing + floor
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) m.add(box(0.3, 0.3, 0.3), 'stone', T([x * (W / 2 - 0.15), 0.15, z * (D / 2 - 0.15)]));
  m.add(box(W, 0.06, D), 'planks_grey', T([0, 0.33, 0]), { uvRot: true });
  const y0 = 0.36;
  boardWall(m, W, H, 'planks_grey', T([0, y0, D / 2 - 0.015]), [[0.2, 1.1, 0.0, 1.95], [-1.25, -0.45, 0.9, 1.6]]); // front: door + window
  boardWall(m, W, H - 0.4, 'planks_brown', T([0, y0, -D / 2 + 0.015]));
  boardWall(m, D, H - 0.2, 'planks_grey', T([W / 2 - 0.015, y0, 0], [0, Math.PI / 2, 0]), [[-0.5, 0.4, 0.95, 1.55]]);
  boardWall(m, D, H - 0.2, 'planks_brown', T([-W / 2 + 0.015, y0, 0], [0, Math.PI / 2, 0]));
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) m.add(box(0.1, H, 0.1), 'wood', T([x * (W / 2 - 0.05), y0 + H / 2, z * (D / 2 - 0.05)]));
  m.add(box(0.85, 1.9, 0.04), 'planks_teal', T([1.05, y0 + 0.97, D / 2 + 0.25], [0, -1.1, 0])); // door ajar
  m.add(box(0.85, 0.04, 0.05), 'wood', T([-0.85, y0 + 0.88, D / 2 + 0.02])); // sill
  shedRoof(m, W, D, y0 + H - 0.2, 0.45);
  m.add(box(0.6, 0.45, 0.03), 'sheet_rust', T([-1.1, y0 + 1.4, -D / 2 - 0.02])); // patch
  m.add(cyl(0.06, 0.9, 8), 'metal_dark', T([-1.2, y0 + H + 0.4, -0.6])); // stove pipe
  m.marker('door', [0.65, y0, D / 2 + 0.3]);
  return m;
}

export function stiltHouse() {
  const m = new Model('stilt_house'); const W = 4.2, D = 3.6, H = 2.4, F = 2.6; // F = floor height
  for (const x of [-1, 0, 1]) for (const z of [-1, 1]) m.add(cyl(0.12, F + 0.3, 8), 'driftwood', T([x * (W / 2 - 0.15), (F + 0.3) / 2 - 0.3, z * (D / 2 - 0.15)]));
  for (const z of [-1, 1]) m.add(beam([-W / 2, 0.6, z * (D / 2 - 0.15)], [W / 2, F - 0.3, z * (D / 2 - 0.15)], 0.08), 'wood');
  // floor + porch
  m.add(box(W, 0.08, D + 1.6), 'planks_grey', T([0, F, 0.8]), { uvRot: true });
  for (const x of [-1, 1]) m.add(cyl(0.1, F, 8), 'driftwood', T([x * (W / 2 - 0.15), F / 2, D / 2 + 1.45]));
  const y0 = F + 0.04;
  boardWall(m, W, H, 'planks_white', T([0, y0, D / 2]), [[-0.4, 0.4, 0, 1.95], [0.9, 1.7, 0.9, 1.6]]);
  boardWall(m, W, H, 'planks_white', T([0, y0, -D / 2]), [[-1.4, -0.6, 0.9, 1.6]]);
  boardWall(m, D, H, 'planks_teal', T([W / 2, y0, 0], [0, Math.PI / 2, 0]), [[-0.4, 0.4, 0.9, 1.6]]);
  boardWall(m, D, H, 'planks_teal', T([-W / 2, y0, 0], [0, Math.PI / 2, 0]));
  // gable roof
  const rise = 1.1, half = W / 2 + 0.35, len = Math.hypot(half, rise), ang = Math.atan2(rise, half);
  for (const s of [-1, 1]) m.add(box(len, 0.03, D + 0.6), 'corrugated_rust', T([s * half / 2, y0 + H + rise / 2, 0], [0, 0, -s * ang]));
  for (const z of [-1, 1]) m.add(extrude([[-W / 2, 0], [W / 2, 0], [0, rise]], 0.03), 'planks_grey', T([0, y0 + H, z * D / 2]));
  // porch rail + ladder down to the water
  for (const x of [-1, 1]) m.add(box(0.06, 0.9, 1.5), 'wood', T([x * (W / 2 - 0.05), F + 0.5, D / 2 + 0.8]));
  m.add(box(W - 1.2, 0.06, 0.06), 'wood', T([-0.6, F + 0.95, D / 2 + 1.55]));
  for (const x of [1.25, 1.75]) m.add(box(0.06, F + 0.4, 0.06), 'wood', T([x, (F + 0.4) / 2 - 0.3, D / 2 + 1.75], [deg(-8), 0, 0]));
  for (let i = 0; i < 8; i++) m.add(box(0.5, 0.04, 0.05), 'wood', T([1.5, 0.0 + i * 0.33, D / 2 + 1.75 + Math.sin(deg(8)) * (1.3 - i * 0.33)]));
  m.add(torus(0.22, 0.04, 6, 14), 'rope', T([-1.6, F + 0.6, D / 2 + 1.58]));
  m.marker('door', [0, F, D / 2 + 0.5]).marker('ladder', [1.5, 0, D / 2 + 1.9]);
  return m;
}

export function lighthouse() {
  const m = new Model('lighthouse'); const H = 16;
  m.add(cyl(3.2, 1.0, 20), 'stone_old', T([0, 0.5, 0])); // plinth
  // tapered tower with red bands (separate lathe segments)
  const r0 = 2.2, r1 = 1.4; const bands = [[0, 4, 'plaster_white'], [4, 6.5, 'red_oxide'], [6.5, 10.5, 'plaster_white'], [10.5, 13, 'red_oxide'], [13, H, 'plaster_white']];
  for (const [a, b, mat] of bands) { const ra = r0 + (r1 - r0) * (a / H), rb = r0 + (r1 - r0) * (b / H); m.add(cyl(rb, b - a, 20, ra, false), mat, T([0, 1 + (a + b) / 2, 0])); }
  m.add(box(1.1, 2.1, 0.3), 'planks_teal', T([0, 2.05, r0 - 0.05])); // door
  for (const y of [5.5, 9.5, 12.5]) m.add(box(0.5, 0.8, 0.2), 'glass_dark', T([0, 1 + y, r0 + (r1 - r0) * (y / H) - 0.03]));
  // gallery + rail + lantern room + dome
  const gy = 1 + H;
  m.add(cyl(2.3, 0.25, 20), 'metal_dark', T([0, gy + 0.12, 0]));
  for (let i = 0; i < 20; i++) { const a = (i / 20) * Math.PI * 2; m.add(cyl(0.025, 1.0, 5), 'metal_dark', T([Math.cos(a) * 2.2, gy + 0.75, Math.sin(a) * 2.2])); }
  m.add(torus(2.2, 0.04, 5, 32), 'metal_dark', T([0, gy + 1.25, 0], [Math.PI / 2, 0, 0]));
  m.add(cyl(1.2, 0.6, 16), 'red_oxide', T([0, gy + 0.55, 0]));
  m.add(cyl(1.15, 1.6, 12, 1.15, true), 'glass', T([0, gy + 1.65, 0]));
  for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; m.add(box(0.05, 1.6, 0.05), 'metal_dark', T([Math.cos(a) * 1.15, gy + 1.65, Math.sin(a) * 1.15])); }
  m.add(cyl(0.45, 0.7, 12), 'lamp_glow', T([0, gy + 1.6, 0]));
  m.add(lathe([[1.3, 0], [1.2, 0.35], [0.8, 0.85], [0.3, 1.15], [0.08, 1.3], [0, 1.32]], 16), 'red_oxide', T([0, gy + 2.45, 0]));
  m.add(cyl(0.03, 0.8, 5), 'metal_dark', T([0, gy + 4.1, 0]));
  m.marker('door', [0, 1, r0 + 0.3]).marker('light', [0, gy + 1.6, 0]).marker('gallery', [0, gy + 0.25, 0]);
  return m;
}

export function towerWood() {
  const m = new Model('tower_wood'); const S = 2.4, H = 5.5;
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) m.add(pipe([x * S / 2 * 1.15, 0, z * S / 2 * 1.15], [x * S / 2 * 0.9, H + 1.4, z * S / 2 * 0.9], 0.11, 8), 'driftwood');
  for (const y of [1.6, 3.6]) for (const [a, b] of [[[-1, -1], [1, -1]], [[1, -1], [1, 1]], [[1, 1], [-1, 1]], [[-1, 1], [-1, -1]]]) {
    const k = 1.15 - 0.25 * (y / (H + 1.4));
    m.add(beam([a[0] * S / 2 * k, y, a[1] * S / 2 * k], [b[0] * S / 2 * k, y + 1.3, b[1] * S / 2 * k], 0.07), 'wood');
  }
  const k = 1.15 - 0.25 * (H / (H + 1.4));
  m.add(box(S * k + 0.5, 0.1, S * k + 0.5), 'planks_grey', T([0, H, 0]), { uvRot: true });
  boardWall(m, S * k + 0.5, 1.0, 'planks_brown', T([0, H + 0.05, (S * k + 0.5) / 2]), [], 0.22);
  boardWall(m, S * k + 0.5, 1.0, 'planks_brown', T([0, H + 0.05, -(S * k + 0.5) / 2]), [], 0.22);
  boardWall(m, S * k + 0.5, 1.0, 'planks_brown', T([(S * k + 0.5) / 2, H + 0.05, 0], [0, Math.PI / 2, 0]), [], 0.22);
  boardWall(m, S * k + 0.5, 1.0, 'planks_brown', T([-(S * k + 0.5) / 2, H + 0.05, 0], [0, Math.PI / 2, 0]), [[-0.4, 0.4, 0, 1.1]], 0.22);
  shedRoof(m, S * k + 0.5, S * k + 0.5, H + 2.0, 0.4, 'corrugated_rust', 0.2);
  // ladder
  const lx = -(S * k + 0.5) / 2 - 0.25;
  for (const z of [-0.25, 0.25]) m.add(pipe([lx - 0.6, 0, z], [lx + 0.05, H + 0.9, z], 0.035, 6), 'wood');
  for (let i = 1; i < 16; i++) { const t = i / 16; m.add(cylZ(0.025, 0.55, 6), 'wood', T([lx - 0.6 + 0.65 * t, (H + 0.9) * t, 0])); }
  m.marker('platform', [0, H + 0.05, 0]).marker('ladder', [lx - 0.6, 0, 0]);
  return m;
}

export function fence() {
  const m = new Model('fence_wood'); const r = rng(11); const L = 3;
  for (const x of [-1.45, 0, 1.45]) m.add(box(0.1, 1.2, 0.1), 'driftwood', T([x, 0.55, 0], [0, 0, (r() - 0.5) * 0.08]));
  for (const y of [0.4, 0.9]) m.add(box(L, 0.1, 0.03), 'planks_grey', T([0, y + (r() - 0.5) * 0.05, 0.065], [0, 0, (r() - 0.5) * 0.04]));
  return m;
}
export function fenceRope() {
  const m = new Model('fence_rope');
  for (const x of [-1.5, 1.5]) m.add(cyl(0.07, 1.0, 8), 'driftwood', T([x, 0.5, 0]));
  m.add(tube([[-1.5, 0.85, 0], [0, 0.6, 0], [1.5, 0.85, 0]], 0.025, 16, 5), 'rope');
  return m;
}

export function workbench() {
  const m = new Model('workbench');
  m.add(box(2.0, 0.08, 0.8), 'planks_brown', T([0, 0.9, 0]));
  for (const [x, z] of [[-0.9, -0.33], [0.9, -0.33], [-0.9, 0.33], [0.9, 0.33]]) m.add(box(0.09, 0.86, 0.09), 'wood', T([x, 0.43, z]));
  m.add(box(1.85, 0.04, 0.7), 'planks_grey', T([0, 0.25, 0]));
  m.add(box(2.0, 1.0, 0.04), 'planks_grey', T([0, 1.42, -0.38])); // tool board
  // vise
  m.add(box(0.18, 0.12, 0.2), 'metal_dark', T([0.75, 1.0, 0.3])); m.add(box(0.18, 0.1, 0.05), 'metal_dark', T([0.75, 1.02, 0.45])); m.add(cylX(0.012, 0.3, 6), 'gunmetal', T([0.75, 1.0, 0.5]));
  // tools on board + bench clutter
  m.add(box(0.03, 0.32, 0.02), 'wood', T([-0.6, 1.5, -0.35])); m.add(box(0.12, 0.05, 0.03), 'metal_dark', T([-0.6, 1.66, -0.35]));
  m.add(box(0.05, 0.3, 0.015), 'gunmetal', T([-0.3, 1.5, -0.35], [0, 0, 0.3]));
  m.add(torus(0.12, 0.02, 6, 14), 'rope', T([0.2, 1.55, -0.34]));
  m.add(pipe([-0.5, 0.96, 0.1], [0.2, 0.96, 0.15], 0.022), 'metal_rust');
  m.add(box(0.3, 0.12, 0.2), 'red_oxide', T([-0.2, 0.99, -0.15]));
  m.add(cyl(0.05, 0.12, 10), 'gunmetal', T([0.35, 1.0, 0.0]));
  m.add(box(0.5, 0.2, 0.35), 'planks_grey', T([-0.6, 0.37, 0.05]));
  m.marker('use', [0, 0, 0.8]);
  return m;
}

export function lootSack() {
  const m = new Model('loot_sack');
  const g = new THREE.SphereGeometry(0.28, 16, 12); const p = g.getAttribute('position'); const r = rng(5);
  for (let i = 0; i < p.count; i++) { const y = p.getY(i); let s = y > 0 ? 1 - (y / 0.28) * 0.55 : 1; s *= 1 + (r() - 0.5) * 0.08; p.setX(i, p.getX(i) * s); p.setZ(i, p.getZ(i) * s); if (y < -0.18) p.setY(i, -0.18 - (y + 0.18) * 0.2); }
  g.computeVertexNormals();
  m.add(g, 'burlap', T([0, 0.2, 0]));
  m.add(cyl(0.05, 0.08, 10, 0.09), 'burlap', T([0, 0.5, 0]));
  m.add(torus(0.055, 0.014, 6, 12), 'rope', T([0, 0.46, 0], [Math.PI / 2, 0, 0]));
  m.add(cyl(0.07, 0.07, 10, 0.03), 'burlap', T([0, 0.57, 0]));
  return m;
}
export function ropeCoil() { const m = new Model('rope_coil'); for (let i = 0; i < 5; i++) m.add(torus(0.28 - i * 0.012, 0.03, 6, 20), 'rope', T([0, 0.03 + i * 0.05, 0], [Math.PI / 2, 0, i * 0.4])); return m; }
export function netPile() {
  const m = new Model('net_pile'); const r = rng(9);
  for (let i = 0; i < 7; i++) m.add(sphere(0.35 + r() * 0.2, 10, 7), 'net', T([(r() - 0.5) * 1.0, 0.12, (r() - 0.5) * 0.8], [0, r() * 3, 0], [1.2, 0.45, 1]));
  for (let i = 0; i < 5; i++) m.add(sphere(0.07, 8, 6), 'red_oxide', T([(r() - 0.5) * 1.2, 0.3, (r() - 0.5) * 0.9])); // floats
  return m;
}
export function lanternPost() {
  const m = new Model('lantern_post');
  m.add(cyl(0.07, 2.4, 8), 'driftwood', T([0, 1.2, 0]));
  m.add(box(0.06, 0.06, 0.5), 'wood', T([0, 2.3, 0.22]));
  m.add(cyl(0.1, 0.22, 8), 'glass', T([0, 2.0, 0.42])); m.add(cyl(0.06, 0.12, 8), 'lamp_glow', T([0, 2.0, 0.42]));
  m.add(cyl(0.12, 0.05, 8, 0.07), 'metal_dark', T([0, 2.14, 0.42])); m.add(pipe([0, 2.16, 0.42], [0, 2.3, 0.42], 0.006), 'metal_dark');
  m.marker('light', [0, 2.0, 0.42]);
  return m;
}

export function wreckHull() {
  const m = new Model('wreck_hull');
  const h = hull({ L: 14, B: 4.6, D: 3.2, Tk: 1.4, sheer: 0.6, transom: 0.7, vee: 0.25, splitY: -0.2 });
  // keep only the starboard half and the forward 70%: break the hull
  const cut = (g) => { const p = g.getAttribute('position'); const n = g.getAttribute('normal'); const P = [], N = [];
    for (let i = 0; i < p.count; i += 3) { const xc = (p.getX(i) + p.getX(i + 1) + p.getX(i + 2)) / 3, zc = (p.getZ(i) + p.getZ(i + 1) + p.getZ(i + 2)) / 3, yc = (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3;
      if (xc < -0.3 || zc < -4.5 + Math.sin(yc * 2.1 + xc) * 0.3) continue; for (let k = 0; k < 3; k++) { P.push(p.getX(i + k), p.getY(i + k), p.getZ(i + k)); N.push(n.getX(i + k), n.getY(i + k), n.getZ(i + k)); } }
    const q = new THREE.BufferGeometry(); q.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); q.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); return q; };
  // lie it over on its side
  const M = T([0, 1.0, 0], [0, 0, deg(-55)]);
  m.add(cut(h.top), 'planks_dark', M); m.add(cut(h.bottom), 'rust_heavy', M);
  for (let i = 0; i < 7; i++) { const z = -3.5 + i * 1.5; m.add(tube(h.secs[Math.round(((z + 7) / 14) * 28)].map(([x, y]) => [x, y, z]), 0.08, 10, 5), 'wood', M); }
  m.add(cyl(0.18, 6, 8), 'wood', T([2.2, 1.5, 2.0], [deg(10), 0, deg(-70)]));
  const bb = m.bounds(); m.shift(0, -bb.min.y - 0.4, 0); // partly buried
  return m;
}
export function wreckDebris() {
  const m = new Model('wreck_debris'); const r = rng(21);
  for (let i = 0; i < 9; i++) m.add(box(1.2 + r() * 1.6, 0.05, 0.18), r() > 0.5 ? 'planks_dark' : 'planks_teal', T([(r() - 0.5) * 3, 0.03 + r() * 0.1, (r() - 0.5) * 3], [r() * 0.2, r() * 3, r() * 0.15]), { uvRot: true });
  m.add(tube([[-1.4, 0, -0.8], [-1.0, 0.5, -0.5], [-0.6, 0.75, -0.2]], 0.07, 10, 6), 'wood'); m.add(tube([[0.8, 0, 0.9], [1.1, 0.45, 0.7], [1.5, 0.65, 0.5]], 0.07, 10, 6), 'wood');
  m.add(cyl(0.3, 0.6, 12), 'rust_heavy', T([0.6, 0.3, -1.0], [0, 0, deg(80)]));
  return m;
}

// Oil rig (Rig 7) modular steel: 6x6 m modules
export function rigDeck() {
  const m = new Model('rig_deck'); const S = 6;
  m.add(box(S, 0.06, S), 'grate', T([0, -0.03, 0]));
  for (const s of [-1, 1]) { m.add(box(S, 0.35, 0.18), 'red_oxide', T([0, -0.24, s * (S / 2 - 0.09)])); m.add(box(0.18, 0.35, S), 'red_oxide', T([s * (S / 2 - 0.09), -0.24, 0])); }
  m.add(box(S, 0.3, 0.14), 'red_oxide', T([0, -0.21, 0]));
  m.marker('top', [0, 0, 0]);
  return m;
}
export function rigLeg() {
  const m = new Model('rig_leg'); const H = 24;
  m.add(cyl(0.7, H, 16), 'red_oxide', T([0, H / 2, 0]));
  for (const y of [2, 8, 14, 20]) m.add(cyl(0.78, 0.25, 16), 'metal_dark', T([0, y, 0]));
  m.add(cyl(0.75, 3, 16), 'rust_heavy', T([0, 1.5, 0]));
  return m;
}
export function rigScaffold() {
  const m = new Model('rig_scaffold'); const S = 3, H = 3;
  const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z]) => [x * S / 2, z * S / 2]);
  for (const [x, z] of c) m.add(pipe([x, 0, z], [x, H, z], 0.06, 8), 'metal_rust');
  for (const y of [0.05, H]) for (let i = 0; i < 4; i++) { const a = c[i], b = c[(i + 1) % 4]; m.add(pipe([a[0], y, a[1]], [b[0], y, b[1]], 0.045, 6), 'metal_rust'); }
  for (let i = 0; i < 4; i++) { const a = c[i], b = c[(i + 1) % 4]; m.add(pipe([a[0], 0.05, a[1]], [b[0], H, b[1]], 0.035, 6), 'metal_rust'); }
  return m;
}
export function rigStairs() {
  const m = new Model('rig_stairs'); const H = 3, L = 3.6, W = 0.9;
  for (const s of [-1, 1]) m.add(beam([s * W / 2, 0, 0], [s * W / 2, H, -L], 0.06, 0.25), 'red_oxide');
  for (let i = 0; i < 15; i++) { const t = (i + 0.5) / 15; m.add(box(W, 0.04, 0.26), 'grate', T([0, H * t, -L * t])); }
  for (const s of [-1, 1]) { m.add(pipe([s * (W / 2 + 0.03), 1.0, 0], [s * (W / 2 + 0.03), H + 1.0, -L], 0.025, 6), 'metal_dark'); for (const t of [0, 0.5, 1]) m.add(pipe([s * (W / 2 + 0.03), H * t, -L * t], [s * (W / 2 + 0.03), H * t + 1.0, -L * t], 0.022, 6), 'metal_dark'); }
  m.marker('bottom', [0, 0, 0.3]).marker('top', [0, H, -L - 0.3]);
  return m;
}
export function rigRailing() {
  const m = new Model('rig_railing'); const L = 3;
  for (const x of [-1.5, 0, 1.5]) m.add(pipe([x, 0, 0], [x, 1.1, 0], 0.03, 6), 'red_oxide');
  for (const y of [0.55, 1.1]) m.add(pipe([-1.5, y, 0], [1.5, y, 0], 0.025, 6), 'red_oxide');
  m.add(box(L, 0.1, 0.01), 'red_oxide', T([0, 0.05, 0]));
  return m;
}
export function rigTank() {
  const m = new Model('rig_tank');
  m.add(cylX(1.0, 4.2, 16), 'green_paint', T([0, 1.3, 0]));
  for (const x of [-2.1, 2.1]) m.add(sphere(1.0, 16, 10), 'green_paint', T([x, 1.3, 0], [0, 0, 0], [0.35, 1, 1]));
  for (const x of [-1.3, 1.3]) m.add(box(0.3, 0.6, 1.6), 'metal_dark', T([x, 0.3, 0]));
  m.add(pipe([1.5, 2.2, 0], [1.5, 3.2, 0], 0.08), 'metal_rust'); m.add(pipe([1.5, 3.2, 0], [2.6, 3.2, 0], 0.08), 'metal_rust');
  return m;
}
export function crane() {
  const m = new Model('rig_crane');
  m.add(cyl(0.6, 1.6, 14), 'red_oxide', T([0, 0.8, 0]));
  m.add(box(1.6, 1.4, 1.8), 'sheet_rust', T([0, 2.3, -0.2]));
  m.add(box(0.1, 0.5, 0.8), 'glass_dark', T([0.81, 2.5, 0.2]));
  const tip = [0, 9, 7];
  for (const s of [-1, 1]) m.add(pipe([s * 0.35, 2.2, 0.6], tip, 0.09, 6), 'red_oxide');
  for (let i = 1; i < 8; i++) { const t = i / 8; const y = 2.2 + (tip[1] - 2.2) * t, z = 0.6 + (tip[2] - 0.6) * t; m.add(pipe([-0.35 * (1 - t), y, z], [0.35 * (1 - t), y, z], 0.04, 5), 'red_oxide'); }
  m.add(pipe(tip, [0, 4.5, 7], 0.015, 4), 'metal_dark'); m.add(box(0.3, 0.35, 0.2), 'red_oxide', T([0, 4.3, 7]));
  return m;
}
