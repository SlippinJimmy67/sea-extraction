/**
 * OWNER: integration (feel3: weapon handling, stances, reload / climb / flinch / death). Rigged Quaternius
 * characters driven by sim state.
 *  - Shows the procedural placeholder until the model + animation library are loaded, then swaps.
 *  - AnimationMixer with cross-fades between semantic clips (idle/walk/run/sprint/jump phases/swim/crouch/drive/sit).
 *  - Sidearms / melee ride in the right hand (grip calibrated once from the pistol aim clip); the upper body blends
 *    Pistol_Aim_Down/Neutral/Up by look pitch (bone-masked sub-clips).
 *  - Long guns are placed procedurally: the butt sits in the right shoulder pocket and the gun is posed by stance
 *    (aim / low ready / sprint port-arms / reload), with the spine bent by the aim pitch and both arms solved onto
 *    it with two-bone IK (right hand to the grip, left hand to the foregrip, palm up). Hip fire raises the gun for
 *    a moment; the upper body twists toward the look direction when it differs from the facing.
 *  - Weapons not in hand are stowed: primary slung across the back, sidearm holstered on the right hip, machete on
 *    the left hip. Real-world scale throughout (models are authored in metres).
 *  - Reload: pistols play Pistol_Reload stretched to the weapon's reload time; long guns run a procedural
 *    gun-specific sequence (mag out / in, break-open, bolt) keyed by the reload progress.
 *  - Additive hit flinch, a falling death with a short knock-back that settles onto the slope under the body,
 *    hand-over-hand ladder climbing.
 */
import * as THREE from 'three';
import { loadAsset, type LoadedModel } from '../assets/loader';
import { MANIFEST, type AssetKey, type WeaponMeta } from '../assets/manifest';
import { weaponOf, type WeaponStats } from '@shared/items';
import { decorateWeapon } from './weaponMods'; // prog3
import type { PlayerMode } from '@shared/sim/types';
import { groundHeight } from '@shared/sim/player';
import { dressCharacter, defaultLook } from './characterOutfit';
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
  /** Look yaw relative to the body facing (rad): hip fire while strafing twists the upper body. */
  look?: number;
  seat?: SeatPose;
  /** Item id of the weapon in hand ('' = holstered / meds). */
  weapon?: string;
  /** Equipped [primary, sidearm, melee] ids (stowed on the body when not in hand). */
  eq?: readonly string[];
  dead?: boolean;
  /** Upper-body action overlay. */
  act?: 'reload' | 'heal' | null;
  /** Reload progress 0..1 while act = 'reload'. */
  reloadT?: number;
  /** World height (m) of the feet (ladder rung phase while climbing). */
  y?: number;
  /** The body stands on a boat deck (death does not settle onto terrain). */
  onBoat?: boolean;
}
export interface Avatar {
  readonly object3d: THREE.Object3D;
  setPose(p: AvatarPose): void;
  update(dt: number): void;
  /** Called on each foot plant while walking/running (0 = left, 1 = right). */
  onFootstep: ((foot: number) => void) | null;
  /** World position of the held weapon's muzzle (false if no weapon is shown). */
  muzzleWorld(out: THREE.Vector3): boolean;
  /** World direction the held weapon's barrel points. */
  muzzleDir(out: THREE.Vector3): boolean;
  /** Ejection port (world) and the direction cases fly (right, up, a bit back). */
  ejectWorld(pos: THREE.Vector3, dir: THREE.Vector3): boolean;
  /** Procedural recoil kick of the held weapon (0..1). Also raises a lowered long gun for a moment (hip fire). */
  kick(amount: number): void;
  /** Hit reaction: `fromWorld` = where the shot came from. */
  flinch(fromWorld: THREE.Vector3, head: boolean, amount: number): void;
  /** Death impulse direction (the body is knocked away from `fromWorld`). */
  killedFrom(fromWorld: THREE.Vector3): void;
  /** Fade the character (ADS: keep it from blocking the view). */
  setOpacity(a: number): void;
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
const additiveClips = new Map<string, THREE.AnimationClip>();
/** Upper-body additive version of a clip (rotation tracks only, relative to its first frame). */
function additiveUpper(clip: THREE.AnimationClip, upper: Set<string>): THREE.AnimationClip {
  let c = additiveClips.get(clip.uuid);
  if (!c) {
    const sub = subClip(clip, 'upper', upper);
    c = new THREE.AnimationClip(`${clip.name}:add`, sub.duration, sub.tracks.filter((t) => t.name.endsWith('.quaternion')).map((t) => t.clone()));
    THREE.AnimationUtils.makeClipAdditive(c, 0);
    additiveClips.set(clip.uuid, c);
  }
  return c;
}

/** Hand frame in hand-bone space: finger direction, palm normal and palm centre. */
interface HandFrame { f: THREE.Vector3; n: THREE.Vector3; palm: THREE.Vector3; }
/** Calibration measured once per character asset. */
interface Calib {
  gripPos: THREE.Vector3; gripQuat: THREE.Quaternion; gripScale: number;
  pelvis: Record<string, THREE.Vector3>;
  handL: HandFrame | null; handR: HandFrame | null;
  /** Stowed weapon transforms in bone space. */
  stowBack: THREE.Matrix4 | null; stowHip: THREE.Matrix4 | null; stowMelee: THREE.Matrix4 | null;
}
const calibs = new Map<string, Calib>();

const CLIP_SPEED = { walk: 1.45, run: 3.9, sprint: 6.4, crouchWalk: 1.3, swim: 1.4 };

/** Long-gun stance parameters (blended): yaw / pitch offsets, pitch follow, roll, butt-pocket offset (char space). */
interface Stance { yaw: number; pitch: number; pitchW: number; roll: number; x: number; y: number; z: number; }
const STANCE: Record<'aim' | 'ready' | 'sprint' | 'reload' | 'crouch', Stance> = {
  aim: { yaw: 0, pitch: 0, pitchW: 1, roll: 0, x: 0.07, y: 0.035, z: 0.05 },
  ready: { yaw: 0.32, pitch: -0.62, pitchW: 0.3, roll: 0.12, x: 0.1, y: -0.05, z: 0.08 },
  crouch: { yaw: 0.25, pitch: -0.45, pitchW: 0.4, roll: 0.1, x: 0.1, y: -0.03, z: 0.08 },
  sprint: { yaw: 0.95, pitch: -0.7, pitchW: 0, roll: -0.35, x: 0.13, y: -0.09, z: 0.16 },
  reload: { yaw: 0.5, pitch: -0.32, pitchW: 0.15, roll: -0.75, x: 0.14, y: -0.06, z: 0.13 },
};

export function createAvatar(id: number, key: AssetKey = id % 2 === 0 ? 'char_player' : 'char_player_f'): Avatar {
  return new CharacterAvatar(id, key);
}

type WeaponView = { obj: THREE.Object3D; muzzle: THREE.Object3D | null; support: THREE.Object3D | null; meta: WeaponMeta | null; w: WeaponStats | undefined; /** Stock end along the barrel axis (m, negative). */ butt: number };

class CharacterAvatar implements Avatar {
  readonly object3d = new THREE.Group();
  onFootstep: ((foot: number) => void) | null = null;
  private holder = new THREE.Group();
  private placeholder: PlaceholderAvatar | null;
  private model: LoadedModel | null = null;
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
  private bone: Record<string, THREE.Object3D> = {};
  /** Last animated (pre-procedural) rotations of the bones posed procedurally: restored before each mixer update,
   *  because a bone the active clips don't write would otherwise accumulate the procedural rotations every frame. */
  private rest: [THREE.Object3D, THREE.Quaternion][] = [];
  private weaponId = '';
  /** Loaded weapon models by item id: one instance for the hand, one for the stowed slot. */
  private weapons = new Map<string, WeaponView | null>();
  private stowed = new Map<string, WeaponView | null>();
  private stowKey = ['', '', ''];
  private kickT = 0;
  private raiseT = 0;
  private overlay: THREE.AnimationAction | null = null;
  private overlayName = '';
  private opacity = 1;
  private st: Stance = { ...STANCE.ready };
  private flinchAct: THREE.AnimationAction | null = null;
  private flinchT = 0; private flinchSide = 0; private flinchHead = false;
  private deathT = -1; private deathDir = new THREE.Vector3(); private deathTilt = new THREE.Quaternion();
  private climbT = 0;
  private armL = 0;
  private t = 0;

