/**
 * OWNER: feel3. `?lab=avatar[&view=side|back|front|three|close][&only=3]`: a row of characters in fixed poses
 * (weapons in hand / stowed, aim, ready, sprint, reload, climb, death, flinch) on a deck over open water, for
 * screenshots while tuning stances. Not reachable from the game.
 */
import * as THREE from 'three';
import { createAvatar, type Avatar, type AvatarPose } from './characterAvatar';
import { stylePirate } from './pirates'; // art6
import type { AssetKey } from '../assets/manifest'; // art6

interface LabEntry { label: string; pose: AvatarPose; anim?: (t: number, p: AvatarPose) => void; kick?: number; flinch?: boolean; }
const EQ = ['smg', 'revolver', 'machete'];
const ENTRIES: LabEntry[] = [
  { label: 'pistol ready + slung SMG', pose: { mode: 'ground', speed: 0, vy: 0, crouch: false, aim: false, sprint: false, pitch: 0, weapon: 'pipe_pistol', eq: ['smg', 'pipe_pistol', 'machete'] } },
  { label: 'revolver aim', pose: { mode: 'ground', speed: 0, vy: 0, crouch: false, aim: true, sprint: false, pitch: 0.1, weapon: 'revolver', eq: ['rifle', 'revolver', 'machete'] } },
  { label: 'SMG low ready', pose: { mode: 'ground', speed: 0, vy: 0, crouch: false, aim: false, sprint: false, pitch: 0, weapon: 'smg', eq: EQ } },
  { label: 'SMG aim', pose: { mode: 'ground', speed: 0, vy: 0, crouch: false, aim: true, sprint: false, pitch: 0, weapon: 'smg', eq: EQ } },
  { label: 'rifle aim up', pose: { mode: 'ground', speed: 0, vy: 0, crouch: false, aim: true, sprint: false, pitch: 0.45, weapon: 'rifle', eq: ['rifle', 'revolver', ''] } },
  { label: 'AR aim down, walking', pose: { mode: 'ground', speed: 1.4, vy: 0, crouch: false, aim: true, sprint: false, pitch: -0.35, weapon: 'ar', eq: ['ar', 'revolver', 'machete'] } },
  { label: 'coachgun walk ready', pose: { mode: 'ground', speed: 1.6, vy: 0, crouch: false, aim: false, sprint: false, pitch: 0, weapon: 'shotgun', eq: ['shotgun', 'pipe_pistol', ''] } },
  { label: 'AR sprint', pose: { mode: 'ground', speed: 6.6, vy: 0, crouch: false, aim: false, sprint: true, pitch: 0, weapon: 'ar', eq: ['ar', 'revolver', 'machete'] } },
  { label: 'SMG reload', pose: { mode: 'ground', speed: 0, vy: 0, crouch: false, aim: false, sprint: false, pitch: 0, weapon: 'smg', eq: EQ, act: 'reload', reloadT: 0.25 }, anim: (t, p) => { p.reloadT = (t / 2.4) % 1; } },
  { label: 'meds slot: all stowed', pose: { mode: 'ground', speed: 0, vy: 0, crouch: false, aim: false, sprint: false, pitch: 0, weapon: '', eq: ['rifle', 'revolver', 'machete'] } },
  { label: 'climb', pose: { mode: 'climb', speed: 0, vy: 2.7, crouch: false, aim: false, sprint: false, pitch: 0, weapon: 'smg', eq: EQ, y: 0 }, anim: (t, p) => { p.y = t * 2.7; } },
  { label: 'dead', pose: { mode: 'ground', speed: 0, vy: 0, crouch: false, aim: false, sprint: false, pitch: 0, weapon: 'smg', eq: EQ, dead: true, onBoat: true } },
  { label: 'crouch SMG aim', pose: { mode: 'ground', speed: 0, vy: 0, crouch: true, aim: true, sprint: false, pitch: 0, weapon: 'smg', eq: EQ } },
  { label: 'rifle reload', pose: { mode: 'ground', speed: 0, vy: 0, crouch: false, aim: false, sprint: false, pitch: 0, weapon: 'rifle', eq: ['rifle', 'revolver', ''], act: 'reload', reloadT: 0.3 }, anim: (t, p) => { p.reloadT = (t / 3.4) % 1; } },
  { label: 'coachgun reload', pose: { mode: 'ground', speed: 0, vy: 0, crouch: false, aim: false, sprint: false, pitch: 0, weapon: 'shotgun', eq: ['shotgun', 'pipe_pistol', ''], act: 'reload', reloadT: 0.3 }, anim: (t, p) => { p.reloadT = (t / 2.6) % 1; } },
  { label: 'pistol reload', pose: { mode: 'ground', speed: 0, vy: 0, crouch: false, aim: false, sprint: false, pitch: 0, weapon: 'revolver', eq: ['smg', 'revolver', ''], act: 'reload', reloadT: 0.3 }, anim: (t, p) => { p.reloadT = (t / 3) % 1; } },
];

