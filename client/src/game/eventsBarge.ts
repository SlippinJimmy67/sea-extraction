/**
 * vis7: the supply barge as a real flat-deck work barge, dressed over the very boxes the sim collides with
 * (shared/events.ts BARGE_BOXES): a lofted steel hull with flared sides and a raked bow, a dark boot-top at the
 * waterline, rub rails, plated bulwarks with stays and freeing ports, double bitts, hatch covers, tarp-lashed cargo,
 * a cargo net and rope coils, corrugated containers with door gear, and a small wheelhouse with framed windows,
 * a railed roof, a mast and a banded funnel. All steel shares the scanned rust textures + the weathering shader.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BARGE, BARGE_BOXES } from '@shared/events';
import { getTexture, loadAsset } from '../assets/loader';
import type { AssetKey } from '../assets/manifest';
import { applyWeathering } from '../render/weathering';

type TexBase = 'rusty_painted_metal' | 'rusty_metal_sheet' | 'rusty_metal_02' | 'rusty_corrugated_iron' | 'rust_coarse_01' | 'hessian_230' | 'metal_grate_rusty';
/** Scanned PBR steel/cloth: albedo tinted by `color`, normal map, repeat in metres (UVs are authored in metres). */
function pbr(base: TexBase, color: number, perM: number, o: { rough?: number; metal?: number; streaks?: number; chips?: number; vc?: boolean; side?: THREE.Side } = {}): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color, roughness: o.rough ?? 0.8, metalness: o.metal ?? 0.25, vertexColors: !!o.vc, side: o.side ?? THREE.FrontSide });
  const set = (key: string, slot: 'map' | 'normalMap') => getTexture(key as AssetKey).then((t) => {
    const c = t.clone(); c.repeat.set(perM, perM); c.needsUpdate = true; m[slot] = c; if (slot === 'normalMap') m.normalScale.set(0.8, 0.8); m.needsUpdate = true;
  }, () => {});
  void set(`tex_${base}_diff`, 'map'); void set(`tex_${base}_nor`, 'normalMap');
  applyWeathering(m, { streaks: o.streaks ?? 1.6, moss: 0.15, chips: o.chips ?? 1.2 });
  return m;
}

/** UVs in metres for a box (each face mapped by its own two axes). */
function boxM(w: number, h: number, d: number): THREE.BoxGeometry {
  const g = new THREE.BoxGeometry(w, h, d); const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i));
    if (ax > 0.5) uv.setXY(i, p.getZ(i), p.getY(i)); else if (ay > 0.5) uv.setXY(i, p.getX(i), p.getZ(i)); else uv.setXY(i, p.getX(i), p.getY(i));
  }
  return g;
}

/**
 * Lofted hull: stations along z, a 6-point section (flared topsides, hard chine, flat bottom), the bottom raking up
 * into a spoon bow over the last 3.4 m and a short rake at the stern. Vertex colour: a dark boot-top under ~0.25 m.
 */
