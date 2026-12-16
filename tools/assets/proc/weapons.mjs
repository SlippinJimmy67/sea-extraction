// Procedural handmade weapons (GDD §6): welded pipe, tape, wood. Origin = grip point (where the
// firing hand holds), barrel along +Z, up +Y. Markers: grip, muzzle, support (off hand), sight (eye line point).
import { Model, box, cylZ, cyl, cylX, torus, extrude, tube, pipe, T, deg, sphere, lathe } from './lib.mjs';

/** Side-profile extrusion: pts are [z, y] pairs, thickness along X. */
const prof = (pts, thick, bevel = 0) => extrude(pts, thick, bevel).rotateY(-Math.PI / 2);

/** Wrapped tape band around a pipe/body along Z. */
const band = (m, r, z, y = 0, x = 0, w = 0.012, mat = 'tape') => m.add(cylZ(r, w, 14), mat, T([x, y, z]));
const clamp = (m, r, z, y = 0, x = 0) => { m.add(cylZ(r, 0.008, 14), 'gunmetal', T([x, y, z])); m.add(box(0.008, 0.01, 0.012), 'gunmetal', T([x + r, y, z])); };

function grip(m, { h = 0.11, w = 0.032, d = 0.045, ang = 16, mat = 'wood_stock', tape = true } = {}) {
  // grip block hanging down from the origin, raked back by `ang`; built in local space then rotated as one
  const R = T([0, 0.012, -0.005], [deg(-ang), 0, 0]);
  m.add(prof([[-d / 2, 0], [d / 2, 0], [d / 2 - 0.004, -h], [-d / 2, -h + 0.004]], w, 0.003), mat, R);
  if (tape) for (const t of [0.03, 0.065]) m.add(box(w + 0.006, 0.014, d + 0.002), 'tape', R.clone().multiply(T([0, -t, 0])));
}
function trigger(m, z = 0.03, y = 0.0) {
  m.add(torus(0.021, 0.0028, 6, 16, Math.PI), 'gunmetal', T([0, y + 0.004, z], [Math.PI, Math.PI / 2, 0]));
  m.add(box(0.006, 0.02, 0.006), 'gunmetal', T([0, y - 0.004, z - 0.004], [deg(15), 0, 0]));
}

export function pipePistol() {
  const m = new Model('wpn_pipe_pistol');
  const by = 0.05;
  m.add(cylZ(0.0145, 0.22, 16), 'metal_rust', T([0, by, 0.06]));
  m.add(torus(0.0115, 0.003, 6, 16), 'metal_dark', T([0, by, 0.17]));
  m.add(cylZ(0.0075, 0.004, 10), 'rubber', T([0, by, 0.1705])); // bore
  m.add(box(0.038, 0.048, 0.06), 'metal_dark', T([0, by - 0.002, -0.07])); // breech block
  m.add(cylZ(0.019, 0.026, 12), 'gunmetal', T([0, by, -0.036])); // threaded coupler
  m.add(box(0.012, 0.012, 0.17), 'gunmetal', T([0, 0.022, 0.0])); // flat bar frame
  m.add(box(0.012, 0.03, 0.012), 'gunmetal', T([0, 0.034, 0.075])); // weld post
  clamp(m, 0.017, 0.02, by); clamp(m, 0.017, 0.12, by);
  m.add(box(0.004, 0.012, 0.004), 'gunmetal', T([0, by + 0.019, 0.155])); // nail front sight
  m.add(box(0.012, 0.018, 0.01), 'metal_dark', T([0, by + 0.03, -0.09], [deg(-20), 0, 0])); // hammer
  grip(m, {}); trigger(m, 0.03, 0.01);
  m.marker('grip', [0, 0, 0]).marker('muzzle', [0, by, 0.172]).marker('sight', [0, by + 0.026, -0.08]).marker('support', [0, -0.03, -0.02]);
  return m;
}

