/**
 * OWNER: environment-art worker.
 * Procedural rock geometry for the `@` POI pieces (sea arch, sea stacks, outcrops, rubble, tunnel vault).
 * Pure three.js + shared noise (no DOM), so it can run in a worker or offline.
 */
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MarchingCubes } from 'three/examples/jsm/objects/MarchingCubes.js';
import { Noise2D } from '@shared/noise';
import { mulberry32 } from '@shared/rng';

const nz = new Noise2D(9137);
function finishRock(g: THREE.BufferGeometry, tone: (p: THREE.Vector3, i: number) => [number, number, number]): THREE.BufferGeometry {
  g.computeVertexNormals();
  const p = g.attributes.position as THREE.BufferAttribute; const col = new Float32Array(p.count * 3); const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const [r, gg, b] = tone(v, i); col[i * 3] = r; col[i * 3 + 1] = gg; col[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'color'].includes(name)) g.deleteAttribute(name);
  return g;
}
/** Planar fracture cuts on a convex-ish blob (vertices pushed onto cut planes). */
function fracture(p: THREE.BufferAttribute, planes: [THREE.Vector3, number][], centre = new THREE.Vector3()): void {
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).sub(centre);
    for (const [n, off] of planes) { const t = v.dot(n); if (t > off) v.addScaledVector(n, (off - t) * 0.9); }
    v.add(centre); p.setXYZ(i, v.x, v.y, v.z);
  }
}
/**
 * Iso-surface of a signed-distance function sampled on a grid (marching cubes), rescaled to `lo..hi` (local metres).
 * Used for the big organic rock forms (sea arch, sea stacks) that heightfields and blobs can't make.
 */
function sdfMesh(res: number, lo: [number, number, number], hi: [number, number, number], sdf: (x: number, y: number, z: number) => number, maxPoly = 120000): THREE.BufferGeometry {
  const mc = new MarchingCubes(res, new THREE.MeshBasicMaterial(), false, false, maxPoly);
  mc.isolation = 0;
  const f = mc.field as Float32Array;
  for (let k = 0; k < res; k++) for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
    const x = lo[0] + ((hi[0] - lo[0]) * i) / (res - 1), y = lo[1] + ((hi[1] - lo[1]) * j) / (res - 1), z = lo[2] + ((hi[2] - lo[2]) * k) / (res - 1);
    f[k * res * res + j * res + i] = -sdf(x, y, z); // MarchingCubes: inside where field > isolation
  }
  mc.update();
  const n = mc.count; const src = mc.positionArray as Float32Array; const pos = new Float32Array(n * 3);
  // MarchingCubes maps grid index i -> (i - res/2)/(res/2) in [-1, 1]; undo that, then map to the box
  for (let v = 0; v < n; v++) for (let a = 0; a < 3; a++) {
    const g = (src[v * 3 + a] + 1) * (res / 2); pos[v * 3 + a] = lo[a] + ((hi[a] - lo[a]) * g) / (res - 1);
  }
  mc.geometry.dispose();
  let g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g = mergeVertices(g, 1e-3);
  // art6: MarchingCubes already emits outward (CCW) faces for this sign convention. The old flip turned every SDF rock
  // inside out: from outside you saw the far inner wall (wrong shading, ghost "roots" at the arch feet), and from
  // inside the sea tunnel its walls were culled, so the terrain behind showed through as black flaps.
  return g;
}
/** Cheap 3D value noise from three 2D slices. */
function n3(x: number, y: number, z: number): number { return (nz.noise(x, y) + nz.noise(y + 31.7, z) + nz.noise(z - 17.3, x + 5.1)) / 3; }
function fbm3(x: number, y: number, z: number, oct = 3): number { let a = 1, f = 1, sum = 0, w = 0; for (let o = 0; o < oct; o++) { sum += n3(x * f, y * f, z * f) * a; w += a; a *= 0.5; f *= 2.03; } return sum / w; }

/**
 * Sea stack, unit radius ~1, height 2 (y 0..2, base sunk below 0): wide at the foot, leaning, cut by a few vertical
 * joint planes, irregular broken top. No horizontal banding (the old strata ledges read as stacked tyres).
 */
