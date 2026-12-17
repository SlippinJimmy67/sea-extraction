/**
 * OWNER: art6. Character wardrobe: real clothing geometry for the Quaternius base body.
 *
 * The shipped GLBs carry the full Superhero body under a fantasy outfit. Painting clothes onto that skin (art5)
 * picked up the skin texture's painted muscles, so shirts and trousers looked blotchy. Here the clothes are
 * built as their own skinned shells, once per model and piece:
 *  - Every body vertex is classed by its bind position against the skeleton (T-pose: arms along x). A piece is a
 *    signed "inside distance" field (shirt: torso + arms to the sleeve line, below the collar; trousers: waist to
 *    inside the boot; scalp for bandanas and knit caps). Triangles inside become a shell pushed out along welded
 *    normals, with the same skin weights, so it follows every clip. Offsets vary over the piece: a fat roll at a
 *    rolled sleeve or cap brim, a looser torso, a tight tuck at the hem.
 *  - Body triangles deep under cloth are dropped, so skin never pokes through at the elbows or hips.
 *  - Cloth is shaded in bind space (moves with the body): canvas weave from the hessian scan, soft folds,
 *    stripes for sailors' shirts, grime toward hems and seat, a lighter inside lining at rolled cuffs.
 *  - Skin: the painted muscle detail is blurred away below the neck and the tone is set per look, so arms read
 *    as skin, not plastic. Pirates get forearm tattoos and a cheek scar in the skin shader.
 *  - Rigid kit on bones: belt pouches + buckle, bandana knot tails, sash tails, a proper three-cornered hat.
 * Looks are deterministic by player id (4 castaway variants); pirates by role (darker, sashes, red headwear).
 */
import * as THREE from 'three';
import type { AssetKey } from '../assets/manifest';

export type Headwear = 'hair' | 'bandana' | 'cap' | 'tricorn' | 'hood';
export interface Look {
  skin: number; hair: number;
  shirt: number; shirt2: number; stripes: number;
  trousers: number; belt: number;
  head: Headwear; headCol: number;
  /** Sleeve end along the forearm (0 elbow .. 1 wrist); < 0 = short sleeve above the elbow. */
  sleeve: number;
  pouches: boolean;
  sash: number | null;
  coat: number | null; coatTrim: number;
  tattoo: boolean; scar: boolean;
  /** Keep the outfit meshes matching this pattern from the original model (boots always stay). */
  keep?: RegExp;
}

// ───────────────────────── looks ─────────────────────────
/** Castaways: sun-bleached, faded, never red (red belongs to pirates). Lighter tops than any pirate. */
const PLAYER_LOOKS: Look[] = [
  { skin: 0xc8956e, hair: 0x2a1a10, shirt: 0xb3a990, shirt2: 0, stripes: 0, trousers: 0x353c46, belt: 0x4a3322, // vis7: shirt was 0xc9c0aa (blew out flat in the sun)
    head: 'bandana', headCol: 0x40605c, sleeve: 0.3, pouches: true, sash: null, coat: null, coatTrim: 0, tattoo: false, scar: false },
  { skin: 0xa8734f, hair: 0x15100c, shirt: 0x7a8690, shirt2: 0, stripes: 0, trousers: 0x7a6e58, belt: 0x3a2a1e,
    head: 'hair', headCol: 0, sleeve: 0.18, pouches: true, sash: null, coat: null, coatTrim: 0, tattoo: false, scar: false },
  { skin: 0xd9a984, hair: 0x6a4024, shirt: 0x9e8a62, shirt2: 0, stripes: 0, trousers: 0x3e342a, belt: 0x2c2118,
    head: 'cap', headCol: 0x4a4e52, sleeve: 0.42, pouches: true, sash: null, coat: null, coatTrim: 0, tattoo: false, scar: false },
  { skin: 0x7d5238, hair: 0x0e0b09, shirt: 0x8a8f78, shirt2: 0, stripes: 0, trousers: 0x55584a, belt: 0x4a3322,
    head: 'bandana', headCol: 0x5e2a20, sleeve: 0.25, pouches: true, sash: null, coat: null, coatTrim: 0, tattoo: false, scar: false }, // vis7: bandana was ochre 0x8e7a4c (a yellow hard hat from behind)
];
/** Pirates: dark cloth, a red/oxblood accent (sash or headwear) on every one, tattoos and scars. */
const PIRATE_LOOKS: Record<string, Look> = {
  deckhand: { skin: 0x9a6444, hair: 0x120d0a, shirt: 0x2a2624, shirt2: 0xb9ab92, stripes: 1, trousers: 0x1e1c1b, belt: 0x241a13,
    head: 'bandana', headCol: 0x701a14, sleeve: -1, pouches: false, sash: 0x701a14, coat: null, coatTrim: 0, tattoo: true, scar: false },
  gunner: { skin: 0x8a5a3e, hair: 0x0e0a08, shirt: 0x4a1c18, shirt2: 0, stripes: 0, trousers: 0x1c1a19, belt: 0x1e1510,
    head: 'bandana', headCol: 0x16130f, sleeve: 0.45, pouches: false, sash: 0x6e5a2a, coat: null, coatTrim: 0, tattoo: true, scar: true,
    keep: /Belt/ },
  marksman: { skin: 0xa06a48, hair: 0x120d0a, shirt: 0x2c2a22, shirt2: 0, stripes: 0, trousers: 0x23211e, belt: 0x1e1510,
    head: 'hood', headCol: 0, sleeve: 0.9, pouches: false, sash: 0x6e1a16, coat: null, coatTrim: 0, tattoo: false, scar: true,
    keep: /Hood|Belt/ },
  captain: { skin: 0x9c6a4a, hair: 0x0c0907, shirt: 0xcfc4ad, shirt2: 0, stripes: 0, trousers: 0x1a1817, belt: 0x1a120c,
    head: 'tricorn', headCol: 0x14110e, sleeve: 0.95, pouches: false, sash: 0x701a14, coat: 0x3e1411, coatTrim: 0x7a6230, tattoo: true, scar: true },
};

/** Deterministic castaway look by player id (ids are small integers; hash so neighbours differ). */
export function playerLook(id: number): Look {
  const h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  return PLAYER_LOOKS[(h >>> 7) % PLAYER_LOOKS.length];
}
export function pirateLook(role: string): Look { return PIRATE_LOOKS[role] ?? PIRATE_LOOKS.deckhand; }
export function defaultLook(id: number, key: AssetKey): Look {
  if (key === 'char_pirate_captain') return PIRATE_LOOKS.captain;
  if (key === 'char_pirate') return PIRATE_LOOKS.deckhand;
  return playerLook(id);
}