  constructor(private readonly id: number, key: AssetKey) {
    this.object3d.add(this.holder);
    this.placeholder = new PlaceholderAvatar(AVATAR_STYLES[id % AVATAR_STYLES.length]);
    this.holder.add(this.placeholder.object3d);
    loadAsset(key).then((m) => this.attach(m), (e) => console.warn('[avatar] load failed', key, e));
  }

  private attach(m: LoadedModel): void {
    if (this.disposed) return;
    this.model = m;
    this.calib = calibs.get(m.key) ?? calibrate(m);
    calibs.set(m.key, this.calib);
    this.placeholder?.dispose(); this.placeholder = null;
    this.holder.add(m.root);
    this.mixer = new THREE.AnimationMixer(m.root);
    for (const n of ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'Head', 'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r', 'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l',
      'thigh_l', 'calf_l', 'thigh_r', 'calf_r']) {
      const b = m.root.getObjectByName(n); if (b) { this.bone[n] = b; this.rest.push([b, b.quaternion.clone()]); }
    }
    m.root.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh) mm.material = dressMaterial(mm.material as THREE.MeshStandardMaterial, m.key, mm.name); });
    dressCharacter(m.root, defaultLook(this.id, m.key as AssetKey)); // art6: real clothing shells + per-player looks
    const wid = this.weaponId; this.weaponId = '\u0000'; this.showWeapon(wid);
    this.stowKey = ['\u0000', '\u0000', '\u0000'];
    if (this.opacity < 1) { const a = this.opacity; this.opacity = 1; this.setOpacity(a); }
    const up = upperBones(m.root);
    for (const name of ['aimDown', 'aim', 'aimUp']) {
      const c = m.clip(name); if (!c) continue;
      const a = this.mixer.clipAction(subClip(c, 'upper', up)); a.setEffectiveWeight(0); a.play(); this.aimActs.push(a);
    }
    const hc = m.clip('hit');
    if (hc) { const a = this.mixer.clipAction(additiveUpper(hc, up)); a.blendMode = THREE.AdditiveAnimationBlendMode; a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = false; this.flinchAct = a; }
    this.base = ''; this.update(0);
  }

  private act(name: string, part?: 'lower'): THREE.AnimationAction | null {
    const id = part ? `${name}:${part}` : name;
    let a = this.actions.get(id);
    if (!a && this.mixer && this.model) {
      const c = this.model.clip(name); if (!c) return null;
      // polish5: never let a clip scale bones (a death clip with scale keys squashes the body into a blob).
      if (c.tracks.some((t) => t.name.endsWith('.scale'))) c.tracks = c.tracks.filter((t) => !t.name.endsWith('.scale'));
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

  setPose(p: AvatarPose): void {
    if ((p.weapon ?? '') !== this.weaponId) this.showWeapon(p.weapon ?? '');
    if (p.dead && !this.pose.dead) { this.deathT = 0; this.deathTilt.identity(); }
    if (!p.dead) this.deathT = -1;
    this.pose = p; this.placeholder?.setState(legacyState(p)); this.placeholder?.setMoveSpeed(p.speed); this.placeholder?.setAimPitch(p.pitch); this.placeholder?.setCrouch(p.crouch);
  }

  update(dt: number): void {
    const p = this.pose;
    this.t += dt;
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
    this.holder.quaternion.identity();

    if (this.placeholder) { this.placeholder.update(dt); return; }
    if (!this.mixer || !this.model) return;

    const held = weaponOf(this.weaponId);
    const longGun = !!held?.twoHanded;
    const armed = !!held && held.cls !== 'melee';
    const handsFree = p.mode === 'ground' || p.mode === 'air';
    const pistolAim = !p.dead && armed && !longGun && (p.aim || this.raiseT > 0) && handsFree && !p.act;
    const longHeld = !p.dead && longGun && handsFree;
    let timeScale = 1;
    let name: string; let part: 'lower' | undefined; let fade = 0.2; let once = false; let startAt = 0;
    if (p.dead) {
      name = 'death'; once = true; fade = 0.12;
    } else if (p.mode === 'seat') {
      name = p.seat === 'drive' ? 'drive' : p.seat === 'sit' ? 'sit' : p.seat === 'helm' ? 'railIdle' : 'idle';
      fade = 0.25;
      const off = this.calib?.pelvis[name];
      if (off && (p.seat === 'drive' || p.seat === 'sit')) this.holder.position.set(-off.x, SIT_DROP + PELVIS_ABOVE_SEAT - off.y, -off.z);
    } else if (p.mode === 'climb') {
      name = 'idle'; fade = 0.15;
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
    } else if (p.speed < 0.3) name = pistolAim ? 'aimIdle' : 'idle';
    else if (p.speed < 2.6) { name = 'walk'; timeScale = clamp(p.speed / CLIP_SPEED.walk, 0.6, 1.9); }
    else if (p.speed < 5.4) { name = 'run'; timeScale = clamp(p.speed / CLIP_SPEED.run, 0.7, 1.5); }
    else { name = 'sprint'; timeScale = clamp(p.speed / CLIP_SPEED.sprint, 0.8, 1.4); }
    // Upper body from the aim clips (pistol aim / long gun base pose) over the locomotion legs.
    const upperAim = pistolAim || (longHeld && name !== 'sprint');
    if (upperAim && name !== 'aimIdle' && p.mode === 'ground') part = 'lower';
    if (longHeld && name === 'aimIdle') { name = 'idle'; part = 'lower'; }
    const a = this.setBase(name, part, fade, once, startAt);
    if (a) a.timeScale = timeScale;

    // Upper-body aim blend by pitch.
    this.aimW += ((upperAim ? 1 : 0) - this.aimW) * Math.min(1, dt * 12);
    const pitchFollow = longHeld ? 0 : 1; // long guns bend the spine procedurally instead
    const up = clamp(p.pitch * pitchFollow / 0.75, 0, 1), down = clamp(-p.pitch * pitchFollow / 0.75, 0, 1);
    const ws = [down, 1 - up - down, up];
    this.aimActs.forEach((act, i) => act.setEffectiveWeight(this.aimW * ws[i]));
    const wv = this.weapons.get(this.weaponId);
    const showHeld = p.mode !== 'swim' && p.mode !== 'seat' && p.mode !== 'climb' && !p.dead && p.act !== 'heal';
    if (wv) wv.obj.visible = showHeld && (this.deathT < 0);
    // Upper-body overlays: pistol reload (stretched to the reload time) / bandage.
    const ov = p.dead ? '' : p.act === 'reload' && !longGun ? 'reload' : p.act === 'heal' ? 'consume' : '';
    if (ov !== this.overlayName) {
      this.overlay?.fadeOut(0.15); this.overlay = null; this.overlayName = ov;
      if (ov && this.model) {
        const c = this.model.clip(ov);
        if (c && this.mixer) {
          const oa = this.mixer.clipAction(subClip(c, 'upper', upperBones(this.model.root))); oa.reset(); oa.setLoop(THREE.LoopRepeat, Infinity); oa.setEffectiveWeight(1); oa.fadeIn(0.15); oa.play(); this.overlay = oa;
          if (ov === 'reload' && held) oa.timeScale = c.duration / Math.max(0.5, held.reload);
        }
      }
    }
    if (this.overlay) this.aimActs.forEach((act) => act.setEffectiveWeight(0));
    if (this.overlay && this.overlayName === 'reload' && typeof p.reloadT === 'number') this.overlay.time = clamp(p.reloadT, 0, 0.999) * this.overlay.getClip().duration;

    // Hit flinch (additive).
    this.flinchT = Math.max(0, this.flinchT - dt);

    // Footsteps: two plants per locomotion cycle.
    if (a && /^(walk|run|sprint|crouchWalk)/.test(this.base) && p.mode === 'ground') {
      const ph = (a.time / a.getClip().duration) * 2;
      const prevStep = Math.floor(this.stepPhase), curStep = Math.floor(ph);
      if (curStep !== prevStep && this.onFootstep) this.onFootstep(curStep & 1);
      this.stepPhase = ph;
    }
    for (const [bn, q] of this.rest) bn.quaternion.copy(q);
    this.mixer.update(dt);
    // The mixer only writes a bone when its value changes (a paused / clamped clip writes nothing), so remember the
    // animated pose to restore before the next update.
    for (const [bn, q] of this.rest) q.copy(bn.quaternion);
    this.kickT = Math.max(0, this.kickT - dt * 7);
    this.raiseT = Math.max(0, this.raiseT - dt);
    this.syncStowed(p, showHeld);
    const root = this.model.root;
    root.updateMatrixWorld(true);

    if (this.flinchT > 0 && !p.dead) this.proceduralFlinch();
    if (p.mode === 'climb' && !p.dead) this.climbPose(dt);
    else this.climbT = 0;

    if (wv && this.calib) {
      if (longGun && wv.obj.visible) this.poseLongGun(wv, p, dt);
      else {
        // Hand-held: grip calibrated in hand space.
        if (wv.obj.parent !== this.bone.hand_r && this.bone.hand_r) this.bone.hand_r.add(wv.obj);
        wv.obj.position.copy(this.calib.gripPos);
        wv.obj.quaternion.copy(this.calib.gripQuat);
        wv.obj.scale.setScalar(this.calib.gripScale);
        if (this.kickT > 0) { const k = this.kickT * this.kickT; wv.obj.rotateX(-0.3 * k); wv.obj.translateZ(-0.05 * k); }
      }
    }
    if (p.dead) this.settleDeath(dt);
  }

  // ───────────────────────── long guns ─────────────────────────
  private poseLongGun(wv: WeaponView, p: AvatarPose, dt: number): void {
    const b = this.bone; const calib = this.calib!; const root = this.model!.root;
    if (!b.upperarm_r || !b.hand_r || !b.upperarm_l || !b.hand_l) return;
    if (wv.obj.parent !== root) root.add(wv.obj);
    // Stance target and blend.
    const reloading = p.act === 'reload';
    const raised = p.aim || this.raiseT > 0;
    const key: keyof typeof STANCE = reloading ? 'reload' : p.mode === 'ground' && p.speed > 5.4 && !raised ? 'sprint' : raised ? 'aim' : p.crouch ? 'crouch' : 'ready';
    const tgt = STANCE[key]; const k = Math.min(1, dt * (key === 'aim' ? 16 : 9));
    const s = this.st;
    s.yaw += (tgt.yaw - s.yaw) * k; s.pitch += (tgt.pitch - s.pitch) * k; s.pitchW += (tgt.pitchW - s.pitchW) * k; s.roll += (tgt.roll - s.roll) * k;
    s.x += (tgt.x - s.x) * k; s.y += (tgt.y - s.y) * k; s.z += (tgt.z - s.z) * k;
    const aimK = clamp(s.pitchW, 0, 1);

    // Character frame (world).
    this.object3d.getWorldQuaternion(qC);
    axX.set(1, 0, 0).applyQuaternion(qC); axY.set(0, 1, 0).applyQuaternion(qC);
    // Spine: bend with the aim pitch (most of it in the chest), twist toward the look yaw (hip fire while strafing).
    const look = clamp(p.look ?? 0, -1.1, 1.1) * (raised ? 1 : 0.3);
    const pitch = p.pitch;
    const bend = -pitch * aimK;
    for (const [n, f] of [['spine_01', 0.2], ['spine_02', 0.3], ['spine_03', 0.3]] as const) {
      const bn = b[n]; if (!bn) continue;
      rotateBoneWorld(bn, axX, bend * f);
      rotateBoneWorld(bn, axY, look * f * 0.9);
    }
    // Bladed rifle stance: chest turned right (left shoulder forward toward the foregrip), head counter-turned to
    // look down the sights.
    const blade = -0.42 * (0.35 + 0.65 * aimK);
    if (b.spine_01) rotateBoneWorld(b.spine_01, axY, blade * 0.3);
    if (b.spine_02) rotateBoneWorld(b.spine_02, axY, blade * 0.35);
    if (b.spine_03) rotateBoneWorld(b.spine_03, axY, blade * 0.35);
    if (b.neck_01) rotateBoneWorld(b.neck_01, axY, -blade * 0.5);
    if (b.Head) { rotateBoneWorld(b.Head, axY, -blade * 0.5 - look * 0.25); rotateBoneWorld(b.Head, axX, bend * 0.2 + 0.1 * aimK); }
    root.updateMatrixWorld(true);

    // Gun orientation: facing + look yaw + stance yaw, aim pitch (+ stance pitch), roll; plus recoil.
    const kick = this.kickT * this.kickT;
    const breathe = Math.sin(this.t * 1.7) * 0.006 * (1 - aimK * 0.6);
    qG.copy(qC);
    qT.setFromAxisAngle(Y_AXIS, (p.look ?? 0) * (raised ? 1 : 0.3) + s.yaw); qG.multiply(qT);
    qT.setFromAxisAngle(X_AXIS, -(pitch * s.pitchW + s.pitch) - 0.22 * kick + breathe); qG.multiply(qT);
    qT.setFromAxisAngle(Z_AXIS, s.roll); qG.multiply(qT);
    // Butt in the right shoulder pocket.
    b.upperarm_r.getWorldPosition(vA);
    vB.set(s.x, s.y, s.z).applyQuaternion(qC); vA.add(vB);
    const butt = wv.butt;
    vB.set(0, -0.02, butt + 0.06 * kick).applyQuaternion(qG);
    gunPos.copy(vA).sub(vB);
    // Into the root's space.
    mInv.copy(root.matrixWorld).invert();
    mG.compose(gunPos, qG, ONE).premultiply(mInv);
    mG.decompose(wv.obj.position, wv.obj.quaternion, wv.obj.scale);
    wv.obj.updateMatrixWorld(true);

    // Right hand onto the grip: hand world rotation = gun rotation × inverse(grip-in-hand rotation).
    qH.copy(calib.gripQuat).invert(); qH.premultiply(qG);
    vC.copy(calib.gripPos).multiplyScalar(1 / Math.max(1e-6, calib.gripScale)).applyQuaternion(qH); // grip offset in world (hand scale 1)
    wristR.copy(gunPos).sub(vC);
    if (reloading && wv.w?.cls === 'rifle') {
      // Bolt work: the right hand leaves the grip to cycle the bolt twice during the reload.
      const ph = p.reloadT ?? 0; const cyc = Math.max(0, Math.sin(clamp((ph - 0.05) / 0.9, 0, 1) * Math.PI * 3));
      vB.set(-0.05, 0.05, 0.02 + 0.06 * cyc).applyQuaternion(qG); wristR.add(vB);
    }
    pole.set(-1, -0.8, -0.3).applyQuaternion(qC);
    solveTwoBone(b.upperarm_r, b.lowerarm_r, b.hand_r, wristR, pole);
    setBoneWorldQuat(b.hand_r, qH);

    // Left hand: foregrip (palm up, fingers wrapping forward-right), or the reload path.
    const sup = wv.support ? wv.support.getWorldPosition(vD) : vD.set(0, 0, 0.25).applyQuaternion(qG).add(gunPos);
    let palmT = vE.copy(sup); vB.set(0, -0.012, 0).applyQuaternion(qG); palmT.add(vB);
    let fingers = vF.set(-0.45, 0.25, 0.85).normalize().applyQuaternion(qG);
    let normal = vG.set(0.3, 1, 0).normalize().applyQuaternion(qG);
    if (reloading) {
      const r = this.reloadTarget(wv, p.reloadT ?? 0, qG, gunPos, sup);
      palmT = r.palm; fingers = r.f; normal = r.n;
    }
    if (calib.handL) {
      handQuatFor(calib.handL, fingers, normal, qH2);
      vB.copy(calib.handL.palm).applyQuaternion(qH2);
      wristL.copy(palmT).sub(vB);
      // Out of reach (long gun pitched up, short arms): slide the hand back along the handguard until it fits.
      if (!reloading) {
        b.upperarm_l.getWorldPosition(vA);
        const reach = (this.armL || (this.armL = armLength(b.upperarm_l, b.lowerarm_l!, b.hand_l))) * 0.97;
        vC.set(0, 0, -1).applyQuaternion(qG);
        for (let i = 0; i < 28 && wristL.distanceTo(vA) > reach; i++) wristL.addScaledVector(vC, 0.025);
      }
      pole.set(0.9, -1, -0.1).applyQuaternion(qC);
      solveTwoBone(b.upperarm_l, b.lowerarm_l, b.hand_l, wristL, pole);
      setBoneWorldQuat(b.hand_l, qH2);
    }
  }

  /** Left palm target / orientation during a long-gun reload, by gun class and progress. */
  private reloadTarget(wv: WeaponView, t: number, qG: THREE.Quaternion, gunPos: THREE.Vector3, sup: THREE.Vector3): { palm: THREE.Vector3; f: THREE.Vector3; n: THREE.Vector3 } {
    const cls = wv.w?.cls;
    const atGun = (x: number, y: number, z: number, out: THREE.Vector3) => out.set(x, y, z).applyQuaternion(qG).add(gunPos);
    const fUp = rlF.set(0, 0.3, 1).normalize().applyQuaternion(qG); const nUp = rlN.set(0, 1, 0).applyQuaternion(qG);
    const support = rlS.copy(sup);
    const well = atGun(0, -0.1, cls === 'shotgun' ? 0.02 : 0.1, rlW);
    // A pouch on the left hip (char space).
    this.bone.pelvis?.getWorldPosition(rlP); vB.set(0.17, 0.02, 0.12).applyQuaternion(qC); rlP.add(vB);
    const seg = (a: THREE.Vector3, b: THREE.Vector3, u: number) => rlOut.copy(a).lerp(b, smooth(clamp(u, 0, 1)));
    if (cls === 'shotgun') {
      // Break open: hand to the breech, pull shells, two new ones from the belt, snap shut.
      const breech = atGun(0, 0.05, 0.06, rlW);
      if (t < 0.15) return { palm: seg(support, breech, t / 0.15), f: fUp, n: nUp };
      if (t < 0.4) return { palm: seg(breech, rlP, (t - 0.15) / 0.25), f: fUp, n: nUp };
      if (t < 0.7) return { palm: seg(rlP, breech, (t - 0.4) / 0.3), f: fUp, n: nUp };
      return { palm: seg(breech, support, (t - 0.7) / 0.3), f: fUp, n: nUp };
    }
    if (cls === 'rifle') {
      // Thumb rounds in from the top of the receiver.
      const top = atGun(-0.01, 0.09, 0.02, rlW);
      const bob = Math.sin(t * Math.PI * 8) * 0.03;
      if (t < 0.12) return { palm: seg(support, top, t / 0.12), f: fUp, n: nUp };
      if (t < 0.85) { const pouch = (Math.floor(t * 6) % 2) === 0; return { palm: pouch ? seg(top, rlP, 0.25 + bob) : rlOut.copy(top).addScaledVector(nUp, bob), f: fUp, n: nUp }; }
      return { palm: seg(top, support, (t - 0.85) / 0.15), f: fUp, n: nUp };
    }
    // Magazine: hand to the mag, out and down to the pouch, new mag up into the well, slap, back to the foregrip.
    if (t < 0.12) return { palm: seg(support, well, t / 0.12), f: fUp, n: nUp };
    if (t < 0.32) return { palm: seg(well, rlP, (t - 0.12) / 0.2), f: fUp, n: nUp };
    if (t < 0.6) return { palm: seg(rlP, well, (t - 0.32) / 0.28), f: fUp, n: nUp };
    if (t < 0.72) return { palm: rlOut.copy(well).addScaledVector(nUp, -0.025 * Math.sin((t - 0.6) / 0.12 * Math.PI)), f: fUp, n: nUp };
    return { palm: seg(well, support, (t - 0.72) / 0.28), f: fUp, n: nUp };
  }

  // ───────────────────────── stowed weapons ─────────────────────────
  private syncStowed(p: AvatarPose, showHeld: boolean): void {
    const eq = p.eq ?? [];
    for (let i = 0; i < 3; i++) {
      const id = eq[i] ?? '';
      const inHand = id !== '' && id === this.weaponId && showHeld;
      const want = id && !inHand && !p.dead ? id : '';
      if (this.stowKey[i] === want) continue;
      const prevId = this.stowKey[i]; this.stowKey[i] = want;
      if (prevId && prevId !== '\u0000') { const pv = this.stowed.get(`${i}:${prevId}`); pv?.obj.removeFromParent(); }
      if (!want || !this.calib) continue;
      const slotBone = i === 0 ? this.bone.spine_03 : this.bone.pelvis;
      const mat = i === 0 ? this.calib.stowBack : i === 1 ? this.calib.stowHip : this.calib.stowMelee;
      if (!slotBone || !mat) continue;
      const key = `${i}:${want}`;
      const have = this.stowed.get(key);
      const place = (v: WeaponView) => { if (this.stowKey[i] !== want) return; slotBone.add(v.obj); mat.decompose(v.obj.position, v.obj.quaternion, v.obj.scale); v.obj.visible = true; this.applyOpacity(v.obj); };
      if (have) { place(have); continue; }
      if (have === null) continue;
      this.stowed.set(key, null);
      this.loadWeapon(want).then((v) => { if (!v) return; this.stowed.set(key, v); place(v); });
    }
  }

  private loadWeapon(id: string): Promise<WeaponView | null> {
    const w = weaponOf(id); const key = w?.model as AssetKey | undefined;
    if (!key || !MANIFEST[key]) return Promise.resolve(null);
    return loadAsset(key).then((m) => {
      if (this.disposed) return null;
      const meta = (MANIFEST[key].meta?.type === 'weapon' ? MANIFEST[key].meta : null) as WeaponMeta | null;
      m.root.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh) { mm.material = (mm.material as THREE.Material).clone(); mm.castShadow = true; } });
      decorateWeapon(m.root, id, m.markers.muzzle ?? null); // prog3: crafted mod attachments
      const butt = MANIFEST[key].bounds?.min[2] ?? -(meta?.length ?? 0.6) * 0.35;
      return { obj: m.root, muzzle: m.markers.muzzle ?? null, support: m.markers.support ?? null, meta, w, butt: Math.min(-0.12, butt) };
    }, (e) => { console.warn('[avatar] weapon load failed', key, e); return null; });
  }

  private showWeapon(id: string): void {
    if (id === this.weaponId) return;
    const prev = this.weapons.get(this.weaponId); if (prev) prev.obj.removeFromParent();
    this.weaponId = id;
    if (!id || !this.bone.hand_r || !this.calib) return;
    const have = this.weapons.get(id);
    if (have) { this.bone.hand_r.add(have.obj); return; }
    if (have === null) return; // loading
    this.weapons.set(id, null);
    this.loadWeapon(id).then((v) => {
      if (!v) return;
      this.weapons.set(id, v);
      if (this.weaponId === id && this.bone.hand_r) { this.bone.hand_r.add(v.obj); this.applyOpacity(v.obj); }
    });
  }

  // ───────────────────────── reactions ─────────────────────────
  kick(amount: number): void { this.kickT = Math.min(1, this.kickT + amount); this.raiseT = 1.1; }

  flinch(from: THREE.Vector3, head: boolean, amount: number): void {
    this.flinchT = 0.35; this.flinchHead = head;
    // Which side the hit came from (character space): + = from the left.
    this.object3d.worldToLocal(vA.copy(from)); this.flinchSide = Math.sign(vA.x) * Math.min(1, Math.abs(vA.x) / Math.max(0.5, Math.hypot(vA.x, vA.z)));
    if (this.flinchAct) { this.flinchAct.reset(); this.flinchAct.setEffectiveWeight(clamp(0.45 + amount, 0.4, 1)); this.flinchAct.play(); }
  }
  private proceduralFlinch(): void {
    const b = this.bone; const k = Math.sin((this.flinchT / 0.35) * Math.PI) * 0.22;
    this.object3d.getWorldQuaternion(qC); axX.set(1, 0, 0).applyQuaternion(qC); axY.set(0, 1, 0).applyQuaternion(qC); vB.set(0, 0, 1).applyQuaternion(qC);
    if (b.spine_02) { rotateBoneWorld(b.spine_02, axX, -k * 0.6); rotateBoneWorld(b.spine_02, axY, k * this.flinchSide * 0.8); }
    if (b.Head && this.flinchHead) { rotateBoneWorld(b.Head, axX, -k * 1.4); rotateBoneWorld(b.Head, vB, k * this.flinchSide); }
    this.model!.root.updateMatrixWorld(true);
  }

  killedFrom(from: THREE.Vector3): void {
    this.object3d.getWorldPosition(vA);
    this.deathDir.set(vA.x - from.x, 0, vA.z - from.z);
    if (this.deathDir.lengthSq() > 1e-6) this.deathDir.normalize();
    this.deathT = 0;
  }

  /** Knock-back slide in the first moments, then lay the body onto the slope / floor under it. */
  private settleDeath(dt: number): void {
    if (this.deathT < 0) this.deathT = 0;
    this.deathT += dt;
    const p = this.pose; const pos = this.object3d.position;
    // Slide (in holder space, from the world knock-back direction).
    const slide = 0.45 * smooth(clamp(this.deathT / 0.5, 0, 1));
    this.object3d.getWorldQuaternion(qC); qT.copy(qC).invert();
    vB.copy(this.deathDir).multiplyScalar(slide).applyQuaternion(qT);
    this.holder.position.x += vB.x; this.holder.position.z += vB.z;
    if (p.onBoat || p.mode === 'swim' || p.mode === 'seat') return;
    // Ground normal under the body (terrain + structures), and the floor height there.
    const x = pos.x + this.deathDir.x * slide, z = pos.z + this.deathDir.z * slide; const y0 = p.y ?? pos.y;
    const e = 0.6;
    const hC = groundHeight(x, z, y0 + 0.4, 0.3);
    const hx = groundHeight(x + e, z, y0 + 0.4, 0.3) - groundHeight(x - e, z, y0 + 0.4, 0.3);
    const hz = groundHeight(x, z + e, y0 + 0.4, 0.3) - groundHeight(x, z - e, y0 + 0.4, 0.3);
    vC.set(-hx / (2 * e), 1, -hz / (2 * e)).normalize();
    if (vC.y < 0.55) vC.set(0, 1, 0); // a cliff edge or a wall: stay level
    vC.applyQuaternion(qT); // into character space
    qT.setFromUnitVectors(Y_AXIS, vC);
    const k = smooth(clamp((this.deathT - 0.3) / 0.9, 0, 1));
    this.deathTilt.identity().slerp(qT, k);
    this.holder.quaternion.copy(this.deathTilt);
    // Never float or sink: put the holder on the floor under the body (small corrections only: the server already
    // dropped the body to the floor; this follows slopes the death slide moved it onto).
    this.holder.position.y += clamp(hC - pos.y, -0.6, 0.6) * k;
  }

  // ───────────────────────── ladders ─────────────────────────
  /** Hand-over-hand: hands on alternating rungs ahead, legs stepping, body bobbing with the climb. */
  private climbPose(dt: number): void {
    const b = this.bone; const calib = this.calib; if (!calib || !b.upperarm_l || !b.upperarm_r) return;
    const p = this.pose; const y = p.y ?? this.object3d.position.y;
    const RUNG = 0.3;
    this.climbT += dt * Math.abs(p.vy);
    this.object3d.getWorldQuaternion(qC); this.object3d.getWorldPosition(vA);
    axX.set(1, 0, 0).applyQuaternion(qC);
    const phase = (y / RUNG) % 2; // 0..2: which hand leads
    const lead = phase < 1 ? 0 : 1; const u = phase - Math.floor(phase);
    const fwd = vB.set(0, 0, 0.36).applyQuaternion(qC);
    const rungY = (k: number) => Math.floor(y / RUNG) * RUNG + k * RUNG;
    for (const side of [0, 1] as const) {
      const ua = side === 0 ? b.upperarm_l : b.upperarm_r, la = side === 0 ? b.lowerarm_l : b.lowerarm_r, h = side === 0 ? b.hand_l : b.hand_r;
      const hf = side === 0 ? calib.handL : calib.handR; if (!ua || !la || !h || !hf) continue;
      const reachUp = side === lead ? 5 : 4; // rungs above the feet
      const moving = Math.abs(p.vy) > 0.2 && side === lead;
      const hy = rungY(reachUp) + (moving ? (1 - smooth(u)) * -RUNG + Math.sin(u * Math.PI) * 0.06 : 0);
      vC.copy(vA).add(fwd); vC.y = Math.max(vA.y + 1.15, Math.min(vA.y + 1.75, hy));
      vC.addScaledVector(axX, side === 0 ? 0.2 : -0.2);
      const f = vD.set(side === 0 ? -0.25 : 0.25, 1, 0.15).normalize().applyQuaternion(qC); // fingers up over the rung
      const n = vE.set(0, 0, 1).applyQuaternion(qC); // palm toward the rung
      handQuatFor(hf, f, n, qH2);
      vF.copy(hf.palm).applyQuaternion(qH2); wristL.copy(vC).sub(vF);
      pole.set(side === 0 ? 1 : -1, -1, -0.6).applyQuaternion(qC);
      solveTwoBone(ua, la, h, wristL, pole);
      setBoneWorldQuat(h, qH2);
    }
    // Legs: alternate steps on the rungs.
    const st = Math.sin(phase * Math.PI);
    for (const [th, cf, sgn] of [[b.thigh_l, b.calf_l, 1], [b.thigh_r, b.calf_r, -1]] as const) {
      if (!th || !cf) continue;
      const lift = 0.15 + 0.45 * Math.max(0, st * sgn);
      rotateBoneWorld(th, axX, -lift);
      rotateBoneWorld(cf, axX, lift * 1.6);
    }
    this.model!.root.updateMatrixWorld(true);
  }

  // ───────────────────────── queries ─────────────────────────
  muzzleWorld(out: THREE.Vector3): boolean {
    const wv = this.weapons.get(this.weaponId);
    if (!wv || !wv.obj.visible || !wv.obj.parent) return false;
    wv.obj.updateMatrixWorld(true);
    if (wv.muzzle) { wv.muzzle.getWorldPosition(out); return true; }
    if (wv.meta) { out.set(wv.meta.muzzle[0], wv.meta.muzzle[1], wv.meta.muzzle[2]); wv.obj.localToWorld(out); return true; }
    return false;
  }
  muzzleDir(out: THREE.Vector3): boolean {
    const wv = this.weapons.get(this.weaponId);
    if (!wv || !wv.obj.visible || !wv.obj.parent) return false;
    wv.obj.getWorldQuaternion(qT); out.set(0, 0, 1).applyQuaternion(qT); return true;
  }
  ejectWorld(pos: THREE.Vector3, dir: THREE.Vector3): boolean {
    const wv = this.weapons.get(this.weaponId);
    if (!wv || !wv.obj.visible || !wv.obj.parent || !wv.meta) return false;
    const m = wv.meta;
    const z = wv.w?.twoHanded ? m.muzzle[2] * 0.18 : m.muzzle[2] * 0.35;
    pos.set(-0.025, m.muzzle[1] * 0.9, z); wv.obj.localToWorld(pos);
    wv.obj.getWorldQuaternion(qT);
    dir.set(-1, 0.55, -0.25).normalize().applyQuaternion(qT);
    return true;
  }

  setOpacity(a: number): void {
    if (Math.abs(a - this.opacity) < 0.01) return;
    this.opacity = a;
    if (this.model) this.applyOpacity(this.model.root);
    for (const v of this.weapons.values()) if (v) this.applyOpacity(v.obj);
  }
  private applyOpacity(o: THREE.Object3D): void {
    const a = this.opacity;
    o.traverse((x) => {
      const m = x as THREE.Mesh; if (!m.isMesh) return;
      const mat = m.material as THREE.MeshStandardMaterial;
      mat.transparent = a < 0.999; mat.opacity = a; mat.depthWrite = a > 0.6;
      m.visible = !m.userData.keepHidden && (a > 0.02 || !!m.userData.keep); // art6: wardrobe-hidden meshes stay hidden
    });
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
const smooth = (t: number) => t * t * (3 - 2 * t);

const X_AXIS = new THREE.Vector3(1, 0, 0), Y_AXIS = new THREE.Vector3(0, 1, 0), Z_AXIS = new THREE.Vector3(0, 0, 1), ONE = new THREE.Vector3(1, 1, 1);
const qC = new THREE.Quaternion(), qG = new THREE.Quaternion(), qT = new THREE.Quaternion(), qH = new THREE.Quaternion(), qH2 = new THREE.Quaternion();
const axX = new THREE.Vector3(), axY = new THREE.Vector3();
const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3(), vD = new THREE.Vector3(), vE = new THREE.Vector3(), vF = new THREE.Vector3(), vG = new THREE.Vector3();
const gunPos = new THREE.Vector3(), wristR = new THREE.Vector3(), wristL = new THREE.Vector3(), pole = new THREE.Vector3();
const rlF = new THREE.Vector3(), rlN = new THREE.Vector3(), rlS = new THREE.Vector3(), rlW = new THREE.Vector3(), rlP = new THREE.Vector3(), rlOut = new THREE.Vector3();
const mInv = new THREE.Matrix4(), mG = new THREE.Matrix4();

/**
 * Less plastic, less orange: skin desaturated and darkened toward a weathered tan (the warm grade was pushing it
 * orange), fully matte, with a low environment reflection. The castaway outfits (char_player / _f) get clothes
 * painted onto the body mesh by bind-pose height: trousers from shin to waist and a short-sleeved linen shirt, so
 * the bare legs no longer show between the knee wraps as orange skin with black "camo" blotches. Knee wraps take
 * a dark-leather tint. Other cloth fully rough with no specular sheen, hair slightly glossy.
 */
const dressed = new Map<string, THREE.Material>();
const OUTFIT_KEYS = new Set<string>(['char_player', 'char_player_f']);
const SKIN_RE = /superhero|regular_male|regular_female|skin|body_?f?$/i;
function dressMaterial(m: THREE.MeshStandardMaterial, modelKey: string, meshName: string): THREE.Material {
  const name = (m.name || '').toLowerCase();
  const skin = SKIN_RE.test(m.name || '') || name.includes('superhero');
  const outfit = OUTFIT_KEYS.has(modelKey);
  const wraps = outfit && !skin && /_legs$/i.test(meshName);
  const key = `${m.uuid}|${outfit && skin ? 'o' : ''}${wraps ? 'w' : ''}`;
  const have = dressed.get(key); if (have) return cloneDressed(have);
  const c = m.clone();
  if (skin) {
    c.roughness = 0.78; c.metalness = 0;
    c.onBeforeCompile = (sh) => {
      if (outfit) {
        sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vBindPos;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBindPos = position;');
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vBindPos;');
      }
      sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
        { float l = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          diffuseColor.rgb = mix(l * vec3(0.96, 0.8, 0.68), diffuseColor.rgb, 0.3) * 0.86;
          ${outfit ? `
          float shade = clamp(0.72 + (l - 0.5) * 0.9, 0.45, 1.05);
          float ax = abs(vBindPos.x);
          float trousers = step(0.3, vBindPos.y) * (1.0 - smoothstep(0.96, 0.99, vBindPos.y));
          float shirt = smoothstep(0.93, 0.96, vBindPos.y) * (1.0 - smoothstep(1.49, 1.52, vBindPos.y + (ax < 0.2 ? 0.0 : -0.06)))
                      * (1.0 - smoothstep(0.46, 0.5, ax));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.15, 0.12) * shade, trousers);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.36, 0.35, 0.3) * shade, shirt * (1.0 - trousers));` : ''}
        }`);
      if (outfit) sh.fragmentShader = sh.fragmentShader.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = max(roughnessFactor, step(vBindPos.y, 1.5) * 0.98);');
    };
    c.customProgramCacheKey = () => (outfit ? 'skin-outfit' : 'skin-desat');
    c.envMapIntensity = 0.35;
  } else if (name.includes('hair') || name.includes('eye')) {
    c.roughness = Math.min(c.roughness, 0.55);
    c.envMapIntensity = 0.6;
  } else {
    c.roughness = 1; c.metalness = 0;
    c.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
        { float l = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114)); diffuseColor.rgb = mix(vec3(l), diffuseColor.rgb, 0.8) * 0.92;
          ${wraps ? 'diffuseColor.rgb = vec3(0.15, 0.13, 0.1) * clamp(0.85 + (l - 0.25) * 0.6, 0.65, 1.0);' : ''} }`);
    };
    c.customProgramCacheKey = () => (wraps ? 'cloth-wraps' : 'cloth-desat');
    c.envMapIntensity = 0.6;
  }
  dressed.set(key, c);
  return cloneDressed(c);
}
/** Material.clone() drops onBeforeCompile / customProgramCacheKey, so the shader tweaks above were silently lost. */
function cloneDressed(c: THREE.Material): THREE.Material {
  const d = c.clone();
  d.onBeforeCompile = c.onBeforeCompile; d.customProgramCacheKey = c.customProgramCacheKey;
  return d;
}