function hullGeo(): THREE.BufferGeometry {
  const hx = BARGE.hx, hz = BARGE.hz, top = BARGE.deck, bot = -2.2;
  const zs: number[] = []; for (let z = -hz; z <= hz + 1e-6; z += 0.5) zs.push(z);
  const P: number[] = [], UV: number[] = [], C: number[] = [], I: number[] = [];
  const sec = (z: number): [number, number][] => {
    const tb = THREE.MathUtils.smoothstep(z, hz - 3.4, hz), ts = THREE.MathUtils.smoothstep(-z, hz - 1.6, hz);
    const rake = Math.pow(tb, 1.4) * 2.9 + ts * 1.1;
    const yb = bot + rake, yc = Math.min(top - 0.3, bot + 0.35 + rake * 1.02);
    const sheer = tb * 0.12; // the bow rises a hand's width
    const wd = hx + 0.06, wc = hx - 0.06 - tb * 0.1, wb = hx - 0.42 - tb * 0.2;
    // two points at the waterline on the flare (the boot-top edge), collapsing onto the chine where the rake lifts it
    const wlx = (y: number) => wc + (wd - wc) * THREE.MathUtils.clamp((y - yc) / (top + sheer - yc), 0, 1);
    const y1 = Math.max(yc, 0.36), y2 = Math.max(yc, 0.26);
    return [[-wd, top + sheer], [-wlx(y1), y1], [-wlx(y2), y2], [-wc, yc], [-wb, yb], [wb, yb], [wc, yc], [wlx(y2), y2], [wlx(y1), y1], [wd, top + sheer]];
  };
  const ring = zs.map(sec);
  const len = (s: [number, number][]) => { const L = [0]; for (let k = 1; k < s.length; k++) L.push(L[k - 1] + Math.hypot(s[k][0] - s[k - 1][0], s[k][1] - s[k - 1][1])); return L; };
  // each section edge is its own strip (hard chines: split normals)
  const NE = ring[0].length - 1;
  for (let e = 0; e < NE; e++) {
    const base = P.length / 3;
    for (let i = 0; i < zs.length; i++) {
      const s = ring[i]; const L = len(s);
      for (const k of [e, e + 1]) {
        P.push(s[k][0], s[k][1], zs[i]); UV.push(zs[i], e === NE / 2 ? s[k][0] : L[k]);
        // boot-top: the faces below the waterline points are dark anti-fouling; a pale scum line right at it
        const below = e === 1 || e === NE - 2 ? 0.9 : (e >= 2 && e <= NE - 3) ? 0.3 : 1; C.push(below, below * (below < 0.5 ? 0.92 : 1), below * (below < 0.5 ? 0.86 : 1));
      }
    }
    for (let i = 0; i < zs.length - 1; i++) { const a = base + i * 2, b = a + 2; I.push(a, a + 1, b, a + 1, b + 1, b); }
  }
  // transoms (bow and stern ends): fan from the deck-edge centre
  for (const [i, flip] of [[zs.length - 1, false], [0, true]] as const) {
    const s = ring[i]; const z = zs[i]; const base = P.length / 3;
    for (const [x, y] of s) { P.push(x, y, z); UV.push(x, y); const boot = y < 0.3 ? 0.3 : 1; C.push(boot, boot * (y < 0.3 ? 0.92 : 1), boot * (y < 0.3 ? 0.86 : 1)); }
    for (let k = 1; k < s.length - 1; k++) flip ? I.push(base, base + k + 1, base + k) : I.push(base, base + k, base + k + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3)); g.setIndex(I);
  g.computeVertexNormals();
  return g;
}

/** Tarp drawn over a heap of boxes: a grid draped on the heap's height field, sagging between tops, skirt to deck. */
function tarpGeo(w: number, d: number, boxes: [number, number, number, number, number][]): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w + 0.6, d + 0.6, 34, 40); g.rotateX(-Math.PI / 2);
  const p = g.attributes.position; const uv = g.attributes.uv;
  const height = (x: number, z: number) => {
    let h = 0;
    for (const [bx, bz, hx, hz, bh] of boxes) {
      const dx = Math.max(0, Math.abs(x - bx) - hx), dz = Math.max(0, Math.abs(z - bz) - hz); const dd = Math.hypot(dx, dz);
      h = Math.max(h, bh * Math.max(0, 1 - dd / 0.55) ** 1.6);
    }
    return h;
  };
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    let y = height(x, z);
    const wr = Math.sin(x * 7.1 + z * 2.3) * Math.sin(z * 5.3 - x * 1.7) * 0.025; // wrinkles
    y = Math.max(0.02, y + wr - 0.05 * Math.sin(x * 3.0) * Math.sin(z * 2.6));
    p.setY(i, y); uv.setXY(i, x, z);
  }
  g.computeVertexNormals();
  return g;
}

function tube(pts: THREE.Vector3[], r: number, seg = 24): THREE.BufferGeometry { return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), seg, r, 5, false); }

