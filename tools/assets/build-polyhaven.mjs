// Normalizes Poly Haven models (CC0) into game GLBs: optional node subset, rotation so the model faces +Z,
// origin rule, mesh simplification, textures resized + re-encoded as JPEG.
// Usage: node tools/assets/build-polyhaven.mjs <polyhavenModelsDir> [filterKey]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { flatten, clearNodeTransform, transformPrimitive, prune, dedup, weld, simplify, textureCompress, getBounds, unpartition, join, mergeDocuments } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

const OUT = new URL('../../client/public/assets/', import.meta.url).pathname;
const metaFile = new URL('./asset-meta.json', import.meta.url).pathname;
const meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : {};
const [src, filter] = process.argv.slice(2);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const D = Math.PI / 180;

// key, PH id, category, opts: nodes (regex of node names to keep), rot [x,y,z] deg, origin: 'base' | 'deck' | 'center' | [x,y,z] (point -> origin, after rotation),
// tris: target triangle budget, tex: texture px, markers: {name: [x,y,z]} after normalization
const JOBS = [
  ['crate_wood', 'wooden_crate_02', 'props', { tris: 3000, tex: 512, rot: [0, 90, 0] }],
  ['crate_wood_small', 'wooden_crate_01', 'props', { tris: 3000, tex: 512 }],
  ['crate_military', 'wooden_military_crate', 'props', { tris: 4000, tex: 512 }],
  ['crate_ammo', 'old_military_crate', 'props', { nodes: /_a$/, tris: 4000, tex: 512 }],
  ['crate_ammo_open', 'old_military_crate', 'props', { nodes: /_b$/, tris: 4000, tex: 512 }],
  ['barrel', 'wine_barrel_01', 'props', { tris: 3000, tex: 512 }],
  ['barrel_broken', 'wooden_barrels_01', 'props', { nodes: /piece0[1-3]$/, tris: 2500, tex: 512 }],
  ['oil_drum', 'Barrel_01', 'props', { tris: 2700, tex: 512 }],
  ['oil_drum_blue', 'barrel_03', 'props', { tris: 1500, tex: 512 }],
  ['chest', 'treasure_chest', 'props', { tris: 6000, tex: 1024 }],
  ['lantern', 'wooden_lantern_01', 'props', { tris: 3000, tex: 512, markers: { light: [0, 0.22, 0] } }],
  ['jerrycan', 'metal_jerrycan', 'props', { tris: 3000, tex: 512 }],
  ['lifebuoy', 'lifebuoy', 'props', { tris: 3000, tex: 512, origin: 'center' }],
  ['buoy', 'ocean_buoy', 'props', { tris: 4000, tex: 512, origin: [0, 0, 0] }],
  ['ammo_box', 'ammo_box', 'props', { tris: 2000, tex: 512 }],
  ['toolbox', 'metal_toolbox', 'props', { tris: 3000, tex: 512 }],
  ['medkit', 'medical_box', 'props', { tris: 2000, tex: 512 }],
  ['sandbag', 'cement_bag', 'props', { tris: 844, tex: 512 }],
  ['trash_bag', 'trashbag', 'props', { tris: 2500, tex: 512 }],
  ['bucket', 'wooden_bucket_01', 'props', { tris: 2500, tex: 512 }],
  ['propane_tank', 'propane_tank', 'props', { tris: 2500, tex: 512 }],
  ['generator', 'portable_generator', 'props', { tris: 6000, tex: 512 }],
  ['tool_cart', 'tool_cart', 'props', { tris: 6000, tex: 1024 }],
  ['table_wood', 'wooden_table_02', 'props', { tex: 512 }],
  ['tyre', 'old_tyre', 'props', { tris: 1500, tex: 512, rot: [90, 0, 0] }],
  ['wpn_rifle', 'bolt_action_rifle_7_62', 'weapons', { nodes: /^(?!.*bullet)/, rot: [0, -90, 0], origin: [0, -0.05, -0.33], tris: 9000, tex: 1024,
    markers: { grip: [0, 0, 0], muzzle: [0, 0.085, 0.93], sight: [0, 0.135, -0.05], support: [0, 0.03, 0.3] } }],
  ['wpn_machete', 'machete', 'weapons', { rot: [90, 0, 0], origin: [0, 0, -0.13], tris: 2000, tex: 512, markers: { grip: [0, 0, 0], tip: [0, 0, 0.67] } }],
  ['rock_coast', 'coast_land_rocks_02', 'props', { tris: 5000, tex: 1024, err: 0.02 }],
  ['rock_small', 'sand_rocks_small_01', 'props', { tris: 3000, tex: 1024, err: 0.02 }],
  // Smuggler's Cove fort kit (stone walls/towers)
  ['wall_stone', 'modular_fort_01', 'buildings', { kit: 'fort_kit', nodes: /wall_thin_straight_01$/, tex: 1024 }],
  ['wall_stone_thick', 'modular_fort_01', 'buildings', { kit: 'fort_kit', nodes: /wall_thick_straight_01$/, tex: 1024, tris: 1500 }],
  ['wall_stone_corner', 'modular_fort_01', 'buildings', { kit: 'fort_kit', nodes: /wall_thin_corner_01$/, tex: 1024 }],
  ['wall_stone_gate', 'modular_fort_01', 'buildings', { kit: 'fort_kit', nodes: /wall_thin_gate_01$/, tex: 1024 }],
  ['wall_stone_stairs', 'modular_fort_01', 'buildings', { kit: 'fort_kit', nodes: /wall_stairs_straight_01$/, tex: 1024 }],
  ['wall_stone_walkway', 'modular_fort_01', 'buildings', { kit: 'fort_kit', nodes: /wall_walkway_straight_01$/, tex: 1024, tris: 1500 }],
  ['tower_stone', 'modular_fort_01', 'buildings', { kit: 'fort_kit', nodes: /tower_round$/, tex: 1024, tris: 3500 }],
  // Smuggler's Cove pier (origin = deck top so it can be dropped at any deck height; poles extend below)
  ['dock', 'modular_wooden_pier', 'buildings', { kit: 'dock_kit', nodes: /section_01$/, origin: 'deck', tris: 6000, tex: 1024 }],
  ['dock_b', 'modular_wooden_pier', 'buildings', { kit: 'dock_kit', nodes: /section_03$/, origin: 'deck', tris: 5000, tex: 1024 }],
  ['dock_end', 'modular_wooden_pier', 'buildings', { kit: 'dock_kit', nodes: /section_04$/, origin: 'deck', tris: 5000, tex: 1024 }],
  ['dock_posts', 'modular_wooden_pier', 'buildings', { kit: 'dock_kit', nodes: /section_05$/, origin: 'deck', tris: 4000, tex: 1024 }],
];