// ───────────────────────── body analysis ─────────────────────────
interface Rig {
  /** Joint positions in geometry (bind) space. */
  j: Record<string, THREE.Vector3>;
  browY: number; bootTop: number;
}
interface BodyInfo {
  geo: THREE.BufferGeometry;
  rig: Rig;
  n: Float32Array; // welded normals
  head: Float32Array; // weight on neck/head bones
  count: number;
  pieces: Map<string, THREE.BufferGeometry>;
  cut: Map<string, THREE.BufferGeometry>;
}
const bodies = new WeakMap<THREE.BufferGeometry, BodyInfo>();

function analyse(body: THREE.SkinnedMesh, extras: THREE.Mesh[]): BodyInfo {
  const geo = body.geometry;
  let info = bodies.get(geo);
  if (info) return info;
  const pos = geo.getAttribute('position'), nor = geo.getAttribute('normal');
  const si = geo.getAttribute('skinIndex'), sw = geo.getAttribute('skinWeight');
  const count = pos.count;
  const bones = body.skeleton.bones;
  const inv = body.bindMatrixInverse;
  const j: Record<string, THREE.Vector3> = {};
  const m = new THREE.Matrix4();
  bones.forEach((b, i) => { m.copy(body.skeleton.boneInverses[i]).invert().premultiply(inv); j[b.name] = new THREE.Vector3().setFromMatrixPosition(m); });
  // welded normals (UV seams split vertices; an offset shell must not crack along them)
  const key = (i: number) => `${Math.round(pos.getX(i) * 2000)},${Math.round(pos.getY(i) * 2000)},${Math.round(pos.getZ(i) * 2000)}`;
  const acc = new Map<string, THREE.Vector3>();
  for (let i = 0; i < count; i++) { const k = key(i); const v = acc.get(k) ?? new THREE.Vector3(); v.x += nor.getX(i); v.y += nor.getY(i); v.z += nor.getZ(i); acc.set(k, v); }
  const n = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) { const v = acc.get(key(i))!.clone().normalize(); n[i * 3] = v.x; n[i * 3 + 1] = v.y; n[i * 3 + 2] = v.z; }
  const head = new Float32Array(count);
  const isHead = bones.map((b) => /^(neck|head)/i.test(b.name));
  for (let i = 0; i < count; i++) {
    let w = 0;
    for (let k = 0; k < 4; k++) { const bi = si.getComponent(i, k); if (isHead[bi]) w += sw.getComponent(i, k); }
    head[i] = w;
  }
  let browY = j.Head.y + 0.12, bootTop = 0.45;
  for (const e of extras) {
    const eg = e.geometry; eg.computeBoundingBox();
    const bb = eg.boundingBox!;
    if (/brow/i.test(e.name)) browY = bb.max.y;
    if (/feet|boot/i.test(e.name)) bootTop = Math.min(bootTop, bb.max.y);
  }
  info = { geo, rig: { j, browY, bootTop }, n, head, count, pieces: new Map(), cut: new Map() };
  bodies.set(geo, info);
  return info;
}

const smoothstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** A piece: per vertex, inside distance (m, > 0 inside) and the shell offset (m) there. */
type Field = (x: number, y: number, z: number, head: number, out: { d: number; off: number }) => void;

function shirtField(r: Rig, look: Look, coat: boolean): Field {
  const J = r.j;
  const ua = J.upperarm_l, la = J.lowerarm_l, hd = J.hand_l, pel = J.pelvis, neck = J.neck_01;
  const sleeveX = look.sleeve < 0 ? ua.x + (la.x - ua.x) * 0.55 : la.x + (hd.x - la.x) * look.sleeve;
  const hemY = coat ? pel.y - 0.02 : pel.y + 0.035;
  const collarY = neck.y - (coat ? 0.035 : 0.025);
  const neckR = coat ? 0.085 : 0.072;
  const roll = coat ? 0.022 : look.sleeve < 0 ? 0.006 : 0.013;
  const rollW = coat ? 0.07 : 0.045;
  const base = coat ? 0.024 : 0.009;
  return (x, y, z, head, o) => {
    if (head > 0.8 || y > J.Head.y) { o.d = -1; return; }
    const ax = Math.abs(x);
    const arm = ax > ua.x - 0.01 && y > ua.y - 0.2;
    // collar: everything outside a neck cylinder, or below the collar line; a V opening at the front
    const vee = z > 0 ? Math.max(0, 0.08 - ax * 1.2) * (coat ? 1.8 : 1) : 0;
    const rN = Math.hypot(x, (z - neck.z) * 1.15) - (neckR + (z > 0 ? 0.012 : 0));
    let d = Math.min(Math.max(collarY - vee - y, rN), y - hemY);
    if (arm) d = Math.min(d, sleeveX - ax);
    if (!arm && ax > ua.x + 0.06) d = -1;
    o.d = d;
    // loose torso, tight hem tuck, a rolled cuff (or a turned-back coat cuff) at the sleeve end
    let off = base + (arm ? 0 : 0.005 * smoothstep(hemY, hemY + 0.12, y) * (1 - smoothstep(ua.y - 0.05, ua.y + 0.05, y)));
    if (!coat) off -= 0.003 * (1 - smoothstep(0, 0.04, y - hemY));
    if (arm) { const c = sleeveX - ax; off += roll * smoothstep(0, 0.008, c) * (1 - smoothstep(rollW - 0.012, rollW, c)); }
    o.off = off;
  };
}
function trouserField(r: Rig): Field {
  const J = r.j; const top = J.pelvis.y + 0.1; const bot = J.foot_l.y + 0.07; const knee = J.calf_l.y; const ua = J.upperarm_l;
  return (x, y, _z, head, o) => {
    if (head > 0.3 || (Math.abs(x) > ua.x - 0.02 && y > ua.y - 0.25)) { o.d = -1; return; }
    o.d = Math.min(top - y, y - bot);
    // a little bagginess over the shin, tight at the waistband and where it goes into the boot
    // tucked tight into the boot (the boot shaft sits outside), a little loose over the knee and the seat
    const inBoot = 1 - smoothstep(r.bootTop - 0.1, r.bootTop - 0.02, y);
    o.off = 0.012 + 0.006 * smoothstep(knee + 0.15, knee, y) * (1 - inBoot) + 0.004 * smoothstep(top - 0.2, top - 0.05, y) - 0.007 * inBoot;
  };
}
function bandField(r: Rig, y0: number, y1: number, off: number): Field {
  const ua = r.j.upperarm_l;
  return (x, y, _z, head, o) => {
    if (head > 0.3 || (Math.abs(x) > ua.x - 0.02 && y > ua.y - 0.25)) { o.d = -1; return; }
    o.d = Math.min(y1 - y, y - y0); o.off = off;
  };
}
function scalpField(r: Rig, cap: boolean): Field {
  const hy = r.j.Head.y; const brow = r.browY;
  return (_x, y, z, head, o) => {
    if (head < 0.5) { o.d = -1; return; }
    const line = THREE.MathUtils.lerp(hy + 0.035, brow + (cap ? 0.004 : 0.012), smoothstep(-0.05, 0.06, z));
    o.d = y - line;
    o.off = cap ? 0.022 + 0.012 * (1 - smoothstep(0.012, 0.03, y - line)) : 0.014;
  };
}

