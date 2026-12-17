// Builds the character GLBs + shared animation library from Quaternius Universal Base Characters,
// Modular Character Outfits (Fantasy) and Universal Animation Library 1+2 (all CC0).
// Usage: node tools/assets/build-characters.mjs <srcDir> <outDir>
//   srcDir contains characters/, outfits/, hair/, animations/ (as in github.com/Dallolz/moorfall-assets)
// Output: char_*.glb (skinned mesh, no clips) and anims_ual.glb (skeleton + clips only).
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { mergeDocuments, prune, dedup, resample, textureCompress, unpartition } from '@gltf-transform/functions';
import sharp from 'sharp';
import path from 'node:path';

const [src, out, only] = process.argv.slice(2); // art6: optional 3rd arg = substring filter on output file names
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const P = (...p) => path.join(src, ...p);

/** Keep only triangles of `mesh` whose vertices are all above `minY` (used to cut a head off the full base body). */
function keepAboveY(doc, meshName, minY) {
  for (const mesh of doc.getRoot().listMeshes()) {
    if (mesh.getName() !== meshName) continue;
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION'); const idx = prim.getIndices();
      const a = idx.getArray(); const keep = [];
      for (let i = 0; i < a.length; i += 3) {
        const y0 = pos.getElement(a[i], [])[1], y1 = pos.getElement(a[i + 1], [])[1], y2 = pos.getElement(a[i + 2], [])[1];
        if (Math.min(y0, y1, y2) >= minY) keep.push(a[i], a[i + 1], a[i + 2]);
      }
      idx.setArray(new Uint32Array(keep));
    }
  }
}

/** Merge skinned meshes from `partPath` into `doc`, rebinding them to doc's skeleton by bone name. */
async function addPart(doc, partPath, meshFilter = () => true) {
  const part = await io.read(partPath);
  const root = doc.getRoot();
  const bones = new Map(root.listSkins()[0].listJoints().map((j) => [j.getName(), j]));
  const before = new Set(root.listNodes());
  const beforeScenes = new Set(root.listScenes());
  mergeDocuments(doc, part);
  const scene = root.getDefaultScene() || root.listScenes()[0];
  const armature = scene.listChildren().find((n) => n.getName() === 'Armature');
  for (const node of root.listNodes()) {
    if (before.has(node)) continue;
    const skin = node.getSkin(); const mesh = node.getMesh();
    if (skin && mesh) {
      if (!meshFilter(node.getName())) { node.dispose(); continue; }
      const joints = skin.listJoints();
      for (const j of joints) { skin.removeJoint(j); }
      for (const j of joints) skin.addJoint(bones.get(j.getName()));
      skin.setSkeleton(bones.get('root') || null);
      node.detach(); armature.addChild(node);
    }
  }
  // drop the merged-in scenes and their leftover armature nodes
  for (const s of root.listScenes()) if (!beforeScenes.has(s)) {
    for (const n of s.listChildren()) n.traverse((c) => { if (!c.getMesh()) c.dispose(); });
    s.dispose();
  }
  for (const n of root.listNodes()) if (!before.has(n) && !n.getMesh() && !n.getSkin()) n.dispose();
  root.setDefaultScene(scene);
}

function tint(doc, matName, rgb, rough) {
  for (const m of doc.getRoot().listMaterials()) if (m.getName() === matName) {
    if (rgb) m.setBaseColorFactor([...rgb, 1]);
    if (rough !== undefined) m.setRoughnessFactor(rough);
  }
}

async function finish(doc, file) {
  const root = doc.getRoot();
  for (const a of root.listAnimations()) a.dispose();
  await doc.transform(
    unpartition(),
    prune({ keepLeaves: true, keepAttributes: false }), dedup(),
    textureCompress({ encoder: sharp, targetFormat: 'jpeg', resize: [1024, 1024], quality: 85,
      slots: /^(baseColor|occlusion|metallicRoughness)/ }),
    textureCompress({ encoder: sharp, targetFormat: 'png', resize: [1024, 1024], slots: /^normal/ }),
  );
  await io.write(path.join(out, file), doc);
  console.log('wrote', file);
}

