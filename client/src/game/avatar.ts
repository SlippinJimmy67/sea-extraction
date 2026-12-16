/**
 * OWNER: gameplay worker. Character visuals behind the `Avatar` interface.
 * `createAvatar()` is the single swap point: when the asset worker ships `char_player` (rigged glb),
 * return an AnimationMixer-backed implementation here and nothing else changes.
 */
import * as THREE from 'three';

export type AvatarState = 'idle' | 'walk' | 'run' | 'jump' | 'swim' | 'drive' | 'aim';

export interface Avatar {
  readonly object3d: THREE.Object3D;
  setState(s: AvatarState): void;
  /** Horizontal speed (m/s), drives stride rate. */
  setMoveSpeed(v: number): void;
  /** Look pitch (rad, + up) for aiming / head look. */
  setAimPitch(p: number): void;
  setCrouch(c: boolean): void;
  update(dt: number): void;
  dispose(): void;
}

export interface AvatarStyle { jacket: string; trousers: string; skin: string; hat: string; scarf: string; boots: string; }
export const AVATAR_STYLES: AvatarStyle[] = [
  { jacket: '#8b7b5c', trousers: '#3a4752', skin: '#c99d7c', hat: '#7c3b2b', scarf: '#2f6b66', boots: '#4a3626' },
  { jacket: '#5e6b5a', trousers: '#4b3f35', skin: '#a8785a', hat: '#2f3a44', scarf: '#9a5b33', boots: '#3b2d22' },
  { jacket: '#6f4f3c', trousers: '#2f3d44', skin: '#e0b896', hat: '#c9b996', scarf: '#7a2f2a', boots: '#2e2620' },
  { jacket: '#3f5560', trousers: '#5a5040', skin: '#8a5a40', hat: '#a5652f', scarf: '#d2c7ad', boots: '#40332a' },
];

/** The single swap point for character models. */
export function createAvatar(styleIndex = 0): Avatar {
  return new PlaceholderAvatar(AVATAR_STYLES[styleIndex % AVATAR_STYLES.length]);
}

interface Joint { obj: THREE.Object3D; cur: THREE.Euler; }

/** Tidy procedural sailor: proportioned capsule limbs with a simple procedural animation rig. */
class PlaceholderAvatar implements Avatar {
  readonly object3d = new THREE.Group();
  private hips = new THREE.Group();
  private spine = new THREE.Group();
  private head = new THREE.Group();
  private joints: Record<string, Joint> = {};
  private state: AvatarState = 'idle';
  private speed = 0;
  private aimPitch = 0;
  private crouch = 0; private crouchT = 0;
  private phase = 0;
  private t = 0;
  private hipY = 0.95;
  private bodyPitch = 0;
  private geos: THREE.BufferGeometry[] = [];
  private mats: THREE.Material[] = [];

  constructor(style: AvatarStyle) {
    const mat = (c: string, rough = 0.85) => { const m = new THREE.MeshStandardMaterial({ color: c, roughness: rough, metalness: 0 }); this.mats.push(m); return m; };
    const jacket = mat(style.jacket), trousers = mat(style.trousers), skin = mat(style.skin, 0.7), hat = mat(style.hat, 0.95), scarf = mat(style.scarf), boots = mat(style.boots, 0.7);
    const belt = mat('#2b241d', 0.6);
    const cap = (r: number, len: number) => { const g = new THREE.CapsuleGeometry(r, len, 4, 10); this.geos.push(g); return g; };
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0) => {
      const o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = false; parent.add(o); return o;
    };
    const joint = (name: string, parent: THREE.Object3D, x: number, y: number, z: number) => {
      const g = new THREE.Group(); g.position.set(x, y, z); parent.add(g);
      this.joints[name] = { obj: g, cur: new THREE.Euler() }; return g;
    };