function stackGeo(seed: number): THREE.BufferGeometry {
  const r = mulberry32(seed);
  const lean = (r() - 0.5) * 0.5, leanZ = (r() - 0.5) * 0.3, ph = r() * 50;
  const joints = Array.from({ length: 4 }, () => { const a = r() * Math.PI * 2; return [Math.cos(a), Math.sin(a), 0.72 + r() * 0.22] as [number, number, number]; });
  const topY = 1.75 + r() * 0.2;
  const g = sdfMesh(32, [-2.2, -0.4, -2.2], [2.2, 2.4, 2.2], (x, y, z) => {
    const t = Math.max(0, Math.min(1, y / 2));
    const cx = x - lean * t * t * 1.4, cz = z - leanZ * t;
    const a = Math.atan2(cz, cx);
    const rad = (1.25 - 0.55 * Math.pow(t, 1.1)) * (1 + 0.22 * nz.noise(Math.cos(a) * 1.6 + ph, Math.sin(a) * 1.6 + y * 0.9) + 0.08 * nz.noise(a * 3 + ph, y * 3));
    let d = Math.hypot(cx, cz) - rad;
    for (const [jx, jz, off] of joints) d = Math.max(d, cx * jx + cz * jz - off * rad);
    // broken top: a tilted, notched cap
    const top = topY + (cx * 0.14 - cz * 0.08) + nz.noise(cx * 1.2 + ph, cz * 1.2) * 0.05;
    d = Math.max(d, y - top);
    d += fbm3(x * 1.7 + ph, y * 1.1, z * 1.7) * 0.14 * (1 - 0.6 * Math.max(0, Math.min(1, (y - topY + 0.4) / 0.4)));
    return d;
  }, 40000);
  return finishRock(g, (q) => {
    const wet = q.y < 0.25 ? 0.55 : 1; // dark wet foot, a bit of guano/salt on the top
    return [2.1 + nz.noise(q.x * 2 + ph, q.y * 3) * 0.15, q.y > topY - 0.15 ? 0.7 : 0.12, wet];
  });
}
/** Outcrop: fractured blob, unit radius 1, y 0..1 (sunk at the base), grey basalt. */
function blobGeo(seed: number, basalt: boolean): THREE.BufferGeometry {
  const r = mulberry32(seed);
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, 3); g.deleteAttribute('uv'); g.deleteAttribute('normal'); g = mergeVertices(g);
  const p = g.attributes.position as THREE.BufferAttribute; const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i); const d = 1 + nz.fbm(v.x * 1.4 + seed, v.y * 1.4 + v.z, 3) * 0.22;
    v.multiplyScalar(d); p.setXYZ(i, v.x, v.y * 0.6 + 0.45 + v.x * 0.15, v.z);
  }
  fracture(p, Array.from({ length: 8 }, () => [new THREE.Vector3(r() - 0.5, (r() - 0.2) * 0.9, r() - 0.5).normalize(), 0.55 + r() * 0.3] as [THREE.Vector3, number]), new THREE.Vector3(0, 0.45, 0));
  return finishRock(g, (q) => [basalt ? 2.15 : 0.95, q.y > 0.7 ? 1 : 0.3, 1]);
}
/**
 * Outcrop / crag, unit radius ~1, y 0..1 (base sunk below 0): a blocky jointed mass (2-3 dominant joint sets cut it
 * into slabs and steps) with a slanted top, not a smooth dome.
 */
function outcropGeo(seed: number, basalt: boolean): THREE.BufferGeometry {
  const r = mulberry32(seed); const ph = r() * 40;
  const cuts = Array.from({ length: 7 }, () => { const a = r() * Math.PI * 2, e = (r() - 0.3) * 0.9; return [Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e), 0.5 + r() * 0.3] as [number, number, number, number]; });
  const tilt = [(r() - 0.5) * 0.5, (r() - 0.5) * 0.4];
  const g = sdfMesh(26, [-1.5, -0.4, -1.5], [1.5, 1.4, 1.5], (x, y, z) => {
    const yy = (y - 0.35) / 0.8;
    let d = Math.hypot(x, yy * 0.9, z) - 1.0;
    for (const [nx, ny, nz2, off] of cuts) d = Math.max(d, x * nx + yy * ny + z * nz2 - off);
    d = Math.max(d, y - (0.95 + x * tilt[0] + z * tilt[1]));
    // stepped joints: a soft terrace every ~0.3 units along one tilted axis (broken by noise, not regular bands)
    d += Math.max(0, Math.sin((y + x * 0.3) * 18 + nz.noise(x * 3 + ph, z * 3) * 3)) * 0.025;
    return d + fbm3(x * 2.2 + ph, y * 2.2, z * 2.2) * 0.12;
  }, 30000);
  return finishRock(g, (q) => [basalt ? 2.15 : 0.95, q.y > 0.7 ? 1 : 0.3, 1]);
}
/**
 * Rubble pile (unit radius ~1, ≤ 0.6 high): fallen dressed stones (chamfered blocks, some broken in half) heaped
 * on a low mound of rubble chips; reads as collapsed masonry, not as smooth boulders.
 */
