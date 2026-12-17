/**
 * OWNER: perf6. Scene-level culling / LOD that works on the built scene graph (no changes in the owners' builders):
 *
 *  - Skinned characters: the asset loader turns frustum culling off for every SkinnedMesh (bind-pose bounds are
 *    unreliable), so every pirate on every island was skinned and drawn, twice with the shadow pass, from anywhere on
 *    the map (~12 k triangles per body part). Here each one gets a padded bounding sphere taken from its posed
 *    vertices, frustum culling back on, and a distance cut-off (`charRange`, per preset) through layer 0 (so game code
 *    toggling `visible` is never overridden).
 *  - Static POI clusters: the merged "big" location meshes (a whole island's houses / walls / rig in one mesh per
 *    material) are seen from across the map at full detail. Far LODs are made by vertex clustering (snap to a grid,
 *    drop collapsed triangles; shares the vertex buffers, only a new index buffer) in idle time and swapped in by
 *    distance from the mesh's bounds.
 *  - Map-wide merged meshes (the outer ring's homesteads + cays share one mesh per material, so no part of it was
 *    ever culled): split into ~300 m spatial chunks (child meshes sharing the vertex buffers, own index + bounds), so
 *    frustum culling, the far LODs and (for the "small" props cluster) a distance cut-off work per chunk.
 */
import * as THREE from 'three';

const SKIP_TOP = new Set(['pois', 'vegetation', 'terrain', 'cave', 'ocean', 'sky']);

export interface CullSettings { charRange: number; lodBias: number }

// ───────────────────────── skinned characters ─────────────────────────
/**
 * play7: + detail / shadow distance cuts. A body is ~18 draws (body, boots, shirt, eyes, brows, beard, sash, belt
 * pouches, buckle, knots, weapon parts) and was drawn again in the shadow pass; 14 pirates on boats alongside were
 * ~700 draws at open sea. Now: tiny lit pieces (eyes, brows, buckles, pouches, small weapon / boat bits) stop at
 * DETAIL_R × lodBias, and characters + their attachments stop casting shadows past SHADOW_R (layers stay with
 * `charRange`, so game code toggling `visible` is never overridden).
 */
const DETAIL_R = 34, SHADOW_R = 30, TINY = 0.13;
const DETAIL_NAME = /Eye|Brow|Lash|Teeth|Tongue/i;
interface Tracked { m: THREE.Mesh; char: boolean; tiny: boolean; shadow: boolean }
export class SkinnedCuller {
  private seen = new WeakSet<THREE.Object3D>();
  private list: Tracked[] = [];
  private scanT = 0;
  private v = new THREE.Vector3();
  culledCount = 0;
  detailCulled = 0; // play7
  constructor(private scene: THREE.Scene, public settings: CullSettings) {}

  update(dt: number, camera: THREE.Camera): void {
    this.scanT -= dt;
    if (this.scanT <= 0) { this.scanT = 1; this.scan(); }
    const r2 = this.settings.charRange * this.settings.charRange; const cp = camera.position;
    const d2Detail = (DETAIL_R * this.settings.lodBias) ** 2, d2Shadow = SHADOW_R * SHADOW_R;
    let culled = 0, detail = 0; let w = 0;
    for (let i = 0; i < this.list.length; i++) {
      const t = this.list[i]; const m = t.m;
      if (!m.parent) continue; // disposed
      this.list[w++] = t;
      const e = m.matrixWorld.elements; this.v.set(e[12], e[13], e[14]);
      const d2 = this.v.distanceToSquared(cp);
      const far = (t.char && d2 > r2) || (t.tiny && d2 > d2Detail);
      if (far) { if (m.layers.isEnabled(0)) m.layers.disable(0); if (t.char && d2 > r2) culled++; else detail++; } else if (!m.layers.isEnabled(0)) m.layers.enable(0);
      if (t.shadow && t.char) { const cs = d2 < d2Shadow; if (m.castShadow !== cs) m.castShadow = cs; }
    }
    this.list.length = w; this.culledCount = culled; this.detailCulled = detail;
  }

