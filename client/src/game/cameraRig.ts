/**
 * OWNER: gameplay worker. Third-person over-the-shoulder camera + boat chase camera.
 * Never clips under terrain or water: the boom is shortened along its ray and the final position is
 * kept above both surfaces. Rotation is raw mouse (no lag); position follow is critically damped.
 */
import * as THREE from 'three';
import { terrainHeight } from '@shared/world';
import { waveHeight } from '@shared/waves';
import { clamp } from '@shared/sim/math';

export interface FootTarget { kind: 'foot'; pos: THREE.Vector3; crouch: boolean; swim: boolean; aim: boolean; }
export interface BoatTarget { kind: 'boat'; pos: THREE.Vector3; length: number; deckY: number; speed: number; boatYaw: number; driving: boolean; }
export type CamTarget = FootTarget | BoatTarget;

export interface CamSettings { sensitivity: number; fov: number; invertY: boolean; }

const tmpV = new THREE.Vector3(), fwd = new THREE.Vector3(), right = new THREE.Vector3(), desired = new THREE.Vector3();

export class CameraRig {
  /** Look yaw (world): forward = (sin yaw, 0, cos yaw). Look pitch: + = up. */
  yaw = 0; pitch = -0.12;
  private pivot = new THREE.Vector3();
  private havePivot = false;
  private dist = 3;
  private aimBlend = 0;
  private mode: 'foot' | 'boat' = 'foot';
  private modeBlend = 0;
  private idleLook = 0;
  settings: CamSettings = { sensitivity: 1, fov: 72, invertY: false };

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  /** Apply mouse delta (pixels). */
  look(dx: number, dy: number): void {
    const s = 0.0022 * this.settings.sensitivity * (this.aimBlend > 0.5 ? 0.6 : 1);
    this.yaw -= dx * s;
    this.pitch -= dy * s * (this.settings.invertY ? -1 : 1);
    this.pitch = clamp(this.pitch, -1.25, 1.1);
    if (dx !== 0 || dy !== 0) this.idleLook = 0;
  }

  /** Rotate the view with a platform (boat yaw delta) so turning boats carry the camera. */
  carry(dYaw: number): void { this.yaw += dYaw; }

  snap(): void { this.havePivot = false; }

  update(dt: number, target: CamTarget, waveT: number): void {
    const cam = this.camera;
    this.idleLook += dt;
    const newMode = target.kind;
    if (newMode !== this.mode) { this.mode = newMode; }
    this.modeBlend += ((newMode === 'boat' ? 1 : 0) - this.modeBlend) * Math.min(1, dt * 4);
    const aimT = target.kind === 'foot' && target.aim ? 1 : 0;
    this.aimBlend += (aimT - this.aimBlend) * Math.min(1, dt * 12);
    const ab = this.aimBlend;

    // Pivot target
    let px: number, py: number, pz: number;
    if (target.kind === 'foot') {
      const h = target.swim ? 2.0 : target.crouch ? 1.12 : 1.58;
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
      back = THREE.MathUtils.lerp(3.2, 2.1, ab); side = THREE.MathUtils.lerp(0.6, 0.78, ab); up = THREE.MathUtils.lerp(0.18, 0.24, ab);
      fov = THREE.MathUtils.lerp(this.settings.fov, this.settings.fov * 0.76, ab);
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
    if (allowed < this.dist) this.dist = allowed; // pull in instantly
    else this.dist += (allowed - this.dist) * Math.min(1, dt * 3.5); // ease back out
    cam.position.copy(shoulder).addScaledVector(fwd, -this.dist);
    const floor = this.floorAt(cam.position.x, cam.position.z, waveT, target);
    if (cam.position.y < floor) cam.position.y = floor;

    cam.lookAt(tmpV.copy(cam.position).add(fwd));
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 10); cam.updateProjectionMatrix(); }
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