const looks = [
  // player: castaway in peasant shirt/trousers, short hair. Shirt tinted toward sun-bleached canvas.
  // art6: players keep only the ranger's leather boots; shirt, trousers, belt and headwear are built in the client
  { file: 'char_player.glb', body: 'Superhero_Male', outfit: 'Male_Ranger', only: /Feet/, hair: ['Hair_SimpleParted'], tints: [['MI_Ranger', [0.82, 0.76, 0.7]]] },
  { file: 'char_player_f.glb', body: 'Superhero_Female', outfit: 'Female_Ranger', only: /Feet/, hair: ['Hair_Buns'], tints: [['MI_Ranger', [0.82, 0.76, 0.7]]] },
  // pirate deckhand/gunner: ranger hood + leathers, beard, darker skin texture variant from the base mesh
  { file: 'char_pirate.glb', body: 'Superhero_Male', outfit: 'Male_Ranger', hair: ['Hair_Beard'], tints: [['MI_Ranger', [0.78, 0.7, 0.62]]] },
  // captain: ranger without the hood, long hair + beard, oxblood-tinted leathers
  { file: 'char_pirate_captain.glb', body: 'Superhero_Male', outfit: 'Male_Ranger', hair: ['Hair_Long', 'Hair_Beard'],
    drop: /Head_Hood/, tints: [['MI_Ranger', [0.85, 0.55, 0.48]]] },
];

for (const L of looks) {
  if (only && !L.file.includes(only)) continue;
  const doc = await io.read(P('characters', `${L.body}.glb`));
  // art6: keep the full base body. The client wardrobe (client/src/game/characterOutfit.ts) builds the clothes as
  // skinned shells from it and drops the skin under the cloth itself. (The male mesh name never matched the cut,
  // so only the female body was being trimmed to a head.)
  void keepAboveY;
  await addPart(doc, P('outfits', `${L.outfit}.glb`), (n) => !(L.drop && L.drop.test(n)) && (!L.only || L.only.test(n)));
  for (const h of L.hair) await addPart(doc, P('hair', `${h}.glb`));
  for (const [m, c] of L.tints) tint(doc, m, c);
  tint(doc, 'MI_Hair_1', [0.16, 0.1, 0.06], 0.7); tint(doc, 'MI_Hair_2', [0.16, 0.1, 0.06], 0.7);
  await finish(doc, L.file);
}

if (only) process.exit(0);
// Animation library: skeleton + selected clips, no mesh.
const KEEP1 = ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Jump_Start', 'Jump_Loop', 'Jump_Land', 'Death01',
  'Pistol_Idle_Loop', 'Pistol_Aim_Neutral', 'Pistol_Aim_Up', 'Pistol_Aim_Down', 'Pistol_Shoot', 'Pistol_Reload',
  'Swim_Idle_Loop', 'Swim_Fwd_Loop', 'Sitting_Idle_Loop', 'Sitting_Enter', 'Sitting_Exit', 'Driving_Loop',
  'Crouch_Idle_Loop', 'Crouch_Fwd_Loop', 'Hit_Chest', 'Hit_Head', 'Roll', 'Interact', 'PickUp_Table', 'Sword_Attack', 'Sword_Idle', 'Punch_Jab', 'Fixing_Kneeling'];
const KEEP2 = ['Chest_Open', 'ClimbUp_1m_RM', 'Hit_Knockback', 'Idle_Lantern_Loop', 'Melee_Hook', 'OverhandThrow', 'Walk_Carry_Loop', 'Consume', 'Idle_Rail_Loop'];
const lib = await io.read(P('animations', 'UAL1.glb'));
for (const a of lib.getRoot().listAnimations()) if (!KEEP1.includes(a.getName())) a.dispose();
{
  const root = lib.getRoot();
  const ual2 = await io.read(P('animations', 'UAL2.glb'));
  for (const a of ual2.getRoot().listAnimations()) if (!KEEP2.includes(a.getName())) a.dispose();
  const before = new Set(root.listNodes()); const beforeScenes = new Set(root.listScenes());
  mergeDocuments(lib, ual2);
  const byName = new Map([...before].map((n) => [n.getName(), n]));
  for (const anim of root.listAnimations()) for (const ch of anim.listChannels()) {
    const t = ch.getTargetNode(); if (t && !before.has(t)) ch.setTargetNode(byName.get(t.getName()) || null);
  }
  for (const s of root.listScenes()) if (!beforeScenes.has(s)) s.dispose();
  for (const n of root.listNodes()) if (!before.has(n)) n.dispose();
  // strip the mannequin mesh: only the bone hierarchy is needed
  for (const n of root.listNodes()) { if (n.getMesh()) { n.getMesh().dispose(); n.setMesh(null); } n.setSkin(null); }
  for (const s of root.listSkins()) s.dispose();
  await lib.transform(unpartition(), resample({ tolerance: 1e-4 }), prune({ keepLeaves: true }), dedup());
  await io.write(path.join(out, 'anims_ual.glb'), lib);
  console.log('wrote anims_ual.glb', root.listAnimations().map((a) => a.getName()).join(','));
}
