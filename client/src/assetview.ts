/**
 * OWNER: asset worker. Asset preview page (client/assetview.html).
 * URL params:
 *   ?filter=characters|weapons|boats|props|buildings  (default: all models)
 *   ?key=wpn_ar            show a single asset (close-up)
 *   ?clip=Walk_Loop        clip played by characters (default: first semantic clip, idle)
 *   ?close=1               tighter camera; ?yaw=deg / ?pitch=deg orbit the auto-framed camera
 *   ?markers=1             show marker nodes (muzzle, seats...) as small spheres
 * Sets window.__ready = true once everything is loaded and a frame rendered.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { MANIFEST, ASSET_KEYS, type AssetKey } from './assets/manifest';
import { loadAsset, type LoadedModel } from './assets/loader';

const params = new URLSearchParams(location.search);
const filter = params.get('filter');
const single = params.get('key');
const close = params.get('close') === '1';
const showMarkers = params.get('markers') === '1' || !!single;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8fb4c4);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.35;
scene.add(new THREE.HemisphereLight(0xcfe3ee, 0x8a7458, 0.9));
const sun = new THREE.DirectionalLight(0xffe2b8, 2.6);
sun.position.set(-30, 40, 25);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.02;
scene.add(sun, sun.target);

const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.01, 2000);
const controls = new OrbitControls(camera, renderer.domElement);

const keys = ASSET_KEYS.filter((k) => {
  const e = MANIFEST[k];
  if (e.kind !== 'model' || e.category === 'anims') return false;
  if (single) return k === single;
  return !filter || e.category === filter;
});

const hud = document.getElementById('hud')!;
hud.innerHTML = ['characters', 'weapons', 'boats', 'props', 'buildings'].map((c) => `<a href="?filter=${c}">${c}</a>`).join('') + ` <span id="st">loading ${keys.length}…</span>`;

function label(text: string, sub: string): THREE.Sprite {
  const c = document.createElement('canvas'); c.width = 512; c.height = 96;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(16,19,21,0.78)'; g.fillRect(0, 0, 512, 96);
  g.fillStyle = '#efe7d6'; g.font = 'bold 34px Courier New, monospace'; g.textAlign = 'center'; g.fillText(text, 256, 42);
  g.fillStyle = '#d3a86c'; g.font = '24px Courier New, monospace'; g.fillText(sub, 256, 78);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false }));
  s.renderOrder = 10;
  return s;
}

const mixers: THREE.AnimationMixer[] = [];
const loaded: { key: AssetKey; m: LoadedModel; size: THREE.Vector3; box: THREE.Box3 }[] = [];

async function main() {
  const results = await Promise.allSettled(keys.map((k) => loadAsset(k)));
  results.forEach((r, i) => {
    if (r.status === 'rejected') { console.error('failed', keys[i], r.reason); return; }
    const m = r.value; m.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(m.root, true);
    if (m.entry.skinned) box.set(new THREE.Vector3(-0.5, 0, -0.3), new THREE.Vector3(0.5, 1.85, 0.3));
    loaded.push({ key: keys[i], m, size: box.getSize(new THREE.Vector3()), box });
  });
  // grid layout: rows by sorted size, gap relative to size
  const n = loaded.length;
  const cols = Math.max(1, Math.ceil(Math.sqrt(n * 1.6)));
  let x = 0, z = 0, rowDepth = 0, col = 0, maxX = 0;
  const gap = (s: THREE.Vector3) => Math.max(0.25, Math.max(s.x, s.z) * 0.35);
  for (const it of loaded) {
    const w = Math.max(it.size.x, 0.2), d = Math.max(it.size.z, 0.2);
    if (col >= cols) { col = 0; x = 0; z += rowDepth; rowDepth = 0; }
    const cx = x + w / 2 - (it.box.min.x + it.box.max.x) / 2;
    const cz = z + d / 2 - (it.box.min.z + it.box.max.z) / 2;
    const lift = it.m.entry.category === 'weapons' ? 0.25 - it.box.min.y : it.m.entry.category === 'boats' ? 0 : Math.max(0, -it.box.min.y);
    it.m.root.position.set(cx, lift, cz);
    scene.add(it.m.root);
    const tall = it.box.max.y + lift;
    const lb = label(it.key, it.m.entry.label);
    const ls = Math.max(0.35, Math.min(3.5, Math.max(w, it.size.y) * 0.55));
    lb.scale.set(ls, ls * 96 / 512, 1);
    lb.position.set(x + w / 2, tall + ls * 0.16 + 0.05, z + d / 2);
    scene.add(lb);
    if (it.m.entry.skinned && it.m.clips.length) {
      const mixer = new THREE.AnimationMixer(it.m.root);
      const clip = it.m.clip(params.get('clip') ?? 'idle') ?? it.m.clips[0];
      mixer.clipAction(clip).play();
      mixers.push(mixer);
    }
    if (showMarkers) for (const [name, o] of Object.entries(it.m.markers)) {
      const s = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.006, it.size.length() * 0.012), 10, 8), new THREE.MeshBasicMaterial({ color: name.startsWith('muzzle') ? 0xff3020 : name.startsWith('seat') || name.startsWith('driver') ? 0x20ff60 : 0xffd020, depthTest: false }));
      s.renderOrder = 11; o.add(s);
    }
    x += w + gap(it.size); maxX = Math.max(maxX, x); rowDepth = Math.max(rowDepth, d + gap(it.size)); col++;
  }
  const all = new THREE.Box3();
  for (const it of loaded) all.union(new THREE.Box3().setFromObject(it.m.root, true));
  const center = all.getCenter(new THREE.Vector3()); const size = all.getSize(new THREE.Vector3());
  // ground
  const groundSize = Math.max(size.x, size.z) * 3 + 10;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(groundSize, groundSize), new THREE.MeshStandardMaterial({ color: 0xcbb48e, roughness: 0.95 }));
  ground.rotation.x = -Math.PI / 2; ground.position.set(center.x, -0.001, center.z); ground.receiveShadow = true;
  scene.add(ground);
  if (filter === 'boats' || keys.some((k) => MANIFEST[k].category === 'boats')) {
    // translucent sea plane at y=0 cut, to check waterlines
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(groundSize, groundSize), new THREE.MeshStandardMaterial({ color: 0x1f6f7a, transparent: true, opacity: 0.55, roughness: 0.2 }));
    sea.rotation.x = -Math.PI / 2; sea.position.set(center.x, 0.0, center.z); scene.add(sea);
    ground.position.y = -3;
  }
  // camera framing
  const radius = Math.max(size.x, size.y, size.z) * 0.5 + 0.1;
  const yaw = THREE.MathUtils.degToRad(Number(params.get('yaw') ?? 35));
  const pitch = THREE.MathUtils.degToRad(Number(params.get('pitch') ?? 28));
  const dist = (radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2))) * (close ? 0.7 : 1.0);
  camera.position.set(center.x + Math.sin(yaw) * Math.cos(pitch) * dist, center.y + Math.sin(pitch) * dist, center.z + Math.cos(yaw) * Math.cos(pitch) * dist);
  controls.target.copy(center);
  camera.near = Math.max(0.005, dist / 500); camera.far = dist * 20; camera.updateProjectionMatrix();
  const sh = sun.shadow.camera as THREE.OrthographicCamera;
  const r = Math.max(size.x, size.z) * 0.8 + 2;
  sh.left = -r; sh.right = r; sh.top = r; sh.bottom = -r; sh.near = 0.1; sh.far = 400; sh.updateProjectionMatrix();
  sun.target.position.copy(center); sun.position.copy(center).add(new THREE.Vector3(-30, 40, 25).normalize().multiplyScalar(150));
  document.getElementById('st')!.textContent = `${loaded.length}/${keys.length} loaded`;
  for (const m of mixers) m.update(0.4);
  renderer.render(scene, camera);
  requestAnimationFrame(() => { (window as unknown as { __ready: boolean }).__ready = true; });
}

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  for (const m of mixers) m.update(dt);
  controls.update();
  renderer.render(scene, camera);
});
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
main().catch((e) => { console.error(e); (window as unknown as { __ready: boolean }).__ready = true; });