export function revolver() {
  const m = new Model('wpn_revolver');
  const by = 0.055;
  m.add(cylZ(0.011, 0.17, 14), 'gunmetal', T([0, by, 0.1]));
  m.add(box(0.012, 0.012, 0.15), 'metal_dark', T([0, by + 0.011, 0.1])); // top rib
  m.add(cylZ(0.0055, 0.004, 8), 'rubber', T([0, by, 0.186]));
  // cylinder (6 chambers)
  m.add(cylZ(0.024, 0.048, 18), 'metal_rust', T([0, by - 0.01, -0.005]));
  for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; m.add(cylZ(0.0055, 0.05, 8), 'rubber', T([Math.cos(a) * 0.014, by - 0.01 + Math.sin(a) * 0.014, -0.005])); }
  // frame: welded plates
  m.add(prof([[-0.06, -0.012], [0.03, -0.012], [0.03, 0.07], [0.025, 0.074], [-0.04, 0.074], [-0.066, 0.05]], 0.022, 0.002), 'gunmetal', T([0, 0, 0]));
  m.add(cylZ(0.006, 0.12, 8), 'metal_dark', T([0, by - 0.026, 0.08])); // ejector rod / nail
  m.add(box(0.01, 0.022, 0.016), 'metal_dark', T([0, by + 0.024, -0.062], [deg(-30), 0, 0])); // hammer
  m.add(box(0.004, 0.012, 0.006), 'brass', T([0, by + 0.022, 0.175]));
  // curved wooden grip
  m.add(prof([[-0.03, 0.0], [0.02, 0.0], [0.012, -0.05], [0.004, -0.1], [-0.026, -0.108], [-0.04, -0.06]], 0.034, 0.004), 'wood_stock', T([0, 0.0, -0.04], [deg(-8), 0, 0]));
  m.add(cyl(0.004, 0.036, 8), 'brass', T([0, -0.03, -0.045], [0, 0, Math.PI / 2])); // grip rivet
  m.add(cyl(0.004, 0.036, 8), 'brass', T([0, -0.075, -0.05], [0, 0, Math.PI / 2]));
  trigger(m, 0.005, -0.005);
  m.marker('grip', [0, 0, 0]).marker('muzzle', [0, by, 0.188]).marker('sight', [0, by + 0.02, -0.06]).marker('support', [0, -0.03, -0.03]);
  return m;
}

export function smg() {
  const m = new Model('wpn_smg');
  const by = 0.06;
  m.add(box(0.044, 0.06, 0.28), 'sheet_rust', T([0, by, 0.04])); // sheet metal receiver
  m.add(box(0.046, 0.008, 0.28), 'metal_dark', T([0, by + 0.031, 0.04])); // top weld seam strip
  m.add(cylZ(0.022, 0.16, 14), 'metal_dark', T([0, by + 0.005, 0.25])); // perforated shroud
  for (let i = 0; i < 5; i++) m.add(cylZ(0.0235, 0.008, 14), 'gunmetal', T([0, by + 0.005, 0.185 + i * 0.03])); // shroud rings
  m.add(cylZ(0.009, 0.03, 10), 'gunmetal', T([0, by + 0.005, 0.34]));
  m.add(cylZ(0.0055, 0.004, 8), 'rubber', T([0, by + 0.005, 0.356]));
  // tin-can drum magazine below
  m.add(cyl(0.042, 0.075, 18), 'red_oxide', T([0, by - 0.07, 0.1], [0, 0, Math.PI / 2]));
  m.add(cyl(0.043, 0.006, 18), 'gunmetal', T([0.036, by - 0.07, 0.1], [0, 0, Math.PI / 2]));
  m.add(cyl(0.043, 0.006, 18), 'gunmetal', T([-0.036, by - 0.07, 0.1], [0, 0, Math.PI / 2]));
  m.add(box(0.024, 0.04, 0.03), 'metal_dark', T([0, by - 0.035, 0.1])); // mag well
  m.add(box(0.008, 0.02, 0.05), 'gunmetal', T([0.024, by + 0.01, 0.0])); // charging handle slot
  m.add(cylX(0.006, 0.03, 8), 'gunmetal', T([0.035, by + 0.01, 0.0]));
  // wire stock from bent rod
  m.add(tube([[0, by + 0.02, -0.1], [0, by + 0.03, -0.25], [0, by + 0.0, -0.36], [0, by - 0.09, -0.36], [0, by - 0.06, -0.25], [0, by - 0.02, -0.1]], 0.0055, 40, 6), 'gunmetal');
  m.add(box(0.03, 0.1, 0.012), 'tape', T([0, by - 0.045, -0.36])); // taped butt
  grip(m, { h: 0.1, ang: 12 }); trigger(m, 0.03, 0.02);
  // front vertical grip (wood dowel)
  m.add(cyl(0.014, 0.08, 10), 'wood_stock', T([0, by - 0.07, 0.22]));
  band(m, 0.017, 0.21, by - 0.045, 0, 0.008);
  m.add(box(0.004, 0.014, 0.004), 'gunmetal', T([0, by + 0.04, 0.3]));
  m.add(box(0.018, 0.012, 0.01), 'gunmetal', T([0, by + 0.04, -0.08]));
  m.marker('grip', [0, 0, 0]).marker('muzzle', [0, by + 0.005, 0.358]).marker('sight', [0, by + 0.05, -0.08]).marker('support', [0, by - 0.07, 0.22]);
  return m;
}

