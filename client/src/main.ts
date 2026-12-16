/**
 * OWNER: gameplay worker. Entry point: boots renderer, environment, world visuals, then the game.
 * URL params for tooling: ?cx&cy&cz&tx&ty&tz = free camera pose (debug/screenshot mode), ?offline=1 to skip server.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createEnvironment } from './render/environment';
import { createWorldVisuals } from './render/worldVisuals';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 6000);
const params = new URLSearchParams(location.search);
camera.position.set(Number(params.get('cx') ?? 260), Number(params.get('cy') ?? 70), Number(params.get('cz') ?? 260));
const controls = new OrbitControls(camera, canvas);
controls.target.set(Number(params.get('tx') ?? 0), Number(params.get('ty') ?? 10), Number(params.get('tz') ?? 0));

const env = createEnvironment(renderer, scene);
const world = createWorldVisuals(scene);

addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); env.resize(innerWidth, innerHeight); });
const timer = new THREE.Timer();
renderer.setAnimationLoop((now) => {
  timer.update(now); const dt = Math.min(timer.getDelta(), 0.1); const t = timer.getElapsed();
  controls.update(); env.update(dt, t, camera); world.update(dt, camera);
  env.render(camera);
});
(window as any).__ready = true;
