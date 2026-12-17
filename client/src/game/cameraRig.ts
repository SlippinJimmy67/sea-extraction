/**
 * OWNER: gameplay worker. Third-person over-the-shoulder camera + boat chase camera.
 * Never clips under terrain or water: the boom is shortened along its ray and the final position is
 * kept above both surfaces. Rotation is raw mouse (no lag); position follow is critically damped.
 */
import * as THREE from 'three';
import { terrainHeight } from '@shared/world';
import { waveHeight } from '@shared/waves';
import { clamp } from '@shared/sim/math';
import { AIM_CAM } from '@shared/sim/weapons';
import { CAVE_SHAFT } from '@shared/cave'; // vis7

/**
 * Pluggable camera collision: returns the distance along the (normalised) ray to the first blocker, or null.
 * Terrain + water are built in; the game registers boats; static structures (POIs) plug in via
 * shared/sim/colliders.ts registerStaticBlocker (see staticCameraCollider in game.ts).
 */
export interface CameraCollider {
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number, target: CamTarget): number | null;
  /**
   * play7: soft keep-out: distance from the camera point to the nearest thing that must not fill the frame (palm
   * trunks, an outboard on your own boat), minus its radius; < KEEP_OUT pushes the camera in along the boom (eased).
   */
  clearance?(x: number, y: number, z: number, target: CamTarget): number;
}

/** play7: `boatLen`: standing on a boat's deck (per-boat framing: a little higher on small boats). */
export interface FootTarget { kind: 'foot'; pos: THREE.Vector3; crouch: boolean; swim: boolean; aim: boolean; boatLen?: number; }
/** play7: how far (m) soft occluders are kept from the camera. */
const KEEP_OUT = 0.75;
export interface BoatTarget { kind: 'boat'; pos: THREE.Vector3; length: number; deckY: number; speed: number; boatYaw: number; driving: boolean; }
export type CamTarget = FootTarget | BoatTarget;

export interface CamSettings { sensitivity: number; fov: number; invertY: boolean; }

const tmpV = new THREE.Vector3(), fwd = new THREE.Vector3(), right = new THREE.Vector3(), desired = new THREE.Vector3();

export class CameraRig {
  /** Look yaw (world): forward = (sin yaw, 0, cos yaw). Look pitch: + = up. */
  yaw = 0; pitch = -0.12;
  /** vis7: look-up limit; raised inside the Summit Sinkhole column so the opening can be framed from the pool. */
  pitchMax = 1.1;
  private pivot = new THREE.Vector3();
  private havePivot = false;
  private dist = 3;
  private aimBlend = 0;
  private mode: 'foot' | 'boat' = 'foot';
  private modeBlend = 0;
  private idleLook = 0;
  private recoilP = 0; private recoilY = 0; private recover = 0.8;
  private shake = 0;
  /** Field of view multiplier when aiming, per weapon (WeaponStats.adsFov); set by gameplay every frame. */
  adsFov = AIM_CAM.fovAim;
  /** Rifle scope up (sway + hold breath apply). */
  scoped = false;
  /** Hold-breath key down (Shift) while scoped. */
  holdBreath = false;
  /** Breath left (0..1): 4 s of steady aim, then a shaky recovery. */
  breath = 1;
  private breathOut = 0;
  private swayT = Math.random() * 10; private swayY = 0; private swayP = 0;
  get holding(): boolean { return this.scoped && this.holdBreath && this.breath > 0 && this.breathOut <= 0; }
  private fovKick = 0;
  /** Extra collision sources (boats, structures). */
  colliders: CameraCollider[] = [];
  /** Current boom length (m), for fading the character when the camera is very close. */
  get boom(): number { return this.dist; }
  /** 0..1 how far into the aim (ADS) blend the camera is. */
  get aimAmount(): number { return this.aimBlend; }
  settings: CamSettings = { sensitivity: 1, fov: 72, invertY: false };

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  /** Apply mouse delta (pixels). */
  look(dx: number, dy: number): void {
    // Aim sensitivity follows the zoom (same angular speed per screen fraction).
    const s = 0.0022 * this.settings.sensitivity * (1 - this.aimBlend * (1 - this.adsFov * 0.85));
    this.yaw -= dx * s;
    this.pitch -= dy * s * (this.settings.invertY ? -1 : 1);
    this.pitch = clamp(this.pitch, -1.25, this.pitchMax);
    if (dx !== 0 || dy !== 0) this.idleLook = 0;
  }

