/**
 * OWNER: progression worker (round 3). Visible boat upgrades (procedural add-ons on top of the boat_* models), keyed
 * by the packed `BoatState.up`:
 *  - Hull plating: riveted dark-steel panels along both sides (2 / 4 / 6 per side), bolted to the topsides
 *  - Engine: a bigger outboard cowling (L2 twin exhaust stacks, L3 twin engines) on the transom
 *  - Cargo hold: lashed crates on deck (2 / 4 / 6), L3 with a pipe rack
 *  - Fuel tank: a jerrycan rack at the stern (1 / 2 / 3 rust-red cans)
 * Boat-local frame (shared/boats.ts): +Z bow, +X port, y = 0 at the design waterline.
 */
import * as THREE from 'three';
import { BOATS, gunwaleY, hullHalfBeam, deckHalfWidth, type BoatType } from '@shared/boats';
import { unpackUpgrades } from '@shared/progression';

const mats = {
  plate: new THREE.MeshStandardMaterial({ color: 0x46504f, roughness: 0.55, metalness: 0.6 }),
  rivet: new THREE.MeshStandardMaterial({ color: 0x8d8670, roughness: 0.4, metalness: 0.8 }),
  rust: new THREE.MeshStandardMaterial({ color: 0x8b4a2b, roughness: 0.75, metalness: 0.3 }),
  cowl: new THREE.MeshStandardMaterial({ color: 0x2d3b3c, roughness: 0.45, metalness: 0.35 }),
  cowl2: new THREE.MeshStandardMaterial({ color: 0xb8452f, roughness: 0.5, metalness: 0.2 }),
  crate: new THREE.MeshStandardMaterial({ color: 0x7a5a3a, roughness: 0.9 }),
  strap: new THREE.MeshStandardMaterial({ color: 0x3a2e22, roughness: 1 }),
  can: new THREE.MeshStandardMaterial({ color: 0xa0412a, roughness: 0.55, metalness: 0.35 }),
  pipe: new THREE.MeshStandardMaterial({ color: 0x5a5f5c, roughness: 0.5, metalness: 0.7 }),
};
const box = (w: number, h: number, d: number, m: THREE.Material) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.castShadow = true; return o; };