export class AvatarLab {
  readonly root = new THREE.Group();
  private avs: { av: Avatar; e: LabEntry; pose: AvatarPose; base: THREE.Vector3 }[] = [];
  private t = 0;
  private roles: [THREE.Object3D, string][] = []; // art6
  constructor(scene: THREE.Scene, private camera: THREE.PerspectiveCamera, params: URLSearchParams) {
    const O = new THREE.Vector3(-1800, 3, -1800);
    this.root.position.copy(O);
    scene.add(this.root);
    const deck = new THREE.Mesh(new THREE.BoxGeometry(60, 0.4, 8), new THREE.MeshStandardMaterial({ color: 0x8a7350, roughness: 0.95 }));
    deck.position.set(0, -0.2, 0); deck.receiveShadow = true; this.root.add(deck);
    const only = params.get('only');
    const list = only ? only.split(',').map((i) => ENTRIES[+i]).filter(Boolean) : ENTRIES;
    const spacing = 1.6;
    list.forEach((e, i) => {
      // art6: &ids=0,1,2,3 (castaway looks by player id), &key=char_pirate|char_pirate_captain|char_player_f, &role=gunner
      const ids = params.get('ids')?.split(',').map(Number);
      const key = (params.get('key') ?? undefined) as AssetKey | undefined;
      const av = createAvatar(ids ? ids[i % ids.length] : 2, key ?? (ids ? undefined : 'char_player'));
      const roles = params.get('role')?.split(',');
      if (roles) this.roles.push([av.object3d, roles[i % roles.length]]);
      const base = new THREE.Vector3((i - (list.length - 1) / 2) * spacing, 0, 0);
      av.object3d.position.copy(base).add(O);
      this.root.parent!.add(av.object3d);
      this.avs.push({ av, e, pose: { ...e.pose }, base });
    });
    const view = params.get('view') ?? 'three';
    const w = list.length * spacing;
    const d = (only ? 1.6 + list.length * 1.1 : w * 0.75) * (+(params.get('zoom') ?? 1) || 1);
    const tgt = new THREE.Vector3(0, 1.1, 0).add(O);
    const dir = view === 'side' ? new THREE.Vector3(-1, 0.15, 0) : view === 'back' ? new THREE.Vector3(0.25, 0.25, -1) : view === 'front' ? new THREE.Vector3(0, 0.15, 1) : view === 'close' ? new THREE.Vector3(-0.6, 0.2, 1) : view === 'shoulder' ? new THREE.Vector3(-0.45, 0.2, -1) : view === 'left' ? new THREE.Vector3(1, 0.12, 0.25) : new THREE.Vector3(-0.55, 0.3, 1);
    camera.position.copy(tgt).addScaledVector(dir.normalize(), d);
    camera.lookAt(tgt);
  }
  /** Fixed steps (software-GL frames are slow: keep cross-fades and loops progressing between screenshots). */
  update(_dt: number): void {
    for (const [o, r] of this.roles) stylePirate(o, r, this.t + 10); // art6
    for (let i = 0; i < 6; i++) this.step(1 / 30);
  }
  private step(dt: number): void {
    this.t += dt;
    for (const a of this.avs) {
      a.e.anim?.(this.t, a.pose);
      if (a.pose.mode === 'climb') a.av.object3d.position.y = this.root.position.y + (a.pose.y ?? 0) % 1.2;
      a.av.setPose({ ...a.pose });
      a.av.update(dt);
    }
  }
}
