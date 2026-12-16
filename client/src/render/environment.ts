/**
 * OWNER: rendering worker (ocean/sky/lighting/post).
 * Sets up renderer settings, sky, sun, fog, ocean, post-processing.
 * main.ts calls createEnvironment once, then env.update(dt, t, camera) and env.render(camera) every frame.
 */
import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { createOcean } from './ocean';

export interface Environment {
  sunDir: THREE.Vector3;
  update(dt: number, t: number, camera: THREE.Camera): void;
  render(camera: THREE.Camera): void;
  resize(w: number, h: number): void;
}

export function createEnvironment(renderer: THREE.WebGLRenderer, scene: THREE.Scene): Environment {
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.55;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(74), THREE.MathUtils.degToRad(220));
  const sky = new Sky(); sky.scale.setScalar(5000); scene.add(sky);
  const su = sky.material.uniforms; su.turbidity.value = 4; su.rayleigh.value = 1.4; su.mieCoefficient.value = 0.004; su.mieDirectionalG.value = 0.85; su.sunPosition.value.copy(sunDir);
  const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromScene(sky as unknown as THREE.Scene).texture;
  const sun = new THREE.DirectionalLight('#fff1d6', 3.2); sun.position.copy(sunDir).multiplyScalar(400); sun.castShadow = true; scene.add(sun);
  scene.add(new THREE.HemisphereLight('#bcd6ea', '#4a3f2e', 0.6));
  scene.fog = new THREE.FogExp2('#a9c4d4', 0.00045);
  const ocean = createOcean(sunDir); scene.add(ocean.mesh);
  return {
    sunDir,
    update(_dt, t, camera) { ocean.update(t, camera); },
    render(camera) { renderer.render(scene, camera); },
    resize() {},
  };
}