const kits = {};
for (const [key, id, cat, o] of JOBS) {
  if (filter && !key.includes(filter)) continue;
  const doc = await io.read(path.join(src, id, `${id}_1k.gltf`));
  const root = doc.getRoot(); const scene = root.getDefaultScene() || root.listScenes()[0];
  if (o.nodes) for (const n of root.listNodes()) if (n.getMesh() && !o.nodes.test(n.getName())) n.setMesh(null);
  // rotate: wrap scene children, flatten, bake
  const [rx, ry, rz] = (o.rot || [0, 0, 0]).map((v) => v * D);
  const wrap = doc.createNode('wrap');
  const q = eulerToQuat(rx, ry, rz); wrap.setRotation(q);
  for (const c of scene.listChildren()) { scene.removeChild(c); wrap.addChild(c); }
  scene.addChild(wrap);
  await doc.transform(flatten());
  for (const n of root.listNodes()) if (n.getMesh()) clearNodeTransform(n);
  for (const n of root.listNodes()) if (!n.getMesh()) n.detach();
  await doc.transform(prune());
  // origin
  let b = getBounds(scene); let shift;
  if (Array.isArray(o.origin)) shift = o.origin.map((v) => -v);
  else if (o.origin === 'center') shift = [-(b.min[0] + b.max[0]) / 2, -(b.min[1] + b.max[1]) / 2, -(b.min[2] + b.max[2]) / 2];
  else if (o.origin === 'deck') shift = [-(b.min[0] + b.max[0]) / 2, -deckTop(doc), -(b.min[2] + b.max[2]) / 2];
  else shift = [-(b.min[0] + b.max[0]) / 2, -b.min[1], -(b.min[2] + b.max[2]) / 2];
  const M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, shift[0], shift[1], shift[2], 1];
  for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) transformPrimitive(p, M);
  await doc.transform(unpartition(), dedup(), weld(), join({ keepNamed: false }));
  const tris = () => root.listMeshes().reduce((s, m) => s + m.listPrimitives().reduce((t, p) => t + (p.getIndices()?.getCount() ?? 0) / 3, 0), 0);
  const t0 = tris();
  if (o.tris && t0 > o.tris) {
    await MeshoptSimplifier.ready;
    await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: o.tris / t0, error: o.err ?? 0.002, lockBorder: false }));
  }
  const px = o.tex || 1024;
  await doc.transform(
    textureCompress({ encoder: sharp, targetFormat: 'jpeg', resize: [px, px], quality: 82, slots: /^(baseColor|occlusion|metallicRoughness|normal)/ }),
    prune(), dedup(),
  );
  const mk = o.markers || {};
  const sc = root.listScenes()[0]; const top = sc.listChildren()[0];
  for (const [name, p] of Object.entries(mk)) { const n = doc.createNode(name).setTranslation(p); sc.addChild(n); }
  b = getBounds(sc);
  fs.mkdirSync(path.join(OUT, cat), { recursive: true });
  const file = o.kit ? `/tmp/kitpart_${key}.glb` : path.join(OUT, cat, `${key}.glb`);
  if (o.kit) { top.setName(key); (kits[o.kit] ||= { cat, parts: [] }).parts.push(file); }
  await io.write(file, doc);
  meta[key] = { cat, src: id, kit: o.kit ? `${cat}/${o.kit}.glb` : undefined, node: o.kit ? key : undefined, min: b.min.map(r3), max: b.max.map(r3), markers: Object.fromEntries(Object.entries(mk)), tris: tris() };
  console.log(key.padEnd(20), 'tris', t0, '->', tris(), 'size', b.max.map((v, i) => (v - b.min[i]).toFixed(2)).join('x'), (fs.statSync(file).size / 1024).toFixed(0) + 'KB');
}
// merge kit parts into one GLB per kit so shared textures are stored once
for (const [kit, { cat, parts }] of Object.entries(kits)) {
  const doc = await io.read(parts[0]);
  const scene = doc.getRoot().listScenes()[0];
  for (const f of parts.slice(1)) {
    const d2 = await io.read(f); const before = new Set(doc.getRoot().listScenes());
    mergeDocuments(doc, d2);
    for (const s of doc.getRoot().listScenes()) if (!before.has(s)) { for (const c of s.listChildren()) { s.removeChild(c); scene.addChild(c); } s.dispose(); }
  }
  await doc.transform(unpartition(), dedup(), prune());
  const file = path.join(OUT, cat, `${kit}.glb`);
  await io.write(file, doc);
  console.log('kit', kit, scene.listChildren().map((c) => c.getName()).join(','), (fs.statSync(file).size / 1024).toFixed(0) + 'KB');
}
fs.writeFileSync(metaFile, JSON.stringify(meta, null, 1));

function r3(v) { return Math.round(v * 1000) / 1000; }
function eulerToQuat(x, y, z) { // XYZ order
  const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2), s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
  return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3];
}
/** Highest Y such that a large share of vertices of the plank material lie near it (pier deck surface). */
function deckTop(doc) {
  const ys = [];
  for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) {
    if (!/plank/i.test(p.getMaterial()?.getName() || '')) continue;
    const a = p.getAttribute('POSITION'); for (let i = 0; i < a.getCount(); i += 3) ys.push(a.getElement(i, [])[1]);
  }
  ys.sort((a, b) => a - b);
  return ys.length ? ys[Math.floor(ys.length * 0.9)] : 0;
}
