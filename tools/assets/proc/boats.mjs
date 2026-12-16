// Procedural boats (GDD §5, no cannons). Origin = design waterline at hull center, bow toward +Z.
// Markers: seat_driver, seat_1.., engine (prop/oar wash), hold, plus `deck` (standing surface height).
import * as THREE from 'three';
import { Model, box, cyl, cylZ, cylX, torus, tube, pipe, beam, T, deg, rng, extrude, sphere } from './lib.mjs';

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Hull surface from stations. Returns { top, bottom, stations } geometries split at the waterline (y < splitY = bottom paint).
 * L length, B beam, D depth keel->gunwale (midship), Tk draft (keel below waterline), sheer: extra bow height,
 * transom: stern half-beam ratio, vee: 0 flat .. 1 deep V, flare: topside outward flare.
 */
export function hull({ L, B, D, Tk, sheer = 0.3, transom = 0.75, vee = 0.4, flare = 0.08, bowRise = 0.35, maxAt = 0.45, splitY = 0.04, N = 28 }) {
  const P = 7; // points per half section
  const secs = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N; const z = -L / 2 + t * L;
    let hb = t < maxAt ? THREE.MathUtils.lerp(transom, 1, Math.sin((t / maxAt) * Math.PI / 2)) : Math.pow(Math.cos(((t - maxAt) / (1 - maxAt)) * Math.PI / 2), 0.75);
    hb *= B / 2; if (i === N) hb = 0.0001;
    const keel = -Tk + (Tk + bowRise * D) * Math.pow(smooth(0.6, 1, t), 1.6) + (t < 0.05 ? (0.05 - t) * Tk * 2 : 0);
    const gun = D - Tk + sheer * Math.pow(smooth(0.45, 1, t), 2) + (t < 0.1 ? 0.02 : 0);
    const pts = [];
    for (let k = 0; k < P; k++) {
      const s = k / (P - 1); // 0 keel -> 1 gunwale
      // bottom V to chine (s<0.35) then topside
      const chineS = 0.35;
      let x, y;
      const vb = keel + (gun - keel) * 0.18 * (0.3 + vee); // chine height
      if (s <= chineS) { const u = s / chineS; x = hb * 0.86 * Math.pow(u, 0.9); y = keel + (vb - keel) * (vee * u + (1 - vee) * u * u); }
      else { const u = (s - chineS) / (1 - chineS); x = hb * (0.86 + 0.14 * Math.sin(u * Math.PI / 2)) + flare * hb * u * u; y = vb + (gun - vb) * u; }
      pts.push([x, y, z]);
    }
    secs.push(pts);
  }
  // full ring per station: left side (mirrored) keel..gunwale reversed + right side keel..gunwale
  const pos = []; const idx = [];
  const ring = (s) => [...s.slice().reverse().map(([x, y, z]) => [-x, y, z]), ...s.slice(1)];
  const R = 2 * P - 1;
  for (const s of secs) for (const p of ring(s)) pos.push(...p);
  for (let i = 0; i < N; i++) for (let k = 0; k < R - 1; k++) {
    const a = i * R + k, b = a + 1, c = a + R, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  // transom (stern) cap: fan from centroid
  const base = pos.length / 3; const s0 = ring(secs[0]);
  const cy = s0.reduce((a, p) => a + p[1], 0) / s0.length; pos.push(0, cy, secs[0][0][2]);
  for (let k = 0; k < R - 1; k++) idx.push(base, k + 1, k);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  g.computeVertexNormals();
  // split by triangle centroid height
  const ng = g.toNonIndexed(); const P3 = ng.getAttribute('position'); const N3 = ng.getAttribute('normal');
  const top = { p: [], n: [] }, bot = { p: [], n: [] };
  for (let i = 0; i < P3.count; i += 3) {
    const yc = (P3.getY(i) + P3.getY(i + 1) + P3.getY(i + 2)) / 3; const dst = yc < splitY ? bot : top;
    for (let k = 0; k < 3; k++) { dst.p.push(P3.getX(i + k), P3.getY(i + k), P3.getZ(i + k)); dst.n.push(N3.getX(i + k), N3.getY(i + k), N3.getZ(i + k)); }
  }
  const mk = (o) => { const q = new THREE.BufferGeometry(); q.setAttribute('position', new THREE.Float32BufferAttribute(o.p, 3)); q.setAttribute('normal', new THREE.Float32BufferAttribute(o.n, 3)); return q; };
  const gunwale = secs.map((s) => s[P - 1]);
  const halfBeamAt = (z) => { const t = (z + L / 2) / L; const i = Math.min(N, Math.max(0, Math.round(t * N))); return secs[i][P - 1][0]; };
  const gunAt = (z) => { const t = (z + L / 2) / L; const i = Math.min(N, Math.max(0, Math.round(t * N))); return secs[i][P - 1][1]; };
  const keelAt = (z) => { const t = (z + L / 2) / L; const i = Math.min(N, Math.max(0, Math.round(t * N))); return secs[i][0][1]; };
  return { top: mk(top), bottom: mk(bot), gunwale, halfBeamAt, gunAt, keelAt, secs };
}