function armLength(ua: THREE.Object3D, la: THREE.Object3D, h: THREE.Object3D): number {
  const a = ua.getWorldPosition(new THREE.Vector3()), b = la.getWorldPosition(new THREE.Vector3()), c = h.getWorldPosition(new THREE.Vector3());
  return a.distanceTo(b) + b.distanceTo(c);
}

/** Rotate a bone by `angle` about a world-space axis. */
function rotateBoneWorld(bone: THREE.Object3D, axis: THREE.Vector3, angle: number): void {
  if (Math.abs(angle) < 1e-5) return;
  bone.getWorldQuaternion(rbQ); rbQ2.setFromAxisAngle(axis, angle); rbQ.premultiply(rbQ2);
  setBoneWorldQuat(bone, rbQ);
}
const rbQ = new THREE.Quaternion(), rbQ2 = new THREE.Quaternion(), sbQ = new THREE.Quaternion();
/** Set a bone's world rotation (keeps its parent). */
function setBoneWorldQuat(bone: THREE.Object3D, q: THREE.Quaternion): void {
  bone.parent!.getWorldQuaternion(sbQ).invert();
  bone.quaternion.copy(sbQ.multiply(q));
  bone.updateMatrixWorld(true);
}
const hb1 = new THREE.Matrix4(), hb2 = new THREE.Matrix4(), hv1 = new THREE.Vector3(), hv2 = new THREE.Vector3(), hv3 = new THREE.Vector3();
/** World rotation for a hand so its fingers point along `f` and its palm normal along `n`. */
function handQuatFor(h: HandFrame, f: THREE.Vector3, n: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
  hv1.copy(f).normalize(); hv2.copy(n).addScaledVector(hv1, -n.dot(hv1)).normalize();
  hv3.crossVectors(hv1, hv2);
  hb1.makeBasis(hv1, hv2, hv3);
  hv3.crossVectors(h.f, h.n);
  hb2.makeBasis(h.f, h.n, hv3).transpose();
  return out.setFromRotationMatrix(hb1.multiply(hb2));
}