/** Welded topology of the body: one id per unique position, neighbour lists. */
interface Weld { id: Int32Array; n: number; nb: number[][]; }
const welds = new WeakMap<BodyInfo, Weld>();
function weld(info: BodyInfo): Weld {
  let w = welds.get(info); if (w) return w;
  const pos = info.geo.getAttribute('position'); const map = new Map<string, number>(); const id = new Int32Array(info.count);
  for (let i = 0; i < info.count; i++) {
    const k = `${Math.round(pos.getX(i) * 2000)},${Math.round(pos.getY(i) * 2000)},${Math.round(pos.getZ(i) * 2000)}`;
    let v = map.get(k); if (v === undefined) { v = map.size; map.set(k, v); } id[i] = v;
  }
  const nbs: Set<number>[] = Array.from({ length: map.size }, () => new Set<number>());
  const idx = info.geo.getIndex()!;
  for (let t = 0; t < idx.count; t += 3) {
    const a = id[idx.getX(t)], b = id[idx.getX(t + 1)], c = id[idx.getX(t + 2)];
    nbs[a].add(b); nbs[a].add(c); nbs[b].add(a); nbs[b].add(c); nbs[c].add(a); nbs[c].add(b);
  }
  w = { id, n: map.size, nb: nbs.map((x) => [...x]) };
  welds.set(info, w);
  return w;
}

/**
 * Build (cached) the shell geometry for a field. The surface under the cloth is relaxed first (Taubin smoothing,
 * so cloth drapes over the sculpted muscles instead of shrink-wrapping them), the open edge is snapped onto the
 * field's zero line (no stair-stepped triangle hems), then pushed out by the field's offset. Adds `aEdge` (inside
 * distance) for hem shading and `aRest` (bind position) for the bind-space cloth pattern.
 */
function shell(info: BodyInfo, name: string, field: Field, relax = 1): THREE.BufferGeometry {
  const have = info.pieces.get(name); if (have) return have;
  const g = info.geo; const pos = g.getAttribute('position'); const W = weld(info);
  const d = new Float32Array(info.count); const off = new Float32Array(info.count);
  const o = { d: 0, off: 0 };
  for (let i = 0; i < info.count; i++) { field(pos.getX(i), pos.getY(i), pos.getZ(i), info.head[i], o); d[i] = o.d; off[i] = o.off; }
  // welded copies of position / normal / field
  const wp = new Float32Array(W.n * 3), wn = new Float32Array(W.n * 3), wd = new Float32Array(W.n), wo = new Float32Array(W.n);
  for (let i = 0; i < info.count; i++) {
    const k = W.id[i];
    for (let c = 0; c < 3; c++) { wp[k * 3 + c] = pos.getComponent(i, c); wn[k * 3 + c] = info.n[i * 3 + c]; }
    wd[k] = d[i]; wo[k] = off[i];
  }
  const idx = g.getIndex()!; const keep: number[] = [];
  const used = new Uint8Array(W.n);
  for (let t = 0; t < idx.count; t += 3) {
    const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2);
    const n = +(d[a] > 0) + +(d[b] > 0) + +(d[c] > 0);
    if (n >= 2 || (n === 1 && Math.max(d[a], d[b], d[c]) > 0.004)) { keep.push(a, b, c); used[W.id[a]] = used[W.id[b]] = used[W.id[c]] = 1; }
  }
  // relax the covered surface (Taubin lambda/mu keeps the volume)
  const tmp = new Float32Array(wp.length);
  for (let it = 0; it < 8 * relax; it++) {
    const f = it % 2 === 0 ? 0.55 : -0.58;
    tmp.set(wp);
    for (let k = 0; k < W.n; k++) {
      if (!used[k] || wd[k] <= 0) continue;
      const nb = W.nb[k]; if (!nb.length) continue;
      let sx = 0, sy = 0, sz = 0; for (const j of nb) { sx += tmp[j * 3]; sy += tmp[j * 3 + 1]; sz += tmp[j * 3 + 2]; }
      const m = 1 / nb.length;
      wp[k * 3] += f * (sx * m - tmp[k * 3]); wp[k * 3 + 1] += f * (sy * m - tmp[k * 3 + 1]); wp[k * 3 + 2] += f * (sz * m - tmp[k * 3 + 2]);
    }
  }
  // snap the outside vertices of edge triangles onto the zero line, between them and their inside neighbours
  const snapped = new Float32Array(wp);
  for (let k = 0; k < W.n; k++) {
    if (!used[k] || wd[k] > 0) continue;
    let sx = 0, sy = 0, sz = 0, so = 0, cnt = 0;
    for (const j of W.nb[k]) {
      if (wd[j] <= 0) continue;
      const t = wd[j] / (wd[j] - wd[k]);
      sx += wp[j * 3] + (wp[k * 3] - wp[j * 3]) * t; sy += wp[j * 3 + 1] + (wp[k * 3 + 1] - wp[j * 3 + 1]) * t; sz += wp[j * 3 + 2] + (wp[k * 3 + 2] - wp[j * 3 + 2]) * t;
      so += wo[j]; cnt++;
    }
    if (cnt) { snapped[k * 3] = sx / cnt; snapped[k * 3 + 1] = sy / cnt; snapped[k * 3 + 2] = sz / cnt; wo[k] = so / cnt; wd[k] = 0; }
  }
  const out = new THREE.BufferGeometry();
  const P = new Float32Array(info.count * 3); const R = new Float32Array(info.count * 3); const E = new Float32Array(info.count);
  for (let i = 0; i < info.count; i++) {
    const k = W.id[i];
    for (let c = 0; c < 3; c++) { R[i * 3 + c] = snapped[k * 3 + c]; P[i * 3 + c] = snapped[k * 3 + c] + wn[k * 3 + c] * wo[k]; }
    E[i] = Math.max(0, wd[k]);
  }
  out.setAttribute('position', new THREE.BufferAttribute(P, 3));
  out.setAttribute('aRest', new THREE.BufferAttribute(R, 3));
  out.setAttribute('aEdge', new THREE.BufferAttribute(E, 1));
  out.setAttribute('skinIndex', g.getAttribute('skinIndex'));
  out.setAttribute('skinWeight', g.getAttribute('skinWeight'));
  out.setIndex(keep);
  // welded smooth normals of the relaxed shell (no shading seams along UV splits)
  const acc = new Float32Array(W.n * 3); const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
  for (let t = 0; t < keep.length; t += 3) {
    va.fromArray(P, keep[t] * 3); vb.fromArray(P, keep[t + 1] * 3).sub(va); vc.fromArray(P, keep[t + 2] * 3).sub(va); vb.cross(vc);
    for (let q = 0; q < 3; q++) { const k = W.id[keep[t + q]]; acc[k * 3] += vb.x; acc[k * 3 + 1] += vb.y; acc[k * 3 + 2] += vb.z; }
  }
  const N = new Float32Array(info.count * 3);
  for (let i = 0; i < info.count; i++) { const k = W.id[i]; va.fromArray(acc, k * 3); if (va.lengthSq() < 1e-12) va.fromArray(wn, k * 3); va.normalize().toArray(N, i * 3); }
  out.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  out.boundingSphere = g.boundingSphere?.clone() ?? null;
  info.pieces.set(name, out);
  return out;
}

