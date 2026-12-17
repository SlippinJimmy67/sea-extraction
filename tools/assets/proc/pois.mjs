// Procedural level-design pieces for the named locations (shared/pois.ts places them; its collider
// templates mirror the dimensions documented here). Origin = base centre on the ground, front = +Z.
import * as THREE from 'three';
import { Model, box, cyl, cylX, cylZ, torus, tube, pipe, beam, T, deg, rng, sphere, extrude } from './lib.mjs';

const lerp = (a, b, t) => a + (b - a) * t;

/** Triangles -> BufferGeometry. */
function triGeo(tris) {
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(tris, 3)); g.computeVertexNormals(); return g;
}
function quad(out, a, b, c, d) { out.push(...a, ...b, ...c, ...a, ...c, ...d); }

/**
 * Ship shell from stations. hb(z) half beam, gun(z) sheer height, keel(z). Bilge radius R.
 * skip(x, y, z, r) -> true to leave a quad out (breaches, broken ends). matAt(y) chooses the material.
 */
function shipShell(m, { z0, z1, N, hb, gun, keel, R = 1.8, skip = () => false, matAt, seed = 1 }) {
  const r = rng(seed); const out = new Map();
  const prof = (z) => {
    const b = Math.max(0.05, hb(z)), k = keel(z), g = gun(z); const rr = Math.min(R, b * 0.9, (g - k) * 0.45);
    const pts = [[0, k], [(b - rr) * 0.5, k], [b - rr, k]];
    for (let i = 1; i <= 4; i++) { const a = -Math.PI / 2 + (i / 4) * Math.PI / 2; pts.push([b - rr + Math.cos(a) * rr, k + rr + Math.sin(a) * rr]); }
    const ys = [k + rr, 3.2, 5.2, g].filter((y) => y >= k + rr && y <= g).filter((y, i, arr) => i === 0 || y > arr[i - 1] + 0.05);
    for (let i = 1; i < ys.length; i++) pts.push([b, ys[i]]);
    return pts;
  };
  for (let i = 0; i < N; i++) {
    const za = lerp(z0, z1, i / N), zb = lerp(z0, z1, (i + 1) / N);
    const pa = prof(za), pb = prof(zb); const n = Math.min(pa.length, pb.length);
    for (let k = 0; k < n - 1; k++) for (const sx of [-1, 1]) {
      const a = [sx * pa[k][0], pa[k][1], za], b = [sx * pa[k + 1][0], pa[k + 1][1], za], c = [sx * pb[k + 1][0], pb[k + 1][1], zb], d = [sx * pb[k][0], pb[k][1], zb];
      const cx = (a[0] + c[0]) / 2, cy = (a[1] + c[1]) / 2, cz = (a[2] + c[2]) / 2;
      if (skip(cx, cy, cz, r())) continue;
      const mat = matAt(cy); if (!out.has(mat)) out.set(mat, []);
      if (sx > 0) quad(out.get(mat), a, b, c, d); else quad(out.get(mat), a, d, c, b);
    }
  }
  for (const [mat, tris] of out) m.add(triGeo(tris), mat);
}

/** Ring frames (ribs) inside a hull. */
function ribs(m, zs, hb, gun, keel, mat = 'metal_rust') {
  for (const z of zs) {
    const b = hb(z) - 0.12, g = gun(z), k = keel(z) + 2.0; // start above the bilge turn so ribs stay inside the shell
    for (const s of [-1, 1]) m.add(box(0.12, g - k, 0.35), mat, T([s * b, (g + k) / 2, z]));
    m.add(box(2 * b, 0.25, 0.12), mat, T([0, g - 0.3, z]));
  }
}

function railRun(m, a, b, h = 1.05, mat = 'red_oxide', post = 1.5) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b); const L = A.distanceTo(B); const n = Math.max(1, Math.round(L / post));
  for (let i = 0; i <= n; i++) { const p = A.clone().lerp(B, i / n); m.add(pipe([p.x, p.y, p.z], [p.x, p.y + h, p.z], 0.03, 6), mat); }
  for (const y of [h * 0.5, h]) m.add(pipe([A.x, A.y + y, A.z], [B.x, B.y + y, B.z], 0.028, 6), mat);
}