const ikA = new THREE.Vector3(), ikB = new THREE.Vector3(), ikC = new THREE.Vector3(), ikB2 = new THREE.Vector3();
const ikQ = new THREE.Quaternion(), ikQ2 = new THREE.Quaternion(), ikV1 = new THREE.Vector3(), ikV2 = new THREE.Vector3(), ikDir = new THREE.Vector3(), ikPQ = new THREE.Quaternion();
const ikFrom = new THREE.Vector3();
/** Rotate `bone` (world space) so its child at `from` points toward `to`. */
function aimBone(bone: THREE.Object3D, pivot: THREE.Vector3, from: THREE.Vector3, to: THREE.Vector3): void {
  ikV1.subVectors(from, pivot).normalize(); ikV2.subVectors(to, pivot).normalize();
  if (ikV1.lengthSq() < 1e-8 || ikV2.lengthSq() < 1e-8) return;
  ikQ.setFromUnitVectors(ikV1, ikV2);
  bone.getWorldQuaternion(ikQ2); ikQ2.premultiply(ikQ);
  bone.parent!.getWorldQuaternion(ikPQ).invert();
  bone.quaternion.copy(ikPQ.multiply(ikQ2));
  bone.updateMatrixWorld(true);
}
/** Analytic two-bone IK (upper arm, forearm, hand). The elbow bends toward `poleHint` (world) if given. */
function solveTwoBone(ua: THREE.Object3D, la: THREE.Object3D, hand: THREE.Object3D, target: THREE.Vector3, poleHint?: THREE.Vector3): void {
  ua.getWorldPosition(ikA); la.getWorldPosition(ikB); hand.getWorldPosition(ikC);
  const l1 = ikA.distanceTo(ikB), l2 = ikB.distanceTo(ikC);
  const toT = ikV1.subVectors(target, ikA); let d = toT.length(); if (d < 1e-4) return;
  d = Math.min(d, l1 + l2 - 1e-3);
  const dir = ikDir.copy(toT).normalize();
  const pole = ikV2;
  if (poleHint) pole.copy(poleHint); else pole.subVectors(ikB, ikA);
  pole.addScaledVector(dir, -pole.dot(dir));
  if (pole.lengthSq() < 1e-8) pole.set(0, -1, 0);
  pole.normalize();
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d); const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  ikB2.copy(ikA).addScaledVector(dir, a).addScaledVector(pole, h);
  aimBone(ua, ikA, ikFrom.copy(ikB), ikB2);
  la.getWorldPosition(ikB); hand.getWorldPosition(ikC);
  aimBone(la, ikB, ikFrom.copy(ikC), target);
}