/** Gunwale rail tubes both sides + stem post. */
function rails(m, h, mat = 'wood', r = 0.035) {
  for (const sx of [-1, 1]) m.add(tube(h.gunwale.map(([x, y, z]) => [sx * (x + r * 0.4), y + r * 0.5, z]), r, 48, 6), mat);
  const bow = h.gunwale[h.gunwale.length - 1];
  m.add(pipe([0, h.keelAt(bow[2] - 0.01), bow[2] - 0.02], [0, bow[1] + 0.1, bow[2] + 0.02], r * 1.3, 8), mat);
  // transom cap
  const st = h.gunwale[0]; m.add(box(st[0] * 2 + 0.06, r * 2, r * 2.2), mat, T([0, st[1] + r * 0.5, st[2]]));
}
/** Flat deck/floor clipped to the hull plan at height y between z0..z1 (as planks across the boat). */
function deck(m, h, y, z0, z1, mat = 'planks_grey', inset = 0.06, plank = 0.14) {
  const n = Math.max(1, Math.round((z1 - z0) / plank));
  for (let i = 0; i < n; i++) {
    const z = z0 + (i + 0.5) * (z1 - z0) / n;
    const w = Math.max(0.05, 2 * widthAtHeight(h, z, y) - inset * 2);
    m.add(box(w, 0.035, (z1 - z0) / n - 0.008), mat, T([0, y - 0.0175, z]), { uvRot: true });
  }
}
/** Hull half width at station z and height y (interpolated along the section polyline). */
function widthAtHeight(h, z, y) {
  const t = (z - h.secs[0][0][2]) / (h.secs[h.secs.length - 1][0][2] - h.secs[0][0][2]);
  const s = h.secs[Math.min(h.secs.length - 1, Math.max(0, Math.round(t * (h.secs.length - 1))))];
  for (let k = 1; k < s.length; k++) if (s[k][1] >= y) { const a = s[k - 1], b = s[k]; const u = (y - a[1]) / Math.max(1e-6, b[1] - a[1]); return a[0] + (b[0] - a[0]) * u; }
  return s[s.length - 1][0];
}
function tyreFender(m, p, rotY = 0, R = 0.22) { m.add(torus(R, R * 0.45, 8, 16), 'rubber', T(p, [0, rotY + Math.PI / 2, 0])); m.add(pipe([p[0], p[1] + R, p[2]], [p[0] * 0.98, p[1] + R + 0.35, p[2]], 0.012, 5), 'rope'); }
function plates(m, h, list, mat = 'sheet_rust') { for (const [z, y, w, hh, side] of list) { const x = widthAtHeight(h, z, y); const ang = Math.atan2(0.1, 1) * side; m.add(box(0.012, hh, w), mat, T([side * (x + 0.006), y, z], [0, 0, ang])); for (const [dz, dy] of [[-w / 2 + 0.04, hh / 2 - 0.04], [w / 2 - 0.04, hh / 2 - 0.04], [-w / 2 + 0.04, -hh / 2 + 0.04], [w / 2 - 0.04, -hh / 2 + 0.04]]) m.add(sphere(0.012, 6, 4), 'gunmetal', T([side * (x + 0.014), y + dy, z + dz])); } }