// ───────────────────────── Rustbelt: the beached freighter ─────────────────────────
// Bow section: z 0 (break) .. 32 (stem). Beam 11. Keel y 0, tank top (hold floor) y 0.9, main deck y 8,
// forecastle deck y 10.4 (z 24..31). Hatch 1: z 3..11, hatch 2: z 14..21.5 (x ±3.5), coamings 0.9 high.
// Breach (walk-in) on starboard: z 8..14.5, y < 4.6. Stair inside hatch 1 along x = -3: hold floor at z 10.6 -> deck at z 3.2.
const F_HB = (z) => (z < 20 ? 5.5 : 5.5 * Math.pow(Math.max(0, Math.cos(((z - 20) / 12.4) * Math.PI / 2)), 0.7));
const F_GUN = (z) => (z < 24 ? 8 : 10.4 + (z - 24) * 0.08);
const F_KEEL = (z) => (z < 26 ? 0 : (z - 26) * 0.55);
export function freighterBow() {
  const m = new Model('freighter_bow');
  const brk = (z, y, rv) => z < 1.6 + Math.sin(y * 1.7) * 1.1 + rv * 0.8; // jagged break
  shipShell(m, {
    z0: 0, z1: 32.4, N: 54, hb: F_HB, gun: F_GUN, keel: F_KEEL, seed: 3,
    skip: (x, y, z, rv) => brk(z, y, rv) || (x > 0 && z > 8 && z < 14.5 && y < 4.6 + Math.sin(z * 2.3) * 0.6 - rv * 0.4),
    matAt: (y) => (y < 3.2 ? 'rust_heavy' : y < 5.2 ? 'red_oxide' : 'navy_paint'),
  });
  // tank top (hold floor) + bulkhead between holds with a doorway
  m.add(box(10.5, 0.12, 19.65), 'rust_heavy', T([0, 0.86, 10.175])); m.add(box(9.4, 0.12, 4.0), 'rust_heavy', T([0, 0.86, 22.0]));
  m.add(box(4.6, 7.1, 0.12), 'sheet_rust', T([-3.0, 4.45, 12.5])); m.add(box(4.6, 7.1, 0.12), 'sheet_rust', T([3.0, 4.45, 12.5]));
  m.add(box(1.4, 4.6, 0.12), 'sheet_rust', T([0, 5.7, 12.5]));
  m.add(box(10.6, 2.4, 0.12), 'sheet_rust', T([0, 9.2, 24])); // forecastle front
  m.add(box(1.0, 2.0, 0.1), 'navy_paint', T([2.5, 9.0, 23.92]));
  ribs(m, [2.2, 3.7, 5.2, 6.7, 15.5, 17, 18.5, 20], F_HB, F_GUN, F_KEEL);
  // main deck with hatch openings (planes between z ranges), deck edge stringers
  const deckSeg = (za, zb, xa, xb) => m.add(box(xb - xa, 0.14, zb - za), 'sheet_rust', T([(xa + xb) / 2, 7.93, (za + zb) / 2]));
  deckSeg(1.8, 3, -5.4, 5.4); deckSeg(11, 14, -5.4, 5.4); deckSeg(21.5, 24, -5.4, 5.4);
  for (const s of [-1, 1]) { deckSeg(3, 11, s > 0 ? 3.5 : -5.4, s > 0 ? 5.4 : -3.5); deckSeg(14, 21.5, s > 0 ? 3.5 : -5.4, s > 0 ? 5.4 : -3.5); }
  // forecastle deck (tapered)
  for (let z = 24; z < 31.6; z += 0.8) { const w = 2 * F_HB(z + 0.4) - 0.2; m.add(box(w, 0.14, 0.82), 'sheet_rust', T([0, F_GUN(z + 0.4) - 0.05, z + 0.4])); }
  // hatch coamings (gap at the stair head)
  for (const [za, zb] of [[3, 11], [14, 21.5]]) {
    for (const s of [-1, 1]) m.add(box(0.2, 0.9, zb - za), 'red_oxide', T([s * 3.5, 8.45, (za + zb) / 2]));
    m.add(box(7.2, 0.9, 0.2), 'red_oxide', T([0, 8.45, zb]));
    if (za === 3) m.add(box(6.0, 0.9, 0.2), 'red_oxide', T([0.6, 8.45, za])); else m.add(box(7.2, 0.9, 0.2), 'red_oxide', T([0, 8.45, za]));
  }
  // a hatch cover slid off and leaning into hold 2
  m.add(box(6.8, 0.25, 3.4), 'navy_paint', T([0.4, 4.6, 17.5], [deg(55), 0.1, deg(8)]));
  // stair in hold 1 (x = -3, 1.0 wide)
  const sa = [-3, 0.9, 10.6], sb = [-3, 8, 3.2];
  for (const s of [-0.5, 0.5]) m.add(beam([sa[0] + s, sa[1], sa[2]], [sb[0] + s, sb[1], sb[2]], 0.08, 0.3), 'red_oxide');
  for (let i = 0; i < 22; i++) { const t = (i + 0.5) / 22; m.add(box(1.0, 0.05, 0.3), 'grate', T([-3, lerp(sa[1], sb[1], t), lerp(sa[2], sb[2], t)])); }
  for (const s of [-0.53, 0.53]) m.add(pipe([sa[0] + s, sa[1] + 1, sa[2]], [sb[0] + s, sb[1] + 1, sb[2]], 0.025, 6), 'metal_dark');
  // deck rails, mast + derrick boom, bollards, winches
  for (const s of [-1, 1]) railRun(m, [s * 5.35, 8, 1.8], [s * 5.35, 8, 23.8], 1.0, 'red_oxide', 2);
  m.add(cyl(0.35, 12, 10), 'red_oxide', T([0, 8 + 6, 12.6])); m.add(box(3.4, 0.3, 0.3), 'red_oxide', T([0, 17.5, 12.6]));
  m.add(pipe([0, 9.2, 12.9], [0.6, 12.2, 20], 0.16, 8), 'paint_yellow');
  m.add(pipe([0, 19.5, 12.6], [0.6, 12.2, 20], 0.02, 4), 'metal_dark');
  for (const [x, z] of [[-4.2, 23], [4.2, 23], [-4.4, 2.4], [4.4, 2.4]]) m.add(cyl(0.22, 0.5, 8), 'metal_dark', T([x, 8.25, z]));
  m.add(box(1.6, 1.0, 1.2), 'green_paint', T([-1.6, 8.5, 12.9])); m.add(box(1.6, 1.0, 1.2), 'green_paint', T([1.6, 8.5, 12.9]));
  // anchor + hawse pipe
  m.add(torus(0.45, 0.07, 5, 10), 'metal_dark', T([4.3, 7.0, 28.2], [0, deg(70), 0]));
  // fallen cargo inside (a container on its side in hold 1, drums)
  m.add(box(2.44, 2.6, 6.1), 'corrugated_rust', T([2.2, 2.2, 6.5], [0, 0.08, deg(-8)]));
  return m;
}

