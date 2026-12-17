/**
 * cave4 — OWNER: cave worker. The Hollow's cave rock as a mesh (pure, three.js-free: runs in a Web Worker).
 *
 * The rock is the iso-surface of a 3D density built from the cave's 2.5D fields (shared/cave.ts: void distance dV,
 * floor F, ceiling C) and the mountain surface T (shared/world.ts sampleTopHeight):
 *    air  =  (inside the void, above the floor, below the ceiling)  or  above the mountain surface.
 * Surface nets on a 1 m (x, z) x 0.8 m (y) lattice, in chunks of CH x CH columns (one geometry each, frustum-culled).
 *  - The floor is exact (feet stand on what you see). Walls / ceilings only ever move *outward* (3D noise), so the
 *    camera, which the physics keeps inside the physical void, never sees through rock.
 *  - Faces of the mountain surface itself (the terrain's job) are dropped, except in a band around the places where
 *    the cave is open to the sky (mouths, ravine slot, shaft): there the terrain mesh has holes (terrainData.ts) and
 *    this mesh supplies the rim (pushed 12 cm down so the terrain wins wherever both exist).
 *  - Baked per vertex: lantern / fire / glow light with occlusion rays, sky + sun visibility near openings (rays),
 *    and cavity occlusion. The material (cave.ts) uses that instead of the scene's sky light.
 */
import { CAVE_GRID, CAVE_X0, CAVE_Z0, CAVE_NX, CAVE_NZ, CAVE_LIGHTS, type CaveLightKind } from '@shared/cave';
import { sampleTopHeight } from '@shared/world';

export const CH = 48;
const RY = 0.8;
const Y0 = -8;
/** Band (m) around sky openings where this mesh also draws the mountain surface (fills terrain-mesh holes). */
export const CAP_R = 9;
/** Wall offset: the rendered wall sits at dV ≈ -WALL_V minus outward noise. */
const WALL_V = 0.05;

export interface CaveChunk {
  pos: Float32Array; nor: Int8Array; lamp: Float32Array; aux: Uint8Array; idx: Uint32Array;
  /** Bounding sphere: x, y, z, r. */
  bs: [number, number, number, number];
}
export interface CaveMeshResult { chunks: CaveChunk[]; ms: number; tris: number; verts: number; }

// ───────────────────────── fields on the cave grid ─────────────────────────
const NX = CAVE_NX, NZ = CAVE_NZ;
const GDV = CAVE_GRID.dV, GF = CAVE_GRID.F, GC = CAVE_GRID.C;
let GT: Float32Array | null = null;     // mountain surface
let SKY: Uint8Array | null = null;      // open to the sky
let SKYD: Float32Array | null = null;   // distance (m) to the nearest open column
function prepare(): void {
  if (GT) return;
  GT = new Float32Array(NX * NZ); SKY = new Uint8Array(NX * NZ); SKYD = new Float32Array(NX * NZ);
  for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
    const k = j * NX + i; const T = sampleTopHeight(CAVE_X0 + i, CAVE_Z0 + j); GT[k] = T;
    SKY[k] = GDV[k] < 0.4 && GC[k] >= T - 0.5 ? 1 : 0;
  }
  // chamfer distance transform (3-4 metric, /3 = metres)
  const D = SKYD; const BIG = 1e6;
  for (let k = 0; k < D.length; k++) D[k] = SKY[k] ? 0 : BIG;
  for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
    const k = j * NX + i; let v = D[k];
    if (i > 0) v = Math.min(v, D[k - 1] + 1); if (j > 0) v = Math.min(v, D[k - NX] + 1);
    if (i > 0 && j > 0) v = Math.min(v, D[k - NX - 1] + 1.4142); if (i < NX - 1 && j > 0) v = Math.min(v, D[k - NX + 1] + 1.4142);
    D[k] = v;
  }
  for (let j = NZ - 1; j >= 0; j--) for (let i = NX - 1; i >= 0; i--) {
    const k = j * NX + i; let v = D[k];
    if (i < NX - 1) v = Math.min(v, D[k + 1] + 1); if (j < NZ - 1) v = Math.min(v, D[k + NX] + 1);
    if (i < NX - 1 && j < NZ - 1) v = Math.min(v, D[k + NX + 1] + 1.4142); if (i > 0 && j < NZ - 1) v = Math.min(v, D[k + NX - 1] + 1.4142);
    D[k] = v;
  }
}
let GEO: Float32Array | null = null;     // walking distance (m) through the void to the nearest open column
/**
 * Distance (m) from (x, z) to the nearest column open to the sky, measured through the cave (in plan, around the
 * rock, not through it): how far daylight is. Infinity-ish (1e6) outside the cave's grid.
 */