/** Hand frame (fingers, palm normal, palm centre) in hand-bone space, measured from the finger bones. */
function handFrame(root: THREE.Object3D, side: 'l' | 'r'): HandFrame | null {
  const h = root.getObjectByName(`hand_${side}`), m = root.getObjectByName(`middle_01_${side}`), i = root.getObjectByName(`index_01_${side}`), p = root.getObjectByName(`pinky_01_${side}`);
  if (!h || !m || !i || !p) return null;
  const W = h.getWorldPosition(new THREE.Vector3()), M = m.getWorldPosition(new THREE.Vector3()), I = i.getWorldPosition(new THREE.Vector3()), P = p.getWorldPosition(new THREE.Vector3());
  const f = M.clone().sub(W).normalize();
  const across = I.clone().sub(P).normalize();
  // Palm normal: for both hands, (index - pinky) × fingers points out of the palm on a left hand and out of the back
  // on a right hand; flip the right one so `n` is always the palm side.
  const n = new THREE.Vector3().crossVectors(across, f).normalize();
  if (side === 'l') n.negate();
  const q = h.getWorldQuaternion(new THREE.Quaternion()).invert();
  const fl = f.applyQuaternion(q).normalize();
  const nl = n.applyQuaternion(q); nl.addScaledVector(fl, -nl.dot(fl)).normalize();
  const palm = h.worldToLocal(W.clone().lerp(M, 0.75));
  return { f: fl, n: nl, palm };
}

