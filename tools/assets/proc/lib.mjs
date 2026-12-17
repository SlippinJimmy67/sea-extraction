// Tiny procedural kit-bash library: builds meshes with three.js geometry helpers, assigns shared
// Poly Haven PBR materials (textures referenced externally from ../textures/), writes GLB via gltf-transform.
// Conventions: meters, +Y up, forward = +Z.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Document, NodeIO } from '@gltf-transform/core';
import fs from 'node:fs';

/** Shared material palette. tex = texture set name in client/public/assets/textures, rep = meters per texture repeat. */
export const MATS = {
  planks_grey: { tex: 'weathered_planks', rep: 1.6 },
  planks_brown: { tex: 'weathered_brown_planks', rep: 1.6 },
  planks_teal: { tex: 'blue_painted_planks', rep: 1.6, double: true },
  planks_white: { tex: 'distressed_painted_planks', rep: 1.6, double: true },
  planks_dark: { tex: 'dark_planks', rep: 1.6 },
  wood: { tex: 'rough_wood', rep: 0.8 },
  wood_stock: { tex: 'rough_wood', rep: 0.35, tint: [0.78, 0.55, 0.36] },
  driftwood: { tex: 'rough_wood', rep: 1.2, tint: [0.95, 0.88, 0.78] },
  metal_rust: { tex: 'rusty_metal_02', rep: 0.6, tint: [0.72, 0.66, 0.6], metal: 0.6 },
  metal_dark: { tex: 'rusty_metal_02', rep: 0.5, tint: [0.32, 0.31, 0.3], metal: 0.85, rough: 0.75, double: true },
  gunmetal: { tex: 'metal_plate', rep: 0.4, tint: [0.42, 0.42, 0.44], metal: 0.9, rough: 0.7 },
  red_oxide: { tex: 'rusty_painted_metal', rep: 2.0, metal: 0.3, double: true },
  rust_heavy: { tex: 'rust_coarse_01', rep: 1.5, metal: 0.4, double: true },
  sheet_rust: { tex: 'rusty_metal_sheet', rep: 1.5, metal: 0.5 },
  corrugated_rust: { tex: 'rusty_corrugated_iron', rep: 2.0, metal: 0.5 },
  corrugated: { tex: 'corrugated_iron_02', rep: 2.0, metal: 0.6 },
  plate: { tex: 'metal_plate', rep: 1.5, metal: 0.8 },
  grate: { tex: 'metal_grate_rusty', rep: 1.5, metal: 0.7 },
  green_paint: { tex: 'green_metal_rust', rep: 2.0, metal: 0.3 },
  navy_paint: { tex: 'blue_metal_plate', rep: 2.5, metal: 0.4, double: true },
  canvas: { tex: 'hessian_230', rep: 0.6, tint: [0.96, 0.9, 0.78] },
  burlap: { tex: 'hessian_230', rep: 0.35 },
  sackcloth: { tex: 'hessian_230', rep: 0.5, tint: [0.7, 0.64, 0.5], rough: 0.95 },
  sandbag: { tex: 'hessian_230', rep: 0.22, tint: [0.62, 0.58, 0.5], rough: 1 },
  sandbag_bleached: { tex: 'hessian_230', rep: 0.22, tint: [0.82, 0.78, 0.68], rough: 1 }, // vis7: sun-bleached top courses
  sandbag_old: { tex: 'hessian_230', rep: 0.2, tint: [0.36, 0.32, 0.25], rough: 1 },      // vis7: wet / rotting, darker
  tape: { tex: 'hessian_230', rep: 0.08, tint: [0.25, 0.24, 0.22], rough: 0.9 },
  rope: { tex: 'hessian_230', rep: 0.05, tint: [0.75, 0.62, 0.42] },
  net: { tex: 'hessian_230', rep: 0.15, tint: [0.35, 0.38, 0.33] },
  stone: { tex: 'castle_wall_slates', rep: 2.5 },
  stone_old: { tex: 'old_stone_wall', rep: 3.0 },
  plaster_white: { tex: 'white_rough_plaster', rep: 3.0 },
  leather: { tex: 'fabric_leather_02', rep: 0.3, tint: [0.55, 0.38, 0.25] },
  rubber: { color: [0.06, 0.06, 0.06], rough: 0.92 },
  glass: { color: [0.2, 0.28, 0.3], rough: 0.08, metal: 0.0, alpha: 0.45 },
  glass_dark: { color: [0.05, 0.07, 0.08], rough: 0.12, metal: 0.2 },
  brass: { color: [0.72, 0.52, 0.25], rough: 0.4, metal: 1.0 },
  fuel: { color: [0.55, 0.33, 0.08], rough: 0.2, alpha: 0.85 },
  paint_white: { tex: 'white_rough_plaster', rep: 4.0, tint: [0.92, 0.9, 0.84], rough: 0.8 },
  paint_yellow: { tex: 'rusty_painted_metal', rep: 3.0, tint: [1.0, 0.78, 0.25], metal: 0.2 },
  stone_dark: { tex: 'old_stone_wall', rep: 2.0, tint: [0.62, 0.6, 0.56] },
  cave_dark: { color: [0.025, 0.022, 0.02], rough: 1.0 },
  lamp_glow: { color: [1.0, 0.78, 0.45], emissive: [1.0, 0.7, 0.35], rough: 0.5 },
};