// Stern section (z -27..0, break at 0) with the bridge house + funnel. Meant to lie tilted in the surf.
export function freighterStern() {
  const m = new Model('freighter_stern');
  const hb = (z) => (z > -20 ? 5.5 : 5.5 * (0.55 + 0.45 * Math.sin(((z + 27) / 7) * Math.PI / 2)));
  const gun = (z) => (z < -22 ? 10.2 : 8);
  const keel = (z) => (z < -23 ? (-23 - z) * 0.5 : 0);
  shipShell(m, {
    z0: -27, z1: 0, N: 40, hb, gun, keel, seed: 7,
    skip: (x, y, z, rv) => z > -1.4 - Math.sin(y * 1.3 + 1) * 1.2 - rv * 0.7,
    matAt: (y) => (y < 3.2 ? 'rust_heavy' : y < 5.2 ? 'red_oxide' : 'navy_paint'),
  });
  // transom plate
  m.add(box(2 * hb(-27) * 0.95, 7.0, 0.15), 'navy_paint', T([0, 6.3, -26.9]));
  m.add(box(10.6, 0.14, 25), 'sheet_rust', T([0, 7.93, -13.8]));
  // bridge house: three tiers
  const tiers = [[-23, -12, 10.2, 8.0, 2.9], [-22.5, -13, 9.0, 10.9, 2.8], [-21.5, -14.5, 11.6, 13.7, 2.7]];
  for (const [za, zb, w, y0, h] of tiers) {
    m.add(box(w, h, zb - za), 'paint_white', T([0, y0 + h / 2, (za + zb) / 2]));
    for (let x = -w / 2 + 0.9; x < w / 2 - 0.5; x += 1.3) m.add(box(0.8, 0.9, 0.06), 'glass_dark', T([x, y0 + h * 0.55, zb + 0.02]));
    for (const s of [-1, 1]) for (let z = za + 1; z < zb - 0.5; z += 1.6) m.add(box(0.06, 0.8, 0.9), 'glass_dark', T([s * (w / 2 + 0.02), y0 + h * 0.55, z]));
    m.add(box(w + 0.3, 0.15, zb - za + 0.3), 'red_oxide', T([0, y0 + h + 0.07, (za + zb) / 2]));
  }
  for (const s of [-1, 1]) railRun(m, [s * 5.8, 16.45, -15], [s * 5.8, 16.45, -20.5], 1.0, 'paint_white');
  // funnel + mast
  m.add(cyl(1.3, 6, 14, 1.5), 'navy_paint', T([0, 19.4, -19.5], [deg(-6), 0, 0]));
  m.add(cyl(1.32, 1.0, 14), 'red_oxide', T([0, 21.6, -19.75], [deg(-6), 0, 0]));
  m.add(pipe([0, 16.5, -15.5], [0, 24, -15.2], 0.12, 6), 'paint_white'); m.add(box(2.2, 0.1, 0.1), 'paint_white', T([0, 23, -15.25]));
  // lifeboat davits (empty, one hanging)
  for (const s of [-1, 1]) { m.add(pipe([s * 5.2, 10.9, -17], [s * 6.3, 13.4, -17], 0.08, 6), 'red_oxide'); m.add(pipe([s * 5.2, 10.9, -20], [s * 6.3, 13.4, -20], 0.08, 6), 'red_oxide'); }
  ribs(m, [-4, -6, -8], hb, gun, keel);
  return m;
}