  /** Rotate the view with a platform (boat yaw delta) so turning boats carry the camera. */
  carry(dYaw: number): void { this.yaw += dYaw; }

  snap(): void { this.havePivot = false; }

  /** Weapon recoil: kick the view up (rad) with a little random yaw; most of it recovers on a curve. */
  addRecoil(pitch: number, yaw: number, recover = 0.8): void {
    this.pitch = clamp(this.pitch + pitch, -1.25, this.pitchMax); this.yaw += yaw;
    this.recoilP += pitch; this.recoilY += yaw; this.recover = recover;
    this.fovKick = Math.min(3, this.fovKick + pitch * 40 * (this.scoped ? 0.3 : 1));
  }
  /** Camera shake (getting hit, explosions). */
  addShake(a: number): void { this.shake = Math.min(1, this.shake + a); }

  update(dt: number, target: CamTarget, waveT: number): void {
    const cam = this.camera;
    this.idleLook += dt;
    // Recoil recovery (80% of the kick returns; the rest is real muzzle climb).
    if (this.recoilP !== 0 || this.recoilY !== 0) {
      const k = 1 - Math.exp(-dt * 10);
      const rp = this.recoilP * k, ry = this.recoilY * k;
      this.pitch = clamp(this.pitch - rp * this.recover, -1.25, this.pitchMax); this.yaw -= ry * this.recover * 0.75;
      this.recoilP -= rp; this.recoilY -= ry;
      if (Math.abs(this.recoilP) < 1e-5) this.recoilP = 0; if (Math.abs(this.recoilY) < 1e-5) this.recoilY = 0;
    }
    this.fovKick *= Math.exp(-dt * 14);
    this.updateSway(dt);
    const newMode = target.kind;
    if (newMode !== this.mode) { this.mode = newMode; }
    this.modeBlend += ((newMode === 'boat' ? 1 : 0) - this.modeBlend) * Math.min(1, dt * 4);
    const aimT = target.kind === 'foot' && target.aim ? 1 : 0;
    this.aimBlend += (aimT - this.aimBlend) * Math.min(1, dt * 12);
    const ab = this.aimBlend;

    // vis7: under the sinkhole shaft the player may look further up (the sky is straight overhead there)
    { const dS = Math.hypot(this.pivot.x - CAVE_SHAFT.x, this.pivot.z - CAVE_SHAFT.z); this.pitchMax = this.havePivot && this.pivot.y < 50 && dS < CAVE_SHAFT.r + 9 ? 1.4 : 1.1; }
    // Pivot target
    let px: number, py: number, pz: number;
    if (target.kind === 'foot') {
      const h = target.swim ? AIM_CAM.pivotSwim : target.crouch ? AIM_CAM.pivotCrouch : AIM_CAM.pivotStand;
      px = target.pos.x; py = target.pos.y + h; pz = target.pos.z;
    } else {
      px = target.pos.x; py = target.pos.y + target.deckY + 1.6 + target.length * 0.06; pz = target.pos.z;
      // Driver: drift the camera back behind the bow after a while without mouse input.
      if (target.driving && this.idleLook > 1.8 && target.speed > 1.5) {
        const behind = target.boatYaw; let d = behind - this.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
        this.yaw += d * Math.min(1, dt * 0.9);
        this.pitch += (-0.2 - this.pitch) * Math.min(1, dt * 0.6);
      }
    }
    if (!this.havePivot) { this.pivot.set(px, py, pz); this.havePivot = true; }
    const kH = target.kind === 'foot' ? 1 - Math.exp(-dt * 40) : 1 - Math.exp(-dt * 12);
    const kV = target.kind === 'foot' ? 1 - Math.exp(-dt * 16) : 1 - Math.exp(-dt * 5);
    this.pivot.x += (px - this.pivot.x) * kH; this.pivot.z += (pz - this.pivot.z) * kH;
    this.pivot.y += (py - this.pivot.y) * kV;
    // Hard limit how far the pivot may lag (prevents sprint lag / teleports)
    tmpV.set(px - this.pivot.x, py - this.pivot.y, pz - this.pivot.z);
    if (tmpV.length() > 2.5) this.pivot.set(px, py, pz).addScaledVector(tmpV.normalize(), -2.5);

    // Look basis
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    fwd.set(Math.sin(this.yaw) * cp, sp, Math.cos(this.yaw) * cp);
    right.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw));

    // Boom
    let back: number, side: number, up: number, fov: number;
    if (target.kind === 'foot') {
      back = THREE.MathUtils.lerp(AIM_CAM.back, AIM_CAM.backAim, ab); side = THREE.MathUtils.lerp(AIM_CAM.side, AIM_CAM.sideAim, ab); up = THREE.MathUtils.lerp(AIM_CAM.up, AIM_CAM.upAim, ab);
      // play7: per-boat framing on deck: on a small hull lift the camera and pull it in a little, so the gunwale and
      // the outboard don't fill the bottom of the frame (bigger decks keep the normal boom).
      const bl = target.boatLen ?? 0;
      if (bl > 0) { const k = THREE.MathUtils.clamp((9 - bl) / 5, 0, 1) * (1 - ab * 0.6); up += 0.35 * k; back -= 0.35 * k; }
      fov = THREE.MathUtils.lerp(this.settings.fov, this.settings.fov * this.adsFov, ab) + this.fovKick;
    } else {
      back = 3.2 + target.length * 0.85; side = 0; up = 0.3;
      fov = this.settings.fov + Math.min(6, target.speed * 0.35);
    }
    // Shoulder point (pull in sideways if a slope is in the way)
    const shoulder = tmpV.copy(this.pivot).addScaledVector(right, side);
    shoulder.y += up;
    const sideClear = this.clearance(shoulder, waveT, target);
    if (sideClear < 0) shoulder.y -= sideClear;

    desired.copy(shoulder).addScaledVector(fwd, -back);
    // March along the boom; shorten at the first blocked sample.
    let allowed = back;
    const steps = 16;
    for (let i = 1; i <= steps; i++) {
      const d = (back * i) / steps;
      const x = shoulder.x - fwd.x * d, y = shoulder.y - fwd.y * d, z = shoulder.z - fwd.z * d;
      const floor = this.floorAt(x, z, waveT, target);
      if (y < floor) { allowed = Math.max(0.4, (back * (i - 1)) / steps); break; }
    }
    // Boats / structures along the boom. play7: a swept boom (centre ray + four rays offset by the near plane's
    // half-size), so a post or trunk just beside the line no longer ends up filling the frame.
    const nr = 0.22;
    for (const c of this.colliders) {
      for (let k = 0; k < 5; k++) {
        const ox = k === 1 ? nr : k === 2 ? -nr : 0, oy = k === 3 ? nr : k === 4 ? -nr : 0;
        const sx = shoulder.x + right.x * ox, sy = shoulder.y + oy, sz = shoulder.z + right.z * ox;
        const t = c.raycast(sx, sy, sz, -fwd.x, -fwd.y, -fwd.z, back + 0.3, target);
        if (k > 0 && t !== null && t < 0.6) continue; // offset ray starting in / at a wall the shoulder is pressed to
        if (t !== null && t - 0.3 < allowed) allowed = Math.max(0.35, t - 0.3);
      }
    }
    // Hard blockers (terrain, solid structure, hulls): pull in at once so the camera is never inside them.
    if (allowed < this.dist) this.dist = allowed;
    // play7: soft keep-out (trunks, an outboard): walk the camera in along the boom until it clears, eased both
    // ways so a palm sliding past pushes the view in smoothly instead of snapping.
    let soft = allowed;
    for (let d = allowed; d > 0.7; d -= 0.2) {
      const x = shoulder.x - fwd.x * d, y = shoulder.y - fwd.y * d, z = shoulder.z - fwd.z * d;
      let clear = Infinity;
      for (const c of this.colliders) if (c.clearance) clear = Math.min(clear, c.clearance(x, y, z, target));
      soft = d; if (clear >= KEEP_OUT) break;
      soft = Math.max(0.7, d - 0.2);
    }
    if (soft < this.dist) this.dist += (soft - this.dist) * Math.min(1, dt * 14); // push in (smooth)
    else this.dist += (soft - this.dist) * Math.min(1, dt * 3.5); // ease back out
    if (this.dist > allowed) this.dist = allowed;
    cam.position.copy(shoulder).addScaledVector(fwd, -this.dist);
    const floor = this.floorAt(cam.position.x, cam.position.z, waveT, target);
    if (cam.position.y < floor) cam.position.y = floor;

    cam.lookAt(tmpV.copy(cam.position).add(fwd));
    if (this.shake > 0.001) {
      const a = this.shake * this.shake * 0.02; const t = performance.now() / 1000;
      cam.rotateX(Math.sin(t * 61) * a); cam.rotateY(Math.sin(t * 47 + 1) * a); cam.rotateZ(Math.sin(t * 37 + 2) * a * 0.5);
      this.shake *= Math.exp(-dt * 6);
    }
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 10); cam.updateProjectionMatrix(); }
  }

  /**
   * Scope sway: a slow figure-eight on the real aim (it moves the look direction the shot uses, so it matters),
   * plus breathing. Holding breath (Shift) steadies it to ~12 % for 4 s; running out forces a shaky exhale.
   */
  private updateSway(dt: number): void {
    const k = this.scoped ? 1 : 0;
    if (this.holding) this.breath = Math.max(0, this.breath - dt / 4);
    else this.breath = Math.min(1, this.breath + dt / (this.breathOut > 0 ? 3 : 2));
    if (this.scoped && this.holdBreath && this.breath <= 0 && this.breathOut <= 0) this.breathOut = 1.6;
    this.breathOut = Math.max(0, this.breathOut - dt);
    const amp = k * 0.0055 * (this.holding ? 0.12 : this.breathOut > 0 ? 2.2 : 1);
    this.swayT += dt * (this.breathOut > 0 ? 1.8 : 1);
    const t = this.swayT;
    const sy = amp * (Math.sin(t * 0.9) + 0.35 * Math.sin(t * 2.3 + 1.3));
    const sp = amp * (0.6 * Math.sin(t * 1.8 + 0.4) + 0.4 * Math.sin(t * 0.55)) + (this.holding ? 0 : k * 0.0016 * Math.sin(t * 1.6));
    this.yaw += sy - this.swayY; this.pitch = clamp(this.pitch + sp - this.swayP, -1.25, this.pitchMax);
    this.swayY = sy; this.swayP = sp;
  }

  /** Minimum camera height at (x,z): above terrain and above the water surface. */
  private floorAt(x: number, z: number, t: number, target: CamTarget): number {
    const ground = terrainHeight(x, z) + 0.35;
    const swimming = target.kind === 'foot' && target.swim;
    const water = waveHeight(x, z, t) + (swimming ? 0.7 : 0.4);
    return Math.max(ground, water);
  }
  private clearance(p: THREE.Vector3, t: number, target: CamTarget): number { return p.y - this.floorAt(p.x, p.z, t, target); }

  /** World-space aim ray (for the crosshair). */
  aimRay(origin: THREE.Vector3, dir: THREE.Vector3): void { origin.copy(this.camera.position); this.camera.getWorldDirection(dir); }
}