  private scan(): void {
    for (const top of this.scene.children) {
      if (SKIP_TOP.has(top.name) || top.name === 'bases') continue;
      top.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || this.seen.has(m)) return;
        if ((m as THREE.SkinnedMesh).isSkinnedMesh) {
          const sm = m as THREE.SkinnedMesh;
          this.seen.add(m);
          try {
            sm.updateMatrixWorld(true);
            sm.computeBoundingSphere(); // posed vertices, mesh space
            const bs = sm.boundingSphere!;
            if (!Number.isFinite(bs.radius) || bs.radius <= 0) return;
            bs.radius *= 1.6; // animation reach (arms up, crouch, lean) + attached props
            sm.frustumCulled = true;
          } catch { return; }
          this.list.push({ m, char: true, tiny: DETAIL_NAME.test(m.name), shadow: m.castShadow });
          return;
        }
        // rigid pieces: bone attachments (weapons, outfit bits) follow the character; tiny lit bits anywhere
        if ((m as THREE.InstancedMesh).isInstancedMesh || Array.isArray(m.material) || !(m.material as THREE.MeshStandardMaterial).isMeshStandardMaterial) return;
        const g = m.geometry; if (!g?.attributes?.position) return;
        if (!g.boundingSphere) g.computeBoundingSphere();
        if (!g.boundingSphere || !Number.isFinite(g.boundingSphere.radius)) return;
        this.seen.add(m);
        m.updateMatrixWorld(true);
        let onBone = false; for (let a = m.parent; a && !onBone; a = a.parent) if ((a as THREE.Bone).isBone) onBone = true;
        const tiny = g.boundingSphere.radius * m.matrixWorld.getMaxScaleOnAxis() < TINY;
        if (!onBone && !tiny) return;
        this.list.push({ m, char: onBone, tiny, shadow: m.castShadow });
      });
    }
  }
}

// ───────────────────────── static mesh far LODs ─────────────────────────
/** Vertex clustering: new index buffer over the same vertex attributes. Returns null if it saves too little. */
export function clusterIndex(geo: THREE.BufferGeometry, cell: number): THREE.BufferAttribute | null {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const n = pos.count; const idx = geo.index;
  const rep = new Int32Array(n); const map = new Map<number, number>();
  const inv = 1 / cell; const K = 65536;
  for (let i = 0; i < n; i++) {
    const ix = Math.floor(pos.getX(i) * inv) + K, iy = Math.floor(pos.getY(i) * inv) + K, iz = Math.floor(pos.getZ(i) * inv) + K;
    const key = (ix * 131072 + iy) * 131072 + iz;
    const r = map.get(key);
    if (r === undefined) { map.set(key, i); rep[i] = i; } else rep[i] = r;
  }
  const triCount = (idx ? idx.count : n) / 3;
  const out = n > 65535 ? new Uint32Array(triCount * 3) : new Uint16Array(triCount * 3);
  let k = 0;
  for (let t = 0; t < triCount; t++) {
    const a = rep[idx ? idx.getX(t * 3) : t * 3], b = rep[idx ? idx.getX(t * 3 + 1) : t * 3 + 1], c = rep[idx ? idx.getX(t * 3 + 2) : t * 3 + 2];
    if (a === b || b === c || a === c) continue;
    out[k++] = a; out[k++] = b; out[k++] = c;
  }
  if (k > triCount * 3 * 0.8) return null;
  return new THREE.BufferAttribute(out.slice(0, k), 1);
}

interface LodEntry { mesh: THREE.Mesh; levels: { geo: THREE.BufferGeometry; dist: number }[]; base: THREE.BufferGeometry; center: THREE.Vector3; radius: number; cur: number; cullAt: number }