const _m = new THREE.Matrix4(); const _q = new THREE.Quaternion(); const _e = new THREE.Euler();
/** Build a matrix from position [x,y,z], rotation [rx,ry,rz] (radians, XYZ), scale (number|[x,y,z]). */
export function T(p = [0, 0, 0], r = [0, 0, 0], s = 1) {
  const sc = Array.isArray(s) ? new THREE.Vector3(...s) : new THREE.Vector3(s, s, s);
  return new THREE.Matrix4().compose(new THREE.Vector3(...p), _q.setFromEuler(_e.set(r[0], r[1], r[2])), sc);
}
export const deg = (d) => (d * Math.PI) / 180;

// geometry shorthands (all centered at origin unless noted)
export const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
/** Cylinder along Y. */
export const cyl = (r, h, seg = 12, rBot = r, open = false) => new THREE.CylinderGeometry(r, rBot, h, seg, 1, open);
/** Cylinder along Z (barrels, pipes pointing forward). */
export const cylZ = (r, len, seg = 12, rBot = r) => cyl(r, len, seg, rBot).rotateX(Math.PI / 2);
export const cylX = (r, len, seg = 12) => cyl(r, len, seg).rotateZ(Math.PI / 2);
export const sphere = (r, ws = 12, hs = 8) => new THREE.SphereGeometry(r, ws, hs);
export const torus = (R, r, rs = 8, ts = 20, arc = Math.PI * 2) => new THREE.TorusGeometry(R, r, rs, ts, arc);
export const lathe = (pts, seg = 16) => new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), seg);
/** Extrude a 2D outline (in XY) by depth along Z, centered on Z. */
export function extrude(pts, depth, bevel = 0) {
  const sh = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1, curveSegments: 6 });
  g.translate(0, 0, -depth / 2);
  return g;
}
/** Tube along a polyline of points. */
export function tube(pts, r, seg = 24, rs = 6, closed = false) {
  const c = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)), closed, 'catmullrom', 0.2);
  return new THREE.TubeGeometry(c, seg, r, rs, closed);
}
/** Beam (box) between two points with square section w. */
export function beam(a, b, w, h = w) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
  const len = A.distanceTo(B);
  const g = new THREE.BoxGeometry(w, len, h);
  const dir = B.clone().sub(A).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  g.applyMatrix4(new THREE.Matrix4().compose(A.clone().add(B).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1)));
  return g;
}
/** Round pipe between two points. */
export function pipe(a, b, r, seg = 10) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
  const g = new THREE.CylinderGeometry(r, r, A.distanceTo(B), seg);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
  g.applyMatrix4(new THREE.Matrix4().compose(A.clone().add(B).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1)));
  return g;
}

/** Deterministic PRNG so rebuilds are stable. */
export function rng(seed = 1) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

/** Recompute UVs with box projection in model space (meters / rep). */
function boxUV(geom, rep, uvRot = false) {
  const g = geom.index ? geom.toNonIndexed() : geom;
  const pos = g.getAttribute('position'); const n = pos.count;
  const uv = new Float32Array(n * 2);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), nrm = new THREE.Vector3();
  for (let i = 0; i < n; i += 3) {
    a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); c.fromBufferAttribute(pos, i + 2);
    nrm.subVectors(c, b).cross(a.clone().sub(b)).normalize();
    const ax = Math.abs(nrm.x), ay = Math.abs(nrm.y), az = Math.abs(nrm.z);
    for (let k = 0; k < 3; k++) {
      const p = [a, b, c][k];
      let u, v;
      if (ax >= ay && ax >= az) { u = p.z; v = p.y; } else if (az >= ay) { u = p.x; v = p.y; } else { u = p.x; v = p.z; }
      if (uvRot) [u, v] = [v, u];
      uv[(i + k) * 2] = u / rep; uv[(i + k) * 2 + 1] = v / rep;
    }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