function outboard(m, p, scale = 1, cowl = 'red_oxide') {
  const [x, y, z] = p; const s = scale;
  m.add(box(0.34 * s, 0.36 * s, 0.46 * s), cowl, T([x, y + 0.3 * s, z - 0.12 * s]));
  m.add(box(0.36 * s, 0.06 * s, 0.48 * s), 'gunmetal', T([x, y + 0.1 * s, z - 0.12 * s]));
  m.add(cyl(0.17 * s, 0.34 * s, 14), cowl, T([x, y + 0.48 * s, z - 0.12 * s], [0, 0, Math.PI / 2]));
  m.add(box(0.1 * s, 0.9 * s, 0.14 * s), 'gunmetal', T([x, y - 0.38 * s, z - 0.16 * s])); // leg
  m.add(cylZ(0.07 * s, 0.26 * s, 10), 'gunmetal', T([x, y - 0.8 * s, z - 0.2 * s])); // lower unit torpedo
  for (let i = 0; i < 3; i++) m.add(box(0.03 * s, 0.22 * s, 0.05 * s), 'brass', T([x, y - 0.8 * s, z - 0.36 * s], [0, 0, (i / 3) * Math.PI * 2]).multiply(T([0, 0.1 * s, 0])));
  m.add(box(0.05 * s, 0.05 * s, 0.1 * s), 'gunmetal', T([x, y + 0.05 * s, z + 0.05 * s])); // clamp bracket
  return [x, y - 0.8 * s, z - 0.36 * s];
}

function seatMarkers(m, driver, passengers) {
  m.marker('seat_driver', driver.pos);
  passengers.forEach((p, i) => m.marker(`seat_${i + 1}`, p.pos));
}