    this.object3d.add(this.hips);
    this.hips.position.y = this.hipY;
    // Pelvis + belt
    const pelvis = mesh(cap(0.15, 0.12), trousers, this.hips, 0, 0.02, 0); pelvis.scale.set(1.15, 0.9, 0.85); pelvis.rotation.z = Math.PI / 2;
    const beltG = new THREE.CylinderGeometry(0.175, 0.175, 0.06, 14); this.geos.push(beltG);
    mesh(beltG, belt, this.hips, 0, 0.12, 0).scale.set(1.08, 1, 0.82);
    // Spine / torso
    this.hips.add(this.spine); this.spine.position.y = 0.1;
    this.joints.spine = { obj: this.spine, cur: new THREE.Euler() };
    const torso = mesh(cap(0.2, 0.26), jacket, this.spine, 0, 0.29, 0); torso.scale.set(1.15, 1, 0.8);
    const hem = mesh(cap(0.19, 0.05), jacket, this.spine, 0, 0.02, 0); hem.scale.set(1.18, 1, 0.86);
    const collar = mesh(cap(0.09, 0.2), scarf, this.spine, 0, 0.53, 0.01); collar.rotation.z = Math.PI / 2; collar.scale.set(1, 1.25, 1.5);
    // Backpack strap hint + small pack (sells "sailor/scavenger")
    const pack = mesh(cap(0.13, 0.14), mat('#6a5a41', 0.9), this.spine, 0, 0.3, -0.19); pack.scale.set(1.15, 1, 0.62);
    const roll = mesh(cap(0.055, 0.26), mat('#8c7a55', 0.95), this.spine, 0, 0.52, -0.2); roll.rotation.z = Math.PI / 2;
    const strapG = new THREE.TorusGeometry(0.2, 0.014, 4, 16, Math.PI); this.geos.push(strapG);
    for (const sx of [0.1, -0.1]) { const st = mesh(strapG, mat('#3a2f24', 0.8), this.spine, sx, 0.33, -0.02); st.rotation.set(0, Math.PI / 2, Math.PI / 2); st.scale.set(1, 1.15, 0.75); }
    // Head
    this.spine.add(this.head); this.head.position.set(0, 0.6, 0.0);
    this.joints.neck = { obj: this.head, cur: new THREE.Euler() };
    const neck = mesh(cap(0.055, 0.06), skin, this.head, 0, 0.02, 0); void neck;
    const headG = new THREE.SphereGeometry(0.115, 16, 12); this.geos.push(headG);
    const headM = mesh(headG, skin, this.head, 0, 0.15, 0.01); headM.scale.set(0.92, 1.08, 1);
    const beanieG = new THREE.SphereGeometry(0.122, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.55); this.geos.push(beanieG);
    mesh(beanieG, hat, this.head, 0, 0.175, -0.005).scale.set(0.96, 0.95, 1.02);
    const brimG = new THREE.TorusGeometry(0.112, 0.022, 6, 18); this.geos.push(brimG);
    const brim = mesh(brimG, hat, this.head, 0, 0.165, -0.005); brim.rotation.x = Math.PI / 2;
    const noseG = new THREE.ConeGeometry(0.02, 0.05, 6); this.geos.push(noseG);
    const nose = mesh(noseG, skin, this.head, 0, 0.14, 0.12); nose.rotation.x = Math.PI / 2;

