/**
 * OWNER: asset worker. Loads manifest assets with caching.
 *
 * - `loadAsset(key)` resolves to a fresh instance each call (`root` is a Group wrapping the glTF scene with the
 *   manifest transform applied). Skinned models are cloned with SkeletonUtils so each instance animates on its own.
 *   Animation clips (from the model or its shared `animLib`) are shared between instances (clips are immutable).
 * - `preload(keys, onProgress)` warms the cache.
 * - `getAudioBuffer(key, ctx?)` decodes once per AudioContext.
 *
 * Conventions (see manifest.ts header): 1 unit = 1 m, +Y up, models face +Z.
 */
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { MANIFEST, type AssetKey, type AssetEntry } from './manifest';

THREE.Cache.enabled = true; // shared texture files are fetched once

const BASE = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? './';
export function assetUrl(entry: AssetEntry): string { return BASE.replace(/\/?$/, '/') + entry.url; }

const gltfLoader = new GLTFLoader();
const gltfCache = new Map<string, Promise<GLTF>>();
const audioRaw = new Map<string, Promise<ArrayBuffer>>();
const audioDecoded = new WeakMap<BaseAudioContext, Map<string, Promise<AudioBuffer>>>();
const texCache = new Map<string, Promise<THREE.Texture>>();

export interface LoadedModel {
  key: AssetKey;
  entry: AssetEntry;
  /** Wrapper group (manifest scale/offset/rotation applied to its single child). Add this to the scene. */
  root: THREE.Group;
  /** Animation clips: from the model itself, else from its shared animation library. */
  clips: THREE.AnimationClip[];
  /** Named marker nodes baked into procedural models (muzzle, grip, seat_driver, ...). */
  markers: Record<string, THREE.Object3D>;
  /** Convenience: clip by semantic name (entry.clips map) or raw clip name. */
  clip(name: string): THREE.AnimationClip | undefined;
}

function loadGltf(url: string): Promise<GLTF> {
  let p = gltfCache.get(url);
  if (!p) {
    p = gltfLoader.loadAsync(url);
    p.catch(() => gltfCache.delete(url));
    gltfCache.set(url, p);
  }
  return p;
}

export function getEntry(key: AssetKey): AssetEntry { return MANIFEST[key]; }

/** Load (cached) and instantiate a model asset. */
export async function loadAsset(key: AssetKey): Promise<LoadedModel> {
  const entry = MANIFEST[key];
  if (!entry) throw new Error(`unknown asset key ${key}`);
  if (entry.kind !== 'model') throw new Error(`asset ${key} is ${entry.kind}, not a model`);
  const libKey = entry.animLib;
  const [gltf, lib] = await Promise.all([
    loadGltf(assetUrl(entry)),
    libKey ? loadGltf(assetUrl(MANIFEST[libKey as AssetKey])) : Promise.resolve(undefined),
  ]);
  // kit files hold several assets as named top-level nodes
  const src = entry.node ? gltf.scene.getObjectByName(entry.node) : gltf.scene;
  if (!src) throw new Error(`asset ${key}: node ${entry.node} not found`);
  const inst = (entry.skinned ? SkeletonUtils.clone(src) : src.clone(true)) as THREE.Object3D;
  inst.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; if ((m as THREE.SkinnedMesh).isSkinnedMesh) m.frustumCulled = false; }
  });
  inst.scale.setScalar(entry.scale);
  inst.position.set(entry.offset[0], entry.offset[1], entry.offset[2]);
  inst.rotation.y = entry.rotationY;
  const root = new THREE.Group();
  root.name = key;
  root.add(inst);
  const clips = gltf.animations.length ? gltf.animations : (lib?.animations ?? []);
  const markers: Record<string, THREE.Object3D> = {};
  inst.traverse((o) => { if (entry.markers?.includes(o.name)) markers[o.name] = o; });
  const clipMap = entry.clips ?? {};
  return {
    key, entry, root, clips, markers,
    clip: (name: string) => THREE.AnimationClip.findByName(clips, clipMap[name] ?? name) ?? undefined,
  };
}

/** Load a texture asset (cached, shared instance). */
export function getTexture(key: AssetKey): Promise<THREE.Texture> {
  const entry = MANIFEST[key];
  if (entry.kind !== 'texture') return Promise.reject(new Error(`asset ${key} is not a texture`));
  let p = texCache.get(key);
  if (!p) {
    p = new THREE.TextureLoader().loadAsync(assetUrl(entry)).then((t) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      if (/_diff\./.test(entry.url)) t.colorSpace = THREE.SRGBColorSpace;
      return t;
    });
    texCache.set(key, p);
  }
  return p;
}

function fetchAudio(key: AssetKey): Promise<ArrayBuffer> {
  let p = audioRaw.get(key);
  if (!p) {
    p = fetch(assetUrl(MANIFEST[key])).then((r) => { if (!r.ok) throw new Error(`audio ${key}: HTTP ${r.status}`); return r.arrayBuffer(); });
    p.catch(() => audioRaw.delete(key));
    audioRaw.set(key, p);
  }
  return p;
}

let defaultCtx: AudioContext | undefined;
/** The AudioContext used when none is passed (created lazily; resume it on a user gesture). */
export function getAudioContext(): AudioContext { return (defaultCtx ??= new AudioContext()); }

/** Decoded audio buffer for an audio asset, decoded once per context. Works with THREE.AudioListener's context. */
export function getAudioBuffer(key: AssetKey, ctx: BaseAudioContext = getAudioContext()): Promise<AudioBuffer> {
  const entry = MANIFEST[key];
  if (entry.kind !== 'audio') return Promise.reject(new Error(`asset ${key} is not audio`));
  let m = audioDecoded.get(ctx);
  if (!m) { m = new Map(); audioDecoded.set(ctx, m); }
  let p = m.get(key);
  if (!p) {
    // decodeAudioData detaches its input, so decode a copy
    p = fetchAudio(key).then((buf) => ctx.decodeAudioData(buf.slice(0)));
    m.set(key, p);
  }
  return p;
}

/** Warm the cache for a set of keys (models, audio, textures). Failures are reported, not thrown. */
export async function preload(keys: readonly AssetKey[], onProgress?: (done: number, total: number, key: AssetKey) => void): Promise<AssetKey[]> {
  let done = 0; const failed: AssetKey[] = [];
  await Promise.all(keys.map(async (key) => {
    const e = MANIFEST[key];
    try {
      if (e.kind === 'model') { await loadGltf(assetUrl(e)); if (e.animLib) await loadGltf(assetUrl(MANIFEST[e.animLib as AssetKey])); }
      else if (e.kind === 'audio') await fetchAudio(key);
      else await getTexture(key);
    } catch (err) { console.warn('[assets] preload failed', key, err); failed.push(key); }
    onProgress?.(++done, keys.length, key);
  }));
  return failed;
}

/** All keys of a category, e.g. keysOf('weapons'). */
export function keysOf(category: AssetEntry['category']): AssetKey[] {
  return (Object.keys(MANIFEST) as AssetKey[]).filter((k) => MANIFEST[k].category === category);
}