// ───────────────────────── Rig 7 (steel platform) ─────────────────────────
/** Main column segment: r 1.3, 12 m tall (stackable). */
export function rigColumn() {
  const m = new Model('rig_column');
  m.add(cyl(1.3, 12, 18), 'red_oxide', T([0, 6, 0]));
  for (const y of [0.3, 6, 11.7]) m.add(cyl(1.42, 0.35, 18), 'metal_dark', T([0, y, 0]));
  for (let i = 0; i < 3; i++) m.add(box(0.25, 0.6, 0.6), 'rust_heavy', T([Math.cos(i * 2.1) * 1.4, 3 + i * 3, Math.sin(i * 2.1) * 1.4]));
  return m;
}
/** X-brace frame between two columns 18 m apart (x -9..9), height 10 (y 0..10), in the XY plane. */
export function rigBrace() {
  const m = new Model('rig_brace');
  m.add(pipe([-9, 0.5, 0], [9, 9.5, 0], 0.38, 10), 'red_oxide'); m.add(pipe([-9, 9.5, 0], [9, 0.5, 0], 0.38, 10), 'red_oxide');
  m.add(pipe([-9, 0.5, 0], [9, 0.5, 0], 0.45, 10), 'red_oxide');
  m.add(cyl(0.7, 1.2, 10), 'metal_dark', T([0, 5, 0], [Math.PI / 2, 0, 0]));
  return m;
}
/** Box girder 18 m along x, top at y 0, 1.4 deep. */
export function rigGirder() {
  const m = new Model('rig_girder');
  m.add(box(18, 0.12, 0.8), 'red_oxide', T([0, -0.06, 0])); m.add(box(18, 0.12, 0.8), 'red_oxide', T([0, -1.34, 0]));
  m.add(box(18, 1.2, 0.1), 'red_oxide', T([0, -0.7, 0]));
  for (let x = -8; x <= 8; x += 2) m.add(box(0.1, 1.2, 0.7), 'red_oxide', T([x, -0.7, 0]));
  return m;
}
/** Derrick: 9x9 drill floor (top y 1.2) + lattice tower to y 36. */
export function rigDerrick() {
  const m = new Model('rig_derrick');
  m.add(box(9, 1.2, 9), 'plate', T([0, 0.6, 0]));
  m.add(box(9.2, 0.3, 9.2), 'red_oxide', T([0, 1.05, 0]));
  const H = 36, b0 = 3.6, b1 = 0.9; const lv = (y) => lerp(b0, b1, (y - 1.2) / (H - 1.2));
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const [x, z] of corners) m.add(pipe([x * b0, 1.2, z * b0], [x * b1, H, z * b1], 0.16, 8), 'red_oxide');
  for (let y = 1.2; y < H - 1; y += 3.4) {
    const y2 = Math.min(H, y + 3.4); const a = lv(y), b = lv(y2);
    for (let i = 0; i < 4; i++) {
      const [x0, z0] = corners[i], [x1, z1] = corners[(i + 1) % 4];
      m.add(pipe([x0 * b, y2, z0 * b], [x1 * b, y2, z1 * b], 0.08, 5), 'red_oxide');
      m.add(pipe([x0 * a, y, z0 * a], [x1 * b, y2, z1 * b], 0.06, 5), 'paint_white');
    }
  }
  m.add(box(2.6, 1.6, 2.6), 'paint_yellow', T([0, H + 0.8, 0])); m.add(box(3.2, 0.2, 3.2), 'red_oxide', T([0, H, 0]));
  m.add(pipe([0, H, 0], [0, 6, 0], 0.03, 4), 'metal_dark'); m.add(box(1.0, 1.6, 1.0), 'paint_yellow', T([0, 6, 0])); // travelling block
  m.add(box(3.5, 0.15, 1.6), 'grate', T([0, 22, -lv(22) - 0.6])); // monkey board
  m.add(box(3.0, 2.6, 2.4), 'sheet_rust', T([-2.6, 2.5, 3.0])); // doghouse
  m.add(box(0.06, 0.8, 1.4), 'glass_dark', T([-1.08, 2.8, 3.0]));
  m.add(sphere(0.25, 8, 6), 'lamp_glow', T([0, H + 1.9, 0]));
  return m;
}
/** Helipad: octagon r 9.5, top at y 0, supports below. */
export function rigHelipad() {
  const m = new Model('rig_helipad');
  m.add(cyl(9.5, 0.3, 8), 'plate', T([0, -0.15, 0], [0, Math.PI / 8, 0]));
  m.add(torus(7.2, 0.18, 3, 40), 'paint_yellow', T([0, 0.01, 0], [Math.PI / 2, 0, 0], [1, 1, 0.1]));
  m.add(box(0.8, 0.04, 5), 'paint_white', T([-1.6, 0.02, 0])); m.add(box(0.8, 0.04, 5), 'paint_white', T([1.6, 0.02, 0])); m.add(box(2.4, 0.04, 0.8), 'paint_white', T([0, 0.02, 0]));
  for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; m.add(beam([Math.cos(a) * 9.2, -0.3, Math.sin(a) * 9.2], [Math.cos(a) * 2, -3.5, Math.sin(a) * 2], 0.25), 'red_oxide'); }
  for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2 + Math.PI / 8; const b = a + Math.PI / 4; const r = 9.9; m.add(beam([Math.cos(a) * r, 0.2, Math.sin(a) * r], [Math.cos(b) * r, 0.2, Math.sin(b) * r], 0.05, 0.4), 'net'); }
  return m;
}
/** Accommodation / control module: 9 (x) x 6 (z) x 3.2. Door on +z at x 3. */
export function rigModule() {
  const m = new Model('rig_module'); const W = 9, D = 6, H = 3.2;
  m.add(box(W, H, D), 'paint_white', T([0, H / 2, 0]));
  m.add(box(W + 0.2, 0.25, D + 0.2), 'red_oxide', T([0, H + 0.12, 0])); m.add(box(W + 0.1, 0.3, D + 0.1), 'red_oxide', T([0, 0.15, 0]));
  for (const z of [-1, 1]) for (let x = -3.4; x < 2.2; x += 1.7) m.add(box(1.1, 0.8, 0.06), 'glass_dark', T([x, 2.0, z * (D / 2 + 0.01)]));
  m.add(box(1.0, 2.1, 0.08), 'navy_paint', T([3, 1.15, D / 2 + 0.02]));
  m.add(box(1.6, 0.8, 1.2), 'plate', T([-2.5, H + 0.65, -1])); m.add(box(1.2, 0.6, 1.2), 'plate', T([2, H + 0.55, 1.2]));
  m.add(pipe([3.8, H + 0.2, -2], [3.8, H + 3.2, -2], 0.05, 5), 'metal_dark'); // antenna
  return m;
}
/** Flare boom leaning out along +z: base (0,0,0) to tip (0,11,22). */
export function rigFlare() {
  const m = new Model('rig_flare');
  const tip = new THREE.Vector3(0, 11, 22); const tri = [[-1, 0], [1, 0], [0, 1.5]];
  for (const [x, y] of tri) m.add(pipe([x * 1.1, y, 0], [x * 0.35 + tip.x, y * 0.35 + tip.y, tip.z], 0.12, 6), 'red_oxide');
  for (let i = 1; i < 9; i++) {
    const t = i / 9; const s = lerp(1.1, 0.35, t);
    const c = [0, tip.y * t, tip.z * t];
    const P = tri.map(([x, y]) => [c[0] + x * s, c[1] + y * (s / 1.1), c[2]]);
    for (let k = 0; k < 3; k++) m.add(pipe(P[k], P[(k + 1) % 3], 0.05, 4), 'paint_white');
  }
  m.add(cyl(0.35, 1.4, 8), 'metal_dark', T([0, tip.y + 0.7, tip.z]));
  m.add(cyl(0.05, 1.6, 6, 0.4), 'lamp_glow', T([0, tip.y + 2.2, tip.z]));
  return m;
}
/** Caged vertical ladder 6 m (y 0..6), rungs along x at z 0, cage toward +z. */
export function rigLadder() {
  const m = new Model('rig_ladder');
  for (const x of [-0.25, 0.25]) m.add(pipe([x, 0, 0], [x, 6, 0], 0.03, 5), 'metal_dark');
  for (let y = 0.3; y < 6; y += 0.3) m.add(cylX(0.016, 0.5, 4), 'metal_dark', T([0, y, 0]));
  for (let y = 2.4; y < 6.1; y += 1.2) m.add(torus(0.4, 0.025, 4, 12, Math.PI), 'metal_dark', T([0, y, 0.05], [Math.PI / 2, 0, 0]));
  for (const a of [0.3, 1.57, 2.84]) m.add(pipe([Math.cos(a) * 0.4, 2.4, 0.05 + Math.sin(a) * 0.4], [Math.cos(a) * 0.4, 6, 0.05 + Math.sin(a) * 0.4], 0.02, 4), 'metal_dark');
  return m;
}
/** Boat landing at the waterline: grating 10 (x) x 3.2 (z), top at y 0, fenders on +z. */
export function rigLanding() {
  const m = new Model('rig_landing');
  m.add(box(10, 0.1, 3.2), 'grate', T([0, -0.05, 0]));
  for (const z of [-1.5, 1.5]) m.add(box(10, 0.4, 0.2), 'red_oxide', T([0, -0.3, z]));
  for (let x = -4.5; x <= 4.5; x += 1.5) m.add(cyl(0.38, 0.35, 12), 'rubber', T([x, -0.35, 1.75], [Math.PI / 2, 0, 0]));
  for (const x of [-4.6, 4.6]) m.add(cyl(0.18, 0.6, 8), 'paint_yellow', T([x, 0.3, 1.2]));
  railRun(m, [-5, 0, -1.55], [5, 0, -1.55], 1.05, 'paint_yellow', 2.5);
  for (const x of [-4, 0, 4]) m.add(box(0.3, 4, 0.3), 'red_oxide', T([x, -2.2, -1.2]));
  return m;
}
/** Pipe rack 6 m along x, 1.6 tall. */
export function rigPipes() {
  const m = new Model('rig_pipes');
  for (const x of [-2.6, 0, 2.6]) { m.add(box(0.15, 1.6, 0.15), 'red_oxide', T([x, 0.8, -0.8])); m.add(box(0.15, 1.6, 0.15), 'red_oxide', T([x, 0.8, 0.8])); m.add(box(0.15, 0.15, 1.8), 'red_oxide', T([x, 1.4, 0])); }
  const r = rng(4);
  for (let i = 0; i < 5; i++) { const rr = 0.12 + r() * 0.15; m.add(cylX(rr, 6.2, 10), i % 2 ? 'green_paint' : 'metal_rust', T([0, 1.47 + rr, -0.7 + i * 0.35])); }
  return m;
}
/** Shipping container 6.1 (z) x 2.44 (x) x 2.6 tall; door end at +z. */
export function container() {
  const m = new Model('container');
  m.add(box(2.44, 2.6, 6.1), 'corrugated_rust', T([0, 1.3, 0]));
  for (const s of [-1, 1]) m.add(box(2.48, 0.15, 0.15), 'red_oxide', T([0, s > 0 ? 2.55 : 0.07, 3.0]));
  m.add(box(1.15, 2.35, 0.05), 'sheet_rust', T([-0.6, 1.3, 3.06])); m.add(box(1.15, 2.35, 0.05), 'sheet_rust', T([0.6, 1.3, 3.06]));
  for (const x of [-0.3, 0.3]) m.add(pipe([x, 0.2, 3.1], [x, 2.4, 3.1], 0.02, 4), 'metal_dark');
  return m;
}

