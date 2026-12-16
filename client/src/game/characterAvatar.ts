/**
 * OWNER: integration. Rigged Quaternius characters driven by sim state.
 *  - Shows the procedural placeholder until the model + animation library are loaded, then swaps.
 *  - AnimationMixer with cross-fades between semantic clips (idle/walk/run/sprint/jump phases/swim/crouch/drive/sit).
 *  - Aiming: lower body keeps the locomotion clip, upper body blends Pistol_Aim_Down/Neutral/Up by look pitch
 *    (bone-masked sub-clips, cached per source clip).
 *  - wpn_pipe_pistol rides in the right hand. The grip offset is calibrated once from the aim pose so the barrel
 *    points along the character's forward axis when aiming level.
 *  - Seated poses put the pelvis on the seat marker (pelvis offset measured from each seated clip).
 */
import * as THREE from 'three';
import { loadAsset, type LoadedModel } from '../assets/loader';
import type { AssetKey } from '../assets/manifest';
import type { PlayerMode } from '@shared/sim/types';
import { PlaceholderAvatar, AVATAR_STYLES, type AvatarState } from './avatar';

export type SeatPose = 'drive' | 'sit' | 'helm' | 'stand';
export interface AvatarPose {
  mode: PlayerMode;
  /** Horizontal speed (m/s) in the player's frame. */
  speed: number;
  vy: number;
  crouch: boolean; aim: boolean; sprint: boolean;
  /** Look pitch (rad, + up). */
  pitch: number;
  seat?: SeatPose;
}
export interface Avatar {
  readonly object3d: THREE.Object3D;
  setPose(p: AvatarPose): void;
  update(dt: number): void;
  /** Called on each foot plant while walking/running (0 = left, 1 = right). */
  onFootstep: ((foot: number) => void) | null;
  dispose(): void;
}

/** The sim floats a swimmer's feet this far under the surface (PLAYER.swimFloat); the pelvis rides just below it. */
const SWIM_FLOAT = 1.2;
const PELVIS_BELOW_SURFACE = 0.12;
/** Pelvis joint height above a seat surface when sitting. */
const PELVIS_ABOVE_SEAT = 0.1;
/** Sim feet are SIT_DROP below the seat surface (shared/sim/player.ts). */
const SIT_DROP = 0.45;

const UPPER_ROOTS = ['spine_01'];
const boneSets = new WeakMap<THREE.Object3D, { upper: Set<string> }>();
function upperBones(root: THREE.Object3D): Set<string> {
  let s = boneSets.get(root);
  if (!s) {
    const upper = new Set<string>();
    root.traverse((o) => { if (UPPER_ROOTS.includes(o.name)) o.traverse((c) => upper.add(c.name)); });
    s = { upper }; boneSets.set(root, s);
  }
  return s.upper;
}
const subClips = new Map<string, THREE.AnimationClip>();
/** A copy of `clip` keeping only upper-body (spine and above) or lower-body (pelvis and legs) bone tracks. */
function subClip(clip: THREE.AnimationClip, part: 'upper' | 'lower', upper: Set<string>): THREE.AnimationClip {
  const key = `${clip.uuid}:${part}`;
  let c = subClips.get(key);
  if (!c) {
    const tracks = clip.tracks.filter((t) => upper.has(t.name.slice(0, t.name.lastIndexOf('.'))) === (part === 'upper'));
    c = new THREE.AnimationClip(`${clip.name}:${part}`, clip.duration, tracks);
    subClips.set(key, c);
  }
  return c;
}

/** Calibration measured once per character asset (all share the skeleton, but cheap enough per key). */
interface Calib { gripPos: THREE.Vector3; gripQuat: THREE.Quaternion; gripScale: number; pelvis: Record<string, THREE.Vector3>; }
const calibs = new Map<string, Calib>();

const CLIP_SPEED = { walk: 1.45, run: 3.9, sprint: 6.4, crouchWalk: 1.3, swim: 1.4 };

export function createAvatar(id: number, key: AssetKey = id % 2 === 0 ? 'char_player' : 'char_player_f'): Avatar {
  return new CharacterAvatar(id, key);
}

class CharacterAvatar implements Avatar {
  readonly object3d = new THREE.Group();
  onFootstep: ((foot: number) => void) | null = null;
  private holder = new THREE.Group();
  private placeholder: PlaceholderAvatar | null;
  private model: LoadedModel | null = null;
  private weapon: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private actions = new Map<string, THREE.AnimationAction>();
  private base = '';
  private baseAction: THREE.AnimationAction | null = null;
  private aimW = 0;
  private aimActs: THREE.AnimationAction[] = [];
  private pose: AvatarPose = { mode: 'ground', speed: 0, vy: 0, crouch: false, aim: false, sprint: false, pitch: 0 };
  private prevMode: PlayerMode = 'ground';
  private airT = 0; private landT = 0;
  private lift = 0;
  private stepPhase = 0;
  private calib: Calib | null = null;
  private disposed = false;

