// Lists nodes with world bounds. Usage: node tools/assets/nodes.mjs file.gltf
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(process.argv[2]);
for (const n of doc.getRoot().listNodes()) {
  if (!n.getMesh()) { console.log('  (empty)', n.getName(), n.getTranslation().map(v=>v.toFixed(2)).join(',')); continue; }
  const b = getBounds(n); const t = n.getMesh().listPrimitives().reduce((s, p) => s + (p.getIndices()?.getCount() ?? 0) / 3, 0);
  console.log(n.getName().padEnd(32), 'min', b.min.map((v) => v.toFixed(2)).join(','), 'max', b.max.map((v) => v.toFixed(2)).join(','), 'tris', t, 'mat', n.getMesh().listPrimitives().map(p=>p.getMaterial()?.getName()).join('/'));
}