// ───────────────────────── timber / village / camp ─────────────────────────
/** Boardwalk span: 2.2 wide (x), 4 long (z -2..2), deck top at y 0, posts down to y -4.6. */
export function boardwalk() {
  const m = new Model('boardwalk'); const r = rng(13);
  for (let i = 0; i < 18; i++) { const z = -2 + (i + 0.5) * (4 / 18); m.add(box(2.2 + (r() - 0.5) * 0.12, 0.06, 4 / 18 - 0.025), r() > 0.85 ? 'planks_brown' : 'planks_grey', T([(r() - 0.5) * 0.06, -0.03, z], [0, (r() - 0.5) * 0.02, 0]), { uvRot: true }); }
  for (const x of [-0.9, 0.9]) m.add(box(0.12, 0.22, 4), 'wood', T([x, -0.17, 0]));
  for (const [x, z] of [[-1.0, -1.85], [1.0, -1.85], [-1.0, 1.85], [1.0, 1.85]]) m.add(cyl(0.11, 5.0, 7), 'driftwood', T([x, -2.1 + (r() - 0.5) * 0.2, z], [(r() - 0.5) * 0.04, 0, (r() - 0.5) * 0.04]));
  m.add(beam([-1.0, -0.4, -1.85], [1.0, -1.6, -1.85], 0.07), 'wood');
  return m;
}
/** Two-pole tarp lean-to with a bedroll: 3.2 (x) x 2.6 (z), ridge 1.9 high. */
export function tarpCamp() {
  const m = new Model('tarp_camp'); const r = rng(17);
  for (const x of [-1.5, 1.5]) m.add(cyl(0.05, 2.0, 6), 'driftwood', T([x, 1.0, 0], [0, 0, (r() - 0.5) * 0.1]));
  m.add(pipe([-1.7, 1.9, 0], [1.7, 1.9, 0], 0.02, 4), 'rope');
  const sag = (u) => Math.sin(u * Math.PI) * 0.12;
  const tris = [];
  const N = 8; const P = (u, v, s) => [lerp(-1.6, 1.6, u), 1.9 - v * 1.6 - sag(u) * v, s * v * 1.4];
  for (const s of [-1, 1]) for (let i = 0; i < N; i++) for (let j = 0; j < 3; j++) {
    const a = P(i / N, j / 3, s), b = P((i + 1) / N, j / 3, s), c = P((i + 1) / N, (j + 1) / 3, s), d = P(i / N, (j + 1) / 3, s);
    if (s > 0) quad(tris, a, b, c, d); else quad(tris, a, d, c, b);
  }
  m.add(triGeo(tris), 'canvas');
  for (const [x, z] of [[-1.7, -1.5], [1.7, -1.5], [-1.7, 1.5], [1.7, 1.5]]) m.add(cyl(0.03, 0.4, 4), 'wood', T([x, 0.15, z], [0.3, 0, 0]));
  m.add(cyl(0.25, 1.6, 10), 'burlap', T([0.4, 0.22, 0.2], [0, 0, Math.PI / 2])); // bedroll
  m.add(box(0.6, 0.5, 0.45), 'planks_brown', T([-0.9, 0.25, 0.3], [0, 0.4, 0]));
  return m;
}
/** Stone-ringed campfire with logs and embers (r 0.7). */
export function campfire() {
  const m = new Model('campfire'); const r = rng(19);
  for (let i = 0; i < 9; i++) { const a = (i / 9) * Math.PI * 2; m.add(sphere(0.16 + r() * 0.06, 7, 5), 'stone', T([Math.cos(a) * 0.62, 0.08, Math.sin(a) * 0.62], [r(), r(), r()], [1.3, 0.8, 1])); }
  for (let i = 0; i < 4; i++) { const a = i * 1.57 + r() * 0.3; m.add(pipe([Math.cos(a) * 0.5, 0.05, Math.sin(a) * 0.5], [Math.cos(a) * 0.05, 0.45, Math.sin(a) * 0.05], 0.06, 6), 'driftwood'); }
  m.add(cyl(0.32, 0.08, 10), 'lamp_glow', T([0, 0.04, 0]));
  m.add(pipe([-1.0, 0.0, 0.9], [1.0, 0.0, 1.0], 0.16, 7), 'driftwood', T([0, 0.16, 0])); // sitting log
  return m;
}
/** Small ruined stone building 6 (x) x 5 (z), walls 3.2, door on +z (x -1.2..0), roof partly collapsed. */
export function stoneHouse() {
  const m = new Model('stone_house'); const W = 6, D = 5, H = 3.2, t = 0.5;
  m.add(box(W, H, t), 'stone_old', T([0, H / 2, -D / 2 + t / 2]));
  m.add(box(t, H, D), 'stone_old', T([-W / 2 + t / 2, H / 2, 0])); m.add(box(t, H * 0.8, D), 'stone_old', T([W / 2 - t / 2, H * 0.4, 0]));
  m.add(box(W - 3.2, H, t), 'stone_old', T([1.6, H / 2, D / 2 - t / 2])); m.add(box(1.2, H, t), 'stone_old', T([-2.4, H / 2, D / 2 - t / 2]));
  m.add(box(1.2, 0.9, t), 'stone_old', T([-1.2, H - 0.45, D / 2 - t / 2])); // lintel over door (-1.8..-0.6)
  for (const [x, z] of [[1.4, D / 2 + 0.01], [-W / 2 - 0.01, 0.5]]) m.add(box(z > 2 ? 0.9 : 0.06, 0.8, z > 2 ? 0.06 : 0.9), 'glass_dark', T([x, 1.8, z]));
  const rise = 1.6; const half = D / 2 + 0.3; const L = Math.hypot(half, rise); const ang = Math.atan2(rise, half);
  m.add(box(W + 0.5, 0.06, L), 'corrugated_rust', T([0, H + rise / 2, -half / 2], [ang, 0, 0]));
  m.add(box(W * 0.55, 0.06, L), 'corrugated_rust', T([-W * 0.22, H + rise / 2 - 0.1, half / 2], [-ang, 0.04, 0.05]));
  for (const s of [-1, 1]) m.add(extrude([[-D / 2, 0], [D / 2, 0], [0, rise]], 0.4), 'stone_old', T([s * (W / 2 - 0.2), H, 0], [0, Math.PI / 2, 0]));
  m.add(box(W - 1, 0.1, D - 1), 'planks_dark', T([0, 0.05, 0]));
  return m;
}
/** Mine adit portal: frame 3.6 wide x 3.4 tall at z 0, lining into -z for 5 m, black void at the back. */
export function aditFrame() {
  const m = new Model('adit_frame');
  for (let k = 0; k < 5; k++) {
    const z = -k * 1.2;
    for (const x of [-1.6, 1.6]) m.add(box(0.28, 3.2, 0.28), k === 0 ? 'wood' : 'driftwood', T([x, 1.6, z], [0, 0, x * -0.025]));
    m.add(box(3.7, 0.32, 0.32), 'wood', T([0, 3.35, z]));
  }
  for (let i = 0; i < 9; i++) m.add(box(0.35, 0.08, 5.2), 'planks_dark', T([-1.6 + i * 0.4, 3.55, -2.3]));
  for (const x of [-1.75, 1.75]) for (let i = 0; i < 6; i++) m.add(box(0.06, 0.4, 5.2), 'planks_dark', T([x, 0.3 + i * 0.5, -2.3]));
  m.add(box(3.6, 3.6, 0.1), 'cave_dark', T([0, 1.8, -5.0]));
  m.add(beam([-1.6, 0.4, 0.4], [-0.3, 3.2, 0.2], 0.16), 'wood'); // fallen brace
  m.add(box(1.4, 0.7, 0.05), 'planks_grey', T([1.2, 2.6, 0.2], [0, 0, 0.1])); // DANGER board
  return m;
}
/** Narrow gauge track, 6 m (z -3..3). */
export function mineRails() {
  const m = new Model('mine_rails');
  for (let i = 0; i < 10; i++) m.add(box(1.4, 0.1, 0.2), 'driftwood', T([0, 0.05, -2.7 + i * 0.6]));
  for (const x of [-0.45, 0.45]) { m.add(box(0.07, 0.1, 6), 'metal_dark', T([x, 0.15, 0])); }
  return m;
}
export function mineCart() {
  const m = new Model('mine_cart');
  m.add(box(1.0, 0.75, 1.5), 'sheet_rust', T([0, 0.75, 0]));
  m.add(box(0.9, 0.1, 1.4), 'rust_heavy', T([0, 1.02, 0])); // ore
  for (const x of [-0.45, 0.45]) for (const z of [-0.5, 0.5]) m.add(cylX(0.2, 0.08, 10), 'metal_dark', T([x, 0.22, z]));
  return m;
}
/** Sinkhole hoist: A-frame of logs leaning over the pit (+z), crossbeam at y 6.5, rope down 26 m, plank platform. */
export function hoist() {
  const m = new Model('hoist');
  for (const x of [-2.4, 2.4]) { m.add(pipe([x, 0, -1.2], [x * 0.4, 6.8, 1.6], 0.16, 7), 'driftwood'); m.add(pipe([x, 0, 2.2], [x * 0.4, 6.8, 1.6], 0.14, 7), 'driftwood'); }
  m.add(pipe([-1.3, 6.6, 1.6], [1.3, 6.6, 1.6], 0.14, 7), 'driftwood');
  m.add(torus(0.35, 0.06, 6, 14), 'metal_dark', T([0, 6.2, 1.6], [0, Math.PI / 2, 0]));
  m.add(pipe([0, 6.0, 1.6], [0, -24, 1.7], 0.03, 4), 'rope');
  m.add(pipe([0, 6.4, 1.6], [0, 1.0, -1.8], 0.025, 4), 'rope');
  m.add(cylX(0.22, 1.8, 10), 'driftwood', T([0, 0.9, -1.8])); for (const x of [-1, 1]) m.add(box(0.12, 1.0, 0.12), 'wood', T([x, 0.5, -1.8]));
  for (let i = 0; i < 7; i++) m.add(box(3.4, 0.08, 0.32), 'planks_grey', T([0, 0.05, -0.6 + i * 0.4]));
  m.add(box(1.0, 0.6, 1.0), 'planks_brown', T([1.8, 0.3, -2.4])); // bucket box
  return m;
}
/** Stone flight: 2.4 wide, climbs 2.4 m toward -z over 3.6 m. Origin = bottom front edge. */
export function stoneSteps() {
  const m = new Model('stone_steps'); const r = rng(23);
  for (let i = 0; i < 8; i++) m.add(box(2.4 + (r() - 0.5) * 0.2, 0.3 * (i + 1), 0.48), 'stone_dark', T([(r() - 0.5) * 0.08, 0.15 * (i + 1), -0.225 - i * 0.45]));
  return m;
}
/** Timber shoring frame for the ravine crack: 2.6 wide, 4.2 tall, single set (x ±1.2). */
export function timberFrame() {
  const m = new Model('timber_frame');
  for (const x of [-1.2, 1.2]) m.add(box(0.24, 4.2, 0.24), 'driftwood', T([x, 2.1, 0]));
  m.add(box(2.9, 0.28, 0.28), 'wood', T([0, 4.0, 0]));
  m.add(beam([-1.2, 0.5, 0.05], [1.2, 3.7, 0.05], 0.12), 'wood');
  return m;
}
/** Log palisade: 4 m (x -2..2), 2.8 tall, sharpened tops. */
export function palisade() {
  const m = new Model('palisade'); const r = rng(29);
  for (let i = 0; i < 13; i++) { const x = -2 + (i + 0.5) * (4 / 13); const h = 2.4 + r() * 0.5; m.add(cyl(0.15, h, 7), 'driftwood', T([x, h / 2 - 0.3, (r() - 0.5) * 0.06])); m.add(cyl(0.0, 0.35, 7, 0.15), 'driftwood', T([x, h - 0.12, 0])); }
  for (const y of [0.6, 1.8]) m.add(box(4.1, 0.14, 0.1), 'wood', T([0, y, 0.2]));
  return m;
}
/**
 * One filled sandbag (vis7): a pillow whose top slumps into the course below and whose bottom takes the shape of the
 * bags it bears on (a ridge where two lower bags meet), a sewn side seam (a groove round the girth), a folded end and
 * a gathered, tied end with a short ear of loose cloth. Every bag has its own size, fill and slump (seeded).
 * `len` scales the length (half bags at the ends of a course), `slump` 0..1 flattens and spreads a top-course bag.
 */
