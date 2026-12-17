/**
 * OWNER: gameplay (first15). Camera-only collision for thin dressing that has no sim collider (timber braces and
 * lintels, rig cross-braces): capsules in model space per asset key, placed with every POI piece that uses it, and a
 * ray test the third-person boom runs against (CameraCollider). Bullets and movement are unaffected.
 */
import * as THREE from 'three';
import { POI_PIECES } from '@shared/pois';
import type { CameraCollider } from './cameraRig';

type Seg = [number, number, number, number, number, number, number]; // ax ay az bx by bz r
/** Model-space capsules (match tools/assets/proc/pois.mjs). */
const PROXIES: Record<string, Seg[]> = {
  timber_frame: [[-1.2, 0, 0, -1.2, 4.2, 0, 0.15], [1.2, 0, 0, 1.2, 4.2, 0, 0.15], [-1.45, 4.0, 0, 1.45, 4.0, 0, 0.16], [-1.2, 0.5, 0.05, 1.2, 3.7, 0.05, 0.09]],
  rig_brace: [[-9, 0.5, 0, 9, 9.5, 0, 0.4], [-9, 9.5, 0, 9, 0.5, 0, 0.4], [-9, 0.5, 0, 9, 0.5, 0, 0.47]],
};

interface Cap { a: THREE.Vector3; b: THREE.Vector3; r: number; }
const CELL = 16;
const key = (i: number, j: number) => (i + 4096) * 8192 + (j + 4096);

/** Ray (origin o, unit dir d) vs capsule; distance or -1 (Inigo Quilez, capsule intersection). */
function rayCapsule(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, c: Cap): number {
  const bax = c.b.x - c.a.x, bay = c.b.y - c.a.y, baz = c.b.z - c.a.z;
  const oax = ox - c.a.x, oay = oy - c.a.y, oaz = oz - c.a.z;
  const baba = bax * bax + bay * bay + baz * baz, bard = bax * dx + bay * dy + baz * dz, baoa = bax * oax + bay * oay + baz * oaz;
  const rdoa = dx * oax + dy * oay + dz * oaz, oaoa = oax * oax + oay * oay + oaz * oaz;
  const a = baba - bard * bard, b = baba * rdoa - baoa * bard, cc = baba * oaoa - baoa * baoa - c.r * c.r * baba;
  const h = b * b - a * cc;
  if (h >= 0 && a > 1e-9) {
    const t = (-b - Math.sqrt(h)) / a; const y = baoa + t * bard;
    if (y > 0 && y < baba) return t;
    const ocx = y <= 0 ? oax : ox - c.b.x, ocy = y <= 0 ? oay : oy - c.b.y, ocz = y <= 0 ? oaz : oz - c.b.z;
    const bb = dx * ocx + dy * ocy + dz * ocz, c2 = ocx * ocx + ocy * ocy + ocz * ocz - c.r * c.r; const h2 = bb * bb - c2;
    if (h2 > 0) return -bb - Math.sqrt(h2);
  }
  return -1;
}

export function cameraProxyCollider(): CameraCollider {
  const grid = new Map<number, Cap[]>();
  const m = new THREE.Matrix4(); const e = new THREE.Euler(); const q = new THREE.Quaternion();
  for (const p of POI_PIECES) {
    const segs = PROXIES[p.key]; if (!segs) continue;
    m.compose(new THREE.Vector3(p.x, p.y, p.z), q.setFromEuler(e.set(p.rotX ?? 0, p.rotY, p.rotZ ?? 0, 'YXZ')), new THREE.Vector3(p.scale, p.scale * (p.sy ?? 1), p.scale));
    for (const s of segs) {
      const c: Cap = { a: new THREE.Vector3(s[0], s[1], s[2]).applyMatrix4(m), b: new THREE.Vector3(s[3], s[4], s[5]).applyMatrix4(m), r: s[6] * p.scale };
      const x0 = Math.min(c.a.x, c.b.x) - c.r, x1 = Math.max(c.a.x, c.b.x) + c.r, z0 = Math.min(c.a.z, c.b.z) - c.r, z1 = Math.max(c.a.z, c.b.z) + c.r;
      for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++) for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) {
        const k = key(i, j); let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(c);
      }
    }
  }
  const seen = new Set<Cap>();
  return {
    raycast: (ox, oy, oz, dx, dy, dz, maxD) => {
      let best: number | null = null; seen.clear();
      const ex = ox + dx * maxD, ez = oz + dz * maxD;
      for (let j = Math.floor(Math.min(oz, ez) / CELL); j <= Math.floor(Math.max(oz, ez) / CELL); j++) for (let i = Math.floor(Math.min(ox, ex) / CELL); i <= Math.floor(Math.max(ox, ex) / CELL); i++) {
        for (const c of grid.get(key(i, j)) ?? []) {
          if (seen.has(c)) continue; seen.add(c);
          const t = rayCapsule(ox, oy, oz, dx, dy, dz, c);
          if (t >= 0 && t <= maxD && (best === null || t < best)) best = t;
        }
      }
      return best;
    },
  };
}