export function shotgun() {
  const m = new Model('wpn_shotgun');
  const by = 0.07;
  for (const x of [-0.0165, 0.0165]) {
    m.add(cylZ(0.0165, 0.52, 16), 'gunmetal', T([x, by, 0.3]));
    m.add(cylZ(0.0115, 0.004, 12), 'rubber', T([x, by, 0.561]));
  }
  m.add(box(0.012, 0.01, 0.5), 'metal_dark', T([0, by + 0.016, 0.3])); // rib
  m.add(box(0.008, 0.012, 0.004), 'brass', T([0, by + 0.024, 0.545]));
  // wooden fore-end under barrels
  m.add(prof([[0.07, -0.02], [0.3, -0.02], [0.31, 0.0], [0.06, 0.0]], 0.05, 0.004), 'wood_stock', T([0, by - 0.012, 0]));
  // receiver
  m.add(box(0.05, 0.065, 0.1), 'metal_rust', T([0, by - 0.012, 0.01]));
  for (const x of [-0.016, 0.016]) m.add(box(0.008, 0.024, 0.016), 'metal_dark', T([x, by + 0.03, -0.03], [deg(-25), 0, 0])); // twin hammers
  clamp(m, 0.036, 0.4, by);
  band(m, 0.036, 0.48, by, 0, 0.02);
  // stock: wrist + butt (side profile)
  m.add(prof([[-0.04, 0.035], [0.0, 0.04], [0.0, -0.035], [-0.05, -0.04], [-0.12, -0.06], [-0.36, -0.1], [-0.37, 0.02], [-0.2, 0.02], [-0.08, 0.04]], 0.042, 0.005), 'wood_stock', T([0, by - 0.01, -0.04]));
  m.add(box(0.046, 0.13, 0.014), 'leather', T([0, by - 0.05, -0.415])); // leather butt pad
  trigger(m, -0.01, by - 0.05);
  m.marker('grip', [0, 0, 0]).marker('muzzle', [0, by, 0.562]).marker('sight', [0, by + 0.03, -0.02]).marker('support', [0, by - 0.03, 0.2]);
  return m;
}

export function harpoon() {
  const m = new Model('wpn_harpoon');
  const by = 0.065;
  m.add(cylZ(0.022, 0.62, 16), 'red_oxide', T([0, by, 0.2])); // main tube
  m.add(cylZ(0.026, 0.03, 16), 'gunmetal', T([0, by, 0.5])); // muzzle head
  for (const x of [-1, 1]) m.add(tube([[x * 0.026, by, 0.5], [x * 0.05, by + 0.01, 0.3], [x * 0.03, by + 0.03, 0.08]], 0.006, 16, 6), 'rubber'); // bands
  m.add(torus(0.03, 0.004, 6, 12, Math.PI), 'gunmetal', T([0, by + 0.03, 0.08], [0, 0, 0])); // wishbone
  // spear + barbed head sticking out
  m.add(cylZ(0.0045, 0.75, 8), 'gunmetal', T([0, by + 0.028, 0.355]));
  m.add(cylZ(0.0001, 0.07, 10, 0.012), 'metal_dark', T([0, by + 0.028, 0.765]));
  for (const s of [-1, 1]) m.add(box(0.003, 0.03, 0.006), 'metal_dark', T([0, by + 0.028 + s * 0.012, 0.73], [s * deg(35), 0, 0]));
  // reel / line spool
  m.add(cyl(0.035, 0.03, 16), 'gunmetal', T([0, by - 0.04, 0.12], [0, 0, Math.PI / 2]));
  m.add(cyl(0.03, 0.032, 16), 'rope', T([0, by - 0.04, 0.12], [0, 0, Math.PI / 2]));
  // grip block + stock
  m.add(prof([[-0.08, 0.04], [0.05, 0.04], [0.05, 0.0], [-0.05, 0.0], [-0.26, -0.05], [-0.28, 0.035]], 0.04, 0.004), 'wood_stock', T([0, by - 0.035, 0]));
  grip(m, { h: 0.1, ang: 14 }); trigger(m, 0.03, 0.02);
  band(m, 0.025, 0.25, by, 0, 0.03); band(m, 0.025, 0.4, by, 0, 0.015);
  m.marker('grip', [0, 0, 0]).marker('muzzle', [0, by + 0.028, 0.8]).marker('sight', [0, by + 0.05, -0.05]).marker('support', [0, by - 0.025, 0.3]);
  return m;
}