/** Body index with the triangles deep under cloth removed (cached per covering set). */
function cutBody(info: BodyInfo, name: string, fields: Field[], margin: number): THREE.BufferGeometry {
  const have = info.cut.get(name); if (have) return have;
  const g = info.geo; const pos = g.getAttribute('position');
  const covered = new Uint8Array(info.count); const o = { d: 0, off: 0 };
  for (let i = 0; i < info.count; i++) for (const f of fields) { f(pos.getX(i), pos.getY(i), pos.getZ(i), info.head[i], o); if (o.d > margin) { covered[i] = 1; break; } }
  const idx = g.getIndex()!; const keep: number[] = [];
  for (let t = 0; t < idx.count; t += 3) {
    const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2);
    if (!(covered[a] && covered[b] && covered[c])) keep.push(a, b, c);
  }
  const out = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(g.attributes)) out.setAttribute(k, a);
  out.setIndex(new THREE.BufferAttribute(new Uint32Array(keep), 1));
  out.boundingSphere = g.boundingSphere?.clone() ?? null; out.boundingBox = g.boundingBox?.clone() ?? null;
  info.cut.set(name, out);
  return out;
}

// ───────────────────────── materials ─────────────────────────
let weaveTex: THREE.Texture | null = null;
let leatherTex: THREE.Texture | null = null;
function tex(url: string, srgb: boolean): THREE.Texture {
  const t = new THREE.TextureLoader().load(url);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const weave = () => (weaveTex ??= tex('./assets/textures/hessian_230_diff.jpg', false));
const leather = () => (leatherTex ??= tex('./assets/textures/fabric_leather_02_diff.jpg', true));

const NOISE = /* glsl */ `
float a6h(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float a6n(vec3 x) { vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(a6h(i), a6h(i + vec3(1,0,0)), f.x), mix(a6h(i + vec3(0,1,0)), a6h(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(a6h(i + vec3(0,0,1)), a6h(i + vec3(1,0,1)), f.x), mix(a6h(i + vec3(0,1,1)), a6h(i + vec3(1,1,1)), f.x), f.y), f.z); }`;

interface ClothOpts { yoke?: number; print?: number; foldK?: number; knee?: number; elbow?: number; color: number; color2?: number; stripes?: number; armX: number; hemY: number; weaveScale?: number; lining?: number; trimW?: number; dirt?: number; rough?: number }
/** Bind-space cloth: canvas weave, soft folds, stripes, lining at the rolled cuff, grime at hems and seat. */
function clothMaterial(o: ClothOpts): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: o.color, roughness: o.rough ?? 0.97, metalness: 0, side: THREE.DoubleSide });
  mat.envMapIntensity = 0.45;
  const u = {
    uWeave: { value: weave() }, uC2: { value: new THREE.Color(o.color2 ?? o.color) }, uStripes: { value: o.stripes ?? 0 },
    uArmX: { value: o.armX }, uHemY: { value: o.hemY }, uWS: { value: o.weaveScale ?? 9 }, uLining: { value: o.lining ?? 0 },
    uTrimW: { value: o.trimW ?? 0 }, uDirt: { value: o.dirt ?? 1 }, uKnee: { value: o.knee ?? -9 }, uElbow: { value: o.elbow ?? 9 },
    uYoke: { value: o.yoke ?? -9 }, uPrint: { value: o.print ?? 0 }, uFoldK: { value: o.foldK ?? 0.22 }, // vis7
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aRest; attribute float aEdge; varying vec3 vRest; varying vec3 vRestN; varying float vEdge;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = aRest; vRestN = normal; vEdge = aEdge;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform sampler2D uWeave; uniform vec3 uC2; uniform float uStripes, uArmX, uHemY, uWS, uLining, uTrimW, uDirt, uKnee, uElbow, uYoke, uPrint, uFoldK;
varying vec3 vRest; varying vec3 vRestN; varying float vEdge;
float a6H = 0.0;
${NOISE}
vec3 a6Bump(vec3 p, vec3 n, float h, float fd) {
  vec3 sx = dFdx(p), sy = dFdy(p); vec3 r1 = cross(sy, n), r2 = cross(n, sx);
  float det = dot(sx, r1) * fd; vec2 dh = vec2(dFdx(h), dFdy(h));
  return normalize(abs(det) * n - sign(det) * (dh.x * r1 + dh.y * r2));
}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
{
  vec3 bp = vRest; vec3 w = pow(abs(normalize(vRestN)), vec3(4.0)); w /= (w.x + w.y + w.z);
  float wv = texture2D(uWeave, bp.yz * uWS).g * w.x + texture2D(uWeave, bp.xz * uWS).g * w.y + texture2D(uWeave, bp.xy * uWS).g * w.z;
  float ax = abs(bp.x);
  bool arm = ax > uArmX;
  // stripes run round the body and round the sleeves
  float sc = arm ? ax : bp.y;
  float st = uStripes > 0.5 ? smoothstep(0.42, 0.5, abs(fract(sc / 0.05) - 0.5) * 2.0) : 0.0;
  vec3 col = mix(diffuseColor.rgb, uC2, st);
  if (uTrimW > 0.0) col = mix(col, uC2, step(vEdge, uTrimW));
  // folds: drape lines down the torso, bunching rings on the limbs and above the hem / waist, a twist of noise
  float nz = a6n(bp * vec3(11.0, 5.0, 11.0));
  float drape = a6n(vec3(bp.x * 26.0, bp.y * 3.0, bp.z * 26.0) + nz * 1.5);
  float ring = sin((arm ? ax : bp.y) * 95.0 + nz * 7.0 + bp.z * 20.0) * 0.5 + 0.5;
  float bunch = arm ? smoothstep(0.09, 0.0, abs(ax - uElbow)) : smoothstep(uHemY + 0.16, uHemY + 0.02, bp.y) * step(uKnee, bp.y);
  bunch = max(bunch, smoothstep(0.1, 0.0, vEdge) * 0.8);
  if (!arm && bp.y < uKnee + 0.3) bunch = max(bunch, smoothstep(0.1, 0.0, abs(bp.y - uKnee)) * 0.7);
  float fold = mix(drape, ring, clamp(bunch, 0.0, 1.0));
  // vis7: the back (what the camera sees 95 % of the time): a yoke seam across the shoulder blades, a centre-back box
  // pleat, and diagonal tension folds running from the blades down to the belt
  float seamD = 0.0;
  if (uYoke > -5.0 && !arm && uPrint < 0.5) {
    float back = smoothstep(-0.01, -0.05, bp.z);
    float seam = 1.0 - smoothstep(0.0015, 0.005, abs(bp.y - uYoke));
    float pleat = (1.0 - smoothstep(0.002, 0.01, abs(abs(bp.x) - 0.022))) * step(bp.y, uYoke) * smoothstep(uHemY, uHemY + 0.1, bp.y);
    float diag = sin((abs(bp.x) * 0.9 + (uYoke - bp.y) * 0.7) * 62.0 + nz * 4.0) * 0.5 + 0.5;
    float diagK = smoothstep(uYoke - 0.02, uYoke - 0.08, bp.y) * smoothstep(uHemY - 0.02, uHemY + 0.18, bp.y) * smoothstep(0.015, 0.09, abs(bp.x));
    fold = mix(fold, diag, back * diagK * 0.9);
    seamD = back * (seam * 0.3 + pleat * 0.18);
  }
  // vis7: bandana print (small pale dots, triplanar in bind space)
  if (uPrint > 0.5 && uPrint < 1.5) {
    vec3 q = bp * 90.0;
    float dx = 1.0 - smoothstep(0.14, 0.24, length(fract(q.yz) - 0.5)), dy = 1.0 - smoothstep(0.14, 0.24, length(fract(q.xz) - 0.5)), dz = 1.0 - smoothstep(0.14, 0.24, length(fract(q.xy) - 0.5));
    col = mix(col, uC2, (dx * w.x + dy * w.y + dz * w.z) * 0.55);
  }
  // vis7: knit cap: vertical ribs round the crown and a turned-up cuff (a smooth dome read as a helmet)
  float knit = 0.0;
  if (uPrint > 1.5) {
    float ang = atan(bp.x, bp.z);
    knit = sin(ang * 46.0) * 0.5 + 0.5;
    float cuff = smoothstep(uYoke + 0.045, uYoke + 0.035, bp.y);
    col *= mix(0.86 + 0.2 * knit, 0.78 + 0.12 * sin(bp.y * 900.0), cuff);
  }
  a6H = fold * 0.0045 * (uFoldK / 0.22) + (wv - 0.45) * 0.0006 - seamD * 0.004 + knit * 0.0012;
  float shade = 0.88 + (wv - 0.45) * 0.4 + (fold - 0.5) * uFoldK - seamD;
  shade *= 1.0 + uLining * (1.0 - smoothstep(0.0, 0.03, vEdge)) * 0.2;
  // grime: hems, the seat and the knees go darker and browner; salt bleaching on the shoulders
  float grime = (1.0 - smoothstep(0.0, 0.05, vEdge)) * 0.35 + smoothstep(uHemY, uHemY - 0.35, bp.y) * 0.3;
  grime *= (0.55 + 0.45 * a6n(bp * 31.0)) * uDirt;
  col = mix(col, col * vec3(0.62, 0.56, 0.48), clamp(grime, 0.0, 0.7));
  col = mix(col, vec3(dot(col, vec3(0.33))) * 1.08, smoothstep(0.3, 0.9, normalize(vRestN).y) * 0.25 * uDirt);
  diffuseColor.rgb = col * shade;
}`)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n normal = a6Bump(-vViewPosition, normal, a6H, faceDirection);');
  };
  mat.customProgramCacheKey = () => 'a6-cloth-v2'; // vis7
  return mat;
}

/** Skin: blur the painted muscles below the neck, set the tone, add tattoos / a scar for pirates. */
function skinMaterial(src: THREE.MeshStandardMaterial, look: Look, rig: Rig): THREE.MeshStandardMaterial {
  const c = src.clone();
  c.roughness = 0.72; c.metalness = 0; c.envMapIntensity = 0.3;
  c.color.set(0xffffff);
  const J = rig.j;
  const u = {
    uTone: { value: new THREE.Color(look.skin) }, uNeckY: { value: J.neck_01.y - 0.02 },
    uElbow: { value: J.lowerarm_l.x }, uWrist: { value: J.hand_l.x }, uArmY: { value: J.lowerarm_l.y },
    uHeadY: { value: J.Head.y }, uTattoo: { value: look.tattoo ? 1 : 0 }, uScar: { value: look.scar ? 1 : 0 },
  };
  c.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec3 uTone; uniform float uNeckY, uElbow, uWrist, uArmY, uHeadY, uTattoo, uScar; varying vec3 vRest;
${NOISE}`)
      .replace('#include <map_fragment>', `
#ifdef USE_MAP
{
  float face = smoothstep(uNeckY - 0.02, uNeckY + 0.04, vRest.y);
  vec4 sharp = texture2D(map, vMapUv);
  vec4 soft = texture2D(map, vMapUv, 3.5);
  vec3 s = mix(soft.rgb, sharp.rgb, face * 0.75);
  float l = dot(s, vec3(0.299, 0.587, 0.114));
  // tone from the look; keep a little of the painted chroma (lips, cheeks, knuckles) on the face only
  vec3 base = uTone * (0.78 + (l - 0.55) * mix(0.35, 0.9, face));
  vec3 painted = s * uTone / vec3(0.78, 0.6, 0.48);
  vec3 col = mix(base, painted, face * 0.35);
  // sun-dark forearms and hands, slight mottling (never blotchy)
  col *= 0.96 + 0.06 * a6n(vRest * 40.0);
  float ax = abs(vRest.x);
  if (uTattoo > 0.5 && ax > uElbow + 0.05 && ax < uWrist - 0.04) {
    float t = (ax - uElbow) / (uWrist - uElbow);
    float ang = atan(vRest.z + 0.07, vRest.y - uArmY);
    float band = smoothstep(0.012, 0.004, abs(t - 0.62)) + smoothstep(0.008, 0.002, abs(t - 0.68));
    float mark = smoothstep(0.22, 0.12, length(vec2((t - 0.42) * 3.2, (ang - 1.4) * 0.35)));
    float waves = smoothstep(0.03, 0.0, abs(fract(ang * 1.6 + t * 9.0) - 0.5) - 0.42) * step(abs(t - 0.52), 0.035);
    col = mix(col, vec3(0.13, 0.17, 0.2) * (l + 0.4), clamp(band + mark + waves, 0.0, 1.0) * 0.8);
  }
  if (uScar > 0.5 && vRest.z > 0.03) {
    vec2 q = vec2(vRest.x - 0.042, vRest.y - (uHeadY + 0.075));
    float sd = abs(q.y + q.x * 1.3) ; float along = abs(q.x * 0.8 - q.y * 0.6);
    col = mix(col, col * vec3(1.18, 0.86, 0.82), smoothstep(0.003, 0.0012, sd) * step(along, 0.03));
  }
  diffuseColor.rgb *= col;
}
#endif`);
  };
  c.customProgramCacheKey = () => 'a6-skin';
  return c;
}