function rubbleGeo(seed: number): THREE.BufferGeometry {
  const r = mulberry32(seed); const parts: THREE.BufferGeometry[] = [];
  const mound = blobGeo(seed * 7, false); mound.scale(1.05, 0.32, 0.95); mound.translate(0, -0.12, 0); for (const n of Object.keys(mound.attributes)) if (n !== 'position') mound.deleteAttribute(n); parts.push(mound);
  for (let k = 0; k < 16; k++) {
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 0.95; const x = Math.cos(a) * d, z = Math.sin(a) * d;
    const w = 0.22 + r() * 0.22, h = 0.12 + r() * 0.1, l = (r() < 0.3 ? 0.18 : 0.34) + r() * 0.2;
    let b: THREE.BufferGeometry = new THREE.BoxGeometry(w, h, l, 2, 1, 2); b.deleteAttribute('uv'); b.deleteAttribute('normal'); b = mergeVertices(b);
    const p = b.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) * (0.9 + r() * 0.2), p.getY(i) * (0.9 + r() * 0.2), p.getZ(i) * (0.9 + r() * 0.2)); // worn, not machined
    const top = 0.2 * (1 - d) + 0.06;
    b.rotateX((r() - 0.5) * 0.9); b.rotateZ((r() - 0.5) * 0.9); b.rotateY(r() * 6.28);
    b.translate(x, top + (r() - 0.3) * 0.12, z); parts.push(b);
  }
  const merged = mergeGeometries(parts.map((g) => g.index ? g.toNonIndexed() : g))!;
  // cave4: indexed like every other rock form, so it can merge into the same POI bucket (mixed buckets failed to merge)
  { const seq = new Uint32Array(merged.attributes.position.count); for (let i = 0; i < seq.length; i++) seq[i] = i; merged.setIndex(new THREE.BufferAttribute(seq, 1)); }
  return finishRock(merged, (q) => [1.05 + nz.noise(q.x * 3, q.z * 3) * 0.1, 0.35, q.y < 0.05 ? 0.7 : 1]);
}
/**
 * Sea arch: a massive headland rock (~70 m wide, ~32 m tall) pierced by a 24 m wide, ~17 m high opening that the
 * boat channel runs through (x across the inlet, z along the channel). Legs fill x = ±12..±36 (see '@arch' colliders).
 */
const ARCH_CUTS: [number, number, number, number][] = (() => {
  const r = mulberry32(606); const out: [number, number, number, number][] = [];
  for (let k = 0; k < 7; k++) {
    const a = r() * Math.PI * 2; const up = 0.15 + r() * 0.5; const h = Math.sqrt(1 - up * up);
    const n: [number, number, number] = [Math.cos(a) * h, up, Math.sin(a) * h * 0.7];
    const l = Math.hypot(...n); out.push([n[0] / l, n[1] / l, n[2] / l, 27 + r() * 8]);
  }
  return out;
})();
/**
 * art6: remove thin fins from an iso-surface: triangles whose vertices sit on rock thinner than `t` metres (probe
 * the field `t` inward along the normal: if that is outside again, it's a fin), then any piece left with fewer than
 * `minTris` triangles. The sea arch grew dark, root-like strands hanging into the water at its inner feet.
 */
