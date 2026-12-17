/**
 * OWNER: gameplay worker. World props for loot: containers (crates, chests, barrels...), loot sacks (bob on the
 * swell when floating), and the stash chest at your homestead. Models come from the asset manifest.
 */
import * as THREE from 'three';
import { loadAsset } from '../assets/loader';
import type { AssetKey } from '../assets/manifest';
import type { LootableView } from '@shared/protocol';
import { lootProvider } from '@shared/sim/lootSpots';
import { waveHeight } from '@shared/waves';
import { POI_PIECES } from '@shared/pois';
import type { HighlightTarget } from './highlight';

/** first15: the POI piece drawn at a placed loot spot / the stash (for its outline). */
let pieceAt: Map<string, { rotY: number; scale: number; key: string }> | null = null;
function placedPiece(x: number, z: number): { rotY: number; scale: number; key: string } | undefined {
  if (!pieceAt) { pieceAt = new Map(); for (const p of POI_PIECES) pieceAt.set(`${p.x.toFixed(1)},${p.z.toFixed(1)}`, { rotY: p.rotY, scale: p.scale, key: p.key }); }
  return pieceAt.get(`${x.toFixed(1)},${z.toFixed(1)}`);
}

export const MODEL: Record<LootableView['kind'], AssetKey> = {
  crate_wood: 'crate_wood', crate_military: 'crate_military', chest: 'chest', crate_ammo: 'crate_ammo', barrel: 'barrel', toolbox: 'toolbox', sack: 'loot_sack',
  driftwood: 'driftwood_pile', // econ5: beach driftwood pile (shared/extraLoot.ts); first15: bleached-log model
};

/** Loot spots whose prop the world layout (shared/pois.ts) already places. */
let placed: Set<string> | null = null;
function placedAt(x: number, z: number): boolean {
  placed ??= new Set(lootProvider().lootSpots().filter((s) => s.placed).map((s) => `${s.x.toFixed(2)},${s.z.toFixed(2)}`));
  return placed.has(`${x.toFixed(2)},${z.toFixed(2)}`);
}

const LOOT_CULL = 150; // play7

interface Prop { view: LootableView; obj: THREE.Group; model: THREE.Object3D | null; empty: boolean; }

export class LootView {
  readonly root = new THREE.Group();
  private props = new Map<number, Prop>();
  private stash: THREE.Group | null = null;
  private home = '';

  constructor() { this.root.name = 'loot'; }

  /** Show the stash chest of your homestead. */
  setHome(home: string): void {
    if (home === this.home) return;
    this.home = home;
    this.stash?.removeFromParent(); this.stash = null;
    const st = lootProvider().stashPoints().find((s) => s.home === home); if (!st || st.placed) return; // the world layout draws it
    const g = new THREE.Group(); g.position.set(st.x, st.y, st.z); g.rotation.y = st.yaw + Math.PI; this.root.add(g); this.stash = g;
    loadAsset('chest').then((m) => { m.root.scale.setScalar(1.25); g.add(m.root); }, () => {});
    // A lantern post marks it from the water.
    loadAsset('lantern_post').then((m) => { m.root.position.set(1.1, 0, 0.3); g.add(m.root); }, () => {});
  }

  sync(list: Map<number, LootableView>): void {
    for (const [id, p] of this.props) if (!list.has(id)) { p.obj.removeFromParent(); this.props.delete(id); }
    for (const v of list.values()) {
      let p = this.props.get(v.id);
      if (!p) {
        const obj = new THREE.Group(); this.root.add(obj);
        p = { view: v, obj, model: null, empty: false };
        this.props.set(v.id, p);
        const key = v.kind === 'crate_ammo' && v.empty ? 'crate_ammo_open' : MODEL[v.kind];
        const pp = p;
        // the world layout already draws POI caches
        if (v.kind === 'sack' || !placedAt(v.x, v.z)) loadAsset(key).then((m) => { if (pp.obj.parent) { pp.model = m.root; pp.obj.add(m.root); this.applyEmpty(pp); } }, () => {});
      }
      p.view = v;
      p.obj.position.set(v.x, v.y, v.z); p.obj.rotation.y = v.yaw;
      // polish5: a dropped gear sack sits beside the body (not on top of it), and sacks dropped on the same spot
      // (a target dummy dying again and again) fan out instead of merging into one lumpy blob.
      if (v.kind === 'sack' && v.y > 0.3) { const a = v.id * 2.399; p.obj.position.x += Math.cos(a) * 0.75; p.obj.position.z += Math.sin(a) * 0.75; }
      if (p.empty !== v.empty) { p.empty = v.empty; this.applyEmpty(p); }
    }
  }