export function caveSkyDistance(x: number, z: number): number {
  prepare();
  if (!GEO) {
    // chamfer passes restricted to void columns, repeated until settled (the tunnels bend and loop)
    const D = GEO = new Float32Array(NX * NZ); const BIG = 1e6;
    for (let k = 0; k < D.length; k++) D[k] = SKY![k] ? 0 : BIG;
    const pass = (k: number, o: number, w: number): number => D[k + o] + w;
    for (let it = 0; it < 12; it++) {
      let changed = false;
      for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
        const k = j * NX + i; if (GDV[k] > 0.6 || SKY![k]) continue; let v = D[k];
        if (i > 0) v = Math.min(v, pass(k, -1, 1)); if (j > 0) v = Math.min(v, pass(k, -NX, 1));
        if (i > 0 && j > 0) v = Math.min(v, pass(k, -NX - 1, 1.4142)); if (i < NX - 1 && j > 0) v = Math.min(v, pass(k, -NX + 1, 1.4142));
        if (v < D[k]) { D[k] = v; changed = true; }
      }
      for (let j = NZ - 1; j >= 0; j--) for (let i = NX - 1; i >= 0; i--) {
        const k = j * NX + i; if (GDV[k] > 0.6 || SKY![k]) continue; let v = D[k];
        if (i < NX - 1) v = Math.min(v, pass(k, 1, 1)); if (j < NZ - 1) v = Math.min(v, pass(k, NX, 1));
        if (i < NX - 1 && j < NZ - 1) v = Math.min(v, pass(k, NX + 1, 1.4142)); if (i > 0 && j < NZ - 1) v = Math.min(v, pass(k, NX - 1, 1.4142));
        if (v < D[k]) { D[k] = v; changed = true; }
      }
      if (!changed) break;
    }
  }
  const i = Math.round(x - CAVE_X0), j = Math.round(z - CAVE_Z0);
  if (i < 0 || j < 0 || i >= NX || j >= NZ) return 1e6;
  return GEO[j * NX + i];
}

// bilinear sample of the 4 grids at (x, z) into fdv / ff / fc / ft
let fdv = 0, ff = 0, fc = 0, ft = 0;
function sample(x: number, z: number): void {
  let fx = x - CAVE_X0, fz = z - CAVE_Z0;
  if (!(fx >= 0 && fz >= 0 && fx < NX - 1 && fz < NZ - 1)) { fdv = 99; ff = -50; fc = -50; ft = sampleTopHeight(x, z); return; }
  const i = Math.floor(fx), j = Math.floor(fz); fx -= i; fz -= j; const k = j * NX + i;
  const w00 = (1 - fx) * (1 - fz), w10 = fx * (1 - fz), w01 = (1 - fx) * fz, w11 = fx * fz;
  fdv = GDV[k] * w00 + GDV[k + 1] * w10 + GDV[k + NX] * w01 + GDV[k + NX + 1] * w11;
  ff = GF[k] * w00 + GF[k + 1] * w10 + GF[k + NX] * w01 + GF[k + NX + 1] * w11;
  fc = GC[k] * w00 + GC[k + 1] * w10 + GC[k + NX] * w01 + GC[k + NX + 1] * w11;
  const T = GT!; ft = T[k] * w00 + T[k + 1] * w10 + T[k + NX] * w01 + T[k + NX + 1] * w11;
}