export function buildBarge(): { root: THREE.Group; stack: THREE.Vector3 } {
  const root = new THREE.Group(); root.name = 'event_barge';
  const D = BARGE.deck, hx = BARGE.hx, hz = BARGE.hz;
  const hullM = pbr('rusty_painted_metal', 0x9a4a34, 0.35, { vc: true, streaks: 2.2, chips: 1.4 }); // red-oxide, boot-top in vertex colour
  const deckM = pbr('rusty_metal_sheet', 0x7a7266, 0.4, { rough: 0.9, streaks: 0.6 });
  const tealM = pbr('rusty_painted_metal', 0x5f8a84, 0.45, { streaks: 1.8 });                     // faded teal bulwarks
  const whiteM = pbr('rusty_painted_metal', 0xd2c9b4, 0.5, { streaks: 2.0, chips: 1.6 });          // wheelhouse
  const darkM = pbr('rust_coarse_01', 0x4a4440, 0.6, { rough: 0.75, metal: 0.4, streaks: 1.0 });   // rub rails, bitts, fittings
  const contA = pbr('rusty_corrugated_iron', 0x4f7a77, 0.42, { streaks: 1.6 });
  const contB = pbr('rusty_corrugated_iron', 0x9a5434, 0.42, { streaks: 1.6 });
  const contTop = pbr('rusty_metal_sheet', 0x6a6258, 0.4);
  const rampM = pbr('metal_grate_rusty', 0x8a8478, 0.6, { metal: 0.45 });
  const tarpM = pbr('hessian_230', 0x6a7248, 0.9, { rough: 0.97, metal: 0, streaks: 0.5, chips: 0, side: THREE.DoubleSide });
  const ropeM = new THREE.MeshStandardMaterial({ color: 0x8a7656, roughness: 0.95 });
  const glassM = new THREE.MeshStandardMaterial({ color: 0x18242c, roughness: 0.12, metalness: 0.7, envMapIntensity: 0.9 });
  const add = (g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, shadow = true): THREE.Mesh => {
    const o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.castShadow = shadow; o.receiveShadow = true; root.add(o); return o;
  };

  // ── hull, deck, rub rails ──
  add(hullGeo(), hullM);
  const deck = new THREE.PlaneGeometry(hx * 2 + 0.1, hz * 2, 1, 1); deck.rotateX(-Math.PI / 2);
  { const uv = deck.attributes.uv, p = deck.attributes.position; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i), p.getZ(i)); }
  add(deck, deckM, 0, D + 0.004, 0, false);
  // weld seams across the deck plating every 2.4 m + a drain gutter at each side
  const seams: THREE.BufferGeometry[] = [];
  for (let z = -hz + 1.6; z < hz - 0.5; z += 2.4) seams.push(new THREE.BoxGeometry(hx * 2 - 0.3, 0.012, 0.05).translate(0, D + 0.01, z));
  for (const s of [-1, 1]) seams.push(new THREE.BoxGeometry(0.06, 0.02, hz * 2 - 0.4).translate(s * (hx - 0.45), D + 0.01, 0));
  add(mergeGeometries(seams)!, darkM, 0, 0, 0, false);
  const rails: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) for (const [y, r] of [[D - 0.08, 0.13], [0.55, 0.1]] as const) {
    rails.push(new THREE.CylinderGeometry(r, r, hz * 2 - (y < 1 ? 3.2 : 0.4), 8, 1).rotateX(Math.PI / 2).translate(s * (hx + 0.06 + (y < 1 ? -0.02 : 0)), y, y < 1 ? -1.1 : 0));
  }
  rails.push(new THREE.CylinderGeometry(0.13, 0.13, hx * 2, 8).rotateZ(Math.PI / 2).translate(0, D - 0.06, hz + 0.02)); // bow fender bar
  rails.push(new THREE.CylinderGeometry(0.13, 0.13, hx * 2, 8).rotateZ(Math.PI / 2).translate(0, D - 0.08, -hz - 0.04));
  add(mergeGeometries(rails.map((g) => g.toNonIndexed()))!, darkM);

  // ── bulwarks (dressing their collider boxes): plate, cap rail, stays inside, freeing ports at the foot ──
  const stays: THREE.BufferGeometry[] = []; const caps: THREE.BufferGeometry[] = []; const ports: THREE.BufferGeometry[] = [];
  BARGE_BOXES.slice(1, 6).forEach((b) => {
    const w = b.hx * 2, d = b.hz * 2, h = b.y1 - b.y0;
    add(boxM(w, h, d), tealM, b.lx, b.y0 + h / 2, b.lz);
    const along = d > w; const L = along ? d : w;
    caps.push((along ? new THREE.BoxGeometry(w + 0.12, 0.07, d + 0.06) : new THREE.BoxGeometry(w + 0.06, 0.07, d + 0.12)).translate(b.lx, b.y1 + 0.035, b.lz));
    const inward = along ? -Math.sign(b.lx) : -Math.sign(b.lz);
    for (let t = -L / 2 + 0.7; t < L / 2 - 0.3; t += 1.6) {
      const x = along ? b.lx + inward * (b.hx + 0.12) : b.lx + t, z = along ? b.lz + t : b.lz + inward * (b.hz + 0.12);
      const st = new THREE.BoxGeometry(along ? 0.24 : 0.05, h * 0.85, along ? 0.05 : 0.24); st.translate(x, b.y0 + h * 0.43, z); stays.push(st);
      if (Math.abs(t) % 3.2 < 1.6 && L > 6) { // freeing port: a dark slot at deck level on the outside
        const px = along ? b.lx - inward * (b.hx + 0.005) : b.lx + t + 0.8, pz = along ? b.lz + t + 0.8 : b.lz - inward * (b.hz + 0.005);
        ports.push(new THREE.BoxGeometry(along ? 0.02 : 0.6, 0.16, along ? 0.6 : 0.02).translate(px, b.y0 + 0.1, pz));
      }
    }
  });
  add(mergeGeometries(caps)!, darkM); add(mergeGeometries(stays)!, tealM); add(mergeGeometries(ports)!, new THREE.MeshBasicMaterial({ color: 0x0c0d0e }), 0, 0, 0, false);

  // ── stern ramp (hinged slab over its collider) ──
  { const b = BARGE_BOXES[9]; const r = b.ramp!; const len = Math.hypot(b.hz * 2, r[1] - r[0]); const ang = Math.atan2(r[1] - r[0], b.hz * 2);
    const slab = add(boxM(b.hx * 2, 0.24, len), rampM, b.lx, (r[0] + r[1]) / 2 - 0.12, b.lz); slab.rotation.x = -ang;
    for (let k = 0; k < 9; k++) { const rib = new THREE.Mesh(new THREE.BoxGeometry(b.hx * 2 - 0.2, 0.07, 0.09), darkM); rib.position.set(0, 0.15, -len / 2 + 0.4 + k * (len - 0.8) / 8); slab.add(rib); }
    for (const s of [-1, 1]) { const ch = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.3, len), darkM); ch.position.set(s * (b.hx - 0.06), 0.1, 0); slab.add(ch); }
    // hinge knuckles + the lifting wires to a gantry
    for (const s of [-1, 1]) {
      add(new THREE.CylinderGeometry(0.16, 0.16, 0.5, 10).rotateZ(Math.PI / 2), darkM, s * 1.3, D - 0.05, -hz - 0.05);
      add(new THREE.BoxGeometry(0.18, 2.6, 0.18), darkM, s * 2.3, D + 1.3, -hz + 0.35);
      add(tube([new THREE.Vector3(s * 2.3, D + 2.5, -hz + 0.35), new THREE.Vector3(s * 1.7, D + 1.4, -hz - 2.4), new THREE.Vector3(s * 1.7, r[0] + 0.5, -hz - 5.2)], 0.018, 12), ropeM);
    }
    add(new THREE.BoxGeometry(4.8, 0.2, 0.2), darkM, 0, D + 2.6, -hz + 0.35);
  }

  // ── double bitts at the corners and midships, rope coils beside them ──
  const bitts: THREE.BufferGeometry[] = [];
  const bittAt = (x: number, z: number) => {
    bitts.push(new THREE.BoxGeometry(0.42, 0.06, 0.95).translate(x, D + 0.03, z));
    for (const dz of [-0.28, 0.28]) { bitts.push(new THREE.CylinderGeometry(0.15, 0.17, 0.55, 12).translate(x, D + 0.3, z + dz)); bitts.push(new THREE.CylinderGeometry(0.2, 0.2, 0.05, 12).translate(x, D + 0.58, z + dz)); }
  };
  for (const s of [-1, 1]) { bittAt(s * (hx - 0.75), hz - 3.4); bittAt(s * (hx - 0.75), -hz + 1.6); bittAt(s * (hx - 0.75), -1.6); }
  add(mergeGeometries(bitts.map((g) => g.toNonIndexed()))!, darkM);

  // ── hatches: low coamings with dogged lids ──
  for (const [x, z, w, d] of [[1.5, 6.3, 1.7, 1.6], [-1.4, -8.6, 1.8, 1.5]] as const) {
    add(boxM(w + 0.16, 0.14, d + 0.16), darkM, x, D + 0.07, z);
    const lid = add(boxM(w, 0.06, d), tealM, x, D + 0.17, z); lid.rotation.y = 0.01;
    for (const [dx, dz] of [[-w / 2, 0], [w / 2, 0], [0, -d / 2], [0, d / 2]]) add(new THREE.BoxGeometry(0.08, 0.1, 0.08), darkM, x + dx * 1.04, D + 0.15, z + dz * 1.04);
  }

  // ── shipping containers (their colliders): corrugated walls, roof sheet, corner posts, door gear on one end ──
  for (const [i, m] of [[7, contA], [8, contB]] as const) {
    const b = BARGE_BOXES[i]; const h = b.y1 - b.y0, w = b.hx * 2, d = b.hz * 2;
    const box = add(boxM(w - 0.08, h - 0.08, d - 0.08), [m, m, contTop, m, m, m] as unknown as THREE.Material, b.lx, b.y0 + h / 2, b.lz);
    void box;
    const frame: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) frame.push(new THREE.BoxGeometry(0.16, h, 0.16).translate(b.lx + sx * (b.hx - 0.08), b.y0 + h / 2, b.lz + sz * (b.hz - 0.08)));
    for (const sy of [0, 1]) for (const sx of [-1, 1]) frame.push(new THREE.BoxGeometry(0.12, 0.14, d).translate(b.lx + sx * (b.hx - 0.06), b.y0 + 0.07 + sy * (h - 0.14), b.lz));
    // door end (toward the stern): two leaves split, four lock bars with handles
    const zd = b.lz - b.hz - 0.01;
    frame.push(new THREE.BoxGeometry(0.03, h - 0.3, 0.03).translate(b.lx, b.y0 + h / 2, zd));
    for (const x of [-0.85, -0.35, 0.35, 0.85]) {
      frame.push(new THREE.CylinderGeometry(0.025, 0.025, h - 0.25, 6).translate(b.lx + x * (b.hx / 1.25), b.y0 + h / 2, zd - 0.04));
      frame.push(new THREE.BoxGeometry(0.06, 0.04, 0.16).translate(b.lx + x * (b.hx / 1.25) + 0.05, b.y0 + 1.1, zd - 0.1));
    }
    add(mergeGeometries(frame.map((g) => g.toNonIndexed()))!, darkM);
  }

  // ── tarp-lashed cargo mid-deck (boxes under a draped hessian tarp, lashing ropes over it) ──
  { const cx = 0.25, cz = -0.6;
    const heap: [number, number, number, number, number][] = [[-0.45, -0.7, 0.55, 0.65, 0.95], [0.55, -0.5, 0.45, 0.6, 0.75], [0.0, 0.75, 0.7, 0.5, 0.6], [0.6, 1.3, 0.35, 0.35, 0.95]];
    add(tarpGeo(2.4, 3.2, heap), tarpM, cx, D, cz);
    for (const z of [-0.9, 0.2, 1.1]) {
      const pts: THREE.Vector3[] = []; for (let k = 0; k <= 12; k++) { const x = -1.45 + k * (2.9 / 12); let y = 0; for (const [bx, bz, bhx, bhz, bh] of heap) if (Math.abs(x - bx) < bhx + 0.2 && Math.abs(z - bz) < bhz + 0.2) y = Math.max(y, bh + 0.03); pts.push(new THREE.Vector3(cx + x, D + Math.max(0.05, y), cz + z)); }
      add(tube(pts, 0.016, 30), ropeM, 0, 0, 0, false);
    }
  }

  // ── wheelhouse (its collider box): cabin, framed window band, door, overhanging railed roof, mast, funnel, vents ──
  { const b = BARGE_BOXES[6]; const h = b.y1 - b.y0; const w = b.hx * 2, d = b.hz * 2; const x0 = b.lx, z0 = b.lz, y0 = b.y0;
    add(boxM(w - 0.06, h - 0.2, d - 0.06), whiteM, x0, y0 + (h - 0.2) / 2, z0);
    add(boxM(w + 0.05, 0.45, d + 0.05), hullM, x0, y0 + 0.22, z0); // a red-oxide skirt
    const frames: THREE.BufferGeometry[] = []; const panes: THREE.BufferGeometry[] = [];
    const wy = y0 + 2.05, wh = 0.78;
    const windows = (nx: number, nz: number, span: number, n: number) => { // along a face with outward normal (nx, nz)
      const along = new THREE.Vector3(-nz, 0, nx); const out = new THREE.Vector3(nx, 0, nz);
      const fx = x0 + nx * (b.hx - 0.02), fz = z0 + nz * (b.hz - 0.02);
      const pw = (span - 0.25 * (n + 1)) / n;
      for (let k = 0; k < n; k++) {
        const t = -span / 2 + 0.25 + pw / 2 + k * (pw + 0.25);
        const c = new THREE.Vector3(fx, wy, fz).addScaledVector(along, t).addScaledVector(out, 0.01);
        const pane = new THREE.PlaneGeometry(pw, wh); pane.lookAt(out); pane.translate(c.x, c.y, c.z); panes.push(pane);
        for (const [dw, dh, ox, oy] of [[pw + 0.12, 0.07, 0, wh / 2], [pw + 0.12, 0.09, 0, -wh / 2], [0.07, wh, -pw / 2, 0], [0.07, wh, pw / 2, 0]] as const) {
          const f = new THREE.BoxGeometry(dw, dh, 0.06); f.lookAt(out); const o = c.clone().addScaledVector(along, ox).addScaledVector(out, 0.02); f.translate(o.x, o.y + oy, o.z); frames.push(f);
        }
      }
    };
    windows(0, 1, w, 4); windows(1, 0, d, 2); windows(-1, 0, d, 1); windows(0, -1, w, 2);
    add(mergeGeometries(panes)!, glassM, 0, 0, 0, false); add(mergeGeometries(frames.map((g) => g.toNonIndexed()))!, darkM, 0, 0, 0, false);
    // door on the port side (aft end), with a step and a handle
    add(boxM(0.04, 1.85, 0.8), tealM, x0 - b.hx - 0.01, y0 + 0.95, z0 - 0.95);
    add(new THREE.BoxGeometry(0.05, 0.05, 0.14), darkM, x0 - b.hx - 0.04, y0 + 1.0, z0 - 0.7);
    // roof: overhang + eyebrow over the front windows + rail
    add(boxM(w + 0.5, 0.12, d + 0.5), tealM, x0, b.y1 + 0.02, z0);
    add(boxM(w + 0.3, 0.05, 0.45), darkM, x0, wy + wh / 2 + 0.22, z0 + b.hz + 0.2);
    const rail: THREE.BufferGeometry[] = [];
    const rx = b.hx + 0.18, rz = b.hz + 0.18;
    for (const [ax, az, bx, bz] of [[-rx, -rz, rx, -rz], [rx, -rz, rx, rz], [rx, rz, -rx, rz], [-rx, rz, -rx, -rz]] as const) {
      const L = Math.hypot(bx - ax, bz - az); const n = Math.round(L / 0.9);
      for (let k = 0; k <= n; k++) rail.push(new THREE.CylinderGeometry(0.025, 0.025, 0.9, 5).translate(x0 + ax + (bx - ax) * k / n, b.y1 + 0.5, z0 + az + (bz - az) * k / n));
      for (const yy of [0.5, 0.94]) { const t = new THREE.CylinderGeometry(0.025, 0.025, L, 5); t.rotateZ(Math.PI / 2); t.rotateY(-Math.atan2(bz - az, bx - ax)); t.translate(x0 + (ax + bx) / 2, b.y1 + yy, z0 + (az + bz) / 2); rail.push(t); }
    }
    add(mergeGeometries(rail.map((g) => g.toNonIndexed()))!, darkM, 0, 0, 0, false);
    // mast with a yard, a lamp and a radar bar
    add(new THREE.CylinderGeometry(0.06, 0.08, 3.6, 8), darkM, x0 - 1.4, b.y1 + 1.8, z0 + 0.6);
    add(new THREE.BoxGeometry(1.5, 0.06, 0.06), darkM, x0 - 1.4, b.y1 + 2.9, z0 + 0.6);
    add(new THREE.BoxGeometry(0.9, 0.08, 0.16), darkM, x0 - 1.4, b.y1 + 2.4, z0 + 0.6).rotation.y = 0.6;
    add(new THREE.SphereGeometry(0.09, 8, 6), new THREE.MeshStandardMaterial({ color: 0xffd9a0, emissive: 0xffa24a, emissiveIntensity: 1.4 }), x0 - 1.4, b.y1 + 3.65, z0 + 0.6, false);
    // funnel: slightly raked, a red band under a sooty black top, a rain cap
    const fun = new THREE.Group(); fun.position.set(1.6, b.y1 + 0.1, 11.2); fun.rotation.x = -0.08; root.add(fun);
    const fm = (g: THREE.BufferGeometry, m: THREE.Material, y: number) => { const o = new THREE.Mesh(g, m); o.position.y = y; o.castShadow = true; fun.add(o); return o; };
    fm(new THREE.CylinderGeometry(0.46, 0.55, 2.0, 16), whiteM, 1.0);
    fm(new THREE.CylinderGeometry(0.465, 0.47, 0.35, 16), hullM, 1.85);
    fm(new THREE.CylinderGeometry(0.44, 0.46, 0.5, 16, 1, true), new THREE.MeshStandardMaterial({ color: 0x141312, roughness: 0.9, side: THREE.DoubleSide }), 2.25);
    for (const yy of [0.3, 1.2]) fm(new THREE.TorusGeometry(0.52 - yy * 0.04, 0.025, 6, 20).rotateX(Math.PI / 2), darkM, yy);
    // mushroom vents on the deck
    for (const [vx, vz] of [[-3.3, 6.8], [3.4, -6.4]] as const) {
      add(new THREE.CylinderGeometry(0.09, 0.11, 0.7, 10), darkM, vx, D + 0.35, vz);
      add(new THREE.CylinderGeometry(0.24, 0.12, 0.16, 12), tealM, vx, D + 0.74, vz);
    }
  }

  // ── loose deck dressing: a cargo net heaped on a sack pile, rope coils by the bitts, an oil drum pair ──
  const prop = (key: AssetKey, x: number, z: number, yaw: number, s = 1, y = D) => {
    void loadAsset(key).then((m) => { m.root.position.set(x, y, z); m.root.rotation.y = yaw; m.root.scale.setScalar(s); m.root.traverse((o) => { o.castShadow = true; o.receiveShadow = true; }); root.add(m.root); }, () => {});
  };
  prop('loot_sack', 3.2, -11.5, 0.4); prop('loot_sack', 2.7, -11.9, 2.1, 0.9); prop('loot_sack', 3.5, -12.1, 1.2, 0.85);
  prop('net_pile', 3.1, -11.8, 0.8, 1.1, D + 0.12);
  prop('rope_coil', -(hx - 1.5), hz - 3.4, 0.3); prop('rope_coil', hx - 1.5, -hz + 1.7, 1.9); prop('rope_coil', -(hx - 1.5), -1.0, 2.6, 0.9);
  prop('barrel', -3.4, 9.1, 0.2); prop('barrel', -3.5, 9.9, 1.3, 0.95);
  return { root, stack: new THREE.Vector3(1.6 + 0, BARGE.deck + 3.1 + 0.1 + 2.45, 11.2 - 0.2) };
}