/** Split an indexed / non-indexed geometry's triangles into `cell`-sized XZ buckets (by centroid). */
function splitByCell(geo: THREE.BufferGeometry, cell: number): THREE.BufferAttribute[] {
  const pos = geo.attributes.position as THREE.BufferAttribute; const idx = geo.index;
  const tri = (idx ? idx.count : pos.count) / 3; const big = pos.count > 65535;
  const buckets = new Map<number, number[]>();
  for (let t = 0; t < tri; t++) {
    const a = idx ? idx.getX(t * 3) : t * 3, b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3, cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
    const key = (Math.floor(cx / cell) + 512) * 1024 + Math.floor(cz / cell) + 512;
    let l = buckets.get(key); if (!l) { l = []; buckets.set(key, l); }
    l.push(a, b, c);
  }
  return [...buckets.values()].map((l) => new THREE.BufferAttribute(big ? new Uint32Array(l) : new Uint16Array(l), 1));
}

/** play7: bounds over the vertices the index uses (the chunk's own), not the whole shared position buffer. */
function indexedBounds(g: THREE.BufferGeometry): void {
  const pos = g.attributes.position as THREE.BufferAttribute; const idx = g.index!; const box = new THREE.Box3(); const v = new THREE.Vector3();
  for (let i = 0; i < idx.count; i++) box.expandByPoint(v.fromBufferAttribute(pos, idx.getX(i)));
  g.boundingBox = box; const sp = new THREE.Sphere(); box.getCenter(sp.center);
  let r2 = 0; for (let i = 0; i < idx.count; i++) r2 = Math.max(r2, sp.center.distanceToSquared(v.fromBufferAttribute(pos, idx.getX(i))));
  sp.radius = Math.sqrt(r2); g.boundingSphere = sp;
}

export class StaticLod {
  private entries: LodEntry[] = [];
  private queue: { mesh: THREE.Mesh; cells: [number, number][] }[] = [];
  private t = 0;
  trisSaved = 0;
  constructor(public settings: CullSettings) {}