// cheap 3D value noise in [0, 1]
function hash3(i: number, j: number, k: number): number {
  let h = (i * 374761393 + j * 668265263 + k * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h & 0xffff) / 65535;
}
function vnoise(x: number, y: number, z: number): number {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  let fx = x - i, fy = y - j, fz = z - k; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
  const a = hash3(i, j, k), b = hash3(i + 1, j, k), c = hash3(i, j + 1, k), d = hash3(i + 1, j + 1, k);
  const e = hash3(i, j, k + 1), f = hash3(i + 1, j, k + 1), g = hash3(i, j + 1, k + 1), h = hash3(i + 1, j + 1, k + 1);
  const x0 = a + (b - a) * fx, x1 = c + (d - c) * fx, x2 = e + (f - e) * fx, x3 = g + (h - g) * fx;
  const y0 = x0 + (x1 - x0) * fy, y1 = x2 + (x3 - x2) * fy;
  return y0 + (y1 - y0) * fz;
}
/** Outward-only rock relief (0..1): knobbly at ~1.5 m, broad bulges at ~6 m, faint bedding (y-stretched). */
function relief(x: number, y: number, z: number): number {
  return vnoise(x * 0.18, y * 0.3, z * 0.18) * 0.55 + vnoise(x * 0.7 + 7.1, y * 0.9, z * 0.7 - 3.3) * 0.3 + vnoise(x * 0.05, y * 0.6, z * 0.05) * 0.15;
}

/** Air measure of the last density() call (>= 0: the air there is outside air, above the mountain surface). */
let lastA = 0;
/** Rock density at (x, y, z): > 0 solid, < 0 air. */
function density(x: number, y: number, z: number): number {
  sample(x, z);
  if (fdv > 6) { lastA = 99; return ft - y; } // deep in the rock: only the mountain surface
  const rl = relief(x, y, z);
  const dv = fdv + WALL_V - 0.6 * rl;
  const f = ff - y;
  const cv = fc + 0.9 * rl;
  const roof = Math.min(y - cv, ft - y);
  const a = Math.max(dv, f, roof);
  lastA = a;
  const t = ft - y;
  return a < t ? a : t;
}

// ───────────────────────── surface nets ─────────────────────────
const SUN = (() => { // shared GOLDEN_TOD sun (render/environment.ts sunFromTod(0.718))
  const dayT = (0.718 - 0.25) / 0.5; const elev = (62 * Math.PI / 180) * Math.sin(Math.PI * dayT); const az = (40 + 200 * dayT) * Math.PI / 180;
  const phi = Math.PI / 2 - elev; return [Math.sin(phi) * Math.sin(az), Math.cos(phi), Math.sin(phi) * Math.cos(az)];
})();

const LIGHT_COL: Record<CaveLightKind, [number, number, number]> = {
  lantern: [1.0, 0.58, 0.26], fire: [1.0, 0.46, 0.17], torch: [1.0, 0.5, 0.2], bio: [0.16, 0.72, 0.62],
};

/** Ray march through the density: true if it reaches `dist` (or open sky above the mountain) without hitting rock. */
function clearRay(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, dist: number, sky: boolean): boolean {
  let t = 0.25; let step = 0.45;
  while (t < dist) {
    const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
    const d = density(x, y, z);
    if (d > 0.02) return false;
    if (sky && lastA >= 0 && y > ft + 1.5) return true; // out above the mountain
    t += sky ? step : Math.max(0.35, Math.min(1.2, -d * 0.8));
    if (sky) step = Math.min(3, step * 1.12);
  }
  return true;
}

