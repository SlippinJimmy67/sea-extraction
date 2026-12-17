/**
 * OWNER: terrain worker.
 * Instanced vegetation, rocks, driftwood & seaweed from shared/scatter.ts, plus client-only grass tufts
 * generated in cells around the camera. One InstancedMesh per (kind, variant, LOD, material part);
 * instance buffers are re-filled with distance culling + LOD selection when the camera moves.
 */
import * as THREE from 'three';
import { getScatter, inClearing, SCATTER_VARIANTS, type ScatterItem, type ScatterKind } from '@shared/scatter';
import { sampleTopHeight as sampleHeight, surfaceAt } from '@shared/world'; // cave4: the mountain surface (not cave floors)
import { caveSkyOpenNear } from '@shared/sim/caveRoof'; // cave4
import { hash2 } from '@shared/rng';
import { Noise2D } from '@shared/noise';
import { buildModel, grassTuft, vegMaterials, vegUniforms, type Part } from './vegetationMeshes';

/** [hi-LOD distance, max draw distance, far-model distance] per kind (m). */
const RANGES: Record<ScatterKind, [number, number, number?]> = {
  palm: [110, 1100, 330], jungle_tree: [95, 1100, 300], mangrove: [80, 700], bush: [60, 260], fern: [38, 85],
  beach_rock: [45, 260], boulder: [80, 700], driftwood: [50, 200], seaweed: [70, 70],
};

interface Batch { meshes: THREE.InstancedMesh[]; cap: number; count: number; }
interface Group { kind: ScatterKind; variant: number; items: ScatterItem[]; mats: Float32Array; cols: Float32Array; hi: Batch; lo: Batch; far: Batch | null; }

function makeBatch(parts: Part[], cap: number, root: THREE.Object3D, name: string): Batch {
  const meshes = parts.map((p) => {
    const m = new THREE.InstancedMesh(p.geometry, p.material, Math.max(1, cap));
    m.count = 0; m.frustumCulled = false; m.castShadow = p.shadow; m.receiveShadow = true; m.name = name;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, cap) * 3), 3); m.instanceColor.setUsage(THREE.DynamicDrawUsage);
    root.add(m); return m;
  });
  return { meshes, cap, count: 0 };
}

export interface VegetationSystem { group: THREE.Group; update(dt: number, camera: THREE.Camera): void; }

