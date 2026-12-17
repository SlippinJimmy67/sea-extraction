/**
 * OWNER: gameplay (first15). In-world highlight for whatever the E prompt points at, so a prompt never floats over
 * nothing: a thin warm outline (inverted hull of the container's own model) around loot / the stash, and a soft
 * ring on the ground for stations, seats and the vault. Subtle, gently pulsing, never on two things at once.
 */
import * as THREE from 'three';
import { loadAsset } from '../assets/loader';
import type { AssetKey } from '../assets/manifest';

const COLOR = 0xffe2b0;
const shellMat = new THREE.MeshBasicMaterial({ color: COLOR, side: THREE.BackSide, transparent: true, opacity: 0.4, depthWrite: false, fog: true });
const ringMat = new THREE.MeshBasicMaterial({ color: COLOR, transparent: true, opacity: 0.3, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });

export interface HighlightTarget { key: string; model?: AssetKey; x: number; y: number; z: number; yaw?: number; scale?: number; ring?: number; }

export class PromptHighlight {
  readonly root = new THREE.Group();
  private cur = '';
  private shells = new Map<AssetKey, Promise<THREE.Object3D | null>>();
  private shell: THREE.Object3D | null = null;
  private ring: THREE.Mesh;
  private t = 0;

  constructor() {
    this.root.name = 'prompt-highlight';
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.82, 1, 40).rotateX(-Math.PI / 2), ringMat);
    this.ring.visible = false; this.ring.renderOrder = 4; this.root.add(this.ring);
  }

  /** An outline shell built from the model: every mesh with the back-face material, pushed out along its normals. */
  private shellOf(key: AssetKey): Promise<THREE.Object3D | null> {
    let p = this.shells.get(key);
    if (!p) {
      p = loadAsset(key).then((m) => {
        const g = new THREE.Group();
        m.root.updateMatrixWorld(true);
        m.root.traverse((o) => {
          const mesh = o as THREE.Mesh; if (!mesh.isMesh) return;
          const geo = mesh.geometry.clone(); geo.applyMatrix4(mesh.matrixWorld);
          if (!geo.getAttribute('normal')) geo.computeVertexNormals();
          const pos = geo.getAttribute('position') as THREE.BufferAttribute, nor = geo.getAttribute('normal') as THREE.BufferAttribute;
          for (let i = 0; i < pos.count; i++) pos.setXYZ(i, pos.getX(i) + nor.getX(i) * 0.05, pos.getY(i) + nor.getY(i) * 0.05, pos.getZ(i) + nor.getZ(i) * 0.05);
          const sm = new THREE.Mesh(geo, shellMat); sm.renderOrder = 4; g.add(sm);
        });
        return g;
      }, () => null);
      this.shells.set(key, p);
    }
    return p;
  }

  /** Highlight `t` (or nothing). Cheap to call every frame with the same target. */
  set(t: HighlightTarget | null): void {
    const k = t ? `${t.key}|${t.x.toFixed(2)}|${t.z.toFixed(2)}` : '';
    if (k === this.cur) return;
    this.cur = k;
    this.shell?.removeFromParent(); this.shell = null; this.ring.visible = false;
    if (!t) return;
    if (t.model) {
      const want = k;
      this.shellOf(t.model).then((src) => {
        if (!src || this.cur !== want) return;
        const s = src.clone(); s.position.set(t.x, t.y, t.z); s.rotation.y = t.yaw ?? 0; s.scale.setScalar(t.scale ?? 1);
        this.root.add(s); this.shell = s;
      });
    } else {
      this.ring.position.set(t.x, t.y + 0.04, t.z); this.ring.scale.setScalar(t.ring ?? 0.6); this.ring.visible = true;
    }
  }

  update(dt: number): void {
    this.t += dt; const k = 0.5 + 0.5 * Math.sin(this.t * 3.2);
    shellMat.opacity = 0.45 + 0.2 * k; ringMat.opacity = 0.22 + 0.16 * k;
  }

  dispose(): void { this.root.removeFromParent(); }
}