/** Build the add-on group for a boat type + packed upgrades. */
export function buildBoatUpgrades(type: BoatType, up: number): THREE.Group {
  const g = new THREE.Group(); g.name = 'prog-upgrades';
  const def = BOATS[type]; const u = unpackUpgrades(up); const L = def.length;
  // ---- Plating ----
  if (u.plating > 0) {
    const n = u.plating * 2;
    for (const side of [1, -1]) for (let i = 0; i < n; i++) {
      const z = -L * 0.36 + (i + 0.5) * (L * 0.62 / n);
      const top = def.lines ? gunwaleY(def, z) : def.freeboard;
      const yC = def.lines ? Math.max(0.12, top - 0.32) : top * 0.5;
      const hb = def.lines ? hullHalfBeam(def, z) : def.beam / 2;
      const h = def.lines ? Math.min(0.5, top - 0.02) : 0.22; const w = (L * 0.62) / n - 0.06;
      const p = box(0.035, h, w, mats.plate);
      p.position.set(side * (hb + 0.03), yC, z); p.rotation.y = side * 0; g.add(p);
      for (const dz of [-w / 2 + 0.07, w / 2 - 0.07]) for (const dy of [-h / 2 + 0.06, h / 2 - 0.06]) {
        const r = new THREE.Mesh(new THREE.SphereGeometry(0.022, 6, 4), mats.rivet); r.position.set(side * (hb + 0.055), yC + dy, z + dz); g.add(r);
      }
    }
  }
  // ---- Engine ----
  if (u.engine > 0 && def.motor) {
    const zT = -L / 2 + 0.05; const top = def.lines ? gunwaleY(def, -L / 2 + 0.1) : def.freeboard;
    const s = 0.9 + u.engine * 0.22;
    const engines = u.engine >= 3 ? [-0.28 * def.beam, 0.28 * def.beam] : [0];
    for (const x of engines) {
      const c = box(0.42 * s, 0.5 * s, 0.5 * s, u.engine >= 2 ? mats.cowl2 : mats.cowl); c.position.set(x, top + 0.18 * s, zT - 0.32 * s); g.add(c);
      const cap = box(0.38 * s, 0.08, 0.46 * s, mats.cowl); cap.position.set(x, top + 0.45 * s, zT - 0.32 * s); g.add(cap);
      const leg = box(0.12, 0.9, 0.18, mats.cowl); leg.position.set(x, top - 0.45, zT - 0.42 * s); g.add(leg);
      const prop = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.05, 10), mats.pipe); prop.rotation.x = Math.PI / 2; prop.position.set(x, top - 0.85, zT - 0.55 * s); g.add(prop);
      if (u.engine >= 2) { const ex = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.4, 8), mats.pipe); ex.position.set(x + 0.14 * s, top + 0.62 * s, zT - 0.2 * s); g.add(ex); }
    }
  }
  // ---- Cargo ----
  if (u.cargo > 0) {
    const n = u.cargo * 2; const z0 = def.deckZ0 + (def.deckZ1 - def.deckZ0) * 0.22, z1 = def.deckZ0 + (def.deckZ1 - def.deckZ0) * 0.62;
    for (let i = 0; i < n; i++) {
      const side = i % 2 ? 1 : -1; const k = Math.floor(i / 2);
      const z = z0 + (z1 - z0) * (u.cargo > 1 ? k / Math.max(1, u.cargo - 1) : 0.5);
      const hw = Math.max(0.3, deckHalfWidth(def, z)); const s = Math.min(0.42, hw * 0.55);
      const c = box(s, s * 0.8, s, mats.crate); c.position.set(side * (hw - s * 0.65), def.deckY + s * 0.4, z); c.rotation.y = (i * 0.37) % 0.3; g.add(c);
      const st = box(s + 0.01, 0.04, s * 0.18, mats.strap); st.position.set(c.position.x, def.deckY + s * 0.81, z); st.rotation.y = c.rotation.y; g.add(st);
    }
    if (u.cargo >= 3) for (const side of [1, -1]) {
      const z = (z0 + z1) / 2; const hw = deckHalfWidth(def, z);
      const r = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, z1 - z0 + 0.6, 6), mats.pipe); r.rotation.x = Math.PI / 2; r.position.set(side * (hw - 0.05), def.deckY + 0.75, z); g.add(r);
      for (const zz of [z0 - 0.2, z1 + 0.2]) { const post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.75, 6), mats.pipe); post.position.set(side * (hw - 0.05), def.deckY + 0.37, zz); g.add(post); }
    }
  }
  // ---- Fuel tank ----
  if (u.tank > 0 && def.motor) {
    const z = def.deckZ0 + 0.35;
    const hw = Math.max(0.35, deckHalfWidth(def, z));
    for (let i = 0; i < u.tank; i++) {
      const c = box(0.16, 0.34, 0.26, mats.can); c.position.set(-hw + 0.14 + i * 0.2, def.deckY + 0.17, z); g.add(c);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.05, 6), mats.rivet); cap.position.set(c.position.x, def.deckY + 0.36, z + 0.08); g.add(cap);
    }
    const rail = box(0.04, 0.04, 0.3, mats.pipe); rail.position.set(-hw + 0.1, def.deckY + 0.26, z); rail.scale.x = 1; g.add(rail);
  }
  return g;
}

/** Keep a boat view's add-ons in sync with its upgrade level (cheap check per frame). */
export function syncBoatUpgrades(view: THREE.Object3D, type: BoatType, up: number | undefined): void {
  const key = `${type}:${up ?? 0}`;
  if (view.userData.progUp === key) return;
  view.userData.progUp = key;
  const old = view.getObjectByName('prog-upgrades');
  if (old) { old.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); old.removeFromParent(); }
  if (up) view.add(buildBoatUpgrades(type, up));
}