// ───────────────────────── rigid kit ─────────────────────────
function leatherMat(c: number, rough = 0.78): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: c, map: leather(), roughness: rough, metalness: 0 });
  m.envMapIntensity = 0.5; return m;
}
const kitGeo: Record<string, THREE.BufferGeometry> = {};
function kg(name: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry { return (kitGeo[name] ??= make()); }

/** Rounded pouch with a flap, built in its own frame (x right, y up, z out from the body). */
function pouchGeo(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(0.085, 0.075, 0.04, 3, 3, 2);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const r = 1 - 0.18 * (Math.abs(x) / 0.0425) ** 2 * (Math.abs(y) / 0.0375) ** 2;
    p.setXYZ(i, x * r, y, z > 0 ? z * (0.85 + 0.3 * (1 - (y / 0.0375) ** 2)) : z);
  }
  g.computeVertexNormals();
  return g;
}
function flapGeo(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(0.09, 0.04, 0.008, 3, 1, 1);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i); if (y < 0) p.setY(i, y - 0.008 * (1 - (x / 0.045) ** 2)); }
  g.computeVertexNormals();
  return g;
}
/** Hanging cloth strip (knot tail): tapered, slightly twisted and curved. */
function tailGeo(len: number, w: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, len, 1, 6);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const t = (len / 2 - p.getY(i)) / len;
    p.setX(i, p.getX(i) * (1 - 0.45 * t) + Math.sin(t * 2.2) * 0.01);
    p.setZ(i, Math.sin(t * Math.PI) * 0.012 + p.getX(i) * t * 0.6);
    p.setY(i, p.getY(i) - len / 2);
  }
  g.computeVertexNormals();
  return g;
}
/** Three-cornered hat: a brim cocked up on three sides around a low crown, felt with a brass-edged trim. */
function tricornGeo(): THREE.BufferGeometry {
  const seg = 48, ring = 5; const verts: number[] = []; const idx: number[] = [];
  for (let r = 0; r <= ring; r++) {
    const rr = 0.105 + (r / ring) * 0.14;
    for (let s = 0; s <= seg; s++) {
      const a = (s / seg) * Math.PI * 2;
      const cock = Math.pow(Math.max(0, Math.cos(1.5 * (a - Math.PI / 2))), 0.7); // three lobes, one point at the front
      const t = r / ring;
      const lift = t * t * (0.075 + 0.02 * cock) * (0.35 + 0.65 * (1 - cock));
      const k = 1 - 0.18 * cock * t; // corners pulled in a touch
      verts.push(Math.cos(a) * rr * k, lift + 0.004 * Math.sin(a * 5), Math.sin(a) * rr * k * 1.08);
    }
  }
  const W = seg + 1;
  for (let r = 0; r < ring; r++) for (let s = 0; s < seg; s++) { const a = r * W + s, b = a + W; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  // crown: a low dome
  const base = verts.length / 3; const cr = 6;
  for (let r = 0; r <= cr; r++) {
    const ph = (r / cr) * Math.PI * 0.5; const rr = 0.108 * Math.cos(ph) * (1 + 0.05 * (1 - r / cr)); const y = 0.11 * Math.sin(ph);
    for (let s = 0; s <= seg; s++) { const a = (s / seg) * Math.PI * 2; verts.push(Math.cos(a) * rr, y, Math.sin(a) * rr * 1.1); }
  }
  for (let r = 0; r < cr; r++) for (let s = 0; s < seg; s++) { const a = base + r * W + s, b = a + W; idx.push(a, a + 1, b, b, a + 1, b + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

/** Attach a rigid piece authored in bind space at `p` (rotated by `q`) to `bone`. */
function attachRigid(body: THREE.SkinnedMesh, boneName: string, obj: THREE.Object3D, p: THREE.Vector3, q = new THREE.Quaternion()): void {
  const bi = body.skeleton.bones.findIndex((b) => b.name === boneName);
  if (bi < 0) return;
  const bone = body.skeleton.bones[bi];
  const m = new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1)).premultiply(body.bindMatrix).premultiply(body.skeleton.boneInverses[bi]);
  m.decompose(obj.position, obj.quaternion, obj.scale);
  obj.userData.a6kit = true;
  obj.traverse((o) => { o.castShadow = true; o.receiveShadow = true; });
  bone.add(obj);
}

/** Body surface radius at height y toward angle a (around the pelvis axis), from the bind mesh. */
function bodyRadius(info: BodyInfo, y: number, a: number, cx = 0, cz = 0): number {
  const pos = info.geo.getAttribute('position'); let best = 0.12; let bestDot = -2;
  const dx = Math.sin(a), dz = Math.cos(a);
  for (let i = 0; i < info.count; i++) {
    if (Math.abs(pos.getY(i) - y) > 0.015) continue;
    const x = pos.getX(i) - cx, z = pos.getZ(i) - cz; const r = Math.hypot(x, z); if (r < 1e-3 || r > 0.4) continue;
    const dt = (x * dx + z * dz) / r;
    if (dt > bestDot) { bestDot = dt; best = r; }
  }
  return best;
}

// ───────────────────────── dressing ─────────────────────────
interface DressState { body: THREE.SkinnedMesh; added: THREE.Object3D[]; hidden: THREE.Object3D[]; origGeo: THREE.BufferGeometry; origMat: THREE.Material | THREE.Material[] }
const states = new WeakMap<THREE.Object3D, DressState>();

/**
 * Dress a loaded character model (`root` = the model instance). Safe to call again with another look: the
 * previous wardrobe is removed first. Returns false if the model has no recognisable base body.
 */
export function dressCharacter(root: THREE.Object3D, look: Look): boolean {
  undress(root);
  let body: THREE.SkinnedMesh | null = null; const extras: THREE.Mesh[] = []; const outfit: THREE.Mesh[] = []; const hair: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh; if (!m.isMesh) return;
    const mn = ((m.material as THREE.Material).name || '');
    if (/superhero/i.test(mn)) body = m;
    else if (/_(Peasant|Ranger)_/i.test(m.name) || /Regular_(Male|Female)/i.test(mn)) outfit.push(m);
    else if (/hair/i.test(mn) && !/brow/i.test(m.name)) hair.push(m);
    if (/brow|feet|boot/i.test(m.name)) extras.push(m);
  });
  if (!body) return false;
  const B = body as THREE.SkinnedMesh;
  const info = analyse(B, extras);
  const st: DressState = { body: B, added: [], hidden: [], origGeo: B.geometry, origMat: B.material };
  states.set(root, st);
  const r = info.rig; const J = r.j;
  const hide = (o: THREE.Object3D) => { if (o.visible) { o.visible = false; o.userData.keepHidden = true; st.hidden.push(o); } };
  // original outfit: boots stay (and whatever the look keeps), the rest goes
  for (const m of outfit) {
    if (/Feet/i.test(m.name)) continue;
    if (look.keep && look.keep.test(m.name)) {
      // kept fantasy pieces (hood, bandoliers) go dark and dirty so they sit with the pirate palette
      for (const mm of ([] as THREE.Material[]).concat(m.material)) (mm as THREE.MeshStandardMaterial).color?.setHex(0x5a4e46);
      continue;
    }
    hide(m);
  }
  // scalp hair goes under a bandana / cap / hat; beards and brows stay
  if (look.head !== 'hair' && look.head !== 'hood') for (const h of hair) {
    if (/beard|brow/i.test(h.name)) continue;
    const g = h.geometry; g.computeBoundingBox(); if (g.boundingBox!.max.y > J.Head.y + 0.12) hide(h);
  }
  for (const h of hair) for (const mm of ([] as THREE.Material[]).concat(h.material)) { (mm as THREE.MeshStandardMaterial).color?.set(look.hair); strandHair(mm as THREE.MeshStandardMaterial); } // vis7: strands

  const coat = look.coat != null;
  const armX = J.upperarm_l.x - 0.01;
  const shirtF = shirtField(r, look, false);
  const trouF = trouserField(r);
  const beltY0 = J.pelvis.y + 0.045, beltY1 = J.pelvis.y + 0.095;
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, name: string) => {
    const sm = new THREE.SkinnedMesh(geo, mat); sm.name = `a6_${name}`;
    sm.bind(B.skeleton, B.bindMatrix); sm.frustumCulled = false; sm.castShadow = true; sm.receiveShadow = true;
    B.parent!.add(sm); st.added.push(sm);
  };
  const sk = `${look.sleeve.toFixed(2)}`;
  add(shell(info, `shirt${sk}`, shirtF), clothMaterial({ color: look.shirt, color2: look.shirt2, stripes: look.stripes, armX, hemY: J.pelvis.y, lining: 1, weaveScale: 11, dirt: 0.8, elbow: J.lowerarm_l.x, yoke: J.neck_01.y - 0.11, foldK: 0.46 }), 'shirt'); // vis7: back yoke + folds
  add(shell(info, 'trousers', trouF), clothMaterial({ color: look.trousers, armX, hemY: J.calf_l.y + 0.1, weaveScale: 8, dirt: 1.2, knee: J.calf_l.y }), 'trousers');
  const fields: Field[] = [shirtF, trouF];
  if (coat) {
    const coatLook = { ...look, sleeve: 0.97 };
    const cf = shirtField(r, coatLook, true);
    add(shell(info, 'coat', cf), clothMaterial({ color: look.coat!, color2: look.coatTrim, armX, hemY: J.pelvis.y - 0.3, trimW: 0.018, weaveScale: 14, dirt: 0.6, rough: 0.9 }), 'coat');
    fields.push(cf);
    addCoatSkirt(st, B, info, look);
  }
  // belt (or sash) over the trousers
  if (look.sash != null) {
    const sf = bandField(r, beltY0 - 0.025, beltY1 + 0.035, 0.03);
    add(shell(info, 'sash', sf), clothMaterial({ color: look.sash, armX, hemY: -9, weaveScale: 14, dirt: 0.4 }), 'sash');
    const tm = clothlessMat(look.sash);
    for (const [k, dx] of [[0, 0], [1, 0.03]] as const) {
      const t = new THREE.Mesh(kg(`tail${k}`, () => tailGeo(k ? 0.3 : 0.24, 0.07)), tm);
      const rr = bodyRadius(info, beltY0 + 0.02, Math.PI * 0.62) + 0.03;
      attachRigid(B, 'pelvis', t, new THREE.Vector3(Math.sin(Math.PI * 0.62) * rr + dx, beltY0 + 0.03, Math.cos(Math.PI * 0.62) * rr), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.15, Math.PI * 0.62, k ? -0.12 : 0.1)));
      st.added.push(t);
    }
  } else {
    add(shell(info, 'belt', bandField(r, beltY0, beltY1, 0.021)), beltMaterial(look.belt), 'belt');
    // buckle
    const fr = bodyRadius(info, (beltY0 + beltY1) / 2, 0) + 0.023;
    const buckle = new THREE.Mesh(kg('buckle', () => new THREE.TorusGeometry(0.022, 0.0045, 6, 4)), new THREE.MeshStandardMaterial({ color: 0x8a7a5a, metalness: 0.85, roughness: 0.45 }));
    attachRigid(B, 'pelvis', buckle, new THREE.Vector3(0, (beltY0 + beltY1) / 2, fr), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 4));
    st.added.push(buckle);
  }
  if (look.pouches) {
    const lm = leatherMat(0x7a5a3e);
    for (const a of [Math.PI * 0.3, Math.PI * 0.78, -Math.PI * 0.85]) {
      const y = (beltY0 + beltY1) / 2 - 0.022;
      const rr = bodyRadius(info, y, a) + 0.04;
      const g = new THREE.Group();
      const p = new THREE.Mesh(kg('pouch', pouchGeo), lm); g.add(p);
      const f = new THREE.Mesh(kg('flap', flapGeo), lm); f.position.set(0, 0.028, 0.019); f.rotation.x = -0.15; g.add(f);
      attachRigid(B, 'pelvis', g, new THREE.Vector3(Math.sin(a) * rr, y, Math.cos(a) * rr), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), a));
      st.added.push(g);
    }
  }
  // headwear
  if (look.head === 'bandana' || look.head === 'cap') {
    const cap = look.head === 'cap';
    add(shell(info, cap ? 'cap' : 'bandana', scalpField(r, cap)), clothMaterial({ color: look.headCol, color2: cap ? look.headCol : 0xb9ab8c, print: cap ? 2 : 1, yoke: cap ? r.browY : -9, foldK: cap ? 0.22 : 0.4, armX: 9, hemY: -9, weaveScale: cap ? 30 : 16, dirt: 0.3, lining: cap ? 0 : 0 }), cap ? 'cap' : 'bandana');
    if (!cap) {
      const tm = clothlessMat(look.headCol);
      const back = new THREE.Vector3(0, J.Head.y + 0.07, -0.08);
      // find the back of the skull at knot height
      const pos = info.geo.getAttribute('position'); let minZ = 0;
      for (let i = 0; i < info.count; i++) if (info.head[i] > 0.6 && Math.abs(pos.getY(i) - back.y) < 0.012 && Math.abs(pos.getX(i)) < 0.02) minZ = Math.min(minZ, pos.getZ(i));
      back.z = minZ - 0.012;
      const knot = new THREE.Mesh(kg('knot', () => new THREE.SphereGeometry(0.02, 8, 6)), tm); knot.scale.set(1.2, 0.8, 0.7);
      attachRigid(B, 'Head', knot, back); st.added.push(knot);
      for (const s of [-1, 1]) {
        const t = new THREE.Mesh(kg('btail', () => tailGeo(0.11, 0.035)), tm);
        attachRigid(B, 'Head', t, back.clone().add(new THREE.Vector3(s * 0.01, 0, -0.005)), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.35, Math.PI, s * 0.3)));
        st.added.push(t);
      }
    }
  } else if (look.head === 'tricorn') {
    const hat = new THREE.Mesh(kg('tricorn', tricornGeo), new THREE.MeshStandardMaterial({ color: look.headCol, roughness: 0.95, side: THREE.DoubleSide }));
    attachRigid(B, 'Head', hat, new THREE.Vector3(0, r.browY + 0.035, -0.01), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.08, 0, 0)));
    st.added.push(hat);
  }
  // body: drop skin deep under the cloth; new skin shading
  const footY = J.foot_l.y + 0.1;
  fields.push((_x, y, _z, _h, o) => { o.d = footY - y + 0.035; o.off = 0; });
  B.geometry = cutBody(info, `${sk}|${coat ? 'c' : ''}`, fields, 0.035);
  st.origMat = B.material;
  B.material = skinMaterial(B.material as THREE.MeshStandardMaterial, look, r);
  return true;
}