function sandbag(r, len = 1, slump = 0) {
  const L = 0.29 * len * (0.9 + r() * 0.2), H = 0.095 * (0.82 + r() * 0.3) * (1 - slump * 0.3), W = 0.19 * (0.88 + r() * 0.2) * (1 + slump * 0.12);
  const g = new THREE.SphereGeometry(1, 16, 10); const p = g.getAttribute('position');
  const lump = [r() * 6, r() * 6, r() * 6]; const tie = r() < 0.5 ? 1 : -1; const tilt = (r() - 0.5) * 0.5;
  const ridge = (r() - 0.5) * 0.6; // where the two bags below meet (bag-local x)
  for (let k = 0; k < p.count; k++) {
    let x = p.getX(k), y = p.getY(k), z = p.getZ(k);
    const sq = (v, e) => Math.sign(v) * Math.pow(Math.abs(v), e);
    x = sq(x, 0.38); z = sq(z, 0.42);
    y = sq(Math.max(-0.72, Math.min(0.86, y)), 0.7);
    const ex = Math.abs(x);
    // folded end square, tied end gathered hard into a neck
    const tied = x * tie > 0; const pinch = 1 - (tied ? 0.45 : 0.1) * Math.pow(ex, tied ? 4 : 6);
    y *= pinch; z *= pinch;
    // slumped top: the fill settles toward the middle and the far side, the top goes flat and wide
    y -= (0.26 + slump * 0.35) * (1 - x * x) * Math.max(0, y);
    z *= 1 + slump * 0.18 * Math.max(0, -y + 0.3);
    // bearing: the underside presses down into the gap between the two bags below (ridge)
    if (y < 0) y += 0.16 * Math.exp(-Math.pow((x - ridge) / 0.22, 2)) * -y;
    // sewn side seam: a shallow groove round the girth at mid height
    const seam = Math.exp(-Math.pow(y / 0.07, 2)) * Math.max(0, Math.abs(z) - 0.6);
    z *= 1 - seam * 0.1; x *= 1 - seam * 0.015;
    const n = Math.sin(x * 3.1 + lump[0]) * Math.sin(z * 2.7 + lump[1]) * Math.sin(y * 2.3 + lump[2]) + 0.4 * Math.sin(x * 9 + z * 7 + lump[2]) * Math.sin(z * 8 - y * 5);
    const f = 1 + n * 0.05;
    p.setXYZ(k, x * L * f, y * H * f + tilt * x * H * 0.45, z * W * f);
  }
  g.computeVertexNormals();
  // the tied ear: a flattened, splayed tuft of loose cloth beyond the neck
  const ear = new THREE.ConeGeometry(0.055, 0.09, 7, 1, true); ear.rotateZ(tie > 0 ? Math.PI / 2 : -Math.PI / 2);
  ear.scale(1, 0.55, 1.25); ear.translate(tie * (L + 0.03), 0.004 + tilt * tie * H * 0.4, 0);
  return [g, ear];
}