export function createVegetation(): VegetationSystem {
  const root = new THREE.Group(); root.name = 'vegetation';
  vegMaterials();
  const items = getScatter();
  const groups: Group[] = [];
  const tint = new THREE.Color(), gtmp = new THREE.Color(); const grove = new Noise2D(771); const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3();
  for (const kind of Object.keys(SCATTER_VARIANTS) as ScatterKind[]) {
    for (let v = 0; v < SCATTER_VARIANTS[kind]; v++) {
      const its = items.filter((i) => i.kind === kind && i.variant === v);
      if (!its.length) continue;
      const model = buildModel(kind, v);
      const mats = new Float32Array(its.length * 16);
      const cols = new Float32Array(its.length * 3);
      its.forEach((it, k) => {
        // per-instance tint: foliage hue/value variation, rocks & wood brightness variation
        const h1 = hash2(k, 11, v + kind.length), h2 = hash2(k, 12, v);
        const foliage = kind === 'jungle_tree' || kind === 'palm' || kind === 'bush' || kind === 'fern' || kind === 'mangrove';
        if (foliage) {
          tint.setRGB(0.86 + h1 * 0.3, 0.9 + h1 * 0.18 - h2 * 0.08, 0.78 + h2 * 0.22).multiplyScalar(0.85 + h2 * 0.3); if (h1 > 0.9) tint.setRGB(1.25, 1.12, 0.7);
          // grove-scale tone (neighbouring trees share a hue: olive stands vs. dark blue-green stands), ±8 % per tree
          const gv = grove.fbm(it.x * 0.012, it.z * 0.012, 2);
          tint.multiply(gtmp.setRGB(1 + gv * 0.16, 1 + gv * 0.06, 1 - gv * 0.2));
          if (kind === 'jungle_tree' || kind === 'bush') tint.multiplyScalar(0.86);
        }
        else if (kind === 'boulder' && h2 < 0.45 && (it.island === 'hollow' || it.island === 'lighthouse' || it.island === 'fort')) tint.setRGB(2.15, 0.85 + h1 * 0.3, 0.8 + h1 * 0.35); // grey basalt
        else tint.setScalar(0.85 + h1 * 0.3);
        tint.toArray(cols, k * 3);
        // palms lean along yaw (model leans to +x); others random yaw, slight tilt for rocks/driftwood
        e.set(0, -it.rot, 0);
        if (kind === 'beach_rock' || kind === 'boulder') e.set((hash2(k, 1, v) - 0.5) * 0.3, -it.rot, (hash2(k, 2, v) - 0.5) * 0.3);
        if (kind === 'jungle_tree' || kind === 'mangrove' || kind === 'bush') e.set((hash2(k, 1, v) - 0.5) * 0.14, -it.rot, (hash2(k, 2, v) - 0.5) * 0.14);
        q.setFromEuler(e);
        const sc = it.scale; s.set(sc, sc * (kind === 'jungle_tree' || kind === 'palm' ? 0.9 + hash2(k, 3, v) * 0.25 : 1), sc);
        // seaweed never breaks the surface: blades (≤ 2.6 m tall at scale 1) end ≥ 0.6 m under the still waterline
        if (kind === 'seaweed') s.y = Math.max(0.05, Math.min(sc, (-it.y - 0.6) / 2.6));
        p.set(it.x, it.y, it.z);
        m4.compose(p, q, s).toArray(mats, k * 16);
      });
      const name = `${kind}_${v}`;
      groups.push({ kind, variant: v, items: its, mats, cols, hi: makeBatch(model.hi, its.length, root, name), lo: makeBatch(model.lo, its.length, root, name + '_lo'),
        far: model.far ? makeBatch(model.far, its.length, root, name + '_far') : null });
    }
  }

  // ── grass tufts in 24 m cells around the camera
  const GCELL = 24, GRANGE = 58, GCAP = 26000;
  const grassGeo = [grassTuft(1), grassTuft(2)];
  const grassMeshes = grassGeo.map((g, i) => {
    const m = new THREE.InstancedMesh(g, vegMaterials().grass, GCAP); m.count = 0; m.frustumCulled = false; m.receiveShadow = true; m.name = 'grass' + i;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(GCAP * 3), 3); root.add(m); return m;
  });
  const grassNoise = new Noise2D(9311);
  const grassCells = new Map<string, Float32Array>(); // per cell: [x,y,z,yaw,scale,r,g,b,variant] * n
  const meadow = new THREE.Color(0.82, 0.8, 0.74), dry = new THREE.Color(1.15, 0.98, 0.72), lush = new THREE.Color(0.66, 0.76, 0.6);
  const tc = new THREE.Color();
  function grassCell(ci: number, cj: number): Float32Array {
    const key = ci + ',' + cj; const c = grassCells.get(key); if (c) return c;
    const out: number[] = []; const step = 1.1;
    // cheap reject: whole cell under water / no island
    const cx = (ci + 0.5) * GCELL, cz = (cj + 0.5) * GCELL;
    const s0 = surfaceAt(cx, cz);
    if (s0.island && s0.shore > -GCELL) {
      for (let j = 0; j < GCELL / step; j++) for (let i = 0; i < GCELL / step; i++) {
        const gi = ci * 100 + i, gj = cj * 100 + j;
        const r0 = hash2(gi, gj, 7), r1 = hash2(gi, gj, 8), r2 = hash2(gi, gj, 9);
        const x = ci * GCELL + (i + r0) * step, z = cj * GCELL + (j + r1) * step;
        const h = sampleHeight(x, z); if (h < 1.25) continue;
        if (inClearing(x, z, -0.3)) continue;
        if (Math.abs(x) < 200 && Math.abs(z) < 130 && caveSkyOpenNear(x, z, 1.5)) continue; // cave4: not over a cave opening
        const sl = Math.hypot(sampleHeight(x + 1, z) - sampleHeight(x - 1, z), sampleHeight(x, z + 1) - sampleHeight(x, z - 1)) / 2;
        if (sl > 0.75) continue;
        const sf = surfaceAt(x, z);
        const beach = h < 2.3; // sparse dune grass on the upper beach
        let dens = beach ? 0.18 * Math.max(0, (h - 1.25) / 1.05) : 0.75 - sf.jungle * 0.45 - sf.rocky * 0.35;
        dens *= 1 - sf.path * 0.95;
        // clumped: dense patches and bare ground from smooth noise (not a hashed 5 m grid)
        const patch = Math.min(1, Math.max(0, 0.5 + grassNoise.fbm(x * 0.09, z * 0.09, 3) * 1.3));
        dens *= Math.pow(patch, 1.6) * 1.5;
        if (r2 > dens) continue;
        tc.copy(beach ? dry : meadow).lerp(lush, sf.jungle * 0.6 + sf.marsh * 0.3).lerp(dry, (1 - patch) * 0.3);
        out.push(x, h - 0.05, z, r0 * Math.PI * 2, (beach ? 0.8 : 0.75) + r1 * 0.7 + sf.marsh * 0.4, tc.r, tc.g, tc.b, r2 < dens * 0.5 ? 0 : 1);
      }
    }
    const arr = new Float32Array(out); grassCells.set(key, arr);
    if (grassCells.size > 400) { const first = grassCells.keys().next().value; if (first !== undefined) grassCells.delete(first); }
    return arr;
  }

  const cam = new THREE.Vector3(), last = new THREE.Vector3(1e9, 0, 0); let timer = 0;
  const lastGrass = new THREE.Vector3(1e9, 0, 0);
  function refill() {
    for (const g of groups) {
      const [hiD, maxD, farD] = RANGES[g.kind];
      const hi2 = hiD * hiD, max2 = maxD * maxD, far2 = g.far && farD ? farD * farD : Infinity;
      let nh = 0, nl = 0, nf = 0;
      const hiArr = g.hi.meshes[0].instanceMatrix.array as Float32Array; const loArr = g.lo.meshes[0].instanceMatrix.array as Float32Array;
      const hiCol = g.hi.meshes[0].instanceColor!.array as Float32Array; const loCol = g.lo.meshes[0].instanceColor!.array as Float32Array;
      const farArr = g.far ? g.far.meshes[0].instanceMatrix.array as Float32Array : null; const farCol = g.far ? g.far.meshes[0].instanceColor!.array as Float32Array : null;
      for (let k = 0; k < g.items.length; k++) {
        const it = g.items[k]; const dx = it.x - cam.x, dz = it.z - cam.z, dy = (it.y - cam.y) * 0.5;
        const d2 = dx * dx + dz * dz + dy * dy;
        if (d2 > max2) continue;
        if (d2 < hi2) { hiArr.set(g.mats.subarray(k * 16, k * 16 + 16), nh * 16); hiCol.set(g.cols.subarray(k * 3, k * 3 + 3), nh * 3); nh++; }
        else if (d2 > far2 && farArr && farCol) { farArr.set(g.mats.subarray(k * 16, k * 16 + 16), nf * 16); farCol.set(g.cols.subarray(k * 3, k * 3 + 3), nf * 3); nf++; }
        else { loArr.set(g.mats.subarray(k * 16, k * 16 + 16), nl * 16); loCol.set(g.cols.subarray(k * 3, k * 3 + 3), nl * 3); nl++; }
      }
      const batches: [Batch, number][] = [[g.hi, nh], [g.lo, nl]]; if (g.far) batches.push([g.far, nf]);
      for (const [b, n] of batches) {
        b.count = n;
        b.meshes.forEach((m, i) => {
          if (i > 0) {
            (m.instanceMatrix.array as Float32Array).set((b.meshes[0].instanceMatrix.array as Float32Array).subarray(0, n * 16));
            (m.instanceColor!.array as Float32Array).set((b.meshes[0].instanceColor!.array as Float32Array).subarray(0, n * 3));
          }
          m.count = n; m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, n * 16); m.instanceMatrix.needsUpdate = true;
          const ic = m.instanceColor!; ic.clearUpdateRanges(); ic.addUpdateRange(0, n * 3); ic.needsUpdate = true;
          m.visible = n > 0;
        });
      }
    }
  }
  function refillGrass() {
    const ci0 = Math.floor((cam.x - GRANGE) / GCELL), ci1 = Math.floor((cam.x + GRANGE) / GCELL);
    const cj0 = Math.floor((cam.z - GRANGE) / GCELL), cj1 = Math.floor((cam.z + GRANGE) / GCELL);
    const counts = [0, 0];
    const far = cam.y > 160; // no grass from high up
    if (!far) for (let cj = cj0; cj <= cj1; cj++) for (let ci = ci0; ci <= ci1; ci++) {
      const arr = grassCell(ci, cj);
      for (let k = 0; k < arr.length; k += 9) {
        const dx = arr[k] - cam.x, dz = arr[k + 2] - cam.z; if (dx * dx + dz * dz > GRANGE * GRANGE) continue;
        const v = arr[k + 8]; const m = grassMeshes[v]; const n = counts[v]; if (n >= GCAP) continue;
        e.set(0, arr[k + 3], 0); q.setFromEuler(e); const sc = arr[k + 4]; s.set(sc, sc, sc); p.set(arr[k], arr[k + 1], arr[k + 2]);
        m4.compose(p, q, s); m.setMatrixAt(n, m4); tc.setRGB(arr[k + 5], arr[k + 6], arr[k + 7]); m.setColorAt(n, tc);
        counts[v] = n + 1;
      }
    }
    grassMeshes.forEach((m, i) => {
      m.count = counts[i]; m.visible = counts[i] > 0;
      m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, counts[i] * 16); m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) { m.instanceColor.clearUpdateRanges(); m.instanceColor.addUpdateRange(0, counts[i] * 3); m.instanceColor.needsUpdate = true; }
    });
  }

  return {
    group: root,
    update(dt, camera) {
      vegUniforms.uTime.value += dt;
      camera.getWorldPosition(cam);
      timer += dt;
      if (cam.distanceToSquared(last) > 16 || timer > 1.0) { refill(); last.copy(cam); timer = 0; }
      if (cam.distanceToSquared(lastGrass) > 25) { refillGrass(); lastGrass.copy(cam); }
    },
  };
}
