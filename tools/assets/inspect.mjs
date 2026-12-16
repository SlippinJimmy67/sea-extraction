import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
for (const f of process.argv.slice(2)) {
  const doc = await io.read(f); const root = doc.getRoot();
  const scene = root.getDefaultScene() || root.listScenes()[0];
  const b = getBounds(scene);
  let tris = 0; for (const m of root.listMeshes()) for (const p of m.listPrimitives()) { const i = p.getIndices(); tris += (i ? i.getCount() : p.getAttribute('POSITION').getCount()) / 3; }
  const sz = b.max.map((v, i) => (v - b.min[i]).toFixed(2));
  console.log(`${f.split('/').slice(-2).join('/')}: size ${sz.join('x')} min ${b.min.map(v=>v.toFixed(2))} tris ${tris|0} nodes ${root.listNodes().length} meshes ${root.listMeshes().length} mats ${root.listMaterials().length} tex ${root.listTextures().map(t=>t.getImage()?.byteLength>>10).join(',')}KB skins ${root.listSkins().length} anims ${root.listAnimations().length}`);
  if (process.env.NODES) console.log('  nodes:', root.listNodes().map(n=>n.getName()).join(', ').slice(0, 3000));
}