/**
 * Sandbag wall (vis7): 3 m (x), four courses (~0.9 tall), 0.7 deep. Running bond with half bags at the course ends,
 * a header course (bags turned across the wall) tying the two skins together, every bag a different size, yaw and
 * seat; the top course slumps (flatter, spread, a couple rolled toward the face), one bag is missing and one has
 * fallen at the foot. Three cloth tones (fresh, sun-bleached, wet/old) so the wall isn't one loaf colour.
 */
export function sandbagWall() {
  const m = new Model('sandbag_wall'); const r = rng(31);
  const tone = () => { const t = r(); return t < 0.45 ? 'sandbag' : t < 0.75 ? 'sandbag_bleached' : 'sandbag_old'; };
  const put = (x, y, z, yaw, len, slump, roll = 0, pitch = 0) => {
    const [g, ear] = sandbag(r, len, slump); const mt = tone();
    const M = T([x, y, z], [pitch + (r() - 0.5) * 0.08, yaw, roll + (r() - 0.5) * 0.1], 1);
    m.add(g, mt, M); m.add(ear, mt, M);
  };
  let y = 0;
  for (let row = 0; row < 4; row++) {
    const top = row === 3, header = row === 1;
    const rowH = (top ? 0.17 : 0.2) + r() * 0.03;
    const yc = y + 0.1 + (r() - 0.5) * 0.015;
    if (header) {
      // bags across the wall: 0.6 long spans both skins
      for (let x = -1.3 + r() * 0.06; x < 1.35; x += 0.4 + r() * 0.05) put(x, yc, -row * 0.025 + (r() - 0.5) * 0.05, Math.PI / 2 + (r() - 0.5) * 0.18, 1.05, 0.05);
    } else {
      const zs = top ? [0.02] : [-0.17, 0.17];
      for (const zz of zs) {
        const off = (row % 2 ? 0.3 : 0) + (zz > 0 ? 0.12 : 0);
        let x = -1.5 + off * 0.5;
        let first = true;
        while (x < 1.45) {
          const half = first && off > 0.05;
          let len = half ? 0.55 : 0.95 + r() * 0.15; if (x + 0.6 * len > 1.52) len = Math.max(0.45, (1.52 - x) / 0.6); // half bag closes the course
          const bl = 0.6 * len;
          const cx = x + bl / 2; x += bl + 0.01 + r() * 0.03; first = false;
          if (cx > 1.42) break;
          if (top && r() < 0.14) continue; // a gap in the top course
          const roll = top && r() < 0.3 ? (r() < 0.5 ? 0.22 : -0.18) : 0; // slumped toward the face / back
          put(cx + (r() - 0.5) * 0.04, yc + (top ? -0.01 : 0), zz + (r() - 0.5) * 0.07 - row * 0.025, (r() - 0.5) * 0.24 + (r() < 0.1 ? 0.35 : 0), len, top ? 0.6 + r() * 0.3 : 0.1 * r(), roll);
        }
      }
    }
    y += rowH;
  }
  // a bag that came off the top and lies at the foot, half on its side
  put(0.65, 0.09, 0.44, 0.35, 0.95, 0.3, 0.3, 0.05);
  return m;
}
/**
 * Beach driftwood pile (searchable, "a few planks' worth"): 4-6 sea-bleached, barkless logs and branches, tapered,
 * with snapped ends and a forked limb, tumbled across each other as the tide left them. ~2.4 x 1.6 m, 0.5 tall.
 */