export function buildCaveMesh(): CaveMeshResult {
  const t0 = Date.now();
  prepare();
  const T = GT!, SD = SKYD!;
  // light spatial hash (16 m cells)
  const LH = new Map<number, number[]>();
  CAVE_LIGHTS.forEach((l, i) => {
    const r = l.range; for (let a = Math.floor((l.x - r) / 16); a <= Math.floor((l.x + r) / 16); a++) for (let b = Math.floor((l.z - r) / 16); b <= Math.floor((l.z + r) / 16); b++) {
      const k = a * 4096 + b; let arr = LH.get(k); if (!arr) LH.set(k, (arr = [])); arr.push(i);
    }
  });
  const chunks: CaveChunk[] = []; let tris = 0, verts = 0;
  const nci = Math.ceil((NX - 1) / CH), ncj = Math.ceil((NZ - 1) / CH);
  for (let cj = 0; cj < ncj; cj++) for (let ci = 0; ci < nci; ci++) {
    const i0 = ci * CH, j0 = cj * CH;
    // active? y range
    let ymin = Infinity, ymax = -Infinity;
    for (let j = j0 - 2; j <= j0 + CH + 2; j++) for (let i = i0 - 2; i <= i0 + CH + 2; i++) {
      if (i < 0 || j < 0 || i >= NX || j >= NZ) continue;
      const k = j * NX + i;
      if (GDV[k] < 3) { ymin = Math.min(ymin, GF[k] - 1.6); ymax = Math.max(ymax, Math.min(GC[k] + 2.2, T[k] + 1.6)); }
      if (SD[k] < CAP_R + 1) { ymin = Math.min(ymin, T[k] - 2); ymax = Math.max(ymax, T[k] + 1.6); }
    }
    if (ymin === Infinity) continue;
    const k0 = Math.max(0, Math.floor((ymin - Y0) / RY)), k1 = Math.ceil((ymax - Y0) / RY);
    const sx = CH + 3, sz = CH + 3, sy = k1 - k0 + 1; // samples i in [-1, CH+1]
    const D = new Float32Array(sx * sy * sz); const OUT = new Uint8Array(sx * sy * sz);
    const sidx = (a: number, b: number, c: number) => (c * sy + b) * sx + a; // a = x, b = y, c = z (local, +1 offset)
    for (let c = 0; c < sz; c++) for (let a = 0; a < sx; a++) {
      const x = CAVE_X0 + i0 + a - 1, z = CAVE_Z0 + j0 + c - 1;
      for (let b = 0; b < sy; b++) { const y = Y0 + (k0 + b) * RY; const v = density(x, y, z); const s = sidx(a, b, c); D[s] = v; OUT[s] = v < 0 && lastA >= 0 ? 1 : 0; }
    }
    // cell vertices (cells a in [0, CH+1], between samples a and a+1)
    const cx = CH + 2, cy = sy - 1, cz = CH + 2;
    const cell = new Int32Array(cx * cy * cz).fill(-1);
    const P: number[] = [];
    const E = [[0, 0, 0, 1, 0, 0], [0, 1, 0, 1, 1, 0], [0, 0, 1, 1, 0, 1], [0, 1, 1, 1, 1, 1], [0, 0, 0, 0, 1, 0], [1, 0, 0, 1, 1, 0], [0, 0, 1, 0, 1, 1], [1, 0, 1, 1, 1, 1], [0, 0, 0, 0, 0, 1], [1, 0, 0, 1, 0, 1], [0, 1, 0, 0, 1, 1], [1, 1, 0, 1, 1, 1]];
    for (let c = 0; c < cz; c++) for (let b = 0; b < cy; b++) for (let a = 0; a < cx; a++) {
      let mask = 0;
      for (let q = 0; q < 8; q++) if (D[sidx(a + (q & 1), b + ((q >> 1) & 1), c + ((q >> 2) & 1))] > 0) mask |= 1 << q;
      if (mask === 0 || mask === 255) continue;
      let px = 0, py = 0, pz = 0, n = 0;
      for (const e of E) {
        const da = D[sidx(a + e[0], b + e[1], c + e[2])], db = D[sidx(a + e[3], b + e[4], c + e[5])];
        if ((da > 0) === (db > 0)) continue;
        const t = da / (da - db);
        px += e[0] + (e[3] - e[0]) * t; py += e[1] + (e[4] - e[1]) * t; pz += e[2] + (e[5] - e[2]) * t; n++;
      }
      cell[(c * cy + b) * cx + a] = P.length / 3;
      P.push(CAVE_X0 + i0 + a - 1 + px / n, Y0 + (k0 + b + py / n) * RY, CAVE_Z0 + j0 + c - 1 + pz / n);
    }
    // quads on sign-changing edges owned by this chunk (lower sample in [0, CH) on x / z)
    const I: number[] = []; const used = new Uint8Array(P.length / 3);
    const cidx = (a: number, b: number, c: number) => (a < 0 || b < 0 || c < 0 || a >= cx || b >= cy || c >= cz ? -1 : cell[(c * cy + b) * cx + a]);
    const quad = (v0: number, v1: number, v2: number, v3: number, _ax: number, sign: number) => {
      if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return;
      // winding is topological: the four cells are listed counter-clockwise around the +axis edge, so the polygon
      // faces +axis; flip it when the air is on the - side. (Deciding it from one triangle's geometric normal
      // flipped whole skewed quads, which then got back-face culled: pin holes in the rock.)
      const d02 = (P[v0 * 3] - P[v2 * 3]) ** 2 + (P[v0 * 3 + 1] - P[v2 * 3 + 1]) ** 2 + (P[v0 * 3 + 2] - P[v2 * 3 + 2]) ** 2;
      const d13 = (P[v1 * 3] - P[v3 * 3]) ** 2 + (P[v1 * 3 + 1] - P[v3 * 3 + 1]) ** 2 + (P[v1 * 3 + 2] - P[v3 * 3 + 2]) ** 2;
      // diagonal: the shorter one, unless that folds a triangle against the face direction and the other doesn't
      const nAx = (a: number, b: number, c: number) => {
        const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
        const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
        return _ax === 0 ? uy * vz - uz * vy : _ax === 1 ? uz * vx - ux * vz : ux * vy - uy * vx;
      };
      const okA = Math.min(nAx(v0, v1, v2), nAx(v0, v2, v3)) > 0, okB = Math.min(nAx(v0, v1, v3), nAx(v1, v2, v3)) > 0;
      const useA = okA !== okB ? okA : d02 <= d13;
      let q = useA ? [v0, v1, v2, v0, v2, v3] : [v0, v1, v3, v1, v2, v3];
      if (sign < 0) q = [q[0], q[2], q[1], q[3], q[5], q[4]];
      for (const v of q) { I.push(v); used[v] = 1; }
    };
    for (let c = 1; c <= CH; c++) for (let b = 0; b < sy - 1; b++) for (let a = 1; a <= CH; a++) {
      const s0 = sidx(a, b, c); const d0 = D[s0];
      // +x edge
      { const s1 = sidx(a + 1, b, c); const d1 = D[s1];
        if ((d0 > 0) !== (d1 > 0)) {
          const airS = d0 > 0 ? s1 : s0; const air = d0 > 0 ? a + 1 : a;
          if (!OUT[airS] || SD[Math.min(NZ - 1, j0 + c - 1) * NX + Math.min(NX - 1, i0 + air - 1)] < CAP_R) {
            // cells sharing the edge: (a, b-1..b, c-1..c) in cell coords (cell a = between samples a, a+1)
            quad(cidx(a, b - 1, c - 1), cidx(a, b, c - 1), cidx(a, b, c), cidx(a, b - 1, c), 0, d0 > 0 ? 1 : -1);
          }
        } }
      // +y edge
      if (b + 1 < sy) { const s1 = sidx(a, b + 1, c); const d1 = D[s1];
        if ((d0 > 0) !== (d1 > 0)) {
          const airS = d0 > 0 ? s1 : s0;
          if (!OUT[airS] || SD[Math.min(NZ - 1, j0 + c - 1) * NX + Math.min(NX - 1, i0 + a - 1)] < CAP_R) {
            quad(cidx(a - 1, b, c - 1), cidx(a - 1, b, c), cidx(a, b, c), cidx(a, b, c - 1), 1, d0 > 0 ? 1 : -1);
          }
        } }
      // +z edge
      { const s1 = sidx(a, b, c + 1); const d1 = D[s1];
        if ((d0 > 0) !== (d1 > 0)) {
          const airS = d0 > 0 ? s1 : s0; const air = d0 > 0 ? c + 1 : c;
          if (!OUT[airS] || SD[Math.min(NZ - 1, j0 + air - 1) * NX + Math.min(NX - 1, i0 + a - 1)] < CAP_R) {
            quad(cidx(a - 1, b - 1, c), cidx(a, b - 1, c), cidx(a, b, c), cidx(a - 1, b, c), 2, d0 > 0 ? 1 : -1);
          }
        } }
    }
    if (!I.length) continue;
    // compact vertices
    const remap = new Int32Array(used.length).fill(-1); let nv = 0;
    for (let v = 0; v < used.length; v++) if (used[v]) remap[v] = nv++;
    const pos = new Float32Array(nv * 3), nor = new Int8Array(nv * 4), lamp = new Float32Array(nv * 3), aux = new Uint8Array(nv * 4);
    let bx0 = Infinity, by0 = Infinity, bz0 = Infinity, bx1 = -Infinity, by1 = -Infinity, bz1 = -Infinity;
    for (let v = 0; v < used.length; v++) {
      const o = remap[v]; if (o < 0) continue;
      let x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
      // normal: density gradient (points into the air)
      const h = 0.35;
      let gx = density(x - h, y, z) - density(x + h, y, z), gy = density(x, y - h, z) - density(x, y + h, z), gz = density(x, y, z - h) - density(x, y, z + h);
      const gl = Math.hypot(gx, gy, gz) || 1; gx /= gl; gy /= gl; gz /= gl;
      sample(x, z);
      // mountain-surface rim (only drawn where the terrain has holes): sit just under the terrain
      const cap = fdv > 0.6 && Math.abs(y - ft) < 0.7 && gy > 0.3;
      // continuous version for shading (a 0/1 flag interpolated over triangles made polygon patches of moss / rock)
      const capW = Math.max(0, Math.min(1, (1 - Math.abs(y - ft) / 1.2) * 1.6)) * Math.max(0, Math.min(1, (fdv - 0.1) / 0.8)) * Math.max(0, Math.min(1, (gy - 0.1) / 0.4));
      // every vertex of the mountain surface (outside the void) sits just under the terrain mesh, steep ones too:
      // the 0.8 m lattice puts iso-surface vertices up to ~0.5 m off the true surface, which poked through in patches
      if (fdv > 0.6 && Math.abs(y - ft) < 1.5) y = Math.min(y, ft) - 0.15;
      const sd = SD[Math.min(NZ - 1, Math.max(0, Math.round(z - CAVE_Z0))) * NX + Math.min(NX - 1, Math.max(0, Math.round(x - CAVE_X0)))];
      pos[o * 3] = x; pos[o * 3 + 1] = y; pos[o * 3 + 2] = z;
      nor[o * 4] = gx * 127; nor[o * 4 + 1] = gy * 127; nor[o * 4 + 2] = gz * 127;
      bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bz0 = Math.min(bz0, z); bx1 = Math.max(bx1, x); by1 = Math.max(by1, y); bz1 = Math.max(bz1, z);
      const ox = x + gx * 0.3, oy = y + gy * 0.3, oz = z + gz * 0.3;
      // cavity occlusion: how open the air is along the normal (two scales)
      const o1 = Math.max(0, Math.min(1, -density(x + gx * 0.8, y + gy * 0.8, z + gz * 0.8) / 0.8));
      const o2 = Math.max(0, Math.min(1, -density(x + gx * 2.4, y + gy * 2.4, z + gz * 2.4) / 2.4));
      const ao = cap ? 1 : Math.max(0.18, Math.min(1, 0.15 + 0.45 * o1 + 0.5 * o2));
      // lanterns, fires, glow pools
      let lr = 0, lg = 0, lb = 0;
      if (!cap) {
        const list = LH.get(Math.floor(x / 16) * 4096 + Math.floor(z / 16));
        if (list) for (const li of list) {
          const L = CAVE_LIGHTS[li]; let dx = L.x - ox, dy = L.y - oy, dz = L.z - oz; const d = Math.hypot(dx, dy, dz);
          if (d > L.range || d < 1e-3) continue; dx /= d; dy /= d; dz /= d;
          const ndl = gx * dx + gy * dy + gz * dz; const wrap = Math.max(0, ndl * 0.8 + 0.2);
          const win = 1 - (d / L.range) ** 2; const col = LIGHT_COL[L.kind];
          // bounce: a soft unshadowed glow around every light (lights the rock it can't see directly, a little)
          const ind = L.power * win * win * 1.1 / (d * d * 0.22 + 4) * (0.6 + 0.4 * wrap); // art6: tighter, so the rock between lamps falls dark
          lr += col[0] * ind; lg += col[1] * ind; lb += col[2] * ind;
          if (wrap <= 0) continue;
          const fall = L.power * win * win * 14 / (d * d * 0.7 + 3);
          if (fall * wrap < 0.004) continue;
          if (!clearRay(ox, oy, oz, dx, dy, dz, d - 0.5, false)) continue;
          lr += col[0] * fall * wrap; lg += col[1] * fall * wrap; lb += col[2] * fall * wrap;
        }
      }
      // sky + sun near the openings
      let sky = 0, sun = 0;
      if (cap) { sky = 1; sun = 1; }
      else if (sd < 42) {
        const K = 10; let acc = 0, wsum = 0;
        for (let q = 0; q < K; q++) {
          // spiral over the hemisphere around the normal, biased up
          const u = (q + 0.5) / K, phi = q * 2.39996;
          const r = Math.sqrt(u), ct = Math.sqrt(1 - u);
          // tangent frame
          const tx = Math.abs(gy) < 0.9 ? -gz : 1, ty = 0, tz = Math.abs(gy) < 0.9 ? gx : 0; const tl = Math.hypot(tx, ty, tz) || 1;
          const t1x = tx / tl, t1y = ty / tl, t1z = tz / tl;
          const b1x = gy * t1z - gz * t1y, b1y = gz * t1x - gx * t1z, b1z = gx * t1y - gy * t1x;
          let dx = gx * ct + (t1x * Math.cos(phi) + b1x * Math.sin(phi)) * r, dy = gy * ct + (t1y * Math.cos(phi) + b1y * Math.sin(phi)) * r, dz = gz * ct + (t1z * Math.cos(phi) + b1z * Math.sin(phi)) * r;
          dy = dy * 0.7 + 0.3; const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
          const w = Math.max(0.05, dy); wsum += w;
          if (clearRay(ox, oy, oz, dx, dy, dz, 90, true)) acc += w;
        }
        sky = acc / wsum;
        // daylight bounced in from the mouth: fades with distance from the opening
        sky = Math.max(sky, 0.3 * Math.exp(-sd / 9) * (0.5 + 0.5 * Math.max(0, gy)));
        const ns = gx * SUN[0] + gy * SUN[1] + gz * SUN[2];
        if (ns > 0 && sky > 0) sun = clearRay(ox, oy, oz, SUN[0], SUN[1], SUN[2], 140, true) ? 1 : 0;
      }
      lamp[o * 3] = lr * ao; lamp[o * 3 + 1] = lg * ao; lamp[o * 3 + 2] = lb * ao;
      aux[o * 4] = Math.round(ao * 255); aux[o * 4 + 1] = Math.round(Math.min(1, sky) * 255); aux[o * 4 + 2] = Math.round(sun * 255);
      aux[o * 4 + 3] = Math.round(Math.max(cap ? 0.85 : 0, capW) * 255);
    }
    const idx = new Uint32Array(I.length); for (let q = 0; q < I.length; q++) idx[q] = remap[I[q]];
    const cxm = (bx0 + bx1) / 2, cym = (by0 + by1) / 2, czm = (bz0 + bz1) / 2;
    chunks.push({ pos, nor, lamp, aux, idx, bs: [cxm, cym, czm, Math.hypot(bx1 - cxm, by1 - cym, bz1 - czm)] });
    tris += idx.length / 3; verts += nv;
  }
  return { chunks, ms: Date.now() - t0, tris, verts };
}
