/**
 * OWNER: progression worker (round 3). Small procedural attachments on a crafted weapon model for its mods (the
 * modded equip id `smg~lb.tg` arrives in every player's snapshot, so everyone sees them):
 * long barrel = muzzle extension, taped grip = dark tape bands, trued bore = front sight post, oiled action = brass
 * cylinder, weighted stock = butt weight, hot-load chamber = red band, honed edge = bright edge, wrapped hilt = cloth.
 * Placed from the model's bounds + its `muzzle` marker (forward axis), in the model's own units.
 */
import * as THREE from 'three';
import { modsOfEqId } from '@shared/progressionItems';

const M = {
  steel: new THREE.MeshStandardMaterial({ color: 0x3c4241, roughness: 0.4, metalness: 0.8 }),
  tape: new THREE.MeshStandardMaterial({ color: 0x23272a, roughness: 0.95 }),
  brass: new THREE.MeshStandardMaterial({ color: 0xb08d4a, roughness: 0.35, metalness: 0.85 }),
  red: new THREE.MeshStandardMaterial({ color: 0xa33a24, roughness: 0.7 }),
  edge: new THREE.MeshStandardMaterial({ color: 0xd8dcd8, roughness: 0.2, metalness: 1 }),
  cloth: new THREE.MeshStandardMaterial({ color: 0xb9a888, roughness: 1 }),
};

export function decorateWeapon(root: THREE.Object3D, eqId: string, muzzle: THREE.Object3D | null): void {
  const mods = modsOfEqId(eqId); if (!mods.length) return;
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  // Bounds in root-local space.
  const bb = new THREE.Box3(); const tmp = new THREE.Box3();
  root.traverse((o) => { const m = o as THREE.Mesh; if (!m.isMesh || !m.geometry) return; m.geometry.computeBoundingBox(); tmp.copy(m.geometry.boundingBox!).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld)); bb.union(tmp); });
  if (bb.isEmpty()) return;
  const size = bb.getSize(new THREE.Vector3()); const c = bb.getCenter(new THREE.Vector3());
  // Forward axis: toward the muzzle marker, else the longest axis.
  const fwd = new THREE.Vector3();
  if (muzzle) { const mp = muzzle.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv); fwd.subVectors(mp, c); }
  if (fwd.lengthSq() < 1e-8) { if (size.x >= size.y && size.x >= size.z) fwd.set(1, 0, 0); else if (size.z >= size.y) fwd.set(0, 0, 1); else fwd.set(0, 1, 0); }
  const ax = Math.abs(fwd.x) >= Math.abs(fwd.z) ? 'x' : 'z'; const sgn = Math.sign(ax === 'x' ? fwd.x : fwd.z) || 1;
  const len = ax === 'x' ? size.x : size.z; const thick = Math.max(0.015, Math.min(size.y, ax === 'x' ? size.z : size.x));
  const along = (t: number, up = 0, side = 0) => { const p = c.clone(); if (ax === 'x') { p.x += sgn * t * len / 2; p.z += side; } else { p.z += sgn * t * len / 2; p.x += side; } p.y += up; return p; };
  const g = new THREE.Group(); g.name = 'prog-mods';
  const put = (geo: THREE.BufferGeometry, mat: THREE.Material, at: THREE.Vector3, alongAxisCyl = false) => {
    const m = new THREE.Mesh(geo, mat); m.position.copy(at); if (alongAxisCyl) { if (ax === 'x') m.rotation.z = Math.PI / 2; else m.rotation.x = Math.PI / 2; } m.castShadow = true; g.add(m); return m;
  };
  const top = size.y / 2;
  for (const mod of mods) {
    switch (mod) {
      case 'long_barrel': put(new THREE.CylinderGeometry(thick * 0.16, thick * 0.18, len * 0.16, 8), M.steel, along(1.08, top * 0.45), true); break;
      case 'trued_bore': put(new THREE.BoxGeometry(thick * 0.12, top * 0.4, thick * 0.12), M.steel, along(0.9, top + top * 0.15)); break;
      case 'taped_grip': for (const t of [-0.32, -0.42]) put(new THREE.BoxGeometry(ax === 'x' ? len * 0.05 : thick * 1.1, size.y * 0.5, ax === 'x' ? thick * 1.1 : len * 0.05), M.tape, along(t, -top * 0.35)); break;
      case 'oiled_action': put(new THREE.CylinderGeometry(thick * 0.18, thick * 0.18, len * 0.12, 8), M.brass, along(0.1, top * 0.1, (ax === 'x' ? 1 : -1) * thick * 0.55), true); break;
      case 'weighted_stock': put(new THREE.BoxGeometry(ax === 'x' ? len * 0.08 : thick * 1.15, size.y * 0.45, ax === 'x' ? thick * 1.15 : len * 0.08), M.steel, along(-0.92, -top * 0.1)); break;
      case 'hot_loads': put(new THREE.BoxGeometry(ax === 'x' ? len * 0.035 : thick * 1.12, size.y * 0.42, ax === 'x' ? thick * 1.12 : len * 0.035), M.red, along(0.25, top * 0.25)); break;
      case 'honed_edge': put(new THREE.BoxGeometry(ax === 'x' ? len * 0.6 : thick * 0.3, size.y * 0.06, ax === 'x' ? thick * 0.3 : len * 0.6), M.edge, along(0.35, -top * 0.9)); break;
      case 'wrapped_hilt': put(new THREE.BoxGeometry(ax === 'x' ? len * 0.2 : thick * 1.2, size.y * 0.35, ax === 'x' ? thick * 1.2 : len * 0.2), M.cloth, along(-0.75, 0)); break;
    }
  }
  root.add(g);
}