/**
 * vis7: hair read as one glossy shell (a yellow helmet from behind). Break it into strands: fine streaks along the
 * fall of the hair (bind-space, mostly vertical, combed back over the crown), darker roots, a soft sheen band, rough.
 */
function strandHair(m: THREE.MeshStandardMaterial): void {
  if (!m || m.userData.vis7Strands) return; m.userData.vis7Strands = true;
  m.roughness = 0.72; m.metalness = 0;
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vHairP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvHairP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vHairP;
float vh7(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn7(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(vh7(i), vh7(i+vec2(1,0)), f.x), mix(vh7(i+vec2(0,1)), vh7(i+vec2(1,1)), f.x), f.y); }`)
      .replace('#include <map_fragment>', `#include <map_fragment>
{
  // strands run down the sides / back and front-to-back over the crown: coordinate across the strands = azimuth
  float az = atan(vHairP.x, vHairP.z);
  vec2 q = vec2(az * 38.0, vHairP.y * 6.0);
  float s1 = vn7(q * vec2(1.0, 1.0)), s2 = vn7(q * vec2(2.7, 1.6) + 7.0), s3 = vn7(q * vec2(6.0, 2.2) + 3.0);
  float strand = s1 * 0.45 + s2 * 0.35 + s3 * 0.2;
  float clump = smoothstep(0.25, 0.75, vn7(vec2(az * 9.0, vHairP.y * 2.0) + 11.0));
  diffuseColor.rgb *= 0.55 + 0.75 * strand * (0.7 + 0.3 * clump);
}`);
  };
  m.customProgramCacheKey = () => 'vis7-hair';
  m.needsUpdate = true;
}

function beltMaterial(c: number): THREE.MeshStandardMaterial {
  const m = clothMaterial({ color: c, armX: 9, hemY: -9, weaveScale: 3, dirt: 0.2, rough: 0.7 });
  return m;
}
function clothlessMat(c: number): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: c, roughness: 0.95, side: THREE.DoubleSide }); m.envMapIntensity = 0.4; return m;
}

/** Captain's coat skirt: an open-fronted cone from the waist to the knee, back panels riding the thighs. */
function addCoatSkirt(st: DressState, B: THREE.SkinnedMesh, info: BodyInfo, look: Look): void {
  const J = info.rig.j; const bones = B.skeleton.bones;
  const bi = (n: string) => Math.max(0, bones.findIndex((b) => b.name === n));
  const pel = bi('pelvis'), tl = bi('thigh_l'), tr = bi('thigh_r');
  const y0 = J.pelvis.y + 0.02, y1 = J.calf_l.y + 0.02; const rows = 8, seg = 28; const gap = 0.42;
  const P: number[] = [], SI: number[] = [], SW: number[] = [], R: number[] = [], E: number[] = [], N: number[] = []; const I: number[] = [];
  const r0: number[] = [];
  for (let s = 0; s <= seg; s++) { const a = gap + (s / seg) * (Math.PI * 2 - 2 * gap); r0.push(bodyRadius(info, y0, a) + 0.03); }
  for (let rr = 0; rr <= rows; rr++) {
    const t = rr / rows; const y = THREE.MathUtils.lerp(y0, y1, t);
    for (let s = 0; s <= seg; s++) {
      const a = gap + (s / seg) * (Math.PI * 2 - 2 * gap);
      const rad = r0[s] + t * 0.05 + t * t * 0.03;
      const x = Math.sin(a) * rad * 1.15, z = Math.cos(a) * rad;
      P.push(x, y, z); R.push(x, y, z); N.push(Math.sin(a), 0, Math.cos(a));
      E.push(Math.min(Math.min(s, seg - s) / seg * 2, (rows - rr) / rows) * 0.2);
      const side = THREE.MathUtils.clamp(0.5 + x / 0.16, 0, 1);
      const legW = smoothstep(0.05, 0.6, t);
      SI.push(pel, tl, tr, 0); SW.push(1 - legW, legW * side, legW * (1 - side), 0);
    }
  }
  const W = seg + 1;
  for (let rr = 0; rr < rows; rr++) for (let s = 0; s < seg; s++) { const a = rr * W + s, b = a + W; I.push(a, b, a + 1, b, b + 1, a + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('aRest', new THREE.Float32BufferAttribute(R, 3));
  g.setAttribute('aEdge', new THREE.Float32BufferAttribute(E, 1));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(SI, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(SW, 4));
  g.setIndex(I);
  const sm = new THREE.SkinnedMesh(g, clothMaterial({ color: look.coat!, color2: look.coatTrim, armX: 9, hemY: J.pelvis.y - 0.3, trimW: 0.009, weaveScale: 14, dirt: 0.6, rough: 0.9 }));
  sm.name = 'a6_coatskirt';
  sm.bind(B.skeleton, B.bindMatrix); sm.frustumCulled = false; sm.castShadow = true; sm.receiveShadow = true;
  B.parent!.add(sm); st.added.push(sm);
}

export function undress(root: THREE.Object3D): void {
  const st = states.get(root); if (!st) return;
  for (const o of st.added) { o.removeFromParent(); o.traverse((x) => { const m = x as THREE.Mesh; if (m.isMesh) (m.material as THREE.Material).dispose(); }); }
  for (const o of st.hidden) { o.visible = true; delete o.userData.keepHidden; }
  st.body.geometry = st.origGeo;
  (st.body.material as THREE.Material).dispose?.();
  st.body.material = st.origMat;
  states.delete(root);
}
export function isDressed(root: THREE.Object3D): boolean { return states.has(root); }

/** Re-dress a character somewhere under `root` (e.g. an avatar's object3d) with another look. */
export function restyle(root: THREE.Object3D, look: Look): boolean {
  let target: THREE.Object3D | null = null;
  root.traverse((o) => { if (!target && states.has(o)) target = o; });
  if (!target) return false;
  return dressCharacter(target, look);
}
