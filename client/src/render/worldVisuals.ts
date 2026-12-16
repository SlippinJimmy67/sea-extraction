/**
 * OWNER: terrain/vegetation worker.
 * Builds island terrain meshes, materials, vegetation, rocks, POI set dressing.
 */
import * as THREE from 'three';
import { createTerrain } from './terrain';

export interface WorldVisuals { update(dt: number, camera: THREE.Camera): void; }

export function createWorldVisuals(scene: THREE.Scene): WorldVisuals {
  scene.add(createTerrain());
  return { update() {} };
}