  constructor(id: number, key: AssetKey) {
    this.object3d.add(this.holder);
    this.placeholder = new PlaceholderAvatar(AVATAR_STYLES[id % AVATAR_STYLES.length]);
    this.holder.add(this.placeholder.object3d);
    Promise.all([loadAsset(key), loadAsset('wpn_pipe_pistol')]).then(([m, w]) => this.attach(m, w.root), (e) => console.warn('[avatar] load failed', key, e));
  }

  private attach(m: LoadedModel, weapon: THREE.Object3D): void {
    if (this.disposed) return;
    this.model = m;
    this.calib = calibs.get(m.key) ?? calibrate(m);
    calibs.set(m.key, this.calib);
    this.placeholder?.dispose(); this.placeholder = null;
    this.holder.add(m.root);
    this.mixer = new THREE.AnimationMixer(m.root);
    const hand = m.root.getObjectByName('hand_r');
    if (hand) {
      weapon.position.copy(this.calib.gripPos); weapon.quaternion.copy(this.calib.gripQuat); weapon.scale.setScalar(this.calib.gripScale);
      hand.add(weapon); this.weapon = weapon;
    }
    const up = upperBones(m.root);
    for (const name of ['aimDown', 'aim', 'aimUp']) {
      const c = m.clip(name); if (!c) continue;
      const a = this.mixer.clipAction(subClip(c, 'upper', up)); a.setEffectiveWeight(0); a.play(); this.aimActs.push(a);
    }
    this.base = ''; this.update(0);
  }

  private act(name: string, part?: 'lower'): THREE.AnimationAction | null {
    const id = part ? `${name}:${part}` : name;
    let a = this.actions.get(id);
    if (!a && this.mixer && this.model) {
      const c = this.model.clip(name); if (!c) return null;
      a = this.mixer.clipAction(part ? subClip(c, part, upperBones(this.model.root)) : c);
      this.actions.set(id, a);
    }
    return a ?? null;
  }

  private setBase(name: string, part: 'lower' | undefined, fade: number, once = false, startAt = 0): THREE.AnimationAction | null {
    const id = part ? `${name}:${part}` : name;
    if (id === this.base) return this.baseAction;
    const a = this.act(name, part); if (!a) return this.baseAction;
    const prev = this.baseAction;
    // Keep the gait phase when switching between locomotion clips (walk ↔ jog ↔ sprint, full ↔ lower body).
    const keepPhase = prev && /^(walk|run|sprint|crouchWalk)/.test(this.base) && /^(walk|run|sprint|crouchWalk)/.test(id);
    const phase = keepPhase && prev ? prev.time / prev.getClip().duration : 0;
    a.reset(); a.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity); a.clampWhenFinished = once;
    a.time = keepPhase ? phase * a.getClip().duration : startAt;
    a.setEffectiveWeight(1); a.play();
    if (prev && fade > 0) { a.fadeIn(fade); prev.fadeOut(fade); } else prev?.stop();
    this.base = id; this.baseAction = a;
    return a;
  }

  setPose(p: AvatarPose): void { this.pose = p; this.placeholder?.setState(legacyState(p)); this.placeholder?.setMoveSpeed(p.speed); this.placeholder?.setAimPitch(p.pitch); this.placeholder?.setCrouch(p.crouch); }

  update(dt: number): void {
    const p = this.pose;
    // Mode transition bookkeeping (jump phases).
    if (p.mode === 'air' && this.prevMode !== 'air') this.airT = 0;
    if (p.mode === 'ground' && this.prevMode === 'air' && this.airT > 0.25) this.landT = 0.42;
    this.prevMode = p.mode;
    this.airT += dt; this.landT = Math.max(0, this.landT - dt);

    // Root lift (swimming body at the surface) and seated pelvis offsets.
    const swimPelvis = this.calib?.pelvis[p.speed > 0.6 ? 'swim' : 'swimIdle']?.y ?? 0.2;
    const liftT = p.mode === 'swim' ? SWIM_FLOAT - PELVIS_BELOW_SURFACE - swimPelvis : 0;
    this.lift += (liftT - this.lift) * Math.min(1, dt * 6);
    this.holder.position.set(0, this.lift, 0);

    if (this.placeholder) { this.placeholder.update(dt); return; }
    if (!this.mixer || !this.model) return;

    const aiming = p.aim && (p.mode === 'ground' || p.mode === 'air') && !p.crouch;
    let timeScale = 1;
    let name: string; let part: 'lower' | undefined; let fade = 0.2; let once = false; let startAt = 0;
    if (p.mode === 'seat') {
      name = p.seat === 'drive' ? 'drive' : p.seat === 'sit' ? 'sit' : p.seat === 'helm' ? 'railIdle' : 'idle';
      fade = 0.25;
      const off = this.calib?.pelvis[name];
      if (off && (p.seat === 'drive' || p.seat === 'sit')) this.holder.position.set(-off.x, SIT_DROP + PELVIS_ABOVE_SEAT - off.y, -off.z);
    } else if (p.mode === 'swim') {
      name = p.speed > 0.6 ? 'swim' : 'swimIdle'; fade = 0.35;
      if (name === 'swim') timeScale = clamp(p.speed / CLIP_SPEED.swim, 0.7, 1.8);
    } else if (p.mode === 'air') {
      if (this.airT < 0.5 && p.vy > 0.5) { name = 'jumpStart'; once = true; startAt = 0.38; fade = 0.08; timeScale = 1.4; }
      else { name = 'jumpLoop'; fade = 0.25; }
    } else if (this.landT > 0 && p.speed < 2.5) {
      name = 'jumpLand'; once = true; startAt = 0.15; fade = 0.1; timeScale = 1.3;
    } else if (p.crouch) {
      if (p.speed > 0.3) { name = 'crouchWalk'; timeScale = clamp(p.speed / CLIP_SPEED.crouchWalk, 0.6, 1.8); } else name = 'crouchIdle';
    } else if (p.speed < 0.3) name = aiming ? 'aimIdle' : 'idle';
    else if (p.speed < 2.6) { name = 'walk'; timeScale = clamp(p.speed / CLIP_SPEED.walk, 0.6, 1.9); }
    else if (p.speed < 5.4) { name = 'run'; timeScale = clamp(p.speed / CLIP_SPEED.run, 0.7, 1.5); }
    else { name = 'sprint'; timeScale = clamp(p.speed / CLIP_SPEED.sprint, 0.8, 1.4); }
    if (aiming && name !== 'aimIdle' && p.mode === 'ground') part = 'lower';
    const a = this.setBase(name, part, fade, once, startAt);
    if (a) a.timeScale = timeScale;

    // Upper-body aim blend by pitch.
    this.aimW += ((aiming ? 1 : 0) - this.aimW) * Math.min(1, dt * 12);
    const up = clamp(p.pitch / 0.75, 0, 1), down = clamp(-p.pitch / 0.75, 0, 1);
    const ws = [down, 1 - up - down, up];
    this.aimActs.forEach((act, i) => act.setEffectiveWeight(this.aimW * ws[i]));
    if (this.weapon) this.weapon.visible = p.mode !== 'swim' && p.mode !== 'seat';

    // Footsteps: two plants per locomotion cycle.
    if (a && /^(walk|run|sprint|crouchWalk)/.test(this.base) && p.mode === 'ground') {
      const ph = (a.time / a.getClip().duration) * 2;
      const prevStep = Math.floor(this.stepPhase), curStep = Math.floor(ph);
      if (curStep !== prevStep && this.onFootstep) this.onFootstep(curStep & 1);
      this.stepPhase = ph;
    }
    this.mixer.update(dt);
  }

  dispose(): void {
    this.disposed = true;
    this.placeholder?.dispose();
    this.mixer?.stopAllAction();
    this.object3d.removeFromParent();
  }
}