export function raft() {
  const m = new Model('boat_raft'); const r = rng(7);
  const L = 3.4, n = 9, W = 2.1;
  for (let i = 0; i < n; i++) {
    const x = -W / 2 + (i + 0.5) * (W / n); const rad = 0.105 + r() * 0.025; const len = L - 0.3 + r() * 0.35;
    m.add(cylZ(rad, len, 10, rad * 0.92), 'driftwood', T([x, 0.03, (r() - 0.5) * 0.25], [0, (r() - 0.5) * 0.03, r() * 3]));
  }
  for (const z of [-1.2, 0.05, 1.2]) {
    m.add(cylX(0.075, W + 0.25, 8), 'driftwood', T([0, 0.2, z], [r() * 0.05, 0, 0]));
    for (const x of [-W / 2 + 0.1, -0.3, 0.35, W / 2 - 0.1]) m.add(torus(0.12, 0.016, 5, 10), 'rope', T([x, 0.12, z], [0, Math.PI / 2, 0], [1, 1.25, 1]));
  }
  // plank deck patch in the middle
  for (let i = 0; i < 6; i++) m.add(box(1.25 + r() * 0.25, 0.03, 0.17), 'planks_grey', T([-0.1 + (r() - 0.5) * 0.1, 0.29, -0.65 + i * 0.19], [0, (r() - 0.5) * 0.06, 0]), { uvRot: false });
  // mast + patched sail
  m.add(cyl(0.05, 3.0, 8, 0.06), 'driftwood', T([0, 1.75, 0.55]));
  m.add(cylX(0.035, 1.6, 8), 'driftwood', T([0, 3.05, 0.62]));
  m.add(cylX(0.035, 1.5, 8), 'driftwood', T([0, 0.95, 0.62]));
  const sail = new THREE.PlaneGeometry(1.5, 2.0, 6, 6); const sp = sail.getAttribute('position');
  for (let i = 0; i < sp.count; i++) { const x = sp.getX(i), y = sp.getY(i); sp.setZ(i, 0.18 * Math.cos((x / 1.5) * Math.PI) * Math.sin(((y + 1) / 2) * Math.PI)); }
  sail.computeVertexNormals();
  m.add(sail, 'canvas', T([0, 2.0, 0.66]));
  m.add(box(0.5, 0.45, 0.01), 'burlap', T([0.3, 1.6, 0.78], [0, 0, 0.1])); // patch
  for (const x of [-0.75, 0.75]) m.add(tube([[x, 3.05, 0.62], [x * 0.9, 1.8, 1.4], [x * 0.85, 0.3, 1.55]], 0.008, 10, 4), 'rope'); // stays
  m.add(tube([[0, 3.05, 0.58], [0, 1.6, -0.6], [0, 0.32, -1.45]], 0.008, 10, 4), 'rope');
  // stern steering oar on forked post
  m.add(cyl(0.04, 0.9, 6), 'driftwood', T([0.35, 0.6, -1.6]));
  m.add(pipe([0.35, 0.95, -1.6], [0.45, -0.3, -2.6], 0.035), 'driftwood');
  m.add(box(0.03, 0.42, 0.24), 'planks_grey', T([0.47, -0.4, -2.72], [deg(-50), 0, 0]));
  // lashed cargo: small crate + sack
  m.add(box(0.5, 0.38, 0.4), 'planks_brown', T([-0.55, 0.5, -1.15]));
  m.add(sphere(0.25, 10, 8), 'burlap', T([0.55, 0.45, -1.0], [0, 0, 0], [1, 0.8, 1.1]));
  const deckY = 0.3;
  const driver = { pos: [0.25, deckY, -1.35], pose: 'stand' };
  seatMarkers(m, driver, []);
  m.marker('engine', [0.47, -0.1, -2.75]).marker('hold', [-0.55, 0.7, -1.15]).marker('deck', [0, deckY, 0]);
  return { m, boat: { length: 3.4, beam: W + 0.25, deckHeight: deckY, waterline: 0, draft: 0.14, driver, passengers: [], engine: [0.47, -0.1, -2.75], hold: [-0.55, 0.7, -1.15] } };
}

export function skiff() {
  const m = new Model('boat_skiff');
  const L = 4.7, B = 1.65, D = 0.78, Tk = 0.24;
  const h = hull({ L, B, D, Tk, sheer: 0.22, transom: 0.78, vee: 0.35, flare: 0.1, bowRise: 0.45 });
  m.add(h.top, 'planks_teal'); m.add(h.bottom, 'red_oxide');
  rails(m, h, 'wood', 0.03);
  const floorY = -0.06; deck(m, h, floorY, -L / 2 + 0.1, L / 2 - 0.9, 'planks_grey');
  // thwarts (benches)
  for (const z of [-1.55, 0.35, 1.3]) { const w = 2 * widthAtHeight(h, z, 0.3); m.add(box(w, 0.04, 0.26), 'planks_brown', T([0, 0.3, z]), { uvRot: true }); m.add(box(0.06, 0.36, 0.06), 'wood', T([0, 0.12, z])); }
  // patches (bolted plates) + tyre fenders
  plates(m, h, [[0.6, 0.25, 0.5, 0.28, 1], [-1.2, 0.15, 0.4, 0.22, -1], [1.4, 0.3, 0.35, 0.2, -1]]);
  tyreFender(m, [h.halfBeamAt(-0.4) + 0.1, 0.2, -0.4]); tyreFender(m, [-h.halfBeamAt(0.9) - 0.1, 0.25, 0.9]);
  // outboard on transom
  const tz = -L / 2; const ty = h.gunAt(tz);
  const prop = outboard(m, [0, ty - 0.05, tz - 0.06], 0.9);
  m.add(pipe([0, ty + 0.28, tz - 0.05], [0.12, ty + 0.2, tz + 0.55], 0.018), 'gunmetal'); // tiller
  m.add(cyl(0.025, 0.1, 8), 'rubber', T([0.12, ty + 0.2, tz + 0.58], [deg(80), 0, 0]));
  // fuel can + coiled rope
  m.add(box(0.22, 0.3, 0.34), 'red_oxide', T([-0.45, floorY + 0.15, -1.95]));
  m.add(torus(0.16, 0.035, 6, 14), 'rope', T([0.4, floorY + 0.04, 1.8], [Math.PI / 2, 0, 0]));
  const driver = { pos: [0, 0.33, -1.55], pose: 'sit' };
  const passengers = [{ pos: [0, 0.33, 0.35], pose: 'sit' }];
  seatMarkers(m, driver, passengers);
  m.marker('engine', prop).marker('hold', [0, floorY + 0.1, 1.3]).marker('deck', [0, floorY, 0]);
  return { m, boat: { length: L, beam: B, deckHeight: floorY, waterline: 0, draft: Tk + 0.6, driver, passengers, engine: prop, hold: [0, floorY + 0.1, 1.3] } };
}