function dropThinBits(g: THREE.BufferGeometry, sdf: (x: number, y: number, z: number) => number, t: number, minTris: number): THREE.BufferGeometry {
  g.computeVertexNormals();
  const p = g.attributes.position as THREE.BufferAttribute, n = g.attributes.normal as THREE.BufferAttribute;
  const thin = new Uint8Array(p.count);
  // probe both ways (sign-agnostic): on a fin thinner than t, both sides are outside the rock
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), nx = n.getX(i) * t, ny = n.getY(i) * t, nz2 = n.getZ(i) * t;
    thin[i] = sdf(x - nx, y - ny, z - nz2) > 0 && sdf(x + nx, y + ny, z + nz2) > 0 ? 1 : 0;
  }
  const idx = g.index!.array; let keep: number[] = [];
  for (let k = 0; k < idx.length; k += 3) if (thin[idx[k]] + thin[idx[k + 1]] + thin[idx[k + 2]] < 2) keep.push(idx[k], idx[k + 1], idx[k + 2]);
  // connected pieces (union-find over shared vertices)
  const par = new Int32Array(p.count).map((_, i) => i);
  const find = (a: number): number => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
  for (let k = 0; k < keep.length; k += 3) { const a = find(keep[k]), b = find(keep[k + 1]), c = find(keep[k + 2]); par[b] = a; par[find(c)] = a; }
  const size = new Map<number, number>();
  for (let k = 0; k < keep.length; k += 3) { const r = find(keep[k]); size.set(r, (size.get(r) ?? 0) + 1); }
  keep = keep.filter((_, k) => (size.get(find(keep[k - (k % 3)])) ?? 0) >= minTris);
  g.setIndex(keep);
  return g;
}
function archGeo(): THREE.BufferGeometry {
  const archSdf = (x: number, y: number, z: number): number => {
    const ax = Math.abs(x);
    // massif: tallest over the opening's shoulders, slumping toward the cliffs, much deeper at the waterline
    const top = 30 - Math.pow(Math.max(0, ax - 6) / 34, 1.6) * 16 + nz.fbm(x * 0.06 + 4, z * 0.05, 3) * 5;
    const hx = 36 + Math.max(0, 6 - y) * 0.6;
    const hz = 8.5 + Math.max(0, 10 - y) * 0.55 + nz.noise(x * 0.05, y * 0.06) * 2;
    let d = Math.max(ax - hx, y - top, -7.5 - y, Math.abs(z) - hz);
    // the opening: an irregular pointed vault, wider at the waterline
    const ox = 12 + Math.max(0, 4 - y) * 0.25 + nz.noise(y * 0.15, 3.3) * 1.2;
    const oy = 17 + nz.noise(z * 0.1, 7.1) * 1.5;
    const e = Math.hypot(x / ox, Math.max(0, y - 2) / oy) - 1;
    d = Math.max(d, -e * 10);
    // erosion: big lumps + fine fracture noise + soft (non-quantised) bedding
    d += fbm3(x * 0.05, y * 0.06, z * 0.05, 3) * 3.6 + n3(x * 0.22, y * 0.22, z * 0.22) * 1.1 + n3(x * 0.6, y * 0.6, z * 0.6) * 0.3;
    // big fracture facets (flat broken faces + a slumped, stepped crest instead of a smooth swirl)
    for (const [px, py, pz, off] of ARCH_CUTS) d = Math.max(d, x * px + y * py + z * pz - off);
    // art6: solid footing at and below the waterline (the erosion noise carved holes there and left dark columns
    // dangling into the swell like roots at the arch's inner feet)
    const plinth = Math.max(ox + 0.4 - ax, ax - hx, Math.abs(z) - hz + 1, y - 0.6, -7.5 - y);
    d = Math.min(d, plinth);
    return d;
  };
  const g = dropThinBits(sdfMesh(72, [-44, -8, -22], [44, 38, 22], archSdf), archSdf, 1.1, 400);
  return finishRock(g, (q) => {
    const inside = Math.abs(q.x) < 15 && q.y < 18 && Math.abs(q.z) < 12 ? 0.6 : 1;
    const wet = q.y < 1.2 ? 0.55 : 1;
    return [2.05 + nz.noise(q.x * 0.1, q.y * 0.2) * 0.12, q.y > 22 ? 1 : 0.2, inside * wet * 0.9];
  });
}
/**
 * Roofed channel: vault over x -12..12, along z (-21..21), dark inside. Water level 0.
 * art6: an iso-surface like the arch, not an extruded ring: the old 13-point profile swept in 22 faceted steps read
 * as a ribbed tube. The vault now has lumpy, fractured walls (no feature repeats along the channel), a slumped
 * crown, and the same open back (above y ~2 it is closed by rock) and outer shell as before.
 */