export function driftwoodPile() {
  const m = new Model('driftwood_pile'); const r = rng(53);
  const log = (len, rad, x, y, z, yaw, pitch, roll) => {
    const g = new THREE.CylinderGeometry(rad * (0.55 + r() * 0.2), rad, len, 9, 6);
    const p = g.getAttribute('position');
    for (let k = 0; k < p.count; k++) { // gnarl: wavy radius along the log, flattened where it lies
      const y0 = p.getY(k) / len; const w = 1 + Math.sin(y0 * 9 + r() * 0.3) * 0.08 + Math.sin(y0 * 23) * 0.04;
      p.setX(k, p.getX(k) * w); p.setZ(k, p.getZ(k) * w * 0.92);
    }
    g.computeVertexNormals();
    m.add(g, 'driftwood', T([x, y, z], [pitch, yaw, Math.PI / 2 + roll]));
  };
  log(2.3, 0.13, 0, 0.12, 0, 0.1, 0, 0.02);
  log(1.8, 0.1, 0.1, 0.13, 0.42, -0.35, 0.05, -0.04);
  log(1.5, 0.09, -0.2, 0.3, 0.15, 0.6, 0.12, 0.08);
  log(1.2, 0.07, 0.35, 0.1, -0.45, 1.3, 0, 0.03);
  log(0.9, 0.06, -0.55, 0.08, -0.35, -1.0, 0, -0.02);
  log(1.1, 0.05, 0.6, 0.26, 0.2, 2.2, 0.25, 0.1); // a forked limb leaning on the pile
  log(0.6, 0.035, 0.95, 0.36, 0.05, 2.9, 0.4, 0.2);
  return m;
}
/** Small wooden rowboat / dinghy, 3.6 long, for mooring dressing. */
export function dinghy() {
  const m = new Model('dinghy');
  const hb = (z) => 0.75 * Math.pow(Math.max(0, Math.cos((z / 1.85) * Math.PI / 2)), 0.5) + 0.02;
  shipShell(m, { z0: -1.8, z1: 1.8, N: 12, hb: (z) => (z < 0 ? Math.max(0.55, hb(z)) : hb(z)), gun: (z) => 0.62 + Math.max(0, z) * 0.06, keel: () => 0, R: 0.3, matAt: (y) => (y < 0.25 ? 'planks_teal' : 'planks_grey') });
  for (const z of [-0.6, 0.5]) m.add(box(1.3, 0.05, 0.25), 'planks_brown', T([0, 0.42, z]));
  m.add(box(1.1, 0.58, 0.06), 'planks_grey', T([0, 0.35, -1.78]));
  for (const s of [-1, 1]) m.add(pipe([s * 0.5, 0.5, -0.1], [s * 1.6, 0.05, 1.1], 0.025, 4), 'wood');
  return m;
}
/** Waterfall basin rim stones + spray rocks are terrain; this is the cave doorway behind the fall: 4.5 x 5 opening. */
export function caveMouth() {
  const m = new Model('cave_mouth');
  m.add(box(4.6, 5.2, 0.2), 'cave_dark', T([0, 2.6, -3.0]));
  for (const x of [-2.4, 2.4]) m.add(box(0.6, 5.4, 6), 'cave_dark', T([x, 2.7, -0.2]));
  m.add(box(5.4, 0.6, 6), 'cave_dark', T([0, 5.5, -0.2]));
  return m;
}