export function trawler() {
  const m = new Model('boat_trawler');
  const L = 9.6, B = 3.3, D = 2.0, Tk = 0.85;
  const h = hull({ L, B, D, Tk, sheer: 0.45, transom: 0.82, vee: 0.25, flare: 0.08, bowRise: 0.3, maxAt: 0.5, splitY: 0.08 });
  m.add(h.top, 'planks_white'); m.add(h.bottom, 'red_oxide');
  // teal sheer stripe = rail cap
  rails(m, h, 'planks_teal', 0.06);
  const deckY = 0.38; deck(m, h, deckY, -L / 2 + 0.08, L / 2 - 0.5, 'planks_grey', 0.05, 0.16);
  // wheelhouse forward of midship
  const cz = 1.2, cw = 2.1, cl = 2.3, ch = 2.0;
  const cabin = (w, hh, l, y, z, mat) => m.add(box(w, hh, l), mat, T([0, y, z]));
  cabin(cw, ch, cl, deckY + ch / 2, cz, 'planks_white');
  m.add(box(cw + 0.3, 0.08, cl + 0.4), 'corrugated_rust', T([0, deckY + ch + 0.04, cz]));
  for (const [x, z, w, rotY] of [[0, cz + cl / 2 + 0.005, 1.6, 0], [cw / 2 + 0.005, cz + 0.3, 1.1, Math.PI / 2], [-cw / 2 - 0.005, cz + 0.3, 1.1, Math.PI / 2]]) m.add(box(w, 0.6, 0.02), 'glass_dark', T([x, deckY + ch - 0.55, z], [0, rotY, 0]));
  m.add(box(0.75, 1.65, 0.03), 'planks_teal', T([0.5, deckY + 0.84, cz - cl / 2 - 0.01])); // door
  m.add(cyl(0.07, 1.4, 10), 'metal_dark', T([-0.7, deckY + ch + 0.6, cz - 0.7])); // exhaust stack
  m.add(cyl(0.09, 0.2, 10), 'rust_heavy', T([-0.7, deckY + ch + 1.3, cz - 0.7]));
  // mast + A-frame gantry aft with boom and hanging net
  m.add(cyl(0.08, 4.2, 10, 0.1), 'wood', T([0, deckY + 2.1, cz + cl / 2 + 0.6]));
  m.add(cylX(0.05, 1.4, 8), 'wood', T([0, deckY + 3.6, cz + cl / 2 + 0.6]));
  const az = -L / 2 + 0.7;
  for (const sx of [-1, 1]) m.add(pipe([sx * 1.3, deckY, az], [sx * 0.35, deckY + 3.4, az - 0.4], 0.07), 'red_oxide');
  m.add(cylX(0.08, 0.9, 10), 'red_oxide', T([0, deckY + 3.4, az - 0.4]));
  const net = tube([[0, deckY + 3.35, az - 0.45], [0.2, deckY + 2.4, az - 0.75], [-0.1, deckY + 1.5, az - 0.8], [0.1, deckY + 0.9, az - 0.7]], 0.22, 20, 8);
  m.add(net, 'net', null, { repMul: 1 });
  // winch drum + fish hold hatch + crates
  m.add(cyl(0.28, 1.0, 14), 'red_oxide', T([0, deckY + 0.45, -1.4], [0, 0, Math.PI / 2]));
  m.add(cyl(0.3, 0.8, 14), 'rope', T([0, deckY + 0.45, -1.4], [0, 0, Math.PI / 2]));
  for (const sx of [-1, 1]) m.add(box(0.12, 0.6, 0.5), 'metal_dark', T([sx * 0.56, deckY + 0.3, -1.4]));
  m.add(box(1.3, 0.12, 1.1), 'planks_teal', T([0, deckY + 0.06, -2.7]));
  m.add(box(0.6, 0.45, 0.5), 'planks_brown', T([1.0, deckY + 0.23, -3.3]));
  // tyre fenders
  for (const z of [-2.2, 0.2, 2.4]) for (const sx of [-1, 1]) tyreFender(m, [sx * (h.halfBeamAt(z) + 0.15), 0.55, z], 0, 0.26);
  plates(m, h, [[-1.0, 0.45, 0.7, 0.4, 1], [2.8, 0.6, 0.6, 0.35, -1]]);
  const prop = [0, -0.55, -L / 2 + 0.25];
  m.add(box(0.12, 0.9, 0.5), 'rust_heavy', T([0, -0.55, -L / 2 + 0.1])); // rudder
  const driver = { pos: [0, deckY, cz + 0.5], pose: 'drive' };
  const passengers = [{ pos: [0.9, deckY, -2.2], pose: 'stand' }, { pos: [-0.9, deckY, -2.9], pose: 'stand' }];
  seatMarkers(m, driver, passengers);
  m.marker('engine', prop).marker('hold', [0, deckY + 0.1, -2.7]).marker('deck', [0, deckY, 0]);
  return { m, boat: { length: L, beam: B, deckHeight: deckY, waterline: 0, draft: Tk + 0.1, driver, passengers, engine: prop, hold: [0, deckY + 0.1, -2.7] } };
}