export function ar() {
  const m = new Model('wpn_ar');
  const by = 0.06;
  m.add(box(0.05, 0.07, 0.26), 'green_paint', T([0, by, 0.02])); // receiver from rig paint plate
  m.add(box(0.03, 0.012, 0.3), 'gunmetal', T([0, by + 0.041, 0.06])); // top rail
  for (let i = 0; i < 10; i++) m.add(box(0.032, 0.006, 0.008), 'metal_dark', T([0, by + 0.05, -0.08 + i * 0.03]));
  m.add(cylZ(0.024, 0.26, 12), 'grate', T([0, by + 0.005, 0.28])); // pipe handguard
  m.add(cylZ(0.009, 0.36, 10), 'metal_dark', T([0, by + 0.005, 0.3]));
  m.add(cylZ(0.014, 0.05, 10), 'gunmetal', T([0, by + 0.005, 0.49])); // brake
  m.add(cylZ(0.006, 0.004, 8), 'rubber', T([0, by + 0.005, 0.516]));
  // curved box magazine
  m.add(prof([[0.0, 0.0], [0.035, 0.0], [0.05, -0.13], [0.015, -0.135]], 0.026, 0.002), 'metal_dark', T([0, by - 0.035, 0.06]));
  // bottle-glass scope on welded rings
  m.add(cylZ(0.016, 0.16, 14), 'gunmetal', T([0, by + 0.085, 0.03]));
  m.add(cylZ(0.0145, 0.004, 14), 'glass_dark', T([0, by + 0.085, 0.112]));
  for (const z of [-0.02, 0.08]) m.add(box(0.008, 0.03, 0.01), 'gunmetal', T([0, by + 0.062, z]));
  // pipe stock
  m.add(pipe([0, by + 0.01, -0.1], [0, by + 0.01, -0.33], 0.011), 'gunmetal');
  m.add(pipe([0, by - 0.03, -0.1], [0, by - 0.04, -0.33], 0.009), 'gunmetal');
  m.add(box(0.035, 0.12, 0.02), 'rubber', T([0, by - 0.01, -0.34]));
  grip(m, { h: 0.1, ang: 18, mat: 'rubber' }); trigger(m, 0.03, 0.02);
  band(m, 0.027, 0.2, by + 0.005, 0, 0.04);
  m.marker('grip', [0, 0, 0]).marker('muzzle', [0, by + 0.005, 0.518]).marker('sight', [0, by + 0.085, -0.06]).marker('support', [0, by - 0.02, 0.28]);
  return m;
}

export function pipeBomb() {
  const m = new Model('thr_pipe_bomb');
  m.add(cyl(0.025, 0.16, 14), 'metal_rust', T([0, 0.1, 0]));
  for (const y of [0.015, 0.185]) m.add(cyl(0.03, 0.03, 6), 'gunmetal', T([0, y, 0]));
  m.add(tube([[0, 0.2, 0], [0.01, 0.23, 0], [0.025, 0.25, 0.01]], 0.003, 8, 5), 'rope');
  m.add(box(0.054, 0.04, 0.054), 'tape', T([0, 0.1, 0]));
  m.marker('grip', [0, 0.1, 0]);
  return m;
}

export function molotov() {
  const m = new Model('thr_molotov');
  m.add(lathe([[0, 0], [0.035, 0], [0.037, 0.01], [0.037, 0.13], [0.02, 0.17], [0.013, 0.2], [0.013, 0.225], [0, 0.225]], 16), 'glass', null, { uv: 'keep' });
  m.add(cyl(0.033, 0.11, 14), 'fuel', T([0, 0.065, 0]));
  m.add(tube([[0, 0.215, 0], [0.004, 0.25, 0.003], [0.02, 0.27, 0.01], [0.03, 0.26, 0.02]], 0.007, 10, 6), 'canvas');
  m.marker('grip', [0, 0.15, 0]);
  return m;
}