export class Model {
  constructor(name) { this.name = name; this.parts = new Map(); this.markers = []; }
  /** Add geometry with material key, optional matrix. opts.uv: 'box' (default) | 'keep' (keep geometry UVs, scaled by uvScale) */
  add(geom, mat, matrix, opts = {}) {
    if (!MATS[mat]) throw new Error('unknown mat ' + mat);
    const g = geom.clone(); if (matrix) g.applyMatrix4(matrix);
    let gg;
    if (opts.uv === 'keep') {
      gg = g.index ? g.toNonIndexed() : g;
      const s = opts.uvScale || [1, 1]; const uv = gg.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * s[0], uv.getY(i) * s[1]);
    } else gg = boxUV(g, (MATS[mat].rep || 1) * (opts.repMul || 1), opts.uvRot);
    for (const k of Object.keys(gg.attributes)) if (!['position', 'normal', 'uv'].includes(k)) gg.deleteAttribute(k);
    if (!gg.getAttribute('normal')) gg.computeVertexNormals();
    if (!this.parts.has(mat)) this.parts.set(mat, []);
    this.parts.get(mat).push(gg);
    return this;
  }
  /** Empty node marker (e.g. muzzle, grip, seat_driver). */
  marker(name, p, r = [0, 0, 0]) { this.markers.push({ name, p, r }); return this; }
  bounds() {
    const bb = new THREE.Box3();
    for (const list of this.parts.values()) for (const g of list) { g.computeBoundingBox(); bb.union(g.boundingBox); }
    return bb;
  }
  /** Translate everything (incl. markers). */
  shift(dx, dy, dz) {
    for (const list of this.parts.values()) for (const g of list) g.translate(dx, dy, dz);
    for (const m of this.markers) m.p = [m.p[0] + dx, m.p[1] + dy, m.p[2] + dz];
    return this;
  }
  /** Write GLB; textures referenced as ../textures/<tex>_{diff,nor,arm}.jpg */
  async write(file) {
    const doc = new Document(); const buf = doc.createBuffer();
    const scene = doc.createScene(this.name); const rootNode = doc.createNode(this.name); scene.addChild(rootNode);
    const texCache = new Map(); const extUris = {};
    const tex = (name) => {
      if (texCache.has(name)) return texCache.get(name);
      const t = doc.createTexture(name).setMimeType('image/jpeg').setImage(new Uint8Array([0]));
      extUris[name] = `../textures/${name}.jpg`; texCache.set(name, t); return t;
    };
    for (const [mat, list] of this.parts) {
      const def = MATS[mat];
      let g = mergeGeometries(list, false); g = mergeVertices(g, 1e-5);
      const m = doc.createMaterial(mat).setMetallicFactor(def.metal ?? 0).setRoughnessFactor(def.rough ?? 1);
      m.setBaseColorFactor([...(def.tint || def.color || [1, 1, 1]), def.alpha ?? 1]);
      if (def.alpha !== undefined) m.setAlphaMode('BLEND');
      if (def.emissive) m.setEmissiveFactor(def.emissive);
      if (def.tex) {
        m.setBaseColorTexture(tex(`${def.tex}_diff`));
        m.setNormalTexture(tex(`${def.tex}_nor`));
        m.setOcclusionTexture(tex(`${def.tex}_arm`)); m.setMetallicRoughnessTexture(tex(`${def.tex}_arm`));
      }
      if (def.double || mat.startsWith('canvas') || mat === 'net') m.setDoubleSided(true);
      const prim = doc.createPrimitive().setMaterial(m)
        .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(g.attributes.position.array)).setBuffer(buf))
        .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(g.attributes.normal.array)).setBuffer(buf))
        .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(g.attributes.uv.array)).setBuffer(buf))
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(g.index.array)).setBuffer(buf));
      rootNode.addChild(doc.createNode(mat).setMesh(doc.createMesh(mat).addPrimitive(prim)));
    }
    for (const mk of this.markers) {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...mk.r));
      rootNode.addChild(doc.createNode(mk.name).setTranslation(mk.p).setRotation([q.x, q.y, q.z, q.w]));
    }
    const glb = Buffer.from(await new NodeIO().writeBinary(doc));
    await fs.promises.writeFile(file, patchImageUris(glb, extUris));
    const bb = this.bounds();
    return { min: bb.min.toArray(), max: bb.max.toArray(), markers: Object.fromEntries(this.markers.map((m) => [m.name, m.p.map((v) => +v.toFixed(3))])) };
  }
}

/** Rewrite the GLB JSON chunk so images point to external files (placeholder bytes stay in BIN, unused). */
function patchImageUris(glb, uris) {
  const jlen = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + jlen).toString('utf8'));
  for (const img of json.images || []) { delete img.bufferView; delete img.mimeType; img.uri = uris[img.name]; }
  const rest = glb.subarray(20 + jlen);
  let js = Buffer.from(JSON.stringify(json)); js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const h = Buffer.alloc(20); h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(20 + js.length + rest.length, 8);
  h.writeUInt32LE(js.length, 12); h.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([h, js, rest]);
}