export function runner() {
  const m = new Model('boat_runner');
  const L = 7.4, B = 2.3, D = 1.05, Tk = 0.38;
  const h = hull({ L, B, D, Tk, sheer: 0.12, transom: 0.9, vee: 0.95, flare: 0.04, bowRise: 0.55, maxAt: 0.35 });
  m.add(h.top, 'navy_paint'); m.add(h.bottom, 'metal_dark');
  rails(m, h, 'gunmetal', 0.025);
  const floorY = 0.12; deck(m, h, floorY, -L / 2 + 0.1, 0.9, 'planks_dark');
  // closed foredeck sloping to the bow
  const fz0 = 0.9, fz1 = L / 2 - 0.05;
  for (let i = 0; i < 10; i++) { const z = fz0 + (i + 0.5) * (fz1 - fz0) / 10; const y = h.gunAt(z) - 0.02; const w = Math.max(0.05, 2 * h.halfBeamAt(z)); m.add(box(w, 0.04, (fz1 - fz0) / 10 + 0.01), 'navy_paint', T([0, y, z])); }
  // console + windscreen + wheel
  m.add(box(0.7, 0.85, 0.55), 'navy_paint', T([0.35, floorY + 0.42, 0.45]));
  m.add(box(1.7, 0.4, 0.03), 'glass', T([0, h.gunAt(0.75) + 0.22, 0.78], [deg(-28), 0, 0]));
  m.add(box(1.72, 0.04, 0.05), 'gunmetal', T([0, h.gunAt(0.75) + 0.42, 0.68], [deg(-28), 0, 0]));
  m.add(torus(0.16, 0.018, 6, 18), 'rubber', T([0.35, floorY + 0.95, 0.12], [deg(-55), 0, 0]));
  // two bucket seats (leather) + rear bench
  for (const x of [0.35, -0.45]) { m.add(box(0.48, 0.12, 0.45), 'leather', T([x, floorY + 0.45, -0.35])); m.add(box(0.48, 0.55, 0.1), 'leather', T([x, floorY + 0.75, -0.6], [deg(-10), 0, 0])); m.add(cyl(0.05, 0.4, 8), 'gunmetal', T([x, floorY + 0.2, -0.35])); }
  m.add(box(1.6, 0.35, 0.5), 'leather', T([0, floorY + 0.18, -2.6]));
  // off-white hull stripe + numbers plate
  for (const sx of [-1, 1]) m.add(tube(h.gunwale.slice(2, -3).map(([x, y, z]) => [sx * (x + 0.012), y - 0.16, z]), 0.03, 40, 4), 'planks_white');
  // twin outboards
  const tz = -L / 2; const ty = h.gunAt(tz);
  const p1 = outboard(m, [0.45, ty - 0.05, tz - 0.06], 1.1, 'gunmetal');
  outboard(m, [-0.45, ty - 0.05, tz - 0.06], 1.1, 'gunmetal');
  const driver = { pos: [0.35, floorY + 0.5, -0.35], pose: 'drive' };
  const passengers = [{ pos: [-0.45, floorY + 0.5, -0.35], pose: 'sit' }];
  seatMarkers(m, driver, passengers);
  const eng = [0, p1[1], p1[2]];
  m.marker('engine', eng).marker('hold', [0, floorY + 0.4, -2.6]).marker('deck', [0, floorY, 0]);
  return { m, boat: { length: L, beam: B, deckHeight: floorY, waterline: 0, draft: Tk + 0.9, driver, passengers, engine: eng, hold: [0, floorY + 0.4, -2.6] } };
}