/**
 * Pose the model in the level aim clip and measure (a) where the grip must sit in hand_r space so the pistol's
 * +Z barrel points along the character's +Z and its +Y stays up, (b) each seated clip's pelvis position, (c) the
 * hand frames for IK, (d) where stowed weapons hang (back sling, right-hip holster, left-hip machete).
 */
function calibrate(m: LoadedModel): Calib {
  const root = m.root; const mixer = new THREE.AnimationMixer(root);
  const evalClip = (name: string) => {
    mixer.stopAllAction();
    const c = m.clip(name); if (!c) return false;
    const a = mixer.clipAction(c); a.reset().play(); mixer.update(0);
    root.updateMatrixWorld(true); return true;
  };
  const calib: Calib = { gripPos: new THREE.Vector3(), gripQuat: new THREE.Quaternion(), gripScale: 1, pelvis: {}, handL: null, handR: null, stowBack: null, stowHip: null, stowMelee: null };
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
  if (evalClip('idle')) {
    calib.handL = handFrame(root, 'l'); calib.handR = handFrame(root, 'r');
    const stow = (boneName: string, pos: THREE.Vector3, barrel: THREE.Vector3, up: THREE.Vector3): THREE.Matrix4 | null => {
      const bn = root.getObjectByName(boneName); if (!bn) return null;
      const z = barrel.normalize(); const y = up.addScaledVector(z, -up.dot(z)).normalize(); const x = new THREE.Vector3().crossVectors(y, z);
      const world = new THREE.Matrix4().makeBasis(x, y, z).setPosition(pos);
      return new THREE.Matrix4().copy(bn.matrixWorld).invert().multiply(world);
    };
    const s3 = root.getObjectByName('spine_03')?.getWorldPosition(new THREE.Vector3());
    const pel = root.getObjectByName('pelvis')?.getWorldPosition(new THREE.Vector3());
    // Slung long gun: diagonal across the back, muzzle up over the left shoulder, sights facing out.
    if (s3) calib.stowBack = stow('spine_03', s3.clone().add(new THREE.Vector3(-0.1, -0.22, -0.2)), new THREE.Vector3(0.55, 1, 0.0), new THREE.Vector3(0, 0, -1));
    // Holstered sidearm: right hip, muzzle down, slide forward.
    if (pel) calib.stowHip = stow('pelvis', pel.clone().add(new THREE.Vector3(-0.2, -0.02, 0.0)), new THREE.Vector3(0, -1, 0.12), new THREE.Vector3(0, 0, 1));
    // Machete: left hip, blade down and back.
    if (pel) calib.stowMelee = stow('pelvis', pel.clone().add(new THREE.Vector3(0.19, 0.06, -0.06)), new THREE.Vector3(0.05, -1, -0.4), new THREE.Vector3(0, 0, 1));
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