    // Arms: shoulder → upper arm → elbow → forearm → hand
    for (const side of [1, -1]) {
      const n = side > 0 ? 'L' : 'R';
      const sh = joint(`sh${n}`, this.spine, side * 0.25, 0.47, 0);
      mesh(cap(0.066, 0.19), jacket, sh, 0, -0.14, 0);
      const el = joint(`el${n}`, sh, 0, -0.29, 0);
      mesh(cap(0.056, 0.17), jacket, el, 0, -0.12, 0);
      const handG = new THREE.SphereGeometry(0.048, 10, 8); this.geos.push(handG);
      mesh(handG, skin, el, 0, -0.26, 0.01).scale.set(0.9, 1.15, 0.8);
      // Legs: hip → thigh → knee → shin → boot
      const hp = joint(`hip${n}`, this.hips, side * 0.1, -0.02, 0);
      mesh(cap(0.092, 0.27), trousers, hp, 0, -0.21, 0);
      const kn = joint(`kn${n}`, hp, 0, -0.43, 0);
      mesh(cap(0.076, 0.27), trousers, kn, 0, -0.2, 0);
      const boot = mesh(cap(0.062, 0.14), boots, kn, 0, -0.43, 0.045); boot.rotation.x = Math.PI / 2; boot.scale.set(1.05, 1, 0.85);
      mesh(cap(0.07, 0.05), boots, kn, 0, -0.37, 0);
    }
  }

  setState(s: AvatarState): void { this.state = s; }
  setMoveSpeed(v: number): void { this.speed = v; }
  setAimPitch(p: number): void { this.aimPitch = p; }
  setCrouch(c: boolean): void { this.crouchT = c ? 1 : 0; }

  update(dt: number): void {
    this.t += dt;
    const s = this.state;
    const sp = this.speed;
    const stride = s === 'run' ? 1.55 : 1.15; // m per half-cycle
    if (s === 'walk' || s === 'run' || (s === 'aim' && sp > 0.3)) this.phase += (sp / stride) * Math.PI * dt;
    else if (s === 'swim') this.phase += dt * 3.2;
    else this.phase += dt * 1.2;
    const ph = this.phase;
    this.crouch += (this.crouchT - this.crouch) * Math.min(1, dt * 10);

    // Defaults (rest pose)
    let hipDrop = this.crouch * 0.3, bodyPitch = 0, bob = 0;
    const T: Record<string, [number, number, number]> = {
      spine: [this.crouch * 0.25, 0, 0], neck: [0, 0, 0],
      shL: [0.05, 0, 0.12], shR: [0.05, 0, -0.12], elL: [-0.25, 0, 0], elR: [-0.25, 0, 0],
      hipL: [-this.crouch * 0.9, 0, 0.03], hipR: [-this.crouch * 0.9, 0, -0.03], knL: [this.crouch * 1.4, 0, 0], knR: [this.crouch * 1.4, 0, 0],
    };
    const legs = (amp: number, kneeAmp: number) => {
      const a = Math.sin(ph), b = Math.sin(ph + Math.PI);
      T.hipL[0] += -a * amp; T.hipR[0] += -b * amp;
      T.knL[0] += Math.max(0, Math.sin(ph - 1.2)) * kneeAmp + 0.08; T.knR[0] += Math.max(0, Math.sin(ph + Math.PI - 1.2)) * kneeAmp + 0.08;
    };
    const arms = (amp: number) => {
      T.shL[0] += Math.sin(ph) * amp; T.shR[0] += Math.sin(ph + Math.PI) * amp;
      T.elL[0] += -amp * 0.8 - 0.15; T.elR[0] += -amp * 0.8 - 0.15;
    };
    switch (s) {
      case 'idle': {
        const br = Math.sin(this.t * 1.6) * 0.02;
        T.spine[0] += br; T.shL[2] += br; T.shR[2] -= br; break;
      }
      case 'walk': {
        const k = Math.min(1, sp / 3); legs(0.55 * k, 0.9 * k); arms(0.45 * k); bob = Math.abs(Math.sin(ph)) * 0.035 * k; T.spine[0] += 0.05; break;
      }
      case 'run': {
        legs(0.85, 1.4); arms(0.75); T.elL[0] -= 0.7; T.elR[0] -= 0.7; bob = Math.abs(Math.sin(ph)) * 0.07; T.spine[0] += 0.22; break;
      }
      case 'jump': {
        T.hipL[0] = -0.75; T.hipR[0] = -0.25; T.knL[0] = 1.2; T.knR[0] = 0.6; T.shL[0] = -0.6; T.shR[0] = -0.3; T.shL[2] = 0.5; T.shR[2] = -0.5; break;
      }
      case 'swim': {
        bodyPitch = 1.3; hipDrop = -0.35;
        T.shL[0] = -2.4 + Math.sin(ph) * 1.4; T.shR[0] = -2.4 + Math.sin(ph + Math.PI) * 1.4; T.shL[2] = 0.35; T.shR[2] = -0.35;
        T.elL[0] = -0.3; T.elR[0] = -0.3;
        T.hipL[0] = Math.sin(ph * 2) * 0.35; T.hipR[0] = Math.sin(ph * 2 + Math.PI) * 0.35; T.knL[0] = 0.25; T.knR[0] = 0.25;
        T.neck[0] = -0.9; break;
      }
      case 'drive': {
        hipDrop = 0.5;
        T.hipL[0] = -1.45; T.hipR[0] = -1.45; T.knL[0] = 1.5; T.knR[0] = 1.5; T.hipL[2] = 0.08; T.hipR[2] = -0.08;
        T.shL[0] = -0.95; T.shR[0] = -0.95; T.elL[0] = -0.55; T.elR[0] = -0.55; T.shL[2] = -0.1; T.shR[2] = 0.1;
        T.spine[0] = 0.08; break;
      }
      case 'aim': {
        if (sp > 0.3) { const k = Math.min(1, sp / 3); legs(0.45 * k, 0.8 * k); bob = Math.abs(Math.sin(ph)) * 0.02; }
        const p = -this.aimPitch;
        T.shR[0] = -1.5 + p; T.shR[2] = 0.1; T.elR[0] = 0;
        T.shL[0] = -1.35 + p; T.shL[2] = -0.55; T.elL[0] = -0.35;
        T.spine[1] = 0.12; T.neck[0] = p * 0.5; break;
      }
    }
    if (s !== 'aim' && s !== 'swim') T.neck[0] += -this.aimPitch * 0.35;

    const k = Math.min(1, dt * 14);
    for (const [name, v] of Object.entries(T)) {
      const j = this.joints[name]; if (!j) continue;
      j.cur.x += (v[0] - j.cur.x) * k; j.cur.y += (v[1] - j.cur.y) * k; j.cur.z += (v[2] - j.cur.z) * k;
      j.obj.rotation.copy(j.cur);
    }
    this.bodyPitch += (bodyPitch - this.bodyPitch) * Math.min(1, dt * 6);
    const hy = this.hipY - hipDrop + bob;
    this.hips.position.y += (hy - this.hips.position.y) * Math.min(1, dt * 16);
    this.hips.rotation.x = this.bodyPitch;
    if (s === 'swim') this.hips.position.y = Math.max(1.28, this.hips.position.y);
  }

  dispose(): void { for (const g of this.geos) g.dispose(); for (const m of this.mats) m.dispose(); this.object3d.removeFromParent(); }
}
