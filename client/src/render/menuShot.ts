/**
 * OWNER: environment-art worker.
 * Composed hero shot behind the main menu: Homestead 1's beach looking west at golden hour, with the dock on the
 * right, Gull Rock's lighthouse on the left, The Hollow on the horizon and the sun-glitter path between them
 * (the frame critique round 2 called "the money shot"). A slow handheld drift keeps it alive.
 */
import * as THREE from 'three';
import { islandById, sampleHeight, toWorld } from '@shared/world';

const cam = new THREE.Vector3(); const tgt = new THREE.Vector3();
let ready = false;
function setup(): void {
  const home = islandById('home_0'); const gull = islandById('lighthouse'); const hollow = islandById('hollow');
  if (!home || !gull || !hollow) return;
  const [x, z] = toWorld(home, 2, 10.5);
  cam.set(x, Math.max(sampleHeight(x, z), 0.6) + 2.3, z);
  tgt.set(hollow.x * 0.72 + gull.x * 0.28, 9, hollow.z * 0.72 + gull.z * 0.28);
  ready = true;
}

/** Places the menu camera for time `t` (s). */
export function menuCamera(camera: THREE.PerspectiveCamera, t: number): void {
  if (!ready) setup();
  const sway = Math.sin(t * 0.11) * 0.6, bob = Math.sin(t * 0.23) * 0.12;
  const dir = tgt.clone().sub(cam); const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
  camera.position.copy(cam).addScaledVector(side, sway).add(new THREE.Vector3(0, bob, 0));
  camera.lookAt(tgt.x + Math.sin(t * 0.07) * 6, tgt.y + Math.sin(t * 0.09) * 1.5, tgt.z);
}