export function tug() {
  const m = new Model('boat_tug');
  const L = 11.5, B = 4.4, D = 2.5, Tk = 1.25;
  const h = hull({ L, B, D, Tk, sheer: 0.55, transom: 0.86, vee: 0.2, flare: 0.1, bowRise: 0.25, maxAt: 0.5, splitY: 0.1 });
  m.add(h.top, 'red_oxide'); m.add(h.bottom, 'rust_heavy');
  rails(m, h, 'metal_dark', 0.07);
  const deckY = 0.55; deck(m, h, deckY, -L / 2 + 0.1, L / 2 - 0.5, 'plate', 0.06, 0.5);
  // bulwark plating up to rail
  for (const sx of [-1, 1]) for (let i = 1; i < h.gunwale.length - 3; i++) {
    const [x0, y0, z0] = h.gunwale[i]; const [x1, y1, z1] = h.gunwale[i + 1];
    const len = Math.hypot(z1 - z0, x1 - x0); const ang = Math.atan2(x1 - x0, z1 - z0) * sx;
    m.add(box(0.04, y0 - deckY, len + 0.02), 'sheet_rust', T([sx * (x0 + x1) / 2 * 0.985, (deckY + y0) / 2, (z0 + z1) / 2], [0, ang, 0]));
  }
  // armored wheelhouse (2 tiers) with slit windows and welded plates
  const wz = 1.4;
  m.add(box(3.0, 1.9, 3.4), 'sheet_rust', T([0, deckY + 0.95, wz]));
  m.add(box(2.5, 1.5, 2.3), 'planks_white', T([0, deckY + 1.9 + 0.75, wz + 0.3]));
  m.add(box(2.8, 0.1, 2.6), 'metal_dark', T([0, deckY + 3.45, wz + 0.3]));
  for (const [x, z, w, ry] of [[0, wz + 0.3 + 1.155, 2.1, 0], [1.255, wz + 0.3, 1.8, Math.PI / 2], [-1.255, wz + 0.3, 1.8, Math.PI / 2], [0, wz + 0.3 - 1.155, 1.6, 0]]) m.add(box(w, 0.22, 0.02), 'glass_dark', T([x, deckY + 2.95, z], [0, ry, 0]));
  for (const [x, y, z, w, hh] of [[1.51, deckY + 0.8, wz + 0.6, 1.2, 0.9], [-1.51, deckY + 1.1, wz - 0.7, 1.0, 1.0], [0, deckY + 1.3, wz + 1.71, 1.4, 0.8]]) m.add(box(x === 0 ? w : 0.03, hh, x === 0 ? 0.03 : w), 'red_oxide', T([x, y, z]));
  m.add(box(0.8, 1.7, 0.04), 'metal_dark', T([0.7, deckY + 0.86, wz - 1.71])); // door
  // funnel
  m.add(cyl(0.38, 1.8, 14, 0.42), 'red_oxide', T([0, deckY + 2.0 + 0.9, wz - 1.4]));
  m.add(cyl(0.4, 0.35, 14), 'metal_dark', T([0, deckY + 3.95, wz - 1.4]));
  // towing bitt, bollards, big bow fender, tyres all around
  m.add(box(0.9, 0.7, 0.5), 'metal_dark', T([0, deckY + 0.35, -3.6]));
  m.add(cylX(0.12, 1.4, 10), 'metal_dark', T([0, deckY + 0.7, -3.6]));
  for (const [x, z] of [[1.4, -4.8], [-1.4, -4.8], [1.2, 4.0], [-1.2, 4.0]]) { m.add(cyl(0.12, 0.45, 10), 'metal_dark', T([x, deckY + 0.22, z])); m.add(cyl(0.17, 0.05, 10), 'metal_dark', T([x, deckY + 0.47, z])); }
  const bow = h.gunwale[h.gunwale.length - 1];
  m.add(cyl(0.32, 1.6, 12), 'rubber', T([0, bow[1] - 0.9, bow[2] - 0.05], [deg(10), 0, 0]));
  for (const z of [-4.2, -2.4, -0.6, 1.2, 3.0]) for (const sx of [-1, 1]) tyreFender(m, [sx * (h.halfBeamAt(z) + 0.2), 0.9, z], 0, 0.32);
  // stern ring fender
  m.add(cylX(0.3, h.halfBeamAt(-L / 2) * 1.6, 12), 'rubber', T([0, h.gunAt(-L / 2) - 0.6, -L / 2 - 0.05]));
  const prop = [0, -0.85, -L / 2 + 0.35];
  m.add(box(0.15, 1.2, 0.7), 'rust_heavy', T([0, -0.7, -L / 2 + 0.15]));
  const driver = { pos: [0, deckY + 1.9, wz + 0.6], pose: 'drive' };
  const passengers = [{ pos: [1.4, deckY, -2.4], pose: 'stand' }, { pos: [-1.4, deckY, -2.4], pose: 'stand' }, { pos: [0, deckY, 3.6], pose: 'stand' }];
  seatMarkers(m, driver, passengers);
  // interior floor of upper wheelhouse for the driver
  m.add(box(2.4, 0.05, 2.2), 'planks_dark', T([0, deckY + 1.9, wz + 0.3]));
  m.marker('engine', prop).marker('hold', [0, deckY + 0.1, -2.0]).marker('deck', [0, deckY, 0]);
  return { m, boat: { length: L, beam: B, deckHeight: deckY, waterline: 0, draft: Tk + 0.3, driver, passengers, engine: prop, hold: [0, deckY + 0.1, -2.0] } };
}
