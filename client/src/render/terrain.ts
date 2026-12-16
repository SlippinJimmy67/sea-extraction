import * as THREE from 'three';
import { ISLANDS, terrainHeight } from '@shared/world';

/** Baseline: one heightfield mesh per island with vertex colors. */
export function createTerrain() {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  for (const isl of ISLANDS) {
    if (isl.radius <= 0) continue;
    const size = isl.radius * isl.stretch * 3.2; const seg = Math.min(256, Math.ceil(size / 1.5));
    const geo = new THREE.PlaneGeometry(size, size, seg, seg); geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute; const col = new Float32Array(pos.count * 3);
    const sand = new THREE.Color('#d8c59a'), grass = new THREE.Color('#5d7a3a'), rock = new THREE.Color('#7b7368'), wet = new THREE.Color('#8f7f5e');
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) + isl.x, z = pos.getZ(i) + isl.z; const h = terrainHeight(x, z);
      pos.setY(i, h);
      if (h < 0.3) c.copy(wet); else if (h < 2.2) c.copy(sand); else if (h < isl.peak * 0.65) c.copy(grass); else c.copy(rock);
      col.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat); m.position.set(isl.x, 0, isl.z); m.receiveShadow = true; m.castShadow = true;
    group.add(m);
  }
  return group;
}