function legacyState(p: AvatarPose): AvatarState {
  if (p.mode === 'seat') return 'drive';
  if (p.mode === 'swim') return 'swim';
  if (p.mode === 'air') return 'jump';
  if (p.aim) return 'aim';
  return p.speed > 5.2 ? 'run' : p.speed > 0.35 ? 'walk' : 'idle';
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

/**
 * Pose the model in the level aim clip and measure (a) where the grip must sit in hand_r space so the pistol's
 * +Z barrel points along the character's +Z and its +Y stays up, and (b) each seated clip's pelvis position.
 */
function calibrate(m: LoadedModel): Calib {
  const root = m.root; const mixer = new THREE.AnimationMixer(root);
  const evalClip = (name: string) => {
    mixer.stopAllAction();
    const c = m.clip(name); if (!c) return false;
    const a = mixer.clipAction(c); a.reset().play(); mixer.update(0);
    root.updateMatrixWorld(true); return true;
  };
  const calib: Calib = { gripPos: new THREE.Vector3(), gripQuat: new THREE.Quaternion(), gripScale: 1, pelvis: {} };
  const hand = root.getObjectByName('hand_r');
  if (hand && evalClip('aim')) {
    const palm = new THREE.Vector3();
    const knuckle = root.getObjectByName('middle_01_r');
    const hp = hand.getWorldPosition(new THREE.Vector3());
    if (knuckle) palm.copy(knuckle.getWorldPosition(new THREE.Vector3())).lerp(hp, 0.45); else palm.copy(hp);
    const hq = hand.getWorldQuaternion(new THREE.Quaternion());
    const hs = hand.getWorldScale(new THREE.Vector3());
    calib.gripPos.copy(hand.worldToLocal(palm.clone()));
    calib.gripQuat.copy(hq.invert()); // world identity (model faces +Z) expressed in hand space
    calib.gripScale = 1 / Math.max(1e-6, hs.x);
  }
  const pelvis = root.getObjectByName('pelvis');
  for (const name of ['sit', 'drive', 'swim', 'swimIdle']) {
    if (pelvis && evalClip(name)) calib.pelvis[name] = pelvis.getWorldPosition(new THREE.Vector3());
  }
  mixer.stopAllAction(); mixer.uncacheRoot(root);
  // back to bind pose
  root.traverse((o) => { const s = o as THREE.SkinnedMesh; if (s.isSkinnedMesh) s.skeleton.pose(); });
  return calib;
}