function tunnelGeo(): THREE.BufferGeometry {
  const cuts: [number, number, number, number][] = (() => {
    const r = mulberry32(808); const out: [number, number, number, number][] = [];
    for (let k = 0; k < 9; k++) { const a = r() * Math.PI * 2; const n: [number, number, number] = [Math.cos(a), (r() - 0.5) * 0.6, Math.sin(a) * 0.5]; const l = Math.hypot(...n); out.push([n[0] / l, n[1] / l, n[2] / l, 7.2 + r() * 2.5]); }
    return out;
  })();
  const inner = (x: number, y: number, z: number): number => {
    // vault: wider low down, a slumped irregular crown, joint planes breaking it into facets
    const w = 8.9 + nz.noise(z * 0.09 + 3, y * 0.08) * 1.2 + Math.max(0, 3 - y) * 0.2;
    const hgt = 9.8 + nz.noise(z * 0.07, 5.5) * 1.4 + nz.noise(x * 0.2, z * 0.2) * 0.6;
    let e = (Math.hypot(x / w, Math.max(0, y - 2) / hgt) - 1) * 9;
    for (const [px, py, pz, off] of cuts) e = Math.max(e, x * px + (y - 6) * py + z * pz * 0.15 - off - 2.5);
    return e + fbm3(x * 0.16, y * 0.16, z * 0.12, 3) * 2.2 + n3(x * 0.5, y * 0.5, z * 0.45) * 0.45;
  };
  const tunnelSdf = (x: number, y: number, z: number): number => {
    // outer shell: the old outline (14 wide at the water, ~22.5 at the crest), closed at both ends
    let d = Math.max((Math.hypot(x / 14.6, Math.max(0, y) / 23) - 1) * 12, -3 - y, Math.abs(z) - 21.5);
    d += fbm3(x * 0.08 + 7, y * 0.08, z * 0.08, 2) * 1.6;
    // channel: open at both ends
    // the back stays open into the cave (the boat channel runs on under the lip into the lagoon)
    // never wider than the old vault: the mountain's terrain and the cave rock run close above it and poked
    // through as dark flaps wherever the lumpy wall bulged out
    const oldVault = (Math.hypot(x / 9.8, Math.max(0, y - 2) / 10.7) - 1) * 9;
    const air = Math.max(inner(x, y, z), oldVault);
    return Math.max(d, -air);
  };
  const g = dropThinBits(sdfMesh(84, [-17, -3, -23], [17, 25, 23], tunnelSdf, 160000), tunnelSdf, 0.6, 300);
  return finishRock(g, (q) => {
    const inside = (1 - THREE.MathUtils.smoothstep(Math.abs(q.x), 11.5, 14)) * (1 - THREE.MathUtils.smoothstep(q.y, 15, 17.5)) * (1 - THREE.MathUtils.smoothstep(Math.abs(q.z), 21.5, 23.5));
    const dark = THREE.MathUtils.lerp(1, 0.12 + 0.5 * Math.max(0, (q.z - 8) / 13) * (1 - Math.min(1, Math.abs(q.x) / 12)), inside);
    return [0.95, q.y > 20 ? 1 : 0.1, dark];
  });
}

/**
 * Sand drift: a low wind-shaped mound, unit length 2 along z (±1), ~±0.5 wide, 0.3 high, feathered into the ground.
 * Colour = sand (r), wetness (b); uv in ~metres for the sand texture at the usual scale (s ≈ 10).
 */
function driftGeo(seed: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(1.4, 2.4, 28, 48); g.rotateX(-Math.PI / 2);
  const p = g.attributes.position as THREE.BufferAttribute; const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    const e = Math.pow(Math.abs(x) / (0.55 + nz.noise(z * 2 + seed, 1) * 0.12), 2) + Math.pow(Math.abs(z) / 1.1, 2.4);
    const h = Math.max(0, 1 - e) ** 1.6 * 0.3 * (1 + nz.fbm(x * 3 + seed, z * 3, 2) * 0.25) + nz.noise(x * 9, z * 9) * 0.004 - 0.02;
    p.setY(i, h); uv.setXY(i, x * 4, z * 4);
  }
  g.computeVertexNormals();
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { const v = 0.92 + nz.noise(p.getX(i) * 6, p.getZ(i) * 6) * 0.08; col[i * 3] = v; col[i * 3 + 1] = v; col[i * 3 + 2] = v; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** Every rock variant by piece key (variant = piece.seed % length). */
export function buildRockGeos(): Record<string, THREE.BufferGeometry[]> {
  return {
    '@stack': [0, 1, 2].map((i) => stackGeo(31 + i)), '@outcrop': [0, 1, 2, 3].map((i) => outcropGeo(71 + i, i !== 3)),
    '@rubble': [0, 1].map((i) => rubbleGeo(91 + i)), '@arch': [archGeo()], '@tunnel': [tunnelGeo()],
    '@drift': [driftGeo(3), driftGeo(9)],
  };
}

/** Transferable form of a BufferGeometry (attributes + index). */
export interface PackedGeo { attrs: Record<string, { array: Float32Array; size: number }>; index: Uint32Array | null }
export function packGeo(g: THREE.BufferGeometry): PackedGeo {
  const attrs: PackedGeo['attrs'] = {};
  for (const [name, a] of Object.entries(g.attributes)) attrs[name] = { array: new Float32Array((a as THREE.BufferAttribute).array as ArrayLike<number>), size: a.itemSize };
  return { attrs, index: g.index ? new Uint32Array(g.index.array as ArrayLike<number>) : null };
}
export function unpackGeo(p: PackedGeo): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(p.attrs)) g.setAttribute(name, new THREE.BufferAttribute(a.array, a.size));
  if (p.index) g.setIndex(new THREE.BufferAttribute(p.index, 1));
  return g;
}