  /** Register large static meshes under `root` (call once it is built). Clustering runs in idle slices. */
  add(root: THREE.Object3D, minTris = 12000): void {
    root.updateMatrixWorld(true);
    const found: THREE.Object3D[] = []; root.traverse((o) => found.push(o)); // (split() adds children while we go)
    found.forEach((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || (m as THREE.InstancedMesh).isInstancedMesh || (m as THREE.SkinnedMesh).isSkinnedMesh || Array.isArray(m.material)) return;
      const g = m.geometry; if (!g.attributes.position || g.groups.length > 1 || g.morphAttributes.position) return;
      const tris = (g.index ? g.index.count : g.attributes.position.count) / 3;
      if (!g.boundingSphere) g.computeBoundingSphere();
      const r = g.boundingSphere!.radius * m.matrixWorld.getMaxScaleOnAxis();
      if (r > 320 && tris >= 200) { this.split(m); return; } // play7: map-wide meshes split whatever their size
      if (tris < minTris) return;
      // [cell size m, distance from the bounds m]
      this.queue.push({ mesh: m, cells: [[0.7, 110], [2.2, 380]] });
    });
    this.pump();
  }

  /** Map-wide mesh → child chunk meshes (the parent keeps its visibility / transform, draws nothing itself). */
  private split(m: THREE.Mesh): void {
    const base = m.geometry;
    const small = /_small$/.test(m.name);
    // play7: small-prop clusters in 150 m cells (was 300 m: a cell's bounds reached ~420 m, so every sandbag and
    // crate of the nearest cays was drawn, twice with shadows, from anywhere near them), culled past 220 m × bias
    const parts = splitByCell(base, small ? 150 : 300);
    if (parts.length < 2) return;
    for (const index of parts) {
      const g = new THREE.BufferGeometry();
      for (const [k, a] of Object.entries(base.attributes)) g.setAttribute(k, a);
      g.setIndex(index); indexedBounds(g); // play7: computeBoundingSphere() reads every vertex of the shared buffer → map-wide bounds
      const c = new THREE.Mesh(g, m.material);
      c.name = m.name + '_chunk'; c.castShadow = m.castShadow; c.receiveShadow = m.receiveShadow; c.renderOrder = m.renderOrder;
      c.matrixAutoUpdate = false; c.updateMatrix(); m.add(c); c.updateMatrixWorld(true);
      c.userData.perfCullAt = small ? 220 : 0; // small props: gone past ~220 m (× lod bias)
      if (index.count / 3 >= 3000) this.queue.push({ mesh: c, cells: [[0.7, 110], [2.2, 380]] });
      else this.track(c, []);
    }
    const empty = new THREE.BufferGeometry(); empty.setAttribute('position', base.attributes.position); empty.setDrawRange(0, 0);
    empty.boundingSphere = base.boundingSphere;
    m.geometry = empty; this.chunked++;
  }
  chunked = 0;
  get entryCount(): number { return this.entries.length; }

  private track(m: THREE.Mesh, levels: LodEntry['levels']): void {
    const base = m.geometry; if (!base.boundingSphere) base.computeBoundingSphere();
    const c = base.boundingSphere!.center.clone().applyMatrix4(m.matrixWorld);
    const s = m.matrixWorld.getMaxScaleOnAxis();
    this.entries.push({ mesh: m, levels, base, center: c, radius: base.boundingSphere!.radius * s, cur: -1, cullAt: (m.userData.perfCullAt as number) || 0 });
  }

  private pumping = false;
  /** Resolves when every queued LOD is built (worked off in ≤ 12 ms slices between frames). */
  idle: Promise<void> = Promise.resolve();
  private pump(): void {
    if (this.pumping || !this.queue.length) return;
    this.pumping = true;
    this.idle = new Promise<void>((done) => {
      const slice = () => {
        const t0 = performance.now();
        while (this.queue.length && performance.now() - t0 < 12) this.build(this.queue.shift()!);
        if (this.queue.length) setTimeout(slice, 0); else { this.pumping = false; done(); }
      };
      setTimeout(slice, 0);
    });
  }

  private build(job: { mesh: THREE.Mesh; cells: [number, number][] }): void {
    const m = job.mesh; const base = m.geometry;
    if (!base.boundingSphere) base.computeBoundingSphere();
    const levels: LodEntry['levels'] = [];
    for (const [cell, dist] of job.cells) {
      const index = clusterIndex(base, cell); if (!index) continue;
      const g = new THREE.BufferGeometry();
      for (const [k, a] of Object.entries(base.attributes)) g.setAttribute(k, a);
      g.setIndex(index); g.boundingSphere = base.boundingSphere; g.boundingBox = base.boundingBox;
      levels.push({ geo: g, dist });
    }
    if (levels.length || m.userData.perfCullAt) this.track(m, levels);
  }

  update(dt: number, camera: THREE.Camera): void {
    this.t -= dt; if (this.t > 0) return; this.t = 0.2;
    const bias = this.settings.lodBias; let saved = 0;
    for (const e of this.entries) {
      if (e.mesh.geometry !== e.base && !e.levels.some((l) => l.geo === e.mesh.geometry)) continue; // owner swapped it
      const d = Math.max(0, camera.position.distanceTo(e.center) - e.radius);
      if (e.cullAt) { const vis = d < e.cullAt * bias; if (e.mesh.visible !== vis) e.mesh.visible = vis; }
      let lv = -1;
      for (let i = 0; i < e.levels.length; i++) if (d > e.levels[i].dist * bias) lv = i;
      if (lv !== e.cur) { e.cur = lv; e.mesh.geometry = lv < 0 ? e.base : e.levels[lv].geo; }
      if (lv >= 0) saved += (e.base.index ? e.base.index.count : e.base.attributes.position.count) / 3 - e.levels[lv].geo.index!.count / 3;
    }
    this.trisSaved = saved;
  }
}