  /** first15: outline target for a lootable (its drawn model and pose), or null. */
  highlightOf(id: number): HighlightTarget | null {
    const p = this.props.get(id); if (!p) return null;
    const v = p.view; const key = v.kind === 'crate_ammo' && v.empty ? 'crate_ammo_open' : MODEL[v.kind];
    if (v.kind !== 'sack' && placedAt(v.x, v.z)) {
      const pc = placedPiece(v.x, v.z);
      return { key: `loot${id}`, model: (pc?.key ?? key) as AssetKey, x: v.x, y: v.y, z: v.z, yaw: pc?.rotY ?? v.yaw, scale: pc?.scale ?? 1 };
    }
    return { key: `loot${id}`, model: key, x: p.obj.position.x, y: p.obj.position.y, z: p.obj.position.z, yaw: p.obj.rotation.y };
  }
  /** first15: outline target for your stash chest. */
  stashHighlight(): HighlightTarget | null {
    const st = lootProvider().stashPoints().find((s) => s.home === this.home); if (!st) return null;
    if (!st.placed) return { key: 'stash', model: 'chest', x: st.x, y: st.y, z: st.z, yaw: st.yaw + Math.PI, scale: 1.25 };
    const pc = placedPiece(st.x, st.z);
    return { key: 'stash', model: (pc?.key ?? 'chest') as AssetKey, x: st.x, y: st.y, z: st.z, yaw: pc?.rotY ?? st.yaw, scale: pc?.scale ?? 1 };
  }

  /** Emptied containers read as searched: slightly sunk / darker (sacks just vanish server-side). */
  private applyEmpty(p: Prop): void {
    if (!p.model) return;
    p.model.traverse((o) => {
      const m = o as THREE.Mesh; if (!m.isMesh) return;
      const mat = m.material as THREE.MeshStandardMaterial;
      if (!m.userData.baseColor) { m.material = mat.clone(); m.userData.baseColor = (m.material as THREE.MeshStandardMaterial).color?.clone(); }
      const c = m.userData.baseColor as THREE.Color | undefined;
      if (c) (m.material as THREE.MeshStandardMaterial).color.copy(c).multiplyScalar(p.empty ? 0.55 : 1);
    });
  }

  /** play7: hide props beyond LOOT_CULL m of the camera (each crate/barrel is 2–6 draws; ~4 px tall at 150 m). */
  private cullT = 0;
  update(t: number, cam?: THREE.Vector3): void {
    if (cam && (this.cullT += 1) % 10 === 1) {
      const R2 = LOOT_CULL * LOOT_CULL;
      for (const p of this.props.values()) { const dx = p.obj.position.x - cam.x, dz = p.obj.position.z - cam.z; p.obj.visible = dx * dx + dz * dz < R2; }
      if (this.stash) { const dx = this.stash.position.x - cam.x, dz = this.stash.position.z - cam.z; this.stash.visible = dx * dx + dz * dz < R2 * 2; }
    }
    for (const p of this.props.values()) {
      if (p.view.kind !== 'sack' || p.view.y > 0.3) continue;
      // Floating sack: ride the swell, roll a little.
      const h = waveHeight(p.view.x, p.view.z, t);
      if (h > p.view.y - 0.5) { p.obj.position.y = h - 0.25; p.obj.rotation.z = Math.sin(t * 1.3 + p.view.id) * 0.12; p.obj.rotation.x = Math.cos(t * 1.1 + p.view.id) * 0.1; }
    }
  }

  dispose(): void { this.root.removeFromParent(); }
}
